import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';

type NativeIdentity = {
  startTimeTicks?: unknown;
  identity?: {
    startTimeTicks?: unknown;
  };
};

export type LifecycleBoundaryRecord = NativeIdentity & {
  kind?: unknown;
  extensionHostPid?: unknown;
  nativeIdentity?: {
    processes?: Array<NativeIdentity & { pid?: unknown }>;
  };
  productDeactivationFailed?: unknown;
};

export type LifecycleShutdownResult = {
  targetHostKeys: string[];
  terminalHostKeys: string[];
};

export type LifecycleRecorderApi = {
  shutdown(): Promise<void>;
  getReceipt(): Promise<string | undefined>;
};

type LifecycleShutdownOptions = {
  directory: string;
  currentHostReceipt: string;
  target?: 'all-admitted-hosts' | 'current-host';
  timeoutMs?: number;
  pollIntervalMs?: number;
  stabilizationMs?: number;
  now?: () => number;
  wait?: (ms: number) => Promise<void>;
  onCoverage?: (coverage: {
    targetHostKeys: string[];
    terminalHostKeys: string[];
    pendingHostKeys: string[];
  }) => void;
};

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function identityKey(record: NativeIdentity & { pid?: unknown }): string | undefined {
  if (!Number.isSafeInteger(record.pid) || (record.pid as number) <= 0) {
    return undefined;
  }
  const ticks = record.identity?.startTimeTicks ?? record.startTimeTicks;
  if (typeof ticks !== 'string' || ticks.length === 0) {
    return undefined;
  }
  return `${record.pid}:${ticks}`;
}

function extensionHostIdentity(record: LifecycleBoundaryRecord): string | undefined {
  if (!Number.isSafeInteger(record.extensionHostPid) || (record.extensionHostPid as number) <= 0) {
    return undefined;
  }
  const host = record.nativeIdentity?.processes?.find((process) => process.pid === record.extensionHostPid);
  return host ? identityKey(host) : undefined;
}

function readLifecycleBoundaryFile(file: string): LifecycleBoundaryRecord[] {
  const value = fs.readFileSync(file, 'utf8');
  const lines = value.split('\n');
  if (lines.at(-1) !== '') {
    lines.pop();
  }
  return lines.filter(Boolean).map((line) => JSON.parse(line) as LifecycleBoundaryRecord);
}

export function readLifecycleBoundaryRecords(directory: string): LifecycleBoundaryRecord[] {
  return fs
    .readdirSync(directory)
    .filter((entry) => entry.endsWith('.observer.jsonl'))
    .flatMap((entry) => readLifecycleBoundaryFile(path.join(directory, entry)));
}

export function summarizeLifecycleShutdownCoverage(records: LifecycleBoundaryRecord[]): {
  startedHostKeys: string[];
  terminalHostKeys: string[];
  pendingHostKeys: string[];
} {
  const started = new Set<string>();
  const terminal = new Set<string>();

  for (const record of records) {
    const key = extensionHostIdentity(record);
    if (!key) {
      continue;
    }
    if (record.kind === 'startup') {
      started.add(key);
    } else if (record.kind === 'shutdown' || record.kind === 'error') {
      terminal.add(key);
    }
  }

  const startedHostKeys = [...started].sort();
  const terminalHostKeys = [...terminal].filter((key) => started.has(key)).sort();
  const pendingHostKeys = startedHostKeys.filter((key) => !terminal.has(key));
  return { startedHostKeys, terminalHostKeys, pendingHostKeys };
}

export async function finalizeLifecycleBoundary(directory: string, recorderApi: LifecycleRecorderApi): Promise<LifecycleShutdownResult> {
  const receipt = await recorderApi.getReceipt();
  assert.ok(receipt, 'Current-host lifecycle recorder receipt unavailable');
  const currentShutdown = recorderApi.shutdown();
  const exactHostShutdown = shutdownLifecycleHosts({ directory, currentHostReceipt: receipt, target: 'current-host' });
  const [, result] = await Promise.all([currentShutdown, exactHostShutdown]);
  return result;
}

/**
 * Broadcast shutdown while the owner-local trigger remains present, and wait
 * for terminal proof from every exact PID + creation identity admitted before
 * or during teardown. Keeping the trigger prevents a late-starting owned host
 * from escaping shutdown after the test-running host has completed.
 */
export async function shutdownLifecycleHosts({
  directory,
  currentHostReceipt,
  target = 'all-admitted-hosts',
  timeoutMs = 25_000,
  pollIntervalMs = 100,
  stabilizationMs = 500,
  now = Date.now,
  wait = delay,
  onCoverage,
}: LifecycleShutdownOptions): Promise<LifecycleShutdownResult> {
  assert.ok(path.isAbsolute(directory), 'Lifecycle owner directory must be absolute');
  assert.ok(path.isAbsolute(currentHostReceipt), 'Current lifecycle receipt must be absolute');
  const relativeReceipt = path.relative(directory, currentHostReceipt);
  assert.ok(
    relativeReceipt && !relativeReceipt.startsWith('..') && !path.isAbsolute(relativeReceipt),
    'Current lifecycle receipt escaped the native owner'
  );

  const currentCoverage = summarizeLifecycleShutdownCoverage(readLifecycleBoundaryFile(currentHostReceipt));
  assert.strictEqual(currentCoverage.startedHostKeys.length, 1, 'Current extension-host identity is unavailable or ambiguous');
  const currentHostKey = currentCoverage.startedHostKeys[0];
  const initialCoverage = summarizeLifecycleShutdownCoverage(readLifecycleBoundaryRecords(directory));
  assert.ok(initialCoverage.startedHostKeys.includes(currentHostKey), 'Current extension host was not admitted by the native owner');

  const targetHostKeys = new Set(target === 'current-host' ? [currentHostKey] : initialCoverage.startedHostKeys);
  const trigger = path.join(directory, 'shutdown.trigger');
  fs.writeFileSync(trigger, '', { flag: 'wx' });
  const deadline = now() + timeoutMs;
  let completedSignature = '';
  let completedAt = 0;
  let lastPendingHostKeys = initialCoverage.pendingHostKeys;

  for (;;) {
    const observedAt = now();
    assert.ok(
      observedAt < deadline,
      `Exact extension-host shutdown proof unavailable: ${
        lastPendingHostKeys.length > 0 ? lastPendingHostKeys.sort().join(', ') : 'admission did not stabilize'
      }`
    );
    const records = readLifecycleBoundaryRecords(directory);
    assert.ok(
      !records.some((record) => record.kind === 'error' && record.productDeactivationFailed === true),
      'Actual original product deactivation failed'
    );
    const coverage = summarizeLifecycleShutdownCoverage(records);
    if (target === 'all-admitted-hosts') {
      for (const hostKey of coverage.startedHostKeys) {
        targetHostKeys.add(hostKey);
      }
    }
    const terminalHostKeys = new Set(coverage.terminalHostKeys);
    const pendingHostKeys = [...targetHostKeys].filter((hostKey) => !terminalHostKeys.has(hostKey));
    lastPendingHostKeys = [...pendingHostKeys];
    onCoverage?.({
      targetHostKeys: [...targetHostKeys].sort(),
      terminalHostKeys: [...terminalHostKeys].filter((hostKey) => targetHostKeys.has(hostKey)).sort(),
      pendingHostKeys: [...pendingHostKeys].sort(),
    });
    if (pendingHostKeys.length === 0) {
      const completedTargetHostKeys = [...targetHostKeys].sort();
      const completedTerminalHostKeys = [...terminalHostKeys].filter((hostKey) => targetHostKeys.has(hostKey)).sort();
      const signature = JSON.stringify({
        targetHostKeys: completedTargetHostKeys,
        terminalHostKeys: completedTerminalHostKeys,
      });
      if (signature !== completedSignature) {
        completedSignature = signature;
        completedAt = observedAt;
      } else if (observedAt - completedAt >= stabilizationMs) {
        return {
          targetHostKeys: completedTargetHostKeys,
          terminalHostKeys: completedTerminalHostKeys,
        };
      }
    } else {
      completedSignature = '';
      completedAt = 0;
    }
    await wait(pollIntervalMs);
  }
}
