export type LineDiffKind = 'unchanged' | 'added' | 'removed';

export interface DiffLine {
  kind: LineDiffKind;
  text: string;
  beforeLineNumber?: number;
  afterLineNumber?: number;
}

const MAX_LCS_CELLS = 250_000;

/**
 * Computes a line-by-line unified diff between two multi-line strings (typically formatted JSON).
 * Uses LCS dynamic programming with a size guard that falls back to a block diff for very large inputs.
 */
export const computeLineDiff = (beforeText: string, afterText: string): DiffLine[] => {
  const beforeLines = beforeText === '' ? [] : beforeText.split('\n');
  const afterLines = afterText === '' ? [] : afterText.split('\n');

  if (beforeLines.length === 0 && afterLines.length === 0) {
    return [];
  }

  if (beforeLines.length === 0) {
    return afterLines.map((text, idx) => ({
      kind: 'added',
      text,
      afterLineNumber: idx + 1,
    }));
  }

  if (afterLines.length === 0) {
    return beforeLines.map((text, idx) => ({
      kind: 'removed',
      text,
      beforeLineNumber: idx + 1,
    }));
  }

  let prefixLen = 0;
  const minLen = Math.min(beforeLines.length, afterLines.length);
  while (prefixLen < minLen && beforeLines[prefixLen] === afterLines[prefixLen]) {
    prefixLen++;
  }

  let suffixLen = 0;
  while (
    suffixLen < minLen - prefixLen &&
    beforeLines[beforeLines.length - 1 - suffixLen] === afterLines[afterLines.length - 1 - suffixLen]
  ) {
    suffixLen++;
  }

  const prefix: DiffLine[] = [];
  for (let i = 0; i < prefixLen; i++) {
    prefix.push({
      kind: 'unchanged',
      text: beforeLines[i],
      beforeLineNumber: i + 1,
      afterLineNumber: i + 1,
    });
  }

  const midBefore = beforeLines.slice(prefixLen, beforeLines.length - suffixLen);
  const midAfter = afterLines.slice(prefixLen, afterLines.length - suffixLen);

  const suffix: DiffLine[] = [];
  for (let i = 0; i < suffixLen; i++) {
    const bIdx = beforeLines.length - suffixLen + i;
    const aIdx = afterLines.length - suffixLen + i;
    suffix.push({
      kind: 'unchanged',
      text: beforeLines[bIdx],
      beforeLineNumber: bIdx + 1,
      afterLineNumber: aIdx + 1,
    });
  }

  if (midBefore.length === 0 && midAfter.length === 0) {
    return [...prefix, ...suffix];
  }

  if (midBefore.length * midAfter.length > MAX_LCS_CELLS) {
    const fallback: DiffLine[] = [];
    for (let i = 0; i < midBefore.length; i++) {
      fallback.push({
        kind: 'removed',
        text: midBefore[i],
        beforeLineNumber: prefixLen + i + 1,
      });
    }
    for (let j = 0; j < midAfter.length; j++) {
      fallback.push({
        kind: 'added',
        text: midAfter[j],
        afterLineNumber: prefixLen + j + 1,
      });
    }
    return [...prefix, ...fallback, ...suffix];
  }

  const m = midBefore.length;
  const n = midAfter.length;
  const dp: Int32Array[] = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));

  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (midBefore[i] === midAfter[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
      }
    }
  }

  const middle: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m || j < n) {
    if (i < m && j < n && midBefore[i] === midAfter[j]) {
      middle.push({
        kind: 'unchanged',
        text: midBefore[i],
        beforeLineNumber: prefixLen + i + 1,
        afterLineNumber: prefixLen + j + 1,
      });
      i++;
      j++;
    } else if (i < m && (j === n || dp[i + 1][j] >= dp[i][j + 1])) {
      middle.push({
        kind: 'removed',
        text: midBefore[i],
        beforeLineNumber: prefixLen + i + 1,
      });
      i++;
    } else {
      middle.push({
        kind: 'added',
        text: midAfter[j],
        afterLineNumber: prefixLen + j + 1,
      });
      j++;
    }
  }

  return [...prefix, ...middle, ...suffix];
};
