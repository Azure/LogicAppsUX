import constants from '../../../common/constants';
import type { DeserializedWorkflow } from '../../parsers/BJSWorkflow/BJSDeserializer';
import type { WorkflowEdge, WorkflowNode } from '../../parsers/models/workflowNode';
import type { NodesMetadata, Operations } from '../../state/workflow/workflowInterfaces';
import { SUBGRAPH_TYPES, WORKFLOW_EDGE_TYPES, WORKFLOW_NODE_TYPES, containsIdTag, removeIdTag } from '@microsoft/logic-apps-shared';
import isEqual from 'lodash.isequal';
import type { CompareDiffResult, CompareStatus, CompareSummary, EdgeCompareData, NodeCompareData, PropertyDiff } from './types';
import { getEdgeCompareKey } from './types';

const SCOPE_CHILD_KEYS = new Set(['actions', 'else', 'cases', 'default', 'tools']);

const STRUCTURAL_SUBGRAPH_TYPES = new Set<string>([
  SUBGRAPH_TYPES.CONDITIONAL_TRUE,
  SUBGRAPH_TYPES.CONDITIONAL_FALSE,
  SUBGRAPH_TYPES.SWITCH_DEFAULT,
  SUBGRAPH_TYPES.SWITCH_ADD_CASE,
  SUBGRAPH_TYPES.UNTIL_DO,
  SUBGRAPH_TYPES.MCP_CLIENT,
]);

const isPlainObject = (value: unknown): value is Record<string, any> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Strips nested child-action containers from a scope/subgraph operation so comparing the scope
 * itself only reflects changes to the scope's own configuration (expression, foreach, limit,
 * runAfter, description, runtimeConfiguration, etc.).
 */
export const stripScopeChildren = (operation: Record<string, any> | undefined): Record<string, any> | undefined => {
  if (!operation) {
    return undefined;
  }
  const result: Record<string, any> = {};
  for (const [key, value] of Object.entries(operation)) {
    if (SCOPE_CHILD_KEYS.has(key)) {
      continue;
    }
    // Empty runAfter ({}) is semantically identical to omitting runAfter on root/first actions
    // and is routinely omitted by the workflow serializer.
    if (key === 'runAfter' && isPlainObject(value) && Object.keys(value).length === 0) {
      continue;
    }
    result[key] = value;
  }
  return result;
};

const formatPropertyLabel = (path: string): string => {
  const parts = path.split('.');
  return parts
    .map((part) => {
      if (part === 'runAfter') {
        return 'Run after';
      }
      if (part === 'inputs') {
        return 'Inputs';
      }
      if (part === 'runtimeConfiguration') {
        return 'Settings';
      }
      if (part === 'trackedProperties') {
        return 'Tracked properties';
      }
      return part;
    })
    .join(' › ');
};

const collectPropertyDiffs = (
  before: Record<string, any>,
  after: Record<string, any>,
  prefix: string,
  depth: number,
  out: PropertyDiff[]
): void => {
  const keys = Array.from(new Set([...Object.keys(before), ...Object.keys(after)])).sort();
  for (const key of keys) {
    const bVal = before[key];
    const aVal = after[key];
    if (isEqual(bVal, aVal)) {
      continue;
    }
    const path = prefix ? `${prefix}.${key}` : key;
    if (bVal === undefined) {
      out.push({
        path,
        label: formatPropertyLabel(path),
        after: aVal,
        changeType: 'added',
      });
    } else if (aVal === undefined) {
      out.push({
        path,
        label: formatPropertyLabel(path),
        before: bVal,
        changeType: 'removed',
      });
    } else if (isPlainObject(bVal) && isPlainObject(aVal) && depth < 3) {
      collectPropertyDiffs(bVal, aVal, path, depth + 1, out);
    } else {
      out.push({
        path,
        label: formatPropertyLabel(path),
        before: bVal,
        after: aVal,
        changeType: 'modified',
      });
    }
  }
};

export const computePropertyDiffs = (before: Record<string, any> | undefined, after: Record<string, any> | undefined): PropertyDiff[] => {
  if (!before && !after) {
    return [];
  }
  const diffs: PropertyDiff[] = [];
  collectPropertyDiffs(before ?? {}, after ?? {}, '', 0, diffs);
  return diffs;
};

const normalizeRunAfterStatuses = (statuses: string[] | undefined): string[] => {
  if (!Array.isArray(statuses)) {
    return [];
  }
  return [...statuses].sort();
};

const isStructuralNodeType = (type: WorkflowNode['type']): boolean =>
  type === WORKFLOW_NODE_TYPES.SCOPE_CARD_NODE ||
  type === WORKFLOW_NODE_TYPES.SUBGRAPH_CARD_NODE ||
  type === WORKFLOW_NODE_TYPES.HIDDEN_NODE ||
  type === WORKFLOW_NODE_TYPES.PLACEHOLDER_NODE;

const isPlaceholderTriggerId = (id: string): boolean => id === constants.NODE.TYPE.PLACEHOLDER_TRIGGER;

const collectContainerChildNodes = (node: WorkflowNode, out: Map<string, WorkflowNode>): void => {
  for (const child of node.children ?? []) {
    out.set(child.id, child);
    if (child.children && child.children.length > 0) {
      collectContainerChildNodes(child, out);
    }
  }
};

const getSubgraphDefinition = (subgraphId: string, metadata: NodesMetadata, actionData: Operations): Record<string, any> | undefined => {
  const meta = metadata[subgraphId];
  if (!meta?.parentNodeId) {
    return undefined;
  }
  const parentAction = actionData[meta.parentNodeId] as Record<string, any> | undefined;
  if (!parentAction) {
    return undefined;
  }
  if (meta.subgraphType === SUBGRAPH_TYPES.SWITCH_CASE) {
    const caseEntry = parentAction.cases?.[subgraphId];
    return caseEntry ? { case: caseEntry.case } : undefined;
  }
  if (meta.subgraphType === SUBGRAPH_TYPES.AGENT_CONDITION) {
    const toolEntry = parentAction.tools?.[subgraphId];
    return stripScopeChildren(toolEntry);
  }
  return undefined;
};

const getComparableOperation = (nodeId: string, metadata: NodesMetadata, actionData: Operations): Record<string, any> | undefined => {
  const meta = metadata[nodeId];
  if (meta?.subgraphType) {
    return getSubgraphDefinition(nodeId, metadata, actionData);
  }
  const op = actionData[nodeId] as Record<string, any> | undefined;
  return stripScopeChildren(op);
};

const isTrackableNode = (node: WorkflowNode, metadata: NodesMetadata): boolean => {
  if (node.id === 'root' || isStructuralNodeType(node.type) || isPlaceholderTriggerId(node.id) || containsIdTag(node.id)) {
    return false;
  }
  const meta = metadata[node.id];
  if (meta?.subgraphType && STRUCTURAL_SUBGRAPH_TYPES.has(meta.subgraphType)) {
    return false;
  }
  return true;
};

const markSubtreeNodes = (
  node: WorkflowNode,
  status: 'added' | 'removed',
  sourceMetadata: NodesMetadata,
  sourceActions: Operations,
  nodesDiff: Record<string, NodeCompareData>,
  edgesDiff: Record<string, EdgeCompareData>
): void => {
  if (isTrackableNode(node, sourceMetadata)) {
    const op = getComparableOperation(node.id, sourceMetadata, sourceActions);
    const meta = sourceMetadata[node.id];
    nodesDiff[node.id] = {
      nodeId: node.id,
      status,
      ...(status === 'added' ? { after: op } : { before: op }),
      propertyDiffs: [],
      isTrigger: Boolean(meta?.isTrigger),
      isSubgraph: Boolean(meta?.subgraphType),
    };
  }

  for (const edge of node.edges ?? []) {
    if (edge.type === WORKFLOW_EDGE_TYPES.HIDDEN_EDGE) {
      continue;
    }
    const rawSource = removeIdTag(edge.source);
    const rawTarget = removeIdTag(edge.target);
    const targetAction = sourceActions[rawTarget] as Record<string, any> | undefined;
    const runAfter = targetAction?.runAfter?.[rawSource];
    edgesDiff[getEdgeCompareKey(edge.source, edge.target)] = {
      source: edge.source,
      target: edge.target,
      status: 'unchanged',
      ...(status === 'added' ? { afterRunAfter: runAfter } : { beforeRunAfter: runAfter }),
    };
  }

  for (const child of node.children ?? []) {
    markSubtreeNodes(child, status, sourceMetadata, sourceActions, nodesDiff, edgesDiff);
  }
};

const cloneWorkflowNode = (node: WorkflowNode): WorkflowNode => ({
  ...node,
  ...(node.children ? { children: node.children.map(cloneWorkflowNode) } : {}),
  ...(node.edges ? { edges: node.edges.map((edge) => ({ ...edge })) } : {}),
});

export interface MergedCompareWorkflowResult {
  mergedWorkflow: DeserializedWorkflow;
  diff: CompareDiffResult;
}

/**
 * Merges a deserialized draft workflow and a deserialized production workflow into a single
 * combined graph suitable for rendering in designer-v2, along with full node & edge diff metadata.
 */
export const mergeDeserializedWorkflows = (draft: DeserializedWorkflow, prod: DeserializedWorkflow): MergedCompareWorkflowResult => {
  const nodesDiff: Record<string, NodeCompareData> = {};
  const edgesDiff: Record<string, EdgeCompareData> = {};

  const draftAllNodes = new Map<string, WorkflowNode>();
  collectContainerChildNodes(draft.graph, draftAllNodes);
  const prodAllNodes = new Map<string, WorkflowNode>();
  collectContainerChildNodes(prod.graph, prodAllNodes);

  const draftHasRealTrigger = Object.entries(draft.nodesMetadata).some(([id, meta]) => meta?.isTrigger && !isPlaceholderTriggerId(id));
  const prodHasRealTrigger = Object.entries(prod.nodesMetadata).some(([id, meta]) => meta?.isTrigger && !isPlaceholderTriggerId(id));

  const shouldSkipPlaceholder = (node: WorkflowNode, isDraft: boolean): boolean => {
    if (!isPlaceholderTriggerId(node.id)) {
      return false;
    }
    return isDraft ? prodHasRealTrigger : draftHasRealTrigger;
  };

  const mergeContainer = (draftContainer: WorkflowNode, prodContainer: WorkflowNode): WorkflowNode => {
    const draftChildren = (draftContainer.children ?? []).filter((c) => !shouldSkipPlaceholder(c, true));
    const prodChildren = (prodContainer.children ?? []).filter((c) => !shouldSkipPlaceholder(c, false));

    const prodChildMap = new Map<string, WorkflowNode>();
    for (const child of prodChildren) {
      prodChildMap.set(child.id, child);
    }

    const draftChildIds = new Set<string>();
    const mergedChildren: WorkflowNode[] = [];

    for (const draftChild of draftChildren) {
      draftChildIds.add(draftChild.id);
      const prodChild = prodChildMap.get(draftChild.id);

      if (prodChild) {
        const mergedChild = draftChild.children || prodChild.children ? mergeContainer(draftChild, prodChild) : { ...draftChild };
        mergedChildren.push(mergedChild);

        if (isTrackableNode(draftChild, draft.nodesMetadata)) {
          const before = getComparableOperation(draftChild.id, prod.nodesMetadata, prod.actionData);
          const after = getComparableOperation(draftChild.id, draft.nodesMetadata, draft.actionData);
          const propertyDiffs = computePropertyDiffs(before, after);
          const status: CompareStatus = propertyDiffs.length > 0 ? 'modified' : 'unchanged';
          const meta = draft.nodesMetadata[draftChild.id];
          nodesDiff[draftChild.id] = {
            nodeId: draftChild.id,
            status,
            before,
            after,
            propertyDiffs,
            isTrigger: Boolean(meta?.isTrigger),
            isSubgraph: Boolean(meta?.subgraphType),
          };
        }
      } else if (prodAllNodes.has(draftChild.id) && !isStructuralNodeType(draftChild.type)) {
        const movedProdNode = prodAllNodes.get(draftChild.id)!;
        const mergedMoved =
          draftChild.children || movedProdNode.children ? mergeContainer(draftChild, movedProdNode) : cloneWorkflowNode(draftChild);
        mergedChildren.push(mergedMoved);

        if (isTrackableNode(draftChild, draft.nodesMetadata)) {
          const before = getComparableOperation(draftChild.id, prod.nodesMetadata, prod.actionData);
          const after = getComparableOperation(draftChild.id, draft.nodesMetadata, draft.actionData);
          const propertyDiffs = computePropertyDiffs(before, after);
          const movedFromParent = prod.nodesMetadata[draftChild.id]?.graphId;
          const movedToParent = draft.nodesMetadata[draftChild.id]?.graphId;
          const meta = draft.nodesMetadata[draftChild.id];
          nodesDiff[draftChild.id] = {
            nodeId: draftChild.id,
            status: 'modified',
            before,
            after,
            propertyDiffs,
            isTrigger: Boolean(meta?.isTrigger),
            isSubgraph: Boolean(meta?.subgraphType),
            movedFromParent,
            movedToParent,
          };
        }
      } else {
        const cloned = cloneWorkflowNode(draftChild);
        mergedChildren.push(cloned);
        markSubtreeNodes(cloned, 'added', draft.nodesMetadata, draft.actionData, nodesDiff, edgesDiff);
      }
    }

    for (const prodChild of prodChildren) {
      if (draftChildIds.has(prodChild.id)) {
        continue;
      }
      if (draftAllNodes.has(prodChild.id) && !isStructuralNodeType(prodChild.type)) {
        continue;
      }
      const cloned = cloneWorkflowNode(prodChild);
      mergedChildren.push(cloned);
      markSubtreeNodes(cloned, 'removed', prod.nodesMetadata, prod.actionData, nodesDiff, edgesDiff);
    }

    const mergedChildIdSet = new Set(mergedChildren.map((c) => c.id));
    const draftEdges = (draftContainer.edges ?? []).filter((e) => mergedChildIdSet.has(e.source) && mergedChildIdSet.has(e.target));
    const prodEdges = (prodContainer.edges ?? []).filter((e) => mergedChildIdSet.has(e.source) && mergedChildIdSet.has(e.target));

    const getNodeStatus = (id: string): CompareStatus | undefined => nodesDiff[id]?.status ?? nodesDiff[removeIdTag(id)]?.status;

    const buildAdjacency = (edges: WorkflowEdge[]): Map<string, string[]> => {
      const adj = new Map<string, string[]>();
      for (const edge of edges) {
        const list = adj.get(edge.source);
        if (list) {
          list.push(edge.target);
        } else {
          adj.set(edge.source, [edge.target]);
        }
      }
      return adj;
    };

    const draftAdj = buildAdjacency(draftEdges);
    const prodAdj = buildAdjacency(prodEdges);

    // Detects when a direct edge u -> v is bypassed because one or more inline added/removed nodes
    // sit strictly between u and v in the other workflow version (e.g., A -> Added -> B or A -> Removed -> B).
    const hasBypassPathThroughStatus = (
      start: string,
      target: string,
      adjacency: Map<string, string[]>,
      intermediateStatus: 'added' | 'removed'
    ): boolean => {
      const queue: string[] = [];
      const visited = new Set<string>();
      for (const next of adjacency.get(start) ?? []) {
        if (next === target) {
          continue;
        }
        if (getNodeStatus(next) === intermediateStatus && !visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
      while (queue.length > 0) {
        const current = queue.shift()!;
        for (const next of adjacency.get(current) ?? []) {
          if (next === target) {
            return true;
          }
          if (getNodeStatus(next) === intermediateStatus && !visited.has(next)) {
            visited.add(next);
            queue.push(next);
          }
        }
      }
      return false;
    };

    const prodEdgeMap = new Map<string, WorkflowEdge>();
    for (const edge of prodEdges) {
      prodEdgeMap.set(getEdgeCompareKey(edge.source, edge.target), edge);
    }

    const mergedEdges: WorkflowEdge[] = [];
    const seenEdgeKeys = new Set<string>();

    for (const draftEdge of draftEdges) {
      const key = getEdgeCompareKey(draftEdge.source, draftEdge.target);
      const existsInProd = prodEdgeMap.has(key);

      if (!existsInProd && hasBypassPathThroughStatus(draftEdge.source, draftEdge.target, prodAdj, 'removed')) {
        seenEdgeKeys.add(key);
        continue;
      }

      seenEdgeKeys.add(key);
      mergedEdges.push({ ...draftEdge });

      if (draftEdge.type === WORKFLOW_EDGE_TYPES.HIDDEN_EDGE) {
        continue;
      }

      const rawSource = removeIdTag(draftEdge.source);
      const rawTarget = removeIdTag(draftEdge.target);
      const afterRunAfter = (draft.actionData[rawTarget] as Record<string, any> | undefined)?.runAfter?.[rawSource];

      if (existsInProd) {
        const beforeRunAfter = (prod.actionData[rawTarget] as Record<string, any> | undefined)?.runAfter?.[rawSource];
        const runAfterChanged = !isEqual(normalizeRunAfterStatuses(beforeRunAfter), normalizeRunAfterStatuses(afterRunAfter));
        edgesDiff[key] = {
          source: draftEdge.source,
          target: draftEdge.target,
          status: runAfterChanged ? 'modified' : 'unchanged',
          beforeRunAfter,
          afterRunAfter,
        };
      } else {
        const touchesAddedNode = getNodeStatus(draftEdge.source) === 'added' || getNodeStatus(draftEdge.target) === 'added';
        edgesDiff[key] = {
          source: draftEdge.source,
          target: draftEdge.target,
          status: touchesAddedNode ? 'unchanged' : 'added',
          afterRunAfter,
        };
      }
    }

    for (const prodEdge of prodEdges) {
      const key = getEdgeCompareKey(prodEdge.source, prodEdge.target);
      if (seenEdgeKeys.has(key)) {
        continue;
      }

      if (hasBypassPathThroughStatus(prodEdge.source, prodEdge.target, draftAdj, 'added')) {
        seenEdgeKeys.add(key);
        continue;
      }

      seenEdgeKeys.add(key);
      mergedEdges.push({ ...prodEdge });

      if (prodEdge.type === WORKFLOW_EDGE_TYPES.HIDDEN_EDGE) {
        continue;
      }

      const rawSource = removeIdTag(prodEdge.source);
      const rawTarget = removeIdTag(prodEdge.target);
      const beforeRunAfter = (prod.actionData[rawTarget] as Record<string, any> | undefined)?.runAfter?.[rawSource];
      const touchesRemovedNode = getNodeStatus(prodEdge.source) === 'removed' || getNodeStatus(prodEdge.target) === 'removed';
      edgesDiff[key] = {
        source: prodEdge.source,
        target: prodEdge.target,
        status: touchesRemovedNode ? 'unchanged' : 'removed',
        beforeRunAfter,
      };
    }

    return {
      ...draftContainer,
      children: mergedChildren,
      edges: mergedEdges,
    };
  };

  const mergedGraph = mergeContainer(draft.graph, prod.graph);

  const mergedActionData: Operations = {
    ...prod.actionData,
    ...draft.actionData,
  };
  const mergedNodesMetadata: NodesMetadata = {
    ...prod.nodesMetadata,
    ...draft.nodesMetadata,
  };

  if (draftHasRealTrigger || prodHasRealTrigger) {
    delete mergedActionData[constants.NODE.TYPE.PLACEHOLDER_TRIGGER];
    delete mergedNodesMetadata[constants.NODE.TYPE.PLACEHOLDER_TRIGGER];
  }

  const mergedStaticResults =
    draft.staticResults || prod.staticResults
      ? {
          ...(prod.staticResults ?? {}),
          ...(draft.staticResults ?? {}),
        }
      : undefined;

  const summary: CompareSummary = {
    added: 0,
    modified: 0,
    removed: 0,
    unchanged: 0,
    edgeChanges: 0,
  };

  for (const nodeData of Object.values(nodesDiff)) {
    if (nodeData.status === 'added') {
      summary.added++;
    } else if (nodeData.status === 'modified') {
      summary.modified++;
    } else if (nodeData.status === 'removed') {
      summary.removed++;
    } else {
      summary.unchanged++;
    }
  }

  for (const edgeData of Object.values(edgesDiff)) {
    if (edgeData.status !== 'unchanged') {
      summary.edgeChanges++;
    }
  }

  return {
    mergedWorkflow: {
      graph: mergedGraph,
      actionData: mergedActionData,
      nodesMetadata: mergedNodesMetadata,
      ...(mergedStaticResults ? { staticResults: mergedStaticResults } : {}),
    },
    diff: {
      nodes: nodesDiff,
      edges: edgesDiff,
      summary,
    },
  };
};

const isChangedCompareStatus = (status: CompareStatus | undefined): boolean =>
  status === 'added' || status === 'modified' || status === 'removed';

/**
 * Returns changed node IDs (added, modified, removed) ordered deterministically
 * in visual top-to-bottom workflow order by topologically traversing `graph`,
 * with alphabetical fallback for any changed nodes not present in `graph`.
 */
export const getOrderedChangedNodeIds = (
  graph: WorkflowNode | null | undefined,
  compareNodes: Record<string, NodeCompareData> | undefined
): string[] => {
  if (!compareNodes) {
    return [];
  }

  const ordered: string[] = [];
  const visited = new Set<string>();

  const recordIfChanged = (rawId: string) => {
    const normalizedId = removeIdTag(rawId);
    if (visited.has(normalizedId)) {
      return;
    }
    const entry = compareNodes[rawId] ?? compareNodes[normalizedId];
    if (isChangedCompareStatus(entry?.status)) {
      visited.add(normalizedId);
      ordered.push(entry?.nodeId ?? normalizedId);
    }
  };

  const visitContainer = (container: WorkflowNode) => {
    const children = container.children ?? [];
    if (children.length === 0) {
      return;
    }

    const childById = new Map<string, WorkflowNode>();
    const childOrder = new Map<string, number>();
    children.forEach((child, idx) => {
      childById.set(child.id, child);
      childOrder.set(child.id, idx);
    });

    const inDegree = new Map<string, number>();
    const outgoing = new Map<string, string[]>();
    for (const child of children) {
      inDegree.set(child.id, 0);
      outgoing.set(child.id, []);
    }

    for (const edge of container.edges ?? []) {
      if (childById.has(edge.source) && childById.has(edge.target) && edge.source !== edge.target) {
        outgoing.get(edge.source)?.push(edge.target);
        inDegree.set(edge.target, (inDegree.get(edge.target) ?? 0) + 1);
      }
    }

    const ready: string[] = [];
    for (const child of children) {
      if ((inDegree.get(child.id) ?? 0) === 0) {
        ready.push(child.id);
      }
    }

    const sortedChildren: WorkflowNode[] = [];
    const emitted = new Set<string>();
    while (ready.length > 0) {
      ready.sort((a, b) => (childOrder.get(a) ?? 0) - (childOrder.get(b) ?? 0));
      const nextId = ready.shift();
      if (!nextId || emitted.has(nextId)) {
        continue;
      }
      emitted.add(nextId);
      const node = childById.get(nextId);
      if (node) {
        sortedChildren.push(node);
      }
      for (const target of outgoing.get(nextId) ?? []) {
        const nextDegree = (inDegree.get(target) ?? 0) - 1;
        inDegree.set(target, nextDegree);
        if (nextDegree <= 0 && !emitted.has(target)) {
          ready.push(target);
        }
      }
    }

    for (const child of children) {
      if (!emitted.has(child.id)) {
        sortedChildren.push(child);
      }
    }

    for (const child of sortedChildren) {
      if (child.id !== 'root') {
        recordIfChanged(child.id);
      }
      if (child.children && child.children.length > 0) {
        visitContainer(child);
      }
    }
  };

  if (graph) {
    visitContainer(graph);
  }

  const remaining = Object.values(compareNodes)
    .filter((entry) => isChangedCompareStatus(entry.status) && !visited.has(removeIdTag(entry.nodeId)))
    .map((entry) => entry.nodeId)
    .sort((a, b) => a.localeCompare(b));

  for (const nodeId of remaining) {
    ordered.push(nodeId);
  }

  return ordered;
};
