import type { SchemaNodeView } from './SchemaTreeRenderer';
import type { SchemaNodePropertyRow } from './SchemaNodePropertiesDialog';

export function getSchemaNodePropertyRows(node: SchemaNodeView, schemaNamespace?: string): SchemaNodePropertyRow[] {
  if (node.json) {
    const json = node.json;
    const rows: SchemaNodePropertyRow[] = [
      { label: 'Property', value: json.propertyName },
      { label: 'JSON Pointer', value: json.pointer || '(root)', isXPath: true },
      { label: 'JSON type', value: json.jsonType },
      { label: 'Required', value: String(json.required) },
      { label: 'Nullable', value: String(json.nullable) },
    ];
    if (json.format !== undefined) {
      rows.splice(3, 0, { label: 'Format', value: json.format });
    }
    for (const [label, value] of [
      ['Enum', json.enumValues],
      ['Default', json.defaultValue],
      ['Constant', json.constValue],
    ] as const) {
      if (value !== undefined) {
        rows.push({ label, value: JSON.stringify(value) });
      }
    }
    const constraints = [
      ['minLength', node.restrictions?.minLength],
      ['maxLength', node.restrictions?.maxLength],
      ['pattern', node.restrictions?.pattern],
      ['minimum', node.restrictions?.minInclusive],
      ['maximum', node.restrictions?.maxInclusive],
      ['exclusiveMinimum', node.restrictions?.minExclusive],
      ['exclusiveMaximum', node.restrictions?.maxExclusive],
      ['minItems', json.minItems],
      ['maxItems', json.maxItems],
    ] as const;
    for (const [label, value] of constraints) {
      if (value !== undefined) {
        rows.push({ label, value: String(value) });
      }
    }
    return rows;
  }

  const occurrence = `${node.minOccurs ?? (node.isOptional ? 0 : 1)}..${node.maxOccurs ?? 1}`;
  const rawRows: [string, string | number | boolean | undefined][] = [
    ['XPath', node.path],
    ['Node kind', node.type || 'element'],
    ['Data type', node.dataType],
    ['Base type', node.baseType || node.restrictions?.baseType],
    ['Namespace', schemaNamespace],
    ['Type namespace', node.dataTypeNamespace],
    ['Occurrence', occurrence],
    ['Optional', node.isOptional],
    ['Nillable', node.nillable],
    ['Default value', node.defaultValue],
    ['Fixed value', node.fixedValue],
  ];
  const rows = rawRows
    .filter(([, value]) => value !== undefined && value !== '')
    .map(([label, value]) => ({ label, value: String(value), isXPath: label === 'XPath' }));
  if (node.restrictions) {
    for (const [name, value] of Object.entries(node.restrictions)) {
      if (value !== undefined) {
        rows.push({ label: name, value: Array.isArray(value) ? value.join(', ') : String(value), isXPath: false });
      }
    }
  }
  return rows;
}
