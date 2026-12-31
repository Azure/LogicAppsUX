import * as fs from 'node:fs';
import * as path from 'node:path';
import { operationDiagnostics as trace } from './operationDiagnostics';
import {
  assertNextButtonEnabled,
  enterFieldValue,
  getPageText,
  selectDropdownOption,
  selectRadioOption,
  setCheckboxOption,
  type CdpEvaluator,
} from './cdpFormHelpers';
import {
  activeWebview,
  assertProjectSetupForm,
  boundedCdp,
  clickText,
  folderCreateNewProject,
  poll,
  readWorkbench,
  waitForProjectWizardClosed,
  type FolderMenuCheckpoint,
  type WorkbenchState,
} from './workspaceMultiRootWorkbench';
import { normalizeFsPath } from './testUtils';

export const multiRootProjectWizardText = ['Create project', 'Projects to include', 'Logic App', 'Custom Code', 'Data Map'];

export function resolveCreatedProjectPath(workspaceFilePath: string, projectName: string): string {
  return path.join(path.dirname(workspaceFilePath), projectName);
}

const requiredLogicAppFiles = ['host.json', 'local.settings.json', '.vscode/launch.json', 'main/workflow.json'];

export function isCreatedProjectMaterialized(workspaceFilePath: string, folder: string): boolean {
  try {
    const workspace: { folders?: Array<{ path?: unknown }> } = JSON.parse(fs.readFileSync(workspaceFilePath, 'utf8'));
    const expected = normalizeFsPath(path.resolve(folder));
    const matches = (workspace.folders ?? []).filter(
      (entry) => typeof entry.path === 'string' && normalizeFsPath(path.resolve(path.dirname(workspaceFilePath), entry.path)) === expected
    );
    return matches.length === 1 && requiredLogicAppFiles.every((file) => fs.existsSync(path.join(folder, file)));
  } catch {
    return false;
  }
}

export async function waitForCreatedProjectMaterialization(workspaceFilePath: string, folder: string, deadline: number): Promise<void> {
  await poll(async () => isCreatedProjectMaterialized(workspaceFilePath, folder), Boolean, deadline, {
    operation: 'multi-root-project-materialization',
  });
}

export function shouldRetryProjectWizardOpen(error: unknown, state: WorkbenchState): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return (
    /CDP connection deadline exceeded|Workbench action deadline exhausted/.test(message) &&
    state.activatingExtensions &&
    !state.activeTabs.some((tab) => tab === 'Add new project' || tab.startsWith('Add new project '))
  );
}

// UI stage only. Both the protected full family and the local diagnostic use
// this exact native context-menu/form/disposal path. No runtime collection,
// reload, debugger, evidence admission or process observation belongs here.
export async function addWorkspaceMultiRootProjects(
  workbench: CdpEvaluator,
  workspace: { wsFilePath: string; appDir: string },
  deadline: number,
  checkpoint: (name: string, stage: FolderMenuCheckpoint | 'wizard-closed') => Promise<void>
): Promise<string[]> {
  const createdRoots = [fs.realpathSync(workspace.appDir)];
  for (const name of ['multiroot-second', 'multiroot-third']) {
    const phase = Math.min(deadline, Date.now() + 120000);
    let folderInvocation = await folderCreateNewProject(workbench, createdRoots[0], phase, {
      workspaceFilePath: workspace.wsFilePath,
      checkpoint: (stage) => checkpoint(name, stage),
    });
    const connectWizard = (connectionDeadline: number) =>
      activeWebview(
        workbench,
        'Add new project',
        multiRootProjectWizardText,
        connectionDeadline,
        undefined,
        assertProjectSetupForm,
        folderInvocation.ownerHost
      );
    let wizardConnection: Awaited<ReturnType<typeof connectWizard>>;
    try {
      wizardConnection = await connectWizard(Math.min(phase, Date.now() + 15000));
    } catch (error) {
      const state = await readWorkbench(boundedCdp(workbench, phase));
      if (!shouldRetryProjectWizardOpen(error, state)) {
        throw error;
      }
      trace.emit('multi-root-project-wizard-retry', 'sample', {
        state: {
          activatingExtensions: state.activatingExtensions,
          activeTabs: state.activeTabs,
          visibleWebviewCount: state.visibleWebviews.length,
        },
        error,
      });
      folderInvocation = await folderCreateNewProject(workbench, createdRoots[0], phase, {
        workspaceFilePath: workspace.wsFilePath,
        checkpoint: async () => undefined,
      });
      wizardConnection = await connectWizard(phase);
    }
    const { cdp: wizard, contextId } = wizardConnection;
    try {
      const bounded = boundedCdp(wizard, phase);
      let lastFormState: unknown;
      const form: CdpEvaluator = {
        async evaluate<T>(context: number | undefined, expression: string, options?: Parameters<CdpEvaluator['evaluate']>[2]) {
          const result = await bounded.evaluate<T>(context, expression, options);
          lastFormState = result;
          trace.emit('multi-root-form-state', 'end', { state: result });
          return result; // No new DOM read, retry or expression mutation.
        },
        send(method, params, options) {
          const operation =
            method === 'Input.dispatchKeyEvent'
              ? 'multi-root-key-input'
              : method === 'Input.dispatchMouseEvent'
                ? 'multi-root-pointer-input'
                : method === 'Input.insertText'
                  ? 'multi-root-text-input'
                  : 'multi-root-cdp-send';
          return trace.run(operation, () => bounded.send(method, params, options));
        },
      };
      const observeFormOperation = async (operation: string, body: () => Promise<void>) => {
        const span = trace.start(operation);
        try {
          await body();
          span.end({ lastState: lastFormState });
        } catch (error) {
          span.fail(error, { lastState: lastFormState });
          throw error;
        }
      };
      await setCheckboxOption(form, contextId, 'Logic App', true);
      await setCheckboxOption(form, contextId, 'Custom Code', false);
      await setCheckboxOption(form, contextId, 'Data Map', false);
      await clickText(form, 'button', 'Next: Logic App', phase, contextId);
      await selectRadioOption(form, contextId, 'Codeless');
      await enterFieldValue(form, contextId, 'Logic App project name', name);
      await observeFormOperation('multi-root-workflow-type-select', () =>
        selectDropdownOption(form, contextId, 'Workflow type', 'Stateful')
      );
      await enterFieldValue(form, contextId, 'Workflow name', 'main');
      await observeFormOperation('multi-root-next-enabled', () =>
        assertNextButtonEnabled(form, contextId, 'multi-root folder Create New Project')
      );
      await clickText(form, 'button', 'Next: Review', phase, contextId);
      await poll(
        () => getPageText(form, contextId),
        (text) => /Review and create/i.test(text) && text.includes(name) && text.includes('main') && text.includes('Stateful'),
        phase
      );
      await clickText(form, 'button', 'Create project', phase, contextId);
      await waitForProjectWizardClosed(workbench, wizard.targetUrl, phase, folderInvocation.preexistingProjectTabCount);
    } finally {
      wizard.dispose();
    }
    const folder = resolveCreatedProjectPath(workspace.wsFilePath, name);
    await waitForCreatedProjectMaterialization(workspace.wsFilePath, folder, phase);
    createdRoots.push(fs.realpathSync(folder));
    await checkpoint(name, 'wizard-closed');
  }
  return createdRoots;
}
