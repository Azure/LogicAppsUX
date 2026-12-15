import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import path from 'path';
import type { WorkspaceFolder } from 'vscode';
import { extensionCommand } from '../../../constants';
import { ext } from '../../../extensionVariables';
import { logicAppsLanguageClients } from '../languageClient';

const mocks = vi.hoisted(() => ({
  appendLog: vi.fn(),
  createFileSystemWatcher: vi.fn(),
  getAzureConnectorDetailsForLocalProject: vi.fn(),
  getGlobalSetting: vi.fn(),
  getWorkspaceFolder: vi.fn(),
  isTelemetryEnabled: vi.fn(),
  languageClient: vi.fn(),
  pathExists: vi.fn(),
  readFile: vi.fn(),
  resolveSdkFromProject: vi.fn(),
  restoreSdkForProject: vi.fn(),
  showErrorMessage: vi.fn(),
  showWarningMessage: vi.fn(),
  getDotNetCommand: vi.fn(),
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
  Uri: {
    file: (fsPath: string) => ({ fsPath }),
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

vi.mock('../../utils/dotnet/dotnet', () => ({
  getDotNetCommand: mocks.getDotNetCommand,
}));

vi.mock('fs-extra', () => ({
  pathExists: mocks.pathExists,
  readFile: mocks.readFile,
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

describe('Logic Apps language clients', () => {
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

  const setWorkspaceFolders = (folders: WorkspaceFolder[]) => {
    mocks.getWorkspaceFolder.mockImplementation((uri: { fsPath: string }) => {
      return [...folders]
        .sort((left, right) => right.uri.fsPath.length - left.uri.fsPath.length)
        .find((folder) => {
          const relativePath = path.relative(folder.uri.fsPath, uri.fsPath);
          return (
            relativePath === '' || (!relativePath.startsWith(`..${path.sep}`) && relativePath !== '..' && !path.isAbsolute(relativePath))
          );
        });
    });
  };

  const flushPromises = async () => {
    await new Promise<void>((resolve) => setImmediate(resolve));
    await new Promise<void>((resolve) => setImmediate(resolve));
  };

  beforeEach(() => {
    delete process.env.LSP_WAIT_FOR_DEBUGGER;
    vi.clearAllMocks();
    mocks.createFileSystemWatcher.mockImplementation(createWatcher);
    setWorkspaceFolders([workspaceFolder]);
    mocks.getGlobalSetting.mockReturnValue(dependenciesPath);
    mocks.isTelemetryEnabled.mockReturnValue(true);
    mocks.languageClient.mockImplementation(createClient);
    mocks.pathExists.mockResolvedValue(false);
    mocks.readFile.mockResolvedValue('{}');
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
    await logicAppsLanguageClients.dispose();
    delete process.env.LSP_WAIT_FOR_DEBUGGER;
  });

  it('does not start when the project SDK package has not been restored', async () => {
    mocks.pathExists.mockImplementation(async (filePath: string) => filePath === lspServerPath);
    mocks.resolveSdkFromProject.mockResolvedValue(undefined);

    await logicAppsLanguageClients.reconcile([projectPath], [projectPath]);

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
    mocks.pathExists.mockImplementation(async (filePath: string) => filePath === lspServerPath);

    await logicAppsLanguageClients.reconcile([projectPath], [projectPath]);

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
    expect(clientOptions.middleware.sendRequest).toBeUndefined();
    expect(clientOptions.middleware.sendNotification).toBeUndefined();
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
    setWorkspaceFolders([workspaceFolderWithGlobCharacters]);
    mocks.pathExists.mockImplementation(async (filePath: string) => filePath === lspServerPath);

    await logicAppsLanguageClients.reconcile([projectWithGlobCharacters], [projectWithGlobCharacters]);

    expect(mocks.languageClient.mock.calls[0][3].documentSelector).toEqual([
      {
        language: 'csharp',
        pattern: 'D:/work[[]space[]][{]a[}][?]/**/*.cs',
        scheme: 'file',
      },
    ]);
  });

  it('trusts only registered Logic Apps commands in hover Markdown', async () => {
    mocks.pathExists.mockImplementation(async (filePath: string) => filePath === lspServerPath);
    await logicAppsLanguageClients.reconcile([projectPath], [projectPath]);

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
    mocks.pathExists.mockImplementation(async (filePath: string) => filePath === lspServerPath);
    await logicAppsLanguageClients.reconcile([projectPath], [projectPath]);

    const connectionsWatcher = mocks.createFileSystemWatcher.mock.results[1].value;
    const onDelete = connectionsWatcher.onDidDelete.mock.calls[0][0];
    const onCreate = connectionsWatcher.onDidCreate.mock.calls[0][0];
    const onChange = connectionsWatcher.onDidChange.mock.calls[0][0];
    mocks.pathExists.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    mocks.readFile.mockResolvedValueOnce('{"managedApiConnections":{"one":{}}}');

    onDelete();
    onCreate();
    await flushPromises();

    expect(languageClient.sendNotification.mock.calls).toEqual([
      ['custom/updateConnections', null],
      ['custom/updateConnections', { managedApiConnections: { one: {} } }],
    ]);

    mocks.pathExists.mockResolvedValueOnce(true);
    mocks.readFile.mockResolvedValueOnce('{ invalid json');
    onChange();
    await flushPromises();

    expect(languageClient.sendNotification).toHaveBeenCalledTimes(2);
    expect(mocks.showErrorMessage).toHaveBeenCalledWith(expect.stringContaining('Failed to load connections.json'));
  });

  it('reports duplicate projects in one workspace folder and starts valid sibling folders', async () => {
    const duplicateProject = 'D:\\workspace-a\\logic-app-two';
    const secondWorkspaceFolder: WorkspaceFolder = {
      index: 1,
      name: 'workspace-b',
      uri: { fsPath: 'D:\\workspace-b' } as any,
    };
    const secondProject = 'D:\\workspace-b\\logic-app';
    setWorkspaceFolders([workspaceFolder, secondWorkspaceFolder]);
    mocks.pathExists.mockImplementation(async (filePath: string) => filePath === lspServerPath);

    await logicAppsLanguageClients.reconcile(
      [projectPath, duplicateProject, secondProject],
      [projectPath, duplicateProject, secondProject]
    );
    await logicAppsLanguageClients.reconcile(
      [projectPath, duplicateProject, secondProject],
      [projectPath, duplicateProject, secondProject]
    );

    expect(mocks.languageClient).toHaveBeenCalledOnce();
    expect(mocks.languageClient.mock.calls[0][3].workspaceFolder).toBe(secondWorkspaceFolder);
    expect(mocks.showWarningMessage).toHaveBeenCalledOnce();
    expect(mocks.showWarningMessage).toHaveBeenCalledWith(expect.stringContaining('D:\\workspace-a'));
    expect(mocks.showWarningMessage).toHaveBeenCalledWith(expect.stringContaining(projectPath));
    expect(mocks.showWarningMessage).toHaveBeenCalledWith(expect.stringContaining(duplicateProject));
  });

  it('routes metadata and notifications by workspace folder and disposes only a removed folder', async () => {
    const secondWorkspaceFolder: WorkspaceFolder = {
      index: 1,
      name: 'workspace-b',
      uri: { fsPath: 'D:\\workspace-b' } as any,
    };
    const secondProject = 'D:\\workspace-b\\logic-app';
    setWorkspaceFolders([workspaceFolder, secondWorkspaceFolder]);
    const firstClient = createClient();
    const secondClient = createClient();
    secondClient.sendRequest.mockResolvedValue({ workflowName: 'two', triggerName: 'trigger-two' });
    mocks.languageClient.mockReturnValueOnce(firstClient).mockReturnValueOnce(secondClient);
    mocks.pathExists.mockImplementation(async (filePath: string) => filePath === lspServerPath);

    await logicAppsLanguageClients.reconcile([projectPath, secondProject], [projectPath, secondProject]);
    expect(mocks.languageClient.mock.calls[0][3].documentSelector[0].pattern).toBe('D:/workspace-a/**/*.cs');
    expect(mocks.languageClient.mock.calls[1][3].documentSelector[0].pattern).toBe('D:/workspace-b/**/*.cs');
    expect(mocks.languageClient.mock.calls[0][3].documentSelector[0].pattern).not.toBe(
      mocks.languageClient.mock.calls[1][3].documentSelector[0].pattern
    );
    await logicAppsLanguageClients.getWorkflowMetadata(path.join(secondProject, 'Workflows.cs'));
    await logicAppsLanguageClients.sendNotification(secondProject, 'custom/updateApiConfig', { subscriptionId: 'two' });
    await logicAppsLanguageClients.reconcile([secondProject], [secondProject]);

    expect(secondClient.sendRequest).toHaveBeenCalledOnce();
    expect(firstClient.sendRequest).not.toHaveBeenCalled();
    expect(secondClient.sendNotification).toHaveBeenCalledWith('custom/updateApiConfig', { subscriptionId: 'two' });
    expect(firstClient.sendNotification).not.toHaveBeenCalled();
    expect(firstClient.dispose).toHaveBeenCalledOnce();
    expect(secondClient.dispose).not.toHaveBeenCalled();
  });

  it('queues notifications during initial start and delivers them in order', async () => {
    let resolveStart!: () => void;
    const languageClient = createClient();
    languageClient.start.mockReturnValue(
      new Promise<void>((resolve) => {
        resolveStart = resolve;
      })
    );
    mocks.languageClient.mockReturnValue(languageClient);
    mocks.pathExists.mockImplementation(async (filePath: string) => filePath === lspServerPath);

    const reconcilePromise = logicAppsLanguageClients.reconcile([projectPath], [projectPath]);
    const firstNotification = logicAppsLanguageClients.sendNotification(projectPath, 'custom/updateApiConfig', {
      subscriptionId: 'one',
    });
    const secondNotification = logicAppsLanguageClients.sendNotification(projectPath, 'custom/updateApiConfig', {
      subscriptionId: 'two',
    });
    await flushPromises();
    expect(languageClient.sendNotification).not.toHaveBeenCalled();

    resolveStart();
    await reconcilePromise;
    await Promise.all([firstNotification, secondNotification]);

    expect(languageClient.sendNotification.mock.calls).toEqual([
      ['custom/updateApiConfig', { subscriptionId: 'one' }],
      ['custom/updateApiConfig', { subscriptionId: 'two' }],
    ]);
  });

  it('keeps strict FIFO order when a notification arrives during queue draining', async () => {
    let resolveStart!: () => void;
    let resolveFirstNotification!: () => void;
    const languageClient = createClient();
    languageClient.start.mockReturnValue(
      new Promise<void>((resolve) => {
        resolveStart = resolve;
      })
    );
    languageClient.sendNotification
      .mockReturnValueOnce(
        new Promise<void>((resolve) => {
          resolveFirstNotification = resolve;
        })
      )
      .mockResolvedValue(undefined);
    mocks.languageClient.mockReturnValue(languageClient);
    mocks.pathExists.mockImplementation(async (filePath: string) => filePath === lspServerPath);

    const reconcilePromise = logicAppsLanguageClients.reconcile([projectPath], [projectPath]);
    const notificationA = logicAppsLanguageClients.sendNotification(projectPath, 'custom/updateApiConfig', {
      subscriptionId: 'A',
    });
    const notificationB = logicAppsLanguageClients.sendNotification(projectPath, 'custom/updateApiConfig', {
      subscriptionId: 'B',
    });
    await flushPromises();
    resolveStart();
    await flushPromises();
    expect(languageClient.sendNotification).toHaveBeenCalledTimes(1);

    const notificationC = logicAppsLanguageClients.sendNotification(projectPath, 'custom/updateApiConfig', {
      subscriptionId: 'C',
    });
    expect(languageClient.sendNotification).toHaveBeenCalledTimes(1);

    resolveFirstNotification();
    await reconcilePromise;
    await Promise.all([notificationA, notificationB, notificationC]);

    expect(languageClient.sendNotification.mock.calls).toEqual([
      ['custom/updateApiConfig', { subscriptionId: 'A' }],
      ['custom/updateApiConfig', { subscriptionId: 'B' }],
      ['custom/updateApiConfig', { subscriptionId: 'C' }],
    ]);
  });

  it('queues notifications during an installer-style stop and delivers them after restart', async () => {
    let resolveDispose!: () => void;
    const initialClient = createClient();
    initialClient.dispose.mockReturnValue(
      new Promise<void>((resolve) => {
        resolveDispose = resolve;
      })
    );
    const restartedClient = createClient();
    mocks.languageClient.mockReturnValueOnce(initialClient).mockReturnValueOnce(restartedClient);
    mocks.pathExists.mockImplementation(async (filePath: string) => filePath === lspServerPath);
    await logicAppsLanguageClients.reconcile([projectPath], [projectPath]);

    const stopPromise = logicAppsLanguageClients.stopAll();
    await flushPromises();
    const notification = logicAppsLanguageClients.sendNotification(projectPath, 'custom/updateApiConfig', {
      subscriptionId: 'after-restart',
    });
    expect(initialClient.sendNotification).not.toHaveBeenCalled();

    resolveDispose();
    await stopPromise;
    await logicAppsLanguageClients.restartDesiredClients();
    await notification;

    expect(restartedClient.sendNotification).toHaveBeenCalledWith('custom/updateApiConfig', {
      subscriptionId: 'after-restart',
    });
  });

  it('rejects queued notifications after a failed start without replaying them on retry', async () => {
    const failedClient = createClient();
    failedClient.start.mockRejectedValue(new Error('startup failed'));
    const retryClient = createClient();
    mocks.languageClient.mockReturnValueOnce(failedClient).mockReturnValueOnce(retryClient);
    mocks.pathExists.mockImplementation(async (filePath: string) => filePath === lspServerPath);

    const reconciliation = logicAppsLanguageClients.reconcile([projectPath], [projectPath]);
    const notification = logicAppsLanguageClients.sendNotification(projectPath, 'custom/updateApiConfig', {
      subscriptionId: 'stale',
    });
    const notificationExpectation = expect(notification).rejects.toThrow('failed to start');

    await expect(reconciliation).rejects.toThrow('startup failed');
    await notificationExpectation;
    await logicAppsLanguageClients.reconcile([projectPath], [projectPath]);

    expect(retryClient.sendNotification).not.toHaveBeenCalled();
  });

  it('attempts later folders after a failed start and retries the failed folder', async () => {
    const secondWorkspaceFolder: WorkspaceFolder = {
      index: 1,
      name: 'workspace-b',
      uri: { fsPath: 'D:\\workspace-b' } as any,
    };
    const secondProject = 'D:\\workspace-b\\logic-app';
    setWorkspaceFolders([workspaceFolder, secondWorkspaceFolder]);
    const failedClient = createClient();
    failedClient.start.mockRejectedValue(new Error('startup failed'));
    const secondClient = createClient();
    const retryClient = createClient();
    mocks.languageClient.mockReturnValueOnce(failedClient).mockReturnValueOnce(secondClient).mockReturnValueOnce(retryClient);
    mocks.pathExists.mockImplementation(async (filePath: string) => filePath === lspServerPath);

    await expect(logicAppsLanguageClients.reconcile([projectPath, secondProject], [projectPath, secondProject])).rejects.toThrow(
      'startup failed'
    );
    const failedFileWatcher = mocks.createFileSystemWatcher.mock.results[0].value;
    const failedConnectionsWatcher = mocks.createFileSystemWatcher.mock.results[1].value;
    expect(failedFileWatcher.dispose).toHaveBeenCalledOnce();
    expect(failedConnectionsWatcher.dispose).toHaveBeenCalledOnce();
    expect(failedConnectionsWatcher.onDidChange.mock.results[0].value.dispose).toHaveBeenCalledOnce();
    expect(failedConnectionsWatcher.onDidCreate.mock.results[0].value.dispose).toHaveBeenCalledOnce();
    expect(failedConnectionsWatcher.onDidDelete.mock.results[0].value.dispose).toHaveBeenCalledOnce();
    expect(secondClient.start).toHaveBeenCalledOnce();

    await logicAppsLanguageClients.reconcile([projectPath, secondProject], [projectPath, secondProject]);

    expect(failedClient.dispose).toHaveBeenCalledOnce();
    expect(retryClient.start).toHaveBeenCalledOnce();
    expect(mocks.languageClient).toHaveBeenCalledTimes(3);
  });

  it('retains a client for retry when disposal fails', async () => {
    const languageClient = createClient();
    languageClient.dispose.mockRejectedValueOnce(new Error('shutdown timed out')).mockResolvedValueOnce(undefined);
    mocks.languageClient.mockReturnValue(languageClient);
    mocks.pathExists.mockImplementation(async (filePath: string) => filePath === lspServerPath);
    await logicAppsLanguageClients.reconcile([projectPath], [projectPath]);

    await expect(logicAppsLanguageClients.reconcile([], [])).rejects.toThrow('shutdown timed out');
    await logicAppsLanguageClients.reconcile([], []);

    expect(languageClient.dispose).toHaveBeenCalledTimes(2);
  });

  it('stops every client and is a no-op when repeated', async () => {
    const secondWorkspaceFolder: WorkspaceFolder = {
      index: 1,
      name: 'workspace-b',
      uri: { fsPath: 'D:\\workspace-b' } as any,
    };
    const secondProject = 'D:\\workspace-b\\logic-app';
    setWorkspaceFolders([workspaceFolder, secondWorkspaceFolder]);
    const firstClient = createClient();
    const secondClient = createClient();
    mocks.languageClient.mockReturnValueOnce(firstClient).mockReturnValueOnce(secondClient);
    mocks.pathExists.mockImplementation(async (filePath: string) => filePath === lspServerPath);
    await logicAppsLanguageClients.reconcile([projectPath, secondProject], [projectPath, secondProject]);

    await logicAppsLanguageClients.stopAll();
    await logicAppsLanguageClients.stopAll();

    expect(firstClient.dispose).toHaveBeenCalledOnce();
    expect(secondClient.dispose).toHaveBeenCalledOnce();
    for (const watcherResult of mocks.createFileSystemWatcher.mock.results) {
      expect(watcherResult.value.dispose).toHaveBeenCalledOnce();
    }
  });

  it('reports one failed disposal without preventing other clients from stopping', async () => {
    const secondWorkspaceFolder: WorkspaceFolder = {
      index: 1,
      name: 'workspace-b',
      uri: { fsPath: 'D:\\workspace-b' } as any,
    };
    const secondProject = 'D:\\workspace-b\\logic-app';
    setWorkspaceFolders([workspaceFolder, secondWorkspaceFolder]);
    const firstClient = createClient();
    firstClient.dispose.mockRejectedValueOnce(new Error('shutdown failed')).mockResolvedValueOnce(undefined);
    const secondClient = createClient();
    mocks.languageClient.mockReturnValueOnce(firstClient).mockReturnValueOnce(secondClient);
    mocks.pathExists.mockImplementation(async (filePath: string) => filePath === lspServerPath);
    await logicAppsLanguageClients.reconcile([projectPath, secondProject], [projectPath, secondProject]);

    await expect(logicAppsLanguageClients.stopAll()).rejects.toThrow('shutdown failed');

    expect(firstClient.dispose).toHaveBeenCalledOnce();
    expect(secondClient.dispose).toHaveBeenCalledOnce();
    await logicAppsLanguageClients.stopAll();
  });
});
