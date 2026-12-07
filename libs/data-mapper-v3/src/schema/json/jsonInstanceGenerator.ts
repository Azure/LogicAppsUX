import { isIP } from 'net';
import type { JsonNodeInfo, SchemaNode, SchemaTree } from '../../model/schemaModel';

const MAX_SAMPLE_ARRAY_ITEMS = 100;
const MAX_SAMPLE_STRING_LENGTH = 4096;
const MAX_SAMPLE_NODES = 20000;

/** Generate a JSON sample without loading a schema or executing user patterns. */
export class JsonInstanceGenerator {
  private values: Record<string, unknown> = {};
  private visits = 0;

  public generate(schema: SchemaTree, testValues: Record<string, unknown> = {}): string {
    if (schema.sourceFormat !== 'jsonSchema' || !schema.rootElement.json) {
      throw new Error('JSON instance generation requires a JSON Schema tree');
    }
    this.values = testValues;
    this.visits = 0;
    const paths = new Set<string>();
    const collect = (node: SchemaNode): void => {
      if (paths.has(node.path)) {
        throw new Error(`Ambiguous JSON schema path '${node.path}'`);
      }
      paths.add(node.path);
      node.children.forEach(collect);
    };
    collect(schema.rootElement);
    for (const path of Object.keys(testValues)) {
      if (!paths.has(path)) {
        throw new Error(`Unresolved JSON schema path '${path}'`);
      }
    }
    return JSON.stringify(this.generateNode(schema.rootElement, 0), null, 2);
  }

  private generateNode(node: SchemaNode, depth: number): unknown {
    if (depth > 256 || ++this.visits > MAX_SAMPLE_NODES) {
      throw new Error('JSON instance generation exceeded its depth or size limit');
    }
    const info = this.info(node);
    if (node.restrictions?.pattern !== undefined) {
      throw new Error(`Cannot safely generate a JSON sample for '${node.path}' with a pattern constraint`);
    }
    if (Object.prototype.hasOwnProperty.call(this.values, node.path)) {
      const value = this.coerce(this.values[node.path], info);
      if (!this.matches(node, value)) {
        throw new Error(`Test value for '${node.path}' does not satisfy its JSON Schema`);
      }
      return value;
    }
    const candidates = [
      ...(info.examples || []),
      ...(info.defaultValue === undefined ? [] : [info.defaultValue]),
      ...(info.enumValues || []),
    ];
    if (!this.hasDescendantOverride(node)) {
      for (const candidate of candidates) {
        if (this.matches(node, candidate)) {
          return candidate;
        }
      }
    }
    let value: unknown;
    switch (info.jsonType) {
      case 'object':
        value = this.generateObject(node, depth);
        break;
      case 'array':
        value = this.generateArray(node, depth);
        break;
      case 'string':
        value = this.generateString(node);
        break;
      case 'integer':
      case 'number':
        value = this.generateNumber(node);
        break;
      case 'boolean':
        value = false;
        break;
      case 'null':
        value = null;
        break;
    }
    if (this.matches(node, value)) {
      return value;
    }
    if (info.nullable && this.matches(node, null)) {
      return null;
    }
    throw new Error(`Cannot generate a valid JSON sample for '${node.path}'`);
  }

  private generateObject(node: SchemaNode, depth: number): Record<string, unknown> {
    const value: Record<string, unknown> = Object.create(null);
    for (const child of node.children) {
      const info = this.info(child);
      Object.defineProperty(value, info.propertyName, {
        value: this.generateNode(child, depth + 1),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return value;
  }

  private generateArray(node: SchemaNode, depth: number): unknown[] {
    const info = this.info(node);
    const count = info.maxItems === 0 ? 0 : Math.max(info.minItems ?? 0, 1);
    if (count > MAX_SAMPLE_ARRAY_ITEMS) {
      throw new Error(`Cannot generate more than ${MAX_SAMPLE_ARRAY_ITEMS} sample items for '${node.path}'`);
    }
    const item = node.children.find((child) => child.json?.isArrayItem);
    const itemCandidates = [...(info.itemExamples || []), ...(info.itemDefaultValue === undefined ? [] : [info.itemDefaultValue])];
    return Array.from({ length: count }, () => {
      if (item) {
        return this.generateNode(item, depth + 1);
      }
      const candidate = this.hasDescendantOverride(node)
        ? undefined
        : itemCandidates.find((value) => (value === null ? !!info.itemNullable : this.matchesObject(node, value)));
      return candidate === undefined ? this.generateObject(node, depth + 1) : candidate;
    });
  }

  private generateString(node: SchemaNode): string {
    const info = this.info(node);
    const min = node.restrictions?.minLength ?? 0;
    const max = node.restrictions?.maxLength ?? Number.POSITIVE_INFINITY;
    if (min > MAX_SAMPLE_STRING_LENGTH) {
      throw new Error(`JSON sample string for '${node.path}' exceeds the size limit`);
    }
    const samples: Record<string, string> = {
      'date-time': '2000-01-01T00:00:00Z',
      date: '2000-01-01',
      time: '00:00:00Z',
      email: 'user@example.com',
      hostname: 'example.com',
      ipv4: '192.0.2.1',
      ipv6: '2001:db8::1',
      uri: 'https://example.com/',
      uuid: '00000000-0000-4000-8000-000000000000',
    };
    if (info.format && !Object.prototype.hasOwnProperty.call(samples, info.format)) {
      throw new Error(`Cannot safely generate a JSON sample for unsupported format '${info.format}' at '${node.path}'`);
    }
    const base = info.format ? samples[info.format] : info.propertyName || 'value';
    const length = Math.min(max, Math.max(min, Array.from(base).length));
    const characters = Array.from(base).slice(0, length);
    return characters.join('') + 'x'.repeat(length - characters.length);
  }

  private generateNumber(node: SchemaNode): number {
    const restrictions = node.restrictions;
    const integer = this.info(node).jsonType === 'integer';
    const lower = restrictions?.minInclusive ?? restrictions?.minExclusive;
    const upper = restrictions?.maxInclusive ?? restrictions?.maxExclusive;
    const candidates = [0, 1, -1, 10];
    if (lower !== undefined) {
      candidates.push(integer ? (restrictions?.minExclusive !== undefined ? Math.floor(lower) + 1 : Math.ceil(lower)) : lower);
      if (!integer && restrictions?.minExclusive !== undefined) {
        candidates.push(lower + Math.max(Math.abs(lower) * Number.EPSILON * 2, Number.EPSILON));
      }
    }
    if (upper !== undefined) {
      candidates.push(integer ? (restrictions?.maxExclusive !== undefined ? Math.ceil(upper) - 1 : Math.floor(upper)) : upper);
      if (!integer && restrictions?.maxExclusive !== undefined) {
        candidates.push(upper - Math.max(Math.abs(upper) * Number.EPSILON * 2, Number.EPSILON));
      }
    }
    if (lower !== undefined && upper !== undefined) {
      candidates.push((lower + upper) / 2);
    }
    const found = candidates.find((candidate) => this.matches(node, candidate));
    if (found === undefined) {
      throw new Error(`Cannot generate a valid JSON number for '${node.path}'`);
    }
    return found;
  }

  private matches(node: SchemaNode, value: unknown): boolean {
    const info = this.info(node);
    if (node.restrictions?.pattern !== undefined) {
      return false;
    }
    if (info.enumValues && !info.enumValues.some((candidate) => this.equalJson(candidate, value))) {
      return false;
    }
    if (info.constValue !== undefined && !this.equalJson(info.constValue, value)) {
      return false;
    }
    if (value === null) {
      return info.nullable || info.jsonType === 'null';
    }
    switch (info.jsonType) {
      case 'object':
        return this.matchesObject(node, value);
      case 'array': {
        if (!Array.isArray(value) || value.length < (info.minItems ?? 0) || value.length > (info.maxItems ?? Number.POSITIVE_INFINITY)) {
          return false;
        }
        const item = node.children.find((child) => child.json?.isArrayItem);
        return value.every((entry) =>
          item ? this.matches(item, entry) : entry === null ? !!info.itemNullable : this.matchesObject(node, entry)
        );
      }
      case 'string': {
        if (typeof value !== 'string') {
          return false;
        }
        const length = Array.from(value).length;
        return (
          length >= (node.restrictions?.minLength ?? 0) &&
          length <= (node.restrictions?.maxLength ?? Number.POSITIVE_INFINITY) &&
          this.matchesFormat(info.format, value)
        );
      }
      case 'integer':
      case 'number':
        return (
          typeof value === 'number' &&
          Number.isFinite(value) &&
          (info.jsonType !== 'integer' || Number.isSafeInteger(value)) &&
          (node.restrictions?.minInclusive === undefined || value >= node.restrictions.minInclusive) &&
          (node.restrictions?.maxInclusive === undefined || value <= node.restrictions.maxInclusive) &&
          (node.restrictions?.minExclusive === undefined || value > node.restrictions.minExclusive) &&
          (node.restrictions?.maxExclusive === undefined || value < node.restrictions.maxExclusive)
        );
      case 'boolean':
        return typeof value === 'boolean';
      case 'null':
        return false;
    }
  }

  private matchesObject(node: SchemaNode, value: unknown): boolean {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return false;
    }
    const object = value as Record<string, unknown>;
    const names = new Set(node.children.map((child) => this.info(child).propertyName));
    if (node.json?.additionalProperties === false && Object.keys(object).some((name) => !names.has(name))) {
      return false;
    }
    return node.children.every((child) => {
      const info = this.info(child);
      const present = Object.prototype.hasOwnProperty.call(object, info.propertyName);
      return present ? this.matches(child, object[info.propertyName]) : !info.required;
    });
  }

  private matchesFormat(format: string | undefined, value: string): boolean {
    if (!format) {
      return true;
    }
    switch (format) {
      case 'date-time':
        return (
          /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i.test(value) &&
          this.validDate(value.slice(0, 10)) &&
          !Number.isNaN(Date.parse(value))
        );
      case 'date':
        return this.validDate(value);
      case 'time':
        return /^\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i.test(value) && !Number.isNaN(Date.parse(`2000-01-01T${value}`));
      case 'email':
        return (
          /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@/i.test(value) &&
          value.split('@').length === 2 &&
          this.validHostname(value.split('@')[1])
        );
      case 'hostname':
        return this.validHostname(value);
      case 'ipv4':
        return isIP(value) === 4;
      case 'ipv6':
        return isIP(value) === 6;
      case 'uri':
        try {
          return /^[\x21-\x7e]+$/.test(value) && !/%(?![a-f\d]{2})/i.test(value) && !!new URL(value).protocol;
        } catch {
          return false;
        }
      case 'uuid':
        return /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(value);
      default:
        return false;
    }
  }

  private validDate(value: string): boolean {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      return false;
    }
    const date = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
  }

  private validHostname(value: string): boolean {
    return (
      value.length <= 253 &&
      value.split('.').every((label) => label.length > 0 && label.length <= 63 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label))
    );
  }

  private coerce(value: unknown, info: JsonNodeInfo): unknown {
    if (typeof value !== 'string' || info.jsonType === 'string') {
      return value;
    }
    try {
      return JSON.parse(value);
    } catch {
      return value;
    }
  }

  private info(node: SchemaNode): JsonNodeInfo {
    if (!node.json) {
      throw new Error(`Missing JSON Schema metadata for '${node.path}'`);
    }
    return node.json;
  }

  private hasDescendantOverride(node: SchemaNode): boolean {
    return Object.keys(this.values).some((path) => path.startsWith(`${node.path}/`));
  }

  private equalJson(left: unknown, right: unknown): boolean {
    if (left === right) {
      return true;
    }
    if (!left || !right || typeof left !== 'object' || typeof right !== 'object') {
      return false;
    }
    if (Array.isArray(left) || Array.isArray(right)) {
      return (
        Array.isArray(left) &&
        Array.isArray(right) &&
        left.length === right.length &&
        left.every((value, index) => this.equalJson(value, right[index]))
      );
    }
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    return (
      leftKeys.length === rightKeys.length &&
      leftKeys.every(
        (key) =>
          Object.prototype.hasOwnProperty.call(right, key) &&
          this.equalJson((left as Record<string, unknown>)[key], (right as Record<string, unknown>)[key])
      )
    );
  }
}
