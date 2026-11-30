import { createHash } from 'node:crypto';
import { producerPath } from './actions-metadata-preflight.mjs';

const source = 'https://github.com/Azure/LogicAppsUX';
const signerPath = '.github/workflows/laux-accessibility-signer.yml';
const sha = (value) => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const id = (value) => Number.isSafeInteger(value) && value > 0;
const notLinked = (reason) => ({ status: 'not linked', reason });

function matchesCertificate(cert, { signerSha, mergeSha, ref, runId }) {
  const signer = `${source}/${signerPath}@${signerSha}`;
  return (
    cert?.subjectAlternativeName === signer &&
    cert.buildSignerURI === signer &&
    cert.buildSignerDigest === signerSha &&
    cert.issuer === 'https://token.actions.githubusercontent.com' &&
    cert.sourceRepositoryURI?.toLowerCase() === source.toLowerCase() &&
    cert.buildConfigURI?.toLowerCase() === `${source}/${producerPath}@${ref}`.toLowerCase() &&
    cert.sourceRepositoryRef === ref &&
    cert.sourceRepositoryDigest === mergeSha &&
    cert.buildConfigDigest === mergeSha &&
    cert.buildTrigger === 'pull_request' &&
    cert.runInvocationURI?.toLowerCase() === `${source}/actions/runs/${runId}/attempts/1`.toLowerCase() &&
    cert.runnerEnvironment === 'github-hosted'
  );
}

// Only consume the JSON stdout of a successful `gh attestation verify` run over these bytes,
// never a verification object supplied by the artifact. The merge commit comes from GitHub.
export function checkVerifiedReport({ metadata, mergeCommit, signerSha, verifiedResults, reportBytes }) {
  if (metadata?.status !== 'held' || metadata.runAttempt !== 1 || !id(metadata.pullNumber) || !id(metadata.runId)) {
    return notLinked('no first-attempt PR association');
  }
  if (
    !sha(signerSha) ||
    !sha(mergeCommit?.sha) ||
    !sha(metadata.baseSha) ||
    !sha(metadata.headSha) ||
    mergeCommit.parents?.length !== 2 ||
    mergeCommit.parents[0]?.sha !== metadata.baseSha ||
    mergeCommit.parents[1]?.sha !== metadata.headSha
  ) {
    return notLinked('synthetic merge commit does not bind the recorded PR base and head');
  }
  if (!Buffer.isBuffer(reportBytes) || !Array.isArray(verifiedResults)) {
    return notLinked('verified report bytes or provenance unavailable');
  }
  const digest = createHash('sha256').update(reportBytes).digest('hex');
  const ref = `refs/pull/${metadata.pullNumber}/merge`;
  const matches = verifiedResults.filter((row) => {
    const result = row?.verificationResult;
    const subjects = result?.statement?.subject;
    return (
      result?.statement?.predicateType === 'https://slsa.dev/provenance/v1' &&
      Array.isArray(subjects) &&
      subjects.length === 1 &&
      subjects[0]?.digest?.sha256 === digest &&
      matchesCertificate(result.signature?.certificate, { signerSha, mergeSha: mergeCommit.sha, ref, runId: metadata.runId })
    );
  });
  if (matches.length !== 1) {
    return notLinked('missing, ambiguous or mismatched verified provenance');
  }
  // This is a reviewable verification slice, not permission to accept a payload or call Otto.
  return { status: 'held', reportDigest: digest };
}
