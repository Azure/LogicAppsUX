// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import '../../../../../../../libs/shared-test-utils/fluentui-react-icons-mock';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { configureStore } from '@reduxjs/toolkit';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ComponentProps } from 'react';
import { Provider } from 'react-redux';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DesignerCommandBar } from '../DesignerCommandBarV2';

const mocks = vi.hoisted(() => ({
  serialize: vi.fn(),
  flush: vi.fn(),
  graphMetadataReady: true,
  designerState: { operations: { inputParameters: {} }, customCode: {}, compare: { isCompareView: false, nodes: {} } } as any,
}));
vi.mock('@microsoft/logic-apps-designer-v2', () => ({
  store: { getState: () => mocks.designerState },
  serializeBJSWorkflow: mocks.serialize,
  flushPendingFoundryUpdates: mocks.flush,
  isActiveGraphMetadataReady: () => mocks.graphMetadataReady,
  useIsActiveGraphMetadataReady: () => mocks.graphMetadataReady,
  isNodeRemovedInCompare: (compare: any, nodeId: string) =>
    Boolean(compare?.isCompareView && compare?.nodes?.[nodeId]?.status === 'removed'),
  useIsDesignerDirty: () => true,
  useIsWorkflowEmpty: () => false,
  useNodesAndDynamicDataInitialized: () => true,
  useNodesInitialized: () => true,
  useChangeCount: () => 1,
  useWorkflowParameterValidationErrors: () => ({}),
  useAllSettingsValidationErrors: () => ({}),
  useAllConnectionErrors: () => ({}),
  useCanUndo: () => false,
  useCanRedo: () => false,
  getCustomCodeFilesWithData: () => ({}),
  resetDesignerDirtyState: () => ({ type: 'reset' }),
}));
vi.mock('@microsoft/logic-apps-shared', async () => {
  const { useThrottledEffect } = await import('../../../../../../../libs/logic-apps-shared/src/utils/src/lib/helpers/hooks');
  return { useThrottledEffect, isNullOrEmpty: (value: object) => !Object.keys(value).length };
});
vi.mock('../../../../environments/environment', () => ({ environment: {} }));
vi.mock('../Services/HttpClient', () => ({ isSuccessResponse: (status: number) => status >= 200 && status < 300 }));

const deferred = () => {
  let resolve!: () => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<void>((complete, fail) => {
    resolve = complete;
    reject = fail;
  });
  return { promise, resolve, reject };
};
const mountCommandBar = (overrides: Partial<ComponentProps<typeof DesignerCommandBar>> = {}) => {
  const queryClient = new QueryClient();
  const store = configureStore({ reducer: () => mocks.designerState });
  const save = vi.fn().mockResolvedValue(undefined);
  const discard = vi.fn().mockResolvedValue(undefined);
  const rendered = render(
    <Provider store={store}>
      <QueryClientProvider client={queryClient}>
        <DesignerCommandBar
          id="workflow"
          location="westus"
          isReadOnly={false}
          isDarkMode={true}
          isDraftMode={true}
          isDesignerView={true}
          discard={discard}
          saveWorkflow={save}
          saveWorkflowFromCode={vi.fn()}
          showMonitoringView={vi.fn()}
          showDesignerView={vi.fn()}
          showCodeView={vi.fn()}
          switchWorkflowMode={vi.fn()}
          {...overrides}
        />
      </QueryClientProvider>
    </Provider>
  );
  return { ...rendered, save, discard, queryClient };
};
const advance = async (ms: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

describe('Draft discard and autosave ordering', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.graphMetadataReady = true;
    mocks.designerState = { operations: { inputParameters: {} }, customCode: {}, compare: { isCompareView: false, nodes: {} } };
    mocks.serialize.mockReset().mockResolvedValue({ definition: { triggers: {} } });
    mocks.flush.mockReset().mockResolvedValue(undefined);
    vi.spyOn(window, 'alert').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('cancels the queued autosave while an asynchronous reset is pending and after remount', async () => {
    const reset = deferred();
    const discard = vi.fn(() => reset.promise);
    const mounted = mountCommandBar({ discard });
    await advance(1000);
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
    expect(discard).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'Discard changes' })).toBeDisabled();
    expect(screen.getByText('Publish')).toBeDisabled();
    await advance(10000);
    expect(mounted.save).not.toHaveBeenCalled();
    await act(async () => {
      reset.resolve();
      await reset.promise;
    });
    mounted.unmount();
    await advance(10000);
    expect(mounted.save).not.toHaveBeenCalled();
  });

  it('disables discard for the full in-flight autosave so reset cannot race its write', async () => {
    const pendingSave = deferred();
    const save = vi.fn(() => pendingSave.promise);
    const mounted = mountCommandBar({ saveWorkflow: save });
    await advance(5000);
    expect(save).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'Discard changes' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
    expect(mounted.discard).not.toHaveBeenCalled();
    await act(async () => {
      pendingSave.resolve();
      await pendingSave.promise;
    });
    await advance(1);
    expect(screen.getByRole('button', { name: 'Discard changes' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
    expect(mounted.discard).toHaveBeenCalledOnce();
  });

  it('resumes pending autosave without another edit after a failed reset retains the dirty editor', async () => {
    const reset = deferred();
    const failure = new Error('Reset failed');
    const mounted = mountCommandBar({ discard: () => reset.promise });
    await advance(1000);
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
    await advance(10000);
    expect(mounted.save).not.toHaveBeenCalled();
    await act(async () => {
      reset.reject(failure);
      await reset.promise.catch(() => undefined);
    });
    expect(window.alert).toHaveBeenCalledWith('Error discarding workflow, check console for error object');
    expect(console.error).toHaveBeenCalledWith('Error discarding workflow:', failure);
    await advance(5000);
    expect(mounted.save).toHaveBeenCalledOnce();
    expect(mounted.save.mock.calls[0][3]).toBe(true);
    await advance(5000);
    expect(mounted.save).toHaveBeenCalledOnce();
  });

  it.each(['serialization', 'Foundry flush', 'persistence'])('retries autosave after a %s failure without another edit', async (step) => {
    const failure = new Error(`${step} failed`);
    const save = vi.fn().mockResolvedValue(undefined);
    if (step === 'serialization') {
      mocks.serialize.mockRejectedValueOnce(failure);
    } else if (step === 'Foundry flush') {
      mocks.flush.mockRejectedValueOnce(failure);
    } else {
      save.mockRejectedValueOnce(failure);
    }

    mountCommandBar({ saveWorkflow: save });
    await advance(5000);
    await advance(1);
    expect(screen.getByText('Error autosaving draft')).toBeInTheDocument();
    expect(mocks.serialize).toHaveBeenCalledOnce();
    await advance(4999);
    await advance(1);
    expect(mocks.serialize).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenCalledTimes(step === 'serialization' ? 1 : 2);
    expect(screen.queryByText('Error autosaving draft')).not.toBeInTheDocument();
    await advance(5000);
    expect(mocks.serialize).toHaveBeenCalledTimes(2);
  });

  it('ignores input validation errors on removed compare ghost nodes so Publish stays enabled', () => {
    mocks.designerState = {
      operations: {
        inputParameters: {
          RemovedGhost: {
            parameterGroups: {
              default: {
                parameters: [{ validationErrors: ['Stale prod validation error'] }],
              },
            },
          },
        },
      },
      customCode: {},
      compare: {
        isCompareView: true,
        nodes: {
          RemovedGhost: { status: 'removed' },
        },
      },
    };

    mountCommandBar({ isCompareView: true, isDesignerView: false });
    expect(screen.getByText('Publish')).toBeEnabled();
  });

  it('disables Publish and skips autosave while active graph metadata hydration is not ready', async () => {
    mocks.graphMetadataReady = false;
    const compareMounted = mountCommandBar({ isCompareView: true, isDesignerView: false });
    expect(screen.getByText('Publish')).toBeDisabled();
    compareMounted.unmount();

    const designerMounted = mountCommandBar({ isCompareView: false, isDesignerView: true });
    expect(screen.getByText('Publish')).toBeDisabled();
    await advance(10000);
    expect(designerMounted.save).not.toHaveBeenCalled();
    expect(mocks.serialize).not.toHaveBeenCalled();
    designerMounted.unmount();

    mocks.graphMetadataReady = true;
    mountCommandBar({ isCompareView: true, isDesignerView: false });
    expect(screen.getByText('Publish')).toBeEnabled();
  });

  it('disables Publish and skips autosave while an undo/redo history transaction is active', async () => {
    mocks.graphMetadataReady = true;
    mocks.designerState = {
      operations: { inputParameters: {} },
      customCode: {},
      compare: { isCompareView: true, nodes: {} },
      undoRedo: { activeHistoryTransactions: 1 },
    };

    const compareMounted = mountCommandBar({ isCompareView: true, isDesignerView: false });
    expect(screen.getByText('Publish')).toBeDisabled();
    compareMounted.unmount();

    const designerMounted = mountCommandBar({ isCompareView: false, isDesignerView: true });
    expect(screen.getByText('Publish')).toBeDisabled();
    await advance(10000);
    expect(designerMounted.save).not.toHaveBeenCalled();
    expect(mocks.serialize).not.toHaveBeenCalled();
  });

  it('flushes staged Foundry updates on Code View Publish and preserves dirty state when flush fails', async () => {
    const dispatchedActions: unknown[] = [];
    const trackingStore = configureStore({
      reducer: (state = mocks.designerState, action) => {
        dispatchedActions.push(action);
        return state;
      },
    });
    const queryClient = new QueryClient();
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
    const saveFromCode = vi.fn(async (clearDirtyState: () => void, beforePublish: () => Promise<boolean>) => {
      if (await beforePublish()) {
        clearDirtyState();
      }
    });

    mocks.flush.mockImplementationOnce(async (onSuccess?: () => void) => {
      onSuccess?.();
    });

    const rendered = render(
      <Provider store={trackingStore}>
        <QueryClientProvider client={queryClient}>
          <DesignerCommandBar
            id="workflow"
            location="westus"
            isReadOnly={false}
            isDarkMode={true}
            isDraftMode={true}
            isDesignerView={false}
            isCodeView={true}
            discard={vi.fn().mockResolvedValue(undefined)}
            saveWorkflow={vi.fn().mockResolvedValue(undefined)}
            saveWorkflowFromCode={saveFromCode}
            showMonitoringView={vi.fn()}
            showDesignerView={vi.fn()}
            showCodeView={vi.fn()}
            switchWorkflowMode={vi.fn()}
          />
        </QueryClientProvider>
      </Provider>
    );

    await act(async () => {
      fireEvent.click(screen.getByText('Publish'));
      await Promise.resolve();
    });

    expect(mocks.flush).toHaveBeenCalledTimes(1);
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['foundryAgentVersions'] });
    expect(saveFromCode).toHaveBeenCalledTimes(1);
    expect(dispatchedActions).toContainEqual({ type: 'reset' });
    await advance(1);

    // Now simulate a failed Foundry flush — dirty state must NOT be cleared
    dispatchedActions.length = 0;
    mocks.flush.mockRejectedValueOnce(new Error('Foundry flush failed'));
    await act(async () => {
      fireEvent.click(screen.getByText('Publish'));
      await Promise.resolve();
    });
    await advance(1);

    expect(mocks.flush).toHaveBeenCalledTimes(2);
    expect(saveFromCode).toHaveBeenCalledTimes(2);
    expect(dispatchedActions).not.toContainEqual({ type: 'reset' });
    rendered.unmount();
  });

  it('does not flush staged Foundry updates when Code View preparation rejects the workflow', async () => {
    const saveFromCode = vi.fn(async () => {
      throw new SyntaxError('Malformed workflow JSON');
    });
    mountCommandBar({ isDesignerView: false, isCodeView: true, saveWorkflowFromCode: saveFromCode });
    await act(async () => {
      fireEvent.click(screen.getByText('Publish'));
    });

    expect(saveFromCode).toHaveBeenCalledOnce();
    expect(mocks.flush).not.toHaveBeenCalled();
  });
});
