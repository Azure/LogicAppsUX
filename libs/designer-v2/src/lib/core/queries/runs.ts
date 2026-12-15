import { replaceEqualDeep, useMutation, useQuery, useQueries, useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import {
  type ChatHistory,
  isNullOrUndefined,
  type LogicAppsV2,
  type Run,
  type RunError,
  type RunFilterOptions,
  RunService,
} from '@microsoft/logic-apps-shared';
import { getReactQueryClient } from '../ReactQueryProvider';
import { isRunError } from '@microsoft/designer-ui';
import constants from '../../common/constants';
import { useCallback, useMemo } from 'react';
import { nanoid } from '@reduxjs/toolkit';
import isEqual from 'lodash.isequal';

const queryOpts = {
  cacheTime: 1000 * 60 * 60 * 24,
  refetchOnMount: false,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
};

export const runsQueriesKeys = {
  runs: 'runs',
  run: 'run',
  allRuns: 'allRuns',
  useNodeRepetition: 'useNodeRepetition',
  useConditionOutputs: 'useConditionOutputs',
  useNodeRepetitions: 'useNodeRepetitions',
  useScopeFailedRepetitions: 'useScopeFailedRepetitions',
  useAgentRepetition: 'useAgentRepetition',
  useAgentActionsRepetition: 'useAgentActionsRepetition',
  useActionsChatHistory: 'useActionsChatHistory',
  useRunChatHistory: 'useRunChatHistory',
  useAgentChatInvokeUri: 'useAgentChatInvokeUri',
  useRunInstance: 'useRunInstance',
  useResubmitRun: 'useResubmitRun',
  useCancelRun: 'useCancelRun',
};

export const useRunsInfiniteQuery = (enabled = false, filters?: RunFilterOptions) => {
  const queryClient = useQueryClient();

  return useInfiniteQuery(
    [runsQueriesKeys.runs, filters],
    async ({ pageParam }: { pageParam?: string }) => {
      // pageParam is the nextLink when provided
      if (!pageParam) {
        const firstRuns = await RunService().getRuns(filters);
        return { runs: firstRuns.runs ?? [], nextLink: firstRuns?.nextLink };
      }
      const moreRuns = await RunService().getMoreRuns(pageParam);
      return { runs: moreRuns.runs ?? [], nextLink: moreRuns.nextLink };
    },
    {
      enabled,
      ...queryOpts,
      refetchInterval: enabled ? constants.RUN_POLLING_INTERVAL_IN_MS : false,
      getNextPageParam: (lastPage) => lastPage.nextLink ?? undefined,
      // Seed flattened runs and per-run cache entries so `useRun` can read
      // them without an extra fetch when available.
      onSuccess: (data) => {
        try {
          queryClient.invalidateQueries([runsQueriesKeys.allRuns]);
          queryClient.setQueryData([runsQueriesKeys.allRuns], (_currentRuns: Record<string, Run> = {}) => {
            const allRuns: Run[] = (data?.pages ?? []).flatMap((p: any) => p.runs ?? []);
            const currentRuns = { ..._currentRuns } as Record<string, Run>;
            allRuns.forEach((run) => {
              if (run?.id) {
                queryClient.setQueryData([runsQueriesKeys.run, run.id], run);
                currentRuns[run.id] = run;
              }
            });
            return currentRuns;
          });
        } catch {
          // best-effort
        }
      },
    }
  );
};

export const useAllRuns = () => {
  const { data: allRuns = {} } = useQuery<Record<string, Run>>([runsQueriesKeys.allRuns], () => ({}), {
    ...queryOpts,
    // This query is populated by useRunsInfiniteQuery, not fetched directly
    enabled: false,
  });

  return useMemo(() => {
    return Object.values(allRuns)
      .filter((run): run is Run => run !== undefined && run !== null)
      .sort((a, b) => {
        const toMillis = (v: any) => (typeof v === 'number' ? v : v ? Date.parse(String(v)) : 0);
        return toMillis(b.properties.startTime) - toMillis(a.properties.startTime);
      });
  }, [allRuns]);
};

export const useRun = (runId: string | undefined, enabled = true) => {
  const queryClient = useQueryClient();
  return useQuery(
    [runsQueriesKeys.run, runId],
    async () => {
      if (!runId) {
        throw new Error('Run ID is required');
      }
      const fetchedRun = await RunService().getRun(runId);
      if (isRunError(fetchedRun)) {
        throw new Error('Run not found');
      }
      // Set in all runs object
      queryClient.setQueryData([runsQueriesKeys.allRuns], (old: Record<string, Run> | undefined) => ({
        ...old,
        [fetchedRun.id]: fetchedRun,
      }));

      // When a run reaches terminal status, refresh the runs list
      if (fetchedRun.properties.status !== constants.FLOW_STATUS.RUNNING) {
        queryClient.invalidateQueries([runsQueriesKeys.runs]);
      }

      return fetchedRun;
    },
    {
      ...queryOpts,
      enabled: !!runId && enabled,
      // If the run is running, poll for updates
      refetchInterval: () => {
        const run = queryClient.getQueryData<Run>([runsQueriesKeys.run, runId]);
        if (run && run.properties.status === constants.FLOW_STATUS.RUNNING) {
          return constants.RUN_POLLING_INTERVAL_IN_MS;
        }
        return false;
      },
    }
  );
};

export class RunNotFoundError extends Error {
  constructor(runId: string) {
    super(`Run '${runId}' not found`);
    this.name = 'RunNotFoundError';
  }
}

const RUN_NOT_FOUND_CODES = new Set(['workflowrunnotfound']);

const isRunNotFoundError = (error: any): boolean => {
  const code = error?.error?.code ?? error?.response?.data?.error?.code ?? error?.code;
  return typeof code === 'string' && RUN_NOT_FOUND_CODES.has(code.toLowerCase());
};

export const useRunsByIds = (runIds: string[]) => {
  const queryClient = useQueryClient();
  const results = useQueries({
    queries: runIds.map((runId) => ({
      queryKey: [runsQueriesKeys.run, runId],
      queryFn: async () => {
        let fetchedRun: Run | RunError;
        try {
          fetchedRun = await RunService().getRun(runId);
        } catch (error) {
          throw isRunNotFoundError(error) ? new RunNotFoundError(runId) : error;
        }
        if (isRunError(fetchedRun)) {
          throw isRunNotFoundError(fetchedRun) ? new RunNotFoundError(runId) : new Error(fetchedRun.error.message);
        }
        queryClient.setQueryData([runsQueriesKeys.allRuns], (old: Record<string, Run> | undefined) => ({
          ...old,
          [fetchedRun.id]: fetchedRun,
        }));
        return fetchedRun;
      },
      ...queryOpts,
      retry: (failureCount: number, error: unknown) => !(error instanceof RunNotFoundError) && failureCount < 3,
      enabled: !!runId,
    })),
  });

  return useMemo(
    () => ({
      data: results.filter((r) => r.isSuccess && r.data).map((r) => r.data as Run),
      isFetching: results.some((r) => r.isFetching),
      isError: results.some((r) => r.isError),
      // Lookup failures other than "run not found" (e.g. auth or network errors)
      error: results.find((r) => r.isError && !(r.error instanceof RunNotFoundError))?.error,
      refetch: () => results.forEach((r) => r.refetch()),
    }),
    [results]
  );
};

export const getRun = (runId: string) => {
  const queryClient = getReactQueryClient();
  return queryClient.fetchQuery(
    [runsQueriesKeys.run, runId],
    async () => {
      const fetchedRun = await RunService().getRun(runId);
      if (isRunError(fetchedRun)) {
        throw new Error('Run not found');
      }
      return fetchedRun;
    },
    {
      ...queryOpts,
      cacheTime: 1000 * 10,
    }
  );
};

type SkippedNodeRepetition = {
  properties: { status: string; inputsLink: null; outputsLink: null; startTime: null; endTime: null; trackingId: null; correlation: null };
};
type NodeRepetitionResponse = (LogicAppsV2.RunRepetition | SkippedNodeRepetition) & { loopPayloadRevision?: string };

function shareLoopPayloadRevision(previous: NodeRepetitionResponse | undefined, next: NodeRepetitionResponse): NodeRepetitionResponse {
  const before = previous?.properties;
  const after = next.properties;
  const samePayload =
    !!before &&
    isEqual(before.inputsLink ?? null, after.inputsLink ?? null) &&
    isEqual(before.outputsLink ?? null, after.outputsLink ?? null) &&
    isEqual('inputs' in before ? before.inputs : undefined, 'inputs' in after ? after.inputs : undefined) &&
    isEqual('outputs' in before ? before.outputs : undefined, 'outputs' in after ? after.outputs : undefined);

  // The token belongs to this cached response, not the current Redux selection. Query keys never contain links.
  const revision = (samePayload && previous?.loopPayloadRevision) || nanoid();
  return replaceEqualDeep(previous, { ...next, loopPayloadRevision: revision });
}

export const useNodeRepetition = (
  isEnabled: boolean,
  nodeId: string,
  runId: string | undefined,
  repetitionName: string | undefined,
  parentStatus: string | undefined,
  parentRunIndex: number | undefined,
  isWithinAgenticLoop: boolean
) => {
  return useQuery<NodeRepetitionResponse>(
    [runsQueriesKeys.useNodeRepetition, { nodeId, runId, repetitionName, parentStatus, parentRunIndex }],
    async () => {
      if (parentStatus === constants.FLOW_STATUS.SKIPPED) {
        return {
          properties: {
            status: constants.FLOW_STATUS.SKIPPED,
            inputsLink: null,
            outputsLink: null,
            startTime: null,
            endTime: null,
            trackingId: null,
            correlation: null,
          },
        };
      }

      return await RunService().getRepetition({ nodeId, runId }, repetitionName!);
    },
    {
      ...queryOpts,
      retryOnMount: false,
      structuralSharing: shareLoopPayloadRevision,
      enabled: repetitionName !== undefined && parentRunIndex !== undefined && isEnabled && !isWithinAgenticLoop,
    }
  );
};

export const useConditionOutputs = (
  nodeId: string,
  runId: string | undefined,
  repetitionName: string | undefined,
  runData:
    | Pick<LogicAppsV2.WorkflowRunAction, 'outputsLink' | 'correlation' | 'startTime' | 'endTime'>
    | { outputsLink: null; correlation: null; startTime: null; endTime: null }
    | undefined,
  enabled: boolean,
  loopPayloadRevision?: string
) => {
  const outputsLink = runData?.outputsLink;
  const canFetch = enabled && !!runId && !!outputsLink?.uri && !outputsLink.secureData;
  // Use the opaque loopPayloadRevision for loop repetitions so refreshed output links invalidate
  // the cache even when tracking ID and timestamps are unchanged, without putting SAS URIs in keys.
  const { data } = useQuery<unknown>(
    [
      runsQueriesKeys.useConditionOutputs,
      runId,
      nodeId,
      repetitionName,
      ...(loopPayloadRevision !== undefined
        ? [loopPayloadRevision]
        : [runData?.correlation?.actionTrackingId, runData?.startTime, runData?.endTime]),
    ],
    async () => (await RunService().getActionLinks({ outputsLink }, nodeId)).outputs ?? null,
    {
      ...queryOpts,
      enabled: canFetch,
      retry: false,
    }
  );
  return canFetch ? data : undefined;
};

export const getRunRepetition = async (nodeId: string, runId: string, repetitionName: string) => {
  const queryClient = getReactQueryClient();
  return queryClient.fetchQuery(
    [runsQueriesKeys.useNodeRepetition, { nodeId, runId, repetitionName }],
    async () => {
      return await RunService().getRepetition({ nodeId, runId }, repetitionName);
    },
    {
      ...queryOpts,
    }
  );
};

export const useNodeRepetitions = (isEnabled: boolean, nodeId: string, runId: string | undefined) => {
  return useQuery(
    [runsQueriesKeys.useNodeRepetitions, { nodeId, runId }],
    async () => {
      return await RunService().getRepetitions({ nodeId, runId });
    },
    {
      ...queryOpts,
      retryOnMount: false,
      enabled: isEnabled,
    }
  );
};

export const getNodeRepetitions = async (nodeId: string, runId: string, noCache = false) => {
  const queryClient = getReactQueryClient();
  return queryClient.fetchQuery(
    [runsQueriesKeys.useNodeRepetitions, { nodeId, runId }],
    async () => {
      return await RunService().getRepetitions({ nodeId, runId });
    },
    {
      ...queryOpts,
      cacheTime: noCache ? 0 : queryOpts.cacheTime,
    }
  );
};

type FailedScopeRepetition = { properties?: Pick<LogicAppsV2.WorkflowRunAction, 'repetitionIndexes'> };

export const useScopeFailedRepetitions = (
  normalizedType: string,
  nodeId: string,
  runId: string | undefined,
  parentRunIndexes?: Readonly<Record<string, number>>
) => {
  const selectFailures = useCallback(
    (repetitions: FailedScopeRepetition[]) => parseFailedRepetitions(repetitions, nodeId, parentRunIndexes),
    [nodeId, parentRunIndexes]
  );
  return useQuery(
    // The cache now stores coordinates rather than flattened indices, so it must not reuse older persisted results.
    [runsQueriesKeys.useScopeFailedRepetitions, { nodeId, runId }, 'coordinates'],
    async () => {
      let failedRunRepetitions: LogicAppsV2.RunRepetition[] = [];
      try {
        const firstFailedActions = await RunService().getScopeRepetitions({ nodeId, runId }, constants.FLOW_STATUS.FAILED);
        failedRunRepetitions.push(...(firstFailedActions?.value ?? []));
        let nextLink = firstFailedActions?.nextLink;

        while (nextLink) {
          const moreActions = await RunService().getMoreScopeRepetitions(nextLink);
          failedRunRepetitions.push(...(moreActions?.value ?? []));
          nextLink = moreActions?.nextLink;
        }
      } catch {
        failedRunRepetitions = [];
      }

      // Cache only coordinates, not run payloads or links; observers select their own parent iteration.
      return failedRunRepetitions.map(({ properties }) => ({ properties: { repetitionIndexes: properties?.repetitionIndexes } }));
    },
    {
      ...queryOpts,
      select: selectFailures,
      enabled: Boolean(runId) && (normalizedType === constants.NODE.TYPE.FOREACH || normalizedType === constants.NODE.TYPE.UNTIL),
    }
  );
};

export const useAgentRepetition = (
  isEnabled: boolean,
  nodeId: string,
  runId: string | undefined,
  repetitionName: string,
  parentStatus: string | undefined,
  runIndex: number | undefined
) => {
  return useQuery(
    [runsQueriesKeys.useAgentRepetition, { nodeId, runId, repetitionName, parentStatus, runIndex }],
    async () => {
      return RunService().getAgentRepetition({ nodeId, runId }, repetitionName);
    },
    {
      ...queryOpts,
      retryOnMount: false,
      enabled: isEnabled,
    }
  );
};

export const getAgentRepetition = async (nodeId: string, runId: string, repetitionName: string) => {
  const queryClient = getReactQueryClient();
  return queryClient.fetchQuery(
    [runsQueriesKeys.useAgentRepetition, { nodeId, runId, repetitionName }],
    async () => {
      return RunService().getAgentRepetition({ nodeId, runId }, repetitionName);
    },
    {
      ...queryOpts,
    }
  );
};

export const useAgentRepetitions = (isEnabled: boolean, nodeId: string, runId: string | undefined) => {
  return useQuery(
    [runsQueriesKeys.useAgentRepetition, { nodeId, runId }],
    async () => {
      return await RunService().getAgentRepetitions({ nodeId, runId });
    },
    {
      ...queryOpts,
      retryOnMount: false,
      enabled: isEnabled,
    }
  );
};

export const getAgentRepetitions = async (nodeId: string, runId: string, noCache = false) => {
  const queryClient = getReactQueryClient();
  return queryClient.fetchQuery(
    [runsQueriesKeys.useAgentRepetition, { nodeId, runId }],
    async () => {
      return await RunService().getAgentRepetitions({ nodeId, runId });
    },
    {
      ...queryOpts,
      cacheTime: noCache ? 0 : queryOpts.cacheTime,
    }
  );
};

export const useResubmitRun = (runId: string, triggerName: string) => {
  return useMutation([runsQueriesKeys.useResubmitRun, { runId }], async () => {
    return await RunService().resubmitRun?.(runId, triggerName);
  });
};

export const useCancelRun = (runId: string) => {
  return useMutation([runsQueriesKeys.useCancelRun, { runId }], async () => {
    return await RunService().cancelRun(runId);
  });
};

export const useAgentActionsRepetition = (
  isEnabled: boolean,
  nodeId: string,
  runId: string | undefined,
  repetitionName: string,
  runIndex: number | undefined
) => {
  return useQuery(
    [runsQueriesKeys.useAgentActionsRepetition, { nodeId, runId, repetitionName, runIndex }],
    async () => fetchAgentActionsRepetition(nodeId, runId, repetitionName),
    {
      ...queryOpts,
      retryOnMount: false,
      enabled: isEnabled,
    }
  );
};

export const getAgentActionsRepetition = async (
  nodeId: string,
  runId: string | undefined,
  repetitionName: string,
  runIndex: number | undefined,
  noCache = false
) => {
  const queryClient = getReactQueryClient();
  return queryClient.fetchQuery(
    [runsQueriesKeys.useAgentActionsRepetition, { nodeId, runId, repetitionName, runIndex }],
    async () => fetchAgentActionsRepetition(nodeId, runId, repetitionName),
    {
      ...queryOpts,
      cacheTime: noCache ? 0 : queryOpts.cacheTime,
    }
  );
};

const fetchAgentActionsRepetition = async (nodeId: string, runId: string | undefined, repetitionName: string) => {
  const allActions: LogicAppsV2.RunRepetition[] = [];
  const firstActions = await RunService().getAgentActionsRepetition({ nodeId, runId }, repetitionName);
  allActions.push(...(firstActions?.value ?? []));
  let nextLink = firstActions.nextLink;
  while (nextLink) {
    const moreActions = await RunService().getMoreAgentActionsRepetition(nextLink);
    allActions.push(...(moreActions?.value ?? []));
    nextLink = moreActions?.nextLink;
  }
  return allActions;
};

export const useActionsChatHistory = (nodeIds: string[], runId: string | undefined, isEnabled: boolean) => {
  return useQuery(
    [runsQueriesKeys.useActionsChatHistory, { nodeIds, runId }],
    async () => {
      const allMessages: ChatHistory[] = [];
      for (const nodeId of nodeIds) {
        const messages = await RunService().getActionChatHistory({ nodeId, runId });
        allMessages.push({ nodeId, messages });
      }
      return allMessages;
    },
    {
      ...queryOpts,
      retryOnMount: false,
      enabled: isEnabled && runId !== undefined && nodeIds?.length > 0,
    }
  );
};

export const useRunChatHistory = (runId: string | undefined, isEnabled: boolean) => {
  return useQuery(
    [runsQueriesKeys.useRunChatHistory, { runId }],
    async () => {
      if (isNullOrUndefined(runId)) {
        return null;
      }
      const messages = (await RunService().getRunChatHistory(runId)) ?? [];
      const sortedMessages = messages.sort((a: any, b: any) => {
        const dateA = new Date(a.timestamp);
        const dateB = new Date(b.timestamp);
        return dateB.getTime() - dateA.getTime();
      });
      return [
        {
          nodeId: 'root',
          messages: sortedMessages,
        },
      ];
    },
    {
      ...queryOpts,
      retryOnMount: false,
      enabled: isEnabled && runId !== undefined,
    }
  );
};

export const useChatHistory = (isMonitoringView: boolean, runId: string | undefined, nodeIds: string[] = [], isA2AWorkflow: boolean) => {
  const actionHistoryQuery = useActionsChatHistory(nodeIds, runId, isMonitoringView && !isA2AWorkflow);

  const runHistoryQuery = useRunChatHistory(runId, isMonitoringView && isA2AWorkflow);

  return isA2AWorkflow ? runHistoryQuery : actionHistoryQuery;
};

export const useAgentChatInvokeUri = (isMonitoringView: boolean, isAgenticWorkflow: boolean, id: string | undefined) => {
  return useQuery(
    [runsQueriesKeys.useAgentChatInvokeUri, { id }],
    async () => {
      if (isNullOrUndefined(id)) {
        return null;
      }
      const uri = await RunService().getAgentChatInvokeUri({
        idSuffix: id,
      });
      return uri ?? '';
    },
    {
      ...queryOpts,
      retryOnMount: false,
      enabled: isMonitoringView && isAgenticWorkflow && id !== undefined,
    }
  );
};

export const parseFailedRepetitions = (
  failedRunRepetitions: readonly FailedScopeRepetition[],
  nodeId: string,
  parentRunIndexes: Readonly<Record<string, number>> = {}
): number[] => {
  // Early return for empty input
  if (!failedRunRepetitions?.length) {
    return [];
  }

  // Extract and filter valid indices in a single pass
  const parentIndexes = Object.entries(parentRunIndexes);
  const failedIndices = failedRunRepetitions
    .map((repetition) => {
      const indexes = repetition.properties?.repetitionIndexes;
      // A failure without every selected parent coordinate cannot safely identify this nested iteration.
      if (
        !parentIndexes.every(([scopeName, itemIndex]) =>
          indexes?.some((item) => item.scopeName === scopeName && item.itemIndex === itemIndex)
        )
      ) {
        return undefined;
      }
      const scopeObject = indexes?.find((item) => item.scopeName === nodeId);

      // Return the itemIndex if found, otherwise undefined
      return scopeObject?.itemIndex;
    })
    // Filter out undefined values and ensure we have numbers
    .filter((index): index is number => index !== undefined && index !== null && typeof index === 'number');

  // Sort in ascending order
  return failedIndices.sort((a, b) => a - b);
};
