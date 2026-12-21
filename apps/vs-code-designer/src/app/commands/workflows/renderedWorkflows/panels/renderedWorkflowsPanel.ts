import { assetsFolderName, managementApiPrefix, workflowAppApiVersion } from '../../../../../constants';
import { ext } from '../../../../../extensionVariables';
import { localize } from '../../../../../localize';
import { getLocalSettingsJson } from '../../../../utils/appSettings/localSettings';
import { getArtifactsInLocalProject } from '../../../../utils/codeless/artifacts';
import { cacheWebviewPanel, removeWebviewPanelFromCache } from '../../../../utils/codeless/common';
import { getConnectionsJson } from '../../../../utils/codeless/connection';
import { getParametersJson } from '../../../../utils/codeless/parameter';
import { startDesignTimeApi } from '../../../../utils/codeless/startDesignTimeApi';
import { tryGetLogicAppProjectRoot } from '../../../../utils/verifyIsProject';
import { getAzureConnectorDetailsForLocalProjectNonInteractive } from '../../../azureConnectors/azureConnectorDetails';
import { DesignerPanel } from '../../designer/panels/designerPanel';
import { getDesignTimeBundleVersion } from '../../../../utils/bundleFeed';
import type { IActionContext } from '@microsoft/vscode-azext-utils';
import type { DesignerPanelMetadata, FileDetails, RenderedWorkflowSource, StandardWorkflow } from '@microsoft/vscode-extension-logic-apps';
import { ExtensionCommand, ProjectName } from '@microsoft/vscode-extension-logic-apps';
import * as path from 'path';
import { Uri, ViewColumn, window, workspace } from 'vscode';

interface RenderedWorkflowsResponse {
  workflows: Array<StandardWorkflow & { name: string }>;
  assemblyPath?: string;
  buildTimeUtc?: string;
  sourceIsNewerThanBuild: boolean;
}

export class RenderedWorkflowsPanel extends DesignerPanel {
  private readonly documentPath: string;
  private readonly providerTypeName: string;
  private readonly renderedResponse: RenderedWorkflowsResponse;
  private panelMetadata?: DesignerPanelMetadata;

  constructor(context: IActionContext, documentPath: string, providerTypeName: string, renderedResponse: RenderedWorkflowsResponse) {
    const providerName = providerTypeName.split('.').at(-1) ?? providerTypeName;
    const panelName = `${workspace.name}-${providerTypeName}-rendered`;
    super(
      context,
      renderedResponse.workflows[0].name,
      panelName,
      workflowAppApiVersion,
      ext.webViewKey.renderedWorkflows,
      true,
      true,
      false,
      ''
    );
    this.documentPath = documentPath;
    this.providerTypeName = providerTypeName;
    this.renderedResponse = renderedResponse;
    this.panelName = panelName;
    this.workflowName = renderedResponse.workflows[0].name;
    this.panelGroupKey = ext.webViewKey.renderedWorkflows;
    this.baseUrl = '';
    this.workflowRuntimeBaseUrl = '';
    this.oauthRedirectUrl = '';
    this.runId = '';
    this.panelTitle = `${providerName} - Rendered workflows`;
  }

  public async create(): Promise<void> {
    const existingPanel = this.getExistingPanel();
    existingPanel?.dispose();

    const projectPath = await tryGetLogicAppProjectRoot(this.context, this.documentPath, true);
    if (!projectPath) {
      throw new Error(localize('projectPathUndefined', 'Unable to determine project root folder.'));
    }

    await startDesignTimeApi(this.context, projectPath);
    const designTimeInstance = ext.designTimeInstances.get(projectPath);
    if (!designTimeInstance?.port) {
      throw new Error(localize('designTimeNotRunning', 'The workflow design-time API is not running.'));
    }

    this.baseUrl = `http://localhost:${designTimeInstance.port}${managementApiPrefix}`;
    this.panel = window.createWebviewPanel(this.panelGroupKey, this.panelTitle, ViewColumn.Active, this.getPanelOptions());
    this.panel.iconPath = {
      light: Uri.file(path.join(ext.context.extensionPath, assetsFolderName, 'light', 'workflow.svg')),
      dark: Uri.file(path.join(ext.context.extensionPath, assetsFolderName, 'dark', 'workflow.svg')),
    };

    this.panelMetadata = await this.getPanelMetadata(projectPath);
    this.panel.webview.html = await this.getWebviewContent({
      connectionsData: this.panelMetadata.connectionsData,
      parametersData: this.panelMetadata.parametersData,
      localSettings: this.panelMetadata.localSettings,
      artifacts: this.panelMetadata.artifacts,
      azureDetails: this.panelMetadata.azureDetails,
      workflowDetails: this.panelMetadata.workflowDetails,
    });
    this.panelMetadata.mapArtifacts = this.mapArtifacts as Record<string, FileDetails[]>;
    this.panelMetadata.schemaArtifacts = this.schemaArtifacts as FileDetails[];

    this.panel.webview.onDidReceiveMessage(
      async (message) => await this.handleWebviewMessage(message),
      undefined,
      ext.context.subscriptions
    );
    this.panel.onDidDispose(() => removeWebviewPanelFromCache(this.panelGroupKey, this.panelName), undefined, ext.context.subscriptions);

    cacheWebviewPanel(this.panelGroupKey, this.panelName, this.panel);
    ext.context.subscriptions.push(this.panel);
  }

  private async getPanelMetadata(projectPath: string): Promise<DesignerPanelMetadata> {
    const selectedWorkflow = this.renderedResponse.workflows[0];
    const [connectionsData, parametersData, localSettingsJson, artifacts, extensionBundleVersion, azureDetails] = await Promise.all([
      getConnectionsJson(projectPath),
      getParametersJson(projectPath),
      getLocalSettingsJson(this.context, projectPath),
      getArtifactsInLocalProject(projectPath),
      getDesignTimeBundleVersion(projectPath),
      getAzureConnectorDetailsForLocalProjectNonInteractive(this.context, projectPath),
    ]);
    const localSettings = localSettingsJson.Values ?? {};
    const renderedWorkflowSource: RenderedWorkflowSource = {
      providerTypeName: this.providerTypeName,
      sourceFilePath: this.documentPath,
      buildTimeUtc: this.renderedResponse.buildTimeUtc,
      sourceIsNewerThanBuild: this.renderedResponse.sourceIsNewerThanBuild,
    };
    const workflowDetails = Object.fromEntries(
      this.renderedResponse.workflows.map((workflow) => [
        workflow.name,
        {
          definition: workflow.definition,
          kind: workflow.kind,
        },
      ])
    );

    return {
      panelId: this.panelName,
      appSettingNames: Object.keys(localSettings),
      standardApp: {
        name: selectedWorkflow.name,
        definition: selectedWorkflow.definition,
        kind: selectedWorkflow.kind,
        stateful: selectedWorkflow.kind.toLowerCase() === 'stateful',
      },
      connectionsData,
      parametersData,
      localSettings,
      azureDetails,
      accessToken: azureDetails.accessToken,
      workflowDetails,
      workflowName: selectedWorkflow.name,
      artifacts,
      schemaArtifacts: [],
      mapArtifacts: {},
      extensionBundleVersion,
      renderedWorkflows: this.renderedResponse.workflows,
      renderedWorkflowSource,
    };
  }

  private async handleWebviewMessage(message: any): Promise<void> {
    switch (message.command) {
      case ExtensionCommand.initialize:
        this.panel?.webview.postMessage({
          command: ExtensionCommand.initialize_frame,
          data: {
            project: ProjectName.designer,
            panelMetadata: this.panelMetadata,
            connectionData: this.connectionData,
            baseUrl: this.baseUrl,
            workflowRuntimeBaseUrl: '',
            apiVersion: this.apiVersion,
            apiHubServiceDetails: this.apiHubServiceDetails,
            readOnly: true,
            isLocal: true,
            isMonitoringView: false,
            oauthRedirectUrl: '',
            hostVersion: ext.extensionVersion,
            runId: '',
          },
        });
        break;
      case ExtensionCommand.getDesignerVersion:
        this.panel?.webview.postMessage({
          command: ExtensionCommand.getDesignerVersion,
          data: this.getDesignerVersion(),
        });
        break;
      case ExtensionCommand.logTelemetry: {
        const eventName = message.data.name ?? message.data.area;
        ext.telemetryReporter.sendTelemetryEvent(eventName, { ...message.data });
        break;
      }
      default:
        break;
    }
  }

  private panelTitle = '';
}
