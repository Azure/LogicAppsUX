import type { SchemaReference } from '../model/mapModel';
import type { SchemaTree } from '../model/schemaModel';
import { JsonSchemaParser } from './json/jsonSchemaParser';
import { SchemaParser } from './schemaParser';

/** Synchronous dispatch: explicit BTM format, then extension, then content. Imports are already loaded by the caller. */
export class SchemaLoader {
  public parse(
    content: string,
    filePath: string,
    importedSchemas: Map<string, any> = new Map(),
    rootName?: string,
    format?: SchemaReference['format']
  ): SchemaTree {
    const selected = this.detectFormat(content, filePath, format);
    if (selected === 'jsonSchema') {
      for (const value of importedSchemas.values()) {
        if (typeof value !== 'string') {
          throw new Error('JSON Schema imports must contain schema text');
        }
      }
      return new JsonSchemaParser().parse(content, filePath, importedSchemas, rootName);
    }
    return new SchemaParser().parseWithImports(content, filePath, importedSchemas, rootName);
  }

  public detectFormat(content: string, filePath: string, format?: SchemaReference['format']): 'xsd' | 'jsonSchema' {
    if (format !== undefined) {
      if (format !== 'xsd' && format !== 'jsonSchema') {
        throw new Error(`Unsupported schema format '${String(format)}'`);
      }
      return format;
    }
    if (/\.xsd$/i.test(filePath)) {
      return 'xsd';
    }
    if (/\.json$/i.test(filePath)) {
      return 'jsonSchema';
    }
    const trimmed = content.replace(/^\uFEFF/, '').trimStart();
    if (trimmed.startsWith('<')) {
      return 'xsd';
    }
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      return 'jsonSchema';
    }
    throw new Error(`Cannot determine schema format for '${filePath}'`);
  }
}
