import {
  bindDesignTimeSpawnIdentity,
  getDesignTimeDiagnosticProducer,
  observeDesignTimeSpawnIdentity,
  type DiagnosticProducer,
  type DiagnosticSpan,
} from '../../../scripts/e2e-cli-diagnostics';
import type { ChildProcess } from 'node:child_process';
import type { Disposable } from 'vscode';
import * as fs from 'node:fs';

interface DesignTimeProcessSpawnEvent {
  child: Pick<ChildProcess, 'exitCode' | 'pid' | 'signalCode'>;
  kind: 'spawn';
  projectPath: string;
  workingDirectory: string;
}

interface DesignTimeStartupSnapshot {
  childFuncPid?: string;
  pid?: number;
  processPresent: boolean;
  projectPath: string;
  settled: boolean;
  startupPromisePresent: boolean;
}

interface DesignTimeStartupStartEvent {
  kind: 'startup-start';
  snapshot: DesignTimeStartupSnapshot;
  token: object;
}

interface DesignTimeStartupFinishEvent {
  failure?: { error: unknown };
  kind: 'startup-finish';
  outcome: 'failure' | 'success' | 'superseded';
  snapshot: DesignTimeStartupSnapshot;
  token: object;
}

type DesignTimeProcessEvent = DesignTimeProcessSpawnEvent | DesignTimeStartupStartEvent | DesignTimeStartupFinishEvent;
type SubscribeDesignTimeProcessEvents = (listener: (event: DesignTimeProcessEvent) => void) => Disposable;

export interface DesignTimeDiagnosticDependencies {
  bindSpawnIdentity: typeof bindDesignTimeSpawnIdentity;
  hostPid: number;
  observeSpawnIdentity: typeof observeDesignTimeSpawnIdentity;
  physicalPath: (projectPath: string) => string;
  trace?: DiagnosticProducer;
}

const defaultDependencies = (): DesignTimeDiagnosticDependencies => ({
  bindSpawnIdentity: bindDesignTimeSpawnIdentity,
  hostPid: process.pid,
  observeSpawnIdentity: observeDesignTimeSpawnIdentity,
  physicalPath: fs.realpathSync.native,
  trace: getDesignTimeDiagnosticProducer(),
});

const diagnosticState = (snapshot: DesignTimeStartupSnapshot, physicalPath: (projectPath: string) => string, hostPid: number) => ({
  project: physicalPath(snapshot.projectPath),
  settled: snapshot.settled,
  processPresent: snapshot.processPresent,
  pid: snapshot.pid,
  startupPromisePresent: snapshot.startupPromisePresent,
  childFuncPid: snapshot.childFuncPid,
  hostPid,
});

export function installDesignTimeDiagnostics(
  subscribe: SubscribeDesignTimeProcessEvents,
  dependencies: DesignTimeDiagnosticDependencies = defaultDependencies()
): Disposable {
  const { trace } = dependencies;
  if (!trace) {
    return { dispose() {} };
  }

  const startupSpans = new WeakMap<object, DiagnosticSpan>();
  const listener = (event: DesignTimeProcessEvent) => {
    try {
      if (event.kind === 'spawn') {
        dependencies.bindSpawnIdentity(event.child, event.projectPath, event.workingDirectory);
        dependencies.observeSpawnIdentity(event.child, event.projectPath).catch(() => undefined);
        return;
      }

      if (event.kind === 'startup-start') {
        startupSpans.set(
          event.token,
          trace.start('design-time-startup', diagnosticState(event.snapshot, dependencies.physicalPath, dependencies.hostPid))
        );
        return;
      }

      const span = startupSpans.get(event.token);
      startupSpans.delete(event.token);
      if (!span || event.outcome === 'superseded') {
        return;
      }
      const state = diagnosticState(event.snapshot, dependencies.physicalPath, dependencies.hostPid);
      if (event.outcome === 'failure' && event.failure) {
        span.fail(event.failure.error, state);
      } else {
        span.end(state);
      }
    } catch {
      // E2E diagnostics must not affect the extension lifecycle.
    }
  };

  return subscribe(listener);
}
