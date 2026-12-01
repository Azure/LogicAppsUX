import { Platform } from '@microsoft/vscode-extension-logic-apps';
import * as cp from 'child_process';
import * as os from 'os';
import {
  emitDesignTimeDiagnostic,
  finishDesignTimeDiagnostic,
  observeSpawnIdentity,
  startDesignTimeDiagnostic,
} from './designTimeDiagnostics';

type DesignTimeState = () => Record<string, unknown>;

// Only the exact detached child can authorize a Linux process-group kill.
const ownedLinuxProcessGroups = new WeakMap<cp.ChildProcess, number>();
const linuxProcessExitWaitMs = 5000;

export function spawnDesignTimeProcess(
  command: string,
  args: string[],
  workingDirectory: string | undefined,
  environment: Record<string, string> | undefined,
  projectPath: string,
  state: DesignTimeState
): cp.ChildProcess {
  const options: cp.SpawnOptions = {
    cwd: workingDirectory || os.tmpdir(),
    shell: true,
    ...(environment ? { env: { ...process.env, ...environment } } : {}),
  };
  if (os.platform() === 'linux') {
    // Give the launcher and its descendants a group separate from VS Code.
    options.detached = true;
  }

  const receipt = startDesignTimeDiagnostic('design-time-spawn', () => ({
    ...state(),
    workingDirectory: options.cwd,
    command,
    argvCount: args.length,
    shell: true,
  }));
  let designChildProcess: cp.ChildProcess;
  try {
    designChildProcess = cp.spawn(command, args, options);
    observeSpawnIdentity(designChildProcess, projectPath, workingDirectory || os.tmpdir());
    const pid = designChildProcess.pid;
    if (options.detached && pid !== undefined && Number.isSafeInteger(pid) && pid > 1 && pid !== process.pid) {
      ownedLinuxProcessGroups.set(designChildProcess, pid);
    }
    finishDesignTimeDiagnostic(receipt, () => ({ ...state(), pid: designChildProcess.pid }));
    return designChildProcess;
  } catch (error) {
    finishDesignTimeDiagnostic(receipt, () => ({}), { error });
    throw error;
  }
}

export function stopDesignTimeProcessAfterStartupFailure(
  child: cp.ChildProcess,
  childFuncPid: string | undefined,
  state: DesignTimeState
): Promise<void> | undefined {
  if (os.platform() === Platform.windows) {
    if (childFuncPid) {
      execUnawaitedTaskkill(childFuncPid, state);
    }
    execUnawaitedTaskkill(child.pid, state);
    return;
  }
  if (os.platform() === 'linux') {
    return killOwnedLinuxProcessGroup(child, state);
  }

  killTrackedUnixProcesses(child, childFuncPid, state);
}

export async function stopDesignTimeProcess(
  child: cp.ChildProcess,
  childFuncPid: string | undefined,
  state: DesignTimeState
): Promise<void> {
  if (os.platform() === Platform.windows) {
    const killPromises: Promise<void>[] = [];
    if (childFuncPid) {
      killPromises.push(execTaskkill(childFuncPid, state));
    }
    killPromises.push(execTaskkill(child.pid, state));
    await Promise.allSettled(killPromises);
    return;
  }
  if (os.platform() === 'linux') {
    await killOwnedLinuxProcessGroup(child, state);
    return;
  }

  killTrackedUnixProcesses(child, childFuncPid, state);
}

function killTrackedUnixProcesses(child: cp.ChildProcess, childFuncPid: string | undefined, state: DesignTimeState): void {
  const trackedProcessIds = new Set<string>();
  if (childFuncPid) {
    trackedProcessIds.add(childFuncPid);
  }
  if (child.pid) {
    trackedProcessIds.add(child.pid.toString());
  }

  for (const trackedProcessId of trackedProcessIds) {
    const receipt = startDesignTimeDiagnostic('design-time-kill', () => ({
      ...state(),
      targetPid: Number(trackedProcessId),
    }));
    try {
      const kill = cp.spawn('kill', ['-9', trackedProcessId]);
      finishDesignTimeDiagnostic(receipt, () => ({ targetPid: Number(trackedProcessId), pid: kill.pid, settled: false }));
    } catch (error) {
      finishDesignTimeDiagnostic(receipt, () => ({ targetPid: Number(trackedProcessId) }), { error });
      throw error;
    }
  }
}

async function killOwnedLinuxProcessGroup(child: cp.ChildProcess, state: DesignTimeState): Promise<void> {
  const groupId = ownedLinuxProcessGroups.get(child);
  if (groupId === undefined || child.pid !== groupId) {
    return;
  }

  const receipt = startDesignTimeDiagnostic('design-time-kill', () => ({
    ...state(),
    targetPid: -groupId,
  }));
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onExit: (() => void) | undefined;
  try {
    // An exited leader's PID may have been reused, so its remembered group is
    // no longer sufficient authority to signal.
    if (child.exitCode !== null || child.signalCode !== null) {
      ownedLinuxProcessGroups.delete(child);
      throw new Error('Cannot verify a live Linux design-time process-group leader.');
    }
    // Subscribe before signaling because exit can arrive immediately.
    const exited = new Promise<void>((resolve) => {
      onExit = resolve;
      child.once('exit', onExit);
    });
    try {
      process.kill(-groupId, 'SIGKILL');
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'ESRCH') {
        throw error;
      }
      ownedLinuxProcessGroups.delete(child);
      finishDesignTimeDiagnostic(receipt, () => ({ targetPid: -groupId, settled: true }));
      return;
    }
    ownedLinuxProcessGroups.delete(child);
    await Promise.race([
      exited,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error('Timed out waiting for the Linux design-time process to exit after SIGKILL.')),
          linuxProcessExitWaitMs
        );
      }),
    ]);
    finishDesignTimeDiagnostic(receipt, () => ({ targetPid: -groupId, settled: true }));
  } catch (error) {
    finishDesignTimeDiagnostic(receipt, () => ({ targetPid: -groupId, settled: false }), { error });
    throw error;
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    if (onExit) {
      child.removeListener('exit', onExit);
    }
  }
}

function execTaskkill(pid: number | string | undefined, state: DesignTimeState): Promise<void> {
  const receipt = startDesignTimeDiagnostic('design-time-taskkill', () => ({
    ...state(),
    targetPid: pid === undefined ? undefined : Number(pid),
    skipped: pid === undefined,
  }));
  if (pid === undefined) {
    finishDesignTimeDiagnostic(receipt, () => ({ skipped: true }));
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    try {
      const kill = cp.exec(`taskkill /pid ${pid} /t /f`, (error) => {
        finishDesignTimeDiagnostic(receipt, () => ({ targetPid: Number(pid), settled: true }), error ? { error } : undefined);
        resolve();
      });
      emitDesignTimeDiagnostic('design-time-taskkill', () => ({ targetPid: Number(pid), pid: kill.pid, settled: false }));
    } catch (error) {
      finishDesignTimeDiagnostic(receipt, () => ({ targetPid: Number(pid) }), { error });
      throw error;
    }
  });
}

// Startup-failure cleanup remains fire-and-forget on Windows.
function execUnawaitedTaskkill(pid: number | string | undefined, state: DesignTimeState): void {
  const receipt = startDesignTimeDiagnostic('design-time-taskkill', () => ({
    ...state(),
    targetPid: pid === undefined ? undefined : Number(pid),
    settled: false,
  }));
  try {
    const kill = cp.exec(`taskkill /pid ${pid} /t /f`);
    finishDesignTimeDiagnostic(receipt, () => ({
      targetPid: pid === undefined ? undefined : Number(pid),
      pid: kill.pid,
      settled: false,
    }));
  } catch (error) {
    finishDesignTimeDiagnostic(receipt, () => ({ targetPid: pid === undefined ? undefined : Number(pid) }), { error });
    throw error;
  }
}
