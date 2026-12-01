import { describe, expect, it } from 'vitest';
import { convertConnectionsDataToReferences, getCodeViewRequestOptionsValidationErrors, getTriggerName } from '../workflow';

const expectedError = (name: string, type = 'Compose') =>
  `The request options timeout parameter is not supported for action '${name}' of type '${type}'. Actions of type 'HTTP' are supported.`;

const invalidAction = (type = 'Compose') => ({
  type,
  runtimeConfiguration: { requestOptions: { timeout: 'PT24H' } },
});

describe('convertConnectionsDataToReferences', () => {
  it('returns an empty record when connection data is absent', () => {
    expect(convertConnectionsDataToReferences(undefined)).toEqual({});
  });

  it('converts every supported connection category', () => {
    expect(
      convertConnectionsDataToReferences({
        managedApiConnections: {
          managed: {
            connection: { id: '/subscriptions/test/connections/managed' },
            api: { id: '/subscriptions/test/apis/managed' },
            connectionProperties: { authentication: { type: 'Raw' } },
            authentication: { type: 'ManagedServiceIdentity' },
          },
        },
        apiManagementConnections: { apim: {} },
        functionConnections: { functions: {} },
        serviceProviderConnections: {
          serviceProvider: {
            displayName: 'Service provider',
            serviceProvider: { id: '/serviceProviders/serviceProvider' },
          },
        },
        agentConnections: { agent: {} },
        agentMcpConnections: { mcp: {} },
      } as any)
    ).toEqual({
      managed: {
        connection: { id: '/subscriptions/test/connections/managed' },
        connectionName: 'managed',
        api: { id: '/subscriptions/test/apis/managed' },
        connectionProperties: { authentication: { type: 'Raw' } },
        authentication: { type: 'ManagedServiceIdentity' },
      },
      apim: {
        connection: { id: '/connectionProviders/apiManagementOperation/connections/apim' },
        connectionName: 'apim',
        api: { id: '/connectionProviders/apiManagementOperation' },
      },
      functions: {
        connection: { id: '/connectionProviders/azureFunctionOperation/connections/functions' },
        connectionName: 'functions',
        api: { id: '/connectionProviders/azureFunctionOperation' },
      },
      serviceProvider: {
        connection: { id: '/serviceProviders/serviceProvider/connections/serviceProvider' },
        connectionName: 'Service provider',
        api: { id: '/serviceProviders/serviceProvider' },
      },
      agent: {
        connection: { id: '/connectionProviders/agent/connections/agent' },
        connectionName: 'agent',
        api: { id: '/connectionProviders/agent' },
      },
      mcp: {
        connection: { id: '/connectionProviders/mcpclient/connections/mcp' },
        connectionName: 'mcp',
        api: { id: 'connectionProviders/mcpclient' },
      },
    });
  });
});

describe('getTriggerName', () => {
  it('returns the first trigger name when present', () => {
    expect(
      getTriggerName({
        definition: {
          triggers: {
            First: {},
            Second: {},
          },
        } as any,
      })
    ).toBe('First');
  });

  it('returns undefined when the workflow or triggers are absent', () => {
    expect(getTriggerName()).toBeUndefined();
    expect(getTriggerName({ definition: { triggers: {} } as any })).toBeUndefined();
  });
});

describe('getCodeViewRequestOptionsValidationErrors', () => {
  it('returns no errors for absent timeouts and malformed definitions', () => {
    expect(
      getCodeViewRequestOptionsValidationErrors({
        actions: {
          Compose: {
            type: 'Compose',
            runtimeConfiguration: { requestOptions: { chunkedTransferMode: true } },
          },
        },
      })
    ).toEqual([]);
    expect(getCodeViewRequestOptionsValidationErrors({ actions: { Invalid: 'not-an-action' } })).toEqual([]);
    expect(getCodeViewRequestOptionsValidationErrors(undefined)).toEqual([]);
  });

  it.each(['HTTP', 'Http', 'http'])('allows request timeouts on %s actions', (type) => {
    expect(
      getCodeViewRequestOptionsValidationErrors({
        actions: {
          HTTP: {
            type,
            runtimeConfiguration: { requestOptions: { timeout: 'PT1S' } },
          },
        },
      })
    ).toEqual([]);
  });

  it('reports one unsupported timeout', () => {
    expect(
      getCodeViewRequestOptionsValidationErrors({
        actions: {
          Compose: invalidAction(),
        },
      })
    ).toEqual([expectedError('Compose')]);
  });

  it('reports unsupported timeouts across nested action containers', () => {
    const errors = getCodeViewRequestOptionsValidationErrors({
      actions: {
        Scope: {
          type: 'Scope',
          actions: { NestedAction: invalidAction() },
        },
        Condition: {
          type: 'If',
          else: { actions: { ElseAction: invalidAction() } },
        },
        Switch: {
          type: 'Switch',
          cases: {
            CaseOne: { actions: { CaseAction: invalidAction() } },
          },
          default: { actions: { DefaultAction: invalidAction() } },
        },
        Agent: {
          type: 'Agent',
          tools: {
            InvalidTool: invalidAction('AgentCondition'),
            NestedTool: {
              type: 'AgentCondition',
              actions: { ToolAction: invalidAction() },
            },
          },
        },
      },
    });

    expect(errors).toHaveLength(6);
    expect(errors).toEqual(
      expect.arrayContaining([
        expectedError('NestedAction'),
        expectedError('ElseAction'),
        expectedError('CaseAction'),
        expectedError('DefaultAction'),
        expectedError('InvalidTool', 'AgentCondition'),
        expectedError('ToolAction'),
      ])
    );
  });

  it('reports unsupported timeouts in agent output-channel actions with the owning agent identity', () => {
    expect(
      getCodeViewRequestOptionsValidationErrors({
        actions: {
          AgentOne: {
            type: 'Agent',
            channels: {
              out: {
                'out-channel-1': {
                  action: invalidAction(),
                },
              },
            },
          },
          AgentTwo: {
            type: 'Agent',
            channels: {
              out: {
                'out-channel-1': {
                  action: invalidAction('AgentCondition'),
                },
              },
            },
          },
        },
      })
    ).toEqual([
      expectedError('AgentOne.channels.out.out-channel-1.action'),
      expectedError('AgentTwo.channels.out.out-channel-1.action', 'AgentCondition'),
    ]);
  });
});
