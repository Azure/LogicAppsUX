/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import { Platform } from '@microsoft/vscode-extension-logic-apps';
import * as cp from 'child_process';
import * as os from 'os';

// Only the exact detached child can authorize a Linux process-group kill.
const ownedLinuxProcessGroups = new WeakMap<cp.ChildProcess, number>();
const linuxProcessExitWaitMs = 5000;

export function spawnDesignTimeProcess(
  command: string,
  args: string[],
  workingDirectory: string | undefined,
  environment?: Record<string, string>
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

  const child = cp.spawn(command, args, options);
  const pid = child.pid;
  if (options.detached && pid !== undefined && Number.isSafeInteger(pid) && pid > 1 && pid !== process.pid) {
    ownedLinuxProcessGroups.set(child, pid);
  }

  return child;
}

export function stopDesignTimeProcessAfterStartupFailure(
  child: cp.ChildProcess,
  childFuncPid: string | undefined
): Promise<void> | undefined {
  if (os.platform() === Platform.windows) {
    if (childFuncPid) {
      execUnawaitedTaskkill(childFuncPid);
    }
    execUnawaitedTaskkill(child.pid);
    return;
  }
  if (os.platform() === 'linux') {
    return killOwnedLinuxProcessGroup(child);
  }

  killTrackedUnixProcesses(child, childFuncPid);
}

export async function stopDesignTimeProcess(child: cp.ChildProcess, childFuncPid: string | undefined): Promise<void> {
  if (os.platform() === Platform.windows) {
    const killPromises: Promise<void>[] = [];
    if (childFuncPid) {
      killPromises.push(execTaskkill(childFuncPid));
    }
    killPromises.push(execTaskkill(child.pid));
    await Promise.allSettled(killPromises);
    return;
  }
  if (os.platform() === 'linux') {
    await killOwnedLinuxProcessGroup(child);
    return;
  }

  killTrackedUnixProcesses(child, childFuncPid);
}

function killTrackedUnixProcesses(child: cp.ChildProcess, childFuncPid: string | undefined): void {
  const trackedProcessIds = new Set<string>();
  if (childFuncPid) {
    trackedProcessIds.add(childFuncPid);
  }
  if (child.pid) {
    trackedProcessIds.add(child.pid.toString());
  }

  for (const trackedProcessId of trackedProcessIds) {
    cp.spawn('kill', ['-9', trackedProcessId]);
  }
}

async function killOwnedLinuxProcessGroup(child: cp.ChildProcess): Promise<void> {
  const groupId = ownedLinuxProcessGroups.get(child);
  if (groupId === undefined || child.pid !== groupId) {
    return;
  }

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
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    if (onExit) {
      child.removeListener('exit', onExit);
    }
  }
}

function execTaskkill(pid: number | string | undefined): Promise<void> {
  if (pid === undefined) {
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    cp.exec(`taskkill /pid ${pid} /t /f`, () => {
      resolve();
    });
  });
}

// Startup-failure cleanup remains fire-and-forget on Windows.
function execUnawaitedTaskkill(pid: number | string | undefined): void {
  cp.exec(`taskkill /pid ${pid} /t /f`);
}
