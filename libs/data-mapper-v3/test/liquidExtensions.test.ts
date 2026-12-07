import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  emitLiquidExtension,
  getLiquidExtensionUnsupportedReason,
  type LiquidExtensionOptions,
  type LiquidExtensionResult,
} from '../src/compiler/liquid/liquidExtensions';
import { jsonEscapedExpression, tag } from '../src/compiler/liquid/liquidSyntax';
import type { Json } from './fixtures/dotliquidCases';
import { LiquidWorker } from './fixtures/dotliquidWorker';

let counter = 0;
const nextTemp = (): string => `ext_${++counter}`;

function renderScalar(expression: string, valueType: 'string' | 'number' | 'boolean'): string {
  const value =
    valueType === 'string'
      ? `"{{ ${jsonEscapedExpression(expression)} }}"`
      : valueType === 'boolean'
        ? `${tag(`if ${expression} == true`)}true${tag('else')}false${tag('endif')}`
        : `{{ ${expression} }}`;
  return `${tag(`if ${expression} == nil`)}null${tag('else')}${value}${tag('endif')}`;
}

function renderResult(result: LiquidExtensionResult, itemType: 'string' | 'number' | 'boolean' = 'string'): string {
  const body =
    result.valueType === 'array'
      ? `[${tag(`for item in ${result.expression}`)}${renderScalar('item', itemType)}${tag('unless forloop.last')},${tag('endunless')}${tag('endfor')}]`
      : renderScalar(result.expression, result.valueType as 'string' | 'number' | 'boolean');
  return `${result.setup}${result.guard ? `${tag(`if ${result.guard}`)}${body}${tag('else')}null${tag('endif')}` : body}`;
}

describe('Liquid extensions with the actual DotLiquid 2.0.361 worker', () => {
  let worker: LiquidWorker;

  beforeAll(async () => {
    worker = new LiquidWorker();
    await worker.start();
  });

  afterAll(async () => {
    await worker?.close();
  });

  async function render(
    id: number,
    args: string[],
    input: Json,
    itemType?: 'string' | 'number' | 'boolean',
    options?: LiquidExtensionOptions
  ): Promise<Json> {
    const result = emitLiquidExtension(id, args, nextTemp, options);
    if (!result) {
      throw new Error(getLiquidExtensionUnsupportedReason(id, args, options) ?? `No Liquid extension for FID ${id}`);
    }
    return worker.render(renderResult(result, itemType), input);
  }

  test.each([9101, 9102])('FID %i treats regex metacharacters and replacement dollars literally', async (id) => {
    const needle = '\\.*+?^${}()|[]';
    const replacement = '$1 $& $$ \\ "\n café';
    const input = { text: `before${needle}middle${needle}after`, needle, replacement };
    const expected = id === 9101 ? `before${replacement}middle${replacement}after` : `before${replacement}middle${needle}after`;
    expect(await render(id, ['content.text', 'content.needle', 'content.replacement'], input)).toBe(expected);
  });

  test('replacement values containing Liquid delimiters remain data', async () => {
    const input = { text: '{{a}}{{b}}', needle: '{{', replacement: '{% "quoted" %}' };
    expect(await render(9101, ['content.text', 'content.needle', 'content.replacement'], input)).toBe('{% "quoted" %}a}}{% "quoted" %}b}}');
  });

  test.each<{ id: number; args: string[]; input: Json; expected: string }>([
    { id: 9103, args: ['content.text'], input: { text: '  a   b  ' }, expected: 'a   b' },
    { id: 9104, args: ['content.text'], input: { text: 'hELLO wORLD' }, expected: 'Hello World' },
    { id: 9105, args: ['content.text', 'content.length'], input: { text: 'abcdefgh', length: 5 }, expected: 'ab...' },
    {
      id: 9105,
      args: ['content.text', 'content.length', 'content.ellipsis'],
      input: { text: 'abcdefgh', length: 5, ellipsis: '!' },
      expected: 'abcd!',
    },
    { id: 9106, args: ['content.text', 'content.length'], input: { text: 'one two three', length: 2 }, expected: 'one two...' },
    { id: 9107, args: ['content.text'], input: { text: '<b>a</b> c' }, expected: 'a c' },
    { id: 9108, args: ['content.text'], input: { text: 'a\r\nb\nc' }, expected: 'abc' },
    { id: 9109, args: ['content.text'], input: { text: 'a\nb' }, expected: 'a<br />\nb' },
    { id: 9110, args: ['content.text'], input: { text: '<a&"' }, expected: '&lt;a&amp;&quot;' },
    { id: 9111, args: ['content.text'], input: { text: 'a b&c' }, expected: 'a+b%26c' },
    { id: 9112, args: ['content.text'], input: { text: 'a+b%26c' }, expected: 'a b&c' },
    { id: 9130, args: ['content.value', 'content.culture'], input: { value: 1234.5, culture: 'de-DE' }, expected: '1.234,50 €' },
    {
      id: 9140,
      args: ['content.value', 'content.format'],
      input: { value: '2024-02-28 10:15', format: 'dd/MM/yyyy HH:mm' },
      expected: '28/02/2024 10:15',
    },
  ])('FID $id uses the 2.0.361 built-in filter', async ({ id, args, input, expected }) => {
    expect(await render(id, args, input)).toBe(expected);
  });

  test.each([
    { id: 9120, input: { value: 'abc', search: 'bc' }, expected: true },
    { id: 9120, input: { value: [1, 2, 3], search: 4 }, expected: false },
    { id: 9121, input: { value: 'abc', search: 'ab' }, expected: true },
    { id: 9122, input: { value: 'abc', search: 'bc' }, expected: true },
    { id: 9123, input: { value: { a: 1, b: 2 }, search: 2 }, expected: true },
  ])('FID $id evaluates the Liquid logical operator', async ({ id, input, expected }) => {
    expect(await render(id, ['content.value', 'content.search'], input)).toBe(expected);
  });

  test('switch preserves a known numeric type and has a nullable no-match result', async () => {
    const options: LiquidExtensionOptions = { argumentTypes: ['string', 'string', 'number', 'number'] };
    const args = ['content.choice', 'content.when', 'content.selected', 'content.fallback'];
    expect(await render(9124, args, { choice: 'a', when: 'a', selected: 42, fallback: 7 }, undefined, options)).toBe(42);
    expect(await render(9124, args, { choice: 'b', when: 'a', selected: 42, fallback: 7 }, undefined, options)).toBe(7);
    expect(await render(9124, args.slice(0, 3), { choice: 'b', when: 'a', selected: 42 }, undefined, options)).toBeNull();
  });

  test('default replaces null and empty text without turning false into a string', async () => {
    const args = ['content.value', 'content.fallback'];
    const strings: LiquidExtensionOptions = { argumentTypes: ['string', 'string'] };
    expect(await render(9125, args, { value: null, fallback: 'backup' }, undefined, strings)).toBe('backup');
    expect(await render(9125, args, { value: '', fallback: 'backup' }, undefined, strings)).toBe('backup');
    expect(await render(9125, args, { value: 'ready', fallback: 'backup' }, undefined, strings)).toBe('ready');
    expect(await render(9125, args, { value: false, fallback: true }, undefined, { argumentTypes: ['boolean', 'boolean'] })).toBe(false);
    expect(await render(9125, args, { value: 0, fallback: 2 }, undefined, { argumentTypes: ['number', 'number'] })).toBe(0);
    expect(
      await render(9125, args, { value: [], fallback: [1] }, 'number', {
        argumentTypes: ['array', 'array'],
        argumentElementTypes: ['number', 'number'],
      })
    ).toEqual([]);
  });

  test('split, distinct, scalar sort and compact preserve actual array values', async () => {
    const numbers: LiquidExtensionOptions = { argumentTypes: ['array'], argumentElementTypes: ['integer'] };
    const strings: LiquidExtensionOptions = { argumentTypes: ['array'], argumentElementTypes: ['string'] };
    const booleans: LiquidExtensionOptions = { argumentTypes: ['array'], argumentElementTypes: ['boolean'] };
    expect(await render(9150, ['content.text', 'content.separator'], { text: 'a,,b,', separator: ',' })).toEqual(['a', 'b']);
    expect(await render(9151, ['content.values'], { values: [3, 10, 2, 10] }, 'number', numbers)).toEqual([3, 10, 2]);
    expect(await render(9152, ['content.values'], { values: ['c', 'a', 'b'] }, 'string', strings)).toEqual(['a', 'b', 'c']);
    expect(await render(9152, ['content.values'], { values: [true, false, true] }, 'boolean', booleans)).toEqual([false, true, true]);
    expect(await render(9153, ['content.values'], { values: [false, null, true] }, 'boolean', booleans)).toEqual([false, true]);
    expect(
      await render(9153, ['content.values'], { values: [null, '', null, 'x'] }, 'string', {
        argumentTypes: ['array'],
        argumentElementTypes: ['string'],
      })
    ).toEqual(['', 'x']);
  });

  test('array metadata distinguishes primitive, object, nested-array and unknown items', async () => {
    const numberArray: LiquidExtensionOptions = { argumentTypes: ['array'], argumentElementTypes: ['integer'] };
    const stringArray: LiquidExtensionOptions = { argumentTypes: ['array'], argumentElementTypes: ['string'] };
    const objectArray: LiquidExtensionOptions = { argumentTypes: ['array'], argumentElementTypes: ['object'] };
    expect(emitLiquidExtension(9150, ['text', 'separator'], nextTemp)?.arrayElementType).toBe('string');
    expect(emitLiquidExtension(9154, ['3'], nextTemp)?.arrayElementType).toBe('number');
    expect(emitLiquidExtension(9151, ['values'], nextTemp, numberArray)?.arrayElementType).toBe('number');
    expect(emitLiquidExtension(9152, ['values'], nextTemp, stringArray)?.arrayElementType).toBe('string');
    expect(emitLiquidExtension(9152, ['values'], nextTemp, numberArray)).toBeUndefined();
    expect(getLiquidExtensionUnsupportedReason(9152, ['values'], numberArray)).toMatch(/numeric types.*upstream/);
    expect(getLiquidExtensionUnsupportedReason(9151, ['values'], { argumentTypes: ['array'], argumentElementTypes: ['number'] })).toMatch(
      /different .NET numeric types/
    );
    expect(emitLiquidExtension(9153, ['values'], nextTemp, numberArray)?.arrayElementType).toBe('number');
    expect(emitLiquidExtension(9153, ['values'], nextTemp)).toBeUndefined();
    expect(emitLiquidExtension(9153, ['values'], nextTemp, objectArray)).toBeUndefined();

    const switchObjects = emitLiquidExtension(9124, ['content.choice', 'content.when', 'content.values', 'content.other'], nextTemp, {
      argumentTypes: ['string', 'string', 'array', 'array'],
      argumentElementTypes: ['unknown', 'unknown', 'object', 'object'],
    })!;
    expect(switchObjects.arrayElementType).toBe('object');
    const objectJson = `${switchObjects.setup}[${tag(`for item in ${switchObjects.expression}`)}{"a":{{ item.a }}}${tag('unless forloop.last')},${tag('endunless')}${tag('endfor')}]`;
    expect(await worker.render(objectJson, { choice: 'x', when: 'x', values: [{ a: 1 }, { a: 2 }], other: [] })).toEqual([
      { a: 1 },
      { a: 2 },
    ]);

    const defaultArrays = emitLiquidExtension(9125, ['content.values', 'content.other'], nextTemp, {
      argumentTypes: ['array', 'array'],
      argumentElementTypes: ['array', 'array'],
    })!;
    expect(defaultArrays.arrayElementType).toBe('array');
    const nestedJson = `${defaultArrays.setup}[${tag(`for row in ${defaultArrays.expression}`)}[${tag('for item in row')}{{ item }}${tag('unless forloop.last')},${tag('endunless')}${tag('endfor')}]${tag('unless forloop.last')},${tag('endunless')}${tag('endfor')}]`;
    expect(await worker.render(nestedJson, { values: [[1], [], [2, 3]], other: [] })).toEqual([[1], [], [2, 3]]);

    expect(emitLiquidExtension(9151, ['values'], nextTemp, objectArray)).toBeUndefined();
    expect(emitLiquidExtension(9153, ['values'], nextTemp, { argumentTypes: ['array'], argumentElementTypes: ['array'] })).toBeUndefined();
    expect(emitLiquidExtension(9152, ['values'], nextTemp)).toBeUndefined();
    expect(getLiquidExtensionUnsupportedReason(9152, ['values'])).toMatch(/unknown item types/);
  });

  test('switch and default propagate only known, consistent array item types', () => {
    const args = ['value', 'when', 'then', 'fallback'];
    const options: LiquidExtensionOptions = {
      argumentTypes: ['string', 'string', 'array', 'array'],
      argumentElementTypes: ['unknown', 'unknown', 'object', 'object'],
    };
    expect(emitLiquidExtension(9124, args, nextTemp, options)).toMatchObject({ valueType: 'array', arrayElementType: 'object' });
    expect(
      emitLiquidExtension(9125, ['value', 'fallback'], nextTemp, {
        argumentTypes: ['array', 'array'],
        argumentElementTypes: ['string', 'string'],
      })
    ).toMatchObject({ valueType: 'array', arrayElementType: 'string' });
    expect(
      getLiquidExtensionUnsupportedReason(9124, args, {
        argumentTypes: ['string', 'string', 'array', 'array'],
        argumentElementTypes: ['unknown', 'unknown', 'object', 'number'],
      })
    ).toMatch(/same known array item type/);
  });

  test('literal metadata survives argument hoisting for sort and sequence diagnostics', async () => {
    const options: LiquidExtensionOptions = {
      argumentTypes: ['array', 'boolean'],
      argumentElementTypes: ['string'],
      argumentLiterals: [undefined, false],
    };
    expect(
      await render(9152, ['content.values', 'content.descending'], { values: ['c', 'a', 'b'], descending: false }, 'string', options)
    ).toEqual(['a', 'b', 'c']);
    expect(getLiquidExtensionUnsupportedReason(9152, ['values', 'order'], { ...options, argumentLiterals: [undefined, true] })).toMatch(
      /Descending/
    );
    expect(getLiquidExtensionUnsupportedReason(9154, ['count'], { argumentLiterals: [2.7] })).toMatch(/integer bounds/);
    expect(getLiquidExtensionUnsupportedReason(9154, ['count'], { argumentLiterals: ['2.0000000000000000001'] })).toMatch(/integer bounds/);
    expect(emitLiquidExtension(9154, ['count'], nextTemp, { argumentLiterals: ['2.0'] })?.arrayElementType).toBe('number');
  });

  test('number sequences use inclusive ranges and guard non-integer or out-of-range values', async () => {
    const one = ['content.count'];
    expect(await render(9154, one, { count: 3 }, 'number')).toEqual([1, 2, 3]);
    expect(await render(9154, one, { count: 0 }, 'number')).toEqual([]);
    expect(await render(9154, one, { count: -2 }, 'number')).toEqual([]);
    expect(await render(9154, one, { count: 2.7 }, 'number')).toBeNull();
    expect(await render(9154, one, { count: 0.0000000000000001 }, 'number')).toBeNull();
    expect(await render(9154, one, { count: 1e-29 }, 'number')).toBeNull();
    expect(await render(9154, one, { count: '2.0000000000000000001' }, 'number')).toBeNull();
    expect(await render(9154, one, { count: 'not a number' }, 'number')).toBeNull();
    expect(await render(9154, one, { count: true }, 'number')).toBeNull();
    expect(await render(9154, one, { count: null }, 'number')).toBeNull();
    expect(await render(9154, one, { count: [2] }, 'number')).toBeNull();
    expect(await render(9154, one, { count: [2, 3] }, 'number')).toBeNull();
    expect(await render(9154, one, { count: [] }, 'number')).toBeNull();
    expect(await render(9154, one, { count: { value: 2 } }, 'number')).toBeNull();
    expect(await render(9154, one, { count: '2.0' }, 'number')).toEqual([1, 2]);
    expect(await render(9154, one, { count: 2147483648 }, 'number')).toBeNull();
    expect(await render(9154, ['content.start', 'content.end'], { start: 2, end: 4 }, 'number')).toEqual([2, 3, 4]);
    expect(await render(9154, ['content.start', 'content.end'], { start: 4, end: 2 }, 'number')).toEqual([]);
  }, 15_000);

  test("number sequences guard DotLiquid's Int32 upper-bound overflow", async () => {
    const args = ['content.start', 'content.end'];
    expect(await render(9154, args, { start: -2147483648, end: -2147483648 }, 'number')).toEqual([-2147483648]);
    expect(await render(9154, args, { start: 2147483646, end: 2147483646 }, 'number')).toEqual([2147483646]);
    expect(await render(9154, args, { start: 2147483647, end: 2147483646 }, 'number')).toEqual([]);
    expect(await render(9154, args, { start: 2147483647, end: 2147483647 }, 'number')).toBeNull();
    expect(getLiquidExtensionUnsupportedReason(9154, ['2147483647'])).toMatch(/cannot safely terminate.*2147483647/);
  }, 15_000);

  test('master-only filters are not assumed to be available in 2.0.361', async () => {
    expect(await worker.render('"{{ content.value | Reverse }}"', { value: 'abc' })).toBe('abc');
    expect(await worker.render('"{{ content.value | EscapeOnce }}"', { value: '<x>' })).toBe('<x>');
    expect(emitLiquidExtension(9113, ['content.value'], nextTemp)).toBeUndefined();
    expect(emitLiquidExtension(9152, ['content.values', 'true'], nextTemp)).toBeUndefined();
    expect(getLiquidExtensionUnsupportedReason(9152, ['content.values', 'true'])).toMatch(/reversed array.*sort upstream/i);
    expect(getLiquidExtensionUnsupportedReason(9152, ['content.values', 'content.descending'])).toMatch(/dynamically ordered/i);
    expect(
      getLiquidExtensionUnsupportedReason(9152, ['content.values'], { argumentTypes: ['array'], argumentElementTypes: ['object'] })
    ).toMatch(/homogeneous scalar array/);
    expect(emitLiquidExtension(9151, ['content.values'], nextTemp, { argumentTypes: ['object'] })).toBeUndefined();
  });

  test('unrepresentable state and untyped or mixed alternatives receive actionable reasons', () => {
    expect(emitLiquidExtension(9126, ['content.value'], nextTemp)).toBeUndefined();
    expect(getLiquidExtensionUnsupportedReason(9126, ['content.value'])).toMatch(/loop-scoped state.*mapped array/);
    expect(emitLiquidExtension(9125, ['content.value', 'content.fallback'], nextTemp)).toBeUndefined();
    expect(getLiquidExtensionUnsupportedReason(9125, ['content.value', 'content.fallback'])).toMatch(/single known result type/);
    const mixed = { argumentTypes: ['string', 'string', 'number', 'string'] } as LiquidExtensionOptions;
    expect(emitLiquidExtension(9124, ['value', 'when', 'then', 'fallback'], nextTemp, mixed)).toBeUndefined();
    expect(getLiquidExtensionUnsupportedReason(9101, ['text'])).toMatch(/requires 3 input/);
    expect(getLiquidExtensionUnsupportedReason(9154, ['2.7'])).toMatch(/requires integer bounds/);
    expect(getLiquidExtensionUnsupportedReason(9154, ['count'], { argumentTypes: ['boolean'] })).toMatch(/requires integer bounds/);
    expect(emitLiquidExtension(9154, ['2147483648'], nextTemp)).toBeUndefined();
  });
});
