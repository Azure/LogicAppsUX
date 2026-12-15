import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { addWorkspaceMultiRootProjects } from './workspaceMultiRootProjectUi';
import { captureCdpScreenshot } from './screenshot';
import { remainingBudget } from './workspaceMultiRootCollector';
import { observeFuncPopulation } from './workspaceMultiRootPopulationDiagnostics';
import type { MultiRootBootstrapAttestation } from './workspaceMultiRootBootstrap';
import { connectToOwnedRegularWorkbench, ensureRegularWorkbenchExplorer, reloadOwnedRegularWorkbench } from './workbenchCdpActions';
import {
  activeWebview,
  assertMapper,
  assertSequentialDebug,
  boundedCdp,
  clickText,
  command,
  debugEvents,
  folderCreateNewProject,
  poll,
  readDebugContinuationState,
  readLogicAppRoots,
  readWorkbench,
  readQuickInputState,
  selectFolderDebugConfiguration,
  waitForActivatedMultiRootRuntime,
  waitForMultiRootDebugStart,
  waitForProjectWizardClosed,
} from './workspaceMultiRootWorkbench';
import { normalizeFsPath } from './testUtils';
import { setOperationDiagnosticScope } from './operationDiagnostics';
import { createMultiRootAzureSetup } from './workspaceMultiRootAzure';
import { readDesignTimeOwners } from './workspaceMultiRootOwnership';
import { flagUnexpectedWorkbenchPrompt } from './workbenchPrompts';
import { assertNextButtonEnabled, enterFieldValue, getPageText } from './cdpFormHelpers';

export interface MultiRootWorkspace {
  wsFilePath: string;
  appDir: string;
}

export interface MultiRootOptions {
  designTimeFile: string;
  nativeInvocation: string;
  workspace: MultiRootWorkspace;
  eventsFile: string;
  funcExecutable: string;
  funcSha256: string;
  bootstrap: MultiRootBootstrapAttestation;
  deadline: number;
}

const normalizePhysicalPath = (value: string): string => normalizeFsPath(fs.realpathSync.native(value));

// Executed by the official CLI runner's supplementary regular-window route.
// The observer lives outside the extension host: real Reload Window cannot
// silently end/restart the test and manufacture a fresh-window substitute.
export async function runWorkspaceMultiRootUi(options: MultiRootOptions) {
  setOperationDiagnosticScope({
    suite: 'workspaceMultiRoot',
    phase: 'regular-workbench-reopen',
    nativeInvocation: options.nativeInvocation,
  });
  assert.equal(process.env.LA_E2E_CLI_MULTI_ROOT_ISOLATED, '1', 'Native multi-root UI requires an isolated consumer');
  const { workspace, deadline } = options;
  const ownership = {
    workspaceFilePath: workspace.wsFilePath,
    rootPaths: [workspace.appDir],
  };
  const ownedWorkbench = await connectToOwnedRegularWorkbench({
    expectation: ownership,
    deadline,
    connectionTimeoutMs: Math.min(15000, remainingBudget(deadline)),
  });
  const { cdp } = ownedWorkbench;
  const workbench = boundedCdp(cdp, deadline);
  const phaseDeadline = (budgetMs: number) => Math.min(deadline, Date.now() + budgetMs);
  const capture = async (name: string) => {
    const file = await captureCdpScreenshot(cdp, name, {
      classification: 'evidence',
      expectation: { kind: 'workbenchShell', label: name },
      timeoutMs: Math.min(5000, remainingBudget(deadline)),
      deadlineMs: Math.min(deadline, Date.now() + 5000),
    });
    assert.ok(file && fs.existsSync(file), 'Required multi-root workbench evidence was not captured');
    return file;
  };
  try {
    const initialWindow = ownedWorkbench.state;
    const originalActivation = await poll(
      async () => {
        if (!fs.existsSync(options.eventsFile)) {
          return undefined;
        }
        return debugEvents(options.eventsFile)
          .filter((event) => event.kind === 'activation')
          .find((event) => event.roots?.length === 1 && normalizePhysicalPath(event.roots[0]) === normalizePhysicalPath(workspace.appDir));
      },
      Boolean,
      phaseDeadline(30000)
    );
    assert.ok(originalActivation?.boot, 'The exact original workspace extension-host activation is required before Explorer actions');
    const originalBoot = originalActivation.boot;
    await waitForActivatedMultiRootRuntime(() => debugEvents(options.eventsFile), originalBoot, options.bootstrap, phaseDeadline(30000));
    await ensureRegularWorkbenchExplorer(workbench, ownership, phaseDeadline(30000));

    // Three example roots, matching the source fixture shape. No extra app-type
    // matrix and no maximum of three in the collector, root loader or debug contract.
    const createdRoots = await addWorkspaceMultiRootProjects(workbench, workspace, deadline, async (name, stage) => {
      if (stage !== 'wizard-closed') {
        const label = `workspace-multi-root-${name}-${stage}`;
        // Add diagnostic attachments, not undeclared ordered evidence or
        // entries in the family's strict roots.length + 3 acceptance array.
        // Use the original connection and a fresh bounded diagnostic budget:
        // the action's deadline may already be exhausted.
        await captureCdpScreenshot(cdp, label, {
          classification: 'diagnostic',
          expectation: { kind: 'diagnostic', label, reason: `Explorer folder context-menu ${stage}` },
          timeoutMs: 5000,
          deadlineMs: Math.min(deadline, Date.now() + 5000),
        });
      }
    });
    const roots = readLogicAppRoots(workspace.wsFilePath, createdRoots);
    const parentFuncIgnore = fs.readFileSync(path.join(workspace.appDir, '.funcignore'), 'utf8');
    for (const nestedRoot of roots.filter((root) => path.dirname(root) === workspace.appDir)) {
      assert.match(
        parentFuncIgnore,
        new RegExp(`(^|\\r?\\n)${path.basename(nestedRoot).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/(\\r?\\n|$)`),
        `Parent Functions host must exclude nested Logic App root "${path.basename(nestedRoot)}"`
      );
    }
    declareOrderedRootEvidence(roots.map((root) => path.basename(root)));
    await ensureRegularWorkbenchExplorer(
      workbench,
      {
        workspaceFilePath: workspace.wsFilePath,
        rootPaths: roots,
      },
      phaseDeadline(30000)
    );
    const screenshots = [await capture('workspace-multi-root-created')];
    const reload = await reloadOwnedRegularWorkbench(
      cdp,
      {
        workspaceFilePath: workspace.wsFilePath,
        rootPaths: roots,
      },
      phaseDeadline(60000)
    );
    const activation = await poll(
      async () =>
        debugEvents(options.eventsFile)
          .filter((event) => event.kind === 'activation')
          .at(-1),
      (event) => !!event && event.boot !== originalBoot,
      phaseDeadline(30000)
    );
    assert.ok(activation?.roots);
    const runtime = await waitForActivatedMultiRootRuntime(
      () => debugEvents(options.eventsFile),
      activation.boot,
      options.bootstrap,
      phaseDeadline(30000)
    );
    assert.deepEqual(
      activation.roots
        .filter((root) => fs.existsSync(path.join(root, 'host.json')))
        .map(normalizePhysicalPath)
        .sort(),
      roots.map(normalizePhysicalPath).sort(),
      'Fresh extension-host workspace roots differ from the complete generated Logic App population'
    );
    assert.deepEqual(readLogicAppRoots(workspace.wsFilePath, createdRoots), roots, 'Reload changed the count denominator');
    assert.ok(
      Number.isSafeInteger(activation.hostPid) && activation.hostPid! > 0 && /^[a-f0-9]{64}$/.test(activation.hostBirthSha256 || ''),
      'Current activation native birth is required'
    );
    const worker = options.bootstrap.binary.worker;
    assert.ok(worker, 'Actual bootstrap must attest the in-proc worker role');
    const population = await observeFuncPopulation(
      {
        logicAppCount: roots.length,
        binary: options.bootstrap.binary,
        worker,
        owners: () =>
          readDesignTimeOwners(options.designTimeFile, {
            hostPid: activation.hostPid!,
            hostBirthSha256: activation.hostBirthSha256!,
            source: options.bootstrap.identity.source,
            run: options.bootstrap.identity.run,
            invocation: options.nativeInvocation,
            roots,
          }),
        deadline: phaseDeadline(90000),
      },
      {
        file: path.join(path.dirname(options.eventsFile), 'population-observations.jsonl'),
        bootstrap: options.bootstrap,
        workspaceFile: workspace.wsFilePath,
        roots,
      }
    );
    assert.deepEqual(
      readLogicAppRoots(workspace.wsFilePath, createdRoots),
      roots,
      'Logic App denominator changed during population collection'
    );
    screenshots.push(await capture('workspace-multi-root-reloaded'));

    const azureSetup = await createMultiRootAzureSetup(options.deadline);
    for (const [rootIndex, folder] of roots.entries()) {
      // Creation has its own bounded stream. Keep the later real debug input
      // and final pending prompt observable without increasing either cap.
      setOperationDiagnosticScope({
        suite: 'workspaceMultiRoot',
        phase: `regular-workbench-debug-root-${rootIndex + 1}`,
        nativeInvocation: options.nativeInvocation,
      });
      const phase = phaseDeadline(180000);
      const launch: { configurations: { name: string; type: string; request: string }[] } = JSON.parse(
        fs.readFileSync(path.join(folder, '.vscode/launch.json'), 'utf8')
      );
      const configs = launch.configurations.filter((config) => config.request === 'attach' || config.request === 'launch');
      assert.equal(configs.length, 1, 'A unique generated Logic App debug configuration is required');
      const config = configs[0];
      assert.ok(
        !debugEvents(options.eventsFile).some(
          (event) =>
            event.kind === 'started' &&
            typeof event.folder === 'string' &&
            normalizePhysicalPath(event.folder) === normalizePhysicalPath(folder)
        ),
        'Duplicate debug request'
      );
      await command(workbench, 'Debug: Select and Start Debugging', phase);
      await selectFolderDebugConfiguration(workbench, { workspaceFilePath: workspace.wsFilePath, folder, name: config.name }, phase);
      let debugState: Awaited<ReturnType<typeof waitForMultiRootDebugStart>>;
      try {
        debugState = await waitForMultiRootDebugStart({
          folder,
          deadline: phase,
          handlePrompt: () => azureSetup.handle(workbench, folder, phase),
          readEvents: () => debugEvents(options.eventsFile),
          // Secondary UI observations never substitute for the recorder's
          // real start event or mask a recorder/read failure.
          readQuickInput: () => readQuickInputState(workbench).catch(() => undefined),
          readContinuation: () => readDebugContinuationState(workbench).catch(() => undefined),
        });
      } catch (error) {
        const label = `workspace-multi-root-debug-root-${String(rootIndex + 1).padStart(2, '0')}-failure`;
        await captureCdpScreenshot(cdp, label, {
          classification: 'diagnostic',
          expectation: { kind: 'diagnostic', label, reason: 'Debug continuation did not emit an exact-root debug session' },
          timeoutMs: 5000,
          deadlineMs: Math.min(deadline, Date.now() + 5000),
        }).catch(() => undefined);
        throw error;
      }
      const started = debugState.events;
      assert.equal(started.length, 1);
      assert.equal(started[0].boot, activation.boot, 'Debug evidence came from a replaced extension host');
      assert.equal(started[0].name, config.name);
      assert.equal(started[0].type, config.type);
      azureSetup.assertSaved(folder);
      await poll(
        () => readWorkbench(workbench),
        (state) => state.debugToolbar,
        phase
      );
      screenshots.push(await capture(`workspace-multi-root-debug-root-${String(rootIndex + 1).padStart(2, '0')}`));
      await command(workbench, 'Debug: Stop', phase);
      await poll(
        async () => debugEvents(options.eventsFile).some((event) => event.kind === 'terminated' && event.id === started[0].id),
        Boolean,
        phase
      );
      await poll(
        () => readWorkbench(workbench),
        (state) => !state.debugToolbar,
        phase
      );
    }

    const events = debugEvents(options.eventsFile);
    assertSequentialDebug(events, roots);

    const mapperPhase = phaseDeadline(120000);
    setOperationDiagnosticScope({
      suite: 'workspaceMultiRoot',
      phase: 'regular-workbench-mapper',
      nativeInvocation: options.nativeInvocation,
    });
    try {
      await command(workbench, 'View: Close All Editors', mapperPhase);
      const mapName = 'MultiRootMap';
      const mapperProject = 'data-map';
      await folderCreateNewProject(workbench, roots[0], mapperPhase, {
        workspaceFilePath: workspace.wsFilePath,
        commandLabel: 'Add mapper',
        checkpoint: async () => undefined,
      });
      const { cdp: mapperWizard, contextId: wizardContextId } = await activeWebview(
        workbench,
        'Add mapper',
        ['Configure your Data Map', 'Project name', 'Map name'],
        mapperPhase
      );
      try {
        await enterFieldValue(mapperWizard, wizardContextId, 'Project name', mapperProject);
        await enterFieldValue(mapperWizard, wizardContextId, 'Map name', mapName);
        await assertNextButtonEnabled(mapperWizard, wizardContextId, 'Data Map project fields');
        await clickText(mapperWizard, 'button', 'Next: Review', mapperPhase, wizardContextId);
        await poll(
          () => getPageText(mapperWizard, wizardContextId),
          (text) => /Review and create/i.test(text) && text.includes(mapperProject) && text.includes(mapName),
          mapperPhase
        );
        await clickText(mapperWizard, 'button', 'Create project', mapperPhase, wizardContextId);
        await waitForProjectWizardClosed(workbench, mapperWizard.targetUrl, mapperPhase);
      } finally {
        mapperWizard.dispose();
      }
      const { cdp: mapper, contextId } = await activeWebview(
        workbench,
        mapName,
        ['Source Schema', 'Target Schema', 'Functoids'],
        mapperPhase
      );
      try {
        const view = boundedCdp(mapper, mapperPhase);
        const state = await view.evaluate<{ text: string; loaded: boolean }>(
          contextId,
          `({text:document.body.innerText,loaded:document.readyState==='complete' &&
          !!document.querySelector('.schema-title')})`
        );
        assertMapper(state.text, state.loaded);
        screenshots.push(await capture('workspace-multi-root-mapper'));
      } finally {
        mapper.dispose();
      }
    } catch (error) {
      await flagUnexpectedWorkbenchPrompt(workbench, undefined, error);
      throw error;
    }
    remainingBudget(deadline);
    return {
      roots,
      initialWindow: {
        targetId: cdp.targetId,
        targetTitle: cdp.targetTitle,
        targetUrl: cdp.targetUrl,
        state: initialWindow,
        boot: originalBoot,
      },
      reload,
      originalBoot,
      reloadedBoot: activation.boot,
      runtimeResolution: runtime.resolution,
      population,
      events,
      mapperOpened: true,
      screenshots,
    };
  } finally {
    cdp.dispose();
  }
}

function declareOrderedRootEvidence(rootLabels: string[]): void {
  const evidenceDir = process.env.LA_E2E_CLI_EVIDENCE_DIR;
  if (!evidenceDir) {
    throw new Error('workspaceMultiRoot requires LA_E2E_CLI_EVIDENCE_DIR before declaring ordered root evidence');
  }
  const manifestModulePath = path.resolve(__dirname, '..', '..', '..', 'scripts', 'vscode-e2e-evidence-manifest.js');
  const { declareMultiRootEvidenceCheckpoints, manifestFileName } = require(manifestModulePath) as {
    manifestFileName: string;
    declareMultiRootEvidenceCheckpoints: (options: {
      manifestPath: string;
      rootLabels: string[];
      expectedInvocation: string;
    }) => void;
  };
  const expectedInvocation = process.env.LA_E2E_CLI_EVIDENCE_INVOCATION;
  assert.ok(expectedInvocation, 'workspaceMultiRoot ordered evidence requires an invocation identity');
  declareMultiRootEvidenceCheckpoints({
    manifestPath: path.join(path.resolve(evidenceDir), manifestFileName),
    rootLabels,
    expectedInvocation,
  });
}
