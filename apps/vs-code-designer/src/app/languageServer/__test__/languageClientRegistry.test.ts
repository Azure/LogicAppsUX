import path from 'path';
import type { WorkspaceFolder } from 'vscode';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LogicAppsLanguageClient } from '../languageClient';
import { LogicAppsLanguageClientRegistry } from '../languageClientRegistry';

const mocks = vi.hoisted(() => ({
  appendLog: vi.fn(),
  createLogicAppsLanguageClient: vi.fn(),
  getContainingWorkspaceFolder: vi.fn(),
}));

vi.mock('@microsoft/vscode-azext-utils', () => ({
  callWithTelemetryAndErrorHandling: vi.fn(
    async (_eventName: string, callback: (context: { errorHandling: { rethrow: boolean } }) => Promise<void>) => {
      const context = { errorHandling: { rethrow: false } };
      try {
        await callback(context);
      } catch (error) {
        if (context.errorHandling.rethrow) {
          throw error;
        }
      }
    }
  ),
}));

vi.mock('../../utils/workspace', () => ({
  getContainingWorkspaceFolder: mocks.getContainingWorkspaceFolder,
}));

vi.mock('../languageClient', () => ({
  createLogicAppsLanguageClient: mocks.createLogicAppsLanguageClient,
}));

vi.mock('../../../extensionVariables', () => ({
  ext: {
    outputChannel: {
      appendLog: mocks.appendLog,
    },
  },
}));

vi.mock('../../../localize', () => ({
  localize: (_key: string, message: string, ...args: unknown[]) =>
    message.replace(/{(\d+)}/g, (_match, index) => String(args[Number(index)] ?? '')),
}));

describe('Logic Apps language client registry', () => {
  let logicAppsLanguageClients: LogicAppsLanguageClientRegistry;
  const workspacePath = path.resolve('workspace-a');
  const projectPath = path.join(workspacePath, 'logic-app');
  const workspaceFolder: WorkspaceFolder = {
    index: 0,
    name: 'workspace-a',
    uri: { fsPath: workspacePath } as any,
  };

  const createHandle = (projectRoot = projectPath): LogicAppsLanguageClient =>
    ({
      dispose: vi.fn().mockResolvedValue(undefined),
      projectRoot,
      sendRequest: vi.fn().mockResolvedValue({ workflows: [] }),
    }) as unknown as LogicAppsLanguageClient;

  const setWorkspaceFolders = (folders: WorkspaceFolder[]) => {
    mocks.getContainingWorkspaceFolder.mockImplementation((fsPath: string) => {
      return [...folders]
        .sort((left, right) => right.uri.fsPath.length - left.uri.fsPath.length)
        .find((folder) => {
          const relativePath = path.relative(folder.uri.fsPath, fsPath);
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
    vi.clearAllMocks();
    logicAppsLanguageClients = new LogicAppsLanguageClientRegistry();
    setWorkspaceFolders([workspaceFolder]);
    mocks.createLogicAppsLanguageClient.mockImplementation(async (_context, projectRoot: string) => createHandle(projectRoot));
  });

  afterEach(async () => {
    await logicAppsLanguageClients.dispose();
  });

  it('disposes only a removed workspace folder client', async () => {
    const secondWorkspacePath = path.resolve('workspace-b');
    const secondWorkspaceFolder: WorkspaceFolder = {
      index: 1,
      name: 'workspace-b',
      uri: { fsPath: secondWorkspacePath } as any,
    };
    const secondProject = path.join(secondWorkspacePath, 'logic-app');
    setWorkspaceFolders([workspaceFolder, secondWorkspaceFolder]);
    const firstClient = createHandle();
    const secondClient = createHandle(secondProject);
    mocks.createLogicAppsLanguageClient.mockResolvedValueOnce(firstClient).mockResolvedValueOnce(secondClient);

    await logicAppsLanguageClients.reconcile([projectPath, secondProject]);
    await logicAppsLanguageClients.reconcile([secondProject]);

    expect(firstClient.dispose).toHaveBeenCalledOnce();
    expect(secondClient.dispose).not.toHaveBeenCalled();
  });

  it('starts later workspace folders while an earlier client start is still pending', async () => {
    const secondWorkspacePath = path.resolve('workspace-b');
    const secondWorkspaceFolder: WorkspaceFolder = {
      index: 1,
      name: 'workspace-b',
      uri: { fsPath: secondWorkspacePath } as any,
    };
    const secondProject = path.join(secondWorkspacePath, 'logic-app');
    setWorkspaceFolders([workspaceFolder, secondWorkspaceFolder]);
    let resolveFirstStart!: (client: LogicAppsLanguageClient) => void;
    const firstStart = new Promise<LogicAppsLanguageClient>((resolve) => {
      resolveFirstStart = resolve;
    });
    const firstClient = createHandle();
    const secondClient = createHandle(secondProject);
    mocks.createLogicAppsLanguageClient.mockImplementation(async (_context, requestedProjectRoot: string) => {
      if (requestedProjectRoot === projectPath) {
        return await firstStart;
      }
      return secondClient;
    });

    const reconciliation = logicAppsLanguageClients.reconcile([projectPath, secondProject]);
    await flushPromises();

    expect(mocks.createLogicAppsLanguageClient).toHaveBeenCalledTimes(2);

    resolveFirstStart(firstClient);
    await reconciliation;
  });

  it('waits for an in-flight start and stops that client before server replacement begins', async () => {
    let resolveStart!: (client: LogicAppsLanguageClient) => void;
    const initialClient = createHandle();
    const restartedClient = createHandle();
    mocks.createLogicAppsLanguageClient
      .mockReturnValueOnce(
        new Promise<LogicAppsLanguageClient>((resolve) => {
          resolveStart = resolve;
        })
      )
      .mockResolvedValueOnce(restartedClient);

    const reconciliation = logicAppsLanguageClients.reconcile([projectPath]);
    await flushPromises();
    const stop = logicAppsLanguageClients.stopAll();
    await flushPromises();
    expect(initialClient.dispose).not.toHaveBeenCalled();

    resolveStart(initialClient);
    await reconciliation;
    await stop;

    expect(initialClient.dispose).toHaveBeenCalledOnce();
    expect(mocks.createLogicAppsLanguageClient).toHaveBeenCalledOnce();

    await logicAppsLanguageClients.startAll();
    expect(mocks.createLogicAppsLanguageClient).toHaveBeenCalledTimes(2);
  });

  it('defers reconciliation until clients are started again', async () => {
    const initialClient = createHandle();
    const restartedClient = createHandle();
    mocks.createLogicAppsLanguageClient.mockResolvedValueOnce(initialClient).mockResolvedValueOnce(restartedClient);
    await logicAppsLanguageClients.reconcile([projectPath]);
    await logicAppsLanguageClients.stopAll();

    await logicAppsLanguageClients.reconcile([projectPath]);

    expect(mocks.createLogicAppsLanguageClient).toHaveBeenCalledOnce();

    await logicAppsLanguageClients.startAll();

    expect(mocks.createLogicAppsLanguageClient).toHaveBeenCalledTimes(2);
  });

  it('uses the latest desired projects when clients are started again', async () => {
    const initialClient = createHandle();
    mocks.createLogicAppsLanguageClient.mockResolvedValue(initialClient);
    await logicAppsLanguageClients.reconcile([projectPath]);
    await logicAppsLanguageClients.stopAll();

    await logicAppsLanguageClients.reconcile([]);
    await logicAppsLanguageClients.startAll();

    expect(mocks.createLogicAppsLanguageClient).toHaveBeenCalledOnce();
    expect(initialClient.dispose).toHaveBeenCalledOnce();
  });

  it('keeps starts blocked until startAll is called', async () => {
    const initialClient = createHandle();
    mocks.createLogicAppsLanguageClient.mockResolvedValue(initialClient);
    await logicAppsLanguageClients.reconcile([projectPath]);
    await logicAppsLanguageClients.stopAll();
    await logicAppsLanguageClients.reconcile([projectPath]);

    expect(mocks.createLogicAppsLanguageClient).toHaveBeenCalledOnce();
  });

  it('stops and removes a client after a fatal client error', async () => {
    const languageClient = createHandle();
    let reportFatalError!: () => Promise<void>;
    mocks.createLogicAppsLanguageClient.mockImplementation(async (_context, _projectRoot, _workspaceFolder, onFatalError) => {
      reportFatalError = onFatalError;
      return languageClient;
    });

    await logicAppsLanguageClients.reconcile([projectPath]);

    await reportFatalError();

    expect(languageClient.dispose).toHaveBeenCalledOnce();
    expect(mocks.createLogicAppsLanguageClient).toHaveBeenCalledOnce();
  });

  it('returns the client for the project containing a document', async () => {
    const languageClient = createHandle();
    mocks.createLogicAppsLanguageClient.mockResolvedValue(languageClient);
    await logicAppsLanguageClients.reconcile([projectPath]);
    const documentPath = path.join(projectPath, 'Workflows.cs');

    expect(logicAppsLanguageClients.getClientForDocument(documentPath)).toBe(languageClient);
  });

  it('attempts later folders after a failed start and retries the failed folder', async () => {
    const secondWorkspacePath = path.resolve('workspace-b');
    const secondWorkspaceFolder: WorkspaceFolder = {
      index: 1,
      name: 'workspace-b',
      uri: { fsPath: secondWorkspacePath } as any,
    };
    const secondProject = path.join(secondWorkspacePath, 'logic-app');
    setWorkspaceFolders([workspaceFolder, secondWorkspaceFolder]);
    const secondClient = createHandle(secondProject);
    const retryClient = createHandle();
    mocks.createLogicAppsLanguageClient
      .mockRejectedValueOnce(new Error('startup failed'))
      .mockResolvedValueOnce(secondClient)
      .mockResolvedValueOnce(retryClient);

    await expect(logicAppsLanguageClients.reconcile([projectPath, secondProject])).rejects.toThrow('startup failed');
    expect(secondClient.dispose).not.toHaveBeenCalled();

    await logicAppsLanguageClients.reconcile([projectPath, secondProject]);

    expect(mocks.createLogicAppsLanguageClient).toHaveBeenCalledTimes(3);
  });

  it('retains a client for retry when disposal fails', async () => {
    const languageClient = createHandle();
    vi.mocked(languageClient.dispose).mockRejectedValueOnce(new Error('shutdown timed out')).mockResolvedValueOnce(undefined);
    mocks.createLogicAppsLanguageClient.mockResolvedValue(languageClient);
    await logicAppsLanguageClients.reconcile([projectPath]);

    await expect(logicAppsLanguageClients.reconcile([])).rejects.toThrow('shutdown timed out');
    await logicAppsLanguageClients.reconcile([]);

    expect(languageClient.dispose).toHaveBeenCalledTimes(2);
  });

  it('stops every client and is a no-op when repeated', async () => {
    const secondWorkspacePath = path.resolve('workspace-b');
    const secondWorkspaceFolder: WorkspaceFolder = {
      index: 1,
      name: 'workspace-b',
      uri: { fsPath: secondWorkspacePath } as any,
    };
    const secondProject = path.join(secondWorkspacePath, 'logic-app');
    setWorkspaceFolders([workspaceFolder, secondWorkspaceFolder]);
    const firstClient = createHandle();
    const secondClient = createHandle(secondProject);
    mocks.createLogicAppsLanguageClient.mockResolvedValueOnce(firstClient).mockResolvedValueOnce(secondClient);
    await logicAppsLanguageClients.reconcile([projectPath, secondProject]);

    await logicAppsLanguageClients.stopAll();
    await logicAppsLanguageClients.stopAll();

    expect(firstClient.dispose).toHaveBeenCalledOnce();
    expect(secondClient.dispose).toHaveBeenCalledOnce();
  });

  it('reports one failed disposal without preventing other clients from stopping', async () => {
    const secondWorkspacePath = path.resolve('workspace-b');
    const secondWorkspaceFolder: WorkspaceFolder = {
      index: 1,
      name: 'workspace-b',
      uri: { fsPath: secondWorkspacePath } as any,
    };
    const secondProject = path.join(secondWorkspacePath, 'logic-app');
    setWorkspaceFolders([workspaceFolder, secondWorkspaceFolder]);
    const firstClient = createHandle();
    vi.mocked(firstClient.dispose).mockRejectedValueOnce(new Error('shutdown failed')).mockResolvedValueOnce(undefined);
    const secondClient = createHandle(secondProject);
    mocks.createLogicAppsLanguageClient.mockResolvedValueOnce(firstClient).mockResolvedValueOnce(secondClient);
    await logicAppsLanguageClients.reconcile([projectPath, secondProject]);

    await expect(logicAppsLanguageClients.stopAll()).rejects.toThrow('shutdown failed');

    expect(firstClient.dispose).toHaveBeenCalledOnce();
    expect(secondClient.dispose).toHaveBeenCalledOnce();
    await logicAppsLanguageClients.stopAll();
  });
});
