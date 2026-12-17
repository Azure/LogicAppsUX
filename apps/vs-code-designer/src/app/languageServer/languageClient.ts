import type { AzureConnectorDetails, ConnectionsData } from '@microsoft/vscode-extension-logic-apps';
import type { IActionContext } from '@microsoft/vscode-azext-utils';
import * as fse from 'fs-extra';
import path from 'path';
import { MarkdownString, RelativePattern, window, workspace } from 'vscode';
import type { Disposable, WorkspaceFolder } from 'vscode';
import * as vscode from 'vscode';
import { LanguageClient } from 'vscode-languageclient/node';
import type { Executable, HoverMiddleware, LanguageClientOptions, ServerOptions } from 'vscode-languageclient/node';
import {
  getAzureConnectorDetailsForLocalProject,
  getAzureConnectorDetailsForLocalProjectNonInteractive,
} from '../commands/azureConnectors/azureConnectorDetails';
import { autoRuntimeDependenciesPathSettingKey, connectionsFileName, extensionCommand, localSettingsFileName } from '../../constants';
import { ext } from '../../extensionVariables';
import { localize } from '../../localize';
import { EncryptedLocalSettingsNotSupportedError } from '../utils/appSettings/localSettings';
import { readConnectionsFile } from '../utils/codeless/connection';
import { getDotNetCommand } from '../utils/dotnet/dotnet';
import { getPathKey } from '../utils/fs';
import { resolveSdkFromProject, restoreSdkForProject } from '../utils/sdkResolution';
import { getGlobalSetting } from '../utils/vsCodeConfig/settings';
import { filterCompletionResult } from './completionFilter';

const trustedHoverCommands = [extensionCommand.sdkLspApplyEdits];

export interface WorkflowMetadata {
  workflowName: string;
  triggerName: string;
}

export interface LogicAppsLanguageClient {
  projectRoot: string;
  sendNotification(method: string, params: unknown): Promise<void>;
  getWorkflowMetadata(workflowFilePath: string, workflowName?: string): Promise<WorkflowMetadata | undefined>;
  dispose(): Promise<void>;
}

export type FatalLanguageClientErrorHandler = (error: Error) => Promise<void>;

interface DynamicInvokeConfigSnapshot {
  baseUrl: string;
  bearerToken: string;
  resourceGroup: string;
  subscriptionId: string;
}

export async function createLogicAppsLanguageClient(
  context: IActionContext,
  projectRoot: string,
  workspaceFolder: WorkspaceFolder,
  onFatalError?: FatalLanguageClientErrorHandler
): Promise<LogicAppsLanguageClient | undefined> {
  const normalizedProjectRoot = path.normalize(path.resolve(projectRoot));
  const { lspServerPath, sdkNupkgPath: resolvedSdkNupkgPath } = await resolveLanguageServerPaths(normalizedProjectRoot);
  let sdkNupkgPath = resolvedSdkNupkgPath;

  if (!lspServerPath) {
    window.showWarningMessage('Install or repair Logic Apps language server dependencies before starting C# workflow authoring.');
    return;
  }

  if (!sdkNupkgPath) {
    const restoreAction = localize('restoreSdkAndRetry', 'Restore SDK and retry');
    const selection = await window.showWarningMessage(
      localize('restoreSdkBeforeAuthoring', 'Restore the Logic App project SDK package before starting C# workflow authoring.'),
      restoreAction
    );
    if (selection !== restoreAction) {
      return;
    }

    try {
      await restoreSdkForProject(normalizedProjectRoot);
      sdkNupkgPath = (await resolveSdkFromProject(normalizedProjectRoot))?.sdkNupkgPath;
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      ext.outputChannel.appendLog(localize('restoreSdkFailed', '[SDK Resolution] Failed to restore project SDK: {0}', errorMessage));
      window.showErrorMessage(
        localize('restoreSdkFailedUser', 'Failed to restore the Logic App project SDK. Check the output window for details.')
      );
      return;
    }

    if (!sdkNupkgPath) {
      window.showErrorMessage(
        localize(
          'resolveSdkAfterRestoreFailed',
          'The Logic App project SDK could not be resolved after restore. Check the output window for details.'
        )
      );
      return;
    }
  }

  const azureDetails = await getAzureConnectorDetailsForLocalProject(context, normalizedProjectRoot, {
    allowEncryptedSettings: false,
  });
  const serverArgs = [lspServerPath, '--sdk', sdkNupkgPath];
  let connections: ConnectionsData | null = null;
  try {
    connections = await readConnectionsFile(normalizedProjectRoot);
  } catch (error) {
    showConnectionsFileError(error);
  }
  const dynamicInvokeOptions = getDynamicInvokeConfigSnapshot(azureDetails);

  if (process.env.LSP_WAIT_FOR_DEBUGGER === 'true') {
    serverArgs.push('--wait-for-debugger');
    ext.outputChannel.appendLog(localize('lspWaitForDebugger', 'LSP Server starting in debug mode - attach a debugger to continue'));
  }

  const fileSystemWatcher = workspace.createFileSystemWatcher(new RelativePattern(workspaceFolder, '**/*.cs'));
  const connectionsWatcher = workspace.createFileSystemWatcher(new RelativePattern(normalizedProjectRoot, connectionsFileName));
  const localSettingsWatcher = workspace.createFileSystemWatcher(new RelativePattern(normalizedProjectRoot, localSettingsFileName));
  let languageClient!: LanguageClient;
  let disposed = false;
  let connectionsUpdateQueue = Promise.resolve();
  const queueConnectionsUpdate = (allowMissing: boolean) => {
    connectionsUpdateQueue = connectionsUpdateQueue
      .then(async () => {
        let updatedConnections: ConnectionsData | null;
        try {
          updatedConnections = await readConnectionsFile(normalizedProjectRoot);
        } catch (error) {
          showConnectionsFileError(error);
          return;
        }

        if (updatedConnections !== null) {
          await languageClient.sendNotification('custom/updateConnections', updatedConnections);
        } else if (allowMissing) {
          await languageClient.sendNotification('custom/updateConnections', null);
        }
      })
      .catch((error) => {
        console.error('[LSP] Failed to send connections update:', error);
      });
  };
  let apiConfigUpdateQueue = Promise.resolve();
  const queueApiConfigUpdate = () => {
    const previousUpdate = apiConfigUpdateQueue;
    apiConfigUpdateQueue = (async () => {
      await previousUpdate;
      if (disposed) {
        return;
      }

      try {
        const updatedAzureDetails = await getAzureConnectorDetailsForLocalProjectNonInteractive(context, normalizedProjectRoot);
        if (!disposed) {
          await languageClient.sendNotification('custom/updateApiConfig', getDynamicInvokeConfigSnapshot(updatedAzureDetails));
        }
      } catch (error) {
        ext.outputChannel?.appendLog(
          localize('lspApiConfigRefreshFailed', 'Failed to refresh the Logic Apps language server API configuration: {0}', String(error))
        );
        if (error instanceof EncryptedLocalSettingsNotSupportedError) {
          await window.showErrorMessage(error.message);
          // Fatal shutdown can wait for the current client start to finish, so awaiting it here would deadlock startup.
          onFatalError?.(error);
        }
      }
    })();
  };

  const hoverMiddleware: HoverMiddleware = {
    provideHover: async (document, position, token, next) => {
      const response = await next(document, position, token);
      if (!response) {
        return;
      }

      response.contents = response.contents.map((content) => {
        if (content instanceof MarkdownString) {
          content.supportHtml = true;
          content.isTrusted = { enabledCommands: trustedHoverCommands };
          content.supportThemeIcons = true;
          return content;
        }
        const alteredContent = new MarkdownString(typeof content === 'string' ? content : content.value, true);

        alteredContent.supportHtml = true;
        alteredContent.isTrusted = { enabledCommands: trustedHoverCommands };
        return alteredContent;
      });

      return response;
    },
  };

  const run: Executable = {
    command: getDotNetCommand(),
    args: serverArgs,
  };
  const serverOptions: ServerOptions = { run, debug: run };
  const telemetryConnectionString = getTelemetryConnectionString();
  const clientOptions: LanguageClientOptions = {
    documentSelector: [
      {
        scheme: 'file',
        language: 'csharp',
        pattern: getWorkspaceFolderDocumentPattern(workspaceFolder.uri.fsPath),
      },
    ],
    workspaceFolder,
    synchronize: {
      fileEvents: fileSystemWatcher,
    },
    initializationOptions: {
      projectRoot: normalizedProjectRoot,
      apiConfig: dynamicInvokeOptions,
      connections,
      telemetry: {
        connectionString: telemetryConnectionString,
        enabled: Boolean(telemetryConnectionString) && vscode.env.isTelemetryEnabled,
        samplingRate: 100,
        sessionId: vscode.env.sessionId,
      },
    },
    middleware: {
      provideHover: hoverMiddleware.provideHover,
      provideCompletionItem: async (document, position, completionContext, token, next) => {
        const result = await next(document, position, completionContext, token);
        return filterCompletionResult(result);
      },
    },
  };

  const workspaceFolderKey = getPathKey(workspaceFolder.uri.fsPath);
  languageClient = new LanguageClient(
    `logicAppsLanguageServer:${workspaceFolderKey}`,
    `Logic Apps language server (${workspaceFolder.name})`,
    serverOptions,
    clientOptions
  );
  let disposables: Disposable[] = [
    fileSystemWatcher,
    connectionsWatcher,
    localSettingsWatcher,
    connectionsWatcher.onDidChange(() => queueConnectionsUpdate(false)),
    connectionsWatcher.onDidCreate(() => queueConnectionsUpdate(false)),
    connectionsWatcher.onDidDelete(() => queueConnectionsUpdate(true)),
    localSettingsWatcher.onDidChange(queueApiConfigUpdate),
    localSettingsWatcher.onDidCreate(queueApiConfigUpdate),
    localSettingsWatcher.onDidDelete(queueApiConfigUpdate),
    vscode.authentication.onDidChangeSessions(queueApiConfigUpdate),
  ];

  const dispose = async (): Promise<void> => {
    disposed = true;
    for (const disposable of disposables) {
      disposable.dispose();
    }
    disposables = [];
    await languageClient.dispose();
  };

  try {
    await languageClient.start();
  } catch (error) {
    await dispose().catch(() => undefined);
    throw error;
  }

  return {
    projectRoot: normalizedProjectRoot,
    sendNotification: (method, params) => languageClient.sendNotification(method, params),
    getWorkflowMetadata: async (workflowFilePath, workflowName) => {
      try {
        const response = await languageClient.sendRequest<WorkflowMetadata | null>('custom/getWorkflowMetadata', {
          uri: workflowFilePath,
          workflowName,
        });

        if (!response) {
          console.warn('[LSP] No workflow metadata returned from server');
          return undefined;
        }

        return response;
      } catch (error) {
        console.error('[LSP] Failed to get workflow metadata:', error);
        return undefined;
      }
    },
    dispose,
  };
}

function getDynamicInvokeConfigSnapshot(azureDetails: AzureConnectorDetails): DynamicInvokeConfigSnapshot {
  if (!azureDetails.enabled || !azureDetails.subscriptionId) {
    return {
      baseUrl: '',
      bearerToken: '',
      resourceGroup: '',
      subscriptionId: '',
    };
  }

  const configuredBaseUrl = azureDetails.workflowManagementBaseUrl?.trim();
  return {
    baseUrl: (configuredBaseUrl || 'https://management.azure.com').replace(/\/+$/, ''),
    bearerToken: azureDetails.accessToken ?? '',
    resourceGroup: azureDetails.resourceGroupName ?? '',
    subscriptionId: azureDetails.subscriptionId,
  };
}

function getWorkspaceFolderDocumentPattern(workspaceFolderPath: string): string {
  const escapedPath = workspaceFolderPath.replace(/\\/g, '/').replace(/[?*{}[\]]/g, (character) => {
    if (character === '[') {
      return '[[]';
    }
    if (character === ']') {
      return '[]]';
    }
    return `[${character}]`;
  });
  return `${escapedPath.endsWith('/') ? escapedPath : `${escapedPath}/`}**/*.cs`;
}

async function resolveLanguageServerPaths(projectRoot: string) {
  const dependenciesPath = getGlobalSetting<string>(autoRuntimeDependenciesPathSettingKey);
  if (!dependenciesPath) {
    return { lspServerPath: undefined, sdkNupkgPath: undefined };
  }

  const devLspServerPath = process.env.LSP_SERVER_DEV_PATH;
  let lspServerPath: string | undefined;
  if (devLspServerPath && (await fse.pathExists(devLspServerPath))) {
    lspServerPath = devLspServerPath;
    console.log(`[LSP] Using development server: ${lspServerPath}`);
  } else {
    lspServerPath = path.join(dependenciesPath, 'LSPServer', 'LogicAppsLanguageServer.dll');
    if (!(await fse.pathExists(lspServerPath))) {
      lspServerPath = undefined;
    }
  }

  const sdkNupkgPath = (await resolveSdkFromProject(projectRoot))?.sdkNupkgPath;
  return { lspServerPath, sdkNupkgPath };
}

function showConnectionsFileError(error: unknown): void {
  const errorMessage = error instanceof Error ? error.message : String(error);
  window.showErrorMessage(`Failed to load connections.json: ${errorMessage}`);
}

function getTelemetryConnectionString(): string | undefined {
  const debugTelemetry = process?.env?.DEBUGTELEMETRY;
  if (debugTelemetry === 'v') {
    console.log('[LSP] Debug telemetry mode enabled - telemetry will be logged locally');
    return 'debug';
  }

  if (ext.telemetryString && ext.telemetryString !== 'setInGitHubBuild') {
    console.log('[LSP] Using production telemetry connection string');
    return ext.telemetryString;
  }

  console.log('[LSP] No telemetry connection string configured');
  return undefined;
}
