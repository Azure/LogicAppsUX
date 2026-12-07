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
