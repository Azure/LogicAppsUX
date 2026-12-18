import { removeIdTag, SUBGRAPH_TYPES } from '@microsoft/logic-apps-shared';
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
  baselineDeserialized?: {
    nodesMetadata?: Record<string, CompareAncestorMetadata | undefined>;
  };
}

export interface CompareAncestorMetadata {
  graphId?: string;
  parentNodeId?: string;
}

export const isNodeRemovedInCompare = (compare: CompareFilterState | undefined, nodeId: string): boolean => {
  if (!compare?.isCompareView) {
    return false;
  }
  const nodeData = compare.nodes?.[nodeId] ?? compare.nodes?.[removeIdTag(nodeId)];
  return nodeData?.status === 'removed';
};

/**
 * Returns true if `nodeId` or any of its enclosing graph/parent ancestors is marked `removed`
 * in Compare mode. This catches structural subgraphs inside removed scopes (e.g.
 * `Removed_If-actions`, `Removed_Switch-defaultCase`, `Removed_Switch-addCase`) that are not
 * tracked directly in `compare.nodes`.
 */
export const isNodeOrAncestorRemovedInCompare = (
  compare: CompareFilterState | undefined,
  nodesMetadata: Record<string, CompareAncestorMetadata | undefined> | undefined,
  nodeId: string | undefined
): boolean => {
  if (!compare?.isCompareView || !nodeId) {
    return false;
  }
  const visited = new Set<string>();
  let currentId: string | undefined = removeIdTag(nodeId);
  while (currentId && currentId !== 'root' && !visited.has(currentId)) {
    visited.add(currentId);
    if (isNodeRemovedInCompare(compare, currentId)) {
      return true;
    }
    const meta: CompareAncestorMetadata | undefined =
      nodesMetadata?.[currentId] ?? compare.baselineDeserialized?.nodesMetadata?.[currentId];
    if (!meta) {
      break;
    }
    const nextParent: string | undefined = meta.parentNodeId ? removeIdTag(meta.parentNodeId) : undefined;
    const nextGraph: string | undefined = meta.graphId ? removeIdTag(meta.graphId) : undefined;
    if (nextParent && nextParent !== 'root' && !visited.has(nextParent)) {
      currentId = nextParent;
    } else if (nextGraph && nextGraph !== 'root' && !visited.has(nextGraph)) {
      currentId = nextGraph;
    } else {
      break;
    }
  }
  return false;
};

/**
 * Returns true when a node with the given `subgraphType` represents a real workflow operation
 * that supports per-node Revert in editable Compare mode. Regular operations (`undefined`),
 * `Until` loops (`UNTIL_DO`), and MCP server tools (`MCP_CLIENT`) are revertible; structural
 * branch containers (`CONDITIONAL_TRUE`, `SWITCH_CASE`, `AGENT_CONDITION`, etc.) are not.
 */
export const isRevertibleCompareNode = (subgraphType?: string): boolean => {
  return !subgraphType || subgraphType === SUBGRAPH_TYPES.UNTIL_DO || subgraphType === SUBGRAPH_TYPES.MCP_CLIENT;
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
