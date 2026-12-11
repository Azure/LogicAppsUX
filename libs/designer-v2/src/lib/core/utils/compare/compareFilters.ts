import { removeIdTag } from '@microsoft/logic-apps-shared';
import { getEdgeCompareKey, type CompareStatus } from './types';

export const SCOPE_CHILD_KEYS = ['actions', 'else', 'cases', 'default', 'tools'] as const;
export const SCOPE_CHILD_KEY_SET: ReadonlySet<string> = new Set<string>(SCOPE_CHILD_KEYS);

export interface CompareFilterState {
  isCompareView?: boolean;
  nodes?: Record<string, { status: CompareStatus }>;
  edges?: Record<string, { status: CompareStatus }>;
  notes?: Record<string, { status: CompareStatus }>;
  workflowParameters?: Record<string, { status: CompareStatus }>;
  connectionReferences?: Record<string, { status: CompareStatus }>;
}

export const isNodeRemovedInCompare = (compare: CompareFilterState | undefined, nodeId: string): boolean => {
  if (!compare?.isCompareView) {
    return false;
  }
  const nodeData = compare.nodes?.[nodeId] ?? compare.nodes?.[removeIdTag(nodeId)];
  return nodeData?.status === 'removed';
};

export const isEdgeRemovedInCompare = (compare: CompareFilterState | undefined, source: string, target: string): boolean => {
  if (!compare?.isCompareView) {
    return false;
  }
  const edgeData =
    compare.edges?.[getEdgeCompareKey(source, target)] ?? compare.edges?.[getEdgeCompareKey(removeIdTag(source), removeIdTag(target))];
  return edgeData?.status === 'removed';
};

export const isWorkflowParameterRemovedInCompare = (compare: CompareFilterState | undefined, key: string, name?: string): boolean => {
  if (!compare?.isCompareView) {
    return false;
  }
  const lookupKey = name || key;
  return compare.workflowParameters?.[lookupKey]?.status === 'removed';
};

export const isNoteRemovedInCompare = (compare: CompareFilterState | undefined, noteId: string): boolean => {
  if (!compare?.isCompareView) {
    return false;
  }
  return compare.notes?.[noteId]?.status === 'removed';
};

export const isConnectionReferenceRemovedInCompare = (compare: CompareFilterState | undefined, referenceKey: string): boolean => {
  if (!compare?.isCompareView) {
    return false;
  }
  return compare.connectionReferences?.[referenceKey]?.status === 'removed';
};

export const getRemovedCompareNodeIds = (compare: CompareFilterState | undefined): Set<string> => {
  const removed = new Set<string>();
  if (!compare?.isCompareView || !compare.nodes) {
    return removed;
  }
  for (const [id, data] of Object.entries(compare.nodes)) {
    if (data.status === 'removed') {
      removed.add(id);
    }
  }
  return removed;
};
