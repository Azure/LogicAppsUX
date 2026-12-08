import constants from '../../../common/constants';
import { useRunData } from '../../../core/state/workflow/workflowSelectors';
import { equals, getObjectPropertyValue, isNullOrEmpty, RunService } from '@microsoft/logic-apps-shared';
import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';

/** Extracts the child run ID from the bound outputs of a Workflow action. */
export const getChildRunNameFromOutputs = (outputs: any): string | undefined => {
  if (!isNullOrEmpty(outputs)) {
    return getObjectPropertyValue(outputs, ['headers', 'value', 'x-ms-workflow-run-id']);
  }
  return undefined;
};

/** Extracts the child workflow ID from the bound inputs of a Workflow action. */
export const getChildWorkflowIdFromInputs = (childWorkflowInputs: any): string | undefined => {
  if (!isNullOrEmpty(childWorkflowInputs)) {
    const workflow = getObjectPropertyValue(childWorkflowInputs, ['host.workflow.id']);
    if (!isNullOrEmpty(workflow)) {
      return workflow.value;
    }
  }
  return undefined;
};

/**
 * Resolves the child run name for a Workflow action.
 * The `x-ms-workflow-run-id` output header is written only when the child completes, so while the
 * action is Running the child run is looked up by the action's client tracking ID instead.
 */
export const useChildWorkflowRunName = (nodeId: string, enabled: boolean): string | undefined => {
  const runData = useRunData(nodeId) as
    | { status?: string; startTime?: string; correlation?: { clientTrackingId?: string }; inputs?: any; outputs?: any }
    | undefined;

  const headerRunName = useMemo(() => getChildRunNameFromOutputs(runData?.outputs), [runData?.outputs]);
  const childWorkflowId = useMemo(() => getChildWorkflowIdFromInputs(runData?.inputs), [runData?.inputs]);
  const clientTrackingId = runData?.correlation?.clientTrackingId;
  const startTime = runData?.startTime;

  const shouldLookup =
    enabled && !headerRunName && equals(runData?.status, constants.FLOW_STATUS.RUNNING) && !!childWorkflowId && !!clientTrackingId;

  const { data: runningChildRunName } = useQuery(
    ['runningChildWorkflowRun', { childWorkflowId, clientTrackingId, startTime }],
    async () => {
      const run = await RunService().findChildWorkflowRun?.(childWorkflowId as string, clientTrackingId as string, startTime);
      return run?.name ?? null;
    },
    { enabled: shouldLookup, refetchOnWindowFocus: false, retry: false }
  );

  return headerRunName ?? (shouldLookup ? (runningChildRunName ?? undefined) : undefined);
};
