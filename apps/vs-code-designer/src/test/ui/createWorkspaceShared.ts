// Copyright (c) Microsoft Corporation.
// Licensed under the MIT License.

import * as path from 'path';
import * as os from 'os';
import * as fs from 'fs';
import {
  type InputBox,
  type QuickOpenBox,
  type Workbench,
  WebView,
  By,
  until,
  type WebDriver,
  VSBrowser,
  type WebElement,
  Key,
} from 'vscode-extension-tester';
import { clearBlockingUI } from './helpers';

/**
 * Create Workspace E2E Tests
 *
 * Tests the "Create new logic app workspace..." command end-to-end.
 * We must select the CORRECT command (not "...from package...") and
 * fill every form field, then navigate through the wizard.
 *
 * Command palette entries:
 *   - "Create new logic app workspace..." → azureLogicAppsStandard.createWorkspace
 *   - "Create new logic app workspace from package..." → azureLogicAppsStandard.cloudToLocal
 *
 * The current wizard has separate Workspace, Logic App, optional Custom Code
 * (or Rules Engine), and Review steps. Older builds use a single Project Setup
 * form before Review, with Fluent comboboxes instead of native selects.
 */

// ===========================================================================
// Configuration
// ===========================================================================

/** Timeout for each test */
export const TEST_TIMEOUT = 120_000;

/** Timeout for waiting for elements */
export const ELEMENT_TIMEOUT = 20_000;

/** Poll interval for waiting loops */
export const POLL_INTERVAL = 500;

/** Debounce time for path validation + buffer */
export const PATH_VALIDATION_WAIT = 1_500;

/** Time to wait after typing in a field */
export const TYPE_SETTLE = 300;

/** Path to the manifest file that records all created workspaces for downstream tests */
export const WORKSPACE_MANIFEST_PATH = path.join(os.tmpdir(), 'la-e2e-test', 'created-workspaces.json');

/**
 * A single entry in the workspace manifest file.
 * Records every parameter used to create the workspace so downstream tests
 * can load it without having to re-derive paths.
 */
export interface WorkspaceManifestEntry {
  /** Human-readable label, e.g. "Standard + Stateful" */
  label: string;
  /** Absolute path to the parent directory that contains the workspace folder */
  parentDir: string;
  /** Workspace folder name (also the .code-workspace file stem) */
  wsName: string;
  /** Logic app folder name */
  appName: string;
  /** Workflow folder name */
  wfName: string;
  /** Logic app type */
  appType: 'standard' | 'customCode' | 'rulesEngine' | 'codeful';
  /** Workflow type value */
  wfType: 'Stateful' | 'Stateless' | 'Autonomous agents (Preview)' | 'Conversational agents (Preview)';
  /** Custom code / rules engine folder name (if applicable) */
  ccFolderName?: string;
  /** Function file name (if applicable) */
  fnName?: string;
  /** Function namespace (if applicable) */
  fnNamespace?: string;
  /** Absolute path to the workspace directory */
  wsDir: string;
  /** Absolute path to the .code-workspace file */
  wsFilePath: string;
  /** Absolute path to the logic app directory */
  appDir: string;
  /** Absolute path to the workflow directory */
  wfDir: string;
  /** Timestamp when the workspace was created */
  createdAt: string;
}

/**
 * Append a workspace entry to the manifest JSON file.
 * Creates the file (with an array) on first call; appends on subsequent calls.
 */
export function appendToWorkspaceManifest(entry: WorkspaceManifestEntry): void {
  let manifest: WorkspaceManifestEntry[] = [];
  try {
    if (fs.existsSync(WORKSPACE_MANIFEST_PATH)) {
      manifest = JSON.parse(fs.readFileSync(WORKSPACE_MANIFEST_PATH, 'utf-8'));
    }
  } catch {
    manifest = [];
  }
  manifest.push(entry);
  fs.writeFileSync(WORKSPACE_MANIFEST_PATH, JSON.stringify(manifest, null, 2), 'utf-8');
  console.log(`[manifest] Saved entry "${entry.label}" → ${WORKSPACE_MANIFEST_PATH} (${manifest.length} total)`);
}

/**
 * Build a manifest entry from the creation parameters.
 */
export function buildManifestEntry(
  label: string,
  parentDir: string,
  opts: {
    wsName: string;
    appName: string;
    wfName: string;
    appType: 'standard' | 'customCode' | 'rulesEngine' | 'codeful';
    wfType: 'Stateful' | 'Stateless' | 'Autonomous agents (Preview)' | 'Conversational agents (Preview)';
    ccFolderName?: string;
    fnName?: string;
    fnNamespace?: string;
  }
): WorkspaceManifestEntry {
  const wsDir = path.join(parentDir, opts.wsName);
  return {
    label,
    parentDir,
    ...opts,
    wsDir,
    wsFilePath: path.join(wsDir, `${opts.wsName}.code-workspace`),
    appDir: path.join(wsDir, opts.appName),
    wfDir: path.join(wsDir, opts.appName, opts.wfName),
    createdAt: new Date().toISOString(),
  };
}

// ===========================================================================
// Helpers
// ===========================================================================

/** Generate a unique name that matches /^[a-z][a-z\d_]*$/i (no hyphens — must be valid C# identifier) */
export function uniqueName(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}`;
}

/** Sleep for ms milliseconds */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Directory for explicit screenshots */
export const EXPLICIT_SCREENSHOT_DIR = path.join(
  process.env.TEMP || process.cwd(),
  'test-resources',
  'screenshots',
  'createWorkspace-explicit',
  new Date().toISOString().replace(/[:.]/g, '-')
);

export function sanitizeFileSegment(value: string): string {
  return value
    .split('')
    .map((char) => {
      const code = char.charCodeAt(0);
      if (code < 32 || /[<>:"/\\|?*]/.test(char) || /\s/.test(char)) {
        return '_';
      }
      return char;
    })
    .join('');
}

export async function captureScreenshot(driver: WebDriver, fileName: string): Promise<string | undefined> {
  try {
    fs.mkdirSync(EXPLICIT_SCREENSHOT_DIR, { recursive: true });
    const screenshotPath = path.join(EXPLICIT_SCREENSHOT_DIR, `${sanitizeFileSegment(fileName)}.png`);
    const base64 = await driver.takeScreenshot();
    fs.writeFileSync(screenshotPath, base64, 'base64');
    console.log(`[screenshot] Saved: ${screenshotPath}`);
    return screenshotPath;
  } catch (e: any) {
    console.log(`[screenshot] Failed to capture "${fileName}": ${e.message}`);
    return undefined;
  }
}

/**
 * Create a temporary directory for the workspace.
 * Returns the full path to the tmp dir.
 */
export function createTempDir(): string {
  const tmpBase = path.join(os.tmpdir(), 'la-e2e-test');
  if (!fs.existsSync(tmpBase)) {
    fs.mkdirSync(tmpBase, { recursive: true });
  }
  return tmpBase;
}

export async function typeQuickInputQuery(driver: WebDriver, query: string): Promise<void> {
  const inputEl = await driver.wait<WebElement>(
    async () => {
      const element = await driver.executeScript<WebElement | null>(
        [
          'const widgets = Array.from(document.querySelectorAll(".quick-input-widget"));',
          'for (const widget of widgets) {',
          '  const style = window.getComputedStyle(widget);',
          '  const rect = widget.getBoundingClientRect();',
          '  if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0 || rect.width === 0 || rect.height === 0) {',
          '    continue;',
          '  }',
          '  const input = widget.querySelector(".quick-input-box input");',
          '  if (input) {',
          '    return input;',
          '  }',
          '}',
          'return null;',
        ].join('')
      );
      return element ?? false;
    },
    30_000,
    'QuickInput input element not located'
  );
  await driver.wait(until.elementIsEnabled(inputEl), 5_000, 'QuickInput input not enabled');
  await driver.executeScript(
    [
      'const input = arguments[0];',
      'const query = arguments[1];',
      'input.focus();',
      'const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;',
      'setter.call(input, query);',
      'input.dispatchEvent(new InputEvent("input", { bubbles: true, cancelable: true, data: query, inputType: "insertText" }));',
      'input.dispatchEvent(new Event("change", { bubbles: true, cancelable: true }));',
    ].join(''),
    inputEl,
    query
  );
  await driver.wait(async () => (await inputEl.getAttribute('value')) === query, 5_000, 'QuickInput value not updated');
}

async function getVisibleQuickPickLabels(driver: WebDriver): Promise<string[]> {
  return driver.executeScript<string[]>(
    [
      'const widgets = Array.from(document.querySelectorAll(".quick-input-widget"));',
      'const widget = widgets.find((candidate) => {',
      '  const style = window.getComputedStyle(candidate);',
      '  const rect = candidate.getBoundingClientRect();',
      '  return style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity) !== 0 && rect.width > 0 && rect.height > 0;',
      '});',
      'if (!widget) {',
      '  return [];',
      '}',
      'return Array.from(widget.querySelectorAll(".monaco-list-row"))',
      '  .map((row) => row.textContent.replace(/\\s+/g, " ").trim())',
      '  .filter(Boolean);',
    ].join('')
  );
}

type RecorderEvent = {
  phase?: string;
  taskName?: string;
  requestId?: string;
  exitCode?: number | null;
};

export function classifyCreateWorkspaceCommandEvent(
  event: RecorderEvent,
  requestId: string
): 'unrelated' | 'pending' | 'invoked' | 'failed' {
  if (event.taskName !== 'azureLogicAppsStandard.createWorkspace' || event.requestId !== requestId) {
    return 'unrelated';
  }
  if (event.phase === 'commandInvokeFailed') {
    return 'failed';
  }
  if (event.phase === 'commandInvoked' && event.exitCode === 0) {
    return 'invoked';
  }
  return 'pending';
}

async function invokeCreateWorkspaceCommandByTrigger(): Promise<boolean> {
  const triggerDir = process.env.LA_E2E_TRIGGER_DIR;
  const eventsFile = process.env.LA_E2E_TASK_EVENTS_JSONL || process.env.CODEFUL_TASK_EVENTS_JSONL;
  if (!triggerDir || !eventsFile) {
    return false;
  }

  fs.mkdirSync(triggerDir, { recursive: true });
  const requestId = `create-workspace-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  fs.writeFileSync(
    path.join(triggerDir, 'run-command'),
    JSON.stringify({ commandId: 'azureLogicAppsStandard.createWorkspace', requestId }),
    'utf8'
  );
  const deadline = Date.now() + 125_000;
  let lastEvent = '';

  while (Date.now() < deadline) {
    try {
      if (fs.existsSync(eventsFile)) {
        const lines = fs.readFileSync(eventsFile, 'utf8').split(/\r?\n/).filter(Boolean);
        for (const line of lines) {
          let event: RecorderEvent;
          try {
            event = JSON.parse(line) as RecorderEvent;
          } catch {
            continue;
          }
          const status = classifyCreateWorkspaceCommandEvent(event, requestId);
          if (status === 'unrelated') {
            continue;
          }
          lastEvent = line;
          if (event.phase === 'commandInvoke') {
            console.log(`[selectCreateWorkspaceCommand] Test helper started azureLogicAppsStandard.createWorkspace (${requestId})`);
          }
          if (status === 'invoked') {
            console.log('[selectCreateWorkspaceCommand] Invoked azureLogicAppsStandard.createWorkspace through test helper trigger');
            return true;
          }
          if (status === 'failed') {
            throw new Error(`Test helper failed to invoke create workspace command. Event: ${line}`);
          }
        }
      }
    } catch (error) {
      if (error instanceof Error && error.message.includes('Test helper failed')) {
        throw error;
      }
    }
    await sleep(500);
  }

  throw new Error(`Timed out waiting for test helper to invoke create workspace command. Last event: ${lastEvent}`);
}

/**
 * Open the command palette, type a search query, and select a specific pick.
 *
 * CRITICAL: Must NOT select "Create new logic app workspace from package...".
 * That opens a different webview flow (createWorkspaceFromPackage).
 *
 * Strategy:
 * 1. Type "Create new logic app workspace" into the palette
 * 2. Wait for picks to load
 * 3. Find the pick whose label contains "workspace" but NOT "package" or "from"
 * 4. If multiple matches, prefer the shortest label (most specific)
 * 5. Click it
 */
export async function selectCreateWorkspaceCommand(workbench: Workbench): Promise<void> {
  const driver = workbench.getDriver();

  // Dismiss any notifications first
  try {
    await dismissNotifications(driver);
  } catch {
    // Ignore
  }

  if (await invokeCreateWorkspaceCommandByTrigger()) {
    await sleep(2000); // Wait for webview to open
    return;
  }

  const backoffsMs = [1_000, 2_000, 3_000, 5_000, 8_000];
  let lastError: any;
  let lastPickLabels: string[] = [];

  for (let attempt = 0; attempt < backoffsMs.length; attempt++) {
    let input: InputBox | QuickOpenBox | undefined;
    try {
      input = await workbench.openCommandPrompt();
      await sleep(500);

      // CRITICAL: Use '> ' prefix to stay in command mode (file search otherwise).
      await typeQuickInputQuery(driver, '> Create new logic app workspace');
      await sleep(2_000); // Wait for picks to populate
      lastPickLabels = await getVisibleQuickPickLabels(driver);
      for (const label of lastPickLabels) {
        console.log(`[selectCreateWorkspaceCommand] Pick: "${label}"`);
      }

      const picks = await input.getQuickPicks();
      const pickerLabels = await Promise.all(picks.map((pick) => pick.getLabel()));
      const selectedLabel =
        pickerLabels.find((label) => label === 'Azure Logic Apps: Create new logic app workspace...') ??
        pickerLabels.find((label) => {
          const lowerLabel = label.toLowerCase();
          return lowerLabel.includes('workspace') && !lowerLabel.includes('package') && !lowerLabel.includes('from');
        });
      if (!selectedLabel) {
        throw new Error(
          `Could not find create workspace pick. Available visible picks: ${JSON.stringify(lastPickLabels)}. Picker labels: ${JSON.stringify(
            pickerLabels
          )}`
        );
      }

      console.log(`[selectCreateWorkspaceCommand] Selecting: "${selectedLabel}"`);
      await input.selectQuickPick(selectedLabel);
      await sleep(2000); // Wait for webview to open
      return;
    } catch (e: any) {
      lastError = e;
      console.log(`[selectCreateWorkspaceCommand] Attempt ${attempt + 1}/${backoffsMs.length} failed: ${e.message}`);
      try {
        await captureScreenshot(driver, `selectCreateWorkspaceCommand-timeout-attempt-${attempt + 1}`);
      } catch {
        /* ignore screenshot failure */
      }
      try {
        await safeCancelQuickInput(input, 'selectCreateWorkspaceCommand:error');
      } catch {
        /* ignore */
      }
      try {
        await dismissNotifications(driver);
      } catch {
        /* ignore */
      }
      if (attempt === backoffsMs.length - 1) {
        throw lastError;
      }
      await sleep(backoffsMs[attempt]);
    }
  }

  throw new Error(
    `Could not select "Create new logic app workspace..." command. Last picks: ${JSON.stringify(lastPickLabels)}. Last error: ${
      lastError instanceof Error ? lastError.message : String(lastError)
    }`
  );
}

/**
 * Wait for the Logic Apps extension to be ready.
 * Checks that the "Create new logic app workspace..." command exists
 * in the command palette WITHOUT selecting it.
 */
export async function waitForExtensionReady(workbench: Workbench, timeoutMs = 60_000): Promise<void> {
  const startTime = Date.now();
  let lastError = '';
  let lastPickLabels: string[] = [];
  const driver = workbench.getDriver();

  // Try with shorter search terms that are more likely to match
  // CRITICAL: Prefix with '> ' to stay in command mode (not file search)
  const searchTerms = ['> logic app workspace', '> Create new logic app', '> create workspace'];

  while (Date.now() - startTime < timeoutMs) {
    await clearBlockingUI(driver);
    for (const searchTerm of searchTerms) {
      let input: InputBox | QuickOpenBox | undefined;
      try {
        input = await workbench.openCommandPrompt();
        await sleep(500);

        // Use setText which calls clear() first - but we add '> ' prefix
        // to keep the palette in command mode
        await input.setText(searchTerm);
        await sleep(2000);

        const picks = await input.getQuickPicks();
        lastPickLabels = [];

        for (const pick of picks) {
          const label = await pick.getLabel();
          lastPickLabels.push(label);
          const lower = label.toLowerCase();
          if (lower.includes('workspace') && !lower.includes('package') && !lower.includes('from')) {
            console.log(`[waitForExtensionReady] Found command: "${label}" (search: "${searchTerm}")`);
            await safeCancelQuickInput(input, 'waitForExtensionReady:found');
            await sleep(300);
            return;
          }
        }

        console.log(`[waitForExtensionReady] Search "${searchTerm}" picks: [${lastPickLabels.join(', ')}]`);
        await safeCancelQuickInput(input, 'waitForExtensionReady:not-found');
        await sleep(300);
      } catch (e: any) {
        lastError = `Search "${searchTerm}" failed: ${e?.message || e}`;
        console.log(`[waitForExtensionReady] ${lastError}`);
        await safeCancelQuickInput(input, 'waitForExtensionReady:error');
        await clearBlockingUI(driver);
        await sleep(1000);
      }
    }

    lastError = `Command not found after ${Date.now() - startTime}ms. Last picks: [${lastPickLabels.join(', ')}]`;
    console.log(`[waitForExtensionReady] ${lastError}, retrying...`);
    await sleep(3000);
  }

  throw new Error(`Extension not ready after ${timeoutMs}ms: ${lastError}`);
}

export async function safeCancelQuickInput(input: InputBox | QuickOpenBox | undefined, context: string): Promise<void> {
  try {
    await input?.cancel();
  } catch (e: any) {
    console.log(`[${context}] Ignoring quick input cancel failure: ${e?.message || e}`);
  }
}

/**
 * Dismiss all notification toasts that may block webview interaction.
 * VS Code shows notifications that overlay the editor area and intercept clicks.
 */
export async function dismissNotifications(driver: WebDriver): Promise<void> {
  try {
    await driver.switchTo().defaultContent();
    // Click on each notification's close button
    const closeButtons = await driver.findElements(
      By.css('.notification-toast-container .codicon-notifications-clear, .notification-toast-container .codicon-close')
    );
    for (const btn of closeButtons) {
      try {
        await btn.click();
        await sleep(200);
      } catch {
        // Notification may have already auto-dismissed
      }
    }

    // Also try to dismiss via the "Clear All Notifications" action
    if (closeButtons.length === 0) {
      const clearAllBtns = await driver.findElements(
        By.css('.notifications-center .codicon-clear-all, .notification-toast-container .action-label')
      );
      for (const btn of clearAllBtns) {
        try {
          await btn.click();
          await sleep(200);
        } catch {
          // Ignore
        }
      }
    }
  } catch {
    // Ignore - notifications are optional
  }
}

const legacyWorkspaceMarker = By.xpath(
  "//label[contains(., 'Workspace parent folder path')] | //button[normalize-space(.) = 'Create workspace']"
);
const packagePathMarker = By.xpath("//label[contains(., 'Package path')]");
const workspaceStepMarker = By.css('nav[aria-label="WORKSPACE SETUP"] [aria-current="step"]');

/** Enter the visible, mounted webview for the requested flow, not the From Package wizard. */
export async function switchToWebviewFrame(driver: WebDriver, flow: 'workspace' | 'workflow' = 'workspace'): Promise<WebView> {
  // Dismiss any notification toasts that might be blocking the webview
  await dismissNotifications(driver);

  // Aggressively remove notification toasts via JS — they can intercept webview iframe clicks
  try {
    await driver.switchTo().defaultContent();
    await driver.executeScript(`
      document.querySelectorAll('.notification-toast-container, .notifications-toasts').forEach(el => el.remove());
    `);
  } catch {
    /* ignore */
  }

  try {
    await driver.wait(
      async () => {
        await driver.switchTo().defaultContent();
        const candidates = await driver.findElements(By.css('iframe.webview'));
        for (const frame of candidates.reverse()) {
          try {
            if (!(await frame.isDisplayed())) {
              continue;
            }
            const { width, height } = await frame.getRect();
            if (width === 0 || height === 0) {
              continue;
            }
            await driver.switchTo().frame(frame);
            const [inner] = await driver.findElements(By.id('active-frame'));
            if (inner) {
              await driver.switchTo().frame(inner);
              const stepBased = await isStepBasedWorkspaceWizard(driver);
              const legacy = await driver.findElements(legacyWorkspaceMarker);
              const packageFlow = await driver.findElements(packagePathMarker);
              const matches =
                flow === 'workspace'
                  ? stepBased || legacy.length > 0
                  : !stepBased &&
                    !legacy.length &&
                    (await driver.findElements(By.xpath("//label[contains(., 'Workflow name')]"))).length > 0;
              if (!packageFlow.length && matches) {
                return true; // Leave Selenium inside the matching webview.
              }
            }
          } catch (error) {
            // VS Code can replace a frame while mounting or activating the tab.
            if (!(error instanceof Error) || !['StaleElementReferenceError', 'NoSuchFrameError'].includes(error.name)) {
              throw error;
            }
          }
          await driver.switchTo().defaultContent();
        }
        return false;
      },
      60_000,
      `No visible Create ${flow} webview rendered its form`,
      POLL_INTERVAL
    );
    return new WebView();
  } catch (error) {
    await captureScreenshot(driver, `switchToWebviewFrame-${flow}-timeout`);
    throw error;
  }
}

/**
 * Wait until the Create Workspace form is rendered in the current webview frame.
 * This avoids transient failures right after switching to a shared webview frame.
 */
export async function waitForCreateWorkspaceFormReady(driver: WebDriver, timeoutMs = 12_000): Promise<void> {
  await driver.wait(
    async () => {
      try {
        const packageLabels = await driver.findElements(packagePathMarker);
        if (packageLabels.length > 0) {
          return false;
        }

        return (await isStepBasedWorkspaceWizard(driver)) || (await driver.findElements(legacyWorkspaceMarker)).length > 0;
      } catch {
        return false;
      }
    },
    timeoutMs,
    'Neither the step-based workspace wizard nor the legacy workspace form rendered'
  );
}

export async function isStepBasedWorkspaceWizard(driver: WebDriver): Promise<boolean> {
  return (await driver.findElements(workspaceStepMarker)).length > 0;
}

export async function waitForWorkspaceStep(driver: WebDriver, heading: string): Promise<void> {
  const locator = By.xpath(`//main/h2[normalize-space(.) = ${toXPathLiteral(heading)}]`);
  await driver.wait(until.elementIsVisible(await driver.wait(until.elementLocated(locator), ELEMENT_TIMEOUT)), ELEMENT_TIMEOUT);
}

export async function clickWizardNext(driver: WebDriver, heading?: string): Promise<void> {
  const button = await waitForNextButton(driver);
  if (heading) {
    await button.sendKeys(Key.ENTER);
    await waitForWorkspaceStep(driver, heading);
  } else {
    await buttonClick(driver, button);
  }
}

async function buttonClick(driver: WebDriver, element: WebElement): Promise<void> {
  await driver.executeScript('arguments[0].scrollIntoView({ block: "nearest", inline: "nearest" });', element);
  await driver.actions().move({ origin: element }).click().perform();
}

export async function advanceToWorkspaceReview(driver: WebDriver): Promise<void> {
  const stepBased = await isStepBasedWorkspaceWizard(driver);
  await clickWizardNext(driver, stepBased ? 'Review and create' : undefined);
  if (!stepBased) {
    await driver.wait(until.elementLocated(By.xpath("//button[normalize-space(.) = 'Create workspace']")), ELEMENT_TIMEOUT);
  }
}

/**
 * Find a form field by its label text, then find the associated input.
 *
 * Fluent UI renders labels with `for` pointing to the input's ID,
 * or labels and inputs are siblings within the same field container.
 */
export function toXPathLiteral(value: string): string {
  if (!value.includes("'")) {
    return `'${value}'`;
  }

  if (!value.includes('"')) {
    return `"${value}"`;
  }

  const parts = value.split("'");
  return `concat(${parts
    .map((part, index) => {
      const literals = [];
      if (part) {
        literals.push(`'${part}'`);
      }
      if (index < parts.length - 1) {
        literals.push(`"'"`);
      }
      return literals.join(', ');
    })
    .filter(Boolean)
    .join(', ')})`;
}

export async function findInputByLabel(driver: WebDriver, labelText: string): Promise<WebElement> {
  // Strategy 1: Find label exactly matching the text (allowing for trailing required indicators)
  // Use a two-step approach: first try the label whose text starts with exactly our labelText
  const allLabels = await driver.findElements(By.xpath(`//label[contains(text(), ${toXPathLiteral(labelText)})]`));
  const visibleLabels: WebElement[] = [];
  for (const label of allLabels) {
    try {
      if (await label.isDisplayed()) {
        visibleLabels.push(label);
      }
    } catch {
      // Ignore stale/non-rendered labels
    }
  }
  const candidateLabels = visibleLabels.length > 0 ? visibleLabels : allLabels;

  // If multiple labels match (e.g., "Function name" matches both "Function name" and "Function namespace"),
  // prefer the one whose trimmed text starts with labelText followed by a non-alphanum char or end of string
  const exactLabels = [];
  for (const label of candidateLabels) {
    const text = (await label.getText()).trim();
    // Check if this label is an exact match (possibly with trailing * or whitespace)
    // e.g., "Function name *" should match "Function name" but "Function namespace *" should NOT
    const afterMatch = text.substring(labelText.length);
    if (afterMatch === '' || /^[\s*]/.test(afterMatch)) {
      exactLabels.push(label);
    }
  }

  // Use exact matches if available, otherwise fall back to all matches
  const labelsToSearch = exactLabels.length > 0 ? exactLabels : candidateLabels;

  for (const label of labelsToSearch) {
    const forAttr = await label.getAttribute('for');
    if (forAttr) {
      const inputs = await driver.findElements(By.id(forAttr));
      for (const input of inputs) {
        try {
          if (await input.isDisplayed()) {
            return input;
          }
        } catch {
          // Try next input
        }
      }
      if (inputs.length > 0) {
        return inputs[0];
      }
    }
  }

  // Strategy 2: Find the label's parent, then look for an input inside it
  for (const label of labelsToSearch) {
    const parent = await label.findElement(By.xpath('..'));
    // Look for input within the parent or its parent
    for (let container = parent; ; ) {
      const inputs = await container.findElements(By.css('input'));
      for (const input of inputs) {
        try {
          if (await input.isDisplayed()) {
            return input;
          }
        } catch {
          // Try next input
        }
      }
      if (inputs.length > 0) {
        return inputs[0];
      }
      // Go one level up
      try {
        container = await container.findElement(By.xpath('..'));
      } catch {
        break;
      }
      // Don't go more than 3 levels up
      const tag = await container.getTagName();
      if (tag === 'body' || tag === 'html') {
        break;
      }
    }
  }

  // Strategy 3: Just find by aria-label
  const ariaInputs = await driver.findElements(By.css(`input[aria-label="${labelText}"]`));
  for (const input of ariaInputs) {
    try {
      if (await input.isDisplayed()) {
        return input;
      }
    } catch {
      // Try next input
    }
  }
  if (ariaInputs.length > 0) {
    return ariaInputs[0];
  }

  throw new Error(`Could not find input for label "${labelText}"`);
}

/**
 * Find a Fluent UI Dropdown (renders as <button role="combobox">) by label text.
 */
export async function findDropdownByLabel(driver: WebDriver, labelText: string): Promise<WebElement> {
  const nativeSelects = await driver.findElements(
    By.xpath(
      `//select[translate(@aria-label, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz') = ${toXPathLiteral(labelText.toLowerCase())}]`
    )
  );
  for (const select of nativeSelects) {
    if (await select.isDisplayed()) {
      return select;
    }
  }

  // Strategy 1: label with 'for' -> button with that id
  const labels = await driver.findElements(By.xpath(`//label[contains(text(), ${toXPathLiteral(labelText)})]`));
  for (const label of labels) {
    const forAttr = await label.getAttribute('for');
    if (forAttr) {
      const btns = await driver.findElements(By.id(forAttr));
      if (btns.length > 0) {
        return btns[0];
      }
    }
  }

  // Strategy 2: button[role="combobox"] near the label
  const comboboxes = await driver.findElements(By.css('button[role="combobox"]'));
  if (comboboxes.length > 0) {
    // If there's only one, it's probably the one we want
    if (comboboxes.length === 1) {
      return comboboxes[0];
    }

    // Look for the one closest to our label
    for (const label of labels) {
      const parent = await label.findElement(By.xpath('..'));
      const parentParent = await parent.findElement(By.xpath('..'));
      const nearBtns = await parentParent.findElements(By.css('button[role="combobox"]'));
      if (nearBtns.length > 0) {
        return nearBtns[0];
      }
    }
  }

  // Strategy 3: aria-label
  const ariaBtn = await driver.findElements(By.css(`button[role="combobox"][aria-label="${labelText}"]`));
  if (ariaBtn.length > 0) {
    return ariaBtn[0];
  }

  throw new Error(`Could not find dropdown for label "${labelText}"`);
}

/**
 * Select an option from a Fluent UI Dropdown.
 * Opens the dropdown, finds the option, clicks it.
 * Retries up to 3 times on StaleElementReferenceError (React re-renders).
 */
export async function selectDropdownOption(driver: WebDriver, dropdown: WebElement, optionText: string, _retries = 3): Promise<void> {
  if ((await dropdown.getTagName()) === 'select') {
    const options = await dropdown.findElements(By.css('option'));
    const match: WebElement[] = [];
    for (const option of options) {
      const text = (await option.getText()).trim();
      if (text === optionText || text.startsWith(`${optionText} (`)) {
        match.push(option);
      }
    }
    if (match.length !== 1) {
      throw new Error(`Expected one native option matching "${optionText}", found ${match.length}`);
    }
    // WebDriver handles native <option> selection and dispatches the select's change event.
    if (!(await match[0].isSelected())) {
      await match[0].click();
    }
    return;
  }

  // Determine the index of this dropdown among all comboboxes so we can re-find correctly
  let dropdownIndex = -1;
  try {
    const allComboboxes = await driver.findElements(By.css('button[role="combobox"]'));
    for (let i = 0; i < allComboboxes.length; i++) {
      const id1 = await allComboboxes[i].getId();
      const id2 = await dropdown.getId();
      if (id1 === id2) {
        dropdownIndex = i;
        break;
      }
    }
  } catch {
    // If we can't determine the index, we'll just reuse the element as-is
  }

  const refindDropdown = async (): Promise<WebElement> => {
    const comboboxes = await driver.findElements(By.css('button[role="combobox"]'));
    if (comboboxes.length === 0) {
      return dropdown;
    }
    if (dropdownIndex >= 0 && dropdownIndex < comboboxes.length) {
      return comboboxes[dropdownIndex];
    }
    // Fallback: use the last combobox
    return comboboxes[comboboxes.length - 1];
  };

  for (let attempt = 1; attempt <= _retries; attempt++) {
    try {
      // Click to open the dropdown
      await dropdown.click();
      await sleep(500);

      // Wait for options to appear (Fluent UI may take a moment to render the listbox)
      let options = await driver.findElements(By.css('[role="option"]'));
      if (options.length === 0) {
        // Options not rendered yet — wait longer and retry finding them
        await sleep(1500);
        options = await driver.findElements(By.css('[role="option"]'));
      }

      if (options.length === 0 && attempt < _retries) {
        // Still empty — close dropdown (Escape) and retry from scratch
        console.log(
          `[selectDropdownOption] No options found on attempt ${attempt}/${_retries} for "${optionText}", closing and retrying...`
        );
        await driver.actions().sendKeys(Key.ESCAPE).perform();
        await sleep(500);
        // Re-find dropdown preserving the correct index
        dropdown = await refindDropdown();
        continue;
      }

      let found = false;
      for (const opt of options) {
        const text = await opt.getText();
        if (text.trim() === optionText) {
          await opt.click();
          found = true;
          break;
        }
      }

      if (!found) {
        // Log available options for debugging
        const available: string[] = [];
        for (const opt of options) {
          try {
            available.push(await opt.getText());
          } catch {
            // option may have gone stale after clicking another
          }
        }
        // Close dropdown before throwing
        try {
          await driver.actions().sendKeys(Key.ESCAPE).perform();
        } catch {
          /* ignore */
        }
        throw new Error(`Dropdown option "${optionText}" not found. Available: ${JSON.stringify(available)}`);
      }

      await sleep(300);
      return; // success
    } catch (err: any) {
      const isRetryable =
        err?.name === 'StaleElementReferenceError' || (typeof err?.message === 'string' && err.message.includes('stale element'));
      if (isRetryable && attempt < _retries) {
        console.log(`[selectDropdownOption] StaleElementReferenceError on attempt ${attempt}/${_retries}, re-finding dropdown...`);
        await sleep(500);
        dropdown = await refindDropdown();
        continue;
      }
      throw err;
    }
  }
}

/**
 * Select a radio button option by its label text.
 */
export async function selectRadioOption(driver: WebDriver, optionLabel: string): Promise<void> {
  // Fluent UI RadioGroup: <input type="radio"> with associated <label>
  // Strategy: find label text, click it or click the radio input next to it
  const labels = await driver.findElements(By.xpath(`//label[contains(text(), ${toXPathLiteral(optionLabel)})]`));

  if (labels.length > 0) {
    await buttonClick(driver, labels[0]);
    await sleep(300);
    return;
  }

  // Try radio inputs with value matching
  const radios = await driver.findElements(By.css('input[type="radio"]'));
  for (const radio of radios) {
    const radioLabel = await radio.findElement(By.xpath('..'));
    const text = await radioLabel.getText();
    if (text.includes(optionLabel)) {
      await buttonClick(driver, radioLabel);
      await sleep(300);
      return;
    }
  }

  throw new Error(`Radio option "${optionLabel}" not found`);
}

/**
 * Clear an input field and type new text.
 * Uses select-all + backspace to clear, then types.
 */
export async function clearAndType(element: WebElement, text: string): Promise<void> {
  await buttonClick(VSBrowser.instance.driver, element);
  await element.sendKeys(Key.chord(Key.CONTROL, 'a'), Key.BACK_SPACE);
  if (text) {
    await element.sendKeys(text);
  }
  await sleep(TYPE_SETTLE);
}

/**
 * Wait for path validation to complete.
 * After typing a workspace parent folder path, the webview sends a
 * validatePath postMessage. We wait for the validation indicators.
 */
export async function waitForPathValidation(driver: WebDriver, timeoutMs = PATH_VALIDATION_WAIT): Promise<boolean> {
  // Poll for validation to complete instead of a static sleep.
  // The webview sends a validatePath postMessage; we watch for the result indicators.
  console.log('[waitForPathValidation] Polling for path validation...');
  const deadline = Date.now() + timeoutMs;
  const pollMs = 300;

  // Give the debounce at least one tick to fire
  await sleep(pollMs);

  while (Date.now() < deadline) {
    // Check for visible error messages
    const errors = await driver.findElements(By.xpath("//*[contains(@class, 'error') or contains(@class, 'Error')]"));
    for (const err of errors) {
      try {
        const text = await err.getText();
        if (text.trim()) {
          console.log(`[waitForPathValidation] Error found: "${text}"`);
          return false;
        }
      } catch {
        /* stale element */
      }
    }

    // Check if the path input has been validated (no pending state)
    // If no errors are visible and we've waited at least one poll, assume valid
    if (Date.now() - (deadline - timeoutMs) > pollMs * 2) {
      console.log('[waitForPathValidation] No errors found, assuming valid');
      return true;
    }

    await sleep(pollMs);
  }

  console.log('[waitForPathValidation] Timed out, assuming valid');
  return true;
}

/**
 * Wait for the Next button to become enabled.
 * Checks both 'disabled' attribute and 'aria-disabled'.
 */
export async function waitForNextButton(driver: WebDriver, timeoutMs = 30_000): Promise<WebElement> {
  const startTime = Date.now();

  while (Date.now() - startTime < timeoutMs) {
    // Find buttons with "Next" text
    const buttons = await driver.findElements(
      By.xpath("//button[normalize-space(.) = 'Next' or starts-with(normalize-space(.), 'Next:')]")
    );

    for (const btn of buttons) {
      const disabled = await btn.getAttribute('disabled');
      const ariaDisabled = await btn.getAttribute('aria-disabled');
      const isDisabled = disabled === 'true' || disabled === '' || ariaDisabled === 'true';

      if (isDisabled || !(await btn.isDisplayed())) {
        console.log('[waitForNextButton] Next button found but disabled');
      } else {
        console.log('[waitForNextButton] Next button is enabled');
        return btn;
      }
    }

    if (buttons.length === 0) {
      console.log('[waitForNextButton] No Next button found yet');
    }

    await sleep(POLL_INTERVAL);
  }

  throw new Error(`Next button did not become enabled within ${timeoutMs}ms`);
}

/**
 * Find a button by its text content.
 */
export async function findButtonByText(driver: WebDriver, text: string): Promise<WebElement> {
  const buttons = await driver.findElements(By.xpath(`//button[contains(normalize-space(.), ${toXPathLiteral(text)})]`));
  if (buttons.length === 0) {
    throw new Error(`Button with text "${text}" not found`);
  }
  return buttons[0];
}

/**
 * Click the "Create workspace" button on the review page.
 * Handles the webview closing after the extension processes the command.
 * After creation, the extension calls vscode.openFolder which may reload
 * or open a new VS Code window. This function recovers the driver state.
 */
export async function clickCreateWorkspaceButton(
  driver: WebDriver,
  webview: WebView,
  verifyOnDisk?: { parentDir: string; wsName: string }
): Promise<void> {
  // Mirror the openOverviewPage hardening (commit 358332a41 / PR #9181):
  //   - 3-attempt retry catching ElementClickInterceptedError / StaleElementReferenceError.
  //   - Wait for the menubar overlay (.menubar-menu-title:not([aria-hidden="true"]))
  //     to settle before each click — it can intercept the React webview button.
  //   - Optional post-click disk verification: poll the parent dir for the
  //     workspace folder for up to ~20s. If it never appears, the click was
  //     almost certainly swallowed (workbench DOM survives but the create
  //     command never fired), so throw ElementClickInterceptedError to trigger
  //     the outer retry instead of letting verifyWorkspaceOnDisk fail later.
  // CI run 25944295174 (setup-fixtures, Standard + Stateful) hit exactly this
  // race: "[clickCreateWorkspace] Workbench recovered" followed by
  // "[verifyDisk] Workspace dir exists: false".
  let currentWebview: WebView = webview;
  let lastErr: any;

  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      // Wait for the menubar overlay to be inactive before clicking.
      try {
        await driver.wait(async () => {
          const active = await driver.findElements(By.css('.menubar-menu-title:not([aria-hidden="true"])'));
          return active.length === 0;
        }, 2000);
      } catch {
        /* menubar still active — proceed; click retry handles it */
      }
      await sleep(300);

      const createButton = await driver.wait(
        async () => {
          const buttons = await driver.findElements(By.xpath("//button[normalize-space(.) = 'Create workspace']"));
          for (const button of buttons) {
            if ((await button.isDisplayed()) && (await button.isEnabled()) && (await button.getAttribute('aria-disabled')) !== 'true') {
              return button;
            }
          }
          return undefined;
        },
        ELEMENT_TIMEOUT,
        '"Create workspace" button did not become enabled on review'
      );

      console.log(`[clickCreateWorkspace] Activating "Create workspace" button (attempt ${attempt}/3)...`);
      await createButton.sendKeys(Key.ENTER);

      // Wait for the extension to process: create files on disk + dispose panel.
      // The extension also calls vscode.openFolder which may reload the window.
      await sleep(15_000);

      // Switch back from the (now likely closed) webview
      try {
        await currentWebview.switchBack();
      } catch {
        console.log('[clickCreateWorkspace] Webview already closed (expected after creation)');
      }

      // Recovery: ensure we're on the default content (not stuck in a dead iframe)
      try {
        await driver.switchTo().defaultContent();
      } catch {
        console.log('[clickCreateWorkspace] Could not switch to defaultContent');
      }

      // Wait for the workbench to be available again (handles potential page reload)
      try {
        await driver.wait(until.elementLocated(By.css('.monaco-workbench')), 30_000);
        console.log('[clickCreateWorkspace] Workbench recovered');
      } catch {
        console.log('[clickCreateWorkspace] Warning: workbench not found after creation, trying window handles...');
        try {
          const handles = await driver.getAllWindowHandles();
          console.log(`[clickCreateWorkspace] Window handles: ${handles.length}`);
          for (const handle of handles) {
            try {
              await driver.switchTo().window(handle);
              await driver.wait(until.elementLocated(By.css('.monaco-workbench')), 5_000);
              console.log(`[clickCreateWorkspace] Recovered on window handle: ${handle}`);
              break;
            } catch {
              // Try next handle
            }
          }
        } catch (e) {
          console.log(`[clickCreateWorkspace] Window handle recovery failed: ${e}`);
        }
      }

      // Post-click disk verification: poll for the workspace dir to actually
      // appear. "Workbench recovered" only proves the DOM survived — not that
      // the create command fired. If the click was swallowed by an overlay
      // intercept, the workbench is unchanged and the dir never appears.
      if (verifyOnDisk) {
        const targetDir = path.join(verifyOnDisk.parentDir, verifyOnDisk.wsName);
        const deadline = Date.now() + 20_000;
        let exists = false;
        while (Date.now() < deadline) {
          if (fs.existsSync(targetDir)) {
            exists = true;
            break;
          }
          await sleep(500);
        }
        if (!exists) {
          const swallowedErr: any = new Error(
            `[clickCreateWorkspace] Workspace dir not created within 20s after click — click was likely swallowed (attempt ${attempt}/3): ${targetDir}`
          );
          swallowedErr.name = 'ElementClickInterceptedError';
          throw swallowedErr;
        }
        console.log(`[clickCreateWorkspace] Workspace dir confirmed on disk: ${targetDir}`);
      }

      return;
    } catch (err: any) {
      const name = err?.name || '';
      const msg = typeof err?.message === 'string' ? err.message : '';
      const retriable = name === 'ElementClickInterceptedError' || name === 'StaleElementReferenceError' || msg.includes('stale element');

      if (!retriable || attempt === 3) {
        throw err;
      }

      lastErr = err;
      console.log(`[clickCreateWorkspace] Attempt ${attempt}/3 failed (${name || 'Error'}): ${msg.split('\n')[0]} — retrying`);

      // Re-enter the (still-open) Create Workspace webview so the next attempt
      // can re-find the button. switchToWebviewFrame handles dismissing toasts
      // and resolves the active iframe.
      try {
        await driver.switchTo().defaultContent();
      } catch {
        /* ignore */
      }
      await sleep(1000);
      try {
        currentWebview = await switchToWebviewFrame(driver);
      } catch (reEnterErr) {
        console.log(`[clickCreateWorkspace] Failed to re-enter webview for retry: ${reEnterErr}`);
        throw err;
      }
    }
  }

  throw lastErr ?? new Error('[clickCreateWorkspace] All 3 attempts failed');
}

/**
 * Verify that workspace artifacts were created on disk.
 * Checks for the workspace directory, .code-workspace file, and logic app directory.
 */
export function verifyWorkspaceOnDisk(
  parentDir: string,
  wsName: string,
  appName: string,
  opts: { wfName?: string; customCodeFolder?: string } = {}
): void {
  const wsDir = path.join(parentDir, wsName);
  const wsFile = path.join(wsDir, `${wsName}.code-workspace`);
  const appDir = path.join(wsDir, appName);

  console.log(`[verifyDisk] Checking workspace dir: ${wsDir}`);
  console.log(`[verifyDisk] Workspace dir exists: ${fs.existsSync(wsDir)}`);
  console.log(`[verifyDisk] .code-workspace file exists: ${fs.existsSync(wsFile)}`);
  console.log(`[verifyDisk] Logic app dir exists: ${fs.existsSync(appDir)}`);

  if (!fs.existsSync(wsDir)) {
    // List parent to help debug
    const parentContents = fs.existsSync(parentDir) ? fs.readdirSync(parentDir) : ['(parent not found)'];
    throw new Error(`Workspace directory was not created at: ${wsDir}\n` + `Parent dir contents: ${JSON.stringify(parentContents)}`);
  }

  if (!fs.existsSync(wsFile)) {
    const wsContents = fs.readdirSync(wsDir);
    throw new Error(`.code-workspace file not found at: ${wsFile}\n` + `Workspace dir contents: ${JSON.stringify(wsContents)}`);
  }

  if (!fs.existsSync(appDir)) {
    const wsContents = fs.readdirSync(wsDir);
    throw new Error(`Logic app directory not found at: ${appDir}\n` + `Workspace dir contents: ${JSON.stringify(wsContents)}`);
  }

  if (opts.wfName) {
    const wfDir = path.join(appDir, opts.wfName);
    console.log(`[verifyDisk] Workflow dir exists: ${fs.existsSync(wfDir)}`);
    if (!fs.existsSync(wfDir)) {
      const appContents = fs.readdirSync(appDir);
      console.log(`[verifyDisk] Warning: workflow dir not found. App dir contents: ${JSON.stringify(appContents)}`);
    }
  }

  if (opts.customCodeFolder) {
    const ccDir = path.join(wsDir, opts.customCodeFolder);
    console.log(`[verifyDisk] Custom code dir exists: ${fs.existsSync(ccDir)}`);
    if (!fs.existsSync(ccDir)) {
      const wsContents = fs.readdirSync(wsDir);
      console.log(`[verifyDisk] Warning: custom code dir not found. Workspace contents: ${JSON.stringify(wsContents)}`);
    }
  }

  console.log('[verifyDisk] Workspace verified on disk');
}

/**
 * Deep-verify a created workspace on disk.
 * Reads and validates:
 *  - .code-workspace JSON (folder entries match expected structure)
 *  - workflow.json (kind matches workflow type, action/trigger structure)
 *  - host.json and local.settings.json exist
 *  - For custom code: function folder, .cs file, .csproj file
 *  - For rules engine: function folder, .cs files, .csproj, SampleRuleSet.xml, SchemaUser.xsd
 */
export function deepVerifyWorkspace(
  parentDir: string,
  opts: {
    wsName: string;
    appName: string;
    wfName: string;
    appType: 'standard' | 'customCode' | 'rulesEngine' | 'codeful';
    wfType: 'Stateful' | 'Stateless' | 'Autonomous agents (Preview)' | 'Conversational agents (Preview)';
    ccFolderName?: string;
    fnName?: string;
    fnNamespace?: string;
  }
): void {
  const { wsName, appName, wfName, appType, wfType, ccFolderName, fnName, fnNamespace } = opts;
  const wsDir = path.join(parentDir, wsName);

  // --- 1. Basic structure (delegate to existing function) ---
  verifyWorkspaceOnDisk(parentDir, wsName, appName, {
    wfName,
    customCodeFolder: ccFolderName,
  });

  // --- 2. .code-workspace file ---
  const wsFilePath = path.join(wsDir, `${wsName}.code-workspace`);
  const wsContent = JSON.parse(fs.readFileSync(wsFilePath, 'utf-8'));
  const folderNames: string[] = (wsContent.folders || []).map((f: { name: string }) => f.name);
  console.log(`[deepVerify] .code-workspace folders: ${JSON.stringify(folderNames)}`);

  if (!folderNames.includes(appName)) {
    throw new Error(`.code-workspace missing logic app folder "${appName}". Folders: ${JSON.stringify(folderNames)}`);
  }
  if (appType !== 'standard' && appType !== 'codeful' && ccFolderName) {
    if (!folderNames.includes(ccFolderName)) {
      throw new Error(`.code-workspace missing function folder "${ccFolderName}". Folders: ${JSON.stringify(folderNames)}`);
    }
    console.log(`[deepVerify] .code-workspace has function folder "${ccFolderName}" ✔`);
  }

  // --- 3. workflow.json ---
  const wfDir = path.join(wsDir, appName, wfName);
  const wfJsonPath = path.join(wfDir, 'workflow.json');
  if (fs.existsSync(wfJsonPath)) {
    const wfJson = JSON.parse(fs.readFileSync(wfJsonPath, 'utf-8'));
    const kind: string = wfJson.kind || '';
    console.log(`[deepVerify] workflow.json kind: "${kind}"`);

    // Expected kind based on workflow type
    const expectedKindMap: Record<string, string> = {
      Stateful: 'Stateful',
      Stateless: 'Stateless',
      'Autonomous agents (Preview)': 'Stateful',
      'Conversational agents (Preview)': 'Agent',
    };
    const expectedKind = expectedKindMap[wfType] || 'Stateful';
    if (kind !== expectedKind) {
      throw new Error(`workflow.json kind "${kind}" does not match expected "${expectedKind}" for wfType "${wfType}"`);
    }
    console.log(`[deepVerify] workflow.json kind matches expected "${expectedKind}" ✔`);

    // Check actions/triggers based on type
    const actions = wfJson.definition?.actions || {};
    const triggers = wfJson.definition?.triggers || {};
    const actionNames = Object.keys(actions);
    const triggerNames = Object.keys(triggers);
    console.log(`[deepVerify] workflow.json actions: ${JSON.stringify(actionNames)}`);
    console.log(`[deepVerify] workflow.json triggers: ${JSON.stringify(triggerNames)}`);

    if (appType === 'codeful') {
      throw new Error(`Codeful workspace must not contain codeless workflow.json at ${wfJsonPath}`);
    }
    if (wfType === 'Autonomous agents (Preview)' || wfType === 'Conversational agents (Preview)') {
      if (actions.Default_Agent?.type !== 'Agent') {
        throw new Error(`Agent workflow.json missing the "Default_Agent" action. Actions: ${JSON.stringify(actionNames)}`);
      }
      if (wfType === 'Conversational agents (Preview)' && triggers.When_a_new_chat_session_starts?.kind !== 'Agent') {
        throw new Error(`Conversational workflow.json missing the agent chat session trigger. Triggers: ${JSON.stringify(triggerNames)}`);
      }
    } else if (appType === 'customCode') {
      if (!actionNames.some((a) => a.toLowerCase().includes('call_a_local_function'))) {
        throw new Error(`Custom code workflow.json missing "Call_a_local_function" action. Actions: ${JSON.stringify(actionNames)}`);
      }
      console.log('[deepVerify] Custom code InvokeFunction action present ✔');
    } else if (appType === 'rulesEngine') {
      if (!actionNames.some((a) => a.toLowerCase().includes('call_a_local_rules_function'))) {
        throw new Error(`Rules engine workflow.json missing "Call_a_local_rules_function" action. Actions: ${JSON.stringify(actionNames)}`);
      }
      console.log('[deepVerify] Rules engine InvokeFunction action present ✔');
    }
  } else {
    console.log(`[deepVerify] Warning: workflow.json not found at ${wfJsonPath}`);
  }

  // --- 4. host.json and local.settings.json ---
  const appDir = path.join(wsDir, appName);
  const hostJsonPath = path.join(appDir, 'host.json');
  const localSettingsPath = path.join(appDir, 'local.settings.json');
  if (fs.existsSync(hostJsonPath)) {
    console.log('[deepVerify] host.json exists ✔');
  } else if (appType === 'codeful') {
    throw new Error(`Codeful workspace missing required host.json: ${hostJsonPath}`);
  } else {
    console.log('[deepVerify] Warning: host.json not found');
  }
  if (fs.existsSync(localSettingsPath)) {
    console.log('[deepVerify] local.settings.json exists ✔');
  } else if (appType === 'codeful' || appType === 'standard') {
    throw new Error(`${appType} workspace missing required local.settings.json: ${localSettingsPath}`);
  } else {
    console.log('[deepVerify] Warning: local.settings.json not found');
  }

  if (appType === 'codeful') {
    const csFile = path.join(appDir, `${wfName}.cs`);
    const csprojFile = path.join(appDir, `${appName}.csproj`);
    const programFile = path.join(appDir, 'Program.cs');
    const unexpectedWorkflowJson = path.join(appDir, wfName, 'workflow.json');
    const codefulContents = fs.existsSync(appDir) ? fs.readdirSync(appDir) : [];
    console.log(`[deepVerify] Codeful app folder contents: ${JSON.stringify(codefulContents)}`);

    for (const requiredFile of [csFile, csprojFile, programFile]) {
      if (!fs.existsSync(requiredFile)) {
        throw new Error(`Codeful workspace missing required generated file: ${requiredFile}`);
      }
      console.log(`[deepVerify] Codeful generated file exists: ${path.basename(requiredFile)} OK`);
    }

    if (fs.existsSync(unexpectedWorkflowJson)) {
      throw new Error(`Codeful workspace must not generate codeless workflow.json: ${unexpectedWorkflowJson}`);
    }
    console.log('[deepVerify] Codeful workspace has no workflow.json OK');
  }

  // --- 5. Function app files (custom code / rules engine) ---
  if (appType !== 'standard' && appType !== 'codeful' && ccFolderName && fnName) {
    const fnDir = path.join(wsDir, ccFolderName);
    const csFile = path.join(fnDir, `${fnName}.cs`);
    const csprojFile = path.join(fnDir, `${fnName}.csproj`);
    const fnContents = fs.existsSync(fnDir) ? fs.readdirSync(fnDir) : [];
    console.log(`[deepVerify] Function folder contents: ${JSON.stringify(fnContents)}`);

    if (fs.existsSync(csFile)) {
      console.log(`[deepVerify] Function .cs file "${fnName}.cs" exists ✔`);
      if (fnNamespace) {
        const csContent = fs.readFileSync(csFile, 'utf-8');
        if (csContent.includes(fnNamespace)) {
          console.log(`[deepVerify] Function .cs contains namespace "${fnNamespace}" ✔`);
        } else {
          console.log(`[deepVerify] Warning: namespace "${fnNamespace}" not found in .cs file`);
        }
      }
    } else {
      console.log(`[deepVerify] Warning: ${fnName}.cs not found in function folder`);
    }

    if (fs.existsSync(csprojFile)) {
      console.log(`[deepVerify] Function .csproj file "${fnName}.csproj" exists ✔`);
    } else {
      console.log(`[deepVerify] Warning: ${fnName}.csproj not found in function folder`);
    }

    // Rules engine extras
    if (appType === 'rulesEngine') {
      const contosoPurchase = path.join(fnDir, 'ContosoPurchase.cs');
      if (fs.existsSync(contosoPurchase)) {
        console.log('[deepVerify] Rules engine ContosoPurchase.cs exists ✔');
      } else {
        console.log('[deepVerify] Warning: ContosoPurchase.cs not found');
      }

      const sampleRuleSet = path.join(appDir, 'Artifacts', 'Rules', 'SampleRuleSet.xml');
      const schemaUser = path.join(appDir, 'Artifacts', 'Schemas', 'SchemaUser.xsd');
      if (fs.existsSync(sampleRuleSet)) {
        console.log('[deepVerify] SampleRuleSet.xml exists ✔');
      } else {
        console.log('[deepVerify] Warning: SampleRuleSet.xml not found');
      }
      if (fs.existsSync(schemaUser)) {
        console.log('[deepVerify] SchemaUser.xsd exists ✔');
      } else {
        console.log('[deepVerify] Warning: SchemaUser.xsd not found');
      }
    }
  }

  console.log(`[deepVerify] PASSED: Deep verification complete for ${appType}/${wfType}`);
}

/**
 * Fill the standard form fields on Step 0 (Project Setup).
 * Fills: path, workspace name, logic app name, logic app type radio, workflow name, workflow type.
 * Returns the generated names for verification.
 */
export async function fillStandardFormFields(
  driver: WebDriver,
  parentDir: string,
  opts: {
    wsName: string;
    appName: string;
    wfName: string;
    appType?: string;
    wfType?: string;
    additionalProject?: 'customCode' | 'rulesEngine';
  }
): Promise<void> {
  const { wsName, appName, wfName, appType = 'Logic app (Codeless)', wfType = 'Stateful', additionalProject } = opts;
  const stepBased = await isStepBasedWorkspaceWizard(driver);
  if (stepBased) {
    await waitForWorkspaceStep(driver, 'Set up your workspace');
  }

  // Fill "Workspace parent folder path"
  console.log('[fillForm] Filling workspace parent folder path...');
  const pathInput = await findInputByLabel(driver, stepBased ? 'Workspace parent folder' : 'Workspace parent folder path');
  await clearAndType(pathInput, parentDir);
  if (!stepBased) {
    await waitForPathValidation(driver);
  }

  // Fill "Workspace name"
  console.log('[fillForm] Filling workspace name...');
  const wsNameInput = await findInputByLabel(driver, 'Workspace name');
  await clearAndType(wsNameInput, wsName);

  const codeful = appType === 'Logic app (Codeful)';
  if (stepBased) {
    if (additionalProject) {
      await selectWizardChoice(driver, 'checkbox', 'Custom Code');
    }
    // The enabled Next button is the wizard's positive acknowledgement of the
    // async parent path and workspace collision checks.
    await clickWizardNext(driver, 'Configure your Logic App');
    await selectWizardChoice(driver, 'radio', codeful ? 'Codeful' : 'Codeless');
  } else {
    await selectRadioOption(
      driver,
      additionalProject === 'rulesEngine'
        ? 'Logic app with rules engine'
        : additionalProject === 'customCode'
          ? 'Logic app with custom code'
          : appType
    );
  }

  const appNameInput = await findInputByLabel(driver, stepBased ? 'Logic App project name' : 'Logic app name');
  await clearAndType(appNameInput, appName);

  // Fill "Workflow name"
  console.log('[fillForm] Filling workflow name...');
  const wfNameInput = await findInputByLabel(driver, 'Workflow name');
  await clearAndType(wfNameInput, wfName);

  // Select workflow type from dropdown
  console.log(`[fillForm] Selecting workflow type: "${wfType}"...`);
  const wfTypeDropdown = await findDropdownByLabel(driver, 'Workflow type');
  await selectDropdownOption(driver, wfTypeDropdown, wfType);

  if (stepBased && additionalProject) {
    await clickWizardNext(driver, 'Configure Custom Code');
    if (additionalProject === 'rulesEngine') {
      await selectWizardChoice(driver, 'radio', 'Rules Engine');
      await waitForWorkspaceStep(driver, 'Configure Rules Engine');
    }
  }
}

async function selectWizardChoice(driver: WebDriver, type: 'checkbox' | 'radio', label: string): Promise<void> {
  const input = await driver.findElement(By.css(`input[type="${type}"][aria-label="${label}"]`));
  if (!(await input.isEnabled())) {
    throw new Error(`Workspace wizard option "${label}" is disabled`);
  }
  if (!(await input.isSelected())) {
    await input.sendKeys(Key.SPACE);
    await driver.wait(until.elementIsSelected(input), ELEMENT_TIMEOUT, `Workspace wizard option "${label}" was not selected`);
  }
}

export async function fillRulesEngineFields(
  driver: WebDriver,
  opts: { folderName: string; namespace: string; functionName: string }
): Promise<void> {
  await clearAndType(await findInputByLabel(driver, 'Rules engine folder name'), opts.folderName);
  await clearAndType(await findInputByLabel(driver, 'Function namespace'), opts.namespace);
  await clearAndType(await findInputByLabel(driver, 'Function name'), opts.functionName);
}

/**
 * Fill the custom code configuration fields.
 * Must be called AFTER selecting "Logic app with custom code" radio.
 * Fills: .NET Version, Custom code folder name, Function namespace, Function name.
 *
 * The fields are rendered by DotNetFrameworkStep when logicAppType === 'customCode'.
 * Labels may vary slightly in DOM rendering due to Fluent UI, so we use flexible matching.
 */
export async function fillCustomCodeFields(
  driver: WebDriver,
  opts: {
    dotNetVersion?: string;
    folderName: string;
    namespace: string;
    functionName: string;
  }
): Promise<void> {
  const { dotNetVersion = '.NET 10', folderName, namespace, functionName } = opts;

  // Log the page text to help debug field visibility
  const bodyText = await driver.findElement(By.css('body')).getText();
  console.log(`[fillCustomCode] Page text (first 600 chars): ${bodyText.substring(0, 600)}`);

  // Select .NET Version from dropdown
  // The label might be ".NET Version", ".NET version", "NET Version", etc.
  console.log(`[fillCustomCode] Selecting .NET Version: "${dotNetVersion}"...`);
  let dotNetDropdown: WebElement | null = null;

  // Try exact label first
  try {
    dotNetDropdown = await findDropdownByLabel(driver, '.NET Version');
  } catch {
    console.log('[fillCustomCode] Could not find dropdown by ".NET Version", trying alternatives...');
  }

  // Try alternative labels
  if (!dotNetDropdown) {
    for (const altLabel of ['.NET version', 'NET Version', 'NET version', 'dotnet', 'framework']) {
      try {
        dotNetDropdown = await findDropdownByLabel(driver, altLabel);
        console.log(`[fillCustomCode] Found .NET dropdown with label "${altLabel}"`);
        break;
      } catch {
        // Try next
      }
    }
  }

  // Fallback: just find any button[role="combobox"] that's not the workflow type dropdown
  if (!dotNetDropdown) {
    console.log('[fillCustomCode] Trying to find .NET dropdown by role="combobox"...');
    const comboboxes = await driver.findElements(By.css('button[role="combobox"]'));
    console.log(`[fillCustomCode] Found ${comboboxes.length} combobox elements`);
    // The .NET Version dropdown should be the first combobox in the custom code section
    // (workflow type dropdown comes later in the DOM)
    if (comboboxes.length >= 1) {
      dotNetDropdown = comboboxes[0];
      console.log('[fillCustomCode] Using first combobox as .NET dropdown');
    }
  }

  if (!dotNetDropdown) {
    throw new Error('Could not find .NET Version dropdown');
  }

  await selectDropdownOption(driver, dotNetDropdown, dotNetVersion);

  // Fill "Custom code folder name"
  console.log(`[fillCustomCode] Filling custom code folder name: "${folderName}"...`);
  let folderInput: WebElement | null = null;
  for (const label of ['Custom code folder name', 'custom code folder', 'Code folder name', 'Folder name']) {
    try {
      folderInput = await findInputByLabel(driver, label);
      break;
    } catch {
      // Try next
    }
  }
  if (!folderInput) {
    throw new Error('Could not find "Custom code folder name" input');
  }
  await clearAndType(folderInput, folderName);

  // Fill "Function namespace"
  console.log(`[fillCustomCode] Filling function namespace: "${namespace}"...`);
  let nsInput: WebElement | null = null;
  for (const label of ['Function namespace', 'Namespace', 'namespace']) {
    try {
      nsInput = await findInputByLabel(driver, label);
      break;
    } catch {
      // Try next
    }
  }
  if (!nsInput) {
    throw new Error('Could not find "Function namespace" input');
  }
  await clearAndType(nsInput, namespace);

  // Fill "Function name" — MUST be filled BEFORE namespace lookup to avoid
  // label ambiguity (label "Function namespace" contains substring "Function name").
  // Use the htmlFor→id link directly, or use exclusive XPath matching.
  console.log(`[fillCustomCode] Filling function name: "${functionName}"...`);
  let fnInput: WebElement | null = null;

  // Strategy: find label that says "Function name" but NOT "Function namespace"
  const fnLabels = await driver.findElements(By.xpath("//label[contains(text(), 'Function name') and not(contains(text(), 'namespace'))]"));
  if (fnLabels.length > 0) {
    const forAttr = await fnLabels[0].getAttribute('for');
    if (forAttr) {
      const inputs = await driver.findElements(By.id(forAttr));
      if (inputs.length > 0) {
        fnInput = inputs[0];
        console.log(`[fillCustomCode] Found function name input by exclusive label match (for="${forAttr}")`);
      }
    }
    if (!fnInput) {
      // Fallback: find input inside label's parent
      const parent = await fnLabels[0].findElement(By.xpath('..'));
      const inputs = await parent.findElements(By.css('input'));
      if (inputs.length > 0) {
        fnInput = inputs[0];
        console.log('[fillCustomCode] Found function name input by parent search');
      }
    }
  }

  if (!fnInput) {
    // Last resort: try generic findInputByLabel
    for (const label of ['Function name', 'function name']) {
      try {
        fnInput = await findInputByLabel(driver, label);
        break;
      } catch {
        // Try next
      }
    }
  }
  if (!fnInput) {
    throw new Error('Could not find "Function name" input');
  }
  await clearAndType(fnInput, functionName);

  console.log('[fillCustomCode] All custom code fields filled');
}

/**
 * Debug helper: dump all form field values to help diagnose validation issues.
 * Logs the value of every input and combobox on the page.
 */
export async function dumpFormState(driver: WebDriver): Promise<void> {
  console.log('[dumpFormState] === Form State ===');

  // Dump all inputs with their labels
  const inputs = await driver.findElements(By.css('input'));
  for (let i = 0; i < inputs.length; i++) {
    try {
      const value = await inputs[i].getAttribute('value');
      const placeholder = await inputs[i].getAttribute('placeholder');
      const ariaLabel = await inputs[i].getAttribute('aria-label');
      const id = await inputs[i].getAttribute('id');
      console.log(`[dumpFormState] Input[${i}] id="${id}" aria-label="${ariaLabel}" value="${value}" placeholder="${placeholder}"`);
    } catch {
      console.log(`[dumpFormState] Input[${i}] (could not read attributes)`);
    }
  }

  // Dump all comboboxes
  const comboboxes = await driver.findElements(By.css('button[role="combobox"]'));
  for (let i = 0; i < comboboxes.length; i++) {
    try {
      const text = await comboboxes[i].getText();
      const ariaLabel = await comboboxes[i].getAttribute('aria-label');
      console.log(`[dumpFormState] Combobox[${i}] aria-label="${ariaLabel}" text="${text}"`);
    } catch {
      console.log(`[dumpFormState] Combobox[${i}] (could not read attributes)`);
    }
  }

  // Dump any error messages
  const errors = await driver.findElements(By.css('[class*="error"], [class*="Error"], [class*="validationMessage"]'));
  for (const err of errors) {
    try {
      const text = await err.getText();
      if (text.trim()) {
        console.log(`[dumpFormState] Error/validation: "${text.trim()}"`);
      }
    } catch {
      // Ignore
    }
  }

  // Dump the radio group state
  const radios = await driver.findElements(By.css('input[type="radio"]'));
  for (let i = 0; i < radios.length; i++) {
    try {
      const checked = await radios[i].getAttribute('checked');
      const value = await radios[i].getAttribute('value');
      const name = await radios[i].getAttribute('name');
      console.log(`[dumpFormState] Radio[${i}] name="${name}" value="${value}" checked=${checked !== null}`);
    } catch {
      console.log(`[dumpFormState] Radio[${i}] (could not read attributes)`);
    }
  }

  // Check Next button state
  const nextButtons = await driver.findElements(By.xpath("//button[contains(text(), 'Next')]"));
  for (const btn of nextButtons) {
    try {
      const disabled = await btn.getAttribute('disabled');
      const ariaDisabled = await btn.getAttribute('aria-disabled');
      console.log(`[dumpFormState] Next button: disabled="${disabled}" aria-disabled="${ariaDisabled}"`);
    } catch {
      // Ignore
    }
  }

  console.log('[dumpFormState] === End Form State ===');
}

// ===========================================================================
// Test Suite
// ===========================================================================
