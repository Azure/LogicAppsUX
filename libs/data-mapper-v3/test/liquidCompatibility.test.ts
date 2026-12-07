import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { FunctoidRegistry } from '../src/functoids';
import { collectJsonSchemaImports, toJsonSchemaDocumentUris } from '../src/jsonSchemaWorkspace';
import {
  DEFAULT_MAP_OPTIONS,
  LinkEndpointType,
  ParameterType,
  type MapDocument,
  type MapFunctoid,
  type MapLink,
  type SchemaNode,
  type SchemaTree,
} from '../src/model';
import { BtmSerializer } from '../src/schema/btmSerializer';
import { JsonSchemaParser } from '../src/schema/json/jsonSchemaParser';
import { DOTLIQUID_REVISION, mappingCases, type JsonSchema, type MappingCase } from './fixtures/dotliquidCases';
import { LiquidWorker } from './fixtures/dotliquidWorker';

function parseSchema(schema: JsonSchema, name: string): SchemaTree {
  const tree = new JsonSchemaParser().parse(JSON.stringify(schema), `${name}.schema.json`);
  expect(tree.sourceFormat).toBe('jsonSchema');
  return tree;
}

function nodeAt(tree: SchemaTree, segments: string[]): SchemaNode {
  let node = tree.rootElement;
  for (const segment of segments) {
    const child = node.children.find((candidate) => candidate.name === segment);
    if (!child) {
      throw new Error(
        `Schema path ${segments.join('/')} has no ${segment} under ${node.path}; children: ${node.children.map((n) => n.name).join(', ')}`
      );
    }
    node = child;
  }
  return node;
}

/** Build the same MapDocument/link/parameter graph as a saved BTM, then reopen it. */
function createMap(fixture: MappingCase, sourceTree: SchemaTree, targetTree: SchemaTree): MapDocument {
  const links: MapLink[] = [];
  const registry = FunctoidRegistry.getInstance();
  const functoids: MapFunctoid[] = (fixture.calls ?? []).map((call) => {
    const definition = registry.getFunctoid(call.fid);
    if (!definition) {
      throw new Error(`Fixture references an unknown functoid ${call.fid}`);
    }
    return {
      id: call.id,
      functoidId: call.fid,
      category: definition.category,
      name: definition.name,
      x: 0,
      y: 0,
      inputLinks: [],
      outputLinks: [],
      parameters: [],
    };
  });

  for (const [index, item] of (fixture.links ?? []).entries()) {
    const from = nodeAt(sourceTree, item.from).path;
    const to = nodeAt(targetTree, item.to).path;
    links.push({
      id: `link-${index}`,
      sourceId: from,
      sourcePath: from,
      targetId: to,
      targetPath: to,
      sourceType: LinkEndpointType.SchemaNode,
      targetType: LinkEndpointType.SchemaNode,
    });
  }

  for (const call of fixture.calls ?? []) {
    const functoid = functoids.find((item) => item.id === call.id)!;
    for (const [index, input] of call.inputs.entries()) {
      if ('constant' in input) {
        functoid.parameters.push({ index, type: ParameterType.Constant, value: input.constant });
        continue;
      }
      const id = `${call.id}-in-${index}`;
      const sourcePath = 'path' in input ? nodeAt(sourceTree, input.path).path : undefined;
      const sourceId = sourcePath ?? ('call' in input ? input.call : '');
      links.push({
        id,
        sourceId,
        sourcePath,
        sourceType: sourcePath ? LinkEndpointType.SchemaNode : LinkEndpointType.Functoid,
        targetId: call.id,
        targetType: LinkEndpointType.Functoid,
      });
      functoid.inputLinks.push(id);
      functoid.parameters.push({ index, type: ParameterType.Link, value: id });
      if ('call' in input) {
        const upstream = functoids.find((item) => item.id === input.call);
        if (!upstream) {
          throw new Error(`Unknown upstream functoid ${input.call}`);
        }
        upstream.outputLinks.push(id);
      }
    }
    if (call.to) {
      const targetPath = nodeAt(targetTree, call.to).path;
      const id = `${call.id}-out`;
      links.push({
        id,
        sourceId: call.id,
        sourceType: LinkEndpointType.Functoid,
        targetId: targetPath,
        targetPath,
        targetType: LinkEndpointType.SchemaNode,
      });
      functoid.outputLinks.push(id);
    }
  }

  const map: MapDocument = {
    name: fixture.name,
    version: '1',
    sourceSchema: { location: 'source.schema.json', rootName: sourceTree.rootElement.name, format: 'jsonSchema' },
    targetSchema: { location: 'target.schema.json', rootName: targetTree.rootElement.name, format: 'jsonSchema' },
    options: { ...DEFAULT_MAP_OPTIONS },
    pages: [{ id: 'page1', name: 'DotLiquid compatibility', links, functoids }],
  };
  const serializer = new BtmSerializer();
  const reopened = serializer.deserialize(serializer.serialize(map));
  expect(reopened.sourceSchema.format).toBe('jsonSchema');
  expect(reopened.targetSchema.format).toBe('jsonSchema');
  return reopened;
}

describe(`DotLiquid 2.0.361 compatibility (upstream ${DOTLIQUID_REVISION.slice(0, 7)})`, () => {
  let worker: LiquidWorker | undefined;

  beforeAll(async () => {
    worker = new LiquidWorker();
    await worker.start();
  }, 240_000);

  afterAll(async () => {
    await worker?.close();
  }, 60_000);

  // These independently replay the original scalar/text results, so a change
  // in the actual 2.0.361 engine cannot be hidden by a generated-template test.
  test.each(mappingCases.filter((fixture) => fixture.reference))(
    'native upstream reference: $name',
    async (fixture) => {
      const reference = fixture.reference!;
      expect(await worker!.render(reference.template, fixture.input)).toEqual(reference.expected);
    },
    60_000
  );

  test('native 2.0 Replace uses regex, unlike newer DotLiquid 2.1 behavior', async () => {
    // StandardFilterTests.cs::TestReplaceRegexV20 and ::TestReplaceRegexV21 at DOTLIQUID_REVISION.
    expect(await worker!.render('{"reference":"{{ content.value | Replace: \'[Aa]\', \'b\' }}"}', { value: 'a A A a' })).toEqual({
      reference: 'b b b b',
    });
  }, 60_000);

  test('upstream master for-else is rejected by DotLiquid 2.0.361', async () => {
    // Tags/StandardTagTests.cs::TestForElse at DOTLIQUID_REVISION expects "-"
    // for an empty array, but the older engine has no for-else construct.
    await expect(worker!.render('{"reference":"{% for item in content.array %}+{% else %}-{% endfor %}"}', { array: [] })).rejects.toThrow(
      /for tag.*else/i
    );
  }, 60_000);

  test('upstream master Floor is absent and ignored by DotLiquid 2.0.361', async () => {
    // StandardFilterTests.cs::TestFloor at DOTLIQUID_REVISION expects "1";
    // 2.0.361 has no Floor filter, and unknown filters leave their input unchanged.
    expect(await worker!.render('{"reference":"{{ content.value | Floor }}"}', { value: 1.2 })).toEqual({ reference: '1.2' });
  }, 60_000);

  test('JSON scalar options round-trip and distinguish absent, null, empty, zero and false', async () => {
    const scalar = { type: ['string', 'null'] };
    const schema: JsonSchema = { title: 'Source', type: 'object', properties: { value: scalar } };
    const target: JsonSchema = { title: 'Target', type: 'object', properties: { value: scalar } };
    const fixture: MappingCase = {
      name: 'Link options',
      source: 'JSON link options',
      sourceSchema: schema,
      targetSchema: target,
      input: {},
      expected: {},
      links: [{ from: ['value'], to: ['value'] }],
    };
    const sourceTree = parseSchema(schema, 'source');
    const targetTree = parseSchema(target, 'target');
    const map = createMap(fixture, sourceTree, targetTree);
    map.pages[0].links[0].jsonOptions = { omitWhenEmpty: true, nullWhenMissing: true };
    const serializer = new BtmSerializer();
    const reopened = serializer.deserialize(serializer.serialize(map));
    expect(reopened.pages[0].links[0].jsonOptions).toEqual({ omitWhenEmpty: true, nullWhenMissing: true });
    const { LiquidCompiler } = await import('../src/compiler/liquid/liquidCompiler');
    const compiled = new LiquidCompiler().compile(reopened, sourceTree, targetTree);
    expect(compiled.success, JSON.stringify(compiled.errors)).toBe(true);
    for (const [input, expected] of [
      [{}, { value: null }],
      [{ value: null }, { value: null }],
      [{ value: '' }, {}],
      [{ value: 'hello' }, { value: 'hello' }],
    ]) {
      expect(await worker!.render(compiled.liquid!, input)).toEqual(expected);
    }
  }, 60_000);

  test('array link loop options survive BTM and apply skip, take and reverse', async () => {
    const schema: JsonSchema = { title: 'Source', type: 'object', properties: { values: { type: 'array', items: { type: 'integer' } } } };
    const target: JsonSchema = { title: 'Target', type: 'object', properties: { values: { type: 'array', items: { type: 'integer' } } } };
    const fixture: MappingCase = {
      name: 'Loop options',
      source: 'JSON loop options',
      sourceSchema: schema,
      targetSchema: target,
      input: { values: [1, 2, 3, 4] },
      expected: {},
      links: [
        { from: ['values'], to: ['values'] },
        { from: ['values', 'Item'], to: ['values', 'Item'] },
      ],
    };
    const sourceTree = parseSchema(schema, 'source');
    const targetTree = parseSchema(target, 'target');
    const map = createMap(fixture, sourceTree, targetTree);
    map.pages[0].links[0].jsonOptions = { skip: 1, take: 2, reverse: true };
    const serializer = new BtmSerializer();
    const reopened = serializer.deserialize(serializer.serialize(map));
    expect(reopened.pages[0].links[0].jsonOptions).toEqual({ skip: 1, take: 2, reverse: true });
    const { LiquidCompiler } = await import('../src/compiler/liquid/liquidCompiler');
    const compiled = new LiquidCompiler().compile(reopened, sourceTree, targetTree);
    expect(compiled.success, JSON.stringify(compiled.errors)).toBe(true);
    expect(await worker!.render(compiled.liquid!, fixture.input)).toEqual({ values: [3, 2] });
    reopened.pages[0].links[0].jsonOptions = { take: 0 };
    const zero = new LiquidCompiler().compile(reopened, sourceTree, targetTree);
    expect(zero.success, JSON.stringify(zero.errors)).toBe(true);
    expect(await worker!.render(zero.liquid!, fixture.input)).toEqual({ values: [] });
  }, 60_000);

  test('Looping functoid options round-trip and restrict the rendered array', async () => {
    const schema: JsonSchema = { title: 'Source', type: 'object', properties: { values: { type: 'array', items: { type: 'integer' } } } };
    const target: JsonSchema = { title: 'Target', type: 'object', properties: { values: { type: 'array', items: { type: 'integer' } } } };
    const fixture: MappingCase = {
      name: 'Functoid loop options',
      source: 'JSON loop options',
      sourceSchema: schema,
      targetSchema: target,
      input: { values: [1, 2, 3, 4] },
      expected: {},
      links: [{ from: ['values', 'Item'], to: ['values', 'Item'] }],
      calls: [{ id: 'loop', fid: 424, inputs: [{ path: ['values'] }], to: ['values'] }],
    };
    const sourceTree = parseSchema(schema, 'source');
    const targetTree = parseSchema(target, 'target');
    const map = createMap(fixture, sourceTree, targetTree);
    map.pages[0].functoids[0].loopOptions = { skip: 1, take: 2, reverse: true };
    const serializer = new BtmSerializer();
    const reopened = serializer.deserialize(serializer.serialize(map));
    expect(reopened.pages[0].functoids[0].loopOptions).toEqual({ skip: 1, take: 2, reverse: true });
    const { LiquidCompiler } = await import('../src/compiler/liquid/liquidCompiler');
    const compiled = new LiquidCompiler().compile(reopened, sourceTree, targetTree);
    expect(compiled.success, JSON.stringify(compiled.errors)).toBe(true);
    expect(await worker!.render(compiled.liquid!, fixture.input)).toEqual({ values: [3, 2] });
  }, 60_000);

  test('omit when empty preserves false and zero', async () => {
    const properties: Record<string, JsonSchema> = { flag: { type: 'boolean' }, count: { type: 'integer' } };
    const sourceSchema: JsonSchema = { title: 'Source', type: 'object', properties };
    const targetSchema: JsonSchema = { title: 'Target', type: 'object', properties };
    const fixture: MappingCase = {
      name: 'False and zero',
      source: 'JSON link options',
      sourceSchema,
      targetSchema,
      input: { flag: false, count: 0 },
      expected: { flag: false, count: 0 },
      links: [
        { from: ['flag'], to: ['flag'] },
        { from: ['count'], to: ['count'] },
      ],
    };
    const sourceTree = parseSchema(sourceSchema, 'source');
    const targetTree = parseSchema(targetSchema, 'target');
    const map = createMap(fixture, sourceTree, targetTree);
    for (const link of map.pages[0].links) {
      link.jsonOptions = { omitWhenEmpty: true };
    }
    const { LiquidCompiler } = await import('../src/compiler/liquid/liquidCompiler');
    const compiled = new LiquidCompiler().compile(map, sourceTree, targetTree);
    expect(compiled.success, JSON.stringify(compiled.errors)).toBe(true);
    expect(await worker!.render(compiled.liquid!, fixture.input)).toEqual(fixture.expected);
  }, 60_000);

  test('preloaded external schemas retain internal references for real-worker source validation', async () => {
    // Keep temporary workspace files inside the project and remove them even on failure.
    const workspace = mkdtempSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'dotliquid-workspace-'));
    try {
      const schemas = path.join(workspace, 'project with space', 'Schemas');
      mkdirSync(schemas, { recursive: true });
      const sourcePath = path.join(schemas, 'source.schema.json');
      const dependencyPath = path.join(schemas, 'person.schema.json');
      const sourceContent = JSON.stringify({
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        title: 'Source',
        type: 'object',
        properties: { profile: { $ref: 'person.schema.json#/$defs/Person' } },
        required: ['profile'],
      });
      writeFileSync(sourcePath, sourceContent, 'utf8');
      writeFileSync(
        dependencyPath,
        JSON.stringify({
          $schema: 'https://json-schema.org/draft/2020-12/schema',
          $defs: {
            Person: { type: 'object', properties: { name: { $ref: '#/$defs/Name' } }, required: ['name'] },
            Name: { type: 'string', minLength: 3 },
          },
        }),
        'utf8'
      );
      const targetSchema: JsonSchema = {
        title: 'Target',
        type: 'object',
        properties: { name: { type: 'string' } },
        required: ['name'],
      };
      const importedSchemas = collectJsonSchemaImports(sourceContent, sourcePath, schemas);
      const sourceTree = new JsonSchemaParser().parse(sourceContent, sourcePath, importedSchemas);
      const targetTree = parseSchema(targetSchema, 'target');
      const fixture: MappingCase = {
        name: 'External references with internal definitions',
        source: 'JSON Schema workspace bundling integration (not an upstream DotLiquid test)',
        sourceSchema: JSON.parse(sourceContent) as JsonSchema,
        targetSchema,
        input: { profile: { name: 'Ada' } },
        expected: { name: 'Ada' },
        links: [{ from: ['profile', 'name'], to: ['name'] }],
      };
      const map = createMap(fixture, sourceTree, targetTree);
      const { LiquidCompiler } = await import('../src/compiler/liquid/liquidCompiler');
      const compiled = new LiquidCompiler().compile(map, sourceTree, targetTree);
      expect(compiled.success, JSON.stringify(compiled.errors)).toBe(true);
      expect(compiled.errors).toEqual([]);
      expect(typeof compiled.liquid).toBe('string');
      const sourceSchema = JSON.parse(sourceContent) as JsonSchema;
      const schemaDocuments = {
        sourceSchemaBaseUri: pathToFileURL(sourcePath).href,
        sourceSchemaDocuments: toJsonSchemaDocumentUris(importedSchemas),
      };
      expect(await worker!.render(compiled.liquid!, fixture.input, sourceSchema, targetSchema, schemaDocuments)).toEqual(fixture.expected);
      await expect(
        worker!.render(compiled.liquid!, { profile: { name: 'Al' } }, sourceSchema, targetSchema, schemaDocuments)
      ).rejects.toThrow(/Input JSON does not match the source schema[\s\S]*minLength/i);
      // The dependency still exists on disk. A successful render here would
      // mean the worker fetched a file rather than using only preloaded docs.
      await expect(
        worker!.render(compiled.liquid!, fixture.input, sourceSchema, targetSchema, { ...schemaDocuments, sourceSchemaDocuments: {} })
      ).rejects.toThrow(/source.*schema|reference|resolv/i);
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  }, 60_000);

  test.each(mappingCases)(
    'JSON Schema → BTM → Liquid → parsed JSON: $name',
    async (fixture) => {
      const sourceTree = parseSchema(fixture.sourceSchema, 'source');
      const targetTree = parseSchema(fixture.targetSchema, 'target');
      const map = createMap(fixture, sourceTree, targetTree);
      const { LiquidCompiler } = await import('../src/compiler/liquid/liquidCompiler');
      const compiled = new LiquidCompiler().compile(map, sourceTree, targetTree);

      expect(compiled.success, `${fixture.source}: ${JSON.stringify(compiled.errors)}`).toBe(true);
      expect(compiled.errors).toEqual([]);
      expect(typeof compiled.liquid).toBe('string');
      // A JSON/JsonEscape filter would be a custom host extension, not DotLiquid 2.0.361.
      expect(compiled.liquid).not.toMatch(/\|\s*Json(?:Escape)?\b/i);
      expect(await worker!.render(compiled.liquid as string, fixture.input, fixture.sourceSchema, fixture.targetSchema)).toEqual(
        fixture.expected
      );
    },
    60_000
  );
});

describe('Liquid compiler unsupported functoid diagnostics', () => {
  test.each([
    { name: 'dynamic', input: { path: ['places'] } },
    { name: 'fractional', input: { constant: '1.5' } },
    { name: 'out of range', input: { constant: '13' } },
  ])('Round rejects $name decimal places instead of silently rounding incorrectly', async ({ input }) => {
    const fixture: MappingCase = {
      name: 'Invalid Round places',
      source: 'JSON mapping design §7.4',
      sourceSchema: { title: 'Source', type: 'object', properties: { value: { type: 'number' }, places: { type: 'integer' } } },
      targetSchema: { title: 'Target', type: 'object', properties: { result: { type: 'number' } } },
      input: {},
      expected: {},
      calls: [{ id: 'round', fid: 116, inputs: [{ path: ['value'] }, input], to: ['result'] }],
    };
    const sourceTree = parseSchema(fixture.sourceSchema, 'source');
    const targetTree = parseSchema(fixture.targetSchema, 'target');
    const { LiquidCompiler } = await import('../src/compiler/liquid/liquidCompiler');
    const result = new LiquidCompiler().compile(createMap(fixture, sourceTree, targetTree), sourceTree, targetTree);
    expect(result.success).toBe(false);
    expect(result.functoidPreviews).toBeUndefined();
    expect(result.errors).toContainEqual(
      expect.objectContaining({
        pageId: 'page1',
        elementId: 'round',
        targetPath: '/Target/result',
        message: expect.stringMatching(/constant integer between -12 and 12/),
      })
    );
  });

  test.each([
    { id: 9150, sourceItem: { type: 'string' }, targetItem: { type: 'integer' }, input: { path: ['text'] }, reason: /incompatible/ },
    {
      id: 9151,
      sourceItem: { type: ['string', 'null'] },
      targetItem: { type: 'string' },
      input: { path: ['values'] },
      reason: /nullable items/,
    },
    { id: 9152, sourceItem: { type: 'integer' }, targetItem: { type: 'integer' }, input: { path: ['values'] }, reason: /numeric types/ },
  ])('computed array $id diagnoses unsafe target or sort types', async ({ id, sourceItem, targetItem, input, reason }) => {
    const fixture: MappingCase = {
      name: 'Unsafe computed array',
      source: 'JSON mapping design §7.5',
      sourceSchema: {
        title: 'Source',
        type: 'object',
        properties: { text: { type: 'string' }, values: { type: 'array', items: sourceItem } },
      },
      targetSchema: { title: 'Target', type: 'object', properties: { result: { type: 'array', items: targetItem } } },
      input: {},
      expected: {},
      calls: [{ id: 'array', fid: id, inputs: id === 9150 ? [input, { constant: ',' }] : [input], to: ['result'] }],
    };
    const sourceTree = parseSchema(fixture.sourceSchema, 'source');
    const targetTree = parseSchema(fixture.targetSchema, 'target');
    const { LiquidCompiler } = await import('../src/compiler/liquid/liquidCompiler');
    const result = new LiquidCompiler().compile(createMap(fixture, sourceTree, targetTree), sourceTree, targetTree);
    expect(result.success).toBe(false);
    expect(result.errors).toContainEqual(expect.objectContaining({ elementId: 'array', message: expect.stringMatching(reason) }));
  });

  test('previews contain only a unique actual computation fragment from the compiled template', async () => {
    const fixture: MappingCase = {
      name: 'Preview',
      source: 'compiler source fragments',
      sourceSchema: { title: 'Source', type: 'object', properties: { value: { type: 'string' } } },
      targetSchema: { title: 'Target', type: 'object', properties: { a: { type: 'string' }, b: { type: 'string' } } },
      input: {},
      expected: {},
      calls: [{ id: 'uppercase', fid: 107, inputs: [{ path: ['value'] }], to: ['a'] }],
    };
    const sourceTree = parseSchema(fixture.sourceSchema, 'source');
    const targetTree = parseSchema(fixture.targetSchema, 'target');
    const map = createMap(fixture, sourceTree, targetTree);
    const { LiquidCompiler } = await import('../src/compiler/liquid/liquidCompiler');
    const single = new LiquidCompiler().compile(map, sourceTree, targetTree);
    expect(single.success, JSON.stringify(single.errors)).toBe(true);
    expect(single.functoidPreviews).toEqual([
      expect.objectContaining({ pageId: 'page1', elementId: 'uppercase', fragment: expect.any(String) }),
    ]);
    expect(single.liquid).toContain(single.functoidPreviews![0].fragment);
    map.pages[0].links.push({
      ...map.pages[0].links.find((link) => link.id === 'uppercase-out')!,
      id: 'second-out',
      targetId: '/Target/b',
      targetPath: '/Target/b',
    });
    map.pages[0].functoids[0].outputLinks.push('second-out');
    const ambiguous = new LiquidCompiler().compile(map, sourceTree, targetTree);
    expect(ambiguous.success, JSON.stringify(ambiguous.errors)).toBe(true);
    expect(ambiguous.functoidPreviews).toEqual([]);
  });

  test('Value Changed outside a loop reports its page, instance and target', async () => {
    const fixture: MappingCase = {
      name: 'Change outside loop',
      source: 'JSON mapping design §7.5.2',
      sourceSchema: { title: 'Source', type: 'object', properties: { value: { type: 'string' } } },
      targetSchema: { title: 'Target', type: 'object', properties: { result: { type: 'boolean' } } },
      input: {},
      expected: {},
      calls: [{ id: 'outside', fid: 9126, inputs: [{ path: ['value'] }], to: ['result'] }],
    };
    const sourceTree = parseSchema(fixture.sourceSchema, 'source');
    const targetTree = parseSchema(fixture.targetSchema, 'target');
    const { LiquidCompiler } = await import('../src/compiler/liquid/liquidCompiler');
    const result = new LiquidCompiler().compile(createMap(fixture, sourceTree, targetTree), sourceTree, targetTree);
    expect(result.success).toBe(false);
    expect(result.errors).toContainEqual(
      expect.objectContaining({
        pageId: 'page1',
        elementId: 'outside',
        targetPath: '/Target/result',
        message: expect.stringMatching(/mapped array loop/),
      })
    );
  });

  test('unsafe constant math does not bypass unsupported diagnostics', async () => {
    const fixture: MappingCase = {
      name: 'Unsafe constants',
      source: 'JSON mapping design §7.2',
      sourceSchema: { title: 'Source', type: 'object', properties: {} },
      targetSchema: { title: 'Target', type: 'object', properties: { root: { type: 'number' }, converted: { type: 'string' } } },
      input: {},
      expected: {},
      calls: [
        { id: 'negative-root', fid: 117, inputs: [{ constant: '-1' }], to: ['root'] },
        { id: 'invalid-char', fid: 126, inputs: [{ constant: '999999999' }], to: ['converted'] },
      ],
    };
    const sourceTree = parseSchema(fixture.sourceSchema, 'source');
    const targetTree = parseSchema(fixture.targetSchema, 'target');
    const { LiquidCompiler } = await import('../src/compiler/liquid/liquidCompiler');
    const result = new LiquidCompiler().compile(createMap(fixture, sourceTree, targetTree), sourceTree, targetTree);
    expect(result.success).toBe(false);
    expect(result.errors.map((error) => error.elementId)).toEqual(expect.arrayContaining(['negative-root', 'invalid-char']));
  });

  test('invalid JSON link options report the affected link and target', async () => {
    const schema: JsonSchema = { title: 'Source', type: 'object', properties: { value: { type: 'string' } } };
    const target: JsonSchema = { title: 'Target', type: 'object', properties: { value: { type: 'string' } } };
    const fixture: MappingCase = {
      name: 'Invalid options',
      source: 'JSON link options',
      sourceSchema: schema,
      targetSchema: target,
      input: {},
      expected: {},
      links: [{ from: ['value'], to: ['value'] }],
    };
    const sourceTree = parseSchema(schema, 'source');
    const targetTree = parseSchema(target, 'target');
    const map = createMap(fixture, sourceTree, targetTree);
    map.pages[0].links[0].jsonOptions = { nullWhenMissing: true, skip: -1 };
    const { LiquidCompiler } = await import('../src/compiler/liquid/liquidCompiler');
    const result = new LiquidCompiler().compile(map, sourceTree, targetTree);
    expect(result.success).toBe(false);
    expect(result.errors).toContainEqual(
      expect.objectContaining({ elementId: 'link-0', targetPath: '/Target/value', message: expect.stringMatching(/nullable target/) })
    );
    map.pages[0].links[0].jsonOptions = { skip: -1 };
    expect(new LiquidCompiler().compile(map, sourceTree, targetTree).errors).toContainEqual(
      expect.objectContaining({ elementId: 'link-0', message: expect.stringMatching(/source-array to target-array/) })
    );
  });

  test('rejects every unsupported nonconstant functoid with page and instance identity', async () => {
    const fixture: MappingCase = {
      name: 'Unsupported dynamic calls',
      source: 'JSON mapping design §7.4.2 (not an upstream DotLiquid test)',
      sourceSchema: { title: 'Source', type: 'object', properties: { value: { type: 'number' }, query: { type: 'string' } } },
      targetSchema: { title: 'Target', type: 'object', properties: { root: { type: 'number' }, selected: { type: 'string' } } },
      input: { value: 9, query: '/x' },
      expected: {},
      calls: [
        { id: 'sqrt-dynamic', fid: 117, inputs: [{ path: ['value'] }], to: ['root'] },
        { id: 'xpath-dynamic', fid: 702, inputs: [{ path: ['query'] }], to: ['selected'] },
      ],
    };
    const sourceTree = parseSchema(fixture.sourceSchema, 'source');
    const targetTree = parseSchema(fixture.targetSchema, 'target');
    const { LiquidCompiler } = await import('../src/compiler/liquid/liquidCompiler');
    const compiled = new LiquidCompiler().compile(createMap(fixture, sourceTree, targetTree), sourceTree, targetTree);

    expect(compiled.success).toBe(false);
    expect(compiled.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ pageId: 'page1', elementId: 'sqrt-dynamic', message: expect.stringMatching(/square root|117/i) }),
        expect.objectContaining({ pageId: 'page1', elementId: 'xpath-dynamic', message: expect.stringMatching(/xpath|702/i) }),
      ])
    );
    for (const [id, target] of [
      ['sqrt-dynamic', '/Target/root'],
      ['xpath-dynamic', '/Target/selected'],
    ]) {
      const error = compiled.errors.find((item) => item.elementId === id)!;
      const targetPath = (error as typeof error & { targetPath?: string }).targetPath ?? '';
      expect(`${error.message} ${targetPath}`, `diagnostic for ${id} should identify its target node`).toContain(target);
    }
    expect(compiled.liquid ?? '').toBe('');
  });
});
