import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useChildWorkflowRunName } from '../useChildWorkflowRunName';

const mocks = vi.hoisted(() => ({
  runData: undefined as Record<string, unknown> | undefined,
  findChildWorkflowRun: vi.fn(),
  hasLookup: true,
}));

vi.mock('../../../../core/state/workflow/workflowSelectors', () => ({
  useRunData: () => mocks.runData,
}));
vi.mock('@microsoft/logic-apps-shared', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@microsoft/logic-apps-shared')>()),
  RunService: () => (mocks.hasLookup ? { findChildWorkflowRun: mocks.findChildWorkflowRun } : {}),
}));

const runningAction = {
  status: 'Running',
  startTime: '2026-12-08T17:35:07.527Z',
  correlation: { actionTrackingId: 'action-tracking-id', clientTrackingId: 'client-tracking-id' },
};
const childInputs = { host: { workflow: { id: 'child' } } };

const renderRunName = (rawInputsOutputs: { inputs: Record<string, any>; outputs: Record<string, any> }, enabled = true) => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  return renderHook(() => useChildWorkflowRunName('Call_child', rawInputsOutputs, enabled), { wrapper });
};

describe('useChildWorkflowRunName', () => {
  beforeEach(() => {
    mocks.runData = runningAction;
    mocks.hasLookup = true;
    mocks.findChildWorkflowRun.mockReset();
  });

  it('prefers the child run ID from the output headers without a lookup', () => {
    const { result } = renderRunName({ inputs: childInputs, outputs: { headers: { 'x-ms-workflow-run-id': 'header-run' } } });

    expect(result.current).toBe('header-run');
    expect(mocks.findChildWorkflowRun).not.toHaveBeenCalled();
  });

  it('looks up the running child run by client tracking ID when outputs are not written yet', async () => {
    mocks.findChildWorkflowRun.mockResolvedValue({ name: 'running-child-run' });

    const { result } = renderRunName({ inputs: childInputs, outputs: {} });

    await waitFor(() => expect(result.current).toBe('running-child-run'));
    expect(mocks.findChildWorkflowRun).toHaveBeenCalledWith('child', 'client-tracking-id', runningAction.startTime);
  });

  it('returns undefined when the lookup finds no unique run', async () => {
    mocks.findChildWorkflowRun.mockResolvedValue(undefined);

    const { result } = renderRunName({ inputs: childInputs, outputs: {} });

    await waitFor(() => expect(mocks.findChildWorkflowRun).toHaveBeenCalled());
    expect(result.current).toBeUndefined();
  });

  it('drops a resolved lookup once the action is no longer running', async () => {
    mocks.findChildWorkflowRun.mockResolvedValue({ name: 'running-child-run' });
    const { result, rerender } = renderRunName({ inputs: childInputs, outputs: {} });
    await waitFor(() => expect(result.current).toBe('running-child-run'));

    mocks.runData = { ...runningAction, status: 'Failed' };
    rerender();

    expect(result.current).toBeUndefined();
  });

  it('returns undefined when the lookup fails', async () => {
    mocks.findChildWorkflowRun.mockRejectedValue(new Error('Forbidden'));

    const { result } = renderRunName({ inputs: childInputs, outputs: {} });

    await waitFor(() => expect(mocks.findChildWorkflowRun).toHaveBeenCalled());
    expect(result.current).toBeUndefined();
  });

  it('returns undefined when the run service does not support the lookup', async () => {
    mocks.hasLookup = false;

    const { result } = renderRunName({ inputs: childInputs, outputs: {} });

    await waitFor(() => expect(result.current).toBeUndefined());
  });

  it.each([
    ['the node is not a Workflow action', runningAction, childInputs, false],
    ['the action is not running', { ...runningAction, status: 'Succeeded' }, childInputs, true],
    ['the child workflow is unknown', runningAction, {}, true],
    ['the action has no client tracking ID', { ...runningAction, correlation: {} }, childInputs, true],
  ])('does not look up the child run when %s', (_, runData, inputs, enabled) => {
    mocks.runData = runData;

    const { result } = renderRunName({ inputs, outputs: {} }, enabled);

    expect(result.current).toBeUndefined();
    expect(mocks.findChildWorkflowRun).not.toHaveBeenCalled();
  });
});
