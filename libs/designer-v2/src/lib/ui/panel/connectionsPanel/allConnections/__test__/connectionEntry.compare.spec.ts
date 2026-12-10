import { describe, expect, it } from 'vitest';
import { formatConnectionPropertiesDisplay, formatImpersonationDisplay } from '../connectionEntry';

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
});
