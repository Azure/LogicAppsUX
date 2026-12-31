import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { checkVerifiedReport } from './actions-attestation.mjs';

function fixture() {
  const source = 'https://github.com/Azure/LogicAppsUX';
  const ref = 'refs/pull/42/merge';
  const headSha = 'a'.repeat(40);
  const baseSha = 'd'.repeat(40);
  const mergeSha = 'b'.repeat(40);
  const signerSha = 'c'.repeat(40);
  const signer = `${source}/.github/workflows/laux-accessibility-signer.yml@${signerSha}`;
  const reportBytes = Buffer.from('{"version":1}');
  const digest = createHash('sha256').update(reportBytes).digest('hex');
  const certificate = {
    subjectAlternativeName: signer,
    buildSignerURI: signer,
    buildSignerDigest: signerSha,
    issuer: 'https://token.actions.githubusercontent.com',
    sourceRepositoryURI: source,
    buildConfigURI: `${source}/.github/workflows/laux-accessibility-producer.yml@${ref}`,
    sourceRepositoryRef: ref,
    sourceRepositoryDigest: mergeSha,
    buildConfigDigest: mergeSha,
    buildTrigger: 'pull_request',
    runInvocationURI: `${source}/actions/runs/100/attempts/1`,
    runnerEnvironment: 'github-hosted',
  };
  const statement = { predicateType: 'https://slsa.dev/provenance/v1', subject: [{ digest: { sha256: digest } }] };
  return {
    metadata: { status: 'held', headSha, baseSha, pullNumber: 42, runId: 100, runAttempt: 1 },
    mergeCommit: { sha: mergeSha, parents: [{ sha: baseSha }, { sha: headSha }] },
    signerSha,
    verifiedResults: [{ verificationResult: { signature: { certificate }, statement } }],
    reportBytes,
    digest,
    certificate,
  };
}

test('verified provenance for the exact report remains held until live integration is enabled', () => {
  const input = fixture();
  assert.deepEqual(checkVerifiedReport(input), { status: 'held', reportDigest: input.digest });
});

for (const [label, change] of [
  [
    'missing direct PR association',
    (input) => {
      input.metadata = { status: 'rejected' };
    },
  ],
  [
    'rerun event',
    ({ metadata }) => {
      metadata.runAttempt = 2;
    },
  ],
  [
    'a synthetic merge commit with the wrong first parent',
    ({ mergeCommit }) => {
      mergeCommit.parents[0].sha = 'e'.repeat(40);
    },
  ],
  [
    'moved PR head',
    ({ metadata }) => {
      metadata.headSha = 'e'.repeat(40);
    },
  ],
  [
    'missing attestation',
    ({ verifiedResults }) => {
      verifiedResults.pop();
    },
  ],
  [
    'ambiguous attestation',
    ({ verifiedResults }) => {
      verifiedResults.push(verifiedResults[0]);
    },
  ],
  [
    'changed report bytes',
    (input) => {
      input.reportBytes = Buffer.from('{}');
    },
  ],
  [
    'different repository',
    ({ certificate }) => {
      certificate.sourceRepositoryURI += '-other';
    },
  ],
  [
    'different signer workflow or ref',
    ({ certificate }) => {
      certificate.buildSignerURI += '-other';
    },
  ],
  [
    'different signer revision',
    ({ certificate }) => {
      certificate.buildSignerDigest = 'e'.repeat(40);
    },
  ],
  [
    'different producer workflow',
    ({ certificate }) => {
      certificate.buildConfigURI += '-other';
    },
  ],
  [
    'different PR merge ref',
    ({ certificate }) => {
      certificate.sourceRepositoryRef = 'refs/pull/43/merge';
    },
  ],
  [
    'different synthetic merge SHA',
    ({ certificate }) => {
      certificate.sourceRepositoryDigest = 'e'.repeat(40);
    },
  ],
  [
    'different run ID',
    ({ certificate }) => {
      certificate.runInvocationURI = certificate.runInvocationURI.replace('/100/', '/101/');
    },
  ],
  [
    'attested rerun',
    ({ certificate }) => {
      certificate.runInvocationURI += '0';
    },
  ],
]) {
  test(`provenance is not linked with ${label}`, () => {
    const input = fixture();
    change(input);
    assert.equal(checkVerifiedReport(input).status, 'not linked');
  });
}
