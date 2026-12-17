import { type ParameterInfo, isCustomCodeParameter } from '@microsoft/designer-ui';
import type { RootState } from '../../..';
import constants from '../../../common/constants';
import type { WorkflowNode } from '../../parsers/models/workflowNode';
import { removeNodeConnectionData } from '../../state/connection/connectionSlice';
import { deleteCustomCode } from '../../state/customcode/customcodeSlice';
import { isWorkflowEditLocked } from '../../state/designerOptions/workflowEditLock';
import { deinitializeNodes, deinitializeOperationInfo, updateNodeParameters } from '../../state/operation/operationMetadataSlice';
import { clearPanel, setAlternateSelectedNode } from '../../state/panel/panelSlice';
import { setValidationError } from '../../state/setting/settingSlice';
import { deinitializeStaticResultProperty } from '../../state/staticresultschema/staticresultsSlice';
import { deinitializeTokensAndVariables } from '../../state/tokens/tokensSlice';
import { clearFocusNode, deleteMcpServer, deleteNode, replaceTriggerNode } from '../../state/workflow/workflowSlice';
import { getWorkflowNodeFromGraphState } from '../../state/workflow/workflowGraphTraversal';
import { getRemovedCompareNodeIds, isNodeOrAncestorRemovedInCompare, isWorkflowParameterRemovedInCompare } from '../../utils/compare';
import { getParameterFromName } from '../../utils/parameters/helper';
import { clearPendingFoundryUpdate } from './foundryUpdates';
import { updateAllUpstreamNodes } from './initialize';
import { WORKFLOW_NODE_TYPES, getRecordEntry } from '@microsoft/logic-apps-shared';
import type { Dispatch } from '@reduxjs/toolkit';
import { createAsyncThunk } from '@reduxjs/toolkit';
import { batch } from 'react-redux';
import { deleteParameter } from '../../state/workflowparameters/workflowparametersSlice';
import { isOutputToken, isParameterToken, isTokenValueSegment, isVariableToken } from '../../utils/parameters/segment';

type DeleteOperationPayload = {
  nodeId: string;
  isTrigger: boolean;
  clearFocus?: boolean;
};

export type DeleteGraphPayload = {
  graphId: string;
  graphNode: WorkflowNode;
  clearFocus?: boolean;
};

export const deleteWorkflowParameter = createAsyncThunk('deleteWorkflowParameter', async (parameterId: string, { getState, dispatch }) => {
  const state = getState() as RootState;
  const paramName = state.workflowParameters?.definitions?.[parameterId]?.name;
  if (
    (state.designerOptions && isWorkflowEditLocked(state.designerOptions)) ||
    isWorkflowParameterRemovedInCompare(state.compare, parameterId, paramName)
  ) {
    return;
  }
  removeAllTokensFromNode(state, dispatch, undefined, parameterId);
  dispatch(deleteParameter(parameterId));
});
export const deleteOperation = createAsyncThunk(
  'deleteOperation',
  async (deletePayload: DeleteOperationPayload, { getState, dispatch }) => {
    const initialState = getState() as RootState;
    const { nodeId, isTrigger, clearFocus = true } = deletePayload;
    if (
      (initialState.designerOptions && isWorkflowEditLocked(initialState.designerOptions)) ||
      isNodeOrAncestorRemovedInCompare(initialState.compare, initialState.workflow?.nodesMetadata, nodeId)
    ) {
      return;
    }

    const compareRemovedNodeIds = initialState.compare?.isCompareView
      ? Array.from(getRemovedCompareNodeIds(initialState.compare))
      : undefined;

    batch(() => {
      if (clearFocus) {
        dispatch(clearFocusNode());
        dispatch(clearPanel());
      }

      dispatch(deleteNode({ ...deletePayload, ...(compareRemovedNodeIds !== undefined ? { compareRemovedNodeIds } : {}) }));
      deleteCustomCodeInfo(nodeId, dispatch, getState() as RootState);
      deleteOperationDetails(nodeId, dispatch, getState() as RootState, isTrigger);
      updateAllUpstreamNodes(getState() as RootState, dispatch);
      deletePinnedOperation(nodeId, dispatch, getState() as RootState);
    });
  }
);

export const replaceTriggerOperation = createAsyncThunk(
  'replaceTriggerOperation',
  async ({ oldTriggerId, newTriggerId }: { oldTriggerId: string; newTriggerId: string }, { getState, dispatch }) => {
    const initialState = getState() as RootState;
    if (
      (initialState.designerOptions && isWorkflowEditLocked(initialState.designerOptions)) ||
      isNodeOrAncestorRemovedInCompare(initialState.compare, initialState.workflow?.nodesMetadata, oldTriggerId)
    ) {
      return;
    }

    const compareRemovedNodeIds = initialState.compare?.isCompareView
      ? Array.from(getRemovedCompareNodeIds(initialState.compare))
      : undefined;

    batch(() => {
      dispatch(
        replaceTriggerNode({
          oldTriggerId,
          newTriggerId,
          ...(compareRemovedNodeIds !== undefined ? { compareRemovedNodeIds } : {}),
        })
      );
      deleteCustomCodeInfo(oldTriggerId, dispatch, getState() as RootState);
      // Pass isTrigger=false so unnamed trigger-relative tokens (@triggerBody(), @triggerOutputs())
      // survive trigger replacement while tokens explicitly referencing oldTriggerId are removed.
      deleteOperationDetails(oldTriggerId, dispatch, getState() as RootState, false);
      updateAllUpstreamNodes(getState() as RootState, dispatch);
      deletePinnedOperation(oldTriggerId, dispatch, getState() as RootState);
    });
  }
);

const deleteOperationDetails = async (nodeId: string, dispatch: Dispatch, state: RootState, isTrigger?: boolean): Promise<void> => {
  dispatch(removeNodeConnectionData({ nodeId }));
  dispatch(deinitializeNodes([nodeId]));
  removeAllTokensFromNode(state, dispatch, nodeId, undefined, isTrigger);
  dispatch(deinitializeTokensAndVariables({ id: nodeId }));

  dispatch(deinitializeOperationInfo({ id: nodeId }));
  dispatch(setValidationError({ nodeId, errors: [] }));
  dispatch(deinitializeStaticResultProperty({ id: nodeId + 0 }));
  clearPendingFoundryUpdate(nodeId);
};

export const removeAllTokensFromNode = (
  state: RootState,
  dispatch: Dispatch,
  nodeId?: string,
  parameterId?: String,
  isTrigger?: boolean
): void => {
  const variables = nodeId ? state.tokens.variables[nodeId] : [];
  const nodeInputs = state.operations.inputParameters;
  for (const [nid, inputParam] of Object.entries(nodeInputs)) {
    if (isNodeOrAncestorRemovedInCompare(state.compare, state.workflow?.nodesMetadata, nid)) {
      continue;
    }
    for (const [, group] of Object.entries(inputParam.parameterGroups)) {
      const parametersToUpdate: {
        groupId: string;
        parameterId: string;
        propertiesToUpdate: Partial<ParameterInfo>;
      }[] = [];
      let updatedValue = false;
      for (const param of group.parameters) {
        let paramValue = [...param.value];
        for (const value of param.value) {
          if (isTokenValueSegment(value) && value.token) {
            if (isVariableToken(value.token)) {
              if (variables?.find((v) => v.name === value.token?.name)) {
                paramValue = paramValue.filter((v) => v.id !== value.id);
                updatedValue = true;
              }
            } else if (parameterId && isParameterToken(value.token) && value.token?.name === parameterId) {
              paramValue = paramValue.filter((v) => v.id !== value.id);
              updatedValue = true;
            } else if (
              nodeId &&
              (value.token?.actionName === nodeId || (isOutputToken(value.token) && !value.token?.actionName && isTrigger))
            ) {
              paramValue = paramValue.filter((v) => v.id !== value.id);
              updatedValue = true;
            }
          }
        }
        if (updatedValue) {
          parametersToUpdate.push({
            groupId: group.id,
            parameterId: param.id,
            propertiesToUpdate: { value: paramValue, preservedValue: undefined },
          });
        }
      }
      if (parametersToUpdate.length > 0) {
        dispatch(
          updateNodeParameters({
            nodeId: nid,
            isUserAction: true,
            parameters: parametersToUpdate,
          })
        );
      }
    }
  }
};

export const deleteCustomCodeInfo = (nodeId: string, dispatch: Dispatch, state: RootState): void => {
  const nodeInputs = getRecordEntry(state.operations.inputParameters, nodeId);
  if (nodeInputs) {
    const parameter = getParameterFromName(nodeInputs, constants.DEFAULT_CUSTOM_CODE_INPUT);
    if (parameter && isCustomCodeParameter(parameter)) {
      const fileName = parameter?.editorViewModel?.customCodeData?.fileName;
      // if the file name is not present, then it is a new custom code and we just need to remove the file data
      dispatch(deleteCustomCode({ nodeId, fileName }));
    }
  }
};

const deletePinnedOperation = (nodeId: string, dispatch: Dispatch, state: RootState): void => {
  const pinnedOperation = state.panel?.operationContent?.alternateSelectedNode;
  if (pinnedOperation && pinnedOperation.nodeId === nodeId && pinnedOperation.persistence === 'pinned') {
    dispatch(setAlternateSelectedNode({ nodeId: '' }));
  }
};

export const deleteGraphNode = createAsyncThunk('deleteGraph', async (deletePayload: DeleteGraphPayload, { getState, dispatch }) => {
  const { graphId, graphNode, clearFocus = true } = deletePayload;
  const initialState = getState() as RootState;
  if (
    (initialState.designerOptions && isWorkflowEditLocked(initialState.designerOptions)) ||
    isNodeOrAncestorRemovedInCompare(initialState.compare, initialState.workflow?.nodesMetadata, graphId || graphNode?.id)
  ) {
    return;
  }

  if (clearFocus) {
    dispatch(clearFocusNode());
    dispatch(clearPanel());
  }

  // DELETE GRAPH
  const recursiveGraphDelete = (graph: WorkflowNode) => {
    graph.children?.forEach((child) => {
      if (child.type === WORKFLOW_NODE_TYPES.GRAPH_NODE || child.type === WORKFLOW_NODE_TYPES.SUBGRAPH_NODE) {
        recursiveGraphDelete(child);
      } else {
        dispatch(deleteOperation({ nodeId: child.id, isTrigger: false, clearFocus }));
      }
    });
    dispatch(deleteOperation({ nodeId: graph.id, isTrigger: false, clearFocus }));
  };

  recursiveGraphDelete(graphNode);
  return;
});

export type DeleteOperationsPayload = {
  nodeIds: string[];
};

// Deletes multiple selected nodes at once. Operation nodes are removed individually;
// scope/graph nodes are removed recursively via deleteGraphNode. The panel is cleared once.
export const deleteOperations = createAsyncThunk(
  'deleteOperations',
  async (deletePayload: DeleteOperationsPayload, { getState, dispatch }) => {
    const { nodeIds } = deletePayload;
    const state = getState() as RootState;
    if (!nodeIds || nodeIds.length === 0 || (state.designerOptions && isWorkflowEditLocked(state.designerOptions))) {
      return;
    }

    dispatch(clearFocusNode());
    dispatch(clearPanel());

    for (const nodeId of nodeIds) {
      const state = getState() as RootState;
      if (isNodeOrAncestorRemovedInCompare(state.compare, state.workflow?.nodesMetadata, nodeId)) {
        continue;
      }
      const workflowNode = getWorkflowNodeFromGraphState(state.workflow, nodeId);
      const isTrigger = getRecordEntry(state.workflow.nodesMetadata, nodeId)?.isTrigger ?? false;
      if (
        workflowNode &&
        (workflowNode.type === WORKFLOW_NODE_TYPES.GRAPH_NODE || workflowNode.type === WORKFLOW_NODE_TYPES.SUBGRAPH_NODE)
      ) {
        dispatch(deleteGraphNode({ graphId: nodeId, graphNode: workflowNode, clearFocus: false }));
      } else {
        dispatch(deleteOperation({ nodeId, isTrigger, clearFocus: false }));
      }
    }
  }
);

export const deleteMcpServerNode = createAsyncThunk(
  'deleteMcpServer',
  async (deletePayload: { agentId: string; toolId: string; clearFocus?: boolean }, { getState, dispatch }) => {
    const { agentId, toolId, clearFocus = true } = deletePayload;
    const initialState = getState() as RootState;
    if (
      (initialState.designerOptions && isWorkflowEditLocked(initialState.designerOptions)) ||
      isNodeOrAncestorRemovedInCompare(initialState.compare, initialState.workflow?.nodesMetadata, toolId) ||
      isNodeOrAncestorRemovedInCompare(initialState.compare, initialState.workflow?.nodesMetadata, agentId)
    ) {
      return;
    }

    if (clearFocus) {
      dispatch(clearFocusNode());
      dispatch(clearPanel());
    }

    dispatch(deleteMcpServer({ agentId, toolId }));
  }
);
