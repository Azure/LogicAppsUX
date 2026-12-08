import constants from '../../../common/constants';
import { useRunData } from '../../../core/state/workflow/workflowSelectors';
import { getChildRunNameFromOutputs, getChildWorkflowIdFromInputs } from './childWorkflowHelpers';
import type { RawInputsOutputs } from './useRawInputsOutputs';
import { equals, RunService } from '@microsoft/logic-apps-shared';
import { useQuery } from '@tanstack/react-query';

/**
 * Resolves the child run name for a Workflow action.
 * The `x-ms-workflow-run-id` output header is written only when the child completes, so while the
 * action is Running the child run is looked up by the action's client tracking ID instead.
 */
export const useChildWorkflowRunName = (
  nodeId: string,
  rawInputsOutputs: RawInputsOutputs | undefined,
  enabled: boolean
): string | undefined => {
  const runData = useRunData(nodeId);

  const headerRunName = getChildRunNameFromOutputs(rawInputsOutputs?.outputs);
  const childWorkflowId = getChildWorkflowIdFromInputs(rawInputsOutputs?.inputs);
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

  if (headerRunName) {
    return headerRunName;
  }
  // A cached lookup result is stale once the action is no longer Running.
  return shouldLookup ? (runningChildRunName ?? undefined) : undefined;
};
