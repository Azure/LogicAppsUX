/** Escape a single JSON property name for a persisted BTM schema path. */
export function escapeJsonSchemaPathSegment(segment: string): string {
  return segment.replace(/[\\/[\]]/g, '\\$&');
}

/** Split a JSON BTM path without confusing escaped separators with path steps. */
export function splitJsonSchemaPath(path: string): string[] {
  if (!path.startsWith('/')) {
    throw new Error('A JSON schema path must start with /');
  }
  const segments: string[] = [];
  let segment = '';
  for (let index = 1; index < path.length; index++) {
    const character = path[index];
    if (character === '\\') {
      const escaped = path[++index];
      if (escaped === undefined || !'\\/[]'.includes(escaped)) {
        throw new Error('Invalid escape in JSON schema path');
      }
      segment += escaped;
    } else if (character === '/') {
      segments.push(segment);
      segment = '';
    } else {
      segment += character;
    }
  }
  segments.push(segment);
  return segments;
}

export function appendJsonSchemaPath(path: string, segment: string): string {
  return `${path}/${escapeJsonSchemaPathSegment(segment)}`;
}

export function appendJsonPointer(pointer: string, segment: string): string {
  return `${pointer}/${segment.replace(/~/g, '~0').replace(/\//g, '~1')}`;
}
