import * as assert from 'assert';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
const stagedDotnet = require('../../../scripts/vscode-staged-dotnet') as {
  stageDotnetSdk(
    root: string,
    env?: NodeJS.ProcessEnv,
    dependencies?: { execFileSync?: (file: string, args: string[]) => string }
  ): { binaryPath: string; ownerToken: string };
  stagedDotnetSettings(admission: unknown): Record<string, unknown>;
};
import {
  assertOwnedRegenerationPath,
  assertRegenerationComplete,
  assertRegenerationPromptObservation,
  assertRegenerationNonTargets,
  assertSilentRegenerationObservation,
  assertTemplateContracts,
  buildRegenerationPhaseResults,
  captureRegenerationSnapshot,
  captureTemplateContracts,
  confirmRegenerationPromptSequence,
  deleteRegenerationTargets,
  getMissingRegenerationInitializationFiles,
  maxRetainedActivationUnavailableAttempts,
  regenerationArtifacts,
  regenerationInitializationArtifacts,
  regenerationCases,
  regenerationDeadline,
  regenerationPhaseIds,
  regenerationOverwriteMessage,
  regenerationPostAdmissionSetupTimeoutMs,
  regenerationPromptInteractionTimeoutMs,
  regenerationPromptTimeoutMs,
  regenerationTimeoutMs,
  retainedFallbackForegroundObservationMs,
  remainingRegenerationBudget,
  requireRegenerationYes,
  selectRegenerationYes,
  selectRegenerationOverwriteYes,
  type RegenerationPromptObservation,
} from './workspaceArtifactRegeneration';
import type { WorkbenchPromptContainer } from './workbenchPromptSelection';
import { RegenerationInputTracker } from './workspaceArtifactRegenerationObservation';
import {
  assertWorkspaceArtifactRegenerationEvidence,
  createPreInputRegenerationEvaluateReader,
  formatRegenerationFailure,
  isPreInputRegenerationEvaluateTimeout,
  isTransientRegenerationFileReadError,
  type RegenerationResult,
} from './workspaceArtifactRegeneration.test';
import {
  assertRegenerationRuntimeProfile,
  assertRegenerationRuntimeRoot,
  captureRegenerationRuntimeSettings,
  initializeRegenerationRuntimeRoot,
  pinRegenerationRuntimeSettings,
  regenerationRuntimeSettingKeys,
  verifyRegenerationRuntimeSettings,
  writeRegenerationRuntimeProfile,
  type RegenerationRuntimeBinding,
} from './workspaceArtifactRegenerationRuntime';

const profileCollectorBinding = 'collectProfileDiagnostics = collectVscodeProfileDiagnosticsForRun,';
const profileCollectionStatement = `const profileDiagnostics = collectProfileDiagnostics({
          label,
          env: profileLogEnv,
          lifecycleInvocation: launch.diagnosticInvocation,
        });`;
const profileReceiptValidationStatement = "assertRunDiagnosticResult(profileDiagnostics, 'profile-logs', launch.diagnosticInvocation);";

function assertRequiredEvidencePrecedesCleanup(runnerSource: string): void {
  const runVscodeTest = runnerSource.slice(
    runnerSource.indexOf('async function runVscodeTest('),
    runnerSource.indexOf('function shouldFinalizeRegenerationStageEvidence(')
  );
  const requiredCollectorBinding = runVscodeTest.indexOf(profileCollectorBinding);
  const routedProfileEnvironment = runVscodeTest.indexOf('const profileLogEnv = {');
  const requiredCollection = runVscodeTest.indexOf(profileCollectionStatement);
  const requiredReceiptValidation = runVscodeTest.indexOf(profileReceiptValidationStatement);
  const preCleanupValidation = runVscodeTest.indexOf('assertWorkspaceArtifactRegenerationEvidence(regenerationContext');
  const destructiveCleanup = runVscodeTest.indexOf('await cleanupDeferredWorkspaceAfterCancel(deferredWorkspaceParent');

  assert.ok(requiredCollectorBinding >= 0, 'Required profile collection must use the artifact-bound diagnostics collector');
  assert.ok(routedProfileEnvironment >= 0, 'Required profile collection must use the centrally routed profile environment');
  assert.ok(requiredCollection >= 0, 'Required profile collection must invoke the artifact-bound diagnostics collector');
  assert.ok(requiredReceiptValidation >= 0, 'Required profile collection must validate the artifact-bound diagnostic receipt');
  assert.ok(
    requiredCollection > routedProfileEnvironment && requiredCollection < destructiveCleanup,
    'Required profile collection must precede deletion'
  );
  assert.ok(
    requiredReceiptValidation > requiredCollection && requiredReceiptValidation < preCleanupValidation,
    'Required profile diagnostic receipt validation must precede evidence validation'
  );
  assert.ok(
    preCleanupValidation > requiredReceiptValidation && preCleanupValidation < destructiveCleanup,
    'Evidence validation must precede deletion'
  );
}

async function main(): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'regeneration-unit-'));
  let checks = 0;
  try {
    // Unit-owned files prove only the test oracle/negative controls. Native
    // fixtures must still come from the real registered CLI wizard/handoff.
    const workspaceDir = path.join(root, 'workspace');
    const appDir = path.join(workspaceDir, 'app');
    const prompt = initializationPrompt(appDir);
    fs.mkdirSync(path.join(appDir, '.vscode'), { recursive: true });
    for (const artifact of regenerationArtifacts) {
      fs.writeFileSync(
        path.join(appDir, artifact),
        JSON.stringify(
          artifact === 'local.settings.json'
            ? {
                IsEncrypted: false,
                Values: {
                  AzureWebJobsStorage: 'UseDevelopmentStorage=true',
                  FUNCTIONS_WORKER_RUNTIME: 'dotnet',
                  ProjectDirectoryPath: appDir,
                },
              }
            : { artifact, version: 1 }
        )
      );
    }
    const workflowDir = path.join(appDir, 'workflow');
    fs.mkdirSync(workflowDir);
    fs.writeFileSync(path.join(workflowDir, 'workflow.json'), '{"kind":"Stateful"}');
    fs.writeFileSync(path.join(workspaceDir, 'workspace.code-workspace'), '{"folders":[{"path":"app"}]}');
    fs.mkdirSync(path.join(workspaceDir, '.git', 'objects', 'info'), { recursive: true });
    const template = captureTemplateContracts(appDir);
    const baseline = captureRegenerationSnapshot(root, workspaceDir);
    assert.ok(
      baseline.entries.every((entry) => !entry.includes('.git')),
      'Source-control internals are not product regeneration artifacts'
    );
    fs.rmSync(path.join(workspaceDir, '.git', 'objects'), { recursive: true });
    assert.deepStrictEqual(
      captureRegenerationSnapshot(root, workspaceDir),
      baseline,
      'Volatile source-control metadata must not invalidate product artifact regeneration'
    );
    assertTemplateContracts(appDir, template);
    const originalLocalSettings = JSON.parse(fs.readFileSync(path.join(appDir, 'local.settings.json'), 'utf8')) as {
      Values: Record<string, string>;
    };
    fs.writeFileSync(
      path.join(appDir, 'local.settings.json'),
      JSON.stringify({
        ...originalLocalSettings,
        Values: {
          ...originalLocalSettings.Values,
          AzureWebJobsStorage: 'runtime-derived-secret',
          ProjectDirectoryPath:
            process.platform === 'win32'
              ? originalLocalSettings.Values.ProjectDirectoryPath.replace(/^([a-z]):/, (_match, drive: string) => `${drive.toUpperCase()}:`)
              : originalLocalSettings.Values.ProjectDirectoryPath,
        },
      })
    );
    assert.doesNotThrow(() => assertTemplateContracts(appDir, template));
    fs.writeFileSync(
      path.join(appDir, 'local.settings.json'),
      JSON.stringify({
        ...originalLocalSettings,
        Values: { ...originalLocalSettings.Values, FUNCTIONS_WORKER_RUNTIME: 'node' },
      })
    );
    assert.throws(() => assertTemplateContracts(appDir, template), /semantically consistent/);
    fs.writeFileSync(path.join(appDir, 'local.settings.json'), JSON.stringify(originalLocalSettings));
    assert.strictEqual(regenerationCases.length, 6);
    assert.deepStrictEqual(
      regenerationCases.map(({ interaction }) => interaction),
      ['prompted', 'prompted', 'prompted', 'silent', 'silent', 'silent']
    );
    assert.ok(regenerationCases.some((entry) => entry.targets.length > 1 && entry.targets.every((name) => name.startsWith('.vscode/'))));
    assert.ok(regenerationCases.some((entry) => entry.targets.includes('host.json') && entry.targets.includes('local.settings.json')));
    assert.strictEqual(regenerationCases.filter((entry) => entry.targets.includes('.vscode/tasks.json')).length, 2);
    checks++;

    const overwrite: WorkbenchPromptContainer = {
      kind: 'dialog',
      text: regenerationOverwriteMessage,
      buttons: [{ text: 'Yes', point: { x: 30, y: 40 } }],
      rows: [],
    };
    assert.strictEqual(selectRegenerationOverwriteYes([prompt]).visible, false);
    assert.strictEqual(selectRegenerationOverwriteYes([{ ...overwrite, kind: 'notification' }]).visible, false);
    assert.strictEqual(selectRegenerationOverwriteYes([{ ...overwrite, text: 'Overwrite unrelated files?' }]).visible, false);
    assert.throws(() => selectRegenerationOverwriteYes([overwrite, overwrite]), /Ambiguous/);
    assert.doesNotThrow(() => assertSilentRegenerationObservation({ ready: true, timeOrigin: 1, containers: [] }, appDir));
    assert.throws(
      () => assertSilentRegenerationObservation({ ready: true, timeOrigin: 1, containers: [prompt] }, appDir),
      /must not use the .vscode initialization prompt/
    );
    const sequenceClock = fakeClock();
    const clicks: Array<{ x: number; y: number }> = [];
    const captures: string[] = [];
    let foregroundFallbackCalls = 0;
    const sequenceOptions = {
      appDir,
      phase: regenerationDeadline('two-real-prompts', 0),
      clock: sequenceClock,
      read: async (): Promise<RegenerationPromptObservation> => ({
        ready: true,
        timeOrigin: 1,
        containers: clicks.length === 0 ? [prompt] : [overwrite],
      }),
      filesHealed: () => false,
      assertBeforeOverwrite: () => {
        assert.ok(clicks.length < 2, 'No writes may precede overwrite Yes');
      },
      click: async (point: { x: number; y: number }) => {
        clicks.push(point);
      },
      assertForegroundAuthority: async () => undefined,
      capture: async (kind: 'initialize' | 'overwrite') => {
        captures.push(kind);
      },
      activateRetained: async () => {
        foregroundFallbackCalls++;
        return true;
      },
    };
    assert.deepStrictEqual(await confirmRegenerationPromptSequence(sequenceOptions), { initializationYesCount: 1, overwriteYesCount: 1 });
    assert.deepStrictEqual(
      clicks,
      [
        { x: 10, y: 20 },
        { x: 30, y: 40 },
      ],
      'Two distinct real controls, never replaying the first Yes'
    );
    assert.deepStrictEqual(captures, ['initialize', 'overwrite']);
    assert.strictEqual(foregroundFallbackCalls, 0, 'Foreground success must not reveal Notification Center');
    const rejectedAuthorityClicks: Array<{ x: number; y: number }> = [];
    await assert.rejects(
      confirmRegenerationPromptSequence({
        ...sequenceOptions,
        clock: fakeClock(),
        phase: regenerationDeadline('foreground-authority-rejected', 0),
        read: async () => ({
          ready: true,
          timeOrigin: 1,
          containers: rejectedAuthorityClicks.length === 0 ? [prompt] : [overwrite],
        }),
        assertBeforeOverwrite: () => undefined,
        click: async (point) => {
          rejectedAuthorityClicks.push(point);
        },
        assertForegroundAuthority: async () => {
          throw new Error('physical authority unavailable');
        },
      }),
      /physical authority unavailable/
    );
    assert.deepStrictEqual(rejectedAuthorityClicks, [], 'No foreground input may occur when physical authority cannot be re-proven');
    checks++;

    const delayedForegroundClock = fakeClock();
    const delayedForegroundClicks: Array<{ x: number; y: number }> = [];
    let delayedForegroundFallbackCalls = 0;
    assert.deepStrictEqual(
      await confirmRegenerationPromptSequence({
        ...sequenceOptions,
        clock: delayedForegroundClock,
        phase: regenerationDeadline('delayed-foreground', 0),
        read: async () => ({
          ready: true,
          timeOrigin: 1,
          containers: delayedForegroundClicks.length > 0 ? [overwrite] : delayedForegroundClock.now() >= 5000 ? [prompt] : [],
        }),
        activateRetained: async () => {
          delayedForegroundFallbackCalls++;
          return true;
        },
        assertBeforeOverwrite: () => {
          assert.ok(delayedForegroundClicks.length < 2);
        },
        click: async (point) => {
          delayedForegroundClicks.push(point);
        },
      }),
      { initializationYesCount: 1, overwriteYesCount: 1 }
    );
    assert.ok(
      delayedForegroundClock.now() >= 5000 && delayedForegroundClock.now() < retainedFallbackForegroundObservationMs,
      'Foreground target must win before the retained fallback boundary'
    );
    assert.strictEqual(delayedForegroundFallbackCalls, 0, 'A foreground target inside the observation window must avoid center reveal');
    assert.deepStrictEqual(delayedForegroundClicks, [
      { x: 10, y: 20 },
      { x: 30, y: 40 },
    ]);

    const retainedClock = fakeClock();
    const retainedClicks: Array<{ x: number; y: number }> = [];
    const retainedCaptures: string[] = [];
    let retainedFallbackCalls = 0;
    let retainedActivated = false;
    assert.deepStrictEqual(
      await confirmRegenerationPromptSequence({
        ...sequenceOptions,
        clock: retainedClock,
        phase: regenerationDeadline('retained-initialization', 0),
        read: async () => ({
          ready: true,
          timeOrigin: 1,
          containers: retainedActivated ? [overwrite] : [],
        }),
        activateRetained: async (expectedTimeOrigin) => {
          retainedFallbackCalls++;
          assert.strictEqual(expectedTimeOrigin, 1);
          assert.strictEqual(
            retainedClock.now(),
            retainedFallbackForegroundObservationMs,
            'Retained fallback must not reveal before the foreground-primary observation window'
          );
          retainedCaptures.push('initialize');
          retainedActivated = true;
          return true;
        },
        capture: async (kind) => {
          retainedCaptures.push(kind);
        },
        assertBeforeOverwrite: () => {
          assert.ok(retainedClicks.length < 1, 'No overwrite-side writes may precede the retained-path overwrite Yes');
        },
        click: async (point) => {
          retainedClicks.push(point);
        },
      }),
      { initializationYesCount: 1, overwriteYesCount: 1 }
    );
    assert.strictEqual(retainedFallbackCalls, 1, 'Retained fallback may reveal Notification Center only once');
    assert.deepStrictEqual(
      retainedCaptures,
      ['initialize', 'overwrite'],
      'Retained evidence preserves the existing ordered capture sequence'
    );
    assert.deepStrictEqual(retainedClicks, [{ x: 30, y: 40 }], 'The fallback owns initialization Yes and leaves overwrite Yes unchanged');
    assert.strictEqual(retainedFallbackForegroundObservationMs, 15000);
    assert.strictEqual(regenerationPostAdmissionSetupTimeoutMs, 10000);

    const lateAdmissionClock = fakeClock();
    lateAdmissionClock.advance(regenerationPromptTimeoutMs - regenerationPromptInteractionTimeoutMs);
    let lateAdmissionActivated = false;
    assert.deepStrictEqual(
      await confirmRegenerationPromptSequence({
        ...sequenceOptions,
        clock: lateAdmissionClock,
        phase: regenerationDeadline('late-admission-retained-fallback', 0, true),
        read: async () => ({
          ready: true,
          timeOrigin: 1,
          containers: lateAdmissionActivated ? [overwrite] : [],
        }),
        activateRetained: async () => {
          lateAdmissionActivated = true;
          return true;
        },
        assertBeforeOverwrite: () => undefined,
        click: async () => undefined,
      }),
      { initializationYesCount: 1, overwriteYesCount: 1 }
    );
    assert.strictEqual(lateAdmissionActivated, true, 'The reserved interaction window must reach retained fallback after late admission');
    assert.ok(lateAdmissionClock.now() < regenerationPromptTimeoutMs, 'Retained activation must occur before the immutable phase deadline');

    const identityUnavailableClock = fakeClock();
    const identityUnavailableClicks: Array<{ x: number; y: number }> = [];
    let identityUnavailableFallbackCalls = 0;
    assert.deepStrictEqual(
      await confirmRegenerationPromptSequence({
        ...sequenceOptions,
        clock: identityUnavailableClock,
        phase: regenerationDeadline('retained-identity-unavailable', 0),
        read: async () => ({
          ready: true,
          timeOrigin: 1,
          containers:
            identityUnavailableClicks.length > 0
              ? [overwrite]
              : identityUnavailableClock.now() >= retainedFallbackForegroundObservationMs + 1000
                ? [prompt]
                : [],
        }),
        activateRetained: async () => {
          identityUnavailableFallbackCalls++;
          return false;
        },
        assertBeforeOverwrite: () => {
          assert.ok(identityUnavailableClicks.length < 2);
        },
        click: async (point) => {
          identityUnavailableClicks.push(point);
        },
      }),
      { initializationYesCount: 1, overwriteYesCount: 1 }
    );
    assert.strictEqual(
      identityUnavailableFallbackCalls,
      1,
      'A foreground prompt appearing before the retry window must avoid another retained inspection'
    );
    assert.ok(
      identityUnavailableClock.now() >= retainedFallbackForegroundObservationMs + 1000,
      'Foreground observation must continue after retained identity is unavailable'
    );
    assert.deepStrictEqual(identityUnavailableClicks, [
      { x: 10, y: 20 },
      { x: 30, y: 40 },
    ]);
    const repeatedRetainedClock = fakeClock();
    let repeatedRetainedFallbackCalls = 0;
    let repeatedRetainedActivated = false;
    assert.deepStrictEqual(
      await confirmRegenerationPromptSequence({
        ...sequenceOptions,
        clock: repeatedRetainedClock,
        phase: regenerationDeadline('retained-identity-retry', 0),
        read: async () => ({
          ready: true,
          timeOrigin: 1,
          containers: repeatedRetainedActivated ? [overwrite] : [],
        }),
        activateRetained: async () => {
          repeatedRetainedFallbackCalls++;
          if (repeatedRetainedFallbackCalls < maxRetainedActivationUnavailableAttempts) {
            return false;
          }
          repeatedRetainedActivated = true;
          return true;
        },
        assertBeforeOverwrite: () => undefined,
        click: async () => undefined,
      }),
      { initializationYesCount: 1, overwriteYesCount: 1 }
    );
    assert.strictEqual(
      repeatedRetainedFallbackCalls,
      maxRetainedActivationUnavailableAttempts,
      'A transient identity-unavailable retained inspection gets one bounded retry window'
    );

    const shortPhaseClock = fakeClock();
    let shortPhaseFallbackCalls = 0;
    await assert.rejects(
      confirmRegenerationPromptSequence({
        ...sequenceOptions,
        clock: shortPhaseClock,
        phase: { phase: 'short-foreground-window', startedAt: 0, deadline: 10000 },
        read: async () => ({ ready: true, timeOrigin: 1, containers: [] }),
        activateRetained: async () => {
          shortPhaseFallbackCalls++;
          return true;
        },
      }),
      /required initialization prompt\/real Yes was absent before the original deadline/
    );
    assert.strictEqual(shortPhaseClock.now(), 10000);
    assert.strictEqual(shortPhaseFallbackCalls, 0, 'A shorter remaining phase must expire without revealing or resetting the clock');

    let wrongProjectFallbackCalls = 0;
    await assert.rejects(
      confirmRegenerationPromptSequence({
        ...sequenceOptions,
        clock: fakeClock(),
        phase: regenerationDeadline('wrong-project-foreground', 0),
        read: async () => ({
          ready: true,
          timeOrigin: 1,
          containers: [initializationPrompt(path.join(root, 'other-app'))],
        }),
        activateRetained: async () => {
          wrongProjectFallbackCalls++;
          return true;
        },
      }),
      /different project/
    );
    assert.strictEqual(wrongProjectFallbackCalls, 0, 'A wrong-project foreground warning must fail before revealing the center');

    const retainedExpiryClock = fakeClock();
    await assert.rejects(
      confirmRegenerationPromptSequence({
        ...sequenceOptions,
        clock: retainedExpiryClock,
        phase: regenerationDeadline('retained-expiry', 0),
        read: async () => ({ ready: true, timeOrigin: 1, containers: [] }),
        activateRetained: async () => {
          retainedExpiryClock.advance(regenerationTimeoutMs - retainedExpiryClock.now());
          return true;
        },
      }),
      /deadline expired/
    );
    assert.strictEqual(retainedExpiryClock.now(), regenerationTimeoutMs, 'Fallback cannot reset or extend the original phase deadline');
    checks++;

    const rerenderClock = fakeClock();
    let rerenderReads = 0;
    let rerenderReveals = 0;
    const rerenderClicks: Array<{ x: number; y: number }> = [];
    assert.deepStrictEqual(
      await confirmRegenerationPromptSequence({
        ...sequenceOptions,
        clock: rerenderClock,
        phase: regenerationDeadline('initialize-capture-rerender', 0),
        read: async () => {
          rerenderReads++;
          return {
            ready: true,
            timeOrigin: 1,
            containers:
              rerenderClicks.length > 0
                ? [overwrite]
                : rerenderReads >= 2 && rerenderReveals === 0
                  ? [{ ...prompt, buttons: prompt.buttons.map((button) => ({ ...button, point: undefined })) }]
                  : [prompt],
          };
        },
        revealBlocked: async () => {
          rerenderReveals++;
        },
        click: async (point) => {
          rerenderClicks.push(point);
        },
        assertBeforeOverwrite: () => {
          assert.ok(rerenderClicks.length < 2, 'No writes may precede overwrite Yes');
        },
      }),
      { initializationYesCount: 1, overwriteYesCount: 1 }
    );
    assert.ok(rerenderReads > 3, 'Initialization prompt must be reacquired with stable geometry after capture-triggered rerendering');
    assert.strictEqual(rerenderReveals, 1, 'A covered prompt must be revealed without replaying input');
    assert.deepStrictEqual(rerenderClicks, [
      { x: 10, y: 20 },
      { x: 30, y: 40 },
    ]);
    checks++;

    for (const failure of [
      'missing',
      'disabled',
      'wrong-message',
      'navigation',
      'early-write',
      'capture-expiry',
      'input-failure',
      'disappeared',
    ]) {
      const failureClock = fakeClock();
      const inputs: Array<{ x: number; y: number }> = [];
      let overwriteCaptured = false;
      const modal =
        failure === 'disabled'
          ? { ...overwrite, buttons: [{ text: 'Yes' }] }
          : failure === 'wrong-message'
            ? { ...overwrite, text: 'Overwrite unrelated files?' }
            : overwrite;
      await assert.rejects(
        confirmRegenerationPromptSequence({
          ...sequenceOptions,
          clock: failureClock,
          phase: regenerationDeadline(failure, 0),
          read: async () => ({
            ready: true,
            timeOrigin: failure === 'navigation' && inputs.length > 0 ? 2 : 1,
            containers:
              inputs.length === 0 ? [prompt] : failure === 'missing' || (failure === 'disappeared' && overwriteCaptured) ? [] : [modal],
          }),
          assertBeforeOverwrite: () => {
            if (failure === 'early-write' && inputs.length > 0) {
              throw new Error('Files changed before overwrite Yes');
            }
          },
          capture: async (kind) => {
            if (kind === 'overwrite') {
              overwriteCaptured = true;
              if (failure === 'capture-expiry') {
                failureClock.advance(regenerationTimeoutMs);
              }
            }
          },
          click: async (point) => {
            inputs.push(point);
            if (failure === 'input-failure') {
              throw new Error('Uncertain trusted input RPC');
            }
          },
        })
      );
      assert.strictEqual(inputs.length, 1, `${failure} must not replay initialization or fabricate overwrite Yes`);
      assert.deepStrictEqual(inputs[0], { x: 10, y: 20 });
    }
    checks++;

    const target = '.vscode/tasks.json';
    const targetPath = path.join(appDir, target);
    const original = fs.readFileSync(targetPath);
    deleteRegenerationTargets(root, workspaceDir, appDir, [target], baseline);
    assert.strictEqual(fs.existsSync(targetPath), false);
    const deleted = captureRegenerationSnapshot(root, workspaceDir);
    assertRegenerationNonTargets(baseline, deleted, workspaceDir, appDir, [target], false);
    assert.throws(() => assertTemplateContracts(appDir, template), /ENOENT/);
    assert.throws(() => assertRegenerationNonTargets(baseline, deleted, workspaceDir, appDir, [target], true), /must be regenerated/);
    assert.throws(() => deleteRegenerationTargets(root, workspaceDir, appDir, [target], baseline), /Fixture changed before deletion/);
    fs.writeFileSync(targetPath, original);
    assert.deepStrictEqual(captureRegenerationSnapshot(root, workspaceDir), baseline);
    assertRegenerationNonTargets(baseline, baseline, workspaceDir, appDir, [target], true);
    checks++;

    const settingsPath = path.join(appDir, '.vscode', 'settings.json');
    const originalSettings = fs.readFileSync(settingsPath);
    fs.writeFileSync(settingsPath, '');
    assert.throws(
      () => assertRegenerationNonTargets(baseline, captureRegenerationSnapshot(root, workspaceDir), workspaceDir, appDir, [target], true),
      /Every non-target file/
    );
    fs.writeFileSync(settingsPath, originalSettings);
    assert.deepStrictEqual(captureRegenerationSnapshot(root, workspaceDir), baseline);
    checks++;

    deleteRegenerationTargets(root, workspaceDir, appDir, [target], baseline);
    const initializationDir = path.join(appDir, 'workflow-designtime');
    fs.mkdirSync(initializationDir);
    for (const artifact of regenerationInitializationArtifacts) {
      fs.writeFileSync(path.join(appDir, artifact), JSON.stringify({ generated: artifact }));
    }
    const initializationFiles = getMissingRegenerationInitializationFiles(baseline, workspaceDir, appDir);
    assert.deepStrictEqual(initializationFiles, ['app/workflow-designtime/host.json', 'app/workflow-designtime/local.settings.json']);
    const initialized = captureRegenerationSnapshot(root, workspaceDir);
    assert.throws(
      () => assertRegenerationNonTargets(baseline, initialized, workspaceDir, appDir, [target], false),
      /Every non-target file/
    );
    assertRegenerationNonTargets(baseline, initialized, workspaceDir, appDir, [target], false, initializationFiles);
    fs.writeFileSync(path.join(initializationDir, 'unexpected.json'), '{}');
    assert.throws(
      () =>
        assertRegenerationNonTargets(
          baseline,
          captureRegenerationSnapshot(root, workspaceDir),
          workspaceDir,
          appDir,
          [target],
          false,
          initializationFiles
        ),
      /Every non-target file/
    );
    fs.rmSync(initializationDir, { recursive: true });
    fs.writeFileSync(targetPath, original);
    assert.deepStrictEqual(captureRegenerationSnapshot(root, workspaceDir), baseline);
    checks++;

    // Unit-owned runtime/profile files exercise provenance and configuration
    // controls only; they are not installed binaries or a native wizard fixture.
    const dependencyRoot = path.join(root, 'admitted-runtime');
    const funcBinary = path.join(dependencyRoot, 'FuncCoreTools', process.platform === 'win32' ? 'func.exe' : 'func');
    const nodeBinary =
      process.platform === 'win32'
        ? path.join(dependencyRoot, 'NodeJs', 'node.exe')
        : path.join(dependencyRoot, 'NodeJs', 'node-v-unit', 'bin', 'node');
    const binaryPaths = [funcBinary, nodeBinary];
    for (const file of binaryPaths) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, `unit-only-${path.basename(path.dirname(file))}`);
    }
    const dotnetSource = path.join(dependencyRoot, 'DotNetSDK');
    fs.mkdirSync(dotnetSource);
    fs.writeFileSync(path.join(dotnetSource, process.platform === 'win32' ? 'dotnet.exe' : 'dotnet'), 'unit-dotnet-host');
    for (const version of ['6.0.428', '8.0.428', '10.0.405']) {
      const sdk = path.join(dotnetSource, 'sdk', version);
      fs.mkdirSync(sdk, { recursive: true });
      fs.writeFileSync(path.join(sdk, 'dotnet.dll'), `unit-${version}`);
    }
    const provisionOwner = 'regeneration-unit-provision';
    fs.writeFileSync(
      path.join(dependencyRoot, '.e2e-dotnet-provision.json'),
      JSON.stringify({
        schemaVersion: 1,
        runtimeRoot: dependencyRoot,
        requiredSdkVersions: ['6.0.428', '8.0.428', '10.0.405'],
        ownerToken: provisionOwner,
      })
    );
    const dotnetAdmission = stagedDotnet.stageDotnetSdk(
      dependencyRoot,
      {
        ...process.env,
        LA_E2E_RUNTIME_DEPS_ROOT: dependencyRoot,
        LA_E2E_DOTNET_SOURCE_ROOT: dotnetSource,
        LA_E2E_DOTNET_PROVISION_OWNER: provisionOwner,
        LA_E2E_DOTNET_STAGE_OWNER: 'regeneration-unit',
      },
      {
        execFileSync: (_file: string, args: string[]) =>
          path.basename(_file).toLowerCase().startsWith('func')
            ? '4.0.7030\n'
            : path.basename(_file).toLowerCase().startsWith('node')
              ? 'v24.22.2\n'
              : args[0] === '--list-sdks'
                ? '6.0.428 [unit]\n8.0.428 [unit]\n10.0.405 [unit]\n'
                : '10.0.405\n',
      }
    );
    process.env.LA_E2E_RUNTIME_DEPS_ROOT = dependencyRoot;
    process.env.LA_E2E_DOTNET_STAGE_OWNER = dotnetAdmission.ownerToken;
    const sourceSettingsPath = path.join(root, 'creating-profile', 'User', 'settings.json');
    fs.mkdirSync(path.dirname(sourceSettingsPath), { recursive: true });
    const runtimeSettings: Record<string, unknown> = {
      'azureLogicAppsStandard.autoRuntimeDependenciesValidationAndInstallation': true,
      'azureLogicAppsStandard.autoRuntimeDependenciesPath': dependencyRoot,
      'azureLogicAppsStandard.funcCoreToolsBinaryPath': binaryPaths[0],
      'azureLogicAppsStandard.nodeJsBinaryPath': binaryPaths[1],
      ...stagedDotnet.stagedDotnetSettings(dotnetAdmission),
      'azureLogicAppsStandard.e2eStrictDependencyValidation': true,
      'azureLogicAppsStandard.validateDotNetSDK': false,
    };
    const writeSource = (settings: Record<string, unknown>) =>
      fs.writeFileSync(sourceSettingsPath, JSON.stringify({ ...settings, 'unit.auth.setting': 'unit-only-not-copied' }));
    writeSource(runtimeSettings);
    fs.mkdirSync(path.join(root, 'creating-profile', 'User', 'globalStorage'));
    fs.writeFileSync(path.join(root, 'creating-profile', 'User', 'globalStorage', 'unit-store'), 'unit-store-sentinel');
    const binding: RegenerationRuntimeBinding = {
      invocation: 'unit-invocation',
      identity: { source: 'unit-source', job: 'unit-job', platform: process.platform },
      startedUtc: new Date(Date.now() - 1000).toISOString(),
      runtimeAdmission: { root: dependencyRoot, sourceSettingsPath },
    };
    const pinned: Record<string, unknown> = {};
    await pinRegenerationRuntimeSettings(binding, async (key, value) => {
      pinned[key] = value;
    });
    assert.strictEqual(pinned['azureLogicAppsStandard.funcCoreToolsBinaryPath'], fs.realpathSync(binaryPaths[0]));
    assert.strictEqual(pinned['azureLogicAppsStandard.dotnetBinaryPath'], dotnetAdmission.binaryPath);
    assert.strictEqual(pinned['azureLogicAppsStandard.nodeJsBinaryPath'], fs.realpathSync(binaryPaths[1]));
    assert.strictEqual(pinned['dotnetAcquisitionExtension.sharedExistingDotnetPath'], dotnetAdmission.binaryPath);
    assert.deepStrictEqual(
      (pinned['dotnetAcquisitionExtension.existingDotnetPath'] as Array<{ path: string }>).map((entry) => entry.path),
      Array(4).fill(dotnetAdmission.binaryPath)
    );
    if (process.platform !== 'win32') {
      const originalNodeFolder = path.dirname(path.dirname(nodeBinary));
      const linkedNodeFolder = path.join(dependencyRoot, 'NodeJs', 'node-v-linked');
      fs.symlinkSync(originalNodeFolder, linkedNodeFolder, 'dir');
      await assert.rejects(() => pinRegenerationRuntimeSettings(binding, async () => undefined), /Expected one admitted Node\.js binary/);
      fs.unlinkSync(linkedNodeFolder);

      const internalTarget = path.join(dependencyRoot, 'NodeJs', 'internal-node-target');
      fs.renameSync(originalNodeFolder, internalTarget);
      fs.symlinkSync(internalTarget, originalNodeFolder, 'dir');
      const internalPinned: Record<string, unknown> = {};
      await pinRegenerationRuntimeSettings(binding, async (key, value) => {
        internalPinned[key] = value;
      });
      assert.strictEqual(internalPinned['azureLogicAppsStandard.nodeJsBinaryPath'], fs.realpathSync(nodeBinary));
      fs.unlinkSync(originalNodeFolder);
      fs.renameSync(internalTarget, originalNodeFolder);

      const outside = path.join(root, 'outside-node');
      fs.mkdirSync(path.join(outside, 'bin'), { recursive: true });
      fs.writeFileSync(path.join(outside, 'bin', 'node'), 'unit-outside-node');
      fs.renameSync(originalNodeFolder, internalTarget);
      fs.symlinkSync(outside, originalNodeFolder, 'dir');
      await assert.rejects(
        () => pinRegenerationRuntimeSettings(binding, async () => undefined),
        /resolves outside the managed NodeJs root/
      );
      fs.unlinkSync(originalNodeFolder);
      fs.renameSync(internalTarget, originalNodeFolder);

      const directNodeBinary = path.join(dependencyRoot, 'NodeJs', 'bin', 'node');
      fs.mkdirSync(path.dirname(directNodeBinary), { recursive: true });
      fs.copyFileSync(nodeBinary, directNodeBinary);
      await assert.rejects(() => pinRegenerationRuntimeSettings(binding, async () => undefined), /Expected one admitted Node\.js binary/);
      fs.rmSync(path.join(dependencyRoot, 'NodeJs', 'bin'), { recursive: true });

      fs.renameSync(originalNodeFolder, internalTarget);
      fs.mkdirSync(path.dirname(directNodeBinary), { recursive: true });
      fs.copyFileSync(path.join(internalTarget, 'bin', 'node'), directNodeBinary);
      const directPinned: Record<string, unknown> = {};
      await pinRegenerationRuntimeSettings(binding, async (key, value) => {
        directPinned[key] = value;
      });
      assert.strictEqual(directPinned['azureLogicAppsStandard.nodeJsBinaryPath'], fs.realpathSync(directNodeBinary));
      fs.rmSync(path.join(dependencyRoot, 'NodeJs', 'bin'), { recursive: true });
      fs.renameSync(internalTarget, originalNodeFolder);

      const nodeRoot = path.join(dependencyRoot, 'NodeJs');
      const internalNodeRoot = path.join(dependencyRoot, 'NodeJs-internal');
      fs.renameSync(nodeRoot, internalNodeRoot);
      fs.symlinkSync(outside, nodeRoot, 'dir');
      await assert.rejects(
        () => pinRegenerationRuntimeSettings(binding, async () => undefined),
        /NodeJs resolves outside the runtime root/
      );
      fs.unlinkSync(nodeRoot);
      fs.renameSync(internalNodeRoot, nodeRoot);

      fs.renameSync(originalNodeFolder, internalTarget);
      fs.symlinkSync(path.join(dependencyRoot, 'NodeJs', 'missing-target'), originalNodeFolder, 'dir');
      await assert.rejects(() => pinRegenerationRuntimeSettings(binding, async () => undefined), /Invalid admitted Node\.js entry/);
      fs.unlinkSync(originalNodeFolder);
      fs.renameSync(internalTarget, originalNodeFolder);
    }
    const queried: string[] = [];
    const runtimeHandoff = captureRegenerationRuntimeSettings(binding, (key) => {
      queried.push(key);
      return runtimeSettings[key];
    });
    assert.deepStrictEqual(queried, [...regenerationRuntimeSettingKeys]);
    assert.deepStrictEqual(Object.keys(runtimeHandoff.settings).sort(), [...regenerationRuntimeSettingKeys].sort());
    verifyRegenerationRuntimeSettings(runtimeHandoff, binding);
    const freshProfile = path.join(root, 'regular-profile');
    const freshSettingsPath = writeRegenerationRuntimeProfile(freshProfile, runtimeHandoff, binding);
    assertRegenerationRuntimeProfile(freshSettingsPath, runtimeHandoff);
    const freshSettings: Record<string, unknown> = JSON.parse(fs.readFileSync(freshSettingsPath, 'utf8'));
    assert.strictEqual(freshSettings['extensions.autoUpdate'], false);
    assert.strictEqual(freshSettings['extensions.autoCheckUpdates'], false);
    assert.strictEqual(freshSettings['extensions.allowed'], undefined, 'Required C# activation dependencies must not be disabled');
    fs.writeFileSync(freshSettingsPath, JSON.stringify({ ...freshSettings, 'extensions.autoUpdate': 'off' }));
    assertRegenerationRuntimeProfile(freshSettingsPath, runtimeHandoff);
    for (const value of [true, 'on', 'onlyEnabledExtensions', 'false', null, undefined]) {
      fs.writeFileSync(freshSettingsPath, JSON.stringify({ ...freshSettings, 'extensions.autoUpdate': value }));
      assert.throws(() => assertRegenerationRuntimeProfile(freshSettingsPath, runtimeHandoff), /prepared extension cohort/);
    }
    for (const key of ['extensions.autoUpdate', 'extensions.autoCheckUpdates']) {
      fs.writeFileSync(freshSettingsPath, JSON.stringify({ ...freshSettings, [key]: true }));
      assert.throws(() => assertRegenerationRuntimeProfile(freshSettingsPath, runtimeHandoff), /prepared extension cohort/);
    }
    fs.writeFileSync(freshSettingsPath, JSON.stringify(freshSettings));
    for (const key of regenerationRuntimeSettingKeys) {
      assert.deepStrictEqual(freshSettings[key], runtimeSettings[key], 'Fresh profile must derive from actual creating-host configuration');
    }
    assert.strictEqual(freshSettings['unit.auth.setting'], undefined);
    assert.strictEqual(
      fs.existsSync(path.join(freshProfile, 'User', 'globalStorage')),
      false,
      'Never copy original profile/secret storage'
    );
    assert.throws(() => writeRegenerationRuntimeProfile(freshProfile, runtimeHandoff, binding), /fresh/);
    checks++;

    assert.throws(() => assertRegenerationRuntimeRoot(undefined), /explicit admitted/);
    const initializedRoot = path.join(root, 'initialized-runtime-root');
    assert.strictEqual(initializeRegenerationRuntimeRoot(initializedRoot), fs.realpathSync(initializedRoot));
    assert.ok(fs.statSync(initializedRoot).isDirectory(), 'Missing admitted runtime root is initialized before original host admission');
    assert.throws(() => initializeRegenerationRuntimeRoot(path.join(root, 'missing-parent', 'runtime')), /ENOENT/);
    assert.throws(() => captureRegenerationRuntimeSettings(binding, () => undefined), /actual creating-host global configuration/i);
    assert.throws(() => verifyRegenerationRuntimeSettings({ ...runtimeHandoff, invocation: 'stale' }, binding), /Stale/);
    assert.throws(() => verifyRegenerationRuntimeSettings({ ...runtimeHandoff, identity: { job: 'other' } }, binding), /Wrong job/);
    assert.throws(() => verifyRegenerationRuntimeSettings({ ...runtimeHandoff, capturedUtc: '2000-01-01T00:00:00Z' }, binding), /Stale/);
    assert.throws(() => verifyRegenerationRuntimeSettings({ ...runtimeHandoff, root: root }, binding), /same admitted root/);
    const otherSettings = path.join(root, 'other-settings.json');
    fs.copyFileSync(sourceSettingsPath, otherSettings);
    assert.throws(
      () => verifyRegenerationRuntimeSettings({ ...runtimeHandoff, sourceSettingsPath: otherSettings }, binding),
      /actual creating profile/
    );
    assert.throws(
      () => verifyRegenerationRuntimeSettings({ ...runtimeHandoff, allowlistedSettingsSha256: 'stale' }, binding),
      /settings hash/
    );
    writeSource({ ...runtimeSettings, 'azureLogicAppsStandard.autoRuntimeDependenciesValidationAndInstallation': false });
    assert.throws(() => verifyRegenerationRuntimeSettings(runtimeHandoff, binding), /configuration changed/);
    assert.throws(
      () =>
        captureRegenerationRuntimeSettings(binding, (key) =>
          key === 'azureLogicAppsStandard.autoRuntimeDependenciesValidationAndInstallation' ? false : runtimeSettings[key]
        ),
      /must stay enabled/
    );
    writeSource(runtimeSettings);
    const binary = binaryPaths[0];
    const originalBinary = fs.readFileSync(binary);
    fs.writeFileSync(binary, 'changed-unit-binary');
    assert.throws(() => verifyRegenerationRuntimeSettings(runtimeHandoff, binding), /binary bytes changed/);
    fs.writeFileSync(binary, originalBinary);
    const outsideBinary = path.join(root, 'outside-binary');
    fs.writeFileSync(outsideBinary, 'unit-only');
    const wrongBinarySettings: Record<string, unknown> = {
      ...runtimeSettings,
      'azureLogicAppsStandard.funcCoreToolsBinaryPath': outsideBinary,
    };
    writeSource(wrongBinarySettings);
    assert.throws(() => captureRegenerationRuntimeSettings(binding, (key) => wrongBinarySettings[key]), /outside its admitted/);
    writeSource(runtimeSettings);
    fs.writeFileSync(freshSettingsPath, JSON.stringify({ ...freshSettings, 'azureLogicAppsStandard.funcCoreToolsBinaryPath': 'func' }));
    assert.throws(() => assertRegenerationRuntimeProfile(freshSettingsPath, runtimeHandoff), /substituted system binaries/);
    const envOnlyProfile = path.join(root, 'env-only', 'settings.json');
    fs.mkdirSync(path.dirname(envOnlyProfile));
    fs.writeFileSync(envOnlyProfile, '{}');
    assert.throws(() => assertRegenerationRuntimeProfile(envOnlyProfile, runtimeHandoff), /explicitly configure/);
    checks++;

    for (const entry of regenerationCases) {
      const originals = entry.targets.map((artifact) => ({ artifact, bytes: fs.readFileSync(path.join(appDir, artifact)) }));
      deleteRegenerationTargets(root, workspaceDir, appDir, entry.targets, baseline);
      assertRegenerationNonTargets(baseline, captureRegenerationSnapshot(root, workspaceDir), workspaceDir, appDir, entry.targets, false);
      for (const originalFile of originals) {
        fs.writeFileSync(path.join(appDir, originalFile.artifact), originalFile.bytes);
      }
      assertTemplateContracts(appDir, template);
      assert.deepStrictEqual(captureRegenerationSnapshot(root, workspaceDir), baseline, 'Every deletion branch must restore exactly');
    }
    for (const rootArtifact of ['host.json', 'local.settings.json'] as const) {
      const absolute = path.join(appDir, rootArtifact);
      const originalBytes = fs.readFileSync(absolute);
      fs.writeFileSync(absolute, '{"wrongTemplate":true}');
      assert.throws(() => assertTemplateContracts(appDir, template), /original wizard-generated JSON contract/);
      fs.writeFileSync(absolute, originalBytes);
    }
    checks++;

    fs.writeFileSync(targetPath, '{"artifact":"incorrect","version":1}');
    assert.throws(() => assertTemplateContracts(appDir, template), /original wizard-generated JSON contract/);
    fs.writeFileSync(targetPath, '{');
    assert.throws(() => assertTemplateContracts(appDir, template), SyntaxError);
    fs.writeFileSync(targetPath, JSON.stringify(template[target], null, 2));
    assertTemplateContracts(appDir, template);
    assertRegenerationNonTargets(baseline, captureRegenerationSnapshot(root, workspaceDir), workspaceDir, appDir, [target], true);
    assert.notDeepStrictEqual(
      captureRegenerationSnapshot(root, workspaceDir),
      baseline,
      'Fresh-reopen byte oracle must detect target rewrites'
    );
    fs.writeFileSync(targetPath, original);
    checks++;

    const workflowPath = path.join(workflowDir, 'workflow.json');
    fs.writeFileSync(workflowPath, '{ "kind":"Stateful" }');
    assert.throws(
      () => assertRegenerationNonTargets(baseline, captureRegenerationSnapshot(root, workspaceDir), workspaceDir, appDir, [target], true),
      /byte-for-byte unchanged/
    );
    fs.writeFileSync(workflowPath, '{"kind":"Stateful"}');
    const extra = path.join(appDir, 'unexpected.json');
    fs.writeFileSync(extra, '{}');
    assert.throws(
      () => assertRegenerationNonTargets(baseline, captureRegenerationSnapshot(root, workspaceDir), workspaceDir, appDir, [target], true),
      /byte-for-byte unchanged/
    );
    fs.unlinkSync(extra);
    fs.mkdirSync(path.join(appDir, 'unexpected'));
    assert.throws(
      () => assertRegenerationNonTargets(baseline, captureRegenerationSnapshot(root, workspaceDir), workspaceDir, appDir, [target], true),
      /directory entries/
    );
    fs.rmdirSync(path.join(appDir, 'unexpected'));
    checks++;

    assert.throws(() => deleteRegenerationTargets(root, workspaceDir, appDir, [], baseline), /nonempty and unique/);
    assert.throws(() => deleteRegenerationTargets(root, workspaceDir, appDir, [target, target], baseline), /nonempty and unique/);
    assert.throws(() => assertOwnedRegenerationPath(root, os.tmpdir()), /inside the wizard root/);
    assert.throws(() => assertOwnedRegenerationPath(root, root), /inside the wizard root/);
    assert.throws(() => assertOwnedRegenerationPath(root, 'relative'), /absolute owned fixture paths/);
    const link = path.join(root, 'linked-workspace');
    fs.symlinkSync(workspaceDir, link, process.platform === 'win32' ? 'junction' : 'dir');
    assert.throws(() => captureRegenerationSnapshot(root, link), /traverse links/);
    fs.unlinkSync(link);
    checks++;

    const phase = regenerationDeadline('unit', 100);
    assert.strictEqual(phase.deadline, regenerationTimeoutMs + 100);
    assert.strictEqual(remainingRegenerationBudget(phase, regenerationTimeoutMs + 99), 1);
    assert.throws(() => remainingRegenerationBudget(phase, regenerationTimeoutMs + 100), /cannot be reset/);
    checks++;

    const cleanInput = new RegenerationInputTracker();
    assert.strictEqual(
      isPreInputRegenerationEvaluateTimeout(new Error('Timed out waiting for CDP Runtime.evaluate response after 1500ms'), cleanInput),
      true
    );
    const uncertainInput = new RegenerationInputTracker();
    uncertainInput.uncertain = true;
    assert.strictEqual(
      isPreInputRegenerationEvaluateTimeout(new Error('Timed out waiting for CDP Runtime.evaluate response after 1500ms'), uncertainInput),
      false
    );
    const pendingInput = new RegenerationInputTracker();
    const pendingLogicalInput = pendingInput.beginLogicalInput();
    assert.strictEqual(
      isPreInputRegenerationEvaluateTimeout(new Error('Timed out waiting for CDP Runtime.evaluate response after 1500ms'), pendingInput),
      false
    );
    pendingLogicalInput.complete();
    const invalidInput = new RegenerationInputTracker();
    invalidInput.pendingInvalid = true;
    assert.strictEqual(
      isPreInputRegenerationEvaluateTimeout(new Error('Timed out waiting for CDP Runtime.evaluate response after 1500ms'), invalidInput),
      false
    );
    assert.strictEqual(isPreInputRegenerationEvaluateTimeout(new Error('unrelated failure'), cleanInput), false);
    assert.strictEqual(isTransientRegenerationFileReadError(new SyntaxError('Unexpected end of JSON input')), true);
    assert.strictEqual(isTransientRegenerationFileReadError(new Error('semantic contract mismatch')), false);
    const nestedFailure = new Error('outer failure', { cause: new Error('inner failure') });
    const formattedFailure = formatRegenerationFailure(nestedFailure);
    assert.match(formattedFailure, /outer failure/);
    assert.match(formattedFailure, /Caused by: Error: inner failure/);
    const formattedAggregate = formatRegenerationFailure(
      new AggregateError(
        Array.from({ length: 5 }, (_, index) => new Error(`nested ${index + 1}`)),
        'aggregate failure',
        {
          cause: new Error('aggregate cause'),
        }
      )
    );
    assert.match(formattedAggregate, /nested 5/);
    assert.match(formattedAggregate, /Caused by: Error: aggregate cause/);
    let readAttempts = 0;
    let continuityChecks = 0;
    let retryWaits = 0;
    const silentRead = createPreInputRegenerationEvaluateReader({
      input: cleanInput,
      read: async () => {
        readAttempts++;
        if (readAttempts === 1) {
          throw new Error('Timed out waiting for CDP Runtime.evaluate response after 1500ms');
        }
        return 'silent-observation';
      },
      assertContinuity: async () => {
        continuityChecks++;
      },
      waitBeforeRetry: async () => {
        retryWaits++;
      },
    });
    assert.strictEqual(await silentRead(), 'silent-observation');
    assert.deepStrictEqual({ readAttempts, continuityChecks, retryWaits }, { readAttempts: 2, continuityChecks: 1, retryWaits: 1 });
    const repeatedTimeout = createPreInputRegenerationEvaluateReader({
      input: cleanInput,
      read: async () => {
        throw new Error('Timed out waiting for CDP Runtime.evaluate response after 1500ms');
      },
      assertContinuity: async () => undefined,
      waitBeforeRetry: async () => undefined,
    });
    await assert.rejects(repeatedTimeout(), /Timed out waiting for CDP Runtime\.evaluate response/);
    checks++;

    assert.deepStrictEqual(selectRegenerationYes([prompt], appDir).point, { x: 10, y: 20 });
    assert.strictEqual(selectRegenerationYes([initializationPrompt(`${appDir}-other`)], appDir).visible, false);
    const windowsAppDir = 'D:\\a\\_work\\1\\s\\LogicApp';
    assert.deepStrictEqual(
      selectRegenerationYes([initializationPrompt('d:/a/_work/1/s/logicapp')], windowsAppDir).point,
      { x: 10, y: 20 },
      'Windows prompt ownership must tolerate URI/fsPath casing and separator normalization'
    );
    assert.strictEqual(
      selectRegenerationYes([initializationPrompt('d:/a/_work/1/s/logicapp-other')], windowsAppDir).visible,
      false,
      'Windows normalization must not credit a different project path'
    );
    // The text contains the actual complete path; an unrelated app without that
    // path, outdated-files prompt, or unrelated Yes must never be selected.
    assert.strictEqual(selectRegenerationYes([initializationPrompt(path.join(root, 'other'))], appDir).visible, false);
    assert.strictEqual(
      selectRegenerationYes(
        [{ ...prompt, text: `Detected out of date .vscode configuration files for Logic App project "${appDir}". Regenerate?` }],
        appDir
      ).visible,
      false
    );
    assert.strictEqual(
      selectRegenerationYes([{ ...prompt, buttons: [{ text: "Don't warn again", point: { x: 10, y: 20 } }] }], appDir).point,
      undefined
    );
    assert.throws(() => selectRegenerationYes([prompt, prompt], appDir), /Ambiguous/);
    checks++;

    for (const [healed, expected] of [
      [false, /was absent before the original deadline/],
      [true, /files healed silently/],
    ] as const) {
      const clock = fakeClock();
      const empty: RegenerationPromptObservation = { containers: [], ready: true, timeOrigin: 1 };
      await assert.rejects(
        requireRegenerationYes(
          async () => empty,
          appDir,
          regenerationDeadline('missing', 0),
          () => healed,
          clock
        ),
        expected
      );
      assert.strictEqual(clock.now(), regenerationTimeoutMs, 'Silent healing must not create a fresh deadline or fake Yes');
      checks++;
    }
    const clock = fakeClock();
    const observed: RegenerationPromptObservation = { containers: [prompt], ready: true, timeOrigin: 1 };
    assert.throws(
      () => assertRegenerationPromptObservation({ ...observed, failure: 'Stock Code refused a required regeneration dialog' }),
      /refused a required regeneration dialog/
    );
    await assert.rejects(
      requireRegenerationYes(
        async () => ({ ...observed, failure: 'Stock Code refused a required regeneration dialog' }),
        appDir,
        regenerationDeadline('refused-dialog', 0),
        () => false,
        fakeClock()
      ),
      /refused a required regeneration dialog/
    );
    checks++;
    const selected = await requireRegenerationYes(
      async () => observed,
      appDir,
      regenerationDeadline('real', 0),
      () => false,
      clock
    );
    assert.deepStrictEqual(selected.point, { x: 10, y: 20 });
    let readinessReads = 0;
    const readinessClock = fakeClock();
    const readySelection = await requireRegenerationYes(
      async () => ({ ...observed, ready: ++readinessReads > 1 }),
      appDir,
      regenerationDeadline('workbench-readiness', 0),
      () => false,
      readinessClock
    );
    assert.deepStrictEqual(readySelection.point, { x: 10, y: 20 });
    assert.strictEqual(readinessReads, 2, 'A visible Yes without the correct ready workspace is not sufficient');
    const disabledClock = fakeClock();
    await assert.rejects(
      requireRegenerationYes(
        async () => ({ ...observed, containers: [{ ...prompt, buttons: [{ text: 'Yes' }] }] }),
        appDir,
        regenerationDeadline('disabled', 0),
        () => false,
        disabledClock
      ),
      /enabled, unobstructed Yes/
    );
    assert.strictEqual(disabledClock.now(), regenerationTimeoutMs, 'A temporarily covered prompt must retain the original deadline');
    await assert.rejects(
      requireRegenerationYes(
        async () => {
          throw new Error('CDP disconnected');
        },
        appDir,
        regenerationDeadline('transport', 0),
        () => false,
        fakeClock()
      ),
      /CDP disconnected/
    );
    const expiredClock = fakeClock();
    await assert.rejects(
      requireRegenerationYes(
        async () => {
          expiredClock.advance(regenerationTimeoutMs);
          return observed;
        },
        appDir,
        regenerationDeadline('late-read', 0),
        () => false,
        expiredClock
      ),
      /deadline expired/
    );
    checks++;

    const success = { observationPassed: true, originalCodeClose: { code: 0, signal: null }, errors: [], cleanup: { verified: true } };
    assertRegenerationComplete(success);
    for (const failure of [
      { ...success, observationPassed: false },
      { ...success, originalCodeClose: null },
      { ...success, originalCodeClose: { code: 1, signal: null } },
      { ...success, errors: ['original failure'] },
      { ...success, cleanup: { verified: false } },
    ]) {
      assert.throws(() => assertRegenerationComplete(failure));
    }
    checks++;

    // Invalid registration combinations must exit before any wizard/Code launch.
    const runner = path.join(__dirname, '..', '..', '..', 'scripts', 'run-e2e-cli.js');
    const invalid = spawnSync(process.execPath, [runner, '--workspace-artifact-regeneration', '--label', 'unitTests'], {
      encoding: 'utf8',
    });
    assert.strictEqual(invalid.status, 1);
    assert.match(invalid.stderr, /do not combine flags/);
    checks++;

    const scriptRoot = path.dirname(runner);
    const batch: {
      SUITE_REGISTRY: Record<string, { id: string; args: string[]; expectedPhases: string[] }>;
      normalizeSuiteSelection(value: string, options: { platform: string }): Array<{ id: string }>;
      createSuiteContext(input: unknown): unknown;
      buildSuiteEnvironment(env: NodeJS.ProcessEnv, context: unknown): NodeJS.ProcessEnv;
    } = require(path.join(scriptRoot, 'e2e-cli-batch.js'));
    const registration = batch.SUITE_REGISTRY.workspaceArtifactRegeneration;
    assert.strictEqual(registration.id, 'workspaceArtifactRegeneration');
    assert.deepStrictEqual(registration.args, ['--workspace-artifact-regeneration']);
    assert.deepStrictEqual(
      registration.expectedPhases,
      regenerationPhaseIds,
      'Registered phases must exactly match the real host sequence'
    );
    assert.strictEqual(regenerationPhaseIds.length, 14, 'Wizard create, baseline, six regeneration and six reopen phases');
    assert.ok(
      registration.expectedPhases.every((phaseId) => !phaseId.startsWith('runtimeDependencyBootstrap:')),
      'Runtime dependency preparation must not receive regeneration phase credit'
    );
    const preparationRunnerSource = fs.readFileSync(runner, 'utf8');
    const preparationStart = preparationRunnerSource.indexOf('async function runWorkspaceArtifactRegeneration');
    const preparationEnd = preparationRunnerSource.indexOf('async function runHttpTimeoutLifecycle', preparationStart);
    const preparation = preparationRunnerSource.slice(preparationStart, preparationEnd);
    assert.ok(preparationStart >= 0 && preparationEnd > preparationStart);
    assert.ok(preparation.includes("run(['--label', 'runtimeDependencyBootstrap']"));
    assert.ok(preparation.includes("LA_E2E_CLI_SUITE_PHASE_RESULTS_PATH: ''"));
    assert.ok(preparation.includes('runtime-dependency-bootstrap-${preparationId}.terminal-result.json'));
    assert.ok(preparation.includes('runtime-dependency-bootstrap-${preparationId}.cleanup-ledger.json'));
    assert.ok(preparation.includes("LA_E2E_CLI_REQUIRE_WORKSPACE_REGENERATION: '0'"));
    assert.ok(preparation.includes("LA_E2E_STRICT_DEPENDENCY_VALIDATION: '1'"));
    assert.ok(preparation.includes("process.platform === 'win32' && runtimeCold"));
    assert.ok(preparation.includes('managedRuntimeDependenciesAreCold(runtimeDependenciesRoot)'));
    assert.ok(preparation.includes('LA_E2E_CLI_RUNTIME_DEPENDENCY_BOOTSTRAP_TIMEOUT_MS'));
    assert.ok(preparation.includes('windowsColdRuntimeDependencyBootstrapTimeoutMs'));
    assert.ok(preparation.includes('await waitForRuntime(runtimeDependenciesRoot'));
    assert.ok(preparation.includes("run(['--label', 'createWorkspaceCoreMatrix']"));
    assert.ok(preparation.includes("LA_E2E_CLI_REQUIRE_WORKSPACE_REGENERATION: '1'"));
    assert.ok(
      preparation.indexOf("run(['--label', 'runtimeDependencyBootstrap']") <
        preparation.indexOf('await waitForRuntime(runtimeDependenciesRoot') &&
        preparation.indexOf('await waitForRuntime(runtimeDependenciesRoot') <
          preparation.indexOf("run(['--label', 'createWorkspaceCoreMatrix']"),
      'Approved runtime dependency bootstrap and verification must precede the unchanged regeneration wizard phase'
    );
    for (const platform of ['win32', 'linux']) {
      assert.deepStrictEqual(
        batch.normalizeSuiteSelection('workspaceArtifactRegeneration', { platform }).map((suite) => suite.id),
        ['workspaceArtifactRegeneration']
      );
      const canonical = batch.normalizeSuiteSelection(platform === 'win32' ? 'windows' : 'linux', { platform });
      assert.strictEqual(canonical.length, platform === 'win32' ? 12 : 11);
      assert.ok(canonical.some((suite) => suite.id === 'workspaceArtifactRegeneration'));
    }
    checks++;

    const contaminated = {
      LA_E2E_CLI_REQUIRE_WORKSPACE_REGENERATION: '1',
      LA_E2E_CLI_REGENERATION_DIAGNOSTICS_DIR: path.join(root, 'wrong-suite'),
    };
    const otherContext = batch.createSuiteContext({
      batchRoot: root,
      suite: batch.SUITE_REGISTRY.unitTests,
      index: 0,
      total: 1,
      runtimeRoot: path.join(root, 'runtime-root'),
    });
    const otherEnv = batch.buildSuiteEnvironment(contaminated, otherContext);
    assert.strictEqual(
      otherEnv.LA_E2E_CLI_REQUIRE_WORKSPACE_REGENERATION,
      undefined,
      'Regeneration control must not bleed to another suite'
    );
    assert.strictEqual(otherEnv.LA_E2E_CLI_REGENERATION_DIAGNOSTICS_DIR, undefined);
    const ownContext = batch.createSuiteContext({
      batchRoot: root,
      suite: registration,
      index: 0,
      total: 1,
      runtimeRoot: path.join(root, 'runtime-root'),
    });
    const ownEnv = batch.buildSuiteEnvironment(contaminated, ownContext);
    assert.strictEqual(
      ownEnv.LA_E2E_CLI_REQUIRE_WORKSPACE_REGENERATION,
      undefined,
      'Only the registered family route enables its supplement'
    );
    assert.ok(ownEnv.LA_E2E_CLI_REGENERATION_DIAGNOSTICS_DIR?.startsWith(root));
    assert.notStrictEqual(ownEnv.LA_E2E_CLI_REGENERATION_DIAGNOSTICS_DIR, contaminated.LA_E2E_CLI_REGENERATION_DIAGNOSTICS_DIR);
    checks++;

    const reporting: {
      _test: {
        getDirectSuiteComplete(label: string, phases: unknown[]): boolean;
        writeSuiteFinalEvidence(input: unknown): void;
        writeSuitePhaseResult(env: NodeJS.ProcessEnv, phase: unknown): void;
        publishRegenerationStageEvidence(context: unknown, result: unknown, phases: unknown[], cleanup: unknown): unknown;
        assertRegenerationStageEvidence(root: string, identity: Record<string, string>): unknown;
        getDirectRegenerationEvidencePaths(): { terminalResultPath: string; cleanupLedgerPath: string };
        beginDirectRegenerationEvidence(context: unknown, paths: unknown): void;
        writeDirectRegenerationEvidence(context: unknown, terminal: unknown, cleanup: unknown, paths: unknown): void;
      };
    } = require(runner);
    // These are modeled reporting controls, not actual Code observations or
    // accepted native fixtures. The GUI driver alone supplies these fields natively.
    const protocolInput = {
      wizard: { code: 0, signal: null, verified: true, mochaPassingCount: 1 },
      hosts: regenerationPhaseIds.slice(1).map((phaseId) => ({
        phase: phaseId.slice('workspaceArtifactRegeneration:'.length),
        close: { code: 0, signal: null },
        observationPassed: true,
        errors: [],
      })),
      complete: true,
      cleanupVerified: true,
      errors: [],
    };
    const protocolPhases = buildRegenerationPhaseResults(protocolInput);
    assert.deepStrictEqual(
      protocolPhases.map((phase) => phase.phaseId),
      regenerationPhaseIds
    );
    assert.strictEqual(
      protocolPhases.reduce((count, phase) => count + phase.mochaPassingCount, 0),
      1
    );
    assert.strictEqual(reporting._test.getDirectSuiteComplete(registration.id, protocolPhases), true);
    for (const partial of [
      protocolPhases.slice(0, 1),
      protocolPhases.slice(0, -1),
      [...protocolPhases].reverse(),
      [...protocolPhases, protocolPhases[0]],
      [...protocolPhases, { ...protocolPhases[0], phaseId: 'workspaceArtifactRegeneration:invented-bootstrap' }],
      buildRegenerationPhaseResults({ ...protocolInput, complete: false }),
      buildRegenerationPhaseResults({ ...protocolInput, cleanupVerified: false }),
      buildRegenerationPhaseResults({ ...protocolInput, wizard: { ...protocolInput.wizard, verified: false } }),
      buildRegenerationPhaseResults({ ...protocolInput, wizard: { ...protocolInput.wizard, mochaPassingCount: 0 } }),
      buildRegenerationPhaseResults({
        ...protocolInput,
        hosts: protocolInput.hosts.map((host, index) => (index === 0 ? { ...host, observationPassed: false } : host)),
      }),
      buildRegenerationPhaseResults({
        ...protocolInput,
        hosts: protocolInput.hosts.map((host, index) => (index === 0 ? { ...host, close: null } : host)),
      }),
    ]) {
      assert.strictEqual(reporting._test.getDirectSuiteComplete(registration.id, partial), false, 'Missing/failed phases cannot pass');
    }
    checks++;

    const reportRoot = path.join(root, 'phase-reporting');
    fs.mkdirSync(reportRoot);
    const context = {
      regenerationStageEvidenceVerified: true,
      expectedPhaseIds: regenerationPhaseIds,
      phaseResultsPath: path.join(reportRoot, 'phase-results.jsonl'),
      cleanupLedgerPath: path.join(reportRoot, 'cleanup.json'),
      terminalResultPath: path.join(reportRoot, 'terminal.json'),
    };
    for (const [phases, expectedComplete] of [
      [protocolPhases, true],
      [protocolPhases.slice(0, 1), false],
      [[...protocolPhases].reverse(), false],
      [[...protocolPhases, protocolPhases[0]], false],
      [protocolPhases.map((phase, index) => (index === 1 ? { ...phase, complete: false } : phase)), false],
    ] as const) {
      fs.writeFileSync(context.phaseResultsPath, `${phases.map((phase) => JSON.stringify(phase)).join('\n')}\n`);
      reporting._test.writeSuiteFinalEvidence({
        context,
        suite: registration,
        exitCode: 0,
        signal: null,
        processCleanup: { verified: true },
      });
      const terminal: { complete: boolean; expectedPhaseIds: string[]; observedPhaseIds: string[] } = JSON.parse(
        fs.readFileSync(context.terminalResultPath, 'utf8')
      );
      assert.strictEqual(terminal.complete, expectedComplete);
      assert.deepStrictEqual(terminal.expectedPhaseIds, regenerationPhaseIds);
      assert.deepStrictEqual(
        terminal.observedPhaseIds,
        phases.map((phase) => phase.phaseId)
      );
    }
    reporting._test.writeSuiteFinalEvidence({
      context: { ...context, regenerationStageEvidenceVerified: false },
      suite: registration,
      exitCode: 0,
      signal: null,
      phaseResults: protocolPhases,
      processCleanup: { verified: true },
    });
    const unstaged = JSON.parse(fs.readFileSync(context.terminalResultPath, 'utf8'));
    assert.strictEqual(unstaged.complete, false, 'Complete phases require verified outer regeneration staging');
    assert.strictEqual(unstaged.cleanupVerified, false);
    const directEnv = {
      LA_E2E_CLI_SUITE_TERMINAL_RESULT_PATH: path.join(reportRoot, 'direct-terminal.json'),
      LA_E2E_CLI_SUITE_CLEANUP_LEDGER_PATH: path.join(reportRoot, 'direct-cleanup.json'),
    };
    for (const phase of protocolPhases) {
      reporting._test.writeSuitePhaseResult(directEnv, { ...phase, cleanupLedger: { verified: true } });
    }
    const direct: { complete: boolean; lifecycleFinalized: boolean; mochaPassingCount: number; phaseResults: Array<{ phaseId: string }> } =
      JSON.parse(fs.readFileSync(directEnv.LA_E2E_CLI_SUITE_TERMINAL_RESULT_PATH, 'utf8'));
    assert.strictEqual(direct.complete, true);
    assert.strictEqual(direct.lifecycleFinalized, true);
    assert.strictEqual(direct.mochaPassingCount, 1, 'Regular workbench phases must not become fabricated Mocha counts');
    assert.deepStrictEqual(
      direct.phaseResults.map((phase) => phase.phaseId),
      regenerationPhaseIds
    );
    checks++;

    // Archive protocol models only: synthetic PNG headers/receipts below are
    // never native fixture/evidence claims. No Code, CDP or runtime is launched.
    const stageRoot = path.join(root, 'archive-protocol-model');
    fs.mkdirSync(path.join(stageRoot, 'screenshots'), { recursive: true });
    const stageContext = {
      ...binding,
      root: stageRoot,
      workspaceParent: path.join(root, 'removed-wizard-model'),
      resultPath: path.join(stageRoot, 'final-result.json'),
    };
    const launch = { version: 'unit-only', sha256: 'a'.repeat(64) };
    fs.writeFileSync(path.join(stageRoot, 'invocation.json'), JSON.stringify(stageContext));
    fs.writeFileSync(
      path.join(stageRoot, 'wizard-handoff.json'),
      JSON.stringify({
        schemaVersion: 1,
        invocation: binding.invocation,
        identity: binding.identity,
        launch,
        runtimeSettings: runtimeHandoff,
      })
    );
    const modelNames = regenerationCases.map((entry) => entry.name);
    const stageResult: RegenerationResult = {
      schemaVersion: 1,
      suiteId: 'workspaceArtifactRegeneration' as const,
      scenario: 'workspace-artifact-regeneration' as const,
      invocation: binding.invocation,
      identity: binding.identity,
      complete: true,
      code: launch,
      observationPassed: true,
      originalCodeClose: { code: 0, signal: null },
      errors: [],
      plannedCases: regenerationCases.map(({ name }) => name),
      hosts: protocolInput.hosts,
      observations: regenerationCases.map(({ name, targets, interaction }) => ({
        name,
        targets,
        interaction,
        realYesMouseInput: interaction === 'prompted',
        realOverwriteYesMouseInput: interaction === 'prompted',
        initializationYesCount: interaction === 'prompted' ? 1 : 0,
        overwriteYesCount: interaction === 'prompted' ? 1 : 0,
        before: { entries: [], files: {} },
        after: { entries: [], files: {} },
        freshReopen: true,
      })),
    };
    const ownedCleanup = { verified: true, action: 'removed', workspaceParent: stageContext.workspaceParent };
    for (const host of protocolInput.hosts) {
      fs.writeFileSync(path.join(stageRoot, `${host.phase}-code.log`), 'unit-only Authorization: Bearer unit-secret\n');
      fs.writeFileSync(
        path.join(stageRoot, `${host.phase}-prompt-observations.jsonl`),
        `${JSON.stringify({
          title: 'Initialize project',
          connectionKey: 'unit-secret',
          connectionRuntimeUrl: 'https://unit.test/?sig=unit-secret',
        })}\n`
      );
      const logDir = path.join(stageRoot, 'vscode-logs', 'unit-sanitized', host.phase);
      fs.mkdirSync(logDir, { recursive: true });
      fs.writeFileSync(path.join(logDir, 'profile-log-index.md'), `Phase: ${host.phase}\n`);
    }
    const checkpoints = [
      'workspace-regeneration-baseline',
      ...modelNames
        .slice(0, 3)
        .flatMap((name) =>
          ['before-yes', 'before-overwrite-yes', 'after-yes', 'reopened'].map((suffix) => `workspace-regeneration-${name}-${suffix}`)
        ),
      ...modelNames.slice(3).flatMap((name) => ['after-repair', 'reopened'].map((suffix) => `workspace-regeneration-${name}-${suffix}`)),
    ];
    for (const checkpoint of checkpoints) {
      fs.writeFileSync(path.join(stageRoot, 'screenshots', `${checkpoint}.png`), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]));
      fs.writeFileSync(
        path.join(stageRoot, 'screenshots', `${checkpoint}.json`),
        JSON.stringify({
          checkpoint,
          classification: 'evidence',
          verdict: 'accepted',
          target: { owner: 'workbench', opaqueTargetId: 'unit-target', opaqueFrameId: 'unit-frame', generation: 1 },
          timing: { samples: 2, captureAttempts: 1 },
          events: [{ name: 'accepted', attempt: 1, generation: 1 }],
        })
      );
    }
    assertWorkspaceArtifactRegenerationEvidence(stageContext, stageResult);
    assert.throws(
      () => assertWorkspaceArtifactRegenerationEvidence(stageContext, stageResult, [new Error('required collection failed')]),
      /required collection failed/
    );
    const runnerSource = fs.readFileSync(runner, 'utf8');
    assertRequiredEvidencePrecedesCleanup(runnerSource);
    const profileCollectionBlock = `${profileCollectionStatement}
        ${profileReceiptValidationStatement}`;
    const cleanupStatement =
      'await cleanupDeferredWorkspaceAfterCancel(deferredWorkspaceParent, childEnv, cancelResult || regenerationResult)';
    assert.throws(
      () =>
        assertRequiredEvidencePrecedesCleanup(
          runnerSource.replace(profileCollectionBlock, '').replace(cleanupStatement, `${cleanupStatement};\n${profileCollectionBlock}`)
        ),
      /Required profile collection must precede deletion/,
      'The order oracle must reject profile collection after owned workspace deletion'
    );
    assert.throws(
      () =>
        assertRequiredEvidencePrecedesCleanup(
          runnerSource.replace(profileCollectionStatement, 'const profileDiagnostics = collectVscodeProfileLogs(label, profileLogEnv);')
        ),
      /artifact-bound diagnostics collector/,
      'The order oracle must reject bypassing artifact-bound receipts through the old profile log collector'
    );
    assert.throws(
      () =>
        assertRequiredEvidencePrecedesCleanup(
          runnerSource.replace(
            profileCollectorBinding,
            'collectProfileDiagnostics = ({ lifecycleInvocation }) => ({ artifactPath: lifecycleInvocation }),'
          )
        ),
      /artifact-bound diagnostics collector/,
      'The order oracle must reject a self-attested replacement for the production profile diagnostics collector'
    );
    checks++;
    const completeTerminal = reporting._test.publishRegenerationStageEvidence(stageContext, stageResult, protocolPhases, ownedCleanup);
    const canonicalPaths = reporting._test.getDirectRegenerationEvidencePaths();
    assert.strictEqual(path.basename(canonicalPaths.terminalResultPath), 'workspaceArtifactRegeneration.terminal-result.json');
    assert.strictEqual(path.basename(path.dirname(canonicalPaths.terminalResultPath)), 'results');
    assert.strictEqual(path.basename(path.dirname(path.dirname(canonicalPaths.terminalResultPath))), '.vscode-test');
    const modeledDirectPaths = {
      terminalResultPath: path.join(reportRoot, 'canonical-model.terminal-result.json'),
      cleanupLedgerPath: path.join(reportRoot, 'canonical-model.cleanup-ledger.json'),
    };
    reporting._test.writeDirectRegenerationEvidence(stageContext, completeTerminal, ownedCleanup, modeledDirectPaths);
    const requiredTerminal: {
      suiteId: string;
      complete: boolean;
      lifecycleFinalized: boolean;
      exitCode: number | null;
      signal: string | null;
      cleanupVerified: boolean;
      diagnosticsError: string;
      phaseCompleteness: boolean;
      expectedPhaseIds: string[];
      observedPhaseIds: string[];
      missingPhaseIds: string[];
      unexpectedPhaseIds: string[];
      duplicatePhaseIds: string[];
      blockedPhaseIds: string[];
      phaseResults: unknown[];
      originalProcessClosureVerified: boolean;
      processClosureProof: string;
    } = JSON.parse(fs.readFileSync(modeledDirectPaths.terminalResultPath, 'utf8'));
    assert.strictEqual(requiredTerminal.suiteId, 'workspaceArtifactRegeneration');
    assert.strictEqual(requiredTerminal.complete, true);
    assert.strictEqual(requiredTerminal.lifecycleFinalized, true);
    assert.strictEqual(requiredTerminal.exitCode, 0);
    assert.strictEqual(requiredTerminal.signal, null);
    assert.strictEqual(requiredTerminal.cleanupVerified, true);
    assert.strictEqual(requiredTerminal.diagnosticsError, '');
    assert.strictEqual(requiredTerminal.phaseCompleteness, true);
    assert.deepStrictEqual(requiredTerminal.expectedPhaseIds, regenerationPhaseIds);
    assert.deepStrictEqual(requiredTerminal.observedPhaseIds, regenerationPhaseIds);
    for (const name of ['missingPhaseIds', 'unexpectedPhaseIds', 'duplicatePhaseIds', 'blockedPhaseIds'] as const) {
      assert.deepStrictEqual(requiredTerminal[name], []);
    }
    assert.strictEqual(requiredTerminal.phaseResults.length, 14);
    assert.strictEqual(
      requiredTerminal.originalProcessClosureVerified,
      false,
      'Ordinary Code exit and removed owned root do not prove retained-original process closure'
    );
    assert.strictEqual(requiredTerminal.processClosureProof, 'original-identities-unverified');
    reporting._test.writeDirectRegenerationEvidence(
      stageContext,
      {
        ...requiredTerminal,
        invocation: binding.invocation,
        identity: binding.identity,
        originalProcessClosureVerified: true,
        processClosureProof: 'retained-original-identities',
      },
      { ...ownedCleanup, retainedOriginalIdentitiesVerified: true },
      modeledDirectPaths
    );
    const untrustedProof: { originalProcessClosureVerified: boolean; processClosureProof: string } = JSON.parse(
      fs.readFileSync(modeledDirectPaths.terminalResultPath, 'utf8')
    );
    assert.strictEqual(
      untrustedProof.originalProcessClosureVerified,
      false,
      'Callee-supplied models must not become original-identity proof'
    );
    assert.strictEqual(untrustedProof.processClosureProof, 'original-identities-unverified');
    // Reset a previous green before any creating-host admission/launch can fail.
    reporting._test.beginDirectRegenerationEvidence({ ...stageContext, invocation: 'new-scope' }, modeledDirectPaths);
    const pending: { complete: boolean; lifecycleFinalized: boolean; invocation: string } = JSON.parse(
      fs.readFileSync(modeledDirectPaths.terminalResultPath, 'utf8')
    );
    assert.strictEqual(pending.complete, false);
    assert.strictEqual(pending.lifecycleFinalized, false);
    assert.strictEqual(pending.invocation, 'new-scope');
    assert.throws(() =>
      reporting._test.writeDirectRegenerationEvidence(
        stageContext,
        completeTerminal,
        { ...ownedCleanup, verified: false },
        modeledDirectPaths
      )
    );
    assert.throws(() =>
      reporting._test.writeDirectRegenerationEvidence(
        stageContext,
        { ...requiredTerminal, invocation: 'stale' },
        ownedCleanup,
        modeledDirectPaths
      )
    );
    const incomplete = reporting._test.publishRegenerationStageEvidence(
      stageContext,
      stageResult,
      protocolPhases.slice(0, 1),
      ownedCleanup
    );
    reporting._test.writeDirectRegenerationEvidence(stageContext, incomplete, ownedCleanup, modeledDirectPaths);
    const failedCanonical: { complete: boolean; phaseCompleteness: boolean; diagnosticsError: string; missingPhaseIds: string[] } =
      JSON.parse(fs.readFileSync(modeledDirectPaths.terminalResultPath, 'utf8'));
    assert.strictEqual(failedCanonical.complete, false);
    assert.strictEqual(failedCanonical.phaseCompleteness, false);
    assert.ok(failedCanonical.diagnosticsError);
    assert.strictEqual(failedCanonical.missingPhaseIds.length, 13, 'A passing wizard is not a finalized lifecycle');
    reporting._test.publishRegenerationStageEvidence(stageContext, stageResult, protocolPhases, ownedCleanup);
    checks++;
    assert.ok(
      !fs.readFileSync(path.join(stageRoot, 'code.log'), 'utf8').includes('unit-secret'),
      'Only sanitized code.log may be archived'
    );
    assert.ok(fs.readFileSync(path.join(stageRoot, 'code.log'), 'utf8').includes('<redacted>'));
    const safePromptObservations = fs.readFileSync(path.join(stageRoot, 'prompt-observations.jsonl'), 'utf8');
    assert.ok(!safePromptObservations.includes('unit-secret'), 'Prompt observations must be recursively redacted before staging');
    assert.ok(safePromptObservations.includes('<redacted>'));
    // Stage validation must work from the archive alone, without the original
    // raw profiles or runtime caches, even if consumer phase paths were set.
    fs.renameSync(dependencyRoot, `${dependencyRoot}-not-archived`);
    fs.renameSync(path.dirname(sourceSettingsPath), `${path.dirname(sourceSettingsPath)}-not-archived`);
    try {
      reporting._test.assertRegenerationStageEvidence(stageRoot, binding.identity);
    } finally {
      fs.renameSync(`${dependencyRoot}-not-archived`, dependencyRoot);
      fs.renameSync(`${path.dirname(sourceSettingsPath)}-not-archived`, path.dirname(sourceSettingsPath));
    }
    assert.throws(
      () => reporting._test.assertRegenerationStageEvidence(stageRoot, { ...binding.identity, job: 'wrong' }),
      /Wrong current job/
    );
    for (const phases of [protocolPhases.slice(0, 1), protocolPhases.slice(0, -1), [...protocolPhases].reverse()]) {
      reporting._test.publishRegenerationStageEvidence(stageContext, stageResult, phases, ownedCleanup);
      assert.throws(() => reporting._test.assertRegenerationStageEvidence(stageRoot, binding.identity));
    }
    reporting._test.publishRegenerationStageEvidence(stageContext, stageResult, protocolPhases, {
      ...ownedCleanup,
      verified: false,
      action: 'preserved',
    });
    assert.throws(() => reporting._test.assertRegenerationStageEvidence(stageRoot, binding.identity));
    reporting._test.publishRegenerationStageEvidence(stageContext, stageResult, protocolPhases, ownedCleanup);
    fs.unlinkSync(path.join(stageRoot, 'screenshots', 'workspace-regeneration-vscode-single-before-overwrite-yes.png'));
    assert.throws(() => reporting._test.assertRegenerationStageEvidence(stageRoot, binding.identity), /ENOENT/);
    checks++;

    const nativeHostSource = fs.readFileSync(
      path.resolve(__dirname, '..', '..', '..', 'src', 'test', 'e2e', 'workspaceArtifactRegeneration.test.ts'),
      'utf8'
    );
    const sharedPromptSource = fs.readFileSync(
      path.resolve(__dirname, '..', '..', '..', 'src', 'test', 'e2e', 'workbenchPrompts.ts'),
      'utf8'
    );
    const sharedWorkbenchSource = fs.readFileSync(
      path.resolve(__dirname, '..', '..', '..', 'src', 'test', 'e2e', 'workbenchCdpActions.ts'),
      'utf8'
    );
    const spawnIndex = nativeHostSource.indexOf('const child = spawn(');
    const discoverPortIndex = nativeHostSource.indexOf('const cdpPort = await waitForDevToolsActivePort(profile, admissionDeadline)');
    assert.ok(
      spawnIndex >= 0 &&
        discoverPortIndex > spawnIndex &&
        nativeHostSource.includes('? phase.deadline - regenerationPromptInteractionTimeoutMs - regenerationPostAdmissionSetupTimeoutMs') &&
        nativeHostSource.includes('setTimeout(resolve, regenerationPostAdmissionSetupTimeoutMs)') &&
        nativeHostSource.includes("'--remote-debugging-port=0'") &&
        nativeHostSource.includes('process.env.LA_E2E_CLI_REMOTE_DEBUGGING_PORT = String(cdpPort)'),
      'Every regeneration host must discover the exact launched profile CDP port without a released-port collision window'
    );
    assert.ok(
      !nativeHostSource.includes('await revealRetainedWorkbenchNotifications(') &&
        nativeHostSource.includes('activateRetainedRegenerationInitialization({') &&
        nativeHostSource.includes('activateRetained: async (expectedTimeOrigin) =>') &&
        !nativeHostSource.includes('diagnostics || requiresRetainedActivationAuthority') &&
        nativeHostSource.includes('const admittedDocument = await admittedDocumentPromise') &&
        nativeHostSource.includes("send('Page.getFrameTree'") &&
        nativeHostSource.includes('const expectation = { workspaceFilePath, rootPaths: [appDir] }') &&
        nativeHostSource.includes('pinPhysicalWorkspacePaths(expectation)') &&
        nativeHostSource.includes('createPreInputRegenerationEvaluateReader({') &&
        !nativeHostSource.includes('const [containers, ownership] = await Promise.all([') &&
        nativeHostSource.includes('Regeneration foreground prompt DOM observation failed') &&
        nativeHostSource.includes('Regeneration workbench ownership observation failed') &&
        nativeHostSource.includes('if (retryUsed || !isPreInputRegenerationEvaluateTimeout(error, options.input))') &&
        nativeHostSource.includes('retryUsed = true') &&
        nativeHostSource.includes('assertRegenerationWorkbenchContinuity({') &&
        nativeHostSource.includes('physicalWorkspacePaths(physical, options.expectation, options.pinnedPaths)') &&
        nativeHostSource.includes('options.cdp.contextGeneration === options.expectedContextGeneration') &&
        nativeHostSource.includes('options.admittedDocument.invalidated === false') &&
        nativeHostSource.includes('captureRegenerationEvidence(cdp, context, phase, `workspace-regeneration-${entry.name}-before-yes`)') &&
        nativeHostSource.includes('regenerationForegroundPromptDomScript') &&
        nativeHostSource.includes('readRegularWorkbenchOwnership(cdp, expectation)') &&
        nativeHostSource.includes('ready: ownership.shellOwned') &&
        nativeHostSource.includes('connectToOwnedRegularWorkbench({') &&
        sharedPromptSource.includes('Array.from(new Set(containers.flatMap(container =>') &&
        sharedPromptSource.includes("options[0].scrollIntoView({ block: 'center', inline: 'center' })") &&
        !sharedPromptSource.includes('semanticContainer') &&
        !sharedPromptSource.includes('retained:') &&
        nativeHostSource.includes('revealBlocked: () =>') &&
        nativeHostSource.includes('promptObservation !== previousPromptObservation') &&
        sharedWorkbenchSource.includes('waitForRegularWorkbenchShell(') &&
        sharedWorkbenchSource.includes('const client = boundedCdp(cdp, options.deadline)') &&
        nativeHostSource.indexOf("JSON.parse(fs.readFileSync(path.join(workspaceDir, name), 'utf8'))") >
          nativeHostSource.indexOf('after = await waitForStableFiles(') &&
        !sharedWorkbenchSource.includes('const client = boundedCdp(cdp, connectionDeadline)'),
      'The exact owned workspace must keep foreground prompt handling primary and use only the physically fenced retained fallback'
    );
    checks++;
    console.log(`[workspace-regeneration-unit] ${checks} focused contract groups passed; no VS Code/runtime/native coverage claimed.`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function initializationPrompt(appDir: string): WorkbenchPromptContainer {
  return {
    kind: 'notification',
    text: `Detected an Azure Logic App project "${appDir}" that may have been created outside of VS Code or is missing configuration files. Initialize for optimal use with VS Code?`,
    buttons: [{ text: 'Yes', point: { x: 10, y: 20 } }],
    rows: [],
  };
}

function fakeClock() {
  let now = 0;
  return {
    now: () => now,
    advance: (elapsedMs: number) => {
      now += elapsedMs;
    },
    poll: async (remainingMs: number) => {
      now += Math.min(1000, remainingMs);
    },
  };
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
