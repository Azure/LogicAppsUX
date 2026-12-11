import type { ConnectionReference } from '../../../common/models/workflow';
import type { CompareStatus } from './types';
import isEqual from 'lodash.isequal';

const SENSITIVE_KEY_PATTERN =
  /secret|password|passwd|token|apikey|api_key|privatekey|private_key|credential|sas|authorization|connectionstring|connection_string/i;
const SAFE_AUTH_KEYS = new Set(['type', 'identity', 'audience', 'scheme', 'tenant', 'authority']);
const REDACTED_VALUE = '********';

const isNonEmptyValue = (v: unknown): boolean => {
  if (v === undefined || v === null || v === '') {
    return false;
  }
  if (Array.isArray(v)) {
    return v.length > 0;
  }
  if (typeof v === 'object') {
    return Object.keys(v as Record<string, unknown>).length > 0;
  }
  return true;
};

const isSafeAuthScalar = (v: unknown): boolean =>
  v === undefined || v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean';

const redactAuthenticationObject = (auth: Record<string, unknown>): Record<string, unknown> => {
  const sortedEntries = Object.entries(auth).sort(([a], [b]) => a.localeCompare(b));
  const result: Record<string, unknown> = {};
  for (const [k, v] of sortedEntries) {
    if (SAFE_AUTH_KEYS.has(k.toLowerCase())) {
      if (isSafeAuthScalar(v)) {
        result[k] = v;
      } else {
        result[k] = isNonEmptyValue(v) ? REDACTED_VALUE : v;
      }
    } else if (isNonEmptyValue(v)) {
      result[k] = REDACTED_VALUE;
    } else {
      result[k] = v;
    }
  }
  return result;
};

export const redactSensitiveValues = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(redactSensitiveValues);
  }
  if (value !== null && typeof value === 'object') {
    const sortedEntries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
    const result: Record<string, unknown> = {};
    for (const [k, v] of sortedEntries) {
      if (k.toLowerCase() === 'authentication') {
        if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
          result[k] = redactAuthenticationObject(v as Record<string, unknown>);
        } else {
          result[k] = isNonEmptyValue(v) ? REDACTED_VALUE : v;
        }
      } else if (SENSITIVE_KEY_PATTERN.test(k) && isNonEmptyValue(v)) {
        result[k] = REDACTED_VALUE;
      } else {
        result[k] = redactSensitiveValues(v);
      }
    }
    return result;
  }
  return value;
};

export const formatAuthDisplay = (auth: ConnectionReference['authentication']): string => {
  if (!auth) {
    return '';
  }
  if (typeof auth !== 'object' || Array.isArray(auth)) {
    return isNonEmptyValue(auth) ? REDACTED_VALUE : '';
  }
  const redacted = redactAuthenticationObject(auth as unknown as Record<string, unknown>);
  const type = typeof redacted.type === 'string' ? redacted.type : '';
  const identity = typeof redacted.identity === 'string' && redacted.identity ? ` (${redacted.identity})` : '';
  const base = `${type}${identity}`.trim();
  const extraKeys = Object.keys(redacted).filter((k) => k !== 'type' && k !== 'identity');
  if (extraKeys.length === 0) {
    return base;
  }
  const extraObj: Record<string, unknown> = {};
  for (const key of extraKeys) {
    extraObj[key] = redacted[key];
  }
  const redactedExtra = JSON.stringify(extraObj);
  return base ? `${base} ${redactedExtra}` : redactedExtra;
};

export const formatImpersonationDisplay = (impersonation: ConnectionReference['impersonation']): string => {
  if (!impersonation) {
    return '';
  }
  const parts: string[] = [];
  if (impersonation.source) {
    parts.push(impersonation.source);
  }
  if (impersonation.objectId) {
    parts.push(`(${impersonation.objectId})`);
  }
  if (parts.length > 0) {
    return parts.join(' ');
  }
  return Object.keys(impersonation).length > 0 ? JSON.stringify(redactSensitiveValues(impersonation)) : '';
};

export const formatConnectionPropertiesDisplay = (properties: ConnectionReference['connectionProperties']): string => {
  if (!properties || Object.keys(properties).length === 0) {
    return '';
  }
  return JSON.stringify(redactSensitiveValues(properties));
};

export const sanitizeRuntimeUrl = (url: string | undefined): string => {
  if (!url) {
    return '';
  }
  const trimmed = url.trim();
  if (!trimmed) {
    return '';
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return REDACTED_VALUE;
    }
    return parsed.origin;
  } catch {
    return REDACTED_VALUE;
  }
};

export interface ConnectionCompareDiffField {
  key: string;
  label: string;
  beforeVal: string;
  afterVal: string;
}

export interface ConnectionCompareFieldLabels {
  connectionName: string;
  connectionId: string;
  authentication: string;
  impersonation: string;
  connectionRuntimeUrl: string;
  connectionProperties: string;
  resourceId: string;
  apiId: string;
  previousRedactedValue: string;
  updatedRedactedValue: string;
}

const normalizeRawCompareValue = (value: unknown): unknown => {
  if (value === undefined || value === null || value === '') {
    return undefined;
  }
  if (typeof value === 'object' && !Array.isArray(value) && Object.keys(value as Record<string, unknown>).length === 0) {
    return undefined;
  }
  return value;
};

export const computeConnectionCompareDiffFields = (
  compareStatus: CompareStatus | undefined,
  before: ConnectionReference | undefined,
  after: ConnectionReference | undefined,
  labels: ConnectionCompareFieldLabels
): ConnectionCompareDiffField[] => {
  if (!compareStatus || compareStatus === 'unchanged') {
    return [];
  }

  const candidates: Array<{
    key: string;
    label: string;
    beforeVal: string;
    afterVal: string;
    rawBefore: unknown;
    rawAfter: unknown;
    caseInsensitive?: boolean;
  }> = [
    {
      key: 'connectionName',
      label: labels.connectionName,
      beforeVal: before?.connectionName ?? '',
      afterVal: after?.connectionName ?? '',
      rawBefore: before?.connectionName,
      rawAfter: after?.connectionName,
    },
    {
      key: 'connectionId',
      label: labels.connectionId,
      beforeVal: before?.connection?.id ?? before?.connectionId ?? '',
      afterVal: after?.connection?.id ?? after?.connectionId ?? '',
      rawBefore: before?.connection?.id ?? before?.connectionId,
      rawAfter: after?.connection?.id ?? after?.connectionId,
      caseInsensitive: true,
    },
    {
      key: 'authentication',
      label: labels.authentication,
      beforeVal: formatAuthDisplay(before?.authentication),
      afterVal: formatAuthDisplay(after?.authentication),
      rawBefore: before?.authentication,
      rawAfter: after?.authentication,
    },
    {
      key: 'impersonation',
      label: labels.impersonation,
      beforeVal: formatImpersonationDisplay(before?.impersonation),
      afterVal: formatImpersonationDisplay(after?.impersonation),
      rawBefore: before?.impersonation,
      rawAfter: after?.impersonation,
    },
    {
      key: 'connectionRuntimeUrl',
      label: labels.connectionRuntimeUrl,
      beforeVal: sanitizeRuntimeUrl(before?.connectionRuntimeUrl),
      afterVal: sanitizeRuntimeUrl(after?.connectionRuntimeUrl),
      rawBefore: before?.connectionRuntimeUrl,
      rawAfter: after?.connectionRuntimeUrl,
    },
    {
      key: 'connectionProperties',
      label: labels.connectionProperties,
      beforeVal: formatConnectionPropertiesDisplay(before?.connectionProperties),
      afterVal: formatConnectionPropertiesDisplay(after?.connectionProperties),
      rawBefore: before?.connectionProperties,
      rawAfter: after?.connectionProperties,
    },
    {
      key: 'resourceId',
      label: labels.resourceId,
      beforeVal: before?.resourceId ?? '',
      afterVal: after?.resourceId ?? '',
      rawBefore: before?.resourceId,
      rawAfter: after?.resourceId,
      caseInsensitive: true,
    },
    {
      key: 'apiId',
      label: labels.apiId,
      beforeVal: before?.api?.id ?? '',
      afterVal: after?.api?.id ?? '',
      rawBefore: before?.api?.id,
      rawAfter: after?.api?.id,
      caseInsensitive: true,
    },
  ];

  if (compareStatus === 'modified') {
    return candidates
      .filter((field) => {
        const normBefore = normalizeRawCompareValue(field.rawBefore);
        const normAfter = normalizeRawCompareValue(field.rawAfter);
        if (field.caseInsensitive) {
          return String(normBefore ?? '').toLowerCase() !== String(normAfter ?? '').toLowerCase();
        }
        return !isEqual(normBefore, normAfter);
      })
      .map(({ key, label, beforeVal, afterVal }) => {
        if (beforeVal === afterVal && beforeVal !== '') {
          return {
            key,
            label,
            beforeVal: `${beforeVal} (${labels.previousRedactedValue})`,
            afterVal: `${afterVal} (${labels.updatedRedactedValue})`,
          };
        }
        return { key, label, beforeVal, afterVal };
      });
  }
  if (compareStatus === 'added') {
    return candidates
      .filter((field) => field.key !== 'apiId' && field.afterVal !== '')
      .map(({ key, label, beforeVal, afterVal }) => ({ key, label, beforeVal, afterVal }));
  }
  return candidates
    .filter((field) => field.key !== 'apiId' && field.beforeVal !== '')
    .map(({ key, label, beforeVal, afterVal }) => ({ key, label, beforeVal, afterVal }));
};
