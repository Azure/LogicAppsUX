/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE.md in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import { workflowTenantIdKey, workflowSubscriptionIdKey, workflowResourceGroupNameKey, workflowLocationKey } from '../../../constants';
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
}

const azureDetailsCache = new Map<string, AzureDetailsCacheEntry>();
const AZURE_DETAILS_CACHE_TTL = 300000; // 5 minutes

export async function getAzureConnectorDetailsForLocalProject(
  context: IActionContext,
  projectPath: string
): Promise<AzureConnectorDetails> {
  if (!projectPath) {
    context.telemetry.properties.azureConnectorDetailsProjectPathMissing = 'true';
    return {
      enabled: false,
    };
  }

  // Check cache first
  const cached = azureDetailsCache.get(projectPath);
  const now = Date.now();
  if (cached && now - cached.timestamp < AZURE_DETAILS_CACHE_TTL) {
    const localSettings = await getLocalSettingsJson(context, projectPath);
    const settings = getLocalConnectorSettingsSnapshot(localSettings.Values ?? {});
    if (hasSameLocalConnectorSettings(settings, cached.settings)) {
      const workflowManagementBaseUrl = await resolveWorkflowManagementBaseUrl(context, projectPath, {
        connectorsEnabled: cached.details.enabled,
      });
      if (cached.details.enabled) {
        cached.details = { ...cached.details, workflowManagementBaseUrl };
      }
      return cached.details;
    }
    azureDetailsCache.delete(projectPath);
  }

  const connectorsContext = context as IAzureConnectorsContext;
  const localSettings = await getLocalSettingsJson(context, projectPath);
  const values = localSettings.Values ?? {};
  let settingsSnapshot = getLocalConnectorSettingsSnapshot(values);
  let tenantId = values[workflowTenantIdKey];
  let subscriptionId = values[workflowSubscriptionIdKey];
  let resourceGroupName = values[workflowResourceGroupNameKey];
  let location = values[workflowLocationKey];
  let accessToken = undefined;
  let clientId = undefined;
  let workflowManagementBaseUrl: string | undefined;

  if (!subscriptionId) {
    // Connectors are off: an empty or allowed value is kept; anything else is repaired or blocks before continuing.
    await resolveWorkflowManagementBaseUrl(context, projectPath, { connectorsEnabled: false });

    if (isConnectorSetupSkipped(projectPath)) {
      const skippedDetails: AzureConnectorDetails = { enabled: false };
      azureDetailsCache.set(projectPath, { timestamp: now, details: skippedDetails, settings: settingsSnapshot });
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
      azureDetailsCache.set(projectPath, { timestamp: now, details: defaultDetails, settings: settingsSnapshot });
      return defaultDetails;
    }

    const updatedLocalSettings = await getLocalSettingsJson(context, projectPath);
    settingsSnapshot = getLocalConnectorSettingsSnapshot(updatedLocalSettings.Values ?? {});
    tenantId = connectorsContext.tenantId;
    subscriptionId = connectorsContext.subscriptionId;
    resourceGroupName = connectorsContext.resourceGroup?.name || '';
    location = connectorsContext.resourceGroup?.location || '';
  }

  // Get auth token if we have a valid subscription (whether from wizard or local.settings.json)
  if (subscriptionId) {
    const authData = await getAuthData(tenantId);
    accessToken = `Bearer ${authData?.accessToken}`;
    const federatedConfig = getAzureDevOpsFederatedCredentialConfig();
    if (federatedConfig) {
      tenantId ??= federatedConfig.domain;
      clientId = federatedConfig.clientId;
    } else if (authData?.account?.id) {
      [clientId] = authData.account.id.split('.');
    }

    workflowManagementBaseUrl = await resolveWorkflowManagementBaseUrl(context, projectPath);
  }

  // Compute enabled AFTER the wizard block — subscriptionId may now have a value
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

  // Cache the result
  azureDetailsCache.set(projectPath, { timestamp: now, details, settings: settingsSnapshot });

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

export function invalidateAzureDetailsCache(projectPath: string): void {
  azureDetailsCache.delete(projectPath);
}
