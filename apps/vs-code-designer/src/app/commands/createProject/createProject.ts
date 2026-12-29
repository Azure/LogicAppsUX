/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { callWithTelemetryAndErrorHandling, type IActionContext } from '@microsoft/vscode-azext-utils';
import { ExtensionCommand, type IWebviewProjectContext, ProjectName } from '@microsoft/vscode-extension-logic-apps';
import { createWorkspace, type ProjectCreationMode, projectCreationTitles } from '../createWorkspace/createWorkspace';
import { localize } from '../../../localize';
import { ext } from '../../../extensionVariables';
import { createWorkspaceWebviewCommandHandler } from '../shared/workspaceWebviewCommandHandler';
import * as vscode from 'vscode';
import path from 'path';
import { addProjectsToWorkspace } from '../createNewCodeProject/CodeProjectBase/CreateLogicAppWorkspace';
import { isLogicAppProject } from '../../utils/verifyIsProject';

export async function createProject(
  context: IActionContext,
  projectCreationMode?: ProjectCreationMode,
  resource?: vscode.Uri
): Promise<void> {
  const workspaceFile = vscode.workspace.workspaceFile;
  const workspaceFolders = vscode.workspace.workspaceFolders;
  const firstFolder = workspaceFolders?.[0]?.uri;
  if (!resource && !workspaceFile && !firstFolder) {
    await createWorkspace(context, projectCreationMode);
    return;
  }
  const clickedFolder =
    resource?.scheme === 'file' && workspaceFolders?.find(({ uri }) => uri.scheme === 'file' && uri.fsPath === resource.fsPath);
  const localWorkspaceFile = workspaceFile?.scheme === 'file';
  const defaultRoot = localWorkspaceFile
    ? path.dirname(workspaceFile.fsPath)
    : firstFolder?.scheme === 'file'
      ? firstFolder.fsPath
      : undefined;
  const clickedRoot = resource ? clickedFolder && clickedFolder.uri.fsPath : undefined;
  let workspaceRootFolder = resource ? clickedRoot : defaultRoot;
  if (clickedRoot && (await isLogicAppProject(clickedRoot))) {
    if (!localWorkspaceFile) {
      throw new Error('Adding a project beside a Logic App root requires a local .code-workspace file.');
    }
    workspaceRootFolder = path.dirname(workspaceFile.fsPath);
  }
  if (!workspaceRootFolder || (workspaceFile && !localWorkspaceFile && workspaceFile.scheme !== 'untitled')) {
    throw new Error('Add new project requires a local workspace or an open local folder.');
  }
  const panelName = projectCreationMode ? projectCreationTitles[projectCreationMode] : localize('addNewProject', 'Add new project');

  await createWorkspaceWebviewCommandHandler({
    panelName,
    panelGroupKey: ext.webViewKey.createLogicApp,
    panelCacheKey: JSON.stringify([panelName, workspaceRootFolder]),
    projectName: ProjectName.addProject,
    createCommand: ExtensionCommand.addProject,
    createHandler: async (data: IWebviewProjectContext) => {
      // Preserve the project creation telemetry ID independently of the wizard message.
      await callWithTelemetryAndErrorHandling(ExtensionCommand.createLogicApp, async (actionContext: IActionContext) => {
        actionContext.errorHandling.rethrow = true;
        if (data.selectedProjects?.customCode && !data.selectedProjects.logicApp) {
          throw new Error(localize('customCodeRequiresLogicApp', 'Select a new Logic App project for the custom code project.'));
        }
        await addProjectsToWorkspace(actionContext, data, workspaceRootFolder, workspaceFile);
      });
    },
    extraInitializeData: {
      currentWorkspace: true,
      workspaceRootFolder,
      workspaceName: path.basename(workspaceRootFolder),
      projectCreationMode,
    },
  });
}
