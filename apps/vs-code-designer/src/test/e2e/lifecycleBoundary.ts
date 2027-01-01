import * as vscode from 'vscode';
import { finalizeLifecycleBoundary, type LifecycleRecorderApi } from './lifecycleShutdown';

let recorderApi: LifecycleRecorderApi | undefined;
suiteSetup(async function () {
  this.timeout(120_000);
  // The supported fixture's activation context supplies the current host log
  // URI. Test code must never guess it from the profile's historical sessions.
  const recorder = vscode.extensions.getExtension<LifecycleRecorderApi>('logic-apps-tests.logic-apps-lifecycle-test-recorder');
  if (!process.env.LA_E2E_LIFECYCLE_DIR) {
    return;
  }
  if (!recorder) {
    throw new Error('Current-host lifecycle recorder extension unavailable');
  }
  recorderApi = await recorder.activate();
  if (!recorderApi || typeof recorderApi.getReceipt !== 'function') {
    throw new Error('Current-host lifecycle recorder API unavailable');
  }
});
suiteTeardown(async function () {
  this.timeout(30_000);
  const directory = process.env.LA_E2E_LIFECYCLE_DIR;
  if (!directory) {
    return;
  }
  if (!recorderApi) {
    throw new Error('Current-host lifecycle recorder API unavailable');
  }
  await finalizeLifecycleBoundary(directory, recorderApi);
});
