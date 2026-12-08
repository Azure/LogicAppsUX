import { MockHttpClient } from '../../../../../__test__/mock-http-client';
import { CreateConnection, parseParameterValues, type CreateConnectionProps } from '../createConnection';
import { UniversalConnectionParameter } from '../formInputs/universalConnectionParameter';
import { LegacyMultiAuthOptions } from '../formInputs/legacyMultiAuth';
import {
  InitConnectionParameterEditorService,
  type IConnectionParameterEditorService,
  type IConnectionParameterInfo,
  InitConnectionService,
  StandardConnectionService,
} from '@microsoft/logic-apps-shared';
import type { ConnectionParameter, ConnectionParameterSets, Connector } from '@microsoft/logic-apps-shared';
import React, { type ReactElement } from 'react';
import * as ReactShallowRenderer from 'react-test-renderer/shallow';
import { describe, vi, beforeEach, afterEach, beforeAll, afterAll, it, test, expect } from 'vitest';
import {
  mockConnectionParameters,
  mockConnectionParameterSets,
  mockOauthWithTenantParameters,
  mockParameterSetsWithCredentialMapping,
  mockParameterSetWithClientCertAuth,
  mockParameterSetWithOAuth,
  mockParameterSetWithSPAuth,
} from './mocks/connectionParameters';

vi.mock('@microsoft/logic-apps-shared', async (importOriginal) => ({
  ...((await importOriginal()) as object),
  isTenantServiceEnabled: () => true,
}));

describe('ui/createConnection', () => {
  let renderer: ReactShallowRenderer.ShallowRenderer;

  const httpClient = new MockHttpClient();
  InitConnectionService(
    new StandardConnectionService({
      apiVersion: '2018-07-01-preview',
      baseUrl: '/baseUrl',
      httpClient,
      apiHubServiceDetails: {
        apiVersion: '2018-07-01-preview',
        baseUrl: '/baseUrl',
        subscriptionId: '',
        resourceGroup: '',
        location: '',
        httpClient,
      },
      readConnections: vi.fn(),
    })
  );

  beforeEach(() => {
    renderer = ReactShallowRenderer.createRenderer();
  });

  afterEach(() => {
    renderer.unmount();
  });

  const baseConnector: Connector = {
    id: 'myConnectorId',
    type: 'connector',
    name: 'myConnector',
    properties: {
      iconUri: 'https://iconUri',
      displayName: 'My Connector',
      capabilities: ['generic'],
    },
  };

  const connectorWithParameters: Connector = {
    ...baseConnector,
    properties: {
      ...baseConnector.properties,
      connectionParameters: mockConnectionParameters,
    },
  };

  it('should render the create connection component', () => {
    const props: CreateConnectionProps = {
      connector: baseConnector,
      checkOAuthCallback: vi.fn(),
    };
    renderer.render(<CreateConnection {...props} />);
    const createConnectionContainer = renderer.getRenderOutput();

    expect(createConnectionContainer.type).toEqual('div');
    expect(createConnectionContainer.props.className).toEqual('msla-edit-connection-container');
    expect(React.Children.toArray(createConnectionContainer.props.children)).not.toHaveLength(0);

    const createConnection = findConnectionCreateDiv(createConnectionContainer);

    const parameterSetsDropdown = findParameterSetsDropdown(createConnection);
    const parameters = findParameterComponents(createConnection, UniversalConnectionParameter);

    expect(parameterSetsDropdown).toBeUndefined();
    expect(parameters).toHaveLength(0);
  });

  it('should render visible connectionParameters', () => {
    const props: CreateConnectionProps = {
      connector: connectorWithParameters,
      checkOAuthCallback: vi.fn(),
    };
    renderer.render(<CreateConnection {...props} />);
    const createConnectionContainer = renderer.getRenderOutput();
    const createConnection = findConnectionCreateDiv(createConnectionContainer);
    const parameterSetsDropdown = findParameterSetsDropdown(createConnection);
    const parameters = findParameterComponents(createConnection, UniversalConnectionParameter);

    expect(parameterSetsDropdown).toBeUndefined();
    expect(parameters).toHaveLength(2);

    expect(parameters[0].props.parameterKey).toEqual('parameterA');
    expect(parameters[0].props.parameter).toEqual(props.connector.properties.connectionParameters?.['parameterA']);
    expect(parameters[0].props.value).toBeUndefined();
    expect(parameters[0].props.setValue).toEqual(expect.any(Function));

    expect(parameters[1].props.parameterKey).toEqual('parameterD');
    expect(parameters[1].props.parameter).toEqual(props.connector.properties.connectionParameters?.['parameterD']);
    expect(parameters[1].props.value).toBeUndefined();
    expect(parameters[1].props.setValue).toEqual(expect.any(Function));
  });

  it('should render oauth with tenant selection', () => {
    const props: CreateConnectionProps = {
      connector: {
        ...baseConnector,
        properties: {
          ...baseConnector.properties,
          connectionParameters: mockOauthWithTenantParameters,
        },
      },
      checkOAuthCallback: vi.fn(),
    };
    renderer.render(<CreateConnection {...props} />);
    const createConnectionContainer = renderer.getRenderOutput();
    const createConnection = findConnectionCreateDiv(createConnectionContainer);

    const parameterSetsDropdown = findParameterSetsDropdown(createConnection);
    expect(parameterSetsDropdown).toBeUndefined();

    const legacyMultiAuth = findLegacyMultiAuth(createConnection);
    expect(legacyMultiAuth).toBeDefined();

    const tenantPicker = findTenantPicker(createConnection);
    expect(tenantPicker).toBeDefined();
  });

  it('should render connectionParameterSet dropdown and parameters', () => {
    const props: CreateConnectionProps = {
      connector: baseConnector,
      connectionParameterSets: mockConnectionParameterSets,
      checkOAuthCallback: vi.fn(),
    };
    renderer.render(<CreateConnection {...props} />);
    const createConnectionContainer = renderer.getRenderOutput();
    const createConnection = findConnectionCreateDiv(createConnectionContainer);

    const parameterSetsDropdown = findParameterSetsDropdown(createConnection);
    expect(parameterSetsDropdown).toBeDefined();

    const parameters = findParameterComponents(createConnection, UniversalConnectionParameter);
    expect(parameters).toHaveLength(2);

    expect(parameters[0].props.parameterKey).toEqual('parameterA');
    expect(parameters[0].props.parameter).toEqual(props.connectionParameterSets?.values[0].parameters['parameterA']);
    expect(parameters[0].props.value).toBeUndefined();
    expect(parameters[0].props.setValue).toEqual(expect.any(Function));

    expect(parameters[1].props.parameterKey).toEqual('parameterD');
    expect(parameters[1].props.parameter).toEqual(props.connectionParameterSets?.values[0].parameters['parameterD']);
    expect(parameters[1].props.value).toBeUndefined();
    expect(parameters[1].props.setValue).toEqual(expect.any(Function));
  });

  describe('custom parameter editor', () => {
    const CustomConnectionParameter = () => <div>Custom Connection Parameter</div>;

    const connectionParameterEditorService = {
      getConnectionParameterEditor: vi.fn(({ parameterKey }: IConnectionParameterInfo) => {
        if (parameterKey === 'parameterA') {
          return {
            EditorComponent: CustomConnectionParameter,
          };
        }
        return undefined;
      }),
    };

    beforeEach(() => {
      connectionParameterEditorService.getConnectionParameterEditor.mockClear();
      InitConnectionParameterEditorService(connectionParameterEditorService);
    });

    afterEach(() => {
      InitConnectionParameterEditorService(undefined);
    });

    it('should support custom parameter editor for connectionParameters', () => {
      const props: CreateConnectionProps = {
        connector: connectorWithParameters,
        checkOAuthCallback: vi.fn(),
      };
      renderer.render(<CreateConnection {...props} />);
      const createConnectionContainer = renderer.getRenderOutput();
      const createConnection = findConnectionCreateDiv(createConnectionContainer);
      const parameters = findParameterComponents(createConnection, UniversalConnectionParameter, CustomConnectionParameter);

      expect(connectionParameterEditorService.getConnectionParameterEditor).toHaveBeenCalledTimes(2);
      expect(connectionParameterEditorService.getConnectionParameterEditor).toHaveBeenNthCalledWith(1, {
        connectorId: 'myConnectorId',
        parameterKey: 'parameterA',
      });
      expect(connectionParameterEditorService.getConnectionParameterEditor).toHaveBeenNthCalledWith(2, {
        connectorId: 'myConnectorId',
        parameterKey: 'parameterD',
      });

      expect(parameters).toHaveLength(2);
      expect(parameters[0].type).toEqual(CustomConnectionParameter);
      expect(parameters[0].props.parameterKey).toEqual('parameterA');
      expect(parameters[0].props.parameter).toEqual(props.connector.properties.connectionParameters?.['parameterA']);
      expect(parameters[0].props.value).toBeUndefined();
      expect(parameters[0].props.setValue).toEqual(expect.any(Function));

      expect(parameters[1].type).toEqual(UniversalConnectionParameter);
      expect(parameters[1].props.parameterKey).toEqual('parameterD');
      expect(parameters[1].props.parameter).toEqual(props.connector.properties.connectionParameters?.['parameterD']);
      expect(parameters[1].props.value).toBeUndefined();
      expect(parameters[1].props.setValue).toEqual(expect.any(Function));
    });

    it('should support custom parameter editor for connectionParameters in connectionParameterSet', () => {
      const CustomConnectionParameter = () => <div>Custom Connection Parameter</div>;

      const connectionParameterEditorService: IConnectionParameterEditorService = {
        getConnectionParameterEditor: vi.fn(({ parameterKey }) => {
          if (parameterKey === 'parameterA') {
            return {
              EditorComponent: CustomConnectionParameter,
            };
          }
          return undefined;
        }),
      };
      InitConnectionParameterEditorService(connectionParameterEditorService);

      const props: CreateConnectionProps = {
        connector: baseConnector,
        connectionParameterSets: mockConnectionParameterSets,
        checkOAuthCallback: vi.fn(),
      };
      renderer.render(<CreateConnection {...props} />);
      const createConnectionContainer = renderer.getRenderOutput();
      const createConnection = findConnectionCreateDiv(createConnectionContainer);

      const parameterSetsDropdown = findParameterSetsDropdown(createConnection);
      expect(parameterSetsDropdown).toBeDefined();

      const parameters = findParameterComponents(createConnection, UniversalConnectionParameter, CustomConnectionParameter);

      expect(parameters).toHaveLength(2);

      expect(parameters[0].type).toEqual(CustomConnectionParameter);
      expect(parameters[0].props.parameterKey).toEqual('parameterA');
      expect(parameters[0].props.parameter).toEqual(props.connectionParameterSets?.values[0].parameters['parameterA']);
      expect(parameters[0].props.value).toBeUndefined();
      expect(parameters[0].props.setValue).toEqual(expect.any(Function));

      expect(parameters[1].type).toEqual(UniversalConnectionParameter);
      expect(parameters[1].props.parameterKey).toEqual('parameterD');
      expect(parameters[1].props.parameter).toEqual(props.connectionParameterSets?.values[0].parameters['parameterD']);
      expect(parameters[1].props.value).toBeUndefined();
      expect(parameters[1].props.setValue).toEqual(expect.any(Function));
    });
  });

  describe('custom credential mapping editor', () => {
    const CustomCredentialMappingEditor = () => <div>Custom CRedential Mapping Editor</div>;

    let connectionParameterEditorService: IConnectionParameterEditorService;
    beforeEach(() => {
      connectionParameterEditorService = {
        getConnectionParameterEditor: vi.fn(),
        getCredentialMappingEditorOptions: vi.fn(({ connectorId }) => {
          if (connectorId !== 'myConnectorId') {
            return undefined;
          }

          return {
            EditorComponent: CustomCredentialMappingEditor,
          };
        }),
      };
      // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
      vi.mocked(connectionParameterEditorService.getCredentialMappingEditorOptions!).mockClear();
      InitConnectionParameterEditorService(connectionParameterEditorService);
    });

    afterEach(() => {
      InitConnectionParameterEditorService(undefined);
    });

    it('should not render CustomCredentialMappingEditor when connector has no mapping metadata', () => {
      const props: CreateConnectionProps = {
        connector: baseConnector,
        connectionParameterSets: mockConnectionParameterSets,
        checkOAuthCallback: vi.fn(),
      };
      renderer.render(<CreateConnection {...props} />);
      const createConnectionContainer = renderer.getRenderOutput();
      const createConnection = findConnectionCreateDiv(createConnectionContainer);

      expect(connectionParameterEditorService.getCredentialMappingEditorOptions).not.toHaveBeenCalled();

      const parameters = findParameterComponents(createConnection, UniversalConnectionParameter);
      expect(parameters).toHaveLength(2);

      const mappingEditors = findParameterComponents(createConnection, CustomCredentialMappingEditor);
      expect(mappingEditors).toHaveLength(0);
    });

    it('should render CustomCredentialMappingEditor when connector has mapping metadata', () => {
      const connectionParameterSets = mockParameterSetsWithCredentialMapping;
      const props: CreateConnectionProps = {
        connector: baseConnector,
        connectionParameterSets,
        checkOAuthCallback: vi.fn(),
      };
      renderer.render(<CreateConnection {...props} />);
      const createConnectionContainer = renderer.getRenderOutput();
      const createConnection = findConnectionCreateDiv(createConnectionContainer);

      expect(connectionParameterEditorService.getCredentialMappingEditorOptions).toHaveBeenCalledTimes(1);
      expect(connectionParameterEditorService.getCredentialMappingEditorOptions).toHaveBeenLastCalledWith({
        connectorId: 'myConnectorId',
        mappingName: 'myCredentialMapping',
        parameters: {
          parameterA: connectionParameterSets.values[0].parameters['parameterA'],
          parameterB: connectionParameterSets.values[0].parameters['parameterB'],
        },
      });

      const parameters = findParameterComponents(createConnection, UniversalConnectionParameter);
      expect(parameters).toHaveLength(1);
      expect(parameters[0].type).toEqual(UniversalConnectionParameter);
      expect(parameters[0].props.parameterKey).toEqual('parameterD');

      const mappingEditors = findParameterComponents(createConnection, CustomCredentialMappingEditor);
      expect(mappingEditors).toHaveLength(1);
      expect(mappingEditors[0].type).toEqual(CustomCredentialMappingEditor);
      expect(mappingEditors[0].props).toEqual({
        connectorId: 'myConnectorId',
        mappingName: 'myCredentialMapping',
        parameters: {
          parameterA: connectionParameterSets.values[0].parameters['parameterA'],
          parameterB: connectionParameterSets.values[0].parameters['parameterB'],
        },
        setParameterValues: expect.any(Function),
        renderParameter: expect.any(Function),
        isLoading: false,
      });
    });

    it('should render CustomCredentialMappingEditor in loading state', () => {
      const props: CreateConnectionProps = {
        isLoading: true,
        connector: baseConnector,
        connectionParameterSets: mockParameterSetsWithCredentialMapping,
        checkOAuthCallback: vi.fn(),
      };
      renderer.render(<CreateConnection {...props} />);
      const createConnectionContainer = renderer.getRenderOutput();
      const createConnection = findConnectionCreateDiv(createConnectionContainer);
      const mappingEditors = findParameterComponents(createConnection, CustomCredentialMappingEditor);
      expect(mappingEditors).toHaveLength(1);
      expect(mappingEditors[0].type).toEqual(CustomCredentialMappingEditor);
      expect(mappingEditors[0].props.isLoading).toEqual(true);
    });

    it.each([
      [
        'service method returns undefined',
        () => {
          // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
          vi.mocked(connectionParameterEditorService.getCredentialMappingEditorOptions!).mockReturnValue(undefined);
        },
      ],
      [
        'service method is not implemented',
        () => {
          delete connectionParameterEditorService.getCredentialMappingEditorOptions;
        },
      ],
      [
        'service is not implemented',
        () => {
          InitConnectionParameterEditorService(undefined);
        },
      ],
    ])(`should not render CustomCredentialMappingEditor when %s`, (_, setup) => {
      setup();

      const props: CreateConnectionProps = {
        connector: baseConnector,
        connectionParameterSets: mockParameterSetsWithCredentialMapping,
        checkOAuthCallback: vi.fn(),
      };
      renderer.render(<CreateConnection {...props} />);
      const createConnectionContainer = renderer.getRenderOutput();
      const createConnection = findConnectionCreateDiv(createConnectionContainer);

      const parameters = findParameterComponents(createConnection, UniversalConnectionParameter);
      expect(parameters).toHaveLength(3);
      expect(parameters[0].type).toEqual(UniversalConnectionParameter);
      expect(parameters[0].props.parameterKey).toEqual('parameterA');
      expect(parameters[1].type).toEqual(UniversalConnectionParameter);
      expect(parameters[1].props.parameterKey).toEqual('parameterB');
      expect(parameters[2].type).toEqual(UniversalConnectionParameter);
      expect(parameters[2].props.parameterKey).toEqual('parameterD');

      const mappingEditors = findParameterComponents(createConnection, CustomCredentialMappingEditor);
      expect(mappingEditors).toHaveLength(0);
    });

    test('parseParameterValues', () => {
      const parameterValues: Record<string, any> = {
        a: 'foobar',
        b: 42,
        c: null,
        d: undefined,
        e: { foo: 'bar' },
        f: ['id', 66],
      };
      const capabilityEnabledParameters: Record<string, ConnectionParameter> = {
        a: { type: 'connection' },
        z: { type: 'other' },
      };

      const { visibleParameterValues, additionalParameterValues } = parseParameterValues(parameterValues, capabilityEnabledParameters);
      expect(visibleParameterValues).toStrictEqual({ a: 'foobar' });
      expect(additionalParameterValues).toStrictEqual({
        b: 42,
        c: null,
        d: undefined,
        e: { foo: 'bar' },
        f: ['id', 66],
      });

      const emptyParameters = parseParameterValues({}, capabilityEnabledParameters);
      expect(emptyParameters.visibleParameterValues).toStrictEqual({});
      expect(emptyParameters.additionalParameterValues).toBeUndefined();
    });
  });

  describe('legacy service principal validation', () => {
    const armLikeConnector: Connector = {
      ...baseConnector,
      properties: {
        ...baseConnector.properties,
        connectionParameters: mockOauthWithTenantParameters,
      },
    };

    const renderServicePrincipalForm = () => {
      renderer.render(<CreateConnection connector={armLikeConnector} checkOAuthCallback={vi.fn()} createConnectionCallback={vi.fn()} />);
      const legacyMultiAuth = findLegacyMultiAuth(findConnectionCreateDiv(renderer.getRenderOutput())) as ReactElement;
      legacyMultiAuth.props.onChange(undefined, { key: LegacyMultiAuthOptions.servicePrincipal });
    };

    const getParameter = (key: string) =>
      findParameterComponents(findConnectionCreateDiv(renderer.getRenderOutput()), UniversalConnectionParameter).find(
        (parameter) => parameter.props.parameterKey === key
      ) as ReactElement;

    const isCreateDisabled = () => findCreateButton(renderer.getRenderOutput()).props.disabled;

    it('marks client ID, client secret and tenant as required even though the connector marks them optional', () => {
      renderServicePrincipalForm();
      for (const key of ['token:clientId', 'token:clientSecret', 'token:TenantId']) {
        expect(getParameter(key).props.parameter.uiDefinition.constraints.required).toBe('true');
      }
    });

    it('keeps Create disabled until client ID, client secret and tenant are filled in', () => {
      renderServicePrincipalForm();
      expect(isCreateDisabled()).toBe(true);

      getParameter('token:clientId').props.setValue('client-id');
      getParameter('token:TenantId').props.setValue('tenant-id');
      expect(isCreateDisabled()).toBe(true);

      getParameter('token:clientSecret').props.setValue('client-secret');
      expect(isCreateDisabled()).toBe(false);
    });
  });

  describe('create connection callback arguments', () => {
    it('should match expected arguments for OAuth auth', () => {
      const props: CreateConnectionProps = {
        connector: baseConnector,
        connectionParameterSets: mockParameterSetWithOAuth,
        checkOAuthCallback: vi.fn(),
        createConnectionCallback: vi.fn(),
      };

      renderer.render(<CreateConnection {...props} />);
      const createConnectionContainer = renderer.getRenderOutput();
      const createConnection = findConnectionCreateDiv(createConnectionContainer);
      expect(createConnectionContainer).toBeDefined();

      // Connector description and submit button text helps validate correct values for isUsingOAuth
      expect(findConnectorConnectionDescription(createConnectionContainer)).toBeUndefined();
      // Single-value parameter set should NOT show multi-auth dropdown (auto-selected)
      expect(findMultiAuthInput(createConnection)).toBeUndefined();
      // Not having LegacyMultiAuth input fields helps validate the value of showLegacyMultiAuth
      expect(findLegacyMultiAuth(createConnection)).toBeUndefined();
    });

    it('should match expected arguments for ServicePrincipal auth', () => {
      const props: CreateConnectionProps = {
        connector: baseConnector,
        connectionParameterSets: mockParameterSetWithSPAuth,
        checkOAuthCallback: vi.fn(),
        createConnectionCallback: vi.fn(),
      };

      renderer.render(<CreateConnection {...props} />);
      const createConnectionContainer = renderer.getRenderOutput();
      const createConnection = findConnectionCreateDiv(createConnectionContainer);
      expect(createConnectionContainer).toBeDefined();

      // Connector description and submit button text helps validate correct values for isUsingOAuth
      expect(findConnectorConnectionDescription(createConnectionContainer)).toBeUndefined();
      // Single-value parameter set should NOT show multi-auth dropdown (auto-selected)
      expect(findMultiAuthInput(createConnection)).toBeUndefined();
      // Not having LegacyMultiAuth input fields helps validate the value of showLegacyMultiAuth
      expect(findLegacyMultiAuth(createConnection)).toBeUndefined();
    });

    it('should match expected arguments for Client Cert auth', () => {
      const props: CreateConnectionProps = {
        connector: baseConnector,
        connectionParameterSets: mockParameterSetWithClientCertAuth,
        checkOAuthCallback: vi.fn(),
        createConnectionCallback: vi.fn(),
      };

      renderer.render(<CreateConnection {...props} />);
      const createConnectionContainer = renderer.getRenderOutput();
      const createConnection = findConnectionCreateDiv(createConnectionContainer);
      expect(createConnectionContainer).toBeDefined();

      // Connector description and submit button text helps validate correct values for isUsingOAuth
      expect(findConnectorConnectionDescription(createConnectionContainer)).toBeUndefined();
      // Single-value parameter set should NOT show multi-auth dropdown (auto-selected)
      expect(findMultiAuthInput(createConnection)).toBeUndefined();
      // Not having LegacyMultiAuth input fields helps validate the value of showLegacyMultiAuth
      expect(findLegacyMultiAuth(createConnection)).toBeUndefined();
    });
  });

  describe('multi-auth managed identity picker', () => {
    const oauthOnlyParameterSets: ConnectionParameterSets = {
      uiDefinition: { displayName: 'Authentication type', description: 'Authentication type' },
      values: [
        {
          name: 'certOauth',
          uiDefinition: { displayName: 'OAuth', description: 'OAuth' },
          parameters: {
            token: {
              type: 'oauthSetting',
              uiDefinition: { displayName: 'Token', description: 'Token', tooltip: 'Token', constraints: { required: 'true' } },
            },
          },
        },
      ],
    } as any;

    const managedIdentityParameterSets: ConnectionParameterSets = {
      uiDefinition: { displayName: 'Authentication type', description: 'Authentication type' },
      values: [
        {
          name: 'oauthMI',
          uiDefinition: { displayName: 'Managed identity', description: 'Managed identity' },
          parameters: {
            'token:managedIdentity': {
              type: 'managedIdentity',
              uiDefinition: {
                displayName: 'Managed identity',
                description: 'Managed identity',
                tooltip: 'Managed identity',
                constraints: { required: 'true' },
              },
            },
          },
        },
      ],
    } as any;

    it('should not render the managed identity picker for an OAuth-only parameter set', () => {
      const props: CreateConnectionProps = {
        connector: baseConnector,
        connectionParameterSets: oauthOnlyParameterSets,
        enableManagedIdentityPicker: true,
        checkOAuthCallback: vi.fn(),
      };

      renderer.render(<CreateConnection {...props} />);
      const createConnection = findConnectionCreateDiv(renderer.getRenderOutput());

      expect(findMultiAuthManagedIdentityPicker(createConnection)).toBeUndefined();
    });

    it('should render the managed identity picker when the selected parameter set declares a managed identity parameter', () => {
      const props: CreateConnectionProps = {
        connector: baseConnector,
        connectionParameterSets: managedIdentityParameterSets,
        enableManagedIdentityPicker: true,
        checkOAuthCallback: vi.fn(),
      };

      renderer.render(<CreateConnection {...props} />);
      const createConnection = findConnectionCreateDiv(renderer.getRenderOutput());

      expect(findMultiAuthManagedIdentityPicker(createConnection)).toBeDefined();
    });

    it('should not render the managed identity picker when the caller has not opted in', () => {
      const props: CreateConnectionProps = {
        connector: baseConnector,
        connectionParameterSets: managedIdentityParameterSets,
        checkOAuthCallback: vi.fn(),
      };

      renderer.render(<CreateConnection {...props} />);
      const createConnection = findConnectionCreateDiv(renderer.getRenderOutput());

      expect(findMultiAuthManagedIdentityPicker(createConnection)).toBeUndefined();
    });
  });

  function findCreateButton(createConnection: ReactElement) {
    const actionsContainer = React.Children.toArray(createConnection.props.children).find(
      (child) => (child as ReactElement)?.props?.className === 'msla-edit-connection-actions-container'
    ) as ReactElement;
    return React.Children.toArray(actionsContainer.props.children).find(
      (child) => (child as ReactElement)?.props?.['data-automation-id'] === 'create-connection-button'
    ) as ReactElement;
  }

  function findConnectionCreateDiv(createConnection: ReactElement) {
    return React.Children.toArray(createConnection.props.children).find(
      (child) => (child as ReactElement)?.props.className === 'msla-create-connection-container'
    ) as ReactElement;
  }

  function findConnectionsParamContainer(createConnection: ReactElement) {
    return React.Children.toArray(createConnection.props.children).find(
      (child) => (child as ReactElement)?.props.className === 'connection-params-container'
    ) as ReactElement;
  }

  function findParameterComponents<T>(createConnection: ReactElement, ...components: T[]) {
    const connectionsParamContainer = findConnectionsParamContainer(createConnection);
    return React.Children.toArray(connectionsParamContainer.props.children).filter((child) =>
      components.some((c) => c === (child as ReactElement)?.type)
    ) as ReactElement[];
  }

  function findParameterSetsDropdown(createConnection: ReactElement) {
    const connectionsParamContainer = findConnectionsParamContainer(createConnection);
    for (const paramRow of React.Children.toArray(connectionsParamContainer.props.children)) {
      const testId = (paramRow as ReactElement)?.props?.['data-testId']?.toString();
      if (testId === 'connection-multi-auth-input') {
        return paramRow;
      }
    }
    return undefined;
  }

  function findLegacyMultiAuth(createConnection: ReactElement) {
    return findInput(createConnection, 'legacy-multi-auth');
  }

  function findTenantPicker(createConnection: ReactElement) {
    const connectionsParamContainer = findConnectionsParamContainer(createConnection);
    for (const paramRow of React.Children.toArray(connectionsParamContainer.props.children)) {
      const testId = (paramRow as ReactElement)?.props?.['data-testId']?.toString();
      if (testId === 'connection-param-oauth-tenants') {
        return paramRow;
      }
    }
    return undefined;
  }

  function findConnectorConnectionDescription(createConnection: ReactElement) {
    return React.Children.toArray(createConnection.props.children).find(
      (child) => (child as ReactElement)?.props['data-automation-id'] === 'connector-connection-description'
    );
  }

  function findMultiAuthInput(createConnection: ReactElement) {
    return findInput(createConnection, 'connection-multi-auth-input');
  }

  function findMultiAuthManagedIdentityPicker(createConnection: ReactElement) {
    const connectionsParamContainer = findConnectionsParamContainer(createConnection);
    return React.Children.toArray(connectionsParamContainer.props.children).find((paramRow) =>
      React.Children.toArray((paramRow as ReactElement)?.props?.children ?? []).some(
        (child) => (child as ReactElement)?.props?.id === 'multi-auth-managed-identity-select'
      )
    ) as ReactElement | undefined;
  }

  function findInput(createConnection: ReactElement, inputDataTestId: string) {
    const connectionsParamContainer = findConnectionsParamContainer(createConnection);
    for (const paramRow of React.Children.toArray(connectionsParamContainer.props.children)) {
      const testId = (paramRow as ReactElement)?.props?.['data-testId']?.toString();
      if (testId === inputDataTestId) {
        return paramRow;
      }
    }
    return undefined;
  }
});
