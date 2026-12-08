import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── Mocks for connection utilities (must be declared before dynamic import) ──
const mockaddConnection = vi.fn();
const mockGetConnectionsAndSettingsToUpdate = vi.fn();
const mockSaveConnectionReferences = vi.fn();
const mockGetConnectionsFromFile = vi.fn();
const mockGetLogicAppProjectRoot = vi.fn();
const mockGetParametersFromFile = vi.fn();
const mockSaveWorkflowParameter = vi.fn();

vi.mock('../../../../../utils/codeless/common', () => ({
  cacheWebviewPanel: vi.fn(),
  removeWebviewPanelFromCache: vi.fn(),
}));

vi.mock('../../../../../utils/codeless/connection', () => ({
  addConnection: mockaddConnection,
  getConnectionsAndSettingsToUpdate: mockGetConnectionsAndSettingsToUpdate,
  saveConnectionReferences: mockSaveConnectionReferences,
  getConnectionsFromFile: mockGetConnectionsFromFile,
  getLogicAppProjectRoot: mockGetLogicAppProjectRoot,
  getParametersFromFile: mockGetParametersFromFile,
}));

vi.mock('../../../../azureConnectors/azureConnectorDetails', () => ({
  getAzureConnectorDetailsForLocalProject: vi.fn(),
}));

vi.mock('../../../../azureConnectors/enableAzureConnectors', () => ({
  enableAzureConnectors: vi.fn(),
}));

vi.mock('../../../../../utils/codeless/startDesignTimeApi', () => ({
  startDesignTimeApi: vi.fn(),
}));

vi.mock('../../../../../utils/codeless/artifacts', () => ({
  getArtifactsInLocalProject: vi.fn(),
}));

vi.mock('../../../../../utils/appSettings/localSettings', () => ({
  getLocalSettingsJson: vi.fn().mockResolvedValue({ Values: {} }),
}));

vi.mock('../../../../../utils/bundleFeed', () => ({
  getDesignTimeBundleVersion: vi.fn().mockResolvedValue('1.0.0'),
}));

vi.mock('../../../designer/panels/designerPanel', () => {
  return {
    DesignerPanel: class {
      panelGroupKey = 'ls';
      panelName = 'test';
      context = { telemetry: { properties: {} } };
      panel = { dispose: vi.fn(), webview: { postMessage: vi.fn() } };
    },
  };
});

// ── Import the module under test (after all mocks are configured) ──────────
const mod = await import('../connectionPanel');
const OpenConnectionView = mod.default;
const { ext } = await import('../../../../../../extensionVariables');
const { startDesignTimeApi } = await import('../../../../../utils/codeless/startDesignTimeApi');
const { getDesignTimeBundleVersion } = await import('../../../../../utils/bundleFeed');
const { getLocalSettingsJson } = await import('../../../../../utils/appSettings/localSettings');
const { getArtifactsInLocalProject } = await import('../../../../../utils/codeless/artifacts');
const { getAzureConnectorDetailsForLocalProject } = await import('../../../../azureConnectors/azureConnectorDetails');

// ── Helpers ────────────────────────────────────────────────────────────────

/**
 * mockSaveConnection is used to replace the private saveConnection method
 * on test instances, so we can test _handleWebviewMsg orchestration without
 * needing deep mocks of vscode.workspace.textDocuments etc.
 */
const mockSaveConnection = vi.fn();

/** Create a minimal instance with just enough state for _handleWebviewMsg */
function createInstance(): InstanceType<typeof OpenConnectionView> {
  const instance = Object.create(OpenConnectionView.prototype) as any;
  instance.workflowFilePath = '/test/workflow.cs';
  instance.methodName = 'TestMethod';
  instance.range = { Start: { Line: 0, Character: 0 }, End: { Line: 0, Character: 10 } };
  instance.connectorName = 'test-connector';
  instance.connectorType = 'builtin';
  instance.currentConnectionId = '';
  instance.context = { telemetry: { properties: {} } };
  instance.panel = { dispose: vi.fn(), webview: { postMessage: vi.fn() } };
  instance.panelMetadata = { azureDetails: {} };
  // Override the private saveConnection so tests focus on handler orchestration
  instance.saveConnection = mockSaveConnection;
  return instance;
}

/** Helper to invoke the private handleWebviewMsg via the prototype */
function handleMsg(instance: any, message: any): Promise<void> {
  return (OpenConnectionView.prototype as any).handleWebviewMsg.call(instance, message);
}

// ── Tests ──────────────────────────────────────────────────────────────────

describe('ConnectionView – insert_connection handles local and managed connections atomically', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockaddConnection.mockResolvedValue(undefined);
    mockSaveConnection.mockResolvedValue(undefined);
  });

  describe('addConnection handler', () => {
    it('should be a no-op since messages are intercepted on the React side', async () => {
      const instance = createInstance();

      await handleMsg(instance, {
        command: 'add-connection',
        connectionAndSetting: { connectionData: {}, connectionKey: 'agent-1', pathLocation: ['agentConnections'], settings: {} },
      });

      expect(mockaddConnection).not.toHaveBeenCalled();
      expect(mockSaveConnection).not.toHaveBeenCalled();
      expect(instance.panel.dispose).not.toHaveBeenCalled();
    });
  });

  describe('insert_connection handler', () => {
    it('should write local connection data via addConnection when connectionAndSetting is present', async () => {
      const instance = createInstance();
      const connectionAndSetting = { connectionData: {}, connectionKey: 'agent-1', pathLocation: ['agentConnections'], settings: {} };

      await handleMsg(instance, {
        command: 'insert-connection',
        connection: { name: 'agent-1', id: 'agentConnections/agent-1' },
        connectionAndSetting,
      });

      expect(mockaddConnection).toHaveBeenCalledOnce();
      expect(mockSaveConnection).toHaveBeenCalled();
      expect(instance.panel.dispose).toHaveBeenCalled();
    });

    it('should write local connection data before calling saveConnection', async () => {
      const instance = createInstance();
      const callOrder: string[] = [];

      mockaddConnection.mockImplementation(async () => {
        callOrder.push('addConnection');
      });
      mockSaveConnection.mockImplementation(async () => {
        callOrder.push('saveConnection');
      });

      await handleMsg(instance, {
        command: 'insert-connection',
        connection: { name: 'sp-1', id: 'serviceProviderConnections/sp-1' },
        connectionAndSetting: { connectionData: {}, connectionKey: 'sp-1', pathLocation: ['serviceProviderConnections'], settings: {} },
      });

      expect(callOrder).toEqual(['addConnection', 'saveConnection']);
    });

    it('should handle managed API connections with connectionReferences and without connectionAndSetting', async () => {
      const instance = createInstance();
      const connectionReferences = { 'azureblob-1': { connection: { id: '/subscriptions/sub1/connections/azureblob-1' } } };

      await handleMsg(instance, {
        command: 'insert-connection',
        connection: { name: 'azureblob-1', id: '/subscriptions/sub1/connections/azureblob-1' },
        connectionReferences,
      });

      expect(mockaddConnection).not.toHaveBeenCalled();
      expect(mockSaveConnection).toHaveBeenCalledWith(
        { name: 'azureblob-1', id: '/subscriptions/sub1/connections/azureblob-1' },
        { documentUri: '/test/workflow.cs', range: instance.range },
        connectionReferences,
        undefined,
        undefined
      );
      expect(instance.panel.dispose).toHaveBeenCalled();
    });

    it('should handle selecting an existing connection (no connectionAndSetting, no connectionReferences)', async () => {
      const instance = createInstance();

      await handleMsg(instance, {
        command: 'insert-connection',
        connection: { name: 'existing-sp', id: 'serviceProviderConnections/existing-sp' },
      });

      expect(mockaddConnection).not.toHaveBeenCalled();
      expect(mockSaveConnection).toHaveBeenCalled();
      expect(instance.panel.dispose).toHaveBeenCalled();
    });

    it('should dispose the panel after all operations complete', async () => {
      const instance = createInstance();
      const callOrder: string[] = [];

      mockaddConnection.mockImplementation(async () => {
        callOrder.push('addConnection');
      });
      mockSaveConnection.mockImplementation(async () => {
        callOrder.push('saveConnection');
      });
      instance.panel.dispose = vi.fn(() => {
        callOrder.push('dispose');
      });

      await handleMsg(instance, {
        command: 'insert-connection',
        connection: { name: 'agent-1', id: 'agentConnections/agent-1' },
        connectionAndSetting: { connectionData: {}, connectionKey: 'agent-1', pathLocation: ['agentConnections'], settings: {} },
      });

      expect(callOrder).toEqual(['addConnection', 'saveConnection', 'dispose']);
    });
  });
});

describe('ConnectionPanel – design-time startup ordering', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetLogicAppProjectRoot.mockResolvedValue('/test/project');
    mockGetConnectionsFromFile.mockResolvedValue('{}');
    mockGetParametersFromFile.mockResolvedValue({});
    vi.mocked(getDesignTimeBundleVersion).mockResolvedValue('1.0.0');
    vi.mocked(getLocalSettingsJson).mockResolvedValue({ Values: {} } as any);
    vi.mocked(getArtifactsInLocalProject).mockResolvedValue({ maps: {}, schemas: [] } as any);
    vi.mocked(getAzureConnectorDetailsForLocalProject).mockResolvedValue({ accessToken: '', enabled: false } as any);
    (ext as any).context = { extensionPath: '/extension', subscriptions: [] };
    ext.designTimeInstances.clear();
  });

  it('waits for design-time startup before resolving bundle-dependent metadata', async () => {
    let resolveDesignTime!: () => void;
    vi.mocked(startDesignTimeApi).mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveDesignTime = resolve;
        })
    );

    const instance = Object.create(OpenConnectionView.prototype) as any;
    instance.workflowFilePath = '/test/workflow.cs';
    instance.panelGroupKey = 'connection';
    instance.panelName = 'connection-panel';
    instance.workflowName = 'workflow';
    instance.context = { telemetry: { properties: {} } };
    instance.schemaArtifacts = [];
    instance.mapArtifacts = {};
    instance.getExistingPanel = vi.fn().mockReturnValue(undefined);
    instance.getPanelOptions = vi.fn().mockReturnValue({});
    instance.getLoadingHtml = vi.fn().mockReturnValue('<html>loading</html>');
    instance.getWebviewContent = vi.fn().mockResolvedValue('<html>ready</html>');

    const createPromise = instance.create();
    await vi.waitFor(() => expect(startDesignTimeApi).toHaveBeenCalled());
    expect(mockGetConnectionsFromFile).toHaveBeenCalled();
    expect(getDesignTimeBundleVersion).not.toHaveBeenCalled();

    ext.designTimeInstances.set('/test/project', { port: 8000 });
    resolveDesignTime();
    await createPromise;

    expect(getDesignTimeBundleVersion).toHaveBeenCalledWith('/test/project');
  });
});

describe('ConnectionPanel – getConnectionPanelMetadata reads localSettings after azureConnectorDetails', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetLogicAppProjectRoot.mockResolvedValue('/test/project');
    mockGetConnectionsFromFile.mockResolvedValue('{}');
    mockGetParametersFromFile.mockResolvedValue({});
  });

  it('reads localSettings after getAzureConnectorDetailsForLocalProject to avoid stale data from wizard writes', async () => {
    const { getAzureConnectorDetailsForLocalProject } = await import('../../../../azureConnectors/azureConnectorDetails');
    const { getLocalSettingsJson } = await import('../../../../../utils/appSettings/localSettings');

    let azureDetailsResolved = false;

    vi.mocked(getAzureConnectorDetailsForLocalProject).mockImplementation(() => {
      return new Promise((resolve) => {
        setTimeout(() => {
          azureDetailsResolved = true;
          resolve({ accessToken: 'token', enabled: true, subscriptionId: 'sub-1', tenantId: 'tenant-1' } as any);
        }, 50);
      });
    });
    vi.mocked(getLocalSettingsJson).mockImplementation(async () => {
      expect(azureDetailsResolved).toBe(true);
      return { Values: { WORKFLOWS_TENANT_ID: 'tenant-1', WORKFLOWS_SUBSCRIPTION_ID: 'sub-1' } } as any;
    });

    const instance = Object.create(OpenConnectionView.prototype) as any;
    instance.workflowFilePath = '/test/workflow.cs';
    instance.panelName = 'test-panel';
    instance.workflowName = '';
    instance.context = { telemetry: { properties: {} } };
    instance.schemaArtifacts = [];
    instance.mapArtifacts = {};

    await instance.getConnectionPanelMetadata();

    expect(getLocalSettingsJson).toHaveBeenCalled();
  });
});

describe('ConnectionPanel – configure Azure connectors recovery', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('refreshes the existing connection webview after Azure connector setup succeeds', async () => {
    const { enableAzureConnectors } = await import('../../../../azureConnectors/enableAzureConnectors');
    const instance = createInstance() as any;
    const panelMetadata = {
      artifacts: { maps: {}, schemas: [] },
      azureDetails: { enabled: true, subscriptionId: 'sub-1' },
      connectionsData: '{}',
      localSettings: { WORKFLOWS_SUBSCRIPTION_ID: 'sub-1' },
      parametersData: {},
      workflowDetails: {},
    };
    instance.getConnectionPanelMetadata = vi.fn().mockResolvedValue(panelMetadata);
    instance.panel.webview.html = '<html>unchanged</html>';
    instance.getWebviewContent = vi.fn().mockImplementation(async () => {
      instance.connectionData = { managedApiConnections: {} };
      instance.apiHubServiceDetails = { subscriptionId: 'sub-1' };
      return '<html>unchanged</html>';
    });

    await handleMsg(instance, { command: 'configure-azure-connectors' });

    expect(enableAzureConnectors).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ fsPath: '/test/workflow.cs' }));
    expect(instance.getWebviewContent).toHaveBeenCalledWith(expect.objectContaining({ azureDetails: panelMetadata.azureDetails }));
    expect(instance.panel.webview.html).toBe('<html>unchanged</html>');
    expect(instance.panel.webview.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        command: 'initialize-frame',
        data: expect.objectContaining({
          apiHubServiceDetails: { subscriptionId: 'sub-1' },
          connectionData: { managedApiConnections: {} },
          panelMetadata,
        }),
      })
    );
  });

  it('keeps the terminal recovery state when Azure connector setup is skipped again', async () => {
    const instance = createInstance() as any;
    instance.panel.webview.html = '<html>not configured</html>';
    instance.getConnectionPanelMetadata = vi.fn().mockResolvedValue({ azureDetails: { enabled: false } });
    instance.getWebviewContent = vi.fn();

    await handleMsg(instance, { command: 'configure-azure-connectors' });

    expect(instance.getWebviewContent).not.toHaveBeenCalled();
    expect(instance.panel.webview.postMessage).not.toHaveBeenCalled();
    expect(instance.panel.webview.html).toBe('<html>not configured</html>');
  });
});
