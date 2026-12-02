import { getSessionFromVSCode } from '@microsoft/vscode-azext-azureauth/out/src/getSessionFromVSCode';
import { getConfiguredAzureEnv } from '@microsoft/vscode-azext-azureauth';
import { localize } from '../../../localize';
import type { AzExtTreeItem } from '@microsoft/vscode-azext-utils';
import type { AuthenticationSession } from 'vscode';
import * as vscode from 'vscode';

export async function getAuthData(tenantId?: string): Promise<AuthenticationSession> {
  // When silentAuth is enabled (e.g. in automated test environments),
  // use { silent: true } to avoid showing the "wants to sign in" dialog.
  // This returns undefined if no cached session exists, instead of prompting.
  const silentAuth = vscode.workspace.getConfiguration('azureLogicAppsStandard').get<boolean>('silentAuth', false);
  try {
    if (silentAuth) {
      return await getSessionFromVSCode(undefined, tenantId, { silent: true });
    }
    return await getSessionFromVSCode(undefined, tenantId, { createIfNone: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const errorCode = typeof error === 'object' && error !== null && 'errorCode' in error ? error.errorCode : undefined;
    if (errorCode === 'platform_broker_error' || message.includes('platform_broker_error')) {
      throw new Error(
        localize(
          'platformBrokerError',
          'Microsoft authentication failed in the system broker. If your organization permits browser sign-in, set VS Code setting "microsoft-authentication.implementation" to "msal-no-broker", restart VS Code, and try again. Otherwise, contact your administrator. Details: {0}',
          message
        )
      );
    }
    throw error;
  }
}

export async function getAuthorizationToken(tenantId?: string): Promise<string> {
  const authData = await getAuthData(tenantId);
  return `Bearer ${authData?.accessToken}`;
}

/**
 * Retrieves the authorization token from the provided node.
 * @param {AzExtTreeItem} node - The tree item node to retrieve the authorization token from.
 * @returns {Promise<string>} - A promise that resolves to the authorization token.
 */
export async function getAuthorizationTokenFromNode(node: AzExtTreeItem): Promise<string> {
  if (!node) {
    throw new Error(localize('noNode', 'No node provided to retrieve the authorization token.'));
  }

  if (!node.subscription) {
    throw new Error(localize('noSubscription', 'No subscription found for the selected node.'));
  }

  const subAccessToken = await node.subscription.credentials?.getToken();
  if (subAccessToken) {
    return `Bearer ${subAccessToken.token ?? subAccessToken}`;
  }

  return await getAuthorizationToken(node.subscription.tenantId);
}

export async function getCloudHost(): Promise<string> {
  const azureEnvironment = getConfiguredAzureEnv();

  return azureEnvironment?.managementEndpointUrl ?? '';
}
