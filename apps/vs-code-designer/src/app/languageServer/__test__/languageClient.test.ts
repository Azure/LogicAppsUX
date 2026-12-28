import path from 'path';
import type { WorkspaceFolder } from 'vscode';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { extensionCommand } from '../../../constants';
import { ext } from '../../../extensionVariables';
import { createLogicAppsLanguageClient, LogicAppsLanguageClient } from '../languageClient';

const mocks = vi.hoisted(() => ({
  appendLog: vi.fn(),
  createFileSystemWatcher: vi.fn(),
  getAzureConnectorDetailsForLocalProjectNonInteractive: vi.fn(),
  getWorkspaceFolder: vi.fn(),
  getDotNetCommand: vi.fn(),
  getGlobalSetting: vi.fn(),
  isTelemetryEnabled: vi.fn(),
  languageClient: vi.fn(),
  onDidChangeSessions: vi.fn(),
  pathExists: vi.fn(),
  readConnectionsFile: vi.fn(),
  resolveSdkFromProject: vi.fn(),
  restoreSdkForProject: vi.fn(),
  showErrorMessage: vi.fn(),
  showWarningMessage: vi.fn(),
}));

vi.mock('vscode', () => ({
  authentication: {
    onDidChangeSessions: mocks.onDidChangeSessions,
  },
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
  LanguageClient: class MockLanguageClient {
    private readonly delegate: ReturnType<typeof mocks.languageClient>;

    constructor(...args: unknown[]) {
      this.delegate = mocks.languageClient(...args);
    }

    public start(...args: unknown[]) {
      return this.delegate.start(...args);
    }

    public dispose(...args: unknown[]) {
      return this.delegate.dispose(...args);
    }

    public sendNotification(...args: unknown[]) {
      return this.delegate.sendNotification(...args);
    }
  },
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
  getAzureConnectorDetailsForLocalProjectNonInteractive: mocks.getAzureConnectorDetailsForLocalProjectNonInteractive,
}));

vi.mock('../../utils/appSettings/localSettings', () => ({
  EncryptedLocalSettingsNotSupportedError: class EncryptedLocalSettingsNotSupportedError extends Error {
    constructor(localSettingsPath: string) {
      super(`Encrypted "${localSettingsPath}" is not supported for this operation. Decrypt the file and try again.`);
      this.name = 'EncryptedLocalSettingsNotSupportedError';
    }
  },
}));

vi.mock('../../../extensionVariables', () => ({
  ext: {
    outputChannel: {
      appendLog: mocks.appendLog,
    },
    telemetryString: 'setInGitHubBuild',
  },
}));

import { EncryptedLocalSettingsNotSupportedError } from '../../utils/appSettings/localSettings';

describe('createLogicAppsLanguageClient', () => {
  const dependenciesPath = path.resolve('dependencies');
  const workspacePath = path.resolve('workspace-a');
  const projectPath = path.join(workspacePath, 'logic-app');
  const workspaceFolder: WorkspaceFolder = {
    index: 0,
    name: 'workspace-a',
    uri: { fsPath: workspacePath } as any,
  };
  const lspServerPath = path.join(dependenciesPath, 'LSPServer', 'LogicAppsLanguageServer.dll');
  const sdkPackagePath =
    'C:\\Users\\user\\.nuget\\packages\\microsoft.azure.workflows.sdk\\1.0.0-preview.3\\microsoft.azure.workflows.sdk.1.0.0-preview.3.nupkg';
  let handle: LogicAppsLanguageClient | undefined;

  const createClient = () => ({
    dispose: vi.fn().mockResolvedValue(undefined),
    sendNotification: vi.fn().mockResolvedValue(undefined),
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
    mocks.onDidChangeSessions.mockImplementation(() => ({ dispose: vi.fn() }));
    mocks.pathExists.mockImplementation(async (filePath: string) => filePath === lspServerPath);
    mocks.readConnectionsFile.mockResolvedValue(null);
    mocks.resolveSdkFromProject.mockResolvedValue({ sdkNupkgPath: sdkPackagePath, version: '1.0.0-preview.3' });
    mocks.restoreSdkForProject.mockResolvedValue(undefined);
    mocks.getDotNetCommand.mockReturnValue('D:\\dependencies\\DotNetSDK\\dotnet.exe');
    (ext as any).telemetryString = 'setInGitHubBuild';
    mocks.getAzureConnectorDetailsForLocalProjectNonInteractive.mockResolvedValue({
      accessToken: 'Bearer token',
      enabled: true,
      resourceGroupName: 'resource-group',
      subscriptionId: 'subscription-id',
      workflowManagementBaseUrl: 'https://management.azure.com/',
    });
  });

  afterEach(async () => {
    await handle?.dispose();
    handle = undefined;
    delete process.env.LSP_WAIT_FOR_DEBUGGER;
  });

  it('restores a missing project SDK package automatically before starting', async () => {
    const languageClient = createClient();
    mocks.languageClient.mockReturnValue(languageClient);
    mocks.resolveSdkFromProject
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce({ sdkNupkgPath: sdkPackagePath, version: '1.0.0-preview.3' });

    handle = await createLogicAppsLanguageClient({} as any, projectPath, workspaceFolder);

    expect(handle).toBeDefined();
    expect(mocks.restoreSdkForProject).toHaveBeenCalledExactlyOnceWith(projectPath);
    expect(mocks.resolveSdkFromProject).toHaveBeenCalledTimes(2);
    expect(mocks.showWarningMessage).not.toHaveBeenCalled();
    expect(languageClient.start).toHaveBeenCalledOnce();
  });

  it('does not start when automatic SDK restore fails', async () => {
    mocks.resolveSdkFromProject.mockResolvedValue(undefined);
    mocks.restoreSdkForProject.mockRejectedValue(new Error('restore failed'));

    handle = await createLogicAppsLanguageClient({} as any, projectPath, workspaceFolder);

    expect(handle).toBeUndefined();
    expect(mocks.showErrorMessage).toHaveBeenCalledWith(
      'Failed to restore the Logic App project SDK. Check the output window for details.'
    );
    expect(mocks.languageClient).not.toHaveBeenCalled();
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
        pattern: `${workspacePath.replace(/\\/g, '/')}/**/*.cs`,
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
    expect(mocks.getAzureConnectorDetailsForLocalProjectNonInteractive).toHaveBeenCalledWith({}, projectPath);
    expect(mocks.readConnectionsFile).toHaveBeenCalledWith(projectPath);
    expect(mocks.createFileSystemWatcher).toHaveBeenCalledWith(expect.objectContaining({ base: workspaceFolder, pattern: '**/*.cs' }));
    expect(mocks.createFileSystemWatcher).toHaveBeenCalledWith(expect.objectContaining({ base: projectPath, pattern: 'connections.json' }));
    expect(mocks.createFileSystemWatcher).toHaveBeenCalledWith(
      expect.objectContaining({ base: projectPath, pattern: 'local.settings.json' })
    );
    expect(mocks.onDidChangeSessions).toHaveBeenCalledOnce();
    expect(languageClient.start).toHaveBeenCalledOnce();
  });

  it('exposes standard LanguageClient APIs on the created client', async () => {
    const languageClient = createClient();
    mocks.languageClient.mockReturnValue(languageClient);

    handle = await createLogicAppsLanguageClient({} as any, projectPath, workspaceFolder);
    await handle?.sendNotification('custom/test', { value: 'test' });

    expect(handle).toBeInstanceOf(LogicAppsLanguageClient);
    expect(languageClient.sendNotification).toHaveBeenCalledWith('custom/test', { value: 'test' });
  });

  it('propagates encrypted local settings startup failures for registry error handling', async () => {
    const context = { errorHandling: {} } as any;
    const encryptedSettingsError = new EncryptedLocalSettingsNotSupportedError(path.join(projectPath, 'local.settings.json'));
    mocks.getAzureConnectorDetailsForLocalProjectNonInteractive.mockRejectedValue(encryptedSettingsError);

    await expect(createLogicAppsLanguageClient(context, projectPath, workspaceFolder)).rejects.toBe(encryptedSettingsError);

    expect(mocks.showErrorMessage).not.toHaveBeenCalled();
    expect(mocks.languageClient).not.toHaveBeenCalled();
  });

  it('uses the public management endpoint when the configured API base URL is whitespace', async () => {
    mocks.getAzureConnectorDetailsForLocalProjectNonInteractive.mockResolvedValue({
      accessToken: 'Bearer token',
      enabled: true,
      resourceGroupName: 'resource-group',
      subscriptionId: 'subscription-id',
      workflowManagementBaseUrl: '   ',
    });

    handle = await createLogicAppsLanguageClient({} as any, projectPath, workspaceFolder);

    expect(mocks.languageClient.mock.calls[0][3].initializationOptions.apiConfig).toEqual({
      baseUrl: 'https://management.azure.com',
      bearerToken: 'Bearer token',
      resourceGroup: 'resource-group',
      subscriptionId: 'subscription-id',
    });
  });

  it('escapes glob metacharacters in workspace-scoped selector strings', async () => {
    const workspacePathWithGlobCharacters = path.resolve('work[space]{a}?');
    const workspaceFolderWithGlobCharacters: WorkspaceFolder = {
      index: 0,
      name: 'work[space]{a}?',
      uri: { fsPath: workspacePathWithGlobCharacters } as any,
    };
    const projectWithGlobCharacters = path.join(workspacePathWithGlobCharacters, 'logic-app');
    const escapedWorkspacePath = path.join(path.dirname(workspacePathWithGlobCharacters), 'work[[]space[]][{]a[}][?]').replace(/\\/g, '/');

    handle = await createLogicAppsLanguageClient({} as any, projectWithGlobCharacters, workspaceFolderWithGlobCharacters);

    expect(mocks.languageClient.mock.calls[0][3].documentSelector).toEqual([
      {
        language: 'csharp',
        pattern: `${escapedWorkspacePath}/**/*.cs`,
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
    mocks.readConnectionsFile.mockResolvedValueOnce(null).mockResolvedValueOnce({ managedApiConnections: { one: {} } });

    onDelete();
    onCreate();
    await flushPromises();

    expect(languageClient.sendNotification.mock.calls).toEqual([
      ['custom/updateConnections', null],
      ['custom/updateConnections', { managedApiConnections: { one: {} } }],
    ]);

    const parsingError = new SyntaxError('invalid JSON');
    mocks.readConnectionsFile.mockRejectedValueOnce(parsingError);
    onChange();
    await flushPromises();

    expect(languageClient.sendNotification).toHaveBeenCalledTimes(2);
    expect(mocks.showErrorMessage).toHaveBeenCalledWith('Failed to load connections.json: invalid JSON');
  });

  it('refreshes complete API-config snapshots for settings and authentication changes', async () => {
    const languageClient = createClient();
    mocks.languageClient.mockReturnValue(languageClient);
    handle = await createLogicAppsLanguageClient({} as any, projectPath, workspaceFolder);
    const localSettingsWatcher = mocks.createFileSystemWatcher.mock.results[2].value;
    const onSettingsChange = localSettingsWatcher.onDidChange.mock.calls[0][0];
    const onAuthenticationChange = mocks.onDidChangeSessions.mock.calls[0][0];
    mocks.getAzureConnectorDetailsForLocalProjectNonInteractive
      .mockResolvedValueOnce({
        accessToken: 'Bearer settings-token',
        enabled: true,
        resourceGroupName: 'settings-resource-group',
        subscriptionId: 'settings-subscription',
        workflowManagementBaseUrl: 'https://management.usgovcloudapi.net/',
      })
      .mockResolvedValueOnce({
        accessToken: 'Bearer refreshed-token',
        enabled: true,
        resourceGroupName: 'settings-resource-group',
        subscriptionId: 'settings-subscription',
        workflowManagementBaseUrl: 'https://management.usgovcloudapi.net/',
      });

    onSettingsChange();
    onAuthenticationChange();
    await flushPromises();

    expect(languageClient.sendNotification.mock.calls).toEqual([
      [
        'custom/updateApiConfig',
        {
          baseUrl: 'https://management.usgovcloudapi.net',
          bearerToken: 'Bearer settings-token',
          resourceGroup: 'settings-resource-group',
          subscriptionId: 'settings-subscription',
        },
      ],
      [
        'custom/updateApiConfig',
        {
          baseUrl: 'https://management.usgovcloudapi.net',
          bearerToken: 'Bearer refreshed-token',
          resourceGroup: 'settings-resource-group',
          subscriptionId: 'settings-subscription',
        },
      ],
    ]);
  });

  it('clears stale API config when settings are deleted or disabled', async () => {
    const languageClient = createClient();
    mocks.languageClient.mockReturnValue(languageClient);
    handle = await createLogicAppsLanguageClient({} as any, projectPath, workspaceFolder);
    const localSettingsWatcher = mocks.createFileSystemWatcher.mock.results[2].value;
    const onSettingsDelete = localSettingsWatcher.onDidDelete.mock.calls[0][0];
    const onSettingsChange = localSettingsWatcher.onDidChange.mock.calls[0][0];
    mocks.getAzureConnectorDetailsForLocalProjectNonInteractive.mockResolvedValue({ enabled: false });

    onSettingsDelete();
    onSettingsChange();
    await flushPromises();

    expect(languageClient.sendNotification.mock.calls).toEqual([
      ['custom/updateApiConfig', { baseUrl: '', bearerToken: '', resourceGroup: '', subscriptionId: '' }],
      ['custom/updateApiConfig', { baseUrl: '', bearerToken: '', resourceGroup: '', subscriptionId: '' }],
    ]);
  });

  it('serializes overlapping API-config refreshes', async () => {
    let resolveFirstRefresh!: (details: {
      accessToken: string;
      enabled: boolean;
      resourceGroupName: string;
      subscriptionId: string;
    }) => void;
    const firstRefresh = new Promise<{
      accessToken: string;
      enabled: boolean;
      resourceGroupName: string;
      subscriptionId: string;
    }>((resolve) => {
      resolveFirstRefresh = resolve;
    });
    const languageClient = createClient();
    mocks.languageClient.mockReturnValue(languageClient);
    handle = await createLogicAppsLanguageClient({} as any, projectPath, workspaceFolder);
    mocks.getAzureConnectorDetailsForLocalProjectNonInteractive.mockClear();
    mocks.getAzureConnectorDetailsForLocalProjectNonInteractive.mockReturnValueOnce(firstRefresh).mockResolvedValueOnce({
      accessToken: 'Bearer second-token',
      enabled: true,
      resourceGroupName: 'resource-group',
      subscriptionId: 'second-subscription',
    });
    const localSettingsWatcher = mocks.createFileSystemWatcher.mock.results[2].value;
    const onSettingsChange = localSettingsWatcher.onDidChange.mock.calls[0][0];
    const onSettingsCreate = localSettingsWatcher.onDidCreate.mock.calls[0][0];

    onSettingsChange();
    onSettingsCreate();
    await flushPromises();

    expect(mocks.getAzureConnectorDetailsForLocalProjectNonInteractive).toHaveBeenCalledOnce();
    expect(languageClient.sendNotification).not.toHaveBeenCalled();

    resolveFirstRefresh({
      accessToken: 'Bearer first-token',
      enabled: true,
      resourceGroupName: 'resource-group',
      subscriptionId: 'first-subscription',
    });
    await flushPromises();

    expect(mocks.getAzureConnectorDetailsForLocalProjectNonInteractive).toHaveBeenCalledTimes(2);
    expect(languageClient.sendNotification.mock.calls).toEqual([
      [
        'custom/updateApiConfig',
        {
          baseUrl: 'https://management.azure.com',
          bearerToken: 'Bearer first-token',
          resourceGroup: 'resource-group',
          subscriptionId: 'first-subscription',
        },
      ],
      [
        'custom/updateApiConfig',
        {
          baseUrl: 'https://management.azure.com',
          bearerToken: 'Bearer second-token',
          resourceGroup: 'resource-group',
          subscriptionId: 'second-subscription',
        },
      ],
    ]);
  });

  it('continues API-config refreshes after a failed update', async () => {
    const languageClient = createClient();
    mocks.languageClient.mockReturnValue(languageClient);
    handle = await createLogicAppsLanguageClient({} as any, projectPath, workspaceFolder);
    mocks.getAzureConnectorDetailsForLocalProjectNonInteractive
      .mockRejectedValueOnce(new Error('temporary auth failure'))
      .mockResolvedValueOnce({
        accessToken: 'Bearer recovered-token',
        enabled: true,
        resourceGroupName: 'resource-group',
        subscriptionId: 'subscription-id',
      });
    const localSettingsWatcher = mocks.createFileSystemWatcher.mock.results[2].value;
    const onSettingsChange = localSettingsWatcher.onDidChange.mock.calls[0][0];
    const onSettingsCreate = localSettingsWatcher.onDidCreate.mock.calls[0][0];

    onSettingsChange();
    onSettingsCreate();
    await flushPromises();

    expect(mocks.appendLog).toHaveBeenCalledWith(expect.stringContaining('temporary auth failure'));
    expect(languageClient.sendNotification).toHaveBeenCalledExactlyOnceWith('custom/updateApiConfig', {
      baseUrl: 'https://management.azure.com',
      bearerToken: 'Bearer recovered-token',
      resourceGroup: 'resource-group',
      subscriptionId: 'subscription-id',
    });
  });

  it('shows an actionable error and reports a fatal client error when settings become encrypted', async () => {
    const languageClient = createClient();
    const onFatalError = vi.fn().mockResolvedValue(undefined);
    const encryptedSettingsError = new EncryptedLocalSettingsNotSupportedError(path.join(projectPath, 'local.settings.json'));
    mocks.languageClient.mockReturnValue(languageClient);
    handle = await createLogicAppsLanguageClient({} as any, projectPath, workspaceFolder, onFatalError);
    mocks.getAzureConnectorDetailsForLocalProjectNonInteractive.mockRejectedValue(encryptedSettingsError);
    const localSettingsWatcher = mocks.createFileSystemWatcher.mock.results[2].value;
    const onSettingsChange = localSettingsWatcher.onDidChange.mock.calls[0][0];

    onSettingsChange();
    await flushPromises();

    expect(mocks.showErrorMessage).toHaveBeenCalledExactlyOnceWith(encryptedSettingsError.message);
    expect(onFatalError).toHaveBeenCalledOnce();
    expect(languageClient.sendNotification).not.toHaveBeenCalled();
  });

  it('disposes API-config listeners and suppresses an in-flight refresh', async () => {
    let resolveRefresh!: (details: {
      accessToken: string;
      enabled: boolean;
      resourceGroupName: string;
      subscriptionId: string;
    }) => void;
    const languageClient = createClient();
    mocks.languageClient.mockReturnValue(languageClient);
    handle = await createLogicAppsLanguageClient({} as any, projectPath, workspaceFolder);
    mocks.getAzureConnectorDetailsForLocalProjectNonInteractive.mockReturnValue(
      new Promise((resolve) => {
        resolveRefresh = resolve;
      })
    );
    const onAuthenticationChange = mocks.onDidChangeSessions.mock.calls[0][0];

    onAuthenticationChange();
    await flushPromises();
    await handle.dispose();
    handle = undefined;
    resolveRefresh({
      accessToken: 'Bearer stale-token',
      enabled: true,
      resourceGroupName: 'resource-group',
      subscriptionId: 'subscription-id',
    });
    await flushPromises();

    expect(languageClient.sendNotification).not.toHaveBeenCalled();
    for (const watcherResult of mocks.createFileSystemWatcher.mock.results) {
      expect(watcherResult.value.dispose).toHaveBeenCalledOnce();
    }
    expect(mocks.onDidChangeSessions.mock.results[0].value.dispose).toHaveBeenCalledOnce();
  });

  it('disposes remaining resources and the raw client when one extension disposable fails', async () => {
    const languageClient = createClient();
    mocks.languageClient.mockReturnValue(languageClient);
    handle = await createLogicAppsLanguageClient({} as any, projectPath, workspaceFolder);
    const fileSystemWatcher = mocks.createFileSystemWatcher.mock.results[0].value;
    fileSystemWatcher.dispose.mockImplementation(() => {
      throw new Error('watcher disposal failed');
    });

    await expect(handle.dispose()).resolves.toBeUndefined();
    handle = undefined;

    expect(mocks.createFileSystemWatcher.mock.results[1].value.dispose).toHaveBeenCalledOnce();
    expect(mocks.createFileSystemWatcher.mock.results[2].value.dispose).toHaveBeenCalledOnce();
    expect(mocks.onDidChangeSessions.mock.results[0].value.dispose).toHaveBeenCalledOnce();
    expect(languageClient.dispose).toHaveBeenCalledOnce();
    expect(mocks.appendLog).toHaveBeenCalledWith(expect.stringContaining('watcher disposal failed'));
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
    const localSettingsWatcher = mocks.createFileSystemWatcher.mock.results[2].value;
    expect(localSettingsWatcher.onDidChange.mock.results[0].value.dispose).toHaveBeenCalledOnce();
    expect(localSettingsWatcher.onDidCreate.mock.results[0].value.dispose).toHaveBeenCalledOnce();
    expect(localSettingsWatcher.onDidDelete.mock.results[0].value.dispose).toHaveBeenCalledOnce();
    expect(mocks.onDidChangeSessions.mock.results[0].value.dispose).toHaveBeenCalledOnce();
    expect(languageClient.dispose).toHaveBeenCalledOnce();
  });
});
