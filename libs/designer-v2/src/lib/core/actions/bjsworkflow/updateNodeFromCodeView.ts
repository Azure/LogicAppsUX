import { getTriggerNodeId, type AppDispatch, type RootState } from '../..';
import type { LogicAppsV2 } from '@microsoft/logic-apps-shared';
import { OperationManifestService, equals, getRecordEntry } from '@microsoft/logic-apps-shared';
import { createAsyncThunk, type Dispatch } from '@reduxjs/toolkit';
import { getActiveGraphLoadGeneration } from '../../parsers/ParseReduxAction';
import { setIsPanelLoading } from '../../state/panel/panelSlice';
import { initializeNodes, replaceActionMetadata, updateErrorDetails } from '../../state/operation/operationMetadataSlice';
import { revalidateNodeSettings } from '../../../ui/settings/validation/validation';
import { deinitializeTokensAndVariables, initializeTokensAndVariables } from '../../state/tokens/tokensSlice';
import { replaceOperationDefinition } from '../../state/workflow/workflowSlice';
import { isManagedMcpOperation } from '../../state/workflow/helper';
import { isTriggerNode } from '../../utils/graph';
import Constants from '../../../common/constants';
import { initializeConnectorOperationDetails } from './agent';
import { updateAllUpstreamNodes } from './initialize';
import {
  initializeDynamicDataInNodes,
  initializeOperationDetailsForManagedMcpServer,
  initializeOperationDetailsForManifest,
  initializeOutputTokensForOperations,
  initializeRepetitionInfos,
  initializeVariables,
  updateTokenMetadataInParameters,
  type NodeDataWithOperationMetadata,
} from './operationdeserializer';
import { initializeOperationDetailsForSwagger } from '../../utils/swagger/operation';
import { getConnectionMappingForNode } from './connections';
import { setNodeConnectionMapping } from '../../state/connection/connectionSlice';
import { isExpressionConnectionMapping } from '../../../common/models/workflow';

export interface UpdateNodeFromCodeViewPayload {
  nodeId: string;
  serializedOperation: LogicAppsV2.OperationDefinition;
}

/**
 * Applies an edited single-operation definition (from the per-action Code view) back into
 * the designer state. Only the edited node is re-initialized; other nodes (and their
 * unsaved edits) are left untouched.
 *
 * Changes to the edited node's `runAfter` are reconciled into the graph (via
 * replaceOperationDefinition) so the node's position updates. Other structural changes
 * (renaming the action key, adding or removing child actions, re-nesting into a different
 * scope) are NOT applied here -- those still require the whole-workflow code view.
 */
export const updateNodeFromCodeView = createAsyncThunk(
  'updateNodeFromCodeView',
  async (payload: UpdateNodeFromCodeViewPayload, { dispatch, getState }): Promise<void> => {
    const { nodeId, serializedOperation } = payload;
    const state = getState() as RootState;

    if (!getRecordEntry(state.workflow.operations, nodeId)) {
      return;
    }

    const loadGeneration = getActiveGraphLoadGeneration();
    const initialUndoRedoToggle = state.undoRedo?.undoRedoClickToggle;
    const isStale = () => {
      const current = getState() as RootState;
      return (
        getActiveGraphLoadGeneration() !== loadGeneration ||
        current.undoRedo?.undoRedoClickToggle !== initialUndoRedoToggle ||
        !getRecordEntry(current.workflow.operations, nodeId)
      );
    };
    const guardedDispatch: Dispatch = (action) => (isStale() ? action : dispatch(action));

    dispatch(setIsPanelLoading(true));
    try {
      // Persist the new definition (and sync its metadata) so serialization/runAfter fallbacks stay in sync.
      dispatch(replaceOperationDefinition({ nodeId, operationDefinition: serializedOperation }));
      dispatch(replaceActionMetadata({ id: nodeId, actionMetadata: serializedOperation.metadata }));

      const updatedState = getState() as RootState;
      const { operations, nodesMetadata, workflowKind, graph } = updatedState.workflow;
      const references = updatedState.connections.connectionReferences;
      const workflowParameters = updatedState.workflowParameters.definitions;
      const isTrigger = isTriggerNode(nodeId, nodesMetadata);
      const triggerNodeId = getTriggerNodeId(updatedState.workflow);

      const operationManifestService = OperationManifestService();
      const importedMapping = await getConnectionMappingForNode(serializedOperation, nodeId, isTrigger, operationManifestService);
      if (isStale()) {
        return;
      }
      const previousMapping = state.connections.connectionsMapping[nodeId];
      let mapping = importedMapping?.[nodeId] ?? null;
      if (isExpressionConnectionMapping(mapping) && isExpressionConnectionMapping(previousMapping)) {
        const key = previousMapping.designTimeReferenceKey;
        const reference = key && Object.hasOwn(references, key) ? references[key] : undefined;
        const configuration = (serializedOperation as LogicAppsV2.ServiceProvider).inputs?.serviceProviderConfiguration;
        const serviceProviderId =
          configuration && 'serviceProviderId' in configuration && typeof configuration.serviceProviderId === 'string'
            ? configuration.serviceProviderId
            : undefined;
        if (reference && equals(reference.api.id, serviceProviderId, true)) {
          mapping = { ...mapping, designTimeReferenceKey: key || undefined };
        }
      }
      dispatch(setNodeConnectionMapping({ nodeId, mapping }));
      dispatch(updateErrorDetails({ id: nodeId, clear: true }));
      let nodeData: NodeDataWithOperationMetadata[] | undefined;
      if (isManagedMcpOperation(serializedOperation)) {
        nodeData = await initializeOperationDetailsForManagedMcpServer(
          nodeId,
          serializedOperation,
          references,
          workflowKind,
          guardedDispatch
        );
      } else if (serializedOperation.type === Constants.NODE.TYPE.CONNECTOR) {
        nodeData = await initializeConnectorOperationDetails(
          nodeId,
          serializedOperation as LogicAppsV2.ConnectorAction,
          workflowKind,
          guardedDispatch
        );
      } else if (operationManifestService.isSupported(serializedOperation.type, serializedOperation.kind)) {
        nodeData = await initializeOperationDetailsForManifest(
          nodeId,
          serializedOperation,
          {} /* customCode */,
          isTrigger,
          workflowKind,
          guardedDispatch
        );
      } else {
        nodeData = await initializeOperationDetailsForSwagger(
          nodeId,
          serializedOperation,
          references,
          isTrigger,
          workflowKind,
          guardedDispatch
        );
      }

      if (isStale() || !nodeData || nodeData.length === 0) {
        return;
      }

      const repetitionInfos = await initializeRepetitionInfos(triggerNodeId, operations, nodeData, nodesMetadata);
      if (isStale()) {
        return;
      }
      updateTokenMetadataInParameters(nodeData, operations, workflowParameters, nodesMetadata, triggerNodeId, repetitionInfos);

      dispatch(
        initializeNodes({
          nodes: nodeData.map((data) => {
            const { id, nodeInputs, nodeOutputs, nodeDependencies, settings, operationMetadata, staticResult, supportedChannels } = data;
            return {
              id,
              nodeInputs,
              nodeOutputs,
              nodeDependencies,
              settings,
              operationMetadata,
              staticResult,
              supportedChannels,
              repetitionInfo: getRecordEntry(repetitionInfos, id),
            };
          }),
          clearExisting: false,
        })
      );
      revalidateNodeSettings(nodeId, getState as () => RootState, dispatch as AppDispatch);

      const singleOperation = { [nodeId]: serializedOperation };
      const outputTokens = graph ? initializeOutputTokensForOperations(nodeData, singleOperation, graph, nodesMetadata) : {};
      const variables = initializeVariables(singleOperation, nodeData);
      // Clear any existing variable declarations for this node first. initializeVariables skips
      // operations with no variables, so without this an edit that removes a node's variables
      // would leave stale entries in tokens.variables.
      dispatch(deinitializeTokensAndVariables({ id: nodeId }));
      dispatch(initializeTokensAndVariables({ outputTokens, variables }));

      await initializeDynamicDataInNodes(getState as () => RootState, guardedDispatch, [nodeId]);
      if (isStale()) {
        return;
      }
      updateAllUpstreamNodes(getState() as RootState, dispatch);
    } finally {
      dispatch(setIsPanelLoading(false));
    }
  }
);
