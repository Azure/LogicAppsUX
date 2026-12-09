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

const { mockBJSWorkflowProvider, mockCodeViewEditor, mockDesignerDefinition, mockDesignerStoreState, mockSerializeBJSWorkflow } =
  vi.hoisted(() => ({
    mockBJSWorkflowProvider: vi.fn(),
    mockCodeViewEditor: vi.fn(),
    mockDesignerDefinition: { value: { actions: {} } as Record<string, unknown> },
    mockDesignerStoreState: { value: {} as Record<string, any> },
    mockSerializeBJSWorkflow: vi.fn(),
  }));

const { mockCodeValue, mockHasCodeChanges } = vi.hoisted(() => ({
  mockCodeValue: {
    value: JSON.stringify({ definition: { actions: {} }, kind: 'stateful' }) as string | undefined,
  },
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
  convertConnectionsDataToReferences: vi.fn(() => ({
    hostConnection: { connectionName: 'hostConnection' },
  })),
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
  store: { getState: vi.fn(() => mockDesignerStoreState.value) },
}));

vi.mock('@microsoft/logic-apps-shared', () => ({
  BundleVersionRequirements: { MULTI_VARIABLE: '1.0.0', NESTED_AGENT_LOOPS: '1.0.0' },
  guid: vi.fn(() => 'test-guid'),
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
    mockDesignerStoreState.value = {};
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

    mockCodeValue.value = JSON.stringify({ definition: { actions: {} }, kind: 'stateful' });
    fireEvent.click(screen.getByRole('button', { name: 'Code' }));
    await expectView('Code');
    fireEvent.click(screen.getByRole('button', { name: 'Workflow' }));
    await expectView('Workflow');
    expect(mockBJSWorkflowProvider.mock.lastCall?.[0].workflow.definition.actions).toEqual({});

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
      parameters: { codeParameter: { type: 'String' } },
      connectionReferences: { codeConnection: { connectionName: 'codeConnection' } },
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
    mockCodeValue.value = JSON.stringify({ definition: { actions: {} }, kind: 'stateful' });
    renderDesigner(store);

    fireEvent.click(screen.getByRole('button', { name: 'Code' }));
    await expectView('Code');
    expect(mockCodeViewEditor.mock.lastCall?.[0].workflowFile).toEqual(initialWorkflow);
    act(() => {
      store.dispatch({
        type: 'designer/refreshPanelMetadata',
        payload: {
          ...store.getState().designer.panelMetaData,
          standardApp: refreshedWorkflow,
        },
      });
    });
    expect(mockCodeViewEditor.mock.lastCall?.[0].workflowFile).toEqual(initialWorkflow);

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
