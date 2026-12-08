import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IntlProvider } from 'react-intl';
import type { Connector } from '@microsoft/logic-apps-shared';
import type { CreateConnectionProps } from '../createConnection';
import { CreateConnectionInternal } from '../createConnectionInternal';

const mocks = vi.hoisted(() => ({
  createConnection: vi.fn(),
  uniqueName: vi.fn(),
  updateCache: vi.fn(),
  log: vi.fn(),
  formProps: undefined as CreateConnectionProps | undefined,
  connector: {
    id: '/providers/Microsoft.Web/locations/westus/managedApis/arm',
    name: 'arm',
    type: 'Microsoft.Web/locations/managedApis',
    properties: { displayName: 'Azure Resource Manager', iconUri: 'https://example.com/arm.svg', connectionParameters: {} },
  } as Connector,
}));

vi.mock('react-redux', () => ({ useDispatch: () => vi.fn() }));
vi.mock('../../../../../core/state/panel/panelSlice', () => ({
  setIsCreatingConnection: (payload: boolean) => ({ type: 'createPanel', payload }),
}));
vi.mock('../../../../../core/state/connection/connectionSelector', () => ({
  useConnector: () => ({ data: mocks.connector }),
  useSubscriptions: () => ({ data: [] }),
  useGateways: () => ({ data: [] }),
  useGatewayServiceConfig: () => undefined,
}));
vi.mock('../../../../../core/actions/bjsworkflow/connections', () => ({
  getApiHubAuthentication: vi.fn(),
  getConnectionProperties: vi.fn(),
  needsOAuth: () => false,
}));
vi.mock('../../../../../core/queries/connections', () => ({
  getUniqueConnectionName: mocks.uniqueName,
  updateNewConnectionInQueryCache: mocks.updateCache,
}));
vi.mock('../../../../../core/utils/connectors/connections', () => ({
  getSupportedParameterSets: () => undefined,
  getConnectionParametersForAzureConnection: vi.fn(),
}));
vi.mock('@microsoft/logic-apps-shared', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@microsoft/logic-apps-shared')>()),
  ConnectionService: () => ({ createConnection: mocks.createConnection }),
  WorkflowService: () => ({}),
  LoggerService: () => ({ log: mocks.log }),
}));
vi.mock('../createConnection', () => ({
  CreateConnection: (props: CreateConnectionProps) => {
    mocks.formProps = props;
    return (
      <div>
        {props.errorMessage ? <div role="alert">{props.errorMessage}</div> : null}
        <button type="button" disabled={props.isLoading}>
          Create connection
        </button>
      </div>
    );
  },
}));

const erroredConnection = {
  id: '/connections/arm',
  name: 'arm',
  properties: {
    displayName: 'ARM service principal',
    statuses: [
      { status: 'Error', target: 'token', error: { code: 'Unauthorized', message: 'AADSTS7000215: Invalid client secret provided.' } },
    ],
  },
};

const servicePrincipalValues = {
  'token:clientId': 'client-id',
  'token:clientSecret': 'invalid-secret',
  'token:TenantId': 'tenant-id',
  'token:grantType': 'client_credentials',
};

const renderInternal = () => {
  const props = {
    connectorId: mocks.connector.id,
    operationType: 'ApiConnection',
    existingReferences: [],
    hideCancelButton: false,
    showActionBar: false,
    updateConnectionInState: vi.fn(),
    onConnectionCreated: vi.fn(),
  };
  render(<CreateConnectionInternal {...props} />, {
    wrapper: ({ children }) => <IntlProvider locale="en">{children}</IntlProvider>,
  });
  return props;
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.formProps = undefined;
  mocks.uniqueName.mockResolvedValue('arm');
  mocks.createConnection.mockResolvedValue(erroredConnection);
});

afterEach(cleanup);

describe('CreateConnectionInternal service principal connection with an error status', () => {
  it('shows the status error and keeps the form open instead of applying the connection', async () => {
    const props = renderInternal();

    await act(async () => {
      await mocks.formProps?.createConnectionCallback?.('ARM service principal', undefined, { ...servicePrincipalValues });
    });

    expect(screen.getByRole('alert')).toHaveTextContent('Failed to create connection: AADSTS7000215: Invalid client secret provided.');
    expect(screen.getByRole('button', { name: 'Create connection' })).toBeEnabled();
    expect(mocks.updateCache).not.toHaveBeenCalled();
    expect(props.updateConnectionInState).not.toHaveBeenCalled();
    expect(props.onConnectionCreated).not.toHaveBeenCalled();
  });

  it('still applies an errored connection that does not use service principal credentials', async () => {
    const props = renderInternal();

    await act(async () => {
      await mocks.formProps?.createConnectionCallback?.('ARM', undefined, { ...servicePrincipalValues, 'token:grantType': 'code' });
    });

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(props.onConnectionCreated).toHaveBeenCalledExactlyOnceWith(erroredConnection);
  });
});
