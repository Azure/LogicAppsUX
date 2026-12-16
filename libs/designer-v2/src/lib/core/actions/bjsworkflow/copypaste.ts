import { isExpressionConnectionMapping, type ConnectionMapping } from '../../../common/models/workflow';
import {
  getServiceProviderConnectionMapping,
  remapConnectionExpression,
  remapConnectionExpressionValue,
} from '../../utils/connectors/connectionExpression';
import { getTriggerNodeId, setFocusNode, type RootState } from '../..';
import {
  initCopiedConnectionMap,
  initScopeCopiedConnections,
  setNodeConnectionMapping,
  type CopiedConnectionData,
} from '../../state/connection/connectionSlice';
import type { NodeData, NodeOperation } from '../../state/operation/operationMetadataSlice';
import { initializeNodes, initializeOperationInfo } from '../../state/operation/operationMetadataSlice';
import type { RelationshipIds } from '../../state/panel/panelTypes';
import { setIsPanelLoading } from '../../state/panel/panelSlice';
import { pasteNode, pasteScopeNode, setNodeDescription } from '../../state/workflow/workflowSlice';
import { getNonDuplicateId, getNonDuplicateNodeId, initializeOperationDetails } from './add';
import {
  createIdCopy,
  getRecordEntry,
  isScopeOperation,
  LOCAL_STORAGE_KEYS,
  removeIdTag,
  type LogicAppsV2,
} from '@microsoft/logic-apps-shared';
import { createAsyncThunk } from '@reduxjs/toolkit';
import { getNodeOperationData } from '../../state/operation/operationSelector';
import { serializeOperation } from './serializer';
import { buildGraphFromActions, getAllActionNames } from '../../parsers/BJSWorkflow/BJSDeserializer';
import type { ActionDefinition } from '@microsoft/logic-apps-shared/src/utils/src/lib/models/logicAppsV2';
import { initializeDynamicDataInNodes, initializeOperationMetadata } from './operationdeserializer';
import type { NodesMetadata } from '../../state/workflow/workflowInterfaces';
import { updateAllUpstreamNodes } from './initialize';
import { getUpstreamNodeIds } from '../../utils/graph';
import type { WorkflowNode } from '../../parsers/models/workflowNode';
import type { NodeTokens } from '../../state/tokens/tokensSlice';
import { addDynamicTokens } from '../../state/tokens/tokensSlice';
import { getConnectionReferenceForNodeId } from '../../state/connection/connectionSelector';
import { beginActivePasteOperation, endActivePasteOperation, getActiveGraphLoadGeneration } from '../../parsers/graphLoadGeneration';
import { getStaticResultForNodeId } from '../../state/staticresultschema/staitcresultsSelector';
import { initScopeCopiedStaticResultProperties } from '../../state/staticresultschema/staticresultsSlice';
import { storeStateToUndoRedoHistory } from './undoRedo';
import { beginHistoryTransaction, endHistoryTransaction } from '../../state/undoRedo/undoRedoSlice';
import { isWorkflowEditLocked } from '../../state/designerOptions/workflowEditLock';
import { getRemovedCompareNodeIds, isNodeOrAncestorRemovedInCompare } from '../../utils/compare';
import { withHistoryTransaction } from '../../utils/middleware';

type CopyOperationPayload = {
  nodeId: string;
};

export const copyOperation = createAsyncThunk('copyOperation', async (payload: CopyOperationPayload, { getState }) => {
  const { nodeId } = payload;
  if (!nodeId) {
    throw new Error('Node does not exist');
  }
  const state = getState() as RootState;
  if (isNodeOrAncestorRemovedInCompare(state.compare, state.workflow?.nodesMetadata, nodeId)) {
    return;
  }
  const entry = buildActionClipboardEntry(state, nodeId);
  writeClipboardItem(JSON.stringify({ ...entry, mslaNode: true }));
});

export const copyScopeOperation = createAsyncThunk('copyScopeOperation', async (payload: CopyOperationPayload, { getState }) => {
  const { nodeId } = payload;
  if (!nodeId) {
    throw new Error('Scope Node does not exist');
  }
  const state = getState() as RootState;
  if (isNodeOrAncestorRemovedInCompare(state.compare, state.workflow?.nodesMetadata, nodeId)) {
    return;
  }
  const entry = await buildScopeClipboardEntry(state, nodeId);
  writeClipboardItem(JSON.stringify({ ...entry, mslaNode: true }));
});

type CopyOperationsPayload = {
  nodeIds: string[];
};

const buildActionClipboardEntry = (state: RootState, nodeId: string) => {
  const newNodeId = createIdCopy(nodeId);
  const nodeData = getNodeOperationData(state.operations, nodeId);
  const nodeOperationInfo = getRecordEntry(state.operations.operationInfo, nodeId);
  const nodeComment = getRecordEntry(state.workflow.operations, nodeId)?.description;
  const mapping = getRecordEntry(state.connections.connectionsMapping, nodeId);
  const nodeConnectionData = isExpressionConnectionMapping(mapping)
    ? { ...mapping, expression: remapConnectionExpression(mapping.expression, state.workflow.idReplacements) }
    : mapping;
  if (isExpressionConnectionMapping(mapping) && nodeData.nodeInputs) {
    nodeData.nodeInputs = {
      ...nodeData.nodeInputs,
      preservedConnectionInputs:
        nodeData.nodeInputs.preservedConnectionInputs ??
        (getRecordEntry(state.workflow.operations, nodeId) as LogicAppsV2.ServiceProvider)?.inputs,
    };
  }
  const nodeTokenData = getRecordEntry(state.tokens.outputTokens, nodeId);

  return {
    nodeId: newNodeId,
    nodeData,
    nodeTokenData,
    nodeOperationInfo,
    nodeConnectionData,
    nodeComment,
    isScopeNode: false,
  };
};

const buildScopeClipboardEntry = async (state: RootState, scopeNodeId: string) => {
  const normalizedScopeId = removeIdTag(scopeNodeId);
  const newNodeId = createIdCopy(normalizedScopeId);

  const serializedOperation = await serializeOperation(state, normalizedScopeId, {
    skipValidation: true,
    ignoreNonCriticalErrors: true,
  });

  const allActionNames = getAllActionNames({ [normalizedScopeId]: serializedOperation as ActionDefinition });
  const allConnectionData: Record<string, CopiedConnectionData> = {};
  const staticResults: Record<string, any> = {};

  allActionNames.forEach((actionName) => {
    const originalId =
      Object.keys(state.workflow.idReplacements).find((id) => state.workflow.idReplacements[id] === actionName) ?? actionName;
    const connectionReference = getConnectionReferenceForNodeId(state.connections, originalId);
    if (connectionReference) {
      allConnectionData[actionName] = connectionReference.mapping
        ? {
            ...connectionReference,
            mapping: {
              ...connectionReference.mapping,
              expression: remapConnectionExpression(connectionReference.mapping.expression, state.workflow.idReplacements),
            },
          }
        : connectionReference;
    }

    const staticResult = getStaticResultForNodeId(state.staticResults, actionName);
    if (staticResult) {
      staticResults[actionName] = staticResult;
    }
  });

  return {
    nodeId: newNodeId,
    serializedOperation,
    allConnectionData,
    staticResults,
    isScopeNode: true,
  };
};

const writeClipboardItem = (clipboardItem: string) => {
  if (navigator.clipboard && typeof navigator.clipboard.readText === 'function') {
    navigator.clipboard.writeText(clipboardItem);
  } else {
    localStorage.setItem(LOCAL_STORAGE_KEYS.CLIPBOARD, clipboardItem);
  }
};

// Copies multiple selected nodes to the clipboard as a single multi-node payload so they can be
// pasted together. Scope nodes are serialized in full; plain actions copy their operation data.
export const copyOperations = createAsyncThunk('copyOperations', async (payload: CopyOperationsPayload, { getState }) => {
  const state = getState() as RootState;
  const nodeIds = (payload.nodeIds ?? []).filter(
    (id) => !isNodeOrAncestorRemovedInCompare(state.compare, state.workflow?.nodesMetadata, id)
  );
  if (nodeIds.length === 0) {
    return;
  }

  // First pass: identify scope nodes and collect all action names nested inside them.
  // Children already embedded in a scope's serialized definition should not be copied again.
  const scopeChildIds = new Set<string>();
  for (const nodeId of nodeIds) {
    const operationInfo = getRecordEntry(state.operations.operationInfo, nodeId);
    if (isScopeOperation(operationInfo?.type ?? '')) {
      const normalizedId = removeIdTag(nodeId);
      const serialized = await serializeOperation(state, normalizedId, { skipValidation: true, ignoreNonCriticalErrors: true });
      const childNames = getAllActionNames({ [normalizedId]: serialized as ActionDefinition }, [], true);
      for (const name of childNames) {
        if (name !== normalizedId) {
          scopeChildIds.add(name);
        }
      }
    }
  }

  const nodes = [];
  for (const nodeId of nodeIds) {
    const normalizedId = removeIdTag(nodeId);
    if (scopeChildIds.has(normalizedId)) {
      continue;
    }
    const operationInfo = getRecordEntry(state.operations.operationInfo, nodeId);
    if (isScopeOperation(operationInfo?.type ?? '')) {
      nodes.push(await buildScopeClipboardEntry(state, nodeId));
    } else {
      nodes.push(buildActionClipboardEntry(state, nodeId));
    }
  }

  // Extract internal edges between selected nodes from their runAfter relationships
  const normalizedIds = nodeIds.map((id) => removeIdTag(id));
  const edges: Array<{ source: string; target: string }> = [];
  for (const nodeId of normalizedIds) {
    const op = getRecordEntry(state.workflow.operations, nodeId) as LogicAppsV2.ActionDefinition | undefined;
    if (op?.runAfter) {
      for (const depId of Object.keys(op.runAfter)) {
        if (normalizedIds.includes(depId)) {
          edges.push({ source: createIdCopy(depId), target: createIdCopy(nodeId) });
        }
      }
    }
  }

  writeClipboardItem(JSON.stringify({ mslaNode: true, isMultiNode: true, nodes, edges }));
});

// Cut = copy to clipboard then delete. Re-uses copyOperations logic, then dispatches deleteOperations.
export const cutOperations = createAsyncThunk('cutOperations', async (payload: CopyOperationsPayload, { dispatch, getState }) => {
  const initialState = getState() as RootState;
  const nodeIds = (payload.nodeIds ?? []).filter(
    (id) => !isNodeOrAncestorRemovedInCompare(initialState.compare, initialState.workflow?.nodesMetadata, id)
  );
  if (nodeIds.length === 0 || isWorkflowEditLocked(initialState.designerOptions)) {
    return;
  }

  // Copy to clipboard first
  await dispatch(copyOperations({ nodeIds }));

  // Then delete — import is inline to avoid circular dependency
  const { deleteOperations } = await import('./delete');
  // The host can enter monitoring while the selection is being serialized for Copy.
  const currentState = getState() as RootState;
  const liveNodeIds = nodeIds.filter(
    (id) => !isNodeOrAncestorRemovedInCompare(currentState.compare, currentState.workflow?.nodesMetadata, id)
  );
  if (liveNodeIds.length === 0 || isWorkflowEditLocked(currentState.designerOptions)) {
    return;
  }
  dispatch(storeStateToUndoRedoHistory({ type: cutOperations.pending } as any));
  await dispatch(deleteOperations({ nodeIds: liveNodeIds }));
});

interface PasteOperationPayload {
  relationshipIds: RelationshipIds;
  nodeId: string;
  nodeData: NodeData;
  nodeTokenData: NodeTokens;
  operationInfo: NodeOperation;
  connectionData?: ConnectionMapping[string];
  comment?: string;
  isParallelBranch?: boolean;
  skipUndoSnapshot?: boolean;
}

// Tracks standalone (non-transaction) paste operations awaiting async metadata so Shared Duplicate
// does not start a history transaction mid-paste and drop the earlier paste's follow-up dispatches.
let activeStandalonePastes = 0;

export const pasteOperation = createAsyncThunk('pasteOperation', async (payload: PasteOperationPayload, { dispatch, getState }) => {
  const { nodeId: actionId, relationshipIds, nodeData, nodeTokenData, operationInfo, connectionData, comment, isParallelBranch } = payload;
  if (!actionId || !relationshipIds || !nodeData) {
    throw new Error('Operation does not exist');
  }
  const initialState = getState() as RootState;
  if (
    isWorkflowEditLocked(initialState.designerOptions) ||
    isNodeOrAncestorRemovedInCompare(initialState.compare, initialState.workflow?.nodesMetadata, relationshipIds.graphId) ||
    isNodeOrAncestorRemovedInCompare(initialState.compare, initialState.workflow?.nodesMetadata, relationshipIds.parentId) ||
    isNodeOrAncestorRemovedInCompare(initialState.compare, initialState.workflow?.nodesMetadata, relationshipIds.childId)
  ) {
    return;
  }

  const startLoadGeneration = getActiveGraphLoadGeneration();
  const isPasteStillValid = (): boolean => {
    const currentState = getState() as RootState;
    return getActiveGraphLoadGeneration() === startLoadGeneration && !isWorkflowEditLocked(currentState.designerOptions);
  };
  const scopedDispatch = ((action: Parameters<typeof dispatch>[0]) => {
    if (!isPasteStillValid()) {
      return undefined;
    }
    return dispatch(action);
  }) as typeof dispatch;

  const isStandalonePaste = !payload.skipUndoSnapshot;
  if (isStandalonePaste) {
    activeStandalonePastes += 1;
  }
  beginActivePasteOperation(startLoadGeneration);
  let panelLoadingStarted = false;

  try {
    const currentState = getState() as RootState;
    const nodeId = getNonDuplicateNodeId(currentState.workflow.nodesMetadata, actionId);
    const compareRemovedNodeIds = currentState.compare?.isCompareView
      ? Array.from(getRemovedCompareNodeIds(currentState.compare))
      : undefined;

    panelLoadingStarted = true;
    scopedDispatch(setIsPanelLoading(true));

    // update workflow
    scopedDispatch(
      pasteNode({
        nodeId: nodeId,
        relationshipIds: relationshipIds,
        operation: operationInfo,
        isParallelBranch,
        compareRemovedNodeIds,
        ...(payload.skipUndoSnapshot && { skipUndoSnapshot: true }),
      })
    );

    scopedDispatch(setFocusNode(nodeId));
    scopedDispatch(initializeOperationInfo({ id: nodeId, ...operationInfo }));
    if (!isExpressionConnectionMapping(connectionData)) {
      await initializeOperationDetails(nodeId, operationInfo, getState as () => RootState, scopedDispatch);
      if (!isPasteStillValid()) {
        return;
      }
    }

    // replace new nodeId if there exists a copy of the copied node
    scopedDispatch(initializeNodes({ nodes: [{ ...nodeData, id: nodeId }] }));

    const updatedTokens = (nodeTokenData?.tokens ?? []).map((token) => {
      // Modify the actionName to a unique value
      return {
        ...token,
        outputInfo: {
          ...token.outputInfo,
          actionName: nodeId,
        },
      };
    });

    scopedDispatch(
      addDynamicTokens({
        nodeId,
        tokens: updatedTokens,
      })
    );

    if (connectionData) {
      scopedDispatch(initCopiedConnectionMap({ connectionReferences: { [nodeId]: connectionData } }));
    }
    if (comment) {
      scopedDispatch(setNodeDescription({ nodeId, description: comment }));
    }

    updateAllUpstreamNodes(getState() as RootState, scopedDispatch);

    return nodeId;
  } finally {
    if (panelLoadingStarted && getActiveGraphLoadGeneration() === startLoadGeneration) {
      dispatch(setIsPanelLoading(false));
    }
    endActivePasteOperation(startLoadGeneration);
    if (isStandalonePaste) {
      activeStandalonePastes = Math.max(0, activeStandalonePastes - 1);
    }
  }
});

interface PasteScopeOperationPayload {
  relationshipIds: RelationshipIds;
  nodeId: string;
  serializedValue: LogicAppsV2.OperationDefinition | null;
  allConnectionData: Record<string, CopiedConnectionData>;
  staticResults: Record<string, any>;
  upstreamNodeIds: string[];
  isParallelBranch?: boolean;
  skipUndoSnapshot?: boolean;
}

export const pasteScopeOperation = createAsyncThunk(
  'pasteScopeOperation',
  async (payload: PasteScopeOperationPayload, { dispatch, getState }) => {
    const {
      nodeId: actionId,
      relationshipIds,
      serializedValue,
      upstreamNodeIds,
      allConnectionData,
      staticResults,
      isParallelBranch,
    } = payload;
    if (!actionId || !relationshipIds || !serializedValue) {
      throw new Error('Operation does not exist');
    }
    const state = getState() as RootState;
    if (
      isWorkflowEditLocked(state.designerOptions) ||
      isNodeOrAncestorRemovedInCompare(state.compare, state.workflow?.nodesMetadata, relationshipIds.graphId) ||
      isNodeOrAncestorRemovedInCompare(state.compare, state.workflow?.nodesMetadata, relationshipIds.parentId) ||
      isNodeOrAncestorRemovedInCompare(state.compare, state.workflow?.nodesMetadata, relationshipIds.childId)
    ) {
      return;
    }

    const startLoadGeneration = getActiveGraphLoadGeneration();
    const isPasteStillValid = (): boolean => {
      const currentState = getState() as RootState;
      return getActiveGraphLoadGeneration() === startLoadGeneration && !isWorkflowEditLocked(currentState.designerOptions);
    };
    const scopedDispatch = ((action: Parameters<typeof dispatch>[0]) => {
      if (!isPasteStillValid()) {
        return undefined;
      }
      return dispatch(action);
    }) as typeof dispatch;

    const isStandalonePaste = !payload.skipUndoSnapshot;
    if (isStandalonePaste) {
      activeStandalonePastes += 1;
    }
    beginActivePasteOperation(startLoadGeneration);
    let panelLoadingStarted = false;
    try {
      const { graphId, parentId } = relationshipIds;
      const idReplacements = state.workflow.idReplacements;
      const existingNodesMetadata = replaceIdsOfExistingNodes(state.workflow.nodesMetadata, idReplacements);
      const nodeId = getNonDuplicateNodeId(existingNodesMetadata, actionId);

      const workflowActions = { [nodeId]: { ...serializedValue } as ActionDefinition };
      const allActionNames = getAllActionNames(workflowActions, [], true);

      const pasteParams = buildScopeParams(existingNodesMetadata, allActionNames);
      const [nodes, _edges, actions, actionNodesMetadata] = buildGraphFromActions(
        workflowActions,
        graphId,
        parentId,
        Object.keys(existingNodesMetadata),
        true /* shouldAppendAddCase */,
        pasteParams
      );
      // parentNodeId must reference a nodesMetadata key (the containing graph/scope) so the
      // parent-chain walk in getUpstreamNodeIds can climb to ancestor scopes. `parentId` from
      // relationshipIds is an edge-placement node (e.g. a `<scope>-#subgraph` card) and is not a
      // valid metadata key, so use `graphId` (the containing graph) instead, matching how
      // pasteScopeInWorkflow finalizes this node's metadata.
      const scopeParentNodeId = graphId && graphId !== 'root' ? graphId : undefined;
      actionNodesMetadata[nodeId] = { ...actionNodesMetadata[actionId], isRoot: false, parentNodeId: scopeParentNodeId, graphId };
      if (Object.keys(allConnectionData).length > 0) {
        const copiedConnections = replaceIdsOfExistingNodes(allConnectionData, pasteParams.renamedNodes);
        for (const [id, data] of Object.entries(copiedConnections)) {
          if (data.mapping) {
            const action = actions[id];
            const inputs = (action as LogicAppsV2.ServiceProvider)?.inputs;
            if (inputs) {
              actions[id] = { ...action, inputs: remapConnectionExpressionValue(inputs, pasteParams.renamedNodes) };
            }
            copiedConnections[id] = {
              ...data,
              mapping: { ...data.mapping, expression: remapConnectionExpression(data.mapping.expression, pasteParams.renamedNodes) },
            };
          }
        }
        scopedDispatch(initScopeCopiedConnections(copiedConnections));
      }
      for (const [id, action] of Object.entries(actions)) {
        const connectionName = (action as LogicAppsV2.ServiceProvider).inputs?.serviceProviderConfiguration?.connectionName;
        if (
          action.type.toLowerCase() === 'serviceprovider' &&
          typeof connectionName === 'string' &&
          !(getState() as RootState).connections.connectionsMapping[id]
        ) {
          const mapping = getServiceProviderConnectionMapping(connectionName);
          if (isExpressionConnectionMapping(mapping)) {
            scopedDispatch(
              setNodeConnectionMapping({
                nodeId: id,
                mapping: { ...mapping, expression: remapConnectionExpression(mapping.expression, pasteParams.renamedNodes) },
              })
            );
            actions[id] = {
              ...action,
              inputs: remapConnectionExpressionValue((action as LogicAppsV2.ServiceProvider).inputs, pasteParams.renamedNodes),
            };
          }
        }
      }
      if (Object.keys(staticResults).length > 0) {
        scopedDispatch(initScopeCopiedStaticResultProperties(replaceIdsOfExistingNodes(staticResults, pasteParams.renamedNodes)));
      }
      const compareRemovedNodeIds = state.compare?.isCompareView ? Array.from(getRemovedCompareNodeIds(state.compare)) : undefined;
      scopedDispatch(
        pasteScopeNode({
          relationshipIds,
          scopeNode: nodes[0],
          operations: actions,
          nodesMetadata: actionNodesMetadata,
          allActions: allActionNames,
          isParallelBranch,
          compareRemovedNodeIds,
        })
      );

      panelLoadingStarted = true;
      scopedDispatch(setIsPanelLoading(true));

      scopedDispatch(setFocusNode(nodeId));

      const connectionReference = (getState() as RootState).connections.connectionReferences;
      const workflowParameters = state.workflowParameters.definitions;
      const workflowKind = state.workflow.workflowKind;
      const operations = state.workflow.operations;
      const nodeMap: Record<string, string> = {};
      for (const id of Object.keys(operations)) {
        nodeMap[id] = id;
      }
      const extendedIds = extendUpstreamNodeIdsForScopePaste(upstreamNodeIds, graphId, parentId, state, nodeMap);
      const upstreamOutputTokens = replaceIdsOfExistingNodes(filterRecordByArray(state.tokens.outputTokens, extendedIds), idReplacements);
      const triggerId = getTriggerNodeId(state.workflow);

      await Promise.all([
        initializeOperationMetadata(
          {
            graph: nodes[0],
            actionData: actions,
            nodesMetadata: actionNodesMetadata,
            staticResults: staticResults,
          },
          connectionReference,
          workflowParameters,
          {},
          workflowKind,
          scopedDispatch,
          { ...pasteParams, existingOutputTokens: upstreamOutputTokens, rootTriggerId: triggerId }
        ),
      ]);
      if (!isPasteStillValid()) {
        return;
      }
      await initializeDynamicDataInNodes(getState as () => RootState, scopedDispatch, pasteParams.pasteActionNames);
      if (!isPasteStillValid()) {
        return;
      }

      updateAllUpstreamNodes(getState() as RootState, scopedDispatch);

      return nodeId;
    } finally {
      if (panelLoadingStarted && getActiveGraphLoadGeneration() === startLoadGeneration) {
        dispatch(setIsPanelLoading(false));
      }
      endActivePasteOperation(startLoadGeneration);
      if (isStandalonePaste) {
        activeStandalonePastes = Math.max(0, activeStandalonePastes - 1);
      }
    }
  }
);

const replaceIdsOfExistingNodes = (nodesMetadata: Record<string, any>, idReplacements: Record<string, string>): Record<string, any> => {
  const newNodesMetadata: NodesMetadata = {};
  Object.keys(nodesMetadata).forEach((key) => {
    const nodeMetadata = nodesMetadata[key];
    const newNodeId = idReplacements[key] ?? key;
    newNodesMetadata[newNodeId] = nodeMetadata;
  });
  return newNodesMetadata;
};

export interface PasteScopeParams {
  pasteActionNames: string[];
  // Mapping of nodes added in paste with oldId as key and newId as value
  renamedNodes: Record<string, string>;
}

// creates a mapping of nodeIds with a 1:1 mapping of the new NodeIds to the old NodeIds
const buildScopeParams = (existingNodesMetdata: NodesMetadata, newActionNodes: string[]): PasteScopeParams => {
  // temporary mapping to make sure we don't have any repeat nodeIds from both the existing workflow nodes and new paste nodes
  const allActionNames: Record<string, string> = Object.fromEntries(
    Object.keys(existingNodesMetdata).map((key) => {
      return [key, key];
    })
  );
  const pasteActionNames: string[] = [];
  const renamedNodes: Record<string, string> = {};

  newActionNodes.forEach((nodeId) => {
    const newNodeId = getNonDuplicateId(allActionNames, nodeId);
    renamedNodes[nodeId] = newNodeId;
    allActionNames[newNodeId] = nodeId;
    pasteActionNames.push(newNodeId);
  });

  return { pasteActionNames, renamedNodes };
};

const filterRecordByArray = (record: Record<string, NodeTokens>, upstreamNodeIds: string[]) => {
  const filteredRecord: Record<string, NodeTokens> = {};
  for (const key of upstreamNodeIds) {
    if (key in record) {
      filteredRecord[key] = record[key];
    }
  }
  return filteredRecord;
};

/**
 * Extends the upstream node id set used to seed a pasted scope's existing output tokens.
 *
 * When we paste a scope (e.g. a Condition) inside another scope, the `upstreamNodeIds`
 * we receive from the caller only covers upstream nodes of the paste-site child/parent
 * edge. It does not include the enclosing scope container itself or its ancestor chain,
 * so nodes declared alongside (or outside) that container — such as an `InitializeVariable`
 * at the workflow root — are absent from the fragment's initial upstream token slice.
 *
 * We fold in the enclosing scope container (`graphId`) and its full upstream context, plus
 * the paste-site predecessor (`parentId`) when present. Relying on `graphId` is essential:
 * when a scope is pasted as the first/only action inside a container (e.g. a For each body),
 * `parentId` is `undefined` or a non-chaining header node, so extending only via `parentId`
 * would miss the ancestor variables. The enclosing `graphId` always resolves to a node whose
 * parent chain reaches the workflow root, so its upstream reliably surfaces ancestor tokens.
 */
export const extendUpstreamNodeIdsForScopePaste = (
  upstreamNodeIds: string[],
  graphId: string | undefined,
  parentId: string | undefined,
  state: RootState,
  operationMap: Record<string, string>
): string[] => {
  const extended = new Set(upstreamNodeIds);
  const rootGraph = state.workflow.graph as WorkflowNode | null;
  if (!rootGraph) {
    return Array.from(extended);
  }
  for (const containerId of [graphId, parentId]) {
    if (!containerId || containerId === 'root') {
      continue;
    }
    extended.add(containerId);
    for (const id of getUpstreamNodeIds(containerId, rootGraph, state.workflow.nodesMetadata, operationMap)) {
      extended.add(id);
    }
  }
  return Array.from(extended);
};

type DuplicateOperationsPayload = {
  nodeIds: string[];
};

// Duplicates each selected node, inserting the copy directly below its source node. Reuses the
// copy/paste building blocks but keeps everything in-memory so the user's clipboard is untouched.
export const duplicateOperations = createAsyncThunk(
  'duplicateOperations',
  async (payload: DuplicateOperationsPayload, { dispatch, getState, requestId }) => {
    const initialState = getState() as RootState;
    const nodeIds = (payload.nodeIds ?? []).filter(
      (id) => !isNodeOrAncestorRemovedInCompare(initialState.compare, initialState.workflow?.nodesMetadata, id)
    );
    if (nodeIds.length === 0 || isWorkflowEditLocked(initialState.designerOptions)) {
      return;
    }

    const useSharedHistoryTransaction = !!initialState.designerOptions.useSharedNodeUi;
    if (useSharedHistoryTransaction && (initialState.undoRedo.activeHistoryTransactions || activeStandalonePastes > 0)) {
      // Do not interleave overlapping multi-step duplicate batches or drop an in-flight standalone paste's async writes.
      return;
    }

    // Tag all dispatches owned by this transaction so historyTransactionGuardMiddleware permits its
    // nested async paste/metadata actions while blocking unrelated mutations until it settles.
    const txDispatch = (
      useSharedHistoryTransaction ? (action: unknown) => dispatch(withHistoryTransaction(action, requestId) as any) : dispatch
    ) as typeof dispatch;

    let snapshotRecorded = false;
    const ensureDuplicateSnapshot = () => {
      if (snapshotRecorded) {
        return;
      }
      snapshotRecorded = true;
      txDispatch(storeStateToUndoRedoHistory({ type: duplicateOperations.pending } as any));
    };

    if (useSharedHistoryTransaction) {
      txDispatch(beginHistoryTransaction());
    } else {
      ensureDuplicateSnapshot();
    }

    try {
      for (const nodeId of nodeIds) {
        // Re-read state each iteration because prior pastes mutate the workflow graph.
        const state = getState() as RootState;
        if (isWorkflowEditLocked(state.designerOptions)) {
          return;
        }
        const graphId = getRecordEntry(state.workflow.nodesMetadata, nodeId)?.graphId;
        if (!graphId) {
          continue;
        }

        // parentId set with no childId inserts the duplicate right below the source node.
        const relationshipIds = { graphId, parentId: nodeId, childId: undefined };
        const operationInfo = getRecordEntry(state.operations.operationInfo, nodeId);
        // The outer Duplicate owns one checkpoint for all of its internal pastes.
        const undoOptions = useSharedHistoryTransaction ? { skipUndoSnapshot: true } : undefined;

        if (isScopeOperation(operationInfo?.type ?? '')) {
          const entry = await buildScopeClipboardEntry(state, nodeId);
          const postEntryState = getState() as RootState;
          if (isWorkflowEditLocked(postEntryState.designerOptions)) {
            return;
          }
          const upstreamNodeIds = getRecordEntry(state.tokens.outputTokens, removeIdTag(nodeId))?.upstreamNodeIds ?? [];
          // Record the single transaction checkpoint lazily right before the first real mutation
          // so an aborted or empty duplicate never pushes a no-op entry or clears Redo history.
          ensureDuplicateSnapshot();
          await txDispatch(
            pasteScopeOperation({
              relationshipIds,
              nodeId: entry.nodeId,
              serializedValue: entry.serializedOperation,
              allConnectionData: entry.allConnectionData,
              staticResults: entry.staticResults,
              upstreamNodeIds,
              ...undoOptions,
            })
          );
        } else {
          const entry = JSON.parse(JSON.stringify(buildActionClipboardEntry(state, nodeId)));
          ensureDuplicateSnapshot();
          await txDispatch(
            pasteOperation({
              relationshipIds,
              nodeId: entry.nodeId,
              nodeData: entry.nodeData,
              nodeTokenData: entry.nodeTokenData,
              operationInfo: entry.nodeOperationInfo,
              connectionData: entry.nodeConnectionData,
              comment: entry.nodeComment,
              ...undoOptions,
            })
          );
        }
      }
    } finally {
      if (useSharedHistoryTransaction) {
        txDispatch(endHistoryTransaction());
      }
    }
  }
);
