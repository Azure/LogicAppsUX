import * as assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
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
  command as workbenchCommand,
  type ContextSubmenuState,
  poll,
  readActiveContextMenuItemState,
  readContextMenuState,
  readContextSubmenuState,
  workbenchVisibleScript as visibleScript,
} from './workbenchCdpActions';

export { boundedCdp, clickText, poll } from './workbenchCdpActions';

const normalizeMenuLabel = (value: string) =>
  value
    .replace(/…/g, '...')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\.\.\.$/, '')
    .toLowerCase();

export function planContextSubmenuParentKeyboardRecovery(
  state: ContextSubmenuState,
  submenuLabel: string
): { targetOrdinal: number; activeExact: boolean } {
  assert.equal(state.menuCount, 1, 'Keyboard parent recovery requires one unique context menu owner');
  assert.equal(state.quickInputVisible, false, 'Keyboard parent recovery cannot run while Quick Input is visible');
  assert.equal(state.activeMenuIndex, 0, 'Keyboard parent recovery requires focus inside the unique parent menu');
  const enabledParents = state.candidates.filter((candidate) => candidate.menuIndex === 0 && candidate.enabled);
  const matches = enabledParents
    .map((candidate, index) => ({ candidate, index }))
    .filter(({ candidate }) => normalizeMenuLabel(candidate.text) === normalizeMenuLabel(submenuLabel));
  assert.equal(matches.length, 1, 'Keyboard parent recovery requires one exact enabled parent label');
  return { targetOrdinal: matches[0].index, activeExact: state.activeSubmenuExact };
}

export interface ExplorerRootBackingIdentity {
  ariaLabel: string;
  resourceUri: string;
  dataIdentity: string;
}

const explorerEmphasisSuffix = /\s+\u2022\s+Contains emphasized items$/i;

type ExplorerPathResolution = { status: 'absent' } | { status: 'invalid' } | { status: 'resolved'; canonicalPath: string };

function resolvePhysicalExplorerCandidate(value: string): ExplorerPathResolution {
  if (!value) {
    return { status: 'absent' };
  }
  let physical: string;
  try {
    physical = value.startsWith('file:') ? fileURLToPath(value) : value;
  } catch {
    return { status: 'invalid' };
  }
  if (!path.isAbsolute(physical)) {
    return { status: 'invalid' };
  }
  try {
    fs.lstatSync(physical);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? { status: 'absent' } : { status: 'invalid' };
  }
  try {
    return { status: 'resolved', canonicalPath: normalizePhysicalPath(physical) };
  } catch {
    // lstat succeeded, so realpath failure is a broken/cyclic link rather than
    // an absent optional presentation candidate.
    return { status: 'invalid' };
  }
}

function existingPhysicalExplorerPath(value: string): string | undefined {
  const resolution = resolvePhysicalExplorerCandidate(value);
  return resolution.status === 'resolved' ? resolution.canonicalPath : undefined;
}

export function explorerRootBackingMatchesPhysicalPath(identity: ExplorerRootBackingIdentity | null, expectedPhysical: string): boolean {
  if (!identity) {
    return false;
  }
  const authoritativeValues = [identity.resourceUri, identity.dataIdentity].filter(Boolean);
  const authoritativePaths = authoritativeValues.map(existingPhysicalExplorerPath).filter((value): value is string => !!value);
  if (identity.resourceUri) {
    const resourcePath = existingPhysicalExplorerPath(identity.resourceUri);
    return !!resourcePath && authoritativePaths.length > 0 && new Set(authoritativePaths).size === 1 && resourcePath === expectedPhysical;
  }
  if (authoritativePaths.length > 0) {
    return new Set(authoritativePaths).size === 1 && authoritativePaths[0] === expectedPhysical;
  }
  const raw = identity.ariaLabel;
  const stripped = raw.replace(explorerEmphasisSuffix, '');
  const ariaCandidates = raw === stripped ? [raw] : [raw, stripped];
  const resolutions = ariaCandidates.map(resolvePhysicalExplorerCandidate);
  if (resolutions.some((resolution) => resolution.status === 'invalid')) {
    return false;
  }
  const resolvedAriaPaths = resolutions
    .filter((resolution): resolution is Extract<ExplorerPathResolution, { status: 'resolved' }> => resolution.status === 'resolved')
    .map((resolution) => resolution.canonicalPath);
  const uniqueAriaPaths = [...new Set(resolvedAriaPaths)];
  // A literal directory may itself end in the VS Code presentation suffix.
  // Distinct canonical roots are ambiguous, while symlink-equivalent spellings
  // identify the same physical resource.
  return uniqueAriaPaths.length === 1 && uniqueAriaPaths[0] === expectedPhysical;
}

export function sameExplorerRootBackingIdentity(
  left: ExplorerRootBackingIdentity | null,
  right: ExplorerRootBackingIdentity | null,
  expectedPhysical: string
): boolean {
  if (!left || !right) {
    return false;
  }
  const hasAuthoritativeIdentity = !!left.resourceUri || !!right.resourceUri || !!left.dataIdentity || !!right.dataIdentity;
  if (hasAuthoritativeIdentity && (left.resourceUri !== right.resourceUri || left.dataIdentity !== right.dataIdentity)) {
    return false;
  }
  return explorerRootBackingMatchesPhysicalPath(left, expectedPhysical) && explorerRootBackingMatchesPhysicalPath(right, expectedPhysical);
}

// The debug quick-access producer uses a configuration label and a separate
// workspace description. The parenthesized label belongs to the debug toolbar
// dropdown, not to Debug: Select and Start Debugging.
export function readQuickInputState(cdp: CdpEvaluator, expected?: { name: string; workspace?: string }) {
  return cdp.evaluate<{
    quickInputVisible: boolean;
    text: string;
    active: boolean;
    activeElement: { tag: string; role: string | null; className: string };
    count: number;
    capped: boolean;
    candidates: Array<{ text: string; workspace: string; enabled: boolean; hitTestable: boolean }>;
    matches: number;
    matchIndex: number;
    activeMatch: boolean;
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
        candidates[index].text===expected.name &&
        (expected.workspace===undefined || candidates[index].workspace===expected.workspace) &&
        candidates[index].enabled) : [];
      const enabledRows=rows.filter((row,index) => candidates[index].enabled);
      const matchIndex=matches.length===1 ? enabledRows.indexOf(matches[0]) : -1;
      const list=widget?.querySelector('.quick-input-list .monaco-list');
      const activeRow=rows.find(row => row.classList.contains('focused') || row.getAttribute('aria-selected')==='true' ||
        (!!list && list.getAttribute('aria-activedescendant')===row.id));
      const active=document.activeElement;
      return {quickInputVisible:!!widget, text:input?.value || '', active:!!input && active===input,
        activeElement:{tag:active?.tagName || '', role:active?.getAttribute('role') || null, className:active?.className || ''},
        count:rows.length, capped:rows.length>12, candidates:candidates.slice(0,12),
        matches:matches.length, matchIndex,
        activeMatch:matches.length===1 && activeRow===matches[0],
        point:matches.length===1 ? point(matches[0]) : null};
    })()`,
    { timeoutMs: 500 }
  );
}

// Diagnostics only: retain actual input/focus/candidate boundaries for this
// family without changing shared command selection, input or acceptance.
function observeCommandInput(cdp: CdpEvaluator, title: string) {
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
  return { capture, observed };
}

export async function command(cdp: CdpEvaluator, title: string, deadline: number): Promise<void> {
  const { capture, observed } = observeCommandInput(cdp, title);
  try {
    await workbenchCommand(observed, title, deadline);
  } catch (error) {
    await capture(3, error);
    throw error;
  }
}

export async function openFolderDebugConfigurationPicker(cdp: CdpEvaluator, deadline: number): Promise<void> {
  const title = 'Debug: Select and Start Debugging';
  const { capture, observed } = observeCommandInput(cdp, title);
  const span = trace.start('multi-root-debug-command-pick', { title });
  let state: Awaited<ReturnType<typeof readQuickInputState>> | undefined;
  try {
    for (const type of ['keyDown', 'keyUp']) {
      await observed.send('Input.dispatchKeyEvent', {
        type,
        key: 'P',
        code: 'KeyP',
        modifiers: 10,
        windowsVirtualKeyCode: 80,
      });
    }
    await poll(
      () => readQuickInputState(observed),
      (value) => value.quickInputVisible && value.active,
      deadline,
      { operation: 'multi-root-debug-command-palette' }
    );
    await observed.send('Input.insertText', { text: title });
    state = await poll(
      () => readQuickInputState(observed, { name: title }),
      (value) => value.matches === 1 && value.matchIndex >= 0,
      deadline,
      { operation: 'multi-root-debug-command-exact' }
    );
    await pressKey(observed, 'Home', 'Home', 36);
    for (let index = 0; index < state.matchIndex; index++) {
      await pressKey(observed, 'ArrowDown', 'ArrowDown', 40);
    }
    state = await poll(
      () => readQuickInputState(observed, { name: title }),
      (value) => value.matches === 1 && value.activeMatch,
      deadline,
      { operation: 'multi-root-debug-command-keyboard-exact' }
    );
    await pressKey(observed, 'Enter', 'Enter', 13);
    state = await poll(
      () => readQuickInputState(observed),
      (value) => value.quickInputVisible && value.candidates.some((candidate) => candidate.workspace.length > 0),
      deadline,
      { operation: 'multi-root-debug-picker-open' }
    );
    span.end({ state });
  } catch (error) {
    await capture(3, error);
    span.fail(error, { state });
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
  assert.ok(state.matchIndex >= 0);
  await pressKey(cdp, 'Home', 'Home', 36);
  for (let index = 0; index < state.matchIndex; index++) {
    await pressKey(cdp, 'ArrowDown', 'ArrowDown', 40);
  }
  await poll(
    () => readQuickInputState(cdp, { name: expected.name, workspace: matches[0].label }),
    (value) => value.matches === 1 && value.activeMatch,
    deadline,
    { operation: 'multi-root-debug-pick-keyboard-exact' }
  );
  await pressKey(cdp, 'Enter', 'Enter', 13);
}

export async function stopFolderDebugSession(
  cdp: CdpEvaluator,
  eventsFile: string,
  readEvents: () => DebugEvent[],
  started: DebugEvent,
  deadline: number
): Promise<void> {
  assert.ok(started.id && started.boot && started.name && started.folder && started.type, 'Exact started-session evidence is required');
  const requestId = randomUUID();
  const controlFile = path.join(path.dirname(eventsFile), 'debug-control.json');
  const temporary = `${controlFile}.${requestId}.tmp`;
  fs.writeFileSync(
    temporary,
    JSON.stringify({
      schemaVersion: 1,
      requestId,
      boot: started.boot,
      session: {
        id: started.id,
        name: started.name,
        folder: started.folder,
        type: started.type,
      },
    }),
    { flag: 'wx' }
  );
  fs.rmSync(controlFile, { force: true });
  fs.renameSync(temporary, controlFile);
  const acknowledgement = await poll(
    async () => {
      const events = readEvents();
      const accepted = events.filter((event) => event.kind === 'stopAccepted' && event.requestId === requestId);
      const rejected = events.filter((event) => event.kind === 'stopRejected' && event.requestId === requestId);
      return { accepted, rejected };
    },
    (state) => state.accepted.length + state.rejected.length > 0,
    deadline,
    { operation: 'multi-root-debug-stop-acknowledgement' }
  );
  assert.equal(
    acknowledgement.rejected.length,
    0,
    `Recorder rejected the exact debug stop request: ${acknowledgement.rejected[0]?.reason}`
  );
  assert.equal(acknowledgement.accepted.length, 1, 'Recorder must accept the exact debug stop request exactly once');
  const accepted = acknowledgement.accepted[0];
  assert.ok(
    accepted.reason === 'stop-api-accepted' || accepted.reason === 'termination-observed',
    'Recorder stop acceptance requires an explicit supported reason'
  );
  assertStopEventIdentity(accepted, started, 'Stop acceptance');

  const stopped = await poll(
    async () => {
      const terminations = readEvents().filter((event) => event.kind === 'terminated' && event.id === started.id);
      return { workbench: await readWorkbench(cdp), terminations };
    },
    (state) => !state.workbench.debugToolbar && state.terminations.length === 1,
    deadline,
    { operation: 'multi-root-debug-stop-postcondition' }
  );
  const terminated = stopped.terminations[0];
  assertStopEventIdentity(terminated, started, 'Termination');

  function assertStopEventIdentity(event: DebugEvent, expected: DebugEvent, label: string) {
    assert.equal(event.boot, expected.boot, `${label} came from a different extension host`);
    assert.equal(event.folder, expected.folder, `${label} changed the exact debug workspace folder`);
    assert.equal(event.name, expected.name, `${label} changed the exact debug configuration`);
    assert.equal(event.type, expected.type, `${label} changed the exact debug type`);
  }
}

export interface WorkbenchState {
  timeOrigin: number;
  title: string;
  ready: boolean;
  roots: string[];
  activeTabs: string[];
  visibleWebviews: string[];
  debugToolbar: boolean;
  activatingExtensions: boolean;
}

export const multiRootMapperText = ['FUNCTOIDS', 'Validate and Compile', 'Test Map', 'Publish'];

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
        debugToolbar:Array.from(document.querySelectorAll('.debug-toolbar')).some(visible),
        activatingExtensions:Array.from(document.querySelectorAll('.statusbar-item')).filter(visible)
          .some(e=>normalized(text(e))==='activating extensions...')};
    })()`
  );
}

export type FolderMenuCheckpoint = 'root-selected' | 'menu-open' | 'menu-invoked' | 'menu-failure';

export interface FolderCreateResult {
  ownerHost?: string;
  preexistingProjectTabCount: number;
}

interface CommandOwnerShellState {
  tabCount: number;
  active: boolean;
  visibleOwnerUrls: string[];
}

function readCommandOwnerShell(cdp: CdpEvaluator, tab: string): Promise<CommandOwnerShellState> {
  return cdp.evaluate<CommandOwnerShellState>(
    undefined,
    `(() => { ${visibleScript}
      const tabs=Array.from(document.querySelectorAll('[role="tab"]'))
        .filter(e => text(e)===${JSON.stringify(tab)} || text(e).startsWith(${JSON.stringify(`${tab} `)}));
      return {
        tabCount:tabs.length,
        active:tabs.some(e => e.getAttribute('aria-selected')==='true' && visible(e)),
        visibleOwnerUrls:Array.from(document.querySelectorAll('iframe')).filter(visible).map(e=>e.src),
      };
    })()`
  );
}

export async function folderCreateNewProject(
  cdp: CdpEvaluator,
  folder: string,
  deadline: number,
  options: { workspaceFilePath: string; checkpoint: (stage: FolderMenuCheckpoint) => Promise<void>; commandLabel?: string }
): Promise<FolderCreateResult> {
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
  const commandLabel = options.commandLabel ?? 'Open wizard';
  const projectWizard = commandLabel === 'Open wizard';
  const ownerTab = projectWizard ? 'Add new project' : commandLabel;
  const ownerBefore = await readCommandOwnerShell(cdp, ownerTab);
  const menuSpan = trace.start('multi-root-folder-create', { text: label, matches: matches.length });
  const expectedLabels = roots.map((root) => root.label).sort();
  const expectedPhysicalRoot = matches[0].physical;
  const rootState = (reader: CdpEvaluator = cdp) =>
    reader.evaluate<{
      point: Point | null;
      selected: boolean;
      focused: boolean;
      roots: string[];
      backing: ExplorerRootBackingIdentity | null;
    }>(
      undefined,
      `(() => { ${visibleScript}
        const rows=Array.from(document.querySelectorAll('.explorer-folders-view .monaco-list-row[aria-level="1"]')).filter(visible);
        const roots=rows.map(e=>text(e.querySelector('.label-name') || e));
        const matches=rows.filter(e=>text(e.querySelector('.label-name') || e)===${JSON.stringify(label)});
        const row=matches.length===1 ? matches[0] : null;
        const list=row?.closest('.monaco-list');
        const resourceOwner=row?.querySelector('.explorer-item[aria-label], .explorer-item, [data-uri], [data-resource-uri]') || row;
        const readAttribute=(...names) => names.map(name => resourceOwner?.getAttribute?.(name) || row?.getAttribute?.(name) || '').find(Boolean) || '';
        const focused=!!row && (row.contains(document.activeElement) ||
          (!!list && list.contains(document.activeElement) && list.getAttribute('aria-activedescendant')===row.id));
        return {roots, point:row ? point(row.querySelector('.label-name') || row) : null,
          selected:!!row && row.getAttribute('aria-selected')==='true', focused,
          backing:row ? {
            ariaLabel:resourceOwner?.getAttribute?.('aria-label') || row.getAttribute('aria-label') || '',
            resourceUri:readAttribute('data-uri','data-resource-uri'),
            dataIdentity:readAttribute('data-resource','data-id'),
          } : null};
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
    const pinnedRoot = await poll(
      rootState,
      (value) =>
        value.selected &&
        value.focused &&
        exactRoots(value.roots) &&
        explorerRootBackingMatchesPhysicalPath(value.backing, expectedPhysicalRoot),
      deadline,
      {
        operation: 'explorer-root-focus',
        parentOperation: menuSpan.id,
      }
    );
    assert.ok(pinnedRoot.backing, 'Explorer root backing identity is required');
    const pinnedBacking = pinnedRoot.backing;
    await options.checkpoint('root-selected');
    await poll(
      rootState,
      (value) =>
        value.selected &&
        value.focused &&
        exactRoots(value.roots) &&
        sameExplorerRootBackingIdentity(value.backing, pinnedBacking, expectedPhysicalRoot) &&
        explorerRootBackingMatchesPhysicalPath(value.backing, expectedPhysicalRoot),
      deadline
    );
    // Monaco List handles ContextMenu on keyup using its focused element as
    // the anchor. This is native UI input, not a command-service substitute.
    const dispatchContextMenu = (operation: string) =>
      trace.run(operation, () => pressKey(cdp, 'ContextMenu', 'ContextMenu', 93), undefined, menuSpan.id);
    const acquireContextMenu = (budgetMs: number) =>
      poll(
        () => readContextSubmenuState(cdp, 'Create Project (New)', commandLabel),
        (value) => (value.menuCount === 2 && value.commandPoint !== null) || (value.menuCount === 1 && value.submenuPoint !== null),
        Math.min(deadline, Date.now() + budgetMs),
        { operation: 'context-submenu-acquisition', parentOperation: menuSpan.id }
      );
    await dispatchContextMenu('explorer-context-menu-dispatch');
    let submenu: Awaited<ReturnType<typeof readContextSubmenuState>>;
    try {
      submenu = await acquireContextMenu(2000);
    } catch (error) {
      const [currentRoot, currentMenu, currentOwner] = await Promise.all([
        rootState(),
        readContextSubmenuState(cdp, 'Create Project (New)', commandLabel),
        readCommandOwnerShell(cdp, ownerTab),
      ]);
      const unchangedOwner =
        currentOwner.tabCount === ownerBefore.tabCount &&
        currentOwner.visibleOwnerUrls.length === ownerBefore.visibleOwnerUrls.length &&
        currentOwner.visibleOwnerUrls.every((url) => ownerBefore.visibleOwnerUrls.includes(url));
      if (
        currentMenu.menuCount !== 0 ||
        !currentRoot.selected ||
        !currentRoot.focused ||
        !exactRoots(currentRoot.roots) ||
        !sameExplorerRootBackingIdentity(currentRoot.backing, pinnedBacking, expectedPhysicalRoot) ||
        !explorerRootBackingMatchesPhysicalPath(currentRoot.backing, expectedPhysicalRoot) ||
        !unchangedOwner
      ) {
        throw error;
      }
      await dispatchContextMenu('explorer-context-menu-retry');
      submenu = await acquireContextMenu(10000);
    }
    await options.checkpoint('menu-open');
    if (!submenu.commandPoint) {
      assert.ok(submenu.submenuPoint);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...submenu.submenuPoint });
      submenu = await poll(
        () => readContextSubmenuState(cdp, 'Create Project (New)', commandLabel),
        (value) => (value.menuCount === 2 && value.commandPoint !== null) || value.menuCount === 0,
        Math.min(deadline, Date.now() + 10000),
        { operation: 'context-submenu-pointer-expanded-or-collapsed', parentOperation: menuSpan.id }
      );
      if (submenu.menuCount === 0) {
        const recoveryRoot = await poll(
          rootState,
          (value) =>
            value.selected &&
            !!value.point &&
            exactRoots(value.roots) &&
            sameExplorerRootBackingIdentity(value.backing, pinnedBacking, expectedPhysicalRoot) &&
            explorerRootBackingMatchesPhysicalPath(value.backing, expectedPhysicalRoot),
          deadline,
          {
            operation: 'context-submenu-keyboard-root-rematch',
            parentOperation: menuSpan.id,
          }
        );
        if (!recoveryRoot.focused) {
          assert.ok(recoveryRoot.point);
          await clickPoint(cdp, recoveryRoot.point);
        }
        await poll(
          rootState,
          (value) =>
            value.selected &&
            value.focused &&
            exactRoots(value.roots) &&
            sameExplorerRootBackingIdentity(value.backing, pinnedBacking, expectedPhysicalRoot) &&
            explorerRootBackingMatchesPhysicalPath(value.backing, expectedPhysicalRoot),
          deadline,
          {
            operation: 'context-submenu-keyboard-root-focus',
            parentOperation: menuSpan.id,
          }
        );
        await trace.run('context-submenu-keyboard-reopen', () => pressKey(cdp, 'ContextMenu', 'ContextMenu', 93), undefined, menuSpan.id);
        await poll(
          () => readContextSubmenuState(cdp, 'Create Project (New)', commandLabel),
          (value) => value.menuCount > 0,
          Math.min(deadline, Date.now() + 10000),
          { operation: 'context-submenu-keyboard-parent-shell', parentOperation: menuSpan.id }
        );
        const ownerUnchanged = (shell: Awaited<ReturnType<typeof readCommandOwnerShell>>) =>
          shell.tabCount === ownerBefore.tabCount &&
          shell.visibleOwnerUrls.length === ownerBefore.visibleOwnerUrls.length &&
          shell.visibleOwnerUrls.every((url) => ownerBefore.visibleOwnerUrls.includes(url));
        const readParentRecoveryEnvelope = async () => {
          const [currentRoot, currentMenu, currentOwner] = await Promise.all([
            rootState(),
            readContextSubmenuState(cdp, 'Create Project (New)', commandLabel),
            readCommandOwnerShell(cdp, ownerTab),
          ]);
          assert.ok(currentRoot.selected, 'Keyboard parent recovery requires the exact selected physical root');
          assert.ok(exactRoots(currentRoot.roots), 'Keyboard parent recovery observed a changed Explorer root population');
          assert.ok(
            sameExplorerRootBackingIdentity(currentRoot.backing, pinnedBacking, expectedPhysicalRoot),
            'Keyboard parent recovery observed a changed Explorer root backing identity'
          );
          assert.ok(
            explorerRootBackingMatchesPhysicalPath(currentRoot.backing, expectedPhysicalRoot),
            'Keyboard parent recovery observed a foreign physical Explorer resource'
          );
          assert.ok(ownerUnchanged(currentOwner), 'Keyboard parent recovery observed a changed Mapper owner population');
          return {
            currentMenu,
            plan: planContextSubmenuParentKeyboardRecovery(currentMenu, 'Create Project (New)'),
          };
        };
        const parentRecovery = await trace.run('context-submenu-keyboard-parent', readParentRecoveryEnvelope, undefined, menuSpan.id);
        if (!parentRecovery.plan.activeExact) {
          const targetOrdinal = parentRecovery.plan.targetOrdinal;
          await pressKey(cdp, 'Home', 'Home', 36);
          for (let index = 0; index < targetOrdinal; index++) {
            await pressKey(cdp, 'ArrowDown', 'ArrowDown', 40);
          }
        }
        await poll(
          () => readActiveContextMenuItemState(cdp, 'Create Project (New)'),
          (value) => value.menuCount === 1 && value.activeMenuIndex === 0 && value.exact,
          Math.min(deadline, Date.now() + 10000),
          { operation: 'context-submenu-keyboard-parent-focused', parentOperation: menuSpan.id }
        );
        const focusedParent = await readParentRecoveryEnvelope();
        assert.equal(
          focusedParent.plan.targetOrdinal,
          parentRecovery.plan.targetOrdinal,
          'Keyboard parent ordinal changed before activation'
        );
        assert.equal(focusedParent.plan.activeExact, true, 'Keyboard parent focus did not retain the exact parent label');
        await activateExactSubmenuCommandByKeyboard(
          cdp,
          'Create Project (New)',
          commandLabel,
          Math.min(deadline, Date.now() + 10000),
          menuSpan.id
        );
        const owner = await poll(
          async () => {
            const shell = await readCommandOwnerShell(cdp, ownerTab);
            const newOwnerUrls = shell.visibleOwnerUrls.filter((url) => !ownerBefore.visibleOwnerUrls.includes(url));
            return { shell, newOwnerUrls };
          },
          (value) => value.shell.active && value.shell.tabCount > ownerBefore.tabCount && value.newOwnerUrls.length === 1,
          deadline,
          { operation: 'context-submenu-keyboard-owner', parentOperation: menuSpan.id }
        );
        await options.checkpoint('menu-invoked');
        menuSpan.end({ activation: 'keyboard-recovery' });
        return {
          ownerHost: new URL(owner.newOwnerUrls[0]).hostname,
          preexistingProjectTabCount: ownerBefore.tabCount,
        };
      }
    }
    assert.equal(submenu.menuCount, 2, 'Create Project must own exactly one parent menu and one child menu');
    assert.ok(submenu.commandPoint, 'Exact child-menu command must be visible, enabled, and hit-testable');
    const commandPoint = submenu.commandPoint;
    await clickPoint(cdp, commandPoint);
    const readFirstActivation = async () => {
      const [menu, wizard] = await Promise.all([
        readContextSubmenuState(cdp, 'Create Project (New)', commandLabel),
        readCommandOwnerShell(cdp, ownerTab),
      ]);
      const newOwnerUrls = wizard.visibleOwnerUrls.filter((url) => !ownerBefore.visibleOwnerUrls.includes(url));
      return { menu, wizard, newOwnerUrls };
    };
    const firstResultDeadline = Math.min(deadline, Date.now() + 2000);
    const firstResultSpan = trace.start('context-submenu-pointer-first-result', undefined, menuSpan.id);
    let firstActivation: Awaited<ReturnType<typeof readFirstActivation>> | undefined;
    let focusedActivation: Awaited<ReturnType<typeof readFirstActivation>> | undefined;
    while (Date.now() < firstResultDeadline) {
      const current = await readFirstActivation();
      const ownerAppeared = current.wizard.active && current.wizard.tabCount > ownerBefore.tabCount && current.newOwnerUrls.length === 1;
      if (current.menu.menuCount === 0 || ownerAppeared) {
        firstActivation = current;
        break;
      }
      if (
        current.menu.menuCount === 2 &&
        current.menu.activeMenuIndex === 1 &&
        current.menu.activeCommandExact &&
        current.menu.commandPoint?.x === commandPoint.x &&
        current.menu.commandPoint?.y === commandPoint.y
      ) {
        focusedActivation = current;
      }
      await new Promise((resolve) => setTimeout(resolve, Math.min(100, firstResultDeadline - Date.now())));
    }
    firstActivation ??= focusedActivation;
    assert.ok(firstActivation, 'First child activation must close the menu, open one exact wizard owner, or focus the unchanged command');
    firstResultSpan.end(firstActivation);
    const ownerUrl = firstActivation.newOwnerUrls[0];
    if (ownerUrl) {
      if (firstActivation.menu.menuCount !== 0) {
        await pressKey(cdp, 'Escape', 'Escape', 27);
      }
    } else if (firstActivation.menu.menuCount !== 0) {
      assert.ok(firstActivation.menu.commandPoint, 'Focused child command must retain its exact physical point');
      await clickPoint(cdp, firstActivation.menu.commandPoint);
    }
    await poll(
      () => readContextSubmenuState(cdp, 'Create Project (New)', commandLabel),
      (value) => value.menuCount === 0,
      deadline,
      { operation: 'context-submenu-pointer-closed', parentOperation: menuSpan.id }
    );
    await options.checkpoint('menu-invoked');
    menuSpan.end();
    return {
      ownerHost: ownerUrl ? new URL(ownerUrl).hostname : undefined,
      preexistingProjectTabCount: ownerBefore.tabCount,
    };
  } catch (error) {
    menuSpan.fail(error);
    trace.summary('failed', 'unknown');
    // Keep diagnostics best-effort and never replace the original body failure.
    try {
      console.error(
        `[multi-root-folder-menu] ${JSON.stringify({
          root: diagnosticState(await rootState()),
          submenu: diagnosticState(await readContextSubmenuState(cdp, 'Create Project (New)', commandLabel)),
          command: diagnosticState(await readContextMenuState(cdp, commandLabel)),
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

async function activateExactSubmenuCommandByKeyboard(
  cdp: CdpEvaluator,
  submenuLabel: string,
  commandLabel: string,
  deadline: number,
  parentOperation: string
): Promise<void> {
  await pressKey(cdp, 'ArrowRight', 'ArrowRight', 39);
  const opened = await poll(
    () => readContextSubmenuState(cdp, submenuLabel, commandLabel),
    (state) => state.menuCount === 2,
    deadline,
    { operation: 'context-submenu-keyboard-opened', parentOperation }
  );
  const childCandidates = opened.candidates.filter((candidate) => candidate.menuIndex === 1 && candidate.enabled);
  const matches = childCandidates
    .map((candidate, index) => ({ candidate, index }))
    .filter(({ candidate }) => normalizeMenuLabel(candidate.text) === normalizeMenuLabel(commandLabel));
  assert.equal(matches.length, 1, 'Keyboard recovery requires one exact enabled child command');
  await pressKey(cdp, 'Home', 'Home', 36);
  for (let index = 0; index < matches[0].index; index++) {
    await pressKey(cdp, 'ArrowDown', 'ArrowDown', 40);
  }
  await poll(
    () => readContextSubmenuState(cdp, submenuLabel, commandLabel),
    (state) => state.menuCount === 2 && state.activeMenuIndex === 1 && state.activeCommandExact,
    deadline,
    { operation: 'context-submenu-keyboard-exact-command', parentOperation }
  );
  await pressKey(cdp, 'Enter', 'Enter', 13);
  await poll(
    () => readContextSubmenuState(cdp, submenuLabel, commandLabel),
    (state) => state.menuCount === 0,
    deadline,
    { operation: 'context-submenu-keyboard-closed', parentOperation }
  );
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
  acceptForm?: (cdp: CdpEvaluator, contextId: number) => Promise<void>,
  expectedOwnerHost?: string
) {
  const result = await connectToVsCodeCdpByText({
    targetName: tab,
    allTextIncludes: texts,
    timeoutMs: remainingBudget(deadline),
    beforePoll,
    acceptCandidate: async (cdp, contextId) => {
      if (expectedOwnerHost) {
        assert.equal(new URL(cdp.targetUrl ?? '').hostname, expectedOwnerHost, 'Discovered webview must match the invocation owner');
      }
      assertActiveWebview(await readWorkbench(boundedCdp(workbench, deadline)), cdp.targetUrl, tab);
      await acceptForm?.(boundedCdp(cdp, deadline), contextId);
    },
  });
  return result;
}

export async function assertProjectSetupForm(cdp: CdpEvaluator, contextId: number): Promise<void> {
  const counts = await cdp.evaluate<{
    checkboxes: Record<string, { count: number; enabled: number }>;
    nextButtons: number;
  }>(
    contextId,
    `(() => { ${visibleScript}
      const shown = e => visible(e) && !e.closest('[hidden], [aria-hidden="true"], [inert]');
      const enabled = e => shown(e) && !e.disabled && !e.matches(':disabled') && !e.readOnly &&
        !e.closest('[aria-disabled="true"], fieldset[disabled]');
      const checkbox = label => {
        const controls=Array.from(document.querySelectorAll('input[type="checkbox"]'))
          .filter(e => shown(e) && e.getAttribute('aria-label')===label);
        return {count:controls.length,enabled:controls.filter(enabled).length};
      };
      return {
        checkboxes:{logicApp:checkbox('Logic App'),customCode:checkbox('Custom Code'),dataMap:checkbox('Data Map')},
        nextButtons:Array.from(document.querySelectorAll('button')).filter(e => shown(e) && text(e) === 'Next: Logic App').length
      };
    })()`
  );
  assert.ok(
    Object.values(counts.checkboxes).every((state) => state.count === 1 && state.enabled === 1) && counts.nextButtons === 1,
    `Add new project must expose its project selection controls. Counts: ${JSON.stringify(counts)}`
  );
}

export async function waitForProjectWizardClosed(
  workbench: CdpEvaluator,
  targetUrl: string | undefined,
  deadline: number,
  preexistingProjectTabCount = 0
): Promise<void> {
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
          const tabCount = Array.from(document.querySelectorAll('[role="tab"]')).filter(e =>
            text(e) === 'Add new project' || text(e).startsWith('Add new project ')).length;
          return !ownerPresent && tabCount <= ${preexistingProjectTabCount};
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
  kind: 'activation' | 'runtimeResolution' | 'started' | 'terminated' | 'stopRequested' | 'stopAccepted' | 'stopRejected';
  boot: string;
  roots?: string[];
  id?: string;
  name?: string;
  folder?: string;
  type?: string;
  resolution?: FuncRuntimeResolution;
  error?: string;
  requestId?: string;
  reason?: string;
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
    if (event.kind === 'stopRequested' || event.kind === 'stopAccepted' || event.kind === 'stopRejected') {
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
    loaded && /\bFUNCTOIDS\b/.test(text) && /\bValidate and Compile\b/.test(text) && /\bTest Map\b/.test(text) && /\bPublish\b/.test(text),
    'Actual Data Mapper V3 editor did not load'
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
