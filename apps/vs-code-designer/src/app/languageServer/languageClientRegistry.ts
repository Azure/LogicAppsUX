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

export class LogicAppsLanguageClientRegistry {
  private readonly clients = new Map<string, LogicAppsLanguageClient>();
  private readonly startingClients = new Map<string, Promise<void>>();
  private readonly stoppingClients = new Map<string, Promise<void>>();
  private reconciliationQueue = Promise.resolve();
  private projectRoots: string[] = [];
  private startsSuspended = false;
  private isDisposed = false;

  public reconcile(projectRoots: string[]): Promise<void> {
    if (this.isDisposed) {
      return Promise.resolve();
    }

    this.projectRoots = [...projectRoots];
    if (this.startsSuspended) {
      return Promise.resolve();
    }

    const desiredClients = this.getDesiredClients(projectRoots);
    const reconciliation = this.reconciliationQueue.then(() => this.reconcileCore(desiredClients));
    this.reconciliationQueue = reconciliation.catch(() => undefined);
    return reconciliation;
  }

  public async startAll(): Promise<void> {
    if (this.isDisposed) {
      return;
    }

    this.startsSuspended = false;
    await this.reconcile(this.projectRoots);
  }

  public async stopAll(): Promise<void> {
    this.startsSuspended = true;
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
    this.projectRoots = [];
    await this.stopAll();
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
      const handle = await createLogicAppsLanguageClient(context, desiredClient.projectRoot, desiredClient.workspaceFolder, () =>
        this.stopAfterFatalError(workspaceFolderKey)
      );
      if (handle) {
        this.clients.set(workspaceFolderKey, handle);
      }
    }).finally(() => {
      this.startingClients.delete(workspaceFolderKey);
    });

    this.startingClients.set(workspaceFolderKey, startPromise);
    await startPromise;
  }

  private async stopAfterFatalError(workspaceFolderKey: string): Promise<void> {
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
      .finally(() => {
        this.stoppingClients.delete(workspaceFolderKey);
      });
    this.stoppingClients.set(workspaceFolderKey, stopPromise);
    await stopPromise;
  }
}
