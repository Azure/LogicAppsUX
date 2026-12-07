import type { JsonNodeInfo, JsonSchemaType, SchemaDiagnostic, SchemaNode, SchemaRestriction, SchemaTree } from '../../model/schemaModel';
import { SchemaNodeType } from '../../model/schemaModel';
import { JsonSchemaDocuments, type JsonSchemaDocument } from './jsonSchemaDocument';
import { appendJsonPointer, appendJsonSchemaPath, escapeJsonSchemaPathSegment } from './jsonSchemaPath';

type SchemaObject = Record<string, unknown>;

interface Fragment {
  schema: SchemaObject;
  document: JsonSchemaDocument;
  pointer: string;
  references: ReadonlySet<string>;
}

interface ResolvedSchema {
  fragments: Fragment[];
  type: JsonSchemaType;
  nullable: boolean;
  enumValues?: unknown[];
  constValue?: unknown;
}

interface NodeContext {
  name: string;
  path: string;
  accessPath: string[];
  required: boolean;
  isArrayItem: boolean;
  repeatItem?: boolean;
  root?: boolean;
  arrayDepth: number;
  depth: number;
}

const MAX_EXPANSION_DEPTH = 256;
const MAX_TREE_NODES = 20000;
const MAX_EXPANDED_FRAGMENTS = 50000;
const ALL_TYPES: JsonSchemaType[] = ['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'];
const UNSUPPORTED_KEYWORDS = [
  'oneOf',
  'anyOf',
  'not',
  'if',
  'then',
  'else',
  'dependencies',
  'dependentSchemas',
  'patternProperties',
  'propertyNames',
  'unevaluatedProperties',
  'unevaluatedItems',
  'contains',
  'minContains',
  'maxContains',
  'prefixItems',
  'additionalItems',
  'minProperties',
  'maxProperties',
  'multipleOf',
  'nullable',
  '$vocabulary',
  '$dynamicRef',
  '$recursiveRef',
  '$dynamicAnchor',
  '$recursiveAnchor',
];
const REF_SIBLING_ANNOTATIONS = new Set([
  '$ref',
  '$schema',
  '$id',
  'id',
  '$defs',
  'definitions',
  'title',
  'description',
  '$comment',
  'default',
  'examples',
  'deprecated',
  'readOnly',
  'writeOnly',
]);

/**
 * Parse JSON Schema without filesystem or network access. Imported document keys
 * are absolute paths or paths relative to the main schema's directory. References
 * are confined to its nearest Schemas directory, or its own directory when there
 * is no Schemas ancestor. Unsupported or recursive shapes throw instead of being
 * approximated; open-object limitations are reported in SchemaTree.diagnostics.
 */
export class JsonSchemaParser {
  public parse(content: string, filePath: string, importedSchemas: Map<string, string> = new Map(), rootName?: string): SchemaTree {
    return new JsonSchemaTreeBuilder(content, filePath, importedSchemas).build(rootName);
  }
}

class JsonSchemaTreeBuilder {
  private readonly documents: JsonSchemaDocuments;
  private readonly diagnostics: SchemaDiagnostic[] = [];
  private readonly checkedDocuments = new Set<string>();
  private nodeCount = 0;
  private fragmentCount = 0;

  constructor(
    content: string,
    private readonly filePath: string,
    importedSchemas: Map<string, string>
  ) {
    this.documents = new JsonSchemaDocuments(content, filePath, importedSchemas);
  }

  public build(rootName?: string): SchemaTree {
    const document = this.documents.main;
    const root = this.asSchema(document.root, document, '');
    this.checkDocument(document);
    const title = typeof root.title === 'string' && root.title.length > 0 ? root.title : undefined;
    const filename = this.filePath
      .replace(/\\/g, '/')
      .split('/')
      .pop()
      ?.replace(/\.json$/i, '');
    const name = rootName || title || filename || 'Root';
    this.validateName(name);
    const fragment: Fragment = { schema: root, document, pointer: '', references: new Set() };
    const rootElement = this.buildNode([fragment], {
      name,
      path: `/${escapeJsonSchemaPathSegment(name)}`,
      accessPath: [],
      required: true,
      isArrayItem: false,
      root: true,
      arrayDepth: 0,
      depth: 0,
    });
    return {
      rootElement,
      namespaces: {},
      filePath: this.filePath,
      sourceFormat: 'jsonSchema',
      ...(typeof root.$schema === 'string' ? { jsonSchemaDialect: root.$schema } : {}),
      ...(this.diagnostics.length ? { diagnostics: this.diagnostics } : {}),
    };
  }

  private buildNode(rawFragments: Fragment[], context: NodeContext): SchemaNode {
    this.checkDepth(context.depth);
    if (++this.nodeCount > MAX_TREE_NODES) {
      throw new Error(`JSON Schema exceeds the ${MAX_TREE_NODES} node expansion limit`);
    }
    const resolved = this.resolve(rawFragments, context.depth);
    const first = rawFragments[0];
    const type = resolved.type;
    const arrayDepth = context.arrayDepth + (type === 'array' ? 1 : 0);
    const format = this.commonString(resolved.fragments, 'format');
    const json: JsonNodeInfo = {
      pointer: first.pointer,
      documentPath: first.document.path,
      propertyName: context.name,
      accessPath: context.accessPath,
      jsonType: type,
      nullable: resolved.nullable,
      required: context.required,
      isArrayItem: context.isArrayItem,
      ...(arrayDepth ? { arrayDepth } : {}),
      ...(format !== undefined ? { format } : {}),
      ...(resolved.enumValues ? { enumValues: resolved.enumValues } : {}),
      ...(resolved.constValue !== undefined ? { constValue: resolved.constValue } : {}),
    };
    const examples = this.firstValue(resolved.fragments, 'examples');
    if (examples !== undefined) {
      if (!Array.isArray(examples)) {
        throw this.error(first, 'examples must be an array');
      }
      json.examples = examples;
    }
    const defaultValue = this.firstValue(resolved.fragments, 'default');
    if (defaultValue !== undefined) {
      json.defaultValue = defaultValue;
    }
    const restrictions = this.restrictions(resolved);
    const node: SchemaNode = {
      name: context.name,
      path: context.path,
      schemaPath: context.path,
      structuralPath: context.path,
      instancePath: context.path,
      type: SchemaNodeType.Element,
      ...(this.dataType(type) ? { dataType: this.dataType(type) } : {}),
      nillable: resolved.nullable,
      children: [],
      attributes: [],
      minOccurs: context.required ? 1 : 0,
      maxOccurs: context.repeatItem || (type === 'array' && !context.root) ? 'unbounded' : 1,
      isOptional: !context.required,
      json,
      ...(restrictions ? { restrictions } : {}),
    };
    const description = this.commonString(resolved.fragments, 'description', false);
    if (description) {
      node.annotation = description;
    }
    if (defaultValue !== undefined && (defaultValue === null || typeof defaultValue !== 'object')) {
      node.defaultValue = this.lexical(defaultValue);
    }
    if (resolved.constValue !== undefined && (resolved.constValue === null || typeof resolved.constValue !== 'object')) {
      node.fixedValue = this.lexical(resolved.constValue);
    }

    if (type === 'object') {
      this.populateObject(node, resolved.fragments, context.accessPath, arrayDepth, context.depth + 1);
    } else if (type === 'array') {
      this.populateArray(node, resolved.fragments, context, arrayDepth);
    } else {
      this.rejectMismatchedShape(resolved.fragments, type);
    }
    return node;
  }

  private populateObject(node: SchemaNode, fragments: Fragment[], accessPath: string[], arrayDepth: number, depth: number): void {
    const properties = new Map<string, Fragment[]>();
    const required = new Set<string>();
    const closedProperties: Array<{ fragment: Fragment; names: Set<string> }> = [];
    let closed = false;
    for (const fragment of fragments) {
      const { schema, document, pointer } = fragment;
      if (schema.items !== undefined) {
        throw this.error(fragment, 'items cannot describe an object');
      }
      if (schema.dependentRequired !== undefined) {
        this.diagnostics.push({
          severity: 'warning',
          pointer,
          documentPath: document.path,
          message: 'Conditional property requirements are enforced by schema validation but are not shown as static required fields.',
        });
      }
      const propertySchemas = schema.properties === undefined ? undefined : this.asObject(schema.properties, fragment, 'properties');
      const names = propertySchemas ? document.keys.get(propertySchemas) || Object.keys(propertySchemas) : [];
      for (const name of names) {
        this.validateName(name);
        const propertyPointer = appendJsonPointer(appendJsonPointer(pointer, 'properties'), name);
        const child: Fragment = {
          schema: this.asSchema(propertySchemas![name], document, propertyPointer),
          document,
          pointer: propertyPointer,
          references: fragment.references,
        };
        const existing = properties.get(name) || [];
        existing.push(child);
        properties.set(name, existing);
      }
      if (schema.required !== undefined) {
        if (!Array.isArray(schema.required) || schema.required.some((name) => typeof name !== 'string')) {
          throw this.error(fragment, 'required must be an array of property names');
        }
        if (new Set(schema.required).size !== schema.required.length) {
          throw this.error(fragment, 'required contains duplicate property names');
        }
        for (const name of schema.required as string[]) {
          required.add(name);
        }
      }
      if (schema.additionalProperties !== undefined && typeof schema.additionalProperties !== 'boolean') {
        throw this.error(fragment, 'schema-valued additionalProperties is not supported');
      }
      if (schema.additionalProperties === false) {
        closed = true;
        closedProperties.push({ fragment, names: new Set(names) });
      }
    }
    for (const name of required) {
      if (!properties.has(name)) {
        throw this.error(fragments[0], `required property '${name}' has no declared schema`);
      }
    }
    for (const { fragment, names } of closedProperties) {
      if ([...properties.keys()].some((name) => !names.has(name))) {
        throw this.error(fragment, 'allOf cannot safely merge properties across an additionalProperties: false boundary');
      }
    }
    node.json!.additionalProperties = !closed;
    if (!closed) {
      const first = fragments[0];
      this.diagnostics.push({
        severity: 'warning',
        pointer: first.pointer,
        documentPath: first.document.path,
        message: 'Undeclared JSON properties are not individually linkable; copying an object may omit them.',
      });
    }
    for (const [name, childFragments] of properties) {
      node.children.push(
        this.buildNode(childFragments, {
          name,
          path: appendJsonSchemaPath(node.path, name),
          accessPath: [...accessPath, name],
          required: required.has(name),
          isArrayItem: false,
          arrayDepth,
          depth,
        })
      );
    }
  }

  private populateArray(node: SchemaNode, fragments: Fragment[], context: NodeContext, arrayDepth: number): void {
    const items: Fragment[] = [];
    let minimum: number | undefined;
    let maximum: number | undefined;
    for (const fragment of fragments) {
      const { schema, document, pointer } = fragment;
      if (schema.properties !== undefined || schema.required !== undefined) {
        throw this.error(fragment, 'object properties cannot describe an array');
      }
      if (schema.uniqueItems !== undefined && schema.uniqueItems !== false) {
        throw this.error(fragment, 'uniqueItems is not supported');
      }
      if (schema.minItems !== undefined) {
        const value = this.nonnegativeInteger(schema.minItems, fragment, 'minItems');
        minimum = Math.max(minimum ?? 0, value);
      }
      if (schema.maxItems !== undefined) {
        const value = this.nonnegativeInteger(schema.maxItems, fragment, 'maxItems');
        maximum = Math.min(maximum ?? Number.MAX_SAFE_INTEGER, value);
      }
      if (schema.items !== undefined) {
        const itemPointer = appendJsonPointer(pointer, 'items');
        items.push({
          schema: this.asSchema(schema.items, document, itemPointer),
          document,
          pointer: itemPointer,
          references: fragment.references,
        });
      }
    }
    if (minimum !== undefined && maximum !== undefined && minimum > maximum) {
      throw this.error(fragments[0], 'minItems exceeds maxItems');
    }
    if (!items.length) {
      throw this.error(fragments[0], 'array items must have a representable schema');
    }
    const item = this.resolve(items, context.depth + 1);
    node.json!.itemType = item.type;
    node.json!.itemNullable = item.nullable;
    if (minimum !== undefined) {
      node.json!.minItems = minimum;
    }
    if (maximum !== undefined) {
      node.json!.maxItems = maximum;
    }
    if (!context.root && item.type === 'object') {
      if (item.enumValues || item.constValue !== undefined) {
        throw this.error(items[0], 'enum or const object array items cannot be represented safely');
      }
      const itemExamples = this.firstValue(item.fragments, 'examples');
      if (itemExamples !== undefined) {
        if (!Array.isArray(itemExamples)) {
          throw this.error(items[0], 'item examples must be an array');
        }
        node.json!.itemExamples = itemExamples;
      }
      const itemDefault = this.firstValue(item.fragments, 'default');
      if (itemDefault !== undefined) {
        node.json!.itemDefaultValue = itemDefault;
      }
      this.populateObject(node, item.fragments, [], arrayDepth, context.depth + 1);
      return;
    }
    node.children.push(
      this.buildNode(items, {
        name: 'Item',
        path: appendJsonSchemaPath(node.path, 'Item'),
        accessPath: [],
        required: true,
        isArrayItem: true,
        repeatItem: context.root,
        arrayDepth,
        depth: context.depth + 1,
      })
    );
  }

  private resolve(rawFragments: Fragment[], depth: number): ResolvedSchema {
    const fragments = rawFragments.flatMap((fragment) => this.expand(fragment, depth));
    let allowed = new Set<JsonSchemaType>(ALL_TYPES);
    let enumValues: unknown[] | undefined;
    let constValue: unknown;
    for (const fragment of fragments) {
      const value = fragment.schema.type;
      if (value !== undefined) {
        const types = Array.isArray(value) ? value : [value];
        if (!types.length || types.some((type) => typeof type !== 'string' || !ALL_TYPES.includes(type as JsonSchemaType))) {
          throw this.error(fragment, 'type must contain supported JSON Schema types');
        }
        if (new Set(types).size !== types.length) {
          throw this.error(fragment, 'type contains duplicates');
        }
        const expanded = new Set(types as JsonSchemaType[]);
        if (expanded.has('number')) {
          expanded.add('integer');
        }
        allowed = new Set([...allowed].filter((type) => expanded.has(type)));
      }
      if (fragment.schema.enum !== undefined) {
        if (!Array.isArray(fragment.schema.enum) || !fragment.schema.enum.length) {
          throw this.error(fragment, 'enum must be a non-empty array');
        }
        const values = fragment.schema.enum;
        if (values.some((value, index) => values.slice(0, index).some((other) => this.equalJson(value, other)))) {
          throw this.error(fragment, 'enum contains duplicate values');
        }
        enumValues = enumValues ? enumValues.filter((value) => values.some((other) => this.equalJson(value, other))) : values;
      }
      if (Object.prototype.hasOwnProperty.call(fragment.schema, 'const')) {
        const value = fragment.schema.const;
        if (constValue !== undefined && !this.equalJson(constValue, value)) {
          throw this.error(fragment, 'allOf contains conflicting const values');
        }
        constValue = value;
        enumValues = enumValues ? enumValues.filter((other) => this.equalJson(value, other)) : [value];
      }
    }
    if (enumValues) {
      enumValues = enumValues.filter((value) => allowed.has(this.valueType(value)));
      if (!enumValues.length) {
        throw this.error(fragments[0], 'type, enum or const constraints have no common value');
      }
      const enumTypes = new Set(enumValues.map((value) => this.valueType(value)));
      allowed = new Set([...allowed].filter((type) => enumTypes.has(type)));
    }
    if (!allowed.size) {
      throw this.error(fragments[0], 'allOf contains incompatible types');
    }
    const nullable = allowed.has('null');
    const nonNull = [...allowed].filter((type) => type !== 'null');
    if (nonNull.includes('number') && nonNull.includes('integer')) {
      nonNull.splice(nonNull.indexOf('integer'), 1);
    }
    if (nonNull.length > 1 || (!nonNull.length && !nullable)) {
      throw this.error(fragments[0], 'schema must specify one representable type, optionally combined with null');
    }
    return { fragments, type: nonNull[0] || 'null', nullable, enumValues, constValue };
  }

  private expand(fragment: Fragment, depth: number): Fragment[] {
    this.checkDepth(depth);
    if (++this.fragmentCount > MAX_EXPANDED_FRAGMENTS) {
      throw new Error(`JSON Schema exceeds the ${MAX_EXPANDED_FRAGMENTS} fragment expansion limit`);
    }
    this.checkDocument(fragment.document);
    const { schema } = fragment;
    for (const keyword of UNSUPPORTED_KEYWORDS) {
      if (schema[keyword] !== undefined) {
        throw this.error(fragment, `unsupported keyword '${keyword}'`);
      }
    }
    if (fragment.pointer && (schema.$id !== undefined || schema.id !== undefined)) {
      throw this.error(fragment, 'nested schema identifiers change reference scope and are not supported');
    }
    if (schema.$ref !== undefined) {
      for (const name of Object.keys(schema)) {
        if (!REF_SIBLING_ANNOTATIONS.has(name) && !name.startsWith('x-')) {
          throw this.error(fragment, `$ref with assertion sibling '${name}' is not supported`);
        }
      }
      if (typeof schema.$ref !== 'string') {
        throw this.error(fragment, '$ref must be a string');
      }
      const location = schema.$ref.split('#', 1)[0];
      const documentRoot = this.asSchema(fragment.document.root, fragment.document, '');
      if (location && (documentRoot.$id !== undefined || documentRoot.id !== undefined)) {
        throw this.error(fragment, 'external references with a schema base identifier are not supported');
      }
      const target = this.documents.resolve(fragment.document, schema.$ref);
      const key = `${target.document.identity}#${target.pointer}`;
      if (fragment.references.has(key)) {
        throw this.error(fragment, `recursive JSON Schema reference '${schema.$ref}' cannot be expanded safely`);
      }
      const references = new Set(fragment.references);
      references.add(key);
      const annotations = { ...schema };
      delete annotations.$ref;
      return [
        { ...fragment, schema: annotations },
        ...this.expand(
          {
            schema: this.asSchema(target.value, target.document, target.pointer),
            document: target.document,
            pointer: target.pointer,
            references,
          },
          depth + 1
        ),
      ];
    }
    if (schema.allOf !== undefined) {
      if (!Array.isArray(schema.allOf) || !schema.allOf.length) {
        throw this.error(fragment, 'allOf must be a non-empty array');
      }
      const own = { ...schema };
      delete own.allOf;
      return [
        { ...fragment, schema: own },
        ...schema.allOf.flatMap((entry, index) => {
          const pointer = appendJsonPointer(appendJsonPointer(fragment.pointer, 'allOf'), String(index));
          return this.expand({ ...fragment, schema: this.asSchema(entry, fragment.document, pointer), pointer }, depth + 1);
        }),
      ];
    }
    return [fragment];
  }

  private restrictions(resolved: ResolvedSchema): SchemaRestriction | undefined {
    const result: SchemaRestriction = {};
    let minimum: { value: number; exclusive: boolean } | undefined;
    let maximum: { value: number; exclusive: boolean } | undefined;
    for (const fragment of resolved.fragments) {
      const { schema } = fragment;
      if (schema.minLength !== undefined) {
        result.minLength = Math.max(result.minLength ?? 0, this.nonnegativeInteger(schema.minLength, fragment, 'minLength'));
      }
      if (schema.maxLength !== undefined) {
        result.maxLength = Math.min(
          result.maxLength ?? Number.MAX_SAFE_INTEGER,
          this.nonnegativeInteger(schema.maxLength, fragment, 'maxLength')
        );
      }
      if (schema.pattern !== undefined) {
        if (typeof schema.pattern !== 'string') {
          throw this.error(fragment, 'pattern must be a string');
        }
        try {
          new RegExp(schema.pattern);
        } catch {
          throw this.error(fragment, 'pattern is not a valid regular expression');
        }
        if (result.pattern !== undefined && result.pattern !== schema.pattern) {
          throw this.error(fragment, 'multiple allOf patterns cannot be represented');
        }
        result.pattern = schema.pattern;
      }
      const bounds = [
        { key: 'minimum', exclusiveKey: 'exclusiveMinimum', lower: true },
        { key: 'maximum', exclusiveKey: 'exclusiveMaximum', lower: false },
      ];
      for (const { key, exclusiveKey, lower } of bounds) {
        const rawBound = schema[key];
        const rawExclusive = schema[exclusiveKey];
        if (rawBound !== undefined && typeof rawBound !== 'number') {
          throw this.error(fragment, `${key} must be a number`);
        }
        if (rawExclusive !== undefined && typeof rawExclusive !== 'number' && typeof rawExclusive !== 'boolean') {
          throw this.error(fragment, `${exclusiveKey} must be a number or a draft-04 boolean`);
        }
        if (rawExclusive === true && rawBound === undefined) {
          throw this.error(fragment, `${exclusiveKey} requires ${key}`);
        }
        const candidates: Array<{ value: number; exclusive: boolean }> = [];
        if (typeof rawBound === 'number') {
          candidates.push({ value: rawBound, exclusive: rawExclusive === true });
        }
        if (typeof rawExclusive === 'number') {
          candidates.push({ value: rawExclusive, exclusive: true });
        }
        for (const candidate of candidates) {
          const previous = lower ? minimum : maximum;
          if (
            !previous ||
            (lower ? candidate.value > previous.value : candidate.value < previous.value) ||
            (candidate.value === previous.value && candidate.exclusive && !previous.exclusive)
          ) {
            if (lower) {
              minimum = candidate;
            } else {
              maximum = candidate;
            }
          }
        }
      }
    }
    if (result.minLength !== undefined && result.maxLength !== undefined && result.minLength > result.maxLength) {
      throw this.error(resolved.fragments[0], 'minLength exceeds maxLength');
    }
    if (
      minimum &&
      maximum &&
      (minimum.value > maximum.value || (minimum.value === maximum.value && (minimum.exclusive || maximum.exclusive)))
    ) {
      throw this.error(resolved.fragments[0], 'numeric bounds have no common value');
    }
    if (minimum) {
      result[minimum.exclusive ? 'minExclusive' : 'minInclusive'] = minimum.value;
    }
    if (maximum) {
      result[maximum.exclusive ? 'maxExclusive' : 'maxInclusive'] = maximum.value;
    }
    if (resolved.enumValues) {
      result.enumeration = resolved.enumValues.map((value) => this.lexical(value));
    }
    return Object.keys(result).length ? result : undefined;
  }

  private rejectMismatchedShape(fragments: Fragment[], type: JsonSchemaType): void {
    for (const fragment of fragments) {
      if (fragment.schema.properties !== undefined || fragment.schema.required !== undefined || fragment.schema.items !== undefined) {
        throw this.error(fragment, `object or array keywords cannot describe a ${type} node`);
      }
    }
  }

  private checkDocument(document: JsonSchemaDocument): void {
    if (this.checkedDocuments.has(document.identity)) {
      return;
    }
    const schema = this.asSchema(document.root, document, '');
    for (const identifier of ['$id', 'id']) {
      if (schema[identifier] !== undefined && typeof schema[identifier] !== 'string') {
        throw new Error(`JSON Schema ${identifier} in '${document.path}' must be a string`);
      }
    }
    if (schema.title !== undefined && typeof schema.title !== 'string') {
      throw new Error(`JSON Schema title in '${document.path}' must be a string`);
    }
    if (schema.$schema !== undefined) {
      if (
        typeof schema.$schema !== 'string' ||
        !/^https?:\/\/json-schema\.org\/(?:draft-(?:04|06|07)\/schema|draft\/(?:2019-09|2020-12)\/schema)#?$/.test(schema.$schema)
      ) {
        throw new Error(`Unsupported JSON Schema dialect in '${document.path}'`);
      }
    }
    this.checkedDocuments.add(document.identity);
  }

  private asSchema(value: unknown, document: JsonSchemaDocument, pointer: string): SchemaObject {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error(`JSON Schema at '${document.path}#${pointer}' must be an object; boolean or tuple schemas are not supported`);
    }
    return value as SchemaObject;
  }

  private asObject(value: unknown, fragment: Fragment, name: string): SchemaObject {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw this.error(fragment, `${name} must be an object`);
    }
    return value as SchemaObject;
  }

  private nonnegativeInteger(value: unknown, fragment: Fragment, name: string): number {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
      throw this.error(fragment, `${name} must be a non-negative integer`);
    }
    return value;
  }

  private commonString(fragments: Fragment[], key: string, requireAgreement = true): string | undefined {
    let result: string | undefined;
    for (const fragment of fragments) {
      const value = fragment.schema[key];
      if (value === undefined) {
        continue;
      }
      if (typeof value !== 'string') {
        throw this.error(fragment, `${key} must be a string`);
      }
      if (result !== undefined && result !== value && requireAgreement) {
        throw this.error(fragment, `conflicting ${key} values in allOf`);
      }
      result ??= value;
    }
    return result;
  }

  private firstValue(fragments: Fragment[], key: string): unknown {
    return fragments.find((fragment) => Object.prototype.hasOwnProperty.call(fragment.schema, key))?.schema[key];
  }

  private dataType(type: JsonSchemaType): string | undefined {
    return type === 'number' ? 'decimal' : type === 'object' || type === 'array' ? undefined : type;
  }

  private valueType(value: unknown): JsonSchemaType {
    if (value === null) {
      return 'null';
    }
    if (Array.isArray(value)) {
      return 'array';
    }
    if (typeof value === 'object') {
      return 'object';
    }
    if (typeof value === 'number') {
      return Number.isInteger(value) ? 'integer' : 'number';
    }
    if (typeof value === 'string') {
      return 'string';
    }
    if (typeof value === 'boolean') {
      return 'boolean';
    }
    throw new Error('Unsupported value in JSON Schema enum or const');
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
          Object.prototype.hasOwnProperty.call(right, key) && this.equalJson((left as SchemaObject)[key], (right as SchemaObject)[key])
      )
    );
  }

  private lexical(value: unknown): string {
    return typeof value === 'string' ? value : JSON.stringify(value);
  }

  private validateName(name: string): void {
    for (const character of name) {
      const code = character.codePointAt(0)!;
      if (
        !(
          code === 9 ||
          code === 10 ||
          code === 13 ||
          (code >= 0x20 && code <= 0xd7ff) ||
          (code >= 0xe000 && code <= 0xfffd) ||
          code >= 0x10000
        )
      ) {
        throw new Error('JSON property or root name contains a character that cannot be persisted in BTM XML');
      }
    }
  }

  private checkDepth(depth: number): void {
    if (depth > MAX_EXPANSION_DEPTH) {
      throw new Error(`JSON Schema exceeds the maximum expansion depth of ${MAX_EXPANSION_DEPTH}`);
    }
  }

  private error(fragment: Fragment, message: string): Error {
    return new Error(`JSON Schema '${fragment.document.path}#${fragment.pointer}': ${message}`);
  }
}
