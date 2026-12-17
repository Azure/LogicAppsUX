import { callWithTelemetryAndErrorHandling } from '@microsoft/vscode-azext-utils';
import type { IActionContext } from '@microsoft/vscode-azext-utils';
import type { WorkspaceFolder } from 'vscode';
import { onStartLanguageClient } from '../../constants';
import { ext } from '../../extensionVariables';
import { localize } from '../../localize';
import { getPathKey } from '../utils/fs';
import { getContainingWorkspaceFolder } from '../utils/workspace';
import { createLogicAppsLanguageClient } from './languageClient';
import type { LogicAppsLanguageClient, WorkflowMetadata } from './languageClient';

interface DesiredLanguageClient {
  projectRoot: string;
  workspaceFolder: WorkspaceFolder;
}

interface PendingLanguageClientNotification {
  method: string;
  params: unknown;
  reject: (reason?: unknown) => void;
  resolve: () => void;
}

export class LogicAppsLanguageClientRegistry {
  private readonly clients = new Map<string, LogicAppsLanguageClient>();
  private readonly flushingNotificationQueues = new Set<string>();
  private readonly pendingNotifications = new Map<string, PendingLanguageClientNotification[]>();
  private readonly startingClients = new Map<string, Promise<void>>();
  private readonly stoppingClients = new Map<string, Promise<void>>();
  private desiredClients = new Map<string, DesiredLanguageClient>();
  private reconciliationQueue = Promise.resolve();
  private desiredProjectRoots: string[] = [];
  private startsSuspended = false;
  private isDisposed = false;

  public reconcile(projectRoots: string[]): Promise<void> {
    if (this.isDisposed) {
      return Promise.resolve();
    }

    this.desiredProjectRoots = [...projectRoots];
    if (this.startsSuspended) {
      return Promise.resolve();
    }

    const desiredClients = this.getDesiredClients(projectRoots);
    this.desiredClients = desiredClients;
    this.clearUndesiredNotificationQueues(desiredClients);
    const reconciliation = this.reconciliationQueue.then(() => this.reconcileCore(desiredClients));
    this.reconciliationQueue = reconciliation.catch(() => undefined);
    return reconciliation;
  }

  public async startAll(): Promise<void> {
    if (this.isDisposed) {
      return;
    }

    this.startsSuspended = false;
    await this.reconcile(this.desiredProjectRoots);
  }

  public async stopAll(): Promise<void> {
    this.startsSuspended = true;
    this.desiredClients.clear();
    this.rejectAllPendingNotifications(new Error('Logic Apps language client notifications were cancelled because clients were stopped.'));
    await this.reconciliationQueue.catch(() => undefined);
    const workspaceFolderKeys = new Set([...this.clients.keys(), ...this.startingClients.keys(), ...this.stoppingClients.keys()]);
    const results = await Promise.allSettled([...workspaceFolderKeys].map((workspaceFolderKey) => this.stop(workspaceFolderKey)));
    const failures = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
    if (failures.length > 0) {
      throw new Error(`Failed to stop ${failures.length} Logic Apps language client(s): ${failures[0].reason}`);
    }
  }

  public async dispose(): Promise<void> {
    this.isDisposed = true;
    this.startsSuspended = true;
    this.desiredProjectRoots = [];
    this.desiredClients.clear();
    this.rejectAllPendingNotifications(new Error('Logic Apps language clients were disposed.'));
    await this.stopAll();
  }

  public sendNotification(fsPath: string, method: string, params: unknown): Promise<void> {
    if (this.startsSuspended || this.isDisposed) {
      return Promise.resolve();
    }

    const workspaceFolder = getContainingWorkspaceFolder(fsPath);
    if (!workspaceFolder) {
      return Promise.resolve();
    }

    const workspaceFolderKey = getPathKey(workspaceFolder.uri.fsPath);
    const client = this.clients.get(workspaceFolderKey);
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

  public async getWorkflowMetadata(workflowFilePath: string, workflowName?: string): Promise<WorkflowMetadata | undefined> {
    const languageClient = this.getClientForPath(workflowFilePath);
    if (!languageClient) {
      console.warn(`[LSP] Language client not initialized for ${workflowFilePath}`);
      return undefined;
    }

    return languageClient.getWorkflowMetadata(workflowFilePath, workflowName);
  }

  private getClientForPath(fsPath: string): LogicAppsLanguageClient | undefined {
    const workspaceFolder = getContainingWorkspaceFolder(fsPath);
    return workspaceFolder ? this.clients.get(getPathKey(workspaceFolder.uri.fsPath)) : undefined;
  }

  private async reconcileCore(desiredClients: Map<string, DesiredLanguageClient>): Promise<void> {
    const activeOrStartingKeys = new Set([...this.clients.keys(), ...this.startingClients.keys()]);
    const keysToStop = [...activeOrStartingKeys].filter((workspaceFolderKey) => {
      const desiredClient = desiredClients.get(workspaceFolderKey);
      const activeClient = this.clients.get(workspaceFolderKey);
      return !desiredClient || (!!activeClient && getPathKey(activeClient.projectRoot) !== getPathKey(desiredClient.projectRoot));
    });
    const stopResults = await Promise.allSettled(keysToStop.map((workspaceFolderKey) => this.stop(workspaceFolderKey)));

    const startFailures: unknown[] = [];
    for (const [workspaceFolderKey, desiredClient] of desiredClients) {
      if (this.startsSuspended || this.isDisposed) {
        break;
      }
      if (!this.clients.has(workspaceFolderKey)) {
        try {
          await this.start(workspaceFolderKey, desiredClient);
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

  private getDesiredClients(projectRoots: string[]): Map<string, DesiredLanguageClient> {
    const desiredClients = new Map<string, DesiredLanguageClient>();
    for (const projectRoot of projectRoots) {
      const workspaceFolder = getContainingWorkspaceFolder(projectRoot);
      if (!workspaceFolder) {
        ext.outputChannel?.appendLog(
          localize('lspWorkspaceFolderNotFound', 'Unable to find the workspace folder containing "{0}".', projectRoot)
        );
        continue;
      }
      const workspaceFolderKey = getPathKey(workspaceFolder.uri.fsPath);
      desiredClients.set(workspaceFolderKey, { projectRoot, workspaceFolder });
    }
    return desiredClients;
  }

  private async start(workspaceFolderKey: string, desiredClient: DesiredLanguageClient): Promise<void> {
    if (this.startsSuspended || this.isDisposed) {
      return;
    }
    if (this.clients.has(workspaceFolderKey)) {
      return;
    }
    const pendingStart = this.startingClients.get(workspaceFolderKey);
    if (pendingStart) {
      await pendingStart;
      return;
    }

    const startPromise = callWithTelemetryAndErrorHandling(onStartLanguageClient, async (context: IActionContext) => {
      context.errorHandling.rethrow = true;
      const handle = await createLogicAppsLanguageClient(context, desiredClient.projectRoot, desiredClient.workspaceFolder, (error) =>
        this.stopAfterFatalError(workspaceFolderKey, error)
      );
      if (handle) {
        this.clients.set(workspaceFolderKey, handle);
        await this.flushPendingNotifications(workspaceFolderKey, handle);
      }
    }).finally(() => {
      this.startingClients.delete(workspaceFolderKey);
      if (!this.clients.has(workspaceFolderKey)) {
        this.rejectPendingNotifications(
          workspaceFolderKey,
          new Error(`Logic Apps language client failed to start for workspace folder "${desiredClient.workspaceFolder.uri.fsPath}".`)
        );
      }
    });

    this.startingClients.set(workspaceFolderKey, startPromise);
    await startPromise;
  }

  private async stopAfterFatalError(workspaceFolderKey: string, error: Error): Promise<void> {
    this.desiredClients.delete(workspaceFolderKey);
    this.rejectPendingNotifications(workspaceFolderKey, error);
    try {
      await this.stop(workspaceFolderKey);
    } catch (stopError) {
      ext.outputChannel?.appendLog(
        localize('lspFatalErrorHandlingFailed', 'Failed to stop the Logic Apps language server: {0}', String(stopError))
      );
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

    const stopPromise = handle
      .dispose()
      .then(() => {
        if (this.clients.get(workspaceFolderKey) === handle) {
          this.clients.delete(workspaceFolderKey);
        }
      })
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

  private async flushPendingNotifications(workspaceFolderKey: string, client: LogicAppsLanguageClient): Promise<void> {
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
