import commonConstants from '../../../common/constants';
import type { WorkflowEdge, WorkflowNode } from '../../parsers/models/workflowNode';
import type { RootState } from '../../store';
import { createWorkflowEdge, getAllParentsForNode } from '../../utils/graph';
import type { LoopRepetition, NodesMetadata, Operations, WorkflowState } from './workflowInterfaces';
import { getWorkflowNodeFromGraphState, getWorkflowGraphPath, buildNodeIndex } from './workflowGraphTraversal';
import type { LogicAppsV2 } from '@microsoft/logic-apps-shared';
import {
  containsIdTag,
  labelCase,
  WORKFLOW_NODE_TYPES,
  WORKFLOW_EDGE_TYPES,
  getRecordEntry,
  SUBGRAPH_TYPES,
  equals,
  isBuiltInAgentTool,
} from '@microsoft/logic-apps-shared';
import { createSelector } from '@reduxjs/toolkit';
import { useMemo } from 'react';
import { shallowEqual, useSelector } from 'react-redux';
import Queue from 'yocto-queue';
import type {} from 'reselect';
import type {} from '@tanstack/react-query';
import { collapseFlowTree, isSingleHandoffAction } from './helper';
import { useEdges } from '@xyflow/react';
import { ErrorLevel } from '../operation/errorLevel';
import type { OperationMetadataState } from '../operation/operationMetadataSlice';
import { getAgentRepetitionIdentity, getLoopRepetition, getScopeRepetitionName, isSameLoopRepetition } from '../../utils/loopRepetitions';
import { isNodeRemovedInCompare, projectCompareOverlayGraph } from '../../utils/compare';

export const getWorkflowState = (state: RootState): WorkflowState => state.workflow;
const getOperationsState = (state: RootState): OperationMetadataState => state.operations;

export const selectEffectiveCompareOverlay = createSelector(
  [
    (state: RootState) => state.workflow?.graph,
    (state: RootState) => state.workflow?.nodesMetadata,
    (state: RootState) => state.compare?.isCompareView,
    (state: RootState) => state.compare?.baselineDeserialized?.graph,
    (state: RootState) => state.compare?.baselineDeserialized?.nodesMetadata,
    (state: RootState) => Boolean(state.compare?.isCompareView) && !state.designerOptions?.readOnly,
  ],
  (graph, nodesMetadata, isCompareView, baselineGraph, baselineNodesMetadata, preserveDraftPlaceholderTrigger) => {
    if (!isCompareView || !graph || !baselineGraph || !baselineNodesMetadata) {
      return undefined;
    }
    return projectCompareOverlayGraph(
      { graph, nodesMetadata },
      { graph: baselineGraph, nodesMetadata: baselineNodesMetadata },
      { preserveDraftPlaceholderTrigger }
    );
  }
);

export const selectEffectiveWorkflowGraph = createSelector(
  [selectEffectiveCompareOverlay, (state: RootState) => state.workflow?.graph],
  (overlay, graph) => overlay?.graph ?? graph
);

export const selectEffectiveOperations = createSelector(
  [
    (state: RootState) => state.workflow?.operations,
    (state: RootState) => state.workflow?.nodesMetadata,
    (state: RootState) => state.compare?.isCompareView,
    (state: RootState) => state.compare?.baselineDeserialized?.actionData,
    (state: RootState) => state.compare?.baselineDeserialized?.nodesMetadata,
    (state: RootState) => Boolean(state.compare?.isCompareView) && !state.designerOptions?.readOnly,
  ],
  (operations, nodesMetadata, isCompareView, baselineActionData, baselineNodesMetadata, preserveDraftPlaceholderTrigger) => {
    if (!isCompareView || !baselineActionData) {
      return operations;
    }
    const merged: Operations = {
      ...baselineActionData,
      ...operations,
    };
    const draftHasRealTrigger = Object.entries(nodesMetadata ?? {}).some(
      ([id, meta]) => meta?.isTrigger && id !== commonConstants.NODE.TYPE.PLACEHOLDER_TRIGGER
    );
    const baselineHasRealTrigger = Object.entries(baselineNodesMetadata ?? {}).some(
      ([id, meta]) => meta?.isTrigger && id !== commonConstants.NODE.TYPE.PLACEHOLDER_TRIGGER
    );
    if (draftHasRealTrigger || (baselineHasRealTrigger && !preserveDraftPlaceholderTrigger)) {
      delete merged[commonConstants.NODE.TYPE.PLACEHOLDER_TRIGGER];
    }
    return merged;
  }
);

export const selectEffectiveNodesMetadata = createSelector(
  [selectEffectiveCompareOverlay, (state: RootState) => state.workflow?.nodesMetadata],
  (overlay, nodesMetadata) => overlay?.nodesMetadata ?? nodesMetadata
);

export const useOperationsForLayout = () => useSelector(selectEffectiveOperations);

export const getWorkflowAndOperationState = (state: RootState): { workflow: WorkflowState; operations: OperationMetadataState } => {
  return {
    workflow: state.workflow,
    operations: state.operations,
  };
};

export const useNodeDisplayName = (id?: string) =>
  useSelector(
    useMemo(
      () => createSelector(getWorkflowState, (state: WorkflowState) => labelCase(getRecordEntry(state.idReplacements, id) ?? id ?? '')),
      [id]
    )
  );

export const useNodeReplacedId = (id?: string) =>
  useSelector(useMemo(() => createSelector(getWorkflowState, (state: WorkflowState) => getRecordEntry(state.idReplacements, id)), [id]));

const selectReplacedIds = createSelector(getWorkflowState, (state: WorkflowState) => state.idReplacements);

export const useReplacedIds = () => useSelector(selectReplacedIds);

export const useNodeMetadata = (id?: string) =>
  useSelector(useMemo(() => createSelector(selectEffectiveNodesMetadata, (nodesMetadata) => getRecordEntry(nodesMetadata, id)), [id]));

export const useActionMetadata = (id?: string) =>
  useSelector(useMemo(() => createSelector(selectEffectiveOperations, (operations) => getRecordEntry(operations, id)), [id]));

export const useNodeDescription = (id: string) =>
  useSelector(useMemo(() => createSelector(selectEffectiveOperations, (operations) => getRecordEntry(operations, id)?.description), [id]));

export const useShouldNodeFocus = (id: string, canvasNodeId = id) =>
  useSelector(
    useMemo(
      () =>
        createSelector(
          getWorkflowState,
          (state: WorkflowState) => state.focusedCanvasNodeId === id || state.focusedCanvasNodeId === canvasNodeId
        ),
      [id, canvasNodeId]
    )
  );

const selectFocusElement = createSelector(getWorkflowState, (state: WorkflowState) => state.focusElement);

export const useFocusElement = () => useSelector(selectFocusElement);

const selectIsWorkflowDirty = createSelector(getWorkflowState, (state: WorkflowState) => state.isDirty);

export const useIsWorkflowDirty = () => useSelector(selectIsWorkflowDirty);

export const useIsCopilotModifiedNode = (nodeId: string) =>
  useSelector(
    useMemo(() => createSelector(getWorkflowState, (state: WorkflowState) => !!state.copilotModifiedNodeIds?.[nodeId]), [nodeId])
  );

const selectWorkflowChangeCount = createSelector(getWorkflowState, (state: WorkflowState) => state.changeCount);

export const useWorkflowChangeCount = () => useSelector(selectWorkflowChangeCount);

const selectTimelineRepetitionIndex = createSelector(getWorkflowState, (state: WorkflowState) => state.timelineRepetitionIndex);

export const useTimelineRepetitionIndex = () => useSelector(selectTimelineRepetitionIndex);

const selectTimelineRepetitionArray = createSelector(getWorkflowState, (state: WorkflowState) => state.timelineRepetitionArray);

export const useTimelineRepetitionArray = () => useSelector(selectTimelineRepetitionArray);

export const useActionTimelineRepetitionCount = (actionId: string, index: number) =>
  useSelector(
    useMemo(
      () =>
        createSelector(getWorkflowState, (state: WorkflowState) => {
          const timelineRepetitionArray = state.timelineRepetitionArray;
          // For each timeline repetition up to the current one, add the count of action IDs that match the actionId
          let count = 0;
          for (let i = 0; i <= index; i++) {
            if (timelineRepetitionArray[i]) {
              count += timelineRepetitionArray[i].filter((id) => id === actionId).length;
            }
          }
          return count;
        }),
      [actionId, index]
    )
  );

export const useIsActionInSelectedTimelineRepetition = (actionId: string) =>
  useSelector(
    useMemo(
      () =>
        createSelector(getWorkflowState, (state: WorkflowState) => {
          if (!equals(state.workflowKind, 'agent')) {
            return true; // For non-agent workflows, always return true
          }
          const selectedTransitionActions = state.timelineRepetitionArray[state.timelineRepetitionIndex];
          return selectedTransitionActions ? selectedTransitionActions.includes(actionId) : false;
        }),
      [actionId]
    )
  );

const selectIsEverythingExpanded = createSelector(getWorkflowState, (data) => {
  const collapsedIds = data.collapsedGraphIds;
  const collapsedActionsIds = data.collapsedActionIds;
  const numberOfCollapsedGraphs = Object.keys(collapsedIds ?? {}).filter((id) => collapsedIds[id]).length;
  const numberOfCollapsedActions = Object.keys(collapsedActionsIds ?? {}).length;
  return numberOfCollapsedGraphs === 0 && numberOfCollapsedActions === 0;
});

export const useIsEverythingExpanded = () => useSelector(selectIsEverythingExpanded);

const selectWorkflowGraph = createSelector(getWorkflowState, (state: WorkflowState) => state.graph);

export const useWorkflowGraph = () => useSelector(selectWorkflowGraph);

const getHandoffAdjustedGraph = createSelector(
  [selectEffectiveWorkflowGraph, selectEffectiveOperations, getOperationsState, (state: RootState) => state.compare],
  (graph, workflowOperations, operationsState, compareState) => {
    if (!graph) {
      return undefined;
    }
    return handoffToolAdjustment(graph, workflowOperations, operationsState, compareState?.beforeInputParameters);
  }
);

const getCollapsedGraphBase = createSelector(
  [
    getHandoffAdjustedGraph,
    (state: RootState) => state.workflow.collapsedGraphIds,
    (state: RootState) => state.workflow.collapsedActionIds,
  ],
  (graph, collapsedIds, collapsedActionIds) => {
    if (!graph) {
      return undefined;
    }

    const hasCollapsedGraphs = Object.keys(collapsedIds).length > 0;
    const hasCollapsedActions = Object.keys(collapsedActionIds).length > 0;

    if (!hasCollapsedGraphs && !hasCollapsedActions) {
      return graph;
    }

    let result = graph;

    if (hasCollapsedActions) {
      result = collapseFlowTree(result, collapsedActionIds).graph;
    }

    if (hasCollapsedGraphs) {
      result = {
        ...result,
        children: reduceCollapsed((node: WorkflowNode) => getRecordEntry(collapsedIds, node.id))(result.children ?? []),
      };
    }

    return result;
  },
  {
    memoizeOptions: {
      maxSize: 5,
    },
  }
);

export const useRootWorkflowGraphForLayout = () => useSelector(getCollapsedGraphBase);

const getCollapsedMappingBase = createSelector(
  [selectEffectiveWorkflowGraph, (state: RootState) => state.workflow.collapsedActionIds],
  (graph, collapsedActionIds) => {
    if (!graph) {
      return {};
    }
    return collapseFlowTree(graph, collapsedActionIds).collapsedMapping;
  },
  {
    memoizeOptions: {
      maxSize: 5,
    },
  }
);

export const useCollapsedMapping = () => useSelector(getCollapsedMappingBase);

const nonfilteredNodeTypes = [WORKFLOW_NODE_TYPES.SCOPE_CARD_NODE, WORKFLOW_NODE_TYPES.SUBGRAPH_CARD_NODE];
const filterOutGraphChildren = (children: WorkflowNode[]) => children?.filter((child) => nonfilteredNodeTypes.includes(child.type));
const reduceCollapsed =
  (condition: (arg0: WorkflowNode) => any) =>
  (nodes: WorkflowNode[]): any => {
    return nodes.reduce((acc: any, child: WorkflowNode) => {
      const shouldFilter = condition(child);
      if (!shouldFilter) {
        const reducedChildren = child.children ? { children: reduceCollapsed(condition)(child.children) } : {};
        acc.push({ ...child, ...reducedChildren });
        return acc;
      }

      const filteredChildren = filterOutGraphChildren(child.children ?? []);
      const filteredEdges =
        filteredChildren.length === 2
          ? [createWorkflowEdge(filteredChildren[0]?.id, filteredChildren[1]?.id, WORKFLOW_EDGE_TYPES.HIDDEN_EDGE)]
          : [];
      acc.push({
        ...child,
        ...{ children: filteredChildren, edges: filteredEdges },
      });
      return acc;
    }, []);
  };

const handoffToolAdjustment = (
  graph: WorkflowNode,
  operations: WorkflowState['operations'],
  operationsState: OperationMetadataState,
  beforeInputParameters?: OperationMetadataState['inputParameters']
): WorkflowNode => {
  const edges = [...(graph.edges ?? [])];
  let edgeIds: Set<string> | undefined;
  const handoffPairs = new Set(
    edges.filter((edge) => edge.type === WORKFLOW_EDGE_TYPES.HANDOFF_EDGE).map((edge) => JSON.stringify([edge.source, edge.target]))
  );

  // Iterate over graph, if any agent action tools only have a single handoff action, log it
  const handoffToolIds: string[] = [];
  for (const child of graph.children ?? []) {
    if (equals(operations[child.id]?.type, commonConstants.NODE.TYPE.AGENT)) {
      // Check if the agent action has tools with only a handoff action
      const tools = child?.children?.filter((_child) => _child.subGraphLocation === 'tools');
      for (const tool of tools ?? []) {
        const toolActions = tool.children?.filter((child) => child.type === WORKFLOW_NODE_TYPES.OPERATION_NODE) ?? [];
        // If the tool only has a single handoff action, add it to the list to be removed
        if (isSingleHandoffAction(toolActions.map((action) => operations[action.id]))) {
          handoffToolIds.push(tool.id);
        }
        // If the tool has a handoff action at all, add a handoff edge to the graph
        const firstHandoffAction = toolActions.find((action) => equals(operations[action.id]?.type, commonConstants.NODE.TYPE.HANDOFF));
        if (firstHandoffAction) {
          const inputParameters = (
            operationsState?.inputParameters?.[firstHandoffAction.id] ?? beforeInputParameters?.[firstHandoffAction.id]
          )?.parameterGroups?.default?.parameters;
          const handoffTarget = inputParameters?.find((param) => equals(param.parameterName, 'name'))?.value?.[0]?.value ?? '';
          const pair = JSON.stringify([child.id, handoffTarget]);
          if (!handoffPairs.has(pair)) {
            if (!edgeIds) {
              edgeIds = new Set<string>();
              const pending = [graph];
              while (pending.length > 0) {
                const node = pending.pop()!;
                for (const existing of node.edges ?? []) {
                  edgeIds.add(existing.id);
                }
                pending.push(...(node.children ?? []));
              }
            }
            const edge = createWorkflowEdge(child.id, handoffTarget, WORKFLOW_EDGE_TYPES.HANDOFF_EDGE);
            let id = edge.id;
            let suffix = 1;
            while (edgeIds.has(id)) {
              id = `${edge.id}::handoff:${suffix++}`;
            }
            edges.push({ ...edge, id });
            edgeIds.add(id);
            handoffPairs.add(pair);
          }
        }
      }
    }
  }

  if (edges.length !== (graph.edges?.length ?? 0)) {
    graph = { ...graph, edges };
  }

  // Remove handoff tools from graph
  if (handoffToolIds.length > 0) {
    return filterOutNodeIdsRecursive(graph, handoffToolIds);
  }

  return graph;
};

const filterOutNodeIdsRecursive = (node: WorkflowNode, idsToFilter: string[]): WorkflowNode => {
  const filteredEdges = node.edges?.filter((edge) => !idsToFilter.includes(edge.source) && !idsToFilter.includes(edge.target)) ?? [];
  const filteredChildren = (node.children?.filter((child) => !idsToFilter.includes(child.id)) ?? []).map((child) =>
    filterOutNodeIdsRecursive(child, idsToFilter)
  );

  return {
    ...node,
    children: filteredChildren,
    edges: filteredEdges,
  };
};

export const useIsGraphCollapsed = (graphId: string): boolean =>
  useSelector(
    useMemo(
      () => createSelector(getWorkflowState, (state: WorkflowState): boolean => state.collapsedGraphIds?.[graphId] ?? false),
      [graphId]
    )
  );

export const useIsActionCollapsed = (actionId: string): boolean =>
  useSelector(
    useMemo(
      () => createSelector(getWorkflowState, (state: WorkflowState): boolean => state.collapsedActionIds?.[actionId] ?? false),
      [actionId]
    )
  );

export const useGetSwitchOrAgentParentId = (nodeId: string): { parentId?: string; type?: string } | undefined => {
  return useSelector(
    useMemo(
      () =>
        createSelector(selectEffectiveNodesMetadata, (nodesMetadata) => {
          const nodeMetadata = nodesMetadata[nodeId];
          const subgraphType = nodeMetadata?.subgraphType;

          if (subgraphType === SUBGRAPH_TYPES.SWITCH_CASE || subgraphType === SUBGRAPH_TYPES.AGENT_CONDITION) {
            return { parentId: nodeMetadata?.parentNodeId, type: subgraphType };
          }

          return undefined;
        }),
      [nodeId]
    )
  );
};

export const useEdgesBySource = (parentId?: string): WorkflowEdge[] =>
  useSelector(
    useMemo(
      () =>
        createSelector(selectEffectiveWorkflowGraph, (rootGraph) => {
          if (!parentId || !rootGraph) {
            return [];
          }

          const reduceGraph = (graph: WorkflowNode, arr: WorkflowEdge[] = []): WorkflowEdge[] => {
            if (!graph.edges) {
              return arr;
            }
            const edges = graph.edges.filter((x) => x.source === parentId);
            const childEdges = graph.children?.reduce((acc, child) => reduceGraph(child, acc), edges) ?? [];
            return [...arr, ...childEdges];
          };
          return reduceGraph(rootGraph);
        }),
      [parentId]
    )
  );

export { getWorkflowNodeFromGraphState };

export const useNodeEdgeTargets = (nodeId?: string): string[] => {
  const edges = useEdges()
    .filter((edge) => edge.source === nodeId)
    .filter((edge) => !edge.target.includes('-#footer'));
  return edges.map((edge) => edge.target);
};

// Memoized index of all workflow nodes by ID — only rebuilds when effective graph reference changes
const selectNodeIndex = createSelector([selectEffectiveWorkflowGraph], buildNodeIndex);

export const useBranchValidationCount = (branchId: string | undefined) => {
  const selectCount = useMemo(
    () =>
      createSelector(
        [
          (state: RootState) => (branchId === undefined ? undefined : selectNodeIndex(state).get(branchId)),
          (state: RootState) => state.workflow.flowErrors,
          (state: RootState) => state.operations.errors,
          (state: RootState) => state.operations.inputParameters,
          (state: RootState) => state.settings.validationErrors,
        ],
        (branch, flowErrors, operationErrors, inputs, settings) => {
          // Use the unpruned tree so collapse does not hide validation. Ignore synthetic headers/footers
          // and count each real descendant once, even if several validation sources flag it.
          const pending = [...(branch?.children ?? [])];
          let count = 0;
          while (pending.length) {
            const child = pending.pop()!;
            if (child.type === WORKFLOW_NODE_TYPES.HIDDEN_NODE || containsIdTag(child.id)) {
              continue;
            }
            const id = child.id;
            const errors = getRecordEntry(operationErrors, id);
            if (
              getRecordEntry(flowErrors, id)?.length ||
              getRecordEntry(settings, id)?.length ||
              Object.values(errors ?? {}).some((error) => error && error.level !== ErrorLevel.DynamicOutputs) ||
              Object.values(getRecordEntry(inputs, id)?.parameterGroups ?? {}).some(({ parameters }) =>
                parameters.some((parameter) => parameter.validationErrors?.some(Boolean))
              )
            ) {
              count++;
            }
            pending.push(...(child.children ?? []));
          }
          return count;
        }
      ),
    [branchId]
  );
  return useSelector(selectCount);
};

export const useWorkflowNode = (actionId?: string) => {
  return useSelector((state: RootState) => {
    if (!actionId) {
      return undefined;
    }
    return selectNodeIndex(state).get(actionId);
  });
};

export const useIsGraphEmpty = () => {
  return useSelector((state: RootState) => selectEffectiveWorkflowGraph(state)?.children?.length === 0);
};

// A brand-new/empty workflow still contains a placeholder trigger node in `operations`
// (see BJSDeserializer). It is considered "empty" when there are no real triggers and no
// actions, i.e. every operation id is the placeholder trigger (or there are none at all).
const selectIsWorkflowEmpty = createSelector(selectEffectiveOperations, (operations) =>
  Object.keys(operations).every((id) => id === commonConstants.NODE.TYPE.PLACEHOLDER_TRIGGER)
);

export const useIsWorkflowEmpty = (): boolean => useSelector(selectIsWorkflowEmpty);

export const useIsLeafNode = (nodeId: string): boolean => {
  const targets = useNodeEdgeTargets(nodeId);
  return useMemo(() => targets.length === 0, [targets.length]);
};

const selectFlowErrors = createSelector(getWorkflowState, (state: WorkflowState) => state.flowErrors ?? {});

export const useFlowErrors = () => useSelector(selectFlowErrors);

export const useFlowErrorsForNode = (nodeId: string) => {
  return useSelector(useMemo(() => createSelector(getWorkflowState, (state: WorkflowState) => state.flowErrors?.[nodeId] ?? {}), [nodeId]));
};

const selectNodeIds = createSelector(getWorkflowState, (state: WorkflowState) => Object.keys(state.nodesMetadata));

export const useNodeIds = () => useSelector(selectNodeIds);

const selectEffectiveNodeIds = createSelector(selectEffectiveNodesMetadata, (nodesMetadata) => Object.keys(nodesMetadata));

export const useEffectiveNodeIds = () => useSelector(selectEffectiveNodeIds);

// All selectable node ids (triggers, actions, and scopes). Used for "select all".
const selectSelectableNodeIds = createSelector(getWorkflowState, (state: WorkflowState) => Object.keys(state.operations));

export const useAllSelectableNodeIds = () => useSelector(selectSelectableNodeIds);

export const useNewAdditiveSubgraphId = (baseId: string) =>
  useSelector(
    useMemo(
      () =>
        createSelector(getWorkflowState, (state: WorkflowState) => {
          let caseId = baseId;
          let caseCount = 1;
          const idSet = new Set(Object.keys(state.nodesMetadata));

          while (idSet.has(caseId)) {
            caseCount++;
            caseId = `${baseId}_${caseCount}`;
          }
          return caseId;
        }),
      [baseId]
    )
  );

// Gets a list of all root graph children that are connected somehow to the root trigger node
export const useConnectedRootGraphNodeIds = () => {
  const rootTriggerId = useRootTriggerId();
  const rootGraph = useWorkflowGraph();
  const handoffEdges = useHandoffEdges();

  return useMemo(() => {
    const connectedNodeIds = new Set<string>([]);
    const leafIds = [rootTriggerId];
    const edges = rootGraph?.edges?.concat(handoffEdges) ?? [];
    while (leafIds.length > 0) {
      const currentLeafId = leafIds.pop();
      if (connectedNodeIds.has(currentLeafId ?? '')) {
        continue; // Already processed this node
      }
      connectedNodeIds.add(currentLeafId ?? '');
      // Find all edges that start with the current leaf node
      const outgoingEdges = edges.filter((edge) => edge.source === currentLeafId);
      // Add the target nodes of those edges to the leafIds for further processing
      for (const edge of outgoingEdges) {
        // Ignore processed nodes
        if (!connectedNodeIds.has(edge.target)) {
          leafIds.push(edge.target);
        }
      }
    }
    return Array.from(connectedNodeIds);
  }, [rootTriggerId, rootGraph, handoffEdges]);
};

export const useDisconnectedNodes = (): string[] => {
  const rootGraph = useWorkflowGraph();
  const rootGraphNodeIds = useMemo(() => rootGraph?.children?.map((child) => child.id) ?? [], [rootGraph]);
  const connectedRootGraphNodeIds = useConnectedRootGraphNodeIds();

  return useMemo(() => {
    const connectedSet = new Set(connectedRootGraphNodeIds);
    return rootGraphNodeIds.filter((nodeId) => !connectedSet.has(nodeId));
  }, [connectedRootGraphNodeIds, rootGraphNodeIds]);
};

export const useIsDisconnected = (nodeId: string): boolean => {
  const disconnectedNodes = useDisconnectedNodes();
  return useMemo(() => disconnectedNodes.includes(nodeId), [disconnectedNodes, nodeId]);
};

export const useAllGraphParents = (graphId: string): string[] => {
  return useSelector(
    useMemo(
      () =>
        createSelector(selectEffectiveWorkflowGraph, (graph) => {
          if (graph) {
            return getWorkflowGraphPath(graph, graphId);
          }
          return [];
        }),
      [graphId]
    )
  );
};

export const getParentsUncollapseFromGraphState = (
  state: WorkflowState,
  actionId: string,
  graphOverride?: WorkflowNode
): Record<string, boolean> => {
  const collapsedGraphIds = state.collapsedGraphIds;
  const graph = graphOverride ?? state.graph;
  if (graph) {
    const nodeParents = getWorkflowGraphPath(graph, actionId);
    nodeParents.forEach((nodeId) => {
      if (nodeId !== actionId && collapsedGraphIds[nodeId]) {
        collapsedGraphIds[nodeId] = false;
      }
    });
  }
  return collapsedGraphIds;
};

export const useNodeGraphId = (nodeId: string): string =>
  useSelector(
    useMemo(
      () => createSelector(selectEffectiveNodesMetadata, (nodesMetadata) => getRecordEntry(nodesMetadata, nodeId)?.graphId ?? ''),
      [nodeId]
    )
  );

// BFS search for nodeId
const getChildrenOfNodeId = (childrenNodes: string[], nodeId: string, rootNode?: WorkflowNode) => {
  if (!rootNode) {
    return undefined;
  }

  const queue = new Queue<WorkflowNode>();
  queue.enqueue(rootNode);

  while (queue.size > 0) {
    const current = queue.dequeue();
    if (current && current.id === nodeId) {
      return getAllChildren(current, childrenNodes);
    }

    if (current?.children) {
      for (const child of current.children) {
        queue.enqueue(child);
      }
    }
  }

  return undefined;
};

// Adds all childrenIds
const getAllChildren = (currNode: WorkflowNode, childrenNodes: string[]) => {
  if (currNode.children) {
    for (const child of currNode.children) {
      getAllChildren(child, childrenNodes);
    }
  } else if (currNode.type === WORKFLOW_NODE_TYPES.OPERATION_NODE) {
    childrenNodes.push(currNode.id);
  }
};

// given a nodeId, return all operation nodes within if a scope
export const useGetAllOperationNodesWithin = (nodeId: string) => {
  const graphNodes = useSelector(selectEffectiveWorkflowGraph);
  return useMemo(() => {
    const childrenNodes: string[] = [];
    getChildrenOfNodeId(childrenNodes, nodeId, graphNodes ?? undefined);
    return childrenNodes;
  }, [graphNodes, nodeId]);
};

export { getWorkflowGraphPath };

const selectRunInstance = createSelector(getWorkflowState, (state: WorkflowState) => state.runInstance);

export const useRunInstance = (): LogicAppsV2.RunInstanceDefinition | null => useSelector(selectRunInstance);

const selectHasUnsupportedMultipleTriggers = createSelector(
  getWorkflowState,
  (state: WorkflowState) => state.hasUnsupportedMultipleTriggers
);

export const useHasUnsupportedMultipleTriggers = (): boolean => useSelector(selectHasUnsupportedMultipleTriggers);

const selectRunMode = createSelector(getWorkflowState, (state: WorkflowState) => state.runInstance?.properties?.workflow?.mode ?? null);

export const useRunMode = (): string | null => useSelector(selectRunMode);

const selectLoopRepetition = (state: RootState, id: string): LoopRepetition | undefined =>
  state.designerOptions?.useSharedNodeUi && state.designerOptions.isMonitoringView ? getLoopRepetition(state.workflow, id) : undefined;

export const useSelectedLoopRepetition = (id: string): LoopRepetition | undefined =>
  useSelector((state: RootState) => selectLoopRepetition(state, id), shallowEqual);

export const getNodeRunData = (state: WorkflowState, id: string, repetition?: LoopRepetition): NodesMetadata[string]['runData'] => {
  const node = getRecordEntry(state.nodesMetadata, id);
  if (repetition && !isSameLoopRepetition(node?.runDataRepetition, repetition)) {
    return undefined;
  }
  // Keep the previous tool result in state for a return to its cached repetition, but not in the open details panel.
  if (
    node?.agentRepetitionIdentity &&
    isBuiltInAgentTool(id) &&
    node.agentRepetitionIdentity !== getSelectedAgentRepetitionIdentity(state, node.graphId)
  ) {
    return undefined;
  }
  return node?.runData;
};

export const useRunData = (id: string): NodesMetadata[string]['runData'] =>
  useSelector((state: RootState) => getNodeRunData(state.workflow, id, selectLoopRepetition(state, id)));

export const useRetryHistory = (id: string): LogicAppsV2.RetryHistory[] | undefined =>
  useSelector((state: RootState) => {
    const repetition = selectLoopRepetition(state, id);
    return repetition
      ? getNodeRunData(state.workflow, id, repetition)?.retryHistory
      : getRecordEntry(state.workflow.nodesMetadata, id)?.runData?.retryHistory;
  });

export const useToolRunData = (id: string): LogicAppsV2.WorkflowRunAction | LogicAppsV2.WorkflowRunTrigger | undefined =>
  useSelector(
    useMemo(() => createSelector(getWorkflowState, (state: WorkflowState) => getRecordEntry(state.nodesMetadata, id)?.toolRunData), [id])
  );

export const useSubgraphRunData = (id: string): Record<string, { actionResults: LogicAppsV2.WorkflowRunAction[] }> | undefined =>
  useSelector(
    useMemo(
      () => createSelector(getWorkflowState, (state: WorkflowState) => getRecordEntry(state.nodesMetadata, id)?.subgraphRunData),
      [id]
    )
  );

export const useNodesMetadata = (): NodesMetadata => useSelector(selectEffectiveNodesMetadata);

export const getNodesWithGraphId = (graphId: string, nodesMetadata: NodesMetadata): NodesMetadata => {
  return Object.entries(nodesMetadata).reduce((acc, [nodeId, metadata]) => {
    if (metadata.graphId === graphId) {
      acc[nodeId] = metadata;
    }
    return acc;
  }, {} as NodesMetadata);
};

export const useParentRunIndexes = (id: string | undefined): Record<string, number> => {
  return useSelector(
    useMemo(
      () =>
        createSelector(getWorkflowState, (state: WorkflowState) => {
          if (!id) {
            return {};
          }
          const allParents = getAllParentsForNode(id, state.nodesMetadata, true);
          const parents = allParents.filter((x) => {
            const operationType = getRecordEntry(state.operations, x)?.type?.toLowerCase() ?? '';
            return (
              [commonConstants.NODE.TYPE.FOREACH, commonConstants.NODE.TYPE.UNTIL, commonConstants.NODE.TYPE.AGENT].includes(
                operationType
              ) || getRecordEntry(state.nodesMetadata, x)?.subgraphType === SUBGRAPH_TYPES.AGENT_CONDITION
            );
          });
          return parents.reduce((acc: Record<string, number>, parentId) => {
            acc[parentId] = getRecordEntry(state.nodesMetadata, parentId)?.runIndex ?? 0;
            return acc;
          }, {});
        }),
      [id]
    )
  );
};

export const useParentRunIndex = (id: string | undefined): number | undefined => {
  return useSelector(
    useMemo(
      () =>
        createSelector(getWorkflowState, (state: WorkflowState) => {
          if (!id) {
            return undefined;
          }
          const allParents = getAllParentsForNode(id, state.nodesMetadata);
          const parents = allParents.filter((x) => {
            const operationType = getRecordEntry(state.operations, x)?.type?.toLowerCase() ?? '';
            return [commonConstants.NODE.TYPE.FOREACH, commonConstants.NODE.TYPE.UNTIL, commonConstants.NODE.TYPE.AGENT].includes(
              operationType
            );
          });
          return parents.length ? (getRecordEntry(state.nodesMetadata, parents[0])?.runIndex ?? 0) : undefined;
        }),
      [id]
    )
  );
};
export const useRunIndex = (id: string | undefined): number | undefined => {
  return useSelector(
    useMemo(
      () =>
        createSelector(getWorkflowState, (state: WorkflowState) => {
          if (!id) {
            return undefined;
          }
          return getRecordEntry(state.nodesMetadata, id)?.runIndex ?? undefined;
        }),
      [id]
    )
  );
};

export const useToolRunIndex = (id: string | undefined): number | undefined => {
  return useSelector(
    useMemo(
      () =>
        createSelector(getWorkflowState, (state: WorkflowState) => {
          if (!id) {
            return undefined;
          }
          return getRecordEntry(state.nodesMetadata, id)?.toolRunIndex ?? undefined;
        }),
      [id]
    )
  );
};

const getParentNodeId = (nodesMetadata: NodesMetadata, id: string | undefined): string | undefined => {
  const parentId = getRecordEntry(nodesMetadata, id)?.parentNodeId;
  return parentId?.includes('elseActions') || parentId?.includes('actions')
    ? getRecordEntry(nodesMetadata, parentId)?.parentNodeId
    : parentId;
};

export const getSelectedAgentRepetitionIdentity = (state: WorkflowState, agentNodeId: string): string | undefined => {
  const repetitionIndex = getRecordEntry(state.nodesMetadata, agentNodeId)?.runIndex;
  const parentId = getParentNodeId(state.nodesMetadata, agentNodeId);
  return getAgentRepetitionIdentity({
    runId: state.runInstance?.id,
    ownerNodeId: agentNodeId,
    repetitionName: getScopeRepetitionName(repetitionIndex),
    repetitionIndex,
    parentStatus: getRecordEntry(state.nodesMetadata, parentId)?.runData?.status,
  });
};

export const useParentNodeId = (id: string | undefined): string | undefined => {
  return useSelector(
    useMemo(() => createSelector(selectEffectiveNodesMetadata, (nodesMetadata) => getParentNodeId(nodesMetadata, id)), [id])
  );
};

const selectRootTriggerId = createSelector(
  [getWorkflowState, (state: RootState) => state.compare],
  (state: WorkflowState, compareState) => {
    let fallbackTriggerId = '';
    for (const [id, node] of Object.entries(state?.nodesMetadata ?? {})) {
      if (node?.isTrigger ?? false) {
        if (compareState?.isCompareView && isNodeRemovedInCompare(compareState, id)) {
          if (!fallbackTriggerId) {
            fallbackTriggerId = id;
          }
          continue;
        }
        return id;
      }
    }
    if (compareState?.isCompareView && compareState.baselineDeserialized?.nodesMetadata) {
      for (const [id, node] of Object.entries(compareState.baselineDeserialized.nodesMetadata)) {
        if (node?.isTrigger ?? false) {
          return id;
        }
      }
    }
    return fallbackTriggerId;
  }
);

export const useRootTriggerId = (): string => useSelector(selectRootTriggerId);

export const useIsAgentLoop = (id?: string): boolean => {
  return useSelector(
    useMemo(
      () =>
        createSelector(selectEffectiveOperations, (operations) => {
          if (!id) {
            return false;
          }
          const type = getRecordEntry(operations, id)?.type;
          return equals(type, commonConstants.NODE.TYPE.AGENT);
        }),
      [id]
    )
  );
};

export const useIsWithinAgenticLoop = (id?: string): boolean => {
  return useSelector(
    useMemo(
      () =>
        createSelector([selectEffectiveOperations, selectEffectiveNodesMetadata], (operations, nodesMetadata) => {
          let currentId = id;

          while (currentId) {
            const type = getRecordEntry(operations, currentId)?.type;
            if (equals(type, commonConstants.NODE.TYPE.AGENT)) {
              return true;
            }
            const parentId = getRecordEntry(nodesMetadata, currentId)?.parentNodeId;

            if (!parentId) {
              return false;
            }

            currentId = parentId;
          }

          return false;
        }),
      [id]
    )
  );
};

const selectHasUpstreamAgenticLoop = createSelector(
  [getWorkflowState, (_state: RootState, upstreamNodes: string[]) => upstreamNodes],
  (state: WorkflowState, upstreamNodes: string[]) => {
    for (const nodeId of upstreamNodes) {
      const type = getRecordEntry(state.operations, nodeId)?.type;
      if (equals(type, commonConstants.NODE.TYPE.AGENT)) {
        return true;
      }
    }
    return false;
  }
);

export const useHasUpstreamAgenticLoop = (upstreamNodes: string[]): boolean =>
  useSelector((state: RootState) => selectHasUpstreamAgenticLoop(state, upstreamNodes));

export const useAgentOperations = () => {
  const agentOperationsSelector = useMemo(
    () =>
      createSelector(getWorkflowState, (state: WorkflowState) => {
        return Object.entries(state.operations).reduce((acc: string[], [id, node]) => {
          if (equals(node.type, commonConstants.NODE.TYPE.AGENT)) {
            acc.push(id);
          }
          return acc;
        }, []);
      }),
    []
  );
  return useSelector(agentOperationsSelector);
};

export const useUriForAgentChat = (nodeId?: string) =>
  useSelector(
    useMemo(
      () =>
        createSelector(getWorkflowState, (state: WorkflowState) => {
          if (nodeId) {
            const runData = getRecordEntry(state.nodesMetadata, nodeId)?.runData;
            /**
             * Chat input is only enabled when the node is an agent, and is currently running or succeeded,
             * Workflow itself is running,
             * and input channel is configured
             * */
            if (
              equals(state.runInstance?.properties.status ?? '', commonConstants.FLOW_STATUS.RUNNING) &&
              (equals(runData?.status ?? '', commonConstants.FLOW_STATUS.SUCCEEDED) ||
                equals(runData?.status ?? '', commonConstants.FLOW_STATUS.RUNNING))
            ) {
              const operation = getRecordEntry(state.operations, nodeId);
              if (operation) {
                const operationDefinitionAsAgentOperation = operation as LogicAppsV2.AgentAction;
                const allInputChannelKeys = Object.keys(operationDefinitionAsAgentOperation.channels?.in ?? {});
                if (allInputChannelKeys.length > 0) {
                  return `${state.runInstance?.id ?? ''}/agents/${nodeId}/channels/${allInputChannelKeys[0]}`;
                }
              }
            }
          }

          return undefined;
        }),
      [nodeId]
    )
  );

export const useAgentLastOperations = (agentOperations: string[]): Record<string, any> => {
  const lastOperationsSelector = useMemo(
    () =>
      createSelector(getWorkflowState, (state: WorkflowState) => {
        const lastOperationsAgent: Record<string, any> = {};

        for (const agentId of agentOperations) {
          const agentGraph = state.agentsGraph[agentId];

          if (agentGraph) {
            const tools = agentGraph.children?.filter((child: WorkflowNode) => child.subGraphLocation === 'tools');
            const lastOperationTools: Record<string, string> = {};
            for (const tool of tools ?? []) {
              const toolSubgraph = agentGraph.children.find((child: WorkflowNode) => child.id === tool.id);
              const lastOperation = toolSubgraph?.children ? toolSubgraph.children[toolSubgraph.children.length - 1] : undefined;
              lastOperationTools[tool.id] = lastOperation?.id ?? '';
            }

            lastOperationsAgent[agentId] = lastOperationTools;
          }
        }

        return lastOperationsAgent;
      }),
    // Only recreate the selector if agentOperations changes.
    [agentOperations]
  );

  return useSelector(lastOperationsSelector);
};

export const getAgentFromCondition = (state: WorkflowState, nodeId: string): string | undefined => {
  if (!nodeId || state.nodesMetadata[nodeId].subgraphType !== SUBGRAPH_TYPES.AGENT_CONDITION) {
    return undefined;
  }

  return state.nodesMetadata[nodeId].parentNodeId;
};

const selectAllAgentIds = createSelector(getWorkflowState, (state: WorkflowState) => {
  return Object.keys(state.operations).filter((id) => equals(state.operations[id]?.type, commonConstants.NODE.TYPE.AGENT));
});

export const useAllAgentIds = (): string[] => {
  return useSelector(selectAllAgentIds);
};

// These edges are not actually present in the graph, but are used to represent handoffs between agents during graph calculations
const selectHandoffEdges = createSelector([(state: RootState) => state.workflow.nodesMetadata], (nodesMetadata: NodesMetadata) => {
  const handoffEdges: WorkflowEdge[] = [];
  for (const [nodeId, metadata] of Object.entries(nodesMetadata)) {
    for (const agent of Object.values(metadata.handoffs ?? {})) {
      handoffEdges.push(createWorkflowEdge(nodeId, agent, WORKFLOW_EDGE_TYPES.HANDOFF_EDGE));
    }
  }
  return handoffEdges;
});

export const useHandoffEdges = (): WorkflowEdge[] => {
  return useSelector(selectHandoffEdges);
};

export const useHandoffActionsForAgent = (agentId: string): any[] => {
  return useSelector(
    useMemo(
      () =>
        createSelector([getWorkflowState, getOperationsState], (workflowState: WorkflowState, operationsState: OperationMetadataState) => {
          // Check the action is an agent action
          if (!equals(workflowState.operations[agentId]?.type, commonConstants.NODE.TYPE.AGENT)) {
            return [];
          }
          const toolNodeIds = Object.keys(workflowState.nodesMetadata[agentId]?.handoffs ?? {});
          const output: any[] = [];
          for (const toolId of toolNodeIds) {
            // If the tool contains a handoff action, add it to the output
            const toolActionIds = getNodesWithGraphId(toolId, workflowState.nodesMetadata);
            const isSingleAction = Object.keys(toolActionIds).length === 1;
            for (const actionId of Object.keys(toolActionIds)) {
              const action = workflowState.operations[actionId];
              if (equals(action.type, commonConstants.NODE.TYPE.HANDOFF)) {
                const toolDescription =
                  operationsState?.inputParameters?.[toolId]?.parameterGroups?.default?.parameters?.find((param) =>
                    equals(param.parameterName, 'description')
                  )?.value?.[0]?.value ?? '';
                const targetId =
                  operationsState?.inputParameters?.[actionId]?.parameterGroups?.default?.parameters?.find((param) =>
                    equals(param.parameterName, 'name')
                  )?.value?.[0]?.value ?? '';

                const actionData = {
                  id: actionId,
                  toolId,
                  toolDescription,
                  targetId,
                  isSingleAction,
                };
                output.push(actionData);
              }
            }
          }
          return output;
        }),
      [agentId]
    )
  );
};
