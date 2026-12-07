/**
 * BizTalk Data Mapper - Core Model Types
 * Represents the object model for .btm map files
 */

export interface MapDocument {
  name: string;
  version: string;
  sourceSchema: SchemaReference;
  targetSchema: SchemaReference;
  pages: MapPage[];
  options: MapOptions;
  targetValues?: Record<string, string>;
  testValues?: Record<string, string>;
  customXsltPath?: string;
  customExtensionXmlPath?: string;
  customXslt?: string;
  customExtensionXml?: string;
  scriptTypePrecedence?: ScriptTypePreference[];
}

export interface ScriptTypePreference {
  type: ScriptType;
  enabled: boolean;
}

export interface SchemaReference {
  location: string;
  /** Absent means the existing XSD format. */
  format?: 'xsd' | 'jsonSchema';
  rootName?: string;
  namespace?: string;
  inlineSchemaXml?: string;
}

export interface MapOptions {
  omitXmlDeclaration: boolean;
  xsltVersion: '1.0' | '2.0';
  xsltEncoding: string;
  preserveSequenceOrder: boolean;
  treatElementsAsRecords: boolean;
  optimizeValueMapping: boolean;
  generateDefaultFixedNodes: boolean;
  ignoreNamespacesForLinks: boolean;
  outputMethod: 'xml' | 'html' | 'text';
  copyProcessingInstructions?: boolean;
  generateDebuggingInformation?: boolean;
}

export interface MapPage {
  id: string;
  name: string;
  links: MapLink[];
  functoids: MapFunctoid[];
}

export interface MapLink {
  id: string;
  sourceId: string;
  sourcePath?: string;
  targetId: string;
  targetPath?: string;
  sourceBtmPath?: string;
  targetBtmPath?: string;
  sourceType: LinkEndpointType;
  targetType: LinkEndpointType;
  label?: string;
  sourceLinkOption?: SourceLinkOption;
  targetLinkOption?: TargetLinkOption;
  jsonOptions?: JsonLinkOptions;
}

export interface LoopOptions {
  reverse?: boolean;
  skip?: number;
  take?: number;
}

export interface JsonLinkOptions extends LoopOptions {
  omitWhenEmpty?: boolean;
  nullWhenMissing?: boolean;
}

export const SourceLinkOption = {
  ValueCopy: 'valueCopy',
  NameCopy: 'nameCopy',
  MixedCopy: 'mixedCopy',
} as const;
export type SourceLinkOption = (typeof SourceLinkOption)[keyof typeof SourceLinkOption];

export const TargetLinkOption = {
  Flattening: 'flattening',
  TopDown: 'topDown',
  BottomUp: 'bottomUp',
} as const;
export type TargetLinkOption = (typeof TargetLinkOption)[keyof typeof TargetLinkOption];

export const LinkEndpointType = {
  SchemaNode: 'schemaNode',
  Functoid: 'functoid',
} as const;
export type LinkEndpointType = (typeof LinkEndpointType)[keyof typeof LinkEndpointType];

export interface MapFunctoid {
  id: string;
  functoidId: number;
  category: FunctoidCategory;
  name: string;
  label?: string;
  comments?: string;
  x: number;
  y: number;
  inputLinks: string[];
  outputLinks: string[];
  parameters: FunctoidParameter[];
  scriptType?: ScriptType;
  scriptContent?: string;
  scriptImplementations?: ScriptImplementation[];
  tableLooping?: TableLoopingData;
  loopOptions?: LoopOptions;
}

export interface ScriptImplementation {
  type: ScriptType;
  content?: string;
  assemblyReferences?: string[];
  assemblyPath?: string;
  className?: string;
  methodName?: string;
  parameterTypes?: string[];
  returnType?: string;
  isStatic?: boolean;
}

export interface FunctoidParameter {
  index: number;
  value: string;
  type: ParameterType;
  guid?: string;
  defaultValue?: string;
}

export interface TableLoopingData {
  columns: number;
  gated: boolean;
  rows: string[][];
}

export const ParameterType = {
  Constant: 'constant',
  Link: 'link',
  ScriptType: 'scriptType',
  ScriptBody: 'scriptBody',
  AssemblyPath: 'assemblyPath',
  ClassName: 'className',
  MethodName: 'methodName',
} as const;
export type ParameterType = (typeof ParameterType)[keyof typeof ParameterType];

export const FunctoidCategory = {
  String: 'String',
  Math: 'Math',
  Logical: 'Logical',
  DateTime: 'DateTime',
  Conversion: 'Conversion',
  Scientific: 'Scientific',
  Cumulative: 'Cumulative',
  DatabaseLookup: 'DatabaseLookup',
  Advanced: 'Advanced',
  Custom: 'Custom',
} as const;
export type FunctoidCategory = (typeof FunctoidCategory)[keyof typeof FunctoidCategory];

export const ScriptType = {
  Inline: 'inline',
  ExternalAssembly: 'externalAssembly',
  InlineCSharp: 'inlineCSharp',
  InlineVbNet: 'inlineVbNet',
  InlineJScript: 'inlineJScript',
  InlineXslt: 'inlineXslt',
  InlineXsltCallTemplate: 'inlineXsltCallTemplate',
} as const;
export type ScriptType = (typeof ScriptType)[keyof typeof ScriptType];

export const DEFAULT_MAP_OPTIONS: MapOptions = {
  omitXmlDeclaration: false,
  xsltVersion: '1.0',
  xsltEncoding: 'UTF-8',
  preserveSequenceOrder: true,
  treatElementsAsRecords: false,
  optimizeValueMapping: true,
  generateDefaultFixedNodes: true,
  ignoreNamespacesForLinks: false,
  outputMethod: 'xml',
  copyProcessingInstructions: false,
  generateDebuggingInformation: false,
};
