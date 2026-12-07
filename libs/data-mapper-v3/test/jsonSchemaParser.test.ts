import { describe, expect, test } from 'vitest';
import { JsonSchemaParser } from '../src/schema/json/jsonSchemaParser';
import { escapeJsonSchemaPathSegment, splitJsonSchemaPath } from '../src/schema/json/jsonSchemaPath';
import { SchemaLoader } from '../src/schema/schemaLoader';
import { SchemaParser } from '../src/schema/schemaParser';
import { SchemaPathResolver } from '../src/schema/schemaPathResolver';

const parser = new JsonSchemaParser();

describe('JSON Schema trees', () => {
  test('keeps saved root names stable and otherwise prefers the schema title to the filename', () => {
    const schema = JSON.stringify({ title: 'Order', type: 'object', properties: { id: { type: 'string' } } });
    expect(parser.parse(schema, 'Schemas/order.schema.json').rootElement.path).toBe('/Order');
    expect(parser.parse(schema, 'Schemas/order.schema.json', undefined, 'Saved/Root').rootElement.path).toBe('/Saved\\/Root');
    expect(parser.parse('{"type":"object"}', 'Schemas/order.schema.json').rootElement.path).toBe('/order.schema');
  });

  test('preserves ordered exact names and nested, primitive, nullable array metadata', () => {
    const schema = `{
      "$schema":"http://json-schema.org/draft-07/schema#",
      "title":"Order", "type":"object", "additionalProperties":false,
      "required":["2","items"],
      "properties":{
        "2":{"type":"string"}, "1":{"type":"boolean"},
        "first name":{"type":"string","format":"date-time"},
        "@id":{"type":["integer","null"]},
        "a/b~[1]\\\\":{"type":"boolean"},
        "items":{"type":"array","minItems":1,"items":{
          "type":"object","additionalProperties":false,"required":["sku"],
          "properties":{
            "sku":{"type":"string"},
            "prices":{"type":"array","items":{"type":"array","items":{"type":["number","null"]}}}
          }
        }},
        "tags":{"type":"array","maxItems":1,"items":{"type":"string","enum":["red","blue"]}}
      }
    }`;
    const tree = parser.parse(schema, 'Schemas/order.schema.json');
    const children = tree.rootElement.children;
    expect(tree.sourceFormat).toBe('jsonSchema');
    expect(tree.jsonSchemaDialect).toBe('http://json-schema.org/draft-07/schema#');
    expect(children.map((node) => node.name)).toEqual(['2', '1', 'first name', '@id', 'a/b~[1]\\', 'items', 'tags']);
    expect(children[0]).toMatchObject({ minOccurs: 1, isOptional: false, dataType: 'string', json: { required: true } });
    expect(children[2].json).toMatchObject({ format: 'date-time', accessPath: ['first name'] });
    expect(children[3]).toMatchObject({ dataType: 'integer', nillable: true, minOccurs: 0 });
    expect(children[4].json?.pointer).toBe('/properties/a~1b~0[1]\\');
    expect(splitJsonSchemaPath(children[4].path)).toEqual(['Order', 'a/b~[1]\\']);
    expect(new SchemaPathResolver(tree).require(children[4].path).node.name).toBe('a/b~[1]\\');
    const items = children[5];
    expect(items).toMatchObject({ maxOccurs: 'unbounded', json: { jsonType: 'array', itemType: 'object', minItems: 1 } });
    expect(items.children.map((node) => node.name)).toEqual(['sku', 'prices']);
    expect(items.children[0].json).toMatchObject({ accessPath: ['sku'], required: true });
    const outer = items.children[1];
    const inner = outer.children[0];
    const value = inner.children[0];
    expect(inner).toMatchObject({ name: 'Item', maxOccurs: 'unbounded', json: { jsonType: 'array', isArrayItem: true, accessPath: [] } });
    expect(value).toMatchObject({
      name: 'Item',
      maxOccurs: 1,
      dataType: 'decimal',
      json: { jsonType: 'number', nullable: true, isArrayItem: true, accessPath: [] },
    });
    expect(children[6].json).toMatchObject({ jsonType: 'array', itemType: 'string', maxItems: 1 });
    expect(children[6].children[0].restrictions?.enumeration).toEqual(['red', 'blue']);
    expect(parser.parse(schema, 'Schemas/order.schema.json')).toEqual(tree);
  });

  test.each(['object', 'string', 'array'])('creates a root array wrapper and repeating %s item', (itemType) => {
    const item =
      itemType === 'object'
        ? { type: 'object', properties: { id: { type: 'integer' } } }
        : itemType === 'array'
          ? { type: 'array', items: { type: 'boolean' } }
          : { type: 'string' };
    const tree = parser.parse(JSON.stringify({ title: 'Root', type: 'array', items: item }), 'root.json');
    expect(tree.rootElement).toMatchObject({ path: '/Root', maxOccurs: 1, json: { jsonType: 'array', itemType } });
    expect(tree.rootElement.children[0]).toMatchObject({
      name: 'Item',
      path: '/Root/Item',
      maxOccurs: 'unbounded',
      json: { jsonType: itemType, isArrayItem: true, accessPath: [] },
    });

    expect(tree.rootElement.children[0].instancePath).not.toBe(tree.rootElement.instancePath);
    if (itemType === 'array') {
      expect(tree.rootElement.children[0].children[0].json).toMatchObject({ jsonType: 'boolean', isArrayItem: true, accessPath: [] });
    }
  });

  test('distinguishes a nullable required array from its nullable object items', () => {
    const schema = {
      type: 'object',
      required: ['items'],
      properties: {
        items: { type: ['array', 'null'], items: { type: ['object', 'null'], properties: { value: { type: 'string' } } } },
      },
    };
    const items = parser.parse(JSON.stringify(schema), 'order.json').rootElement.children[0];
    expect(items).toMatchObject({
      minOccurs: 1,
      nillable: true,
      json: { jsonType: 'array', required: true, nullable: true, itemType: 'object', itemNullable: true },
    });
    expect(items.children[0].json).toMatchObject({ accessPath: ['value'], required: false });
  });

  test('resolves escaped local pointers and merges allOf properties and required sets', () => {
    const schema = {
      type: 'object',
      allOf: [
        { $ref: '#/$defs/A~1B~0' },
        { properties: { id: { type: 'string', maxLength: 10 }, count: { type: 'integer' } }, required: ['count'] },
      ],
      $defs: {
        'A/B~': { type: 'object', properties: { id: { type: 'string', minLength: 2 } }, required: ['id'] },
      },
    };
    const tree = parser.parse(JSON.stringify(schema), 'order.json', undefined, 'PersistedRoot');
    expect(tree.rootElement.path).toBe('/PersistedRoot');
    expect(tree.rootElement.children.map((child) => child.name)).toEqual(['id', 'count']);
    expect(tree.rootElement.children[0]).toMatchObject({ minOccurs: 1, restrictions: { minLength: 2, maxLength: 10 } });
    expect(tree.rootElement.children[1].json?.required).toBe(true);
  });

  test('resolves preloaded relative imports within Schemas and never fetches other paths', () => {
    const file = 'C:\\work\\Schemas\\nested\\order.json';
    const imports = new Map([
      ['C:\\work\\Schemas\\types.json', JSON.stringify({ $defs: { Value: { type: 'string' } } })],
      ['C:\\work\\other.json', JSON.stringify({ type: 'boolean' })],
    ]);
    const content = JSON.stringify({ title: 'Root', type: 'object', properties: { value: { $ref: '../types.json#/$defs/Value' } } });
    const value = parser.parse(content, file, imports).rootElement.children[0];
    expect(value).toMatchObject({ dataType: 'string', json: { pointer: '/properties/value' } });
    for (const reference of ['../../other.json', '%2e%2e/%2e%2e/other.json', 'https://example.test/a.json', 'file:///secret']) {
      expect(() => parser.parse(JSON.stringify({ $ref: reference }), file, imports)).toThrow(/workspace|relative/);
    }
    expect(() => parser.parse(JSON.stringify({ $ref: '../missing.json' }), file, imports)).toThrow(/Could not resolve/);
  });

  test('bounds depth and detects unsupported base identifiers, anchors and duplicate JSON keys', () => {
    const deep = `${'{"type":"array","items":'.repeat(260)}{"type":"string"}${'}'.repeat(260)}`;
    expect(() => parser.parse(deep, 'deep.json')).toThrow(/depth/);
    expect(() => parser.parse('{"type":"object","type":"string"}', 'duplicate.json')).toThrow(/Duplicate/);
    expect(() => parser.parse('{"type":{"nested":1},"type":"string"}', 'duplicate.json')).toThrow(/Duplicate/);
    expect(() => parser.parse('{"$ref":"#named"}', 'anchor.json')).toThrow(/anchor/);
    expect(() => parser.parse('{"$id":"https://example.test/a.json","$ref":"other.json"}', 'Schemas/root.json')).toThrow(/base identifier/);
  });

  test('keeps escaped paths reversible, including empty and XML-looking property names', () => {
    const names = ['', 'a/b', 'a\\b', '[1]', '~', '<Sequence>', '@id', '__proto__'];
    for (const name of names) {
      const path = `/Root/${escapeJsonSchemaPathSegment(name)}`;
      expect(splitJsonSchemaPath(path)).toEqual(['Root', name]);
    }
    const tree = parser.parse('{"type":"object","properties":{"":{"type":"string"},"__proto__":{"type":"boolean"}}}', 'root.json');
    expect(tree.rootElement.children.map((child) => [child.name, child.json?.propertyName])).toEqual([
      ['', ''],
      ['__proto__', '__proto__'],
    ]);
    const resolver = new SchemaPathResolver(tree);
    expect(resolver.require(tree.rootElement.children[0].path).node.name).toBe('');
    expect(resolver.require(tree.rootElement.children[1].path).node.name).toBe('__proto__');
    expect(() => splitJsonSchemaPath('/Root/bad\\q')).toThrow(/Invalid escape/);
  });

  test.each([
    'http://json-schema.org/draft-04/schema#',
    'http://json-schema.org/draft-06/schema#',
    'http://json-schema.org/draft-07/schema#',
    'https://json-schema.org/draft/2019-09/schema',
    'https://json-schema.org/draft/2020-12/schema',
  ])('accepts supported dialect %s and preserves const and enum values', (dialect) => {
    const schema = {
      $schema: dialect,
      type: 'object',
      properties: {
        code: { type: 'string', const: 'A' },
        count: { type: 'integer', enum: [0, 2] },
        present: { type: ['boolean', 'null'] },
      },
    };
    const tree = parser.parse(JSON.stringify(schema), 'schema.json');
    expect(tree.jsonSchemaDialect).toBe(dialect);
    expect(tree.rootElement.children[0]).toMatchObject({ fixedValue: 'A', json: { constValue: 'A' } });
    expect(tree.rootElement.children[1].json?.enumValues).toEqual([0, 2]);
    expect(tree.rootElement.children[2].json).toMatchObject({ jsonType: 'boolean', nullable: true });
  });

  test('loads 2020-12 schemas with dependentRequired and reports the static-tree limitation', () => {
    const schema = JSON.stringify({
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      type: 'object',
      properties: {
        postOfficeBox: { type: 'string' },
        streetAddress: { type: 'string' },
      },
      dependentRequired: { postOfficeBox: ['streetAddress'] },
    });

    const tree = parser.parse(schema, 'Schemas/jsonschema2.json');

    expect(tree.rootElement.children.map(({ name }) => name)).toEqual(['postOfficeBox', 'streetAddress']);
    expect(tree.diagnostics).toContainEqual(
      expect.objectContaining({ severity: 'warning', message: expect.stringContaining('not shown as static required fields') })
    );
  });

  test.each([
    [
      'recursive references',
      { $defs: { node: { type: 'object', properties: { next: { $ref: '#/$defs/node' } } } }, $ref: '#/$defs/node' },
      /recursive/,
    ],
    ['oneOf', { oneOf: [{ type: 'string' }, { type: 'integer' }] }, /oneOf/],
    ['anyOf', { anyOf: [{ type: 'string' }] }, /anyOf/],
    ['dynamic references', { $dynamicRef: '#node' }, /\$dynamicRef/],
    ['OpenAPI nullable', { type: 'string', nullable: true }, /nullable/],
    ['custom vocabularies', { type: 'string', $vocabulary: { 'https://example.test/vocab': true } }, /\$vocabulary/],
    ['invalid schema id', { type: 'string', $id: 42 }, /\$id/],
    ['untyped values', { properties: { a: { type: 'string' } } }, /representable type/],
    ['heterogeneous types', { type: ['string', 'integer'] }, /representable type/],
    ['tuples', { type: 'array', items: [{ type: 'string' }] }, /tuple/],
    ['untyped items', { type: 'array' }, /items/],
    ['pattern properties', { type: 'object', patternProperties: { '^a': { type: 'string' } } }, /patternProperties/],
    ['typed additional properties', { type: 'object', additionalProperties: { type: 'string' } }, /additionalProperties/],
    ['unknown required field', { type: 'object', required: ['missing'] }, /required property/],
    [
      'closed allOf boundary',
      {
        allOf: [
          { type: 'object', properties: { a: { type: 'string' } }, additionalProperties: false },
          { properties: { b: { type: 'string' } } },
        ],
      },
      /additionalProperties/,
    ],
    ['unsafe root names', { title: 'bad\u0001', type: 'string' }, /cannot be persisted/],
  ])('rejects %s instead of silently constructing an incorrect tree', (_label, schema, error) => {
    expect(() => parser.parse(JSON.stringify(schema), 'root.json')).toThrow(error);
  });

  test('exposes diagnostics for open objects and keeps XSD dispatch unchanged', () => {
    const tree = parser.parse('{"type":"object","properties":{"id":{"type":"string"}}}', 'root.json');
    expect(tree.rootElement.json?.additionalProperties).toBe(true);
    expect(tree.diagnostics?.[0].message).toMatch(/not individually linkable/);
    const xsd = '<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema"><xs:element name="R" type="xs:string"/></xs:schema>';
    const loader = new SchemaLoader();
    expect(loader.parse(xsd, 'root.xsd')).toEqual(new SchemaParser().parse(xsd, 'root.xsd'));
    expect(loader.parse('{"type":"boolean"}', 'schema', undefined, 'Explicit', 'jsonSchema').rootElement.name).toBe('Explicit');
    expect(loader.detectFormat('{"type":"string"}', 'schema')).toBe('jsonSchema');
    expect(loader.detectFormat(xsd, 'schema')).toBe('xsd');
  });
});
