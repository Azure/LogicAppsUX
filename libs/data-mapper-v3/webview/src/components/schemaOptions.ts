export function groupSchemaOptions(paths: string[], preferJson = false): Array<{ label: string; paths: string[] }> {
  const json = paths.filter((item) => item.toLowerCase().endsWith('.json'));
  const xsd = paths.filter((item) => !item.toLowerCase().endsWith('.json'));
  const groups = [
    { label: 'XSD', paths: xsd },
    { label: 'JSON Schema', paths: json },
  ];
  return (preferJson ? groups.reverse() : groups).filter((group) => group.paths.length > 0);
}
