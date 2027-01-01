/* global exports, require, process, console */
const vscode = require('vscode');
const path = require('node:path');
const { installLifecycleObserver } = require('../../vscode-lifecycle-observer');
const { watchLifecycleShutdownTrigger } = require('../../../src/test/ui/codefulTaskRecorderExtension/lifecycleShutdownTrigger');
let installation;
let finishing;
let lifecycleTrigger;
exports.activate = (context) => {
  // Complete recorder activation synchronously so VS Code registers our real
  // deactivate hook even when Open Folder reloads during product activation.
  // Keep the original host's context/profile and installation promise; teardown
  // must await it, not silently skip an observer that is still being installed.
  installation = installLifecycleObserver(vscode, process.env, context);
  installation.catch((error) => console.error('[lifecycle-recorder] observer installation failed', error));
  if (process.env.LA_E2E_LIFECYCLE_DIR) {
    lifecycleTrigger = watchLifecycleShutdownTrigger({
      triggerPath: path.join(process.env.LA_E2E_LIFECYCLE_DIR, 'shutdown.trigger'),
      shutdown: exports.deactivate,
    });
    context.subscriptions.push(lifecycleTrigger);
  }
  return {
    shutdown: exports.deactivate,
    getReceipt: async () => (await installation)?.receipt,
  };
};
exports.deactivate = () => {
  if (!finishing) {
    lifecycleTrigger?.dispose();
    finishing = (async () => {
      const observer = await installation;
      try {
        await observer?.shutdown();
      } finally {
        observer?.dispose();
      }
    })();
  }
  return finishing;
};
