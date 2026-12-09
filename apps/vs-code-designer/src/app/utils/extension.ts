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

export const initializeCustomExtensionContext = () => {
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
};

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
  if (!vscode.workspace.workspaceFolders || vscode.workspace.workspaceFolders.length === 0) {
    await vscode.commands.executeCommand('setContext', extensionContext.hasProject, false);
    await vscode.commands.executeCommand('setContext', extensionContext.codefulLogicAppFolders, []);
  } else {
    const [logicAppProjects, customCodeFunctionsFolders] = await Promise.all([
      getWorkspaceLogicAppProjects(),
      getWorkspaceCustomCodeFunctionsProjectRoots(),
    ]);
    const codefulLogicAppFolders = logicAppProjects
      .filter(({ projectType }) => projectType === ProjectType.codeful)
      .map(({ projectPath }) => projectPath);
    const customCodeEligibleLogicAppFolders = logicAppProjects
      .filter(({ projectType }) => projectType === ProjectType.logicApp)
      .map(({ projectPath }) => projectPath);

    await Promise.all([
      vscode.commands.executeCommand('setContext', extensionContext.hasProject, logicAppProjects.length > 0),
      vscode.commands.executeCommand('setContext', extensionContext.codefulLogicAppFolders, codefulLogicAppFolders),
      vscode.commands.executeCommand('setContext', extensionContext.customCodeFunctionsFolders, customCodeFunctionsFolders),
      vscode.commands.executeCommand('setContext', extensionContext.customCodeEligibleLogicAppFolders, customCodeEligibleLogicAppFolders),
    ]);
  }
}
