/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import {
  defaultVersionRange,
  designTimeDirectoryName,
  designerStartApi,
  extensionBundleId,
  hostFileName,
  designerApiLoadTimeout,
  type hostFileContent,
} from '../../../constants';
import { ext } from '../../../extensionVariables';

// Cache validation results to avoid expensive process checks (3-4 seconds on Windows)
// This balances safety (detecting wrong func process) with performance
// Key: projectPath, Value: { timestamp, isValid }
const processValidationCache = new Map<string, { timestamp: number; isValid: boolean }>();
const VALIDATION_CACHE_TTL = 60000; // Cache for 60 seconds - revalidate every minute to catch process changes
import { localize } from '../../../localize';
import { updateFuncIgnore } from '../codeless/common';
import { writeFormattedJson } from '../fs';
import { getFunctionsCommand } from '../funcCoreTools/funcVersion';
import { getWorkspaceLogicAppRoots } from '../workspace';
import { ensureDesignTimeFiles, ensureProjectFiles } from '../../projectConsistency/projectFilesConsistency';
import { isProjectConsistencyCheckEnabled } from '../vsCodeConfig/settings';
import { delay } from '../delay';
import { type IActionContext, type IAzExtOutputChannel, callWithTelemetryAndErrorHandling } from '@microsoft/vscode-azext-utils';
import type { ILocalSettingsJson } from '@microsoft/vscode-extension-logic-apps';
import { Platform } from '@microsoft/vscode-extension-logic-apps';
import axios from 'axios';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Uri, workspace } from 'vscode';
import { findChildProcess } from '../../commands/pickFuncProcess';
import find_process from 'find-process';
import { getChildProcesses } from '../findChildProcess/findChildProcess';
import {
  ensureExtensionBundleHealthy,
  isExtensionBundleDownloadInFlight,
  isInsideBundleDownloadScope,
  waitForExtensionBundleReady,
  getExperimentalBundleRuntime,
} from '../bundleFeed';
import { warnIfJdbcJavaRuntimeMissing } from '../java/jdbcConnector';
import {
  DesignTimeStartCancelledError,
  getDesignTimeProcessController,
  type DesignTimeProcessController,
} from './designTimeProcessController';

const maxValidationRestarts = 3;
const designTimeHealthRequestTimeoutMs = 5000;

export { stopAllDesignTimeProcesses as stopAllDesignTimeApis } from './designTimeProcessController';

function isFailingHealthCheckLogLine(line: string): boolean {
  const normalizedLine = line.toLowerCase();
  return (
    (normalizedLine.includes('health check') || normalizedLine.includes('healthcheck')) &&
    /(fail|unhealthy|timeout|timed out|did not respond|error)/i.test(line)
  );
}

function normalizeHealthCheckLogLine(line: string): string {
  return line
    .replace(/\d{4}-\d{2}-\d{2}t\d{2}:\d{2}:\d{2}(?:\.\d+)?z/gi, '<timestamp>')
    .replace(/\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}(?:\.\d+)?/g, '<timestamp>')
    .replace(/\[\d{1,2}:\d{2}:\d{2}(?:\.\d+)?\]/g, '[<timestamp>]')
    .replace(/\[[0-9a-f-]{16,}\]/gi, '[<id>]')
    .replace(/\bid=[0-9a-f-]{16,}/gi, 'id=<id>')
    .replace(/\bduration=\d+(?:\.\d+)?ms/gi, 'duration=<duration>')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function createDesignTimeHostOutputAppender(outputChannel: IAzExtOutputChannel): { append: (data: string) => void; flush: () => void } {
  const seenFailingHealthChecks = new Set<string>();
  const suppressedFailingHealthChecks = new Set<string>();
  let bufferedData = '';

  const appendLine = (line: string): void => {
    if (!isFailingHealthCheckLogLine(line)) {
      outputChannel.append(line);
      return;
    }

    const normalizedLine = normalizeHealthCheckLogLine(line);
    if (!seenFailingHealthChecks.has(normalizedLine)) {
      seenFailingHealthChecks.add(normalizedLine);
      outputChannel.append(line);
      return;
    }

    if (!suppressedFailingHealthChecks.has(normalizedLine)) {
      suppressedFailingHealthChecks.add(normalizedLine);
      outputChannel.append('[Azure Logic Apps] Repeated failing health-check output suppressed.\n');
    }
  };

  const append = (data: string): void => {
    bufferedData += data;
    const completeLinePattern = /.*(?:\r\n|\n|\r)/g;
    let match: RegExpExecArray | null;
    let lastCompleteLineIndex = 0;

    while ((match = completeLinePattern.exec(bufferedData))) {
      appendLine(match[0]);
      lastCompleteLineIndex = completeLinePattern.lastIndex;
    }

    bufferedData = bufferedData.slice(lastCompleteLineIndex);
    if (bufferedData.length > 8192) {
      outputChannel.append(bufferedData);
      bufferedData = '';
    }
  };

  const flush = (): void => {
    if (!bufferedData) {
      return;
    }

    appendLine(bufferedData);
    bufferedData = '';
  };

  return { append, flush };
}

function normalizeTrackedChildProcessId(parentProcessId: number, childFuncPid?: string): string | undefined {
  return childFuncPid && childFuncPid !== parentProcessId.toString() ? childFuncPid : undefined;
}

async function isTrackedUnixFuncProcessRunning(...trackedProcessIds: Array<number | string | undefined>): Promise<boolean> {
  for (const trackedProcessId of trackedProcessIds) {
    if (!trackedProcessId) {
      continue;
    }

    try {
      const processList = await find_process('pid', trackedProcessId);
      if (processList.length > 0 && /(func|dotnet)(\.exe)?$/i.test(processList[0].name ?? '')) {
        return true;
      }
    } catch {
      // Ignore lookup failures and continue checking tracked pids.
    }
  }

  return false;
}

/**
 * Starts the design-time API for the given project path.
 * @param context - The action context for telemetry.
 * @param projectPath - The Logic App project path.
 * @param currRetry - Current retry depth from process-validation restarts. Defaults to 0.
 */
export async function startDesignTimeApi(context: IActionContext, projectPath: string, currRetry = 0): Promise<void> {
  context.telemetry.properties.projectPath = projectPath;
  const controller = getDesignTimeProcessController(projectPath);
  const startOperation = (signal: AbortSignal) => startDesignTimeApiInternal(context, controller, projectPath, signal);

  try {
    await controller.start(startOperation);
  } catch (error) {
    if (error instanceof DesignTimeStartCancelledError) {
      return;
    }
    throw error;
  }

  const cached = processValidationCache.get(projectPath);
  if (cached && Date.now() - cached.timestamp < VALIDATION_CACHE_TTL) {
    return;
  }

  let retry = currRetry;
  while (true) {
    const designTimeInst = ext.designTimeInstances.get(projectPath);
    if (!designTimeInst) {
      return;
    }
    const process = designTimeInst?.process;
    const lifecycleRevision = controller.currentRevision;
    const lifecycleGeneration = controller.currentGeneration;
    const correctFuncProcess = await checkFuncProcessId(projectPath);
    if (ext.designTimeInstances.get(projectPath) !== designTimeInst || controller.process !== process) {
      if (!(await controller.waitForReady(lifecycleRevision, lifecycleGeneration))) {
        return;
      }
      continue;
    }
    if (correctFuncProcess) {
      processValidationCache.set(projectPath, { timestamp: Date.now(), isValid: true });
      return;
    }
    if (retry >= maxValidationRestarts) {
      ext.outputChannel.appendLog(
        localize(
          'invalidChildFuncPidSkipRestart',
          'Unable to validate the func child process PID for project at "{0}" after {1} restart attempt(s). Keeping the current design-time host running.',
          projectPath,
          retry
        )
      );
      return;
    }

    ext.outputChannel.appendLog(
      localize(
        'invalidChildFuncPid',
        'Invalid func child process PID set for project at "{0}". Restarting workflow design-time API.',
        projectPath
      )
    );
    processValidationCache.delete(projectPath);
    await controller.restart(process);
    retry++;
  }
}

async function startDesignTimeApiInternal(
  context: IActionContext,
  controller: DesignTimeProcessController,
  projectPath: string,
  signal: AbortSignal
): Promise<void> {
  context.telemetry.properties.didStartDesignTime = 'false';
  const designTimeInst = controller.instance;
  const port = await controller.ensurePort(signal);
  const url = `http://localhost:${port}${designerStartApi}`;
  const experimentalBundle = await getExperimentalBundleRuntime(context, projectPath);
  if (await isDesignTimeUp(url, signal)) {
    if (designTimeInst.experimentalBundleSource !== experimentalBundle?.env.FUNCTIONS_EXTENSIONBUNDLE_SOURCE_URI) {
      throw new Error(
        "The running design-time host was not launched with the selected experimental bundle. Stop this project's design-time host and reopen the designer to apply the selection."
      );
    }
    context.telemetry.properties.isDesignTimeUp = 'true';
    return;
  }
  await controller.prepareProcessReplacement(signal);

  ext.outputChannel.appendLog(localize('startingDesignTimeApi', 'Starting Design Time Api for project: {0}', projectPath));

  if (isProjectConsistencyCheckEnabled()) {
    await ensureProjectFiles(context, projectPath);
  } else {
    await ensureDesignTimeFiles(context, projectPath);
  }

  warnIfJdbcJavaRuntimeMissing(context, projectPath).catch(() => undefined);

  const designTimeDirectory = path.join(projectPath, designTimeDirectoryName);
  const portArgs = `--port ${port}`;
  ext.outputChannel.appendLog(
    localize(
      'startingDesignTimeApiDetails',
      'Launching design-time host for project "{0}" from "{1}" on port {2}.',
      projectPath,
      designTimeDirectory,
      port
    )
  );

  if (isExtensionBundleDownloadInFlight() && !isInsideBundleDownloadScope()) {
    ext.outputChannel.appendLog(
      localize(
        'waitingForBundleReady',
        'Waiting for Logic Apps extension bundle download to complete before starting design-time host for project "{0}"…',
        projectPath
      )
    );
    await waitForExtensionBundleReady();
  }
  await ensureExtensionBundleHealthy(context, { version: experimentalBundle?.folderVersion });
  controller.throwIfStopped(signal);

  startDesignTimeProcess(
    ext.outputChannel,
    designTimeDirectory,
    getFunctionsCommand(),
    ['host', 'start', portArgs],
    experimentalBundle?.env
  );
  designTimeInst.experimentalBundleSource = experimentalBundle?.env.FUNCTIONS_EXTENSIONBUNDLE_SOURCE_URI;
  await waitForDesignTimeStartUp(context, projectPath, url, true, signal);
  context.telemetry.properties.isDesignTimeUp = 'true';

  ext.pinnedBundleVersion.set(projectPath, false);
  const hostfilepath: Uri = Uri.file(path.join(designTimeDirectory, hostFileName));
  const data = JSON.parse(fs.readFileSync(hostfilepath.fsPath, 'utf-8'));
  if (experimentalBundle) {
    ext.currentBundleVersion.set(projectPath, experimentalBundle.manifestVersion);
    ext.pinnedBundleVersion.set(projectPath, true);
  } else if (data.extensionBundle) {
    const versionWithoutSpaces = data.extensionBundle.version.replace(/\s+/g, '');
    const rangeWithoutSpaces = defaultVersionRange.replace(/\s+/g, '');
    if (data.extensionBundle.id === extensionBundleId && versionWithoutSpaces === rangeWithoutSpaces) {
      ext.currentBundleVersion.set(projectPath, ext.latestBundleVersion);
    } else if (data.extensionBundle.id === extensionBundleId && versionWithoutSpaces !== rangeWithoutSpaces) {
      ext.currentBundleVersion.set(projectPath, extractPinnedVersion(data.extensionBundle.version) ?? data.extensionBundle.version);
      ext.pinnedBundleVersion.set(projectPath, true);
    }
  }
  context.telemetry.properties.didStartDesignTime = 'true';
  updateFuncIgnore(projectPath, [`${designTimeDirectoryName}/`]);
}

function extractPinnedVersion(input: string): string | null {
  // Regular expression to match the format "[1.24.58]"
  const regex = /^\[(\d{1}\.\d{1,2}\.\d{1,2})\]$/;
  const match = input.match(regex);

  if (match) {
    // Extracted time part is in the first capturing group
    return match[1];
  }
  return null;
}

async function checkFuncProcessId(projectPath: string): Promise<boolean> {
  const designTimeInst = ext.designTimeInstances.get(projectPath);
  const processId = designTimeInst?.process?.pid;
  if (!designTimeInst?.process || !processId) {
    return false;
  }

  if (os.platform() === Platform.windows) {
    let { childFuncPid } = designTimeInst;
    let retries = 0;
    while (!childFuncPid && retries < 2) {
      await delay(500);
      const refreshedDesignTimeInst = ext.designTimeInstances.get(projectPath);
      if (!refreshedDesignTimeInst?.process) {
        return false;
      }
      childFuncPid = refreshedDesignTimeInst.childFuncPid;
      retries++;
    }

    if (!childFuncPid) {
      const children = await getChildProcesses(processId);
      const funcChildProcess = [...children].reverse().find((p) => /func(\.exe)?$/i.test(p.name || ''));
      if (funcChildProcess) {
        designTimeInst.childFuncPid = funcChildProcess.processId.toString();
        return true;
      }
      return false;
    }

    const children = await getChildProcesses(processId);
    return children.some((p) => p.processId.toString() === childFuncPid && /func(\.exe)?$/i.test(p.name || ''));
  }

  designTimeInst.childFuncPid = normalizeTrackedChildProcessId(processId, designTimeInst.childFuncPid);
  if (await isTrackedUnixFuncProcessRunning(designTimeInst.childFuncPid, processId)) {
    return true;
  }

  let retries = 0;
  while (retries < 3) {
    await delay(1000);
    const refreshedDesignTimeInst = ext.designTimeInstances.get(projectPath);
    const refreshedProcessId = refreshedDesignTimeInst?.process?.pid;
    if (!refreshedDesignTimeInst?.process || !refreshedProcessId) {
      return false;
    }

    refreshedDesignTimeInst.childFuncPid = normalizeTrackedChildProcessId(refreshedProcessId, refreshedDesignTimeInst.childFuncPid);
    if (!refreshedDesignTimeInst.childFuncPid) {
      const foundChildProcessId = await findChildProcess(refreshedProcessId);
      refreshedDesignTimeInst.childFuncPid = normalizeTrackedChildProcessId(refreshedProcessId, foundChildProcessId);
    }

    if (await isTrackedUnixFuncProcessRunning(refreshedDesignTimeInst.childFuncPid, refreshedProcessId)) {
      return true;
    }

    retries++;
  }

  return false;
}

export async function getOrCreateDesignTimeDirectory(designTimeDirectory: string, projectRoot: string): Promise<Uri | undefined> {
  const directory: string = designTimeDirectory + path.sep;
  if (projectRoot.includes(designTimeDirectoryName)) {
    return Uri.file(projectRoot);
  }

  const designTimeDirectoryUri: Uri = Uri.file(path.join(projectRoot, directory));
  if (!fs.existsSync(designTimeDirectoryUri.fsPath)) {
    await workspace.fs.createDirectory(designTimeDirectoryUri);
  }
  return designTimeDirectoryUri;
}

export async function waitForDesignTimeStartUp(
  context: IActionContext,
  projectPath: string,
  url: string,
  setDesignTimeInst = false,
  signal?: AbortSignal
): Promise<void> {
  const initialTime = Date.now();
  let isDesignTimeStarted = false;
  while (Date.now() - initialTime < designerApiLoadTimeout) {
    if (signal?.aborted) {
      throw new DesignTimeStartCancelledError();
    }
    if (await isDesignTimeUp(url, signal)) {
      isDesignTimeStarted = true;
      break;
    }
    await delay(1000);
  }
  if (isDesignTimeStarted) {
    if (!ext.designTimeInstances.has(projectPath)) {
      return Promise.reject(
        new Error(localize('missingDesignTimeInstance', 'Design-time startup state was lost for project "{0}".', projectPath))
      );
    }
    if (setDesignTimeInst) {
      const designTimeInst = ext.designTimeInstances.get(projectPath);
      const processId = designTimeInst?.process?.pid;
      if (!designTimeInst?.process || !processId) {
        return Promise.reject(
          new Error(localize('missingDesignTimeProcess', 'Design-time process was not found for project "{0}".', projectPath))
        );
      }
      const foundChildProcessId = await findChildProcess(processId);
      designTimeInst.childFuncPid = normalizeTrackedChildProcessId(processId, foundChildProcessId);
      designTimeInst.isStarting = false;
    }
    context.telemetry.measurements.waitForDesignTimeStartupDuration = (Date.now() - initialTime) / 1000;
    return Promise.resolve();
  }
  ext.outputChannel.appendLog(
    localize(
      'designTimeStartupTimeout',
      'Timed out waiting for design-time startup for project "{0}" at "{1}" after {2} ms.',
      projectPath,
      url,
      designerApiLoadTimeout
    )
  );
  return Promise.reject(
    new Error(localize('designTimeStartupTimeoutError', 'Timed out waiting for design-time startup for project "{0}".', projectPath))
  );
}

export async function isDesignTimeUp(url: string, signal?: AbortSignal): Promise<boolean> {
  try {
    await axios.get(url, { signal, timeout: designTimeHealthRequestTimeoutMs });
    return Promise.resolve(true);
  } catch {
    if (signal?.aborted) {
      throw new DesignTimeStartCancelledError();
    }
    return Promise.resolve(false);
  }
}

export function startDesignTimeProcess(
  outputChannel: IAzExtOutputChannel | undefined,
  workingDirectory: string | undefined,
  command: string,
  args: string[],
  environment?: Record<string, string>
): void {
  let cmdOutput = '';
  let cmdOutputIncludingStderr = '';
  const formattedArgs: string = args.join(' ');
  const projectPath = workingDirectory ? path.dirname(workingDirectory) : '';
  const controller = getDesignTimeProcessController(projectPath);
  const designChildProcess = controller.spawn(command, args, workingDirectory, environment);

  if (outputChannel) {
    outputChannel.appendLog(
      localize('runningCommand', 'Running command: "{0} {1}" with pid: "{2}"...', command, formattedArgs, designChildProcess.pid)
    );
  }

  const appendStdout = outputChannel ? createDesignTimeHostOutputAppender(outputChannel) : undefined;
  const appendStderr = outputChannel ? createDesignTimeHostOutputAppender(outputChannel) : undefined;
  const stdout = designChildProcess.stdout;
  stdout?.on('data', (data: string | Buffer) => {
    data = data.toString();
    cmdOutput = cmdOutput.concat(data);
    cmdOutputIncludingStderr = cmdOutputIncludingStderr.concat(data);
    const languageWorkerText = 'Failed to start a new language worker for runtime: node';
    if (appendStdout) {
      appendStdout.append(data);
    }
    if (data.toLowerCase().includes(languageWorkerText.toLowerCase())) {
      ext.outputChannel.appendLog(
        'Language worker issue found when launching func most likely due to a conflicting port. Restarting design-time process.'
      );

      // TODO(aeldridge): Double check if this is correct error handling for failed language worker start.
      controller.restart(designChildProcess).catch((error) => {
        ext.outputChannel.appendLog(`Failed to restart design-time process. Error: ${error}`);
      });
    }
  });
  stdout?.on('end', () => appendStdout?.flush());
  stdout?.on('close', () => appendStdout?.flush());

  const stderr = designChildProcess.stderr;
  stderr?.on('data', (data: string | Buffer) => {
    data = data.toString();
    cmdOutputIncludingStderr = cmdOutputIncludingStderr.concat(data);
    const portUnavailableText = 'is unavailable. Close the process using that port, or specify another port using';
    if (appendStderr) {
      appendStderr.append(data);
    }
    if (data.toLowerCase().includes(portUnavailableText.toLowerCase())) {
      ext.outputChannel.appendLog('Conflicting port found when launching func. Restarting design-time process.');

      controller.restart(designChildProcess).catch((error) => {
        ext.outputChannel.appendLog(`Failed to restart design-time process. Error: ${error}`);
      });
    }
  });
  stderr?.on('end', () => appendStderr?.flush());
  stderr?.on('close', () => appendStderr?.flush());
}

export async function stopDesignTimeApi(projectPath: string): Promise<void> {
  ext.outputChannel.appendLog(`Stopping Design Time Api for project: ${projectPath}`);
  await getDesignTimeProcessController(projectPath).stop();
}

export function scheduleStartAllDesignTimeApis(): void {
  ext.outputChannel.appendLog(
    localize('scheduleAllDesignTimeApis', 'Scheduling background design-time startup for the current workspace.')
  );
  startAllDesignTimeApis().catch((error) => {
    ext.outputChannel.appendLog(
      localize(
        'scheduleAllDesignTimeApisFailed',
        'Background design-time startup encountered an error. Error: {0}',
        error instanceof Error ? error.message : String(error)
      )
    );
  });
}

/**
 * Starts the design-time API for all Logic Apps in the workspace.
 * @returns {Promise<void>} A promise that resolves when each design-time API is in the starting state.
 */
export async function startAllDesignTimeApis(): Promise<void> {
  const projectPaths = await getWorkspaceLogicAppRoots();
  if (projectPaths.length === 0) {
    ext.outputChannel.appendLog(
      localize('noLogicAppsFound', 'No Logic App projects found in the current workspace, skipping design-time startup.')
    );
    return;
  }

  ext.outputChannel.appendLog(
    localize(
      'startingAllDesignTimeApis',
      'Starting design-time processes for {0} Logic App project(s) in the current workspace.',
      projectPaths.length
    )
  );

  await Promise.all(
    projectPaths.map(async (projectPath) => {
      await callWithTelemetryAndErrorHandling('startAllDesignTimeApis.startDesignTimeApi', async (actionContext: IActionContext) => {
        await startDesignTimeApi(actionContext, projectPath);
      });
    })
  );
}

/**
 * Creates a JSON file in the specified directory with the given file name and content.
 * If the file already exists, it will not be overwritten.
 * @param {Uri} directory - The directory where the file will be created.
 * @param {string} fileName - The name of the file to be created.
 * @param {hostFileContent | ILocalSettingsJson}fileContent - The content of the file to be created.
 * @returns A Promise that resolves when the file is created successfully.
 */
export async function createJsonFile(
  directory: Uri,
  fileName: string,
  fileContent: typeof hostFileContent | ILocalSettingsJson
): Promise<void> {
  const filePath: Uri = Uri.file(path.join(directory.fsPath, fileName));

  // Create file
  if (!fs.existsSync(filePath.fsPath)) {
    await writeFormattedJson(filePath.fsPath, fileContent);
  }
}
