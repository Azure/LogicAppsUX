import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseIframeConfig, validateAgentCardPayload, validateAgentCardUrl } from '../config-parser';

const standardOrigin = 'https://test-app.azurewebsites.net';
const standardPath = '/api/agentsChat/myAgent/IFrame';
const consumptionOrigin = 'https://agents.test.logic.azure.com';
const consumptionPath = '/scaleunits/cu07/flows/myAgent/agentChat/IFrame';

function mockLocation(url: string) {
  vi.stubGlobal('location', new URL(url));
}

describe('agent card route boundaries', () => {
  beforeEach(() => {
    mockLocation(`${standardOrigin}${standardPath}`);
    Object.keys(document.documentElement.dataset).forEach((key) => {
      delete document.documentElement.dataset[key];
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    `${standardOrigin}/index.html?next=${standardPath}`,
    `${standardOrigin}/index.html#${standardPath}`,
    `${consumptionOrigin}/index.html?next=${consumptionPath}`,
    `${consumptionOrigin}/index.html#${consumptionPath}`,
    `${standardOrigin}/prefix${standardPath}`,
    `${standardOrigin}${standardPath}/extra`,
  ])('does not derive an agent card from a non-chat pathname: %s', (url) => {
    mockLocation(url);

    expect(() => parseIframeConfig()).toThrow('data-agent-card is required');
  });

  it.each([
    `http://test-app.azurewebsites.net${standardPath}`,
    `http://agents.test.logic.azure.com${consumptionPath}`,
    `https://chat.example.invalid${consumptionPath}`,
    `https://agents.test.logic.azure.com.example.invalid${consumptionPath}`,
  ])('applies the URL policy to fallback-derived cards: %s', (url) => {
    mockLocation(url);

    expect(() => parseIframeConfig()).toThrow();
  });

  it.each(['cu07.example', 'cu07%2eexample', 'cu07:8443', 'cu07@sentinel.invalid', 'cu-07', 'cu07-', 'cu', 'a'.repeat(60)])(
    'rejects a scale unit that cannot form one backend DNS label: %s',
    (scaleUnit) => {
      mockLocation(`${consumptionOrigin}/scaleunits/${scaleUnit}/flows/myAgent/agentChat/IFrame`);

      expect(() => parseIframeConfig()).toThrow();
    }
  );

  it.each([
    ['cu07', '07'],
    ['07', '07'],
    ['CUprod-eu-01', 'prod-eu-01'],
    ['prod-eu-01', 'prod-eu-01'],
    ['a', 'a'],
    ['a'.repeat(59), 'a'.repeat(59)],
  ])('maps a valid scale unit %s without changing the backend domain', (scaleUnit, backendId) => {
    mockLocation(`${consumptionOrigin}/ScAlEuNiTs/${scaleUnit}/FlOwS/myAgent/AgEnTcHaT/IfRaMe/`);

    expect(parseIframeConfig().props.agentCard).toBe(
      `https://app-${backendId}.test.logic.azure.com/api/agents/myAgent/.well-known/agent-card.json`
    );
  });

  it.each(['%2f', '%5c', '%3f', '%23', '%25', '%00', '%1f', '%7f', '%C0%AF', '%zz'])(
    'rejects unsafe decoded identifiers in either runtime route: %s',
    (identifier) => {
      for (const url of [
        `${standardOrigin}/api/agentsChat/${identifier}/IFrame`,
        `${consumptionOrigin}/scaleunits/cu07/flows/${identifier}/agentChat/IFrame`,
      ]) {
        mockLocation(url);
        expect(() => parseIframeConfig()).toThrow('Invalid agent identifier');
      }
    }
  );

  it('preserves an encoded single-segment agent name', () => {
    mockLocation(`${standardOrigin}/api/agentsChat/my%20agent/IFrame`);

    expect(parseIframeConfig().props.agentCard).toBe(`${standardOrigin}/api/agents/my%20agent/.well-known/agent-card.json`);
  });

  it('preserves Standard custom origins, ports, route casing, and Frame Blade options', () => {
    mockLocation(
      'https://chat.example.invalid:8443/API/AGENTSCHAT/myAgent/AgentChatIFrame/?singleSession=true&mode=dark&contextId=test-context&inPortal=true&trustedAuthority=https%3A%2F%2Fportal.azure.com#frame'
    );

    expect(parseIframeConfig()).toMatchObject({
      props: { agentCard: 'https://chat.example.invalid:8443/api/agents/myAgent/.well-known/agent-card.json' },
      multiSession: false,
      mode: 'dark',
      contextId: 'test-context',
      inPortal: true,
      trustedParentOrigin: 'https://portal.azure.com',
    });
  });

  it('preserves explicit Standard draft card queries without deriving a published card', () => {
    const card = `${standardOrigin}/runtime/webhooks/workflow/agents/myAgent/draft/.well-known/agent-card.json?api-version=test&option=1`;
    mockLocation(`${standardOrigin}/api/DraftAgentsChat/myAgent/AgentChatIFrame?agentCard=${encodeURIComponent(card)}`);

    expect(parseIframeConfig().props.agentCard).toBe(card);
    mockLocation(`${standardOrigin}/api/DraftAgentsChat/myAgent/AgentChatIFrame`);
    expect(() => parseIframeConfig()).toThrow('data-agent-card is required');
  });

  it.each(['https://other-app.azurewebsites.net', 'https://test-app.azurewebsites.net:8443', 'http://test-app.azurewebsites.net'])(
    'does not extend Standard trust to another origin: %s',
    (origin) => {
      const card = `${origin}/api/agents/myAgent/.well-known/agent-card.json`;

      expect(() => validateAgentCardUrl(card)).toThrow();
      expect(() => validateAgentCardPayload(card)).toThrow();
      expect(() => validateAgentCardPayload({ url: card, name: 'Test agent' })).toThrow();
    }
  );

  it('does not trust an App Service host when the iframe is not on a Standard route', () => {
    const card = `${standardOrigin}/api/agents/myAgent/.well-known/agent-card.json`;
    mockLocation(`${standardOrigin}/index.html`);

    expect(() => validateAgentCardPayload(card)).toThrow('not trusted');
  });

  it('preserves explicit card precedence over fallback derivation', () => {
    const dataCard = `${standardOrigin}/data-card.json`;
    const queryCard = 'https://query.logic.azure.com/agent-card.json';
    const legacyCard = 'https://legacy.logic.azure.com/agent-card.json';
    mockLocation(`${standardOrigin}${standardPath}?agentCard=${encodeURIComponent(queryCard)}&agent=${encodeURIComponent(legacyCard)}`);
    document.documentElement.dataset.agentCard = dataCard;

    expect(parseIframeConfig().props.agentCard).toBe(dataCard);
    delete document.documentElement.dataset.agentCard;
    expect(parseIframeConfig().props.agentCard).toBe(queryCard);
    window.location.search = `?agent=${encodeURIComponent(legacyCard)}`;
    expect(parseIframeConfig().props.agentCard).toBe(legacyCard);
  });

  it.each(['dataset', 'agentCard', 'agent'])('rejects untrusted explicit %s cards instead of using the valid fallback', (source) => {
    const card = 'https://untrusted.example.invalid/agent-card.json';
    if (source === 'dataset') {
      document.documentElement.dataset.agentCard = card;
    } else {
      window.location.search = `?${source}=${encodeURIComponent(card)}`;
    }

    expect(() => parseIframeConfig()).toThrow('not trusted');
  });

  it.each(['localhost', '127.0.0.1'])('preserves development-only loopback support for %s', (hostname) => {
    const card = `http://${hostname}:7071/api/agents/myAgent/.well-known/agent-card.json`;
    expect(() => validateAgentCardPayload(card)).toThrow('only allowed during local development');

    mockLocation(`http://${hostname}:4200${standardPath}`);
    expect(validateAgentCardPayload(card)).toBe(card);
    expect(parseIframeConfig().props.agentCard).toBe(`http://${hostname}:4200/api/agents/myAgent/.well-known/agent-card.json`);
    expect(() => validateAgentCardPayload('https://untrusted.example.invalid/card.json')).toThrow('not trusted');
  });
});
