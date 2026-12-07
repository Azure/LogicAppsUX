/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.md in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import {
  AzureDevOpsSubscriptionProvider,
  VSCodeAzureSubscriptionProvider,
  type AzureDevOpsSubscriptionProviderInitializer,
  type AzureSubscriptionProvider,
} from '@microsoft/vscode-azext-azureauth';

let vscodeAzureSubscriptionProvider: VSCodeAzureSubscriptionProvider | undefined;
let azureDevOpsSubscriptionProvider: AzureDevOpsSubscriptionProvider | undefined;

export const createVSCodeAzureSubscriptionProvider = (): VSCodeAzureSubscriptionProvider => {
  vscodeAzureSubscriptionProvider ??= new VSCodeAzureSubscriptionProvider();
  return vscodeAzureSubscriptionProvider;
};

export type AzureDevOpsFederatedCredentialConfig = AzureDevOpsSubscriptionProviderInitializer;

const hasValue = (value: string | undefined): value is string => !!value;

const isExplicitlyDisabled = (value: string | undefined): boolean => /^(false|0)$/i.test(value ?? '');

const getValidatedConfig = (
  serviceConnectionId: string | undefined,
  domain: string | undefined,
  clientId: string | undefined,
  variableNames: [string, string, string]
): AzureDevOpsFederatedCredentialConfig => {
  if (!serviceConnectionId || !domain || !clientId) {
    throw new Error(
      [
        'Using Azure DevOps federated credentials, but the federated service connection is not fully configured.',
        `${variableNames[0]}: ${serviceConnectionId ? 'set' : 'missing'}`,
        `${variableNames[1]}: ${domain ? 'set' : 'missing'}`,
        `${variableNames[2]}: ${clientId ? 'set' : 'missing'}`,
      ].join('\n')
    );
  }

  return { serviceConnectionId, domain, clientId };
};

export const getAzureDevOpsFederatedCredentialConfig = (
  env: NodeJS.ProcessEnv = process.env
): AzureDevOpsFederatedCredentialConfig | undefined => {
  const hasFederatedConfig =
    hasValue(env.FC_SERVICE_CONNECTION_NAME) ||
    hasValue(env.FC_SERVICE_CONNECTION_ID) ||
    hasValue(env.FC_SERVICE_CONNECTION_TENANT_ID) ||
    hasValue(env.FC_SERVICE_CONNECTION_CLIENT_ID);
  if (hasFederatedConfig) {
    return getValidatedConfig(env.FC_SERVICE_CONNECTION_ID, env.FC_SERVICE_CONNECTION_TENANT_ID, env.FC_SERVICE_CONNECTION_CLIENT_ID, [
      'FC_SERVICE_CONNECTION_ID',
      'FC_SERVICE_CONNECTION_TENANT_ID',
      'FC_SERVICE_CONNECTION_CLIENT_ID',
    ]);
  }

  if (isExplicitlyDisabled(env.AzCode_UseAzureFederatedCredentials)) {
    return undefined;
  }

  const hasLegacyConfig =
    hasValue(env.AzCode_UseAzureFederatedCredentials) ||
    hasValue(env.AzCode_ServiceConnectionID) ||
    hasValue(env.AzCode_ServiceConnectionDomain) ||
    hasValue(env.AzCode_ServiceConnectionClientID);
  if (hasLegacyConfig) {
    return getValidatedConfig(env.AzCode_ServiceConnectionID, env.AzCode_ServiceConnectionDomain, env.AzCode_ServiceConnectionClientID, [
      'AzCode_ServiceConnectionID',
      'AzCode_ServiceConnectionDomain',
      'AzCode_ServiceConnectionClientID',
    ]);
  }

  return undefined;
};

export const isAzureDevOpsFederatedCredentialsConfigured = (): boolean => {
  return !!getAzureDevOpsFederatedCredentialConfig();
};

export const createAzureSubscriptionProvider = async (): Promise<AzureSubscriptionProvider> => {
  const azureDevOpsConfig = getAzureDevOpsFederatedCredentialConfig();

  if (!azureDevOpsConfig) {
    return createVSCodeAzureSubscriptionProvider();
  }

  if (!azureDevOpsSubscriptionProvider) {
    const provider = new AzureDevOpsSubscriptionProvider(azureDevOpsConfig);
    await provider.signIn();
    azureDevOpsSubscriptionProvider = provider;
  }

  return azureDevOpsSubscriptionProvider;
};

export const resetAzureSubscriptionProviderForTests = () => {
  vscodeAzureSubscriptionProvider = undefined;
  azureDevOpsSubscriptionProvider = undefined;
};
