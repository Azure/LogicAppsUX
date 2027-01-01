/* global __dirname, process, require */
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { stageMultiRootEvidence } = require('./stage-workspace-multi-root-evidence');

const expectedPhases = ['runtimeDependencyBootstrap:bootstrap', 'workspaceMultiRoot:create', 'workspaceMultiRoot:reopen'];
const identity = Object.freeze({
  source: 'a'.repeat(40),
  run: '42',
  job: '44444444-4444-4444-8444-444444444444',
  platform: 'linux',
});

function fixture(name) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `multi-root-stage-${name}-`));
  const familyParent = path.join(root, 'family');
  const invocationRoot = path.join(familyParent, 'multi-root-current');
  const destination = path.join(root, 'staged');
  const profileRoot = path.join(root, 'profiles');
  fs.mkdirSync(invocationRoot, { recursive: true });
  fs.mkdirSync(path.join(profileRoot, 'bootstrap'), { recursive: true });
  fs.mkdirSync(path.join(profileRoot, 'verifier'), { recursive: true });
  fs.writeFileSync(path.join(profileRoot, 'bootstrap', 'profile-log-index.md'), '# bootstrap\n');
  fs.writeFileSync(path.join(profileRoot, 'verifier', 'profile-log-index.md'), '# verifier\n');
  const invocation = {
    schemaVersion: 1,
    suiteId: 'workspaceMultiRoot',
    invocation: '11111111-1111-4111-8111-111111111111',
    identity,
  };
  const writeInvocation = (value = invocation) =>
    fs.writeFileSync(path.join(invocationRoot, 'invocation-sanitized.json'), `${JSON.stringify(value)}\n`);
  const writePhases = (phaseIds = expectedPhases, recordIdentity = identity) =>
    fs.writeFileSync(
      path.join(invocationRoot, 'phase-starts.jsonl'),
      `${phaseIds
        .map((phaseId) =>
          JSON.stringify({
            ...invocation,
            identity: recordIdentity,
            phaseId,
          })
        )
        .join('\n')}\n`
    );
  const finalResult = {
    ...invocation,
    complete: true,
    observationPassed: true,
    evidenceVerified: true,
    diagnosticsVerified: true,
    cleanupVerified: true,
    lifecycleFinalized: true,
    exitCode: 0,
    signal: null,
    expectedPhaseIds: expectedPhases,
    observedPhaseIds: expectedPhases,
    observation: { roots: ['/private/root-a', '/private/root-b'] },
    privatePath: '/must-not-stage',
  };
  const writeFinal = (value = finalResult) =>
    fs.writeFileSync(path.join(invocationRoot, 'final-result.json'), `${JSON.stringify(value)}\n`);
  const writeFullEvidence = () => {
    fs.writeFileSync(path.join(invocationRoot, 'func-bootstrap.json'), '{}\n');
    fs.writeFileSync(path.join(invocationRoot, 'wizard-handoff.json'), '{}\n');
    fs.writeFileSync(path.join(invocationRoot, 'debug-events.jsonl'), '{"kind":"activation"}\n');
    fs.writeFileSync(path.join(invocationRoot, 'code.log'), 'sanitized\n');
    fs.mkdirSync(path.join(invocationRoot, 'vscode-logs'), { recursive: true });
  };
  writeInvocation();
  writePhases();
  writeFinal();
  writeFullEvidence();
  return {
    root,
    familyParent,
    invocationRoot,
    destination,
    profileRoot,
    invocation,
    finalResult,
    writeInvocation,
    writePhases,
    writeFinal,
    stage: () => {
      fs.rmSync(destination, { recursive: true, force: true });
      return stageMultiRootEvidence({ familyParent, destination, profileRoot, expectedIdentity: identity });
    },
    status: () => JSON.parse(fs.readFileSync(path.join(destination, 'diagnostic-status.json'), 'utf8')),
    projection: () => JSON.parse(fs.readFileSync(path.join(destination, 'final-result.json'), 'utf8')),
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

test('complete MultiRoot evidence stages only sanitized projections and allowlisted receipts', () => {
  const f = fixture('complete');
  try {
    assert.deepEqual(f.stage(), { complete: true, valid: true });
    assert.equal(f.status().complete, true);
    const projection = f.projection();
    assert.equal(projection.complete, true);
    assert.deepEqual(projection.observation.roots, ['root-a', 'root-b']);
    assert.equal(JSON.stringify(projection).includes('must-not-stage'), false);
    for (const name of ['invocation.json', 'phase-starts.jsonl', 'func-bootstrap.json', 'debug-events.jsonl']) {
      assert.equal(fs.existsSync(path.join(f.destination, name)), true, `${name} must be staged`);
    }
    for (const name of ['wizard-handoff.json', 'code.log', 'vscode-logs']) {
      assert.equal(fs.existsSync(path.join(f.destination, name)), false, `${name} must remain excluded`);
    }
  } finally {
    f.cleanup();
  }
});

test('bootstrap-only failure stages diagnostics and marks later phases not reached without claiming completeness', () => {
  const f = fixture('bootstrap-only');
  try {
    f.writePhases([expectedPhases[0]]);
    f.writeFinal({ ...f.finalResult, complete: false, observedPhaseIds: [expectedPhases[0]], observation: { roots: [] } });
    for (const name of ['wizard-handoff.json', 'debug-events.jsonl', 'code.log', 'vscode-logs']) {
      fs.rmSync(path.join(f.invocationRoot, name), { recursive: true, force: true });
    }
    const result = f.stage();
    assert.equal(result.valid, true);
    assert.equal(result.complete, false);
    const status = f.status();
    assert.equal(status.files['wizard-handoff.json'], 'not-reached-create');
    assert.equal(status.files['debug-events.jsonl'], 'not-reached-reopen');
    assert.equal(status.complete, false);
  } finally {
    f.cleanup();
  }
});

const invalidCases = [
  {
    name: 'truncated-complete',
    mutate: (f) => f.writePhases([expectedPhases[0]]),
  },
  {
    name: 'missing-started-handoff',
    mutate: (f) => fs.rmSync(path.join(f.invocationRoot, 'wizard-handoff.json')),
  },
  {
    name: 'wrong-object-types',
    mutate: (f) => {
      fs.rmSync(path.join(f.invocationRoot, 'wizard-handoff.json'));
      fs.mkdirSync(path.join(f.invocationRoot, 'wizard-handoff.json'));
      fs.rmSync(path.join(f.invocationRoot, 'vscode-logs'), { recursive: true });
      fs.writeFileSync(path.join(f.invocationRoot, 'vscode-logs'), 'wrong type\n');
    },
  },
  {
    name: 'foreign-context',
    mutate: (f) => {
      const foreign = { ...identity, source: 'b'.repeat(40) };
      f.writeInvocation({ ...f.invocation, identity: foreign });
      f.writePhases(expectedPhases, foreign);
      f.writeFinal({ ...f.finalResult, identity: foreign });
    },
  },
  {
    name: 'foreign-run',
    mutate: (f) => {
      const foreign = { ...identity, run: '43' };
      f.writeInvocation({ ...f.invocation, identity: foreign });
      f.writePhases(expectedPhases, foreign);
      f.writeFinal({ ...f.finalResult, identity: foreign });
    },
  },
  {
    name: 'foreign-job',
    mutate: (f) => {
      const foreign = { ...identity, job: '55555555-5555-4555-8555-555555555555' };
      f.writeInvocation({ ...f.invocation, identity: foreign });
      f.writePhases(expectedPhases, foreign);
      f.writeFinal({ ...f.finalResult, identity: foreign });
    },
  },
  {
    name: 'foreign-platform',
    mutate: (f) => {
      const foreign = { ...identity, platform: 'win32' };
      f.writeInvocation({ ...f.invocation, identity: foreign });
      f.writePhases(expectedPhases, foreign);
      f.writeFinal({ ...f.finalResult, identity: foreign });
    },
  },
  {
    name: 'array-invocation',
    mutate: (f) => f.writeInvocation([f.invocation]),
  },
  {
    name: 'array-phase',
    mutate: (f) =>
      fs.writeFileSync(
        path.join(f.invocationRoot, 'phase-starts.jsonl'),
        `${JSON.stringify([{ ...f.invocation, phaseId: expectedPhases[0] }])}\n`
      ),
  },
  {
    name: 'array-final',
    mutate: (f) => f.writeFinal([f.finalResult]),
  },
  {
    name: 'nested-identity-array',
    mutate: (f) => f.writeInvocation({ ...f.invocation, identity: [identity] }),
  },
  {
    name: 'phase-identity-array',
    mutate: (f) => f.writePhases(expectedPhases, [identity]),
  },
  {
    name: 'final-identity-array',
    mutate: (f) => f.writeFinal({ ...f.finalResult, identity: [identity] }),
  },
  {
    name: 'empty-identity',
    mutate: (f) => f.writeInvocation({ ...f.invocation, identity: {} }),
  },
  {
    name: 'numeric-run',
    mutate: (f) => f.writeInvocation({ ...f.invocation, identity: { ...identity, run: 42 } }),
  },
  {
    name: 'run-array',
    mutate: (f) => f.writeInvocation({ ...f.invocation, identity: { ...identity, run: ['42'] } }),
  },
  {
    name: 'string-complete',
    mutate: (f) => f.writeFinal({ ...f.finalResult, complete: 'true' }),
  },
  {
    name: 'numeric-complete',
    mutate: (f) => f.writeFinal({ ...f.finalResult, complete: 1 }),
  },
  {
    name: 'numeric-evidence',
    mutate: (f) => f.writeFinal({ ...f.finalResult, evidenceVerified: 1 }),
  },
  {
    name: 'missing-final-provenance',
    mutate: (f) => {
      const value = { ...f.finalResult };
      delete value.invocation;
      delete value.identity;
      f.writeFinal(value);
    },
  },
  {
    name: 'malformed-final',
    mutate: (f) => fs.writeFileSync(path.join(f.invocationRoot, 'final-result.json'), '{"malformed":'),
  },
  {
    name: 'missing-final',
    mutate: (f) => fs.rmSync(path.join(f.invocationRoot, 'final-result.json')),
  },
  {
    name: 'directory-final',
    mutate: (f) => {
      fs.rmSync(path.join(f.invocationRoot, 'final-result.json'));
      fs.mkdirSync(path.join(f.invocationRoot, 'final-result.json'));
    },
  },
];

for (const { name, mutate } of invalidCases) {
  test(`invalid MultiRoot evidence stages diagnostics and remains incomplete: ${name}`, () => {
    const f = fixture(name);
    try {
      mutate(f);
      const result = f.stage();
      assert.equal(result.valid, false);
      assert.equal(result.complete, false);
      assert.equal(f.status().complete, false);
      if (fs.existsSync(path.join(f.destination, 'final-result.json'))) {
        assert.equal(f.projection().complete, false);
      }
    } finally {
      f.cleanup();
    }
  });
}

test('CLI exits nonzero only after writing diagnostic status for invalid evidence', () => {
  const f = fixture('cli-invalid');
  try {
    f.writePhases([expectedPhases[0]]);
    const result = spawnSync(
      process.execPath,
      [
        path.join(__dirname, 'stage-workspace-multi-root-evidence.js'),
        '--family-parent',
        f.familyParent,
        '--destination',
        f.destination,
        '--profile-root',
        f.profileRoot,
        '--source-version',
        identity.source,
        '--build-id',
        identity.run,
        '--job-id',
        identity.job,
        '--platform',
        identity.platform,
        '--suite-id',
        'workspaceMultiRoot',
      ],
      { encoding: 'utf8' }
    );
    assert.equal(result.status, 1);
    assert.equal(fs.existsSync(path.join(f.destination, 'diagnostic-status.json')), true);
    assert.equal(f.status().complete, false);
  } finally {
    f.cleanup();
  }
});

test('whitespace-only invocation stages diagnostics, remains incomplete, and exits nonzero', () => {
  const f = fixture('whitespace-invocation');
  try {
    f.writeInvocation({ ...f.invocation, invocation: '   ' });
    const result = spawnSync(
      process.execPath,
      [
        path.join(__dirname, 'stage-workspace-multi-root-evidence.js'),
        '--family-parent',
        f.familyParent,
        '--destination',
        f.destination,
        '--profile-root',
        f.profileRoot,
        '--source-version',
        identity.source,
        '--build-id',
        identity.run,
        '--job-id',
        identity.job,
        '--platform',
        identity.platform,
        '--suite-id',
        'workspaceMultiRoot',
      ],
      { encoding: 'utf8' }
    );
    assert.equal(result.status, 1);
    assert.equal(fs.existsSync(path.join(f.destination, 'diagnostic-status.json')), true);
    assert.equal(f.status().complete, false);
    assert.ok(f.status().validationErrors.some((error) => /sanitized invocation/.test(error)));
  } finally {
    f.cleanup();
  }
});
