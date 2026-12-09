import { removeIdTag } from '@microsoft/logic-apps-shared';
import type { CompareStatus } from './types';

export const SCOPE_CHILD_KEYS = ['actions', 'else', 'cases', 'default', 'tools'] as const;
export const SCOPE_CHILD_KEY_SET: ReadonlySet<string> = new Set<string>(SCOPE_CHILD_KEYS);

export interface CompareFilterState {
  isCompareView?: boolean;
  nodes?: Record<string, { status: CompareStatus }>;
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

export const isWorkflowParameterRemovedInCompare = (compare: CompareFilterState | undefined, key: string, name?: string): boolean => {
  if (!compare?.isCompareView) {
    return false;
  }
  const byKey = compare.workflowParameters?.[key];
  const byName = name ? compare.workflowParameters?.[name] : undefined;
  return (byName ?? byKey)?.status === 'removed';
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
