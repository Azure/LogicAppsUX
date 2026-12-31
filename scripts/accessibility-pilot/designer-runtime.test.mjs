import assert from 'node:assert/strict';
import test from 'node:test';
import { finalizeJourneyOutcome } from './designer-runtime.mjs';

const officeFont = { url: 'https://res.cdn.office.net/assets/fonts/example.woff2', type: 'font' };
const externalScript = { url: 'https://example.invalid/replay.js', type: 'script' };

function completeJourney(captureOverrides) {
  const capture = {
    blockedUnexpected: [],
    blockedSockets: [],
    requestFailures: [],
    captureErrors: [],
    pageErrors: [],
    ...captureOverrides,
  };
  const evidence = {
    keyboard: [{ key: 'Tab' }],
    scans: [{ state: 'Details' }],
    assertions: [{ passed: true }],
  };
  const expectedEvidence = structuredClone(evidence);
  const outcome = finalizeJourneyOutcome({ status: 'not_run', attempt: { failed: false }, evidence, notes: [] }, capture);
  return { outcome, expectedEvidence };
}

for (const [label, capture, reason] of [
  ['an unexpected blocked request', { blockedUnexpected: [externalScript] }, /Unexpected blocked network requests/],
  ['a blocked WebSocket', { blockedSockets: [{ url: 'wss://example.invalid/' }] }, /Unexpected blocked network requests/],
  ['an unexpected request failure', { requestFailures: [externalScript] }, /Unexpected request failures/],
  ['a page error', { pageErrors: ['Page failed'] }, /Runtime page errors/],
  ['a capture error', { captureErrors: ['Route capture failed'] }, /Capture instrumentation errors/],
]) {
  test(`withholds credit despite complete passing evidence when capture records ${label}`, () => {
    const { outcome, expectedEvidence } = completeJourney(capture);
    assert.equal(outcome.status, 'not_run');
    assert.match(outcome.notes.join(' '), reason);
    assert.deepEqual(outcome.evidence, expectedEvidence);
  });
}

test('credits complete evidence without capture failures', () => {
  assert.equal(completeJourney({}).outcome.status, 'passed');
});

test('credits complete evidence when only a known Office CDN font is blocked and fails to load', () => {
  const { outcome } = completeJourney({
    blocked: [officeFont],
    blockedKnownOfficeFonts: [officeFont],
    requestFailures: [{ ...officeFont, error: 'net::ERR_BLOCKED_BY_CLIENT' }],
  });
  assert.equal(outcome.status, 'passed');
});
