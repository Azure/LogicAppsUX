import { describe, test, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  useScopeFailedRepetitions,
  useAgentActionsRepetition,
  useConditionOutputs,
  parseFailedRepetitions,
  runsQueriesKeys,
  useRunsByIds,
} from '../runs';
import { RunService, InitRunService } from '@microsoft/logic-apps-shared';
import constants from '../../../common/constants';
import type { LogicAppsV2 } from '@microsoft/logic-apps-shared';
import React from 'react';

// Mock the RunService
vi.mock('@microsoft/logic-apps-shared', async () => {
  const actual = await vi.importActual('@microsoft/logic-apps-shared');
  return {
    ...actual,
    RunService: vi.fn(),
    InitRunService: vi.fn(),
  };
});

describe('runs queries', () => {
  let queryClient: QueryClient;
  let mockRunService: any;

  beforeEach(() => {
    queryClient = new QueryClient({
      defaultOptions: {
        queries: {
          retry: false,
        },
      },
    });

    mockRunService = {
      getScopeRepetitions: vi.fn(),
      getMoreScopeRepetitions: vi.fn(),
      getAgentActionsRepetition: vi.fn(),
      getMoreAgentActionsRepetition: vi.fn(),
      getActionLinks: vi.fn(),
    };

    vi.mocked(RunService).mockReturnValue(mockRunService);
  });

  afterEach(() => {
    vi.clearAllMocks();
    queryClient.clear();
  });

  const createWrapper = ({ children }: { children: React.ReactNode }) =>
    React.createElement(QueryClientProvider, { client: queryClient }, children);

  test('loads only linked condition outputs and keeps different repetitions isolated', async () => {
    const outputsLink = { uri: 'fixture-condition-outputs', contentSize: 32 };
    const runData = { outputsLink, correlation: null, startTime: 'start', endTime: 'end' };
    mockRunService.getActionLinks.mockResolvedValueOnce({ outputs: { expressionResult: true } });
    const { result, rerender } = renderHook(({ repetition }) => useConditionOutputs('Condition', 'run', repetition, runData, true), {
      initialProps: { repetition: '000000' },
      wrapper: createWrapper,
    });
    await waitFor(() => expect(result.current).toEqual({ expressionResult: true }));
    expect(mockRunService.getActionLinks).toHaveBeenCalledWith({ outputsLink }, 'Condition');

    mockRunService.getActionLinks.mockResolvedValueOnce({ outputs: { expressionResult: false } });
    rerender({ repetition: '000001' });
    expect(result.current).toBeUndefined();
    await waitFor(() => expect(result.current).toEqual({ expressionResult: false }));
  });

  test('refetches and clears stale condition outputs when loopPayloadRevision changes with identical tracking metadata', async () => {
    const baseRun = { correlation: { actionTrackingId: 'same-id' }, startTime: 'start', endTime: 'end' };
    mockRunService.getActionLinks.mockResolvedValueOnce({ outputs: { expressionResult: true } });
    const { result, rerender } = renderHook(
      ({ uri, rev }) => useConditionOutputs('Condition', 'run', '000000', { ...baseRun, outputsLink: { uri, contentSize: 16 } }, true, rev),
      { initialProps: { uri: 'link-v1', rev: 'rev-1' }, wrapper: createWrapper }
    );
    await waitFor(() => expect(result.current).toEqual({ expressionResult: true }));

    mockRunService.getActionLinks.mockResolvedValueOnce({ outputs: { expressionResult: false } });
    rerender({ uri: 'link-v2', rev: 'rev-2' });
    expect(result.current).toBeUndefined();
    await waitFor(() => expect(result.current).toEqual({ expressionResult: false }));
  });

  test('does not request secured condition outputs', () => {
    const outputsLink = { uri: 'fixture-condition-outputs', contentSize: 32, secureData: { properties: ['outputs'] } };
    const { result } = renderHook(
      () =>
        useConditionOutputs('Condition', 'run', undefined, { outputsLink, correlation: null, startTime: 'start', endTime: 'end' }, true),
      { wrapper: createWrapper }
    );
    expect(result.current).toBeUndefined();
    expect(mockRunService.getActionLinks).not.toHaveBeenCalled();
  });

  describe('useScopeFailedRepetitions', () => {
    const mockFailedRepetitions: LogicAppsV2.RunRepetition[] = [
      {
        id: 'rep1',
        properties: {
          repetitionIndexes: [{ scopeName: 'testScope', itemIndex: 0 }],
          status: 'Failed',
          startTime: '2023-01-01T00:00:00Z',
          endTime: '2023-01-01T00:01:00Z',
        },
      },
      {
        id: 'rep2',
        properties: {
          repetitionIndexes: [{ scopeName: 'testScope', itemIndex: 2 }],
          status: 'Failed',
          startTime: '2023-01-01T00:02:00Z',
          endTime: '2023-01-01T00:03:00Z',
        },
      },
    ];

    test('should fetch failed repetitions with pagination', async () => {
      const firstPageResponse = {
        value: [mockFailedRepetitions[0]],
        nextLink: 'https://api.example.com/next',
      };

      const secondPageResponse = {
        value: [mockFailedRepetitions[1]],
        nextLink: undefined,
      };

      mockRunService.getScopeRepetitions.mockResolvedValue(firstPageResponse);
      mockRunService.getMoreScopeRepetitions.mockResolvedValue(secondPageResponse);

      const { result } = renderHook(() => useScopeFailedRepetitions(constants.NODE.TYPE.FOREACH, 'testScope', 'runId123'), {
        wrapper: createWrapper,
      });

      await waitFor(() => {
        expect(result.current.isSuccess).toBe(true);
      });

      expect(mockRunService.getScopeRepetitions).toHaveBeenCalledWith(
        { nodeId: 'testScope', runId: 'runId123' },
        constants.FLOW_STATUS.FAILED
      );
      expect(mockRunService.getMoreScopeRepetitions).toHaveBeenCalledWith('https://api.example.com/next');
      expect(result.current.data).toEqual([0, 2]);
    });

    test('should handle single page response', async () => {
      const singlePageResponse = {
        value: mockFailedRepetitions,
        nextLink: undefined,
      };

      mockRunService.getScopeRepetitions.mockResolvedValue(singlePageResponse);

      const { result } = renderHook(() => useScopeFailedRepetitions(constants.NODE.TYPE.FOREACH, 'testScope', 'runId123'), {
        wrapper: createWrapper,
      });

      await waitFor(() => {
        expect(result.current.isSuccess).toBe(true);
      });

      expect(mockRunService.getScopeRepetitions).toHaveBeenCalledTimes(1);
      expect(mockRunService.getMoreScopeRepetitions).not.toHaveBeenCalled();
      expect(result.current.data).toEqual([0, 2]);
    });

    test('selects failures for the current parent iteration without refetching or changing the legacy result', async () => {
      const failure = (parentIndex: number | undefined, childIndex: number) => ({
        ...mockFailedRepetitions[0],
        properties: {
          ...mockFailedRepetitions[0].properties,
          repetitionIndexes: [
            ...(parentIndex === undefined ? [] : [{ scopeName: 'parent', itemIndex: parentIndex }]),
            { scopeName: 'testScope', itemIndex: childIndex },
          ],
        },
      });
      mockRunService.getScopeRepetitions.mockResolvedValue({
        value: [failure(0, 1), failure(1, 3), failure(undefined, 4)],
      });

      const { result, rerender } = renderHook(
        ({ parentIndex }) => ({
          shared: useScopeFailedRepetitions(constants.NODE.TYPE.FOREACH, 'testScope', 'runId123', { parent: parentIndex }),
          legacy: useScopeFailedRepetitions(constants.NODE.TYPE.FOREACH, 'testScope', 'runId123'),
        }),
        { initialProps: { parentIndex: 0 }, wrapper: createWrapper }
      );

      await waitFor(() => expect(result.current.shared.data).toEqual([1]));
      expect(result.current.legacy.data).toEqual([1, 3, 4]);
      rerender({ parentIndex: 1 });
      expect(result.current.shared.data).toEqual([3]);
      expect(result.current.legacy.data).toEqual([1, 3, 4]);
      expect(mockRunService.getScopeRepetitions).toHaveBeenCalledTimes(1);
    });

    test('does not interpret previously cached flattened indices as coordinates', async () => {
      queryClient.setQueryData([runsQueriesKeys.useScopeFailedRepetitions, { nodeId: 'testScope', runId: 'runId123' }], [99]);
      mockRunService.getScopeRepetitions.mockResolvedValue({ value: mockFailedRepetitions });

      const { result } = renderHook(() => useScopeFailedRepetitions(constants.NODE.TYPE.FOREACH, 'testScope', 'runId123'), {
        wrapper: createWrapper,
      });

      expect(result.current.data).toBeUndefined();
      await waitFor(() => expect(result.current.data).toEqual([0, 2]));
      expect(mockRunService.getScopeRepetitions).toHaveBeenCalledTimes(1);
    });

    test('should handle errors and return empty array', async () => {
      mockRunService.getScopeRepetitions.mockRejectedValue(new Error('API Error'));

      const { result } = renderHook(() => useScopeFailedRepetitions(constants.NODE.TYPE.FOREACH, 'testScope', 'runId123'), {
        wrapper: createWrapper,
      });

      await waitFor(() => {
        expect(result.current.isSuccess).toBe(true);
      });

      expect(result.current.data).toEqual([]);
    });

    test('should be disabled for non-loop node types', () => {
      renderHook(() => useScopeFailedRepetitions('Action', 'testScope', 'runId123'), { wrapper: createWrapper });

      // Query should be disabled and not make service calls
      expect(mockRunService.getScopeRepetitions).not.toHaveBeenCalled();
    });

    test('should be disabled when runId is undefined', () => {
      renderHook(() => useScopeFailedRepetitions(constants.NODE.TYPE.FOREACH, 'testScope', undefined), { wrapper: createWrapper });

      expect(mockRunService.getScopeRepetitions).not.toHaveBeenCalled();
    });
  });

  describe('useAgentActionsRepetition', () => {
    const mockAgentActions: LogicAppsV2.RunRepetition[] = [
      {
        id: 'action1',
        properties: {
          status: 'Succeeded',
          startTime: '2023-01-01T00:00:00Z',
          endTime: '2023-01-01T00:01:00Z',
        },
      },
      {
        id: 'action2',
        properties: {
          status: 'Failed',
          startTime: '2023-01-01T00:02:00Z',
          endTime: '2023-01-01T00:03:00Z',
        },
      },
    ];

    test('should fetch agent actions with pagination', async () => {
      const firstPageResponse = {
        value: [mockAgentActions[0]],
        nextLink: 'https://api.example.com/agent-next',
      };

      const secondPageResponse = {
        value: [mockAgentActions[1]],
        nextLink: undefined,
      };

      mockRunService.getAgentActionsRepetition.mockResolvedValue(firstPageResponse);
      mockRunService.getMoreAgentActionsRepetition.mockResolvedValue(secondPageResponse);

      const { result } = renderHook(
        () =>
          useAgentActionsRepetition(
            true, // isEnabled
            'agentNode',
            'runId123',
            'rep1',
            'Succeeded',
            0
          ),
        { wrapper: createWrapper }
      );

      await waitFor(() => {
        expect(result.current.isSuccess).toBe(true);
      });

      expect(mockRunService.getAgentActionsRepetition).toHaveBeenCalledWith({ nodeId: 'agentNode', runId: 'runId123' }, 'rep1');
      expect(mockRunService.getMoreAgentActionsRepetition).toHaveBeenCalledWith('https://api.example.com/agent-next');
      expect(result.current.data).toEqual(mockAgentActions);
    });

    test('should handle single page response', async () => {
      const singlePageResponse = {
        value: mockAgentActions,
        nextLink: undefined,
      };

      mockRunService.getAgentActionsRepetition.mockResolvedValue(singlePageResponse);

      const { result } = renderHook(
        () =>
          useAgentActionsRepetition(
            true, // isEnabled
            'agentNode',
            'runId123',
            'rep1',
            'Succeeded',
            0
          ),
        { wrapper: createWrapper }
      );

      await waitFor(() => {
        expect(result.current.isSuccess).toBe(true);
      });

      expect(mockRunService.getAgentActionsRepetition).toHaveBeenCalledOnce();
      expect(mockRunService.getMoreAgentActionsRepetition).not.toHaveBeenCalled();
      expect(result.current.data).toEqual(mockAgentActions);
    });

    test('should handle empty response', async () => {
      const emptyResponse = {
        value: undefined,
        nextLink: undefined,
      };

      mockRunService.getAgentActionsRepetition.mockResolvedValue(emptyResponse);

      const { result } = renderHook(
        () =>
          useAgentActionsRepetition(
            true, // isEnabled
            'agentNode',
            'runId123',
            'rep1',
            'Succeeded',
            0
          ),
        { wrapper: createWrapper }
      );

      await waitFor(() => {
        expect(result.current.isSuccess).toBe(true);
      });

      expect(result.current.data).toEqual([]);
    });

    test('should be disabled when conditions are not met', () => {
      renderHook(
        () =>
          useAgentActionsRepetition(
            false, // isEnabled - disabled
            'agentNode',
            'runId123',
            'rep1',
            'Succeeded',
            0
          ),
        { wrapper: createWrapper }
      );

      // Query should be disabled and not make service calls
      expect(mockRunService.getAgentActionsRepetition).not.toHaveBeenCalled();
    });
  });

  describe('parseFailedRepetitions', () => {
    test('should parse failed repetitions correctly', () => {
      const mockRepetitions: LogicAppsV2.RunRepetition[] = [
        {
          id: 'rep1',
          properties: {
            repetitionIndexes: [{ scopeName: 'testScope', itemIndex: 2 }],
            status: 'Failed',
            startTime: '2023-01-01T00:00:00Z',
            endTime: '2023-01-01T00:01:00Z',
          },
        },
        {
          id: 'rep2',
          properties: {
            repetitionIndexes: [{ scopeName: 'testScope', itemIndex: 0 }],
            status: 'Failed',
            startTime: '2023-01-01T00:02:00Z',
            endTime: '2023-01-01T00:03:00Z',
          },
        },
        {
          id: 'rep3',
          properties: {
            repetitionIndexes: [{ scopeName: 'testScope', itemIndex: 1 }],
            status: 'Failed',
            startTime: '2023-01-01T00:04:00Z',
            endTime: '2023-01-01T00:05:00Z',
          },
        },
      ];

      const result = parseFailedRepetitions(mockRepetitions, 'testScope');
      expect(result).toEqual([0, 1, 2]);
    });

    test('requires every selected parent coordinate before returning a nested failure', () => {
      const repetition = (indexes: { scopeName: string; itemIndex: number }[]) => ({
        id: 'rep',
        properties: {
          repetitionIndexes: indexes,
          status: 'Failed',
          startTime: '2023-01-01T00:00:00Z',
          endTime: '2023-01-01T00:01:00Z',
        },
      });
      const inner = (itemIndex: number) => ({ scopeName: 'inner', itemIndex });
      const outer = (itemIndex: number) => ({ scopeName: 'outer', itemIndex });
      const middle = (itemIndex: number) => ({ scopeName: 'middle', itemIndex });
      const failures = [
        repetition([outer(0), middle(1), inner(4)]),
        repetition([outer(1), middle(1), inner(2)]),
        repetition([outer(0), middle(2), inner(3)]),
        repetition([outer(0), inner(0)]),
      ];

      expect(parseFailedRepetitions(failures, 'inner', { outer: 0, middle: 1 })).toEqual([4]);
    });

    test('should handle missing repetitionIndexes', () => {
      const mockRepetitions: LogicAppsV2.RunRepetition[] = [
        {
          id: 'rep1',
          properties: {
            status: 'Failed',
            startTime: '2023-01-01T00:00:00Z',
            endTime: '2023-01-01T00:01:00Z',
          },
        },
      ];

      const result = parseFailedRepetitions(mockRepetitions, 'testScope');
      expect(result).toEqual([]);
    });

    test('should handle missing scope object', () => {
      const mockRepetitions: LogicAppsV2.RunRepetition[] = [
        {
          id: 'rep1',
          properties: {
            repetitionIndexes: [{ scopeName: 'otherScope', itemIndex: 0 }],
            status: 'Failed',
            startTime: '2023-01-01T00:00:00Z',
            endTime: '2023-01-01T00:01:00Z',
          },
        },
      ];

      const result = parseFailedRepetitions(mockRepetitions, 'testScope');
      expect(result).toEqual([]);
    });

    test('should handle empty repetitions array', () => {
      const result = parseFailedRepetitions([], 'testScope');
      expect(result).toEqual([]);
    });
  });

  describe('useRunsByIds', () => {
    const runId = '08584222487129015244CU91';

    test('returns found runs', async () => {
      const run = { id: `/workflows/wf/runs/${runId}`, name: runId, properties: {} };
      mockRunService.getRun = vi.fn().mockResolvedValue(run);

      const { result } = renderHook(() => useRunsByIds([runId]), { wrapper: createWrapper });

      await waitFor(() => expect(result.current.data).toEqual([run]));
      expect(result.current.error).toBeUndefined();
    });

    test('treats WorkflowRunNotFound as not found without retrying or reporting an error', async () => {
      mockRunService.getRun = vi
        .fn()
        .mockRejectedValue(Object.assign(new Error('Not found'), { status: 404, code: 'workflowrunnotfound' }));

      const { result } = renderHook(() => useRunsByIds([runId]), { wrapper: createWrapper });

      await waitFor(() => expect(result.current.isError).toBe(true));
      expect(result.current.data).toEqual([]);
      expect(result.current.error).toBeUndefined();
      expect(mockRunService.getRun).toHaveBeenCalledTimes(1);
    });

    test('treats a run error response with WorkflowRunNotFound as not found', async () => {
      mockRunService.getRun = vi.fn().mockResolvedValue({ error: { code: 'WorkflowRunNotFound', message: 'Not found' } });

      const { result } = renderHook(() => useRunsByIds([runId]), { wrapper: createWrapper });

      await waitFor(() => expect(result.current.isError).toBe(true));
      expect(result.current.error).toBeUndefined();
      expect(mockRunService.getRun).toHaveBeenCalledTimes(1);
    });

    test.each([
      ['bare 404', Object.assign(new Error('Not found'), { status: 404 })],
      ['WorkflowNotFound', Object.assign(new Error('Workflow not found'), { status: 404, code: 'WorkflowNotFound' })],
      ['ResourceGroupNotFound', Object.assign(new Error('Resource group not found'), { status: 404, code: 'ResourceGroupNotFound' })],
      ['ResourceNotFound', Object.assign(new Error('Resource not found'), { status: 404, code: 'ResourceNotFound' })],
      ['SubscriptionNotFound', Object.assign(new Error('Subscription not found'), { status: 404, code: 'SubscriptionNotFound' })],
    ])('surfaces %s as a lookup error instead of treating it as run not found', async (_label, err) => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        mockRunService.getRun = vi.fn().mockRejectedValue(err);

        const { result } = renderHook(() => useRunsByIds([runId]), { wrapper: createWrapper });

        await vi.advanceTimersByTimeAsync(30000);
        await waitFor(() => expect(result.current.error).toBe(err));
        expect(result.current.data).toEqual([]);
        expect(mockRunService.getRun).toHaveBeenCalledTimes(4);
      } finally {
        vi.useRealTimers();
      }
    });

    test('surfaces a non-run RunError not-found response as a lookup error', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        mockRunService.getRun = vi.fn().mockResolvedValue({ error: { code: 'WorkflowNotFound', message: 'Workflow not found' } });

        const { result } = renderHook(() => useRunsByIds([runId]), { wrapper: createWrapper });

        await vi.advanceTimersByTimeAsync(30000);
        await waitFor(() => expect(result.current.error).toBeInstanceOf(Error));
        expect((result.current.error as Error).message).toBe('Workflow not found');
        expect(result.current.data).toEqual([]);
      } finally {
        vi.useRealTimers();
      }
    });

    test('reports lookup failures other than not found', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const authError = Object.assign(new Error('Forbidden'), { status: 403 });
        mockRunService.getRun = vi.fn().mockRejectedValue(authError);

        const { result } = renderHook(() => useRunsByIds([runId]), { wrapper: createWrapper });

        await vi.advanceTimersByTimeAsync(30000);
        await waitFor(() => expect(result.current.error).toBe(authError));
        expect(result.current.data).toEqual([]);
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
