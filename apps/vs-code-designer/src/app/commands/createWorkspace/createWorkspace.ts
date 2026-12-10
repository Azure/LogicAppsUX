/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import { callWithTelemetryAndErrorHandling, type IActionContext } from '@microsoft/vscode-azext-utils';
import { ExtensionCommand, type IWebviewProjectContext, ProjectName } from '@microsoft/vscode-extension-logic-apps';
import { ext } from '../../../extensionVariables';
import { localize } from '../../../localize';
import { createLogicAppWorkspace } from '../createNewCodeProject/CodeProjectBase/CreateLogicAppWorkspace';
import { createWorkspaceWebviewCommandHandler } from '../shared/workspaceWebviewCommandHandler';

export type ProjectCreationMode = 'logicApp' | 'customCode' | 'dataMap';

export const projectCreationTitles: Record<ProjectCreationMode, string> = {
  logicApp: localize('addLogicAppProject', 'Add Logic App'),
  customCode: localize('addCustomCodeProjectTitle', 'Add custom code'),
  dataMap: localize('addMapperProjectTitle', 'Add mapper'),
};

export async function createWorkspace(_context: IActionContext, projectCreationMode?: ProjectCreationMode): Promise<void> {
  await createWorkspaceWebviewCommandHandler({
    panelName: projectCreationMode
      ? localize('createProjectWorkspace', '{0} - Create workspace', projectCreationTitles[projectCreationMode])
      : localize('createWorkspace', 'Create Logic Apps Workspace'),
    panelGroupKey: ext.webViewKey.createWorkspace,
    projectName: ProjectName.createWorkspace,
    createCommand: ExtensionCommand.createWorkspace,
    createHandler: async (data: IWebviewProjectContext) => {
      // NOTE(aeldridge): In order to avoid collision in telemetry with registered command events, createHandler scopes use the createCommand as callbackId.
      await callWithTelemetryAndErrorHandling(ExtensionCommand.createWorkspace, async (actionContext: IActionContext) => {
        actionContext.errorHandling.rethrow = true;
        await createLogicAppWorkspace(actionContext, data, false);
      });
    },
    extraInitializeData: { projectCreationMode },
  });
}
