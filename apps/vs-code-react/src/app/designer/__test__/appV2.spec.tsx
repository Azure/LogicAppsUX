import { configureStore, createSlice } from '@reduxjs/toolkit';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { Provider } from 'react-redux';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockPostMessage, mockResetCodeChanges, mockClearDirtyState } = vi.hoisted(() => ({
  mockPostMessage: vi.fn(),
  mockResetCodeChanges: vi.fn(),
  mockClearDirtyState: vi.fn(),
}));

const {
  mockBJSWorkflowProvider,
  mockCodeViewEditor,
  mockConnectionReferences,
  mockDesignerDefinition,
  mockDesignerDispatch,
  mockDesignerStoreState,
  mockSerializeBJSWorkflow,
} = vi.hoisted(() => ({
  mockBJSWorkflowProvider: vi.fn(),
  mockCodeViewEditor: vi.fn(),
  mockConnectionReferences: { value: { hostConnection: { connectionName: 'hostConnection' } } as Record<string, unknown> },
  mockDesignerDefinition: { value: { actions: {} } as Record<string, unknown> },
  mockDesignerDispatch: vi.fn(),
  mockDesignerStoreState: { value: {} as Record<string, any> },
  mockSerializeBJSWorkflow: vi.fn(),
}));

const { mockCodeValue, mockGuidCounter, mockHasCodeChanges } = vi.hoisted(() => ({
  mockCodeValue: {
    value: JSON.stringify({ definition: { actions: {} }, kind: 'stateful' }) as string | undefined,
  },
  mockGuidCounter: { value: 0 },
  mockHasCodeChanges: { value: false },
}));

vi.mock('../../../webviewCommunication', async () => {
  const React = await import('react');
  return {
    VSCodeContext: React.createContext({ postMessage: mockPostMessage }),
  };
});

vi.mock('../servicesHelper', () => ({
  getDesignerServices: vi.fn(() => ({})),
}));

vi.mock('../utilities/workflow', () => ({
  convertConnectionsDataToReferences: vi.fn(() => mockConnectionReferences.value),
}));

vi.mock('../DesignerCommandBar/indexV2', () => ({
  DesignerCommandBar: (props: any) => (
    <div data-testid="designer-command-bar">
      <span data-testid="current-view">{props.isCodeView ? 'Code' : props.isMonitoringView ? 'Monitoring' : 'Workflow'}</span>
      <button type="button" onClick={props.switchToCodeView}>
        Code
      </button>
      <button type="button" onClick={props.switchToDesignerView}>
        Workflow
      </button>
      <button type="button" onClick={props.switchToMonitoringView}>
        Monitoring
      </button>
      <button type="button" onClick={() => props.saveWorkflowFromCode(mockClearDirtyState)}>
        Save code
      </button>
      <button
        type="button"
        onClick={() =>
          props.saveWorkflow(
            {
              definition: { actions: {} },
              parameters: { workflowParameter: { type: 'String' } },
              connectionReferences: { connection: { connectionName: 'connection' } },
            },
            { 'script.csx': 'updated code' },
            mockClearDirtyState
          )
        }
      >
        Save workflow
      </button>
      <button type="button" onClick={props.discard}>
        Discard
      </button>
    </div>
  ),
}));

vi.mock('../CodeViewEditor', () => ({
  default: React.forwardRef((props, ref) => {
    mockCodeViewEditor(props);
    React.useImperativeHandle(ref, () => ({
      getValue: () => mockCodeValue.value,
      hasChanges: () => mockHasCodeChanges.value,
      resetChanges: () => {
        mockHasCodeChanges.value = false;
        mockResetCodeChanges();
      },
    }));
    return <div data-testid="code-view-editor" />;
  }),
}));

vi.mock('@microsoft/logic-apps-designer-v2', () => ({
  DesignerProvider: ({ children }: any) => <div data-testid="designer-provider">{children}</div>,
  BJSWorkflowProvider: (props: any) => {
    mockBJSWorkflowProvider(props);
    mockDesignerDefinition.value = props.workflow.definition;
    return <div data-testid="bjs-workflow-provider">{props.children}</div>;
  },
  Designer: () => <div data-testid="designer-v2-inner" />,
  getTheme: vi.fn(() => 'light'),
  useThemeObserver: vi.fn(),
  FloatingRunButton: () => <div data-testid="floating-run-button" />,
  useRun: vi.fn(() => ({ data: undefined, isError: false })),
  serializeBJSWorkflow: mockSerializeBJSWorkflow,
  setIsWorkflowDirty: vi.fn((isDirty: boolean) => ({ type: 'setIsWorkflowDirty', payload: isDirty })),
  store: { dispatch: mockDesignerDispatch, getState: vi.fn(() => mockDesignerStoreState.value) },
}));

vi.mock('@microsoft/logic-apps-shared', () => ({
  BundleVersionRequirements: { MULTI_VARIABLE: '1.0.0', NESTED_AGENT_LOOPS: '1.0.0' },
  guid: vi.fn(() => `test-guid-${++mockGuidCounter.value}`),
  isEmptyString: vi.fn(() => true),
  isVersionSupported: vi.fn(() => false),
  Theme: { Dark: 'dark', Light: 'light' },
}));

vi.mock('@microsoft/vscode-extension-logic-apps', () => ({
  ExtensionCommand: {
    createFileSystemConnection: 'createFileSystemConnection',
    save: 'save',
    getDesignerVersion: 'getDesignerVersion',
  },
}));

vi.mock('@tanstack/react-query', () => ({
  useQueryClient: vi.fn(() => ({})),
}));

vi.mock('@microsoft/designer-ui', () => ({
  XLargeText: ({ text }: any) => <div>{text}</div>,
}));

vi.mock('../../../intl', () => ({
  useIntlMessages: vi.fn(() => ({ SOMETHING_WENT_WRONG: 'Error', RUNTIME_NOT_AVAILABLE: 'Runtime not available' })),
  commonMessages: {},
}));

vi.mock('../appStyles', () => ({
  useAppStyles: vi.fn(() => ({})),
}));

import { DesignerApp } from '../appV2';

const createTestStore = (standardApp: Record<string, any>, customCodeData: Record<string, string> = { 'script.csx': 'initial code' }) =>
  configureStore({
    reducer: {
      designer: createSlice({
        name: 'designer',
        initialState: {
          panelMetaData: {
            standardApp,
            customCodeData,
            parametersData: { hostParameter: { type: 'String', value: 'host value' } },
            localSettings: { setting: 'value' },
            extensionBundleVersion: '1.0.0',
          },
          connectionData: {},
          baseUrl: '/url',
          workflowRuntimeBaseUrl: '',
          apiVersion: '2018-11-01',
          apiHubServiceDetails: {},
          readOnly: false,
          isLocal: true,
          apiVersion2: undefined,
          isMonitoringView: false,
          runId: '',
          hostVersion: '',
          oauthRedirectUrl: '',
        },
        reducers: {
          refreshConnectionData: (state, action) => {
            state.connectionData = action.payload;
          },
          refreshPanelMetadata: (state, action) => {
            state.panelMetaData = action.payload;
          },
          selectRun: (state, action) => {
            state.runId = action.payload;
            state.isMonitoringView = true;
          },
          acknowledgeRunSelection: (state) => {
            state.runId = '';
          },
        },
      }).reducer,
    },
  });

const renderDesigner = (store: ReturnType<typeof createTestStore>) =>
  render(
    <Provider store={store}>
      <DesignerApp />
    </Provider>
  );

const expectView = async (view: 'Workflow' | 'Code' | 'Monitoring') => {
  await waitFor(() => {
    expect(screen.getByTestId('current-view')).toHaveTextContent(view);
  });
};

describe('vs-code-react appV2 DesignerApp (Standard designer/monitoring host)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDesignerDefinition.value = { actions: {} };
    mockConnectionReferences.value = { hostConnection: { connectionName: 'hostConnection' } };
    mockDesignerStoreState.value = {
      workflow: { graph: {}, isDirty: false, changeCount: 0 },
      workflowParameters: { isDirty: false, changeCount: 0 },
      notes: { isDirty: false, changeCount: 0 },
    };
    mockGuidCounter.value = 0;
    mockSerializeBJSWorkflow.mockImplementation(async () => ({ definition: mockDesignerDefinition.value }));
    mockCodeValue.value = JSON.stringify({ definition: { actions: {} }, kind: 'stateful' });
    mockHasCodeChanges.value = false;
  });

  it('threads the Standard workflow kind through to BJSWorkflowProvider so isStandard detection works', () => {
    const store = createTestStore({
      definition: { $schema: 'schema', triggers: { manual: {} }, actions: {} },
      kind: 'stateful',
    });

    renderDesigner(store);

    expect(mockBJSWorkflowProvider).toHaveBeenCalled();
    expect(mockBJSWorkflowProvider.mock.calls[0][0].workflow.kind).toBe('stateful');
  });

  it('still renders the command bar alongside the designer for Standard workflows', () => {
    const store = createTestStore({
      definition: { $schema: 'schema', triggers: { manual: {} }, actions: {} },
      kind: 'stateful',
    });

    renderDesigner(store);

    expect(screen.getByTestId('designer-command-bar')).toBeDefined();
    expect(screen.getByTestId('designer-v2-inner')).toBeDefined();
  });

  it('keeps a clean Code snapshot live, ignores equal metadata refreshes, and Discards to the persisted workflow', async () => {
    const persistedWorkflow = {
      definition: { actions: { Compose: { type: 'Compose' } } },
      kind: 'stateful',
    };
    const store = createTestStore(persistedWorkflow);
    renderDesigner(store);

    mockDesignerDefinition.value = { actions: {} };
    mockDesignerStoreState.value.workflow.isDirty = true;
    mockDesignerStoreState.value.workflow.changeCount = 1;
    mockCodeValue.value = JSON.stringify({ definition: { actions: {} }, kind: 'stateful' });
    fireEvent.click(screen.getByRole('button', { name: 'Code' }));
    await expectView('Code');
    expect(mockCodeViewEditor.mock.lastCall?.[0].workflowFile.definition.actions).toEqual({});
    fireEvent.click(screen.getByRole('button', { name: 'Workflow' }));
    await expectView('Workflow');
    expect(mockBJSWorkflowProvider.mock.lastCall?.[0].workflow.definition).toEqual(persistedWorkflow.definition);
    expect(mockDesignerStoreState.value.workflow.isDirty).toBe(true);

    act(() => {
      store.dispatch({
        type: 'designer/refreshPanelMetadata',
        payload: {
          ...store.getState().designer.panelMetaData,
          standardApp: structuredClone(persistedWorkflow),
          customCodeData: { 'script.csx': 'refreshed code' },
        },
      });
    });
    await waitFor(() => {
      expect(mockBJSWorkflowProvider.mock.lastCall?.[0].workflow.definition.actions).toEqual({});
      expect(mockBJSWorkflowProvider.mock.lastCall?.[0].customCode).toEqual({ 'script.csx': 'refreshed code' });
    });
    expect(mockDesignerStoreState.value.workflow.isDirty).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    await waitFor(() => {
      expect(mockBJSWorkflowProvider.mock.lastCall?.[0].workflow.definition.actions).toEqual({
        Compose: { type: 'Compose' },
      });
    });

    fireEvent.click(screen.getByRole('button', { name: 'Monitoring' }));
    await expectView('Monitoring');
    fireEvent.click(screen.getByRole('button', { name: 'Workflow' }));
    await expectView('Workflow');
    expect(mockBJSWorkflowProvider.mock.lastCall?.[0].workflow.definition.actions).toEqual({
      Compose: { type: 'Compose' },
    });
  });

  it('preserves unsaved Workflow edits through Monitoring without changing the persisted Discard baseline', async () => {
    const persistedWorkflow = {
      definition: { actions: { Compose: { type: 'Compose' } } },
      kind: 'stateful',
    };
    const store = createTestStore(persistedWorkflow);
    renderDesigner(store);

    mockDesignerDefinition.value = { actions: {} };
    fireEvent.click(screen.getByRole('button', { name: 'Monitoring' }));
    await expectView('Monitoring');
    fireEvent.click(screen.getByRole('button', { name: 'Workflow' }));
    await expectView('Workflow');
    expect(mockBJSWorkflowProvider.mock.lastCall?.[0].workflow.definition.actions).toEqual({});

    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    await waitFor(() => {
      expect(mockBJSWorkflowProvider.mock.lastCall?.[0].workflow.definition.actions).toEqual({
        Compose: { type: 'Compose' },
      });
    });
  });

  it('preserves an unsaved Workflow draft when panel metadata refreshes during Monitoring', async () => {
    const persistedWorkflow = {
      definition: { actions: { Compose: { type: 'Compose' } } },
      kind: 'stateful',
    };
    const refreshedWorkflow = {
      definition: { actions: { Response: { type: 'Response' } } },
      kind: 'stateful',
    };
    const store = createTestStore(persistedWorkflow);
    renderDesigner(store);

    mockDesignerDefinition.value = { actions: {} };
    fireEvent.click(screen.getByRole('button', { name: 'Monitoring' }));
    await expectView('Monitoring');
    act(() => {
      store.dispatch({
        type: 'designer/refreshPanelMetadata',
        payload: {
          ...store.getState().designer.panelMetaData,
          standardApp: refreshedWorkflow,
        },
      });
    });

    fireEvent.click(screen.getByRole('button', { name: 'Workflow' }));
    await expectView('Workflow');
    expect(mockBJSWorkflowProvider.mock.lastCall?.[0].workflow.definition.actions).toEqual({});

    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    await waitFor(() => {
      expect(mockBJSWorkflowProvider.mock.lastCall?.[0].workflow).toEqual(
        expect.objectContaining({ definition: refreshedWorkflow.definition })
      );
    });
  });

  it('adopts workflow and custom-code metadata from the same clean host refresh', async () => {
    const initialWorkflow = {
      definition: { actions: { Compose: { type: 'Compose' } } },
      kind: 'stateful',
    };
    const refreshedWorkflow = {
      definition: { actions: { Response: { type: 'Response' } } },
      kind: 'stateful',
    };
    const store = createTestStore(initialWorkflow);
    renderDesigner(store);

    act(() => {
      store.dispatch({
        type: 'designer/refreshPanelMetadata',
        payload: {
          ...store.getState().designer.panelMetaData,
          standardApp: refreshedWorkflow,
          customCodeData: { 'script.csx': 'refreshed code' },
        },
      });
    });

    await waitFor(() => {
      expect(mockBJSWorkflowProvider.mock.lastCall?.[0].workflow.definition).toEqual(refreshedWorkflow.definition);
      expect(mockBJSWorkflowProvider.mock.lastCall?.[0].customCode).toEqual({ 'script.csx': 'refreshed code' });
    });
  });

  it('updates the persisted snapshot after a Designer save', async () => {
    const store = createTestStore({
      definition: { actions: { Compose: { type: 'Compose' } } },
      kind: 'stateful',
    });
    renderDesigner(store);

    fireEvent.click(screen.getByRole('button', { name: 'Save workflow' }));

    expect(mockPostMessage).toHaveBeenCalledWith({
      command: 'save',
      definition: { actions: {} },
      parameters: { workflowParameter: { type: 'String' } },
      connectionReferences: { connection: { connectionName: 'connection' } },
      customCodeData: { 'script.csx': 'updated code' },
    });
    mockDesignerDefinition.value = { actions: {} };
    fireEvent.click(screen.getByRole('button', { name: 'Code' }));
    await expectView('Code');
    expect(mockCodeViewEditor.mock.lastCall?.[0].workflowFile.definition.actions).toEqual({});

    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(mockCodeViewEditor.mock.lastCall?.[0].workflowFile.definition.actions).toEqual({});
  });

  it('does not let cancelled Monitoring serialization overwrite Discard', async () => {
    const persistedWorkflow = {
      definition: { actions: { Compose: { type: 'Compose' } } },
      kind: 'stateful',
    };
    const store = createTestStore(persistedWorkflow);
    let resolveSerialization: ((value: { definition: Record<string, unknown> }) => void) | undefined;
    mockSerializeBJSWorkflow.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveSerialization = resolve;
      })
    );
    renderDesigner(store);

    fireEvent.click(screen.getByRole('button', { name: 'Monitoring' }));
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    await act(async () => {
      resolveSerialization?.({ definition: { actions: {} } });
    });

    expect(screen.getByTestId('current-view')).toHaveTextContent('Workflow');
    expect(mockBJSWorkflowProvider.mock.lastCall?.[0].workflow.definition.actions).toEqual({
      Compose: { type: 'Compose' },
    });
  });

  it('does not let a pending Code transition overwrite a clean host refresh', async () => {
    const initialWorkflow = {
      definition: { actions: { Compose: { type: 'Compose' } } },
      kind: 'stateful',
    };
    const refreshedWorkflow = {
      definition: { actions: { Response: { type: 'Response' } } },
      kind: 'stateful',
    };
    const store = createTestStore(initialWorkflow);
    let resolveSerialization: ((value: { definition: Record<string, unknown> }) => void) | undefined;
    mockSerializeBJSWorkflow.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveSerialization = resolve;
      })
    );
    renderDesigner(store);

    fireEvent.click(screen.getByRole('button', { name: 'Code' }));
    act(() => {
      store.dispatch({
        type: 'designer/refreshPanelMetadata',
        payload: {
          ...store.getState().designer.panelMetaData,
          standardApp: refreshedWorkflow,
        },
      });
    });
    await act(async () => {
      resolveSerialization?.({ definition: initialWorkflow.definition });
    });

    expect(screen.getByTestId('current-view')).toHaveTextContent('Workflow');
    expect(mockBJSWorkflowProvider.mock.lastCall?.[0].workflow.definition).toEqual(refreshedWorkflow.definition);
  });

  it.each(['Code', 'Monitoring'] as const)('cancels the %s transition when the Designer changes during serialization', async (target) => {
    const initialWorkflow = {
      definition: { actions: { Compose: { type: 'Compose' } } },
      kind: 'stateful',
    };
    const store = createTestStore(initialWorkflow);
    let resolveSerialization: ((value: { definition: Record<string, unknown> }) => void) | undefined;
    mockSerializeBJSWorkflow.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveSerialization = resolve;
      })
    );
    renderDesigner(store);

    fireEvent.click(screen.getByRole('button', { name: target }));
    mockDesignerDefinition.value = { actions: { Response: { type: 'Response' } } };
    mockDesignerStoreState.value.workflow.changeCount = 1;
    await act(async () => {
      resolveSerialization?.({ definition: initialWorkflow.definition });
    });

    expect(screen.getByTestId('current-view')).toHaveTextContent('Workflow');
  });

  it.each(['Code', 'Monitoring'] as const)('uses the working workflow for %s when the Designer graph is unavailable', async (target) => {
    const initialWorkflow = {
      definition: { triggers: { first: {}, second: {} }, actions: {} },
      kind: 'stateful',
    };
    const store = createTestStore(initialWorkflow);
    mockDesignerStoreState.value.workflow.graph = null;
    mockSerializeBJSWorkflow.mockRejectedValue(new Error('Serializer must not run without a graph'));
    renderDesigner(store);

    fireEvent.click(screen.getByRole('button', { name: target }));
    await expectView(target);

    expect(mockSerializeBJSWorkflow).not.toHaveBeenCalled();
    expect(mockBJSWorkflowProvider.mock.lastCall?.[0].workflow.definition).toEqual(initialWorkflow.definition);
  });

  it.each(['Workflow', 'Code'] as const)('restores workflow dirtiness after Monitoring returns to %s', async (target) => {
    const initialWorkflow = {
      definition: { actions: { Compose: { type: 'Compose' } } },
      kind: 'stateful',
    };
    const store = createTestStore(initialWorkflow);
    mockDesignerDefinition.value = { actions: {} };
    mockDesignerStoreState.value.workflow.isDirty = true;
    mockDesignerStoreState.value.workflow.changeCount = 1;
    renderDesigner(store);

    fireEvent.click(screen.getByRole('button', { name: 'Monitoring' }));
    await expectView('Monitoring');
    mockDesignerDispatch.mockClear();
    fireEvent.click(screen.getByRole('button', { name: target }));
    await expectView(target);

    expect(mockDesignerDispatch).toHaveBeenCalledWith({ type: 'setIsWorkflowDirty', payload: true });
  });

  it('does not replace the mounted Designer workflow for a clean Code session created from a local draft', async () => {
    const initialWorkflow = {
      definition: { actions: { Compose: { type: 'Compose' } } },
      kind: 'stateful',
    };
    const localDraft = { actions: { Response: { type: 'Response' } } };
    const parameterDraft = { isDirty: true, changeCount: 1, definitions: { draft: true } };
    const serializedParameters = { draftParameter: { type: 'String', value: 'draft' } };
    const serializedNotes = { note: { content: 'draft note' } };
    const serializedConnections = { draftConnection: { connectionName: 'draftConnection' } };
    const store = createTestStore(initialWorkflow);
    renderDesigner(store);
    mockDesignerDefinition.value = localDraft;
    mockDesignerStoreState.value.workflow.isDirty = true;
    mockDesignerStoreState.value.workflow.changeCount = 1;
    mockDesignerStoreState.value.workflowParameters = parameterDraft;
    mockSerializeBJSWorkflow.mockResolvedValueOnce({
      definition: localDraft,
      parameters: serializedParameters,
      notes: serializedNotes,
      connectionReferences: serializedConnections,
    });

    fireEvent.click(screen.getByRole('button', { name: 'Code' }));
    await expectView('Code');
    expect(mockCodeViewEditor.mock.lastCall?.[0].workflowFile.definition).toEqual(localDraft);
    expect(mockBJSWorkflowProvider.mock.lastCall?.[0].workflow.definition).toEqual(initialWorkflow.definition);

    fireEvent.click(screen.getByRole('button', { name: 'Workflow' }));
    await expectView('Workflow');
    expect(mockBJSWorkflowProvider.mock.lastCall?.[0].workflow.definition).toEqual(initialWorkflow.definition);
    expect(mockDesignerStoreState.value.workflowParameters).toBe(parameterDraft);

    act(() => {
      store.dispatch({
        type: 'designer/refreshPanelMetadata',
        payload: {
          ...store.getState().designer.panelMetaData,
          customCodeData: { 'script.csx': 'refreshed code' },
        },
      });
    });
    await waitFor(() => {
      expect(mockBJSWorkflowProvider.mock.lastCall?.[0].workflow).toEqual(
        expect.objectContaining({
          definition: localDraft,
          connectionReferences: serializedConnections,
          notes: serializedNotes,
          parameters: serializedParameters,
        })
      );
    });
    expect(mockDesignerStoreState.value.workflowParameters).toBe(parameterDraft);
  });

  it('preserves an ancillary-only Designer draft across a clean Code transition', async () => {
    const initialWorkflow = {
      definition: { actions: { Compose: { type: 'Compose' } } },
      kind: 'stateful',
    };
    const draftParameters = { draftParameter: { type: 'String', value: 'draft' } };
    const draftNotes = { note: { content: 'draft note' } };
    const store = createTestStore(initialWorkflow);
    mockDesignerStoreState.value.workflowParameters = { isDirty: true, changeCount: 1 };
    mockSerializeBJSWorkflow.mockResolvedValueOnce({
      definition: initialWorkflow.definition,
      parameters: draftParameters,
      notes: draftNotes,
    });
    renderDesigner(store);

    fireEvent.click(screen.getByRole('button', { name: 'Code' }));
    await expectView('Code');
    fireEvent.click(screen.getByRole('button', { name: 'Workflow' }));
    await expectView('Workflow');

    act(() => {
      store.dispatch({
        type: 'designer/refreshPanelMetadata',
        payload: {
          ...store.getState().designer.panelMetaData,
          customCodeData: { 'script.csx': 'refreshed code' },
        },
      });
    });
    await waitFor(() => {
      expect(mockBJSWorkflowProvider.mock.lastCall?.[0].workflow).toEqual(
        expect.objectContaining({
          definition: initialWorkflow.definition,
          parameters: draftParameters,
          notes: draftNotes,
        })
      );
    });
  });

  it('saves an ancillary-only Code draft without reverting a refreshed host definition', async () => {
    const initialWorkflow = {
      definition: { actions: { Compose: { type: 'Compose' } } },
      kind: 'stateful',
    };
    const refreshedWorkflow = {
      definition: { actions: { Response: { type: 'Response' } } },
      kind: 'stateful',
    };
    const draftParameters = { draftParameter: { type: 'String', value: 'draft' } };
    const store = createTestStore(initialWorkflow);
    mockDesignerStoreState.value.workflowParameters = { isDirty: true, changeCount: 1 };
    mockSerializeBJSWorkflow.mockResolvedValueOnce({
      definition: initialWorkflow.definition,
      parameters: draftParameters,
    });
    mockCodeValue.value = JSON.stringify(initialWorkflow);
    renderDesigner(store);

    fireEvent.click(screen.getByRole('button', { name: 'Code' }));
    await expectView('Code');
    act(() => {
      store.dispatch({
        type: 'designer/refreshPanelMetadata',
        payload: {
          ...store.getState().designer.panelMetaData,
          standardApp: refreshedWorkflow,
        },
      });
    });
    mockPostMessage.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Save code' }));

    await waitFor(() => {
      expect(mockPostMessage).toHaveBeenCalledWith({
        command: 'save',
        definition: refreshedWorkflow.definition,
        parameters: draftParameters,
        connectionReferences: { hostConnection: { connectionName: 'hostConnection' } },
      });
    });
  });

  it('restores workflow dirtiness after a clean Code draft passes through Monitoring', async () => {
    const initialWorkflow = {
      definition: { actions: { Compose: { type: 'Compose' } } },
      kind: 'stateful',
    };
    const store = createTestStore(initialWorkflow);
    mockDesignerDefinition.value = { actions: { Response: { type: 'Response' } } };
    mockDesignerStoreState.value.workflow.isDirty = true;
    mockDesignerStoreState.value.workflow.changeCount = 1;
    mockCodeValue.value = JSON.stringify({ definition: mockDesignerDefinition.value, kind: 'stateful' });
    renderDesigner(store);

    fireEvent.click(screen.getByRole('button', { name: 'Code' }));
    await expectView('Code');
    fireEvent.click(screen.getByRole('button', { name: 'Monitoring' }));
    await expectView('Monitoring');
    mockDesignerDispatch.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Workflow' }));
    await expectView('Workflow');

    expect(mockDesignerDispatch).toHaveBeenCalledWith({ type: 'setIsWorkflowDirty', payload: true });
  });

  it('saves a preserved Designer draft from clean Code after Monitoring', async () => {
    const initialWorkflow = {
      definition: { actions: { Compose: { type: 'Compose' } } },
      kind: 'stateful',
    };
    const store = createTestStore(initialWorkflow);
    mockDesignerDefinition.value = { actions: {} };
    mockDesignerStoreState.value.workflow.isDirty = true;
    mockDesignerStoreState.value.workflow.changeCount = 1;
    mockSerializeBJSWorkflow.mockResolvedValue({
      definition: { actions: {} },
      parameters: { draftParameter: { type: 'String', value: 'draft' } },
      connectionReferences: { draftConnection: { connectionName: 'draftConnection' } },
    });
    mockCodeValue.value = JSON.stringify({ definition: { actions: {} }, kind: 'stateful' });
    renderDesigner(store);

    fireEvent.click(screen.getByRole('button', { name: 'Monitoring' }));
    await expectView('Monitoring');
    fireEvent.click(screen.getByRole('button', { name: 'Code' }));
    await expectView('Code');
    mockPostMessage.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Save code' }));

    await waitFor(() => {
      expect(mockPostMessage).toHaveBeenCalledWith({
        command: 'save',
        definition: { actions: {} },
        parameters: { draftParameter: { type: 'String', value: 'draft' } },
        connectionReferences: { draftConnection: { connectionName: 'draftConnection' } },
      });
    });
    expect(mockClearDirtyState).toHaveBeenCalledTimes(1);
  });

  it('saves dirty Code once, survives host selectRun, and preserves ancillary host state', async () => {
    const initialDefinition = { actions: { Compose: { type: 'Compose' } } };
    const updatedDefinition = { actions: { Response: { type: 'Response' } } };
    const store = createTestStore({
      definition: initialDefinition,
      kind: 'stateful',
    });
    mockCodeValue.value = JSON.stringify({
      definition: updatedDefinition,
      parameters: { codeParameter: { type: 'String' } },
      connectionReferences: { codeConnection: { connectionName: 'codeConnection' } },
      kind: 'stateful',
      settings: { concurrency: 1 },
    });
    mockHasCodeChanges.value = true;
    renderDesigner(store);

    fireEvent.click(screen.getByRole('button', { name: 'Code' }));
    await expectView('Code');
    fireEvent.click(screen.getByRole('button', { name: 'Save code' }));
    await waitFor(() => {
      expect(mockPostMessage).toHaveBeenCalledTimes(1);
      expect(mockResetCodeChanges).toHaveBeenCalledTimes(1);
      expect(mockClearDirtyState).toHaveBeenCalledTimes(1);
    });
    expect(mockPostMessage).toHaveBeenCalledWith({
      command: 'save',
      definition: updatedDefinition,
      parameters: { hostParameter: { type: 'String', value: 'host value' } },
      connectionReferences: { hostConnection: { connectionName: 'hostConnection' } },
    });
    expect(mockCodeViewEditor.mock.lastCall?.[0].workflowFile.definition).toEqual(initialDefinition);
    expect(mockBJSWorkflowProvider.mock.lastCall?.[0].workflow.connectionReferences).toEqual({
      hostConnection: { connectionName: 'hostConnection' },
    });
    expect(mockBJSWorkflowProvider.mock.lastCall?.[0].workflow.parameters).toEqual({
      hostParameter: { type: 'String', value: 'host value' },
    });
    expect(mockBJSWorkflowProvider.mock.lastCall?.[0].appSettings).toEqual({ setting: 'value' });
    expect(mockBJSWorkflowProvider.mock.lastCall?.[0].customCode).toEqual({ 'script.csx': 'initial code' });

    fireEvent.click(screen.getByRole('button', { name: 'Save code' }));
    await waitFor(() => {
      expect(mockPostMessage).toHaveBeenCalledTimes(1);
      expect(mockResetCodeChanges).toHaveBeenCalledTimes(1);
    });

    act(() => {
      store.dispatch({ type: 'designer/selectRun', payload: 'run-1' });
    });
    await expectView('Monitoring');
    fireEvent.click(screen.getByRole('button', { name: 'Workflow' }));
    await expectView('Workflow');
    expect(mockBJSWorkflowProvider.mock.lastCall?.[0].workflow.definition).toEqual(updatedDefinition);
    expect(mockPostMessage).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Code' }));
    await expectView('Code');
    expect(mockCodeViewEditor.mock.lastCall?.[0].workflowFile.definition).toEqual(updatedDefinition);
  });

  it('saves a Code definition edit with ancillary state from a newer host refresh', async () => {
    const initialWorkflow = {
      definition: { actions: { Compose: { type: 'Compose' } } },
      kind: 'stateful',
    };
    const refreshedParameters = { refreshedParameter: { type: 'String', value: 'refreshed' } };
    const refreshedConnections = { refreshedConnection: { connectionName: 'refreshedConnection' } };
    const store = createTestStore(initialWorkflow);
    renderDesigner(store);

    fireEvent.click(screen.getByRole('button', { name: 'Code' }));
    await expectView('Code');
    mockConnectionReferences.value = refreshedConnections;
    act(() => {
      store.dispatch({ type: 'designer/refreshConnectionData', payload: { refreshed: true } });
      store.dispatch({
        type: 'designer/refreshPanelMetadata',
        payload: {
          ...store.getState().designer.panelMetaData,
          parametersData: refreshedParameters,
        },
      });
    });
    mockCodeValue.value = JSON.stringify({
      definition: { actions: { Response: { type: 'Response' } } },
      kind: 'stateful',
    });
    mockHasCodeChanges.value = true;
    mockPostMessage.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Save code' }));

    await waitFor(() => {
      expect(mockPostMessage).toHaveBeenCalledWith({
        command: 'save',
        definition: { actions: { Response: { type: 'Response' } } },
        parameters: refreshedParameters,
        connectionReferences: refreshedConnections,
      });
    });
  });

  it('restores the latest dirty Code save when Discard is used before leaving Code', async () => {
    const savedDefinition = { actions: { Response: { type: 'Response' } } };
    const store = createTestStore({
      definition: { actions: { Compose: { type: 'Compose' } } },
      kind: 'stateful',
    });
    mockCodeValue.value = JSON.stringify({ definition: savedDefinition, kind: 'stateful' });
    mockHasCodeChanges.value = true;
    renderDesigner(store);

    fireEvent.click(screen.getByRole('button', { name: 'Code' }));
    await expectView('Code');
    fireEvent.click(screen.getByRole('button', { name: 'Save code' }));
    await waitFor(() => {
      expect(mockResetCodeChanges).toHaveBeenCalledTimes(1);
    });

    mockCodeValue.value = JSON.stringify({ definition: { actions: { Terminate: { type: 'Terminate' } } }, kind: 'stateful' });
    mockHasCodeChanges.value = true;
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));

    await waitFor(() => {
      expect(mockCodeViewEditor.mock.lastCall?.[0].workflowFile.definition).toEqual(savedDefinition);
    });
    expect(mockPostMessage).toHaveBeenCalledTimes(1);
  });

  it('keeps unsaved Designer Code text across a genuine metadata refresh and Discards to the refreshed workflow', async () => {
    const initialWorkflow = {
      definition: { actions: { Compose: { type: 'Compose' } } },
      kind: 'stateful',
    };
    const refreshedWorkflow = {
      definition: { actions: { Response: { type: 'Response' } } },
      kind: 'stateful',
    };
    const store = createTestStore(initialWorkflow);
    mockDesignerDefinition.value = { actions: {} };
    mockDesignerStoreState.value.workflow.isDirty = true;
    mockDesignerStoreState.value.workflow.changeCount = 1;
    mockCodeValue.value = JSON.stringify({ definition: { actions: {} }, kind: 'stateful' });
    renderDesigner(store);

    fireEvent.click(screen.getByRole('button', { name: 'Code' }));
    await expectView('Code');
    expect(mockCodeViewEditor.mock.lastCall?.[0].workflowFile).toEqual(expect.objectContaining(initialWorkflow));
    act(() => {
      store.dispatch({
        type: 'designer/refreshPanelMetadata',
        payload: {
          ...store.getState().designer.panelMetaData,
          standardApp: refreshedWorkflow,
        },
      });
    });
    expect(mockCodeViewEditor.mock.lastCall?.[0].workflowFile).toEqual(expect.objectContaining(initialWorkflow));

    fireEvent.click(screen.getByRole('button', { name: 'Workflow' }));
    await expectView('Workflow');
    expect(mockBJSWorkflowProvider.mock.lastCall?.[0].workflow.definition).toEqual(initialWorkflow.definition);
    expect(mockDesignerStoreState.value.workflow.isDirty).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    await waitFor(() => {
      expect(mockBJSWorkflowProvider.mock.lastCall?.[0].workflow).toEqual(
        expect.objectContaining({ definition: refreshedWorkflow.definition })
      );
    });
  });

  it('adopts a genuine metadata refresh when mounted Code has no locally owned definition', async () => {
    const initialWorkflow = {
      definition: { actions: { Compose: { type: 'Compose' } } },
      kind: 'stateful',
    };
    const refreshedWorkflow = {
      definition: { actions: { Response: { type: 'Response' } } },
      kind: 'stateful',
    };
    const store = createTestStore(initialWorkflow);
    mockDesignerDefinition.value = initialWorkflow.definition;
    mockCodeValue.value = JSON.stringify(initialWorkflow);
    renderDesigner(store);

    fireEvent.click(screen.getByRole('button', { name: 'Code' }));
    await expectView('Code');
    act(() => {
      store.dispatch({
        type: 'designer/refreshPanelMetadata',
        payload: {
          ...store.getState().designer.panelMetaData,
          standardApp: refreshedWorkflow,
        },
      });
    });

    fireEvent.click(screen.getByRole('button', { name: 'Workflow' }));
    await expectView('Workflow');
    expect(mockBJSWorkflowProvider.mock.lastCall?.[0].workflow.definition).toEqual(refreshedWorkflow.definition);
    expect(mockPostMessage).not.toHaveBeenCalled();
  });

  it('keeps invalid Code open for both UI and host-driven Monitoring transitions', async () => {
    const store = createTestStore({
      definition: { actions: { Compose: { type: 'Compose' } } },
      kind: 'stateful',
    });
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => undefined);
    mockCodeValue.value = '{ invalid';
    mockHasCodeChanges.value = true;
    renderDesigner(store);

    fireEvent.click(screen.getByRole('button', { name: 'Code' }));
    await expectView('Code');
    fireEvent.click(screen.getByRole('button', { name: 'Monitoring' }));
    await waitFor(() => {
      expect(alertSpy).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByTestId('current-view')).toHaveTextContent('Code');
    expect(mockPostMessage).not.toHaveBeenCalled();

    act(() => {
      store.dispatch({ type: 'designer/selectRun', payload: 'run-1' });
    });
    await waitFor(() => {
      expect(alertSpy).toHaveBeenCalledTimes(2);
    });
    expect(screen.getByTestId('current-view')).toHaveTextContent('Code');

    mockCodeValue.value = JSON.stringify({ definition: { actions: { Response: { type: 'Response' } } }, kind: 'stateful' });
    act(() => {
      store.dispatch({ type: 'designer/selectRun', payload: 'run-1' });
    });
    await expectView('Monitoring');
    expect(mockPostMessage).toHaveBeenCalledTimes(1);
  });

  it('uses the existing workflow while Code editor initialization is pending', async () => {
    const initialDefinition = { actions: { Compose: { type: 'Compose' } } };
    const store = createTestStore({
      definition: initialDefinition,
      kind: 'stateful',
    });
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => undefined);
    mockCodeValue.value = undefined;
    renderDesigner(store);

    fireEvent.click(screen.getByRole('button', { name: 'Code' }));
    await expectView('Code');
    fireEvent.click(screen.getByRole('button', { name: 'Workflow' }));
    await expectView('Workflow');

    expect(mockBJSWorkflowProvider.mock.lastCall?.[0].workflow.definition).toEqual(initialDefinition);
    expect(alertSpy).not.toHaveBeenCalled();
    expect(mockPostMessage).not.toHaveBeenCalled();
    expect(mockResetCodeChanges).not.toHaveBeenCalled();
    expect(mockClearDirtyState).not.toHaveBeenCalled();
  });
});
