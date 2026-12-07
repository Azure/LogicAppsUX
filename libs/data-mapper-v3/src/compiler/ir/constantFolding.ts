import type { MapExpression } from './mapIr';

type Constant = Extract<MapExpression, { kind: 'constant' }>;
type Call = Extract<MapExpression, { kind: 'call' }>;

/** Fold only pure operations for which the XSLT result is known and representable. */
export function foldConstantCall(call: Call): Constant | undefined {
  if (!call.args.length || call.args.some((arg) => arg.kind !== 'constant')) {
    return undefined;
  }
  const args = call.args as Constant[];
  const strings = args.map((arg) => arg.value);
  const id = call.functoid.functoidId;
  const string = (value: string): Constant => ({ kind: 'constant', value, valueType: 'string' });
  const boolean = (value: boolean): Constant => ({ kind: 'constant', value: String(value), valueType: 'boolean' });
  const number = (value: number): Constant | undefined => {
    const text = String(value);
    return Number.isFinite(value) && !/[eE]/.test(text) ? { kind: 'constant', value: text, valueType: 'number' } : undefined;
  };
  const numeric = (value: string): number | undefined => {
    const text = value.trim();
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(text)) {
      return undefined;
    }
    const parsed = Number(text);
    return Number.isFinite(parsed) ? parsed : undefined;
  };
  const a = strings[0];
  switch (id) {
    case 101:
      return number(a.indexOf(strings[1]) + 1);
    case 103:
      return string(a.replace(/[A-Z]/g, (char) => char.toLowerCase()));
    case 105:
      return number(Array.from(a).length);
    case 107:
      return string(strings.join(''));
    case 110:
      return string(a.replace(/[a-z]/g, (char) => char.toUpperCase()));
    case 126: {
      const code = numeric(a);
      return code !== undefined && Number.isInteger(code) && code >= 32 && code <= 126 ? string(String.fromCharCode(code)) : undefined;
    }
    case 127:
      return a.length && a.charCodeAt(0) >= 32 && a.charCodeAt(0) <= 126 ? string(String(a.charCodeAt(0))) : undefined;
    case 128:
    case 129: {
      const n = numeric(a);
      return n !== undefined && Number.isSafeInteger(n) && n >= 0 ? string(n.toString(id === 128 ? 16 : 8).toUpperCase()) : undefined;
    }
    case 317:
      return boolean(a !== '');
  }
  const numbers = strings.map(numeric);
  if (numbers.some((value) => value === undefined)) {
    return undefined;
  }
  const values = numbers as number[];
  const x = values[0];
  const y = values[1];
  switch (id) {
    case 111:
      return number(Math.abs(x));
    case 112:
      return number(Math.floor(x));
    case 113:
      return number(Math.max(...values));
    case 114:
      return number(Math.min(...values));
    case 115:
      return y === 0 ? undefined : number(x % y);
    case 116:
      return values.length === 1 ? number(Math.round(x)) : undefined;
    case 117:
      return number(Math.sqrt(x));
    case 118:
      return number(values.reduce((acc, value) => acc + value, 0));
    case 119:
      return number(values.slice(1).reduce((acc, value) => acc - value, x));
    case 120:
      return number(values.reduce((acc, value) => acc * value, 1));
    case 121:
      return y === 0 ? undefined : number(x / y);
    case 130:
      return number(Math.atan(x));
    case 131:
      return number(Math.cos(x));
    case 132:
      return number(Math.sin(x));
    case 133:
      return number(Math.tan(x));
    case 134:
      return number(Math.exp(x));
    case 135:
      return number(Math.log(x));
    case 136:
      return number(10 ** x);
    case 137:
      return number(Math.log10(x));
    case 138:
      return number(x ** y);
    case 139:
      return number(Math.log(x) / Math.log(y));
    case 311:
      return boolean(x > y);
    case 312:
      return boolean(x >= y);
    case 313:
      return boolean(x < y);
    case 314:
      return boolean(x <= y);
    case 315:
      return boolean(x === y);
    case 316:
      return boolean(x !== y);
    default:
      return undefined;
  }
}
