import { FunctoidRegistry } from '../../functoids/functoidRegistry';
import { tag } from './liquidSyntax';

export type LiquidExtensionValueType = 'string' | 'number' | 'boolean' | 'array' | 'object' | 'null';
export type LiquidExtensionInputType = LiquidExtensionValueType | 'integer' | 'unknown';
export type LiquidExtensionArrayElementType = LiquidExtensionValueType | 'unknown';
export type LiquidExtensionLiteral = string | number | boolean | null;

export interface LiquidExtensionResult {
  expression: string;
  setup: string;
  valueType: LiquidExtensionValueType;
  /** Present on array results; unknown must not be assumed to be a primitive. */
  arrayElementType?: LiquidExtensionArrayElementType;
  guard?: string;
}

/** Optional schema information is needed for polymorphic switch/default results. */
export interface LiquidExtensionOptions {
  argumentTypes?: readonly LiquidExtensionInputType[];
  argumentElementTypes?: readonly LiquidExtensionInputType[];
  /** Literal values before the caller hoists them into Liquid variables. */
  argumentLiterals?: readonly (LiquidExtensionLiteral | undefined)[];
}

const filters: Record<number, string> = {
  9103: 'Strip',
  9104: 'Downcase | Capitalize',
  9105: 'Truncate',
  9106: 'TruncateWords',
  9107: 'StripHtml',
  9108: 'StripNewlines',
  9109: 'NewlineToBr',
  9110: 'Escape',
  9111: 'UrlEncode',
  9112: 'UrlDecode',
  9130: 'Currency',
  9140: 'Date',
  9150: 'Split',
  9151: 'Uniq',
  9152: 'Sort',
  9153: 'Compact',
};

function literalType(expression: string): LiquidExtensionInputType {
  const value = expression.trim();
  if (value === 'nil' || value === 'null') {
    return 'null';
  }
  if (value === 'true' || value === 'false') {
    return 'boolean';
  }
  if (/^-?\d+(?:\.\d+)?$/.test(value)) {
    return 'number';
  }
  if (/^'[^']*'$/.test(value) || /^"[^"]*"$/.test(value)) {
    return 'string';
  }
  return 'unknown';
}

function literalValue(
  args: string[],
  index: number,
  options?: LiquidExtensionOptions
): { known: true; value: LiquidExtensionLiteral } | { known: false } {
  const hint = options?.argumentLiterals?.[index];
  if (hint !== undefined) {
    return { known: true, value: hint };
  }
  const expression = args[index].trim();
  switch (literalType(expression)) {
    case 'null':
      return { known: true, value: null };
    case 'boolean':
      return { known: true, value: expression === 'true' };
    case 'number':
      return { known: true, value: Number(expression) };
    case 'string':
      return { known: true, value: expression.slice(1, -1) };
    default:
      return { known: false };
  }
}

function argumentType(args: string[], index: number, options?: LiquidExtensionOptions): LiquidExtensionInputType {
  const type = options?.argumentTypes?.[index];
  if (type && type !== 'unknown') {
    return type;
  }
  const literal = literalValue(args, index, options);
  if (!literal.known) {
    return 'unknown';
  }
  if (literal.value === null) {
    return 'null';
  }
  return typeof literal.value === 'number' ? 'number' : typeof literal.value === 'boolean' ? 'boolean' : 'string';
}

function resultIndexes(id: number, args: string[]): number[] {
  const indexes = id === 9125 ? [0, 1] : Array.from({ length: Math.floor((args.length - 1) / 2) }, (_, index) => 2 + index * 2);
  if (id === 9124 && args.length % 2 === 0) {
    indexes.push(args.length - 1);
  }
  return indexes;
}

function selectedResultType(id: number, args: string[], options?: LiquidExtensionOptions): LiquidExtensionValueType | undefined {
  const types = resultIndexes(id, args).map((index) => argumentType(args, index, options));
  if (types.includes('unknown')) {
    return undefined;
  }
  const nonNullTypes = new Set(types.filter((type) => type !== 'null').map((type) => (type === 'integer' ? 'number' : type)));
  return nonNullTypes.size === 0 ? 'null' : nonNullTypes.size === 1 ? ([...nonNullTypes][0] as LiquidExtensionValueType) : undefined;
}

function arrayElementType(type: LiquidExtensionInputType | undefined): LiquidExtensionArrayElementType {
  return type === 'integer' ? 'number' : (type ?? 'unknown');
}

function selectedArrayElementType(
  id: number,
  args: string[],
  options?: LiquidExtensionOptions
): LiquidExtensionArrayElementType | undefined {
  const types = resultIndexes(id, args)
    .filter((index) => argumentType(args, index, options) === 'array')
    .map((index) => arrayElementType(options?.argumentElementTypes?.[index]));
  const unique = new Set(types);
  return types.length > 0 && !unique.has('unknown') && unique.size === 1 ? types[0] : undefined;
}

/** Explains why an extension invocation cannot safely be represented. */
export function getLiquidExtensionUnsupportedReason(id: number, args: string[], options?: LiquidExtensionOptions): string | undefined {
  const definition = FunctoidRegistry.getInstance().getFunctoid(id);
  if (!definition?.liquidOnly) {
    return undefined;
  }
  if (args.length < definition.minInputs || args.length > definition.maxInputs) {
    const expected =
      definition.minInputs === definition.maxInputs ? `${definition.minInputs}` : `${definition.minInputs}-${definition.maxInputs}`;
    return `${definition.name} requires ${expected} input(s), but received ${args.length}.`;
  }
  if (id === 9124 || id === 9125) {
    const type = selectedResultType(id, args, options);
    if (!type) {
      return `${definition.name} needs a single known result type across all alternatives. Connect values of the same JSON type or use typed literals.`;
    }
    if (type === 'array' && !selectedArrayElementType(id, args, options)) {
      return `${definition.name} requires the same known array item type for all alternatives. Connect arrays with matching JSON item schemas.`;
    }
  }
  if (id === 9126) {
    return 'Value Changed requires compiler-managed loop-scoped state; connect it inside a mapped array.';
  }
  if ([9151, 9152, 9153].includes(id) && options?.argumentTypes?.[0] && options.argumentTypes[0] !== 'array') {
    return `${definition.name} requires an array input with a known JSON type.`;
  }
  if (id === 9152 && args.length === 2) {
    const descending = literalValue(args, 1, options);
    if (
      !descending.known ||
      !(descending.value === false || (typeof descending.value === 'string' && descending.value.toLowerCase().trim() === 'false'))
    ) {
      return 'Descending or dynamically ordered Sort Values cannot produce a typed reversed array in DotLiquid 2.0.361. Omit the descending input or sort upstream.';
    }
  }
  const elementType = options?.argumentElementTypes?.[0];
  if ([9151, 9152, 9153].includes(id) && (!elementType || !['string', 'number', 'integer', 'boolean', 'null'].includes(elementType))) {
    return `${definition.name} requires a homogeneous scalar array; object, nested-array and unknown item types are not supported.`;
  }
  if (id === 9151 && elementType === 'number') {
    return 'Distinct Values cannot reliably compare JSON numbers stored as different .NET numeric types. Use an integer array or deduplicate upstream.';
  }
  if (id === 9152 && (elementType === 'number' || elementType === 'integer')) {
    return 'Sort Values cannot safely compare JSON numbers stored as different .NET numeric types in DotLiquid 2.0.361. Sort the numeric array upstream.';
  }
  if (id === 9154) {
    for (let index = 0; index < args.length; index++) {
      const type = argumentType(args, index, options);
      if (['array', 'object', 'boolean', 'null'].includes(type)) {
        return 'Number Sequence requires integer bounds between -2147483648 and 2147483647. Provide a whole number or an integer-valued input.';
      }
      const literal = literalValue(args, index, options);
      if (!literal.known) {
        continue;
      }
      const value = typeof literal.value === 'string' ? literal.value.trim() : literal.value;
      if (
        (typeof value !== 'string' && typeof value !== 'number') ||
        !/^[+-]?\d+(?:\.0+)?$/.test(String(value)) ||
        !Number.isInteger(Number(value)) ||
        Number(value) < -2147483648 ||
        Number(value) > 2147483647
      ) {
        return 'Number Sequence requires integer bounds between -2147483648 and 2147483647. Provide a whole number or an integer-valued input.';
      }
      if (index === args.length - 1 && Number(value) === 2147483647) {
        return 'DotLiquid 2.0.361 cannot safely terminate a Number Sequence ending at 2147483647. Use an end value of at most 2147483646.';
      }
    }
  }
  return undefined;
}

/**
 * Emit expressions and setup using only DotLiquid 2.0.361 built-ins.
 * Collection operators require scalar arrays, as documented by the registry.
 * Undefined means the caller must produce an unsupported diagnostic, not fall
 * back to an XSLT or a newer DotLiquid filter.
 */
export function emitLiquidExtension(
  id: number,
  args: string[],
  nextTemp: () => string,
  options?: LiquidExtensionOptions
): LiquidExtensionResult | undefined {
  const definition = FunctoidRegistry.getInstance().getFunctoid(id);
  if (!definition?.liquidOnly || getLiquidExtensionUnsupportedReason(id, args, options)) {
    return undefined;
  }

  let setup = '';
  const inputs = args.map((expression) => {
    const variable = nextTemp();
    setup += tag(`assign ${variable} = ${expression}`);
    return variable;
  });
  const result = nextTemp();
  const assign = (expression: string): void => {
    setup += tag(`assign ${result} = ${expression}`);
  };

  if (id === 9101 || id === 9102) {
    const pattern = nextTemp();
    const escaped = ['\\', '.', '*', '+', '?', '|', '{', '[', '(', ')', '^', '$']
      .map((character) => {
        const literal = character === '\\' ? '\\\\' : `\\${character}`;
        return ` | Replace: '${literal}', '${literal}'`;
      })
      .join('');
    setup += tag(`assign ${pattern} = ${inputs[1]}${escaped}`);
    let replacement = inputs[2];
    if (id === 9101) {
      replacement = nextTemp();
      // Regex.Replace expands dollar substitutions; ReplaceFirst uses a literal replacement.
      setup += tag(`assign ${replacement} = ${inputs[2]} | Replace: '\\$', '$$$$'`);
    }
    assign(`${inputs[0]} | ${id === 9101 ? 'Replace' : 'ReplaceFirst'}: ${pattern}, ${replacement}`);
    return { expression: result, setup, valueType: 'string' };
  }

  if (id >= 9120 && id <= 9123) {
    const operator = { 9120: 'contains', 9121: 'startsWith', 9122: 'endsWith', 9123: 'hasValue' }[id];
    assign('false');
    setup += tag(`if ${inputs[0]} ${operator} ${inputs[1]}`) + tag(`assign ${result} = true`) + tag('endif');
    return { expression: result, setup, valueType: 'boolean' };
  }

  if (id === 9124) {
    assign('nil');
    setup += tag(`case ${inputs[0]}`);
    for (let index = 1; index + 1 < inputs.length; index += 2) {
      setup += tag(`when ${inputs[index]}`) + tag(`assign ${result} = ${inputs[index + 1]}`);
    }
    if (inputs.length % 2 === 0) {
      setup += tag('else') + tag(`assign ${result} = ${inputs[inputs.length - 1]}`);
    }
    setup += tag('endcase');
    const valueType = selectedResultType(id, args, options)!;
    return {
      expression: result,
      setup,
      valueType,
      ...(valueType === 'array' ? { arrayElementType: selectedArrayElementType(id, args, options)! } : {}),
    };
  }

  if (id === 9125) {
    setup +=
      tag(`if ${inputs[0]} == nil`) +
      tag(`assign ${result} = ${inputs[1]}`) +
      tag(`elsif ${inputs[0]} == ''`) +
      tag(`assign ${result} = ${inputs[1]}`) +
      tag('else') +
      tag(`assign ${result} = ${inputs[0]}`) +
      tag('endif');
    const valueType = selectedResultType(id, args, options)!;
    return {
      expression: result,
      setup,
      valueType,
      ...(valueType === 'array' ? { arrayElementType: selectedArrayElementType(id, args, options)! } : {}),
    };
  }

  if (id === 9154) {
    const bounds = inputs.length === 1 ? ['1', inputs[0]] : inputs;
    const normalized = bounds.map((bound) => {
      const text = nextTemp();
      const unmatched = nextTemp();
      const integer = nextTemp();
      setup += `${tag(`capture ${text}`)}{{ ${bound} }}${tag('endcapture')}`;
      setup += tag(`assign ${text} = ${text} | Strip`);
      setup += tag(`assign ${unmatched} = ${text} | Replace: '^[+-]?[0-9]+(\\.0+)?$', ''`);
      setup += tag(`assign ${integer} = nil`);
      setup += tag(`if ${text} != '' and ${unmatched} == ''`) + tag(`assign ${integer} = ${bound} | Round: 0`) + tag('endif');
      return { integer };
    });
    const guard = normalized
      .map(
        ({ integer }, index) =>
          `${integer} != nil and ${integer} >= -2147483648 and ${integer} <= ${index === normalized.length - 1 ? 2147483646 : 2147483647}`
      )
      .join(' and ');
    assign('nil');
    setup += tag(`if ${guard}`) + tag(`assign ${result} = (${normalized[0].integer}..${normalized[1].integer})`) + tag('endif');
    return { expression: result, setup, valueType: 'array', arrayElementType: 'number', guard };
  }

  const filter = filters[id];
  if (!filter) {
    return undefined;
  }
  const filterArguments = id === 9152 ? [] : inputs.slice(1);
  assign(`${inputs[0]} | ${filter}${filterArguments.length ? `: ${filterArguments.join(', ')}` : ''}`);
  if (id >= 9150 && id <= 9153) {
    return {
      expression: result,
      setup,
      valueType: 'array',
      arrayElementType: id === 9150 ? 'string' : arrayElementType(options?.argumentElementTypes?.[0]),
    };
  }
  return { expression: result, setup, valueType: 'string' };
}
