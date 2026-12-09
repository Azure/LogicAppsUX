/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { callWithTelemetryAndErrorHandling, type IActionContext, UserCancelledError } from '@microsoft/vscode-azext-utils';
import { ExtensionCommand, type IWebviewProjectContext, ProjectName } from '@microsoft/vscode-extension-logic-apps';
import { createWorkspace, type ProjectCreationMode, projectCreationTitles } from '../createWorkspace/createWorkspace';
import { localize } from '../../../localize';
import { ext } from '../../../extensionVariables';
import { createWorkspaceWebviewCommandHandler } from '../shared/workspaceWebviewCommandHandler';
import * as vscode from 'vscode';
import path from 'path';
import { addProjectsToWorkspace } from '../createNewCodeProject/CodeProjectBase/CreateLogicAppWorkspace';
import { getEligibleLogicAppFoldersForCustomCode } from '../../utils/customCodeUtils';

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
  const workspaceRootFolder = resource ? clickedFolder && clickedFolder.uri.fsPath : defaultRoot;
  if (!workspaceRootFolder || (workspaceFile && !localWorkspaceFile && workspaceFile.scheme !== 'untitled')) {
    throw new Error('Add new project requires a local workspace or an open local folder.');
  }
  const hasExistingLogicApp = projectCreationMode !== 'logicApp' && (await getEligibleLogicAppFoldersForCustomCode()).length > 0;
  const panelName = projectCreationMode ? projectCreationTitles[projectCreationMode] : localize('addNewProject', 'Add new project');

  await createWorkspaceWebviewCommandHandler({
    panelName,
    panelGroupKey: ext.webViewKey.createLogicApp,
    panelCacheKey: JSON.stringify([panelName, workspaceRootFolder]),
    projectName: ProjectName.createWorkspace,
    createCommand: ExtensionCommand.createWorkspace,
    createHandler: async (data: IWebviewProjectContext) => {
      // Preserve the project creation telemetry ID independently of the wizard message.
      await callWithTelemetryAndErrorHandling(ExtensionCommand.createLogicApp, async (actionContext: IActionContext) => {
        actionContext.errorHandling.rethrow = true;
        let existingLogicAppPath: string | undefined;
        if (data.selectedProjects?.customCode && !data.selectedProjects.logicApp) {
          const eligiblePaths = [...new Set(await getEligibleLogicAppFoldersForCustomCode())];
          if (!eligiblePaths.length) {
            throw new Error(
              localize(
                'noEligibleCustomCodeLogicApp',
                'No existing Logic App can accept a new custom code project. Reopen the project wizard to create a Logic App, or use an existing custom code project.'
              )
            );
          }
          if (eligiblePaths.length === 1) {
            existingLogicAppPath = eligiblePaths[0];
          } else {
            const target = await vscode.window.showQuickPick(
              eligiblePaths.map((projectPath) => ({ label: path.basename(projectPath), description: projectPath })),
              { placeHolder: localize('selectCustomCodeLogicApp', 'Select the Logic App for this custom code project') }
            );
            if (!target) {
              throw new UserCancelledError();
            }
            existingLogicAppPath = target.description;
          }
        }
        await addProjectsToWorkspace(actionContext, data, workspaceRootFolder, workspaceFile, existingLogicAppPath);
      });
    },
    extraInitializeData: {
      currentWorkspace: true,
      workspaceRootFolder,
      workspaceName: path.basename(workspaceRootFolder),
      projectCreationMode,
      hasExistingLogicApp,
    },
  });
}
