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
    removeWebviewPanelFromCache: vi.fn(),
    runningFuncTask: undefined as
      | {
          startTime: number;
          processId: number;
          projectPath: string;
          port: number;
          runtimeInstanceId: string;
        }
      | undefined,
    sendRequest: vi.fn(),
    sendRequestWithTimeout: vi.fn(),
    shouldUpdateOverviewCallbackInfo: vi.fn(),
    tryGetWebviewPanel: vi.fn(),
  };
});

vi.mock('vscode', () => ({
  Uri: mocks.MockUri,
  ViewColumn: { Active: -1 },
  window: { createWebviewPanel: mocks.createWebviewPanel },
  workspace: { name: 'test-workspace' },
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

vi.mock('../../../../../utils/funcCoreTools/funcHostTask', () => ({
  getRunningFuncTaskForProject: vi.fn((projectPath: string) =>
    mocks.runningFuncTask?.projectPath.toLowerCase() === projectPath.toLowerCase() ? mocks.runningFuncTask : undefined
  ),
}));

vi.mock('../../../../../utils/delay', () => ({
  delay: mocks.delay,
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
    mocks.runningFuncTask = {
      startTime: 1000,
      processId: 100,
      projectPath: 'D:\\project',
      port: 7071,
      runtimeInstanceId: 'runtime-a',
    };
    mocks.delay.mockResolvedValue(undefined);
    mocks.sendRequestWithTimeout.mockImplementation(async (requestContext: any, request: { url: string; method: string }) => ({
      bodyAsText: await mocks.sendRequest(requestContext, request),
    }));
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
  });

  it('initializes a codeful overview with runtime workflow and trigger metadata', async () => {
    mocks.sendRequest.mockImplementation(async (_context: any, request: { url: string; method: string }) => {
      if (request.url.endsWith('/workflows?api-version=2019-10-01-edge-preview')) {
        return JSON.stringify({
          value: [
            {
              name: 'workflow-a',
              kind: 'Stateful',
              triggers: { manual: { type: 'Request', kind: 'Http' } },
            },
            {
              name: 'workflow-b',
              kind: 'Stateful',
              triggers: { recurrence: { type: 'Recurrence' } },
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
    const initializePayload = initCall?.[0].data;

    expect(initializePayload.project).toBe('overview');
    expect(initializePayload.isCodeful).toBe(true);
    expect(initializePayload.workflowPropertiesList).toHaveLength(2);
    expect(initializePayload.workflowPropertiesList.map((w: any) => w.name)).toEqual(['workflow-a', 'workflow-b']);
    expect(initializePayload.workflowPropertiesList[0].triggerName).toBe('manual');
    expect(initializePayload.workflowPropertiesList[0].definition).toBeUndefined();
    expect(initializePayload.workflowPropertiesList[0].isCallbackUrlSupported).toBe(true);
    expect(initializePayload.workflowPropertiesList[1].isCallbackUrlSupported).toBe(false);
    expect(initializePayload.workflowPropertiesList[0].callbackInfo.value).toContain(
      '/workflows/workflow-a/triggers/manual/listCallbackUrl'
    );
  });

  it('preserves stateless kind from runtime workflow metadata', async () => {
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
    mocks.runningFuncTask = undefined;
    mocks.isRuntimeUp.mockResolvedValue(false);
    mocks.delay.mockImplementationOnce(async () => {
      mocks.runningFuncTask = {
        startTime: 1000,
        processId: 100,
        projectPath: 'D:\\project',
        port: 7071,
        runtimeInstanceId: 'runtime-a',
      };
    });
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

  it('retries initial discovery when the runtime instance changes during workflow listing', async () => {
    let resolveFirstList: ((value: { bodyAsText: string }) => void) | undefined;
    let listRequestCount = 0;
    mocks.sendRequestWithTimeout.mockImplementation(async () => {
      listRequestCount++;
      if (listRequestCount === 1) {
        return await new Promise<{ bodyAsText: string }>((resolve) => {
          resolveFirstList = resolve;
        });
      }

      return {
        bodyAsText: JSON.stringify({
          value: [
            {
              name: 'workflow-b',
              kind: 'Stateful',
              triggers: { manual: { type: 'Request', kind: 'Http' } },
            },
          ],
        }),
      };
    });
    mocks.sendRequest.mockResolvedValue(JSON.stringify({ value: 'callback-b', method: 'POST' }));

    const codefulPanel = new LocalCodefulOverviewPanel(context, vscode.Uri.file(codefulFilePath) as any);
    const createPromise = codefulPanel.create();
    await vi.waitFor(() => expect(mocks.sendRequestWithTimeout).toHaveBeenCalledTimes(1));

    mocks.runningFuncTask = {
      startTime: 2000,
      processId: 200,
      projectPath: 'D:\\project',
      port: 7071,
      runtimeInstanceId: 'runtime-b',
    };
    resolveFirstList?.({
      bodyAsText: JSON.stringify({
        value: [
          {
            name: 'workflow-a',
            kind: 'Stateful',
            triggers: { manual: { type: 'Request', kind: 'Http' } },
          },
        ],
      }),
    });

    await createPromise;

    expect(listRequestCount).toBe(2);
    expect((codefulPanel as any).workflowPropertiesList[0].name).toBe('workflow-b');
    expect((codefulPanel as any).codefulRuntimeInstanceId).toBe('runtime-b');
  });

  it('retries initial discovery when the runtime instance changes during callback resolution', async () => {
    let resolveFirstCallback: ((value: string) => void) | undefined;
    let listRequestCount = 0;
    let callbackRequestCount = 0;
    mocks.sendRequestWithTimeout.mockImplementation(async () => {
      listRequestCount++;
      const workflowName = mocks.runningFuncTask?.runtimeInstanceId === 'runtime-a' ? 'workflow-a' : 'workflow-b';
      return {
        bodyAsText: JSON.stringify({
          value: [
            {
              name: workflowName,
              kind: 'Stateful',
              triggers: { manual: { type: 'Request', kind: 'Http' } },
            },
          ],
        }),
      };
    });
    mocks.sendRequest.mockImplementation(async () => {
      callbackRequestCount++;
      if (callbackRequestCount === 1) {
        return await new Promise<string>((resolve) => {
          resolveFirstCallback = resolve;
        });
      }
      return JSON.stringify({ value: 'callback-b', method: 'POST' });
    });

    const codefulPanel = new LocalCodefulOverviewPanel(context, vscode.Uri.file(codefulFilePath) as any);
    const createPromise = codefulPanel.create();
    await vi.waitFor(() => expect(callbackRequestCount).toBe(1));

    mocks.runningFuncTask = {
      startTime: 2000,
      processId: 200,
      projectPath: 'D:\\project',
      port: 7071,
      runtimeInstanceId: 'runtime-b',
    };
    resolveFirstCallback?.(JSON.stringify({ value: 'callback-a', method: 'POST' }));

    await createPromise;

    expect(listRequestCount).toBe(2);
    expect(callbackRequestCount).toBe(2);
    expect((codefulPanel as any).workflowPropertiesList[0].name).toBe('workflow-b');
    expect((codefulPanel as any).codefulRuntimeInstanceId).toBe('runtime-b');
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

    mocks.runningFuncTask = undefined;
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
    mocks.runningFuncTask = {
      startTime: 2000,
      processId: 200,
      projectPath: 'D:\\project',
      port: 7071,
      runtimeInstanceId: 'runtime-b',
    };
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

  it('does not load workflows from another project running on the same port', async () => {
    mocks.sendRequest.mockImplementation(async (_context: any, request: { url: string }) => {
      if (request.url.endsWith('/workflows?api-version=2019-10-01-edge-preview')) {
        return JSON.stringify({
          value: [
            {
              name: 'workflow-a',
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

    mocks.sendRequestWithTimeout.mockClear();
    mocks.runningFuncTask = {
      startTime: 2000,
      processId: 200,
      projectPath: 'D:\\other-project',
      port: 7071,
      runtimeInstanceId: 'runtime-b',
    };

    await (codefulPanel as any).onIntervalTick();

    expect(mocks.sendRequestWithTimeout).not.toHaveBeenCalled();
    expect((codefulPanel as any).workflowPropertiesList[0].name).toBe('workflow-a');
    expect((codefulPanel as any).isCodefulRuntimeMetadataConfirmed).toBe(false);
  });

  it('allows only one runtime metadata refresh at a time', async () => {
    let resolveRefresh: ((value: { bodyAsText: string }) => void) | undefined;
    mocks.sendRequest.mockImplementation(async (_context: any, request: { url: string }) => {
      if (request.url.endsWith('/workflows?api-version=2019-10-01-edge-preview')) {
        return JSON.stringify({
          value: [
            {
              name: 'workflow-a',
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

    mocks.sendRequestWithTimeout.mockClear();
    mocks.sendRequestWithTimeout.mockImplementation(
      async () =>
        await new Promise<{ bodyAsText: string }>((resolve) => {
          resolveRefresh = resolve;
        })
    );
    (codefulPanel as any).isCodefulRuntimeMetadataConfirmed = false;

    const firstRefresh = (codefulPanel as any).onIntervalTick();
    const secondRefresh = (codefulPanel as any).onIntervalTick();

    expect(mocks.sendRequestWithTimeout).toHaveBeenCalledTimes(1);
    await secondRefresh;

    resolveRefresh?.({
      bodyAsText: JSON.stringify({
        value: [
          {
            name: 'workflow-b',
            kind: 'Stateful',
            triggers: { manual: { type: 'Request', kind: 'Http' } },
          },
        ],
      }),
    });
    await firstRefresh;

    expect((codefulPanel as any).isCodefulRuntimeMetadataRefreshInProgress).toBe(false);
  });

  it('ignores runtime metadata returned after a same-port runtime instance change', async () => {
    let resolveRefresh: ((value: { bodyAsText: string }) => void) | undefined;
    mocks.sendRequest.mockImplementation(async (_context: any, request: { url: string }) => {
      if (request.url.endsWith('/workflows?api-version=2019-10-01-edge-preview')) {
        return JSON.stringify({
          value: [
            {
              name: 'workflow-a',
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

    mocks.sendRequestWithTimeout.mockImplementation(
      async () =>
        await new Promise<{ bodyAsText: string }>((resolve) => {
          resolveRefresh = resolve;
        })
    );
    (codefulPanel as any).isCodefulRuntimeMetadataConfirmed = false;

    const refresh = (codefulPanel as any).onIntervalTick();
    mocks.runningFuncTask = undefined;
    await (codefulPanel as any).onIntervalTick();
    mocks.runningFuncTask = {
      startTime: 2000,
      processId: 200,
      projectPath: 'D:\\project',
      port: 7071,
      runtimeInstanceId: 'runtime-b',
    };
    resolveRefresh?.({
      bodyAsText: JSON.stringify({
        value: [
          {
            name: 'stale-workflow',
            kind: 'Stateful',
            triggers: { manual: { type: 'Request', kind: 'Http' } },
          },
        ],
      }),
    });
    await refresh;

    expect((codefulPanel as any).workflowPropertiesList[0].name).toBe('workflow-a');
    expect((codefulPanel as any).isCodefulRuntimeMetadataConfirmed).toBe(false);
  });

  it('logs every background metadata refresh failure and retries without replacing the last workflow list', async () => {
    mocks.sendRequest.mockImplementation(async (_context: any, request: { url: string }) => {
      if (request.url.endsWith('/workflows?api-version=2019-10-01-edge-preview')) {
        return JSON.stringify({
          value: [
            {
              name: 'workflow-a',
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

    vi.mocked(ext.outputChannel.appendLog).mockClear();
    mocks.sendRequestWithTimeout.mockResolvedValue({
      bodyAsText: JSON.stringify({
        value: [{ name: 'invalid-workflow', kind: 'Stateful' }],
      }),
    });
    (codefulPanel as any).isCodefulRuntimeMetadataConfirmed = false;

    await expect((codefulPanel as any).onIntervalTick()).resolves.toBeUndefined();
    await expect((codefulPanel as any).onIntervalTick()).resolves.toBeUndefined();

    expect((codefulPanel as any).workflowPropertiesList[0].name).toBe('workflow-a');
    expect((codefulPanel as any).isCodefulRuntimeMetadataConfirmed).toBe(false);
    expect((codefulPanel as any).isCodefulRuntimeMetadataRefreshInProgress).toBe(false);
    expect(ext.outputChannel.appendLog).toHaveBeenCalledTimes(2);
    expect(ext.outputChannel.appendLog).toHaveBeenCalledWith(
      'Failed to refresh codeful workflow metadata: The workflow runtime did not return trigger metadata for codeful workflow "invalid-workflow".'
    );

    mocks.sendRequestWithTimeout.mockResolvedValue({
      bodyAsText: JSON.stringify({
        value: [
          {
            name: 'workflow-b',
            kind: 'Stateful',
            triggers: { manual: { type: 'Request', kind: 'Http' } },
          },
        ],
      }),
    });

    await expect((codefulPanel as any).onIntervalTick()).resolves.toBeUndefined();

    expect((codefulPanel as any).workflowPropertiesList[0].name).toBe('workflow-b');
    expect((codefulPanel as any).isCodefulRuntimeMetadataConfirmed).toBe(true);
  });

  it('retries an empty workflow list until workflows are registered', async () => {
    let listRequestCount = 0;
    mocks.sendRequest.mockImplementation(async (_context: any, request: { url: string }) => {
      if (request.url.endsWith('/workflows?api-version=2019-10-01-edge-preview')) {
        listRequestCount++;
        return JSON.stringify({
          value:
            listRequestCount === 1
              ? []
              : [
                  {
                    name: 'workflow-a',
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

    expect(listRequestCount).toBe(2);
    expect(mocks.delay).toHaveBeenCalledWith(1000);
  });

  it('fails when the runtime returns an empty workflow list until the timeout', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    mocks.sendRequest.mockResolvedValue(JSON.stringify({ value: [] }));
    mocks.delay.mockImplementation(async (delayMs: number) => {
      vi.setSystemTime(Date.now() + delayMs);
    });
    const codefulPanel = new LocalCodefulOverviewPanel(context, vscode.Uri.file(codefulFilePath) as any);
    (codefulPanel as any).projectPath = 'D:\\project';

    await expect((codefulPanel as any).waitForCodefulRuntimeMetadata(1000)).rejects.toThrow(
      'The workflow runtime did not return any codeful workflows.'
    );
    expect(mocks.sendRequestWithTimeout).toHaveBeenCalledTimes(1);

    vi.useRealTimers();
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
    (codefulPanel as any).projectPath = 'D:\\project';

    const result = expect((codefulPanel as any).waitForCodefulRuntimeMetadata(1000)).rejects.toThrow(
      'The workflow runtime did not return any codeful workflows.'
    );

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

  it('fails immediately when a non-empty workflow response omits trigger metadata', async () => {
    mocks.sendRequest.mockImplementation(async (_context: any, request: { url: string; method: string }) => {
      if (request.url.endsWith('/workflows?api-version=2019-10-01-edge-preview')) {
        return JSON.stringify({
          value: [{ name: 'workflow-a', kind: 'Stateful' }],
        });
      }
      throw new Error(`Unexpected request ${request.url}`);
    });

    const codefulPanel = new LocalCodefulOverviewPanel(context, vscode.Uri.file(codefulFilePath) as any);

    await expect(codefulPanel.create()).rejects.toThrow(
      'The workflow runtime did not return trigger metadata for codeful workflow "workflow-a".'
    );
    expect(mocks.sendRequestWithTimeout).toHaveBeenCalledTimes(1);
    expect(mocks.sendRequestWithTimeout.mock.calls[0][1].url).not.toContain('/triggers?');
    expect(mocks.delay).not.toHaveBeenCalled();
  });
});
