import { callWithTelemetryAndErrorHandling } from '@microsoft/vscode-azext-utils';
import { ExtensionCommand, ProjectName, ProjectType } from '@microsoft/vscode-extension-logic-apps';
import * as path from 'path';
import * as vscode from 'vscode';
import { beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import { ext } from '../../../extensionVariables';
import { hasCodefulWorkflowSetting } from '../../utils/codeful';
import { getWorkspaceRoot } from '../../utils/workspace';
import { getEligibleLogicAppFoldersForCustomCode } from '../../utils/customCodeUtils';
import { tryGetLogicAppProjectRoot } from '../../utils/verifyIsProject';
import { cloudToLocal } from '../cloudToLocal/cloudToLocal';
import { addProjectsToWorkspace, createLogicAppWorkspace } from '../createNewCodeProject/CodeProjectBase/CreateLogicAppWorkspace';
import { createProject } from '../createProject/createProject';
import { createLogicAppWorkflow } from '../createWorkflow/createLogicAppWorkflow';
import { createWorkflow } from '../createWorkflow/createWorkflow';
import { createWorkspace } from '../createWorkspace/createWorkspace';
import { createWorkspaceWebviewCommandHandler, type WorkspaceWebviewCommandConfig } from '../shared/workspaceWebviewCommandHandler';

vi.mock('../../../localize', () => ({
  localize: (_key: string, defaultValue: string, ...args: unknown[]) =>
    defaultValue.replace(/{(\d+)}/g, (_match, index) => String(args[Number(index)] ?? '')),
}));

vi.mock('@microsoft/vscode-azext-utils', () => ({
  callWithTelemetryAndErrorHandling: vi.fn(async (_callbackId: string, callback: (context: any) => Promise<unknown>) => {
    const context = {
      telemetry: { properties: {}, measurements: {} },
      errorHandling: { suppressDisplay: false, rethrow: false, issueProperties: {} },
      ui: {} as any,
      valuesToMask: [],
    };
    return await callback(context);
  }),
}));

vi.mock('../shared/workspaceWebviewCommandHandler', () => ({
  createWorkspaceWebviewCommandHandler: vi.fn(),
}));

vi.mock('../createNewCodeProject/CodeProjectBase/CreateLogicAppWorkspace', () => ({
  addProjectsToWorkspace: vi.fn(),
  createLogicAppWorkspace: vi.fn(),
}));

vi.mock('../createWorkflow/createLogicAppWorkflow', () => ({
  createLogicAppWorkflow: vi.fn(),
}));

vi.mock('../../utils/workspace', () => ({
  getWorkspaceRoot: vi.fn(),
}));

vi.mock('../../utils/customCodeUtils', () => ({
  getEligibleLogicAppFoldersForCustomCode: vi.fn(),
}));

vi.mock('../../utils/codeful', () => ({
  hasCodefulWorkflowSetting: vi.fn(),
}));

vi.mock('../../utils/verifyIsProject', () => ({
  tryGetLogicAppProjectRoot: vi.fn(),
}));

function getLastWebviewConfig(): WorkspaceWebviewCommandConfig {
  const calls = (createWorkspaceWebviewCommandHandler as Mock).mock.calls;
  return calls[calls.length - 1][0] as WorkspaceWebviewCommandConfig;
}

describe('workspace webview command wrappers', () => {
  const context = { telemetry: { properties: {}, measurements: {} } } as any;
  const workspaceRoot = path.resolve(path.sep, 'workspace');
  const logicAppRoot = path.join(workspaceRoot, 'LogicApp');

  beforeEach(() => {
    vi.clearAllMocks();
    (vscode.workspace as any).workspaceFile = undefined;
    (vscode.workspace as any).workspaceFolders = undefined;
    (getWorkspaceRoot as Mock).mockResolvedValue(workspaceRoot);
    (tryGetLogicAppProjectRoot as Mock).mockResolvedValue(logicAppRoot);
    (hasCodefulWorkflowSetting as Mock).mockResolvedValue(false);
    (getEligibleLogicAppFoldersForCustomCode as Mock).mockResolvedValue([]);
  });

  it('createWorkspace passes workspace config and invokes createLogicAppWorkspace', async () => {
    await createWorkspace(context);

    const config = getLastWebviewConfig();
    expect(config).toMatchObject({
      panelName: 'Create Logic Apps Workspace',
      panelGroupKey: ext.webViewKey.createWorkspace,
      projectName: ProjectName.createWorkspace,
      createCommand: ExtensionCommand.createWorkspace,
    });

    const data = { workspaceName: 'MyWorkspace' };
    await config.createHandler(data);

    expect(createLogicAppWorkspace).toHaveBeenCalledWith(expect.any(Object), data, false);
    expect(callWithTelemetryAndErrorHandling).toHaveBeenCalledWith(ExtensionCommand.createWorkspace, expect.any(Function));
  });

  it('cloudToLocal passes package config and invokes createLogicAppWorkspace for package import', async () => {
    await cloudToLocal(context);

    const config = getLastWebviewConfig();
    expect(config).toMatchObject({
      panelName: 'Create workspace from package',
      panelGroupKey: ext.webViewKey.createWorkspaceFromPackage,
      projectName: ProjectName.createWorkspaceFromPackage,
      createCommand: ExtensionCommand.createWorkspaceFromPackage,
    });
    expect(config.dialogOptions?.package).toMatchObject({
      canSelectMany: false,
      openLabel: 'Select package file',
      filters: { Packages: ['zip'] },
    });

    const data = { packagePath: 'D:\\downloads\\app.zip' };
    await config.createHandler(data);

    expect(createLogicAppWorkspace).toHaveBeenCalledWith(expect.any(Object), data, true);
  });

  it('createProject opens the project webview when a workspace is present', async () => {
    const workspaceFile = { scheme: 'file', fsPath: path.join(workspaceRoot, 'MyWorkspace.code-workspace') };
    (vscode.workspace as any).workspaceFile = workspaceFile;
    (getEligibleLogicAppFoldersForCustomCode as Mock).mockResolvedValue([logicAppRoot]);

    await createProject(context);

    const config = getLastWebviewConfig();
    expect(config).toMatchObject({
      panelName: 'Add new project',
      panelGroupKey: ext.webViewKey.createLogicApp,
      projectName: ProjectName.createWorkspace,
      createCommand: ExtensionCommand.createWorkspace,
    });
    expect(config.extraInitializeData).toMatchObject({
      currentWorkspace: true,
      workspaceRootFolder: workspaceRoot,
      hasExistingLogicApp: true,
    });
    const data = { selectedProjects: { logicApp: false, customCode: true } };
    await config.createHandler(data);

    expect(addProjectsToWorkspace).toHaveBeenCalledWith(expect.any(Object), data, workspaceRoot, workspaceFile, logicAppRoot);
    expect(callWithTelemetryAndErrorHandling).toHaveBeenCalledWith(ExtensionCommand.createLogicApp, expect.any(Function));
  });

  it('createProject targets the open local folder when there is no workspace file', async () => {
    (vscode.workspace as any).workspaceFolders = [{ uri: { scheme: 'file', fsPath: workspaceRoot } }];

    await createProject(context);

    const config = getLastWebviewConfig();
    expect(config.extraInitializeData).toMatchObject({ currentWorkspace: true, workspaceRootFolder: workspaceRoot });
    const data = { selectedProjects: { logicApp: true, customCode: false } };
    await config.createHandler(data);
    expect(addProjectsToWorkspace).toHaveBeenCalledWith(expect.any(Object), data, workspaceRoot, undefined, undefined);
  });

  it('createProject opens the workspace wizard when neither a file nor a folder is open', async () => {
    await createProject(context);

    expect(getLastWebviewConfig()).toMatchObject({
      panelGroupKey: ext.webViewKey.createWorkspace,
      projectName: ProjectName.createWorkspace,
      createCommand: ExtensionCommand.createWorkspace,
    });
  });

  it('createWorkflow passes codeful metadata and wires createLogicAppWorkflow', async () => {
    const projectRoot = path.join(workspaceRoot, 'CodefulLogicApp');
    const folder = {
      name: 'workspace',
      uri: { fsPath: workspaceRoot },
      index: 0,
    } as vscode.WorkspaceFolder;
    (vscode.workspace as any).workspaceFolders = [folder];
    (tryGetLogicAppProjectRoot as Mock).mockResolvedValue(projectRoot);
    (hasCodefulWorkflowSetting as Mock).mockResolvedValue(true);

    await createWorkflow(context);

    expect(tryGetLogicAppProjectRoot).toHaveBeenCalledWith(context, workspaceRoot, true);
    expect(hasCodefulWorkflowSetting).toHaveBeenCalledWith(projectRoot);

    const config = getLastWebviewConfig();
    expect(config).toMatchObject({
      panelName: 'Create workflow',
      panelGroupKey: ext.webViewKey.createWorkflow,
      projectName: ProjectName.createWorkflow,
      createCommand: ExtensionCommand.createWorkflow,
      extraInitializeData: {
        logicAppType: ProjectType.codeful,
        logicAppName: 'CodefulLogicApp',
        availableProjects: [{ name: 'CodefulLogicApp', path: projectRoot, isCodeful: true }],
      },
    });

    const data = { workflowName: 'ProcessOrder', logicAppName: 'CodefulLogicApp' };
    await config.createHandler(data);

    expect(createLogicAppWorkflow).toHaveBeenCalledWith(expect.any(Object), data, projectRoot);
  });
});
