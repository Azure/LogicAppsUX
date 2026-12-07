export function parentMapperSchemaPath(value: string): string {
  for (let index = value.length - 1; index >= 0; index--) {
    if (value[index] !== '/') {
      continue;
    }
    let escapes = 0;
    for (let previous = index - 1; previous >= 0 && value[previous] === '\\'; previous--) {
      escapes++;
    }
    if (escapes % 2 === 0) {
      return value.slice(0, index);
    }
  }
  return '';
}

export function lastMapperSchemaSegment(value: string): string {
  const parent = parentMapperSchemaPath(value);
  return value.slice(parent.length + (value.startsWith('/') || parent ? 1 : 0)).replace(/\\([/[\]\\])/g, '$1') || value;
}
