/**
 * Small, independently attributable adaptations of tests from DotLiquid's
 * Apache-2.0/MS-PL dual-licensed repository. Source revision (master):
 * e1e721aa558791e96d65bbd2a7dcfd05a8668caa.
 * https://github.com/dotliquid/dotliquid/tree/e1e721aa558791e96d65bbd2a7dcfd05a8668caa/src/DotLiquid.Tests
 *
 * `reference` wraps the upstream scalar output in JSON and changes variable
 * access to the Logic Apps `content` root and filter names to C# casing.
 * Mapping expectations preserve JSON types/structure instead of concatenating
 * the upstream textual loop output. JSON escaping, property-name punctuation,
 * and BTM's numeric coercion are mapper/host adaptations, not DotLiquid filters.
 * Only the DotLiquid 2.0 behavior is asserted: later-master V21/V22 behavior,
 * Shopify extensions, and a custom Json/JsonEscape filter are not assumed.
 */

export const DOTLIQUID_REVISION = 'e1e721aa558791e96d65bbd2a7dcfd05a8668caa';

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type JsonSchema = {
  title?: string;
  type: string | string[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  default?: Json;
};
type NodePath = string[];
export type CallInput = { path: NodePath } | { call: string } | { constant: string };
export interface MappingCase {
  name: string;
  source: string;
  adaptation?: string;
  sourceSchema: JsonSchema;
  targetSchema: JsonSchema;
  input: Json;
  expected: Json;
  links?: Array<{ from: NodePath; to: NodePath }>;
  calls?: Array<{ id: string; fid: number; inputs: CallInput[]; to?: NodePath }>;
  reference?: { template: string; expected: Json };
}

const str: JsonSchema = { type: 'string' };
const num: JsonSchema = { type: 'number' };
const integer: JsonSchema = { type: 'integer' };
const bool: JsonSchema = { type: 'boolean' };
const obj = (properties: Record<string, JsonSchema>, required = Object.keys(properties)): JsonSchema => ({
  type: 'object',
  properties,
  required,
});
const source = (properties: Record<string, JsonSchema>, required?: string[]): JsonSchema => ({
  title: 'Source',
  ...obj(properties, required),
});
const target = (properties: Record<string, JsonSchema>, required?: string[]): JsonSchema => ({
  title: 'Target',
  ...obj(properties, required),
});
const p = (...path: string[]): CallInput => ({ path });
const link = (from: string[], to: string[]) => ({ from, to });
const scalar = (property: string, value: Json, schema: JsonSchema = str) => ({
  sourceSchema: source({ [property]: schema }),
  targetSchema: target({ result: schema }),
  input: { [property]: value },
});
const arrayOf = (items: JsonSchema): JsonSchema => ({ type: 'array', items });
const scalarArrayLinks = [link(['array'], ['result']), link(['array', 'Item'], ['result', 'Item'])];

export const mappingCases: MappingCase[] = [
  ...[
    { value: 2.345, places: '2', expected: 2.35 },
    { value: -2.345, places: '2', expected: -2.34 },
    { value: 15, places: '-1', expected: 20 },
    { value: -15, places: '-1', expected: -10 },
    { value: 1.23456, places: '3', expected: 1.235 },
  ].map(({ value, places, expected }) => ({
    name: `Round decimal places ${places} for ${value}`,
    source: 'JSON mapping design §7.4',
    sourceSchema: source({ value: num }),
    targetSchema: target({ result: num }),
    input: { value },
    expected: { result: expected },
    calls: [{ id: 'round-places', fid: 116, inputs: [p('value'), { constant: places }], to: ['result'] }],
  })),
  {
    name: 'Round decimal places omits out-of-range values before multiplication can overflow',
    source: 'DotLiquid decimal overflow guard',
    sourceSchema: source({ value: num }),
    targetSchema: target({ result: num }, []),
    input: { value: 1000000000000001 },
    expected: {},
    calls: [{ id: 'round-overflow', fid: 116, inputs: [p('value'), { constant: '12' }], to: ['result'] }],
  },
  {
    name: 'Split directly produces a JSON string array',
    source: 'JSON mapping design §7.5.1',
    sourceSchema: source({ text: str }),
    targetSchema: target({ result: arrayOf(str) }),
    input: { text: 'a,,b,c' },
    expected: { result: ['a', 'b', 'c'] },
    calls: [{ id: 'split-array', fid: 9150, inputs: [p('text'), { constant: ',' }], to: ['result'] }],
  },
  {
    name: 'Split can feed a Looping functoid and preserve its array output',
    source: 'JSON mapping design §7.5.1',
    sourceSchema: source({ text: str }),
    targetSchema: target({ result: arrayOf(str) }),
    input: { text: 'a,b,c' },
    expected: { result: ['a', 'b', 'c'] },
    calls: [
      { id: 'split-before-loop', fid: 9150, inputs: [p('text'), { constant: ',' }] },
      { id: 'loop-split', fid: 424, inputs: [{ call: 'split-before-loop' }], to: ['result'] },
    ],
  },
  {
    name: 'Distinct Values directly produces a JSON integer array',
    source: 'JSON mapping design §7.5.1',
    sourceSchema: source({ values: arrayOf(integer) }),
    targetSchema: target({ result: arrayOf(integer) }),
    input: { values: [3, 10, 2, 10] },
    expected: { result: [3, 10, 2] },
    calls: [{ id: 'distinct-array', fid: 9151, inputs: [p('values')], to: ['result'] }],
  },
  {
    name: 'Sort Values directly produces a JSON string array',
    source: 'JSON mapping design §7.5.1',
    sourceSchema: source({ values: arrayOf(str) }),
    targetSchema: target({ result: arrayOf(str) }),
    input: { values: ['c', 'a', 'b'] },
    expected: { result: ['a', 'b', 'c'] },
    calls: [{ id: 'sort-array', fid: 9152, inputs: [p('values')], to: ['result'] }],
  },
  {
    name: 'Remove Empty Values removes nulls without dropping empty strings',
    source: 'JSON mapping design §7.5.1',
    sourceSchema: source({ values: arrayOf({ type: ['string', 'null'] }) }),
    targetSchema: target({ result: arrayOf(str) }),
    input: { values: [null, '', 'a', null] },
    expected: { result: ['', 'a'] },
    calls: [{ id: 'compact-array', fid: 9153, inputs: [p('values')], to: ['result'] }],
  },
  {
    name: 'Number Sequence directly produces a JSON integer array',
    source: 'JSON mapping design §7.5.2',
    sourceSchema: source({ start: integer, end: integer }),
    targetSchema: target({ result: arrayOf(integer) }),
    input: { start: 2, end: 4 },
    expected: { result: [2, 3, 4] },
    calls: [{ id: 'sequence-array', fid: 9154, inputs: [p('start'), p('end')], to: ['result'] }],
  },
  {
    name: 'String Right returns the whole text when the requested length exceeds it',
    source: 'JSON mapping design §7.4.2',
    sourceSchema: source({ value: str, length: integer }),
    targetSchema: target({ result: str }),
    input: { value: 'abc', length: 5 },
    expected: { result: 'abc' },
    calls: [{ id: 'right-overflow', fid: 104, inputs: [p('value'), p('length')], to: ['result'] }],
  },
  {
    name: 'logical string inputs use XSLT boolean coercion',
    source: 'Existing XSLT ValToBool semantics',
    sourceSchema: source({ left: str, right: str }),
    targetSchema: target({ either: bool, not: bool }),
    input: { left: 'false', right: '0' },
    expected: { either: false, not: true },
    calls: [
      { id: 'logical-or-strings', fid: 320, inputs: [p('left'), p('right')], to: ['either'] },
      { id: 'logical-not-string', fid: 705, inputs: [p('left')], to: ['not'] },
    ],
  },
  {
    name: 'numeric strings compare by value for equality',
    source: 'Existing XSLT LogicalCompare semantics',
    sourceSchema: source({ left: str, right: str }),
    targetSchema: target({ result: bool }),
    input: { left: '01', right: '1' },
    expected: { result: true },
    calls: [{ id: 'numeric-string-equal', fid: 315, inputs: [p('left'), p('right')], to: ['result'] }],
  },
  ...[
    { fid: 108, name: 'left', expected: 'a  b  ' },
    { fid: 109, name: 'right', expected: '  a  b' },
  ].map(
    ({ fid, name, expected }): MappingCase => ({
      name: `String ${name} trim preserves opposite and internal spaces`,
      source: 'Existing XSLT trim semantics',
      sourceSchema: source({ value: str }),
      targetSchema: target({ result: str }),
      input: { value: '  a  b  ' },
      expected: { result: expected },
      calls: [{ id: `trim-${name}`, fid, inputs: [p('value')], to: ['result'] }],
    })
  ),
  {
    name: 'typed Default Value preserves a false boolean',
    source: 'JSON mapping design §7.5.1',
    sourceSchema: source({ value: bool, fallback: bool }),
    targetSchema: target({ result: bool }),
    input: { value: false, fallback: true },
    expected: { result: false },
    calls: [{ id: 'default-boolean', fid: 9125, inputs: [p('value'), p('fallback')], to: ['result'] }],
  },
  {
    name: 'typed Value Switch emits a numeric selected value',
    source: 'JSON mapping design §7.5.2',
    sourceSchema: source({ choice: str, selected: integer, fallback: integer }),
    targetSchema: target({ result: integer }),
    input: { choice: 'yes', selected: 42, fallback: 7 },
    expected: { result: 42 },
    calls: [{ id: 'switch-number', fid: 9124, inputs: [p('choice'), { constant: 'yes' }, p('selected'), p('fallback')], to: ['result'] }],
  },
  {
    name: 'Value Changed compares each loop item and shares one result across consumers',
    source: 'JSON mapping design §7.5.2',
    sourceSchema: source({ values: arrayOf(integer) }),
    targetSchema: target({ results: arrayOf(obj({ changed: bool, opposite: bool })) }),
    input: { values: [2, 4, 4, 2] },
    expected: {
      results: [
        { changed: true, opposite: false },
        { changed: true, opposite: false },
        { changed: false, opposite: true },
        { changed: true, opposite: false },
      ],
    },
    links: [link(['values'], ['results'])],
    calls: [
      { id: 'changed', fid: 9126, inputs: [p('values', 'Item')], to: ['results', 'changed'] },
      { id: 'opposite', fid: 705, inputs: [{ call: 'changed' }], to: ['results', 'opposite'] },
    ],
  },
  {
    name: 'Value Changed distinguishes initial null from repeated null and empty strings',
    source: 'JSON mapping design §7.5.2',
    sourceSchema: source({ values: arrayOf({ type: ['string', 'null'] }) }),
    targetSchema: target({ results: arrayOf(bool) }),
    input: { values: [null, null, '', '', 'a', null] },
    expected: { results: [true, false, true, false, true, true] },
    links: [link(['values'], ['results'])],
    calls: [{ id: 'changed-null', fid: 9126, inputs: [p('values', 'Item')], to: ['results', 'Item'] }],
  },
  {
    name: 'Value Changed resets for each enclosing loop including empty inner arrays',
    source: 'JSON mapping design §7.5.2',
    sourceSchema: source({ values: arrayOf(arrayOf(integer)) }),
    targetSchema: target({ results: arrayOf(arrayOf(bool)) }),
    input: { values: [[1, 1, 2], [], [2, 2], [2]] },
    expected: { results: [[true, false, true], [], [true, false], [true]] },
    links: [link(['values'], ['results']), link(['values', 'Item'], ['results', 'Item'])],
    calls: [{ id: 'nested-changed', fid: 9126, inputs: [p('values', 'Item', 'Item')], to: ['results', 'Item', 'Item'] }],
  },
  {
    name: 'Value Changed observes iterations skipped by an output gate',
    source: 'JSON mapping design §7.5.2',
    sourceSchema: source({ values: arrayOf(obj({ include: bool, value: integer })) }),
    targetSchema: target({ results: arrayOf(obj({ changed: bool })) }),
    input: {
      values: [
        { include: true, value: 1 },
        { include: false, value: 2 },
        { include: true, value: 2 },
      ],
    },
    expected: { results: [{ changed: true }, { changed: false }] },
    links: [],
    calls: [
      { id: 'gate-record', fid: 375, inputs: [p('values', 'include'), p('values')], to: ['results'] },
      { id: 'gate-changed', fid: 9126, inputs: [p('values', 'value')], to: ['results', 'changed'] },
    ],
  },
  {
    name: 'constant string and numeric calls fold recursively before unsupported Square Root',
    source: 'JSON mapping design §7.2',
    sourceSchema: source({}),
    targetSchema: target({ result: num }),
    input: {},
    expected: { result: 4 },
    calls: [
      { id: 'concat', fid: 107, inputs: [{ constant: '1' }, { constant: '6' }] },
      { id: 'sqrt-chain', fid: 117, inputs: [{ call: 'concat' }], to: ['result'] },
    ],
  },
  {
    name: 'deferred conversion folds safely before numeric arithmetic',
    source: 'JSON mapping design §7.2',
    sourceSchema: source({}),
    targetSchema: target({ result: num }),
    input: {},
    expected: { result: 66 },
    calls: [
      { id: 'ascii', fid: 127, inputs: [{ constant: 'A' }] },
      { id: 'plus-ascii', fid: 118, inputs: [{ call: 'ascii' }, { constant: '1' }], to: ['result'] },
    ],
  },
  {
    name: 'Downcase preserves the upstream Testing → testing case',
    source: 'StandardFilterTests.cs::TestDowncase',
    ...scalar('value', 'Testing'),
    expected: { result: 'testing' },
    calls: [{ id: 'lower', fid: 103, inputs: [p('value')], to: ['result'] }],
    reference: { template: '{"reference":"{{ content.value | Downcase }}"}', expected: { reference: 'testing' } },
  },
  {
    name: 'Upcase preserves the upstream Testing → TESTING case',
    source: 'StandardFilterTests.cs::TestUpcase',
    ...scalar('value', 'Testing'),
    expected: { result: 'TESTING' },
    calls: [{ id: 'upper', fid: 110, inputs: [p('value')], to: ['result'] }],
    reference: { template: '{"reference":"{{ content.value | Upcase }}"}', expected: { reference: 'TESTING' } },
  },
  {
    name: 'Append preserves two linked inputs and their order',
    source: 'StandardFilterTests.cs::TestAppend',
    sourceSchema: source({ a: str, b: str }),
    targetSchema: target({ result: str }),
    input: { a: 'bc', b: 'd' },
    expected: { result: 'bcd' },
    calls: [{ id: 'append', fid: 107, inputs: [p('a'), p('b')], to: ['result'] }],
    reference: { template: '{"reference":"{{ content.a | Append: content.b }}"}', expected: { reference: 'bcd' } },
  },
  {
    name: 'Prepend maps to ordered BTM concatenation',
    source: 'StandardFilterTests.cs::TestPrepend',
    sourceSchema: source({ a: str, b: str }),
    targetSchema: target({ result: str }),
    input: { a: 'bc', b: 'a' },
    expected: { result: 'abc' },
    calls: [{ id: 'prepend', fid: 107, inputs: [p('b'), p('a')], to: ['result'] }],
    reference: { template: '{"reference":"{{ content.a | Prepend: content.b }}"}', expected: { reference: 'abc' } },
  },
  {
    name: 'Plus returns a JSON number for 2 + 3.5',
    source: 'StandardFilterTests.cs::TestPlus',
    sourceSchema: source({ left: integer, right: num }),
    targetSchema: target({ result: num }),
    input: { left: 2, right: 3.5 },
    expected: { result: 5.5 },
    calls: [{ id: 'plus', fid: 118, inputs: [p('left'), p('right')], to: ['result'] }],
    reference: { template: '{"reference":"{{ content.left | Plus: content.right }}"}', expected: { reference: '5.5' } },
  },
  {
    name: 'Minus keeps the upstream argument order',
    source: 'StandardFilterTests.cs::TestMinus',
    sourceSchema: source({ input: integer, operand: integer }),
    targetSchema: target({ result: integer }),
    input: { input: 5, operand: 1 },
    expected: { result: 4 },
    calls: [{ id: 'minus', fid: 119, inputs: [p('input'), p('operand')], to: ['result'] }],
    reference: { template: '{"reference":"{{ content.input | Minus: content.operand }}"}', expected: { reference: '4' } },
  },
  {
    name: 'Times retains fractional operands',
    source: 'StandardFilterTests.cs::TestTimes',
    sourceSchema: source({ left: integer, right: num }),
    targetSchema: target({ result: num }),
    input: { left: 10, right: 12.5 },
    expected: { result: 125 },
    calls: [{ id: 'times', fid: 120, inputs: [p('left'), p('right')], to: ['result'] }],
    reference: { template: '{"reference":"{{ content.left | Times: content.right }}"}', expected: { reference: '125' } },
  },
  {
    name: 'DividedBy preserves the exact upstream 12 / 3 case',
    source: 'StandardFilterTests.cs::TestDividedBy',
    sourceSchema: source({ left: integer, right: integer }),
    targetSchema: target({ result: num }),
    input: { left: 12, right: 3 },
    expected: { result: 4 },
    calls: [{ id: 'divide', fid: 121, inputs: [p('left'), p('right')], to: ['result'] }],
    reference: { template: '{"reference":"{{ content.left | DividedBy: content.right }}"}', expected: { reference: '4' } },
  },
  {
    name: 'BTM division retains fractions even though native 2.0 integer division truncates',
    source: 'StandardFilterTests.cs::TestDividedBy',
    adaptation: 'Upstream integer 14 / 3 renders "4"; BTM division intentionally returns a fractional JSON number.',
    sourceSchema: source({ left: integer, right: integer }),
    targetSchema: target({ result: num }),
    input: { left: 14, right: 3 },
    expected: { result: 14 / 3 },
    calls: [{ id: 'divide-fraction', fid: 121, inputs: [p('left'), p('right')], to: ['result'] }],
    reference: { template: '{"reference":"{{ content.left | DividedBy: content.right }}"}', expected: { reference: '4' } },
  },
  {
    name: 'BTM addition normalizes a numeric string instead of legacy Plus concatenation',
    source: 'StandardFilterTests.cs::TestPlusStringV20',
    adaptation: 'Native 2.0 Plus returns "11"; BTM numeric addition intentionally returns the JSON number 2.',
    sourceSchema: source({ left: str, right: integer }),
    targetSchema: target({ result: num }),
    input: { left: '1', right: 1 },
    expected: { result: 2 },
    calls: [{ id: 'plus-string', fid: 118, inputs: [p('left'), p('right')], to: ['result'] }],
    reference: { template: '{"reference":"{{ content.left | Plus: content.right }}"}', expected: { reference: '11' } },
  },
  {
    name: 'constant-only Square Root compiles even though the dynamic functoid is unsupported',
    source: 'JSON mapping design §7.2 and §7.4.2 (not an upstream DotLiquid test)',
    adaptation: 'The compiler must fold a constant-only unsupported BTM call instead of requiring a DotLiquid Square Root filter.',
    sourceSchema: source({}),
    targetSchema: target({ result: num }),
    input: {},
    expected: { result: 3 },
    calls: [{ id: 'sqrt-constant', fid: 117, inputs: [{ constant: '9' }], to: ['result'] }],
  },
  ...[
    { right: '1', value: true, text: 'TRUE' },
    { right: '2', value: false, text: 'FALSE' },
  ].map(
    ({ right, value, text }): MappingCase => ({
      name: `Equality renders ${text} as a JSON boolean`,
      source: 'ConditionTests.cs::TestBasicCondition',
      sourceSchema: source({ left: str, right: str }),
      targetSchema: target({ result: bool }),
      input: { left: '1', right },
      expected: { result: value },
      calls: [{ id: 'equal', fid: 315, inputs: [p('left'), p('right')], to: ['result'] }],
      reference: {
        template: '{"reference":"{% if content.left == content.right %}TRUE{% else %}FALSE{% endif %}"}',
        expected: { reference: text },
      },
    })
  ),
  {
    name: 'nested hashes resolve the upstream test.test path',
    source: 'VariableResolutionTests.cs::TestHashScoping',
    sourceSchema: source({ test: obj({ test: str }) }),
    targetSchema: target({ result: str }),
    input: { test: { test: 'worked' } },
    expected: { result: 'worked' },
    links: [link(['test', 'test'], ['result'])],
    reference: { template: '{"reference":"{{ content.test.test }}"}', expected: { reference: 'worked' } },
  },
  ...(
    [
      { value: true, expected: { result: ' YES ' }, reference: ' YES ' },
      { value: false, expected: {}, reference: '' },
    ] as Array<{ value: boolean; expected: Json; reference: string }>
  ).map(
    ({ value, expected, reference }): MappingCase => ({
      name: `Value Mapping condition ${value} ${value ? 'includes' : 'omits'} the property`,
      source: 'Tags/IfElseTests.cs::TestIfFromVariable',
      adaptation: 'A true/false Liquid branch is represented by BTM Value Mapping of an optional JSON property.',
      sourceSchema: source({ var: bool, value: str }),
      targetSchema: target({ result: str }, []),
      input: { var: value, value: ' YES ' },
      expected,
      calls: [{ id: 'gate', fid: 375, inputs: [p('var'), p('value')], to: ['result'] }],
      reference: { template: '{"reference":"{% if content.var %} YES {% endif %}"}', expected: { reference } },
    })
  ),
  {
    name: 'a chained equality gates Value Mapping without emitting a false property',
    source: 'ConditionTests.cs::TestBasicCondition; Tags/IfElseTests.cs::TestIfFromVariable',
    adaptation: 'Combines the upstream unequal-string and false-branch cases as two linked BTM functoids.',
    sourceSchema: source({ left: str, right: str, value: str }),
    targetSchema: target({ result: str }, []),
    input: { left: '1', right: '2', value: ' YES ' },
    expected: {},
    calls: [
      { id: 'equals', fid: 315, inputs: [p('left'), p('right')] },
      { id: 'gate-equals', fid: 375, inputs: [{ call: 'equals' }, p('value')], to: ['result'] },
    ],
    reference: {
      template: '{"reference":"{% if content.left == content.right %} YES {% endif %}"}',
      expected: { reference: '' },
    },
  },
  {
    name: 'nullable value stays JSON null rather than the string or empty text',
    source: 'Tags/IfElseTests.cs::TestIfFromVariable',
    adaptation: 'DotLiquid treats null as false; retaining a typed JSON null is a mapper output contract.',
    ...scalar('var', null, { type: ['string', 'null'] }),
    expected: { result: null },
    links: [link(['var'], ['result'])],
    reference: { template: '{"reference":"{% if content.var %} NO {% endif %}"}', expected: { reference: '' } },
  },
  {
    name: 'missing, empty, zero, and false do not corrupt JSON commas or types',
    source: 'Tags/IfElseTests.cs::TestHashMissGeneratesFalse; Tags/StandardTagTests.cs::TestForWithVariable',
    adaptation: 'JSON property omission, typed zero/false, and comma management are mapper-specific.',
    sourceSchema: source({ before: str, missing: str, empty: str, zero: integer, no: bool }, ['before', 'empty', 'zero', 'no']),
    targetSchema: target({ before: str, missing: str, empty: str, zero: integer, no: bool }, ['before', 'empty', 'zero', 'no']),
    input: { before: 'a', empty: '', zero: 0, no: false },
    expected: { before: 'a', empty: '', zero: 0, no: false },
    links: ['before', 'missing', 'empty', 'zero', 'no'].map((key) => link([key], [key])),
  },
  ...[
    { value: undefined, expected: 'foobar', label: 'missing' },
    { value: '', expected: 'foobar', label: 'empty' },
    { value: 'foo', expected: 'foo', label: 'present' },
  ].map(
    ({ value, expected, label }): MappingCase => ({
      name: `Default handles the ${label} source value`,
      source: 'StandardFilterTests.cs::TestDefault',
      adaptation: 'The Default argument is a target JSON Schema default; the empty-string variant extends the upstream examples.',
      sourceSchema: source({ unknownvariable: str }, []),
      targetSchema: target({ result: { ...str, default: 'foobar' } }),
      input: value === undefined ? {} : { unknownvariable: value },
      expected: { result: expected },
      links: [link(['unknownvariable'], ['result'])],
      reference: {
        template: '{"reference":"{{ content.unknownvariable | Default: \'foobar\' }}"}',
        expected: { reference: expected },
      },
    })
  ),
  {
    name: 'a target default does not replace a present false JSON boolean',
    source: 'JSON mapping design §7.3 and §7.5 (not an upstream DotLiquid test)',
    adaptation: 'Preserving typed false is a mapper-specific requirement, not a native Default-filter expectation.',
    sourceSchema: source({ value: bool }),
    targetSchema: target({ result: { ...bool, default: true } }),
    input: { value: false },
    expected: { result: false },
    links: [link(['value'], ['result'])],
  },
  ...[
    {
      label: 'null string',
      value: null,
      sourceType: { type: ['string', 'null'] } as JsonSchema,
      targetType: { ...str, default: 'foobar' },
      expected: 'foobar',
    },
    { label: 'missing boolean', value: undefined, sourceType: bool, targetType: { ...bool, default: true }, expected: true },
    { label: 'missing false default', value: undefined, sourceType: bool, targetType: { ...bool, default: false }, expected: false },
    { label: 'missing number', value: undefined, sourceType: num, targetType: { ...num, default: 42 }, expected: 42 },
    { label: 'missing zero default', value: undefined, sourceType: num, targetType: { ...num, default: 0 }, expected: 0 },
    { label: 'missing empty default', value: undefined, sourceType: str, targetType: { ...str, default: '' }, expected: '' },
    { label: 'zero number', value: 0, sourceType: num, targetType: { ...num, default: 42 }, expected: 0 },
  ].map(
    ({ label, value, sourceType, targetType, expected }): MappingCase => ({
      name: `typed target default handles ${label}`,
      source: 'JSON mapping design §7.3 and §7.4.2 (not an upstream DotLiquid test)',
      adaptation: 'Applies schema defaults without losing JSON types or replacing present zero.',
      sourceSchema: source({ value: sourceType }, []),
      targetSchema: target({ result: targetType }),
      input: value === undefined ? {} : { value },
      expected: { result: expected },
      links: [link(['value'], ['result'])],
    })
  ),
  ...[
    { array: [1, 2, 3], text: '123', test: 'TestForWithVariable' },
    { array: [1], text: ' yo ', test: 'TestFor' },
    { array: [], text: '-', test: 'TestForElse' },
  ].map(
    ({ array, text, test }): MappingCase => ({
      name: `loop maps ${array.length} integer item(s), preserving the array shape`,
      source: `Tags/StandardTagTests.cs::${test}`,
      adaptation:
        test === 'TestForElse'
          ? 'Master expects "-" from for-else, but 2.0.361 rejects that tag; an ordinary empty loop maps to an empty JSON array.'
          : undefined,
      sourceSchema: source({ array: arrayOf(integer) }),
      targetSchema: target({ result: arrayOf(integer) }),
      input: { array },
      expected: { result: array },
      links: scalarArrayLinks,
      reference:
        test === 'TestForElse'
          ? undefined
          : {
              template:
                test === 'TestFor'
                  ? '{"reference":"{% for item in content.array %} yo {% endfor %}"}'
                  : '{"reference":"{% for item in content.array %}{{ item }}{% endfor %}"}',
              expected: { reference: text },
            },
    })
  ),
  {
    name: 'loop keeps empty string elements that upstream concatenation hides',
    source: 'Tags/StandardTagTests.cs::TestForWithVariable',
    sourceSchema: source({ array: arrayOf(str) }),
    targetSchema: target({ result: arrayOf(str) }),
    input: { array: ['a', '', 'b', '', 'c'] },
    expected: { result: ['a', '', 'b', '', 'c'] },
    links: scalarArrayLinks,
    reference: {
      template: '{"reference":"{% for item in content.array %}{{ item }}{% endfor %}"}',
      expected: { reference: 'abc' },
    },
  },
  {
    name: 'root JSON arrays map without an extra object wrapper',
    source: 'Tags/StandardTagTests.cs::TestForWithVariable',
    adaptation: 'The upstream array variable is the JSON document root rather than an object property.',
    sourceSchema: { title: 'Source', ...arrayOf(integer) },
    targetSchema: { title: 'Target', ...arrayOf(integer) },
    input: [1, 2, 3],
    expected: [1, 2, 3],
    links: [link([], []), link(['Item'], ['Item'])],
    reference: { template: '{"reference":"{% for item in content %}{{ item }}{% endfor %}"}', expected: { reference: '123' } },
  },
  {
    name: 'nested loops retain all three upstream pairs',
    source: 'Tags/StandardTagTests.cs::TestNestedFor',
    sourceSchema: source({ array: arrayOf(arrayOf(integer)) }),
    targetSchema: target({ result: arrayOf(arrayOf(integer)) }),
    input: {
      array: [
        [1, 2],
        [3, 4],
        [5, 6],
      ],
    },
    expected: {
      result: [
        [1, 2],
        [3, 4],
        [5, 6],
      ],
    },
    links: [
      link(['array'], ['result']),
      link(['array', 'Item'], ['result', 'Item']),
      link(['array', 'Item', 'Item'], ['result', 'Item', 'Item']),
    ],
    reference: {
      template: '{"reference":"{% for item in content.array %}{% for i in item %}{{ i }}{% endfor %}{% endfor %}"}',
      expected: { reference: '123456' },
    },
  },
  ...(
    [
      { label: 'missing', value: undefined, expected: {} },
      { label: 'empty', value: [], expected: { values: [] } },
      { label: 'null', value: null, expected: { values: null } },
      { label: 'populated', value: ['a', ''], expected: { values: ['a', ''] } },
    ] as Array<{ label: string; value: Json | undefined; expected: Json }>
  ).map(
    ({ label, value, expected }): MappingCase => ({
      name: `optional nullable array preserves ${label} versus absence`,
      source: 'JSON mapping design §7.3 and §7.4.2 (not an upstream DotLiquid test)',
      adaptation: 'Missing, empty, null, and populated JSON arrays have distinct mapper outputs.',
      sourceSchema: source({ values: { ...arrayOf(str), type: ['array', 'null'] } }, []),
      targetSchema: target({ values: { ...arrayOf(str), type: ['array', 'null'] } }, []),
      input: value === undefined ? {} : { values: value },
      expected,
      links: [link(['values'], ['values']), link(['values', 'Item'], ['values', 'Item'])],
    })
  ),
  ...(
    [
      { label: 'missing', value: undefined, expected: {} },
      { label: 'empty', value: {}, expected: { record: {} } },
      { label: 'null', value: null, expected: { record: null } },
      { label: 'populated', value: { value: 'hello' }, expected: { record: { value: 'hello' } } },
    ] as Array<{ label: string; value: Json | undefined; expected: Json }>
  ).map(
    ({ label, value, expected }): MappingCase => ({
      name: `optional nullable object preserves ${label} versus absence`,
      source: 'JSON mapping design §7.3 and §7.4.2 (not an upstream DotLiquid test)',
      adaptation: 'A linked JSON record retains the distinction between absent, empty, null, and populated.',
      sourceSchema: source({ record: { ...obj({ value: str }, []), type: ['object', 'null'] } }, []),
      targetSchema: target({ record: { ...obj({ value: str }, []), type: ['object', 'null'] } }, []),
      input: value === undefined ? {} : { record: value },
      expected,
      links: [link(['record'], ['record']), link(['record', 'value'], ['record', 'value'])],
    })
  ),
  {
    name: 'nested arrays preserve empty children in every position',
    source: 'Tags/StandardTagTests.cs::TestNestedFor',
    adaptation: 'Extends the upstream nested-loop example with empty inner JSON arrays.',
    sourceSchema: source({ array: arrayOf(arrayOf(str)) }),
    targetSchema: target({ result: arrayOf(arrayOf(str)) }),
    input: { array: [[], ['a'], []] },
    expected: { result: [[], ['a'], []] },
    links: [
      link(['array'], ['result']),
      link(['array', 'Item'], ['result', 'Item']),
      link(['array', 'Item', 'Item'], ['result', 'Item', 'Item']),
    ],
  },
  ...(
    [
      { label: 'two populated arrays', input: { left: [1, 2], right: [3, 4] }, expected: { result: [1, 2, 3, 4] } },
      { label: 'empty first array', input: { left: [], right: [3, 4] }, expected: { result: [3, 4] } },
      { label: 'empty second array', input: { left: [1, 2], right: [] }, expected: { result: [1, 2] } },
      { label: 'two present empty arrays', input: { left: [], right: [] }, expected: { result: [] } },
      { label: 'missing first and empty second', input: { right: [] }, expected: { result: [] } },
      { label: 'two missing arrays', input: {}, expected: {} },
      { label: 'null and empty arrays', input: { left: null, right: [] }, expected: { result: [] } },
      { label: 'two null arrays', input: { left: null, right: null }, expected: { result: null } },
      { label: 'missing and null arrays', input: { right: null }, expected: { result: null } },
    ] as Array<{ label: string; input: Json; expected: Json }>
  ).map(
    ({ label, input, expected }): MappingCase => ({
      name: `multi-source Looping concatenates ${label}`,
      source: 'JSON mapping design §7.4.2, functoid 424 (not an upstream DotLiquid test)',
      adaptation: 'Each source array gets its own loop, with shared comma and missing/empty/null handling.',
      sourceSchema: source(
        { left: { ...arrayOf(integer), type: ['array', 'null'] }, right: { ...arrayOf(integer), type: ['array', 'null'] } },
        []
      ),
      targetSchema: target({ result: { ...arrayOf(integer), type: ['array', 'null'] } }, []),
      input,
      expected,
      calls: [{ id: 'loop-scalar-sources', fid: 424, inputs: [p('left'), p('right')], to: ['result'] }],
      links: [link(['left', 'Item'], ['result', 'Item']), link(['right', 'Item'], ['result', 'Item'])],
    })
  ),
  ...(
    [
      {
        label: 'both populated',
        input: {
          left: [{ sku: 'A', qty: 1 }],
          right: [
            { code: 'B', count: 2 },
            { code: 'C', count: 3 },
          ],
        },
        expected: {
          result: [
            { name: 'A', count: 1 },
            { name: 'B', count: 2 },
            { name: 'C', count: 3 },
          ],
        },
      },
      {
        label: 'first empty',
        input: { left: [], right: [{ code: 'B', count: 2 }] },
        expected: { result: [{ name: 'B', count: 2 }] },
      },
      {
        label: 'second empty',
        input: { left: [{ sku: 'A', qty: 1 }], right: [] },
        expected: { result: [{ name: 'A', count: 1 }] },
      },
      { label: 'both empty', input: { left: [], right: [] }, expected: { result: [] } },
    ] as Array<{ label: string; input: Json; expected: Json }>
  ).map(
    ({ label, input, expected }): MappingCase => ({
      name: `multi-source Looping selects branch-specific object links with ${label}`,
      source: 'JSON mapping design §7.4.2, functoid 424 (not an upstream DotLiquid test)',
      adaptation: 'Two differently named object schemas map branch-specific fields into the same output record.',
      sourceSchema: source({ left: arrayOf(obj({ sku: str, qty: integer })), right: arrayOf(obj({ code: str, count: integer })) }),
      targetSchema: target({ result: arrayOf(obj({ name: str, count: integer })) }, []),
      input,
      expected,
      calls: [{ id: 'loop-object-sources', fid: 424, inputs: [p('left'), p('right')], to: ['result'] }],
      links: [
        link(['left', 'sku'], ['result', 'name']),
        link(['left', 'qty'], ['result', 'count']),
        link(['right', 'code'], ['result', 'name']),
        link(['right', 'count'], ['result', 'count']),
      ],
    })
  ),
  {
    name: 'object-array loop scopes First and Last to each person',
    source: 'Tags/StandardTagTests.cs::TestForWithNestedDictionary',
    adaptation: 'The upstream ID-keyed dictionary is represented as an array of objects for a JSON array mapping.',
    sourceSchema: source({ people: arrayOf(obj({ id: str, First: str, Last: str })) }),
    targetSchema: target({ people: arrayOf(obj({ first: str, last: str })) }),
    input: {
      people: [
        { id: 'ID1', First: 'Jane', Last: 'Green' },
        { id: 'ID2', First: 'Mike', Last: 'Doe' },
      ],
    },
    expected: {
      people: [
        { first: 'Jane', last: 'Green' },
        { first: 'Mike', last: 'Doe' },
      ],
    },
    links: [link(['people'], ['people']), link(['people', 'First'], ['people', 'first']), link(['people', 'Last'], ['people', 'last'])],
    reference: {
      template: '{"reference":"{% for item in content.people %}{{ item.id }}:{{ item.First }} {{ item.Last }},{% endfor %}"}',
      expected: { reference: 'ID1:Jane Green,ID2:Mike Doe,' },
    },
  },
  {
    name: 'DotLiquid README product list maps product fields into JSON objects',
    source: 'README.markdown',
    adaptation:
      'Maps the README product loop to JSON; its price, prettyprint, and paragraph filters are host extensions, not mapper filters.',
    sourceSchema: source({ products: arrayOf(obj({ name: str, price: num, description: str })) }),
    targetSchema: target({ products: arrayOf(obj({ name: str, price: num, description: str })) }),
    input: {
      products: [
        { name: 'Maple', price: 4.5, description: 'Red leaves' },
        { name: 'Pine', price: 7, description: 'Evergreen needles' },
      ],
    },
    expected: {
      products: [
        { name: 'Maple', price: 4.5, description: 'Red leaves' },
        { name: 'Pine', price: 7, description: 'Evergreen needles' },
      ],
    },
    links: [
      link(['products'], ['products']),
      link(['products', 'name'], ['products', 'name']),
      link(['products', 'price'], ['products', 'price']),
      link(['products', 'description'], ['products', 'description']),
    ],
  },
  {
    name: 'nullable object items preserve null and empty records at every loop position',
    source: 'Tags/StandardTagTests.cs::TestForWithNestedDictionary',
    adaptation: 'Extends the upstream object loop with JSON null and empty object elements.',
    sourceSchema: source({ people: arrayOf({ ...obj({ name: str }, []), type: ['object', 'null'] }) }),
    targetSchema: target({ people: arrayOf({ ...obj({ name: str }, []), type: ['object', 'null'] }) }),
    input: { people: [null, { name: 'Ada' }, null, {}, { name: 'Bea' }, null] },
    expected: { people: [null, { name: 'Ada' }, null, {}, { name: 'Bea' }, null] },
    links: [link(['people'], ['people']), link(['people', 'name'], ['people', 'name'])],
  },
  {
    name: 'nullable scalar items stay distinct from empty strings',
    source: 'Tags/StandardTagTests.cs::TestForWithVariable',
    adaptation: 'Extends the upstream scalar array loop with JSON null and empty-string elements.',
    sourceSchema: source({ array: arrayOf({ type: ['string', 'null'] }) }),
    targetSchema: target({ result: arrayOf({ type: ['string', 'null'] }) }),
    input: { array: ['a', null, '', 'b'] },
    expected: { result: ['a', null, '', 'b'] },
    links: scalarArrayLinks,
  },
  {
    name: 'a false middle loop condition omits the item without leaving a JSON comma',
    source: 'Tags/StandardTagTests.cs::TestForWithVariable; Tags/IfElseTests.cs::TestIfFromVariable',
    adaptation: 'Combines upstream loop/if behaviors into a BTM Value Mapping gate on a JSON array item.',
    sourceSchema: source({ array: arrayOf(obj({ include: bool, value: str })) }),
    targetSchema: target({ result: arrayOf(str) }),
    input: {
      array: [
        { include: true, value: 'a' },
        { include: false, value: 'b' },
        { include: true, value: 'c' },
      ],
    },
    expected: { result: ['a', 'c'] },
    links: [link(['array'], ['result'])],
    calls: [{ id: 'item-gate', fid: 375, inputs: [p('array', 'include'), p('array', 'value')], to: ['result', 'Item'] }],
    reference: {
      template: '{"reference":"{% for item in content.array %}{% if item.include %}{{ item.value }}{% endif %}{% endfor %}"}',
      expected: { reference: 'ac' },
    },
  },
  {
    name: 'upstream punctuation and quotes survive an escaped BTM property path',
    source: 'VariableTests.cs::TestStringWithSpecialChars',
    adaptation: 'The literal value is from upstream; the slash/bracket/space property names and JSON wrapper are mapper-specific.',
    sourceSchema: source({ 'a/b[0]': obj({ 'first name': str }) }),
    targetSchema: target({ 'quote"key': str }),
    input: { 'a/b[0]': { 'first name': 'hello! $!@.;"ddasd" ' } },
    expected: { 'quote"key': 'hello! $!@.;"ddasd" ' },
    links: [link(['a/b[0]', 'first name'], ['quote"key'])],
  },
  {
    name: 'JSON escaping preserves backslashes, controls, quotes, and Unicode',
    source: 'VariableTests.cs::TestStringWithSpecialChars',
    adaptation: 'Additional JSON control characters and a literal backslash are mapper-only regression cases.',
    ...scalar('value', 'line "one"\\two\n\r\t\b\f\u0000\u0001\u001f 🚀'),
    expected: { result: 'line "one"\\two\n\r\t\b\f\u0000\u0001\u001f 🚀' },
    links: [link(['value'], ['result'])],
  },
];
