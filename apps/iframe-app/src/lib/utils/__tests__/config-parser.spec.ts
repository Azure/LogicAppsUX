import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { parseIframeConfig, parseIdentityProviders, validateAgentCardPayload, validateAgentCardUrl } from '../config-parser';

describe('config-parser', () => {
  const originalLocation = window.location;

  beforeEach(() => {
    // Reset dataset
    Object.keys(document.documentElement.dataset).forEach((key) => {
      delete document.documentElement.dataset[key];
    });
  });

  afterEach(() => {
    // Restore location
    Object.defineProperty(window, 'location', {
      value: originalLocation,
      writable: true,
    });
  });

  const mockLocation = (url: string) => {
    Object.defineProperty(window, 'location', {
      value: new URL(url),
      writable: true,
    });
  };

  describe('API key parsing', () => {
    it('should parse apiKey with camelCase from URL', () => {
      mockLocation('https://example.com/api/agentsChat/testAgent/IFrame?apiKey=test-key-123');

      const config = parseIframeConfig();

      expect(config.apiKey).toBe('test-key-123');
      expect(config.props.apiKey).toBe('test-key-123');
    });

    it('should parse apikey with lowercase from URL', () => {
      mockLocation('https://example.com/api/agentsChat/testAgent/IFrame?apikey=test-key-lowercase');

      const config = parseIframeConfig();

      expect(config.apiKey).toBe('test-key-lowercase');
      expect(config.props.apiKey).toBe('test-key-lowercase');
    });

    it('should prefer camelCase apiKey over lowercase apikey', () => {
      mockLocation('https://example.com/api/agentsChat/testAgent/IFrame?apiKey=camel-key&apikey=lower-key');

      const config = parseIframeConfig();

      expect(config.apiKey).toBe('camel-key');
    });

    it('should fall back to dataset.apiKey when URL params are not present', () => {
      mockLocation('https://example.com/api/agentsChat/testAgent/IFrame');
      document.documentElement.dataset.apiKey = 'dataset-key';

      const config = parseIframeConfig();

      expect(config.apiKey).toBe('dataset-key');
    });

    it('should prefer URL apiKey over dataset.apiKey', () => {
      mockLocation('https://example.com/api/agentsChat/testAgent/IFrame?apiKey=url-key');
      document.documentElement.dataset.apiKey = 'dataset-key';

      const config = parseIframeConfig();

      expect(config.apiKey).toBe('url-key');
    });

    it('should return undefined when no apiKey is provided', () => {
      mockLocation('https://example.com/api/agentsChat/testAgent/IFrame');

      const config = parseIframeConfig();

      expect(config.apiKey).toBeUndefined();
    });
  });

  describe('agent card URL extraction', () => {
    it('accepts a same-origin explicit Standard draft card and preserves its query', () => {
      const origin = 'https://test-app.azurewebsites.net';
      const card = `${origin}/runtime/webhooks/workflow/scaleUnits/prod-00/agents/myAgent/draft/.well-known/agent-card.json?api-version=test`;
      mockLocation(`${origin}/api/draftAgentsChat/myAgent/IFrame?agentCard=${encodeURIComponent(card)}`);

      expect(parseIframeConfig().props.agentCard).toBe(card);
    });

    it('derives a Standard card for the full iframe route name on the same origin and port', () => {
      mockLocation('https://chat.example.invalid:8443/api/AgentsChat/myAgent/AgentChatIFrame?theme=default#frame');

      expect(parseIframeConfig().props.agentCard).toBe('https://chat.example.invalid:8443/api/agents/myAgent/.well-known/agent-card.json');
    });

    it('maps a Consumption scale unit onto the Logic Apps backend', () => {
      mockLocation('https://agents.test.logic.azure.com/scaleUnits/cu07/flows/testFlow/AgentChat/IFrame?singleSession=true');

      expect(parseIframeConfig().props.agentCard).toBe(
        'https://app-07.test.logic.azure.com/api/agents/testFlow/.well-known/agent-card.json'
      );
    });

    it('should extract agent card URL from standard iframe pattern', () => {
      mockLocation('https://example.com/api/agentsChat/myAgent/IFrame');

      const config = parseIframeConfig();

      expect(config.props.agentCard).toBe('https://example.com/api/agents/myAgent/.well-known/agent-card.json');
    });

    it('should handle case-insensitive iframe pattern', () => {
      mockLocation('https://example.com/api/agentsChat/myAgent/iframe');

      const config = parseIframeConfig();

      expect(config.props.agentCard).toBe('https://example.com/api/agents/myAgent/.well-known/agent-card.json');
    });

    it('should use agentCard param when provided', () => {
      mockLocation('https://example.com/api/agentsChat/myAgent/IFrame?agentCard=https://custom.logic.azure.com/agent-card.json');

      const config = parseIframeConfig();

      expect(config.props.agentCard).toBe('https://custom.logic.azure.com/agent-card.json');
    });

    it('should throw for non-HTTPS agentCard URLs', () => {
      mockLocation('https://example.com/api/agentsChat/myAgent/IFrame?agentCard=http://evil.com/agent-card.json');

      expect(() => parseIframeConfig()).toThrow('must use HTTPS');
    });

    it('should throw for untrusted domains in agentCard', () => {
      mockLocation('https://example.com/api/agentsChat/myAgent/IFrame?agentCard=https://evil.azurewebsites.net/agent-card.json');

      expect(() => parseIframeConfig()).toThrow('not trusted');
    });

    it('should throw for javascript: protocol in agentCard', () => {
      mockLocation('https://example.com/api/agentsChat/myAgent/IFrame?agentCard=javascript:alert(1)');

      expect(() => parseIframeConfig()).toThrow('must use HTTPS');
    });

    it('should throw for malformed agentCard URLs', () => {
      mockLocation('https://example.com/api/agentsChat/myAgent/IFrame?agentCard=not-a-url');

      expect(() => parseIframeConfig()).toThrow('Invalid agent card URL');
    });

    it('should block localhost agentCard when not in local development', () => {
      mockLocation('https://agents.logic.azure.com/api/agentsChat/myAgent/IFrame?agentCard=https://localhost:3000/agent-card.json');

      expect(() => parseIframeConfig()).toThrow('localhost are only allowed during local development');
    });
  });

  describe('agent card payload validation', () => {
    it('accepts only the current Standard origin for App Service payloads', () => {
      const origin = 'https://test-app.azurewebsites.net';
      mockLocation(`${origin}/api/agentsChat/myAgent/IFrame`);
      const card = { url: `${origin}/api/agents/myAgent/.well-known/agent-card.json`, name: 'Test agent' };

      expect(() => validateAgentCardPayload('https://other-app.azurewebsites.net/agent-card.json')).toThrow('not trusted');
      expect(validateAgentCardPayload(card)).toBe(card);
      expect(validateAgentCardPayload(card.url)).toBe(card.url);
    });

    it('accepts a Microsoft HTTPS agent card URL', () => {
      const agentCardUrl = 'https://agent.logic.azure.com/.well-known/agent-card.json';

      expect(validateAgentCardUrl(agentCardUrl)).toBe(agentCardUrl);
      expect(validateAgentCardPayload(agentCardUrl)).toBe(agentCardUrl);
    });

    it('accepts and preserves an object with a Microsoft HTTPS URL', () => {
      const agentCard = {
        name: 'Test Agent',
        url: 'https://agent.logic-apps.azure.com/rpc',
        capabilities: { streaming: true },
      };

      expect(validateAgentCardPayload(agentCard)).toBe(agentCard);
    });

    it.each([
      ['external', 'https://attacker.example/agent-card.json'],
      ['HTTP', 'http://agent.logic.azure.com/agent-card.json'],
      ['malformed', 'not-a-url'],
    ])('rejects a %s agent card URL', (_case, agentCard) => {
      expect(() => validateAgentCardPayload(agentCard)).toThrow();
    });

    it.each([undefined, null, {}, { name: 'Missing URL' }, { url: 42 }])('rejects a malformed agent card payload: %s', (agentCard) => {
      expect(() => validateAgentCardPayload(agentCard)).toThrow('Agent card must be a URL string or an object with a URL string.');
    });
  });

  describe('portal mode', () => {
    it('should set inPortal to true when param is present', () => {
      mockLocation('https://example.com/api/agentsChat/myAgent/IFrame?inPortal=true');

      const config = parseIframeConfig();

      expect(config.inPortal).toBe(true);
    });

    it('should set inPortal to false when param is not present', () => {
      mockLocation('https://example.com/api/agentsChat/myAgent/IFrame');

      const config = parseIframeConfig();

      expect(config.inPortal).toBe(false);
    });

    it('should validate trusted authority for portal mode', () => {
      mockLocation('https://example.com/api/agentsChat/myAgent/IFrame?inPortal=true&trustedAuthority=https://portal.azure.com');

      const config = parseIframeConfig();

      expect(config.trustedParentOrigin).toBe('https://portal.azure.com');
    });

    it('should throw error for untrusted authority in portal mode', () => {
      mockLocation('https://example.com/api/agentsChat/myAgent/IFrame?inPortal=true&trustedAuthority=https://malicious.com');

      expect(() => parseIframeConfig()).toThrow("The origin 'malicious.com' is not trusted for Frame Blade.");
    });
  });

  describe('session mode', () => {
    it('should default to multi-session mode', () => {
      mockLocation('https://example.com/api/agentsChat/myAgent/IFrame');

      const config = parseIframeConfig();

      expect(config.multiSession).toBe(true);
    });

    it('should set single-session mode when param is true', () => {
      mockLocation('https://example.com/api/agentsChat/myAgent/IFrame?singleSession=true');

      const config = parseIframeConfig();

      expect(config.multiSession).toBe(false);
    });
  });

  describe('theme mode', () => {
    it('should default to light mode', () => {
      mockLocation('https://example.com/api/agentsChat/myAgent/IFrame');

      const config = parseIframeConfig();

      expect(config.mode).toBe('light');
    });

    it('should set dark mode when param is dark', () => {
      mockLocation('https://example.com/api/agentsChat/myAgent/IFrame?mode=dark');

      const config = parseIframeConfig();

      expect(config.mode).toBe('dark');
    });
  });

  describe('parseIdentityProviders', () => {
    afterEach(() => {
      delete window.IDENTITY_PROVIDERS;
    });

    it('should return undefined when IDENTITY_PROVIDERS is not set', () => {
      const result = parseIdentityProviders();

      expect(result).toBeUndefined();
    });

    it('should parse valid JSON identity providers', () => {
      window.IDENTITY_PROVIDERS = JSON.stringify({
        microsoft: { signInEndpoint: '/.auth/login/aad', name: 'Microsoft' },
      });

      const result = parseIdentityProviders();

      expect(result).toEqual({
        microsoft: { signInEndpoint: '/.auth/login/aad', name: 'Microsoft' },
      });
    });

    it('should return undefined for invalid JSON', () => {
      window.IDENTITY_PROVIDERS = 'invalid-json';
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      const result = parseIdentityProviders();

      expect(result).toBeUndefined();
      expect(consoleSpy).toHaveBeenCalled();
      consoleSpy.mockRestore();
    });
  });
});
