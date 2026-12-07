import * as path from 'path';

const MAX_SCHEMA_CHARACTERS = 4 * 1024 * 1024;
const MAX_TOTAL_SCHEMA_CHARACTERS = 16 * 1024 * 1024;
const MAX_DOCUMENTS = 64;
const MAX_DOCUMENT_DEPTH = 256;
const RELATIVE_ROOT = '/__schema_workspace__';

export interface JsonSchemaDocument {
  path: string;
  identity: string;
  root: unknown;
  keys: WeakMap<object, string[]>;
}

/** In-memory-only, workspace-confined JSON Schema documents. */
export class JsonSchemaDocuments {
  private readonly imports = new Map<string, { path: string; content: string }>();
  private readonly documents = new Map<string, JsonSchemaDocument>();
  private readonly schemaRoot: string;
  private readonly mainDirectory: string;
  private readonly ignoreCase: boolean;
  private totalCharacters = 0;
  public readonly main: JsonSchemaDocument;

  constructor(content: string, filePath: string, importedSchemas: Map<string, string>) {
    const mainPath = canonicalPath(filePath);
    this.ignoreCase = /^\/[a-z]:\//i.test(mainPath);
    this.mainDirectory = path.posix.dirname(mainPath);
    const parts = this.mainDirectory.split('/');
    let schemasIndex = -1;
    for (let index = 0; index < parts.length; index++) {
      if (parts[index].toLowerCase() === 'schemas') {
        schemasIndex = index;
      }
    }
    this.schemaRoot = schemasIndex >= 0 ? parts.slice(0, schemasIndex + 1).join('/') || '/' : this.mainDirectory;

    for (const [importPath, importContent] of importedSchemas) {
      if (typeof importContent !== 'string' || hasUriScheme(importPath)) {
        continue;
      }
      const normalized = importPath.replace(/\\/g, '/');
      const absolute = isAbsolute(normalized)
        ? canonicalPath(normalized)
        : /^schemas\//i.test(normalized) && path.posix.basename(this.schemaRoot).toLowerCase() === 'schemas'
          ? path.posix.resolve(path.posix.dirname(this.schemaRoot), normalized)
          : path.posix.resolve(this.mainDirectory, normalized);
      if (!this.isInScope(absolute)) {
        continue;
      }
      const key = this.key(absolute);
      const existing = this.imports.get(key);
      if (existing && existing.content !== importContent) {
        throw new Error(`Ambiguous imported JSON Schema path '${importPath}'`);
      }
      this.imports.set(key, { path: importPath, content: importContent });
    }
    this.main = this.readDocument(content, filePath, mainPath);
  }

  public resolve(document: JsonSchemaDocument, reference: string): { document: JsonSchemaDocument; pointer: string; value: unknown } {
    if (typeof reference !== 'string') {
      throw new Error('JSON Schema $ref must be a string');
    }
    const hash = reference.indexOf('#');
    const location = hash < 0 ? reference : reference.slice(0, hash);
    const fragment = hash < 0 ? '' : reference.slice(hash + 1);
    let target = document;
    if (location) {
      let decoded: string;
      try {
        decoded = decodeURIComponent(location);
      } catch {
        throw new Error(`Invalid percent encoding in JSON Schema reference '${reference}'`);
      }
      if (hasUriScheme(decoded) || isAbsolute(decoded) || decoded.includes('\\') || decoded.includes('?') || decoded.includes('\0')) {
        throw new Error(`External JSON Schema reference '${reference}' must be a relative workspace schema path`);
      }
      const absolute = path.posix.resolve(path.posix.dirname(document.identity), decoded);
      if (!this.isInScope(absolute)) {
        throw new Error(`JSON Schema reference '${reference}' escapes the workspace Schemas directory`);
      }
      const key = this.key(absolute);
      const imported = this.imports.get(key);
      target = this.documents.get(key) || (imported ? this.readDocument(imported.content, imported.path, absolute) : undefined)!;
      if (!target) {
        throw new Error(`Could not resolve JSON Schema reference '${reference}' from '${document.path}'`);
      }
    }

    let pointer: string;
    try {
      pointer = decodeURIComponent(fragment);
    } catch {
      throw new Error(`Invalid JSON Pointer in reference '${reference}'`);
    }
    if (pointer && !pointer.startsWith('/')) {
      throw new Error(`JSON Schema anchor references are not supported: '${reference}'`);
    }
    let value = target.root;
    if (pointer) {
      for (const encodedPart of pointer.slice(1).split('/')) {
        if (/~(?![01])/.test(encodedPart)) {
          throw new Error(`Invalid JSON Pointer escape in reference '${reference}'`);
        }
        const part = encodedPart.replace(/~1/g, '/').replace(/~0/g, '~');
        if (
          value === null ||
          typeof value !== 'object' ||
          (Array.isArray(value) && !/^(?:0|[1-9]\d*)$/.test(part)) ||
          !Object.prototype.hasOwnProperty.call(value, part)
        ) {
          throw new Error(`Unresolved JSON Pointer in reference '${reference}'`);
        }
        value = (value as Record<string, unknown>)[part];
      }
    }
    return { document: target, pointer, value };
  }

  private isInScope(candidate: string): boolean {
    const root = this.key(this.schemaRoot);
    const normalized = this.key(candidate);
    return normalized === root || normalized.startsWith(root === '/' ? '/' : `${root}/`);
  }

  private key(value: string): string {
    return this.ignoreCase ? value.toLowerCase() : value;
  }

  private readDocument(content: string, displayPath: string, identity: string): JsonSchemaDocument {
    if (content.length > MAX_SCHEMA_CHARACTERS) {
      throw new Error(`JSON Schema '${displayPath}' exceeds the size limit`);
    }
    this.totalCharacters += content.length;
    if (this.totalCharacters > MAX_TOTAL_SCHEMA_CHARACTERS) {
      throw new Error('JSON Schema imports exceed the total size limit');
    }
    if (this.documents.size >= MAX_DOCUMENTS) {
      throw new Error('JSON Schema import limit exceeded');
    }
    const text = content.replace(/^\uFEFF/, '');
    let root: unknown;
    try {
      root = JSON.parse(text);
    } catch {
      throw new Error(`Invalid JSON Schema JSON in '${displayPath}'`);
    }
    const keys = new WeakMap<object, string[]>();
    recordPropertyOrder(text, root, keys);
    const document = { path: displayPath, identity, root, keys };
    this.documents.set(this.key(identity), document);
    return document;
  }
}

function canonicalPath(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/');
  if (/^[a-z]:\//i.test(normalized)) {
    return path.posix.normalize(`/${normalized}`);
  }
  return path.posix.resolve(isAbsolute(normalized) ? '/' : RELATIVE_ROOT, normalized || 'schema.json');
}

function isAbsolute(value: string): boolean {
  return value.startsWith('/') || /^[a-z]:/i.test(value);
}

function hasUriScheme(value: string): boolean {
  return /^[a-z][a-z\d+.-]*:/i.test(value) && !/^[a-z]:[\\/]/i.test(value);
}

/** JSON.parse orders integer-like keys numerically; retain their source order as well. */
function recordPropertyOrder(text: string, root: unknown, keys: WeakMap<object, string[]>): void {
  let offset = 0;
  const whitespace = () => {
    while (/\s/.test(text[offset] || '') && offset < text.length) {
      offset++;
    }
  };
  const stringToken = (): string => {
    const start = offset++;
    while (offset < text.length) {
      if (text[offset] === '\\') {
        offset += 2;
      } else if (text[offset++] === '"') {
        break;
      }
    }
    return JSON.parse(text.slice(start, offset));
  };
  const visit = (value: unknown, depth: number): void => {
    if (depth > MAX_DOCUMENT_DEPTH) {
      throw new Error(`JSON Schema exceeds the maximum depth of ${MAX_DOCUMENT_DEPTH}`);
    }
    whitespace();
    if (text[offset] === '{') {
      offset++;
      const names: string[] = [];
      const seen = new Set<string>();
      const object = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
      whitespace();
      while (text[offset] !== '}') {
        const name = stringToken();
        if (seen.has(name)) {
          throw new Error(`Duplicate JSON Schema property '${name}'`);
        }
        seen.add(name);
        names.push(name);
        whitespace();
        offset++;
        visit(object?.[name], depth + 1);
        whitespace();
        if (text[offset] === ',') {
          offset++;
          whitespace();
        }
      }
      offset++;
      if (object) {
        keys.set(object, names);
      }
    } else if (text[offset] === '[') {
      offset++;
      let index = 0;
      whitespace();
      while (text[offset] !== ']') {
        visit(Array.isArray(value) ? value[index++] : undefined, depth + 1);
        whitespace();
        if (text[offset] === ',') {
          offset++;
          whitespace();
        }
      }
      offset++;
    } else if (text[offset] === '"') {
      stringToken();
    } else {
      while (offset < text.length && !/[\s,}\]]/.test(text[offset])) {
        offset++;
      }
      if (typeof value === 'number' && (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value)))) {
        throw new Error('JSON Schema contains a numeric value outside the safe JavaScript range');
      }
    }
  };
  visit(root, 0);
}
