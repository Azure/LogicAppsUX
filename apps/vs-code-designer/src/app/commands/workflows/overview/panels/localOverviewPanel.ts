/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import { getRequestTriggerName, getTriggerName, HTTP_METHODS } from '@microsoft/logic-apps-shared';
import { managementApiPrefix, workflowTenantIdKey } from '../../../../../constants';
import { ext } from '../../../../../extensionVariables';
import { localize } from '../../../../../localize';
import { getLocalSettingsJson } from '../../../../utils/appSettings/localSettings';
import { getAzureConnectorDetailsForLocalProject } from '../../../azureConnectors/azureConnectorDetails';
import { getConnectionsJson, getLogicAppProjectRoot } from '../../../../utils/codeless/connection';
import { getAuthorizationToken } from '../../../../utils/codeless/getAuthorizationToken';
import { getRunningFuncTaskForProject } from '../../../../utils/funcCoreTools/funcHostTask';
import { launchProjectDebugger } from '../../../../utils/vsCodeConfig/launch';
import { isRuntimeUp } from '../../../../utils/startRuntimeApi';
import { getWorkflowProperties } from '../utils/overviewHelpers';
import { OverviewPanel } from './overviewPanel';
import type { IActionContext } from '@microsoft/vscode-azext-utils';
import type { ICallbackUrlResponse } from '@microsoft/vscode-extension-logic-apps';
import type { IRunningFuncTask } from '../../../../utils/funcCoreTools/funcHostTask';
import { readFileSync } from 'fs';
import { basename, dirname } from 'path';
import * as vscode from 'vscode';
import { sendRequest } from '../../../../utils/requestUtils';

export interface ProjectRuntime {
  baseUrl: string;
  task: IRunningFuncTask;
}

export default class LocalOverviewPanel extends OverviewPanel {
  protected readonly workflowFilePath: string;
  protected projectPath?: string;
  protected localSettings: Record<string, string> = {};

  constructor(context: IActionContext, node: vscode.Uri) {
    const workflowFilePath = node.fsPath;
    const workflowName = basename(dirname(workflowFilePath));
    const panelName = `${vscode.workspace.name}-${workflowName}-overview`;
    const panelTitle = `${workflowName}-overview`;

    super(context, workflowName, panelName, panelTitle, '2019-10-01-edge-preview', true);

    this.workflowFilePath = workflowFilePath;
  }

  protected async isEnvironmentReady(): Promise<boolean> {
    await this.resolveProjectPath();
    const projectRuntime = this.getProjectRuntime();
    return projectRuntime?.task.port ? await isRuntimeUp(projectRuntime.task.port) : false;
  }

  protected async initializeOverviewData(): Promise<void> {
    await this.ensureProjectRuntimeStarted();

    this.baseUrl = this.getBaseUrl();
    if (!this.baseUrl) {
      ext.outputChannel.appendLog(
        localize(
          'overviewCallbackUrlUnavailable',
          'Callback URL is not available because the workflow runtime is not running. Start debugging or run "func host start" to enable the Run Trigger button.'
        )
      );
    }

    this.localSettings = this.projectPath ? (await getLocalSettingsJson(this.context, this.projectPath)).Values || {} : {};

    this.workflowContent = JSON.parse(readFileSync(this.workflowFilePath, 'utf8'));
    this.triggerName = getTriggerName(this.workflowContent.definition);
    this.callbackInfo = this.baseUrl ? await this.getCallbackInfo(this.baseUrl) : undefined;

    if (this.projectPath) {
      this.azureDetails = await getAzureConnectorDetailsForLocalProject(this.context, this.projectPath);
      const connectionJson = await getConnectionsJson(this.projectPath);
      this.connectionData = connectionJson ? JSON.parse(connectionJson) : {};
    }

    this.accessToken = await this.getAccessToken();
    this.workflowProps = getWorkflowProperties(
      this.workflowName,
      this.workflowContent,
      this.localSettings,
      this.callbackInfo,
      this.triggerName
    );
  }

  protected getBaseUrl(): string | undefined {
    return this.getProjectRuntime()?.baseUrl;
  }

  protected async ensureProjectRuntimeStarted(): Promise<void> {
    await this.resolveProjectPath();
    if (!this.projectPath) {
      return;
    }

    const projectRuntime = this.getProjectRuntime();
    if (!projectRuntime?.task.port || !(await isRuntimeUp(projectRuntime.task.port))) {
      await launchProjectDebugger(this.context, this.projectPath);
    }
  }

  protected getProjectRuntime(): ProjectRuntime | undefined {
    const task = this.projectPath ? getRunningFuncTaskForProject(this.projectPath) : undefined;
    return task?.port
      ? {
          baseUrl: `http://localhost:${task.port}${managementApiPrefix}`,
          task,
        }
      : undefined;
  }

  protected isCurrentProjectRuntime(runtime: ProjectRuntime): boolean {
    const currentRuntime = this.getProjectRuntime();
    return currentRuntime?.task.runtimeInstanceId === runtime.task.runtimeInstanceId && currentRuntime.baseUrl === runtime.baseUrl;
  }

  private async resolveProjectPath(): Promise<void> {
    if (!this.projectPath) {
      this.projectPath = await getLogicAppProjectRoot(this.context, this.workflowFilePath);
    }
  }

  protected async getCallbackInfo(baseUrl: string): Promise<ICallbackUrlResponse | undefined> {
    const requestTriggerName = getRequestTriggerName(this.workflowContent.definition);
    if (requestTriggerName) {
      if (baseUrl) {
        try {
          const url = `${baseUrl}/workflows/${this.workflowName}/triggers/${requestTriggerName}/listCallbackUrl?api-version=${this.apiVersion}`;
          const response: string = await sendRequest(this.context, {
            url,
            method: HTTP_METHODS.POST,
          });
          return JSON.parse(response);
        } catch (error) {
          ext.outputChannel.appendLog(
            localize(
              'callbackUrlApiFailed',
              'Failed to get callback URL for workflow "{0}": {1}',
              this.workflowName,
              error instanceof Error ? error.message : String(error)
            )
          );
          return undefined;
        }
      }
    } else {
      const fallbackBaseUrl = baseUrl || `http://localhost:7071${managementApiPrefix}`;
      return {
        value: `${fallbackBaseUrl}/workflows/${this.workflowName}/triggers/${this.triggerName}/run?api-version=${this.apiVersion}`,
        method: HTTP_METHODS.POST,
      };
    }
  }

  protected async getAccessToken(): Promise<string> {
    return await getAuthorizationToken(this.localSettings[workflowTenantIdKey]);
  }

  protected getWorkflowNode(): vscode.Uri {
    return vscode.Uri.file(this.workflowFilePath);
  }
}
