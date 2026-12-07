import type { JsonLinkOptions, MapFunctoid, SourceLinkOption } from '../../model/mapModel';
import type { SchemaNode, SchemaTree } from '../../model/schemaModel';

export interface MapDiagnostic {
  message: string;
  pageId?: string;
  pageName?: string;
  elementId?: string;
  targetPath?: string;
}

export type MapExpression =
  | { kind: 'source'; node: SchemaNode; ancestors: SchemaNode[] }
  | { kind: 'constant'; value: string; valueType?: 'string' | 'number' | 'boolean' }
  | { kind: 'default'; value: MapExpression; fallback: string }
  | { kind: 'call'; functoid: MapFunctoid; args: MapExpression[]; pageId: string; pageName: string };

export interface MapBinding {
  expression: MapExpression;
  sourceLinkOption?: SourceLinkOption;
  pageId?: string;
  elementId?: string;
  jsonOptions?: JsonLinkOptions;
}

export interface TargetNodeIr {
  node: SchemaNode;
  bindings: MapBinding[];
  children: TargetNodeIr[];
}

export interface MapIr {
  source: SchemaTree;
  target: SchemaTree;
  root: TargetNodeIr;
  errors: MapDiagnostic[];
  warnings: MapDiagnostic[];
}
