/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import { HTTP_METHODS, isNullOrUndefined } from '@microsoft/logic-apps-shared';
import { sendRequestWithTimeout } from '@microsoft/vscode-azext-azureutils';
import { ext } from '../../../../../extensionVariables';
import { getLocalSettingsJson } from '../../../../utils/appSettings/localSettings';
import { getAzureConnectorDetailsForLocalProject } from '../../../azureConnectors/azureConnectorDetails';
import { getConnectionsJson, getLogicAppProjectRoot } from '../../../../utils/codeless/connection';
import { launchProjectDebugger } from '../../../../utils/vsCodeConfig/launch';
import { isRuntimeUp } from '../../../../utils/startRuntimeApi';
import { getRunningFuncTaskForProject } from '../../../../utils/funcCoreTools/funcHostTask';
import { getCodefulWorkflowPropertiesList, getCodefulWorkflowCallbackInfo } from '../utils/codefulHelpers';
import { getWorkflowPropertiesListSignature } from '../utils/overviewHelpers';
import LocalOverviewPanel from './localOverviewPanel';
import type { IActionContext } from '@microsoft/vscode-azext-utils';
import { ExtensionCommand } from '@microsoft/vscode-extension-logic-apps';
import { basename, dirname } from 'path';
import * as vscode from 'vscode';
import type { CodefulWorkflowData, OverviewWorkflowProperties } from '../utils/types';
import { designerApiLoadTimeout, managementApiPrefix } from '../../../../../constants';
import { localize } from '../../../../../localize';
import { delay } from '../../../../utils/delay';

interface CodefulRuntimeIdentity {
  baseUrl: string;
  port: number;
  runtimeInstanceId: string;
}

export default class LocalCodefulOverviewPanel extends LocalOverviewPanel {
  private codefulRuntimeInstanceId?: string;
  private isCodefulRuntimeMetadataConfirmed = false;
  private isCodefulRuntimeMetadataRefreshInProgress = false;
  private workflowPropertiesListSignature = '';

  constructor(context: IActionContext, node: vscode.Uri) {
    super(context, node);
    this.isCodefulOverview = true;

    const projectName = basename(dirname(this.workflowFilePath));
    this.panelName = `${vscode.workspace.name}-${projectName}-codeful-overview`;
    this.panelTitle = `${projectName}-overview`;
  }

  protected async initializeOverviewData(): Promise<void> {
    this.projectPath = await getLogicAppProjectRoot(this.context, this.workflowFilePath);

    const existingRuntime = this.getCodefulRuntimeIdentity();
    if (!isNullOrUndefined(this.projectPath) && (!existingRuntime || !(await isRuntimeUp(existingRuntime.port)))) {
      await launchProjectDebugger(this.context, this.projectPath);
    }

    this.localSettings = this.projectPath ? (await getLocalSettingsJson(this.context, this.projectPath)).Values || {} : {};

    const runtimeWorkflowData = await this.waitForCodefulRuntimeMetadata();
    this.baseUrl = runtimeWorkflowData.runtime.baseUrl;
    this.codefulRuntimeInstanceId = runtimeWorkflowData.runtime.runtimeInstanceId;
    this.isCodefulRuntimeMetadataConfirmed = true;
    this.workflowPropertiesList = runtimeWorkflowData.workflowPropertiesList;
    this.workflowPropertiesListSignature = getWorkflowPropertiesListSignature(this.workflowPropertiesList);

    this.workflowProps = this.workflowPropertiesList[0];
    this.workflowName = this.workflowProps.name;
    this.triggerName = this.workflowProps.triggerName;
    this.callbackInfo = this.workflowProps.callbackInfo;

    if (this.projectPath) {
      this.azureDetails = await getAzureConnectorDetailsForLocalProject(this.context, this.projectPath);
      const connectionJson = await getConnectionsJson(this.projectPath);
      this.connectionData = connectionJson ? JSON.parse(connectionJson) : {};
    }

    this.accessToken = await this.getAccessToken();
  }

  protected async onIntervalTick(): Promise<void> {
    const runtime = this.getCodefulRuntimeIdentity();
    if (!runtime) {
      this.codefulRuntimeInstanceId = undefined;
      this.isCodefulRuntimeMetadataConfirmed = false;
      return;
    }

    if (runtime.runtimeInstanceId !== this.codefulRuntimeInstanceId) {
      this.codefulRuntimeInstanceId = runtime.runtimeInstanceId;
      this.isCodefulRuntimeMetadataConfirmed = false;
    }

    if (this.isCodefulRuntimeMetadataConfirmed || this.isCodefulRuntimeMetadataRefreshInProgress) {
      return;
    }

    this.isCodefulRuntimeMetadataRefreshInProgress = true;
    try {
      await this.refreshCodefulRuntimeMetadata(runtime);
    } catch (error) {
      this.isCodefulRuntimeMetadataConfirmed = false;
      const errorMessage = error instanceof Error ? error.message : String(error);
      ext.outputChannel.appendLog(
        localize('codefulWorkflowMetadataRefreshFailed', 'Failed to refresh codeful workflow metadata: {0}', errorMessage)
      );
    } finally {
      this.isCodefulRuntimeMetadataRefreshInProgress = false;
    }
  }

  protected getBaseUrl(): string | undefined {
    return this.getCodefulRuntimeIdentity()?.baseUrl;
  }

  protected async handleCallbackInfoUpdate(baseUrl: string): Promise<void> {
    const callbackInfoUpdates = await Promise.all(
      (this.workflowPropertiesList ?? []).map(async (workflow) => ({
        workflowName: workflow.name,
        callbackInfo: workflow.triggerName
          ? await getCodefulWorkflowCallbackInfo(
              this.context,
              baseUrl,
              workflow.name,
              workflow.triggerName,
              this.apiVersion,
              workflow.isCallbackUrlSupported ?? false
            )
          : undefined,
      }))
    );

    for (const update of callbackInfoUpdates) {
      const workflowProperty = this.workflowPropertiesList?.find((workflow) => workflow.name === update.workflowName);
      if (
        update.callbackInfo?.value !== workflowProperty?.callbackInfo?.value ||
        update.callbackInfo?.basePath !== workflowProperty?.callbackInfo?.basePath
      ) {
        if (workflowProperty) {
          workflowProperty.callbackInfo = update.callbackInfo;
        }
        this.panel?.webview.postMessage({
          command: ExtensionCommand.update_callback_info,
          data: {
            workflowName: update.workflowName,
            callbackInfo: update.callbackInfo,
          },
        });
      }
    }
    this.callbackInfo = this.workflowPropertiesList?.[0]?.callbackInfo;
  }

  private async refreshCodefulRuntimeMetadata(runtime: CodefulRuntimeIdentity): Promise<void> {
    const refreshedWorkflowPropertiesList = await this.getCodefulRuntimeMetadata(runtime, Date.now() + designerApiLoadTimeout);
    if (!refreshedWorkflowPropertiesList) {
      return;
    }

    const refreshedSignature = getWorkflowPropertiesListSignature(refreshedWorkflowPropertiesList);
    this.isCodefulRuntimeMetadataConfirmed = true;

    if (refreshedSignature !== this.workflowPropertiesListSignature) {
      this.workflowPropertiesList = refreshedWorkflowPropertiesList;
      this.workflowProps = this.workflowPropertiesList[0];
      this.workflowName = this.workflowProps.name;
      this.triggerName = this.workflowProps.triggerName;
      this.callbackInfo = this.workflowProps.callbackInfo;
      this.workflowPropertiesListSignature = refreshedSignature;
      this.panel?.webview.postMessage({
        command: ExtensionCommand.update_workflow_properties,
        data: {
          workflowProperties: this.workflowProps,
          workflowPropertiesList: this.workflowPropertiesList,
          kind: this.workflowProps.kind,
        },
      });
    }
  }

  private async waitForCodefulRuntimeMetadata(
    timeoutMs = designerApiLoadTimeout
  ): Promise<{ runtime: CodefulRuntimeIdentity; workflowPropertiesList: OverviewWorkflowProperties[] }> {
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
      const runtime = this.getCodefulRuntimeIdentity();
      if (runtime) {
        const workflowPropertiesList = await this.getCodefulRuntimeMetadata(runtime, deadline);
        if (workflowPropertiesList) {
          return { runtime, workflowPropertiesList };
        }
      }

      const remainingMs = deadline - Date.now();
      if (remainingMs > 0) {
        await delay(Math.min(1000, remainingMs));
      }
    }

    throw new Error(
      localize(
        'codefulWorkflowListApiTimeout',
        'The workflow runtime did not return any codeful workflows. Check the workflow build and runtime output, then try again.'
      )
    );
  }

  private async getCodefulRuntimeMetadata(
    runtime: CodefulRuntimeIdentity,
    deadline: number
  ): Promise<OverviewWorkflowProperties[] | undefined> {
    const runtimeWorkflows = await this.getRuntimeCodefulWorkflows(runtime.baseUrl, deadline);
    if (runtimeWorkflows.length === 0 || !this.isCurrentCodefulRuntime(runtime)) {
      return undefined;
    }

    const workflowPropertiesList = await getCodefulWorkflowPropertiesList(
      this.context,
      runtimeWorkflows,
      runtime.baseUrl,
      this.apiVersion,
      this.localSettings
    );

    // NOTE(aeldridge): Confirm that the runtime we fetched metadata for is still the current one before returning the properties list.
    // If not, the data is stale and should not be used.
    return this.isCurrentCodefulRuntime(runtime) ? workflowPropertiesList : undefined;
  }

  private async getRuntimeCodefulWorkflows(
    baseUrl: string,
    deadline = Date.now() + designerApiLoadTimeout
  ): Promise<CodefulWorkflowData[]> {
    const workflowsUrl = `${baseUrl}/workflows?api-version=${this.apiVersion}`;
    const maxRetries = 4;
    const initialDelayMs = 1000;

    for (let attempt = 0; attempt < maxRetries; attempt++) {
      const requestTimeoutMs = deadline - Date.now();
      if (requestTimeoutMs <= 0) {
        break;
      }

      let workflows:
        | {
            name: string;
            kind?: string;
            triggers?: Record<string, { type?: string; kind?: string; properties?: { type?: string; kind?: string } }>;
          }[]
        | undefined;

      try {
        const workflowsResponse = await sendRequestWithTimeout(
          this.context,
          {
            url: workflowsUrl,
            method: HTTP_METHODS.GET,
          },
          requestTimeoutMs,
          undefined
        );
        const parsed = JSON.parse(workflowsResponse.bodyAsText ?? '');
        workflows = Array.isArray(parsed) ? parsed : (parsed?.value ?? []);
      } catch (error) {
        if (attempt === maxRetries - 1 || Date.now() >= deadline) {
          ext.outputChannel.appendLog(
            localize(
              'codefulWorkflowListApiFailed',
              'Failed to get codeful workflows from the runtime at "{0}": {1}',
              workflowsUrl,
              error instanceof Error ? error.message : String(error)
            )
          );
        }
      }

      if (workflows && workflows.length > 0) {
        return workflows.map((workflow) => {
          const [triggerName, trigger] = Object.entries(workflow.triggers ?? {})[0] ?? [];
          const triggerType = trigger?.properties?.type ?? trigger?.type;
          if (!triggerName || !triggerType) {
            throw new Error(
              localize(
                'codefulWorkflowTriggerMetadataMissing',
                'The workflow runtime did not return trigger metadata for codeful workflow "{0}".',
                workflow.name
              )
            );
          }

          return {
            workflowName: workflow.name,
            workflowKind: workflow.kind ?? 'Stateful',
            triggerName,
            triggerType,
            triggerKind: trigger?.properties?.kind ?? trigger?.kind,
          };
        });
      }

      const remainingMs = deadline - Date.now();
      if (attempt < maxRetries - 1 && remainingMs > 0) {
        await delay(Math.min(initialDelayMs * 2 ** attempt, remainingMs));
      }
    }

    return [];
  }

  private getCodefulRuntimeIdentity(): CodefulRuntimeIdentity | undefined {
    if (!this.projectPath) {
      return undefined;
    }

    const runningTask = getRunningFuncTaskForProject(this.projectPath);
    if (!runningTask?.port || !runningTask.runtimeInstanceId) {
      return undefined;
    }

    return {
      baseUrl: `http://localhost:${runningTask.port}${managementApiPrefix}`,
      port: runningTask.port,
      runtimeInstanceId: runningTask.runtimeInstanceId,
    };
  }

  private isCurrentCodefulRuntime(runtime: CodefulRuntimeIdentity): boolean {
    const currentRuntime = this.getCodefulRuntimeIdentity();
    return currentRuntime?.runtimeInstanceId === runtime.runtimeInstanceId && currentRuntime.baseUrl === runtime.baseUrl;
  }
}
