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

const baseRef = (extra: Record<string, unknown> = {}) => ({
  api: { id: '/apis/http' },
  connection: { id: '/conn/http' },
  connectionName: 'http',
  ...extra,
});

describe('ConnectionEntry compare diff formatters', () => {
  it('formats impersonation, redacts nested sensitive properties, and sanitizes runtime URLs to origin', () => {
    expect(formatImpersonationDisplay(undefined)).toBe('');
    expect(formatImpersonationDisplay({ source: 'invoker', objectId: '0000-1111' })).toBe('invoker (0000-1111)');

    const formatted = formatConnectionPropertiesDisplay({
      authentication: { type: 'ManagedServiceIdentity', audience: 'https://management.azure.com/', clientSecret: 'super-secret' },
      apiKey: 'raw-api-key',
      nested: { accessToken: 'jwt-token', safeOption: true },
    });
    expect(formatted).toContain('ManagedServiceIdentity');
    expect(formatted).toContain('"safeOption":true');
    expect(formatted).toContain('********');
    for (const secret of ['super-secret', 'raw-api-key', 'jwt-token']) {
      expect(formatted).not.toContain(secret);
    }

    expect(sanitizeRuntimeUrl(undefined)).toBe('');
    expect(sanitizeRuntimeUrl('https://user:pass@contoso.azure-apihub.net/apim/sql/abc?sig=secret-sas#frag')).toBe(
      'https://contoso.azure-apihub.net'
    );
    expect(sanitizeRuntimeUrl('not a valid url with secret=123')).toBe('********');
    expect(sanitizeRuntimeUrl('ftp://internal.host/secret/path')).toBe('********');
    expect(sanitizeRuntimeUrl('javascript:alert(1)')).toBe('********');
  });

  it('detects sensitive-only URL, Raw authentication, and fail-closed auth modifications without leaking secrets', () => {
    const assertRedactedDiff = (before: any, after: any, expectedKeys: string[], forbiddenSecrets: string[]) => {
      const diffs = computeConnectionCompareDiffFields('modified', before, after, mockLabels);
      expect(diffs.map((d) => d.key).sort()).toEqual(expectedKeys);
      for (const d of diffs) {
        expect(d.beforeVal).toContain('previous sensitive value');
        expect(d.afterVal).toContain('updated sensitive value');
        for (const s of forbiddenSecrets) {
          expect(d.beforeVal).not.toContain(s);
          expect(d.afterVal).not.toContain(s);
        }
      }
      return diffs;
    };

    // Path/query-only URL change + sensitive-only connectionProperties change
    const urlDiffs = assertRedactedDiff(
      baseRef({
        connectionRuntimeUrl: 'https://contoso.azure-apihub.net/apim/sql/abc?sig=old-sas',
        connectionProperties: { authentication: { type: 'Raw', clientSecret: 'old-secret' } },
      }),
      baseRef({
        connectionRuntimeUrl: 'https://contoso.azure-apihub.net/apim/sql/abc?sig=new-sas',
        connectionProperties: { authentication: { type: 'Raw', clientSecret: 'new-secret' } },
      }),
      ['connectionProperties', 'connectionRuntimeUrl'],
      ['old-sas', 'new-sas', '/apim/sql/abc', 'old-secret', 'new-secret']
    );
    expect(urlDiffs.find((d) => d.key === 'connectionRuntimeUrl')?.beforeVal).toContain('https://contoso.azure-apihub.net');

    // Top-level & nested Raw authentication value/parameter payloads
    const rawDiffs = assertRedactedDiff(
      baseRef({
        authentication: { type: 'Raw', scheme: 'Bearer', value: 'old-bearer' },
        connectionProperties: { authentication: { type: 'Raw', parameter: 'old-param' } },
      }),
      baseRef({
        authentication: { type: 'Raw', scheme: 'Bearer', value: 'new-bearer' },
        connectionProperties: { authentication: { type: 'Raw', parameter: 'new-param' } },
      }),
      ['authentication', 'connectionProperties'],
      ['old-bearer', 'new-bearer', 'old-param', 'new-param']
    );
    expect(rawDiffs.find((d) => d.key === 'authentication')?.beforeVal).toContain('Bearer');

    // Fail-closed for non-object authentication and object-valued safe auth keys
    assertRedactedDiff(
      baseRef({
        authentication: { type: 'ManagedServiceIdentity', identity: { secretField: 'old-nested' } as unknown as string },
        connectionProperties: { authentication: 'raw-string-before' },
      }),
      baseRef({
        authentication: { type: 'ManagedServiceIdentity', identity: { secretField: 'new-nested' } as unknown as string },
        connectionProperties: { authentication: ['raw-array-after'] },
      }),
      ['authentication', 'connectionProperties'],
      ['old-nested', 'new-nested', 'raw-string-before', 'raw-array-after']
    );
  });
});
