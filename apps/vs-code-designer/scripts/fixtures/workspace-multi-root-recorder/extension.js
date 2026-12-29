/* global process, exports, require */
const vscode = require('vscode');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { observeFuncRuntime } = require('../../../out/test/e2e/workspaceMultiRootLaunch');
let lifecycle;

exports.activate = (context) => {
  if (process.env.LA_E2E_LIFECYCLE_DIR) {
    lifecycle = require('../../vscode-lifecycle-observer').installLifecycleObserver(vscode, process.env, context);
  }
  const file = process.env.LA_E2E_CLI_MULTI_ROOT_EVENTS;
  if (!file) {
    throw new Error('Current multi-root invocation event path is required');
  }
  const boot = randomUUID();
  const append = (event) => fs.appendFileSync(file, `${JSON.stringify({ ...event, boot })}\n`);
  const controlFile = path.join(path.dirname(file), 'debug-control.json');
  const sessions = new Map();
  const terminatedSessions = new Set();
  let lastRequestId;
  let controlQueue = Promise.resolve();
  let hostBinding;
  try {
    hostBinding = require('../../e2e-cli-diagnostics').readDesignTimeHostBinding();
  } catch {
    // Missing native identity must not stop recorder/product activation.
  }
  append({ kind: 'activation', ...hostBinding, roots: (vscode.workspace.workspaceFolders || []).map((folder) => folder.uri.fsPath) });
  // Read actual global settings after the product has executed ensureBinaries.
  // This is observation only: no settings rewrite, version probe or install.
  const recordRuntime = async () => {
    const extension = vscode.extensions.getExtension('ms-azuretools.vscode-azurelogicapps');
    if (!extension) {
      throw new Error('Actual Logic Apps extension was not loaded');
    }
    await extension.activate();
    const config = vscode.workspace.getConfiguration('azureLogicAppsStandard');
    const global = (key) => {
      const inspected = config.inspect(key);
      return inspected?.globalValue ?? inspected?.defaultValue;
    };
    return observeFuncRuntime(
      global('funcCoreToolsBinaryPath'),
      global('autoRuntimeDependenciesValidationAndInstallation'),
      global('autoRuntimeDependenciesPath'),
      process.env
    );
  };

  exports.deactivate = async () => {
    const observer = await lifecycle;
    try {
      await observer?.shutdown();
    } finally {
      observer?.dispose();
    }
  };
  recordRuntime().then(
    (resolution) => append({ kind: 'runtimeResolution', resolution }),
    (error) => append({ kind: 'runtimeResolution', error: String(error) })
  );
  const sessionEvent = (kind, session) => ({
    kind,
    id: session.id,
    name: session.name,
    folder: session.workspaceFolder?.uri.fsPath,
    type: session.type,
  });
  const onStart = (session) => {
    terminatedSessions.delete(session.id);
    sessions.set(session.id, session);
    append(sessionEvent('started', session));
  };
  const onTerminate = (session) => {
    sessions.delete(session.id);
    terminatedSessions.add(session.id);
    append(sessionEvent('terminated', session));
  };
  const handleControlRequest = async () => {
    if (!fs.existsSync(controlFile)) {
      return;
    }
    const request = JSON.parse(fs.readFileSync(controlFile, 'utf8'));
    fs.rmSync(controlFile, { force: true });
    if (request?.requestId === lastRequestId) {
      return;
    }
    lastRequestId = request?.requestId;
    const session = typeof request?.session?.id === 'string' ? sessions.get(request.session.id) : undefined;
    const exact =
      request?.schemaVersion === 1 &&
      typeof request.requestId === 'string' &&
      request.boot === boot &&
      session &&
      session.name === request.session.name &&
      session.type === request.session.type &&
      session.workspaceFolder?.uri.fsPath === request.session.folder;
    if (!exact) {
      append({ kind: 'stopRejected', requestId: request?.requestId, reason: 'session-mismatch' });
      return;
    }
    append({ ...sessionEvent('stopRequested', session), requestId: request.requestId });
    try {
      const apiAccepted = await vscode.debug.stopDebugging(session);
      const terminationObserved = terminatedSessions.has(session.id);
      if (apiAccepted || terminationObserved) {
        append({
          ...sessionEvent('stopAccepted', session),
          requestId: request.requestId,
          reason: apiAccepted ? 'stop-api-accepted' : 'termination-observed',
        });
      } else {
        append({ ...sessionEvent('stopRejected', session), requestId: request.requestId, reason: 'stop-not-accepted' });
      }
    } catch {
      append({ ...sessionEvent('stopRejected', session), requestId: request.requestId, reason: 'stop-api-error' });
    }
  };
  const onControlChange = () => {
    controlQueue = controlQueue.then(handleControlRequest, handleControlRequest).catch(() => undefined);
  };
  fs.watchFile(controlFile, { interval: 50, persistent: false }, onControlChange);
  context.subscriptions.push(vscode.debug.onDidStartDebugSession(onStart), vscode.debug.onDidTerminateDebugSession(onTerminate), {
    dispose: () => fs.unwatchFile(controlFile, onControlChange),
  });
};
