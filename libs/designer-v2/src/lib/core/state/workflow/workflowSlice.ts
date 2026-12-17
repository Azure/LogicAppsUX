import constants from '../../../common/constants';
import { initializeGraphState } from '../../parsers/ParseReduxAction';
import type { AddNodePayload } from '../../parsers/addNodeToWorkflow';
import {
  addSwitchCaseToWorkflow,
  addNodeToWorkflow,
  addAgentToolToWorkflow,
  addMcpServerToWorkflow,
} from '../../parsers/addNodeToWorkflow';
import type { DeleteNodePayload } from '../../parsers/deleteNodeFromWorkflow';
import { deleteWorkflowNode, deleteNodeFromWorkflow, deleteMcpServerNodeFromWorkflow } from '../../parsers/deleteNodeFromWorkflow';
import type { WorkflowEdge, WorkflowNode } from '../../parsers/models/workflowNode';
import { isWorkflowNode } from '../../parsers/models/workflowNode';
import type { MoveNodePayload } from '../../parsers/moveNodeInWorkflow';
import { moveNodeInWorkflow } from '../../parsers/moveNodeInWorkflow';
import { pasteScopeInWorkflow } from '../../parsers/pasteScopeInWorkflow';
import type { PasteScopeNodePayload } from '../../parsers/pasteScopeInWorkflow';
import {
  addNewEdge,
  removeEdge,
  reassignEdgeSources,
  reassignEdgeTargets,
  applyIsRootNode,
  getDraftActionParents,
  getDraftRootChildrenOfTrigger,
  rewireDeletedNodeByDraftDependencies,
} from '../../parsers/restructuringHelpers';
import {
  createWorkflowEdge,
  createWorkflowNode,
  getImmediateSourceNodeIds,
  getWorkflowEdgeId,
  transformOperationTitle,
} from '../../utils/graph';
import { resetWorkflowState, setStateAfterUndoRedo } from '../global';
import type { AddSettingsPayload, NodeOperation } from '../operation/operationMetadataSlice';
import {
  updateNodeParameters,
  updateNodeSettings,
  updateParameterConditionalVisibility,
  updateStaticResults,
} from '../operation/operationMetadataSlice';
import type { RelationshipIds } from '../panel/panelTypes';
import type {
  AgentToolInvocation,
  ErrorMessage,
  LoopRepetition,
  SpecTypes,
  WorkflowState,
  WorkflowKind,
  NodeMetadata,
} from './workflowInterfaces';
import type { BoundParameters } from '@microsoft/logic-apps-shared';
import { getParentsUncollapseFromGraphState, getSelectedAgentRepetitionIdentity, getWorkflowNodeFromGraphState } from './workflowSelectors';
import {
  LogEntryLevel,
  LoggerService,
  clone,
  equals,
  getRecordEntry,
  isBuiltInAgentTool,
  RUN_AFTER_STATUS,
  WORKFLOW_NODE_TYPES,
  containsIdTag,
  containsCaseTag,
  SUBGRAPH_TYPES,
  WORKFLOW_EDGE_TYPES,
} from '@microsoft/logic-apps-shared';
import type { MessageLevel } from '@microsoft/designer-ui';
import { getDurationStringPanelMode } from '@microsoft/designer-ui';
import type * as LogicAppsV2 from '@microsoft/logic-apps-shared/src/utils/src/lib/models/logicAppsV2';
import { createSlice, isAnyOf } from '@reduxjs/toolkit';
import type { PayloadAction } from '@reduxjs/toolkit';
import type { NodeChange, NodeDimensionChange } from '@xyflow/system';
import type { UndoRedoPartialRootState } from '../undoRedo/undoRedoTypes';
import { initializeInputsOutputsBinding, fetchBuiltInToolRunData } from '../../actions/bjsworkflow/monitoring';
import { updateAgenticSubgraph, type UpdateAgenticGraphPayload } from '../../parsers/updateAgenticGraph';
import { isA2AWorkflow, shouldClearNodeRunData } from './helper';
import { UnsupportedExceptionCode } from '../../../common/exceptions/unsupported';
import { getLoopRepetition, getLoopsCount, isSameLoopRepetition } from '../../utils/loopRepetitions';
import isEqual from 'lodash.isequal';

const isLoopNode = (state: WorkflowState, nodeId: string): boolean => {
  const type = getRecordEntry(state.operations, nodeId)?.type?.toLowerCase();
  return type === constants.NODE.TYPE.FOREACH || type === constants.NODE.TYPE.UNTIL;
};

const isDescendantOf = (nodesMetadata: WorkflowState['nodesMetadata'], nodeId: string, ancestorId: string): boolean => {
  let parentId = getRecordEntry(nodesMetadata, nodeId)?.parentNodeId;
  while (parentId) {
    if (parentId === ancestorId) {
      return true;
    }
    parentId = getRecordEntry(nodesMetadata, parentId)?.parentNodeId;
  }
  return false;
};

// When an outer loop switches iterations (or clamps to a shorter repetition count), reset
// nested loop pages to 0 so stale inner indices do not target out-of-range repetitions.
const resetDescendantLoopRunIndices = (state: WorkflowState, ancestorId: string) => {
  for (const [candidateId, candidateMetadata] of Object.entries(state.nodesMetadata)) {
    if (candidateId !== ancestorId && isLoopNode(state, candidateId) && isDescendantOf(state.nodesMetadata, candidateId, ancestorId)) {
      selectRunPage(candidateMetadata, 0);
    }
  }
};

const clampToolPage = (page: number, count: number | undefined): number =>
  Number.isInteger(count) ? Math.min(page, Math.max((count ?? 0) - 1, 0)) : page;

const selectRunPage = (node: NodeMetadata, page: number) => {
  if (node.runIndex !== page) {
    delete node.pendingBuiltInTool;
  }
  if (node.agentToolInvocation && node.agentToolInvocation.page !== page && node.subgraphType !== SUBGRAPH_TYPES.MCP_CLIENT) {
    node.runData = node.agentToolInvocation.aggregate;
    delete node.agentToolInvocation;
  }
  node.runIndex = page;
};

const setToolInvocationRunData = (node: NodeMetadata, invocation: AgentToolInvocation, runData: Partial<LogicAppsV2.WorkflowRunAction>) => {
  const isMcp = node.subgraphType === SUBGRAPH_TYPES.MCP_CLIENT;
  const page = isMcp ? node.toolRunIndex : node.runIndex;
  if (node.agentRepetitionIdentity !== invocation.agentRepetitionIdentity || page !== invocation.page) {
    return;
  }
  const aggregate = isMcp ? undefined : node.agentToolInvocation ? node.agentToolInvocation.aggregate : node.runData;
  if ((isMcp ? node.toolRunData?.repetitionCount : aggregate?.repetitionCount) === 0) {
    return;
  }
  node.agentToolInvocation = { ...invocation, aggregate };
  node.runData = {
    ...formatRepetitionRunData(runData),
    ...(!isMcp && { repetitionCount: aggregate?.repetitionCount }),
  };
};

const formatRepetitionRunData = (runData: Partial<LogicAppsV2.WorkflowRunAction>): LogicAppsV2.WorkflowRunAction =>
  ({
    ...runData,
    inputsLink: runData?.inputsLink ?? null,
    outputsLink: runData?.outputsLink ?? null,
    duration: getDurationStringPanelMode(Date.parse(runData?.endTime ?? '') - Date.parse(runData?.startTime ?? ''), /* abbreviated */ true),
  }) as LogicAppsV2.WorkflowRunAction;

export interface AddImplicitForeachPayload {
  nodeId: string;
  foreachNodeId: string;
  operation: any;
  compareRemovedNodeIds?: string[];
}

export interface WrapNodesInScopePayload {
  scopeId: string;
  nodeIds: string[];
  graphId: string;
  operation: any;
  /** Removed compare node IDs when wrapping inside editable Compare mode. */
  compareRemovedNodeIds?: string[];
}

/**
 * Reconciles the graph edges (and isRoot metadata) for a single node after its
 * `runAfter` has changed via an inline code-view edit. This keeps the node's
 * visual position in sync with its new run-after dependencies, mirroring how the
 * BJS deserializer builds edges from `runAfter`:
 *   - a node with run-after parents gets one BUTTON_EDGE per parent;
 *   - a top-level node with no run-after runs after the trigger (trigger edge);
 *   - a scoped node with no run-after attaches to its scope header (heading edge).
 * Structural scope edges that don't represent run-after relationships are left alone.
 */
const reconcileRunAfterEdges = (
  state: WorkflowState,
  nodeId: string,
  oldRunAfter: Record<string, string[] | null> | undefined,
  newRunAfter: Record<string, string[] | null> | undefined
) => {
  const nodeMetadata = getRecordEntry(state.nodesMetadata, nodeId);
  if (!nodeMetadata || nodeMetadata.isTrigger) {
    return;
  }

  // Only reconcile when the set of run-after parents actually changed. Status-only
  // changes (e.g. Succeeded -> Failed) keep the same edges and need no graph update.
  const oldKeys = Object.keys(oldRunAfter ?? {}).sort();
  const newKeys = Object.keys(newRunAfter ?? {}).sort();
  const sameParents = oldKeys.length === newKeys.length && oldKeys.every((key, index) => key === newKeys[index]);
  if (sameParents) {
    return;
  }

  // Resolve the graph (scope) that owns this node's incoming edges.
  const graphPath: string[] = [];
  let operationGraph: NodeMetadata | undefined = nodeMetadata;
  while (operationGraph && !equals(operationGraph.graphId, 'root')) {
    graphPath.push(operationGraph.graphId);
    operationGraph = getRecordEntry(state.nodesMetadata, operationGraph.graphId);
  }
  let graph: WorkflowNode | null = state.graph;
  for (const id of graphPath.reverse()) {
    graph = graph?.children?.find((child) => child.id === id) ?? null;
  }
  if (!graph) {
    return;
  }

  // Remove the existing connection edges that point at this node. We only touch
  // run-after (BUTTON_EDGE) and scope-attachment (HEADING_EDGE) edges so other
  // structural edges (footer/only/hidden) are preserved.
  graph.edges = (graph.edges ?? []).filter(
    (edge) => edge.target !== nodeId || (edge.type !== WORKFLOW_EDGE_TYPES.BUTTON_EDGE && edge.type !== WORKFLOW_EDGE_TYPES.HEADING_EDGE)
  );

  const pushEdge = (source: string, type?: (typeof WORKFLOW_EDGE_TYPES)[keyof typeof WORKFLOW_EDGE_TYPES]) => {
    if (!graph?.edges?.some((edge) => edge.source === source && edge.target === nodeId)) {
      graph?.edges?.push(createWorkflowEdge(source, nodeId, type));
    }
  };

  if (newKeys.length > 0) {
    // Node runs after one or more sibling actions.
    for (const source of newKeys) {
      pushEdge(source);
    }
  } else if (equals(nodeMetadata.graphId, 'root')) {
    // Top-level action with no run-after runs after the trigger.
    const triggerNodeId = Object.entries(state.nodesMetadata).find(([, node]) => node?.isTrigger ?? false)?.[0];
    if (triggerNodeId) {
      pushEdge(triggerNodeId);
    }
  } else {
    // Scoped action with no run-after attaches to its scope/subgraph header.
    const headerNode = graph.children?.find(
      (child) => child.type === WORKFLOW_NODE_TYPES.SCOPE_CARD_NODE || child.type === WORKFLOW_NODE_TYPES.SUBGRAPH_CARD_NODE
    );
    if (headerNode) {
      pushEdge(headerNode.id, WORKFLOW_EDGE_TYPES.HEADING_EDGE);
    }
  }

  // Keep isRoot metadata (and root run-after cleanup) in sync with the new edges.
  applyIsRootNode(state, graph, state.nodesMetadata);
};

export const initialWorkflowState: WorkflowState = {
  workflowSpec: 'BJS',
  workflowKind: undefined,
  graph: null,
  runInstance: null,
  operations: {},
  nodesMetadata: {},
  collapsedGraphIds: {},
  collapsedActionIds: {},
  idReplacements: {},
  newlyAddedOperations: {},
  isDirty: false,
  changeCount: 0,
  originalDefinition: {
    $schema: constants.SCHEMA.GA_20160601.URL,
    contentVersion: '1.0.0.0',
  },
  agentsGraph: {},
  hostData: {
    errorMessages: {},
  },
  timelineRepetitionIndex: 0,
  timelineRepetitionArray: [],
  flowErrors: {},
  copilotModifiedNodeIds: {},
  hasUnsupportedMultipleTriggers: false,
};

export const workflowSlice = createSlice({
  name: 'workflow',
  initialState: initialWorkflowState,
  reducers: {
    initWorkflowSpec: (state: WorkflowState, action: PayloadAction<SpecTypes>) => {
      state.workflowSpec = action.payload;
    },
    setWorkflowKind: (state: WorkflowState, action: PayloadAction<WorkflowKind>) => {
      state.workflowKind = action.payload;
    },
    setRunInstance: (state: WorkflowState, action: PayloadAction<LogicAppsV2.RunInstanceDefinition | null>) => {
      state.runInstance = action.payload;
    },
    setHasUnsupportedMultipleTriggers: (state: WorkflowState, action: PayloadAction<boolean>) => {
      state.hasUnsupportedMultipleTriggers = action.payload;
    },
    setNodeDescription: (state: WorkflowState, action: PayloadAction<{ nodeId: string; description?: string }>) => {
      const { nodeId, description } = action.payload;
      const nodeOperation = getRecordEntry(state.operations, nodeId);
      if (!nodeOperation) {
        return;
      }
      nodeOperation.description = description;
    },
    replaceOperationDefinition: (
      state: WorkflowState,
      action: PayloadAction<{
        nodeId: string;
        operationDefinition: LogicAppsV2.OperationDefinition;
        syncActionMetadata?: boolean;
      }>
    ) => {
      const { nodeId, operationDefinition, syncActionMetadata } = action.payload;
      const existingOperation = getRecordEntry(state.operations, nodeId);
      if (!existingOperation) {
        return;
      }
      const oldRunAfter = (existingOperation as LogicAppsV2.ActionDefinition).runAfter ?? undefined;
      state.operations[nodeId] = operationDefinition;
      if (syncActionMetadata) {
        const nodeMetadata = getRecordEntry(state.nodesMetadata, nodeId);
        if (nodeMetadata) {
          if (operationDefinition.metadata !== undefined) {
            nodeMetadata.actionMetadata = clone(operationDefinition.metadata);
          } else {
            delete nodeMetadata.actionMetadata;
          }
        }
      }
      const newRunAfter = (operationDefinition as LogicAppsV2.ActionDefinition).runAfter ?? undefined;
      reconcileRunAfterEdges(state, nodeId, oldRunAfter, newRunAfter);
    },
    /**
     * Reconciles each container's display edges against the merged Compare graph without replacing
     * node objects, dimensions, collapse state, or incrementing `changeCount`/`isDirty`.
     */
    syncCompareDisplayEdges: (state: WorkflowState, action: PayloadAction<Record<string, WorkflowEdge[]>>) => {
      if (!state.graph) {
        return;
      }
      const edgesByContainer = action.payload;
      const stack: WorkflowNode[] = [state.graph];
      while (stack.length > 0) {
        const container = stack.pop() as WorkflowNode;
        const incoming = edgesByContainer[container.id];
        if (incoming) {
          const children = container.children ?? [];
          const childIds = new Set(children.map((child) => child.id));
          const placeholderIds = new Set(
            children.filter((child) => child.type === WORKFLOW_NODE_TYPES.PLACEHOLDER_NODE).map((child) => child.id)
          );
          const filtered = incoming.filter((edge) => childIds.has(edge.source) && childIds.has(edge.target));
          const existing = container.edges ?? [];
          for (const edge of existing) {
            if (
              (placeholderIds.has(edge.source) || placeholderIds.has(edge.target)) &&
              childIds.has(edge.source) &&
              childIds.has(edge.target) &&
              !filtered.some((candidate) => candidate.source === edge.source && candidate.target === edge.target)
            ) {
              filtered.push(edge);
            }
          }
          const isSame =
            existing.length === filtered.length &&
            existing.every(
              (edge, index) =>
                edge.source === filtered[index].source && edge.target === filtered[index].target && edge.type === filtered[index].type
            );
          if (!isSame) {
            container.edges = filtered;
          }
        }
        for (const child of container.children ?? []) {
          if (child.children && child.children.length > 0) {
            stack.push(child);
          }
        }
      }
    },
    /**
     * Reparents a node from its current container back to `targetGraphId` during Compare revert,
     * cleanly detaching and rewiring outgoing edges/runAfters in the old container (including
     * multi-parent/multi-child nodes) and attaching an initial header/trigger edge in the target.
     */
    reparentCompareNode: (
      state: WorkflowState,
      action: PayloadAction<{ nodeId: string; targetGraphId: string; compareRemovedNodeIds?: string[] }>
    ) => {
      if (!state.graph) {
        return;
      }
      const { nodeId, targetGraphId, compareRemovedNodeIds } = action.payload;
      const nodeMeta = getRecordEntry(state.nodesMetadata, nodeId);
      const oldGraphId = nodeMeta?.graphId;
      if (!oldGraphId || oldGraphId === targetGraphId) {
        return;
      }
      const oldGraph = getWorkflowNodeFromGraphState(state, oldGraphId);
      const newGraph = getWorkflowNodeFromGraphState(state, targetGraphId);
      const currentNode = oldGraph?.children?.find((child) => child.id === nodeId);
      if (
        !oldGraph ||
        !newGraph ||
        !currentNode ||
        (newGraph.type !== WORKFLOW_NODE_TYPES.GRAPH_NODE && newGraph.type !== WORKFLOW_NODE_TYPES.SUBGRAPH_NODE)
      ) {
        return;
      }

      const removedSet = compareRemovedNodeIds !== undefined ? new Set(compareRemovedNodeIds) : undefined;
      if (removedSet) {
        rewireDeletedNodeByDraftDependencies(state, oldGraph, state.nodesMetadata, nodeId, removedSet);
      } else {
        const isFlowEdge = (edge: WorkflowEdge) =>
          edge.type === WORKFLOW_EDGE_TYPES.BUTTON_EDGE || edge.type === WORKFLOW_EDGE_TYPES.HEADING_EDGE;
        const incomingEdges = (oldGraph.edges ?? []).filter((edge) => edge.target === nodeId && isFlowEdge(edge));
        const outgoingEdges = (oldGraph.edges ?? []).filter((edge) => edge.source === nodeId && isFlowEdge(edge));
        oldGraph.edges = (oldGraph.edges ?? []).filter((edge) => edge.source !== nodeId && edge.target !== nodeId);

        const allowRunAfterTrigger = isA2AWorkflow(state);
        for (const outEdge of outgoingEdges) {
          const childId = outEdge.target;
          const childOp = getRecordEntry(state.operations, childId) as LogicAppsV2.ActionDefinition | undefined;
          const previousStatuses = childOp?.runAfter?.[nodeId];
          if (childOp?.runAfter) {
            delete childOp.runAfter[nodeId];
          }
          for (const inEdge of incomingEdges) {
            const parentId = inEdge.source;
            if (!oldGraph.edges.some((edge) => edge.source === parentId && edge.target === childId)) {
              oldGraph.edges.push(createWorkflowEdge(parentId, childId, inEdge.type));
            }
            const isHeaderParent = containsIdTag(parentId);
            const isTriggerParent = Boolean(getRecordEntry(state.nodesMetadata, parentId)?.isTrigger);
            if (childOp && !isHeaderParent && (allowRunAfterTrigger || !isTriggerParent)) {
              if (!childOp.runAfter) {
                childOp.runAfter = {};
              }
              if (!childOp.runAfter[parentId]) {
                childOp.runAfter[parentId] = previousStatuses ? [...previousStatuses] : [RUN_AFTER_STATUS.SUCCEEDED];
              }
            }
          }
        }
      }

      oldGraph.children = (oldGraph.children ?? []).filter((child) => child.id !== nodeId);
      if (state.nodesMetadata[oldGraph.id]) {
        state.nodesMetadata[oldGraph.id].actionCount = Math.max(0, (state.nodesMetadata[oldGraph.id].actionCount ?? 1) - 1);
      }
      applyIsRootNode(state, oldGraph, state.nodesMetadata, removedSet);

      newGraph.children = [...(newGraph.children ?? []), currentNode];
      const newParentNodeId = targetGraphId !== 'root' ? targetGraphId : undefined;
      state.nodesMetadata[nodeId] = {
        ...nodeMeta,
        graphId: targetGraphId,
        parentNodeId: newParentNodeId,
      };
      delete state.nodesMetadata[nodeId].isRoot;

      const movedOp = getRecordEntry(state.operations, nodeId) as LogicAppsV2.ActionDefinition | undefined;
      if (movedOp && !nodeMeta?.isTrigger) {
        movedOp.runAfter = {};
      }

      if (!newGraph.edges) {
        newGraph.edges = [];
      }
      if (equals(targetGraphId, 'root')) {
        const triggerNodeId = Object.entries(state.nodesMetadata).find(
          ([id, meta]) => (meta?.isTrigger ?? false) && !(removedSet?.has(id) ?? false)
        )?.[0];
        if (triggerNodeId && triggerNodeId !== nodeId) {
          newGraph.edges.push(createWorkflowEdge(triggerNodeId, nodeId));
        }
      } else {
        const headerNode = newGraph.children.find(
          (child) => child.type === WORKFLOW_NODE_TYPES.SCOPE_CARD_NODE || child.type === WORKFLOW_NODE_TYPES.SUBGRAPH_CARD_NODE
        );
        if (headerNode) {
          newGraph.edges.push(createWorkflowEdge(headerNode.id, nodeId, WORKFLOW_EDGE_TYPES.HEADING_EDGE));
        }
      }

      if (state.nodesMetadata[newGraph.id]) {
        state.nodesMetadata[newGraph.id].actionCount = (state.nodesMetadata[newGraph.id].actionCount ?? 0) + 1;
      }
      applyIsRootNode(state, newGraph, state.nodesMetadata, removedSet);
    },
    addNode: (state: WorkflowState, action: PayloadAction<AddNodePayload>) => {
      if (!state.graph) {
        return; // log exception
      }
      const relationshipIds = action.payload.relationshipIds;
      const graph = getWorkflowNodeFromGraphState(state, relationshipIds?.subgraphId ?? relationshipIds?.graphId);
      if (!graph) {
        throw new Error('graph not set');
      }

      if (action.payload.isTrigger) {
        deleteWorkflowNode(constants.NODE.TYPE.PLACEHOLDER_TRIGGER, graph);
        delete state.nodesMetadata[constants.NODE.TYPE.PLACEHOLDER_TRIGGER];
        delete state.operations[constants.NODE.TYPE.PLACEHOLDER_TRIGGER];

        if (graph.edges?.length) {
          graph.edges = graph.edges.map((edge) => {
            if (equals(edge.source, constants.NODE.TYPE.PLACEHOLDER_TRIGGER)) {
              edge.id = getWorkflowEdgeId(action.payload.nodeId, edge.target);
              edge.source = action.payload.nodeId;
            }
            return edge;
          });
        }
      }

      addNodeToWorkflow(action.payload, graph, state.nodesMetadata, state);

      LoggerService().log({
        level: LogEntryLevel.Verbose,
        area: 'Designer:Workflow Slice',
        message: 'New Action Node Added',
        args: [action.payload],
      });
    },
    addImplicitForeachNode: (state: WorkflowState, action: PayloadAction<AddImplicitForeachPayload>) => {
      const { nodeId, foreachNodeId, operation, compareRemovedNodeIds } = action.payload;
      const currentNodeToBeReplaced = getWorkflowNodeFromGraphState(state, nodeId) as WorkflowNode;
      const graphId = getRecordEntry(state.nodesMetadata, nodeId)?.graphId ?? '';
      const currentGraph = (graphId === 'root' ? state.graph : getWorkflowNodeFromGraphState(state, graphId)) as WorkflowNode;
      const removedSet = compareRemovedNodeIds !== undefined ? new Set(compareRemovedNodeIds) : undefined;
      const parentIds = removedSet
        ? getDraftActionParents(state, currentGraph, nodeId, removedSet)
        : getImmediateSourceNodeIds(currentGraph, nodeId);
      const parentId = parentIds.length === 1 ? parentIds[0] : undefined;
      addNodeToWorkflow(
        { nodeId: foreachNodeId, relationshipIds: { graphId, parentId, childId: nodeId }, operation, compareRemovedNodeIds },
        currentGraph,
        state.nodesMetadata,
        state
      );
      state.operations[foreachNodeId] = { ...getRecordEntry(state.operations, foreachNodeId), ...operation };
      const foreachNode = getWorkflowNodeFromGraphState(state, foreachNodeId) as WorkflowNode;
      moveNodeInWorkflow(
        currentNodeToBeReplaced,
        currentGraph,
        foreachNode,
        { graphId: foreachNode?.id, parentId: foreachNode.children?.[0].id },
        state.nodesMetadata,
        state,
        compareRemovedNodeIds
      );
    },
    wrapNodesInScope: (state: WorkflowState, action: PayloadAction<WrapNodesInScopePayload>) => {
      if (!state.graph) {
        return;
      }
      const { scopeId, nodeIds, graphId, operation, compareRemovedNodeIds } = action.payload;
      const currentGraph = getWorkflowNodeFromGraphState(state, graphId) as WorkflowNode;
      if (!currentGraph || nodeIds.length === 0) {
        return;
      }

      const removedSet = compareRemovedNodeIds !== undefined ? new Set(compareRemovedNodeIds) : undefined;
      const getParents = (nid: string): string[] =>
        removedSet ? getDraftActionParents(state, currentGraph, nid, removedSet) : getImmediateSourceNodeIds(currentGraph, nid);

      const firstNodeId = nodeIds[0];
      const parentIds = getParents(firstNodeId);
      const parentId = parentIds.length === 1 ? parentIds[0] : undefined;

      // Pre-compute each selected node's selected parents (and preserved runAfter statuses)
      // from the original graph BEFORE inserting the scope or moving any nodes.
      const selected = new Set(nodeIds);
      const selectedParentsMap = new Map<string, string[]>();
      const preservedRunAfterMap = new Map<string, LogicAppsV2.RunAfter>();
      for (const nid of nodeIds) {
        selectedParentsMap.set(
          nid,
          getParents(nid).filter((p) => selected.has(p))
        );
        const existingRunAfter = (getRecordEntry(state.operations, nid) as LogicAppsV2.ActionDefinition)?.runAfter;
        if (existingRunAfter) {
          preservedRunAfterMap.set(nid, { ...existingRunAfter });
        }
      }

      // Insert the new scope node where the first selected node currently sits.
      addNodeToWorkflow(
        {
          nodeId: scopeId,
          operation,
          relationshipIds: { graphId, parentId, childId: firstNodeId },
          compareRemovedNodeIds,
        } as AddNodePayload,
        currentGraph,
        state.nodesMetadata,
        state
      );

      const scopeNode = getWorkflowNodeFromGraphState(state, scopeId) as WorkflowNode;
      if (!scopeNode) {
        return;
      }

      // Determine the container the selected nodes should move into.
      const operationType = (operation.type ?? '').toLowerCase();
      let targetGraph = scopeNode;
      let targetGraphId = scopeId;
      // For plain scopes the actions are direct children, parented off the scope header.
      let previousNodeId: string | undefined = scopeNode.children?.[0]?.id;
      if (operationType === 'if') {
        targetGraphId = `${scopeId}-actions`;
        targetGraph = getWorkflowNodeFromGraphState(state, targetGraphId) as WorkflowNode;
        // Chain the first moved node off the subgraph header so it lays out inside the
        // "true" branch (below the header) instead of beside the true/false branch labels.
        previousNodeId = `${targetGraphId}-#subgraph`;
      }

      if (!targetGraph) {
        return;
      }

      const scopeHeaderId = previousNodeId;

      // Move each selected node (in topological order) into the scope container.
      for (const nodeId of nodeIds) {
        const currentNode = getWorkflowNodeFromGraphState(state, nodeId);
        if (!currentNode) {
          continue;
        }

        const selParents = selectedParentsMap.get(nodeId) ?? [];

        if (removedSet) {
          // Compare mode: detach using draft runAfter topology so hidden bypass edges and
          // removed baseline edges cannot corrupt downstream runAfter links.
          rewireDeletedNodeByDraftDependencies(state, currentGraph, state.nodesMetadata, nodeId, removedSet);
          currentGraph.children = (currentGraph.children ?? []).filter((c) => c.id !== nodeId);
          if (state.nodesMetadata[currentGraph.id]) {
            state.nodesMetadata[currentGraph.id].actionCount = (state.nodesMetadata[currentGraph.id].actionCount ?? 1) - 1;
          }

          targetGraph.children = [...(targetGraph.children ?? []), currentNode];
          if (state.nodesMetadata[targetGraph.id]) {
            state.nodesMetadata[targetGraph.id].actionCount = (state.nodesMetadata[targetGraph.id].actionCount ?? 0) + 1;
          }

          const newGraphId = targetGraph.id;
          const parentNodeId = newGraphId !== 'root' ? newGraphId : undefined;
          const isEntryNode = selParents.length === 0;
          state.nodesMetadata[nodeId] = {
            ...getRecordEntry(state.nodesMetadata, nodeId),
            graphId: newGraphId,
            parentNodeId,
            isRoot: isEntryNode,
          };

          const movedOp = getRecordEntry(state.operations, nodeId) as LogicAppsV2.ActionDefinition | undefined;
          if (movedOp) {
            delete movedOp.runAfter;
          }

          if (isEntryNode) {
            if (scopeHeaderId) {
              if (!targetGraph.edges) {
                targetGraph.edges = [];
              }
              targetGraph.edges.push(createWorkflowEdge(scopeHeaderId, nodeId, WORKFLOW_EDGE_TYPES.HEADING_EDGE));
            }
          } else {
            const preserved = preservedRunAfterMap.get(nodeId);
            for (const selParent of selParents) {
              addNewEdge(state, selParent, nodeId, targetGraph, true);
              if (movedOp?.runAfter && preserved?.[selParent]) {
                movedOp.runAfter[selParent] = [...preserved[selParent]];
              }
            }
          }
          continue;
        }

        if (selParents.length === 0) {
          // Entry node (no selected parent) — use moveNodeInWorkflow normally.
          moveNodeInWorkflow(
            currentNode,
            currentGraph,
            targetGraph,
            { graphId: targetGraphId, parentId: scopeHeaderId },
            state.nodesMetadata,
            state
          );
        } else {
          // Non-entry node — manually remove from old graph and add to scope
          // with correct edges so parallel branch structure is preserved.

          // --- Remove from old graph ---
          const currentRunAfter = (getRecordEntry(state.operations, nodeId) as LogicAppsV2.ActionDefinition)?.runAfter;
          const multipleParents = Object.keys(currentRunAfter ?? {}).length > 1;
          const isOldRoot = getRecordEntry(state.nodesMetadata, nodeId)?.isRoot;

          if (isOldRoot) {
            const childIds = (currentGraph.edges ?? []).filter((e) => e.source === nodeId).map((e) => e.target);
            for (const cid of childIds) {
              const childMeta = getRecordEntry(state.nodesMetadata, cid);
              if (childMeta) {
                childMeta.isRoot = true;
              }
              delete (getRecordEntry(state.operations, cid) as any)?.runAfter;
            }
          }

          if (multipleParents) {
            const childEdge = (currentGraph.edges ?? []).find((e) => e.source === nodeId);
            if (childEdge) {
              reassignEdgeTargets(state, nodeId, childEdge.target, currentGraph);
              removeEdge(state, nodeId, childEdge.target, currentGraph);
            } else {
              for (const pid of Object.keys(currentRunAfter ?? {})) {
                removeEdge(state, pid, nodeId, currentGraph);
              }
            }
          } else {
            const oldParentId = (currentGraph.edges ?? []).find((e) => e.target === nodeId)?.source ?? '';
            const allowRunAfterTrigger = isA2AWorkflow(state);
            const isAfterTrigger = getRecordEntry(state.nodesMetadata, oldParentId)?.isTrigger;
            const shouldAddRA = allowRunAfterTrigger || (!isOldRoot && !isAfterTrigger);
            reassignEdgeSources(state, nodeId, oldParentId, currentGraph, shouldAddRA);
            removeEdge(state, oldParentId, nodeId, currentGraph);
          }

          currentGraph.children = (currentGraph.children ?? []).filter((c) => c.id !== nodeId);
          if (state.nodesMetadata[currentGraph.id]) {
            state.nodesMetadata[currentGraph.id].actionCount = (state.nodesMetadata[currentGraph.id].actionCount ?? 1) - 1;
          }

          // --- Add to scope graph ---
          targetGraph.children = [...(targetGraph.children ?? []), currentNode];

          const newGraphId = targetGraph.id;
          const parentNodeId = newGraphId !== 'root' ? newGraphId : undefined;
          state.nodesMetadata[nodeId] = {
            ...getRecordEntry(state.nodesMetadata, nodeId),
            graphId: newGraphId,
            parentNodeId,
            isRoot: false,
          };

          // Add edges from each selected parent already in the scope.
          for (const selParent of selParents) {
            addNewEdge(state, selParent, nodeId, targetGraph, true);
          }
        }
      }
    },
    pasteNode: (
      state: WorkflowState,
      action: PayloadAction<{
        nodeId: string;
        relationshipIds: RelationshipIds;
        operation: NodeOperation;
        isParallelBranch?: boolean;
        skipUndoSnapshot?: boolean;
        compareRemovedNodeIds?: string[];
      }>
    ) => {
      const graph = getWorkflowNodeFromGraphState(state, action.payload.relationshipIds.graphId);
      if (!graph) {
        throw new Error('graph not set');
      }

      addNodeToWorkflow(
        {
          operation: action.payload.operation as any,
          nodeId: action.payload.nodeId,
          relationshipIds: action.payload.relationshipIds,
          isParallelBranch: action.payload.isParallelBranch,
          compareRemovedNodeIds: action.payload.compareRemovedNodeIds,
        },
        graph,
        state.nodesMetadata,
        state
      );
    },
    pasteScopeNode: (state: WorkflowState, action: PayloadAction<PasteScopeNodePayload>) => {
      const { relationshipIds, scopeNode, operations, nodesMetadata, allActions, isParallelBranch, compareRemovedNodeIds } = action.payload;
      const graph = getWorkflowNodeFromGraphState(state, relationshipIds.graphId);
      if (!graph) {
        throw new Error('graph not set');
      }
      pasteScopeInWorkflow(
        scopeNode,
        graph,
        relationshipIds,
        operations,
        nodesMetadata,
        allActions,
        state,
        isParallelBranch,
        compareRemovedNodeIds
      );
    },
    moveNode: (state: WorkflowState, action: PayloadAction<MoveNodePayload>) => {
      if (!state.graph) {
        console.error('graph not set');
        return; // log exception
      }
      const oldGraph = getWorkflowNodeFromGraphState(state, action.payload.oldGraphId);
      if (!oldGraph) {
        throw new Error('graph not set');
      }
      const newGraph = getWorkflowNodeFromGraphState(state, action.payload.newGraphId);
      if (!newGraph) {
        throw new Error('graph not set');
      }
      const currentNode = getWorkflowNodeFromGraphState(state, action.payload.nodeId);
      if (!currentNode) {
        throw new Error('node not set');
      }

      moveNodeInWorkflow(
        currentNode,
        oldGraph,
        newGraph,
        action.payload.relationshipIds,
        state.nodesMetadata,
        state,
        action.payload.compareRemovedNodeIds
      );

      LoggerService().log({
        level: LogEntryLevel.Verbose,
        area: 'Designer:Workflow Slice',
        message: action.type,
        args: [action.payload],
      });
    },
    deleteNode: (state: WorkflowState, action: PayloadAction<DeleteNodePayload>) => {
      if (!state.graph) {
        return; // log exception
      }
      const { nodeId, isTrigger } = action.payload;
      const graphId = getRecordEntry(state.nodesMetadata, nodeId)?.graphId ?? '';
      const graph = getWorkflowNodeFromGraphState(state, graphId);
      if (!graph) {
        throw new Error('graph not set');
      }

      if (isTrigger) {
        const placeholderNode = createWorkflowNode(constants.NODE.TYPE.PLACEHOLDER_TRIGGER, WORKFLOW_NODE_TYPES.PLACEHOLDER_NODE);
        const existingChildren =
          action.payload.compareRemovedNodeIds !== undefined
            ? getDraftRootChildrenOfTrigger(state, graph, nodeId, new Set(action.payload.compareRemovedNodeIds))
            : (graph.edges?.filter((edge) => equals(edge.source, nodeId)).map((edge) => edge.target) ?? []);

        deleteNodeFromWorkflow(action.payload, graph, state.nodesMetadata, state);

        graph.children = [...(graph?.children ?? []), placeholderNode];
        state.nodesMetadata[constants.NODE.TYPE.PLACEHOLDER_TRIGGER] = { graphId, isRoot: true, isTrigger: true };
        state.operations[constants.NODE.TYPE.PLACEHOLDER_TRIGGER] = createWorkflowNode(
          constants.NODE.TYPE.PLACEHOLDER_TRIGGER,
          WORKFLOW_NODE_TYPES.PLACEHOLDER_NODE
        );
        for (const childId of existingChildren) {
          addNewEdge(state, constants.NODE.TYPE.PLACEHOLDER_TRIGGER, childId, graph, false);
        }
      } else {
        deleteNodeFromWorkflow(action.payload, graph, state.nodesMetadata, state);
      }

      LoggerService().log({
        level: LogEntryLevel.Verbose,
        area: 'Designer:Workflow Slice',
        message: 'Action Node Deleted',
        args: [action.payload],
      });
    },
    replaceTriggerNode: (
      state: WorkflowState,
      action: PayloadAction<{ oldTriggerId: string; newTriggerId: string; compareRemovedNodeIds?: string[] }>
    ) => {
      if (!state.graph) {
        return;
      }
      const { oldTriggerId, newTriggerId, compareRemovedNodeIds } = action.payload;
      const graphId = getRecordEntry(state.nodesMetadata, oldTriggerId)?.graphId ?? 'root';
      const graph = getWorkflowNodeFromGraphState(state, graphId);
      if (!graph) {
        return;
      }

      const existingChildren =
        compareRemovedNodeIds !== undefined
          ? getDraftRootChildrenOfTrigger(state, graph, oldTriggerId, new Set(compareRemovedNodeIds))
          : (graph.edges ?? []).filter((edge) => equals(edge.source, oldTriggerId)).map((edge) => edge.target);

      deleteNodeFromWorkflow({ nodeId: oldTriggerId, isTrigger: true, compareRemovedNodeIds }, graph, state.nodesMetadata, state);

      // Remap explicit runAfter references to oldTriggerId (e.g. A2A / agent actions) onto newTriggerId
      for (const operation of Object.values(state.operations)) {
        const actionOp = operation as LogicAppsV2.ActionDefinition | undefined;
        if (!actionOp?.runAfter) {
          continue;
        }
        const matchingKeys = Object.keys(actionOp.runAfter).filter((key) => equals(key, oldTriggerId));
        if (matchingKeys.length === 0) {
          continue;
        }
        const existingStatuses = actionOp.runAfter[newTriggerId] ?? [];
        const mergedStatuses = new Set<string>(existingStatuses);
        for (const key of matchingKeys) {
          for (const status of actionOp.runAfter[key] ?? []) {
            mergedStatuses.add(status);
          }
          delete actionOp.runAfter[key];
        }
        actionOp.runAfter[newTriggerId] = Array.from(mergedStatuses);
      }

      for (const childId of existingChildren) {
        if (
          equals(childId, newTriggerId) ||
          (graph.edges ?? []).some((edge) => equals(edge.source, newTriggerId) && equals(edge.target, childId))
        ) {
          continue;
        }
        addNewEdge(state, newTriggerId, childId, graph, false);
      }
    },
    updateAgenticGraph: (state: WorkflowState, action: PayloadAction<UpdateAgenticGraphPayload>) => {
      if (!state.graph) {
        return; // log exception
      }
      const { nodeId } = action.payload;
      const graph = getWorkflowNodeFromGraphState(state, nodeId);
      if (!graph) {
        throw new Error('graph not set');
      }

      updateAgenticSubgraph(action.payload, graph, state);

      LoggerService().log({
        level: LogEntryLevel.Verbose,
        area: 'Designer:Workflow Slice',
        message: 'Update node agentic workflow',
        args: [action.payload],
      });
    },
    updateAgenticMetadata: (state: WorkflowState, action: PayloadAction<UpdateAgenticGraphPayload>) => {
      if (!state.graph) {
        return; // log exception
      }
      const { scopeRepetitionRunData, nodeId, agentRepetitionIdentity } = action.payload;
      const { tools = {} } = scopeRepetitionRunData ?? {};
      const agentGraph = getWorkflowNodeFromGraphState(state, nodeId);
      const agentMetadata = getRecordEntry(state.nodesMetadata, nodeId);
      const pendingTool = agentMetadata?.pendingBuiltInTool;

      // Agent monitoring is scoped to the selected repetition. When a tool is missing in that
      // repetition (or the run failed before invocation), clear the previous iteration's tool
      // status so shared cards and pagers never render stale badges/counts.
      const toolIdsInSelectedRepetition = new Set(Object.keys(tools));
      const originalAgent: WorkflowNode | undefined = getRecordEntry(state.agentsGraph, nodeId) ?? agentGraph;
      (agentRepetitionIdentity ? (originalAgent?.children ?? []) : [])
        .map((child) => child.id)
        .filter((toolId) => !containsIdTag(toolId) && !containsCaseTag(toolId))
        .forEach((toolId) => {
          if (toolIdsInSelectedRepetition.has(toolId)) {
            return;
          }
          const nodeMetadata = getRecordEntry(state.nodesMetadata, toolId);
          if (!nodeMetadata) {
            return;
          }
          const clearedNodeData = {
            ...nodeMetadata,
            agentRepetitionIdentity,
          };
          delete clearedNodeData.toolRunData;
          delete clearedNodeData.toolRunIndex;
          delete clearedNodeData.runData;
          delete clearedNodeData.runIndex;
          delete clearedNodeData.agentToolInvocation;
          state.nodesMetadata[toolId] = clearedNodeData as NodeMetadata;
        });

      Object.keys(tools).forEach((toolId: any) => {
        const nodeMetadata = getRecordEntry(state.nodesMetadata, toolId);
        if (!nodeMetadata) {
          return;
        }

        // A refresh of the current selection must not reset a tool page chosen in the run tree or canvas.
        const sameSelection = !!agentRepetitionIdentity && nodeMetadata.agentRepetitionIdentity === agentRepetitionIdentity;
        const summary = { status: tools[toolId].status, repetitionCount: tools[toolId].iterations };
        const isMcp = nodeMetadata.subgraphType === SUBGRAPH_TYPES.MCP_CLIENT;
        const currentPage = (isMcp ? nodeMetadata.toolRunIndex : nodeMetadata.runIndex) ?? 0;
        const pending =
          pendingTool && pendingTool.toolNodeId === toolId && pendingTool.invocation.agentRepetitionIdentity === agentRepetitionIdentity
            ? pendingTool
            : undefined;
        const page = clampToolPage(pending?.invocation.page ?? (sameSelection ? currentPage : 0), summary.repetitionCount);
        const preservePage = sameSelection && page === currentPage && summary.repetitionCount !== 0;
        if (isMcp) {
          // MCP client action does not have a tool, so save the "tool" runData in a dedicated toolRunData.
          const nodeData = {
            ...nodeMetadata,
            toolRunData: summary,
            toolRunIndex: page,
            agentRepetitionIdentity,
          };
          if (agentRepetitionIdentity && !preservePage) {
            delete nodeData.runData;
            delete nodeData.runIndex;
            delete nodeData.agentToolInvocation;
          }
          state.nodesMetadata[toolId] = nodeData as NodeMetadata;
        } else {
          const preserveToolDetails = preservePage && nodeMetadata.runData;
          const invocation = nodeMetadata.agentToolInvocation;
          const selectedInvocation =
            preservePage && invocation && invocation.agentRepetitionIdentity === agentRepetitionIdentity && invocation.page === page
              ? invocation
              : undefined;
          const nodeData = {
            ...nodeMetadata,
            runData: {
              ...((invocation && !selectedInvocation && sameSelection ? invocation.aggregate : preserveToolDetails) || {}),
              ...summary,
              ...(selectedInvocation && { status: nodeMetadata.runData?.status ?? summary.status }),
              // The Agent's content describes the whole repetition, not an individual tool invocation.
              ...(!agentRepetitionIdentity && isBuiltInAgentTool(toolId) && !preserveToolDetails
                ? {
                    inputsLink: scopeRepetitionRunData?.inputsLink ?? null,
                    outputsLink: scopeRepetitionRunData?.outputsLink ?? null,
                  }
                : {}),
            },
            runIndex: page,
            agentRepetitionIdentity,
          };
          // Restore the latest aggregate if a different invocation is selected before its details arrive.
          if (selectedInvocation) {
            nodeData.agentToolInvocation = {
              ...selectedInvocation,
              aggregate: { ...selectedInvocation.aggregate, ...summary } as LogicAppsV2.WorkflowRunAction,
            };
          } else {
            delete nodeData.agentToolInvocation;
          }
          if (pending?.runData) {
            setToolInvocationRunData(nodeData as NodeMetadata, pending.invocation, pending.runData);
          }
          state.nodesMetadata[toolId] = nodeData as NodeMetadata;
        }
      });

      const nodeMetadata = agentMetadata;
      if (!nodeMetadata) {
        return;
      }
      const nodeRunData = {
        ...nodeMetadata.runData,
        ...scopeRepetitionRunData,
        inputsLink: scopeRepetitionRunData?.inputsLink ?? null,
        outputsLink: scopeRepetitionRunData?.outputsLink ?? null,
        duration: getDurationStringPanelMode(
          Date.parse(scopeRepetitionRunData?.endTime) - Date.parse(scopeRepetitionRunData?.startTime),
          /* abbreviated */ true
        ),
      };
      nodeMetadata.runData = nodeRunData as LogicAppsV2.WorkflowRunAction;
      nodeMetadata.agentRepetitionIdentity = agentRepetitionIdentity;
      delete nodeMetadata.pendingBuiltInTool;
      nodeMetadata.actionCount =
        (agentGraph?.children ?? []).filter((node) => !containsIdTag(node.id) && !containsCaseTag(node.id))?.length ?? -1;

      LoggerService().log({
        level: LogEntryLevel.Verbose,
        area: 'Designer:Workflow Slice',
        message: 'Update agentic metadata',
        args: [action.payload],
      });
    },
    deleteSwitchCase: (state: WorkflowState, action: PayloadAction<{ caseId: string; nodeId: string }>) => {
      const { caseId, nodeId } = action.payload;
      delete (getRecordEntry(state.operations, nodeId) as any).cases?.[caseId];

      LoggerService().log({
        level: LogEntryLevel.Verbose,
        area: 'Designer:Workflow Slice',
        message: action.type,
        args: [action.payload],
      });
    },
    deleteAgentTool: (state: WorkflowState, action: PayloadAction<{ toolId: string; agentId: string }>) => {
      const { toolId, agentId } = action.payload;
      delete (getRecordEntry(state.operations, agentId) as any).tools?.[toolId];

      LoggerService().log({
        level: LogEntryLevel.Verbose,
        area: 'Designer:Workflow Slice',
        message: action.type,
        args: [action.payload],
      });
    },
    deleteMcpServer: (state: WorkflowState, action: PayloadAction<{ toolId: string; agentId: string }>) => {
      const { agentId } = action.payload;

      if (!state.graph) {
        LoggerService().log({
          level: LogEntryLevel.Error,
          area: 'Designer:Workflow Slice',
          message: 'deleteMcpServer: state.graph not set',
          args: [action.type, action.payload],
        });
        return;
      }

      const graph = getWorkflowNodeFromGraphState(state, agentId);
      if (!graph) {
        throw new Error('graph not set');
      }

      deleteMcpServerNodeFromWorkflow(action.payload, graph, state.nodesMetadata, state);

      LoggerService().log({
        level: LogEntryLevel.Verbose,
        area: 'Designer:Workflow Slice',
        message: action.type,
        args: [action.payload],
      });
    },
    setFocusNode: (state: WorkflowState, action: PayloadAction<string>) => {
      state.focusedCanvasNodeId = action.payload;
      delete state.focusExpandedActionId;
    },
    clearFocusNode: (state: WorkflowState) => {
      state.focusedCanvasNodeId = undefined;
      delete state.focusExpandedActionId;
    },
    setFocusElement: (state: WorkflowState, action: PayloadAction<string>) => {
      state.focusElement = action.payload;
    },
    clearFocusElement: (state: WorkflowState) => {
      state.focusElement = undefined;
    },
    clearFocusCollapsedNode: (state: WorkflowState) => {
      state.focusCollapsedNodeId = undefined;
    },
    updateNodeSizes: (state: WorkflowState, action: PayloadAction<NodeChange[]>) => {
      const dimensionChanges = action.payload.filter((x) => x.type === 'dimensions');
      if (!state.graph) {
        return;
      }
      const stack: WorkflowNode[] = [state.graph];

      const dimensionChangesById: Record<string, NodeDimensionChange> = {};
      for (const val of dimensionChanges) {
        if (val.type !== 'dimensions') {
          continue;
        }
        dimensionChangesById[val.id] = val as NodeDimensionChange;
      }

      while (stack.length) {
        const node = stack.shift();
        const change = getRecordEntry(dimensionChangesById, node?.id ?? '');
        if (change && node && isWorkflowNode(node)) {
          const c = change as NodeDimensionChange;
          if ((c.dimensions?.height ?? 0) === 0 || (c.dimensions?.width ?? 0) === 0) {
            continue; // Skip if the dimensions are 0
          }
          if (
            !node.dimensionsObserved &&
            c.dimensions &&
            Number.isFinite(c.dimensions.height) &&
            Number.isFinite(c.dimensions.width) &&
            c.dimensions.height > 0 &&
            c.dimensions.width > 0
          ) {
            node.dimensionsObserved = true;
          }
          if (node.height === c.dimensions?.height && node.width === c.dimensions?.width) {
            continue; // Skip if the dimensions have not changed
          }
          node.height = c.dimensions?.height ?? 0;
          node.width = c.dimensions?.width ?? 0;
        }
        !!node?.children?.length && stack.push(...node.children);
      }
    },
    setCollapsedGraphIds: (state: WorkflowState, action: PayloadAction<string[]>) => {
      const idArray = action.payload;
      const idRecord = idArray.reduce(
        (acc, id) => {
          acc[id] = true;
          return acc;
        },
        {} as Record<string, boolean>
      );
      state.collapsedGraphIds = idRecord;
    },
    collapseGraphsToShowNode: (state: WorkflowState, action: PayloadAction<string>) => {
      state.collapsedGraphIds = getParentsUncollapseFromGraphState(state, action.payload);
    },
    toggleCollapsedGraphId: (state: WorkflowState, action: PayloadAction<{ id: string; includeNested?: boolean }>) => {
      const expanding = getRecordEntry(state.collapsedGraphIds, action.payload.id) === true;
      if (expanding) {
        delete state.collapsedGraphIds[action.payload.id];
      } else {
        state.collapsedGraphIds[action.payload.id] = true;
      }

      // Iterate over all graph children and set them to the same state
      if (action.payload.includeNested) {
        const graph = getWorkflowNodeFromGraphState(state, action.payload.id);
        if (!graph) {
          return;
        }
        const nestedGraphIds: string[] = [];
        const stack: WorkflowNode[] = [graph];
        while (stack.length) {
          const node = stack.shift();
          if (node?.children) {
            for (const child of node.children) {
              if (child.type === WORKFLOW_NODE_TYPES.GRAPH_NODE || child.type === WORKFLOW_NODE_TYPES.SUBGRAPH_NODE) {
                nestedGraphIds.push(child.id);
                stack.push(child);
              }
            }
          }
        }
        for (const id of nestedGraphIds) {
          const collapsed = getRecordEntry(state.collapsedGraphIds, id) === true;
          if (expanding && collapsed) {
            delete state.collapsedGraphIds[id];
          } else if (!expanding && !collapsed) {
            state.collapsedGraphIds[id] = true;
          }
        }
      }

      LoggerService().log({
        level: LogEntryLevel.Verbose,
        area: 'Designer:Workflow Slice',
        message: action.type,
        args: [action.payload],
      });
    },
    toggleCollapsedActionId: (state: WorkflowState, action: PayloadAction<string>) => {
      if (getRecordEntry(state.collapsedActionIds, action.payload) === true) {
        delete state.collapsedActionIds[action.payload];
      } else {
        state.collapsedActionIds[action.payload] = true;
      }
      if (state.focusExpandedActionId === action.payload) {
        delete state.focusExpandedActionId;
        state.focusedCanvasNodeId = undefined;
      }
      state.focusCollapsedNodeId = action.payload;

      LoggerService().log({
        level: LogEntryLevel.Verbose,
        area: 'Designer:Workflow Slice',
        message: action.type,
        args: [action.payload],
      });
    },
    expandCollapsedAction: (state: WorkflowState, { payload: id }: PayloadAction<string>) => {
      if (getRecordEntry(state.collapsedActionIds, id) !== true) {
        return;
      }
      delete state.collapsedActionIds[id];
      state.focusCollapsedNodeId = undefined;
      state.focusedCanvasNodeId = id;
      state.focusExpandedActionId = id;
    },
    setRunIndex: (state: WorkflowState, action: PayloadAction<{ page: number; nodeId: string }>) => {
      const { page, nodeId } = action.payload;
      const nodeMetadata = getRecordEntry(state.nodesMetadata, nodeId);
      if (!nodeMetadata) {
        return;
      }
      const changed = nodeMetadata.runIndex !== page;
      selectRunPage(nodeMetadata, page);
      if (changed && isLoopNode(state, nodeId)) {
        resetDescendantLoopRunIndices(state, nodeId);
      }
    },
    setToolRunIndex: (state: WorkflowState, action: PayloadAction<{ page: number; nodeId: string }>) => {
      const { page, nodeId } = action.payload;
      const nodeMetadata = getRecordEntry(state.nodesMetadata, nodeId);
      if (!nodeMetadata) {
        return;
      }
      const invocation = nodeMetadata.agentToolInvocation;
      if (nodeMetadata.subgraphType === SUBGRAPH_TYPES.MCP_CLIENT && invocation && invocation.page !== page) {
        delete nodeMetadata.runData;
        delete nodeMetadata.agentToolInvocation;
      }
      nodeMetadata.toolRunIndex = page;
    },
    setRepetitionRunData: (
      state: WorkflowState,
      {
        payload,
      }: PayloadAction<{
        nodeId: string;
        runData: LogicAppsV2.WorkflowRunAction;
        agentToolInvocation?: AgentToolInvocation;
        loopRepetition?: LoopRepetition;
        loopPayloadRevision?: string;
      }>
    ) => {
      const { nodeId, runData, agentToolInvocation, loopRepetition, loopPayloadRevision } = payload;
      const nodeMetadata = getRecordEntry(state.nodesMetadata, nodeId);
      if (!nodeMetadata) {
        return;
      }
      if (agentToolInvocation) {
        // A late result must not be promoted to the currently selected page.
        setToolInvocationRunData(nodeMetadata, agentToolInvocation, runData);
        return;
      }
      if (loopRepetition && (!loopPayloadRevision || !isSameLoopRepetition(getLoopRepetition(state, nodeId), loopRepetition))) {
        return;
      }
      const samePayload =
        !!loopRepetition &&
        isSameLoopRepetition(nodeMetadata.runDataRepetition, loopRepetition) &&
        nodeMetadata.loopPayloadRevision === loopPayloadRevision;
      if (samePayload && isEqual(nodeMetadata.runDataRepetitionSource, runData)) {
        return;
      }
      const next = formatRepetitionRunData(runData);
      if (loopRepetition) {
        if (samePayload) {
          // Status can refresh without changing the source of already-bound inputs and outputs.
          next.inputs = nodeMetadata.runData?.inputs;
          next.outputs = nodeMetadata.runData?.outputs;
        }
        nodeMetadata.loopPayloadRevision = loopPayloadRevision;
        nodeMetadata.runDataRepetition = loopRepetition;
        nodeMetadata.runDataRepetitionSource = runData;
      } else {
        delete nodeMetadata.runDataRepetition;
        delete nodeMetadata.runDataRepetitionSource;
        delete nodeMetadata.loopPayloadRevision;
      }
      delete nodeMetadata.agentToolInvocation;
      nodeMetadata.runData = next;
      if (loopRepetition && isLoopNode(state, nodeId)) {
        const count = getLoopsCount(next);
        if (count !== undefined && count >= 0) {
          const clampedPage = count === 0 ? 0 : Math.min(Math.max(0, nodeMetadata.runIndex ?? 0), count - 1);
          if ((nodeMetadata.runIndex ?? 0) !== clampedPage) {
            selectRunPage(nodeMetadata, clampedPage);
            resetDescendantLoopRunIndices(state, nodeId);
          }
        }
      }
    },
    clearAllRepetitionRunData: (state: WorkflowState) => {
      for (const node of Object.values(state.nodesMetadata)) {
        delete node.pendingBuiltInTool;
        if (node.agentRepetitionIdentity) {
          delete node.agentRepetitionIdentity;
          delete node.agentToolInvocation;
          delete node.toolRunData;
          delete node.toolRunIndex;
        }
        // Preserve run data for root nodes, except when they are agent condition subgraphs and their children.
        // This is because root nodes typically represent the main workflow and their run data is needed for display for a2a agents
        if (shouldClearNodeRunData(node)) {
          delete node.runData;
          delete node.runDataRepetition;
          delete node.runDataRepetitionSource;
          delete node.loopPayloadRevision;
          delete node.runIndex;
        }
      }
    },
    setSubgraphRunData: (
      state: WorkflowState,
      action: PayloadAction<{ nodeId: string; runData: LogicAppsV2.RunRepetition[]; agentRepetitionIdentity?: string }>
    ) => {
      const { nodeId, runData, agentRepetitionIdentity } = action.payload;
      const nodeMetadata = getRecordEntry(state.nodesMetadata, nodeId);
      if (!nodeMetadata) {
        return;
      }
      const subgraph = runData.reduce((acc, run) => {
        const nodeId = run.name;
        acc[nodeId] = run.properties;
        return acc;
      }, {} as any);
      nodeMetadata.subgraphRunData = subgraph;
      if (agentRepetitionIdentity) {
        nodeMetadata.subgraphRunDataIdentity = agentRepetitionIdentity;
      } else {
        delete nodeMetadata.subgraphRunDataIdentity;
      }
    },
    setRunDataInputOutputs: (
      state: WorkflowState,
      action: PayloadAction<{ nodeId: string; inputs: BoundParameters; outputs: BoundParameters }>
    ) => {
      const { nodeId, inputs, outputs } = action.payload;
      const nodeMetadata = getRecordEntry(state.nodesMetadata, nodeId);
      if (!nodeMetadata) {
        return;
      }
      const nodeRunData = {
        ...nodeMetadata.runData,
        inputs: inputs,
        outputs: outputs,
      };
      nodeMetadata.runData = nodeRunData as LogicAppsV2.WorkflowRunAction;
    },
    setTimelineRepetitionIndex: (state: WorkflowState, action: PayloadAction<number>) => {
      state.timelineRepetitionIndex = action.payload;
    },
    setTimelineRepetitionArray: (state: WorkflowState, action: PayloadAction<string[][]>) => {
      state.timelineRepetitionArray = action.payload;
    },
    addSwitchCase: (state: WorkflowState, action: PayloadAction<{ caseId: string; graphId: string }>) => {
      if (!state.graph) {
        return; // log exception
      }
      const { caseId, graphId } = action.payload;
      const node = getWorkflowNodeFromGraphState(state, graphId);
      if (!node) {
        throw new Error('node not set');
      }
      addSwitchCaseToWorkflow(caseId, node, state.nodesMetadata, state);

      LoggerService().log({
        level: LogEntryLevel.Verbose,
        area: 'Designer:Workflow Slice',
        message: action.type,
        args: [action.payload],
      });
    },
    addAgentTool: (state: WorkflowState, action: PayloadAction<{ toolId: string; graphId: string }>) => {
      if (!state.graph) {
        return; // log exception
      }
      const { toolId, graphId } = action.payload;
      const node = getWorkflowNodeFromGraphState(state, graphId);
      if (!node) {
        throw new Error('node not set');
      }
      addAgentToolToWorkflow(toolId, node, state.nodesMetadata, state);

      LoggerService().log({
        level: LogEntryLevel.Verbose,
        area: 'Designer:Workflow Slice',
        message: action.type,
        args: [action.payload],
      });
    },
    addMcpServer: (state: WorkflowState, action: PayloadAction<AddNodePayload>) => {
      if (!state.graph) {
        return; // log exception
      }
      const { relationshipIds, nodeId, operation } = action.payload;
      const agentNode = getWorkflowNodeFromGraphState(state, relationshipIds?.graphId);
      if (!agentNode) {
        throw new Error('Agent node not found');
      }

      addMcpServerToWorkflow(nodeId, agentNode, state.nodesMetadata, state, operation);

      LoggerService().log({
        level: LogEntryLevel.Verbose,
        area: 'Designer:Workflow Slice',
        message: 'New Simple Agent Tool Node Added',
        args: [action.payload],
      });
    },
    discardAllChanges: (_state: WorkflowState) => {
      // Will implement later, currently here to test host dispatch
      LoggerService().log({
        message: 'Changes Discarded',
        level: LogEntryLevel.Verbose,
        area: 'workflowSlice.ts',
      });
    },
    removeRunAfter: (state: WorkflowState, action: PayloadAction<{ childOperationId: string; parentOperationId: string }>) => {
      const { childOperationId, parentOperationId } = action.payload;
      const childOperation: LogicAppsV2.ActionDefinition | undefined = getRecordEntry(state.operations, childOperationId);
      if (!childOperation) {
        return;
      }
      delete childOperation.runAfter?.[parentOperationId];

      // If there is only the trigger node left, set to empty object
      const allowRunAfterTrigger = isA2AWorkflow(state);
      if (!allowRunAfterTrigger && Object.keys(childOperation.runAfter ?? {}).length === 1) {
        const triggerNodeId = Object.entries(state.nodesMetadata).find(([_, node]) => node?.isTrigger ?? false)?.[0];
        if (Object.keys(childOperation.runAfter ?? {})[0] === triggerNodeId) {
          childOperation.runAfter = {};
        }
      }

      const graphPath: string[] = [];
      let operationGraph = getRecordEntry(state.nodesMetadata, childOperationId);

      while (operationGraph && !equals(operationGraph?.graphId, 'root')) {
        graphPath.push(operationGraph.graphId);
        operationGraph = getRecordEntry(state.nodesMetadata, operationGraph?.graphId);
      }
      let graph = state.graph;
      for (const id of graphPath.reverse()) {
        graph = graph?.children?.find((x) => x.id === id) ?? null;
      }
      if (!graph) {
        return;
      }
      graph.edges = graph.edges?.filter((x) => x.source !== parentOperationId || x.target !== childOperationId) ?? [];
    },
    addRunAfter: (state: WorkflowState, action: PayloadAction<{ childOperationId: string; parentOperationId: string }>) => {
      const { childOperationId, parentOperationId } = action.payload;
      const parentOperation = getRecordEntry(state.operations, parentOperationId);
      const childOperation: LogicAppsV2.ActionDefinition | undefined = getRecordEntry(state.operations, childOperationId);
      if (!parentOperation || !childOperation) {
        return;
      }

      // If there was an existing run after and the parent operation is in it, do nothing
      if (childOperation.runAfter?.[parentOperationId]) {
        return;
      }

      // If there is no existing run after, it was running after the trigger
      // We need to add a dummy trigger node to populate the settings object and flag validation
      const allowRunAfterTrigger = isA2AWorkflow(state);
      if (!allowRunAfterTrigger && Object.keys(childOperation.runAfter ?? {}).length === 0) {
        const triggerNodeId = Object.entries(state.nodesMetadata).find(([_, node]) => node?.isTrigger ?? false)?.[0] ?? '';
        childOperation.runAfter = { [triggerNodeId]: [RUN_AFTER_STATUS.SUCCEEDED] };
      }

      if (!childOperation.runAfter) {
        childOperation.runAfter = {};
      }
      childOperation.runAfter[parentOperationId] = [RUN_AFTER_STATUS.SUCCEEDED];

      // Check if it only contains the trigger node, if so, set to empty object
      if (!allowRunAfterTrigger && Object.keys(childOperation.runAfter ?? {}).length === 1) {
        const triggerNodeId = Object.entries(state.nodesMetadata).find(([_, node]) => node?.isTrigger ?? false)?.[0];
        if (Object.keys(childOperation.runAfter ?? {})[0] === triggerNodeId) {
          childOperation.runAfter = {};
        }
      }

      const graphPath: string[] = [];
      let operationGraph = getRecordEntry(state.nodesMetadata, childOperationId);

      while (operationGraph && !equals(operationGraph.graphId, 'root')) {
        graphPath.push(operationGraph.graphId);
        operationGraph = state.nodesMetadata[operationGraph.graphId];
      }
      let graph = state.graph;
      for (const id of graphPath.reverse()) {
        graph = graph?.children?.find((x) => x.id === id) ?? null;
      }

      if (graph?.edges?.some((edge) => edge.source === parentOperationId && edge.target === childOperationId)) {
        // Edge already exists, no need to add it again
        return;
      }

      graph?.edges?.push(createWorkflowEdge(parentOperationId, childOperationId));
    },
    updateRunAfter: (
      state: WorkflowState,
      action: PayloadAction<{ childOperation: string; parentOperation: string; statuses: string[] }>
    ) => {
      const childOperation = getRecordEntry(state.operations, action.payload.childOperation) as LogicAppsV2.ActionDefinition;
      if (!childOperation) {
        return;
      }
      if (!childOperation.runAfter) {
        childOperation.runAfter = {};
      }
      childOperation.runAfter[action.payload.parentOperation] = action.payload.statuses;
    },
    addHandoffMetadata: (state: WorkflowState, action: PayloadAction<{ sourceId: string; toolId: string; targetId: string }>) => {
      const { sourceId, toolId, targetId } = action.payload;
      const sourceOperation = getRecordEntry(state.nodesMetadata, sourceId);
      if (!sourceOperation) {
        return;
      }
      const currentHandoffs = (sourceOperation as any)?.handoffs ?? {};
      currentHandoffs[toolId] = targetId;
      (sourceOperation as any).handoffs = currentHandoffs;
    },
    removeHandoffMetadata: (state: WorkflowState, action: PayloadAction<{ sourceId: string; toolId?: string; targetId?: string }>) => {
      const { sourceId, toolId, targetId } = action.payload;
      const sourceMetadata = getRecordEntry(state.nodesMetadata, sourceId);
      if (!sourceMetadata) {
        return;
      }
      const currentHandoffs = (sourceMetadata as any)?.handoffs ?? {};
      if (toolId) {
        delete currentHandoffs[toolId];
      } else if (targetId) {
        for (const [toolId, handoffTargetId] of Object.entries(currentHandoffs)) {
          if (handoffTargetId === targetId) {
            delete currentHandoffs[toolId];
          }
        }
      }
      (sourceMetadata as any).handoffs = currentHandoffs;
    },
    replaceId: (state: WorkflowState, action: PayloadAction<{ originalId: string; newId: string }>) => {
      const { originalId, newId } = action.payload;
      const normalizedId = transformOperationTitle(newId);
      if (originalId === normalizedId) {
        delete state.idReplacements[originalId];
      } else {
        state.idReplacements[originalId] = normalizedId;
      }
    },
    setIsWorkflowDirty: (state: WorkflowState, action: PayloadAction<boolean>) => {
      state.isDirty = action.payload;
      if (action.payload) {
        state.changeCount += 1;
      }
    },
    setHostErrorMessages: (state, action: PayloadAction<{ level: MessageLevel; errorMessages: ErrorMessage[] | undefined }>) => {
      if (!action.payload.errorMessages) {
        delete state.hostData.errorMessages[action.payload.level];
        return;
      }
      state.hostData.errorMessages[action.payload.level] = action.payload.errorMessages;
    },
    setFlowErrors: (state, action: PayloadAction<{ flowErrors: Record<string, string[]> }>) => {
      state.flowErrors = action.payload.flowErrors;
    },
    setCopilotModifiedNodeIds: (state, action: PayloadAction<string[]>) => {
      const nodeIds: Record<string, boolean> = {};
      for (const nodeId of action.payload) {
        nodeIds[nodeId] = true;
      }
      state.copilotModifiedNodeIds = nodeIds;
    },
    clearCopilotModifiedNodeIds: (state) => {
      state.copilotModifiedNodeIds = {};
    },
  },
  extraReducers: (builder) => {
    // Add reducers for additional action types here, and handle loading state as needed
    builder.addCase(initializeGraphState.fulfilled, (state, action) => {
      // If the workflow was switched to a multi-trigger definition while this thunk was still in
      // flight (e.g. code view <-> designer view without a workflowId change), the effect that
      // dispatched it has already reset state and marked the workflow unsupported. Drop this now-stale
      // result instead of repopulating graph/operations/nodesMetadata for the previous workflow.
      if (state.hasUnsupportedMultipleTriggers) {
        return;
      }
      const { deserializedWorkflow, originalDefinition } = action.payload;
      state.originalDefinition = originalDefinition;
      state.graph = deserializedWorkflow.graph;
      state.operations = deserializedWorkflow.actionData;
      state.nodesMetadata = deserializedWorkflow.nodesMetadata;
      state.idReplacements = {};
    });
    // Defense-in-depth: BJSWorkflowProvider checks for multiple triggers before dispatching this thunk,
    // so this should be unreachable in the normal designer flow. Kept as a safety net for any other
    // caller of initializeGraphState that has not yet added the same pre-check.
    builder.addCase(initializeGraphState.rejected, (state, action) => {
      if ((action.error as { code?: string } | undefined)?.code === UnsupportedExceptionCode.RENDER_MULTIPLE_TRIGGERS) {
        state.hasUnsupportedMultipleTriggers = true;
      }
    });
    builder.addCase(updateNodeParameters, (state, action) => {
      if (action.payload.isUserAction) {
        state.isDirty = true;
        state.changeCount += 1;
      }
    });
    builder.addCase(resetWorkflowState, (state) => ({
      ...initialWorkflowState,
      copilotModifiedNodeIds: state.copilotModifiedNodeIds,
    }));
    builder.addCase(initializeInputsOutputsBinding.fulfilled, (state, action) => {
      const { nodeId, inputs, outputs } = action.payload;
      const loopRepetition = action.meta?.arg?.loopRepetition;
      const loopPayloadRevision = action.meta?.arg?.loopPayloadRevision;
      const nodeMetadata = getRecordEntry(state.nodesMetadata, nodeId);
      if (!nodeMetadata) {
        return;
      }
      if (
        loopRepetition &&
        (!isSameLoopRepetition(getLoopRepetition(state, nodeId), loopRepetition) ||
          !isSameLoopRepetition(nodeMetadata.runDataRepetition, loopRepetition) ||
          !loopPayloadRevision ||
          nodeMetadata.loopPayloadRevision !== loopPayloadRevision)
      ) {
        return;
      }
      const existingInputs = nodeMetadata.runData?.inputs;
      const existingOutputs = nodeMetadata.runData?.outputs;

      // Only preserve existing inputs/outputs when they have content
      // (e.g., for built-in tools that already have their data from fetchBuiltInToolRunData).
      // For regular actions, empty {} is a valid result and should be written.
      const hasNewInputs = inputs && Object.keys(inputs).length > 0;
      const hasNewOutputs = outputs && Object.keys(outputs).length > 0;
      const hasExistingInputs = existingInputs && Object.keys(existingInputs).length > 0;
      const hasExistingOutputs = existingOutputs && Object.keys(existingOutputs).length > 0;

      const nodeRunData = {
        ...nodeMetadata.runData,
        inputs: hasNewInputs || !hasExistingInputs ? inputs : existingInputs,
        outputs: hasNewOutputs || !hasExistingOutputs ? outputs : existingOutputs,
      };
      nodeMetadata.runData = nodeRunData as LogicAppsV2.WorkflowRunAction;
    });
    builder.addCase(fetchBuiltInToolRunData.pending, (state, action) => {
      const { agentNodeId, toolNodeId, runId, agentToolInvocation } = action.meta.arg;
      if (
        !agentToolInvocation ||
        state.runInstance?.id !== runId ||
        getSelectedAgentRepetitionIdentity(state, agentNodeId) !== agentToolInvocation.agentRepetitionIdentity
      ) {
        return;
      }
      const node = getRecordEntry(state.nodesMetadata, toolNodeId);
      if (node?.agentRepetitionIdentity === agentToolInvocation.agentRepetitionIdentity) {
        selectRunPage(node, clampToolPage(agentToolInvocation.page, node.runData?.repetitionCount));
        return;
      }
      // Don't replace admitted tool details until the new Agent repetition is admitted.
      const agent = getRecordEntry(state.nodesMetadata, agentNodeId);
      if (agent) {
        agent.pendingBuiltInTool = { toolNodeId, invocation: agentToolInvocation, requestId: action.meta.requestId };
      }
    });
    builder.addCase(fetchBuiltInToolRunData.fulfilled, (state, action) => {
      if (!action.payload) {
        return; // No action-level result exists for this scoped page yet.
      }
      const { toolNodeId, inputsLink, outputsLink, inputs, outputs, startTime, endTime, status, correlation } = action.payload;
      const runData = { inputsLink, outputsLink, inputs, outputs, startTime, endTime, status, correlation };
      const { agentNodeId, runId, agentToolInvocation } = action.meta?.arg ?? {};
      if (agentToolInvocation) {
        if (
          state.runInstance?.id !== runId ||
          getSelectedAgentRepetitionIdentity(state, agentNodeId) !== agentToolInvocation.agentRepetitionIdentity
        ) {
          return;
        }
        const pending = getRecordEntry(state.nodesMetadata, agentNodeId)?.pendingBuiltInTool;
        if (pending?.requestId === action.meta.requestId) {
          pending.runData = runData;
          return;
        }
        const node = getRecordEntry(state.nodesMetadata, toolNodeId);
        if (node) {
          setToolInvocationRunData(node, agentToolInvocation, runData);
        }
        return;
      }

      // Create nodesMetadata entry if it doesn't exist (for built-in tools like code_interpreter)
      if (!state.nodesMetadata[toolNodeId]) {
        state.nodesMetadata[toolNodeId] = {} as NodeMetadata;
      }

      state.nodesMetadata[toolNodeId].runData = {
        ...state.nodesMetadata[toolNodeId].runData,
        ...runData,
      } as LogicAppsV2.WorkflowRunAction;
    });
    builder.addCase(setStateAfterUndoRedo, (_, action: PayloadAction<UndoRedoPartialRootState>) => action.payload.workflow);
    builder.addCase(updateNodeSettings, (state, action: PayloadAction<AddSettingsPayload>) => {
      const { ignoreDirty = false } = action.payload;
      if (!ignoreDirty) {
        state.isDirty = true;
        state.changeCount += 1;
      }
    });
    builder.addMatcher(
      isAnyOf(
        addNode,
        moveNode,
        deleteNode,
        addSwitchCase,
        deleteSwitchCase,
        addAgentTool,
        addMcpServer,
        addImplicitForeachNode,
        wrapNodesInScope,
        pasteScopeNode,
        setNodeDescription,
        replaceOperationDefinition,
        reparentCompareNode,
        updateRunAfter,
        removeRunAfter,
        addRunAfter,
        replaceId,
        updateStaticResults,
        updateParameterConditionalVisibility
      ),
      (state) => {
        state.isDirty = true;
        state.changeCount += 1;
      }
    );
  },
});

// Action creators are generated for each case reducer function
export const {
  initWorkflowSpec,
  setWorkflowKind,
  setRunInstance,
  setHasUnsupportedMultipleTriggers,
  addNode,
  addImplicitForeachNode,
  wrapNodesInScope,
  pasteNode,
  pasteScopeNode,
  moveNode,
  deleteNode,
  replaceTriggerNode,
  deleteSwitchCase,
  deleteAgentTool,
  deleteMcpServer,
  updateNodeSizes,
  setNodeDescription,
  replaceOperationDefinition,
  syncCompareDisplayEdges,
  reparentCompareNode,
  toggleCollapsedGraphId,
  addSwitchCase,
  addAgentTool,
  addMcpServer,
  discardAllChanges,
  updateRunAfter,
  addRunAfter,
  removeRunAfter,
  addHandoffMetadata,
  removeHandoffMetadata,
  setTimelineRepetitionIndex,
  setTimelineRepetitionArray,
  clearFocusNode,
  setFocusNode,
  setCollapsedGraphIds,
  collapseGraphsToShowNode,
  replaceId,
  setRunIndex,
  setToolRunIndex,
  setRepetitionRunData,
  clearAllRepetitionRunData,
  setSubgraphRunData,
  setIsWorkflowDirty,
  setHostErrorMessages,
  setFlowErrors,
  setRunDataInputOutputs,
  toggleCollapsedActionId,
  expandCollapsedAction,
  clearFocusCollapsedNode,
  updateAgenticGraph,
  updateAgenticMetadata,
  setFocusElement,
  clearFocusElement,
  setCopilotModifiedNodeIds,
  clearCopilotModifiedNodeIds,
} = workflowSlice.actions;

export default workflowSlice.reducer;
