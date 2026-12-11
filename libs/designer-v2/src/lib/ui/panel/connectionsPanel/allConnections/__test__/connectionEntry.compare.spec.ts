import { describe, expect, it } from 'vitest';
import {
  computeConnectionCompareDiffFields,
  formatConnectionPropertiesDisplay,
  formatImpersonationDisplay,
  sanitizeRuntimeUrl,
  type ConnectionCompareFieldLabels,
} from '../connectionEntry';

const mockLabels: ConnectionCompareFieldLabels = {
  connectionName: 'Connection name',
  connectionId: 'Connection ID',
  authentication: 'Authentication',
  impersonation: 'Impersonation',
  connectionRuntimeUrl: 'Runtime URL',
  connectionProperties: 'Connection properties',
  resourceId: 'Resource ID',
  apiId: 'API ID',
  previousRedactedValue: 'previous sensitive value',
  updatedRedactedValue: 'updated sensitive value',
};

describe('ConnectionEntry compare diff formatters (#12)', () => {
  it('formats impersonation source and objectId', () => {
    expect(formatImpersonationDisplay(undefined)).toBe('');
    expect(formatImpersonationDisplay({ source: 'invoker' })).toBe('invoker');
    expect(formatImpersonationDisplay({ source: 'invoker', objectId: '0000-1111' })).toBe('invoker (0000-1111)');
  });

  it('formats connectionProperties and redacts sensitive keys recursively', () => {
    expect(formatConnectionPropertiesDisplay(undefined)).toBe('');
    expect(formatConnectionPropertiesDisplay({})).toBe('');

    const formatted = formatConnectionPropertiesDisplay({
      authentication: {
        type: 'ManagedServiceIdentity',
        audience: 'https://management.azure.com/',
        clientSecret: 'super-secret-value',
      },
      apiKey: 'raw-api-key',
      nested: {
        accessToken: 'jwt-token',
        safeOption: true,
      },
    });

    expect(formatted).toContain('ManagedServiceIdentity');
    expect(formatted).toContain('https://management.azure.com/');
    expect(formatted).toContain('"safeOption":true');
    expect(formatted).toContain('********');
    expect(formatted).not.toContain('super-secret-value');
    expect(formatted).not.toContain('raw-api-key');
    expect(formatted).not.toContain('jwt-token');
  });

  it('sanitizes connectionRuntimeUrl to origin only and redacts malformed or non-HTTP(S) URLs (#5)', () => {
    expect(sanitizeRuntimeUrl(undefined)).toBe('');
    expect(sanitizeRuntimeUrl('https://contoso.logic-westus.azure-apihub.net/apim/sql/secret-path-token')).toBe(
      'https://contoso.logic-westus.azure-apihub.net'
    );
    const sanitized = sanitizeRuntimeUrl('https://user:pass@contoso.azure-apihub.net/apim/sql/abc?sig=secret-sas-token#frag');
    expect(sanitized).toBe('https://contoso.azure-apihub.net');
    expect(sanitized).not.toContain('user');
    expect(sanitized).not.toContain('pass');
    expect(sanitized).not.toContain('/apim/sql/abc');
    expect(sanitized).not.toContain('secret-sas-token');
    expect(sanitized).not.toContain('frag');

    expect(sanitizeRuntimeUrl('not a valid url with secret=123')).toBe('********');
    expect(sanitizeRuntimeUrl('ftp://internal.host/secret/path')).toBe('********');
    expect(sanitizeRuntimeUrl('javascript:alert(1)')).toBe('********');
  });

  it('detects sensitive-only modifications in connectionProperties and path/query-only URL changes without leaking secrets (#5)', () => {
    const before: any = {
      api: { id: '/apis/sql' },
      connection: { id: '/conn/sql' },
      connectionName: 'sql',
      connectionRuntimeUrl: 'https://contoso.azure-apihub.net/apim/sql/abc?sig=old-sas',
      connectionProperties: {
        authentication: { type: 'Raw', clientSecret: 'old-secret' },
      },
    };
    const after: any = {
      api: { id: '/apis/sql' },
      connection: { id: '/conn/sql' },
      connectionName: 'sql',
      connectionRuntimeUrl: 'https://contoso.azure-apihub.net/apim/sql/abc?sig=new-sas',
      connectionProperties: {
        authentication: { type: 'Raw', clientSecret: 'new-secret' },
      },
    };

    const diffs = computeConnectionCompareDiffFields('modified', before, after, mockLabels);
    expect(diffs.map((d) => d.key).sort()).toEqual(['connectionProperties', 'connectionRuntimeUrl']);

    const propsDiff = diffs.find((d) => d.key === 'connectionProperties')!;
    expect(propsDiff.beforeVal).toContain('previous sensitive value');
    expect(propsDiff.afterVal).toContain('updated sensitive value');
    expect(propsDiff.beforeVal).not.toContain('old-secret');
    expect(propsDiff.afterVal).not.toContain('new-secret');

    const urlDiff = diffs.find((d) => d.key === 'connectionRuntimeUrl')!;
    expect(urlDiff.beforeVal).toContain('https://contoso.azure-apihub.net');
    expect(urlDiff.beforeVal).toContain('previous sensitive value');
    expect(urlDiff.afterVal).toContain('updated sensitive value');
    expect(urlDiff.beforeVal).not.toContain('/apim/sql/abc');
    expect(urlDiff.beforeVal).not.toContain('old-sas');
    expect(urlDiff.afterVal).not.toContain('new-sas');
  });

  it('redacts Raw authentication value/parameter payloads at top-level and inside connectionProperties while detecting changes', () => {
    const before: any = {
      api: { id: '/apis/http' },
      connection: { id: '/conn/http' },
      connectionName: 'http',
      authentication: {
        type: 'Raw',
        scheme: 'Bearer',
        value: 'old-raw-bearer-token',
      },
      connectionProperties: {
        authentication: {
          type: 'Raw',
          parameter: 'old-raw-param-secret',
        },
      },
    };
    const after: any = {
      api: { id: '/apis/http' },
      connection: { id: '/conn/http' },
      connectionName: 'http',
      authentication: {
        type: 'Raw',
        scheme: 'Bearer',
        value: 'new-raw-bearer-token',
      },
      connectionProperties: {
        authentication: {
          type: 'Raw',
          parameter: 'new-raw-param-secret',
        },
      },
    };

    const diffs = computeConnectionCompareDiffFields('modified', before, after, mockLabels);
    expect(diffs.map((d) => d.key).sort()).toEqual(['authentication', 'connectionProperties']);

    const authDiff = diffs.find((d) => d.key === 'authentication')!;
    expect(authDiff.beforeVal).toContain('Raw');
    expect(authDiff.beforeVal).toContain('Bearer');
    expect(authDiff.beforeVal).toContain('********');
    expect(authDiff.beforeVal).toContain('previous sensitive value');
    expect(authDiff.afterVal).toContain('updated sensitive value');
    expect(authDiff.beforeVal).not.toContain('old-raw-bearer-token');
    expect(authDiff.afterVal).not.toContain('new-raw-bearer-token');

    const propsDiff = diffs.find((d) => d.key === 'connectionProperties')!;
    expect(propsDiff.beforeVal).toContain('Raw');
    expect(propsDiff.beforeVal).toContain('********');
    expect(propsDiff.beforeVal).toContain('previous sensitive value');
    expect(propsDiff.afterVal).toContain('updated sensitive value');
    expect(propsDiff.beforeVal).not.toContain('old-raw-param-secret');
    expect(propsDiff.afterVal).not.toContain('new-raw-param-secret');
  });

  it('fails closed for non-object authentication values and object-valued safe auth keys while preserving raw change detection', () => {
    const before = {
      api: { id: '/apis/http' },
      connection: { id: '/conn/http' },
      connectionName: 'http',
      authentication: {
        type: 'ManagedServiceIdentity',
        identity: { secretField: 'old-nested-secret' } as unknown as string,
      },
      connectionProperties: {
        authentication: 'raw-secret-string-before',
      },
    };
    const after = {
      api: { id: '/apis/http' },
      connection: { id: '/conn/http' },
      connectionName: 'http',
      authentication: {
        type: 'ManagedServiceIdentity',
        identity: { secretField: 'new-nested-secret' } as unknown as string,
      },
      connectionProperties: {
        authentication: ['raw-secret-array-after'],
      },
    };

    const diffs = computeConnectionCompareDiffFields('modified', before, after, mockLabels);
    expect(diffs.map((d) => d.key).sort()).toEqual(['authentication', 'connectionProperties']);

    const authDiff = diffs.find((d) => d.key === 'authentication')!;
    expect(authDiff.beforeVal).toContain('ManagedServiceIdentity');
    expect(authDiff.beforeVal).toContain('********');
    expect(authDiff.beforeVal).toContain('previous sensitive value');
    expect(authDiff.afterVal).toContain('updated sensitive value');
    expect(authDiff.beforeVal).not.toContain('old-nested-secret');
    expect(authDiff.afterVal).not.toContain('new-nested-secret');

    const propsDiff = diffs.find((d) => d.key === 'connectionProperties')!;
    expect(propsDiff.beforeVal).toContain('********');
    expect(propsDiff.beforeVal).toContain('previous sensitive value');
    expect(propsDiff.afterVal).toContain('updated sensitive value');
    expect(propsDiff.beforeVal).not.toContain('raw-secret-string-before');
    expect(propsDiff.afterVal).not.toContain('raw-secret-array-after');
  });
});
