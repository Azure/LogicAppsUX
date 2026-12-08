import { describe, expect, it } from 'vitest';
import { computeLineDiff } from '../lineDiff';

describe('computeLineDiff', () => {
  it('returns only unchanged lines for identical strings', () => {
    const text = JSON.stringify({ type: 'Compose', inputs: { count: 1 } }, null, 2);
    const lines = computeLineDiff(text, text);

    expect(lines.length).toBeGreaterThan(0);
    expect(lines.every((line) => line.kind === 'unchanged')).toBe(true);
    expect(lines[0].beforeLineNumber).toBe(1);
    expect(lines[0].afterLineNumber).toBe(1);
  });

  it('detects added, removed, and unchanged lines for modified JSON text', () => {
    const before = JSON.stringify(
      {
        type: 'Response',
        inputs: {
          statusCode: 200,
          body: { ok: true },
        },
      },
      null,
      2
    );
    const after = JSON.stringify(
      {
        type: 'Response',
        inputs: {
          statusCode: 202,
          headers: { 'x-env': 'draft' },
          body: { ok: true },
        },
      },
      null,
      2
    );

    const lines = computeLineDiff(before, after);
    const removed = lines.filter((line) => line.kind === 'removed').map((line) => line.text.trim());
    const added = lines.filter((line) => line.kind === 'added').map((line) => line.text.trim());

    expect(removed).toContain('"statusCode": 200,');
    expect(added).toContain('"statusCode": 202,');
    expect(added.some((text) => text.includes('"x-env": "draft"'))).toBe(true);
    expect(lines.some((line) => line.kind === 'unchanged' && line.text.includes('"type": "Response"'))).toBe(true);
  });

  it('handles empty before or after strings cleanly', () => {
    expect(computeLineDiff('', '')).toEqual([]);

    const addedOnly = computeLineDiff('', '{\n  "a": 1\n}');
    expect(addedOnly.length).toBe(3);
    expect(addedOnly.every((line) => line.kind === 'added')).toBe(true);

    const removedOnly = computeLineDiff('{\n  "a": 1\n}', '');
    expect(removedOnly.length).toBe(3);
    expect(removedOnly.every((line) => line.kind === 'removed')).toBe(true);
  });

  it('falls back gracefully for very large payloads exceeding the LCS threshold', () => {
    const beforeLines = Array.from({ length: 650 }, (_, i) => `"k${i}": ${i}`);
    const afterLines = Array.from({ length: 650 }, (_, i) => `"k${i}": ${i + 1}`);

    const lines = computeLineDiff(beforeLines.join('\n'), afterLines.join('\n'));
    expect(lines.some((line) => line.kind === 'removed')).toBe(true);
    expect(lines.some((line) => line.kind === 'added')).toBe(true);
  });
});
