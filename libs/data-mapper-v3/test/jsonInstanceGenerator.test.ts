import { describe, expect, test } from 'vitest';
import { JsonSchemaParser } from '../src/schema/json/jsonSchemaParser';
import { JsonInstanceGenerator } from '../src/schema/json/jsonInstanceGenerator';
import { SchemaParser } from '../src/schema/schemaParser';

const parser = new JsonSchemaParser();
const generator = new JsonInstanceGenerator();

describe('JSON instance generation', () => {
  test('uses typed examples, defaults, enums and format samples in nested arrays', () => {
    const schema = `{
      "title":"Order","type":"object","additionalProperties":false,
      "properties":{
        "label":{"type":"string","examples":["example"],"default":"default","enum":["example","default"]},
        "quantity":{"type":"integer","default":4},
        "active":{"type":"boolean","enum":[true]},
        "optional":{"type":["null","string"],"default":null},
        "when":{"type":"string","format":"date-time"},
        "tags":{"type":"array","minItems":2,"items":{"type":"string","enum":["tag"]}},
        "rows":{"type":"array","items":{"type":"object","examples":[{"id":7}],"additionalProperties":false,"properties":{"id":{"type":"integer"}}}},
        "matrix":{"type":"array","items":{"type":"array","items":{"type":"boolean"}}},
        "none":{"type":"array","maxItems":0,"items":{"type":"integer"}},
        "__proto__":{"type":"string","default":"safe"}
      }
    }`;
    const instance = JSON.parse(generator.generate(parser.parse(schema, 'order.json')));
    expect(instance).toMatchObject({
      label: 'example',
      quantity: 4,
      active: true,
      optional: null,
      when: '2000-01-01T00:00:00Z',
      tags: ['tag', 'tag'],
      rows: [{ id: 7 }],
      matrix: [[false]],
      none: [],
    });
    expect(Object.prototype.hasOwnProperty.call(instance, '__proto__')).toBe(true);
    expect(instance.__proto__).toBe('safe');
    const overridden = JSON.parse(generator.generate(parser.parse(schema, 'order.json'), { '/Order/rows/id': '2' }));
    expect(overridden.rows).toEqual([{ id: 2 }]);
  });

  test('generates root primitive arrays and validates typed path overrides', () => {
    const tree = parser.parse('{"title":"Numbers","type":"array","minItems":2,"items":{"type":"integer","minimum":3}}', 'numbers.json');
    expect(JSON.parse(generator.generate(tree, { '/Numbers/Item': '7' }))).toEqual([7, 7]);
    expect(() => generator.generate(tree, { '/Numbers/Item': '2' })).toThrow(/does not satisfy/);
    expect(() => generator.generate(tree, { '/Numbers/missing': '7' })).toThrow(/Unresolved/);
  });

  test('skips invalid defaults and samples and honors numeric and string bounds', () => {
    const schema = {
      type: 'object',
      additionalProperties: false,
      properties: {
        text: { type: 'string', examples: ['x'], default: 'y', minLength: 3, maxLength: 4 },
        number: { type: 'number', exclusiveMinimum: 2, maximum: 3 },
        date: { type: 'string', format: 'date', examples: ['2023-02-31'] },
      },
    };
    const value = JSON.parse(generator.generate(parser.parse(JSON.stringify(schema), 'sample.json')));
    expect(value.text.length).toBeGreaterThanOrEqual(3);
    expect(value.text.length).toBeLessThanOrEqual(4);
    expect(value.number).toBeGreaterThan(2);
    expect(value.number).toBeLessThanOrEqual(3);
    expect(value.date).toBe('2000-01-01');
  });

  test('rejects constraints that cannot be sampled safely instead of emitting invalid JSON', () => {
    const patterned = parser.parse('{"type":"string","pattern":"^(a+)+$"}', 'pattern.json');
    expect(() => generator.generate(patterned)).toThrow(/pattern constraint/);
    const unrecognizedFormat = parser.parse('{"type":"string","format":"custom-code"}', 'format.json');
    expect(() => generator.generate(unrecognizedFormat)).toThrow(/unsupported format/);
    const hugeArray = parser.parse('{"type":"array","minItems":101,"items":{"type":"string"}}', 'huge.json');
    expect(() => generator.generate(hugeArray)).toThrow(/more than 100/);
    const xsd = new SchemaParser().parse(
      '<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema"><xs:element name="R" type="xs:string"/></xs:schema>',
      'r.xsd'
    );
    expect(() => generator.generate(xsd)).toThrow(/JSON Schema tree/);
  });
});
