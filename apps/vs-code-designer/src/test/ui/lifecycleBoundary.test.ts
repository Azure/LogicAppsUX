import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { summarizeLifecycleShutdownCoverage, type LifecycleBoundaryRecord } from './lifecycleFinalizationShared';

// Root teardown runs while ExTester's browser is still alive. The extension
// recorder calls/awaits the actual exported deactivation in its own host.
after(async function () {
  this.timeout(45_000);
  const directory = process.env.LA_E2E_LIFECYCLE_DIR;
  assert.ok(directory, 'ExTester lifecycle owner directory is required');
  const trigger = path.join(directory, 'shutdown.trigger');
  fs.writeFileSync(trigger, '', { flag: 'wx' });
  const deadline = Date.now() + 40_000;
  let completedSignature = '';
  let completedAt = 0;
  while (Date.now() < deadline) {
    const records = fs
      .readdirSync(directory)
      .filter((entry) => entry.endsWith('.observer.jsonl'))
      .flatMap((file) =>
        fs
          .readFileSync(path.join(directory, file), 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line) as LifecycleBoundaryRecord & { productDeactivationFailed?: boolean })
      );
    assert.ok(
      !records.some((record) => record.kind === 'error' && record.productDeactivationFailed),
      'Actual original product deactivation failed'
    );
    const coverage = summarizeLifecycleShutdownCoverage(records);
    if (coverage.startedHostKeys.length > 0 && coverage.pendingHostKeys.length === 0) {
      const signature = JSON.stringify({
        startedHostKeys: coverage.startedHostKeys,
        terminalHostKeys: coverage.terminalHostKeys,
      });
      if (signature !== completedSignature) {
        completedSignature = signature;
        completedAt = Date.now();
      } else if (Date.now() - completedAt >= 500) {
        fs.rmSync(trigger, { force: true });
        // Observation failures remain in the policy evidence and block any
        // exception. Ordinary native closure needs no new heavy proof gate.
        return;
      }
    } else {
      completedSignature = '';
      completedAt = 0;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  fs.rmSync(trigger, { force: true });
  const binding = JSON.parse(fs.readFileSync(path.join(directory, 'binding.json'), 'utf8'));
  fs.writeFileSync(
    path.join(directory, 'boundary-error.observer.jsonl'),
    `${JSON.stringify({
      schemaVersion: 1,
      ...binding,
      kind: 'error',
      observedAt: Date.now(),
      reason: 'supported-recorder-deactivation-acknowledgement-unavailable',
    })}\n`,
    { flag: 'wx' }
  );
  // Missing observation blocks an exception, not ordinary functional closure.
});
