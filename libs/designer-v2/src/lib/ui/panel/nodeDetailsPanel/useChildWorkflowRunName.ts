import constants from '../../../common/constants';
import type { RootState } from '../../../core';
import { useRunData } from '../../../core/state/workflow/workflowSelectors';
import { canAttributeRunningChildRun, getChildRunNameFromOutputs, getChildWorkflowIdFromInputs } from './childWorkflowHelpers';
import type { RawInputsOutputs } from './useRawInputsOutputs';
import { equals, RunService } from '@microsoft/logic-apps-shared';
import { type QueryState, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { useSelector } from 'react-redux';

const childRunLookupIntervalMs = 5000;
const maxChildRunLookups = 12;

const getLookupCount = (state?: QueryState<unknown, unknown>) => (state?.dataUpdateCount ?? 0) + (state?.errorUpdateCount ?? 0);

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

  const queryClient = useQueryClient();
  // Lookups already made for this child run (possibly by another consumer) when the lookup was last enabled,
  // so each time the panel or menu is shown it polls with a fresh budget.
  const lookupCountAtEnable = useRef(0);
  useEffect(() => {
    if (shouldLookup) {
      lookupCountAtEnable.current = getLookupCount(
        queryClient.getQueryState(['runningChildWorkflowRun', { childWorkflowId, clientTrackingId, startTime }])
      );
    }
  }, [shouldLookup, queryClient, childWorkflowId, clientTrackingId, startTime]);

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
        data === null && getLookupCount(query.state) - lookupCountAtEnable.current < maxChildRunLookups ? childRunLookupIntervalMs : false,
    }
  );

  if (headerRunName) {
    return headerRunName;
  }
  // A cached lookup result is stale once the action is no longer Running.
  return shouldLookup ? (runningChildRunName ?? undefined) : undefined;
};
