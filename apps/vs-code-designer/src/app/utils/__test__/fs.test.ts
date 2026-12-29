import { describe, expect, it } from 'vitest';
import path from 'path';
import { getPathKey, isSubpath } from '../fs';

describe('filesystem path utilities', () => {
  it('creates a resolved platform path key', () => {
    const resolvedPath = path.resolve('project', '..', 'project');
    const expectedPath = process.platform === 'win32' ? resolvedPath.toLowerCase() : resolvedPath;

    expect(getPathKey(path.join('project', '..', 'project'))).toBe(expectedPath);
  });

  it('accepts a child whose name starts with two dots', () => {
    expect(isSubpath('parent', 'child', () => '..folder')).toBe(true);
  });

  it('rejects parent traversal and absolute paths', () => {
    expect(isSubpath('parent', 'child', () => '..')).toBe(false);
    expect(isSubpath('parent', 'child', () => `..${path.sep}folder`)).toBe(false);
    expect(isSubpath('parent', 'child', () => path.resolve('other'))).toBe(false);
  });
});
