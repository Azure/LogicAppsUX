/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See LICENSE.md in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import { workflowTenantIdKey, workflowSubscriptionIdKey, workflowResourceGroupNameKey, workflowLocationKey } from '../../../constants';
import * as path from 'path';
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

const azureDetailsCache = new Map<string, { timestamp: number; details: AzureConnectorDetails }>();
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
    return cached.details;
  }

  const connectorsContext = context as IAzureConnectorsContext;
  const localSettings = await getLocalSettingsJson(context, projectPath);
  let tenantId = localSettings.Values![workflowTenantIdKey];
  let subscriptionId = localSettings.Values![workflowSubscriptionIdKey];
  let resourceGroupName = localSettings.Values![workflowResourceGroupNameKey];
  let location = localSettings.Values![workflowLocationKey];
  let accessToken = undefined;
  let clientId = undefined;
  let workflowManagementBaseUrl: string | undefined;

  if (!subscriptionId) {
    // Connectors are off: an empty or allowed value is kept; anything else is repaired or blocks before continuing.
    await resolveWorkflowManagementBaseUrl(context, projectPath, { connectorsEnabled: false });

    if (isConnectorSetupSkipped(projectPath)) {
      const skippedDetails: AzureConnectorDetails = { enabled: false };
      azureDetailsCache.set(projectPath, { timestamp: now, details: skippedDetails });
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
      azureDetailsCache.set(projectPath, { timestamp: now, details: defaultDetails });
      return defaultDetails;
    }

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

    // Checked on every uncached resolve (F5, import, designer, overview) after sign-in, against the current file.
    // Throws only when a replacement is needed and the configured cloud has no valid endpoint; never cached.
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
  azureDetailsCache.set(projectPath, { timestamp: now, details });

  return details;
}

export function invalidateAzureDetailsCache(projectPath: string): void {
  azureDetailsCache.delete(projectPath);
}

export function invalidateAzureDetailsCacheForSettingsFile(settingsFilePath: string): void {
  const projectPath = normalizeProjectPath(path.dirname(settingsFilePath));
  for (const cachedPath of azureDetailsCache.keys()) {
    if (normalizeProjectPath(cachedPath) === projectPath) {
      azureDetailsCache.delete(cachedPath);
    }
  }
}

function normalizeProjectPath(projectPath: string): string {
  const resolved = path.resolve(projectPath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}
