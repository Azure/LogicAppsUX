import { fireEvent, render, screen } from '@testing-library/react';
import { configureStore } from '@reduxjs/toolkit';
import { ExtensionCommand } from '@microsoft/vscode-extension-logic-apps';
import { Provider } from 'react-redux';
import React from 'react';
import { VSCodeContext } from '../../../webviewCommunication';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { designerSlice, updateFileSystemConnection } from '../../../state/DesignerSlice';
import { ConnectionView } from '../connectionView';
import { initializeConnectionView, connectionViewSlice } from '../../../state/ConnectionViewSlice';
import { IntlProvider } from 'react-intl';

const mocks = vi.hoisted(() => ({
  getDesignerServices: vi.fn(),
}));

vi.mock('../../../webviewCommunication', async () => {
  const React = await import('react');
  return {
    VSCodeContext: React.createContext({ postMessage: vi.fn() }),
  };
});

vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ clear: vi.fn() }),
}));

vi.mock('../connectionViewStyles', () => ({
  useConnectionViewStyles: () => ({
    connectionViewContainer: 'connection-view-container',
  }),
}));

vi.mock('../../designer/servicesHelper', () => ({
  getDesignerServices: mocks.getDesignerServices,
}));

vi.mock('../../designer/utilities/workflow', () => ({
  convertConnectionsDataToReferences: vi.fn(() => ({ connectionReference: { connectionName: 'managed' } })),
}));

vi.mock('@microsoft/logic-apps-shared', () => ({
  Theme: {
    Dark: 'dark',
    Light: 'light',
  },
  getRecordEntry: (record: Record<string, string>, key: string) => record[key],
  isArmResourceId: (id: string) => id.startsWith('/subscriptions/'),
  isServiceProviderOperation: (connectorType: string) => connectorType.toLowerCase() === 'serviceprovider',
}));

vi.mock('@microsoft/logic-apps-designer', () => ({
  BJSWorkflowProvider: ({ children }: any) => <div data-testid="workflow-provider">{children}</div>,
  ConnectionsView: ({ closeView, onConnectionSuccessful }: any) => (
    <div>
      <button onClick={closeView} type="button">
        Close
      </button>
      <button
        onClick={() =>
          onConnectionSuccessful({
            id: '/subscriptions/sub/resourceGroups/rg/providers/Microsoft.Web/connections/managed',
            name: 'managed',
          })
        }
        type="button"
      >
        Managed success
      </button>
      <button
        onClick={() =>
          onConnectionSuccessful({
            id: '/serviceProviders/serviceBus/connections/servicebus-1',
            name: 'servicebus-1',
          })
        }
        type="button"
      >
        Local success
      </button>
    </div>
  ),
  DesignerProvider: ({ children }: any) => <div data-testid="designer-provider">{children}</div>,
  getTheme: () => 'light',
  store: {
    getState: () => ({
      connections: {
        connectionReferences: {
          referenceOne: { connectionName: 'managed' },
        },
        connectionsMapping: {
          nodeOne: 'referenceOne',
        },
      },
    }),
  },
  useThemeObserver: vi.fn(),
}));

function createStore({ connectorName = 'filesystem', connectorType = 'serviceProvider', azureConnectorsEnabled = true } = {}) {
  const store = configureStore({
    reducer: {
      designer: designerSlice.reducer,
      connectionView: connectionViewSlice.reducer,
    },
  });

  store.dispatch(
    initializeConnectionView({
      apiHubServiceDetails: { subscriptionId: 'sub' },
      apiVersion: '2024-01-01',
      baseUrl: 'https://management.azure.com',
      connectionData: { managedApiConnections: {} },
      connector: {
        currentConnectionId: 'current',
        name: connectorName,
        type: connectorType,
      },
      hostVersion: '4.0',
      oauthRedirectUrl: 'https://redirect',
      panelMetadata: {
        azureDetails: { enabled: azureConnectorsEnabled },
        localSettings: {},
        parametersData: {},
      },
      workflowRuntimeBaseUrl: 'http://localhost:7071',
    })
  );

  return store;
}

function renderConnectionView(options = {}) {
  const postMessage = vi.fn();
  const store = createStore(options);

  render(
    <VSCodeContext.Provider value={{ postMessage }}>
      <Provider store={store}>
        <IntlProvider locale="en">
          <ConnectionView />
        </IntlProvider>
      </Provider>
    </VSCodeContext.Provider>
  );

  return { postMessage, store };
}

describe('ConnectionView', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getDesignerServices.mockReturnValue({});
  });

  it('posts close and managed insert messages to the extension host', () => {
    const { postMessage } = renderConnectionView({ connectorType: 'ApiConnection' });

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    fireEvent.click(screen.getByRole('button', { name: 'Managed success' }));

    expect(postMessage).toHaveBeenCalledWith({ command: ExtensionCommand.close_panel });
    expect(postMessage).toHaveBeenCalledWith({
      command: ExtensionCommand.insert_connection,
      connection: {
        id: '/subscriptions/sub/resourceGroups/rg/providers/Microsoft.Web/connections/managed',
        name: 'managed',
      },
      connectionReferences: {
        referenceOne: { connectionName: 'managed' },
      },
    });
  });

  it('persists an ApiManagement connection with an ARM ID as managed', () => {
    const { postMessage } = renderConnectionView({ connectorType: 'ApiManagement' });

    fireEvent.click(screen.getByRole('button', { name: 'Managed success' }));

    expect(postMessage).toHaveBeenCalledWith({
      command: ExtensionCommand.insert_connection,
      connection: {
        id: '/subscriptions/sub/resourceGroups/rg/providers/Microsoft.Web/connections/managed',
        name: 'managed',
      },
      connectionReferences: {
        referenceOne: { connectionName: 'managed' },
      },
    });
  });

  it('captures local addConnection data and sends it with the insert message', () => {
    const { postMessage } = renderConnectionView();
    const wrappedVscode = mocks.getDesignerServices.mock.calls[0][9];
    const connectionAndSetting = {
      connectionData: {
        displayName: 'Service Bus connection',
        serviceProvider: { id: '/serviceProviders/serviceBus' },
      },
      connectionKey: 'servicebus-1',
      pathLocation: ['serviceProviderConnections'],
      settings: {},
    };

    wrappedVscode.postMessage({
      command: ExtensionCommand.addConnection,
      connectionAndSetting,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Local success' }));

    expect(postMessage).toHaveBeenCalledWith({
      command: ExtensionCommand.insert_connection,
      connection: {
        id: '/serviceProviders/serviceBus/connections/servicebus-1',
        name: 'servicebus-1',
      },
      connectionAndSetting,
    });
  });

  it('creates file system connection requests through the connection view slice', async () => {
    const { postMessage, store } = renderConnectionView();
    const createFileSystemConnection = mocks.getDesignerServices.mock.calls[0][8];

    const pendingConnection = createFileSystemConnection({ rootFolder: '/tmp' }, 'share');

    expect(postMessage).toHaveBeenCalledWith({
      command: ExtensionCommand.createFileSystemConnection,
      connectionInfo: { rootFolder: '/tmp' },
      connectionName: 'share',
    });
    expect(store.getState().designer.fileSystemConnections.share).toBeDefined();

    store.dispatch(updateFileSystemConnection({ connectionName: 'share', connection: { id: 'share' }, error: '' }));

    await expect(pendingConnection).resolves.toEqual({ id: 'share' });
  });

  it.each([
    'ApiManagement',
    'ApiConnection',
    'ApiConnectionNotification',
    'ApiConnectionWebhook',
    'OpenApiConnection',
    'OpenApiConnectionNotification',
    'OpenApiConnectionWebhook',
  ])('shows a terminal setup state for %s when Azure connector setup was skipped', (connectorType) => {
    const { postMessage } = renderConnectionView({ connectorType, azureConnectorsEnabled: false });

    expect(screen.getByText('Azure connector setup has not been completed')).toBeInTheDocument();
    expect(screen.getByText('Set up Azure connectors to manage this connection.')).toBeInTheDocument();
    expect(mocks.getDesignerServices).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Set up now' }));
    expect(postMessage).toHaveBeenCalledWith({ command: ExtensionCommand.configureAzureConnectors });

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(postMessage).toHaveBeenCalledWith({ command: ExtensionCommand.close_panel });
  });

  it('continues to load local connectors when Azure connector setup was skipped', () => {
    renderConnectionView({ connectorType: 'serviceProvider', azureConnectorsEnabled: false });

    expect(screen.getByTestId('designer-provider')).toBeInTheDocument();
    expect(mocks.getDesignerServices).toHaveBeenCalledTimes(1);
  });

  it('continues to load the agent connection provider when Azure connector setup was skipped', () => {
    renderConnectionView({ connectorName: 'agent', connectorType: 'AgentConnection', azureConnectorsEnabled: false });

    expect(screen.getByTestId('designer-provider')).toBeInTheDocument();
    expect(mocks.getDesignerServices).toHaveBeenCalledTimes(1);
  });
});
