import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useChildWorkflowRunName } from '../useChildWorkflowRunName';

const mocks = vi.hoisted(() => ({
  runData: undefined as Record<string, unknown> | undefined,
  findChildWorkflowRun: vi.fn(),
  state: undefined as unknown as { workflow: { operations: Record<string, any>; nodesMetadata: Record<string, any> } },
}));

vi.mock('../../../../core/state/workflow/workflowSelectors', () => ({
  useRunData: () => mocks.runData,
}));
vi.mock('react-redux', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-redux')>()),
  useSelector: (selector: (state: unknown) => unknown) => selector(mocks.state),
}));
vi.mock('@microsoft/logic-apps-shared', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@microsoft/logic-apps-shared')>()),
  RunService: () => ({ findChildWorkflowRun: mocks.findChildWorkflowRun }),
}));

const runningAction = {
  status: 'Running',
  startTime: '2026-12-08T17:35:07.527Z',
  correlation: { actionTrackingId: 'action-tracking-id', clientTrackingId: 'client-tracking-id' },
  inputs: { 'host.workflow.id': { value: 'child' } },
  outputs: {},
};

const renderRunName = (enabled = true) => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  return renderHook((props: { enabled: boolean }) => useChildWorkflowRunName('Call_child', props.enabled), {
    wrapper,
    initialProps: { enabled },
  });
};

const workflowAction = (childWorkflowId: unknown) => ({ type: 'Workflow', inputs: { host: { workflow: { id: childWorkflowId } } } });
const workflowState = (operations: Record<string, any> = {}, nodesMetadata: Record<string, any> = {}) => ({
  workflow: {
    operations: { Call_child: workflowAction('child'), Call_other_child: workflowAction('other-child'), ...operations },
    nodesMetadata: { Call_child: { graphId: 'root' }, ...nodesMetadata },
  },
});

describe('useChildWorkflowRunName', () => {
  beforeEach(() => {
    mocks.state = workflowState();
    mocks.runData = runningAction;
    mocks.findChildWorkflowRun.mockReset();
  });

  it('prefers the child run ID from the bound output headers without a lookup', () => {
    mocks.runData = {
      ...runningAction,
      status: 'Succeeded',
      outputs: { headers: { value: { 'x-ms-workflow-run-id': 'header-run' } } },
    };

    const { result } = renderRunName();

    expect(result.current).toBe('header-run');
    expect(mocks.findChildWorkflowRun).not.toHaveBeenCalled();
  });

  it('looks up the running child run by client tracking ID when outputs are not written yet', async () => {
    mocks.findChildWorkflowRun.mockResolvedValue({ name: 'running-child-run' });

    const { result } = renderRunName();

    await waitFor(() => expect(result.current).toBe('running-child-run'));
    expect(mocks.findChildWorkflowRun).toHaveBeenCalledWith('child', 'client-tracking-id', runningAction.startTime);
  });

  it('drops a resolved lookup once the action is no longer running', async () => {
    mocks.findChildWorkflowRun.mockResolvedValue({ name: 'running-child-run' });
    const { result, rerender } = renderRunName();
    await waitFor(() => expect(result.current).toBe('running-child-run'));

    mocks.runData = { ...runningAction, status: 'Failed' };
    rerender({ enabled: true });

    expect(result.current).toBeUndefined();
  });

  it.each([
    ['the node is not a Workflow action', runningAction, false],
    ['the action is not running', { ...runningAction, status: 'Succeeded' }, true],
    ['the child workflow inputs are not bound yet', { ...runningAction, inputs: undefined }, true],
  ])('does not look up the child run when %s', (_, runData, enabled) => {
    mocks.runData = runData;

    const { result } = renderRunName(enabled);

    expect(result.current).toBeUndefined();
    expect(mocks.findChildWorkflowRun).not.toHaveBeenCalled();
  });

  it('revalidates an unresolved lookup until the running child run is listed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      mocks.findChildWorkflowRun.mockResolvedValueOnce(undefined).mockResolvedValue({ name: 'running-child-run' });

      const { result } = renderRunName();
      await waitFor(() => expect(mocks.findChildWorkflowRun).toHaveBeenCalledTimes(1));
      expect(result.current).toBeUndefined();

      await act(() => vi.advanceTimersByTimeAsync(5000));

      await waitFor(() => expect(result.current).toBe('running-child-run'));
      expect(mocks.findChildWorkflowRun).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops revalidating after the lookup budget when failures follow an empty response', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      mocks.findChildWorkflowRun.mockResolvedValueOnce(undefined).mockRejectedValue(new Error('Too many requests'));

      const { result } = renderRunName();
      await waitFor(() => expect(mocks.findChildWorkflowRun).toHaveBeenCalledTimes(1));

      await act(() => vi.advanceTimersByTimeAsync(5000 * 20));

      expect(mocks.findChildWorkflowRun).toHaveBeenCalledTimes(12);
      expect(result.current).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops revalidating while hidden and revalidates with a fresh budget when shown again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      mocks.findChildWorkflowRun.mockResolvedValue(undefined);

      const { rerender } = renderRunName();
      await waitFor(() => expect(mocks.findChildWorkflowRun).toHaveBeenCalledTimes(1));

      rerender({ enabled: false });
      await act(() => vi.advanceTimersByTimeAsync(5000 * 3));
      expect(mocks.findChildWorkflowRun).toHaveBeenCalledTimes(1);

      rerender({ enabled: true });
      await waitFor(() => expect(mocks.findChildWorkflowRun).toHaveBeenCalledTimes(2));
      await act(() => vi.advanceTimersByTimeAsync(5000 * 20));
      expect(mocks.findChildWorkflowRun).toHaveBeenCalledTimes(13);

      rerender({ enabled: false });
      rerender({ enabled: true });
      await waitFor(() => expect(mocks.findChildWorkflowRun).toHaveBeenCalledTimes(14));
      await act(() => vi.advanceTimersByTimeAsync(5000));
      expect(mocks.findChildWorkflowRun).toHaveBeenCalledTimes(15);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['another Workflow action targets the same child workflow', workflowState({ Call_child_again: workflowAction('CHILD') })],
    [
      'another Workflow action targets a dynamic child workflow',
      workflowState({ Call_dynamic_child: workflowAction("@variables('child')") }),
    ],
    [
      'the action repeats inside a loop',
      workflowState({ For_each: { type: 'Foreach' } }, { Call_child: { graphId: 'For_each', parentNodeId: 'For_each' } }),
    ],
  ])('does not attribute a running child run when %s', async (_, state) => {
    mocks.state = state;
    mocks.findChildWorkflowRun.mockResolvedValue({ name: 'running-child-run' });

    const { result } = renderRunName();

    expect(result.current).toBeUndefined();
    expect(mocks.findChildWorkflowRun).not.toHaveBeenCalled();
  });
});
