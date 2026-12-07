import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as cp from 'child_process';
import { EventEmitter } from 'events';
import * as os from 'os';
import { spawnDesignTimeProcess, stopDesignTimeProcess } from '../designTimeProcessLifecycle';

describe('design-time process lifecycle', () => {
  let child: cp.ChildProcess;
  let killSpy: ReturnType<typeof vi.spyOn>;

  const createChild = (pid: number | undefined): cp.ChildProcess =>
    Object.assign(new EventEmitter(), {
      pid,
      exitCode: null,
      signalCode: null,
    }) as cp.ChildProcess;

  const spawnChild = (pid: number | undefined): cp.ChildProcess => {
    child = createChild(pid);
    vi.mocked(cp.spawn).mockReturnValue(child);
    return spawnDesignTimeProcess('func', ['host', 'start'], '/workspace/workflow-designtime');
  };

  const spawnOwnedChild = (): cp.ChildProcess => spawnChild(20457);

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();
    vi.mocked(os.platform).mockReturnValue('linux');
    child = createChild(20457);
    vi.mocked(cp.spawn).mockReturnValue(child);
    killSpy = vi.spyOn(process, 'kill').mockImplementation(() => {
      child.emit('exit', null, 'SIGKILL');
      return true;
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('detaches Linux design-time launchers and preserves the child environment', () => {
    const environment = { FUNCTIONS_EXTENSIONBUNDLE_SOURCE_URI: 'http://127.0.0.1:12345/bundle' };

    expect(spawnDesignTimeProcess('func', ['host', 'start'], '/workspace/workflow-designtime', environment)).toBe(child);
    expect(cp.spawn).toHaveBeenCalledExactlyOnceWith('func', ['host', 'start'], {
      cwd: '/workspace/workflow-designtime',
      shell: true,
      detached: true,
      env: { ...process.env, ...environment },
    });
  });

  it.each(['win32', 'darwin'] as const)('does not detach design-time launchers on %s', (platform) => {
    vi.mocked(os.platform).mockReturnValue(platform);

    spawnDesignTimeProcess('func', ['host', 'start'], '/workspace/workflow-designtime');

    expect(cp.spawn).toHaveBeenCalledExactlyOnceWith('func', ['host', 'start'], {
      cwd: '/workspace/workflow-designtime',
      shell: true,
    });
  });

  it('subscribes before signaling and waits for the owned direct child exit', async () => {
    spawnOwnedChild();
    killSpy.mockImplementation(() => {
      expect(child.listenerCount('exit')).toBe(1);
      child.emit('exit', null, 'SIGKILL');
      return true;
    });

    await stopDesignTimeProcess(child, '30001');

    expect(killSpy).toHaveBeenCalledExactlyOnceWith(-20457, 'SIGKILL');
    expect(child.listenerCount('exit')).toBe(0);
  });

  it('does not trust an unmarked ChildProcess with a copied PID or discovered child PID', async () => {
    spawnOwnedChild();
    const copiedChild = createChild(child.pid);

    await stopDesignTimeProcess(copiedChild, '30001');

    expect(killSpy).not.toHaveBeenCalled();
  });

  it('does not trust a changed PID on the marked child', async () => {
    spawnOwnedChild();
    Object.assign(child, { pid: 30001 });

    await stopDesignTimeProcess(child, undefined);

    expect(killSpy).not.toHaveBeenCalled();
  });

  it.each([undefined, 0, -1, 1, Number.NaN, Number.MAX_SAFE_INTEGER + 1, process.pid])(
    'does not authorize an unsafe or absent spawn PID: %s',
    async (pid) => {
      spawnChild(pid);

      await stopDesignTimeProcess(child, '30001');

      expect(killSpy).not.toHaveBeenCalled();
    }
  );

  it.each([{ exitCode: 0 }, { signalCode: 'SIGTERM' as NodeJS.Signals }])(
    'rejects an exited leader while its process group still exists: %o',
    async (exitState) => {
      spawnOwnedChild();
      Object.assign(child, exitState);
      killSpy.mockReturnValue(true);

      await expect(stopDesignTimeProcess(child, undefined)).rejects.toThrow('Cannot verify a live Linux design-time process-group leader.');
      await expect(stopDesignTimeProcess(child, undefined)).rejects.toThrow('Cannot verify a live Linux design-time process-group leader.');
      expect(killSpy).toHaveBeenNthCalledWith(1, -20457, 0);
      expect(killSpy).toHaveBeenNthCalledWith(2, -20457, 0);
      expect(child.listenerCount('exit')).toBe(0);
    }
  );

  it('treats an exited leader with an absent process group as already clean', async () => {
    spawnOwnedChild();
    Object.assign(child, { exitCode: 0 });
    killSpy.mockImplementation(() => {
      throw Object.assign(new Error('gone'), { code: 'ESRCH' });
    });

    await expect(stopDesignTimeProcess(child, undefined)).resolves.toBeUndefined();
    await expect(stopDesignTimeProcess(child, undefined)).resolves.toBeUndefined();

    expect(killSpy).toHaveBeenCalledExactlyOnceWith(-20457, 0);
  });

  it('treats ESRCH as already absent without waiting for exit', async () => {
    spawnOwnedChild();
    killSpy.mockImplementation(() => {
      throw Object.assign(new Error('gone'), { code: 'ESRCH' });
    });

    await expect(stopDesignTimeProcess(child, undefined)).resolves.toBeUndefined();

    expect(killSpy).toHaveBeenCalledExactlyOnceWith(-20457, 'SIGKILL');
    expect(child.listenerCount('exit')).toBe(0);
  });

  it('propagates process-group signaling failures without falling back to tracked PIDs', async () => {
    spawnOwnedChild();
    const failure = Object.assign(new Error('group kill failed'), { code: 'EPERM' });
    killSpy.mockImplementation(() => {
      throw failure;
    });

    await expect(stopDesignTimeProcess(child, '30001')).rejects.toBe(failure);

    expect(cp.spawn).toHaveBeenCalledTimes(1);
    expect(child.listenerCount('exit')).toBe(0);
  });

  it('retains ownership after a timeout so cleanup can be retried', async () => {
    vi.useFakeTimers();
    spawnOwnedChild();
    killSpy.mockReturnValue(true);

    const stopping = expect(stopDesignTimeProcess(child, undefined)).rejects.toThrow(
      'Timed out waiting for the Linux design-time process to exit after SIGKILL.'
    );
    await vi.advanceTimersByTimeAsync(5000);

    await stopping;
    expect(child.listenerCount('exit')).toBe(0);
    expect(vi.getTimerCount()).toBe(0);

    Object.assign(child, { exitCode: 0 });
    killSpy.mockImplementation(() => {
      throw Object.assign(new Error('gone'), { code: 'ESRCH' });
    });
    await stopDesignTimeProcess(child, undefined);
    expect(killSpy).toHaveBeenCalledTimes(2);
  });

  it('consumes ownership so the same child cannot replay a process-group kill', async () => {
    spawnOwnedChild();

    await stopDesignTimeProcess(child, undefined);
    await stopDesignTimeProcess(child, undefined);

    expect(killSpy).toHaveBeenCalledExactlyOnceWith(-20457, 'SIGKILL');
  });

  it('preserves tracked child and wrapper cleanup on macOS', async () => {
    vi.mocked(os.platform).mockReturnValue('darwin');
    const trackedChild = createChild(111);

    await stopDesignTimeProcess(trackedChild, '222');

    expect(cp.spawn).toHaveBeenCalledWith('kill', ['-9', '222']);
    expect(cp.spawn).toHaveBeenCalledWith('kill', ['-9', '111']);
    expect(killSpy).not.toHaveBeenCalled();
  });

  it('waits for all Windows taskkill callbacks during normal stop', async () => {
    vi.mocked(os.platform).mockReturnValue('win32');
    const taskkillCallbacks: Array<() => void> = [];
    vi.mocked(cp.exec).mockImplementation(((command: string, callback?: cp.ExecException | any) => {
      taskkillCallbacks.push(() => callback?.(null, '', ''));
      return createChild(20457);
    }) as any);
    const trackedChild = createChild(111);

    let resolved = false;
    const stopping = stopDesignTimeProcess(trackedChild, '222').then(() => {
      resolved = true;
    });
    await Promise.resolve();

    expect(cp.exec).toHaveBeenCalledWith('taskkill /pid 222 /t /f', expect.any(Function));
    expect(cp.exec).toHaveBeenCalledWith('taskkill /pid 111 /t /f', expect.any(Function));
    expect(resolved).toBe(false);
    taskkillCallbacks[0]();
    await Promise.resolve();
    expect(resolved).toBe(false);
    taskkillCallbacks[1]();
    await stopping;
    expect(resolved).toBe(true);
  });

  it('skips an undefined Windows PID during normal stop', async () => {
    vi.mocked(os.platform).mockReturnValue('win32');

    await stopDesignTimeProcess(createChild(undefined), undefined);

    expect(cp.exec).not.toHaveBeenCalled();
  });
});
