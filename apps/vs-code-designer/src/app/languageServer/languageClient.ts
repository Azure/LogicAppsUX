import type { IActionContext } from '@microsoft/vscode-azext-utils';
import { callWithTelemetryAndErrorHandling } from '@microsoft/vscode-azext-utils';
import { autoRuntimeDependenciesPathSettingKey, connectionsFileName, extensionCommand, onStartLanguageClient } from '../../constants';
import { workspace, window, MarkdownString, RelativePattern } from 'vscode';
import type { Disposable, WorkspaceFolder } from 'vscode';
import type { Executable, ServerOptions, LanguageClientOptions, HoverMiddleware } from 'vscode-languageclient/node';
import { LanguageClient } from 'vscode-languageclient/node';
import { ext } from '../../extensionVariables';
import path from 'path';
import * as fse from 'fs-extra';
import { getGlobalSetting } from '../utils/vsCodeConfig/settings';
import type { AzureConnectorDetails } from '@microsoft/vscode-extension-logic-apps';
import { getAzureConnectorDetailsForLocalProject } from '../commands/azureConnectors/azureConnectorDetails';
import * as vscode from 'vscode';
import { filterCompletionResult } from './completionFilter';
import { getDotNetCommand } from '../utils/dotnet/dotnet';
import { localize } from '../../localize';
import { resolveSdkFromProject, restoreSdkForProject } from '../utils/sdkResolution';
import { getPathKey } from '../utils/fs';
import { getContainingWorkspaceFolder } from '../utils/workspace';

const trustedHoverCommands = [extensionCommand.sdkLspApplyEdits];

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

interface LogicAppsLanguageClientHandle {
  client: LanguageClient;
  disposables: Disposable[];
  projectRoot: string;
  workspaceFolderKey: string;
}

interface DesiredLanguageClient {
  projectRoot: string;
  workspaceFolder: WorkspaceFolder;
  workspaceFolderKey: string;
}

interface PendingLanguageClientNotification {
  method: string;
  params: unknown;
  reject: (reason?: unknown) => void;
  resolve: () => void;
}

class LogicAppsLanguageClientManager {
  protected lspServerPath: string | undefined;
  protected sdkNupkgPath: string | undefined;
  private readonly projectPath: string;
  protected readonly context: IActionContext;

  constructor(
    context: IActionContext,
    projectPath: string,
    private readonly workspaceFolder: WorkspaceFolder
  ) {
    this.context = context;
    this.projectPath = path.normalize(path.resolve(projectPath));
  }

  public async start(): Promise<LogicAppsLanguageClientHandle | undefined> {
    const { lspServerPath, sdkNupkgPath } = await this.resolveLanguageServerPaths();

    this.lspServerPath = lspServerPath;
    this.sdkNupkgPath = sdkNupkgPath;

    if (!this.lspServerPath) {
      window.showWarningMessage('Install or repair Logic Apps language server dependencies before starting C# workflow authoring.');
      return;
    }

    if (!this.sdkNupkgPath) {
      const restoreAction = localize('restoreSdkAndRetry', 'Restore SDK and retry');
      const selection = await window.showWarningMessage(
        localize('restoreSdkBeforeAuthoring', 'Restore the Logic App project SDK package before starting C# workflow authoring.'),
        restoreAction
      );
      if (selection !== restoreAction) {
        return;
      }

      try {
        await restoreSdkForProject(this.projectPath);
        this.sdkNupkgPath = (await resolveSdkFromProject(this.projectPath))?.sdkNupkgPath;
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        ext.outputChannel.appendLog(localize('restoreSdkFailed', '[SDK Resolution] Failed to restore project SDK: {0}', errorMessage));
        window.showErrorMessage(
          localize('restoreSdkFailedUser', 'Failed to restore the Logic App project SDK. Check the output window for details.')
        );
        return;
      }

      if (!this.sdkNupkgPath) {
        window.showErrorMessage(
          localize(
            'resolveSdkAfterRestoreFailed',
            'The Logic App project SDK could not be resolved after restore. Check the output window for details.'
          )
        );
        return;
      }
    }

    const projectMetadata = await this.getProjectMetadata();

    // Build server arguments (removed --connections)
    const serverArgs = [this.lspServerPath, '--sdk', this.sdkNupkgPath];

    // Load connections from file
    const initialConnections = await this.readConnectionsFile(projectMetadata.connectionFilePath);
    const connections = initialConnections.status === 'loaded' ? initialConnections.connections : null;

    // Get initial API config from settings or defaults
    const dynamicInvokeOptions = {
      baseUrl: 'https://management.azure.com',
      subscriptionId: projectMetadata.azureDetails.subscriptionId,
      resourceGroup: projectMetadata.azureDetails.resourceGroupName,
      bearerToken: projectMetadata.accessToken,
    };

    // Support for debugger wait mode in development
    if (process.env.LSP_WAIT_FOR_DEBUGGER === 'true') {
      serverArgs.push('--wait-for-debugger');
      ext.outputChannel.appendLog(localize('lspWaitForDebugger', 'LSP Server starting in debug mode - attach a debugger to continue'));
    }

    const workspacePattern = new RelativePattern(this.workspaceFolder, '**/*.cs');
    const fileSystemWatcher = workspace.createFileSystemWatcher(workspacePattern);

    // Watch connections.json for changes
    const connectionsWatcher = workspace.createFileSystemWatcher(new RelativePattern(this.projectPath, connectionsFileName));
    let languageClient!: LanguageClient;
    let connectionsUpdateQueue = Promise.resolve();
    const queueConnectionsUpdate = (allowMissing: boolean) => {
      connectionsUpdateQueue = connectionsUpdateQueue
        .then(async () => {
          const updatedConnections = await this.readConnectionsFile(projectMetadata.connectionFilePath);
          if (updatedConnections.status === 'loaded') {
            await languageClient.sendNotification('custom/updateConnections', updatedConnections.connections);
          } else if (allowMissing && updatedConnections.status === 'missing') {
            await languageClient.sendNotification('custom/updateConnections', null);
          }
        })
        .catch((error) => {
          console.error('[LSP] Failed to send connections update:', error);
        });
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

    const telemetryConnectionString = this.getTelemetryConnectionString();
    const clientOptions: LanguageClientOptions = {
      documentSelector: [
        {
          scheme: 'file',
          language: 'csharp',
          pattern: getWorkspaceFolderDocumentPattern(this.workspaceFolder.uri.fsPath),
        },
      ],
      workspaceFolder: this.workspaceFolder,
      synchronize: {
        fileEvents: fileSystemWatcher,
      },
      initializationOptions: {
        projectRoot: this.projectPath,
        apiConfig: dynamicInvokeOptions,
        connections: connections,
        telemetry: {
          connectionString: telemetryConnectionString,
          enabled: Boolean(telemetryConnectionString) && vscode.env.isTelemetryEnabled,
          samplingRate: 100,
          sessionId: vscode.env.sessionId,
        },
      },
      middleware: {
        provideHover: hoverMiddleware.provideHover,
        provideCompletionItem: async (document, position, context, token, next) => {
          const result = await next(document, position, context, token);
          return filterCompletionResult(result);
        },
      },
    };

    // Create the language client and start the client.
    const workspaceFolderKey = getPathKey(this.workspaceFolder.uri.fsPath);
    const clientId = `logicAppsLanguageServer:${workspaceFolderKey}`;
    languageClient = new LanguageClient(
      clientId,
      `Logic Apps language server (${this.workspaceFolder.name})`,
      serverOptions,
      clientOptions
    );
    const disposables = [
      fileSystemWatcher,
      connectionsWatcher,
      connectionsWatcher.onDidChange(() => queueConnectionsUpdate(false)),
      connectionsWatcher.onDidCreate(() => queueConnectionsUpdate(false)),
      connectionsWatcher.onDidDelete(() => queueConnectionsUpdate(true)),
    ];

    try {
      await languageClient.start();
      return {
        client: languageClient,
        disposables,
        projectRoot: this.projectPath,
        workspaceFolderKey,
      };
    } catch (error) {
      for (const disposable of disposables) {
        disposable.dispose();
      }
      await languageClient.dispose().catch(() => undefined);
      throw error;
    }
  }

  private async resolveLanguageServerPaths() {
    const dependenciesPath = getGlobalSetting<string>(autoRuntimeDependenciesPathSettingKey);
    if (!dependenciesPath) {
      return { lspServerPath: undefined, sdkNupkgPath: undefined };
    }

    // Support for development mode - override with environment variable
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

    const sdkNupkgPath = (await resolveSdkFromProject(this.projectPath))?.sdkNupkgPath;

    return { lspServerPath, sdkNupkgPath };
  }

  private async getProjectMetadata() {
    const azureDetails: AzureConnectorDetails = await getAzureConnectorDetailsForLocalProject(this.context, this.projectPath);
    const connectionFilePath: string = path.join(this.projectPath, connectionsFileName);

    return {
      connectionFilePath,
      azureDetails,
      accessToken: azureDetails.accessToken,
    };
  }

  /**
   * Loads connections from a JSON file.
   * Returns the parsed connections object or null if the file doesn't exist or can't be parsed.
   */
  private async readConnectionsFile(
    filePath: string
  ): Promise<{ status: 'loaded'; connections: unknown } | { status: 'missing' } | { status: 'invalid' }> {
    try {
      if (!(await fse.pathExists(filePath))) {
        return { status: 'missing' };
      }

      const fileContent = await fse.readFile(filePath, 'utf-8');
      const connections = JSON.parse(fileContent);
      return { status: 'loaded', connections };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      window.showErrorMessage(`Failed to load connections.json: ${errorMessage}`);
      return { status: 'invalid' };
    }
  }

  /**
   * Gets the Application Insights connection string for telemetry.
   * Priority: DEBUGTELEMETRY env variable > ext.telemetryString
   */
  private getTelemetryConnectionString(): string | undefined {
    // Check if DEBUGTELEMETRY is set (for local debugging)
    const debugTelemetry = process?.env?.DEBUGTELEMETRY;
    if (debugTelemetry === 'v') {
      console.log('[LSP] Debug telemetry mode enabled - telemetry will be logged locally');
      return 'debug'; // Special value to indicate debug mode
    }

    // Use production telemetry string from extension variables
    if (ext.telemetryString && ext.telemetryString !== 'setInGitHubBuild') {
      console.log('[LSP] Using production telemetry connection string');
      return ext.telemetryString;
    }

    console.log('[LSP] No telemetry connection string configured');
    return undefined;
  }
}

class LogicAppsLanguageClientRegistry {
  private readonly clients = new Map<string, LogicAppsLanguageClientHandle>();
  private readonly flushingNotificationQueues = new Set<string>();
  private readonly pendingNotifications = new Map<string, PendingLanguageClientNotification[]>();
  private readonly startingClients = new Map<string, Promise<void>>();
  private readonly stoppingClients = new Map<string, Promise<void>>();
  private desiredClients = new Map<string, DesiredLanguageClient>();
  private reportedDuplicateSignatures = new Set<string>();
  private reconciliationQueue = Promise.resolve();
  private desiredProjectRoots: string[] = [];
  private desiredCodefulProjectRoots: string[] = [];

  public reconcile(projectRoots: string[], codefulProjectRoots: string[]): Promise<void> {
    this.desiredProjectRoots = [...projectRoots];
    this.desiredCodefulProjectRoots = [...codefulProjectRoots];
    const desiredClients = this.getDesiredClients(projectRoots, codefulProjectRoots);
    this.desiredClients = desiredClients;
    this.clearUndesiredNotificationQueues(desiredClients);
    const reconciliation = this.reconciliationQueue.then(() => this.reconcileCore(desiredClients));
    this.reconciliationQueue = reconciliation.catch(() => undefined);
    return reconciliation;
  }

  public restartDesiredClients(): Promise<void> {
    return this.reconcile(this.desiredProjectRoots, this.desiredCodefulProjectRoots);
  }

  public async stopAll(): Promise<void> {
    await this.reconciliationQueue.catch(() => undefined);
    const workspaceFolderKeys = new Set([...this.clients.keys(), ...this.startingClients.keys(), ...this.stoppingClients.keys()]);
    const results = await Promise.allSettled([...workspaceFolderKeys].map((workspaceFolderKey) => this.stop(workspaceFolderKey)));
    const failures = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
    if (failures.length > 0) {
      throw new Error(`Failed to stop ${failures.length} Logic Apps language client(s): ${failures[0].reason}`);
    }
  }

  public async dispose(): Promise<void> {
    this.desiredProjectRoots = [];
    this.desiredCodefulProjectRoots = [];
    this.desiredClients.clear();
    this.reportedDuplicateSignatures.clear();
    this.rejectAllPendingNotifications(new Error('Logic Apps language clients were disposed.'));
    await this.stopAll();
  }

  public sendNotification(fsPath: string, method: string, params: unknown): Promise<void> {
    const workspaceFolder = getContainingWorkspaceFolder(fsPath);
    if (!workspaceFolder) {
      return Promise.resolve();
    }

    const workspaceFolderKey = getPathKey(workspaceFolder.uri.fsPath);
    const client = this.clients.get(workspaceFolderKey)?.client;
    if (client && !this.stoppingClients.has(workspaceFolderKey) && !this.flushingNotificationQueues.has(workspaceFolderKey)) {
      return client.sendNotification(method, params);
    }
    if (!this.desiredClients.has(workspaceFolderKey)) {
      return Promise.resolve();
    }

    return new Promise<void>((resolve, reject) => {
      const notifications = this.pendingNotifications.get(workspaceFolderKey) ?? [];
      notifications.push({ method, params, reject, resolve });
      this.pendingNotifications.set(workspaceFolderKey, notifications);
    });
  }

  public async getWorkflowMetadata(
    workflowFilePath: string,
    workflowName?: string
  ): Promise<{ workflowName: string; triggerName: string } | undefined> {
    const languageClient = this.getClientForPath(workflowFilePath);
    if (!languageClient) {
      console.warn(`[LSP] Language client not initialized for ${workflowFilePath}`);
      return undefined;
    }

    try {
      const response = await languageClient.sendRequest<{ workflowName: string; triggerName: string } | null>(
        'custom/getWorkflowMetadata',
        {
          uri: workflowFilePath,
          workflowName,
        }
      );

      if (!response) {
        console.warn('[LSP] No workflow metadata returned from server');
        return undefined;
      }

      return response;
    } catch (error) {
      console.error('[LSP] Failed to get workflow metadata:', error);
      return undefined;
    }
  }

  private getClientForPath(fsPath: string): LanguageClient | undefined {
    const workspaceFolder = getContainingWorkspaceFolder(fsPath);
    return workspaceFolder ? this.clients.get(getPathKey(workspaceFolder.uri.fsPath))?.client : undefined;
  }

  private async reconcileCore(desiredClients: Map<string, DesiredLanguageClient>): Promise<void> {
    const activeOrStartingKeys = new Set([...this.clients.keys(), ...this.startingClients.keys()]);
    const keysToStop = [...activeOrStartingKeys].filter((workspaceFolderKey) => {
      const desiredClient = desiredClients.get(workspaceFolderKey);
      const activeClient = this.clients.get(workspaceFolderKey);
      return !desiredClient || (!!activeClient && getPathKey(activeClient.projectRoot) !== getPathKey(desiredClient.projectRoot));
    });
    const stopResults = await Promise.allSettled(keysToStop.map((workspaceFolderKey) => this.stop(workspaceFolderKey)));

    // Start sequentially to avoid overlapping SDK restore or Azure connector prompts,
    // but attempt every workspace folder before reporting failures.
    const startFailures: unknown[] = [];
    for (const [workspaceFolderKey, desiredClient] of desiredClients) {
      if (!this.clients.has(workspaceFolderKey)) {
        try {
          await this.start(desiredClient);
        } catch (error) {
          startFailures.push(error);
        }
      }
    }

    const failedStops = stopResults.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
    if (failedStops.length > 0 || startFailures.length > 0) {
      const firstFailure = failedStops[0]?.reason ?? startFailures[0];
      throw new Error(
        `Failed to reconcile Logic Apps language clients (${failedStops.length} stop failure(s), ${startFailures.length} start failure(s)): ${firstFailure}`
      );
    }
  }

  private getDesiredClients(projectRoots: string[], codefulProjectRoots: string[]): Map<string, DesiredLanguageClient> {
    const projectsByWorkspaceFolder = new Map<string, { projectRoots: Map<string, string>; workspaceFolder: WorkspaceFolder }>();
    for (const projectRoot of projectRoots) {
      const workspaceFolder = getContainingWorkspaceFolder(projectRoot);
      if (!workspaceFolder) {
        ext.outputChannel?.appendLog(
          localize('lspWorkspaceFolderNotFound', 'Unable to find the workspace folder containing "{0}".', projectRoot)
        );
        continue;
      }
      const workspaceFolderKey = getPathKey(workspaceFolder.uri.fsPath);
      const group = projectsByWorkspaceFolder.get(workspaceFolderKey) ?? {
        projectRoots: new Map<string, string>(),
        workspaceFolder,
      };
      group.projectRoots.set(getPathKey(projectRoot), projectRoot);
      projectsByWorkspaceFolder.set(workspaceFolderKey, group);
    }

    const codefulProjectKeys = new Set(codefulProjectRoots.map(getPathKey));
    const desiredClients = new Map<string, DesiredLanguageClient>();
    const currentDuplicateSignatures = new Set<string>();
    for (const [workspaceFolderKey, group] of projectsByWorkspaceFolder) {
      const groupedProjectRoots = [...group.projectRoots.values()];
      if (groupedProjectRoots.length > 1) {
        const duplicateSignature = `${workspaceFolderKey}:${[...group.projectRoots.keys()].sort().join('|')}`;
        currentDuplicateSignatures.add(duplicateSignature);
        if (!this.reportedDuplicateSignatures.has(duplicateSignature)) {
          const message = localize(
            'lspMultipleProjectsInWorkspaceFolder',
            'Logic Apps language server requires one Logic Apps project per workspace folder. Workspace folder "{0}" contains: {1}. No language server was started for this folder.',
            group.workspaceFolder.uri.fsPath,
            groupedProjectRoots.join(', ')
          );
          ext.outputChannel?.appendLog(message);
          window.showWarningMessage(message);
        }
        continue;
      }

      const projectRoot = groupedProjectRoots[0];
      if (projectRoot && codefulProjectKeys.has(getPathKey(projectRoot))) {
        desiredClients.set(workspaceFolderKey, {
          projectRoot,
          workspaceFolder: group.workspaceFolder,
          workspaceFolderKey,
        });
      }
    }
    this.reportedDuplicateSignatures = currentDuplicateSignatures;
    return desiredClients;
  }

  private async start(desiredClient: DesiredLanguageClient): Promise<void> {
    const { workspaceFolderKey } = desiredClient;
    if (this.clients.has(workspaceFolderKey)) {
      return;
    }
    const pendingStart = this.startingClients.get(workspaceFolderKey);
    if (pendingStart) {
      await pendingStart;
      return;
    }

    const startPromise = callWithTelemetryAndErrorHandling(onStartLanguageClient, async (context: IActionContext) => {
      const manager = new LogicAppsLanguageClientManager(context, desiredClient.projectRoot, desiredClient.workspaceFolder);
      const handle = await manager.start();
      if (handle) {
        this.clients.set(workspaceFolderKey, handle);
        await this.flushPendingNotifications(workspaceFolderKey, handle.client);
      }
    }).finally(() => {
      this.startingClients.delete(workspaceFolderKey);
    });
    this.startingClients.set(workspaceFolderKey, startPromise);
    try {
      await startPromise;
    } finally {
      if (!this.clients.has(workspaceFolderKey)) {
        this.rejectPendingNotifications(
          workspaceFolderKey,
          new Error(`Logic Apps language client failed to start for workspace folder "${desiredClient.workspaceFolder.uri.fsPath}".`)
        );
      }
    }
  }

  private async stop(workspaceFolderKey: string): Promise<void> {
    const pendingStop = this.stoppingClients.get(workspaceFolderKey);
    if (pendingStop) {
      await pendingStop;
      return;
    }
    const pendingStart = this.startingClients.get(workspaceFolderKey);
    if (pendingStart) {
      await pendingStart.catch(() => undefined);
    }
    const handle = this.clients.get(workspaceFolderKey);
    if (!handle) {
      return;
    }

    const stopPromise = (async () => {
      for (const disposable of handle.disposables) {
        disposable.dispose();
      }
      handle.disposables = [];
      await handle.client.dispose();
      if (this.clients.get(workspaceFolderKey) === handle) {
        this.clients.delete(workspaceFolderKey);
      }
    })()
      .catch((error) => {
        this.rejectPendingNotifications(workspaceFolderKey, error);
        throw error;
      })
      .finally(() => {
        this.stoppingClients.delete(workspaceFolderKey);
      });
    this.stoppingClients.set(workspaceFolderKey, stopPromise);
    await stopPromise;
  }

  private async flushPendingNotifications(workspaceFolderKey: string, client: LanguageClient): Promise<void> {
    if (!this.pendingNotifications.has(workspaceFolderKey)) {
      return;
    }

    this.flushingNotificationQueues.add(workspaceFolderKey);
    try {
      while (true) {
        const notifications = this.pendingNotifications.get(workspaceFolderKey);
        const notification = notifications?.shift();
        if (!notification) {
          this.pendingNotifications.delete(workspaceFolderKey);
          return;
        }
        try {
          await client.sendNotification(notification.method, notification.params);
          notification.resolve();
        } catch (error) {
          notification.reject(error);
        }
      }
    } finally {
      this.flushingNotificationQueues.delete(workspaceFolderKey);
    }
  }

  private clearUndesiredNotificationQueues(desiredClients: Map<string, DesiredLanguageClient>): void {
    for (const workspaceFolderKey of this.pendingNotifications.keys()) {
      if (!desiredClients.has(workspaceFolderKey)) {
        this.rejectPendingNotifications(workspaceFolderKey, new Error('Logic Apps language client is no longer desired.'));
      }
    }
  }

  private rejectPendingNotifications(workspaceFolderKey: string, reason: unknown): void {
    const notifications = this.pendingNotifications.get(workspaceFolderKey);
    if (!notifications) {
      return;
    }
    this.pendingNotifications.delete(workspaceFolderKey);
    for (const notification of notifications) {
      notification.reject(reason);
    }
  }

  private rejectAllPendingNotifications(reason: unknown): void {
    for (const workspaceFolderKey of [...this.pendingNotifications.keys()]) {
      this.rejectPendingNotifications(workspaceFolderKey, reason);
    }
  }
}

export const logicAppsLanguageClients = new LogicAppsLanguageClientRegistry();
