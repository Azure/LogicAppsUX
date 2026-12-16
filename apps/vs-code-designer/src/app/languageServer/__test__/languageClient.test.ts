import path from 'path';
import type { WorkspaceFolder } from 'vscode';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { extensionCommand } from '../../../constants';
import { ext } from '../../../extensionVariables';
import type { LogicAppsLanguageClient } from '../languageClient';
import { createLogicAppsLanguageClient } from '../languageClient';

const mocks = vi.hoisted(() => ({
  appendLog: vi.fn(),
  createFileSystemWatcher: vi.fn(),
  getAzureConnectorDetailsForLocalProject: vi.fn(),
  getWorkspaceFolder: vi.fn(),
  getDotNetCommand: vi.fn(),
  getGlobalSetting: vi.fn(),
  isTelemetryEnabled: vi.fn(),
  languageClient: vi.fn(),
  pathExists: vi.fn(),
  readConnectionsFile: vi.fn(),
  resolveSdkFromProject: vi.fn(),
  restoreSdkForProject: vi.fn(),
  showErrorMessage: vi.fn(),
  showWarningMessage: vi.fn(),
}));

vi.mock('vscode', () => ({
  env: {
    sessionId: 'test-session-id',
    get isTelemetryEnabled() {
      return mocks.isTelemetryEnabled();
    },
  },
  MarkdownString: class MarkdownString {
    public supportHtml = false;
    public isTrusted: boolean | { enabledCommands: string[] } = false;
    public supportThemeIcons = false;

    constructor(
      public value: string,
      public supportThemeIconsArg?: boolean
    ) {}
  },
  RelativePattern: class RelativePattern {
    constructor(
      public base: WorkspaceFolder | string,
      public pattern: string
    ) {}
  },
  window: {
    showErrorMessage: mocks.showErrorMessage,
    showWarningMessage: mocks.showWarningMessage,
  },
  workspace: {
    createFileSystemWatcher: mocks.createFileSystemWatcher,
    getWorkspaceFolder: mocks.getWorkspaceFolder,
    workspaceFolders: [],
  },
}));

vi.mock('vscode-languageclient/node', () => ({
  LanguageClient: mocks.languageClient,
}));

vi.mock('fs-extra', () => ({
  pathExists: mocks.pathExists,
}));

vi.mock('../../utils/codeless/connection', () => ({
  readConnectionsFile: mocks.readConnectionsFile,
}));

vi.mock('../../utils/dotnet/dotnet', () => ({
  getDotNetCommand: mocks.getDotNetCommand,
}));

vi.mock('../../utils/vsCodeConfig/settings', () => ({
  getGlobalSetting: mocks.getGlobalSetting,
}));

vi.mock('../../utils/sdkResolution', () => ({
  resolveSdkFromProject: mocks.resolveSdkFromProject,
  restoreSdkForProject: mocks.restoreSdkForProject,
}));

vi.mock('../../commands/azureConnectors/azureConnectorDetails', () => ({
  getAzureConnectorDetailsForLocalProject: mocks.getAzureConnectorDetailsForLocalProject,
}));

vi.mock('../../../extensionVariables', () => ({
  ext: {
    outputChannel: {
      appendLog: mocks.appendLog,
    },
    telemetryString: 'setInGitHubBuild',
  },
}));

describe('createLogicAppsLanguageClient', () => {
  const dependenciesPath = 'D:\\dependencies';
  const projectPath = 'D:\\workspace-a\\logic-app';
  const workspaceFolder: WorkspaceFolder = {
    index: 0,
    name: 'workspace-a',
    uri: { fsPath: 'D:\\workspace-a' } as any,
  };
  const lspServerPath = path.join(dependenciesPath, 'LSPServer', 'LogicAppsLanguageServer.dll');
  const sdkPackagePath =
    'C:\\Users\\user\\.nuget\\packages\\microsoft.azure.workflows.sdk\\1.0.0-preview.3\\microsoft.azure.workflows.sdk.1.0.0-preview.3.nupkg';
  let handle: LogicAppsLanguageClient | undefined;

  const createClient = () => ({
    dispose: vi.fn().mockResolvedValue(undefined),
    sendNotification: vi.fn().mockResolvedValue(undefined),
    sendRequest: vi.fn(),
    start: vi.fn().mockResolvedValue(undefined),
  });

  const createWatcher = () => ({
    dispose: vi.fn(),
    onDidChange: vi.fn(() => ({ dispose: vi.fn() })),
    onDidCreate: vi.fn(() => ({ dispose: vi.fn() })),
    onDidDelete: vi.fn(() => ({ dispose: vi.fn() })),
  });

  const flushPromises = async () => {
    await new Promise<void>((resolve) => setImmediate(resolve));
    await new Promise<void>((resolve) => setImmediate(resolve));
  };

  beforeEach(() => {
    delete process.env.LSP_WAIT_FOR_DEBUGGER;
    vi.clearAllMocks();
    mocks.createFileSystemWatcher.mockImplementation(createWatcher);
    mocks.getGlobalSetting.mockReturnValue(dependenciesPath);
    mocks.isTelemetryEnabled.mockReturnValue(true);
    mocks.languageClient.mockImplementation(createClient);
    mocks.pathExists.mockImplementation(async (filePath: string) => filePath === lspServerPath);
    mocks.readConnectionsFile.mockResolvedValue({ status: 'missing' });
    mocks.resolveSdkFromProject.mockResolvedValue({ sdkNupkgPath: sdkPackagePath, version: '1.0.0-preview.3' });
    mocks.restoreSdkForProject.mockResolvedValue(undefined);
    mocks.getDotNetCommand.mockReturnValue('D:\\dependencies\\DotNetSDK\\dotnet.exe');
    (ext as any).telemetryString = 'setInGitHubBuild';
    mocks.getAzureConnectorDetailsForLocalProject.mockResolvedValue({
      accessToken: 'Bearer token',
      resourceGroupName: 'resource-group',
      subscriptionId: 'subscription-id',
    });
  });

  afterEach(async () => {
    await handle?.dispose();
    handle = undefined;
    delete process.env.LSP_WAIT_FOR_DEBUGGER;
  });

  it('does not start when the project SDK package has not been restored', async () => {
    mocks.resolveSdkFromProject.mockResolvedValue(undefined);

    handle = await createLogicAppsLanguageClient({} as any, projectPath, workspaceFolder);

    expect(handle).toBeUndefined();
    expect(mocks.resolveSdkFromProject).toHaveBeenCalledWith(projectPath);
    expect(mocks.languageClient).not.toHaveBeenCalled();
    expect(mocks.showWarningMessage).toHaveBeenCalledWith(
      'Restore the Logic App project SDK package before starting C# workflow authoring.',
      'Restore SDK and retry'
    );
  });

  it('starts with one workspace-scoped selector and project-scoped connections watcher', async () => {
    const languageClient = createClient();
    mocks.languageClient.mockReturnValue(languageClient);

    handle = await createLogicAppsLanguageClient({} as any, projectPath, workspaceFolder);

    const [, name, serverOptions, clientOptions] = mocks.languageClient.mock.calls[0];
    expect(name).toBe('Logic Apps language server (workspace-a)');
    expect(serverOptions.run.args).toEqual([lspServerPath, '--sdk', sdkPackagePath]);
    expect(clientOptions.workspaceFolder).toBe(workspaceFolder);
    expect(clientOptions.documentSelector).toEqual([
      {
        language: 'csharp',
        pattern: 'D:/workspace-a/**/*.cs',
        scheme: 'file',
      },
    ]);
    expect(clientOptions.initializationOptions).toEqual(
      expect.objectContaining({
        projectRoot: projectPath,
        connections: null,
        apiConfig: expect.objectContaining({
          bearerToken: 'Bearer token',
          resourceGroup: 'resource-group',
          subscriptionId: 'subscription-id',
        }),
      })
    );
    expect(mocks.readConnectionsFile).toHaveBeenCalledWith(projectPath);
    expect(mocks.createFileSystemWatcher).toHaveBeenCalledWith(expect.objectContaining({ base: workspaceFolder, pattern: '**/*.cs' }));
    expect(mocks.createFileSystemWatcher).toHaveBeenCalledWith(expect.objectContaining({ base: projectPath, pattern: 'connections.json' }));
    expect(languageClient.start).toHaveBeenCalledOnce();
  });

  it('escapes glob metacharacters in workspace-scoped selector strings', async () => {
    const workspaceFolderWithGlobCharacters: WorkspaceFolder = {
      index: 0,
      name: 'work[space]{a}?',
      uri: { fsPath: 'D:\\work[space]{a}?' } as any,
    };
    const projectWithGlobCharacters = 'D:\\work[space]{a}?\\logic-app';

    handle = await createLogicAppsLanguageClient({} as any, projectWithGlobCharacters, workspaceFolderWithGlobCharacters);

    expect(mocks.languageClient.mock.calls[0][3].documentSelector).toEqual([
      {
        language: 'csharp',
        pattern: 'D:/work[[]space[]][{]a[}][?]/**/*.cs',
        scheme: 'file',
      },
    ]);
  });

  it('trusts only registered Logic Apps commands in hover Markdown', async () => {
    handle = await createLogicAppsLanguageClient({} as any, projectPath, workspaceFolder);

    const clientOptions = mocks.languageClient.mock.calls[0][3];
    const result = await clientOptions.middleware.provideHover(
      {} as any,
      {} as any,
      {} as any,
      vi.fn().mockResolvedValue({ contents: ['hover content'] })
    );

    expect(result.contents[0].isTrusted).toEqual({
      enabledCommands: [extensionCommand.sdkLspApplyEdits],
    });
  });

  it('serializes connections updates and does not clear state for invalid content', async () => {
    const languageClient = createClient();
    mocks.languageClient.mockReturnValue(languageClient);
    handle = await createLogicAppsLanguageClient({} as any, projectPath, workspaceFolder);

    const connectionsWatcher = mocks.createFileSystemWatcher.mock.results[1].value;
    const onDelete = connectionsWatcher.onDidDelete.mock.calls[0][0];
    const onCreate = connectionsWatcher.onDidCreate.mock.calls[0][0];
    const onChange = connectionsWatcher.onDidChange.mock.calls[0][0];
    mocks.readConnectionsFile
      .mockResolvedValueOnce({ status: 'missing' })
      .mockResolvedValueOnce({ status: 'loaded', connections: { managedApiConnections: { one: {} } } });

    onDelete();
    onCreate();
    await flushPromises();

    expect(languageClient.sendNotification.mock.calls).toEqual([
      ['custom/updateConnections', null],
      ['custom/updateConnections', { managedApiConnections: { one: {} } }],
    ]);

    const parsingError = new SyntaxError('invalid JSON');
    mocks.readConnectionsFile.mockResolvedValueOnce({ status: 'invalid', error: parsingError });
    onChange();
    await flushPromises();

    expect(languageClient.sendNotification).toHaveBeenCalledTimes(2);
    expect(mocks.showErrorMessage).toHaveBeenCalledWith('Failed to load connections.json: invalid JSON');
  });

  it('routes notifications and metadata through the encapsulated client', async () => {
    const languageClient = createClient();
    languageClient.sendRequest.mockResolvedValue({ workflowName: 'workflow', triggerName: 'trigger' });
    mocks.languageClient.mockReturnValue(languageClient);
    handle = await createLogicAppsLanguageClient({} as any, projectPath, workspaceFolder);

    await handle?.sendNotification('custom/updateApiConfig', { subscriptionId: 'test' });
    await expect(handle?.getWorkflowMetadata(path.join(projectPath, 'Workflows.cs'))).resolves.toEqual({
      workflowName: 'workflow',
      triggerName: 'trigger',
    });

    expect(languageClient.sendNotification).toHaveBeenCalledWith('custom/updateApiConfig', { subscriptionId: 'test' });
    expect(languageClient.sendRequest).toHaveBeenCalledWith('custom/getWorkflowMetadata', {
      uri: path.join(projectPath, 'Workflows.cs'),
      workflowName: undefined,
    });
  });

  it('disposes watchers and the raw client when startup fails', async () => {
    const languageClient = createClient();
    languageClient.start.mockRejectedValue(new Error('startup failed'));
    mocks.languageClient.mockReturnValue(languageClient);

    await expect(createLogicAppsLanguageClient({} as any, projectPath, workspaceFolder)).rejects.toThrow('startup failed');

    for (const watcherResult of mocks.createFileSystemWatcher.mock.results) {
      expect(watcherResult.value.dispose).toHaveBeenCalledOnce();
    }
    const connectionsWatcher = mocks.createFileSystemWatcher.mock.results[1].value;
    expect(connectionsWatcher.onDidChange.mock.results[0].value.dispose).toHaveBeenCalledOnce();
    expect(connectionsWatcher.onDidCreate.mock.results[0].value.dispose).toHaveBeenCalledOnce();
    expect(connectionsWatcher.onDidDelete.mock.results[0].value.dispose).toHaveBeenCalledOnce();
    expect(languageClient.dispose).toHaveBeenCalledOnce();
  });
});
