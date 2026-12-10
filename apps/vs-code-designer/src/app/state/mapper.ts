import type * as vscode from 'vscode';
import { ext } from '../../extensionVariables';

const pendingDataMapKey = 'azureLogicAppsStandard.pendingDataMap';

interface PendingDataMap {
  workspaceFile: string;
  mapUri: string;
}

export async function setPendingDataMapToOpen(workspaceFile: vscode.Uri, mapUri: vscode.Uri): Promise<void> {
  await ext.context.globalState.update(pendingDataMapKey, {
    workspaceFile: workspaceFile.toString(),
    mapUri: mapUri.toString(),
  } satisfies PendingDataMap);
}

export function getPendingDataMapToOpen(): PendingDataMap | undefined {
  return ext.context.globalState.get<PendingDataMap>(pendingDataMapKey);
}

export async function clearPendingDataMapToOpen(workspaceFile: vscode.Uri, mapUri: vscode.Uri): Promise<void> {
  const pending = getPendingDataMapToOpen();
  if (pending?.workspaceFile === workspaceFile.toString() && pending.mapUri === mapUri.toString()) {
    await ext.context.globalState.update(pendingDataMapKey, undefined);
  }
}
