import type { ConnectionReference, Note, WorkflowParameter } from '../../../common/models/workflow';

export type CompareStatus = 'added' | 'modified' | 'removed' | 'unchanged';

export interface CategoryCompareCounts {
  added: number;
  modified: number;
  removed: number;
  unchanged: number;
}

export interface NoteCompareData {
  noteId: string;
  status: CompareStatus;
  before?: Note;
  after?: Note;
}

export interface WorkflowParameterCompareData {
  name: string;
  status: CompareStatus;
  before?: WorkflowParameter;
  after?: WorkflowParameter;
}

export interface ConnectionReferenceCompareData {
  referenceKey: string;
  status: CompareStatus;
  before?: ConnectionReference;
  after?: ConnectionReference;
}

export interface NonWorkflowCompareDiff {
  notes: Record<string, NoteCompareData>;
  workflowParameters: Record<string, WorkflowParameterCompareData>;
  connectionReferences: Record<string, ConnectionReferenceCompareData>;
  counts: {
    notes: CategoryCompareCounts;
    workflowParameters: CategoryCompareCounts;
    connectionReferences: CategoryCompareCounts;
  };
}

export interface PropertyDiff {
  path: string;
  label: string;
  before?: unknown;
  after?: unknown;
  changeType: 'added' | 'modified' | 'removed';
}

export interface NodeCompareData {
  nodeId: string;
  status: CompareStatus;
  before?: Record<string, any>;
  after?: Record<string, any>;
  propertyDiffs: PropertyDiff[];
  isTrigger?: boolean;
  isSubgraph?: boolean;
  movedFromParent?: string;
  movedToParent?: string;
}

export interface EdgeCompareData {
  source: string;
  target: string;
  status: CompareStatus;
  beforeRunAfter?: string[];
  afterRunAfter?: string[];
}

export interface CompareSummary {
  added: number;
  modified: number;
  removed: number;
  unchanged: number;
  edgeChanges: number;
}

export interface CompareDiffResult {
  nodes: Record<string, NodeCompareData>;
  edges: Record<string, EdgeCompareData>;
  summary: CompareSummary;
}

export const getEdgeCompareKey = (source: string, target: string): string => `${source}->${target}`;
