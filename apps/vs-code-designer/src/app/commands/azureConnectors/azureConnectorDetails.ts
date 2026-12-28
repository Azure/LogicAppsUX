/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE.md in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import {
  azurePublicBaseUrl,
  workflowLocationKey,
  workflowManagementBaseURIKey,
  workflowResourceGroupNameKey,
  workflowSubscriptionIdKey,
  workflowTenantIdKey,
} from '../../../constants';
import { createAzureWizard, type IAzureConnectorsContext } from './azureConnectorWizard';
import { isConnectorSetupSkipped } from '../../state/connectors';
import { getLocalSettingsJson } from '../../utils/appSettings/localSettings';
import { resolveWorkflowManagementBaseUrl } from '../../utils/azureEnvironment/workflowManagementBaseUrl';
import { getAuthData } from '../../utils/codeless/getAuthorizationToken';
import { getAzureDevOpsFederatedCredentialConfig } from '../../utils/services/VSCodeAzureSubscriptionProvider';
import type { IActionContext } from '@microsoft/vscode-azext-utils';
import { parseError } from '@microsoft/vscode-azext-utils';
import type { AzureConnectorDetails } from '@microsoft/vscode-extension-logic-apps';

// --- Azure connector details cache and orchestration ---

interface LocalConnectorSettingsSnapshot {
  tenantId?: string;
  subscriptionId?: string;
  resourceGroupName?: string;
  location?: string;
}

interface AzureDetailsCacheEntry {
  timestamp: number;
  details: AzureConnectorDetails;
  settings: LocalConnectorSettingsSnapshot;
  epoch: number;
}

const azureDetailsCache = new Map<string, AzureDetailsCacheEntry>();
const azureDetailsCacheEpochs = new Map<string, number>();
const AZURE_DETAILS_CACHE_TTL = 300000; // 5 minutes

interface AzureConnectorDetailsLoadOptions {
  allowEncryptedSettings: boolean;
  allowSetupWizard: boolean;
  bypassCache: boolean;
  silentAuth: boolean;
}

export async function getAzureConnectorDetailsForLocalProject(
  context: IActionContext,
  projectPath: string
): Promise<AzureConnectorDetails> {
  return loadAzureConnectorDetails(context, projectPath, {
    allowEncryptedSettings: true,
    allowSetupWizard: true,
    bypassCache: false,
    silentAuth: false,
  });
}

export async function getAzureConnectorDetailsForLocalProjectNonInteractive(
  context: IActionContext,
  projectPath: string
): Promise<AzureConnectorDetails> {
  invalidateAzureDetailsCache(projectPath);
  return loadAzureConnectorDetails(context, projectPath, {
    allowEncryptedSettings: false,
    allowSetupWizard: false,
    bypassCache: true,
    silentAuth: true,
  });
}

async function loadAzureConnectorDetails(
  context: IActionContext,
  projectPath: string,
  options: AzureConnectorDetailsLoadOptions
): Promise<AzureConnectorDetails> {
  if (!projectPath) {
    context.telemetry.properties.azureConnectorDetailsProjectPathMissing = 'true';
    return {
      enabled: false,
    };
  }

  let cacheEpoch = azureDetailsCacheEpochs.get(projectPath) ?? 0;
  const now = Date.now();
  const localSettings = await getLocalSettingsJson(context, projectPath, {
    allowEncryptedSettings: options.allowEncryptedSettings,
  });
  const values = localSettings.Values ?? {};
  let settingsSnapshot = getLocalConnectorSettingsSnapshot(values);
  const cached = options.bypassCache ? undefined : azureDetailsCache.get(projectPath);
  if (cached && cached.epoch === cacheEpoch && now - cached.timestamp < AZURE_DETAILS_CACHE_TTL) {
    if (hasSameLocalConnectorSettings(settingsSnapshot, cached.settings)) {
      const workflowManagementBaseUrl = await resolveWorkflowManagementBaseUrl(context, projectPath, {
        connectorsEnabled: cached.details.enabled,
      });
      return cached.details.enabled ? { ...cached.details, workflowManagementBaseUrl } : cached.details;
    }
    invalidateAzureDetailsCache(projectPath);
    cacheEpoch = azureDetailsCacheEpochs.get(projectPath) ?? 0;
  }

  const connectorsContext = context as IAzureConnectorsContext;
  let tenantId = values[workflowTenantIdKey];
  let subscriptionId = values[workflowSubscriptionIdKey];
  let resourceGroupName = values[workflowResourceGroupNameKey];
  let location = values[workflowLocationKey];
  let accessToken = undefined;
  let clientId = undefined;
  let workflowManagementBaseUrl: string | undefined;

  if (!subscriptionId) {
    if (!options.allowSetupWizard) {
      return { enabled: false };
    }

    // Connectors are off: an empty or allowed value is kept; anything else is repaired or blocks before continuing.
    await resolveWorkflowManagementBaseUrl(context, projectPath, { connectorsEnabled: false });

    if (isConnectorSetupSkipped(projectPath)) {
      const skippedDetails: AzureConnectorDetails = { enabled: false };
      cacheAzureConnectorDetails(
        projectPath,
        { timestamp: now, details: skippedDetails, settings: settingsSnapshot, epoch: cacheEpoch },
        options
      );
      return skippedDetails;
    }

    const wizard = createAzureWizard(connectorsContext, projectPath);
    try {
      await wizard.prompt();
      await wizard.execute();
    } catch (error) {
      if (!parseError(error).isUserCancelledError) {
        throw error;
      }

      context.telemetry.properties.useDefaultAzureConnectorDetails = 'true';
      connectorsContext.enabled = undefined;
      const defaultDetails = { enabled: false };
      cacheAzureConnectorDetails(
        projectPath,
        { timestamp: now, details: defaultDetails, settings: settingsSnapshot, epoch: cacheEpoch },
        options
      );
      return defaultDetails;
    }

    const updatedLocalSettings = await getLocalSettingsJson(context, projectPath);
    settingsSnapshot = getLocalConnectorSettingsSnapshot(updatedLocalSettings.Values ?? {});
    tenantId = connectorsContext.tenantId;
    subscriptionId = connectorsContext.subscriptionId;
    resourceGroupName = connectorsContext.resourceGroup?.name || '';
    location = connectorsContext.resourceGroup?.location || '';
  }

  if (subscriptionId) {
    const authData = options.silentAuth ? await getAuthData(tenantId, { silent: true }) : await getAuthData(tenantId);
    accessToken = authData?.accessToken ? `Bearer ${authData.accessToken}` : undefined;
    const federatedConfig = getAzureDevOpsFederatedCredentialConfig();
    if (federatedConfig) {
      tenantId ??= federatedConfig.domain;
      clientId = federatedConfig.clientId;
    } else if (authData?.account?.id) {
      [clientId] = authData.account.id.split('.');
    }

    // Keep language-server startup and settings refresh read-only.
    workflowManagementBaseUrl = options.allowSetupWizard
      ? await resolveWorkflowManagementBaseUrl(context, projectPath)
      : normalizeWorkflowManagementBaseUrl(values[workflowManagementBaseURIKey]);
  }

  const enabled = !!subscriptionId;

  const details: AzureConnectorDetails = {
    enabled,
    accessToken: accessToken,
    subscriptionId: enabled ? subscriptionId : undefined,
    resourceGroupName: enabled ? resourceGroupName : undefined,
    location: enabled ? location : undefined,
    tenantId: enabled ? tenantId : undefined,
    clientId: enabled ? clientId : undefined,
    workflowManagementBaseUrl: enabled ? workflowManagementBaseUrl : undefined,
  };

  cacheAzureConnectorDetails(projectPath, { timestamp: now, details, settings: settingsSnapshot, epoch: cacheEpoch }, options);

  return details;
}

function getLocalConnectorSettingsSnapshot(values: Record<string, string>): LocalConnectorSettingsSnapshot {
  return {
    tenantId: values[workflowTenantIdKey],
    subscriptionId: values[workflowSubscriptionIdKey],
    resourceGroupName: values[workflowResourceGroupNameKey],
    location: values[workflowLocationKey],
  };
}

function hasSameLocalConnectorSettings(left: LocalConnectorSettingsSnapshot, right: LocalConnectorSettingsSnapshot): boolean {
  return (
    left.tenantId === right.tenantId &&
    left.subscriptionId === right.subscriptionId &&
    left.resourceGroupName === right.resourceGroupName &&
    left.location === right.location
  );
}

function cacheAzureConnectorDetails(projectPath: string, entry: AzureDetailsCacheEntry, options: AzureConnectorDetailsLoadOptions): void {
  if (!options.bypassCache && (azureDetailsCacheEpochs.get(projectPath) ?? 0) === entry.epoch) {
    azureDetailsCache.set(projectPath, entry);
  }
}

function normalizeWorkflowManagementBaseUrl(value: string | undefined): string {
  const trimmedValue = value?.trim();
  return trimmedValue ? trimmedValue : `${azurePublicBaseUrl}/`;
}

export function invalidateAzureDetailsCache(projectPath: string): void {
  azureDetailsCacheEpochs.set(projectPath, (azureDetailsCacheEpochs.get(projectPath) ?? 0) + 1);
  azureDetailsCache.delete(projectPath);
}
