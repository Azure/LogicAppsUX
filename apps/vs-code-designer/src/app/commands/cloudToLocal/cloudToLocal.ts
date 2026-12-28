/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import { localize } from '../../../localize';
import { callWithTelemetryAndErrorHandling, type IActionContext } from '@microsoft/vscode-azext-utils';
import { ExtensionCommand, ProjectName, ProjectType } from '@microsoft/vscode-extension-logic-apps';
import * as vscode from 'vscode';
import * as path from 'path';
import * as os from 'os';
import { ext } from '../../../extensionVariables';
import { createLogicAppWorkspace } from '../createNewCodeProject/CodeProjectBase/CreateLogicAppWorkspace';
import { createWorkspaceWebviewCommandHandler } from '../shared/workspaceWebviewCommandHandler';
import { packageContainsCodefulProject } from '../../utils/cloudToLocalUtils';

export async function cloudToLocal(_context: IActionContext): Promise<void> {
  await createWorkspaceWebviewCommandHandler({
    panelName: localize('createWorkspaceFromPackage', 'Create workspace from package'),
    panelGroupKey: ext.webViewKey.createWorkspaceFromPackage,
    projectName: ProjectName.createWorkspaceFromPackage,
    createCommand: ExtensionCommand.createWorkspaceFromPackage,
    createHandler: async (data: any) => {
      await callWithTelemetryAndErrorHandling(ExtensionCommand.createWorkspaceFromPackage, async (actionContext: IActionContext) => {
        actionContext.errorHandling.rethrow = true;
        const packagePath = data?.packagePath?.fsPath;
        if (typeof packagePath !== 'string' || !packagePath) {
          throw new Error('packagePath is required and must have an fsPath property when creating workspace from package');
        }

        if (await packageContainsCodefulProject(packagePath)) {
          throw new Error(
            localize(
              'codefulPackageImportNotSupported',
              'Codeful Logic App projects cannot be imported from a package. Open the project folder directly instead.'
            )
          );
        }

        await createLogicAppWorkspace(actionContext, { ...data, logicAppType: ProjectType.logicApp }, true);
      });
    },
    dialogOptions: {
      package: {
        canSelectMany: false,
        defaultUri: vscode.Uri.file(path.join(os.homedir(), 'Downloads')),
        openLabel: localize('selectPackageFile', 'Select package file'),
        filters: { Packages: ['zip'] },
      },
    },
  });
}
