import * as assert from 'assert';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { selectWorkbenchPromptOption, type WorkbenchPromptContainer, type WorkbenchPromptSelection } from './workbenchPromptSelection';

export const regenerationArtifacts = [
  '.vscode/tasks.json',
  '.vscode/launch.json',
  '.vscode/settings.json',
  '.vscode/extensions.json',
  'host.json',
  'local.settings.json',
] as const;
export const regenerationInitializationArtifacts = ['workflow-designtime/host.json', 'workflow-designtime/local.settings.json'] as const;

export type RegenerationArtifact = (typeof regenerationArtifacts)[number];
export type RegenerationInteraction = 'prompted' | 'silent';
export const regenerationCases: ReadonlyArray<{
  name: string;
  targets: readonly RegenerationArtifact[];
  interaction: RegenerationInteraction;
}> = [
  { name: 'vscode-single', targets: ['.vscode/tasks.json'], interaction: 'prompted' },
  {
    name: 'vscode-multiple',
    targets: ['.vscode/launch.json', '.vscode/settings.json', '.vscode/extensions.json'],
    interaction: 'prompted',
  },
  { name: 'vscode-repeat', targets: ['.vscode/tasks.json'], interaction: 'prompted' },
  { name: 'root-single', targets: ['host.json'], interaction: 'silent' },
  { name: 'root-multiple', targets: ['host.json', 'local.settings.json'], interaction: 'silent' },
  { name: 'root-repeat', targets: ['local.settings.json'], interaction: 'silent' },
];

export const regenerationPhaseIds = [
  'workspaceArtifactRegeneration:create',
  'workspaceArtifactRegeneration:baseline',
  ...regenerationCases.flatMap((entry) => [
    `workspaceArtifactRegeneration:${entry.name}`,
    `workspaceArtifactRegeneration:${entry.name}-reopen`,
  ]),
];

export interface RegenerationHostPhase {
  phase: string;
  close: { code: number | null; signal: string | null } | null;
  observationPassed: boolean;
  errors: string[];
}

export function buildRegenerationPhaseResults(input: {
  wizard: { code: number | null; signal: string | null; verified: boolean; mochaPassingCount: number };
  hosts: readonly RegenerationHostPhase[];
  complete: boolean;
  cleanupVerified: boolean;
  errors: readonly string[];
}) {
  const diagnosticsError = input.errors.join('; ');
  const common = {
    label: 'workspaceArtifactRegeneration',
    cleanupVerified: input.cleanupVerified,
    ogfScenarios: [],
  };
  const admitted = input.complete && input.cleanupVerified && !diagnosticsError;
  return [
    {
      ...common,
      phaseId: 'workspaceArtifactRegeneration:create',
      exitCode: input.wizard.code,
      signal: input.wizard.signal,
      diagnosticsError,
      complete:
        admitted && input.wizard.verified && input.wizard.code === 0 && input.wizard.signal === null && input.wizard.mochaPassingCount > 0,
      mochaPassingCount: input.wizard.mochaPassingCount,
    },
    ...input.hosts.map((host) => ({
      ...common,
      phaseId: `workspaceArtifactRegeneration:${host.phase}`,
      exitCode: host.close?.code ?? null,
      signal: host.close?.signal ?? null,
      diagnosticsError: [...input.errors, ...host.errors].join('; '),
      complete: admitted && host.observationPassed && host.close?.code === 0 && host.close.signal === null && host.errors.length === 0,
      // Regular Code observations are not additional Mocha bodies.
      mochaPassingCount: 0,
    })),
  ];
}

export interface RegenerationDeadline {
  phase: string;
  startedAt: number;
  deadline: number;
}

export const retainedFallbackForegroundObservationMs = 15000;
export const maxRetainedActivationUnavailableAttempts = 2;
export const regenerationHostAdmissionTimeoutMs = 120000;
export const regenerationPostAdmissionSetupTimeoutMs = 10000;
export const regenerationPromptInteractionTimeoutMs = 30000;
export const regenerationTimeoutMs = regenerationHostAdmissionTimeoutMs;
export const regenerationPromptTimeoutMs =
  regenerationHostAdmissionTimeoutMs + regenerationPostAdmissionSetupTimeoutMs + regenerationPromptInteractionTimeoutMs;

export function regenerationDeadline(phase: string, now = Date.now(), promptInteraction = false): RegenerationDeadline {
  return { phase, startedAt: now, deadline: now + (promptInteraction ? regenerationPromptTimeoutMs : regenerationTimeoutMs) };
}

export function remainingRegenerationBudget(phase: RegenerationDeadline, now = Date.now()): number {
  const remaining = phase.deadline - now;
  assert.ok(remaining > 0, `Regeneration ${phase.phase} deadline expired; the original phase clock cannot be reset`);
  return remaining;
}

export function assertOwnedRegenerationPath(root: string, candidate: string): void {
  assert.ok(path.isAbsolute(root) && path.isAbsolute(candidate), 'Regeneration requires absolute owned fixture paths');
  const relative = path.relative(root, candidate);
  assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative), 'Regeneration path must stay inside the wizard root');
  assert.ok(!fs.lstatSync(root).isSymbolicLink(), 'Wizard root must not be a link');
  let current = root;
  for (const segment of relative.split(path.sep)) {
    current = path.join(current, segment);
    assert.ok(!fs.lstatSync(current).isSymbolicLink(), 'Regeneration must not traverse links');
  }
}

export interface RegenerationSnapshot {
  entries: string[];
  files: Record<string, string>;
}

export function captureRegenerationSnapshot(workspaceParent: string, workspaceDir: string): RegenerationSnapshot {
  assertOwnedRegenerationPath(workspaceParent, workspaceDir);
  const entries: string[] = [];
  const files: Record<string, string> = {};
  const visit = (directory: string) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const absolute = path.join(directory, entry.name);
      assertOwnedRegenerationPath(workspaceParent, absolute);
      if (entry.isDirectory() && entry.name === '.git') {
        continue;
      }
      const relative = path.relative(workspaceDir, absolute).split(path.sep).join('/');
      assert.ok(entry.isDirectory() || entry.isFile(), 'Only regular wizard files/directories are admitted');
      entries.push(`${entry.isDirectory() ? 'directory' : 'file'}:${relative}`);
      if (entry.isDirectory()) {
        visit(absolute);
      } else {
        files[relative] = createHash('sha256').update(fs.readFileSync(absolute)).digest('hex');
      }
    }
  };
  visit(workspaceDir);
  return { entries: entries.sort(), files };
}

export function captureTemplateContracts(appDir: string): Record<RegenerationArtifact, unknown> {
  return Object.fromEntries(
    regenerationArtifacts.map((artifact) => [artifact, JSON.parse(fs.readFileSync(path.join(appDir, artifact), 'utf8')) as unknown])
  ) as Record<RegenerationArtifact, unknown>;
}

function normalizeLocalSettingsContract(value: unknown): unknown {
  const normalized = structuredClone(value) as {
    Values?: Record<string, unknown>;
  };
  assert.ok(
    normalized && typeof normalized === 'object' && normalized.Values,
    'local.settings.json must contain Values from its original wizard-generated JSON contract'
  );
  const storage = normalized.Values.AzureWebJobsStorage;
  assert.ok(
    typeof storage === 'string' && storage.length > 0,
    'local.settings.json must retain a nonempty AzureWebJobsStorage value from its original wizard-generated JSON contract'
  );
  normalized.Values.AzureWebJobsStorage = '<runtime-derived-storage>';
  const projectDirectory = normalized.Values.ProjectDirectoryPath;
  assert.ok(
    typeof projectDirectory === 'string' && projectDirectory.length > 0,
    'local.settings.json must retain ProjectDirectoryPath from its original wizard-generated JSON contract'
  );
  const normalizedPath = path.normalize(projectDirectory);
  normalized.Values.ProjectDirectoryPath = process.platform === 'win32' ? normalizedPath.toLowerCase() : normalizedPath;
  return normalized;
}

export function assertTemplateContracts(appDir: string, expected: Record<RegenerationArtifact, unknown>): void {
  for (const artifact of regenerationArtifacts) {
    const actual: unknown = JSON.parse(fs.readFileSync(path.join(appDir, artifact), 'utf8'));
    if (artifact === 'local.settings.json') {
      assert.deepStrictEqual(
        normalizeLocalSettingsContract(actual),
        normalizeLocalSettingsContract(expected[artifact]),
        `${artifact} must remain semantically consistent with its original wizard-generated JSON contract`
      );
    } else {
      assert.deepStrictEqual(actual, expected[artifact], `${artifact} must equal its original wizard-generated JSON contract`);
    }
  }
}

function targetNames(workspaceDir: string, appDir: string, targets: readonly RegenerationArtifact[]): string[] {
  assert.ok(targets.length > 0 && new Set(targets).size === targets.length, 'Deletion targets must be nonempty and unique');
  assert.ok(
    targets.every((target) => regenerationArtifacts.includes(target)),
    'Only source-required artifacts may be deleted'
  );
  return targets.map((target) => path.relative(workspaceDir, path.join(appDir, target)).split(path.sep).join('/'));
}

export function deleteRegenerationTargets(
  workspaceParent: string,
  workspaceDir: string,
  appDir: string,
  targets: readonly RegenerationArtifact[],
  baseline: RegenerationSnapshot
): void {
  assert.deepStrictEqual(captureRegenerationSnapshot(workspaceParent, workspaceDir), baseline, 'Fixture changed before deletion');
  targetNames(workspaceDir, appDir, targets);
  // Validate the entire set before changing anything. Missing targets are not a successful deletion.
  for (const target of targets) {
    const absolute = path.join(appDir, target);
    assertOwnedRegenerationPath(workspaceParent, absolute);
    assert.ok(fs.lstatSync(absolute).isFile(), 'Deletion target must be an existing regular wizard file');
  }
  for (const target of targets) {
    fs.unlinkSync(path.join(appDir, target));
    assert.ok(!fs.existsSync(path.join(appDir, target)), `${target} must actually be absent before reopening Code`);
  }
  assertRegenerationNonTargets(baseline, captureRegenerationSnapshot(workspaceParent, workspaceDir), workspaceDir, appDir, targets, false);
}

export function assertRegenerationNonTargets(
  before: RegenerationSnapshot,
  after: RegenerationSnapshot,
  workspaceDir: string,
  appDir: string,
  targets: readonly RegenerationArtifact[],
  regenerated: boolean,
  allowedInitializationFiles: readonly string[] = []
): void {
  const names = new Set(targetNames(workspaceDir, appDir, targets));
  const allowedNames = new Set(allowedInitializationFiles);
  for (const name of allowedNames) {
    assert.ok(!before.files[name], `${name} may be admitted only when project initialization creates it`);
  }
  for (const name of names) {
    assert.ok(before.files[name], `${name} must belong to the original wizard snapshot`);
    assert.strictEqual(Boolean(after.files[name]), regenerated, `${name} must be ${regenerated ? 'regenerated' : 'deleted'}`);
  }
  const withoutTargets = (snapshot: RegenerationSnapshot) =>
    Object.fromEntries(Object.entries(snapshot.files).filter(([name]) => !names.has(name) && !allowedNames.has(name)));
  assert.deepStrictEqual(withoutTargets(after), withoutTargets(before), 'Every non-target file must remain byte-for-byte unchanged');
  const allowedEntries = new Set(
    allowedInitializationFiles.flatMap((name) => {
      const entries = [`file:${name}`];
      let directory = path.posix.dirname(name);
      while (directory !== '.') {
        entries.push(`directory:${directory}`);
        directory = path.posix.dirname(directory);
      }
      return entries;
    })
  );
  const entriesWithoutTargets = (snapshot: RegenerationSnapshot) =>
    snapshot.entries.filter((entry) => !names.has(entry.replace(/^file:/, '')) && !allowedEntries.has(entry));
  assert.deepStrictEqual(entriesWithoutTargets(after), entriesWithoutTargets(before), 'Non-target directory entries must remain unchanged');
}

export function getMissingRegenerationInitializationFiles(before: RegenerationSnapshot, workspaceDir: string, appDir: string): string[] {
  const appRelative = path.relative(workspaceDir, appDir).split(path.sep).join('/');
  return regenerationInitializationArtifacts
    .map((artifact) => path.posix.join(appRelative, artifact))
    .filter((name) => !before.files[name]);
}

export function selectRegenerationYes(containers: WorkbenchPromptContainer[], appDir: string): WorkbenchPromptSelection {
  const matches = containers.filter((container) => {
    const promptProjectPath = initializationPromptProjectPath(container.text);
    return promptProjectPath !== undefined && isSamePromptProjectPath(promptProjectPath, appDir);
  });
  assert.ok(matches.length <= 1, 'Ambiguous initialization prompts cannot be credited');
  return selectWorkbenchPromptOption([{ matchText: 'Initialize for optimal use with VS Code?', optionText: 'Yes' }], matches);
}

export const regenerationOverwriteMessage =
  'The .vscode configuration files will be regenerated to match the current project settings. This will overwrite any custom modifications. Continue?';

export function selectRegenerationOverwriteYes(containers: WorkbenchPromptContainer[]): WorkbenchPromptSelection {
  const matches = containers.filter((container) => container.kind === 'dialog' && container.text.includes(regenerationOverwriteMessage));
  assert.ok(matches.length <= 1, 'Ambiguous overwrite confirmations cannot be credited');
  return selectWorkbenchPromptOption([{ matchText: regenerationOverwriteMessage, optionText: 'Yes' }], matches);
}

export interface RegenerationPromptObservation {
  containers: WorkbenchPromptContainer[];
  ready: boolean;
  timeOrigin: number;
  failure?: string;
}

export function initializationPromptProjectPath(text: string): string | undefined {
  return /Detected an Azure Logic App project "([^"]+)"[\s\S]*Initialize for optimal use with VS Code\?/i.exec(text)?.[1];
}

function isWindowsAbsolutePath(value: string): boolean {
  return /^[a-z]:[\\/]/i.test(value) || /^\\\\/.test(value);
}

export function isSamePromptProjectPath(actual: string, expected: string): boolean {
  const actualIsWindows = isWindowsAbsolutePath(actual);
  const expectedIsWindows = isWindowsAbsolutePath(expected);
  if (actualIsWindows !== expectedIsWindows) {
    return false;
  }

  if (actualIsWindows) {
    return path.win32.normalize(actual).toLowerCase() === path.win32.normalize(expected).toLowerCase();
  }

  return path.posix.normalize(actual) === path.posix.normalize(expected);
}

export function assertRegenerationPromptObservation(observation: RegenerationPromptObservation): void {
  assert.ok(!observation.failure, observation.failure);
}

export function assertSilentRegenerationObservation(observation: RegenerationPromptObservation, appDir: string): void {
  assertRegenerationPromptObservation(observation);
  assert.strictEqual(
    observation.containers.some((container) => {
      const promptProjectPath = initializationPromptProjectPath(container.text);
      return promptProjectPath !== undefined && isSamePromptProjectPath(promptProjectPath, appDir);
    }),
    false,
    'Root artifact repair must not use the .vscode initialization prompt'
  );
  assert.strictEqual(
    selectRegenerationYes(observation.containers, appDir).visible,
    false,
    'Root artifact repair must not use the .vscode initialization prompt'
  );
  assert.strictEqual(
    selectRegenerationOverwriteYes(observation.containers).visible,
    false,
    'Root artifact repair must not use the .vscode overwrite confirmation'
  );
}

async function requireRegenerationYesObservation(
  read: () => Promise<RegenerationPromptObservation>,
  appDir: string,
  phase: RegenerationDeadline,
  filesHealed: () => boolean,
  clock: { now: () => number; poll: (remainingMs: number) => Promise<void> },
  expectedTimeOrigin?: number,
  revealBlocked?: () => Promise<void>,
  stablePointReads = 1,
  activateRetained?: (expectedTimeOrigin: number) => Promise<boolean>
): Promise<
  | { source: 'foreground'; observation: RegenerationPromptObservation; selection: WorkbenchPromptSelection }
  | { source: 'retained'; observation: RegenerationPromptObservation }
> {
  let silentHealingObserved = false;
  let blockedPromptObserved = false;
  let previousPoint: { x: number; y: number } | undefined;
  let stableReads = 0;
  let firstOwnedReadyWithoutPromptAt: number | undefined;
  let retainedActivation = activateRetained;
  let retainedActivationUnavailableAttempts = 0;
  while (clock.now() < phase.deadline) {
    remainingRegenerationBudget(phase, clock.now());
    const observation = await read();
    remainingRegenerationBudget(phase, clock.now());
    assertRegenerationPromptObservation(observation);
    silentHealingObserved ||= filesHealed();
    const selection = selectRegenerationYes(observation.containers, appDir);
    if (observation.ready && selection.visible) {
      if (selection.point) {
        if (expectedTimeOrigin !== undefined) {
          assert.strictEqual(
            observation.timeOrigin,
            expectedTimeOrigin,
            'Initialization prompt must retain the original app/workbench binding'
          );
        }
        if (previousPoint?.x === selection.point.x && previousPoint.y === selection.point.y) {
          stableReads++;
        } else {
          previousPoint = selection.point;
          stableReads = 1;
        }
        if (stableReads >= stablePointReads) {
          return { source: 'foreground', observation, selection };
        }
      } else {
        previousPoint = undefined;
        stableReads = 0;
        blockedPromptObserved = true;
        await revealBlocked?.();
        remainingRegenerationBudget(phase, clock.now());
      }
    } else {
      previousPoint = undefined;
      stableReads = 0;
      if (retainedActivation && observation.ready) {
        const initializationProjects = observation.containers
          .map((container) => initializationPromptProjectPath(container.text))
          .filter((project): project is string => project !== undefined);
        assert.ok(
          initializationProjects.every((project) => isSamePromptProjectPath(project, appDir)),
          'A foreground initialization warning for a different project must fail closed'
        );
        assert.strictEqual(
          selectRegenerationOverwriteYes(observation.containers).visible,
          false,
          'Overwrite confirmation cannot precede the owned initialization warning'
        );
        firstOwnedReadyWithoutPromptAt ??= clock.now();
        const fallbackAt = Math.min(phase.deadline, firstOwnedReadyWithoutPromptAt + retainedFallbackForegroundObservationMs);
        if (clock.now() >= fallbackAt && fallbackAt < phase.deadline) {
          const activated = await retainedActivation(observation.timeOrigin);
          remainingRegenerationBudget(phase, clock.now());
          if (activated) {
            return { source: 'retained', observation };
          }
          retainedActivationUnavailableAttempts++;
          if (retainedActivationUnavailableAttempts >= maxRetainedActivationUnavailableAttempts) {
            retainedActivation = undefined;
          }
          firstOwnedReadyWithoutPromptAt = undefined;
        }
      }
    }
    const remaining = remainingRegenerationBudget(phase, clock.now());
    const foregroundRemaining =
      firstOwnedReadyWithoutPromptAt === undefined
        ? remaining
        : Math.max(1, firstOwnedReadyWithoutPromptAt + retainedFallbackForegroundObservationMs - clock.now());
    await clock.poll(Math.min(remaining, foregroundRemaining));
  }
  throw new Error(
    silentHealingObserved
      ? `Regeneration ${phase.phase}: files healed silently, but the required initialization prompt/real Yes was absent`
      : blockedPromptObserved
        ? `Regeneration ${phase.phase}: initialization prompt appeared, but its real control never offered an enabled, unobstructed Yes`
        : `Regeneration ${phase.phase}: required initialization prompt/real Yes was absent before the original deadline`
  );
}

export async function requireRegenerationYes(
  read: () => Promise<RegenerationPromptObservation>,
  appDir: string,
  phase: RegenerationDeadline,
  filesHealed: () => boolean,
  clock: { now: () => number; poll: (remainingMs: number) => Promise<void> } = {
    now: Date.now,
    poll: async (remainingMs) => new Promise((resolve) => setTimeout(resolve, Math.min(100, remainingMs))),
  },
  revealBlocked?: () => Promise<void>
): Promise<WorkbenchPromptSelection> {
  const result = await requireRegenerationYesObservation(read, appDir, phase, filesHealed, clock, undefined, revealBlocked);
  assert.strictEqual(result.source, 'foreground');
  return result.selection;
}

export async function confirmRegenerationPromptSequence(options: {
  read: () => Promise<RegenerationPromptObservation>;
  appDir: string;
  phase: RegenerationDeadline;
  filesHealed: () => boolean;
  assertBeforeOverwrite: () => void;
  capture: (kind: 'initialize' | 'overwrite') => Promise<void>;
  click: (point: { x: number; y: number }) => Promise<void>;
  revealBlocked?: () => Promise<void>;
  activateRetained?: (expectedTimeOrigin: number) => Promise<boolean>;
  assertForegroundAuthority?: () => Promise<void>;
  clock?: { now: () => number; poll: (remainingMs: number) => Promise<void> };
}): Promise<{ initializationYesCount: number; overwriteYesCount: number }> {
  const clock = options.clock ?? {
    now: Date.now,
    poll: async (remainingMs: number) => new Promise<void>((resolve) => setTimeout(resolve, Math.min(100, remainingMs))),
  };
  const budget = () => remainingRegenerationBudget(options.phase, clock.now());
  const beforeCapture = await requireRegenerationYesObservation(
    options.read,
    options.appDir,
    options.phase,
    options.filesHealed,
    clock,
    undefined,
    options.revealBlocked,
    1,
    options.activateRetained
  );
  let timeOrigin = beforeCapture.observation.timeOrigin;
  if (beforeCapture.source === 'foreground') {
    assert.strictEqual(
      selectRegenerationOverwriteYes(beforeCapture.observation.containers).visible,
      false,
      'Overwrite must be a second distinct prompt'
    );
    await options.capture('initialize');
    budget();
    const initial = await requireRegenerationYesObservation(
      options.read,
      options.appDir,
      options.phase,
      options.filesHealed,
      clock,
      beforeCapture.observation.timeOrigin,
      options.revealBlocked,
      2
    );
    assert.strictEqual(initial.source, 'foreground');
    assert.strictEqual(
      selectRegenerationOverwriteYes(initial.observation.containers).visible,
      false,
      'Overwrite must be a second distinct prompt'
    );
    options.assertBeforeOverwrite();
    assert.ok(initial.selection.point);
    await options.assertForegroundAuthority?.();
    await options.click(initial.selection.point);
    budget();
    timeOrigin = initial.observation.timeOrigin;
  }
  const initializationYesCount = 1;
  while (clock.now() < options.phase.deadline) {
    const view = await options.read();
    budget();
    assertRegenerationPromptObservation(view);
    assert.strictEqual(view.timeOrigin, timeOrigin, 'The overwrite confirmation must belong to the same workbench document');
    options.assertBeforeOverwrite();
    const overwrite = selectRegenerationOverwriteYes(view.containers);
    if (view.ready && overwrite.visible) {
      assert.ok(overwrite.point, 'The distinct real overwrite modal must offer an enabled, unobstructed Yes');
      await options.capture('overwrite');
      budget();
      const current = await options.read();
      budget();
      assertRegenerationPromptObservation(current);
      assert.ok(current.ready && current.timeOrigin === timeOrigin, 'Overwrite must retain the original app/workbench binding');
      const actual = selectRegenerationOverwriteYes(current.containers);
      assert.ok(actual.point, 'The same real overwrite modal must remain enabled immediately before Yes');
      options.assertBeforeOverwrite();
      await options.assertForegroundAuthority?.();
      await options.click(actual.point);
      budget();
      return { initializationYesCount, overwriteYesCount: 1 };
    }
    await clock.poll(budget());
  }
  throw new Error(
    `Regeneration ${options.phase.phase}: distinct overwrite-existing-.vscode confirmation/real Yes was absent before the original deadline`
  );
}

export function assertRegenerationComplete(result: {
  observationPassed: boolean;
  originalCodeClose: { code: number | null; signal: string | null } | null;
  errors: string[];
  cleanup?: { verified: boolean };
}): void {
  assert.strictEqual(result.observationPassed, true, 'Every required regeneration and fresh-reopen phase must pass');
  assert.deepStrictEqual(result.originalCodeClose, { code: 0, signal: null }, 'Every regular Code host must close ordinarily');
  assert.deepStrictEqual(result.errors, [], 'Original observation/teardown errors must not be discarded');
  assert.strictEqual(result.cleanup?.verified, true, 'Existing final wizard-root cleanup must be verified');
}
