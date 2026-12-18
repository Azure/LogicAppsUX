// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { createAction } from '@reduxjs/toolkit';
import type { Workflow } from '../../common/models/workflow';

const mockDispatch = vi.fn();
let mockHasMultipleTriggers = false;
let mockReadOnly = false;
let mockGraphMetadataReady = true;
let mockSelectorState: Record<string, any> = {};

vi.mock('react-redux', () => ({
  useDispatch: () => mockDispatch,
  useSelector: (selector: (state: any) => any) => selector(mockSelectorState),
}));

vi.mock('../actions/bjsworkflow/compareRevert', () => ({
  recomputeCompareDiff: vi.fn(() => ({ type: 'compare/recomputeDiff' })),
}));

vi.mock('../parsers/ParseReduxAction', () => ({
  initializeGraphState: vi.fn((payload: unknown) => ({ type: 'initializeGraphState', payload })),
  invalidateGraphLoadGeneration: vi.fn(),
  useIsActiveGraphMetadataReady: () => mockGraphMetadataReady,
}));

vi.mock('../state/designerOptions/designerOptionsSelectors', () => ({
  useAreDesignerOptionsInitialized: () => true,
  useAreServicesInitialized: () => true,
  useMonitoringView: () => mockIsMonitoringView,
  useReadOnly: () => mockReadOnly,
  useHostReadOnly: () => mockReadOnly,
}));

vi.mock('../state/designerOptions/designerOptionsSlice', () => ({
  initializeServices: vi.fn((payload: unknown) => ({ type: 'initializeServices', payload })),
}));

vi.mock('../state/workflow/workflowSlice', () => ({
  setWorkflowKind: vi.fn((payload: unknown) => ({ type: 'setWorkflowKind', payload })),
  setRunInstance: vi.fn((payload: unknown) => ({ type: 'setRunInstance', payload })),
  setHasUnsupportedMultipleTriggers: vi.fn((payload: unknown) => ({ type: 'setHasUnsupportedMultipleTriggers', payload })),
  initWorkflowSpec: vi.fn((payload: unknown) => ({ type: 'initWorkflowSpec', payload })),
}));

vi.mock('../state/global', async () => {
  const { createAction } = await import('@reduxjs/toolkit');
  return {
    resetWorkflowState: createAction('resetWorkflowState'),
    resetNodesLoadStatus: vi.fn(() => ({ type: 'resetNodesLoadStatus' })),
    setStateAfterUndoRedo: createAction('setStateAfterUndoRedo'),
  };
});

vi.mock('../utils/workflow', () => ({
  parseWorkflowKind: vi.fn((kind: unknown) => kind),
}));

vi.mock('@microsoft/logic-apps-shared', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@microsoft/logic-apps-shared')>();
  return {
    ...actual,
    hasMultipleTriggers: () => mockHasMultipleTriggers,
  };
});

let mockRunDeepCompareEffect = true;
let mockUseRealCompareEffect = false;
let mockIsMonitoringView = false;

vi.mock('@react-hookz/web', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@react-hookz/web')>();
  const runMockEffect = (effect: () => void) => {
    if (mockRunDeepCompareEffect) {
      effect();
    }
  };

  return {
    ...actual,
    useDeepCompareEffect: (effect: () => void, deps: unknown[]) =>
      mockUseRealCompareEffect ? actual.useDeepCompareEffect(effect, deps) : runMockEffect(effect),
    useCustomCompareEffect: (effect: () => void, deps: unknown[], comparator: (a: unknown[], b: unknown[]) => boolean) =>
      mockUseRealCompareEffect ? actual.useCustomCompareEffect(effect, deps, comparator) : runMockEffect(effect),
  };
});

vi.mock('@tanstack/react-query', () => ({
  useQuery: vi.fn(() => ({ data: null })),
}));

vi.mock('../state/panel/panelSlice', () => ({
  clearPanel: vi.fn(() => ({ type: 'clearPanel' })),
  initRunInPanel: vi.fn((payload: unknown) => ({ type: 'initRunInPanel', payload })),
  setIsPanelLoading: vi.fn((payload: unknown) => ({ type: 'setIsPanelLoading', payload })),
}));

vi.mock('../actions/bjsworkflow/initialize', () => ({
  initializeDiscoveryPanelFavoriteOperations: vi.fn(),
}));

vi.mock('../state/operation/operationMetadataSlice', () => ({
  clearAllErrors: vi.fn(() => ({ type: 'clearAllErrors' })),
}));

import { BJSWorkflowProvider, useIsUnsupportedMultipleTriggers } from '../BJSWorkflowProvider';
import { ProviderWrappedContext } from '../ProviderWrappedContext';
import { recomputeCompareDiff } from '../actions/bjsworkflow/compareRevert';
import { initializeGraphState } from '../parsers/ParseReduxAction';
import { setHasUnsupportedMultipleTriggers } from '../state/workflow/workflowSlice';
import customCodeReducer, { addOrUpdateCustomCode, deleteCustomCode, restoreCustomCodeFiles } from '../state/customcode/customcodeSlice';

describe('BJSWorkflowProvider', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockHasMultipleTriggers = false;
    mockReadOnly = false;
    mockGraphMetadataReady = true;
    mockSelectorState = {
      operations: { loadStatus: { nodesInitialized: false } },
      compare: { isCompareView: false },
      customCode: { files: {} },
    };
    mockRunDeepCompareEffect = true;
    mockUseRealCompareEffect = false;
    mockIsMonitoringView = false;
  });

  afterEach(cleanup);

  const renderProvider = (workflow: unknown, externallyAppliedWorkflow?: Workflow) =>
    render(
      <BJSWorkflowProvider workflow={workflow as any} externallyAppliedWorkflow={externallyAppliedWorkflow}>
        <div data-testid="shell-child" />
      </BJSWorkflowProvider>,
      { wrapper: ({ children }) => <ProviderWrappedContext.Provider value={{} as any}>{children}</ProviderWrappedContext.Provider> }
    );

  it('compares monitoring workflows with a schema field named toString without crashing or losing change detection', () => {
    mockUseRealCompareEffect = true;
    mockIsMonitoringView = true;
    const createWorkflow = (type = 'string') => ({
      definition: {
        triggers: {
          trigger1: {
            inputs: {
              schema: {
                properties: {
                  changelog: {
                    properties: {
                      items: {
                        items: {
                          properties: { toString: { type } },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });
    const runInstance = { id: 'run-1' };
    const renderWorkflow = (workflow: ReturnType<typeof createWorkflow>, run?: typeof runInstance) => (
      <ProviderWrappedContext.Provider value={{} as any}>
        <BJSWorkflowProvider
          workflow={workflow as React.ComponentProps<typeof BJSWorkflowProvider>['workflow']}
          runInstance={run as React.ComponentProps<typeof BJSWorkflowProvider>['runInstance']}
        >
          <div data-testid="shell-child" />
        </BJSWorkflowProvider>
      </ProviderWrappedContext.Provider>
    );

    const { rerender, getByTestId } = render(renderWorkflow(createWorkflow()));
    expect(getByTestId('shell-child')).toBeDefined();
    expect(initializeGraphState).toHaveBeenCalledTimes(1);

    rerender(renderWorkflow(createWorkflow(), runInstance));
    expect(initializeGraphState).toHaveBeenCalledTimes(2);

    rerender(renderWorkflow(createWorkflow(), runInstance));
    expect(initializeGraphState).toHaveBeenCalledTimes(2);

    rerender(renderWorkflow(createWorkflow('integer'), runInstance));
    expect(initializeGraphState).toHaveBeenCalledTimes(3);
  });

  it('dispatches initializeGraphState and does not flag multiple triggers for a normal (single-trigger) workflow', () => {
    mockHasMultipleTriggers = false;
    renderProvider({ definition: { triggers: { trigger1: {} } } });

    expect(setHasUnsupportedMultipleTriggers).toHaveBeenCalledWith(false);
    expect(initializeGraphState).toHaveBeenCalled();
  });

  it('does not dispatch resetWorkflowState for a normal (single-trigger) workflow', () => {
    mockHasMultipleTriggers = false;
    renderProvider({ definition: { triggers: { trigger1: {} } } });

    const dispatchedActionTypes = mockDispatch.mock.calls.map(([action]) => action.type);
    expect(dispatchedActionTypes).not.toContain('resetWorkflowState');
  });

  it('acknowledges an applied workflow without reinitializing, then uses the new source on read-only changes', () => {
    const original: Workflow = { definition: { actions: {} }, connectionReferences: {} };
    const updated: Workflow = {
      definition: {
        actions: { Invocation: { type: 'Workflow', inputs: { host: { workflow: { id: 'Child' } }, body: {} }, runAfter: {} } },
      },
      connectionReferences: {},
    };
    const { rerender } = renderProvider(original);
    vi.clearAllMocks();
    rerender(<BJSWorkflowProvider workflow={updated} externallyAppliedWorkflow={updated} />);
    expect(initializeGraphState).not.toHaveBeenCalled();
    expect(mockDispatch.mock.calls.map(([action]) => action.type)).not.toContain('clearAllErrors');
    mockReadOnly = true;
    rerender(<BJSWorkflowProvider workflow={updated} externallyAppliedWorkflow={updated} />);
    expect(initializeGraphState).toHaveBeenCalledWith(expect.objectContaining({ workflowDefinition: updated }));
  });

  it('does not skip initialization after a provider remount carrying a previous acknowledgement', () => {
    const workflow: Workflow = { definition: { actions: {} }, connectionReferences: {} };
    renderProvider(workflow, workflow);
    expect(initializeGraphState).toHaveBeenCalled();
  });

  it('does not dispatch initializeGraphState for a multiple-trigger workflow, but still flags it and dispatches other shell state', () => {
    mockHasMultipleTriggers = true;
    renderProvider({ definition: { triggers: { trigger1: {}, trigger2: {} } } });

    expect(setHasUnsupportedMultipleTriggers).toHaveBeenCalledWith(true);
    expect(initializeGraphState).not.toHaveBeenCalled();

    // Other workflow-level state (kind, run instance, custom code, etc.) still dispatches normally
    // so the surrounding shell (run-history panel, side panels, etc.) has what it needs to render.
    const dispatchedActionTypes = mockDispatch.mock.calls.map(([action]) => action.type);
    expect(dispatchedActionTypes).toEqual(
      expect.arrayContaining([
        'resetWorkflowState',
        'clearAllErrors',
        'initWorkflowSpec',
        'setWorkflowKind',
        'setRunInstance',
        'initRunInPanel',
        'customCode/initCustomCode',
      ])
    );
  });

  it('clears stale graph/panel/operation state (resetWorkflowState) before re-establishing kind/run-instance when flagging a multi-trigger workflow', () => {
    mockHasMultipleTriggers = true;
    renderProvider({ definition: { triggers: { trigger1: {}, trigger2: {} } } });

    const dispatchedActionTypes = mockDispatch.mock.calls.map(([action]) => action.type);
    const resetIndex = dispatchedActionTypes.indexOf('resetWorkflowState');
    const setKindIndex = dispatchedActionTypes.indexOf('setWorkflowKind');
    const setFlagIndex = dispatchedActionTypes.indexOf('setHasUnsupportedMultipleTriggers');

    // resetWorkflowState must run first so that stale state from a prior workflow (e.g. a
    // previously-loaded graph, panel selection, or operation metadata still held by a
    // long-lived DesignerProvider instance) is cleared before we re-establish the essentials
    // (workflow kind, run instance) and flag the workflow as unsupported. Otherwise shell
    // components that remain mounted (PanelRoot, CanvasFinder, KindChangeDialog) could keep
    // referencing a previous, now-irrelevant workflow's state indefinitely, since
    // initializeGraphState -- which would normally overwrite it -- is never dispatched here.
    expect(resetIndex).toBeGreaterThanOrEqual(0);
    expect(resetIndex).toBeLessThan(setKindIndex);
    expect(resetIndex).toBeLessThan(setFlagIndex);
  });

  it('still renders children (the designer shell) regardless of the multiple-trigger check', () => {
    mockHasMultipleTriggers = true;
    const { getByTestId } = renderProvider({ definition: { triggers: { trigger1: {}, trigger2: {} } } });
    expect(getByTestId('shell-child')).toBeDefined();
  });

  it('exposes the multi-trigger flag via context synchronously during render, even if the deep-compare effect never runs', () => {
    // Simulates the real React timing: passive effects (useCustomCompareEffect/useEffect) run after
    // commit, so a child rendered in the same pass as BJSWorkflowProvider must see the correct
    // fallback decision without waiting on that effect. Disabling the effect here isolates the
    // context value from any effect-driven (Redux) state entirely.
    mockRunDeepCompareEffect = false;
    mockHasMultipleTriggers = true;

    const ContextConsumer = () => <div data-testid="context-value">{String(useIsUnsupportedMultipleTriggers())}</div>;

    const { getByTestId } = render(
      <ProviderWrappedContext.Provider value={{} as any}>
        <BJSWorkflowProvider workflow={{ definition: { triggers: { trigger1: {}, trigger2: {} } } } as any}>
          <ContextConsumer />
        </BJSWorkflowProvider>
      </ProviderWrappedContext.Provider>
    );

    expect(getByTestId('context-value').textContent).toBe('true');
    // The deep-compare effect never ran, so none of its dispatches happened -- proving the context
    // value did not come from the effect-driven setHasUnsupportedMultipleTriggers dispatch. (The
    // outer BJSWorkflowProvider's plain useEffect for initializeServices still fires independently.)
    const dispatchedActionTypes = mockDispatch.mock.calls.map(([action]) => action.type);
    expect(dispatchedActionTypes).not.toContain('setHasUnsupportedMultipleTriggers');
    expect(dispatchedActionTypes).not.toContain('resetWorkflowState');
    expect(initializeGraphState).not.toHaveBeenCalled();
  });

  it('clears stale panel loading state when reloading or replacing the graph', () => {
    renderProvider({ definition: { triggers: { manual: {} }, actions: {} } });

    const dispatchedActions = mockDispatch.mock.calls.map(([action]) => action);
    const panelLoadingFalseIdx = dispatchedActions.findIndex((action) => action?.type === 'setIsPanelLoading' && action?.payload === false);
    const initGraphIdx = dispatchedActions.findIndex((action) => action?.type === 'initializeGraphState');

    expect(panelLoadingFalseIdx).toBeGreaterThanOrEqual(0);
    expect(initGraphIdx).toBeGreaterThan(panelLoadingFalseIdx);
  });

  it('preserves Redux custom-code edits across Compare enter and exit while resetting on non-compare reload', () => {
    const draftWorkflow: Workflow = {
      definition: { triggers: { manual: {} }, actions: {} },
      connectionReferences: {},
    };
    const prodWorkflow: Workflow = {
      definition: { triggers: { manual: {} }, actions: {} },
      connectionReferences: {},
    };
    const initialCustomCode = { 'script.csx': 'console.log("server");' };

    const { rerender } = render(
      <ProviderWrappedContext.Provider value={{} as any}>
        <BJSWorkflowProvider workflow={draftWorkflow} customCode={initialCustomCode}>
          <div data-testid="shell-child" />
        </BJSWorkflowProvider>
      </ProviderWrappedContext.Provider>
    );
    expect(mockDispatch.mock.calls.map(([action]) => action.type)).toContain('customCode/initCustomCode');

    // Entering Compare with the same customCode prop preserves unsaved Redux custom-code edits
    vi.clearAllMocks();
    rerender(
      <ProviderWrappedContext.Provider value={{} as any}>
        <BJSWorkflowProvider workflow={draftWorkflow} customCode={initialCustomCode} compareWorkflow={prodWorkflow} isCompareView={true}>
          <div data-testid="shell-child" />
        </BJSWorkflowProvider>
      </ProviderWrappedContext.Provider>
    );
    expect(mockDispatch.mock.calls.map(([action]) => action.type)).not.toContain('customCode/initCustomCode');

    // Exiting Compare with the same customCode prop also preserves unsaved Redux custom-code edits
    vi.clearAllMocks();
    rerender(
      <ProviderWrappedContext.Provider value={{} as any}>
        <BJSWorkflowProvider workflow={draftWorkflow} customCode={initialCustomCode} compareWorkflow={undefined} isCompareView={false}>
          <div data-testid="shell-child" />
        </BJSWorkflowProvider>
      </ProviderWrappedContext.Provider>
    );
    expect(mockDispatch.mock.calls.map(([action]) => action.type)).not.toContain('customCode/initCustomCode');

    // A non-compare reload (e.g. Discard) still dispatches initCustomCode to reset server state
    vi.clearAllMocks();
    rerender(
      <ProviderWrappedContext.Provider value={{} as any}>
        <BJSWorkflowProvider
          workflow={{ ...draftWorkflow, definition: { triggers: { manual: {} }, actions: { Reset: { type: 'Compose', inputs: 1 } } } }}
          customCode={initialCustomCode}
        >
          <div data-testid="shell-child" />
        </BJSWorkflowProvider>
      </ProviderWrappedContext.Provider>
    );
    expect(mockDispatch.mock.calls.map(([action]) => action.type)).toContain('customCode/initCustomCode');
  });

  it('restores staged script bytes and deletion flags before loading the Draft graph after Monitoring', () => {
    mockUseRealCompareEffect = true;
    const draft: Workflow = { definition: { triggers: { manual: {} }, actions: {} }, connectionReferences: {} };
    const production: Workflow = { definition: { triggers: { manual: {} }, actions: { Other: { type: 'Compose' } } } };
    const serverCode = { 'Edit.csx': 'pristine edit', 'Delete.csx': 'pristine deletion', 'Restore.csx': 'pristine restore' };
    let customCode = customCodeReducer(undefined, createAction('initialState')());
    let codeAtGraphLoad = customCode;
    mockDispatch.mockImplementation((action) => {
      customCode = customCodeReducer(customCode, action);
      if (action.type === 'initializeGraphState') {
        codeAtGraphLoad = customCode;
      }
    });
    const takeRestoredCustomCode = vi.fn<() => typeof customCode | undefined>(() => undefined);
    const provider = (workflow: Workflow, compareWorkflow?: Workflow, scripts = serverCode) => (
      <ProviderWrappedContext.Provider value={{} as any}>
        <BJSWorkflowProvider
          workflow={workflow}
          compareWorkflow={compareWorkflow}
          customCode={scripts}
          takeRestoredCustomCode={takeRestoredCustomCode}
        >
          <div />
        </BJSWorkflowProvider>
      </ProviderWrappedContext.Provider>
    );

    try {
      const { rerender } = render(provider(draft, production));
      customCode = customCodeReducer(
        customCode,
        addOrUpdateCustomCode({ nodeId: 'Edit', fileName: 'Edit.csx', fileExtension: 'csx', fileData: '' })
      );
      customCode = customCodeReducer(customCode, deleteCustomCode({ nodeId: 'Delete', fileName: 'Delete.csx' }));
      customCode = customCodeReducer(
        customCode,
        restoreCustomCodeFiles({ files: [{ nodeId: 'Restore', fileName: 'Restore.csx', fileData: 'restored' }] })
      );
      const stagedDraft = customCode;

      mockIsMonitoringView = true;
      const serverRefresh = { ...serverCode, 'Edit.csx': 'refetched' };
      rerender(provider(production, undefined, serverRefresh));
      expect(customCode.loadedFileData).toEqual(serverRefresh);

      takeRestoredCustomCode.mockReturnValueOnce(stagedDraft);
      mockIsMonitoringView = false;
      rerender(provider(draft, production, serverRefresh));
      expect(codeAtGraphLoad).toEqual(stagedDraft);

      rerender(provider(draft, undefined, serverRefresh));
      expect(customCode).toEqual(stagedDraft);
    } finally {
      mockDispatch.mockReset();
    }
  });

  it.each([false, true])('recomputes the editable Compare diff after changes (paste in progress: %s)', (pasteInProgress) => {
    vi.useFakeTimers();
    try {
      const workflow: Workflow = { definition: { triggers: { manual: {} }, actions: {} }, connectionReferences: {} };
      const initialInputs = { Action_1: { parameterGroups: {} } };
      mockSelectorState = {
        compare: { isCompareView: true },
        workflow: { operations: {}, nodesMetadata: {}, isDirty: false },
        operations: { inputParameters: initialInputs, settings: {}, loadStatus: { nodesInitialized: true } },
        connections: { connectionsMapping: {}, connectionReferences: {} },
        notes: { notes: {} },
        workflowParameters: { definitions: {} },
        staticResults: { properties: {} },
        customCode: { files: {} },
      };

      const renderWorkflow = () => (
        <ProviderWrappedContext.Provider value={{} as any}>
          <BJSWorkflowProvider workflow={workflow} compareWorkflow={workflow} isCompareView={true}>
            <div data-testid="shell-child" />
          </BJSWorkflowProvider>
        </ProviderWrappedContext.Provider>
      );
      const { rerender } = render(renderWorkflow());
      vi.advanceTimersByTime(300);
      expect(recomputeCompareDiff).not.toHaveBeenCalled();

      mockGraphMetadataReady = !pasteInProgress;
      mockSelectorState = {
        ...mockSelectorState,
        operations: {
          ...mockSelectorState.operations,
          inputParameters: { Action_1: { parameterGroups: { default: { id: 'default', parameters: [] } } } },
        },
      };
      rerender(renderWorkflow());
      if (pasteInProgress) {
        vi.advanceTimersByTime(200);
        expect(recomputeCompareDiff).not.toHaveBeenCalled();
        mockGraphMetadataReady = true;
        rerender(renderWorkflow());
      }

      vi.advanceTimersByTime(200);
      expect(recomputeCompareDiff).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
