import { callWithTelemetryAndErrorHandling } from '@microsoft/vscode-azext-utils';
import type { IActionContext } from '@microsoft/vscode-azext-utils';
import { window } from 'vscode';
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
  workspaceFolderKey: string;
}

interface PendingLanguageClientNotification {
  method: string;
  params: unknown;
  reject: (reason?: unknown) => void;
  resolve: () => void;
}

class LogicAppsLanguageClientRegistry {
  private readonly clients = new Map<string, LogicAppsLanguageClient>();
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
      const handle = await createLogicAppsLanguageClient(context, desiredClient.projectRoot, desiredClient.workspaceFolder);
      if (handle) {
        this.clients.set(workspaceFolderKey, handle);
        await this.flushPendingNotifications(workspaceFolderKey, handle);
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

export const logicAppsLanguageClients = new LogicAppsLanguageClientRegistry();
