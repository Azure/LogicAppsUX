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

const { mockBJSWorkflowProvider, mockCodeViewEditor } = vi.hoisted(() => ({
  mockBJSWorkflowProvider: vi.fn(),
  mockCodeViewEditor: vi.fn(),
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
    return <div data-testid="bjs-workflow-provider">{props.children}</div>;
  },
  Designer: () => <div data-testid="designer-v2-inner" />,
  getTheme: vi.fn(() => 'light'),
  useThemeObserver: vi.fn(),
  FloatingRunButton: () => <div data-testid="floating-run-button" />,
  useRun: vi.fn(() => ({ data: undefined, isError: false })),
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

const createTestStore = (standardApp: Record<string, unknown>, customCodeData: Record<string, string> = { 'script.csx': 'initial code' }) =>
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
          updateAccessToken: (state, action) => {
            state.panelMetaData = { ...state.panelMetaData, accessToken: action.payload };
          },
          updateCustomCode: (state, action) => {
            state.panelMetaData = { ...state.panelMetaData, customCodeData: action.payload };
          },
          updateStandardApp: (state, action) => {
            state.panelMetaData = { ...state.panelMetaData, standardApp: action.payload };
          },
        },
      }).reducer,
    },
  });

describe('vs-code-react appV2 DesignerApp (Standard designer/monitoring host)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCodeValue.value = JSON.stringify({ definition: { actions: {} }, kind: 'stateful' });
    mockHasCodeChanges.value = false;
  });

  it('threads the Standard workflow kind through to BJSWorkflowProvider so isStandard detection works', () => {
    const store = createTestStore({
      definition: { $schema: 'schema', triggers: { manual: {} }, actions: {} },
      kind: 'stateful',
    });

    render(
      <Provider store={store}>
        <DesignerApp />
      </Provider>
    );

    expect(mockBJSWorkflowProvider).toHaveBeenCalled();
    expect(mockBJSWorkflowProvider.mock.calls[0][0].workflow.kind).toBe('stateful');
  });

  it('still renders the command bar alongside the designer for Standard workflows', () => {
    const store = createTestStore({
      definition: { $schema: 'schema', triggers: { manual: {} }, actions: {} },
      kind: 'stateful',
    });

    render(
      <Provider store={store}>
        <DesignerApp />
      </Provider>
    );

    expect(screen.getByTestId('designer-command-bar')).toBeDefined();
    expect(screen.getByTestId('designer-v2-inner')).toBeDefined();
  });

  it.each(['Workflow', 'Monitoring'])('retains a Designer deletion through untouched Code when switching to %s', async (destination) => {
    const store = createTestStore({
      definition: { $schema: 'schema', triggers: { manual: {} }, actions: { Compose: { type: 'Compose' } } },
      kind: 'stateful',
    });

    render(
      <Provider store={store}>
        <DesignerApp />
      </Provider>
    );

    mockCodeValue.value = JSON.stringify({
      definition: { $schema: 'schema', triggers: { manual: {} }, actions: {} },
      kind: 'stateful',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Code' }));

    act(() => {
      store.dispatch({ type: 'designer/updateAccessToken', payload: 'refreshed-token' });
    });
    fireEvent.click(screen.getByRole('button', { name: destination }));
    await waitFor(() => {
      expect(screen.queryByTestId('code-view-editor')).toBeNull();
    });

    if (destination === 'Monitoring') {
      fireEvent.click(screen.getByRole('button', { name: 'Workflow' }));
      await waitFor(() => {
        expect(mockBJSWorkflowProvider.mock.lastCall?.[0].workflow.definition.actions).toEqual({});
      });
    }

    fireEvent.click(screen.getByRole('button', { name: 'Code' }));
    expect(mockCodeViewEditor.mock.lastCall?.[0].workflowFile.definition.actions).toEqual({});
    expect(mockPostMessage).not.toHaveBeenCalled();
    expect(mockResetCodeChanges).not.toHaveBeenCalled();
  });

  it('updates custom-code metadata without resurrecting the previous workflow definition', async () => {
    const store = createTestStore({
      definition: { $schema: 'schema', triggers: { manual: {} }, actions: { Compose: { type: 'Compose' } } },
      kind: 'stateful',
    });

    render(
      <Provider store={store}>
        <DesignerApp />
      </Provider>
    );

    fireEvent.click(screen.getByRole('button', { name: 'Save workflow' }));
    act(() => {
      store.dispatch({ type: 'designer/updateCustomCode', payload: { 'script.csx': 'refreshed code' } });
    });

    await waitFor(() => {
      expect(mockBJSWorkflowProvider.mock.lastCall?.[0].workflow.definition.actions).toEqual({});
      expect(mockBJSWorkflowProvider.mock.lastCall?.[0].customCode).toEqual({ 'script.csx': 'refreshed code' });
    });
  });

  it('refreshes workflow metadata independently from custom code', async () => {
    const store = createTestStore(
      {
        definition: { actions: { Compose: { type: 'Compose' } } },
        kind: 'stateful',
      },
      { 'script.csx': 'initial code' }
    );

    render(
      <Provider store={store}>
        <DesignerApp />
      </Provider>
    );

    act(() => {
      store.dispatch({
        type: 'designer/updateStandardApp',
        payload: {
          definition: { actions: { Response: { type: 'Response' } } },
          kind: 'stateful',
        },
      });
    });

    await waitFor(() => {
      expect(mockBJSWorkflowProvider.mock.lastCall?.[0].workflow.definition.actions).toEqual({
        Response: { type: 'Response' },
      });
      expect(mockBJSWorkflowProvider.mock.lastCall?.[0].customCode).toEqual({ 'script.csx': 'initial code' });
    });

    fireEvent.click(screen.getByRole('button', { name: 'Monitoring' }));
    await waitFor(() => {
      expect(screen.queryByTestId('code-view-editor')).toBeNull();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Workflow' }));
    await waitFor(() => {
      expect(mockBJSWorkflowProvider.mock.lastCall?.[0].workflow.definition.actions).toEqual({
        Response: { type: 'Response' },
      });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Code' }));
    expect(mockCodeViewEditor.mock.lastCall?.[0].workflowFile.definition.actions).toEqual({
      Response: { type: 'Response' },
    });
  });

  it('saves dirty Code once, holds the mounted baseline, and adopts it on transition', async () => {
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

    render(
      <Provider store={store}>
        <DesignerApp />
      </Provider>
    );

    fireEvent.click(screen.getByRole('button', { name: 'Code' }));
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
      expect(mockClearDirtyState).toHaveBeenCalledTimes(1);
    });

    fireEvent.click(screen.getByRole('button', { name: 'Workflow' }));
    await waitFor(() => {
      expect(screen.queryByTestId('code-view-editor')).toBeNull();
      expect(mockBJSWorkflowProvider.mock.lastCall?.[0].workflow.definition).toEqual(updatedDefinition);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Code' }));
    expect(mockCodeViewEditor.mock.lastCall?.[0].workflowFile.definition).toEqual(updatedDefinition);
  });

  it('uses the existing workflow while Code editor initialization is pending', async () => {
    const initialDefinition = { actions: { Compose: { type: 'Compose' } } };
    const store = createTestStore({
      definition: initialDefinition,
      kind: 'stateful',
    });
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => undefined);
    mockCodeValue.value = undefined;

    render(
      <Provider store={store}>
        <DesignerApp />
      </Provider>
    );

    fireEvent.click(screen.getByRole('button', { name: 'Code' }));
    fireEvent.click(screen.getByRole('button', { name: 'Workflow' }));

    await waitFor(() => {
      expect(screen.queryByTestId('code-view-editor')).toBeNull();
      expect(mockBJSWorkflowProvider.mock.lastCall?.[0].workflow.definition).toEqual(initialDefinition);
    });
    expect(alertSpy).not.toHaveBeenCalled();
    expect(mockPostMessage).not.toHaveBeenCalled();
    expect(mockResetCodeChanges).not.toHaveBeenCalled();
    expect(mockClearDirtyState).not.toHaveBeenCalled();
  });
});
