import { extensionContext, logicAppsStandardExtensionId } from '../../../constants';
import { ProjectType } from '@microsoft/vscode-extension-logic-apps';
import * as vscode from 'vscode';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getExtensionVersion, initializeCustomExtensionContext, updateLogicAppsContext } from '../extension';
import { detectProjectType } from '../project';
import { getWorkspaceCustomCodeFunctionsProjectRoots, getWorkspaceLogicAppRoots } from '../workspace';

vi.mock('../workspace', () => ({
  getWorkspaceLogicAppRoots: vi.fn().mockResolvedValue([]),
  getWorkspaceCustomCodeFunctionsProjectRoots: vi.fn().mockResolvedValue([]),
}));

vi.mock('../project', () => ({
  detectProjectType: vi.fn(),
}));

describe('extension utilities', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (vscode as any).extensions = {
      getExtension: vi.fn(),
    };
    (vscode.workspace as any).workspaceFolders = [];
    (vscode.workspace as any).findFiles = vi.fn().mockResolvedValue([]);
    (vscode.workspace as any).openTextDocument = vi.fn();
    vi.mocked(getWorkspaceLogicAppRoots).mockResolvedValue([]);
    vi.mocked(getWorkspaceCustomCodeFunctionsProjectRoots).mockResolvedValue([]);
    vi.mocked(detectProjectType).mockResolvedValue(ProjectType.logicApp);
  });

  it('returns the installed extension version when package metadata is available', () => {
    (vscode.extensions.getExtension as any).mockImplementation((id: string) =>
      id === logicAppsStandardExtensionId ? { packageJSON: { version: '5.110.0' } } : undefined
    );

    expect(getExtensionVersion()).toBe('5.110.0');
  });

  it('initializes data mapper context values', () => {
    initializeCustomExtensionContext();

    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
      'setContext',
      extensionContext.dataMapSupportedDataMapDefinitionFileExts,
      expect.any(Array)
    );
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('setContext', extensionContext.dataMapSupportedFileExts, expect.any(Array));
  });

  it('updates project context when a Logic Apps project is present', async () => {
    const projectPath = 'D:\\workspace\\Project';
    (vscode.workspace as any).workspaceFolders = [{ uri: { fsPath: 'D:\\workspace' } }];
    vi.mocked(getWorkspaceLogicAppRoots).mockResolvedValue([projectPath]);

    await updateLogicAppsContext();

    expect(getWorkspaceLogicAppRoots).toHaveBeenCalledOnce();
    expect(detectProjectType).toHaveBeenCalledOnce();
    expect(detectProjectType).toHaveBeenCalledWith(projectPath);
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('setContext', 'azureLogicAppsStandard.hasProject', true);
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('setContext', extensionContext.customCodeEligibleLogicAppFolders, [
      vscode.Uri.file(projectPath).fsPath,
    ]);
  });

  it('derives project-scoped contexts from one classification pass', async () => {
    const codelessProject = 'D:\\workspace\\Codeless';
    const codefulProject = 'D:\\workspace\\Codeful';
    const customCodeProject = 'D:\\workspace\\CustomCode';
    const functionsProject = 'D:\\workspace\\CustomCodeFunctions';
    (vscode.workspace as any).workspaceFolders = [{ uri: { fsPath: 'D:\\workspace' } }];
    vi.mocked(getWorkspaceLogicAppRoots).mockResolvedValue([codelessProject, codefulProject, customCodeProject]);
    vi.mocked(getWorkspaceCustomCodeFunctionsProjectRoots).mockResolvedValue([functionsProject]);
    vi.mocked(detectProjectType).mockImplementation(async (projectPath) => {
      if (projectPath === codefulProject) {
        return ProjectType.codeful;
      }
      if (projectPath === customCodeProject) {
        return ProjectType.customCode;
      }
      return ProjectType.logicApp;
    });

    await updateLogicAppsContext();

    expect(getWorkspaceLogicAppRoots).toHaveBeenCalledOnce();
    expect(detectProjectType).toHaveBeenCalledTimes(3);
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('setContext', extensionContext.codefulLogicAppFolders, [
      vscode.Uri.file(codefulProject).fsPath,
    ]);
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('setContext', extensionContext.customCodeFunctionsFolders, [
      functionsProject,
    ]);
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('setContext', extensionContext.customCodeEligibleLogicAppFolders, [
      vscode.Uri.file(codelessProject).fsPath,
    ]);
  });

  it('clears codeful Logic App project context when no workspace is open', async () => {
    await updateLogicAppsContext();

    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('setContext', extensionContext.codefulLogicAppFolders, []);
    expect(getWorkspaceLogicAppRoots).not.toHaveBeenCalled();
    expect(detectProjectType).not.toHaveBeenCalled();
  });

  it('refreshes project contexts when workflow and project markers change', async () => {
    const watcher = {
      onDidCreate: vi.fn().mockReturnValue({ dispose: vi.fn() }),
      onDidChange: vi.fn().mockReturnValue({ dispose: vi.fn() }),
      onDidDelete: vi.fn().mockReturnValue({ dispose: vi.fn() }),
      dispose: vi.fn(),
    };
    (vscode.workspace as any).createFileSystemWatcher = vi.fn().mockReturnValue(watcher);
    const context = { subscriptions: [] } as unknown as vscode.ExtensionContext;
    initializeCustomExtensionContext(context);
    expect(vscode.workspace.createFileSystemWatcher).toHaveBeenCalledWith('**/{workflow.json,*.csproj}');
    expect(context.subscriptions).toHaveLength(4);
    for (const event of [watcher.onDidCreate, watcher.onDidChange, watcher.onDidDelete]) {
      await event.mock.calls[0][0]();
      expect(vscode.commands.executeCommand).toHaveBeenCalledWith('setContext', extensionContext.logicAppProjectFolders, []);
    }
  });

  it('scopes commands to all Logic App project paths independently of workspace order', async () => {
    (vscode.workspace as any).workspaceFolders = [{ uri: vscode.Uri.file('D:\\maps') }, { uri: vscode.Uri.file('D:\\apps') }];
    vi.mocked(getWorkspaceLogicAppRoots).mockResolvedValue(['D:\\apps\\Orders', 'D:\\other\\Orders']);
    await updateLogicAppsContext();
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('setContext', extensionContext.logicAppProjectFolders, [
      vscode.Uri.file('D:\\apps\\Orders').fsPath,
      vscode.Uri.file('D:\\other\\Orders').fsPath,
    ]);
  });

  it('clears every project context when the last workspace folder closes', async () => {
    await updateLogicAppsContext();
    for (const key of [
      extensionContext.logicAppProjectFolders,
      extensionContext.codefulLogicAppFolders,
      extensionContext.customCodeFunctionsFolders,
      extensionContext.customCodeEligibleLogicAppFolders,
    ]) {
      expect(vscode.commands.executeCommand).toHaveBeenCalledWith('setContext', key, []);
    }
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('setContext', extensionContext.hasProject, false);
  });

  it('does not restore stale project paths after a newer refresh completes', async () => {
    (vscode.workspace as any).workspaceFolders = [{ uri: vscode.Uri.file('D:\\apps') }];
    let resolveRoots: (roots: string[]) => void;
    vi.mocked(getWorkspaceLogicAppRoots).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRoots = resolve;
        })
    );
    vi.mocked(getWorkspaceCustomCodeFunctionsProjectRoots).mockResolvedValue([]);
    const pending = updateLogicAppsContext();
    (vscode.workspace as any).workspaceFolders = [];
    await updateLogicAppsContext();
    resolveRoots(['D:\\apps']);
    await pending;
    expect(vscode.commands.executeCommand).not.toHaveBeenCalledWith('setContext', extensionContext.hasProject, true);
  });
});
