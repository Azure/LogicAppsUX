/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import { ext, type FuncInstance } from '../../../extensionVariables';
import { releaseReservedPort, reserveFreePort } from '../portReservation';
import * as os from 'os';
import type * as cp from 'child_process';
import { publishDesignTimeProcessSpawn, publishDesignTimeStartupFinish, publishDesignTimeStartupStart } from './designTimeProcessEvents';
import { spawnDesignTimeProcess, stopDesignTimeProcess } from './designTimeProcessLifecycle';

export class DesignTimeStartCancelledError extends Error {
  constructor() {
    super('Design-time startup was stopped.');
  }
}

export type DesignTimeStartOperation = (signal: AbortSignal) => Promise<void>;

interface StartAttempt {
  abortController: AbortController;
  child?: cp.ChildProcess;
  eventToken: object;
  generation: number;
  instance: FuncInstance;
  operation: DesignTimeStartOperation;
  promise: Promise<void>;
  restartContinuation?: RestartContinuation;
  revision: number;
}

interface CleanupAttempt {
  child: cp.ChildProcess;
  promise: Promise<void>;
}

interface RestartContinuation {
  promise: Promise<void>;
  reject: (error: unknown) => void;
  resolve: () => void;
}

interface RestartCompletion {
  fromGeneration: number;
  promise: Promise<void>;
  revision: number;
}

function createRestartContinuation(): RestartContinuation {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((promiseResolve, promiseReject) => {
    resolve = promiseResolve;
    reject = promiseReject;
  });
  promise.catch(() => undefined);
  return { promise, reject, resolve };
}

export class DesignTimeProcessController {
  private attempt: StartAttempt | undefined;
  private readonly childGenerations = new WeakMap<cp.ChildProcess, number>();
  private readonly childRevisions = new WeakMap<cp.ChildProcess, number>();
  private cleanup: CleanupAttempt | undefined;
  private cleanupFailure: unknown;
  private replacingChild: cp.ChildProcess | undefined;
  private restartCompletion: RestartCompletion | undefined;
  private generation = 0;
  private readyGeneration = 0;
  private revision = 0;
  private startOperation: DesignTimeStartOperation | undefined;

  constructor(readonly projectPath: string) {}

  get instance(): FuncInstance {
    let instance = ext.designTimeInstances.get(this.projectPath);
    if (!instance) {
      instance = {};
      ext.designTimeInstances.set(this.projectPath, instance);
    }
    return instance;
  }

  get process(): cp.ChildProcess | undefined {
    return ext.designTimeInstances.get(this.projectPath)?.process;
  }

  get currentRevision(): number {
    return this.revision;
  }

  get currentGeneration(): number {
    return this.generation;
  }

  async start(operation: DesignTimeStartOperation): Promise<void> {
    const revision = this.revision;
    const previousAttempt = this.attempt;
    if (previousAttempt && previousAttempt.revision !== revision) {
      await previousAttempt.promise.catch(() => undefined);
    }
    if (this.cleanup || (this.cleanupFailure && this.process)) {
      await this.retryFailedCleanup();
    }
    if (this.revision !== revision) {
      throw new DesignTimeStartCancelledError();
    }
    if (this.attempt?.revision === revision) {
      return this.attempt.promise;
    }
    const generation = ++this.generation;
    const instance = this.instance;
    const abortController = new AbortController();
    const attempt = { abortController, eventToken: Object.freeze({}), generation, instance, operation, revision } as StartAttempt;
    this.attempt = attempt;
    const promise = this.runStartAttempt(attempt, operation);
    attempt.promise = promise;
    instance.startupPromise = promise;
    instance.isStarting = true;
    return promise;
  }

  async ensurePort(signal: AbortSignal): Promise<number> {
    const instance = this.instance;
    if (instance.port) {
      return instance.port;
    }

    const port = await reserveFreePort();
    if (signal.aborted || this.attempt?.instance !== instance || ext.designTimeInstances.get(this.projectPath) !== instance) {
      releaseReservedPort(port);
      throw new DesignTimeStartCancelledError();
    }
    instance.port = port;
    return port;
  }

  async prepareProcessReplacement(signal: AbortSignal): Promise<void> {
    this.throwIfStopped(signal);
    const instance = this.instance;
    const child = instance.process;
    if (!child) {
      return;
    }

    this.replacingChild = child;
    try {
      await this.cleanupProcess(child, instance);
      this.throwIfStopped(signal);
    } finally {
      if (this.replacingChild === child) {
        this.replacingChild = undefined;
      }
    }
  }

  spawn(command: string, args: string[], workingDirectory: string | undefined, environment?: Record<string, string>): cp.ChildProcess {
    const attempt = this.attempt;
    if (!attempt || attempt.revision !== this.revision || attempt.abortController.signal.aborted) {
      throw new DesignTimeStartCancelledError();
    }
    if (attempt.child) {
      throw new Error(`The design-time process for "${this.projectPath}" has already been spawned.`);
    }
    if (attempt.instance.process) {
      throw new Error(`The existing design-time process for "${this.projectPath}" must be cleaned up before replacement.`);
    }

    const child = spawnDesignTimeProcess(command, args, workingDirectory, environment);
    attempt.child = child;
    this.childGenerations.set(child, attempt.generation);
    this.childRevisions.set(child, attempt.revision);
    this.startOperation = attempt.operation;
    attempt.instance.process = child;
    publishDesignTimeProcessSpawn(child, this.projectPath, workingDirectory || os.tmpdir());
    return child;
  }

  throwIfStopped(signal: AbortSignal): void {
    if (signal.aborted) {
      throw new DesignTimeStartCancelledError();
    }
  }

  async stop(): Promise<void> {
    this.revision++;
    this.restartCompletion = undefined;
    this.attempt?.abortController.abort();
    await this.stopCurrentProcess();
  }

  async restart(expectedChild: cp.ChildProcess | undefined): Promise<void> {
    const revision = this.revision;
    const operation = this.startOperation;
    const attempt = this.attempt;
    if (
      !operation ||
      this.process !== expectedChild ||
      (expectedChild !== undefined && this.replacingChild === expectedChild) ||
      (expectedChild !== undefined && this.childRevisions.get(expectedChild) !== revision)
    ) {
      return;
    }
    if (attempt?.restartContinuation) {
      return attempt.restartContinuation.promise;
    }

    const restartContinuation = attempt ? createRestartContinuation() : undefined;
    if (attempt && restartContinuation) {
      attempt.restartContinuation = restartContinuation;
    }
    const fromGeneration = expectedChild ? (this.childGenerations.get(expectedChild) ?? this.generation) : this.generation;
    const restartPromise = this.runRestart(revision, operation, attempt, restartContinuation);
    this.restartCompletion = { fromGeneration, promise: restartPromise, revision };
    return restartPromise;
  }

  async waitForReady(revision: number, generation: number): Promise<boolean> {
    while (this.revision === revision) {
      const attempt = this.attempt;
      if (attempt?.revision === revision && attempt.generation > generation) {
        if (!(await this.waitForLifecyclePromise(attempt.promise, revision))) {
          return false;
        }
        continue;
      }

      const restartCompletion = this.restartCompletion;
      if (
        restartCompletion?.revision === revision &&
        restartCompletion.fromGeneration >= generation &&
        this.readyGeneration <= restartCompletion.fromGeneration &&
        !(await this.waitForLifecyclePromise(restartCompletion.promise, revision))
      ) {
        return false;
      }
      if (this.readyGeneration > generation) {
        return true;
      }
      if (!restartCompletion || restartCompletion.fromGeneration < generation) {
        return true;
      }
    }
    return false;
  }

  private async runRestart(
    revision: number,
    operation: DesignTimeStartOperation,
    attempt: StartAttempt | undefined,
    restartContinuation: RestartContinuation | undefined
  ): Promise<void> {
    attempt?.abortController.abort();

    try {
      await this.stopCurrentProcess();
      if (this.revision !== revision) {
        throw new DesignTimeStartCancelledError();
      }
      if (this.attempt === attempt) {
        this.attempt = undefined;
      }
      const replacement = this.start(operation);
      if (restartContinuation) {
        replacement.then(restartContinuation.resolve, restartContinuation.reject);
      }
      await replacement;
    } catch (error) {
      restartContinuation?.reject(error);
      throw error;
    }
  }

  private async runStartAttempt(attempt: StartAttempt, operation: DesignTimeStartOperation): Promise<void> {
    publishDesignTimeStartupStart(attempt.eventToken, {
      projectPath: this.projectPath,
      processPresent: !!attempt.instance.process,
      childFuncPid: attempt.instance.childFuncPid,
      settled: false,
      startupPromisePresent: !!attempt.instance.startupPromise,
    });
    let startupFailure: { error: unknown } | undefined;
    let restartSuperseded = false;
    try {
      await operation(attempt.abortController.signal);
      this.throwIfStopped(attempt.abortController.signal);
      if (!attempt.child && !this.process) {
        this.startOperation = attempt.operation;
      }
      this.readyGeneration = Math.max(this.readyGeneration, attempt.generation);
      attempt.instance.startupError = undefined;
    } catch (error) {
      startupFailure = { error };
      if (error instanceof DesignTimeStartCancelledError && attempt.restartContinuation) {
        await attempt.restartContinuation.promise;
        restartSuperseded = true;
        return;
      }
      if (!(error instanceof DesignTimeStartCancelledError)) {
        attempt.instance.startupError = error instanceof Error ? error.message : String(error);
      }
      if (attempt.child && attempt.instance.process === attempt.child) {
        const cleanupPromise = this.cleanupProcess(attempt.child, attempt.instance);
        if (os.platform() === 'linux') {
          await cleanupPromise.catch(() => undefined);
        } else {
          cleanupPromise.catch(() => undefined);
        }
      }
      throw error;
    } finally {
      if (this.attempt === attempt) {
        attempt.instance.isStarting = false;
        attempt.instance.startupPromise = undefined;
        this.attempt = undefined;
      }
      if (restartSuperseded) {
        publishDesignTimeStartupFinish(attempt.eventToken, 'superseded', {
          projectPath: this.projectPath,
          processPresent: !!attempt.instance.process,
          pid: attempt.instance.process?.pid,
          childFuncPid: attempt.instance.childFuncPid,
          settled: true,
          startupPromisePresent: false,
        });
      } else {
        publishDesignTimeStartupFinish(
          attempt.eventToken,
          startupFailure ? 'failure' : 'success',
          {
            projectPath: this.projectPath,
            processPresent: !!attempt.instance.process,
            pid: attempt.instance.process?.pid,
            childFuncPid: attempt.instance.childFuncPid,
            settled: true,
            startupPromisePresent: !!attempt.instance.startupPromise,
          },
          startupFailure
        );
      }
    }
  }

  private async waitForLifecyclePromise(promise: Promise<void>, revision: number): Promise<boolean> {
    try {
      await promise;
      return this.revision === revision;
    } catch (error) {
      if (error instanceof DesignTimeStartCancelledError && this.revision !== revision) {
        return false;
      }
      throw error;
    }
  }

  private async retryFailedCleanup(): Promise<void> {
    if (this.cleanup) {
      await this.cleanup.promise;
      return;
    }
    const child = this.process;
    if (this.cleanupFailure && child) {
      await this.cleanupProcess(child, this.instance);
    }
  }

  private async stopCurrentProcess(): Promise<void> {
    const instance = ext.designTimeInstances.get(this.projectPath);
    if (!instance) {
      return;
    }

    if (this.cleanup) {
      try {
        await this.cleanup.promise;
      } catch {
        // Retry the retained process below.
      }
    }

    const child = instance.process;
    if (child) {
      await this.cleanupProcess(child, instance);
    }
    this.releaseInstance(instance);
  }

  private cleanupProcess(child: cp.ChildProcess, instance: FuncInstance): Promise<void> {
    if (this.cleanup?.child === child) {
      return this.cleanup.promise;
    }

    const promise = stopDesignTimeProcess(child, instance.childFuncPid)
      .then(() => {
        if (instance.process === child) {
          instance.process = undefined;
          instance.childFuncPid = undefined;
        }
        this.cleanupFailure = undefined;
      })
      .catch((error) => {
        this.cleanupFailure = error;
        throw error;
      })
      .finally(() => {
        if (this.cleanup?.promise === promise) {
          this.cleanup = undefined;
        }
      });
    this.cleanup = { child, promise };
    return promise;
  }

  private releaseInstance(instance: FuncInstance): void {
    if (instance.process || ext.designTimeInstances.get(this.projectPath) !== instance) {
      return;
    }
    ext.designTimeInstances.delete(this.projectPath);
    releaseReservedPort(instance.port);
    instance.port = undefined;
  }
}

// Keep the registry private so all lifecycle mutation flows through this
// module's controller API instead of becoming shared mutable extension state.
const designTimeControllers = new Map<string, DesignTimeProcessController>();

export function getDesignTimeProcessController(projectPath: string): DesignTimeProcessController {
  let controller = designTimeControllers.get(projectPath);
  if (!controller) {
    controller = new DesignTimeProcessController(projectPath);
    designTimeControllers.set(projectPath, controller);
  }
  return controller;
}

function getDesignTimeControllerProjectPaths(): string[] {
  return [...new Set([...designTimeControllers.keys(), ...ext.designTimeInstances.keys()])];
}

export async function stopAllDesignTimeProcesses(): Promise<void> {
  await Promise.allSettled(getDesignTimeControllerProjectPaths().map((projectPath) => getDesignTimeProcessController(projectPath).stop()));
}

export function resetDesignTimeProcessControllers(): void {
  designTimeControllers.clear();
}
