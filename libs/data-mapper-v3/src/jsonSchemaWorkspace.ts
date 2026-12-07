import * as fs from 'fs';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { readTextFileSync } from './schema/schemaFileResolver';

const schemaKeywords = new Set([
  '$schema',
  '$id',
  '$ref',
  '$defs',
  'definitions',
  'properties',
  'patternProperties',
  'items',
  'prefixItems',
  'additionalProperties',
  'required',
  'allOf',
  'anyOf',
  'oneOf',
  'not',
  'if',
  'then',
  'else',
  'enum',
  'const',
]);
const schemaTypes = new Set(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null']);
const schemaMapKeywords = new Set(['properties', 'patternProperties', 'definitions', '$defs', 'dependentSchemas', 'dependencies']);
const schemaArrayKeywords = new Set(['allOf', 'anyOf', 'oneOf', 'prefixItems']);
const schemaValueKeywords = new Set([
  'items',
  'additionalItems',
  'additionalProperties',
  'unevaluatedItems',
  'unevaluatedProperties',
  'contains',
  'propertyNames',
  'not',
  'if',
  'then',
  'else',
  'contentSchema',
]);

export function isJsonSchemaFile(fileName: string, content: string): boolean {
  if (path.extname(fileName).toLowerCase() !== '.json') {
    return false;
  }
  try {
    const schema: unknown = JSON.parse(content.replace(/^\uFEFF/, ''));
    if (typeof schema === 'boolean') {
      return fileName.toLowerCase().endsWith('.schema.json');
    }
    if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
      return false;
    }
    const properties = schema as Record<string, unknown>;
    const type = properties.type;
    return (
      fileName.toLowerCase().endsWith('.schema.json') ||
      Object.keys(properties).some((key) => schemaKeywords.has(key)) ||
      (typeof type === 'string' && schemaTypes.has(type)) ||
      (Array.isArray(type) && type.length > 0 && type.every((item) => typeof item === 'string' && schemaTypes.has(item)))
    );
  } catch {
    return false;
  }
}

function isWithinDirectory(directory: string, candidate: string): boolean {
  const relative = path.relative(directory, candidate);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

/** Reject absolute, remote, missing, traversal, and symlink-escaping JSON Schema references. */
export function resolveLocalJsonSchemaReference(reference: string, containingFile: string, allowedDirectory: string): string | undefined {
  const location = reference.split('#', 1)[0];
  if (!location) {
    return undefined;
  }
  if (/^(?:[a-z][a-z0-9+.-]*:|[\\/])/i.test(location) || location.includes('\\') || location.includes('?')) {
    throw new Error(`JSON Schema reference "${reference}" must be a local relative file in the Schemas folder.`);
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(location);
  } catch {
    throw new Error(`JSON Schema reference "${reference}" contains invalid URL encoding.`);
  }
  if (decoded.includes('\0') || decoded.includes('?') || /^(?:[a-z][a-z0-9+.-]*:|[\\/])/i.test(decoded) || /%2f|%5c/i.test(location)) {
    throw new Error(`JSON Schema reference "${reference}" contains an unsafe encoded path.`);
  }
  const root = path.resolve(allowedDirectory);
  const resolved = path.resolve(path.dirname(containingFile), decoded);
  if (!isWithinDirectory(root, resolved)) {
    throw new Error(`JSON Schema reference "${reference}" escapes the allowed Schemas folder.`);
  }
  try {
    const realRoot = fs.realpathSync(root);
    const realFile = fs.realpathSync(resolved);
    if (!isWithinDirectory(realRoot, realFile)) {
      throw new Error(`JSON Schema reference "${reference}" escapes the allowed Schemas folder through a symbolic link.`);
    }
    if (!fs.statSync(realFile).isFile()) {
      throw new Error(`JSON Schema reference "${reference}" is not a file.`);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error(`JSON Schema reference "${reference}" was not found. Add the referenced file to the Schemas folder.`);
    }
    throw error;
  }
  return resolved;
}

export function getJsonSchemaReferences(content: string, filePath: string): string[] {
  const schema = parseJsonSchema(content, filePath);
  const references: string[] = [];
  visitJsonSchema(schema, filePath, (value) => {
    for (const key of ['$ref', '$dynamicRef', '$recursiveRef']) {
      if (value[key] !== undefined) {
        if (typeof value[key] !== 'string') {
          throw new Error(`JSON Schema ${key} in "${path.basename(filePath)}" must be a string.`);
        }
        references.push(value[key]);
      }
    }
  });
  return references;
}

function parseJsonSchema(content: string, filePath: string): unknown {
  try {
    return JSON.parse(content.replace(/^\uFEFF/, ''));
  } catch (error) {
    throw new Error(`Invalid JSON Schema "${path.basename(filePath)}": ${error instanceof Error ? error.message : String(error)}`);
  }
}

function visitJsonSchema(schema: unknown, filePath: string, visitor: (value: Record<string, unknown>, depth: number) => void): void {
  const visit = (value: unknown, depth: number): void => {
    if (depth > 256) {
      throw new Error(`JSON Schema "${path.basename(filePath)}" exceeds the maximum nesting depth of 256.`);
    }
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      visitor(value as Record<string, unknown>, depth);
      for (const [key, child] of Object.entries(value)) {
        if (schemaMapKeywords.has(key) && child && typeof child === 'object' && !Array.isArray(child)) {
          for (const item of Object.values(child)) {
            visit(item, depth + 1);
          }
        } else if ((schemaArrayKeywords.has(key) || key === 'items') && Array.isArray(child)) {
          for (const item of child) {
            visit(item, depth + 1);
          }
        } else if (schemaValueKeywords.has(key)) {
          visit(child, depth + 1);
        }
      }
    }
  };
  visit(schema, 0);
}

function jsonSchemaFileIdentity(filePath: string): string {
  let resolved = path.resolve(filePath);
  try {
    resolved = fs.realpathSync(resolved);
  } catch {
    // Missing references are reported by resolveLocalJsonSchemaReference.
  }
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export function collectJsonSchemaImports(content: string, filePath: string, allowedDirectory: string): Map<string, string> {
  const imports = new Map<string, string>();
  const visited = new Set<string>([path.resolve(filePath)]);
  const contents = new Map<string, string>([[jsonSchemaFileIdentity(filePath), content]]);
  const visit = (text: string, currentFile: string, depth: number): void => {
    if (depth > 256) {
      throw new Error('JSON Schema references exceed the maximum dependency depth of 256.');
    }
    for (const reference of getJsonSchemaReferences(text, currentFile)) {
      const resolved = resolveLocalJsonSchemaReference(reference, currentFile, allowedDirectory);
      if (!resolved || visited.has(resolved)) {
        continue;
      }
      if (visited.size >= 64) {
        throw new Error('JSON Schema references exceed the maximum of 64 documents.');
      }
      visited.add(resolved);
      const identity = jsonSchemaFileIdentity(resolved);
      const dependency = contents.get(identity) ?? readTextFileSync(resolved);
      if (dependency === undefined) {
        throw new Error(`Could not read JSON Schema reference "${reference}".`);
      }
      contents.set(identity, dependency);
      imports.set(resolved, dependency);
      visit(dependency, resolved, depth + 1);
    }
  };
  visit(content, filePath, 0);
  return imports;
}

/** Use only the files already checked and loaded by the extension host. */
export function toJsonSchemaDocumentUris(imports: Map<string, string>): Record<string, string> {
  return Object.fromEntries([...imports].map(([filePath, content]) => [pathToFileURL(filePath).href, content]));
}

export function assertSafeJsonSchemaBaseIdentifiers(content: string, filePath: string): void {
  const schema = parseJsonSchema(content, filePath);
  const hasExternalReferences = getJsonSchemaReferences(content, filePath).some((reference) => reference.split('#', 1)[0]);
  visitJsonSchema(schema, filePath, (value, depth) => {
    if ((value.$id !== undefined || value.id !== undefined) && (depth > 0 || hasExternalReferences)) {
      throw new Error(`JSON Schema "${path.basename(filePath)}" uses a base identifier that cannot safely resolve local references.`);
    }
    if (value.$dynamicRef !== undefined || value.$recursiveRef !== undefined) {
      throw new Error(`Dynamic JSON Schema references in "${path.basename(filePath)}" are not supported.`);
    }
  });
}

export function assertJsonSchemaWithinDirectory(filePath: string, allowedDirectory: string): void {
  const root = path.resolve(allowedDirectory);
  const resolved = path.resolve(filePath);
  if (!isWithinDirectory(root, resolved)) {
    throw new Error("JSON Schema files must be inside the map project's Schemas folder. Add or select a schema there.");
  }
  try {
    if (!isWithinDirectory(fs.realpathSync(root), fs.realpathSync(resolved))) {
      throw new Error('JSON Schema files cannot resolve outside the Schemas folder through a symbolic link.');
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error(`JSON Schema "${path.basename(filePath)}" was not found in the Schemas folder.`);
    }
    throw error;
  }
}
