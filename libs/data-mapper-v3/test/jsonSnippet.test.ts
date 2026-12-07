import { describe, expect, it } from 'vitest';
import { LiquidCompiler } from '../src/compiler/liquid/liquidCompiler';
import { FunctoidRegistry } from '../src/functoids';
import { DEFAULT_MAP_OPTIONS, LinkEndpointType, ParameterType, type MapDocument } from '../src/model/mapModel';
import type { FunctoidSummary } from '../src/protocol/mapEditorProtocol';
import { JsonSchemaParser } from '../src/schema/json/jsonSchemaParser';
import { createMapperSnippet, mapperSnippets, type MapperSnippetId } from '../webview/src/components/mapperSnippets';
import { LiquidWorker } from './fixtures/dotliquidWorker';

describe('iteration palette snippets', () => {
  it.each([
    { id: 'firstIteration' as MapperSnippetId, type: 'boolean', expected: [true, false, false] },
    { id: 'zeroBasedIndex' as MapperSnippetId, type: 'integer', expected: [0, 1, 2] },
    { id: 'evenIteration' as MapperSnippetId, type: 'boolean', expected: [false, true, false] },
  ])(
    'creates a working $id chain',
    async ({ id, type, expected }) => {
      const source = new JsonSchemaParser().parse(
        JSON.stringify({
          title: 'Source',
          type: 'object',
          required: ['items'],
          properties: { items: { type: 'array', items: { type: 'object', properties: { value: { type: 'integer' } } } } },
        }),
        'source.json'
      );
      const target = new JsonSchemaParser().parse(
        JSON.stringify({
          title: 'Target',
          type: 'object',
          required: ['lines'],
          properties: {
            lines: { type: 'array', items: { type: 'object', required: ['result'], properties: { result: { type } } } },
          },
        }),
        'target.json'
      );
      const registry = FunctoidRegistry.getInstance();
      const definition = mapperSnippets.find((item) => item.id === id)!;
      const functoids = definition.steps.map((step) => registry.getFunctoid(step.fid) as FunctoidSummary);
      const snippet = createMapperSnippet(definition, functoids, 80)!;
      const sourceArray = source.rootElement.children[0].path;
      const targetArray = target.rootElement.children[0].path;
      const targetField = target.rootElement.children[0].children[0].path;
      const iteration = snippet.functoids[0];
      const finalFunctoid = snippet.functoids.at(-1)!;
      const inputId = 'input';
      iteration.inputLinks.push(inputId);
      iteration.parameters.push({ index: 0, type: ParameterType.Link, value: inputId });
      finalFunctoid.outputLinks.push('output');
      const map: MapDocument = {
        name: 'Snippet',
        version: '1',
        sourceSchema: { location: 'source.json', format: 'jsonSchema' },
        targetSchema: { location: 'target.json', format: 'jsonSchema' },
        options: { ...DEFAULT_MAP_OPTIONS },
        pages: [
          {
            id: 'page',
            name: 'Page',
            functoids: snippet.functoids,
            links: [
              ...snippet.links,
              {
                id: 'loop',
                sourceId: sourceArray,
                sourcePath: sourceArray,
                sourceType: LinkEndpointType.SchemaNode,
                targetId: targetArray,
                targetPath: targetArray,
                targetType: LinkEndpointType.SchemaNode,
              },
              {
                id: inputId,
                sourceId: sourceArray,
                sourcePath: sourceArray,
                sourceType: LinkEndpointType.SchemaNode,
                targetId: iteration.id,
                targetType: LinkEndpointType.Functoid,
              },
              {
                id: 'output',
                sourceId: finalFunctoid.id,
                sourceType: LinkEndpointType.Functoid,
                targetId: targetField,
                targetPath: targetField,
                targetType: LinkEndpointType.SchemaNode,
              },
            ],
          },
        ],
      };
      const result = new LiquidCompiler().compile(map, source, target);
      expect(result.errors).toEqual([]);
      const worker = new LiquidWorker();
      try {
        await worker.start();
        expect(await worker.render(result.liquid!, { items: [{ value: 1 }, { value: 2 }, { value: 3 }] })).toEqual({
          lines: expected.map((value) => ({ result: value })),
        });
      } finally {
        await worker.close();
      }
    },
    60000
  );
});
