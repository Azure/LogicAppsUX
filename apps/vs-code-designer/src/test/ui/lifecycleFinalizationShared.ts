import * as fs from 'fs';

type CodefulTask = {
  label?: unknown;
  command?: unknown;
  args?: unknown[];
};

type TasksJson = {
  tasks?: CodefulTask[];
  [key: string]: unknown;
};

type NativeIdentity = {
  startTimeTicks?: unknown;
  identity?: {
    platform?: unknown;
    kind?: unknown;
    startTimeTicks?: unknown;
  };
};

export type LifecycleBoundaryRecord = NativeIdentity & {
  kind?: unknown;
  extensionHostPid?: unknown;
  nativeIdentity?: {
    processes?: Array<NativeIdentity & { pid?: unknown }>;
  };
};

export type LifecycleShutdownCoverage = {
  startedHostKeys: string[];
  terminalHostKeys: string[];
  pendingHostKeys: string[];
};

export type LifecyclePhaseRollupResult = {
  functionalExitCode: number | null;
  acceptanceVerified: boolean;
  compilerIsolationVerified?: boolean;
  startupVerificationError?: unknown;
  workerError?: unknown;
};

export function isLifecyclePhaseRollupAccepted(result: LifecyclePhaseRollupResult): boolean {
  return (
    result.functionalExitCode === 0 &&
    result.acceptanceVerified === true &&
    result.compilerIsolationVerified === true &&
    result.startupVerificationError === '' &&
    result.workerError === ''
  );
}

const dotnetTaskCommand = '${config:azureLogicAppsStandard.dotnetBinaryPath}';
const sharedCompilationArgument = '-p:UseSharedCompilation=false';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Phase 4.10 proves the generated task ordering, not compiler-server reuse.
 * Disable shared compilation only on the generated build/publish task paths
 * exercised by that lifecycle so VBCSCompiler cannot outlive the owned host.
 */
export function disableSharedCompilationForCodefulTasks(value: unknown): {
  tasksJson: TasksJson;
  patchedLabels: string[];
} {
  if (!isRecord(value) || !Array.isArray(value.tasks)) {
    throw new Error('Codeful tasks.json must contain a tasks array');
  }

  const tasksJson = structuredClone(value) as TasksJson;
  const tasks = tasksJson.tasks as CodefulTask[];
  const patchedLabels: string[] = [];
  const seenCommands = new Set<string>();

  for (const task of tasks) {
    if (!isRecord(task) || task.command !== dotnetTaskCommand || !Array.isArray(task.args)) {
      continue;
    }
    const command = task.args[0];
    if (command !== 'build' && command !== 'publish') {
      continue;
    }
    seenCommands.add(command);
    const label = typeof task.label === 'string' ? task.label : command;
    const flagCount = task.args.filter((argument) => argument === sharedCompilationArgument).length;
    if (flagCount > 1) {
      throw new Error(`${label} has duplicate shared-compilation opt-out flags`);
    }
    if (flagCount === 0) {
      task.args.push(sharedCompilationArgument);
    }
    patchedLabels.push(label);
  }

  const missingCommands = ['build', 'publish'].filter((command) => !seenCommands.has(command));
  if (missingCommands.length > 0) {
    throw new Error(`Codeful tasks.json is missing dotnet task(s): ${missingCommands.join(', ')}`);
  }

  assertCodefulTasksSharedCompilation(tasksJson);
  return { tasksJson, patchedLabels };
}

export function assertCodefulTasksSharedCompilation(value: unknown): string[] {
  if (!isRecord(value) || !Array.isArray(value.tasks)) {
    throw new Error('Codeful tasks.json must contain a tasks array');
  }
  const seen = new Set<string>();
  const labels: string[] = [];
  for (const task of value.tasks as CodefulTask[]) {
    if (!isRecord(task) || task.command !== dotnetTaskCommand || !Array.isArray(task.args)) {
      continue;
    }
    const command = task.args[0];
    if (command !== 'build' && command !== 'publish') {
      continue;
    }
    const label = typeof task.label === 'string' ? task.label : command;
    const count = task.args.filter((argument) => argument === sharedCompilationArgument).length;
    if (count === 0) {
      throw new Error(`${label} is missing shared-compilation opt-out`);
    }
    if (count !== 1) {
      throw new Error(`${label} has duplicate shared-compilation opt-out flags`);
    }
    seen.add(command);
    labels.push(label);
  }
  const missing = ['build', 'publish'].filter((command) => !seen.has(command));
  if (missing.length > 0) {
    throw new Error(`Codeful tasks.json is missing dotnet task(s): ${missing.join(', ')}`);
  }
  return labels;
}

export function patchCodefulTasksFileForSharedCompilation(tasksFile: string): string[] {
  const patched = disableSharedCompilationForCodefulTasks(JSON.parse(fs.readFileSync(tasksFile, 'utf8')));
  fs.writeFileSync(tasksFile, `${JSON.stringify(patched.tasksJson, null, 2)}\n`, 'utf8');
  assertCodefulTasksSharedCompilation(JSON.parse(fs.readFileSync(tasksFile, 'utf8')));
  return patched.patchedLabels;
}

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

/**
 * A shared shutdown trigger is a broadcast. Every extension host admitted by
 * the retained native owner must publish its own shutdown/error terminal
 * record; one host winning a trigger-file unlink race is never sufficient.
 */
export function summarizeLifecycleShutdownCoverage(records: LifecycleBoundaryRecord[]): LifecycleShutdownCoverage {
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

export const lifecycleFinalizationConstants = {
  dotnetTaskCommand,
  sharedCompilationArgument,
} as const;

export const lifecycleCompilerIsolationEnvironment = Object.freeze({
  UseSharedCompilation: 'false',
  DOTNET_CLI_USE_MSBUILD_SERVER: '0',
  MSBUILDDISABLENODEREUSE: '1',
});
