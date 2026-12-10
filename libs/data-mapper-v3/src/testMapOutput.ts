import { fileURLToPath, pathToFileURL } from 'url';
import { SaxesParser } from 'saxes';
import formatXml from 'xml-formatter';
import { readTextFileSync } from './schema/schemaFileResolver';

type OutputMethod = 'xml' | 'html' | 'text';

const xsltNamespace = 'http://www.w3.org/1999/XSL/Transform';
const unresolvedMethod = Symbol('unresolved output method');
type DeclaredMethod = string | typeof unresolvedMethod | undefined;

interface OutputDeclarations {
  direct?: string;
  local: DeclaredMethod;
  imported: DeclaredMethod;
}

const unresolvedDeclarations: OutputDeclarations = { local: unresolvedMethod, imported: unresolvedMethod };

export function formatTestMapXmlOutput(output: string): string {
  let hasSensitiveText = false;
  const formatted = formatXml(output, {
    indentation: '  ',
    collapseContent: true,
    lineSeparator: '\n',
    filter: (node) => {
      // The formatter can trim whitespace-only and multiline text nodes.
      if (
        node.type === 'Text' &&
        'content' in node &&
        typeof node.content === 'string' &&
        (!node.content.trim() || /[\r\n]/.test(node.content))
      ) {
        hasSensitiveText = true;
      }
      return true;
    },
  });
  return hasSensitiveText ? output : formatted;
}

function readOutputDeclarations(xslt: string, uri?: URL, active = new Set<string>()): OutputDeclarations {
  let direct: string | undefined;
  let local: DeclaredMethod;
  let imported: DeclaredMethod;
  let hasXmlBase = false;
  let depth = 0;
  const stylesheet = new SaxesParser({ xmlns: true });

  const readDependency = (reference: URL): OutputDeclarations => {
    // Do not fetch external stylesheets again just to validate the serialized result.
    if (reference.protocol !== 'file:' || reference.hostname || reference.hash) {
      return unresolvedDeclarations;
    }
    const filePath = fileURLToPath(reference);
    if (active.has(reference.href)) {
      throw new Error(`Circular XSLT dependency: ${filePath}`);
    }
    const dependency = readTextFileSync(filePath);
    if (dependency === undefined) {
      throw new Error(`Could not read XSLT output declarations from ${filePath}`);
    }
    return readOutputDeclarations(dependency, reference, active);
  };

  stylesheet.on('opentag', (tag) => {
    if (depth === 0) {
      hasXmlBase = !!tag.attributes['xml:base'];
    }
    if (depth++ !== 1 || tag.uri !== xsltNamespace) {
      return;
    }
    if (tag.local === 'output' && !tag.attributes.name) {
      const method = tag.attributes.method?.value.trim();
      if (method) {
        direct = method;
        local = tag.attributes['use-when'] ? unresolvedMethod : method;
      }
    } else if (uri && (tag.local === 'include' || tag.local === 'import')) {
      const href = tag.attributes.href?.value;
      if (href !== undefined) {
        // The processors don't all handle xml:base or conditional includes the same way.
        const dependency =
          hasXmlBase || tag.attributes['xml:base'] || tag.attributes['use-when']
            ? unresolvedDeclarations
            : readDependency(/^[a-z]:[\\/]/i.test(href) ? pathToFileURL(href) : new URL(href, uri));
        if (tag.local === 'include') {
          // Included declarations share this module's import precedence.
          local = dependency.local ?? local;
          imported = dependency.imported ?? imported;
        } else {
          imported = dependency.local ?? dependency.imported ?? imported;
        }
      }
    }
  });
  stylesheet.on('closetag', () => depth--);
  if (uri) {
    active.add(uri.href);
  }
  try {
    stylesheet.write(xslt).close();
  } finally {
    if (uri) {
      active.delete(uri.href);
    }
  }
  return { direct, local, imported };
}

export function validateTestMapOutput(xslt: string, output: string, stylesheetPath?: string): OutputMethod {
  const { direct, local, imported } = readOutputDeclarations(xslt, stylesheetPath ? pathToFileURL(stylesheetPath) : undefined);
  const effective = local ?? imported;
  const declaredMethod = effective === unresolvedMethod ? direct : effective;

  if (declaredMethod === 'text' || declaredMethod === 'html') {
    return declaredMethod;
  }

  let method: OutputMethod = 'xml';
  let hasRoot = false;
  const document = new SaxesParser({ xmlns: true, fragment: false });
  document.on('opentag', (tag) => {
    if (!hasRoot && !declaredMethod && !tag.uri && !tag.prefix && tag.local.toLowerCase() === 'html') {
      method = 'html';
    }
    hasRoot = true;
  });
  document.on('error', (error) => {
    if (method !== 'html') {
      throw error;
    }
  });
  document.write(output).close();
  return method;
}
