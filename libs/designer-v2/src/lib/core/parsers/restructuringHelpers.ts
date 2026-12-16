import constants from '../../common/constants';
import { isWorkflowOperationNode } from '../actions/bjsworkflow/serializer';
import type { RelationshipIds } from '../state/panel/panelTypes';
import { isA2AWorkflow } from '../state/workflow/helper';
import type { NodesMetadata, WorkflowState } from '../state/workflow/workflowInterfaces';
import { createWorkflowEdge, getWorkflowEdgeId } from '../utils/graph';
import type { WorkflowEdge, WorkflowNode } from './models/workflowNode';
import type { LogicAppsV2 } from '@microsoft/logic-apps-shared';
import { containsIdTag, getRecordEntry, RUN_AFTER_STATUS, WORKFLOW_EDGE_TYPES, WORKFLOW_NODE_TYPES } from '@microsoft/logic-apps-shared';

///////////////////////////////////////////////////////////
// EDGES

export const addNewEdge = (state: WorkflowState, source: string, target: string, graph: WorkflowNode, addRunAfter = true) => {
  const workflowEdge = createWorkflowEdge(source, target);
  if (!graph?.edges) {
    graph.edges = [];
  }
  graph?.edges.push(workflowEdge);

  const targetOp = getRecordEntry(state.operations, target) as any;
  if (targetOp && addRunAfter) {
    targetOp.runAfter = { ...targetOp.runAfter, [source]: [RUN_AFTER_STATUS.SUCCEEDED] };
  }
};

export const removeEdge = (state: WorkflowState, sourceId: string, targetId: string, graph: WorkflowNode) => {
  if (!state) {
    return;
  }
  graph.edges = graph.edges?.filter((edge) => !(edge.source === sourceId && edge.target === targetId));
  const targetRunAfter = (getRecordEntry(state.operations, targetId) as any)?.runAfter;
  if (targetRunAfter) {
    delete targetRunAfter?.[sourceId as any];
  }
};

const setEdgeSource = (edge: WorkflowEdge, newSource: string) => {
  edge.id = getWorkflowEdgeId(newSource, edge.target);
  edge.source = newSource;
};

const setEdgeTarget = (edge: WorkflowEdge, newTarget: string) => {
  edge.id = getWorkflowEdgeId(edge.source, newTarget);
  edge.target = newTarget;
};

///////////////////////////////////////////////////////////
// BULK FUNCTIONS

// Reassign edge source ids to new node id
//   /|\   =>   |
//             /|\
export const reassignEdgeSources = (
  state: WorkflowState,
  oldSourceId: string,
  newSourceId: string,
  graph: WorkflowNode,
  shouldHaveRunAfters = true
) => {
  if (!state) {
    return;
  }

  // Remove would-be duplicate edges
  const targetEdges = graph.edges?.filter((edge) => edge.source === oldSourceId) ?? [];
  if (targetEdges.length === 0) {
    return;
  }
  targetEdges.forEach((tEdge) => {
    if (graph.edges?.some((aEdge) => aEdge.source === newSourceId && aEdge.target === tEdge.target)) {
      removeEdge(state, oldSourceId, tEdge.target, graph);
      moveRunAfterSource(state, tEdge.target, oldSourceId, newSourceId, shouldHaveRunAfters);
    }
  });

  graph.edges = graph.edges?.map((edge) => {
    if (edge.source === oldSourceId) {
      setEdgeSource(edge, newSourceId);
      moveRunAfterSource(state, edge.target, oldSourceId, newSourceId, shouldHaveRunAfters);
    }
    return edge;
  });
};

// Reassign edge target ids to new node id
//   \|/   =>   \|/
//               |
export const reassignEdgeTargets = (state: WorkflowState, oldTargetId: string, newTargetId: string, graph: WorkflowNode) => {
  moveRunAfterTarget(state, oldTargetId, newTargetId);
  graph.edges = graph.edges?.map((edge) => {
    if (edge.target === oldTargetId) {
      setEdgeTarget(edge, newTargetId);
    }
    return edge;
  });
};

export const moveRunAfterTarget = (state: WorkflowState | undefined, oldTargetId: string, newTargetId: string) => {
  if (!state) {
    return;
  }
  const targetRunAfter = (getRecordEntry(state.operations, oldTargetId) as any)?.runAfter;
  if (targetRunAfter) {
    (getRecordEntry(state.operations, newTargetId) as LogicAppsV2.ActionDefinition).runAfter = targetRunAfter;
    (getRecordEntry(state.operations, oldTargetId) as any).runAfter = {};
  }
};

export const moveRunAfterSource = (
  state: WorkflowState | undefined,
  nodeId: string,
  oldSourceId: string,
  newSourceId: string,
  shouldHaveRunAfters: boolean
) => {
  if (!getRecordEntry(state?.operations, nodeId)) {
    return;
  }
  const targetRunAfter = (getRecordEntry(state?.operations, nodeId) as LogicAppsV2.ActionDefinition)?.runAfter ?? {};
  if (shouldHaveRunAfters && !getRecordEntry(targetRunAfter, newSourceId)) {
    targetRunAfter[newSourceId] = getRecordEntry(targetRunAfter, oldSourceId) ?? [RUN_AFTER_STATUS.SUCCEEDED];
  }

  delete targetRunAfter[oldSourceId];

  if (Object.keys(targetRunAfter).length !== 0) {
    (getRecordEntry(state?.operations, nodeId) as LogicAppsV2.ActionDefinition).runAfter = targetRunAfter;
  } else {
    delete (getRecordEntry(state?.operations, nodeId) as LogicAppsV2.ActionDefinition).runAfter;
  }
};

export const applyIsRootNode = (state: WorkflowState, graph: WorkflowNode, metadata: NodesMetadata, removedIds?: ReadonlySet<string>) => {
  if (removedIds) {
    const liveIds = getLiveSiblingIds(graph, removedIds);
    for (const node of graph.children ?? []) {
      if (removedIds.has(node.id) || !isWorkflowOperationNode(node)) {
        continue;
      }
      const nodeMetadata = getRecordEntry(metadata, node.id);
      const isTrigger = node.id === constants.NODE.TYPE.PLACEHOLDER_TRIGGER || Boolean(nodeMetadata?.isTrigger);
      const isRoot =
        graph.id === 'root'
          ? isTrigger
          : isTrigger || getDraftActionParents(state, graph, node.id, removedIds).filter((pid) => liveIds.has(pid)).length === 0;
      if (nodeMetadata) {
        nodeMetadata.isRoot = isRoot;
      }
      if (isRoot) {
        delete (getRecordEntry(state.operations, node.id) as LogicAppsV2.ActionDefinition)?.runAfter;
      }
    }
    return;
  }

  const rootNodeIds: string[] =
    graph.edges?.reduce(
      (acc, edge) => {
        return containsIdTag(edge.source) ? acc : acc?.filter((id) => id !== edge.target);
      },
      graph.children?.filter((node) => isWorkflowOperationNode(node))?.map((node) => node.id) ?? []
    ) ?? [];

  (graph.children ?? []).forEach((node) => {
    const isRoot = node.id === constants.NODE.TYPE.PLACEHOLDER_TRIGGER ? true : (rootNodeIds?.includes(node.id) ?? false);
    const nodeMetadata = getRecordEntry(metadata, node.id);
    if (nodeMetadata) {
      nodeMetadata.isRoot = isRoot;
    }
    if (isRoot) {
      delete (getRecordEntry(state.operations, node.id) as LogicAppsV2.ActionDefinition)?.runAfter;
    }
  });
};

///////////////////////////////////////////////////////////
// DRAFT TOPOLOGY HELPERS (COMPARE MODE)

/**
 * Returns live (non-tagged, non-removed) operation child IDs inside `workflowGraph`.
 */
export const getLiveSiblingIds = (workflowGraph: WorkflowNode, removedIds: ReadonlySet<string>): Set<string> => {
  const liveIds = new Set<string>();
  for (const child of workflowGraph.children ?? []) {
    if (!containsIdTag(child.id) && !removedIds.has(child.id)) {
      liveIds.add(child.id);
    }
  }
  return liveIds;
};

/**
 * Returns live sibling action IDs that `nodeId` depends on via its draft `runAfter`.
 */
export const getDraftActionParents = (
  state: WorkflowState,
  workflowGraph: WorkflowNode,
  nodeId: string,
  removedIds: ReadonlySet<string>
): string[] => {
  const liveIds = getLiveSiblingIds(workflowGraph, removedIds);
  const op = getRecordEntry(state.operations, nodeId) as LogicAppsV2.ActionDefinition | undefined;
  return Object.keys(op?.runAfter ?? {}).filter((depId) => depId !== nodeId && liveIds.has(depId));
};

/**
 * Returns live sibling action IDs whose draft `runAfter` depends on `nodeId`.
 */
export const getDraftActionChildren = (
  state: WorkflowState,
  workflowGraph: WorkflowNode,
  nodeId: string,
  removedIds: ReadonlySet<string>
): string[] => {
  const liveIds = getLiveSiblingIds(workflowGraph, removedIds);
  const children: string[] = [];
  for (const candidateId of liveIds) {
    if (candidateId === nodeId) {
      continue;
    }
    const candidateOp = getRecordEntry(state.operations, candidateId) as LogicAppsV2.ActionDefinition | undefined;
    if (candidateOp?.runAfter && Object.prototype.hasOwnProperty.call(candidateOp.runAfter, nodeId)) {
      children.push(candidateId);
    }
  }
  return children;
};

/**
 * Returns the live root-level actions in `workflowGraph` that run directly after `triggerId`
 * according to draft `runAfter` state (including explicit trigger `runAfter` in A2A workflows).
 */
export const getDraftRootChildrenOfTrigger = (
  state: WorkflowState,
  workflowGraph: WorkflowNode,
  triggerId: string,
  removedIds: ReadonlySet<string>
): string[] => {
  const liveIds = getLiveSiblingIds(workflowGraph, removedIds);
  const rootChildren: string[] = [];
  for (const candidateId of liveIds) {
    if (candidateId === triggerId || getRecordEntry(state.nodesMetadata, candidateId)?.isTrigger) {
      continue;
    }
    const candidateOp = getRecordEntry(state.operations, candidateId) as LogicAppsV2.ActionDefinition | undefined;
    const liveParents = Object.keys(candidateOp?.runAfter ?? {}).filter((depId) => depId !== candidateId && liveIds.has(depId));
    if (liveParents.length === 0 || liveParents.includes(triggerId)) {
      rootChildren.push(candidateId);
    }
  }
  return rootChildren;
};

/**
 * Returns the structural parent ID for a root action in `workflowGraph` (the live trigger
 * for `'root'`, or the scope/subgraph header node for nested containers).
 */
export const getStructuralParentId = (
  state: WorkflowState,
  workflowGraph: WorkflowNode,
  nodeId: string,
  removedIds: ReadonlySet<string>
): string => {
  if (workflowGraph.id === 'root') {
    for (const child of workflowGraph.children ?? []) {
      if (child.id !== nodeId && !removedIds.has(child.id) && getRecordEntry(state.nodesMetadata, child.id)?.isTrigger) {
        return child.id;
      }
    }
    return '';
  }
  const headerNode = (workflowGraph.children ?? []).find(
    (child) => child.type === WORKFLOW_NODE_TYPES.SCOPE_CARD_NODE || child.type === WORKFLOW_NODE_TYPES.SUBGRAPH_CARD_NODE
  );
  return headerNode?.id ?? '';
};

const ensureWorkflowEdge = (
  workflowGraph: WorkflowNode,
  source: string,
  target: string,
  edgeType?: (typeof WORKFLOW_EDGE_TYPES)[keyof typeof WORKFLOW_EDGE_TYPES]
) => {
  if (!source || !target || source === target) {
    return;
  }
  if (!workflowGraph.edges) {
    workflowGraph.edges = [];
  }
  if (!workflowGraph.edges.some((edge) => edge.source === source && edge.target === target)) {
    workflowGraph.edges.push(createWorkflowEdge(source, target, edgeType));
  }
};

/**
 * Rewires draft `runAfter` dependencies and display edges around a live non-trigger node being
 * removed from `workflowGraph` in Compare mode. Uses draft `state.operations[id].runAfter` across
 * live siblings instead of `workflowGraph.edges` so removed baseline edges cannot create cycles
 * and hidden bypass edges are still rewired accurately.
 */
export const rewireDeletedNodeByDraftDependencies = (
  state: WorkflowState,
  workflowGraph: WorkflowNode,
  nodesMetadata: NodesMetadata,
  nodeId: string,
  removedIds: ReadonlySet<string>
): void => {
  const draftActionParents = getDraftActionParents(state, workflowGraph, nodeId, removedIds);
  const draftChildren = getDraftActionChildren(state, workflowGraph, nodeId, removedIds);
  const multipleParents = draftActionParents.length > 1;
  const isRoot = getRecordEntry(nodesMetadata, nodeId)?.isRoot || draftActionParents.length === 0;
  const remainingRemovedIds = new Set(removedIds);
  remainingRemovedIds.add(nodeId);

  if (multipleParents) {
    const primaryChildId = draftChildren[0];
    if (primaryChildId) {
      const nodeRunAfter = (getRecordEntry(state.operations, nodeId) as LogicAppsV2.ActionDefinition)?.runAfter ?? {};
      const childOp = getRecordEntry(state.operations, primaryChildId) as LogicAppsV2.ActionDefinition | undefined;
      if (childOp) {
        const nextRunAfter: LogicAppsV2.RunAfter = { ...(childOp.runAfter ?? {}) };
        delete nextRunAfter[nodeId];
        for (const parentId of draftActionParents) {
          if (parentId !== primaryChildId && !nextRunAfter[parentId]) {
            nextRunAfter[parentId] = nodeRunAfter[parentId] ?? [RUN_AFTER_STATUS.SUCCEEDED];
          }
          ensureWorkflowEdge(workflowGraph, parentId, primaryChildId);
        }
        if (Object.keys(nextRunAfter).length > 0) {
          childOp.runAfter = nextRunAfter;
        } else {
          delete childOp.runAfter;
        }
      }
    }
    // Remove any remaining dangling references to `nodeId` from other live children.
    for (let i = 1; i < draftChildren.length; i++) {
      moveRunAfterSource(state, draftChildren[i], nodeId, '', false);
    }
  } else {
    const parentId = draftActionParents[0] ?? getStructuralParentId(state, workflowGraph, nodeId, removedIds);
    const parentMetadata = getRecordEntry(nodesMetadata, parentId);
    const isAfterTrigger = parentMetadata?.isTrigger;
    const allowRunAfterTrigger = isA2AWorkflow(state);
    const shouldAddRunAfters = Boolean(parentId) && !containsIdTag(parentId) && (allowRunAfterTrigger || (!isRoot && !isAfterTrigger));
    const edgeType = containsIdTag(parentId) ? WORKFLOW_EDGE_TYPES.HEADING_EDGE : undefined;

    for (const childId of draftChildren) {
      const canWireParent = Boolean(parentId) && parentId !== childId;
      moveRunAfterSource(state, childId, nodeId, canWireParent ? parentId : '', shouldAddRunAfters && canWireParent);
      const hasRemainingLiveParents = getDraftActionParents(state, workflowGraph, childId, remainingRemovedIds).length > 0;
      if (canWireParent && (shouldAddRunAfters || !hasRemainingLiveParents)) {
        ensureWorkflowEdge(workflowGraph, parentId, childId, edgeType);
      }
    }
  }

  // Recompute `isRoot` for each rewired successor from its actual remaining live draft predecessors
  // (and never mark top-level non-trigger actions as `isRoot`), matching `applyIsRootNode`.
  for (const childId of draftChildren) {
    const childMetadata = getRecordEntry(nodesMetadata, childId);
    if (!childMetadata) {
      continue;
    }
    const childIsTrigger = childId === constants.NODE.TYPE.PLACEHOLDER_TRIGGER || Boolean(childMetadata.isTrigger);
    childMetadata.isRoot =
      workflowGraph.id === 'root'
        ? childIsTrigger
        : childIsTrigger || getDraftActionParents(state, workflowGraph, childId, remainingRemovedIds).length === 0;
  }

  workflowGraph.edges = (workflowGraph.edges ?? []).filter((edge) => edge.source !== nodeId && edge.target !== nodeId);
};

/**
 * Inserts a live non-trigger node into `workflowGraph` in Compare mode using live draft `runAfter`
 * dependencies rather than `workflowGraph.edges` (which may contain baseline-only removed edges or
 * omit bypass edges through removed ghosts).
 */
export const insertNodeByDraftDependencies = (
  state: WorkflowState,
  workflowGraph: WorkflowNode,
  nodesMetadata: NodesMetadata,
  newNodeId: string,
  relationshipIds: Pick<RelationshipIds, 'parentId' | 'childId'>,
  shouldAddRunAfters: boolean,
  removedIds: ReadonlySet<string>,
  isParallelBranch?: boolean
): void => {
  const { parentId, childId } = relationshipIds;
  const newNodeOp = getRecordEntry(state.operations, newNodeId) as LogicAppsV2.ActionDefinition | undefined;

  if (isParallelBranch && parentId) {
    const edgeType = containsIdTag(parentId) ? WORKFLOW_EDGE_TYPES.HEADING_EDGE : undefined;
    ensureWorkflowEdge(workflowGraph, parentId, newNodeId, edgeType);
    if (newNodeOp && shouldAddRunAfters && !containsIdTag(parentId)) {
      newNodeOp.runAfter = { ...(newNodeOp.runAfter ?? {}), [parentId]: [RUN_AFTER_STATUS.SUCCEEDED] };
    }
    return;
  }

  // 1 parent, 1 child
  if (parentId && childId) {
    const childOp = getRecordEntry(state.operations, childId) as LogicAppsV2.ActionDefinition | undefined;
    const preservedParentRunAfter = childOp?.runAfter ? getRecordEntry(childOp.runAfter, parentId) : undefined;
    const parentEdgeType = containsIdTag(parentId) ? WORKFLOW_EDGE_TYPES.HEADING_EDGE : undefined;

    ensureWorkflowEdge(workflowGraph, parentId, newNodeId, parentEdgeType);
    if (newNodeOp && shouldAddRunAfters && !containsIdTag(parentId)) {
      newNodeOp.runAfter = {
        ...(newNodeOp.runAfter ?? {}),
        [parentId]: preservedParentRunAfter ? [...preservedParentRunAfter] : [RUN_AFTER_STATUS.SUCCEEDED],
      };
    }

    workflowGraph.edges = (workflowGraph.edges ?? []).filter((edge) => !(edge.source === parentId && edge.target === childId));
    if (childOp?.runAfter) {
      delete childOp.runAfter[parentId];
    }
    ensureWorkflowEdge(workflowGraph, newNodeId, childId);
    if (childOp) {
      childOp.runAfter = { ...(childOp.runAfter ?? {}), [newNodeId]: [RUN_AFTER_STATUS.SUCCEEDED] };
    }
    return;
  }

  // X parents, 1 child
  if (childId) {
    const draftParents = getDraftActionParents(state, workflowGraph, childId, removedIds).filter((pid) => pid !== newNodeId);
    const childOp = getRecordEntry(state.operations, childId) as LogicAppsV2.ActionDefinition | undefined;
    const childRunAfter = childOp?.runAfter ?? {};

    if (draftParents.length > 0) {
      const nextNewNodeRunAfter: LogicAppsV2.RunAfter = { ...(newNodeOp?.runAfter ?? {}) };
      for (const pid of draftParents) {
        if (newNodeOp && shouldAddRunAfters) {
          nextNewNodeRunAfter[pid] = childRunAfter[pid] ? [...childRunAfter[pid]] : [RUN_AFTER_STATUS.SUCCEEDED];
        }
        workflowGraph.edges = (workflowGraph.edges ?? []).filter((edge) => !(edge.source === pid && edge.target === childId));
        ensureWorkflowEdge(workflowGraph, pid, newNodeId);
      }
      if (newNodeOp && shouldAddRunAfters) {
        newNodeOp.runAfter = nextNewNodeRunAfter;
      }
    } else {
      const structuralParentId = getStructuralParentId(state, workflowGraph, newNodeId, removedIds);
      if (structuralParentId) {
        const edgeType = containsIdTag(structuralParentId) ? WORKFLOW_EDGE_TYPES.HEADING_EDGE : undefined;
        workflowGraph.edges = (workflowGraph.edges ?? []).filter(
          (edge) => !(edge.source === structuralParentId && edge.target === childId)
        );
        ensureWorkflowEdge(workflowGraph, structuralParentId, newNodeId, edgeType);
      }
    }

    if (childOp) {
      childOp.runAfter = { [newNodeId]: [RUN_AFTER_STATUS.SUCCEEDED] };
    }
    ensureWorkflowEdge(workflowGraph, newNodeId, childId);
    return;
  }

  // 1 parent, X children
  if (parentId) {
    const parentMetadata = getRecordEntry(nodesMetadata, parentId);
    const isParentTrigger = Boolean(parentMetadata?.isTrigger) || parentId === constants.NODE.TYPE.PLACEHOLDER_TRIGGER;
    const isParentHeader = containsIdTag(parentId);

    let draftChildren: string[];
    if (isParentTrigger) {
      draftChildren = getDraftRootChildrenOfTrigger(state, workflowGraph, parentId, removedIds).filter((cid) => cid !== newNodeId);
    } else if (isParentHeader) {
      const liveIds = getLiveSiblingIds(workflowGraph, removedIds);
      draftChildren = Array.from(liveIds).filter(
        (cid) =>
          cid !== newNodeId &&
          !getRecordEntry(nodesMetadata, cid)?.isTrigger &&
          getDraftActionParents(state, workflowGraph, cid, removedIds).filter((pid) => pid !== newNodeId).length === 0
      );
    } else {
      draftChildren = getDraftActionChildren(state, workflowGraph, parentId, removedIds).filter((cid) => cid !== newNodeId);
    }

    for (const draftChildId of draftChildren) {
      workflowGraph.edges = (workflowGraph.edges ?? []).filter((edge) => !(edge.source === parentId && edge.target === draftChildId));
      moveRunAfterSource(state, draftChildId, parentId, newNodeId, true);
      ensureWorkflowEdge(workflowGraph, newNodeId, draftChildId);
    }

    const parentEdgeType = isParentHeader ? WORKFLOW_EDGE_TYPES.HEADING_EDGE : undefined;
    ensureWorkflowEdge(workflowGraph, parentId, newNodeId, parentEdgeType);
    if (newNodeOp && shouldAddRunAfters && !isParentHeader) {
      newNodeOp.runAfter = { ...(newNodeOp.runAfter ?? {}), [parentId]: [RUN_AFTER_STATUS.SUCCEEDED] };
    }
  }
};
