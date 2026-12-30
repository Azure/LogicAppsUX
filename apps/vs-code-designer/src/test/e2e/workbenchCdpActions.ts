import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import { connectToVsCodeWorkbenchCdp, type CdpConnection } from './cdpClient';
import { clickPoint, type CdpEvaluator, type Point, pressKey } from './cdpFormHelpers';
import { operationDiagnostics as trace } from './operationDiagnostics';

const remainingWorkbenchBudget = (deadline: number): number => {
  const remaining = deadline - Date.now();
  assert.ok(remaining > 0, 'Workbench action deadline exhausted');
  return remaining;
};

export function boundedCdp(cdp: CdpEvaluator, deadline: number): CdpEvaluator {
  return {
    diagnosticCdp: cdp.diagnosticCdp ?? cdp,
    evaluate: (context, expression) => cdp.evaluate(context, expression, { timeoutMs: Math.min(5000, remainingWorkbenchBudget(deadline)) }),
    send: (method, params) => cdp.send(method, params, { timeoutMs: Math.min(5000, remainingWorkbenchBudget(deadline)) }),
  };
}

export async function poll<T>(
  read: () => Promise<T>,
  accept: (value: T) => boolean,
  deadline: number,
  diagnostic: { operation: string; parentOperation?: string } = { operation: 'wait-predicate' }
): Promise<T> {
  const span = trace.start(diagnostic.operation, undefined, diagnostic.parentOperation);
  let lastState: T | undefined;
  let attempts = 0;
  try {
    while (remainingWorkbenchBudget(deadline)) {
      const value = await read();
      lastState = value;
      attempts++;
      remainingWorkbenchBudget(deadline);
      if (accept(value)) {
        span.end({ attempts, lastState });
        return value;
      }
      await new Promise((resolve) => setTimeout(resolve, Math.min(200, remainingWorkbenchBudget(deadline))));
    }
    throw new Error('Workbench observation did not satisfy its postcondition');
  } catch (error) {
    span.fail(error, { attempts, lastState });
    throw error;
  }
}

export const workbenchVisibleScript = `
  const visible = e => e instanceof HTMLElement && getComputedStyle(e).visibility !== 'hidden' &&
    getComputedStyle(e).display !== 'none' && !!(e.offsetWidth || e.offsetHeight || e.getClientRects().length);
  const text = e => (e.innerText || e.textContent || e.getAttribute('aria-label') || e.getAttribute('title') || '')
    .replace(/\\s+/g,' ').replace(/…/g,'...').trim();
  const normalized = value => value.toLowerCase();
  const menuLabel = value => {
    const label = normalized(value);
    return label.endsWith('...') ? label.slice(0, -3) : label;
  };
  const point = e => { const r=e.getBoundingClientRect(); const p={x:r.left+r.width/2,y:r.top+r.height/2};
    const hit=document.elementFromPoint(p.x,p.y); return hit && (hit===e || e.contains(hit)) ? p : null; };
`;

export interface RegularWorkbenchOwnershipExpectation {
  workspaceFilePath: string;
  rootPaths: string[];
}

export interface RegularWorkbenchOwnershipState {
  timeOrigin: number;
  title: string;
  ready: boolean;
  roots: string[];
  shellOwned: boolean;
  owned: boolean;
}

export interface OwnedRegularWorkbench {
  cdp: CdpConnection;
  state: RegularWorkbenchOwnershipState;
}

function matchesRegularWorkbenchTitle(
  state: Pick<RegularWorkbenchOwnershipState, 'ready' | 'title'>,
  expectation: RegularWorkbenchOwnershipExpectation
): boolean {
  const workspaceTitle = path.basename(expectation.workspaceFilePath, path.extname(expectation.workspaceFilePath)).toLowerCase();
  const workspaceFileName = path.basename(expectation.workspaceFilePath).toLowerCase();
  const expectedSegments = new Set([
    workspaceTitle,
    workspaceFileName,
    `${workspaceTitle} (workspace)`,
    `${workspaceFileName} (workspace)`,
  ]);
  const titleSegments = state.title
    .split(' - ')
    .map((segment) =>
      segment
        .replace(/^[●*]\s*/, '')
        .replace(/^\[extension development host\]\s*/i, '')
        .trim()
        .toLowerCase()
    )
    .filter(Boolean);
  return state.ready && titleSegments.some((segment) => expectedSegments.has(segment));
}

export function matchesRegularWorkbenchShell(
  state: Pick<RegularWorkbenchOwnershipState, 'ready' | 'title'>,
  expectation: RegularWorkbenchOwnershipExpectation
): boolean {
  return matchesRegularWorkbenchTitle(state, expectation);
}

export function matchesRegularWorkbenchOwnership(
  state: Pick<RegularWorkbenchOwnershipState, 'ready' | 'title' | 'roots'>,
  expectation: RegularWorkbenchOwnershipExpectation
): boolean {
  const expectedRoots = expectation.rootPaths.map((root) => path.basename(root).toLowerCase()).sort();
  const actualRoots = state.roots.map((root) => root.toLowerCase()).sort();
  return (
    matchesRegularWorkbenchTitle(state, expectation) &&
    expectedRoots.length === actualRoots.length &&
    expectedRoots.every((root, index) => root === actualRoots[index])
  );
}

export const regularWorkbenchOwnershipScript = `(() => { ${workbenchVisibleScript}
  return {
    timeOrigin: performance.timeOrigin,
    title: document.title,
    ready: document.readyState === 'complete' && Array.from(document.querySelectorAll('.monaco-workbench')).some(visible),
    roots: (() => {
      const folderView = Array.from(document.querySelectorAll('.explorer-folders-view')).find(visible);
      if (!folderView) return [];
      const rows = Array.from(folderView.querySelectorAll('.monaco-list-row[aria-level="1"] .label-name')).filter(visible).map(text);
      if (rows.length > 0) return rows;
      const paneTitle = folderView.closest('.pane')?.querySelector('.pane-header .title');
      return paneTitle && visible(paneTitle) ? [text(paneTitle)] : [];
    })(),
  };
})()`;

export async function readRegularWorkbenchOwnership(
  cdp: CdpEvaluator,
  expectation: RegularWorkbenchOwnershipExpectation
): Promise<RegularWorkbenchOwnershipState> {
  const state = await cdp.evaluate<Omit<RegularWorkbenchOwnershipState, 'shellOwned' | 'owned'>>(
    undefined,
    regularWorkbenchOwnershipScript
  );
  return {
    ...state,
    shellOwned: matchesRegularWorkbenchShell(state, expectation),
    owned: matchesRegularWorkbenchOwnership(state, expectation),
  };
}

export async function waitForRegularWorkbenchShell(
  cdp: CdpEvaluator,
  expectation: RegularWorkbenchOwnershipExpectation,
  deadline: number
): Promise<RegularWorkbenchOwnershipState> {
  return poll(
    () => readRegularWorkbenchOwnership(cdp, expectation),
    (state) => state.shellOwned,
    deadline
  );
}

export async function waitForRegularWorkbenchOwnership(
  cdp: CdpEvaluator,
  expectation: RegularWorkbenchOwnershipExpectation,
  deadline: number
): Promise<RegularWorkbenchOwnershipState> {
  return poll(
    () => readRegularWorkbenchOwnership(cdp, expectation),
    (state) => state.owned,
    deadline
  );
}

export async function connectToOwnedRegularWorkbench(options: {
  expectation: RegularWorkbenchOwnershipExpectation;
  deadline: number;
  connectionTimeoutMs?: number;
  activate?: boolean;
  connect?: typeof connectToVsCodeWorkbenchCdp;
  onConnection?: (cdp: CdpConnection) => void;
}): Promise<OwnedRegularWorkbench> {
  const connectionDeadline = Math.min(options.deadline, Date.now() + (options.connectionTimeoutMs ?? 15000));
  const cdp = await (options.connect ?? connectToVsCodeWorkbenchCdp)({
    activate: options.activate,
    waitForServer: true,
    timeoutMs: remainingWorkbenchBudget(connectionDeadline),
  });
  try {
    try {
      // Register bounded observers before Runtime.enable replays console events.
      options.onConnection?.(cdp);
    } catch {
      // Diagnostics cannot affect regular-workbench admission.
      console.warn('[workbench-cdp] optional-observer-registration-failed');
    }
    const client = boundedCdp(cdp, options.deadline);
    await client.send('Runtime.enable');
    await client.send('Page.enable');
    const state = await waitForRegularWorkbenchShell(client, options.expectation, options.deadline);
    assert.ok(cdp.targetId, 'The invocation-owned regular Code window must expose one exact CDP target identity');
    return { cdp, state };
  } catch (error) {
    cdp.dispose();
    throw error;
  }
}

export async function ensureWorkbenchPanelClosed(options: {
  deadline: number;
  executeCommand: (commandId: string) => PromiseLike<unknown>;
  connect?: typeof connectToVsCodeWorkbenchCdp;
}): Promise<void> {
  const connectionDeadline = Math.min(options.deadline, Date.now() + 2000);
  const cdp = await (options.connect ?? connectToVsCodeWorkbenchCdp)({
    activate: false,
    waitForServer: true,
    timeoutMs: remainingWorkbenchBudget(connectionDeadline),
  });
  try {
    const client = boundedCdp(cdp, options.deadline);
    const panelVisible = () =>
      client.evaluate<boolean>(
        undefined,
        `(() => { ${workbenchVisibleScript}
          return Array.from(document.querySelectorAll('#workbench\\\\.parts\\\\.panel, .part.panel'))
            .some(e => {
              if (!visible(e) || e.getAttribute('aria-hidden') === 'true') return false;
              const rect = e.getBoundingClientRect();
              return rect.width > 0 && rect.height > 0 &&
                rect.right > 0 && rect.bottom > 0 &&
                rect.left < window.innerWidth && rect.top < window.innerHeight;
            });
        })()`
      );
    if (!(await panelVisible())) {
      return;
    }

    const timeoutMs = remainingWorkbenchBudget(options.deadline);
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        Promise.resolve(options.executeCommand('workbench.action.closePanel')),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Close workbench panel command deadline expired')), timeoutMs);
        }),
      ]);
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
    }
    await poll(panelVisible, (visible) => !visible, options.deadline);
  } finally {
    cdp.dispose();
  }
}

export async function ensureRegularWorkbenchExplorer(
  cdp: CdpEvaluator,
  expectation: RegularWorkbenchOwnershipExpectation,
  deadline: number
): Promise<RegularWorkbenchOwnershipState> {
  const initial = await readRegularWorkbenchOwnership(cdp, expectation);
  if (initial.owned) {
    return initial;
  }
  const explorerActivity = await cdp.evaluate<{ point: Point | null; active: boolean } | null>(
    undefined,
    `(() => { ${workbenchVisibleScript}
      const found = Array.from(document.querySelectorAll('.activitybar .action-label'))
        .filter(visible)
        .filter(e => normalized(text(e)).startsWith('explorer'))
        .filter(e => e.getAttribute('aria-disabled') !== 'true');
      if (found.length !== 1) return null;
      const item = found[0].closest('.action-item');
      return {
        point: point(found[0]),
        active: !!item && (
          item.classList.contains('checked') ||
          item.getAttribute('aria-checked') === 'true' ||
          item.getAttribute('aria-selected') === 'true'
        ),
      };
    })()`
  );
  if (explorerActivity?.active) {
    console.log('[workbench] Explorer activity is already active; waiting for its exact workspace roots');
  } else if (explorerActivity?.point) {
    await clickPoint(cdp, explorerActivity.point);
  } else {
    await command(cdp, 'View: Show Explorer', Math.min(deadline, Date.now() + 10_000));
  }
  try {
    const state = await waitForRegularWorkbenchOwnership(cdp, expectation, deadline);
    console.log(
      `[workbench] Explorer projection ready for ${path.basename(expectation.workspaceFilePath)} with roots=${JSON.stringify(state.roots)}`
    );
    return state;
  } catch (error) {
    throw new Error(
      `Explorer projection did not reach the exact workspace roots before its deadline: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
  }
}

export async function reloadOwnedRegularWorkbench(
  cdp: Pick<CdpConnection, 'evaluate' | 'send' | 'targetId' | 'contextGeneration'>,
  expectation: RegularWorkbenchOwnershipExpectation,
  deadline: number
): Promise<{
  before: RegularWorkbenchOwnershipState;
  after: RegularWorkbenchOwnershipState;
  targetId: string;
  beforeGeneration: number;
  afterGeneration: number;
}> {
  const client = boundedCdp(cdp, deadline);
  const before = await ensureRegularWorkbenchExplorer(client, expectation, deadline);
  assert.ok(before.owned, 'Reload must begin in the exact complete visible workspace');
  const targetId = cdp.targetId;
  assert.ok(targetId, 'Original Code window target identity is required');
  const beforeGeneration = cdp.contextGeneration;
  await command(client, 'Developer: Reload Window', deadline);
  const afterShell = await poll(
    async () => {
      try {
        return await readRegularWorkbenchOwnership(client, expectation);
      } catch (error) {
        if (
          error instanceof Error &&
          (/^Execution context was destroyed/.test(error.message) ||
            error.message === 'Cannot find context with specified id' ||
            error.message === 'Inspected target navigated or closed')
        ) {
          return undefined;
        }
        throw error;
      }
    },
    (state) => !!state?.shellOwned && state.timeOrigin !== before.timeOrigin,
    deadline
  );
  assert.ok(afterShell);
  const after = await ensureRegularWorkbenchExplorer(client, expectation, deadline);
  assert.equal(after.timeOrigin, afterShell.timeOrigin, 'Explorer projection must remain in the reloaded workbench document');
  assert.equal(cdp.targetId, targetId, 'Reload continuation must retain the original window target');
  assert.ok(cdp.contextGeneration > beforeGeneration, 'Reload requires a fresh CDP execution-context generation');
  return { before, after, targetId, beforeGeneration, afterGeneration: cdp.contextGeneration };
}

export async function clickText(
  cdp: CdpEvaluator,
  selector: string,
  label: string,
  deadline: number,
  context?: number,
  exact = true,
  diagnose = false
): Promise<void> {
  if (!diagnose) {
    const position = await poll(
      () =>
        cdp.evaluate<Point | null>(
          context,
          `(() => { ${workbenchVisibleScript}
            const found=Array.from(document.querySelectorAll(${JSON.stringify(selector)})).filter(visible)
              .filter(e => ${exact ? 'normalized(text(e))===' : 'normalized(text(e)).includes('}normalized(${JSON.stringify(label)})${exact ? '' : ')'} &&
                !e.disabled && e.getAttribute('aria-disabled')!=='true');
            return found.length===1 ? point(found[0]) : null;
          })()`
        ),
      (value) => value !== null,
      deadline
    );
    assert.ok(position, 'Exactly one visible enabled control is required');
    await clickPoint(cdp, position);
    return;
  }
  const observation = await poll(
    () =>
      cdp.evaluate<{ point: Point | null }>(
        context,
        `(() => { ${workbenchVisibleScript}
          const all=Array.from(document.querySelectorAll(${JSON.stringify(selector)}));
          const candidates=all.map(e => {
            const r=e.getBoundingClientRect();
            const p={x:r.left+r.width/2,y:r.top+r.height/2};
            const hit=document.elementFromPoint(p.x,p.y);
            return {text:text(e),ariaLabel:e.getAttribute('aria-label'),title:e.getAttribute('title'),
              visible:visible(e),enabled:!e.disabled && e.getAttribute('aria-disabled')!=='true',
              matches:${exact ? 'normalized(text(e))===' : 'normalized(text(e)).includes('}normalized(${JSON.stringify(label)})${exact ? '' : ')'},
              point:point(e),bounds:{x:r.left,y:r.top,width:r.width,height:r.height},
              hitTestable:!!point(e),hitTag:hit?.tagName || null,hitClassName:hit?.className || null};
          });
          const found=candidates.filter(e => e.visible && e.matches && e.enabled);
          return {point:found.length===1 ? found[0].point : null,count:all.length,matches:found.length,
            rejectionCode:found.length===0 ? 1 : found.length>1 ? 2 : found[0].point ? 0 : 3,
            candidates:candidates.slice(0,12)};
        })()`
      ),
    (value) => value.point !== null,
    deadline
  );
  const position = observation.point;
  assert.ok(position, 'Exactly one visible enabled control is required');
  await clickPoint(cdp, position);
}

export async function dispatchContextMenu(cdp: CdpEvaluator, position: Point): Promise<void> {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...position });
  for (const type of ['mousePressed', 'mouseReleased']) {
    await cdp.send('Input.dispatchMouseEvent', {
      type,
      ...position,
      button: 'right',
      buttons: type === 'mousePressed' ? 2 : 0,
      clickCount: 1,
    });
  }
}

export interface ContextMenuState {
  menuCount: number;
  candidates: Array<{ text: string; enabled: boolean; hitTestable: boolean }>;
  point: Point | null;
  activeElement: { tag: string; role: string | null; className: string } | null;
  quickInputVisible: boolean;
}

export interface ContextSubmenuState {
  menuCount: number;
  candidates: Array<{
    menuIndex: number;
    text: string;
    enabled: boolean;
    hitTestable: boolean;
    bounds: { left: number; top: number; right: number; bottom: number };
  }>;
  submenuPoint: Point | null;
  commandPoint: Point | null;
  activeElement: { tag: string; role: string | null; className: string } | null;
  activeMenuIndex: number;
  activeSubmenuExact: boolean;
  activeCommandExact: boolean;
  quickInputVisible: boolean;
}

export interface ActiveContextMenuItemState {
  menuCount: number;
  activeMenuIndex: number;
  exact: boolean;
  labels: string[];
}

export function readContextMenuState(cdp: CdpEvaluator, label: string): Promise<ContextMenuState> {
  return cdp.evaluate(
    undefined,
    `(() => { ${workbenchVisibleScript}
        const menus=Array.from(document.querySelectorAll('.context-view .monaco-menu')).filter(visible);
          const candidates=menus.flatMap(menu =>
            Array.from(menu.querySelectorAll('.action-menu-item')).filter(element => element.closest('.monaco-menu')===menu))
          .filter(visible)
          .map(e => {
            const actionLabel=e.querySelector('.action-label');
            const labels=[
              actionLabel ? text(actionLabel) : '',
              e.getAttribute('aria-label') || '',
              e.getAttribute('title') || '',
            ].filter(Boolean);
            return {
              element: e,
              text: labels[0] || text(e),
              labels,
              // Monaco puts disabled state on the item/container, NOT its label span.
              enabled: !e.disabled && !e.closest('[aria-disabled="true"], .disabled'),
              point: point(e.closest('.action-item') || e) || point(e),
            };
          });
        const matches=candidates.filter(entry =>
          entry.labels.some(value => menuLabel(value)===menuLabel(${JSON.stringify(label.replace(/…/g, '...'))})) &&
          entry.enabled && entry.point);
        const active=document.activeElement;
        return {
          menuCount: menus.length,
          candidates: candidates.map(entry => ({text:entry.text,enabled:entry.enabled,hitTestable:!!entry.point})),
          point: matches.length===1 ? matches[0].point : null,
          activeElement: active ? {tag:active.tagName,role:active.getAttribute('role'),className:active.className} : null,
          quickInputVisible: Array.from(document.querySelectorAll('.quick-input-widget input')).some(visible),
        };
      })()`
  );
}

export function readContextSubmenuState(cdp: CdpEvaluator, submenuLabel: string, commandLabel: string): Promise<ContextSubmenuState> {
  return cdp.evaluate(
    undefined,
    `(() => { ${workbenchVisibleScript}
      const menus=Array.from(document.querySelectorAll('.context-view .monaco-menu')).filter(visible);
      const candidates=menus.flatMap((menu,menuIndex) =>
        Array.from(menu.querySelectorAll('.action-menu-item'))
          .filter(element => element.closest('.monaco-menu')===menu)
          .filter(visible)
          .map(element => {
          const owner=element.closest('.action-item') || element;
          const rect=owner.getBoundingClientRect();
          const actionLabel=element.querySelector('.action-label');
          const labels=[
            actionLabel ? text(actionLabel) : '',
            element.getAttribute('aria-label') || '',
            element.getAttribute('title') || '',
          ].filter(Boolean);
          return {
            menuIndex,
            element,
            text:labels[0] || text(element),
            labels,
            enabled:!element.disabled && !element.closest('[aria-disabled="true"], .disabled'),
            point:point(owner) || point(element),
            bounds:{left:rect.left,top:rect.top,right:rect.right,bottom:rect.bottom},
          };
        }));
      const exactPoint=(label,menuIndex) => {
        const matches=candidates.filter(entry =>
          (menuIndex===undefined || entry.menuIndex===menuIndex) &&
          entry.labels.some(value => menuLabel(value)===menuLabel(label.replace(/…/g,'...'))) && entry.enabled && entry.point);
        return matches.length===1 ? matches[0].point : null;
      };
      const active=document.activeElement;
      const activeItem=active?.closest?.('.action-menu-item');
      const activeMenu=activeItem?.closest?.('.monaco-menu');
      const activeLabel=activeItem?.querySelector?.('.action-label');
      const activeLabels=[
        activeLabel ? text(activeLabel) : '',
        activeItem?.getAttribute?.('aria-label') || '',
        activeItem?.getAttribute?.('title') || '',
      ].filter(Boolean);
      return {
        menuCount:menus.length,
        candidates:candidates.map(entry => ({
          menuIndex:entry.menuIndex,text:entry.text,enabled:entry.enabled,hitTestable:!!entry.point,bounds:entry.bounds
        })),
        submenuPoint:menus.length >= 1 ? exactPoint(${JSON.stringify(submenuLabel)},0) : null,
        commandPoint:menus.length === 2 ? exactPoint(${JSON.stringify(commandLabel)},1) : null,
        activeElement:active ? {tag:active.tagName,role:active.getAttribute('role'),className:active.className} : null,
        activeMenuIndex:activeMenu ? menus.indexOf(activeMenu) : -1,
        activeSubmenuExact:activeLabels.some(value =>
          menuLabel(value)===menuLabel(${JSON.stringify(submenuLabel.replace(/…/g, '...'))})),
        activeCommandExact:activeLabels.some(value =>
          menuLabel(value)===menuLabel(${JSON.stringify(commandLabel.replace(/…/g, '...'))})),
        quickInputVisible:Array.from(document.querySelectorAll('.quick-input-widget input')).some(visible),
      };
    })()`
  );
}

export function readActiveContextMenuItemState(cdp: CdpEvaluator, label: string): Promise<ActiveContextMenuItemState> {
  return cdp.evaluate(
    undefined,
    `(() => { ${workbenchVisibleScript}
      const menus=Array.from(document.querySelectorAll('.context-view .monaco-menu')).filter(visible);
      const active=document.activeElement;
      const item=active?.closest?.('.action-item') || active?.closest?.('.action-menu-item');
      const action=item?.matches?.('.action-menu-item') ? item : item?.querySelector?.('.action-menu-item');
      const actionLabel=action?.querySelector?.('.action-label');
      const labels=[
        actionLabel ? text(actionLabel) : '',
        action?.getAttribute?.('aria-label') || '',
        action?.getAttribute?.('title') || '',
        item?.getAttribute?.('aria-label') || '',
        item?.getAttribute?.('title') || '',
      ].filter(Boolean);
      return {
        menuCount:menus.length,
        activeMenuIndex:item ? menus.findIndex(menu => menu.contains(item)) : -1,
        exact:labels.some(value => menuLabel(value)===menuLabel(${JSON.stringify(label.replace(/…/g, '...'))})),
        labels,
      };
    })()`
  );
}

export async function activateContextSubmenuCommandByKeyboard(cdp: CdpEvaluator, label: string, deadline: number): Promise<void> {
  const client = boundedCdp(cdp, deadline);
  await pressKey(client, 'ArrowRight', 'ArrowRight', 39);
  await poll(
    () => readActiveContextMenuItemState(client, label),
    (state) => state.menuCount > 1 && state.activeMenuIndex === state.menuCount - 1,
    deadline,
    { operation: 'context-submenu-keyboard-enter' }
  );
  await pressKey(client, 'End', 'End', 35);
  await poll(
    () => readActiveContextMenuItemState(client, label),
    (state) => state.menuCount > 1 && state.activeMenuIndex === state.menuCount - 1 && state.exact,
    deadline,
    { operation: 'context-submenu-keyboard-exact-command' }
  );
  await pressKey(client, 'Enter', 'Enter', 13);
  await poll(
    () => readContextMenuState(client, label),
    (state) => state.menuCount === 0,
    deadline,
    { operation: 'context-submenu-keyboard-closed' }
  );
}

export async function clickContextMenuText(cdp: CdpEvaluator, label: string, deadline: number): Promise<void> {
  const span = trace.start('context-menu-match-dispatch', { text: label });
  let lastState: ContextMenuState | undefined;
  try {
    while (Date.now() < deadline) {
      lastState = await readContextMenuState(cdp, label);
      if (lastState.point) {
        await clickPoint(cdp, lastState.point);
        // A moved highlight is not activation. Do not replay the click or replace
        // it with a command invocation when the menu remains open.
        try {
          await poll(
            () => readContextMenuState(cdp, label),
            (state) => state.menuCount === 0,
            deadline,
            { operation: 'context-menu-closed', parentOperation: span.id }
          );
        } catch (error) {
          throw new Error(`Context menu action ${JSON.stringify(label)} did not close its menu after the UI click`, { cause: error });
        }
        span.end(lastState);
        return;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, Math.min(200, remaining)));
    }
    assert.fail(
      `Context menu action ${JSON.stringify(label)} was not uniquely visible, enabled, and hit-testable. State=${JSON.stringify(lastState)}`
    );
  } catch (error) {
    span.fail(error, lastState);
    throw error;
  }
}

export async function command(cdp: CdpEvaluator, title: string, deadline: number): Promise<void> {
  const span = trace.start(title === 'View: Show Explorer' ? 'workbench.view.explorer' : 'workbench-command', { text: title });
  let attempts = 0;
  try {
    while (remainingWorkbenchBudget(deadline)) {
      attempts++;
      for (const type of ['keyDown', 'keyUp']) {
        await cdp.send('Input.dispatchKeyEvent', { type, key: 'P', code: 'KeyP', modifiers: 10, windowsVirtualKeyCode: 80 });
      }
      await poll(
        () =>
          cdp.evaluate<boolean>(
            undefined,
            `(() => { ${workbenchVisibleScript} return Array.from(document.querySelectorAll('.quick-input-widget input')).some(visible); })()`
          ),
        Boolean,
        deadline,
        { operation: 'command-palette-visible', parentOperation: span.id }
      );
      await cdp.send('Input.insertText', { text: title });
      const state = await poll(
        () =>
          cdp.evaluate<{ quickInputVisible: boolean; point: Point | null; candidates: Array<{ text: string; enabled: boolean }> }>(
            undefined,
            `(() => { ${workbenchVisibleScript}
              const quickInputVisible=Array.from(document.querySelectorAll('.quick-input-widget input')).some(visible);
              const candidates=Array.from(document.querySelectorAll('.quick-input-list .monaco-list-row .label-name'))
                .filter(visible)
                .map(e => {
                  const row=e.closest('.monaco-list-row');
                  return {element:row || e,text:text(e),enabled:!!row && !row.classList.contains('disabled') &&
                    row.getAttribute('aria-disabled')!=='true',point:point(row || e)};
                });
              const matches=candidates.filter(entry => normalized(entry.text)===normalized(${JSON.stringify(title)}) && entry.enabled && entry.point);
              return {
                quickInputVisible,
                point:matches.length===1 ? matches[0].point : null,
                candidates:candidates.slice(0,20).map(({text,enabled}) => ({text,enabled})),
              };
            })()`
          ),
        (value) => value.point !== null || !value.quickInputVisible,
        deadline,
        { operation: 'command-result-or-palette-closed', parentOperation: span.id }
      );
      if (state.point) {
        await clickPoint(cdp, state.point);
        span.end({ attempts, state });
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, Math.min(100, remainingWorkbenchBudget(deadline))));
    }
    assert.fail(`Workbench command ${JSON.stringify(title)} was not selected before the deadline`);
  } catch (error) {
    span.fail(error, { attempts });
    throw error;
  }
}
