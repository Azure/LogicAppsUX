import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as vscode from 'vscode';
import { ext } from '../../../../../../extensionVariables';
import { ExtensionCommand } from '@microsoft/vscode-extension-logic-apps';
import { UserCancelledError } from '@microsoft/vscode-azext-utils';
import path from 'path';

const mocks = vi.hoisted(() => {
  class MockUri {
    public fsPath: string;
    public constructor(fsPath: string) {
      this.fsPath = fsPath;
    }
    public static file(fsPath: string): MockUri {
      return new MockUri(fsPath);
    }
    public toString(): string {
      return this.fsPath;
    }
  }

  return {
    MockUri,
    cacheWebviewPanel: vi.fn(),
    createWebviewPanel: vi.fn(),
    delay: vi.fn().mockResolvedValue(undefined),
    getAuthorizationToken: vi.fn().mockResolvedValue('local-token'),
    getAzureConnectorDetailsForLocalProject: vi.fn().mockResolvedValue({
      enabled: true,
      accessToken: 'azure-token',
      tenantId: 'tenant-id',
      subscriptionId: 'subscription-id',
      resourceGroupName: 'resource-group',
    }),
    getCodefulWorkflowMetadata: vi.fn().mockResolvedValue({ workflowName: 'workflow-a', triggerName: 'lspManual' }),
    getConnectionsJson: vi.fn().mockResolvedValue('{}'),
    getLocalSettingsJson: vi.fn().mockResolvedValue({ Values: {} }),
    getLogicAppProjectRoot: vi.fn().mockResolvedValue('D:\\project'),
    getStandardAppData: vi.fn((workflowName: string, workflowContent: any) => ({
      name: workflowName,
      kind: workflowContent?.kind ?? 'Stateful',
      operationOptions: workflowContent?.operationOptions,
      statelessRunMode: workflowContent?.statelessRunMode,
    })),
    getWebViewHTML: vi.fn().mockResolvedValue('<html></html>'),
    isRuntimeUp: vi.fn().mockResolvedValue(true),
    launchProjectDebugger: vi.fn(),
    openMonitoringView: vi.fn(),
    readFileSync: vi.fn(),
    removeWebviewPanelFromCache: vi.fn(),
    sendRequest: vi.fn(),
    sendRequestWithTimeout: vi.fn(),
    shouldUpdateOverviewCallbackInfo: vi.fn(),
    tryGetWebviewPanel: vi.fn(),
    extractHttpTriggerName: vi.fn().mockReturnValue(undefined),
    hasHttpRequestTrigger: vi.fn((content: string) => content.includes('CreateHttpTrigger')),
  };
});

vi.mock('vscode', () => ({
  Uri: mocks.MockUri,
  ViewColumn: { Active: -1 },
  window: { createWebviewPanel: mocks.createWebviewPanel },
  workspace: { name: 'test-workspace' },
}));

vi.mock('fs', () => ({
  readFileSync: mocks.readFileSync,
}));

vi.mock('@microsoft/logic-apps-shared', () => ({
  getRequestTriggerName: vi.fn(),
  getTriggerName: vi.fn().mockReturnValue('manual'),
  HTTP_METHODS: { GET: 'GET', POST: 'POST' },
  isNullOrUndefined: (value: unknown) => value === null || value === undefined,
}));

vi.mock('@microsoft/vscode-azext-azureutils', () => ({
  sendRequestWithTimeout: mocks.sendRequestWithTimeout,
}));

vi.mock('../../../../../../localize', () => ({
  localize: (_key: string, defaultMsg: string, ...args: string[]) =>
    defaultMsg.replace(/{(\d+)}/g, (_match, index) => args[Number(index)] ?? ''),
}));

vi.mock('../../../../../../extensionVariables', () => ({
  ext: {
    context: { extensionPath: 'D:\\extension', subscriptions: [] },
    extensionVersion: '1.0.0',
    outputChannel: { appendLog: vi.fn() },
    webViewKey: { overview: 'overview' },
    workflowRuntimePort: 7071,
  },
}));

vi.mock('../../../../../utils/appSettings/localSettings', () => ({
  getLocalSettingsJson: mocks.getLocalSettingsJson,
}));

vi.mock('../../../../../utils/codeless/common', () => ({
  cacheWebviewPanel: mocks.cacheWebviewPanel,
  getStandardAppData: mocks.getStandardAppData,
  removeWebviewPanelFromCache: mocks.removeWebviewPanelFromCache,
  tryGetWebviewPanel: mocks.tryGetWebviewPanel,
}));

vi.mock('../../../../azureConnectors/azureConnectorDetails', () => ({
  getAzureConnectorDetailsForLocalProject: mocks.getAzureConnectorDetailsForLocalProject,
}));

vi.mock('../../../../../utils/codeless/connection', () => ({
  getConnectionsJson: mocks.getConnectionsJson,
  getLogicAppProjectRoot: mocks.getLogicAppProjectRoot,
}));

vi.mock('../../../../../utils/codeless/getAuthorizationToken', () => ({
  getAuthorizationToken: mocks.getAuthorizationToken,
}));

vi.mock('../../../../../utils/codeless/getWebViewHTML', () => ({
  getWebViewHTML: mocks.getWebViewHTML,
}));

vi.mock('../../../../../utils/requestUtils', () => ({
  sendRequest: mocks.sendRequest,
}));

vi.mock('../../../../../utils/vsCodeConfig/launch', () => ({
  launchProjectDebugger: mocks.launchProjectDebugger,
}));

vi.mock('../../../../../utils/startRuntimeApi', () => ({
  isRuntimeUp: mocks.isRuntimeUp,
}));

vi.mock('../../../../../utils/delay', () => ({
  delay: mocks.delay,
}));

vi.mock('../../../../../utils/codeful', () => ({
  extractTriggerNameFromCodeful: vi.fn(),
  extractHttpTriggerName: mocks.extractHttpTriggerName,
  hasHttpRequestTrigger: mocks.hasHttpRequestTrigger,
}));

vi.mock('../../../../../languageServer/languageClient', () => ({
  getCodefulWorkflowMetadata: mocks.getCodefulWorkflowMetadata,
}));

vi.mock('../../../monitoringView/openMonitoringView', () => ({
  openMonitoringView: mocks.openMonitoringView,
}));

vi.mock('../../../overviewCallbackInfo', () => ({
  shouldUpdateOverviewCallbackInfo: mocks.shouldUpdateOverviewCallbackInfo,
}));

import LocalCodefulOverviewPanel from '../localCodefulOverviewPanel';

const context = { telemetry: { properties: {}, measurements: {} } } as any;
const codefulFilePath = path.join('D:\\project', 'Workflows.cs');

interface MockPanel {
  active: boolean;
  iconPath?: unknown;
  onDidDispose: ReturnType<typeof vi.fn>;
  reveal: ReturnType<typeof vi.fn>;
  webview: {
    html: string;
    onDidReceiveMessage: ReturnType<typeof vi.fn>;
    postMessage: ReturnType<typeof vi.fn>;
  };
}

function createMockPanel(): MockPanel {
  return {
    active: true,
    reveal: vi.fn(),
    webview: {
      html: '',
      onDidReceiveMessage: vi.fn(),
      postMessage: vi.fn().mockResolvedValue(true),
    },
    onDidDispose: vi.fn(),
  };
}

describe('LocalCodefulOverviewPanel', () => {
  let panel: MockPanel;

  beforeEach(() => {
    vi.clearAllMocks();
    panel = createMockPanel();
    mocks.createWebviewPanel.mockReturnValue(panel);
    mocks.tryGetWebviewPanel.mockReturnValue(undefined);
    mocks.isRuntimeUp.mockResolvedValue(true);
    mocks.launchProjectDebugger.mockResolvedValue(undefined);
    mocks.sendRequestWithTimeout.mockImplementation(async (requestContext: any, request: { url: string; method: string }) => ({
      bodyAsText: await mocks.sendRequest(requestContext, request),
    }));
    mocks.getCodefulWorkflowMetadata.mockResolvedValue({ workflowName: 'workflow-a', triggerName: 'lspManual' });
    mocks.getLogicAppProjectRoot.mockResolvedValue('D:\\project');
    mocks.getLocalSettingsJson.mockResolvedValue({ Values: {} });
    mocks.getConnectionsJson.mockResolvedValue('{}');
    mocks.getAzureConnectorDetailsForLocalProject.mockResolvedValue({
      enabled: true,
      accessToken: 'azure-token',
      tenantId: 'tenant-id',
      subscriptionId: 'subscription-id',
      resourceGroupName: 'resource-group',
    });
    mocks.getAuthorizationToken.mockResolvedValue('local-token');
    mocks.getStandardAppData.mockImplementation((workflowName: string, workflowContent: any) => ({
      name: workflowName,
      kind: workflowContent?.kind ?? 'Stateful',
      operationOptions: workflowContent?.operationOptions,
      statelessRunMode: workflowContent?.statelessRunMode,
    }));
    mocks.extractHttpTriggerName.mockReturnValue(undefined);
    mocks.hasHttpRequestTrigger.mockImplementation((content: string) => content.includes('CreateHttpTrigger'));
    (ext as any).workflowRuntimePort = 7071;
  });

  it('initializes a codeful overview with runtime workflows and LSP fallback trigger metadata', async () => {
    const codefulContent = `
      var workflowName = GetWorkflowName();
      WorkflowBuilderFactory.CreateStatefulWorkflow(workflowName, builder => {});
      var trigger = WorkflowTriggers.BuiltIn.CreateHttpTrigger();
    `;
    mocks.readFileSync.mockReturnValue(codefulContent);
    mocks.sendRequest.mockImplementation(async (_context: any, request: { url: string; method: string }) => {
      if (request.url.endsWith('/workflows?api-version=2019-10-01-edge-preview')) {
        return JSON.stringify({
          value: [
            { name: 'workflow-a', kind: 'Stateful' },
            { name: 'workflow-b', kind: 'Stateful' },
          ],
        });
      }
      if (request.url.includes('/triggers?api-version=2019-10-01-edge-preview')) {
        return JSON.stringify({ value: [] });
      }
      if (request.url.includes('/listCallbackUrl?api-version=2019-10-01-edge-preview')) {
        return JSON.stringify({ value: `callback:${request.url}`, method: 'POST' });
      }
      throw new Error(`Unexpected request ${request.url}`);
    });

    const codefulPanel = new LocalCodefulOverviewPanel(context, vscode.Uri.file(codefulFilePath) as any);
    await codefulPanel.create();

    const messageHandler = panel.webview.onDidReceiveMessage.mock.calls[0][0];
    await messageHandler({ command: ExtensionCommand.initialize });

    const initCall = panel.webview.postMessage.mock.calls.find(([msg]: any) => msg.command === ExtensionCommand.initialize_frame);
    const initializePayload = initCall?.[0].data;

    expect(initializePayload.project).toBe('overview');
    expect(initializePayload.isCodeful).toBe(true);
    expect(initializePayload.workflowPropertiesList).toHaveLength(2);
    expect(initializePayload.workflowPropertiesList.map((w: any) => w.name)).toEqual(['workflow-a', 'workflow-b']);
    expect(initializePayload.workflowPropertiesList[0].triggerName).toBe('lspManual');
    expect(mocks.getCodefulWorkflowMetadata).toHaveBeenCalledWith(codefulFilePath, 'workflow-a');
    expect(mocks.getCodefulWorkflowMetadata).toHaveBeenCalledWith(codefulFilePath, 'workflow-b');
    expect(initializePayload.workflowPropertiesList[0].callbackInfo.value).toContain(
      '/workflows/workflow-a/triggers/lspManual/listCallbackUrl'
    );
  });

  it('preserves stateless kind from runtime workflow metadata', async () => {
    mocks.readFileSync.mockReturnValue(`
      var trigger = WorkflowTriggers.BuiltIn.CreateHttpTrigger();
      var workflow = trigger.Then(response);
      return new[] { WorkflowFactory.CreateStatelessWorkflow(GetWorkflowName(), workflow) };
    `);
    mocks.sendRequest.mockImplementation(async (_context: any, request: { url: string }) => {
      if (request.url.endsWith('/workflows?api-version=2019-10-01-edge-preview')) {
        return JSON.stringify({
          value: [
            {
              name: 'stateless-workflow',
              kind: 'Stateless',
              triggers: { manual: { type: 'Request', kind: 'Http' } },
            },
          ],
        });
      }
      if (request.url.includes('/listCallbackUrl?api-version=2019-10-01-edge-preview')) {
        return JSON.stringify({ value: `callback:${request.url}`, method: 'POST' });
      }
      throw new Error(`Unexpected request ${request.url}`);
    });

    const codefulPanel = new LocalCodefulOverviewPanel(context, vscode.Uri.file(codefulFilePath) as any);
    await codefulPanel.create();

    const messageHandler = panel.webview.onDidReceiveMessage.mock.calls[0][0];
    await messageHandler({ command: ExtensionCommand.initialize });

    const initCall = panel.webview.postMessage.mock.calls.find(([msg]: any) => msg.command === ExtensionCommand.initialize_frame);
    const workflowProperties = initCall?.[0].data.workflowPropertiesList[0];

    expect(workflowProperties.name).toBe('stateless-workflow');
    expect(workflowProperties.kind).toBe('Stateless');
    expect(workflowProperties.stateType).toBe('Stateless');
  });

  it('waits for the runtime base URL before initializing workflow metadata', async () => {
    (ext as any).workflowRuntimePort = undefined;
    mocks.isRuntimeUp.mockResolvedValue(false);
    mocks.delay.mockImplementationOnce(async () => {
      (ext as any).workflowRuntimePort = 7071;
    });
    mocks.extractHttpTriggerName.mockReturnValue('manual');
    const codefulContent = `
      WorkflowBuilderFactory.CreateStatefulWorkflow(GetWorkflowName(), builder => {});
      var trigger = WorkflowTriggers.BuiltIn.CreateHttpTrigger("manual");
    `;
    mocks.readFileSync.mockReturnValue(codefulContent);
    mocks.sendRequest.mockImplementation(async (_context: any, request: { url: string }) => {
      if (request.url.endsWith('/workflows?api-version=2019-10-01-edge-preview')) {
        return JSON.stringify({
          value: [
            {
              name: 'runtime-workflow',
              kind: 'Stateful',
              triggers: { manual: { type: 'Request', kind: 'Http' } },
            },
          ],
        });
      }
      if (request.url.includes('/listCallbackUrl?api-version=2019-10-01-edge-preview')) {
        return JSON.stringify({ value: `callback:${request.url}`, method: 'POST' });
      }
      throw new Error(`Unexpected request ${request.url}`);
    });

    const codefulPanel = new LocalCodefulOverviewPanel(context, vscode.Uri.file(codefulFilePath) as any);
    await codefulPanel.create();

    const messageHandler = panel.webview.onDidReceiveMessage.mock.calls[0][0];
    await messageHandler({ command: ExtensionCommand.initialize });

    const initCall = panel.webview.postMessage.mock.calls.find(([msg]: any) => msg.command === ExtensionCommand.initialize_frame);
    expect(mocks.launchProjectDebugger).toHaveBeenCalledWith(context, 'D:\\project');
    expect(initCall?.[0].data.baseUrl).toBe('http://localhost:7071/runtime/webhooks/workflow/api/management');
    expect(initCall?.[0].data.workflowPropertiesList[0].name).toBe('runtime-workflow');
  });

  it('stops initialization when debugger selection is cancelled', async () => {
    mocks.isRuntimeUp.mockResolvedValue(false);
    mocks.launchProjectDebugger.mockRejectedValue(new UserCancelledError('selectDebugConfig'));

    const codefulPanel = new LocalCodefulOverviewPanel(context, vscode.Uri.file(codefulFilePath) as any);

    await expect(codefulPanel.create()).rejects.toBeInstanceOf(UserCancelledError);
    expect(mocks.sendRequest).not.toHaveBeenCalled();
    expect(mocks.createWebviewPanel).not.toHaveBeenCalled();
  });

  it('keeps the last workflow list while stopped and refreshes it after runtime restart', async () => {
    vi.useFakeTimers();
    let runtimeWorkflowName = 'workflow-a';
    const codefulContent = 'WorkflowFactory.CreateStatefulWorkflow(GetWorkflowName(), workflow);';
    mocks.readFileSync.mockReturnValue(codefulContent);
    mocks.sendRequest.mockImplementation(async (_context: any, request: { url: string }) => {
      if (request.url.endsWith('/workflows?api-version=2019-10-01-edge-preview')) {
        return JSON.stringify({
          value: [
            {
              name: runtimeWorkflowName,
              kind: 'Stateful',
              triggers: { manual: { type: 'Request', kind: 'Http' } },
            },
          ],
        });
      }
      if (request.url.includes('/listCallbackUrl?api-version=2019-10-01-edge-preview')) {
        return JSON.stringify({ value: `callback:${request.url}`, method: 'POST' });
      }
      throw new Error(`Unexpected request ${request.url}`);
    });

    const codefulPanel = new LocalCodefulOverviewPanel(context, vscode.Uri.file(codefulFilePath) as any);
    await codefulPanel.create();

    const messageHandler = panel.webview.onDidReceiveMessage.mock.calls[0][0];
    await messageHandler({ command: ExtensionCommand.initialize });
    const initCall = panel.webview.postMessage.mock.calls.find(([msg]: any) => msg.command === ExtensionCommand.initialize_frame);
    expect(initCall?.[0].data.workflowPropertiesList[0].name).toBe('workflow-a');

    (ext as any).workflowRuntimePort = undefined;
    await vi.advanceTimersByTimeAsync(5000);

    expect(panel.webview.postMessage).toHaveBeenCalledWith({
      command: ExtensionCommand.update_runtime_base_url,
      data: { baseUrl: undefined },
    });
    expect(panel.webview.postMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({
        command: ExtensionCommand.update_workflow_properties,
      })
    );

    runtimeWorkflowName = 'workflow-b';
    (ext as any).workflowRuntimePort = 7071;
    await vi.advanceTimersByTimeAsync(5000);

    expect(panel.webview.postMessage).toHaveBeenCalledWith({
      command: ExtensionCommand.update_workflow_properties,
      data: {
        workflowProperties: expect.objectContaining({
          name: 'workflow-b',
          triggerName: 'manual',
          callbackInfo: expect.objectContaining({
            value: expect.stringContaining('/workflows/workflow-b/triggers/manual/listCallbackUrl'),
          }),
        }),
        workflowPropertiesList: [
          expect.objectContaining({
            name: 'workflow-b',
            triggerName: 'manual',
          }),
        ],
        kind: 'Stateful',
      },
    });

    vi.useRealTimers();
  });

  it('fails when the runtime does not return any codeful workflows before the timeout', async () => {
    mocks.sendRequest.mockResolvedValue(JSON.stringify({ value: [] }));
    const codefulPanel = new LocalCodefulOverviewPanel(context, vscode.Uri.file(codefulFilePath) as any);

    await expect(
      (codefulPanel as any).waitForRuntimeCodefulWorkflows(() => 'http://localhost:7071/runtime/webhooks/workflow/api/management', 0)
    ).rejects.toThrow('The workflow runtime did not return any codeful workflows.');
  });

  it('cancels a pending runtime request at the overall workflow discovery deadline', async () => {
    vi.useFakeTimers();
    mocks.sendRequestWithTimeout.mockImplementation(
      async (_requestContext: any, _request: { url: string; method: string }, timeoutMs: number) =>
        await new Promise((_, reject) => {
          setTimeout(() => reject(new Error('Request timed out.')), timeoutMs);
        })
    );
    const codefulPanel = new LocalCodefulOverviewPanel(context, vscode.Uri.file(codefulFilePath) as any);

    const result = expect(
      (codefulPanel as any).waitForRuntimeCodefulWorkflows(() => 'http://localhost:7071/runtime/webhooks/workflow/api/management', 1000)
    ).rejects.toThrow('The workflow runtime did not return any codeful workflows.');

    await vi.advanceTimersByTimeAsync(1000);
    await result;

    expect(mocks.sendRequestWithTimeout).toHaveBeenCalledWith(
      context,
      {
        url: 'http://localhost:7071/runtime/webhooks/workflow/api/management/workflows?api-version=2019-10-01-edge-preview',
        method: 'GET',
      },
      1000,
      undefined
    );
    expect(mocks.delay).not.toHaveBeenCalled();

    vi.useRealTimers();
  });

  it('uses trigger details to resolve callback URLs when runtime workflow metadata omits trigger type', async () => {
    const codefulContent = 'WorkflowFactory.CreateStatefulWorkflow("workflow-a", workflow);';
    mocks.readFileSync.mockReturnValue(codefulContent);
    mocks.sendRequest.mockImplementation(async (_context: any, request: { url: string; method: string }) => {
      if (request.url.endsWith('/workflows?api-version=2019-10-01-edge-preview')) {
        return JSON.stringify({
          value: [{ name: 'workflow-a', kind: 'Stateful' }],
        });
      }
      if (request.url.endsWith('/workflows/workflow-a/triggers?api-version=2019-10-01-edge-preview')) {
        return JSON.stringify({
          value: [{ name: 'manual', properties: { type: 'Request', kind: 'Http' } }],
        });
      }
      if (request.url.includes('/listCallbackUrl?api-version=2019-10-01-edge-preview')) {
        return JSON.stringify({ value: `callback:${request.url}`, method: 'POST' });
      }
      throw new Error(`Unexpected request ${request.url}`);
    });

    const codefulPanel = new LocalCodefulOverviewPanel(context, vscode.Uri.file(codefulFilePath) as any);
    await codefulPanel.create();

    const messageHandler = panel.webview.onDidReceiveMessage.mock.calls[0][0];
    await messageHandler({ command: ExtensionCommand.initialize });

    const initCall = panel.webview.postMessage.mock.calls.find(([msg]: any) => msg.command === ExtensionCommand.initialize_frame);
    const initializePayload = initCall?.[0].data;

    expect(initializePayload.workflowPropertiesList).toHaveLength(1);
    expect(initializePayload.workflowPropertiesList[0].triggerName).toBe('manual');
    expect(initializePayload.workflowPropertiesList[0].callbackInfo.value).toContain(
      '/workflows/workflow-a/triggers/manual/listCallbackUrl'
    );
    expect(initializePayload.workflowPropertiesList[0].callbackInfo.value).not.toContain('/triggers/manual/run');
  });
});
