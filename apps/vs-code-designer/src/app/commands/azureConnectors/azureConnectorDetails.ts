/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE.md in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import {
  workflowTenantIdKey,
  workflowSubscriptionIdKey,
  workflowResourceGroupNameKey,
  workflowLocationKey,
  workflowManagementBaseURIKey,
  azurePublicBaseUrl,
} from '../../../constants';
import { createAzureWizard, type IAzureConnectorsContext } from './azureConnectorWizard';
import { isConnectorSetupSkipped } from '../../state/connectors';
import { getLocalSettingsJson } from '../../utils/appSettings/localSettings';
import { getAuthData } from '../../utils/codeless/getAuthorizationToken';
import { getAzureDevOpsFederatedCredentialConfig } from '../../utils/services/VSCodeAzureSubscriptionProvider';
import type { IActionContext } from '@microsoft/vscode-azext-utils';
import { parseError } from '@microsoft/vscode-azext-utils';
import type { AzureConnectorDetails } from '@microsoft/vscode-extension-logic-apps';

// --- Azure connector details cache and orchestration ---

const azureDetailsCache = new Map<string, { timestamp: number; details: AzureConnectorDetails; epoch: number }>();
const azureDetailsCacheEpochs = new Map<string, number>();
const AZURE_DETAILS_CACHE_TTL = 300000; // 5 minutes

interface AzureConnectorDetailsLoadOptions {
  allowEncryptedSettings: boolean;
  allowSetupWizard: boolean;
  bypassCache: boolean;
  silentAuth: boolean;
}

export interface GetAzureConnectorDetailsOptions {
  allowEncryptedSettings?: boolean;
}

export async function getAzureConnectorDetailsForLocalProject(
  context: IActionContext,
  projectPath: string,
  options: GetAzureConnectorDetailsOptions = {}
): Promise<AzureConnectorDetails> {
  return loadAzureConnectorDetails(context, projectPath, {
    allowEncryptedSettings: options.allowEncryptedSettings ?? true,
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

  const cacheEpoch = azureDetailsCacheEpochs.get(projectPath) ?? 0;
  const now = Date.now();
  const cached = options.bypassCache ? undefined : azureDetailsCache.get(projectPath);
  if (cached && cached.epoch === cacheEpoch && now - cached.timestamp < AZURE_DETAILS_CACHE_TTL) {
    return cached.details;
  }

  const connectorsContext = context as IAzureConnectorsContext;
  const localSettings = await getLocalSettingsJson(context, projectPath, {
    allowEncryptedSettings: options.allowEncryptedSettings,
  });
  let tenantId = localSettings.Values![workflowTenantIdKey];
  let subscriptionId = localSettings.Values![workflowSubscriptionIdKey];
  let resourceGroupName = localSettings.Values![workflowResourceGroupNameKey];
  let location = localSettings.Values![workflowLocationKey];
  let accessToken = undefined;
  let clientId = undefined;
  let workflowManagementBaseUrl = normalizeWorkflowManagementBaseUrl(localSettings.Values![workflowManagementBaseURIKey]);

  if (!subscriptionId) {
    if (!options.allowSetupWizard) {
      return { enabled: false };
    }

    if (isConnectorSetupSkipped(projectPath)) {
      const skippedDetails: AzureConnectorDetails = { enabled: false };
      cacheAzureConnectorDetails(projectPath, cacheEpoch, now, skippedDetails, options);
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
      cacheAzureConnectorDetails(projectPath, cacheEpoch, now, defaultDetails, options);
      return defaultDetails;
    }

    tenantId = connectorsContext.tenantId;
    subscriptionId = connectorsContext.subscriptionId;
    resourceGroupName = connectorsContext.resourceGroup?.name || '';
    location = connectorsContext.resourceGroup?.location || '';
    workflowManagementBaseUrl = normalizeWorkflowManagementBaseUrl(connectorsContext.environment?.resourceManagerEndpointUrl);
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

  cacheAzureConnectorDetails(projectPath, cacheEpoch, now, details, options);

  return details;
}

function cacheAzureConnectorDetails(
  projectPath: string,
  capturedEpoch: number,
  timestamp: number,
  details: AzureConnectorDetails,
  options: AzureConnectorDetailsLoadOptions
): void {
  if (!options.bypassCache && (azureDetailsCacheEpochs.get(projectPath) ?? 0) === capturedEpoch) {
    azureDetailsCache.set(projectPath, { timestamp, details, epoch: capturedEpoch });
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
