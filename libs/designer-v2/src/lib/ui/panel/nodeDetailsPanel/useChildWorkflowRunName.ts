import constants from '../../../common/constants';
import type { RootState } from '../../../core';
import { useRunData } from '../../../core/state/workflow/workflowSelectors';
import { canAttributeRunningChildRun, getChildRunNameFromOutputs, getChildWorkflowIdFromInputs } from './childWorkflowHelpers';
import type { RawInputsOutputs } from './useRawInputsOutputs';
import { equals, RunService } from '@microsoft/logic-apps-shared';
import { useQuery } from '@tanstack/react-query';
import { useSelector } from 'react-redux';

const childRunLookupIntervalMs = 5000;
const maxChildRunLookups = 12;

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

  const canLookup =
    enabled && !headerRunName && equals(runData?.status, constants.FLOW_STATUS.RUNNING) && !!childWorkflowId && !!clientTrackingId;
  const shouldLookup = useSelector(
    (state: RootState) =>
      canLookup && canAttributeRunningChildRun(nodeId, childWorkflowId as string, state.workflow.operations, state.workflow.nodesMetadata)
  );

  const { data: runningChildRunName } = useQuery(
    ['runningChildWorkflowRun', { childWorkflowId, clientTrackingId, startTime }],
    async () => {
      const run = await RunService().findChildWorkflowRun?.(childWorkflowId as string, clientTrackingId as string, startTime);
      return run?.name ?? null;
    },
    {
      enabled: shouldLookup,
      refetchOnWindowFocus: false,
      retry: false,
      // The child run may not be listed yet on the first lookup, so unresolved (null) results are revalidated.
      staleTime: 0,
      refetchOnMount: (query) => query.state.data === null,
      refetchInterval: (data, query) =>
        data === null && query.state.dataUpdateCount < maxChildRunLookups ? childRunLookupIntervalMs : false,
    }
  );

  if (headerRunName) {
    return headerRunName;
  }
  // A cached lookup result is stale once the action is no longer Running.
  return shouldLookup ? (runningChildRunName ?? undefined) : undefined;
};
