type CodefulTask = {
  label?: unknown;
  command?: unknown;
  args?: unknown;
};

type TasksJson = {
  tasks?: unknown;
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
  const requiredCommands = new Set(['build', 'publish']);

  for (const task of tasks) {
    if (!isRecord(task) || task.command !== dotnetTaskCommand || !Array.isArray(task.args)) {
      continue;
    }
    const command = task.args[0];
    if (typeof command !== 'string' || !requiredCommands.has(command)) {
      continue;
    }
    const label = typeof task.label === 'string' ? task.label : command;
    if (!task.args.includes(sharedCompilationArgument)) {
      task.args.push(sharedCompilationArgument);
    }
    patchedLabels.push(label);
    requiredCommands.delete(command);
  }

  if (requiredCommands.size > 0) {
    throw new Error(`Codeful tasks.json is missing dotnet task(s): ${[...requiredCommands].join(', ')}`);
  }

  return { tasksJson, patchedLabels };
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
