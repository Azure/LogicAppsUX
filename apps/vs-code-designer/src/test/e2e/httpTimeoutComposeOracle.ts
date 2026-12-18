import * as assert from 'assert';
import { designerV2ViewType, selectDesignerV2 } from './designerVersion';

export const httpTimeoutComposeDesignerViewType = designerV2ViewType;

export async function selectHttpTimeoutComposeDesignerV2(
  getConfiguration: () => {
    update(section: string, value: number, target: number): PromiseLike<void>;
    get<T>(section: string): T | undefined;
  },
  workspaceTarget: number
): Promise<void> {
  await selectDesignerV2(getConfiguration, workspaceTarget);
}

export interface HttpTimeoutComposeContext {
  targetId: string;
  contextId: number;
  frameId: string;
  documentOrigin: number;
}

export interface HttpTimeoutComposeRenderedPage {
  editorId: string;
  lines: Array<{ number: number; text: string }>;
}

// Rendered lines are an observation, never a fallback source for missing JSON.
// Every numbered line through a separately observed Ctrl+End must be present.
export function assembleHttpTimeoutComposeCode(pages: HttpTimeoutComposeRenderedPage[], endLine: number): string {
  assert.ok(Number.isInteger(endLine) && endLine > 0, 'Code editor EOF must be observed');
  assert.ok(pages.length > 0, 'No rendered Code editor pages');
  const lines = new Map<number, string>();
  const editorId = pages[0].editorId;
  assert.ok(editorId, 'Code editor identity missing');
  for (const page of pages) {
    assert.strictEqual(page.editorId, editorId, 'Code editor changed while reading');
    assert.ok(page.lines.length > 0, 'Empty/unfinished virtualized editor page');
    for (const line of page.lines) {
      assert.ok(Number.isInteger(line.number) && line.number > 0 && line.number <= endLine, 'Invalid rendered line number');
      if (lines.has(line.number)) {
        assert.strictEqual(lines.get(line.number), line.text, 'Code changed while reading rendered pages');
      }
      lines.set(line.number, line.text);
    }
  }
  const text = Array.from({ length: endLine }, (_, index) => {
    const number = index + 1;
    assert.ok(lines.has(number), `Incomplete Code editor virtualization: missing line ${number}`);
    return lines.get(number);
  }).join('\n');
  JSON.parse(text); // Truncation/invalid JSON must fail, even if the fragment contains Compose.
  return text;
}

export function httpTimeoutComposeRemaining(deadline: number, now = Date.now()): number {
  const remaining = deadline - now;
  assert.ok(Number.isFinite(remaining) && remaining > 0, 'HTTP timeout observation deadline expired');
  return remaining;
}

export async function pollHttpTimeoutCompose<T>(
  read: () => Promise<T>,
  ready: (value: T) => boolean,
  deadline: number,
  description: string
): Promise<T> {
  httpTimeoutComposeRemaining(deadline);
  let lastBoundedError: unknown;
  while (Date.now() < deadline) {
    let value: T;
    try {
      value = await read(); // RPC/read failures before the deadline remain actionable and propagate.
    } catch (error) {
      if (Date.now() < deadline) {
        throw error;
      }
      lastBoundedError = error;
      break;
    }
    if (Date.now() >= deadline) {
      break;
    }
    if (ready(value)) {
      return value;
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, Math.min(100, remaining)));
  }
  assert.fail(`Timed out waiting for ${description}${lastBoundedError ? `. Last bounded error: ${String(lastBoundedError)}` : ''}`);
}
