import * as fs from 'fs';
import * as path from 'path';
import type { CdpConnection, CdpConsoleDiagnostic, CdpMainDocumentIdentity } from './cdpClient';
import type { CdpEvaluator, Point } from './cdpFormHelpers';
import {
  livePhysicalWorkspaceExpression,
  physicalWorkspacePaths,
  type LivePhysicalWorkspace,
  type PhysicalPathIdentity,
} from './physicalWorkspaceIdentity';
import {
  initializationPromptProjectPath,
  isSamePromptProjectPath,
  regenerationOverwriteMessage,
  regenerationTimeoutMs,
  type RegenerationPromptObservation,
} from './workspaceArtifactRegeneration';
import {
  matchesRegularWorkbenchOwnership,
  matchesRegularWorkbenchShell,
  regularWorkbenchOwnershipScript,
  type RegularWorkbenchOwnershipExpectation,
  type RegularWorkbenchOwnershipState,
} from './workbenchCdpActions';

type CandidateKind = 'quickInput' | 'dialog' | 'notification';
type CandidateCategory = 'initialization' | 'other-project' | 'overwrite' | 'other';
type CaptureStatus = {
  status: 'captured' | 'unavailable' | 'skipped';
  reason: string;
  checkpoint: string | null;
  postDeadline: boolean;
  registration: 'registered' | 'not-configured' | 'unavailable';
};

interface RawCandidate {
  kind: CandidateKind;
  retained: boolean;
  semanticIdentity?: string | null;
  text: string;
  displayed: boolean;
  inViewport: boolean;
  inactive: boolean;
  yesCount: number;
  visibleYesCount: number;
  disabledYesCount: number;
  ariaDisabledYesCount: number;
  obstructedYesCount: number;
  yesPoint?: Point | null;
}

export interface RawWorkbenchState {
  timeOrigin: number;
  sampledAtMs: number;
  documentVisible: boolean;
  documentFocused: boolean;
  centerMounted: boolean;
  centerVisible: boolean;
  toastCount: number;
  retainedCount: number;
  declaredLogicalCount?: number | null;
  listSnapshot?: string | null;
  dnd: 'on' | 'off' | 'unknown';
  truncated: boolean;
  candidates: RawCandidate[];
}

export interface SafeWorkbenchState {
  shellOwned: boolean;
  documentVisible: boolean;
  documentFocused: boolean;
  documentChanged: boolean;
  centerMounted: boolean;
  centerVisible: boolean;
  toastCount: number;
  retainedCount: number;
  dnd: 'on' | 'off' | 'unknown';
  blockingUiVisible: boolean;
  truncated: boolean;
  candidates: Array<{
    kind: CandidateKind;
    category: CandidateCategory;
    yesCount: number;
    reasonCodes: string[];
  }>;
}

export type NotificationCenterInspectionReason =
  | 'not-attempted'
  | 'inspected'
  | 'initial-capture-unavailable'
  | 'renderer-cleanup-failed'
  | 'uncertain-input'
  | 'identity-unavailable'
  | 'workbench-not-active'
  | 'blocking-or-ambiguous-ui'
  | 'temporarily-blocked'
  | 'target-unactionable'
  | 'target-ambiguous'
  | 'center-transitioning'
  | 'list-changed'
  | 'affordance-unavailable'
  | 'affordance-ambiguous'
  | 'open-timeout'
  | 'inspection-timeout';

export interface NotificationCenterInspection {
  availability: 'available' | 'unavailable';
  target: 'retained' | 'absent' | 'unknown';
  reason: NotificationCenterInspectionReason;
  retainedCount: number;
  targetInitializationCount: number;
  otherProjectCount: number;
  sampleCount: number;
  scrollCount: number;
  truncated: boolean;
  bottomVerified: boolean;
  openedByDiagnostic: boolean;
}

const maxTimelineBytes = 512 * 1024;
const maxTimelineRecords = 1536;
const maxConsoleRecords = 128;
const maxCandidates = 16;
const sampleIntervalMs = 250;
const heartbeatIntervalMs = 1000;
const maxNotificationCenterScrolls = 6;

export const initialNotificationCenterInspection = (): NotificationCenterInspection => ({
  availability: 'unavailable',
  target: 'unknown',
  reason: 'not-attempted',
  retainedCount: 0,
  targetInitializationCount: 0,
  otherProjectCount: 0,
  sampleCount: 0,
  scrollCount: 0,
  truncated: false,
  bottomVerified: false,
  openedByDiagnostic: false,
});

export function isValidNotificationCenterInspection(value: NotificationCenterInspection): boolean {
  const boundedCount = (count: number, maximum: number): boolean => Number.isSafeInteger(count) && count >= 0 && count <= maximum;
  const countsValid =
    boundedCount(value.retainedCount, 64) &&
    boundedCount(value.targetInitializationCount, 64) &&
    boundedCount(value.otherProjectCount, 64) &&
    boundedCount(value.sampleCount, 1_000_000) &&
    boundedCount(value.scrollCount, maxNotificationCenterScrolls) &&
    value.targetInitializationCount + value.otherProjectCount <= value.retainedCount;
  if (!countsValid) {
    return false;
  }
  if (value.availability === 'unavailable') {
    if (value.target !== 'unknown' || value.targetInitializationCount !== 0 || value.bottomVerified || value.reason === 'inspected') {
      return false;
    }
    return (
      value.reason !== 'not-attempted' ||
      (!value.truncated &&
        !value.openedByDiagnostic &&
        value.retainedCount === 0 &&
        value.otherProjectCount === 0 &&
        value.sampleCount === 0 &&
        value.scrollCount === 0)
    );
  }
  if (value.reason !== 'inspected') {
    return false;
  }
  if (value.sampleCount === 0) {
    return false;
  }
  if (value.target === 'retained') {
    return value.targetInitializationCount > 0;
  }
  if (value.target === 'absent') {
    return value.targetInitializationCount === 0 && !value.truncated && value.bottomVerified;
  }
  return value.targetInitializationCount === 0 && value.truncated;
}

export const regenerationForegroundPromptDomScript = `(() => {
  const visible = element => {
    if (!(element instanceof HTMLElement)) return false;
    const rect = element.getBoundingClientRect(), style = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden' &&
      rect.bottom > 0 && rect.right > 0 && rect.top < innerHeight && rect.left < innerWidth;
  };
  const normalize = text => (text || '').replace(/\\s+/g, ' ').trim();
  const pointFor = element => {
    const rect = element.getBoundingClientRect();
    const point = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    const hit = document.elementFromPoint(point.x, point.y);
    return element.getAttribute('aria-disabled') !== 'true' && !element.hasAttribute('disabled') &&
      !!hit && (hit === element || element.contains(hit)) ? point : undefined;
  };
  const containers = Array.from(document.querySelectorAll(
    '.quick-input-widget, .monaco-dialog-box, [role="dialog"], .notification-toast, .notification-list-item'
  )).filter(container => {
    if (!visible(container) ||
      (container.classList.contains('quick-input-widget') &&
        (container.inert || container.classList.contains('quick-input-widget-closing')))) return false;
    const nestedBlockingUi = (container.classList.contains('monaco-dialog-box') || container.getAttribute('role') === 'dialog') &&
      !!container.closest('.notification-list-item');
    if (nestedBlockingUi) return true;
    const center = container.closest('.notifications-center');
    return !center || !(
      container.classList.contains('notification-list-item') ||
      container.closest('.notifications-list-container') ||
      container.querySelector('.notification-list-item')
    );
  });
  return containers.filter(container => !containers.some(other => other !== container && other.contains(container)))
    .map(container => {
      const quickInput = container.classList.contains('quick-input-widget');
      const notification = container.classList.contains('notification-toast');
      const input = Array.from(container.querySelectorAll('input')).find(visible);
      const text = normalize((container.innerText || container.textContent || '') + ' ' +
        Array.from(container.querySelectorAll('input')).map(input => (input.value || '') + ' ' + (input.placeholder || '')).join(' '));
      const options = selector => Array.from(container.querySelectorAll(selector)).filter(visible).map(element => ({
        text: normalize(element.querySelector('.label-name')?.textContent || element.textContent),
        point: pointFor(element),
      }));
      return {
        kind: quickInput ? 'quickInput' : notification ? 'notification' : 'dialog',
        text,
        rows: options('.monaco-list-row, [role="option"]'),
        buttons: options('a.monaco-button, button, .monaco-text-button'),
      };
    });
})()`;

/**
 * Raw text crosses only the in-memory CDP response so it can be matched with the
 * exact production selector. It is never put into a structured observation.
 */
export const regenerationDiagnosticDomScript = `(() => {
  const normalize = value => (value || '').replace(/\\s+/g, ' ').trim();
  const geometry = element => {
    if (!(element instanceof HTMLElement)) return { displayed: false, inViewport: false };
    const rect = element.getBoundingClientRect(), style = getComputedStyle(element);
    const displayed = rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
    return { displayed, inViewport: displayed && rect.bottom > 0 && rect.right > 0 && rect.top < innerHeight && rect.left < innerWidth };
  };
  const visible = element => geometry(element).inViewport;
  const rawContainers = Array.from(document.querySelectorAll(
    '.quick-input-widget, .monaco-dialog-box, [role="dialog"], .notification-toast, .notification-list-item'
  ));
  const semanticContainer = container => {
    const notificationRow = container.classList.contains('monaco-list-row') &&
      !!container.closest('.notifications-center .notifications-list-container') &&
      !!container.querySelector('.notification-list-item');
    const nestedBlockingUi = (container.classList.contains('monaco-dialog-box') ||
      (container.getAttribute('role') === 'dialog' && !notificationRow)) &&
      !!container.closest('.notification-list-item');
    if (container.classList.contains('quick-input-widget') || nestedBlockingUi) return container;
    return (container.classList.contains('notification-list-item') ? container : container.closest('.notification-list-item')) ||
      container.querySelector('.notification-list-item') ||
      (container.classList.contains('notification-toast') ? container : container.closest('.notification-toast')) ||
      container.querySelector('.notification-toast') ||
      container;
  };
  const found = Array.from(new Set(rawContainers.map(semanticContainer)));
  const all = found.slice(0, 128);
  const distinct = all.filter(container => !all.some(other =>
    other !== container && other.contains(container) && geometry(other).inViewport === geometry(container).inViewport &&
    !((other.classList.contains('notification-toast') || other.classList.contains('notification-list-item')) &&
      !(container.classList.contains('notification-toast') || container.classList.contains('notification-list-item')))
  ));
  const candidates = distinct.slice(0, 64).map(container => {
    const g = geometry(container);
    const quick = container.classList.contains('quick-input-widget');
    const notificationRow = container.classList.contains('monaco-list-row') &&
      !!container.closest('.notifications-center .notifications-list-container') &&
      !!container.querySelector('.notification-list-item');
    const nestedBlockingUi = (container.classList.contains('monaco-dialog-box') ||
      (container.getAttribute('role') === 'dialog' && !notificationRow)) &&
      !!container.closest('.notification-list-item');
    const retainedItem = nestedBlockingUi
      ? null
      : container.classList.contains('notification-list-item')
        ? container
        : container.closest('.notification-list-item') || container.querySelector('.notification-list-item');
    const retained = !!retainedItem?.closest('.notifications-center .notifications-list-container');
    const notification = retained || container.classList.contains('notification-toast');
    const retainedRow = retained ? retainedItem.closest('.monaco-list-row') || retainedItem : null;
    const semanticIdentity = retainedRow
      ? [
          ['id', retainedRow.id],
          ['data-id', retainedRow.getAttribute('data-id')],
          ['data-index', retainedRow.getAttribute('data-index')],
          ['aria-posinset', retainedRow.getAttribute('aria-posinset')],
          ['aria-rowindex', retainedRow.getAttribute('aria-rowindex')],
        ].find(([, value]) => value)?.join(':') || null
      : null;
    const raw = normalize(container.innerText || container.textContent || '');
    const relevant = /Detected an Azure Logic App project|configuration files will be regenerated/i.test(raw);
    const allOptions = Array.from(container.querySelectorAll('a.monaco-button, button, .monaco-text-button, .monaco-list-row, [role="option"]'));
    const options = allOptions.slice(0, 128)
      .filter(option => /^yes$/i.test(normalize(option.querySelector('.label-name')?.textContent || option.textContent)));
    const states = options.map(option => {
      const state = geometry(option), rect = option.getBoundingClientRect();
      const hit = state.inViewport ? document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2) : null;
      return {
        visible: state.inViewport,
        disabled: option.hasAttribute('disabled'),
        ariaDisabled: option.getAttribute('aria-disabled') === 'true',
        obstructed: state.inViewport && (!hit || (hit !== option && !option.contains(hit))),
        point: state.inViewport && hit && (hit === option || option.contains(hit))
          ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
          : null,
      };
    });
    const actionable = states.filter(state => state.visible && !state.disabled && !state.ariaDisabled && !state.obstructed && state.point);
    return {
      kind: quick ? 'quickInput' : notification ? 'notification' : 'dialog',
      retained,
      semanticIdentity,
      text: relevant ? raw.slice(0, 8192) : '',
      displayed: g.displayed,
      inViewport: g.inViewport,
      inactive: quick && (container.inert || container.classList.contains('quick-input-widget-closing')),
      yesCount: Math.min(states.length, 64),
      visibleYesCount: Math.min(states.filter(state => state.visible).length, 64),
      disabledYesCount: Math.min(states.filter(state => state.disabled).length, 64),
      ariaDisabledYesCount: Math.min(states.filter(state => state.ariaDisabled).length, 64),
      obstructedYesCount: Math.min(states.filter(state => state.obstructed).length, 64),
      yesPoint: states.length === 1 && actionable.length === 1 ? actionable[0].point : null,
      truncated: relevant && (raw.length > 8192 || allOptions.length > 128 || states.length > 64),
    };
  });
  const centers = Array.from(document.querySelectorAll('.notifications-center'));
  const retainedItems = Array.from(document.querySelectorAll('.notification-list-item'));
  const listSizes = Array.from(document.querySelectorAll('.notifications-center [aria-setsize]'))
    .map(element => Number(element.getAttribute('aria-setsize')))
    .filter(value => Number.isSafeInteger(value) && value >= 0);
  const scrollHeights = Array.from(document.querySelectorAll(
    '.notifications-center .notifications-list-container .monaco-scrollable-element'
  )).filter(visible).map(element => element.scrollHeight);
  const hash = value => {
    let first = 2166136261, second = 2246822519;
    for (let index = 0; index < value.length; index++) {
      const code = value.charCodeAt(index);
      first = Math.imul(first ^ code, 16777619);
      second = Math.imul(second ^ code, 3266489917);
    }
    return [first >>> 0, second >>> 0].map(value => value.toString(16).padStart(8, '0')).join('');
  };
  const orderFingerprint = hash(retainedItems.slice(0, 64).map(item => {
    const row = item.closest('.monaco-list-row') || item;
    const opaqueId = row.id || row.getAttribute('data-id') || '';
    const text = normalize(item.innerText || item.textContent || '').slice(0, 8192);
    const actions = Array.from(item.querySelectorAll('a.monaco-button, button, .monaco-text-button'))
      .slice(0, 64)
      .map(action => normalize(action.querySelector('.label-name')?.textContent || action.textContent))
      .join('|');
    return [hash(opaqueId), hash(text), hash(actions)].join('.');
  }).join(';'));
  const declaredLogicalCount = listSizes.length > 0 ? Math.max(...listSizes) : null;
  const listSnapshot = centers.length === 1 && scrollHeights.length <= 1
    ? [declaredLogicalCount ?? -1, scrollHeights[0] ?? 0, orderFingerprint].join(':')
    : null;
  const labeled = Array.from(document.querySelectorAll('[aria-label], [title]'));
  const dndControls = labeled.slice(0, 2000).filter(element =>
    visible(element) && /do not disturb/i.test((element.getAttribute('aria-label') || '') + ' ' + (element.getAttribute('title') || ''))
  );
  const dndStates = dndControls.map(element => element.getAttribute('aria-pressed') || element.getAttribute('aria-checked'))
    .filter(value => value === 'true' || value === 'false');
  return {
    timeOrigin: performance.timeOrigin,
    sampledAtMs: Date.now(),
    documentVisible: document.visibilityState === 'visible',
    documentFocused: document.hasFocus(),
    centerMounted: centers.length > 0,
    centerVisible: centers.some(visible),
    toastCount: Math.min(document.querySelectorAll('.notification-toast').length, 64),
    retainedCount: Math.min(retainedItems.length, 64),
    declaredLogicalCount,
    listSnapshot,
    dnd: labeled.length <= 2000 && dndStates.length === 1 ? (dndStates[0] === 'true' ? 'on' : 'off') : 'unknown',
    truncated: rawContainers.length > 128 || found.length > 128 || distinct.length > 64 || candidates.some(candidate => candidate.truncated),
    candidates,
  };
})()`;

export type RegenerationWorkbenchSampler = (
  cdp: CdpEvaluator,
  expectation: RegularWorkbenchOwnershipExpectation,
  deadline: number,
  pinnedPaths?: readonly PhysicalPathIdentity[]
) => Promise<{ before: RegularWorkbenchOwnershipState; raw: RawWorkbenchState; owner: RegularWorkbenchOwnershipState }>;

export class PhysicalWorkspaceUnavailable extends Error {}
export class PhysicalWorkspaceMismatch extends Error {}
export class RegenerationContextGenerationChanged extends Error {}

const ownershipState = (
  state: Omit<RegularWorkbenchOwnershipState, 'shellOwned' | 'owned'>,
  expectation: RegularWorkbenchOwnershipExpectation
): RegularWorkbenchOwnershipState => ({
  ...state,
  shellOwned: matchesRegularWorkbenchShell(state, expectation),
  owned: matchesRegularWorkbenchOwnership(state, expectation),
});

export const sampleRegenerationWorkbench: RegenerationWorkbenchSampler = async (cdp, expectation, deadline) => {
  const targetId = cdp.targetId;
  const generation = cdp.contextGeneration;
  if (!targetId || typeof generation !== 'number' || !Number.isSafeInteger(generation)) {
    throw new PhysicalWorkspaceUnavailable();
  }
  const evaluate = async <T>(expression: string): Promise<T> => {
    try {
      return await cdp.evaluate<T>(undefined, expression, {
        timeoutMs: Math.max(1, Math.min(750, deadline - Date.now())),
      });
    } catch (error) {
      if (error instanceof Error && /timed out/i.test(error.message)) {
        throw error;
      }
      throw new PhysicalWorkspaceUnavailable();
    }
  };
  const beforeRaw = await evaluate<Omit<RegularWorkbenchOwnershipState, 'shellOwned' | 'owned'>>(regularWorkbenchOwnershipScript);
  const raw = await evaluate<RawWorkbenchState>(regenerationDiagnosticDomScript);
  const ownerRaw = await evaluate<Omit<RegularWorkbenchOwnershipState, 'shellOwned' | 'owned'>>(regularWorkbenchOwnershipScript);
  if (
    !beforeRaw ||
    !raw ||
    !ownerRaw ||
    beforeRaw.timeOrigin !== raw.timeOrigin ||
    beforeRaw.timeOrigin !== ownerRaw.timeOrigin ||
    cdp.targetId !== targetId
  ) {
    throw new PhysicalWorkspaceUnavailable();
  }
  if (cdp.contextGeneration !== generation) {
    throw new RegenerationContextGenerationChanged();
  }
  return { before: ownershipState(beforeRaw, expectation), owner: ownershipState(ownerRaw, expectation), raw };
};

/** Reads each authority surface sequentially and rejects any target, context, document or physical-path transition. */
export const samplePhysicalRegenerationWorkbench: RegenerationWorkbenchSampler = async (cdp, expectation, deadline, pinnedPaths) => {
  const targetId = cdp.targetId;
  const generation = cdp.contextGeneration;
  if (!pinnedPaths || !targetId || typeof generation !== 'number' || !Number.isSafeInteger(generation)) {
    throw new PhysicalWorkspaceUnavailable();
  }
  const evaluate = async <T>(expression: string): Promise<T> => {
    try {
      return await cdp.evaluate<T>(undefined, expression, {
        timeoutMs: Math.max(1, Math.min(750, deadline - Date.now())),
      });
    } catch (error) {
      if (error instanceof Error && /timed out/i.test(error.message)) {
        throw error;
      }
      throw new PhysicalWorkspaceUnavailable();
    }
  };
  const beforeRaw = await evaluate<Omit<RegularWorkbenchOwnershipState, 'shellOwned' | 'owned'>>(regularWorkbenchOwnershipScript);
  const physical = await evaluate<LivePhysicalWorkspace>(livePhysicalWorkspaceExpression);
  const raw = await evaluate<RawWorkbenchState>(regenerationDiagnosticDomScript);
  const ownerRaw = await evaluate<Omit<RegularWorkbenchOwnershipState, 'shellOwned' | 'owned'>>(regularWorkbenchOwnershipScript);
  if (
    !physical ||
    !beforeRaw ||
    !raw ||
    !ownerRaw ||
    physical.timeOrigin !== beforeRaw.timeOrigin ||
    physical.timeOrigin !== raw.timeOrigin ||
    physical.timeOrigin !== ownerRaw.timeOrigin
  ) {
    throw new PhysicalWorkspaceUnavailable();
  }
  if (cdp.targetId !== targetId) {
    throw new PhysicalWorkspaceUnavailable();
  }
  if (cdp.contextGeneration !== generation) {
    throw new RegenerationContextGenerationChanged();
  }
  let timer: NodeJS.Timeout | undefined;
  try {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      throw new PhysicalWorkspaceUnavailable();
    }
    await Promise.race([
      physicalWorkspacePaths(physical, expectation, pinnedPaths),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new PhysicalWorkspaceUnavailable()), remaining);
      }),
    ]);
  } catch (error) {
    if (error instanceof Error && error.message === 'physical workspace mismatch') {
      throw new PhysicalWorkspaceMismatch();
    }
    throw new PhysicalWorkspaceUnavailable();
  } finally {
    clearTimeout(timer);
  }
  if (cdp.targetId !== targetId) {
    throw new PhysicalWorkspaceUnavailable();
  }
  if (cdp.contextGeneration !== generation) {
    throw new RegenerationContextGenerationChanged();
  }
  const before = ownershipState(beforeRaw, expectation);
  const owner = ownershipState(ownerRaw, expectation);
  return { before, owner, raw };
};

function category(text: string, appDir: string, kind: CandidateKind): CandidateCategory {
  const project = initializationPromptProjectPath(text);
  if (project !== undefined) {
    return isSamePromptProjectPath(project, appDir) ? 'initialization' : 'other-project';
  }
  return kind === 'dialog' && text.includes(regenerationOverwriteMessage) ? 'overwrite' : 'other';
}

export function sanitizeRegenerationDiagnosticState(
  raw: RawWorkbenchState,
  shellOwned: boolean,
  firstTimeOrigin: number | undefined,
  appDir: string
): SafeWorkbenchState {
  const relevant = raw.candidates
    .map((candidate) => ({ candidate, category: category(candidate.text, appDir, candidate.kind) }))
    .filter((entry) => entry.category !== 'other');
  const duplicateInitialization = relevant.filter((entry) => entry.category === 'initialization' && entry.candidate.inViewport).length > 1;
  const duplicateOverwrite = relevant.filter((entry) => entry.category === 'overwrite' && entry.candidate.inViewport).length > 1;
  return {
    shellOwned,
    documentVisible: raw.documentVisible,
    documentFocused: raw.documentFocused,
    documentChanged: firstTimeOrigin !== undefined && raw.timeOrigin !== firstTimeOrigin,
    centerMounted: raw.centerMounted,
    centerVisible: raw.centerVisible,
    toastCount: raw.toastCount,
    retainedCount: raw.retainedCount,
    dnd: raw.dnd,
    blockingUiVisible: raw.candidates.some((candidate) => candidate.kind !== 'notification' && candidate.inViewport && !candidate.inactive),
    truncated: raw.truncated || relevant.length > maxCandidates,
    candidates: relevant.slice(0, maxCandidates).map(({ candidate, category: candidateCategory }) => {
      const reasonCodes: string[] = [];
      if (candidateCategory === 'other-project') {
        reasonCodes.push('wrong-project');
      }
      if (!candidate.displayed) {
        reasonCodes.push('hidden');
      } else if (!candidate.inViewport) {
        reasonCodes.push('out-of-viewport');
      }
      if (candidate.inactive) {
        reasonCodes.push('inactive');
      }
      if (candidate.yesCount === 0) {
        reasonCodes.push('missing-yes');
      } else if (candidate.visibleYesCount === 0) {
        reasonCodes.push('yes-not-visible');
      }
      if (candidate.disabledYesCount > 0) {
        reasonCodes.push('disabled-yes');
      }
      if (candidate.ariaDisabledYesCount > 0) {
        reasonCodes.push('aria-disabled-yes');
      }
      if (candidate.obstructedYesCount > 0) {
        reasonCodes.push('obstructed-yes');
      }
      if (
        (candidateCategory === 'initialization' && duplicateInitialization) ||
        (candidateCategory === 'overwrite' && duplicateOverwrite)
      ) {
        reasonCodes.push('duplicate-candidate');
      }
      if (!shellOwned) {
        reasonCodes.push('workbench-not-owned');
      }
      if (firstTimeOrigin !== undefined && raw.timeOrigin !== firstTimeOrigin) {
        reasonCodes.push('document-changed');
      }
      if (reasonCodes.length === 0) {
        reasonCodes.push('candidate-observed');
      }
      return { kind: candidate.kind, category: candidateCategory, yesCount: candidate.yesCount, reasonCodes };
    }),
  };
}

interface NotificationCenterAffordanceState {
  centerVisible: boolean;
  candidateCount: number;
  truncated: boolean;
  point: Point | null;
}

interface NotificationCenterScrollState {
  centerCount: number;
  scrollableCount: number;
  atStart: boolean;
  atEnd: boolean;
  point: Point | null;
  deltaY: number;
}

export const notificationCenterAffordanceScript = `(() => {
  const visible = element => {
    if (!(element instanceof HTMLElement)) return false;
    const rect = element.getBoundingClientRect(), style = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden' &&
      rect.bottom > 0 && rect.right > 0 && rect.top < innerHeight && rect.left < innerWidth;
  };
  const point = element => {
    const rect = element.getBoundingClientRect(), value = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    const hit = document.elementFromPoint(value.x, value.y);
    return hit && (hit === element || element.contains(hit)) ? value : null;
  };
  const centerVisible = Array.from(document.querySelectorAll('.notifications-center')).some(visible);
  const raw = Array.from(document.querySelectorAll(
    '#status\\\\.notifications, .statusbar-item, .statusbar [aria-label], .statusbar [title]'
  ));
  const unique = Array.from(new Set(raw.map(element => element.closest('.statusbar-item') || element)))
    .filter(element => {
      if (!visible(element) || element.getAttribute('aria-disabled') === 'true' || element.hasAttribute('disabled')) return false;
      if (!element.closest('.statusbar, #workbench\\\\.parts\\\\.statusbar')) return false;
      const label = [
        element.id,
        element.getAttribute('aria-label'),
        element.getAttribute('title'),
        element.textContent
      ].filter(Boolean).join(' ').replace(/\\s+/g, ' ').trim().toLowerCase();
      return /(^|\\s)(no )?notifications?(\\s|$|\\()/.test(label);
    });
  const hitTestable = unique.map(element => ({ element, point: point(element) })).filter(value => value.point);
  return {
    centerVisible,
    candidateCount: Math.min(hitTestable.length, 64),
    truncated: raw.length > 256 || unique.length > 64,
    point: hitTestable.length === 1 ? hitTestable[0].point : null,
  };
})()`;

export const notificationCenterScrollStateScript = `(() => {
  const visible = element => {
    if (!(element instanceof HTMLElement)) return false;
    const rect = element.getBoundingClientRect(), style = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden' &&
      rect.bottom > 0 && rect.right > 0 && rect.top < innerHeight && rect.left < innerWidth;
  };
  const centers = Array.from(document.querySelectorAll('.notifications-center')).filter(visible);
  if (centers.length !== 1) {
    return { centerCount: Math.min(centers.length, 64), scrollableCount: 0, atStart: false, atEnd: false, point: null, deltaY: 0 };
  }
  const center = centers[0];
  const primary = Array.from(center.querySelectorAll('.notifications-list-container .monaco-scrollable-element'))
    .filter(visible).filter(element => element.scrollHeight > element.clientHeight + 1);
  const fallback = Array.from(center.querySelectorAll('.notifications-list-container .monaco-list, .notifications-list-container'))
    .filter(visible).filter(element => element.scrollHeight > element.clientHeight + 1);
  const scrollable = primary.length > 0 ? primary : fallback;
  if (scrollable.length === 0) {
    return { centerCount: 1, scrollableCount: 0, atStart: true, atEnd: true, point: null, deltaY: 0 };
  }
  if (scrollable.length !== 1) {
    return {
      centerCount: 1,
      scrollableCount: Math.min(scrollable.length, 64),
      atStart: false,
      atEnd: false,
      point: null,
      deltaY: 0,
    };
  }
  const element = scrollable[0], rect = element.getBoundingClientRect();
  const value = { x: rect.left + rect.width / 2, y: rect.top + Math.min(rect.height / 2, Math.max(1, rect.height - 2)) };
  const hit = document.elementFromPoint(value.x, value.y);
  return {
    centerCount: 1,
    scrollableCount: 1,
    atStart: element.scrollTop <= 1,
    atEnd: element.scrollTop + element.clientHeight >= element.scrollHeight - 1,
    point: hit && (hit === element || element.contains(hit)) ? value : null,
    deltaY: Math.max(100, Math.min(800, Math.round(element.clientHeight * 0.8))),
  };
})()`;

export const retainedNotificationRevealScript = (appDir: string, semanticIdentity: string, listSnapshot: string): string => `(() => {
  const normalize = value => (value || '').replace(/\\s+/g, ' ').trim();
  const expected = ${JSON.stringify(appDir)};
  const expectedIdentity = ${JSON.stringify(semanticIdentity)};
  const expectedSnapshot = ${JSON.stringify(listSnapshot)};
  const windowsPath = value => /^[a-z]:[\\\\/]/i.test(value) || /^\\\\\\\\/.test(value);
  const comparable = value => windowsPath(value)
    ? value.replace(/\\//g, '\\\\').replace(/\\\\+$/g, '').toLowerCase()
    : value.replace(/\\/+/g, '/').replace(/\\/+$/g, '');
  const visible = element => {
    if (!(element instanceof HTMLElement)) return false;
    const rect = element.getBoundingClientRect(), style = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden' &&
      rect.bottom > 0 && rect.right > 0 && rect.top < innerHeight && rect.left < innerWidth;
  };
  const centers = Array.from(document.querySelectorAll('.notifications-center')).filter(visible);
  if (centers.length !== 1) return { marker: 'retained-target-reveal-v1', centerCount: centers.length, visibleTargetCount: 0, matchingTargetCount: 0, yesCount: 0, snapshotMatch: false, scrolled: false };
  const retainedItems = Array.from(centers[0].querySelectorAll('.notification-list-item'));
  const listSizes = Array.from(centers[0].querySelectorAll('[aria-setsize]'))
    .map(element => Number(element.getAttribute('aria-setsize')))
    .filter(value => Number.isSafeInteger(value) && value >= 0);
  const scrollHeights = Array.from(centers[0].querySelectorAll(
    '.notifications-list-container .monaco-scrollable-element'
  )).filter(visible).map(element => element.scrollHeight);
  const hash = value => {
    let first = 2166136261, second = 2246822519;
    for (let index = 0; index < value.length; index++) {
      const code = value.charCodeAt(index);
      first = Math.imul(first ^ code, 16777619);
      second = Math.imul(second ^ code, 3266489917);
    }
    return [first >>> 0, second >>> 0].map(value => value.toString(16).padStart(8, '0')).join('');
  };
  const fingerprint = hash(retainedItems.slice(0, 64).map(item => {
    const row = item.closest('.monaco-list-row') || item;
    const opaqueId = row.id || row.getAttribute('data-id') || '';
    const text = normalize(item.innerText || item.textContent || '').slice(0, 8192);
    const actions = Array.from(item.querySelectorAll('a.monaco-button, button, .monaco-text-button'))
      .slice(0, 64)
      .map(action => normalize(action.querySelector('.label-name')?.textContent || action.textContent))
      .join('|');
    return [hash(opaqueId), hash(text), hash(actions)].join('.');
  }).join(';'));
  const declared = listSizes.length > 0 ? Math.max(...listSizes) : -1;
  const currentSnapshot = scrollHeights.length <= 1 ? [declared, scrollHeights[0] ?? 0, fingerprint].join(':') : null;
  const visibleTargets = retainedItems.filter(item => {
    const project = /Detected an Azure Logic App project "([^"]+)"[\\s\\S]*Initialize for optimal use with VS Code\\?/i
      .exec(normalize(item.innerText || item.textContent || ''))?.[1];
    return visible(item) && !!project && windowsPath(project) === windowsPath(expected) && comparable(project) === comparable(expected);
  });
  const identity = item => {
    const row = item.closest('.monaco-list-row') || item;
    const values = {
      id: row.id,
      'data-id': row.getAttribute('data-id'),
      'data-index': row.getAttribute('data-index'),
      'aria-posinset': row.getAttribute('aria-posinset'),
      'aria-rowindex': row.getAttribute('aria-rowindex'),
    };
    const separator = expectedIdentity.indexOf(':');
    const kind = separator < 0 ? '' : expectedIdentity.slice(0, separator);
    const value = separator < 0 ? '' : expectedIdentity.slice(separator + 1);
    return values[kind] === value;
  };
  const targets = visibleTargets.filter(identity);
  if (visibleTargets.length !== 1 || targets.length !== 1 || currentSnapshot !== expectedSnapshot) {
    return { marker: 'retained-target-reveal-v1', centerCount: 1, visibleTargetCount: visibleTargets.length, matchingTargetCount: targets.length, yesCount: 0, snapshotMatch: currentSnapshot === expectedSnapshot, scrolled: false };
  }
  const yes = Array.from(targets[0].querySelectorAll('a.monaco-button, button, .monaco-text-button'))
    .filter(option => /^yes$/i.test(normalize(option.querySelector('.label-name')?.textContent || option.textContent)));
  if (yes.length > 1) {
    return { marker: 'retained-target-reveal-v1', centerCount: 1, visibleTargetCount: 1, matchingTargetCount: 1, yesCount: yes.length, snapshotMatch: true, scrolled: false };
  }
  const target = yes[0] || targets[0].closest('.monaco-list-row') || targets[0];
  if (!(target instanceof HTMLElement)) {
    return { marker: 'retained-target-reveal-v1', centerCount: 1, visibleTargetCount: 1, matchingTargetCount: 1, yesCount: yes.length, snapshotMatch: true, scrolled: false };
  }
  target.scrollIntoView({ block: 'center', inline: 'nearest' });
  return { marker: 'retained-target-reveal-v1', centerCount: 1, visibleTargetCount: 1, matchingTargetCount: 1, yesCount: yes.length, snapshotMatch: true, scrolled: true };
})()`;

export class NotificationCenterInspectionUnavailable extends Error {
  constructor(readonly reason: NotificationCenterInspectionReason) {
    super(reason);
  }
}

export async function inspectRegenerationNotificationCenter(options: {
  cdp: CdpConnection;
  input: RegenerationInputTracker;
  expectation: RegularWorkbenchOwnershipExpectation;
  appDir: string;
  deadline: number;
  expectedTargetId: string | undefined;
  expectedTimeOrigin: number | undefined;
  expectedContextGeneration: number | undefined;
  admittedDocument?: CdpMainDocumentIdentity;
  pinnedPaths?: readonly PhysicalPathIdentity[];
  sampler?: RegenerationWorkbenchSampler;
  now?: () => number;
  allowReveal?: boolean;
  wait?: (remainingMs: number) => Promise<void>;
  revealState?: { attempted: boolean };
  targetRevealState?: { attemptedKeys: Set<string> };
  targetActivation?: {
    capture: () => Promise<void>;
    activated: boolean;
    timeOrigin?: number;
  };
  assertInputAuthority?: () => Promise<void>;
}): Promise<NotificationCenterInspection> {
  const result = initialNotificationCenterInspection();
  const sample = options.sampler ?? samplePhysicalRegenerationWorkbench;
  const now = options.now ?? Date.now;
  const remaining = (maximum: number): number => {
    const value = options.deadline - now();
    if (value <= 0) {
      throw new NotificationCenterInspectionUnavailable('inspection-timeout');
    }
    return Math.max(1, Math.min(maximum, value));
  };
  const assertSafe = (): void => {
    if (options.input.uncertain || options.input.pending > 0) {
      throw new NotificationCenterInspectionUnavailable('uncertain-input');
    }
    if (
      !options.expectedTargetId ||
      options.cdp.targetId !== options.expectedTargetId ||
      typeof options.expectedTimeOrigin !== 'number' ||
      !Number.isFinite(options.expectedTimeOrigin) ||
      options.expectedTimeOrigin <= 0 ||
      (options.admittedDocument
        ? options.admittedDocument.targetId !== options.expectedTargetId || options.admittedDocument.invalidated !== false
        : options.cdp.contextGeneration !== options.expectedContextGeneration)
    ) {
      throw new NotificationCenterInspectionUnavailable('identity-unavailable');
    }
  };
  const bounded: CdpEvaluator = {
    get targetId() {
      return options.cdp.targetId;
    },
    get contextGeneration() {
      return options.cdp.contextGeneration;
    },
    evaluate: (contextId, expression, evaluateOptions) =>
      options.cdp.evaluate(contextId, expression, { timeoutMs: remaining(Math.min(evaluateOptions?.timeoutMs ?? 750, 750)) }),
    send: (method, params, sendOptions) =>
      options.input.send(method, () =>
        options.cdp.send(method, params, { timeoutMs: remaining(Math.min(sendOptions?.timeoutMs ?? 1000, 1000)) })
      ),
  };
  const assertInputAuthority = async (): Promise<void> => {
    assertSafe();
    await options.assertInputAuthority?.();
    assertSafe();
  };
  const wait =
    options.wait ??
    (async (remainingMs: number) => {
      await bounded.evaluate(undefined, 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))', {
        timeoutMs: Math.max(1, Math.min(750, remainingMs)),
      });
    });
  const read = async () => {
    assertSafe();
    let state: Awaited<ReturnType<RegenerationWorkbenchSampler>>;
    try {
      state = await sample(bounded, options.expectation, options.deadline, options.pinnedPaths);
    } catch (error) {
      if (error instanceof PhysicalWorkspaceUnavailable) {
        throw new NotificationCenterInspectionUnavailable('identity-unavailable');
      }
      if (
        !(error instanceof RegenerationContextGenerationChanged) ||
        !options.targetActivation ||
        !options.admittedDocument ||
        options.input.hasPendingInput()
      ) {
        throw error;
      }
      // Reacquire only after proven child-context churn. The admitted main
      // document tracker rejects main-frame/ambiguous lifecycle changes.
      assertSafe();
      state = await sample(bounded, options.expectation, options.deadline, options.pinnedPaths);
    }
    assertSafe();
    if (
      !state.before.owned ||
      !state.owner.owned ||
      state.before.timeOrigin !== options.expectedTimeOrigin ||
      state.owner.timeOrigin !== options.expectedTimeOrigin ||
      state.raw.timeOrigin !== options.expectedTimeOrigin
    ) {
      throw new NotificationCenterInspectionUnavailable('identity-unavailable');
    }
    const safe = sanitizeRegenerationDiagnosticState(state.raw, state.owner.shellOwned, options.expectedTimeOrigin, options.appDir);
    if (safe.documentChanged) {
      throw new NotificationCenterInspectionUnavailable('identity-unavailable');
    }
    if (!safe.documentVisible || !safe.documentFocused) {
      throw new NotificationCenterInspectionUnavailable('workbench-not-active');
    }
    if (safe.blockingUiVisible) {
      throw new NotificationCenterInspectionUnavailable(options.targetActivation ? 'temporarily-blocked' : 'blocking-or-ambiguous-ui');
    }
    result.sampleCount = Math.min(1_000_000, result.sampleCount + 1);
    result.retainedCount = Math.max(result.retainedCount, state.raw.retainedCount);
    const retained = state.raw.candidates.filter((candidate) => candidate.retained);
    result.targetInitializationCount = Math.max(
      result.targetInitializationCount,
      retained.filter((candidate) => category(candidate.text, options.appDir, candidate.kind) === 'initialization').length
    );
    result.otherProjectCount = Math.max(
      result.otherProjectCount,
      retained.filter((candidate) => category(candidate.text, options.appDir, candidate.kind) === 'other-project').length
    );
    result.truncated ||= safe.truncated;
    return { safe, raw: state.raw };
  };
  const unavailable = (reason: NotificationCenterInspectionReason): NotificationCenterInspection => ({
    ...result,
    availability: 'unavailable',
    target: 'unknown',
    reason,
    targetInitializationCount: 0,
    bottomVerified: false,
  });
  const readAffordance = async (): Promise<NotificationCenterAffordanceState> =>
    bounded.evaluate<NotificationCenterAffordanceState>(undefined, notificationCenterAffordanceScript, {
      timeoutMs: remaining(750),
    });
  const dispatchAffordanceEvent = async (
    type: 'mouseMoved' | 'mousePressed' | 'mouseReleased',
    buttons: number,
    button: 'none' | 'left',
    beforeDispatch?: () => void
  ): Promise<void> => {
    await read();
    await assertInputAuthority();
    await read();
    const affordance = await readAffordance();
    assertSafe();
    if (affordance.truncated || affordance.candidateCount !== 1 || !affordance.point) {
      throw new NotificationCenterInspectionUnavailable(
        affordance.truncated || affordance.candidateCount > 1 ? 'affordance-ambiguous' : 'affordance-unavailable'
      );
    }
    beforeDispatch?.();
    await bounded.send('Input.dispatchMouseEvent', {
      type,
      x: affordance.point.x,
      y: affordance.point.y,
      button,
      buttons,
      ...(type === 'mouseMoved' ? {} : { clickCount: 1 }),
    });
  };
  const visibleRetainedInitializationTargets = (raw: RawWorkbenchState): RawCandidate[] => {
    if (raw.truncated) {
      throw new NotificationCenterInspectionUnavailable('target-ambiguous');
    }
    const targets = raw.candidates.filter(
      (candidate) =>
        candidate.retained &&
        candidate.displayed &&
        candidate.inViewport &&
        category(candidate.text, options.appDir, candidate.kind) === 'initialization'
    );
    if (targets.length > 1) {
      throw new NotificationCenterInspectionUnavailable('target-ambiguous');
    }
    return targets;
  };
  const retainedInitializationPoint = (raw: RawWorkbenchState, expectedListSnapshot?: string): Point => {
    const targets = visibleRetainedInitializationTargets(raw);
    if (targets.length !== 1) {
      throw new NotificationCenterInspectionUnavailable('target-unactionable');
    }
    const target = targets[0];
    if (expectedListSnapshot !== undefined && raw.listSnapshot !== expectedListSnapshot) {
      throw new NotificationCenterInspectionUnavailable('list-changed');
    }
    if (target.yesCount > 1) {
      throw new NotificationCenterInspectionUnavailable('target-ambiguous');
    }
    if (
      !target.displayed ||
      !target.inViewport ||
      target.inactive ||
      target.yesCount === 0 ||
      target.visibleYesCount !== 1 ||
      target.disabledYesCount !== 0 ||
      target.ariaDisabledYesCount !== 0 ||
      target.obstructedYesCount !== 0 ||
      !target.yesPoint
    ) {
      throw new NotificationCenterInspectionUnavailable('target-unactionable');
    }
    return target.yesPoint;
  };
  const dispatchRetainedTargetEvent = async (
    type: 'mouseMoved' | 'mousePressed' | 'mouseReleased',
    buttons: number,
    button: 'none' | 'left',
    listSnapshot: string,
    beforeDispatch?: () => void
  ): Promise<void> => {
    await assertInputAuthority();
    const state = await read();
    const point = retainedInitializationPoint(state.raw, listSnapshot);
    assertSafe();
    beforeDispatch?.();
    await bounded.send('Input.dispatchMouseEvent', {
      type,
      x: point.x,
      y: point.y,
      button,
      buttons,
      ...(type === 'mouseMoved' ? {} : { clickCount: 1 }),
    });
  };
  const activateRetainedTarget = async (state: Awaited<ReturnType<typeof read>>, listSnapshot: string): Promise<void> => {
    retainedInitializationPoint(state.raw, listSnapshot);
    await options.targetActivation?.capture();
    const current = await read();
    retainedInitializationPoint(current.raw, listSnapshot);
    const click = options.input.beginLogicalInput();
    try {
      await dispatchRetainedTargetEvent('mouseMoved', 0, 'none', listSnapshot, click.markDispatchStarted);
      await dispatchRetainedTargetEvent('mousePressed', 1, 'left', listSnapshot, () => {
        click.markDispatchStarted();
        click.markPressed();
      });
      await dispatchRetainedTargetEvent('mouseReleased', 0, 'left', listSnapshot, click.markDispatchStarted);
      click.complete();
      if (options.targetActivation) {
        options.targetActivation.activated = true;
        options.targetActivation.timeOrigin = current.raw.timeOrigin;
      }
    } catch (error) {
      click.fail();
      throw error;
    }
  };
  const revealRetainedTargetAction = async (
    state: Awaited<ReturnType<typeof read>>,
    listSnapshot: string
  ): Promise<Awaited<ReturnType<typeof read>>> => {
    const targets = visibleRetainedInitializationTargets(state.raw);
    if (targets.length !== 1) {
      throw new NotificationCenterInspectionUnavailable(targets.length > 1 ? 'target-ambiguous' : 'target-unactionable');
    }
    if (targets[0].yesCount > 1) {
      throw new NotificationCenterInspectionUnavailable('target-ambiguous');
    }
    if (targets[0].yesCount !== 1) {
      throw new NotificationCenterInspectionUnavailable('target-unactionable');
    }
    if (!targets[0].semanticIdentity) {
      throw new NotificationCenterInspectionUnavailable('target-unactionable');
    }
    if (state.raw.listSnapshot !== listSnapshot) {
      throw new NotificationCenterInspectionUnavailable('list-changed');
    }
    const revealKey = `${listSnapshot}|${targets[0].semanticIdentity}`;
    if (options.targetRevealState) {
      if (options.targetRevealState.attemptedKeys.has(revealKey)) {
        throw new NotificationCenterInspectionUnavailable('target-unactionable');
      }
      if (options.targetRevealState.attemptedKeys.size >= maxCandidates) {
        throw new NotificationCenterInspectionUnavailable('target-ambiguous');
      }
      options.targetRevealState.attemptedKeys.add(revealKey);
    }
    await assertInputAuthority();
    const revealed = await bounded.evaluate<{
      marker: string;
      centerCount: number;
      visibleTargetCount: number;
      matchingTargetCount: number;
      yesCount: number;
      snapshotMatch: boolean;
      scrolled: boolean;
    }>(undefined, retainedNotificationRevealScript(options.appDir, targets[0].semanticIdentity, listSnapshot), {
      timeoutMs: remaining(750),
    });
    assertSafe();
    if (revealed?.marker !== 'retained-target-reveal-v1' || revealed.centerCount !== 1) {
      throw new NotificationCenterInspectionUnavailable('center-transitioning');
    }
    if (revealed.visibleTargetCount > 1 || revealed.matchingTargetCount > 1 || revealed.yesCount > 1) {
      throw new NotificationCenterInspectionUnavailable('target-ambiguous');
    }
    if (!revealed.snapshotMatch || revealed.visibleTargetCount !== 1 || revealed.matchingTargetCount !== 1) {
      throw new NotificationCenterInspectionUnavailable('list-changed');
    }
    if (revealed.yesCount !== 1 || !revealed.scrolled) {
      throw new NotificationCenterInspectionUnavailable('target-unactionable');
    }
    await wait(remaining(750));
    const current = await read();
    if (current.raw.listSnapshot !== listSnapshot) {
      throw new NotificationCenterInspectionUnavailable('list-changed');
    }
    const currentTargets = visibleRetainedInitializationTargets(current.raw);
    if (currentTargets.length !== 1) {
      throw new NotificationCenterInspectionUnavailable(currentTargets.length > 1 ? 'target-ambiguous' : 'list-changed');
    }
    retainedInitializationPoint(current.raw, listSnapshot);
    return current;
  };
  const dispatchScroll = async (direction: 1 | -1): Promise<NotificationCenterScrollState> => {
    await assertInputAuthority();
    await read();
    const scroll = await bounded.evaluate<NotificationCenterScrollState>(undefined, notificationCenterScrollStateScript, {
      timeoutMs: remaining(750),
    });
    assertSafe();
    if (scroll.centerCount !== 1 || scroll.scrollableCount !== 1 || !scroll.point || scroll.deltaY <= 0) {
      throw new NotificationCenterInspectionUnavailable('center-transitioning');
    }
    await bounded.send('Input.dispatchMouseEvent', {
      type: 'mouseWheel',
      x: scroll.point.x,
      y: scroll.point.y,
      deltaX: 0,
      deltaY: scroll.deltaY * direction,
    });
    return scroll;
  };
  const restoreCenterTop = async (): Promise<void> => {
    for (let index = 0; index <= maxNotificationCenterScrolls; index++) {
      await read();
      const scroll = await bounded.evaluate<NotificationCenterScrollState>(undefined, notificationCenterScrollStateScript, {
        timeoutMs: remaining(750),
      });
      assertSafe();
      if (scroll.centerCount !== 1 || scroll.scrollableCount > 1) {
        throw new NotificationCenterInspectionUnavailable('center-transitioning');
      }
      if (scroll.atStart) {
        return;
      }
      if (index === maxNotificationCenterScrolls) {
        throw new NotificationCenterInspectionUnavailable('target-ambiguous');
      }
      if (scroll.scrollableCount !== 1 || !scroll.point || scroll.deltaY <= 0) {
        throw new NotificationCenterInspectionUnavailable('center-transitioning');
      }
      await dispatchScroll(-1);
    }
  };
  try {
    let state = await read();
    if (!state.safe.centerVisible) {
      if (options.allowReveal === false) {
        return unavailable('open-timeout');
      }
      if (options.revealState?.attempted) {
        while (!state.safe.centerVisible && now() < options.deadline) {
          await wait(options.deadline - now());
          state = await read();
        }
        if (!state.safe.centerVisible) {
          return unavailable('open-timeout');
        }
        result.openedByDiagnostic = true;
      } else {
        const affordance = await readAffordance();
        assertSafe();
        if (affordance.truncated || affordance.candidateCount > 1) {
          return unavailable('affordance-ambiguous');
        }
        if (affordance.centerVisible) {
          state = await read();
        } else {
          if (affordance.candidateCount !== 1 || !affordance.point) {
            return unavailable('affordance-unavailable');
          }
          if (options.revealState) {
            options.revealState.attempted = true;
          }
          const click = options.input.beginLogicalInput();
          try {
            await dispatchAffordanceEvent('mouseMoved', 0, 'none', click.markDispatchStarted);
            await dispatchAffordanceEvent('mousePressed', 1, 'left', () => {
              click.markDispatchStarted();
              click.markPressed();
            });
            await dispatchAffordanceEvent('mouseReleased', 0, 'left', click.markDispatchStarted);
            click.complete();
          } catch (error) {
            click.fail();
            throw error;
          }
          const openDeadline = options.deadline;
          state = await read();
          while (!state.safe.centerVisible && now() < openDeadline) {
            await wait(openDeadline - now());
            state = await read();
          }
          if (!state.safe.centerVisible) {
            return unavailable('open-timeout');
          }
          result.openedByDiagnostic = true;
        }
      }
    }

    if (options.targetActivation) {
      await restoreCenterTop();
      state = await read();
      for (let index = 0; index <= maxNotificationCenterScrolls; index++) {
        const targets = visibleRetainedInitializationTargets(state.raw);
        if (targets.length > 1) {
          throw new NotificationCenterInspectionUnavailable('target-ambiguous');
        }
        if (targets.length === 1) {
          if (!state.raw.listSnapshot) {
            throw new NotificationCenterInspectionUnavailable('center-transitioning');
          }
          result.targetInitializationCount = 1;
          const listSnapshot = state.raw.listSnapshot;
          let actionable = state;
          try {
            retainedInitializationPoint(state.raw, listSnapshot);
          } catch (error) {
            if (!(error instanceof NotificationCenterInspectionUnavailable) || error.reason !== 'target-unactionable') {
              throw error;
            }
            actionable = await revealRetainedTargetAction(state, listSnapshot);
          }
          await activateRetainedTarget(actionable, listSnapshot);
          return { ...result, availability: 'available', target: 'retained', reason: 'inspected' };
        }
        const scroll = await bounded.evaluate<NotificationCenterScrollState>(undefined, notificationCenterScrollStateScript, {
          timeoutMs: remaining(750),
        });
        assertSafe();
        if (scroll.centerCount !== 1 || scroll.scrollableCount > 1) {
          throw new NotificationCenterInspectionUnavailable('center-transitioning');
        }
        if (scroll.atEnd) {
          result.bottomVerified = true;
          await restoreCenterTop();
          return { ...result, availability: 'available', target: 'absent', reason: 'inspected' };
        }
        if (index === maxNotificationCenterScrolls) {
          throw new NotificationCenterInspectionUnavailable('target-ambiguous');
        }
        if (scroll.scrollableCount !== 1 || !scroll.point || scroll.deltaY <= 0) {
          throw new NotificationCenterInspectionUnavailable('center-transitioning');
        }
        await dispatchScroll(1);
        result.scrollCount = Math.min(maxNotificationCenterScrolls, result.scrollCount + 1);
        state = await read();
      }
      throw new NotificationCenterInspectionUnavailable('target-ambiguous');
    }

    for (let index = 0; index <= maxNotificationCenterScrolls; index++) {
      const currentTargets = state.raw.candidates.filter(
        (candidate) => candidate.retained && category(candidate.text, options.appDir, candidate.kind) === 'initialization'
      );
      if (currentTargets.length > 0) {
        if (currentTargets.length > 1 || state.raw.truncated) {
          return unavailable('blocking-or-ambiguous-ui');
        }
        const target = currentTargets[0];
        return { ...result, availability: 'available', target: 'retained', reason: 'inspected' };
      }
      const scroll = await bounded.evaluate<NotificationCenterScrollState>(undefined, notificationCenterScrollStateScript, {
        timeoutMs: remaining(750),
      });
      assertSafe();
      if (scroll.centerCount !== 1 || scroll.scrollableCount > 1) {
        return unavailable('blocking-or-ambiguous-ui');
      }
      if (scroll.atEnd) {
        result.bottomVerified = true;
        return {
          ...result,
          availability: 'available',
          target: result.truncated ? 'unknown' : 'absent',
          reason: 'inspected',
        };
      }
      if (index === maxNotificationCenterScrolls) {
        return { ...result, availability: 'available', target: 'unknown', reason: 'inspected', truncated: true };
      }
      if (scroll.scrollableCount !== 1 || !scroll.point || scroll.deltaY <= 0) {
        return unavailable('blocking-or-ambiguous-ui');
      }
      await dispatchScroll(1);
      result.scrollCount = Math.min(maxNotificationCenterScrolls, result.scrollCount + 1);
      state = await read();
      if (!state.safe.centerVisible) {
        return unavailable('inspection-timeout');
      }
    }
    return { ...result, availability: 'available', target: 'unknown', reason: 'inspected', truncated: true };
  } catch (error) {
    if (options.input.uncertain || options.input.pending > 0) {
      return unavailable('uncertain-input');
    }
    if (error instanceof NotificationCenterInspectionUnavailable) {
      return unavailable(error.reason);
    }
    throw error;
  }
}

export async function activateRetainedRegenerationInitialization(
  options: Omit<Parameters<typeof inspectRegenerationNotificationCenter>[0], 'targetActivation'> & {
    capture: () => Promise<void>;
    poll?: (remainingMs: number) => Promise<void>;
  }
): Promise<{ inspection: NotificationCenterInspection; timeOrigin: number }> {
  if (
    !options.admittedDocument ||
    options.admittedDocument.targetId !== options.expectedTargetId ||
    options.admittedDocument.invalidated !== false
  ) {
    throw new Error('Retained initialization activation requires an unchanged admitted main-document identity');
  }
  const now = options.now ?? Date.now;
  const poll =
    options.poll ??
    (async (remainingMs: number) => {
      await options.cdp.evaluate(
        undefined,
        'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))',
        { timeoutMs: Math.max(1, Math.min(750, remainingMs)) }
      );
    });
  let allowReveal = true;
  let openedByFallback = false;
  let safeAbsenceObserved = false;
  let lastPollableReason: 'temporarily-blocked' | 'target-unactionable' | 'center-transitioning' | 'list-changed' | undefined;
  let centerNotVisibleAfterReveal = false;
  const revealState = { attempted: false };
  const targetRevealState = { attemptedKeys: new Set<string>() };
  while (now() < options.deadline) {
    const activation = { capture: options.capture, activated: false, timeOrigin: undefined as number | undefined };
    const inspection = await inspectRegenerationNotificationCenter({
      ...options,
      now,
      allowReveal,
      wait: poll,
      revealState,
      targetRevealState,
      targetActivation: activation,
    });
    openedByFallback ||= inspection.openedByDiagnostic;
    if (activation.activated && activation.timeOrigin !== undefined) {
      return {
        inspection: { ...inspection, openedByDiagnostic: openedByFallback },
        timeOrigin: activation.timeOrigin,
      };
    }
    if (revealState.attempted && inspection.reason === 'open-timeout' && now() < options.deadline) {
      centerNotVisibleAfterReveal = true;
      lastPollableReason = undefined;
      allowReveal = false;
      const remainingMs = options.deadline - now();
      try {
        await poll(remainingMs);
      } catch (error) {
        if (now() >= options.deadline) {
          break;
        }
        throw error;
      }
      continue;
    }
    if (
      inspection.reason === 'temporarily-blocked' ||
      inspection.reason === 'target-unactionable' ||
      inspection.reason === 'center-transitioning' ||
      inspection.reason === 'list-changed'
    ) {
      lastPollableReason = inspection.reason;
      if (
        inspection.reason === 'target-unactionable' ||
        inspection.reason === 'center-transitioning' ||
        inspection.reason === 'list-changed'
      ) {
        allowReveal = false;
      }
      const remainingMs = options.deadline - now();
      if (remainingMs <= 0) {
        break;
      }
      try {
        await poll(remainingMs);
      } catch (error) {
        if (now() >= options.deadline) {
          break;
        }
        throw error;
      }
      continue;
    }
    allowReveal = false;
    if (inspection.availability !== 'available' || inspection.target === 'unknown') {
      if (safeAbsenceObserved && inspection.reason === 'inspection-timeout' && now() >= options.deadline) {
        break;
      }
      if (inspection.reason === 'identity-unavailable') {
        throw new NotificationCenterInspectionUnavailable(inspection.reason);
      }
      throw new Error(`Retained initialization warning could not be activated safely: ${inspection.reason}`);
    }
    centerNotVisibleAfterReveal = false;
    safeAbsenceObserved = inspection.target === 'absent';
    lastPollableReason = undefined;
    const remainingMs = options.deadline - now();
    if (remainingMs <= 0) {
      break;
    }
    try {
      await poll(remainingMs);
    } catch (error) {
      if (now() >= options.deadline) {
        break;
      }
      throw error;
    }
  }
  if (centerNotVisibleAfterReveal) {
    throw new Error('Retained initialization warning could not be activated safely: open-timeout');
  }
  if (lastPollableReason) {
    throw new Error(`Retained initialization warning remained ${lastPollableReason} until the original Notification Center deadline`);
  }
  throw new Error('Retained initialization warning for the owned project was absent from Notification Center before the original deadline');
}

/** Replaces the old raw prompt text/coordinates in the existing observation log. */
export function summarizeRegenerationPromptObservation(observation: RegenerationPromptObservation, appDir: string, missingCount: number) {
  const candidates = observation.containers.map((container) => {
    const candidateCategory = category(container.text, appDir, container.kind);
    const yes = container.buttons.filter((button) => button.text.trim().toLowerCase() === 'yes');
    return {
      kind: container.kind,
      category: candidateCategory,
      yesCount: Math.min(yes.length, 64),
      hitTestableYesCount: Math.min(yes.filter((button) => Boolean(button.point)).length, 64),
    };
  });
  return {
    ready: observation.ready,
    missingTargetCount: missingCount,
    containerCount: Math.min(candidates.length, 64),
    candidates: candidates.filter((candidate) => candidate.category !== 'other').slice(0, maxCandidates),
    truncated: candidates.length > 64,
  };
}

export function regenerationPromptObservationForLog(
  observation: RegenerationPromptObservation,
  appDir: string,
  missingTargets: readonly string[],
  diagnosticOnly: boolean
) {
  if (diagnosticOnly) {
    return summarizeRegenerationPromptObservation(observation, appDir, missingTargets.length);
  }
  return {
    ready: observation.ready,
    timeOrigin: observation.timeOrigin,
    missingTargets,
    containers: observation.containers.map((container) => ({
      kind: container.kind,
      text: container.text,
      buttons: container.buttons.map((button) => ({
        text: button.text,
        hitTestable: Boolean(button.point),
        point: button.point,
      })),
    })),
  };
}

export class RegenerationInputTracker {
  pending = 0;
  uncertain = false;
  pendingInvalid = false;
  private logicalInputPending = false;

  async send<T>(method: string, action: () => Promise<T>): Promise<T> {
    if (!method.startsWith('Input.')) {
      return action();
    }
    if (this.uncertain || this.pendingInvalid) {
      throw new Error('diagnostic input state unavailable');
    }
    this.pending++;
    try {
      return await action();
    } catch (error) {
      this.uncertain = true;
      throw error;
    } finally {
      this.pending--;
    }
  }

  beginLogicalInput(): {
    markDispatchStarted(): void;
    markPressed(): void;
    complete(): void;
    fail(): void;
  } {
    if (this.uncertain || this.pendingInvalid || this.pending > 0 || this.logicalInputPending) {
      throw new Error('diagnostic input state unavailable');
    }
    this.logicalInputPending = true;
    let dispatchStarted = false;
    let pressed = false;
    let settled = false;
    const settle = () => {
      if (!settled) {
        settled = true;
        this.logicalInputPending = false;
      }
    };
    return {
      markDispatchStarted: () => {
        dispatchStarted = true;
      },
      markPressed: () => {
        pressed = true;
      },
      complete: settle,
      fail: () => {
        if (settled) {
          return;
        }
        if (dispatchStarted || this.uncertain) {
          this.uncertain = true;
          this.pendingInvalid ||= pressed;
        }
        settle();
      },
    };
  }

  hasPendingInput(): boolean {
    return this.pending > 0 || this.logicalInputPending;
  }
}

/** Bounded, best-effort collection; it never throws into the native assertions. */
export class RegenerationObservation {
  readonly input = new RegenerationInputTracker();
  readonly screenshots: { beforeTeardown: CaptureStatus; notificationCenter: CaptureStatus };
  notificationCenterInspection = initialNotificationCenterInspection();
  private fd: number | undefined;
  private rootSafe = false;
  private rootIdentity: { dev: number; ino: number } | undefined;
  private sequence = 0;
  private bytes = 0;
  private dropped = 0;
  private writeFailed = false;
  private pollCount = 0;
  private sampleCount = 0;
  private sampleErrorCount = 0;
  private ownershipLossCount = 0;
  private finalSampleSucceeded = false;
  private maxSampleGapMs = 0;
  private firstSampleAt: number | undefined;
  private lastSampleAt: number | undefined;
  private lastHeartbeatAt = 0;
  private firstTimeOrigin: number | undefined;
  private previousState = '';
  private latestState: SafeWorkbenchState | undefined;
  private decisionState: SafeWorkbenchState | null = null;
  private decisionStateSampledAt: number | undefined;
  private decisionSampleCaptured = false;
  private cdp: CdpConnection | undefined;
  private detachConsole: (() => void) | undefined;
  private consoleCount = 0;
  private consoleRecorded = 0;
  private consoleDropped = 0;
  private consolePreOwnedDiscarded = 0;
  private consoleListenerRegistration: 'not-attempted' | 'registered' | 'failed' = 'not-attempted';
  private consoleListenerFailureCount = 0;
  private logDomain: 'enabled' | 'pending' | 'unavailable' = 'unavailable';
  private timer: NodeJS.Timeout | undefined;
  private inFlight: Promise<void> | undefined;
  private stopped = false;
  private owned = false;
  private everOwned = false;
  private ownershipProvedAt: number | undefined;
  private ownershipGeneration: number | undefined;
  private attachAt: number | undefined;
  private readonly startedAt: number;
  constructor(
    private readonly root: string,
    private readonly phase: string,
    private readonly invocation: string,
    private readonly deadline: number,
    private readonly expectation: RegularWorkbenchOwnershipExpectation,
    private readonly appDir: string,
    private readonly pinnedPaths?: readonly PhysicalPathIdentity[],
    private sampler: RegenerationWorkbenchSampler = samplePhysicalRegenerationWorkbench,
    startedAt = deadline - regenerationTimeoutMs
  ) {
    this.startedAt = startedAt;
    const initial: CaptureStatus = {
      status: 'unavailable',
      reason: 'not-attempted',
      checkpoint: null,
      postDeadline: false,
      registration: 'unavailable',
    };
    this.screenshots = { beforeTeardown: { ...initial }, notificationCenter: { ...initial } };
    try {
      const stat = fs.lstatSync(root);
      const actual = fs.realpathSync(root);
      const sameRoot =
        process.platform === 'win32' ? path.resolve(root).toLowerCase() === actual.toLowerCase() : path.resolve(root) === actual;
      if (!stat.isDirectory() || stat.isSymbolicLink() || !sameRoot) {
        throw new Error('unsafe root');
      }
      this.rootSafe = true;
      this.rootIdentity = { dev: stat.dev, ino: stat.ino };
      this.fd = fs.openSync(path.join(root, `${phase}-detector-timeline.jsonl`), 'wx', 0o600);
    } catch {
      this.writeFailed = true;
    }
  }

  setSamplerForTests(sampler: RegenerationWorkbenchSampler): void {
    this.sampler = sampler;
  }

  boundary(
    event:
      | 'phase-start'
      | 'arm-ready'
      | 'arm-unavailable'
      | 'spawn-requested'
      | 'spawn-observed'
      | 'attach-start'
      | 'attach-owned'
      | 'decision'
      | 'teardown-start'
  ): void {
    this.emit(
      event,
      event === 'phase-start'
        ? {
            phaseStartedAtUtc: new Date(this.startedAt).toISOString(),
            acceptanceDeadlineUtc: new Date(this.deadline).toISOString(),
          }
        : {}
    );
  }
  onConnection(cdp: CdpConnection): void {
    try {
      this.detachConsole = cdp.onConsoleDiagnostic(
        (event) => {
          const receivedAt = Date.now();
          if (
            this.stopped ||
            !this.owned ||
            this.ownershipProvedAt === undefined ||
            this.ownershipGeneration !== cdp.contextGeneration ||
            event.timestamp === null ||
            !Number.isFinite(event.timestamp) ||
            event.timestamp <= this.ownershipProvedAt ||
            event.timestamp > receivedAt
          ) {
            this.consolePreOwnedDiscarded = Math.min(1_000_000, this.consolePreOwnedDiscarded + 1);
            return;
          }
          this.recordConsole(event, receivedAt);
        },
        () => {
          this.consoleListenerFailureCount = Math.min(1_000_000, this.consoleListenerFailureCount + 1);
        }
      );
      if (typeof this.detachConsole !== 'function') {
        throw new Error('registration unavailable');
      }
      this.consoleListenerRegistration = 'registered';
    } catch {
      this.consoleListenerRegistration = 'failed';
      console.warn('[workspace-regeneration-diagnostics] console-listener-registration-failed');
    }
  }

  start(cdp: CdpConnection, timeOrigin?: number): void {
    this.cdp = cdp;
    this.firstTimeOrigin = timeOrigin;
    this.logDomain = 'pending';
    cdp.send('Log.enable', undefined, { timeoutMs: 1000 }).then(
      () => {
        this.logDomain = 'enabled';
      },
      () => {
        this.logDomain = 'unavailable';
      }
    );
    this.schedule(0);
  }

  private recordConsole(event: CdpConsoleDiagnostic, receivedAt: number): void {
    this.consoleCount = Math.min(1_000_000, this.consoleCount + 1);
    if (this.consoleRecorded >= maxConsoleRecords) {
      this.consoleDropped = Math.min(1_000_000, this.consoleDropped + 1);
      return;
    }
    const types = [
      'log',
      'debug',
      'info',
      'error',
      'warning',
      'assert',
      'trace',
      'dir',
      'table',
      'count',
      'timeEnd',
      'entry',
      'exception',
      'other',
    ];
    const severities = ['error', 'warning', 'info', 'debug', 'unknown'];
    const recorded = this.emit('renderer-console', {
      source: event.source === 'runtime' || event.source === 'log' ? event.source : 'runtime',
      type: types.includes(event.type) ? event.type : 'other',
      severity: severities.includes(event.severity) ? event.severity : 'unknown',
      receivedAtUtc: new Date(receivedAt).toISOString(),
    });
    if (recorded) {
      this.consoleRecorded++;
    } else {
      this.consoleDropped = Math.min(1_000_000, this.consoleDropped + 1);
    }
  }

  private emit(event: string, fields: Record<string, unknown>): boolean {
    if (this.fd === undefined || this.writeFailed) {
      return false;
    }
    const line = `${JSON.stringify({
      schemaVersion: 1,
      invocation: this.invocation,
      phase: this.phase,
      sequence: this.sequence + 1,
      timestampUtc: new Date().toISOString(),
      event,
      ...fields,
    })}\n`;
    const bytes = Buffer.byteLength(line);
    if (this.sequence >= maxTimelineRecords || this.bytes + bytes > maxTimelineBytes) {
      this.dropped++;
      return false;
    }
    try {
      if (fs.writeSync(this.fd, line) !== bytes) {
        this.writeFailed = true;
        return false;
      }
      this.sequence++;
      this.bytes += bytes;
      return true;
    } catch {
      this.writeFailed = true;
      return false;
    }
  }

  private schedule(delay: number): void {
    if (this.stopped || Date.now() >= this.deadline) {
      return;
    }
    this.timer = setTimeout(() => {
      this.inFlight = this.sample(this.deadline).finally(() => {
        this.inFlight = undefined;
        this.schedule(sampleIntervalMs);
      });
    }, delay);
    this.timer.unref();
  }

  private async sample(sampleDeadline: number, finalSample = false): Promise<void> {
    if (finalSample) {
      this.finalSampleSucceeded = false;
    }
    if (!this.cdp || Date.now() >= sampleDeadline) {
      if (finalSample) {
        this.pollCount++;
        this.sampleErrorCount++;
        this.owned = false;
        this.latestState = undefined;
        this.emit('detector-poll', {
          outcome: 'unavailable',
          pollCount: this.pollCount,
          sampleCount: this.sampleCount,
          sampledAtUtc: null,
          attemptedAtUtc: new Date().toISOString(),
          finalSample: true,
          reason: this.cdp ? 'cdp-timeout' : 'cdp-observation-failed',
        });
      }
      return;
    }
    // Shell admission is not enough to bind buffered console events to the
    // intended workspace. Suspend attribution until this paired sample proves
    // both workspace ownership and the same document again.
    this.owned = false;
    this.ownershipProvedAt = undefined;
    this.ownershipGeneration = undefined;
    const cdp = this.cdp;
    const budget = () => Math.max(1, Math.min(750, sampleDeadline - Date.now()));
    const bounded: CdpEvaluator = {
      targetId: cdp.targetId,
      get contextGeneration() {
        return cdp.contextGeneration;
      },
      evaluate: (contextId, expression, options) =>
        cdp.evaluate(contextId, expression, { timeoutMs: Math.min(options?.timeoutMs ?? 750, budget()) }),
      send: (method, params, options) => cdp.send(method, params, { timeoutMs: Math.min(options?.timeoutMs ?? 750, budget()) }),
    };
    this.pollCount++;
    const attemptedAt = Date.now();
    try {
      const { before, raw, owner } = await this.sampler(bounded, this.expectation, sampleDeadline, this.pinnedPaths);
      const now = Date.now();
      const sampledAt = raw.sampledAtMs;
      if (
        !Number.isSafeInteger(sampledAt) ||
        sampledAt < attemptedAt ||
        sampledAt > now ||
        (this.lastSampleAt !== undefined && sampledAt < this.lastSampleAt)
      ) {
        throw new Error('sample time unavailable');
      }
      const sameDocument =
        Number.isFinite(raw.timeOrigin) &&
        Number.isFinite(before.timeOrigin) &&
        Number.isFinite(owner.timeOrigin) &&
        raw.timeOrigin === before.timeOrigin &&
        raw.timeOrigin === owner.timeOrigin &&
        (this.firstTimeOrigin === undefined || owner.timeOrigin === this.firstTimeOrigin);
      const workspaceOwned = before.owned && owner.owned;
      const shellOwned = before.shellOwned && owner.shellOwned;
      if (!workspaceOwned || !sameDocument) {
        this.ownershipLossCount++;
        this.latestState = undefined;
        this.emit('detector-poll', {
          outcome: 'unavailable',
          pollCount: this.pollCount,
          sampleCount: this.sampleCount,
          sampledAtUtc: new Date(sampledAt).toISOString(),
          finalSample,
          reason: workspaceOwned ? 'document-changed' : shellOwned ? 'workspace-root-unproved' : 'workbench-not-owned',
        });
        this.lastHeartbeatAt = now;
        return;
      }
      this.firstTimeOrigin ??= raw.timeOrigin;
      this.owned = true;
      this.ownershipProvedAt = now;
      this.ownershipGeneration = cdp.contextGeneration;
      if (!this.everOwned) {
        this.everOwned = true;
        this.attachAt = sampledAt;
        this.boundary('attach-owned');
      }
      const safe = sanitizeRegenerationDiagnosticState(raw, owner.shellOwned, this.firstTimeOrigin, this.appDir);
      if (finalSample) {
        this.finalSampleSucceeded = true;
      }
      this.sampleCount++;
      if (this.lastSampleAt !== undefined) {
        this.maxSampleGapMs = Math.max(this.maxSampleGapMs, sampledAt - this.lastSampleAt);
      }
      this.firstSampleAt ??= sampledAt;
      this.lastSampleAt = sampledAt;
      this.latestState = safe;
      const serialized = JSON.stringify(safe);
      if (finalSample || serialized !== this.previousState || now - this.lastHeartbeatAt >= heartbeatIntervalMs) {
        this.emit('detector-poll', {
          outcome: 'observed',
          pollCount: this.pollCount,
          sampleCount: this.sampleCount,
          sampledAtUtc: new Date(sampledAt).toISOString(),
          finalSample,
          state: safe,
        });
        this.previousState = serialized;
        this.lastHeartbeatAt = now;
      }
    } catch (error) {
      if (error instanceof PhysicalWorkspaceUnavailable) {
        this.ownershipLossCount++;
      } else {
        this.sampleErrorCount++;
      }
      this.latestState = undefined;
      const now = Date.now();
      if (finalSample || now - this.lastHeartbeatAt >= heartbeatIntervalMs) {
        this.emit('detector-poll', {
          outcome: 'unavailable',
          pollCount: this.pollCount,
          sampleCount: this.sampleCount,
          sampledAtUtc: null,
          attemptedAtUtc: new Date(attemptedAt).toISOString(),
          finalSample,
          reason:
            error instanceof PhysicalWorkspaceUnavailable
              ? 'workspace-root-unproved'
              : error instanceof Error && /timed out/i.test(error.message)
                ? 'cdp-timeout'
                : 'cdp-observation-failed',
        });
        this.lastHeartbeatAt = now;
      }
    }
  }

  async stopSampling(): Promise<void> {
    this.stopped = true;
    if (this.timer) {
      clearTimeout(this.timer);
    }
    await this.inFlight;
  }

  async stopAndSample(): Promise<SafeWorkbenchState | undefined> {
    await this.stopSampling();
    await this.sample(Date.now() + 1000, true);
    if (!this.decisionSampleCaptured) {
      this.decisionState = this.latestState ?? null;
      this.decisionStateSampledAt = this.latestState ? this.lastSampleAt : undefined;
      this.decisionSampleCaptured = true;
    }
    return this.latestState;
  }

  hasSampleSince(time: number): boolean {
    return this.owned && this.finalSampleSucceeded && this.lastSampleAt !== undefined && this.lastSampleAt >= time;
  }

  recordNotificationCenterInspection(inspection: NotificationCenterInspection): void {
    if (this.notificationCenterInspection.reason !== 'not-attempted') {
      return;
    }
    const safeInspection = isValidNotificationCenterInspection(inspection)
      ? inspection
      : { ...initialNotificationCenterInspection(), reason: 'identity-unavailable' as const };
    this.notificationCenterInspection = { ...safeInspection };
    this.emit('notification-center-inspection', { ...safeInspection });
  }

  async finish(decisionAt: number): Promise<void> {
    if (!this.stopped) {
      await this.stopAndSample();
    }
    try {
      this.detachConsole?.();
    } catch {
      this.consoleListenerFailureCount = Math.min(1_000_000, this.consoleListenerFailureCount + 1);
      console.warn('[workspace-regeneration-diagnostics] console-listener-detach-failed');
    }
    if (this.fd !== undefined) {
      try {
        fs.fsyncSync(this.fd);
      } catch {
        this.writeFailed = true;
      }
      try {
        fs.closeSync(this.fd);
      } catch {
        this.writeFailed = true;
      }
      this.fd = undefined;
    }
    const decisionCovered =
      this.owned &&
      this.firstSampleAt !== undefined &&
      this.firstSampleAt <= decisionAt &&
      this.lastSampleAt !== undefined &&
      this.lastSampleAt >= decisionAt &&
      this.maxSampleGapMs <= 2000 &&
      this.sampleErrorCount === 0 &&
      this.ownershipLossCount === 0 &&
      this.finalSampleSucceeded &&
      !this.latestState?.documentChanged &&
      !this.writeFailed &&
      this.dropped === 0;
    const summary = {
      schemaVersion: 1,
      suiteId: 'workspaceArtifactRegeneration',
      invocation: this.invocation,
      phase: this.phase,
      phaseStartedAtUtc: new Date(this.startedAt).toISOString(),
      acceptanceDeadlineUtc: new Date(this.deadline).toISOString(),
      acceptanceCutoffUtc: new Date(Math.min(this.deadline, decisionAt)).toISOString(),
      decisionAtUtc: new Date(decisionAt).toISOString(),
      attachmentScope: 'owned-regular-workbench',
      detector: {
        availability: decisionCovered ? 'available' : this.sampleCount > 0 ? 'partial' : 'unavailable',
        decisionCovered,
        samplingIsDiscrete: true,
        preAttachUnobserved: true,
        attachAtUtc: this.attachAt === undefined ? null : new Date(this.attachAt).toISOString(),
        firstSampleAtUtc: this.firstSampleAt === undefined ? null : new Date(this.firstSampleAt).toISOString(),
        lastSampleAtUtc: this.lastSampleAt === undefined ? null : new Date(this.lastSampleAt).toISOString(),
        pollCount: this.pollCount,
        sampleCount: this.sampleCount,
        sampleErrorCount: this.sampleErrorCount,
        ownershipLossCount: this.ownershipLossCount,
        finalSampleSucceeded: this.finalSampleSucceeded,
        maxSampleGapMs: this.maxSampleGapMs,
        timelineRecordCount: this.sequence,
        droppedCount: this.dropped,
        writeFailed: this.writeFailed,
      },
      console: {
        availability:
          this.everOwned && this.consoleListenerRegistration === 'registered' && this.consoleListenerFailureCount === 0 && !this.writeFailed
            ? 'partial'
            : 'unavailable',
        scope: 'renderer-only',
        preAttachUnobserved: true,
        listenerRegistration: this.consoleListenerRegistration,
        listenerFailureCount: this.consoleListenerFailureCount,
        eventCount: this.consoleCount,
        recordedCount: this.consoleRecorded,
        droppedCount: this.consoleDropped,
        preOwnedDiscardedCount: this.consolePreOwnedDiscarded,
        logDomain: this.logDomain,
      },
      notification: this.decisionState,
      notificationSampledAtUtc: this.decisionStateSampledAt === undefined ? null : new Date(this.decisionStateSampledAt).toISOString(),
      notificationCenterInspection: this.notificationCenterInspection,
      screenshots: this.screenshots,
      input: {
        uncertain: this.input.uncertain,
        pending: this.input.hasPendingInput(),
        pendingInvalid: this.input.pendingInvalid,
      },
    };
    try {
      const currentRoot = fs.lstatSync(this.root);
      const actualRoot = fs.realpathSync(this.root);
      const sameRoot =
        process.platform === 'win32'
          ? path.resolve(this.root).toLowerCase() === actualRoot.toLowerCase()
          : path.resolve(this.root) === actualRoot;
      if (
        !this.rootSafe ||
        !this.rootIdentity ||
        !currentRoot.isDirectory() ||
        currentRoot.isSymbolicLink() ||
        currentRoot.dev !== this.rootIdentity.dev ||
        currentRoot.ino !== this.rootIdentity.ino ||
        !sameRoot
      ) {
        throw new Error('unsafe root');
      }
      fs.writeFileSync(path.join(this.root, `${this.phase}-diagnostic-summary.json`), `${JSON.stringify(summary, null, 2)}\n`, {
        flag: 'wx',
        mode: 0o600,
      });
    } catch {
      console.warn('[workspace-regeneration-diagnostics] summary-write-failed');
    }
  }
}
