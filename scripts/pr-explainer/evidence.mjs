#!/usr/bin/env node
/**
 * Read-only, dependency-free PR explainer evidence adapter.
 *
 * Collects a deterministic, canonical JSON evidence bundle for a pinned local
 * (baseSha, headSha) commit pair without touching the working tree, running
 * network commands, or leaking host credentials.
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

export const SCHEMA_VERSION = 1;
export const EVIDENCE_KIND = 'pr-explainer-evidence';

export const DEFAULTS = Object.freeze({
  contextLines: 3,
  maxFilePatchBytes: 12000,
  maxSourceWindows: 20,
  maxTotalPatchBytes: 120000,
  maxWindowLines: 40,
});

const SHA40_REGEX = /^[0-9a-f]{40}$/;
// Reject leading-zero integers (e.g. "01", "00") so numeric CLI flags cannot be ambiguously parsed.
const STRICT_NON_NEGATIVE_INT_REGEX = /^(0|[1-9]\d*)$/;
const ZERO_SHA = '0000000000000000000000000000000000000000';
const GIT_MAX_BUFFER_BYTES = 64 * 1024 * 1024;

// Security boundary: strip ambient credentials and git-override environment variables
// before invoking git so untrusted repository content can never leverage caller tokens
// or redirect git config/worktree resolution away from the requested --repo-root.
const STRIPPED_ENV_KEYS = Object.freeze([
  'GH_TOKEN',
  'GITHUB_TOKEN',
  'AZURE_DEVOPS_EXT_PAT',
  'GIT_ASKPASS',
  'SSH_ASKPASS',
  'GIT_CONFIG_PARAMETERS',
  'GIT_CONFIG_COUNT',
  'GIT_CONFIG_GLOBAL',
  'GIT_CONFIG_SYSTEM',
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_EXTERNAL_DIFF',
  'GIT_DIFF_OPTS',
  'GIT_TEXTCONV',
]);

// Security boundary: explicitly disable credential helpers and custom HTTP headers on
// every git invocation, enforce protocol v2, and disable background auto-gc writes.
const BASE_GIT_CONFIG_ARGS = Object.freeze([
  '-c',
  'credential.helper=',
  '-c',
  'http.extraHeader=',
  '-c',
  'protocol.version=2',
  '-c',
  'gc.auto=0',
]);

const VALUE_FLAGS = new Set([
  '--base-sha',
  '--head-sha',
  '--repo-root',
  '--max-patch-bytes',
  '--max-file-patch-bytes',
  '--max-source-windows',
]);

const BOOLEAN_FLAGS = new Set(['--allow-non-ancestor']);

function compareAscii(left, right) {
  if (left < right) {
    return -1;
  }
  if (left > right) {
    return 1;
  }
  return 0;
}

/**
 * Strip ASCII control characters while preserving newline (\n) and tab (\t).
 * Uses char-code filtering instead of control-character regexes so untrusted commit
 * text and diff payloads cannot smuggle terminal escapes or NUL bytes into JSON.
 */
export function sanitizeControlChars(input) {
  const normalized = String(input).replace(/\r\n/g, '\n');
  let output = '';
  for (let index = 0; index < normalized.length; index++) {
    const code = normalized.charCodeAt(index);
    if (code === 0x09 || code === 0x0a || (code >= 0x20 && code !== 0x7f)) {
      output += normalized[index];
    }
  }
  return output;
}

/**
 * Recursively sort object keys in deterministic ASCII order while preserving array order.
 */
export function canonicalizeValue(value) {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item));
  }
  if (value !== null && typeof value === 'object') {
    const sorted = {};
    const keys = Object.keys(value).sort(compareAscii);
    for (const key of keys) {
      if (value[key] !== undefined) {
        sorted[key] = canonicalizeValue(value[key]);
      }
    }
    return sorted;
  }
  return value;
}

export function canonicalJsonStringify(value, space = 0) {
  return JSON.stringify(canonicalizeValue(value), null, space);
}

/**
 * Compute the deterministic SHA-256 digest of the canonical payload (excluding bundleDigest).
 */
export function computeBundleDigest(payload) {
  const withoutDigest = {};
  for (const key of Object.keys(payload)) {
    if (key !== 'bundleDigest') {
      withoutDigest[key] = payload[key];
    }
  }
  const canonicalText = canonicalJsonStringify(withoutDigest, 0);
  return createHash('sha256').update(canonicalText, 'utf8').digest('hex');
}

export function buildSanitizedGitEnv(baseEnv = process.env) {
  const sanitized = { ...baseEnv };
  for (const key of STRIPPED_ENV_KEYS) {
    delete sanitized[key];
  }
  // Never prompt interactively for credentials even if git config is unusual.
  sanitized.GIT_TERMINAL_PROMPT = '0';
  return sanitized;
}

function validateSha(label, value) {
  if (typeof value !== 'string' || !SHA40_REGEX.test(value)) {
    throw new Error(`Invalid ${label}: expected a 40-character lowercase hexadecimal SHA.`);
  }
  return value;
}

function parseNonNegativeInt(flagName, rawValue) {
  if (typeof rawValue !== 'string' || !STRICT_NON_NEGATIVE_INT_REGEX.test(rawValue)) {
    throw new Error(`Invalid value for ${flagName}: expected a canonical non-negative integer without leading zeros.`);
  }
  const parsed = Number.parseInt(rawValue, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error(`Invalid value for ${flagName}: integer out of safe range.`);
  }
  return parsed;
}

function assertSafeArgString(arg) {
  if (typeof arg !== 'string' || arg.includes('\0')) {
    throw new Error('Unsafe CLI argument containing NUL byte rejected.');
  }
}

/**
 * Strictly parse and validate CLI arguments.
 * Rejects unknown flags, duplicate flags, positional arguments, NUL bytes,
 * non-40-hex SHAs, and invalid integer limits (fail closed).
 */
export function parseCliArgs(argv, cwd = process.cwd()) {
  if (!Array.isArray(argv)) {
    throw new Error('CLI arguments must be an array.');
  }

  const seenFlags = new Set();
  const options = {
    allowNonAncestor: false,
    baseSha: null,
    headSha: null,
    maxFilePatchBytes: DEFAULTS.maxFilePatchBytes,
    maxSourceWindows: DEFAULTS.maxSourceWindows,
    maxTotalPatchBytes: DEFAULTS.maxTotalPatchBytes,
    repoRoot: cwd,
  };

  for (let index = 0; index < argv.length; index++) {
    const rawArg = argv[index];
    assertSafeArgString(rawArg);

    if (!rawArg.startsWith('--') || rawArg === '--') {
      throw new Error(`Unexpected argument: ${rawArg}`);
    }

    let flagName = rawArg;
    let inlineValue = null;
    const equalsIndex = rawArg.indexOf('=');
    if (equalsIndex !== -1) {
      flagName = rawArg.slice(0, equalsIndex);
      inlineValue = rawArg.slice(equalsIndex + 1);
    }

    if (seenFlags.has(flagName)) {
      throw new Error(`Duplicate flag: ${flagName}`);
    }

    if (BOOLEAN_FLAGS.has(flagName)) {
      if (inlineValue !== null) {
        throw new Error(`Boolean flag ${flagName} does not accept a value.`);
      }
      seenFlags.add(flagName);
      if (flagName === '--allow-non-ancestor') {
        options.allowNonAncestor = true;
      }
      continue;
    }

    if (!VALUE_FLAGS.has(flagName)) {
      throw new Error(`Unknown flag: ${flagName}`);
    }

    seenFlags.add(flagName);
    let value = inlineValue;
    if (value === null) {
      if (index + 1 >= argv.length) {
        throw new Error(`Missing value for ${flagName}.`);
      }
      const nextArg = argv[index + 1];
      assertSafeArgString(nextArg);
      // Guard against missing option values accidentally consuming the next flag.
      if (nextArg.startsWith('--')) {
        throw new Error(`Missing value for ${flagName}.`);
      }
      value = nextArg;
      index += 1;
    } else if (value.length === 0) {
      throw new Error(`Missing value for ${flagName}.`);
    }

    switch (flagName) {
      case '--base-sha': {
        options.baseSha = validateSha('--base-sha', value);
        break;
      }
      case '--head-sha': {
        options.headSha = validateSha('--head-sha', value);
        break;
      }
      case '--repo-root': {
        if (sanitizeControlChars(value) !== value || value.trim().length === 0) {
          throw new Error('Invalid value for --repo-root.');
        }
        options.repoRoot = path.resolve(cwd, value);
        break;
      }
      case '--max-patch-bytes': {
        options.maxTotalPatchBytes = parseNonNegativeInt('--max-patch-bytes', value);
        break;
      }
      case '--max-file-patch-bytes': {
        options.maxFilePatchBytes = parseNonNegativeInt('--max-file-patch-bytes', value);
        break;
      }
      case '--max-source-windows': {
        options.maxSourceWindows = parseNonNegativeInt('--max-source-windows', value);
        break;
      }
      default: {
        throw new Error(`Unknown flag: ${flagName}`);
      }
    }
  }

  if (!options.baseSha) {
    throw new Error('Missing required flag: --base-sha <40-hex-sha>.');
  }
  if (!options.headSha) {
    throw new Error('Missing required flag: --head-sha <40-hex-sha>.');
  }

  return options;
}

/**
 * Execute a read-only git command using spawnSync with argv array only (never shell).
 */
function runGit(repoRoot, gitArgs, { allowExitCodes = [0], env = process.env } = {}) {
  const fullArgs = [...BASE_GIT_CONFIG_ARGS, ...gitArgs];
  const result = spawnSync('git', fullArgs, {
    cwd: repoRoot,
    env: buildSanitizedGitEnv(env),
    encoding: 'buffer',
    maxBuffer: GIT_MAX_BUFFER_BYTES,
    shell: false,
  });

  if (result.error) {
    throw new Error(`Failed to execute git: ${result.error.message}`);
  }

  const exitCode = result.status ?? 1;
  if (!allowExitCodes.includes(exitCode)) {
    const stderrText = sanitizeControlChars((result.stderr ?? Buffer.alloc(0)).toString('utf8')).trim();
    throw new Error(`git ${gitArgs[0] ?? ''} failed with exit code ${exitCode}${stderrText ? `: ${stderrText}` : ''}`);
  }

  return {
    status: exitCode,
    stdout: result.stdout ?? Buffer.alloc(0),
    stderr: result.stderr ?? Buffer.alloc(0),
  };
}

function verifyLocalCommit(repoRoot, label, sha, env) {
  const { stdout } = runGit(repoRoot, ['rev-parse', '--verify', `${sha}^{commit}`], { env });
  const resolved = stdout.toString('utf8').trim();
  // Require exact identity match so annotated tags (which peel via ^{commit} to another OID)
  // are rejected rather than silently rewritten.
  if (resolved !== sha) {
    throw new Error(`${label} (${sha}) did not resolve to an identical local commit object (got ${resolved}).`);
  }
}

/**
 * Parse `git diff --raw -z --no-abbrev -M -C` output into structured inventory entries.
 */
export function parseRawDiffZ(buffer) {
  const text = Buffer.isBuffer(buffer) ? buffer.toString('utf8') : String(buffer);
  if (text.length === 0) {
    return [];
  }

  const tokens = text.split('\0');
  // Drop the trailing empty token after the final NUL delimiter.
  if (tokens.length > 0 && tokens[tokens.length - 1] === '') {
    tokens.pop();
  }

  const entries = [];
  let index = 0;
  while (index < tokens.length) {
    const header = tokens[index];
    if (!header.startsWith(':')) {
      throw new Error(`Unexpected --raw -z token at index ${index}: ${sanitizeControlChars(header)}`);
    }

    const parts = header.slice(1).split(' ');
    if (parts.length !== 5) {
      throw new Error(`Malformed --raw -z header: ${sanitizeControlChars(header)}`);
    }

    const [oldMode, newMode, oldOid, newOid, rawStatus] = parts;
    const status = rawStatus[0];

    if (status === 'R' || status === 'C') {
      if (index + 2 >= tokens.length) {
        throw new Error(`Truncated rename/copy entry in --raw -z output at index ${index}.`);
      }
      const previousPath = tokens[index + 1];
      const newPath = tokens[index + 2];
      entries.push({
        newMode,
        newOid,
        oldMode,
        oldOid,
        path: newPath,
        previousPath,
        rawStatus,
        status,
      });
      index += 3;
    } else {
      if (index + 1 >= tokens.length) {
        throw new Error(`Truncated path entry in --raw -z output at index ${index}.`);
      }
      const filePath = tokens[index + 1];
      entries.push({
        newMode,
        newOid,
        oldMode,
        oldOid,
        path: filePath,
        previousPath: null,
        rawStatus,
        status,
      });
      index += 2;
    }
  }

  return entries;
}

/**
 * Parse `git diff --numstat -z -M -C` output into a lookup map keyed by (previousPath, path).
 * Binary files are explicitly identified by git's `-\t-\t` markers.
 */
export function parseNumstatZ(buffer) {
  const text = Buffer.isBuffer(buffer) ? buffer.toString('utf8') : String(buffer);
  if (text.length === 0) {
    return new Map();
  }

  const tokens = text.split('\0');
  if (tokens.length > 0 && tokens[tokens.length - 1] === '') {
    tokens.pop();
  }

  const stats = new Map();
  let index = 0;
  while (index < tokens.length) {
    const token = tokens[index];
    const firstTab = token.indexOf('\t');
    const secondTab = firstTab === -1 ? -1 : token.indexOf('\t', firstTab + 1);
    if (firstTab === -1 || secondTab === -1) {
      throw new Error(`Malformed --numstat -z token at index ${index}: ${sanitizeControlChars(token)}`);
    }

    const addedRaw = token.slice(0, firstTab);
    const deletedRaw = token.slice(firstTab + 1, secondTab);
    const pathSegment = token.slice(secondTab + 1);

    const binary = addedRaw === '-' && deletedRaw === '-';
    if (!binary && (!STRICT_NON_NEGATIVE_INT_REGEX.test(addedRaw) || !STRICT_NON_NEGATIVE_INT_REGEX.test(deletedRaw))) {
      throw new Error(`Malformed --numstat -z counts at index ${index}: ${sanitizeControlChars(token)}`);
    }
    const additions = binary ? null : Number.parseInt(addedRaw, 10);
    const deletions = binary ? null : Number.parseInt(deletedRaw, 10);

    // In `--numstat -z`, renames and copies emit an empty path after the second tab,
    // followed by two NUL-terminated paths: previousPath and path.
    let key;
    if (pathSegment === '') {
      if (index + 2 >= tokens.length) {
        throw new Error(`Truncated rename/copy entry in --numstat -z output at index ${index}.`);
      }
      const previousPath = tokens[index + 1];
      const newPath = tokens[index + 2];
      key = `${previousPath}\0${newPath}`;
      index += 3;
    } else {
      key = `\0${pathSegment}`;
      index += 1;
    }

    if (stats.has(key)) {
      throw new Error(`Duplicate --numstat -z entry detected for key: ${sanitizeControlChars(key.replaceAll('\0', ' -> '))}`);
    }
    stats.set(key, { additions, binary, deletions });
  }

  return stats;
}

/**
 * Merge `--raw -z` and `--numstat -z` inventories strictly (fail closed).
 * Never silently defaults a missing numstat entry to non-binary 0/0, which could leak
 * binary content or mask git diff parser drift.
 */
export function mergeRawAndNumstat(rawEntries, numstatMap) {
  if (rawEntries.length !== numstatMap.size) {
    throw new Error(`Diff inventory mismatch: --raw returned ${rawEntries.length} entries while --numstat returned ${numstatMap.size}.`);
  }

  const matchedKeys = new Set();
  const files = rawEntries.map((entry) => {
    const statKey = entry.status === 'R' || entry.status === 'C' ? `${entry.previousPath}\0${entry.path}` : `\0${entry.path}`;
    if (!numstatMap.has(statKey)) {
      throw new Error(
        `Diff inventory mismatch: --raw entry "${sanitizeControlChars(entry.path)}" (${entry.rawStatus}) has no matching --numstat entry.`
      );
    }
    if (matchedKeys.has(statKey)) {
      throw new Error(`Diff inventory mismatch: duplicate --raw entry for "${sanitizeControlChars(entry.path)}".`);
    }
    matchedKeys.add(statKey);

    const stat = numstatMap.get(statKey);
    return {
      additions: stat.additions,
      binary: stat.binary,
      deletions: stat.deletions,
      newMode: entry.newMode,
      newOid: entry.newOid,
      oldMode: entry.oldMode,
      oldOid: entry.oldOid,
      path: entry.path,
      previousPath: entry.previousPath,
      rawStatus: entry.rawStatus,
      status: entry.status,
    };
  });

  if (matchedKeys.size !== numstatMap.size) {
    throw new Error(`Diff inventory mismatch: matched ${matchedKeys.size} of ${numstatMap.size} --numstat entries.`);
  }

  return files.sort((left, right) => {
    return (
      compareAscii(left.path, right.path) ||
      compareAscii(left.previousPath ?? '', right.previousPath ?? '') ||
      compareAscii(left.status, right.status)
    );
  });
}

/**
 * Parse unified diff hunk headers (`@@ -oldStart[,oldCount] +newStart[,newCount] @@`).
 */
export function parseHunkHeaders(patchText) {
  const hunks = [];
  const lines = patchText.split('\n');
  const hunkRegex = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

  for (const line of lines) {
    const match = hunkRegex.exec(line);
    if (match) {
      const oldStart = Number.parseInt(match[1], 10);
      const oldCount = match[2] === undefined ? 1 : Number.parseInt(match[2], 10);
      const newStart = Number.parseInt(match[3], 10);
      const newCount = match[4] === undefined ? 1 : Number.parseInt(match[4], 10);
      hunks.push({
        header: line,
        newCount,
        newStart,
        oldCount,
        oldStart,
      });
    }
  }

  return hunks;
}

/**
 * Truncate UTF-8 text to at most `maxBytes` without splitting multi-byte code points.
 * Prefers a clean newline boundary when one fits within the budget.
 */
export function truncateUtf8ToByteLimit(text, maxBytes) {
  if (maxBytes <= 0 || text.length === 0) {
    return '';
  }
  const fullBuffer = Buffer.from(text, 'utf8');
  if (fullBuffer.length <= maxBytes) {
    return text;
  }

  // Walk backward from maxBytes so we never slice in the middle of a UTF-8 continuation byte (10xxxxxx).
  let cutIndex = maxBytes;
  while (cutIndex > 0 && (fullBuffer[cutIndex] & 0xc0) === 0x80) {
    cutIndex -= 1;
  }

  const candidate = fullBuffer.subarray(0, cutIndex).toString('utf8');
  const lastNewline = candidate.lastIndexOf('\n');
  if (lastNewline >= 0) {
    return candidate.slice(0, lastNewline + 1);
  }
  return candidate;
}

function escapeGitQuotedPath(filePath) {
  return filePath.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\t/g, '\\t').replace(/\n/g, '\\n');
}

function sectionMatchesPaths(section, expectedOldPath, expectedNewPath) {
  const firstNewline = section.indexOf('\n');
  const firstLine = firstNewline === -1 ? section : section.slice(0, firstNewline);
  const unquotedHeader = `diff --git a/${expectedOldPath} b/${expectedNewPath}`;
  const quotedHeader = `diff --git "a/${escapeGitQuotedPath(expectedOldPath)}" "b/${escapeGitQuotedPath(expectedNewPath)}"`;

  if (firstLine === unquotedHeader || firstLine === quotedHeader) {
    return true;
  }

  if (expectedOldPath !== expectedNewPath) {
    const quotedOld = `"${escapeGitQuotedPath(expectedOldPath)}"`;
    const quotedNew = `"${escapeGitQuotedPath(expectedNewPath)}"`;
    return (
      section.includes(`\nrename from ${expectedOldPath}\nrename to ${expectedNewPath}\n`) ||
      section.includes(`\nrename from ${quotedOld}\nrename to ${quotedNew}\n`) ||
      section.includes(`\ncopy from ${expectedOldPath}\ncopy to ${expectedNewPath}\n`) ||
      section.includes(`\ncopy from ${quotedOld}\ncopy to ${quotedNew}\n`)
    );
  }

  return false;
}

/**
 * Isolate the exact `diff --git` section matching (expectedOldPath, expectedNewPath).
 * Fails closed when no section matches or multiple sections match — never falls back to sections[0].
 */
export function extractMatchingDiffSection(fullDiff, expectedOldPath, expectedNewPath) {
  if (typeof fullDiff !== 'string' || fullDiff.trim().length === 0) {
    throw new Error(`Per-file patch isolation failed for "${sanitizeControlChars(expectedNewPath)}": empty diff output.`);
  }

  const sections = [];
  const lines = fullDiff.split('\n');
  let current = [];

  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      if (current.length > 0) {
        sections.push(current.join('\n'));
      }
      current = [line];
    } else if (current.length > 0) {
      current.push(line);
    }
  }
  if (current.length > 0) {
    sections.push(current.join('\n'));
  }

  const matching = sections.filter((section) => sectionMatchesPaths(section, expectedOldPath, expectedNewPath));
  if (matching.length !== 1) {
    throw new Error(
      `Per-file patch isolation failed for "${sanitizeControlChars(expectedNewPath)}": ` +
        `expected 1 matching diff section for (${sanitizeControlChars(expectedOldPath)} -> ${sanitizeControlChars(expectedNewPath)}), ` +
        `found ${matching.length} of ${sections.length}.`
    );
  }

  return matching[0];
}

/**
 * Read a pinned git blob directly by its 40-hex OID via `git cat-file blob <oid>`.
 * Addressing by object ID avoids ambiguous path parsing (colons, spaces, quotes) and
 * cryptographically pins source windows to the exact blob OID from `git diff --raw`.
 */
function loadPinnedBlobLines(repoRoot, oid, mode, cache, env) {
  // Gitlinks (mode 160000) and zero OIDs do not resolve to blob text.
  if (!oid || oid === ZERO_SHA || mode === '160000' || !SHA40_REGEX.test(oid)) {
    return null;
  }
  if (cache.has(oid)) {
    return cache.get(oid);
  }

  const { stdout } = runGit(repoRoot, ['cat-file', 'blob', oid], { env });
  const text = sanitizeControlChars(stdout.toString('utf8'));
  const lines = text.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  cache.set(oid, lines);
  return lines;
}

function buildLineWindow(fileLines, anchorStart, hunkCount) {
  if (!fileLines || fileLines.length === 0) {
    return null;
  }
  const line = Math.min(Math.max(1, anchorStart || 1), fileLines.length);
  const startLine = Math.max(1, line - DEFAULTS.contextLines);
  const spanEnd = Math.min(fileLines.length, line + Math.max(1, hunkCount) - 1 + DEFAULTS.contextLines);
  const endLine = Math.min(spanEnd, startLine + DEFAULTS.maxWindowLines - 1);

  const lines = [];
  for (let lineNumber = startLine; lineNumber <= endLine; lineNumber++) {
    lines.push({
      lineNumber,
      text: fileLines[lineNumber - 1],
    });
  }

  return {
    endLine,
    line,
    lines,
    startLine,
  };
}

function validateNonNegativeIntOption(name, value) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`Invalid ${name}: expected a non-negative safe integer.`);
  }
  return value;
}

/**
 * Select source windows in round-robin order across files, stopping BEFORE invoking
 * `buildWindowForHunk` (which loads and caches git blobs) once `maxSourceWindows` is filled.
 */
export function selectSourceWindowsRoundRobin(fileHunkQueues, maxSourceWindows, buildWindowForHunk) {
  const selectedEntries = [];
  let sourceWindowsTruncated = false;
  let round = 0;
  let hasMore = true;
  while (hasMore) {
    hasMore = false;
    for (const queue of fileHunkQueues) {
      if (round < queue.hunks.length) {
        if (selectedEntries.length >= maxSourceWindows) {
          // Stop before loading any further git blobs once the window cap is reached.
          sourceWindowsTruncated = true;
          hasMore = false;
          break;
        }
        hasMore = true;
        const windowEntry = buildWindowForHunk(queue.file, queue.hunks[round]);
        if (!windowEntry) {
          continue;
        }
        selectedEntries.push({ file: queue.file, hunkIndex: round, window: windowEntry });
      }
    }
    round += 1;
  }
  return { selectedEntries, sourceWindowsTruncated };
}

/**
 * Collect the complete read-only PR explainer evidence bundle for a local revision pair.
 */
export function collectPrEvidence(rawOptions, env = process.env) {
  const baseSha = validateSha('baseSha', rawOptions.baseSha);
  const headSha = validateSha('headSha', rawOptions.headSha);
  const repoRoot = path.resolve(rawOptions.repoRoot ?? process.cwd());
  const maxTotalPatchBytes = validateNonNegativeIntOption(
    'maxTotalPatchBytes',
    rawOptions.maxTotalPatchBytes ?? rawOptions.maxPatchBytes ?? DEFAULTS.maxTotalPatchBytes
  );
  const maxFilePatchBytes = validateNonNegativeIntOption('maxFilePatchBytes', rawOptions.maxFilePatchBytes ?? DEFAULTS.maxFilePatchBytes);
  const maxSourceWindows = validateNonNegativeIntOption('maxSourceWindows', rawOptions.maxSourceWindows ?? DEFAULTS.maxSourceWindows);
  const allowNonAncestor = Boolean(rawOptions.allowNonAncestor);

  if (!fs.existsSync(repoRoot) || !fs.statSync(repoRoot).isDirectory()) {
    throw new Error(`Repository root does not exist or is not a directory: ${repoRoot}`);
  }

  // 1. Confirm both commits exist locally as commit objects.
  verifyLocalCommit(repoRoot, 'baseSha', baseSha, env);
  verifyLocalCommit(repoRoot, 'headSha', headSha, env);

  // 2. Inspect parent lineage and enforce merge-base ancestry (fail closed by default).
  const parentsResult = runGit(repoRoot, ['rev-list', '--parents', '-n', '1', headSha], { env });
  const parentTokens = parentsResult.stdout.toString('utf8').trim().split(/\s+/).filter(Boolean);
  if (parentTokens.length === 0 || parentTokens[0] !== headSha) {
    throw new Error(`Unexpected rev-list --parents output for ${headSha}.`);
  }
  const parentShas = parentTokens.slice(1);
  const isSoleParent = parentShas.length === 1 && parentShas[0] === baseSha;

  // `git merge-base --all` exits with status 1 when two commits share no common ancestor.
  const mergeBaseResult = runGit(repoRoot, ['merge-base', '--all', baseSha, headSha], {
    allowExitCodes: [0, 1],
    env,
  });
  const mergeBaseShas = mergeBaseResult.stdout
    .toString('utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .sort(compareAscii);

  const isBaseAncestor = mergeBaseShas.length === 1 && mergeBaseShas[0] === baseSha;
  if (!isBaseAncestor && !allowNonAncestor) {
    throw new Error(
      `Refusing non-ancestor revision pair: expected single merge-base ${baseSha}, ` +
        `found [${mergeBaseShas.join(', ') || 'none'}]. Pass --allow-non-ancestor to override.`
    );
  }

  // 3. Capture pinned tree OIDs and sanitized head commit metadata.
  const baseTreeSha = runGit(repoRoot, ['rev-parse', '--verify', `${baseSha}^{tree}`], { env })
    .stdout.toString('utf8')
    .trim();
  const headTreeSha = runGit(repoRoot, ['rev-parse', '--verify', `${headSha}^{tree}`], { env })
    .stdout.toString('utf8')
    .trim();

  const commitMetaRaw = runGit(repoRoot, ['show', '--no-patch', '--format=%s%x00%b%x00%aI', headSha], { env }).stdout.toString('utf8');
  const firstNul = commitMetaRaw.indexOf('\0');
  const secondNul = firstNul === -1 ? -1 : commitMetaRaw.indexOf('\0', firstNul + 1);
  if (firstNul === -1 || secondNul === -1) {
    throw new Error(`Malformed commit metadata returned for ${headSha}.`);
  }
  const commitSubject = sanitizeControlChars(commitMetaRaw.slice(0, firstNul)).replace(/\n+$/, '');
  const commitBody = sanitizeControlChars(commitMetaRaw.slice(firstNul + 1, secondNul)).replace(/\n+$/, '');
  const commitAuthorDate = sanitizeControlChars(commitMetaRaw.slice(secondNul + 1)).trim();

  // 4. Collect rename-aware NUL-delimited file inventory and numstat; fail closed on mismatch.
  const rawDiff = runGit(repoRoot, ['diff', '--raw', '-z', '--no-abbrev', '-M', '-C', '--no-ext-diff', '--no-textconv', baseSha, headSha], {
    env,
  }).stdout;
  const numstatDiff = runGit(repoRoot, ['diff', '--numstat', '-z', '-M', '-C', '--no-ext-diff', '--no-textconv', baseSha, headSha], {
    env,
  }).stdout;

  const rawEntries = parseRawDiffZ(rawDiff);
  const numstatMap = parseNumstatZ(numstatDiff);
  const files = mergeRawAndNumstat(rawEntries, numstatMap);

  // 5. Collect bounded unified patch excerpts, explicit omissions, and hunk candidates.
  const patches = [];
  const omissions = [];
  const fileHunkQueues = [];
  let totalPatchBytes = 0;

  for (const file of files) {
    if (file.binary) {
      // Binary payloads are never fetched into unified patches or source windows.
      omissions.push({
        includedBytes: 0,
        originalBytes: null,
        path: file.path,
        reason: 'binary',
      });
      continue;
    }

    const isRenameOrCopy = (file.status === 'R' || file.status === 'C') && file.previousPath !== null && file.previousPath !== file.path;
    const expectedOldPath = isRenameOrCopy ? file.previousPath : file.path;
    const expectedNewPath = file.path;
    const pathspecs = isRenameOrCopy ? [file.previousPath, file.path] : [file.path];

    // Security boundary: `--literal-pathspecs` disables git pathspec magic (e.g. `:(glob)`)
    // so untrusted filenames after `--` are always interpreted literally.
    const diffResult = runGit(
      repoRoot,
      [
        '-c',
        'core.quotePath=false',
        '--literal-pathspecs',
        'diff',
        `-U${DEFAULTS.contextLines}`,
        '-M',
        '-C',
        '--no-ext-diff',
        '--no-textconv',
        baseSha,
        headSha,
        '--',
        ...pathspecs,
      ],
      { env }
    );

    const rawPatchText = sanitizeControlChars(diffResult.stdout.toString('utf8'));
    const patchText = extractMatchingDiffSection(rawPatchText, expectedOldPath, expectedNewPath);
    const hunks = parseHunkHeaders(patchText);
    const originalBytes = Buffer.byteLength(patchText, 'utf8');
    const remainingTotalBytes = Math.max(0, maxTotalPatchBytes - totalPatchBytes);

    if (originalBytes <= maxFilePatchBytes && originalBytes <= remainingTotalBytes) {
      patches.push({
        includedBytes: originalBytes,
        originalBytes,
        patch: patchText,
        path: file.path,
        previousPath: file.previousPath,
        status: file.status,
        truncated: false,
      });
      totalPatchBytes += originalBytes;
    } else if (remainingTotalBytes === 0) {
      omissions.push({
        includedBytes: 0,
        originalBytes,
        path: file.path,
        reason: 'total_cap',
      });
    } else {
      const effectiveLimit = Math.min(maxFilePatchBytes, remainingTotalBytes);
      const hitTotalCap = remainingTotalBytes < maxFilePatchBytes && originalBytes > remainingTotalBytes;
      const reason = hitTotalCap ? 'total_cap' : 'per_file_cap';
      const excerpt = truncateUtf8ToByteLimit(patchText, effectiveLimit);
      const includedBytes = Buffer.byteLength(excerpt, 'utf8');

      if (includedBytes > 0) {
        patches.push({
          includedBytes,
          originalBytes,
          patch: excerpt,
          path: file.path,
          previousPath: file.previousPath,
          status: file.status,
          truncated: true,
        });
        totalPatchBytes += includedBytes;
      }

      omissions.push({
        includedBytes,
        originalBytes,
        path: file.path,
        reason,
      });
    }

    // Queue hunks per file so round-robin selection ensures every changed file gets
    // at least one pinned source window before a large test file exhausts the cap.
    const effectiveHunks =
      hunks.length > 0 ? hunks : isRenameOrCopy ? [{ header: '@@ -1,1 +1,1 @@', newCount: 1, newStart: 1, oldCount: 1, oldStart: 1 }] : [];

    if (effectiveHunks.length > 0) {
      fileHunkQueues.push({ file, hunks: effectiveHunks });
    }
  }

  // 6. Select up to maxSourceWindows round-robin across changed files, reading pinned
  // blobs via `git cat-file blob <oid>` only (never the working tree), then sort deterministically.
  const blobLineCache = new Map();
  const buildSourceWindowForHunk = (file, hunk) => {
    if (file.status === 'D') {
      const baseLines = loadPinnedBlobLines(repoRoot, file.oldOid, file.oldMode, blobLineCache, env);
      const baseWindow = buildLineWindow(baseLines, hunk.oldStart, hunk.oldCount);
      if (!baseWindow) {
        return null;
      }
      return {
        baseLine: baseWindow.line,
        commitSha: baseSha,
        endLine: baseWindow.endLine,
        headLine: null,
        lines: baseWindow.lines,
        path: file.path,
        startLine: baseWindow.startLine,
      };
    }

    const headLines = loadPinnedBlobLines(repoRoot, file.newOid, file.newMode, blobLineCache, env);
    const headWindow = buildLineWindow(headLines, hunk.newStart, hunk.newCount);
    if (headWindow) {
      return {
        baseLine: file.status === 'A' || hunk.oldStart <= 0 ? null : hunk.oldStart,
        commitSha: headSha,
        endLine: headWindow.endLine,
        headLine: headWindow.line,
        lines: headWindow.lines,
        path: file.path,
        startLine: headWindow.startLine,
      };
    }

    // If a modified file was emptied in headSha, fall back to its pinned base blob so
    // startLine..endLine stays clamped to valid 1..N lines.
    if (file.status !== 'A') {
      const baseLines = loadPinnedBlobLines(repoRoot, file.oldOid, file.oldMode, blobLineCache, env);
      const baseWindow = buildLineWindow(baseLines, hunk.oldStart, hunk.oldCount);
      if (baseWindow) {
        return {
          baseLine: baseWindow.line,
          commitSha: baseSha,
          endLine: baseWindow.endLine,
          headLine: null,
          lines: baseWindow.lines,
          path: file.path,
          startLine: baseWindow.startLine,
        };
      }
    }

    return null;
  };

  const { selectedEntries, sourceWindowsTruncated } = selectSourceWindowsRoundRobin(
    fileHunkQueues,
    maxSourceWindows,
    buildSourceWindowForHunk
  );

  selectedEntries.sort((left, right) => {
    return (
      compareAscii(left.file.path, right.file.path) ||
      compareAscii(left.file.previousPath ?? '', right.file.previousPath ?? '') ||
      left.hunkIndex - right.hunkIndex
    );
  });

  const sourceWindows = selectedEntries.map((entry) => entry.window);

  const additions = files.reduce((sum, file) => sum + (file.additions ?? 0), 0);
  const deletions = files.reduce((sum, file) => sum + (file.deletions ?? 0), 0);
  const binaryFiles = files.filter((file) => file.binary).length;

  // Assemble the deterministic canonical v1 payload without volatile host paths or wall-clock timestamps.
  const payloadWithoutDigest = {
    commit: {
      authorDate: commitAuthorDate,
      body: commitBody,
      sha: headSha,
      subject: commitSubject,
    },
    files,
    kind: EVIDENCE_KIND,
    limits: {
      contextLines: DEFAULTS.contextLines,
      maxFilePatchBytes,
      maxSourceWindows,
      maxTotalPatchBytes,
    },
    omissions,
    patches,
    revisions: {
      allowNonAncestor,
      baseSha,
      baseTreeSha,
      headSha,
      headTreeSha,
      isBaseAncestor,
      isSoleParent,
      mergeBaseShas,
      parentShas,
    },
    schemaVersion: SCHEMA_VERSION,
    sourceWindows,
    summary: {
      additions,
      binaryFiles,
      deletions,
      filesChanged: files.length,
      omissionsCount: omissions.length,
      patchesIncluded: patches.length,
      sourceWindowsIncluded: sourceWindows.length,
      sourceWindowsTruncated,
      totalPatchBytes,
    },
  };

  const bundleDigest = computeBundleDigest(payloadWithoutDigest);
  return canonicalizeValue({
    ...payloadWithoutDigest,
    bundleDigest,
  });
}

export function main(argv = process.argv.slice(2)) {
  const options = parseCliArgs(argv, process.cwd());
  const bundle = collectPrEvidence(options, process.env);
  process.stdout.write(`${canonicalJsonStringify(bundle, 2)}\n`);
}

function isExecutedDirectly() {
  if (!process.argv[1]) {
    return false;
  }
  try {
    return fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(process.argv[1]);
  } catch {
    return false;
  }
}

if (isExecutedDirectly()) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`pr-explainer evidence error: ${message}\n`);
    process.exit(1);
  }
}
