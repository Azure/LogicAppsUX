import constants from '../../../../common/constants';
import { openKindChangeDialog } from '../../../state/modal/modalSlice';
import { isA2AWorkflow } from '../../../state/workflow/helper';
import { WorkflowKind } from '../../../state/workflow/workflowInterfaces';
import { replaceOperationDefinition, setWorkflowKind } from '../../../state/workflow/workflowSlice';
import type { RootState } from '../../../store';
import { isNodeRemovedInCompare } from '../../../utils/compare';
import { addOperationRunAfter } from '../runafter';
import { equals, getRecordEntry, type LogicAppsV2 } from '@microsoft/logic-apps-shared';
import type { AnyAction, ThunkDispatch } from '@reduxjs/toolkit';

export const isA2ATriggerOperation = (operation: LogicAppsV2.OperationDefinition | undefined): boolean =>
  Boolean(operation && equals(operation.type, 'Request') && equals((operation as LogicAppsV2.TriggerDefinition).kind, 'Agent'));

export const checkTriggerKindCompatibility = (
  rootState: RootState,
  baselineTrigger: LogicAppsV2.OperationDefinition,
  dispatch: ThunkDispatch<unknown, unknown, AnyAction>
): boolean => {
  const { workflow: workflowState, compare } = rootState;
  const isA2ATrigger = isA2ATriggerOperation(baselineTrigger);

  if (equals(workflowState.workflowKind, WorkflowKind.STATELESS) && isA2ATrigger) {
    dispatch(openKindChangeDialog({ type: 'fromStateless' }));
    return false;
  }

  if (isA2AWorkflow(workflowState)) {
    if (!isA2ATrigger) {
      const workflowHasHandoffs = Object.entries(workflowState.nodesMetadata).some(
        ([id, node]) => !isNodeRemovedInCompare(compare, id) && Object.values(node?.handoffs ?? {}).length > 0
      );
      if (workflowHasHandoffs) {
        dispatch(openKindChangeDialog({ type: 'toStateful' }));
        return false;
      }
    }
  } else if (isA2ATrigger) {
    const liveAgentIds = new Set(
      Object.entries(workflowState.operations)
        .filter(([id, op]) => !isNodeRemovedInCompare(compare, id) && equals(op?.type, constants.NODE.TYPE.AGENT))
        .map(([id]) => id)
    );
    const workflowHasActionsAfterAgent = Object.entries(workflowState.operations).some(([id, node]) => {
      if (isNodeRemovedInCompare(compare, id)) {
        return false;
      }
      const runningAfter = Object.keys((node as LogicAppsV2.ActionDefinition)?.runAfter ?? {});
      return runningAfter.some((predId) => liveAgentIds.has(predId));
    });
    if (workflowHasActionsAfterAgent) {
      dispatch(openKindChangeDialog({ type: 'toA2A' }));
      return false;
    }
  }

  return true;
};

export const applyTriggerKindTransition = async (
  wasA2A: boolean,
  triggerId: string,
  baselineTrigger: LogicAppsV2.OperationDefinition,
  getState: () => RootState,
  dispatch: ThunkDispatch<unknown, unknown, AnyAction>
): Promise<void> => {
  const isA2ATrigger = isA2ATriggerOperation(baselineTrigger);
  const currentState = getState();
  const { workflow: workflowState, compare } = currentState;
  // Derive live top-level Agent nodes from the root graph children and live Draft `runAfter`
  // dependencies instead of merged `workflowState.graph.edges`, which may include removed
  // baseline edges (e.g. Prod `AgentTrigger -> MyAgent` vs Draft `HttpTrigger -> Compose -> MyAgent`).
  const liveRootAgentIds = (workflowState.graph?.children ?? [])
    .map((child) => child.id)
    .filter((childId) => {
      if (equals(childId, triggerId) || isNodeRemovedInCompare(compare, childId)) {
        return false;
      }
      const childOp = getRecordEntry(workflowState.operations, childId);
      return Boolean(childOp && equals(childOp.type, constants.NODE.TYPE.AGENT));
    });

  if (wasA2A && !isA2ATrigger) {
    dispatch(setWorkflowKind(WorkflowKind.STATEFUL));
    for (const childId of liveRootAgentIds) {
      const childOp = getRecordEntry(getState().workflow.operations, childId) as LogicAppsV2.ActionDefinition | undefined;
      if (!childOp?.runAfter) {
        continue;
      }
      const nextRunAfter: LogicAppsV2.RunAfter = {};
      let removedAny = false;
      for (const [parentId, statuses] of Object.entries(childOp.runAfter)) {
        if (equals(parentId, triggerId)) {
          removedAny = true;
        } else {
          nextRunAfter[parentId] = statuses;
        }
      }
      if (removedAny) {
        dispatch(
          replaceOperationDefinition({
            nodeId: childId,
            operationDefinition: {
              ...childOp,
              runAfter: nextRunAfter,
            },
          })
        );
      }
    }
  } else if (!wasA2A && isA2ATrigger) {
    dispatch(setWorkflowKind(WorkflowKind.AGENT));
    for (const childId of liveRootAgentIds) {
      const childOp = getRecordEntry(getState().workflow.operations, childId) as LogicAppsV2.ActionDefinition | undefined;
      const runAfterKeys = Object.keys(childOp?.runAfter ?? {});
      const hasLiveActionPredecessor = runAfterKeys.some(
        (parentId) => !equals(parentId, triggerId) && !isNodeRemovedInCompare(compare, parentId)
      );
      const alreadyRunsAfterTrigger = runAfterKeys.some((parentId) => equals(parentId, triggerId));
      if (!hasLiveActionPredecessor && !alreadyRunsAfterTrigger) {
        await dispatch(
          addOperationRunAfter({
            parentOperationId: triggerId,
            childOperationId: childId,
          })
        );
      }
    }
  }
};
