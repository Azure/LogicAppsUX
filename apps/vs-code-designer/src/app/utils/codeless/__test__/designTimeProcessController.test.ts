import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as cp from 'child_process';
import { EventEmitter } from 'events';
import * as os from 'os';
import { ext } from '../../../../extensionVariables';
import { releaseReservedPort, reserveFreePort } from '../../portReservation';
import {
  DesignTimeStartCancelledError,
  getDesignTimeProcessController,
  resetDesignTimeProcessControllers,
  stopAllDesignTimeProcesses,
} from '../designTimeProcessController';
import { subscribeDesignTimeProcessEvents, type DesignTimeProcessEvent } from '../designTimeProcessEvents';

vi.mock('../../portReservation', () => ({
  releaseReservedPort: vi.fn(),
  reserveFreePort: vi.fn(),
}));

describe('DesignTimeProcessController', () => {
  const projectPath = '/workspace/app';
  const workingDirectory = `${projectPath}/workflow-designtime`;

  const createChild = (pid = 20457): cp.ChildProcess =>
    Object.assign(new EventEmitter(), {
      pid,
      exitCode: null,
      signalCode: null,
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
    }) as cp.ChildProcess;

  beforeEach(() => {
    vi.clearAllMocks();
    resetDesignTimeProcessControllers();
    ext.designTimeInstances.clear();
    vi.mocked(os.platform).mockReturnValue('linux');
    vi.mocked(reserveFreePort).mockResolvedValue(7071);
  });

  it('joins concurrent starts for the same project', async () => {
    const controller = getDesignTimeProcessController(projectPath);
    let finish!: () => void;
    const operation = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        })
    );

    const first = controller.start(operation);
    const second = controller.start(operation);

    expect(operation).toHaveBeenCalledTimes(1);
    finish();
    await Promise.all([first, second]);
  });

  it('publishes immutable lifecycle snapshots after owning the exact spawned child', async () => {
    const controller = getDesignTimeProcessController(projectPath);
    const child = createChild();
    const events: DesignTimeProcessEvent[] = [];
    const listener = (event: DesignTimeProcessEvent) => {
      events.push(event);
    };
    const subscription = subscribeDesignTimeProcessEvents(listener);
    vi.mocked(cp.spawn).mockReturnValue(child);
    try {
      await controller.start(async () => {
        controller.spawn('func', ['host', 'start'], workingDirectory);
      });
    } finally {
      subscription.dispose();
    }

    expect(events.map((event) => event.kind)).toEqual(['startup-start', 'spawn', 'startup-finish']);
    const spawn = events[1];
    expect(spawn.kind).toBe('spawn');
    if (spawn.kind === 'spawn') {
      expect(spawn.child).toBe(child);
      expect(controller.process).toBe(child);
      expect(Object.isFrozen(spawn)).toBe(true);
    }
    for (const event of [events[0], events[2]]) {
      expect(event.kind).toMatch(/^startup-/);
      if (event.kind !== 'spawn') {
        expect(Object.isFrozen(event)).toBe(true);
        expect(Object.isFrozen(event.snapshot)).toBe(true);
      }
    }
    const finish = events[2];
    expect(finish.kind).toBe('startup-finish');
    if (finish.kind === 'startup-finish') {
      expect(finish.outcome).toBe('success');
      expect(finish.snapshot).toMatchObject({
        pid: child.pid,
        processPresent: true,
        settled: true,
        startupPromisePresent: false,
      });
    }
  });

  it('does not let an observer failure change startup behavior', async () => {
    const controller = getDesignTimeProcessController(projectPath);
    const listener = () => {
      throw new Error('observer failure');
    };
    const subscription = subscribeDesignTimeProcessEvents(listener);
    try {
      await expect(controller.start(async () => undefined)).resolves.toBeUndefined();
    } finally {
      subscription.dispose();
    }
  });

  it('cancels a pre-spawn attempt and releases its state immediately', async () => {
    const controller = getDesignTimeProcessController(projectPath);
    controller.instance.port = 7071;
    let continueStart!: () => void;
    const starting = controller.start(
      (signal) =>
        new Promise<void>((resolve, reject) => {
          continueStart = () => {
            try {
              controller.throwIfStopped(signal);
              resolve();
            } catch (error) {
              reject(error);
            }
          };
        })
    );

    await controller.stop();

    expect(ext.designTimeInstances.has(projectPath)).toBe(false);
    expect(releaseReservedPort).toHaveBeenCalledWith(7071);
    continueStart();
    await expect(starting).rejects.toBeInstanceOf(DesignTimeStartCancelledError);
  });

  it('waits for a canceled pre-spawn attempt before starting a replacement', async () => {
    const controller = getDesignTimeProcessController(projectPath);
    let continueFirst!: () => void;
    const first = controller.start(
      (signal) =>
        new Promise<void>((resolve, reject) => {
          continueFirst = () => {
            try {
              controller.throwIfStopped(signal);
              resolve();
            } catch (error) {
              reject(error);
            }
          };
        })
    );
    const firstRejection = expect(first).rejects.toBeInstanceOf(DesignTimeStartCancelledError);
    await controller.stop();
    const replacement = vi.fn(async () => undefined);
    const second = controller.start(replacement);
    await Promise.resolve();

    expect(replacement).not.toHaveBeenCalled();
    continueFirst();
    await firstRejection;
    await second;
    expect(replacement).toHaveBeenCalledTimes(1);
  });

  it('retains the process and port when cleanup fails, then retries before a new start', async () => {
    const controller = getDesignTimeProcessController(projectPath);
    const child = createChild();
    controller.instance.port = 7071;
    vi.mocked(cp.spawn).mockReturnValue(child);
    await controller.start(async () => {
      controller.spawn('func', ['host', 'start'], workingDirectory);
    });
    const failure = Object.assign(new Error('cleanup failed'), { code: 'EPERM' });
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => {
      throw failure;
    });

    await expect(controller.stop()).rejects.toBe(failure);
    expect(ext.designTimeInstances.get(projectPath)).toMatchObject({ port: 7071, process: child });
    expect(releaseReservedPort).not.toHaveBeenCalled();

    kill.mockImplementation(() => {
      child.emit('exit', null, 'SIGKILL');
      return true;
    });
    const operation = vi.fn(async () => undefined);
    await controller.start(operation);

    expect(operation).toHaveBeenCalledTimes(1);
    expect(ext.designTimeInstances.get(projectPath)?.process).toBeUndefined();
  });

  it('cleans an existing tracked process before spawning a replacement', async () => {
    const controller = getDesignTimeProcessController(projectPath);
    const oldChild = createChild(20457);
    const newChild = createChild(20458);
    vi.mocked(cp.spawn).mockReturnValueOnce(oldChild).mockReturnValueOnce(newChild);
    await controller.start(async () => {
      controller.spawn('func', ['host', 'start'], workingDirectory);
    });
    vi.spyOn(process, 'kill').mockImplementation(() => {
      oldChild.emit('exit', null, 'SIGKILL');
      return true;
    });

    await controller.start(async (signal) => {
      await controller.prepareProcessReplacement(signal);
      controller.spawn('func', ['host', 'start'], workingDirectory);
    });

    expect(process.kill).toHaveBeenCalledWith(-20457, 'SIGKILL');
    expect(controller.process).toBe(newChild);
  });

  it('does not spawn a replacement when existing process cleanup fails', async () => {
    const controller = getDesignTimeProcessController(projectPath);
    const oldChild = createChild();
    vi.mocked(cp.spawn).mockReturnValue(oldChild);
    await controller.start(async () => {
      controller.spawn('func', ['host', 'start'], workingDirectory);
    });
    const failure = Object.assign(new Error('cleanup failed'), { code: 'EPERM' });
    vi.spyOn(process, 'kill').mockImplementation(() => {
      throw failure;
    });

    await expect(
      controller.start(async (signal) => {
        await controller.prepareProcessReplacement(signal);
        controller.spawn('func', ['host', 'start'], workingDirectory);
      })
    ).rejects.toBe(failure);

    expect(cp.spawn).toHaveBeenCalledTimes(1);
    expect(controller.process).toBe(oldChild);
  });

  it('ignores buffered diagnostics from a child being intentionally replaced', async () => {
    const controller = getDesignTimeProcessController(projectPath);
    const oldChild = createChild(20457);
    const newChild = createChild(20458);
    vi.mocked(cp.spawn).mockReturnValueOnce(oldChild).mockReturnValueOnce(newChild);
    const oldOperation = vi.fn(async () => {
      controller.spawn('func', ['host', 'start'], workingDirectory);
    });
    const replacementOperation = vi.fn(async (signal: AbortSignal) => {
      await controller.prepareProcessReplacement(signal);
      controller.spawn('func', ['host', 'start'], workingDirectory);
    });
    await controller.start(oldOperation);
    let finishCleanup!: () => void;
    vi.spyOn(process, 'kill').mockImplementation(() => {
      finishCleanup = () => oldChild.emit('exit', null, 'SIGKILL');
      return true;
    });

    const replacement = controller.start(replacementOperation);
    await vi.waitFor(() => expect(finishCleanup).toBeTypeOf('function'));
    await controller.restart(oldChild);
    finishCleanup();
    await replacement;

    expect(oldOperation).toHaveBeenCalledTimes(1);
    expect(replacementOperation).toHaveBeenCalledTimes(1);
    expect(controller.process).toBe(newChild);
  });

  it('correlates a restarted attempt and reports the superseded attempt as settled', async () => {
    const controller = getDesignTimeProcessController(projectPath);
    const firstChild = createChild(20457);
    const replacementChild = createChild(20458);
    const events: DesignTimeProcessEvent[] = [];
    const subscription = subscribeDesignTimeProcessEvents((event) => {
      events.push(event);
    });
    vi.mocked(cp.spawn).mockReturnValueOnce(firstChild).mockReturnValueOnce(replacementChild);
    vi.spyOn(process, 'kill').mockImplementation(() => {
      firstChild.emit('exit', null, 'SIGKILL');
      return true;
    });
    let finishReplacement!: () => void;
    const operation = vi.fn(async (signal: AbortSignal) => {
      controller.spawn('func', ['host', 'start'], workingDirectory);
      if (operation.mock.calls.length === 1) {
        await new Promise<void>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new DesignTimeStartCancelledError()), { once: true });
        });
      } else {
        await new Promise<void>((resolve) => {
          finishReplacement = resolve;
        });
      }
    });

    try {
      const original = controller.start(operation);
      await vi.waitFor(() => expect(controller.process).toBe(firstChild));
      const restart = controller.restart(firstChild);
      await vi.waitFor(() => expect(finishReplacement).toBeTypeOf('function'));
      finishReplacement();
      await Promise.all([original, restart]);
    } finally {
      subscription.dispose();
    }

    expect(events.map((event) => event.kind)).toEqual([
      'startup-start',
      'spawn',
      'startup-start',
      'spawn',
      'startup-finish',
      'startup-finish',
    ]);
    const finishes = events.filter((event) => event.kind === 'startup-finish');
    expect(finishes.map((event) => event.outcome)).toEqual(['success', 'superseded']);
    expect(finishes[1].snapshot).toMatchObject({
      processPresent: false,
      settled: true,
      startupPromisePresent: false,
    });
  });

  it('does not restart a stale child after an external stop', async () => {
    const controller = getDesignTimeProcessController(projectPath);
    const child = createChild();
    controller.instance.port = 7071;
    vi.mocked(cp.spawn).mockReturnValue(child);
    const operation = vi.fn(async () => {
      if (!controller.process) {
        controller.spawn('func', ['host', 'start'], workingDirectory);
      }
    });
    await controller.start(operation);
    vi.spyOn(process, 'kill').mockImplementation(() => {
      child.emit('exit', null, 'SIGKILL');
      return true;
    });

    await controller.stop();
    await controller.restart(child);

    expect(operation).toHaveBeenCalledTimes(1);
    expect(ext.designTimeInstances.has(projectPath)).toBe(false);
  });

  it('ignores a late restart diagnostic after an external stop begins', async () => {
    const controller = getDesignTimeProcessController(projectPath);
    const child = createChild();
    vi.mocked(cp.spawn).mockReturnValue(child);
    const operation = vi.fn(async () => {
      if (!controller.process) {
        controller.spawn('func', ['host', 'start'], workingDirectory);
      }
    });
    await controller.start(operation);
    vi.spyOn(process, 'kill').mockReturnValue(true);

    const stopping = controller.stop();
    await controller.restart(child);
    child.emit('exit', null, 'SIGKILL');
    await stopping;

    expect(operation).toHaveBeenCalledTimes(1);
    expect(ext.designTimeInstances.has(projectPath)).toBe(false);
  });

  it('cancels a start queued behind cleanup when another stop is requested', async () => {
    const controller = getDesignTimeProcessController(projectPath);
    const child = createChild();
    vi.mocked(cp.spawn).mockReturnValue(child);
    await controller.start(async () => {
      controller.spawn('func', ['host', 'start'], workingDirectory);
    });
    vi.spyOn(process, 'kill').mockReturnValue(true);

    const firstStop = controller.stop();
    const operation = vi.fn(async () => undefined);
    const queuedStart = controller.start(operation);
    const queuedRejection = expect(queuedStart).rejects.toBeInstanceOf(DesignTimeStartCancelledError);
    const secondStop = controller.stop();
    child.emit('exit', null, 'SIGKILL');

    await Promise.all([firstStop, secondStop]);
    await queuedRejection;
    expect(operation).not.toHaveBeenCalled();
  });

  it('returns normally when an explicit stop cancels a replacement awaited by validation', async () => {
    const controller = getDesignTimeProcessController(projectPath);
    const oldChild = createChild(20457);
    const replacementChild = createChild(20458);
    vi.mocked(cp.spawn).mockReturnValueOnce(oldChild).mockReturnValueOnce(replacementChild);
    await controller.start(async () => {
      controller.spawn('func', ['host', 'start'], workingDirectory);
    });
    vi.spyOn(process, 'kill').mockImplementation((pid) => {
      (pid === -20457 ? oldChild : replacementChild).emit('exit', null, 'SIGKILL');
      return true;
    });
    const revision = controller.currentRevision;
    const generation = controller.currentGeneration;
    let replacementStarted!: () => void;
    const replacement = controller.start(
      (signal) =>
        new Promise<void>((resolve, reject) => {
          signal.addEventListener('abort', () => reject(new DesignTimeStartCancelledError()), { once: true });
          controller
            .prepareProcessReplacement(signal)
            .then(() => {
              controller.spawn('func', ['host', 'start'], workingDirectory);
              replacementStarted = () => resolve();
            })
            .catch(reject);
        })
    );
    const replacementRejection = expect(replacement).rejects.toBeInstanceOf(DesignTimeStartCancelledError);
    await vi.waitFor(() => expect(replacementStarted).toBeTypeOf('function'));
    const waiting = controller.waitForReady(revision, generation);

    await controller.stop();

    await replacementRejection;
    await expect(waiting).resolves.toBe(false);
  });

  it('restarts with the operation that launched the current child', async () => {
    const controller = getDesignTimeProcessController(projectPath);
    const firstChild = createChild(20457);
    const secondChild = createChild(20458);
    vi.mocked(cp.spawn).mockReturnValueOnce(firstChild).mockReturnValueOnce(secondChild);
    const firstOperation = vi.fn(async () => {
      if (!controller.process) {
        controller.spawn('func', ['host', 'start'], workingDirectory);
      }
    });
    const secondOperation = vi.fn(async () => undefined);
    await controller.start(firstOperation);
    await controller.start(secondOperation);
    vi.spyOn(process, 'kill').mockImplementation(() => {
      firstChild.emit('exit', null, 'SIGKILL');
      return true;
    });

    await controller.restart(firstChild);

    expect(firstOperation).toHaveBeenCalledTimes(2);
    expect(secondOperation).toHaveBeenCalledTimes(1);
    expect(controller.process).toBe(secondChild);
  });

  it('restarts a replacement with the operation that spawned the replacement child', async () => {
    const controller = getDesignTimeProcessController(projectPath);
    const firstChild = createChild(20457);
    const replacementChild = createChild(20458);
    const restartedChild = createChild(20459);
    vi.mocked(cp.spawn).mockReturnValueOnce(firstChild).mockReturnValueOnce(replacementChild).mockReturnValueOnce(restartedChild);
    const firstOperation = vi.fn(async () => {
      if (!controller.process) {
        controller.spawn('func', ['host', 'start'], workingDirectory);
      }
    });
    const replacementOperation = vi.fn(async (signal: AbortSignal) => {
      await controller.prepareProcessReplacement(signal);
      controller.spawn('func', ['host', 'start'], workingDirectory);
    });
    await controller.start(firstOperation);
    vi.spyOn(process, 'kill').mockImplementation(() => {
      (controller.process === firstChild ? firstChild : replacementChild).emit('exit', null, 'SIGKILL');
      return true;
    });
    await controller.start(replacementOperation);

    await controller.restart(replacementChild);

    expect(firstOperation).toHaveBeenCalledTimes(1);
    expect(replacementOperation).toHaveBeenCalledTimes(2);
    expect(controller.process).toBe(restartedChild);
  });

  it('keeps the original start caller waiting until an automatic replacement is ready', async () => {
    const controller = getDesignTimeProcessController(projectPath);
    const firstChild = createChild(20457);
    const secondChild = createChild(20458);
    vi.mocked(cp.spawn).mockReturnValueOnce(firstChild).mockReturnValueOnce(secondChild);
    let replacementReady!: () => void;
    let attempt = 0;
    const operation = vi.fn(
      (signal: AbortSignal) =>
        new Promise<void>((resolve, reject) => {
          attempt++;
          controller.spawn('func', ['host', 'start'], workingDirectory);
          if (attempt === 1) {
            signal.addEventListener('abort', () => reject(new DesignTimeStartCancelledError()), { once: true });
          } else {
            replacementReady = resolve;
          }
        })
    );
    const originalStart = controller.start(operation);
    let originalResolved = false;
    originalStart.then(() => {
      originalResolved = true;
    });
    vi.spyOn(process, 'kill').mockImplementation(() => {
      firstChild.emit('exit', null, 'SIGKILL');
      return true;
    });

    const restarting = controller.restart(firstChild);
    await vi.waitFor(() => expect(operation).toHaveBeenCalledTimes(2));
    expect(originalResolved).toBe(false);

    replacementReady();
    await Promise.all([originalStart, restarting]);
    expect(originalResolved).toBe(true);
    expect(controller.process).toBe(secondChild);
  });

  it('propagates a failed automatic replacement without an unhandled continuation rejection', async () => {
    const controller = getDesignTimeProcessController(projectPath);
    const child = createChild();
    vi.mocked(cp.spawn).mockReturnValue(child);
    let finishOriginal!: () => void;
    let attempt = 0;
    const operation = vi.fn(async (signal: AbortSignal) => {
      attempt++;
      if (attempt === 1) {
        controller.spawn('func', ['host', 'start'], workingDirectory);
        await new Promise<void>((resolve) => {
          finishOriginal = resolve;
        });
        controller.throwIfStopped(signal);
        return;
      }
      throw new Error('replacement failed');
    });
    const original = controller.start(operation);
    const originalRejection = expect(original).rejects.toThrow('replacement failed');
    vi.spyOn(process, 'kill').mockImplementation(() => {
      child.emit('exit', null, 'SIGKILL');
      return true;
    });

    const restartRejection = expect(controller.restart(child)).rejects.toThrow('replacement failed');
    await restartRejection;
    finishOriginal();
    await originalRejection;
  });

  it('ignores a failed restart completion after a newer start succeeds', async () => {
    const controller = getDesignTimeProcessController(projectPath);
    const child = createChild();
    vi.mocked(cp.spawn).mockReturnValue(child);
    let attempt = 0;
    const operation = vi.fn(async () => {
      attempt++;
      if (attempt === 1) {
        controller.spawn('func', ['host', 'start'], workingDirectory);
        return;
      }
      throw new Error('replacement failed');
    });
    await controller.start(operation);
    vi.spyOn(process, 'kill').mockImplementation(() => {
      child.emit('exit', null, 'SIGKILL');
      return true;
    });
    await expect(controller.restart(child)).rejects.toThrow('replacement failed');

    const recovery = vi.fn(async () => undefined);
    await controller.start(recovery);
    const revision = controller.currentRevision;
    const generation = controller.currentGeneration;

    await expect(controller.waitForReady(revision, generation)).resolves.toBe(true);
    expect(recovery).toHaveBeenCalledTimes(1);
  });

  it('propagates a failed replacement to validation after its attempt has cleared', async () => {
    const controller = getDesignTimeProcessController(projectPath);
    const child = createChild();
    vi.mocked(cp.spawn).mockReturnValue(child);
    let attempt = 0;
    const operation = vi.fn(async () => {
      attempt++;
      if (attempt === 1) {
        controller.spawn('func', ['host', 'start'], workingDirectory);
        return;
      }
      throw new Error('replacement failed');
    });
    await controller.start(operation);
    const revision = controller.currentRevision;
    const generation = controller.currentGeneration;
    vi.spyOn(process, 'kill').mockImplementation(() => {
      child.emit('exit', null, 'SIGKILL');
      return true;
    });
    await expect(controller.restart(child)).rejects.toThrow('replacement failed');

    await expect(controller.waitForReady(revision, generation)).rejects.toThrow('replacement failed');
  });

  it('stops every registered project through the controller registry', async () => {
    const first = getDesignTimeProcessController('/workspace/first');
    const second = getDesignTimeProcessController('/workspace/second');
    const firstChild = createChild(20457);
    const secondChild = createChild(20458);
    vi.mocked(cp.spawn).mockReturnValueOnce(firstChild).mockReturnValueOnce(secondChild);
    await first.start(async () => {
      first.spawn('func', ['host', 'start'], '/workspace/first/workflow-designtime');
    });
    await second.start(async () => {
      second.spawn('func', ['host', 'start'], '/workspace/second/workflow-designtime');
    });
    vi.spyOn(process, 'kill').mockImplementation((pid) => {
      (pid === -20457 ? firstChild : secondChild).emit('exit', null, 'SIGKILL');
      return true;
    });

    await stopAllDesignTimeProcesses();

    expect(ext.designTimeInstances.size).toBe(0);
    expect(process.kill).toHaveBeenCalledWith(-20457, 'SIGKILL');
    expect(process.kill).toHaveBeenCalledWith(-20458, 'SIGKILL');
  });
});
