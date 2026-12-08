import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useChildWorkflowRunName } from '../useChildWorkflowRunName';

const mocks = vi.hoisted(() => ({
  runData: undefined as Record<string, unknown> | undefined,
  findChildWorkflowRun: vi.fn(),
}));

vi.mock('../../../../core/state/workflow/workflowSelectors', () => ({
  useRunData: () => mocks.runData,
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
  return renderHook(() => useChildWorkflowRunName('Call_child', enabled), { wrapper });
};

describe('useChildWorkflowRunName', () => {
  beforeEach(() => {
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
    rerender();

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
});
