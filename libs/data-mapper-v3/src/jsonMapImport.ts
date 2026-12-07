import * as path from 'path';
import { BtmSerializer } from './schema/btmSerializer';
import { planSchemaCollectionImport, type MapImportPlan } from './schema/mapImportPlanner';
import { readTextFileSync } from './schema/schemaFileResolver';
import {
  assertJsonSchemaWithinDirectory,
  getJsonSchemaReferences,
  isJsonSchemaFile,
  resolveLocalJsonSchemaReference,
} from './jsonSchemaWorkspace';

interface JsonMapImportPlan extends MapImportPlan {
  roots: Array<{ tag: 'SrcTree' | 'TrgTree'; relativePath: string }>;
}

function replaceTreeLocation(content: string, tag: 'SrcTree' | 'TrgTree', location: string): string {
  const treePattern = new RegExp(`<${tag}\\b[\\s\\S]*?<\\/${tag}>`, 'i');
  const escaped = location.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  let updated = false;
  const result = content.replace(treePattern, (tree) =>
    tree.replace(/(<Reference\b[^>]*?\bLocation\s*=\s*)(["'])[^"']*\2/i, (_match, prefix: string) => {
      updated = true;
      return `${prefix}"${escaped}"`;
    })
  );
  if (!updated) {
    throw new Error(`Could not update the ${tag === 'SrcTree' ? 'source' : 'target'} JSON Schema reference while importing the map.`);
  }
  return result;
}

/** Plan a JSON BTM import without changing existing XSD or LML import behavior. */
export function planJsonMapImport(mapPath: string): JsonMapImportPlan | undefined {
  const content = readTextFileSync(mapPath);
  if (content === undefined) {
    throw new Error(`Could not read "${mapPath}".`);
  }
  const map = new BtmSerializer().deserialize(content);
  const sides = [
    { tag: 'SrcTree' as const, reference: map.sourceSchema },
    { tag: 'TrgTree' as const, reference: map.targetSchema },
  ];
  const isJson = (reference: typeof map.sourceSchema): boolean =>
    reference.format === 'jsonSchema' || (reference.format !== 'xsd' && reference.location.toLowerCase().endsWith('.json'));
  if (!sides.some(({ reference }) => isJson(reference))) {
    return undefined;
  }
  if (sides.some(({ reference }) => !isJson(reference) && (reference.location || reference.inlineSchemaXml))) {
    throw new Error('Mixed JSON/XML maps are not supported. Select JSON Schemas for both sides before importing.');
  }

  const sourceDirectory = path.dirname(path.resolve(mapPath));
  const roots = sides
    .filter(({ reference }) => !!reference.location)
    .map(({ tag, reference }) => {
      const location = reference.location;
      if (path.isAbsolute(location) || /^[a-z][a-z0-9+.-]*:/i.test(location) || /^[\\/]/.test(location)) {
        throw new Error('JSON Schema references in imported maps must be relative to the map folder.');
      }
      const filePath = path.resolve(sourceDirectory, location.replace(/\\/g, path.sep));
      assertJsonSchemaWithinDirectory(filePath, sourceDirectory);
      const schema = readTextFileSync(filePath);
      if (schema === undefined || !isJsonSchemaFile(filePath, schema)) {
        throw new Error(`JSON Schema "${path.basename(filePath)}" could not be read or is not a recognizable JSON Schema.`);
      }
      return { tag, filePath };
    });
  if (sides.some(({ reference }) => isJson(reference) && !reference.location)) {
    throw new Error('JSON Schemas in imported maps must have a relative file reference.');
  }
  const closure = planSchemaCollectionImport(
    roots.map((root) => root.filePath),
    (filePath, schema) =>
      getJsonSchemaReferences(schema, filePath)
        .map((reference) => resolveLocalJsonSchemaReference(reference, filePath, sourceDirectory))
        .filter((reference): reference is string => !!reference)
        .map((reference) => path.relative(path.dirname(filePath), reference))
  );
  const mappedRoots = roots.map((root, index) => ({ tag: root.tag, relativePath: closure.rootRelativePaths[index] }));
  let mapContent = content;
  for (const root of mappedRoots) {
    mapContent = replaceTreeLocation(mapContent, root.tag, `Schemas/${root.relativePath}`);
  }
  mapContent = mapContent.replace(/(<\?xml[^?]*encoding\s*=\s*["'])utf-16[^"']*(["'])/i, '$1utf-8$2');
  return {
    mapName: path.basename(mapPath, path.extname(mapPath)),
    mapContent,
    schemaFiles: closure.schemaFiles,
    warnings: closure.warnings,
    roots: mappedRoots,
  };
}

export function prefixJsonMapImport(plan: JsonMapImportPlan, prefix: string): JsonMapImportPlan {
  let mapContent = plan.mapContent;
  const roots = plan.roots.map((root) => ({ ...root, relativePath: `${prefix}/${root.relativePath}` }));
  for (const root of roots) {
    mapContent = replaceTreeLocation(mapContent, root.tag, `Schemas/${root.relativePath}`);
  }
  return {
    ...plan,
    mapContent,
    roots,
    schemaFiles: plan.schemaFiles.map((file) => ({ ...file, relativePath: `${prefix}/${file.relativePath}` })),
  };
}
