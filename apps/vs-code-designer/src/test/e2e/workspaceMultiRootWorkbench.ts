import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { connectToVsCodeCdpByText } from './cdpClient';
import { type CdpEvaluator, type Point, clickPoint, pressKey } from './cdpFormHelpers';
import { remainingBudget } from './workspaceMultiRootCollector';
import type { MultiRootBootstrapAttestation } from './workspaceMultiRootBootstrap';
import { assertFuncRuntimeResolution, type FuncRuntimeResolution } from './workspaceMultiRootLaunch';
import { normalizeFsPath } from './testUtils';
import { operationDiagnostics as trace } from './operationDiagnostics';
import { diagnosticState } from '../../../scripts/e2e-cli-diagnostics';
import {
  boundedCdp,
  clickContextMenuText,
  command as workbenchCommand,
  poll,
  readContextMenuState,
  workbenchVisibleScript as visibleScript,
} from './workbenchCdpActions';

export { boundedCdp, clickText, poll } from './workbenchCdpActions';

// The debug quick-access producer uses a configuration label and a separate
// workspace description. The parenthesized label belongs to the debug toolbar
// dropdown, not to Debug: Select and Start Debugging.
export function readQuickInputState(cdp: CdpEvaluator, expected?: { name: string; workspace: string }) {
  return cdp.evaluate<{
    quickInputVisible: boolean;
    text: string;
    active: boolean;
    activeElement: { tag: string; role: string | null; className: string };
    count: number;
    capped: boolean;
    candidates: Array<{ text: string; workspace: string; enabled: boolean; hitTestable: boolean }>;
    matches: number;
    point: Point | null;
  }>(
    undefined,
    `(() => { ${visibleScript}
      const widgets=Array.from(document.querySelectorAll('.quick-input-widget')).filter(visible);
      const widget=widgets.length===1 ? widgets[0] : null;
      const input=widget?.querySelector('input');
      const rows=widget ? Array.from(widget.querySelectorAll('.quick-input-list .monaco-list-row')).filter(visible) : [];
      const read=row => {
        const label=row.querySelector('.label-name'), description=row.querySelector('.label-description');
        return {text:label ? text(label) : '', workspace:description ? text(description) : '',
          enabled:!row.disabled && row.getAttribute('aria-disabled')!=='true',
          hitTestable:!!point(row)};
      };
      const candidates=rows.map(read);
      const expected=${JSON.stringify(expected)};
      const matches=expected ? rows.filter((row,index) =>
        candidates[index].text===expected.name && candidates[index].workspace===expected.workspace &&
        candidates[index].enabled) : [];
      const active=document.activeElement;
      return {quickInputVisible:!!widget, text:input?.value || '', active:!!input && active===input,
        activeElement:{tag:active?.tagName || '', role:active?.getAttribute('role') || null, className:active?.className || ''},
        count:rows.length, capped:rows.length>12, candidates:candidates.slice(0,12),
        matches:matches.length, point:matches.length===1 ? point(matches[0]) : null};
    })()`,
    { timeoutMs: 500 }
  );
}

// Diagnostics only: retain actual input/focus/candidate boundaries for this
// family without changing shared command selection, input or acceptance.
export async function command(cdp: CdpEvaluator, title: string, deadline: number): Promise<void> {
  const capture = async (operationCode: number, error?: unknown) => {
    try {
      const state = await readQuickInputState(cdp);
      trace.emit('multi-root-text-input', error ? 'failure' : 'sample', { state: { operationCode, text: title, lastState: state }, error });
    } catch {
      // Secondary state capture must not replace the original command error.
    }
  };
  const observed: CdpEvaluator = {
    evaluate: cdp.evaluate.bind(cdp),
    send: async (method, params, options) => {
      if (method === 'Input.insertText') {
        await capture(1);
      }
      const result = await cdp.send(method, params, options);
      if (method === 'Input.insertText') {
        await capture(2);
      }
      return result;
    },
  };
  try {
    await workbenchCommand(observed, title, deadline);
  } catch (error) {
    await capture(3, error);
    throw error;
  }
}

export async function selectFolderDebugConfiguration(
  cdp: CdpEvaluator,
  expected: { workspaceFilePath: string; folder: string; name: string },
  deadline: number
): Promise<void> {
  const file = expected.workspaceFilePath;
  const workspace: { folders: Array<{ path: string; name?: string }> } = JSON.parse(fs.readFileSync(file, 'utf8'));
  const roots = workspace.folders.map((root) => {
    const physical = path.resolve(path.dirname(file), root.path);
    return { physical: normalizePhysicalPath(physical), label: root.name ?? path.basename(physical) };
  });
  const matches = roots.filter((root) => root.physical === normalizePhysicalPath(expected.folder));
  assert.equal(matches.length, 1, 'Debug selection requires the exact persisted physical root');
  assert.equal(new Set(roots.map((root) => root.label)).size, roots.length, 'Ambiguous debug workspace descriptions');
  const state = await poll(
    () => readQuickInputState(cdp, { name: expected.name, workspace: matches[0].label }),
    (state) => state.matches === 1 && state.point !== null,
    deadline,
    { operation: 'multi-root-debug-pick' }
  );
  assert.ok(state.point);
  await clickPoint(cdp, state.point);
}

export interface WorkbenchState {
  timeOrigin: number;
  title: string;
  ready: boolean;
  roots: string[];
  activeTabs: string[];
  visibleWebviews: string[];
  debugToolbar: boolean;
}

export function readWorkbench(cdp: CdpEvaluator): Promise<WorkbenchState> {
  return cdp.evaluate(
    undefined,
    `(() => { ${visibleScript}
      return {timeOrigin:performance.timeOrigin,
        title:document.title,
        ready:document.readyState==='complete' && Array.from(document.querySelectorAll('.monaco-workbench')).some(visible),
        roots:Array.from(document.querySelectorAll('.explorer-folders-view .monaco-list-row[aria-level="1"] .label-name')).filter(visible).map(text),
        activeTabs:Array.from(document.querySelectorAll('[role="tab"][aria-selected="true"]')).filter(visible).map(text),
        visibleWebviews:Array.from(document.querySelectorAll('iframe')).filter(visible).map(e=>e.src),
        debugToolbar:Array.from(document.querySelectorAll('.debug-toolbar')).some(visible)};
    })()`
  );
}

export type FolderMenuCheckpoint = 'root-selected' | 'menu-open' | 'menu-invoked' | 'menu-failure';

async function openContextSubmenu(cdp: CdpEvaluator, label: string, childLabel: string, deadline: number): Promise<void> {
  const parent = await poll(
    () => readContextMenuState(cdp, label),
    (state) => !!state.point,
    deadline,
    { operation: 'context-submenu-parent-ready' }
  );
  assert.ok(parent.point);
  await clickPoint(cdp, parent.point);
  await poll(
    () => readContextMenuState(cdp, childLabel),
    (state) => state.menuCount > 1 && !!state.point,
    deadline,
    { operation: 'context-submenu-child-ready' }
  );
}

export async function folderCreateNewProject(
  cdp: CdpEvaluator,
  folder: string,
  deadline: number,
  options: { workspaceFilePath: string; checkpoint: (stage: FolderMenuCheckpoint) => Promise<void> }
): Promise<void> {
  // Bind presentation to the persisted physical root, including workspace name
  // overrides. A basename match alone must not select a different root.
  const workspace: { folders: Array<{ path: string; name?: string }> } = JSON.parse(fs.readFileSync(options.workspaceFilePath, 'utf8'));
  const roots = workspace.folders.map((root) => ({
    physical: normalizePhysicalPath(path.resolve(path.dirname(options.workspaceFilePath), root.path)),
    label: root.name ?? path.basename(path.resolve(path.dirname(options.workspaceFilePath), root.path)),
  }));
  const matches = roots.filter((root) => root.physical === normalizePhysicalPath(folder));
  assert.equal(matches.length, 1, 'Create Project requires one exact persisted physical workspace root');
  assert.equal(
    new Set(roots.map((root) => root.label)).size,
    roots.length,
    'Ambiguous Explorer root labels cannot identify the exact folder'
  );
  const label = matches[0].label;
  const menuSpan = trace.start('multi-root-folder-create', { text: label, matches: matches.length });
  const expectedLabels = roots.map((root) => root.label).sort();
  const rootState = (reader: CdpEvaluator = cdp) =>
    reader.evaluate<{ point: Point | null; selected: boolean; focused: boolean; roots: string[] }>(
      undefined,
      `(() => { ${visibleScript}
        const rows=Array.from(document.querySelectorAll('.explorer-folders-view .monaco-list-row[aria-level="1"]')).filter(visible);
        const roots=rows.map(e=>text(e.querySelector('.label-name') || e));
        const matches=rows.filter(e=>text(e.querySelector('.label-name') || e)===${JSON.stringify(label)});
        const row=matches.length===1 ? matches[0] : null;
        const list=row?.closest('.monaco-list');
        const focused=!!row && (row.contains(document.activeElement) ||
          (!!list && list.contains(document.activeElement) && list.getAttribute('aria-activedescendant')===row.id));
        return {roots, point:row ? point(row.querySelector('.label-name') || row) : null,
          selected:!!row && row.getAttribute('aria-selected')==='true', focused};
      })()`
    );
  const exactRoots = (actual: string[]) =>
    actual.length === expectedLabels.length && [...actual].sort().every((value, index) => value === expectedLabels[index]);
  try {
    // Do not open an unnecessary palette over an already projected Explorer.
    // Extension announcement webviews can steal its focus before text input.
    // The existing exact-root/hit-test oracle still owns every actual gesture.
    const initial = await rootState();
    if (!initial.point || !exactRoots(initial.roots)) {
      await command(cdp, 'View: Show Explorer', deadline);
    }
    const state = await poll(rootState, (value) => !!value.point && exactRoots(value.roots), deadline, {
      operation: 'explorer-root-match',
      parentOperation: menuSpan.id,
    });
    assert.ok(state.point);
    await clickPoint(cdp, state.point);
    const initialFocusDeadline = Math.min(deadline, Date.now() + 5000);
    const initialFocusCdp = boundedCdp(cdp, initialFocusDeadline);
    let initiallyFocused = false;
    while (Date.now() < initialFocusDeadline) {
      let current: Awaited<ReturnType<typeof rootState>>;
      try {
        current = await rootState(initialFocusCdp);
      } catch (error) {
        if (Date.now() >= initialFocusDeadline) {
          break;
        }
        throw error;
      }
      if (Date.now() > initialFocusDeadline) {
        break;
      }
      if (current.selected && current.focused && exactRoots(current.roots)) {
        initiallyFocused = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, Math.min(100, initialFocusDeadline - Date.now())));
    }
    if (!initiallyFocused) {
      const fresh = await poll(rootState, (value) => !!value.point && exactRoots(value.roots), deadline, {
        operation: 'explorer-root-rematch',
        parentOperation: menuSpan.id,
      });
      assert.ok(fresh.point);
      await clickPoint(cdp, fresh.point);
    }
    await poll(rootState, (value) => value.selected && value.focused && exactRoots(value.roots), deadline, {
      operation: 'explorer-root-focus',
      parentOperation: menuSpan.id,
    });
    await options.checkpoint('root-selected');
    await poll(rootState, (value) => value.selected && value.focused && exactRoots(value.roots), deadline);
    // Monaco List handles ContextMenu on keyup using its focused element as
    // the anchor. This is native UI input, not a command-service substitute.
    await trace.run('explorer-context-menu-dispatch', () => pressKey(cdp, 'ContextMenu', 'ContextMenu', 93), undefined, menuSpan.id);
    await poll(
      () => readContextMenuState(cdp, 'Create Project (New)'),
      (value) => value.menuCount > 0,
      Math.min(deadline, Date.now() + 10000)
    );
    await options.checkpoint('menu-open');
    await openContextSubmenu(cdp, 'Create Project (New)', 'Open wizard', deadline);
    await clickContextMenuText(cdp, 'Open wizard', deadline);
    await options.checkpoint('menu-invoked');
    menuSpan.end();
  } catch (error) {
    menuSpan.fail(error);
    trace.summary('failed', 'unknown');
    // Keep diagnostics best-effort and never replace the original body failure.
    try {
      console.error(
        `[multi-root-folder-menu] ${JSON.stringify({
          root: diagnosticState(await rootState()),
          menu: diagnosticState(await readContextMenuState(cdp, 'Open wizard')),
        })}`
      );
    } catch (diagnosticError) {
      trace.emit('folder-menu-diagnostic', 'failure', { error: diagnosticError });
    }
    try {
      await options.checkpoint('menu-failure');
    } catch (diagnosticError) {
      trace.emit('folder-menu-screenshot', 'failure', { error: diagnosticError });
    }
    throw error;
  }
}

export function assertActiveWebview(state: WorkbenchState, targetUrl: string | undefined, tab: string): void {
  assert.ok(
    state.activeTabs.some((label) => label === tab || label.startsWith(`${tab} `)),
    'Expected active editor, not a discovery command'
  );
  assert.ok(targetUrl, 'Webview owner target is required');
  const owner = new URL(targetUrl).hostname;
  assert.ok(
    state.visibleWebviews.some((url) => new URL(url).hostname === owner),
    'The selected webview must belong to a visible active iframe'
  );
}

export async function activeWebview(
  workbench: CdpEvaluator,
  tab: string,
  texts: string[],
  deadline: number,
  beforePoll?: () => void | Promise<void>,
  acceptForm?: (cdp: CdpEvaluator, contextId: number) => Promise<void>
) {
  const result = await connectToVsCodeCdpByText({
    targetName: tab,
    allTextIncludes: texts,
    timeoutMs: remainingBudget(deadline),
    beforePoll,
    acceptCandidate: async (cdp, contextId) => {
      assertActiveWebview(await readWorkbench(boundedCdp(workbench, deadline)), cdp.targetUrl, tab);
      await acceptForm?.(boundedCdp(cdp, deadline), contextId);
    },
  });
  return result;
}

export async function assertProjectSetupForm(cdp: CdpEvaluator, contextId: number): Promise<void> {
  type ControlCounts = { labels: number; controls: number; enabled: number };
  type FieldCounts = ControlCounts & { fields: number };
  const counts = await cdp.evaluate<{
    standardRadio: ControlCounts;
    logicAppName: FieldCounts;
    workflowName: FieldCounts;
    nextButtons: number;
  }>(
    contextId,
    `(() => { ${visibleScript}
      const labelText = e => text(e).replace(/\\*/g, '').trim();
      const shown = e => visible(e) && !e.closest('[hidden], [aria-hidden="true"], [inert]');
      const enabled = e => shown(e) && !e.disabled && !e.matches(':disabled') && !e.readOnly &&
        !e.closest('[aria-disabled="true"], fieldset[disabled]');
      const radioLabels = e => Array.from(e.labels || []).filter(l => shown(l) && labelText(l) === 'Logic app (Standard)');
      const radios = Array.from(document.querySelectorAll('input[type="radio"]')).filter(e => shown(e) && radioLabels(e).length > 0);
      const fieldCounts = label => {
        const fields = Array.from(document.querySelectorAll('.fui-Field')).filter(field => shown(field) &&
          Array.from(field.querySelectorAll('label')).some(l =>
            l.closest('.fui-Field') === field && shown(l) && labelText(l) === label));
        const labels = fields.flatMap(field => Array.from(field.querySelectorAll('label')).filter(l =>
          l.closest('.fui-Field') === field && shown(l) && labelText(l) === label));
        // Field-scoped discovery matches the existing field helper. Fluent's
        // rendered label need not supply a native input.labels association.
        // Count all real visible text inputs before checking enabled state:
        // one enabled input plus a second disabled input is still ambiguous.
        const controls = fields.flatMap(field => Array.from(field.querySelectorAll('input')).filter(e =>
          e instanceof HTMLInputElement && e.type === 'text' && e.closest('.fui-Field') === field && shown(e)));
        return {fields:fields.length, labels:labels.length, controls:controls.length, enabled:controls.filter(enabled).length};
      };
      return {
        standardRadio:{labels:radios.reduce((count, e) => count + radioLabels(e).length, 0), controls:radios.length, enabled:radios.filter(enabled).length},
        logicAppName:fieldCounts('Logic app name'),
        workflowName:fieldCounts('Workflow name'),
        nextButtons:Array.from(document.querySelectorAll('button')).filter(e => shown(e) && text(e) === 'Next').length
      };
    })()`
  );
  const uniqueEnabledControl = (state: ControlCounts) => state.labels === 1 && state.controls === 1 && state.enabled === 1;
  const uniqueField = (state: FieldCounts) => state.fields === 1 && uniqueEnabledControl(state);
  assert.ok(
    uniqueEnabledControl(counts.standardRadio) &&
      uniqueField(counts.logicAppName) &&
      uniqueField(counts.workflowName) &&
      counts.nextButtons === 1,
    `Create project must expose its own enabled setup controls, not summary text. Counts: ${JSON.stringify(counts)}`
  );
}

export async function waitForProjectWizardClosed(workbench: CdpEvaluator, targetUrl: string | undefined, deadline: number): Promise<void> {
  assert.ok(targetUrl, 'Created project wizard owner is required');
  const owner = new URL(targetUrl).hostname;
  // Generated files precede createHandler completion. The cached panel is only
  // disposed afterwards; another Create Project while it exists just reveals
  // that same review page and does not start a new wizard.
  await poll(
    () =>
      workbench.evaluate<boolean>(
        undefined,
        `(() => { ${visibleScript}
          const ownerPresent = Array.from(document.querySelectorAll('iframe')).some(e => {
            try { return new URL(e.src).hostname === ${JSON.stringify(owner)}; } catch { return false; }
          });
          const tabPresent = Array.from(document.querySelectorAll('[role="tab"]')).some(e =>
            text(e) === 'Create project' || text(e).startsWith('Create project '));
          return !ownerPresent && !tabPresent;
        })()`
      ),
    Boolean,
    deadline
  );
}

const normalizePhysicalPath = (value: string): string => normalizeFsPath(fs.realpathSync.native(value));

export function readLogicAppRoots(workspaceFile: string, expected: string[]): string[] {
  const workspace: { folders: { path: string }[] } = JSON.parse(fs.readFileSync(workspaceFile, 'utf8'));
  assert.ok(Array.isArray(workspace.folders) && workspace.folders.length >= 2, 'Generated multi-root workspace is incomplete');
  const folders = workspace.folders.map((folder) => {
    assert.ok(typeof folder.path === 'string', 'Non-filesystem workspace folder is not admitted');
    return fs.realpathSync.native(path.resolve(path.dirname(workspaceFile), folder.path));
  });
  assert.equal(new Set(folders.map(normalizePhysicalPath)).size, folders.length, 'Duplicate generated workspace root');
  const expectedPhysical = expected.map(normalizePhysicalPath);
  const roots = folders.filter((folder) => {
    const host = fs.existsSync(path.join(folder, 'host.json'));
    const settings = fs.existsSync(path.join(folder, 'local.settings.json'));
    assert.equal(host, settings, 'Incomplete Logic App root; population denominator cannot be trusted');
    if (!host) {
      assert.ok(!expectedPhysical.includes(normalizePhysicalPath(folder)), 'Required Logic App root has no generated host/settings');
      return false; // e.g. wizard-created Artifacts, not a Logic App.
    }
    JSON.parse(fs.readFileSync(path.join(folder, 'host.json'), 'utf8'));
    JSON.parse(fs.readFileSync(path.join(folder, 'local.settings.json'), 'utf8'));
    assert.ok(
      fs.readdirSync(folder).some((child) => fs.existsSync(path.join(folder, child, 'workflow.json'))),
      'Logic App root lacks its wizard-created workflow'
    );
    return true;
  });
  assert.ok(
    expectedPhysical.every((folder) => roots.map(normalizePhysicalPath).includes(folder)),
    'Workspace is missing a created Logic App root'
  );
  assert.ok(roots.length >= 2, 'Multiple Logic Apps are required');
  return roots;
}

export interface DebugEvent {
  hostPid?: number;
  hostBirthSha256?: string;
  kind: 'activation' | 'runtimeResolution' | 'started' | 'terminated';
  boot: string;
  roots?: string[];
  id?: string;
  name?: string;
  folder?: string;
  type?: string;
  resolution?: FuncRuntimeResolution;
  error?: string;
}

export async function waitForActivatedMultiRootRuntime(
  readEvents: () => DebugEvent[],
  boot: string,
  bootstrap: MultiRootBootstrapAttestation,
  deadline: number
): Promise<DebugEvent> {
  // The recorder's activation event only proves that the recorder started.
  // Its runtimeResolution event is emitted AFTER awaiting product activation,
  // including updateLogicAppsContext which enables Explorer contributions.
  const runtime = await poll(
    async () => readEvents().find((event) => event.kind === 'runtimeResolution' && event.boot === boot),
    Boolean,
    deadline
  );
  assert.ok(runtime && !runtime.error, `Actual activation/runtime resolution failed: ${runtime?.error || 'missing observation'}`);
  assertFuncRuntimeResolution(runtime.resolution, bootstrap);
  return runtime;
}

export function debugEvents(file: string): DebugEvent[] {
  return fs
    .readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as DebugEvent);
}

export function assertSequentialDebug(events: DebugEvent[], expectedRoots: string[], platform: NodeJS.Platform = process.platform): void {
  const normalizeDebugPath = (value: string): string => normalizeFsPath(value, platform);
  const normalizedExpectedRoots = expectedRoots.map(normalizeDebugPath);
  const active = new Set<string>();
  const startedFolders = new Map<string, string>();
  const startedSessions = new Map<string, DebugEvent>();
  let debugBoot: string | undefined;
  const completed: string[] = [];
  for (const event of events) {
    if (event.kind === 'runtimeResolution') {
      assert.ok(event.resolution && !event.error, 'Actual runtime resolution observation failed');
      continue;
    }
    if (event.kind === 'activation') {
      assert.equal(active.size, 0, 'Extension-host replacement during debugging invalidates the observation');
      if (debugBoot) {
        assert.equal(event.boot, debugBoot, 'Extension host replaced between sequential debug sessions');
      }
      continue;
    }
    assert.ok(event.id && event.folder && event.name && event.type, 'Missing folder-qualified native debug evidence');
    const eventFolder = normalizeDebugPath(event.folder);
    if (event.kind === 'started') {
      assert.equal(active.size, 0, 'Logic App debuggers must run one at a time');
      assert.ok(normalizedExpectedRoots.includes(eventFolder), 'Wrong-folder debugger launched');
      assert.ok(!completed.includes(eventFolder), 'Duplicate folder debug launch');
      assert.ok(!startedSessions.has(event.id), 'Reused native debug session ID');
      debugBoot ??= event.boot;
      assert.equal(event.boot, debugBoot, 'Sequential debug must remain in the real reloaded extension host');
      active.add(event.id);
      startedFolders.set(event.id, eventFolder);
      startedSessions.set(event.id, event);
    } else {
      assert.equal(event.kind, 'terminated', 'Unknown debug evidence event');
      assert.ok(active.delete(event.id), 'Unmatched native debug termination');
      assert.equal(startedFolders.get(event.id), eventFolder, 'Terminated debugger belongs to a different folder');
      assert.equal(startedSessions.get(event.id)?.boot, event.boot, 'Termination came from a different extension host');
      assert.equal(startedSessions.get(event.id)?.name, event.name, 'Termination changed native debug configuration');
      assert.equal(startedSessions.get(event.id)?.type, event.type, 'Termination changed native debug type');
      completed.push(eventFolder);
    }
  }
  assert.equal(active.size, 0, 'Debugger remained active at finalization');
  assert.deepEqual(completed, normalizedExpectedRoots, 'Every folder must launch and terminate sequentially');
}

export function assertMapper(text: string, loaded: boolean): void {
  assert.ok(
    loaded &&
      /\bSource\b/.test(text) &&
      /\bDestination\b/.test(text) &&
      /\bFunctions\b/.test(text) &&
      (text.match(/\bSelect schema\b/g) ?? []).length === 2,
    'Actual Data Mapper source/target UI did not load'
  );
  assert.ok(!/failed to|unable to|error loading|ENOENT/i.test(text), 'Data Mapper failed to load required assets/runtime');
}

export async function enterQuickInput(cdp: CdpEvaluator, value: string, deadline: number): Promise<void> {
  await poll(
    () =>
      cdp.evaluate<boolean>(
        undefined,
        `(() => { ${visibleScript} return Array.from(document.querySelectorAll('.quick-input-widget input')).some(visible); })()`
      ),
    Boolean,
    deadline
  );
  await cdp.send('Input.insertText', { text: value });
  await pressKey(cdp, 'Enter', 'Enter', 13);
}
