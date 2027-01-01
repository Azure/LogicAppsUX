import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { shutdownLifecycleHosts, type LifecycleBoundaryRecord } from './lifecycleShutdown';

const nativeIdentity = (pid: number, ticks: string) => ({
  processes: [{ pid, startTimeTicks: ticks, identity: { platform: 'win32', kind: 'windows-filetime', startTimeTicks: ticks } }],
});

function append(file: string, record: LifecycleBoundaryRecord): void {
  fs.appendFileSync(file, `${JSON.stringify(record)}\n`);
}

async function waitForFile(file: string): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (!fs.existsSync(file)) {
    assert.ok(Date.now() < deadline, `Timed out waiting for ${file}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

async function testTargetsEveryExactAdmittedHostAndRetainsBroadcastForLateHosts(): Promise<void> {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lifecycle-shutdown-unit-'));
  try {
    const currentReceipt = path.join(directory, 'current.observer.jsonl');
    const siblingReceipt = path.join(directory, 'sibling.observer.jsonl');
    append(currentReceipt, {
      kind: 'startup',
      extensionHostPid: 101,
      nativeIdentity: nativeIdentity(101, 'current-filetime'),
    });
    append(siblingReceipt, {
      kind: 'startup',
      extensionHostPid: 202,
      nativeIdentity: nativeIdentity(202, 'sibling-filetime'),
    });

    let injectedAfterCompleteScan = false;
    let completedLateHost = false;
    const shutdown = shutdownLifecycleHosts({
      directory,
      currentHostReceipt: currentReceipt,
      timeoutMs: 2_000,
      pollIntervalMs: 5,
      stabilizationMs: 20,
      onCoverage: ({ pendingHostKeys }) => {
        if (!injectedAfterCompleteScan && pendingHostKeys.length === 0) {
          injectedAfterCompleteScan = true;
          append(siblingReceipt, {
            kind: 'startup',
            extensionHostPid: 303,
            nativeIdentity: nativeIdentity(303, 'late-filetime'),
          });
        } else if (injectedAfterCompleteScan && !completedLateHost && pendingHostKeys.includes('303:late-filetime')) {
          completedLateHost = true;
          append(siblingReceipt, {
            kind: 'shutdown',
            extensionHostPid: 303,
            nativeIdentity: nativeIdentity(303, 'late-filetime'),
          });
        }
      },
    });
    const trigger = path.join(directory, 'shutdown.trigger');
    await waitForFile(trigger);

    append(currentReceipt, {
      kind: 'shutdown',
      extensionHostPid: 101,
      nativeIdentity: nativeIdentity(101, 'current-filetime'),
    });
    append(siblingReceipt, {
      kind: 'shutdown',
      extensionHostPid: 202,
      nativeIdentity: nativeIdentity(202, 'sibling-filetime'),
    });

    assert.deepStrictEqual(await shutdown, {
      targetHostKeys: ['101:current-filetime', '202:sibling-filetime', '303:late-filetime'],
      terminalHostKeys: ['101:current-filetime', '202:sibling-filetime', '303:late-filetime'],
    });
    assert.strictEqual(injectedAfterCompleteScan, true, 'The control must inject a host only after an empty pending scan');
    assert.strictEqual(completedLateHost, true, 'The late host must publish terminal proof before completion');
    assert.ok(fs.existsSync(trigger), 'The owner-local broadcast must remain for hosts that start after suite teardown');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

async function testPidReuseCannotSatisfyExactHostShutdown(): Promise<void> {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lifecycle-shutdown-reuse-unit-'));
  try {
    const currentReceipt = path.join(directory, 'current.observer.jsonl');
    append(currentReceipt, {
      kind: 'startup',
      extensionHostPid: 101,
      nativeIdentity: nativeIdentity(101, 'original-filetime'),
    });
    append(currentReceipt, {
      kind: 'shutdown',
      extensionHostPid: 101,
      nativeIdentity: nativeIdentity(101, 'reused-filetime'),
    });

    await assert.rejects(
      shutdownLifecycleHosts({
        directory,
        currentHostReceipt: currentReceipt,
        timeoutMs: 40,
        pollIntervalMs: 5,
        stabilizationMs: 10,
      }),
      /101:original-filetime/
    );
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

async function testDeadlinePrecedesStableSignatureSuccess(): Promise<void> {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'lifecycle-shutdown-deadline-unit-'));
  try {
    const currentReceipt = path.join(directory, 'current.observer.jsonl');
    append(currentReceipt, {
      kind: 'startup',
      extensionHostPid: 101,
      nativeIdentity: nativeIdentity(101, 'deadline-filetime'),
    });

    let now = 0;
    let waitCount = 0;
    let shutdownPublished = false;
    await assert.rejects(
      shutdownLifecycleHosts({
        directory,
        currentHostReceipt: currentReceipt,
        timeoutMs: 100,
        pollIntervalMs: 5,
        stabilizationMs: 50,
        now: () => now,
        wait: async () => {
          waitCount++;
          now = waitCount === 1 ? 90 : 101;
        },
        onCoverage: ({ pendingHostKeys }) => {
          if (!shutdownPublished && pendingHostKeys.includes('101:deadline-filetime')) {
            shutdownPublished = true;
            append(currentReceipt, {
              kind: 'shutdown',
              extensionHostPid: 101,
              nativeIdentity: nativeIdentity(101, 'deadline-filetime'),
            });
          }
        },
      }),
      /admission did not stabilize/
    );
    assert.strictEqual(waitCount, 2, 'The control must cross the deadline only after stability begins near the deadline');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  await testTargetsEveryExactAdmittedHostAndRetainsBroadcastForLateHosts();
  await testPidReuseCannotSatisfyExactHostShutdown();
  await testDeadlinePrecedesStableSignatureSuccess();
  console.log('[lifecycleShutdown.unit] all tests passed');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
