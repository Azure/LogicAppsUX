import constants from '../../../common/constants';
import type { DeserializedWorkflow } from '../../parsers/BJSWorkflow/BJSDeserializer';
import type { WorkflowEdge, WorkflowNode } from '../../parsers/models/workflowNode';
import type { CustomCodeState } from '../../state/customcode/customcodeInterfaces';
import type { NodesMetadata, Operations } from '../../state/workflow/workflowInterfaces';
import { getCustomCodeFilesWithData, getOperationScriptFileName } from '../customCodeFiles';
import {
  type LogicAppsV2,
  SUBGRAPH_TYPES,
  WORKFLOW_EDGE_TYPES,
  WORKFLOW_NODE_TYPES,
  containsIdTag,
  getRecordEntry,
  removeIdTag,
} from '@microsoft/logic-apps-shared';
import isEqual from 'lodash.isequal';
import type { CompareDiffResult, CompareStatus, CompareSummary, EdgeCompareData, NodeCompareData } from './types';
import { getEdgeCompareKey } from './types';
import { SCOPE_CHILD_KEY_SET } from './compareFilters';

const STRUCTURAL_SUBGRAPH_TYPES = new Set<string>([
  SUBGRAPH_TYPES.CONDITIONAL_TRUE,
  SUBGRAPH_TYPES.CONDITIONAL_FALSE,
  SUBGRAPH_TYPES.SWITCH_DEFAULT,
  SUBGRAPH_TYPES.SWITCH_ADD_CASE,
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
    if (SCOPE_CHILD_KEY_SET.has(key) || value === undefined) {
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
  if (meta?.subgraphType === SUBGRAPH_TYPES.SWITCH_CASE || meta?.subgraphType === SUBGRAPH_TYPES.AGENT_CONDITION) {
    return getSubgraphDefinition(nodeId, metadata, actionData);
  }
  const op = actionData[nodeId] as Record<string, any> | undefined;
  return stripScopeChildren(op);
};

const areComparableOperationsEqual = (before: Record<string, unknown> | undefined, after: Record<string, unknown> | undefined): boolean => {
  // Live serialization can materialize optional object properties as undefined, but workflow JSON omits them.
  // Compare their wire values without changing the before/after data used by Compare panels.
  return (
    isEqual(before, after) ||
    (before !== undefined && after !== undefined && isEqual(JSON.parse(JSON.stringify(before)), JSON.parse(JSON.stringify(after))))
  );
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

const cloneWorkflowNode = (node: WorkflowNode): WorkflowNode => ({
  ...node,
  ...(node.children ? { children: node.children.map(cloneWorkflowNode) } : {}),
  ...(node.edges ? { edges: node.edges.map((edge) => ({ ...edge })) } : {}),
});

export interface MergedCompareWorkflowResult {
  mergedWorkflow: DeserializedWorkflow;
  diff: CompareDiffResult;
}

export interface CompareOverlayProjectionInput {
  graph: WorkflowNode;
  nodesMetadata: NodesMetadata;
}

export interface CompareOverlayProjectionOptions {
  preserveDraftPlaceholderTrigger?: boolean;
}

export interface CompareOverlayProjectionResult {
  graph: WorkflowNode;
  nodesMetadata: NodesMetadata;
}

interface CompareGraphMergeCoreOptions extends CompareOverlayProjectionOptions {
  draftActionData?: Operations;
  prodActionData?: Operations;
  computeDiff: boolean;
}

interface CompareGraphMergeCoreResult {
  graph: WorkflowNode;
  nodesMetadata: NodesMetadata;
  draftHasRealTrigger: boolean;
  prodHasRealTrigger: boolean;
  nodesDiff: Record<string, NodeCompareData>;
  edgesDiff: Record<string, EdgeCompareData>;
}

const mergeCompareGraphCore = (
  draft: CompareOverlayProjectionInput,
  prod: CompareOverlayProjectionInput,
  options: CompareGraphMergeCoreOptions
): CompareGraphMergeCoreResult => {
  const { preserveDraftPlaceholderTrigger = false, draftActionData, prodActionData, computeDiff } = options;
  const nodesDiff: Record<string, NodeCompareData> = {};
  const edgesDiff: Record<string, EdgeCompareData> = {};
  const structuralStatus: Record<string, 'added' | 'removed'> = {};

  const draftAllNodes = new Map<string, WorkflowNode>();
  collectContainerChildNodes(draft.graph, draftAllNodes);
  const prodAllNodes = new Map<string, WorkflowNode>();
  collectContainerChildNodes(prod.graph, prodAllNodes);

  const draftHasRealTrigger = Object.entries(draft.nodesMetadata).some(([id, meta]) => meta?.isTrigger && !isPlaceholderTriggerId(id));
  const prodHasRealTrigger = Object.entries(prod.nodesMetadata).some(([id, meta]) => meta?.isTrigger && !isPlaceholderTriggerId(id));
  const draftHasPlaceholderTrigger = draftAllNodes.has(constants.NODE.TYPE.PLACEHOLDER_TRIGGER);

  const shouldSkipPlaceholder = (node: WorkflowNode, isDraft: boolean): boolean => {
    if (!isPlaceholderTriggerId(node.id)) {
      return false;
    }
    if (isDraft) {
      return preserveDraftPlaceholderTrigger ? false : prodHasRealTrigger;
    }
    return draftHasRealTrigger || (preserveDraftPlaceholderTrigger && draftHasPlaceholderTrigger);
  };

  const recordMovedNodeDiff = (draftNode: WorkflowNode): void => {
    if (!computeDiff || !isTrackableNode(draftNode, draft.nodesMetadata)) {
      return;
    }
    const before = getComparableOperation(draftNode.id, prod.nodesMetadata, prodActionData ?? {});
    const after = getComparableOperation(draftNode.id, draft.nodesMetadata, draftActionData ?? {});
    const movedFromParent = prod.nodesMetadata[draftNode.id]?.graphId;
    const movedToParent = draft.nodesMetadata[draftNode.id]?.graphId;
    const meta = draft.nodesMetadata[draftNode.id];
    nodesDiff[draftNode.id] = {
      nodeId: draftNode.id,
      status: 'modified',
      before,
      after,
      isTrigger: Boolean(meta?.isTrigger),
      isSubgraph: Boolean(meta?.subgraphType),
      movedFromParent,
      movedToParent,
    };
  };

  const processAddedSubtree = (draftNode: WorkflowNode): WorkflowNode => {
    if (isTrackableNode(draftNode, draft.nodesMetadata)) {
      structuralStatus[draftNode.id] = 'added';
      if (computeDiff) {
        const op = getComparableOperation(draftNode.id, draft.nodesMetadata, draftActionData ?? {});
        const meta = draft.nodesMetadata[draftNode.id];
        nodesDiff[draftNode.id] = {
          nodeId: draftNode.id,
          status: 'added',
          after: op,
          isTrigger: Boolean(meta?.isTrigger),
          isSubgraph: Boolean(meta?.subgraphType),
        };
      }
    }

    const processedChildren = draftNode.children
      ? draftNode.children
          .filter((child) => !shouldSkipPlaceholder(child, true))
          .map((child) => {
            if (!isStructuralNodeType(child.type) && prodAllNodes.has(child.id)) {
              const movedProdNode = prodAllNodes.get(child.id)!;
              const mergedMoved =
                child.children || movedProdNode.children ? mergeContainer(child, movedProdNode) : cloneWorkflowNode(child);
              recordMovedNodeDiff(child);
              return mergedMoved;
            }
            return processAddedSubtree(child);
          })
      : undefined;

    const childIdSet = processedChildren ? new Set(processedChildren.map((c) => c.id)) : undefined;
    const processedEdges = draftNode.edges
      ? draftNode.edges
          .filter((edge) => !childIdSet || (childIdSet.has(edge.source) && childIdSet.has(edge.target)))
          .map((edge) => ({ ...edge }))
      : undefined;

    if (computeDiff) {
      for (const edge of processedEdges ?? []) {
        if (edge.type === WORKFLOW_EDGE_TYPES.HIDDEN_EDGE) {
          continue;
        }
        const rawSource = removeIdTag(edge.source);
        const rawTarget = removeIdTag(edge.target);
        const targetAction = draftActionData?.[rawTarget] as Record<string, any> | undefined;
        const runAfter = targetAction?.runAfter?.[rawSource];
        edgesDiff[getEdgeCompareKey(edge.source, edge.target)] = {
          source: edge.source,
          target: edge.target,
          status: 'unchanged',
          afterRunAfter: runAfter,
        };
      }
    }

    return {
      ...draftNode,
      ...(processedChildren ? { children: processedChildren } : {}),
      ...(processedEdges ? { edges: processedEdges } : {}),
    };
  };

  const processRemovedSubtree = (prodNode: WorkflowNode): WorkflowNode => {
    if (isTrackableNode(prodNode, prod.nodesMetadata)) {
      structuralStatus[prodNode.id] = 'removed';
      if (computeDiff) {
        const op = getComparableOperation(prodNode.id, prod.nodesMetadata, prodActionData ?? {});
        const meta = prod.nodesMetadata[prodNode.id];
        nodesDiff[prodNode.id] = {
          nodeId: prodNode.id,
          status: 'removed',
          before: op,
          isTrigger: Boolean(meta?.isTrigger),
          isSubgraph: Boolean(meta?.subgraphType),
        };
      }
    }

    // Prune non-structural descendants that still exist in draft (moved out of this removed container)
    // so they are never duplicated in mergedGraph or overwritten back to 'removed'.
    const processedChildren = prodNode.children
      ? prodNode.children
          .filter((child) => !shouldSkipPlaceholder(child, false))
          .filter((child) => isStructuralNodeType(child.type) || !draftAllNodes.has(child.id))
          .map((child) => processRemovedSubtree(child))
      : undefined;

    const childIdSet = processedChildren ? new Set(processedChildren.map((c) => c.id)) : undefined;
    const processedEdges = prodNode.edges
      ? prodNode.edges
          .filter((edge) => !childIdSet || (childIdSet.has(edge.source) && childIdSet.has(edge.target)))
          .map((edge) => ({ ...edge }))
      : undefined;

    if (computeDiff) {
      for (const edge of processedEdges ?? []) {
        if (edge.type === WORKFLOW_EDGE_TYPES.HIDDEN_EDGE) {
          continue;
        }
        const rawSource = removeIdTag(edge.source);
        const rawTarget = removeIdTag(edge.target);
        const targetAction = prodActionData?.[rawTarget] as Record<string, any> | undefined;
        const runAfter = targetAction?.runAfter?.[rawSource];
        edgesDiff[getEdgeCompareKey(edge.source, edge.target)] = {
          source: edge.source,
          target: edge.target,
          status: 'unchanged',
          beforeRunAfter: runAfter,
        };
      }
    }

    return {
      ...prodNode,
      ...(processedChildren ? { children: processedChildren } : {}),
      ...(processedEdges ? { edges: processedEdges } : {}),
    };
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

        if (computeDiff && isTrackableNode(draftChild, draft.nodesMetadata)) {
          const before = getComparableOperation(draftChild.id, prod.nodesMetadata, prodActionData ?? {});
          const after = getComparableOperation(draftChild.id, draft.nodesMetadata, draftActionData ?? {});
          const status: CompareStatus = areComparableOperationsEqual(before, after) ? 'unchanged' : 'modified';
          const meta = draft.nodesMetadata[draftChild.id];
          nodesDiff[draftChild.id] = {
            nodeId: draftChild.id,
            status,
            before,
            after,
            isTrigger: Boolean(meta?.isTrigger),
            isSubgraph: Boolean(meta?.subgraphType),
          };
        }
      } else if (prodAllNodes.has(draftChild.id) && !isStructuralNodeType(draftChild.type)) {
        const movedProdNode = prodAllNodes.get(draftChild.id)!;
        const mergedMoved =
          draftChild.children || movedProdNode.children ? mergeContainer(draftChild, movedProdNode) : cloneWorkflowNode(draftChild);
        mergedChildren.push(mergedMoved);
        recordMovedNodeDiff(draftChild);
      } else {
        mergedChildren.push(processAddedSubtree(draftChild));
      }
    }

    for (const prodChild of prodChildren) {
      if (draftChildIds.has(prodChild.id)) {
        continue;
      }
      if (draftAllNodes.has(prodChild.id) && !isStructuralNodeType(prodChild.type)) {
        continue;
      }
      mergedChildren.push(processRemovedSubtree(prodChild));
    }

    const mergedChildIdSet = new Set(mergedChildren.map((c) => c.id));
    const draftEdges = (draftContainer.edges ?? []).filter((e) => mergedChildIdSet.has(e.source) && mergedChildIdSet.has(e.target));
    const prodEdges = (prodContainer.edges ?? []).filter((e) => mergedChildIdSet.has(e.source) && mergedChildIdSet.has(e.target));

    const getStructuralStatus = (id: string): 'added' | 'removed' | undefined => structuralStatus[id] ?? structuralStatus[removeIdTag(id)];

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
        if (getStructuralStatus(next) === intermediateStatus && !visited.has(next)) {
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
          if (getStructuralStatus(next) === intermediateStatus && !visited.has(next)) {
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

      if (!computeDiff || draftEdge.type === WORKFLOW_EDGE_TYPES.HIDDEN_EDGE) {
        continue;
      }

      const rawSource = removeIdTag(draftEdge.source);
      const rawTarget = removeIdTag(draftEdge.target);
      const afterRunAfter = (draftActionData?.[rawTarget] as Record<string, any> | undefined)?.runAfter?.[rawSource];

      if (existsInProd) {
        const beforeRunAfter = (prodActionData?.[rawTarget] as Record<string, any> | undefined)?.runAfter?.[rawSource];
        const runAfterChanged = !isEqual(normalizeRunAfterStatuses(beforeRunAfter), normalizeRunAfterStatuses(afterRunAfter));
        edgesDiff[key] = {
          source: draftEdge.source,
          target: draftEdge.target,
          status: runAfterChanged ? 'modified' : 'unchanged',
          beforeRunAfter,
          afterRunAfter,
        };
      } else {
        const touchesAddedNode = getStructuralStatus(draftEdge.source) === 'added' || getStructuralStatus(draftEdge.target) === 'added';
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

      if (!computeDiff || prodEdge.type === WORKFLOW_EDGE_TYPES.HIDDEN_EDGE) {
        continue;
      }

      const rawSource = removeIdTag(prodEdge.source);
      const rawTarget = removeIdTag(prodEdge.target);
      const beforeRunAfter = (prodActionData?.[rawTarget] as Record<string, any> | undefined)?.runAfter?.[rawSource];
      const touchesRemovedNode = getStructuralStatus(prodEdge.source) === 'removed' || getStructuralStatus(prodEdge.target) === 'removed';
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

  const mergedNodesMetadata: NodesMetadata = {
    ...prod.nodesMetadata,
    ...draft.nodesMetadata,
  };

  if (draftHasRealTrigger || (prodHasRealTrigger && !preserveDraftPlaceholderTrigger)) {
    delete mergedNodesMetadata[constants.NODE.TYPE.PLACEHOLDER_TRIGGER];
  }

  return {
    graph: mergedGraph,
    nodesMetadata: mergedNodesMetadata,
    draftHasRealTrigger,
    prodHasRealTrigger,
    nodesDiff,
    edgesDiff,
  };
};

/**
 * Lightweight structural projection for Compare overlay rendering: merges Draft and Baseline
 * graph topology and nodesMetadata without reading actionData or running deep diff comparisons.
 */
export const projectCompareOverlayGraph = (
  draft: CompareOverlayProjectionInput,
  prod: CompareOverlayProjectionInput,
  options?: CompareOverlayProjectionOptions
): CompareOverlayProjectionResult => {
  const { graph, nodesMetadata } = mergeCompareGraphCore(draft, prod, {
    ...options,
    computeDiff: false,
  });
  return { graph, nodesMetadata };
};

/**
 * Merges a deserialized draft workflow and a deserialized production workflow into a single
 * combined graph suitable for rendering in designer-v2, along with full node & edge diff metadata.
 */
export const mergeDeserializedWorkflows = (
  draft: DeserializedWorkflow,
  prod: DeserializedWorkflow,
  options?: CompareOverlayProjectionOptions & { customCode?: CustomCodeState }
): MergedCompareWorkflowResult => {
  const {
    graph: mergedGraph,
    nodesMetadata: mergedNodesMetadata,
    draftHasRealTrigger,
    prodHasRealTrigger,
    nodesDiff,
    edgesDiff,
  } = mergeCompareGraphCore(
    { graph: draft.graph, nodesMetadata: draft.nodesMetadata },
    { graph: prod.graph, nodesMetadata: prod.nodesMetadata },
    {
      ...options,
      draftActionData: draft.actionData,
      prodActionData: prod.actionData,
      computeDiff: true,
    }
  );

  const mergedActionData: Operations = {
    ...prod.actionData,
    ...draft.actionData,
  };

  if (draftHasRealTrigger || (prodHasRealTrigger && !options?.preserveDraftPlaceholderTrigger)) {
    delete mergedActionData[constants.NODE.TYPE.PLACEHOLDER_TRIGGER];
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

  const customCode = options?.customCode;
  const draftFiles = customCode ? getCustomCodeFilesWithData(customCode) : undefined;
  for (const nodeData of Object.values(nodesDiff)) {
    if (nodeData.status === 'unchanged' && customCode && draftFiles) {
      const fileName = getOperationScriptFileName(nodeData.before);
      if (fileName && fileName === getOperationScriptFileName(nodeData.after)) {
        const savedBytes = getRecordEntry(customCode.loadedFileData, fileName);
        const draftFile = getRecordEntry(draftFiles, fileName);
        if (typeof savedBytes === 'string' && draftFile && !draftFile.isDeleted && draftFile.fileData !== savedBytes) {
          nodeData.status = 'modified';
        }
      }
    }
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

export interface FoundOperationInDefinition {
  operation: Record<string, any>;
  isTrigger: boolean;
  parentActions?: Record<string, any>;
}

/**
 * Recursively locates an operation (trigger or action, including inside scopes,
 * Switch cases, If else branches, and Agent tools) within a workflow definition.
 */
export const findOperationInDefinition = (
  definition: LogicAppsV2.WorkflowDefinition | undefined,
  nodeId: string
): FoundOperationInDefinition | undefined => {
  if (!definition) {
    return undefined;
  }

  const cleanId = removeIdTag(nodeId);

  const triggers = (definition.triggers ?? {}) as Record<string, any>;
  if (Object.prototype.hasOwnProperty.call(triggers, cleanId)) {
    return { operation: triggers[cleanId], isTrigger: true };
  }

  const searchActions = (actions: Record<string, any> | undefined): FoundOperationInDefinition | undefined => {
    if (!actions || typeof actions !== 'object') {
      return undefined;
    }

    if (Object.prototype.hasOwnProperty.call(actions, cleanId)) {
      return { operation: actions[cleanId], isTrigger: false, parentActions: actions };
    }

    for (const action of Object.values(actions)) {
      if (!action || typeof action !== 'object') {
        continue;
      }

      if (action.actions) {
        const found = searchActions(action.actions);
        if (found) {
          return found;
        }
      }

      if (action.else?.actions) {
        const found = searchActions(action.else.actions);
        if (found) {
          return found;
        }
      }

      if (action.cases && typeof action.cases === 'object') {
        for (const caseDef of Object.values(action.cases as Record<string, any>)) {
          if (caseDef?.actions) {
            const found = searchActions(caseDef.actions);
            if (found) {
              return found;
            }
          }
        }
      }

      if (action.default?.actions) {
        const found = searchActions(action.default.actions);
        if (found) {
          return found;
        }
      }

      if (action.tools && typeof action.tools === 'object') {
        if (Object.prototype.hasOwnProperty.call(action.tools, cleanId) && !action.tools[cleanId]?.actions) {
          return { operation: action.tools[cleanId], isTrigger: false };
        }
        for (const toolDef of Object.values(action.tools as Record<string, any>)) {
          if (toolDef?.actions) {
            const found = searchActions(toolDef.actions);
            if (found) {
              return found;
            }
          }
        }
      }
    }

    return undefined;
  };

  return searchActions(definition.actions as Record<string, any> | undefined);
};
