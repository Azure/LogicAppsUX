/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import { Environment } from '@azure/ms-rest-azure-env';

/**
 * Normalizes an Azure Resource Manager endpoint to its origin with a trailing slash, for example
 * `https://management.chinacloudapi.cn/`. Returns `undefined` for anything that is not an absolute
 * HTTPS URL, including empty values and unresolved `@appsetting(...)` expressions.
 */
export function normalizeArmEndpoint(value: unknown): string | undefined {
  const url = parseHttpsUrl(value);
  return url ? `${url.origin}/` : undefined;
}

/** ARM endpoints of the `AzureCloud`, `ChinaCloud`, and `USGovernment` environments. */
export const allowedArmEndpoints: readonly string[] = [Environment.AzureCloud, Environment.ChinaCloud, Environment.USGovernment].map(
  (environment) => normalizeArmEndpoint(environment.resourceManagerEndpointUrl)!
);

/**
 * Returns the canonical form of `value` when it is exactly one of {@link allowedArmEndpoints}, ignoring
 * surrounding whitespace, host casing, and the trailing slash. Values with a path, query, or fragment don't match.
 */
export function getAllowedArmEndpoint(value: unknown): string | undefined {
  const url = parseHttpsUrl(value);
  if (!url || url.pathname !== '/' || url.search || url.hash) {
    return undefined;
  }
  const endpoint = `${url.origin}/`;
  return allowedArmEndpoints.includes(endpoint) ? endpoint : undefined;
}

function parseHttpsUrl(value: unknown): URL | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  const httpsPrefix = 'https://';
  if (!trimmed.toLowerCase().startsWith(httpsPrefix) || trimmed.slice(httpsPrefix.length).startsWith('/')) {
    return undefined;
  }
  try {
    const url = new URL(trimmed);
    return url.protocol === 'https:' && !url.username && !url.password ? url : undefined;
  } catch {
    return undefined;
  }
}
