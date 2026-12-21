/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import { extensionCommand } from '../../constants';
import { ext } from '../../extensionVariables';
import { LogicAppResourceTree } from '../tree/LogicAppResourceTree';
import { downloadAppSettings } from './appSettings/downloadAppSettings';
import { editAppSetting } from './appSettings/editAppSetting';
import { renameAppSetting } from './appSettings/renameAppSetting';
import { toggleSlotSetting } from './appSettings/toggleSlotSetting';
import { uploadAppSettings } from './appSettings/uploadAppSettings';
import { disableValidateAndInstallBinaries, resetValidateAndInstallBinaries } from './binaries/resetValidateAndInstallBinaries';
import { validateAndInstallBinaries } from './binaries/validateAndInstallBinaries';
import { browseWebsite } from './browseWebsite';
import { tryBuildCustomCodeFunctionsProject } from './buildCustomCodeFunctionsProject';
import { configureDeploymentSource } from './configureDeploymentSource';
import { createChildNode } from './createChildNode';
import { createLogicApp, createLogicAppAdvanced } from './createLogicApp/createLogicApp';
import { cloudToLocal } from './cloudToLocal/cloudToLocal';
import { createWorkspace } from './createWorkspace/createWorkspace';
import { createProject } from './createProject/createProject';
import { createCustomCodeFunction } from './createCustomCodeFunction/createCustomCodeFunction';
import { createSlot } from './createSlot';
import { createWorkflow } from './createWorkflow/createWorkflow';
import { createDataMap, loadDataMapFile } from './dataMapper/dataMapper';
import { deleteLogicApp } from './deleteLogicApp/deleteLogicApp';
import { deleteNode } from './deleteNode';
import { deployProductionSlot, deploySlot } from './deploy/deploy';
import { connectToGitHub } from './deployments/connectToGitHub';
import { disconnectRepo } from './deployments/disconnectRepo';
import { redeployDeployment } from './deployments/redeployDeployment';
import { viewCommitInGitHub } from './deployments/viewCommitInGitHub';
import { viewDeploymentLogs } from './deployments/viewDeploymentLogs';
import { generateDeploymentScripts } from './generateDeploymentScripts/generateDeploymentScripts';
import { initProjectForVSCode } from './initProjectForVSCode/initProjectForVSCode';
import { startStreamingLogs } from './logstream/startStreamingLogs';
import { stopStreamingLogs } from './logstream/stopStreamingLogs';
import { openFile } from './openFile';
import { openInPortal } from './openInPortal';
import { parameterizeProjectConnections } from './parameterizeConnections';
import { pickFuncProcess } from './pickFuncProcess';
import { startRemoteDebug } from './remoteDebug/startRemoteDebug';
import { restartLogicApp } from './restartLogicApp';
import { startLogicApp } from './startLogicApp';
import { stopLogicApp } from './stopLogicApp';
import { swapSlot } from './swapSlot';
import { viewProperties } from './viewProperties';
import { configureWebhookRedirectEndpoint } from './workflows/configureWebhookRedirectEndpoint/configureWebhookRedirectEndpoint';
import { enableAzureConnectors } from './azureConnectors/enableAzureConnectors';
import { exportLogicApp } from './workflows/exportLogicApp';
import { openDesigner } from './workflows/designer/openDesigner';
import { openOverview } from './workflows/overview/openOverview';
import { reviewValidation } from './workflows/reviewValidation';
import { switchDebugMode } from './workflows/switchDebugMode/switchDebugMode';
import { switchToDotnetProjectCommand } from './workflows/switchToDotnetProject';
import { useSQLStorage } from './workflows/useSQLStorage';
import { viewContent } from './workflows/viewContent';
import { registerSiteCommand } from '@microsoft/vscode-azext-azureappservice';
import {
  parseError,
  registerCommand,
  registerCommandWithTreeNodeUnwrapping,
  registerErrorHandler,
  registerReportIssueCommand,
  unwrapTreeNodeCommandCallback,
  UserCancelledError,
} from '@microsoft/vscode-azext-utils';
import type { AzExtTreeItem, IActionContext, AzExtParentTreeItem, IErrorHandlerContext, IParsedError } from '@microsoft/vscode-azext-utils';
import * as vscode from 'vscode';
import { debugLogicApp } from './debugLogicApp';
import { syncCloudSettings } from './syncCloudSettings';
import { getDebugSymbolDll } from '../utils/debug';
import { AppSettingsTreeItem, AppSettingTreeItem } from '@microsoft/vscode-azext-azureappsettings';
import { reportAnIssue } from '../utils/reportAnIssue';
import { localize } from '../../localize';
import { guid } from '@microsoft/logic-apps-shared';
import { openConnectionView } from './workflows/connectionView/openConnectionView';
import { enableDevContainer } from './enableDevContainer/enableDevContainer';
import { toggleDesignTimeNodeWorker } from './toggleDesignTimeNodeWorker';
import { enableLocalManagedIdentityAuth } from '../utils/managedIdentity';
import { runProjectConsistencyCheck } from './runProjectConsistencyCheck';
import { addCustomCode } from './addCustomCode/addCustomCode';
import { viewRenderedWorkflows } from './workflows/renderedWorkflows/viewRenderedWorkflows';

export function registerCommands(): void {
  registerCommandWithTreeNodeUnwrapping(extensionCommand.openDesigner, openDesigner);
  registerCommandWithTreeNodeUnwrapping(extensionCommand.openFile, openFile);
  registerCommandWithTreeNodeUnwrapping(extensionCommand.viewContent, viewContent);
  registerCommand(extensionCommand.createProject, (context: IActionContext, resource?: vscode.Uri) =>
    createProject(context, undefined, resource)
  );
  registerCommand(extensionCommand.createMapperProject, (context: IActionContext, resource?: vscode.Uri) =>
    createProject(context, 'dataMap', resource)
  );
  registerCommand(extensionCommand.createCustomCodeProject, (context: IActionContext, resource?: vscode.Uri) =>
    createProject(context, 'customCode', resource)
  );
  registerCommand(extensionCommand.createLogicAppProject, (context: IActionContext, resource?: vscode.Uri) =>
    createProject(context, 'logicApp', resource)
  );
  registerCommand(extensionCommand.createWorkspace, (context: IActionContext) => createWorkspace(context));
  registerCommand(extensionCommand.cloudToLocal, cloudToLocal);
  registerCommand(extensionCommand.createWorkflow, createWorkflow);
  registerCommandWithTreeNodeUnwrapping(extensionCommand.createLogicApp, createLogicApp);
  registerCommandWithTreeNodeUnwrapping(extensionCommand.createLogicAppAdvanced, createLogicAppAdvanced);
  registerSiteCommand(extensionCommand.deploy, unwrapTreeNodeCommandCallback(deployProductionSlot));
  registerSiteCommand(extensionCommand.deploySlot, unwrapTreeNodeCommandCallback(deploySlot));
  registerCommand(extensionCommand.generateDeploymentScripts, generateDeploymentScripts);
  registerSiteCommand(extensionCommand.redeploy, unwrapTreeNodeCommandCallback(redeployDeployment));
  registerCommandWithTreeNodeUnwrapping(extensionCommand.showOutputChannel, () => {
    ext.outputChannel.show();
  });
  registerCommandWithTreeNodeUnwrapping(extensionCommand.startLogicApp, startLogicApp);
  registerCommandWithTreeNodeUnwrapping(extensionCommand.stopLogicApp, stopLogicApp);
  registerCommandWithTreeNodeUnwrapping(extensionCommand.restartLogicApp, restartLogicApp);
  registerCommandWithTreeNodeUnwrapping(extensionCommand.pickFuncProcess, pickFuncProcess);
  registerCommandWithTreeNodeUnwrapping(extensionCommand.getDebugSymbolDll, getDebugSymbolDll);
  registerCommandWithTreeNodeUnwrapping(extensionCommand.deleteLogicApp, deleteLogicApp);
  registerCommandWithTreeNodeUnwrapping(extensionCommand.openOverview, openOverview);
  registerCommandWithTreeNodeUnwrapping(extensionCommand.exportLogicApp, exportLogicApp);
  registerCommandWithTreeNodeUnwrapping(extensionCommand.reviewValidation, reviewValidation);
  registerCommandWithTreeNodeUnwrapping(extensionCommand.switchToDotnetProject, switchToDotnetProjectCommand);
  registerCommand(extensionCommand.toggleDesignTimeNodeWorker, toggleDesignTimeNodeWorker);
  registerCommandWithTreeNodeUnwrapping(extensionCommand.openInPortal, openInPortal);
  registerCommandWithTreeNodeUnwrapping(extensionCommand.browseWebsite, browseWebsite);
  registerCommandWithTreeNodeUnwrapping(extensionCommand.viewProperties, viewProperties);
  registerCommandWithTreeNodeUnwrapping(extensionCommand.createSlot, createSlot);
  registerCommandWithTreeNodeUnwrapping(
    extensionCommand.deleteSlot,
    async (context: IActionContext, node?: AzExtTreeItem) => await deleteNode(context, LogicAppResourceTree.pickSlotContextValue, node)
  );
  registerCommandWithTreeNodeUnwrapping(extensionCommand.swapSlot, swapSlot);
  registerCommandWithTreeNodeUnwrapping(extensionCommand.startStreamingLogs, startStreamingLogs);
  registerCommandWithTreeNodeUnwrapping(extensionCommand.stopStreamingLogs, stopStreamingLogs);
  registerSiteCommand(extensionCommand.viewDeploymentLogs, unwrapTreeNodeCommandCallback(viewDeploymentLogs));
  registerCommandWithTreeNodeUnwrapping(extensionCommand.switchDebugMode, switchDebugMode);
  registerCommandWithTreeNodeUnwrapping(
    extensionCommand.toggleAppSettingVisibility,
    async (context: IActionContext, node: AppSettingTreeItem) => {
      await node.toggleValueVisibility(context);
    },
    250
  );
  registerCommandWithTreeNodeUnwrapping(
    extensionCommand.appSettingsAdd,
    async (context: IActionContext, node?: AzExtParentTreeItem) => await createChildNode(context, AppSettingsTreeItem.contextValue, node)
  );
  registerCommandWithTreeNodeUnwrapping(
    extensionCommand.appSettingsDelete,
    async (context: IActionContext, node?: AzExtTreeItem) => await deleteNode(context, AppSettingTreeItem.contextValue, node)
  );
  registerCommandWithTreeNodeUnwrapping(extensionCommand.appSettingsDownload, downloadAppSettings);
  registerCommandWithTreeNodeUnwrapping(extensionCommand.appSettingsEdit, editAppSetting);
  registerCommandWithTreeNodeUnwrapping(extensionCommand.appSettingsRename, renameAppSetting);
  registerCommandWithTreeNodeUnwrapping(extensionCommand.appSettingsToggleSlotSetting, toggleSlotSetting);
  registerCommandWithTreeNodeUnwrapping(extensionCommand.appSettingsUpload, async (context: IActionContext, node?: AppSettingsTreeItem) => {
    await uploadAppSettings(context, node);
  });
  registerCommandWithTreeNodeUnwrapping(extensionCommand.syncCloudSettings, syncCloudSettings);
  registerCommandWithTreeNodeUnwrapping(extensionCommand.configureWebhookRedirectEndpoint, configureWebhookRedirectEndpoint);
  registerCommandWithTreeNodeUnwrapping(extensionCommand.useSQLStorage, useSQLStorage);
  registerCommandWithTreeNodeUnwrapping(extensionCommand.connectToGitHub, connectToGitHub);
  registerCommandWithTreeNodeUnwrapping(extensionCommand.disconnectRepo, disconnectRepo);
  registerCommandWithTreeNodeUnwrapping(extensionCommand.viewCommitInGitHub, viewCommitInGitHub);
  registerCommandWithTreeNodeUnwrapping(extensionCommand.enableAzureConnectors, enableAzureConnectors);
  registerCommand(extensionCommand.initProjectForVSCode, initProjectForVSCode);
  registerCommandWithTreeNodeUnwrapping(extensionCommand.configureDeploymentSource, configureDeploymentSource);
  registerCommandWithTreeNodeUnwrapping(extensionCommand.startRemoteDebug, startRemoteDebug);
  registerCommand(extensionCommand.parameterizeProjectConnections, parameterizeProjectConnections);
  registerCommand(extensionCommand.enableLocalManagedIdentityAuth, enableLocalManagedIdentityAuth);
  registerCommand(extensionCommand.runProjectConsistencyCheck, runProjectConsistencyCheck);
  registerCommandWithTreeNodeUnwrapping(extensionCommand.validateAndInstallBinaries, validateAndInstallBinaries);
  registerCommandWithTreeNodeUnwrapping(extensionCommand.resetValidateAndInstallBinaries, resetValidateAndInstallBinaries);
  registerCommandWithTreeNodeUnwrapping(extensionCommand.disableValidateAndInstallBinaries, disableValidateAndInstallBinaries);

  // Data Mapper
  registerCommand(extensionCommand.createDataMap, createDataMap);
  registerCommand(extensionCommand.loadDataMapFile, loadDataMapFile);

  // Custom code
  registerCommandWithTreeNodeUnwrapping(extensionCommand.buildCustomCodeFunctionsProject, tryBuildCustomCodeFunctionsProject);
  registerCommand(extensionCommand.createCustomCodeFunction, createCustomCodeFunction);
  registerCommand(extensionCommand.addCustomCode, addCustomCode);
  registerCommand(extensionCommand.debugLogicApp, debugLogicApp);
  registerCommand(extensionCommand.enableDevContainer, enableDevContainer);

  // Connections
  registerCommand(extensionCommand.openLanguageServerConnectionView, openConnectionView);
  registerCommand(extensionCommand.viewRenderedWorkflows, viewRenderedWorkflows);

  // Error handler
  registerErrorHandler((errorContext: IErrorHandlerContext): void => {
    // Suppress "Report an Issue" button for all errors since then we are going to render our custom button
    errorContext.errorHandling.suppressReportIssue = true;
    const errorData: IParsedError = parseError(errorContext.error);
    const correlationId = guid();

    // Diagnostic: log raw error details for debugging opaque errors like "Error: {}"
    if (errorData.message === '{}' || errorData.message === 'Unknown Error') {
      const rawError = errorContext.error;
      const diagnosticInfo = {
        callbackId: errorContext.callbackId,
        type: typeof rawError,
        constructor: rawError?.constructor?.name,
        message: rawError?.message,
        keys: rawError ? Object.keys(rawError) : [],
        stringified: (() => {
          try {
            return JSON.stringify(rawError);
          } catch {
            return '<circular>';
          }
        })(),
        fullStack: rawError?.stack,
      };
      ext.outputChannel.appendLog(
        `[Error Diagnostics] Raw error producing "${errorData.message}": ${JSON.stringify(diagnosticInfo, null, 2)}`
      );

      // Suppress display of opaque internal errors that provide no useful info to users
      if (errorData.message === '{}') {
        errorContext.errorHandling.suppressDisplay = true;
      }
    }

    if (errorContext.error instanceof UserCancelledError) {
      errorContext.errorHandling.suppressDisplay = true;
      errorContext.telemetry.properties.isUserCancelled = 'true';
      errorContext.telemetry.properties.commandName = errorContext.error.name;
    }

    if (!errorContext.errorHandling.suppressDisplay) {
      errorContext.errorHandling.buttons = [
        {
          title: localize('reportIssue', 'Report an issue'),
          callback: async () => reportAnIssue(errorContext, errorData, correlationId),
        },
      ];
    }
    ext.outputChannel.appendLine(localize('outputError', 'Error: {0}', errorData.message));
    if (errorData.message.includes('\n')) {
      ext.outputChannel.show();
    }
    errorContext.telemetry.properties.handlingData = JSON.stringify({
      message: errorData.message,
      extensionVersion: ext.extensionVersion,
      bundleVersion: ext.latestBundleVersion,
      correlationId: correlationId,
    });
  });
  registerReportIssueCommand(extensionCommand.reportIssue);

  // Register LSP custom commands
  registerCommand(extensionCommand.sdkLspApplyEdits, async (_context: IActionContext, args: any) => {
    const edits = args?.edits;
    if (!edits || !Array.isArray(edits)) {
      return;
    }

    const activeEditor = vscode.window.activeTextEditor;
    if (!activeEditor) {
      return;
    }

    await activeEditor.edit((editBuilder) => {
      for (const edit of edits) {
        const range = new vscode.Range(
          new vscode.Position(edit.range.start.line, edit.range.start.character),
          new vscode.Position(edit.range.end.line, edit.range.end.character)
        );
        editBuilder.replace(range, edit.newText);
      }
    });
  });
}
