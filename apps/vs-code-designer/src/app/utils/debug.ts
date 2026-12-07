/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import { ProjectType, TargetFramework } from '@microsoft/vscode-extension-logic-apps';
import type { DebugConfigurationProvider } from 'vscode';
import { debugSymbolDll, extensionBundleId, extensionCommand } from '../../constants';
import * as vscode from 'vscode';
import * as path from 'path';
import { getBundleVersionNumber, getExtensionBundleFolder } from './bundleFeed';
import { ext } from '../../extensionVariables';
import { localize } from '../../localize';

let debugActivationReady: Promise<void> = Promise.resolve();
const debugActivationTimeoutMs = 30_000;

export function setDebugActivationReady(promise: Promise<void>): void {
  debugActivationReady = promise;
}

async function waitForDebugActivation(): Promise<void> {
  let timeout: ReturnType<typeof setTimeout> | undefined;

  try {
    await Promise.race([
      debugActivationReady,
      new Promise<void>((_, reject) => {
        timeout = setTimeout(() => {
          reject(
            new Error(
              localize(
                'debugActivationTimeout',
                'Logic Apps debug prerequisites did not finish within {0} seconds.',
                debugActivationTimeoutMs / 1000
              )
            )
          );
        }, debugActivationTimeoutMs);
      }),
    ]);
  } finally {
    if (timeout) {
      clearTimeout(timeout);
    }
  }
}

export async function startLogicAppDebugging(
  folder: vscode.WorkspaceFolder | undefined,
  debugConfig: vscode.DebugConfiguration
): Promise<boolean> {
  if (!debugConfig.funcRuntime) {
    debugConfig.funcRuntime = 'coreclr';
  }

  const debugConfigName = debugConfig.name ?? folder?.name ?? 'logic app';
  ext.outputChannel?.appendLog(
    localize(
      'resolveDebugConfigurationStart',
      'Resolving logic app debug configuration "{0}" for workspace "{1}". funcRuntime={2}, customCodeRuntime={3}.',
      debugConfigName,
      folder?.uri.fsPath ?? 'unknown workspace',
      debugConfig.funcRuntime,
      debugConfig.customCodeRuntime ?? 'none'
    )
  );

  try {
    await waitForDebugActivation();
    const started = await vscode.commands.executeCommand<boolean>(extensionCommand.debugLogicApp, debugConfig, folder);
    if (!started) {
      throw new Error(localize('logicAppDebuggerStartFailed', 'Failed to start logic app debug configuration "{0}".', debugConfigName));
    }
    return true;
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    ext.outputChannel?.appendLog(
      localize('resolveDebugConfigurationFailed', 'Logic app debug configuration "{0}" failed. Error: {1}', debugConfigName, errorMessage)
    );
    throw error;
  }
}

export const logicAppDebugConfigProvider: DebugConfigurationProvider = {
  resolveDebugConfiguration: async (folder, debugConfig) => {
    await startLogicAppDebugging(folder, debugConfig);
    return undefined;
  },
};

export async function getDebugSymbolDll(): Promise<string> {
  const bundleFolderRoot = await getExtensionBundleFolder();
  const bundleFolder = path.join(bundleFolderRoot, extensionBundleId);
  const bundleVersionNumber = await getBundleVersionNumber();

  return path.join(bundleFolder, bundleVersionNumber, 'bin', debugSymbolDll);
}

/**
 * Determines whether the given project type and target framework use the modern
 * LogicAppFolderToPublish csproj property (as opposed to the legacy LogicAppFolder).
 * Modern .NET frameworks (Net8, Net10, etc.) use LogicAppFolderToPublish for custom code projects.
 */
export function usesPublishFolderProperty(projectType: ProjectType, targetFramework: TargetFramework): boolean {
  return projectType === ProjectType.customCode && targetFramework !== TargetFramework.NetFx;
}
