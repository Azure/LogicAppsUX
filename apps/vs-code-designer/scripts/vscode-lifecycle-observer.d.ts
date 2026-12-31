import type * as vscode from 'vscode';
import type { NativeProcessIdentity } from './vscode-lifecycle-acceptance';
export interface NativeObservation {
  receipt: string;
  observedAtUtc: string;
  ownershipComplete?: boolean;
  requestedTrees?: number[];
  treeOwnershipComplete?: boolean;
  requestedPorts?: number[];
  listeners?: Array<{
    port: number;
    pid: number | null;
    matchedRoot: number | null;
    ancestry: NativeObservation['processes'];
  }>;
  processes: Array<{
    pid: number;
    metadataStatus:
      | 'captured'
      | 'exited-before-inspection'
      | 'exited'
      | 'not-in-containment'
      | 'not-in-job'
      | 'inspection-failed'
      | 'membership-query-failed';
    startTimeTicks?: string;
    identity?: NativeProcessIdentity;
    exitProof?: { source: 'GetProcessTimes'; exitTimeTicks: string };
    parentPid?: number;
    executablePath?: string;
    commandSummary?: {
      sha256: string;
      hashEncoding?: 'linux-proc-cmdline-nul-bytes';
      argumentCount: number;
      safeMarkers: string[];
      scriptOrModuleBasenames: string[];
      scriptPaths?: string[];
      powerShellShape?: {
        mode: 'file' | 'command' | 'encoded-command' | 'encoded-arguments' | 'conflicting' | 'none';
        noProfile: boolean;
        nonInteractive: boolean;
        noLogo: boolean;
        noExit: boolean;
        executionPolicyState: 'bypass' | 'other' | 'missing' | 'duplicate';
        fileCount: number;
        installDirCount: number;
        filePath: string;
        installDirPath: string;
        ordered: boolean;
        forbiddenMode: boolean;
        unexpectedArgumentCount: number;
        dotnetInstallCommand: null | {
          tls12Preamble: boolean;
          callOperatorCount: number;
          scriptPath: string;
          installDirPath: string;
          versionState: 'valid' | 'unavailable';
          verboseCount: number;
          runtimeState: 'dotnet' | 'aspnetcore' | 'missing';
          architectureState: 'x64' | 'x86' | 'arm' | 'arm64' | 'missing';
          ordered: boolean;
          unexpectedTokenCount: number;
        };
      };
      argv0Path: string;
      payloadPaths: string[];
    };
  }>;
}
export function observeProcesses(directory: string, pids: number[], ports?: number[]): Promise<NativeObservation>;
export function observeProcessTree(directory: string, rootPid: number): Promise<NativeObservation>;
export function installLifecycleObserver(
  api: typeof vscode,
  env?: NodeJS.ProcessEnv,
  context?: vscode.ExtensionContext
): Promise<{ receipt: string; shutdown(): Promise<void>; dispose(): void } | undefined>;
