/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import { extensionContext, logicAppsStandardExtensionId } from '../../constants';
import { ProjectType } from '@microsoft/vscode-extension-logic-apps';
import * as vscode from 'vscode';
import {
  supportedDataMapDefinitionFileExts,
  supportedDataMapperFolders,
  supportedSchemaFileExts,
} from '../commands/dataMapper/extensionConfig';
import { detectProjectType } from './project';
import { getWorkspaceCustomCodeFunctionsProjectRoots, getWorkspaceLogicAppRoots } from './workspace';

/**
 * Gets extension version from the package.json version.
 * @returns {string} Extension version.
 */
export const getExtensionVersion = (): string => {
  const extension = vscode.extensions.getExtension(logicAppsStandardExtensionId);

  if (extension) {
    const { packageJSON } = extension;

    if (packageJSON) {
      const version = packageJSON.version;
      return version;
    }
  }

  return '';
};

export const initializeCustomExtensionContext = (context?: vscode.ExtensionContext, onProjectsChanged = updateLogicAppsContext) => {
  // Data Mapper context
  vscode.commands.executeCommand(
    'setContext',
    extensionContext.dataMapSupportedDataMapDefinitionFileExts,
    supportedDataMapDefinitionFileExts
  );
  vscode.commands.executeCommand('setContext', extensionContext.dataMapSupportedSchemaFileExts, supportedSchemaFileExts);
  vscode.commands.executeCommand('setContext', extensionContext.dataMapSupportedFileExts, [
    ...supportedDataMapDefinitionFileExts,
    ...supportedSchemaFileExts,
  ]);
  vscode.commands.executeCommand('setContext', extensionContext.dataMapDmFolders, supportedDataMapperFolders);
  if (context) {
    const watcher = vscode.workspace.createFileSystemWatcher('**/{workflow.json,*.csproj}');
    context.subscriptions.push(
      watcher,
      watcher.onDidCreate(onProjectsChanged),
      watcher.onDidChange(onProjectsChanged),
      watcher.onDidDelete(onProjectsChanged)
    );
  }
};

let projectContextRevision = 0;

async function getWorkspaceLogicAppProjects(): Promise<{ projectPath: string; projectType: ProjectType }[]> {
  const projectPaths = await getWorkspaceLogicAppRoots();
  return Promise.all(
    projectPaths.map(async (projectPath) => ({
      projectPath,
      projectType: await detectProjectType(projectPath),
    }))
  );
}

export async function updateLogicAppsContext() {
  const revision = ++projectContextRevision;
  const [logicAppProjects, customCodeRoots] = vscode.workspace.workspaceFolders?.length
    ? await Promise.all([getWorkspaceLogicAppProjects(), getWorkspaceCustomCodeFunctionsProjectRoots()])
    : [[], []];
  if (revision !== projectContextRevision) {
    return;
  }
  const getProjectPaths = (projectType?: ProjectType) => [
    ...new Set(
      logicAppProjects
        .filter((project) => projectType === undefined || project.projectType === projectType)
        .map(({ projectPath }) => vscode.Uri.file(projectPath).fsPath)
    ),
  ];
  await Promise.all([
    vscode.commands.executeCommand('setContext', extensionContext.hasProject, logicAppProjects.length > 0),
    vscode.commands.executeCommand('setContext', extensionContext.logicAppProjectFolders, getProjectPaths()),
    vscode.commands.executeCommand('setContext', extensionContext.codefulLogicAppFolders, getProjectPaths(ProjectType.codeful)),
    vscode.commands.executeCommand('setContext', extensionContext.customCodeFunctionsFolders, customCodeRoots),
    vscode.commands.executeCommand('setContext', extensionContext.customCodeEligibleLogicAppFolders, getProjectPaths(ProjectType.logicApp)),
  ]);
}
