export function formatLiquidJson(template: string): string {
  const parts: string[] = [];
  let lastCharacter = '';
  let depth = 0;
  let inString = false;
  let escaped = false;
  let captureDepth = 0;

  const append = (value: string) => {
    if (value) {
      parts.push(value);
      lastCharacter = value[value.length - 1];
    }
  };

  const newline = (indent: number) => {
    if (lastCharacter !== '\n') {
      append('\n');
    }
    append('  '.repeat(Math.max(indent, 0)));
  };

  for (let index = 0; index < template.length; ) {
    const outputTag = template.startsWith('{{', index);
    const statementTag = template.startsWith('{%', index);
    if (outputTag || statementTag) {
      const delimiter = outputTag ? '}}' : '%}';
      const end = template.indexOf(delimiter, index + 2);
      if (end < 0) {
        return template;
      }

      const tokenEnd = end + 2;
      const token = template.slice(index, tokenEnd);
      const markup = statementTag ? token.slice(2, -2).trim() : '';
      const insideCapture = captureDepth > 0;
      const closesCapture = statementTag && /^endcapture\b/.test(markup);
      if (statementTag && /^capture\b/.test(markup)) {
        captureDepth++;
      }
      append(token);
      if (closesCapture) {
        captureDepth = Math.max(captureDepth - 1, 0);
      }

      const next = template.slice(tokenEnd).match(/^\s*/)?.[0].length ?? 0;
      const nextIndex = tokenEnd + next;
      const nextIsTag = template.startsWith('{{', nextIndex) || template.startsWith('{%', nextIndex);
      const nextIsContainer = template[nextIndex] === '{' || template[nextIndex] === '[';
      if (!inString && captureDepth === 0 && (!insideCapture || closesCapture) && (nextIsTag || nextIsContainer)) {
        newline(depth);
      }
      index = tokenEnd;
      continue;
    }

    const character = template[index];
    if (captureDepth > 0) {
      append(character);
      index++;
      continue;
    }

    if (inString) {
      append(character);
      if (escaped) {
        escaped = false;
      } else if (character === '\\') {
        escaped = true;
      } else if (character === '"') {
        inString = false;
      }
      index++;
      continue;
    }

    if (character === '"') {
      inString = true;
      append(character);
    } else if (character === '{' || character === '[') {
      append(character);
      depth++;
      const closing = character === '{' ? '}' : ']';
      if (template[index + 1] !== closing) {
        newline(depth);
      }
    } else if (character === '}' || character === ']') {
      const opening = character === '}' ? '{' : '[';
      depth = Math.max(depth - 1, 0);
      if (template[index - 1] !== opening) {
        newline(depth);
      }
      append(character);
    } else if (character === ',') {
      append(character);
      newline(depth);
    } else if (character === ':') {
      append(': ');
    } else {
      append(character);
    }
    index++;
  }

  return parts.join('');
}
