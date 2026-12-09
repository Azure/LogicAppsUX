import type { IActionContext } from '@microsoft/vscode-azext-utils';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import { getEligibleLogicAppFoldersForCustomCode } from '../../../utils/customCodeUtils';
import { addProjectsToWorkspace } from '../../createNewCodeProject/CodeProjectBase/CreateLogicAppWorkspace';
import { createWorkspaceWebviewCommandHandler } from '../../shared/workspaceWebviewCommandHandler';
import { createProject } from '../createProject';

vi.mock('../../../utils/customCodeUtils', () => ({ getEligibleLogicAppFoldersForCustomCode: vi.fn() }));
vi.mock('../../createNewCodeProject/CodeProjectBase/CreateLogicAppWorkspace', () => ({ addProjectsToWorkspace: vi.fn() }));
vi.mock('../../shared/workspaceWebviewCommandHandler', () => ({ createWorkspaceWebviewCommandHandler: vi.fn() }));
vi.mock('../../createWorkspace/createWorkspace', () => ({ createWorkspace: vi.fn(), projectCreationTitles: {} }));

describe('createProject full workspace wizard', () => {
  const root = path.resolve('workspace');
  const host = path.resolve('existing-host');
  const data = { selectedProjects: { logicApp: false, customCode: true } };
  const workspaceFile = { ...vscode.Uri.file(path.join(root, 'Test.code-workspace')), scheme: 'file' };

  beforeEach(() => {
    vi.clearAllMocks();
    Object.assign(vscode.workspace, { workspaceFile });
  });

  afterEach(() => {
    Object.assign(vscode.workspace, { workspaceFile: undefined, workspaceFolders: [] });
  });

  const openWizard = async () => {
    await createProject({} as IActionContext);
    return vi.mocked(createWorkspaceWebviewCommandHandler).mock.lastCall[0];
  };

  it('uses the original folder for additional projects after VS Code promotes it to an untitled workspace', async () => {
    const untitledFile = { ...vscode.Uri.file(path.resolve('vscode-data', 'workspace.json')), scheme: 'untitled' };
    Object.assign(vscode.workspace, {
      workspaceFile: untitledFile,
      workspaceFolders: [{ uri: { ...vscode.Uri.file(root), scheme: 'file' }, name: 'Original', index: 0 }],
    });
    vi.mocked(getEligibleLogicAppFoldersForCustomCode).mockResolvedValue([host]);
    const wizard = await openWizard();
    expect(wizard.extraInitializeData).toMatchObject({ workspaceRootFolder: root });
    await wizard.createHandler(data);
    expect(addProjectsToWorkspace).toHaveBeenCalledWith(expect.anything(), data, root, untitledFile, host);
  });

  it.each(['file', 'untitled'])('targets the clicked root rather than the defaults in a %s workspace', async (scheme) => {
    const activeFile = { ...workspaceFile, scheme };
    const first = { ...vscode.Uri.file(path.join(root, 'first')), scheme: 'file' };
    const clicked = { ...vscode.Uri.file(path.resolve('other', 'second')), scheme: 'file' };
    Object.assign(vscode.workspace, {
      workspaceFile: activeFile,
      workspaceFolders: [
        { uri: first, name: 'First', index: 0 },
        { uri: clicked, name: 'Second', index: 1 },
      ],
    });
    vi.mocked(getEligibleLogicAppFoldersForCustomCode).mockResolvedValue([host]);
    const defaultWizard = await openWizard();

    await createProject({} as IActionContext, undefined, clicked);
    const wizard = vi.mocked(createWorkspaceWebviewCommandHandler).mock.lastCall[0];
    expect(wizard.extraInitializeData).toMatchObject({ workspaceRootFolder: clicked.fsPath });
    expect(wizard.panelCacheKey).not.toBe(defaultWizard.panelCacheKey);
    await wizard.createHandler(data);
    expect(addProjectsToWorkspace).toHaveBeenCalledWith(expect.anything(), data, clicked.fsPath, activeFile, host);
  });

  it('does not fall back to another root when the clicked folder is no longer in the workspace', async () => {
    const clicked = { ...vscode.Uri.file(path.resolve('removed-root')), scheme: 'file' };
    await expect(createProject({} as IActionContext, undefined, clicked)).rejects.toThrow('requires a local workspace');
    expect(createWorkspaceWebviewCommandHandler).not.toHaveBeenCalled();
  });

  it('refuses Custom Code-only submission when no existing host is available', async () => {
    vi.mocked(getEligibleLogicAppFoldersForCustomCode).mockResolvedValue([]);
    const wizard = await openWizard();
    expect(wizard.extraInitializeData).toMatchObject({ hasExistingLogicApp: false });
    await expect(wizard.createHandler(data)).rejects.toThrow('No existing Logic App');
    expect(addProjectsToWorkspace).not.toHaveBeenCalled();
  });
});
