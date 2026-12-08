import { SaxesParser } from 'saxes';
import formatXml from 'xml-formatter';

type OutputMethod = 'xml' | 'html' | 'text';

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

export function validateTestMapOutput(xslt: string, output: string): OutputMethod {
  let declaredMethod: string | undefined;
  let depth = 0;
  const stylesheet = new SaxesParser({ xmlns: true });
  stylesheet.on('opentag', (tag) => {
    if (depth === 1 && tag.uri === 'http://www.w3.org/1999/XSL/Transform' && tag.local === 'output') {
      declaredMethod = tag.attributes.method?.value.trim() || declaredMethod;
    }
    depth++;
  });
  stylesheet.on('closetag', () => depth--);
  stylesheet.write(xslt).close();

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
