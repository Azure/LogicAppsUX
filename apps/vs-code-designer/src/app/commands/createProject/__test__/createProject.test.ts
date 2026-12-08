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

  it('refuses Custom Code-only submission when no existing host is available', async () => {
    vi.mocked(getEligibleLogicAppFoldersForCustomCode).mockResolvedValue([]);
    const wizard = await openWizard();
    expect(wizard.extraInitializeData).toMatchObject({ hasExistingLogicApp: false });
    await expect(wizard.createHandler(data)).rejects.toThrow('No existing Logic App');
    expect(addProjectsToWorkspace).not.toHaveBeenCalled();
  });
});
