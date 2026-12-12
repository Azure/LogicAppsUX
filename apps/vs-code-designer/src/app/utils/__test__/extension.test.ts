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
      projectPath,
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
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('setContext', extensionContext.codefulLogicAppFolders, [codefulProject]);
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('setContext', extensionContext.customCodeFunctionsFolders, [
      functionsProject,
    ]);
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('setContext', extensionContext.customCodeEligibleLogicAppFolders, [
      codelessProject,
    ]);
  });

  it('clears codeful Logic App project context when no workspace is open', async () => {
    await updateLogicAppsContext();

    expect(vscode.commands.executeCommand).toHaveBeenCalledWith('setContext', extensionContext.codefulLogicAppFolders, []);
    expect(getWorkspaceLogicAppRoots).not.toHaveBeenCalled();
    expect(detectProjectType).not.toHaveBeenCalled();
  });
});
