import type { ChildProcess } from 'node:child_process';

export interface DesignTimeProcessSpawnEvent {
  child: ChildProcess;
  kind: 'spawn';
  projectPath: string;
  workingDirectory: string;
}

export interface DesignTimeStartupStartEvent {
  kind: 'startup-start';
  snapshot: DesignTimeStartupSnapshot;
  token: object;
}

export interface DesignTimeStartupFinishEvent {
  failure?: { error: unknown };
  kind: 'startup-finish';
  outcome: 'failure' | 'success' | 'superseded';
  snapshot: DesignTimeStartupSnapshot;
  token: object;
}

export interface DesignTimeStartupSnapshot {
  childFuncPid?: string;
  pid?: number;
  processPresent: boolean;
  projectPath: string;
  settled: boolean;
  startupPromisePresent: boolean;
}

export type DesignTimeProcessEvent = DesignTimeProcessSpawnEvent | DesignTimeStartupStartEvent | DesignTimeStartupFinishEvent;

export type DesignTimeProcessEventListener = (event: DesignTimeProcessEvent) => void;

const listeners = new Set<DesignTimeProcessEventListener>();

export function subscribeDesignTimeProcessEvents(listener: DesignTimeProcessEventListener): { dispose(): void } {
  listeners.add(listener);
  return {
    dispose() {
      listeners.delete(listener);
    },
  };
}

function publishDesignTimeProcessEvent(event: DesignTimeProcessEvent): void {
  for (const listener of listeners) {
    try {
      listener(event);
    } catch {
      // Observability must not affect process ownership or startup.
    }
  }
}

export function publishDesignTimeProcessSpawn(child: ChildProcess, projectPath: string, workingDirectory: string): void {
  publishDesignTimeProcessEvent(Object.freeze({ child, kind: 'spawn', projectPath, workingDirectory }));
}

export function publishDesignTimeStartupStart(token: object, snapshot: DesignTimeStartupSnapshot): void {
  publishDesignTimeProcessEvent(Object.freeze({ kind: 'startup-start', snapshot: Object.freeze(snapshot), token }));
}

export function publishDesignTimeStartupFinish(
  token: object,
  outcome: DesignTimeStartupFinishEvent['outcome'],
  snapshot: DesignTimeStartupSnapshot,
  failure?: { error: unknown }
): void {
  publishDesignTimeProcessEvent(Object.freeze({ failure, kind: 'startup-finish', outcome, snapshot: Object.freeze(snapshot), token }));
}
