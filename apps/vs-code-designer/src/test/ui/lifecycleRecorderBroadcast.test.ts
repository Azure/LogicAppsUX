import * as assert from 'assert';
import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { summarizeLifecycleShutdownCoverage, type LifecycleBoundaryRecord } from './lifecycleFinalizationShared';

type HostStatus = { hostId: string; status: string };

function waitForStatus(child: ChildProcessWithoutNullStreams, expected: string): Promise<HostStatus> {
  return new Promise((resolve, reject) => {
    let output = '';
    const onData = (chunk: Buffer) => {
      output += chunk.toString();
      while (output.includes('\n')) {
        const newline = output.indexOf('\n');
        const line = output.slice(0, newline);
        output = output.slice(newline + 1);
        if (!line) {
          continue;
        }
        const status = JSON.parse(line) as HostStatus;
        if (status.status === expected) {
          child.stdout.off('data', onData);
          resolve(status);
        } else if (status.status === 'timeout') {
          child.stdout.off('data', onData);
          reject(new Error(`${status.hostId} timed out before ${expected}`));
        }
      }
    };
    child.stdout.on('data', onData);
    child.once('error', reject);
  });
}

function waitForExit(child: ChildProcessWithoutNullStreams): Promise<number | null> {
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code) => resolve(code));
  });
}

describe('lifecycle recorder shutdown broadcast integration', function () {
  this.timeout(20_000);

  it('lets two recorder hosts independently observe one target trigger without consuming it', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'la-recorder-broadcast-'));
    const targetDirectory = path.join(root, 'target-owner');
    const staleDirectory = path.join(root, 'stale-owner');
    fs.mkdirSync(targetDirectory);
    fs.mkdirSync(staleDirectory);
    const targetTrigger = path.join(targetDirectory, 'shutdown.trigger');
    const staleTrigger = path.join(staleDirectory, 'shutdown.trigger');
    const recordsPath = path.join(targetDirectory, 'observer.jsonl');
    fs.writeFileSync(staleTrigger, 'stale-owner-only');

    const fixture = path.join(__dirname, '..', '..', 'src', 'test', 'ui', 'fixtures', 'lifecycleRecorderHost.js');
    const children: ChildProcessWithoutNullStreams[] = [];
    try {
      for (const [hostId, startTimeTicks] of [
        ['first', 'retained-original'],
        ['second', 'reused-pid-new-creation'],
      ] as const) {
        const configPath = path.join(root, `${hostId}.json`);
        fs.writeFileSync(
          configPath,
          JSON.stringify({
            hostId,
            triggerPath: targetTrigger,
            proofPath: path.join(root, `${hostId}.proof.json`),
            recordsPath,
            // Deliberately use the same synthetic native PID with distinct
            // FILETIME identities to exercise PID-reuse isolation.
            syntheticPid: 4242,
            startTimeTicks,
          })
        );
        children.push(spawn(process.execPath, [fixture, configPath], { stdio: ['pipe', 'pipe', 'pipe'] }));
      }

      const armed = await Promise.all(children.map((child) => waitForStatus(child, 'armed')));
      assert.deepStrictEqual(armed.map(({ hostId }) => hostId).sort(), ['first', 'second']);
      assert.ok(fs.existsSync(staleTrigger), 'The stale owner trigger remains scoped to its own directory');
      assert.ok(!fs.existsSync(path.join(root, 'first.proof.json')));
      assert.ok(!fs.existsSync(path.join(root, 'second.proof.json')));

      const deactivated = children.map((child) => waitForStatus(child, 'deactivated'));
      const exited = children.map(waitForExit);
      fs.writeFileSync(targetTrigger, 'target-owner-broadcast', { flag: 'wx' });
      assert.deepStrictEqual((await Promise.all(deactivated)).map(({ hostId }) => hostId).sort(), ['first', 'second']);
      assert.deepStrictEqual(await Promise.all(exited), [0, 0]);
      assert.ok(fs.existsSync(targetTrigger), 'Recorder hosts must not unlink the shared broadcast signal');

      for (const hostId of ['first', 'second']) {
        const proof = JSON.parse(fs.readFileSync(path.join(root, `${hostId}.proof.json`), 'utf8'));
        assert.deepStrictEqual(proof, {
          hostId,
          triggerPath: path.resolve(targetTrigger),
          deactivateCalled: true,
          terminalProofEmitted: true,
          watcherDisposed: true,
        });
      }

      const records = fs
        .readFileSync(recordsPath, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as LifecycleBoundaryRecord & { hostId: string });
      assert.deepStrictEqual(summarizeLifecycleShutdownCoverage(records), {
        startedHostKeys: ['4242:retained-original', '4242:reused-pid-new-creation'],
        terminalHostKeys: ['4242:retained-original', '4242:reused-pid-new-creation'],
        pendingHostKeys: [],
      });

      const withoutCurrentTerminal = records.filter((record) => !(record.kind === 'shutdown' && record.hostId === 'second'));
      assert.deepStrictEqual(summarizeLifecycleShutdownCoverage(withoutCurrentTerminal).pendingHostKeys, ['4242:reused-pid-new-creation']);
    } finally {
      for (const child of children) {
        if (child.exitCode === null && child.signalCode === null) {
          child.kill();
        }
      }
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
