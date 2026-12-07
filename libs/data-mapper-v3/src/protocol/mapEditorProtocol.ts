import type { CompileResult } from '../compiler/xsltCompiler';
import type { FunctoidPreview } from '../compiler/liquid/liquidEmitter';
import type { FunctoidCategory, MapDocument } from '../model/mapModel';
import type { SchemaTree } from '../model/schemaModel';

export type SchemaSide = 'source' | 'target';
export type MapperMode = 'xslt' | 'liquid' | 'mixed' | 'incomplete';

export function getMapperMode(source: SchemaTree | null | undefined, target: SchemaTree | null | undefined): MapperMode {
  if (!source || !target) {
    return 'incomplete';
  }
  const sourceJson = source.sourceFormat === 'jsonSchema';
  const targetJson = target.sourceFormat === 'jsonSchema';
  return sourceJson && targetJson ? 'liquid' : sourceJson || targetJson ? 'mixed' : 'xslt';
}

export interface MapperProblem {
  severity: 'error' | 'warning';
  message: string;
  pageId?: string;
  elementId?: string;
  targetPath?: string;
}

export interface MapCompileResult extends CompileResult {
  outputKind?: 'xslt' | 'liquid';
  liquid?: string;
  functoidPreviews?: FunctoidPreview[];
  problems?: MapperProblem[];
}

export interface SchemaLoadError {
  reference: string;
  message: string;
}

export type SchemaLoadErrors = Partial<Record<SchemaSide, SchemaLoadError>>;

export interface FunctoidSummary {
  id: number;
  name: string;
  category: FunctoidCategory;
  description: string;
  minInputs: number;
  maxInputs: number;
  hasOutput: boolean;
  tooltip: string;
  liquidOnly?: boolean;
  liquidSupport?: { level: string; unsupportedReason?: string };
}

export interface AssemblyMethodInfo {
  name: string;
  signature: string;
  isStatic: boolean;
  returnType: string;
  parameterTypes: string[];
}

export interface AssemblyClassInfo {
  className: string;
  methods: AssemblyMethodInfo[];
}

export interface MapperViewState {
  map: MapDocument | null;
  sourceSchema: SchemaTree | null;
  targetSchema: SchemaTree | null;
  availableSchemas: string[];
  schemaErrors?: SchemaLoadErrors;
  functoids: FunctoidSummary[];
  selectedLink: string | null;
  selectedFunctoid: string | null;
  selectedLinks?: string[];
  selectedFunctoids?: string[];
  selectedSchemaNode?: { side: SchemaSide; path: string };
  filteredLinkIds?: string[];
  filteredFunctoidIds?: string[];
  linkView?: {
    scope: 'all' | 'partial' | 'complete';
    colorPartial: boolean;
    trace: boolean;
    autoReveal: boolean;
    compiler: boolean;
    selectionOnly?: boolean;
  };
  highlightedLinks?: string[];
  highlightedFunctoids?: string[];
  compilerLinks?: { id: string; sourcePath: string; targetPath: string }[];
  activePage: number;
}

export interface MapEditorVsCodeApi {
  postMessage(message: WebviewToHostMessage): void;
  getState(): unknown;
  setState(state: unknown): void;
}

export function createInitialMapperViewState(): MapperViewState {
  return {
    map: null,
    sourceSchema: null,
    targetSchema: null,
    availableSchemas: [],
    functoids: [],
    selectedLink: null,
    selectedFunctoid: null,
    activePage: 0,
  };
}

export const WEBVIEW_TO_HOST_MESSAGE_TYPES = [
  'ready',
  'copyText',
  'update',
  'compile',
  'loadSchema',
  'selectSchemaRoot',
  'testMap',
  'generateInstance',
  'testMapWithInput',
  'browseAssembly',
  'exportXslt',
  'viewGeneratedArtifact',
  'deployToLogicApps',
  'copilotPrompt',
  'browseCopilotContext',
  'removeCopilotContext',
  'clearCopilotContext',
] as const;

export const HOST_TO_WEBVIEW_MESSAGE_TYPES = [
  'init',
  'executeCompile',
  'executeTestMap',
  'documentChanged',
  'schemaLoaded',
  'schemaStateChanged',
  'compileResult',
  'assemblySelected',
  'instanceGenerated',
  'testMapResult',
  'copilotResult',
  'copilotContextChanged',
] as const;

export type WebviewToHostMessage =
  | { type: 'ready' }
  | { type: 'copyText'; data: { text: string } }
  | { type: 'update'; data: MapDocument }
  | { type: 'compile'; data: MapDocument; requestId?: string }
  | { type: 'loadSchema'; side: SchemaSide; path?: string; browse?: boolean }
  | { type: 'selectSchemaRoot'; side: SchemaSide; rootName: string }
  | { type: 'testMap' }
  | { type: 'generateInstance'; side: SchemaSide }
  | {
      type: 'testMapWithInput';
      data: { inputXml: string; inputJson?: never; map: MapDocument } | { inputJson: string; inputXml?: never; map: MapDocument };
      requestId?: string;
    }
  | { type: 'browseAssembly' }
  | { type: 'exportXslt'; data: MapDocument }
  | { type: 'viewGeneratedArtifact'; data: MapDocument; requestId?: string }
  | { type: 'deployToLogicApps'; data: MapDocument }
  | { type: 'copilotPrompt'; data: { prompt: string; activePage: number } }
  | { type: 'browseCopilotContext' }
  | { type: 'removeCopilotContext'; data: { id: string } }
  | { type: 'clearCopilotContext' };

export type HostToWebviewMessage =
  | {
      type: 'init';
      data: {
        map: MapDocument;
        sourceSchema: SchemaTree | null;
        targetSchema: SchemaTree | null;
        availableSchemas: string[];
        schemaErrors?: SchemaLoadErrors;
        functoids: FunctoidSummary[];
      };
    }
  | { type: 'executeCompile'; data: Record<string, never> }
  | { type: 'executeTestMap'; data: Record<string, never> }
  | { type: 'documentChanged'; data: MapDocument }
  | {
      type: 'schemaStateChanged';
      data: {
        map: MapDocument;
        sourceSchema: SchemaTree | null;
        targetSchema: SchemaTree | null;
        availableSchemas: string[];
        schemaErrors?: SchemaLoadErrors;
      };
    }
  | {
      type: 'schemaLoaded';
      data: { side: SchemaSide; schema: SchemaTree; path: string };
    }
  | { type: 'compileResult'; data: MapCompileResult; requestId?: string }
  | {
      type: 'assemblySelected';
      data: { path: string; classes: AssemblyClassInfo[] };
    }
  | {
      type: 'instanceGenerated';
      data: { side: SchemaSide; xml?: string; json?: string; error?: string };
    }
  | {
      type: 'testMapResult';
      data: { output: string; error?: string; outputFormat?: 'xml' | 'json'; diagnostics?: string[] };
      requestId?: string;
    }
  | {
      type: 'copilotResult';
      data: {
        success: boolean;
        applied: boolean;
        message: string;
        map?: MapDocument;
      };
    }
  | {
      type: 'copilotContextChanged';
      data: {
        files: Array<{ id: string; name: string; size: number }>;
        message?: string;
      };
    };

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function hasObjectData(message: Record<string, unknown>): boolean {
  return isObject(message.data);
}

function isSchemaSide(value: unknown): value is SchemaSide {
  return value === 'source' || value === 'target';
}

export function isWebviewToHostMessage(value: unknown): value is WebviewToHostMessage {
  if (!isObject(value) || typeof value.type !== 'string') {
    return false;
  }
  if (
    ['compile', 'viewGeneratedArtifact', 'testMapWithInput'].includes(value.type) &&
    value.requestId !== undefined &&
    typeof value.requestId !== 'string'
  ) {
    return false;
  }

  switch (value.type) {
    case 'ready':
    case 'testMap':
    case 'browseAssembly':
    case 'browseCopilotContext':
    case 'clearCopilotContext':
      return true;
    case 'update':
    case 'compile':
    case 'exportXslt':
    case 'viewGeneratedArtifact':
    case 'deployToLogicApps':
      return hasObjectData(value);
    case 'copilotPrompt': {
      const data = value.data;
      return isObject(data) && typeof data.prompt === 'string' && typeof data.activePage === 'number';
    }
    case 'copyText':
      return isObject(value.data) && typeof value.data.text === 'string';
    case 'removeCopilotContext': {
      const data = value.data;
      return isObject(data) && typeof data.id === 'string';
    }
    case 'loadSchema':
      return (
        isSchemaSide(value.side) &&
        (value.path === undefined || typeof value.path === 'string') &&
        (value.browse === undefined || typeof value.browse === 'boolean')
      );
    case 'selectSchemaRoot':
      return isSchemaSide(value.side) && typeof value.rootName === 'string' && value.rootName.length > 0;
    case 'generateInstance':
      return isSchemaSide(value.side);
    case 'testMapWithInput': {
      const data = value.data;
      return (
        isObject(data) &&
        isObject(data.map) &&
        ((typeof data.inputXml === 'string' && data.inputJson === undefined) ||
          (typeof data.inputJson === 'string' && data.inputXml === undefined))
      );
    }
    default:
      return false;
  }
}

export function isHostToWebviewMessage(value: unknown): value is HostToWebviewMessage {
  if (!isObject(value) || typeof value.type !== 'string' || !isObject(value.data)) {
    return false;
  }
  const data = value.data;
  if (['compileResult', 'testMapResult'].includes(value.type) && value.requestId !== undefined && typeof value.requestId !== 'string') {
    return false;
  }

  switch (value.type) {
    case 'executeCompile':
    case 'executeTestMap':
      return true;
    case 'init':
      return (
        isObject(data.map) &&
        Array.isArray(data.functoids) &&
        Array.isArray(data.availableSchemas) &&
        (data.sourceSchema === null || isObject(data.sourceSchema)) &&
        (data.targetSchema === null || isObject(data.targetSchema))
      );
    case 'documentChanged':
      return true;
    case 'schemaStateChanged':
      return (
        isObject(data.map) &&
        Array.isArray(data.availableSchemas) &&
        (data.sourceSchema === null || isObject(data.sourceSchema)) &&
        (data.targetSchema === null || isObject(data.targetSchema))
      );
    case 'schemaLoaded':
      return isSchemaSide(data.side) && isObject(data.schema) && typeof data.path === 'string';
    case 'compileResult':
      return typeof data.success === 'boolean' && Array.isArray(data.errors) && Array.isArray(data.warnings);
    case 'assemblySelected':
      return typeof data.path === 'string' && Array.isArray(data.classes);
    case 'instanceGenerated':
      return (
        isSchemaSide(data.side) &&
        ((typeof data.xml === 'string' && data.json === undefined) || (typeof data.json === 'string' && data.xml === undefined))
      );
    case 'testMapResult':
      return typeof data.output === 'string';
    case 'copilotResult':
      return (
        typeof data.success === 'boolean' &&
        typeof data.applied === 'boolean' &&
        typeof data.message === 'string' &&
        (data.map === undefined || isObject(data.map))
      );
    case 'copilotContextChanged':
      return (
        Array.isArray(data.files) &&
        data.files.every(
          (file) => isObject(file) && typeof file.id === 'string' && typeof file.name === 'string' && typeof file.size === 'number'
        ) &&
        (data.message === undefined || typeof data.message === 'string')
      );
    default:
      return false;
  }
}
