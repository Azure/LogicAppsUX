/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import { getConfiguredAzureEnv } from '@microsoft/vscode-azext-azureauth';
import type { IActionContext } from '@microsoft/vscode-azext-utils';
import * as vscode from 'vscode';
import { localSettingsFileName, workflowManagementBaseURIKey, workflowSubscriptionIdKey } from '../../../constants';
import { ext } from '../../../extensionVariables';
import { localize } from '../../../localize';
import { addOrUpdateLocalAppSettings, getLocalSettingsJson } from '../appSettings/localSettings';
import { allowedArmEndpoints, getAllowedArmEndpoint, normalizeArmEndpoint } from './armEndpoint';

/**
 * Raised when the stored value must be replaced but the Azure cloud configured in VS Code has no valid
 * Azure Resource Manager endpoint. Callers let it propagate so the owning command shows it once.
 */
export class WorkflowManagementBaseUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorkflowManagementBaseUrlError';
  }
}

/**
 * Returns the WORKFLOWS_MANAGEMENT_BASE_URI to use for a project. A stored value that is one of the allowed ARM
 * endpoints (see {@link allowedArmEndpoints}) is kept as is. Any other value that is present (empty, malformed, or
 * another endpoint) is replaced in local.settings.json with the ARM endpoint of the Azure cloud configured in
 * VS Code, and blocks if that endpoint isn't allowed. When Azure connectors are off, an empty value is also left
 * alone. When the key is absent, or left alone as empty, nothing is written and the configured cloud's endpoint
 * (custom clouds included) is returned for in-memory use. This is a local check and makes no network calls.
 *
 * The file is always re-read, so a value changed since the caller last read it (for example during sign-in) is used.
 */
export async function resolveWorkflowManagementBaseUrl(
  context: IActionContext,
  projectPath: string,
  { connectorsEnabled = true }: { connectorsEnabled?: boolean } = {}
): Promise<string | undefined> {
  const values = (await getLocalSettingsJson(context, projectPath)).Values ?? {};
  if (!Object.prototype.hasOwnProperty.call(values, workflowManagementBaseURIKey)) {
    context.telemetry.properties.workflowManagementBaseUrlResult = 'skipped:keyAbsent';
    return getConfiguredEndpointForRun();
  }

  const currentValue = values[workflowManagementBaseURIKey];
  const currentAllowedEndpoint = getAllowedArmEndpoint(currentValue);
  if (currentAllowedEndpoint) {
    context.telemetry.properties.workflowManagementBaseUrlResult = 'allowed';
    return currentAllowedEndpoint;
  }

  if (!connectorsEnabled && !currentValue?.trim()) {
    context.telemetry.properties.workflowManagementBaseUrlResult = 'skipped:emptyConnectorsDisabled';
    return getConfiguredEndpointForRun();
  }

  const { endpoint, cloudName } = getConfiguredCloudEndpoint(context);
  await addOrUpdateLocalAppSettings(context, projectPath, { [workflowManagementBaseURIKey]: endpoint });
  context.telemetry.properties.workflowManagementBaseUrlResult = 'repaired';
  const previousValue = currentValue?.trim();
  const message = previousValue
    ? localize(
        'workflowManagementBaseUrlReplaced',
        'Updated "{0}" in "{1}" from "{2}" to "{3}", the Azure Resource Manager endpoint for {4}.',
        workflowManagementBaseURIKey,
        localSettingsFileName,
        previousValue,
        endpoint,
        cloudName
      )
    : localize(
        'workflowManagementBaseUrlSet',
        'Set "{0}" in "{1}" to "{2}", the Azure Resource Manager endpoint for {3}.',
        workflowManagementBaseURIKey,
        localSettingsFileName,
        endpoint,
        cloudName
      );
  ext.outputChannel.appendLog(message);
  // Not awaited on purpose: awaiting UI here would stall debug startup.
  vscode.window.showInformationMessage(message);
  return endpoint;
}

/**
 * The configured cloud's endpoint, including a custom cloud's, for use in memory when nothing is written.
 * Returns `undefined` only if the configured cloud can't be read or has no valid endpoint; never throws.
 */
function getConfiguredEndpointForRun(): string | undefined {
  try {
    return normalizeArmEndpoint(getConfiguredAzureEnv()?.resourceManagerEndpointUrl);
  } catch {
    return undefined;
  }
}

/** Throws {@link WorkflowManagementBaseUrlError} when the configured cloud's endpoint isn't one of the allowed endpoints. */
function getConfiguredCloudEndpoint(context: IActionContext): { endpoint: string; cloudName: string } {
  let cloudName: string | undefined;
  let configuredEndpoint: string | undefined;
  let endpoint: string | undefined;
  try {
    const environment = getConfiguredAzureEnv();
    cloudName = environment?.name;
    configuredEndpoint = environment?.resourceManagerEndpointUrl;
    endpoint = getAllowedArmEndpoint(configuredEndpoint);
  } catch (error) {
    configuredEndpoint = error instanceof Error ? error.message : String(error);
  }

  if (!endpoint) {
    context.telemetry.properties.workflowManagementBaseUrlResult = 'blocked:invalidConfiguredCloud';
    throw new WorkflowManagementBaseUrlError(
      localize(
        'workflowManagementBaseUrlInvalidCloud',
        '"{0}" in "{1}" is not a supported Azure Resource Manager endpoint and can\'t be repaired because the Azure cloud configured in VS Code ("{2}") is not supported. Set "microsoft-sovereign-cloud.environment" to a supported cloud, or set "{0}" to one of: {3}.',
        workflowManagementBaseURIKey,
        localSettingsFileName,
        configuredEndpoint ?? '',
        allowedArmEndpoints.join(', ')
      )
    );
  }
  return { endpoint, cloudName: cloudName ?? 'Azure' };
}

/**
 * Applies {@link resolveWorkflowManagementBaseUrl} to a project's local.settings.json at extension startup. When
 * Azure connectors are off (WORKFLOWS_SUBSCRIPTION_ID empty or missing), an empty value is also left alone.
 */
export async function ensureWorkflowManagementBaseUrl(context: IActionContext, projectPath: string): Promise<void> {
  const values = (await getLocalSettingsJson(context, projectPath)).Values ?? {};
  await resolveWorkflowManagementBaseUrl(context, projectPath, {
    connectorsEnabled: !!values[workflowSubscriptionIdKey],
  });
}
