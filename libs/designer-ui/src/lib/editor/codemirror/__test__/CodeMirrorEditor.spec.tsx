/**
 * @vitest-environment jsdom
 */
import { EditorLanguage } from '@microsoft/logic-apps-shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockJavascript = vi.fn();

vi.mock('@codemirror/lang-javascript', () => ({
  javascript: () => mockJavascript(),
}));

import { loadLanguageExtension } from '../CodeMirrorEditor';

describe('ui/editor/codemirror/loadLanguageExtension', () => {
  beforeEach(() => {
    mockJavascript.mockReset();
  });

  it('evicts failed language loads from cache, falls back to empty extension, and retries on next call', async () => {
    const fakeExtension = { extension: 'js-ext' };
    mockJavascript.mockImplementationOnce(() => {
      throw new Error('chunk download failed');
    });
    mockJavascript.mockImplementationOnce(() => fakeExtension);

    const firstResult = await loadLanguageExtension(EditorLanguage.javascript);
    expect(firstResult).toEqual([]);
    expect(mockJavascript).toHaveBeenCalledTimes(1);

    // Retry must invoke the loader again instead of returning a cached failure
    const secondResult = await loadLanguageExtension(EditorLanguage.javascript);
    expect(secondResult).toBe(fakeExtension);
    expect(mockJavascript).toHaveBeenCalledTimes(2);

    // Subsequent calls reuse the cached successful extension
    const thirdResult = await loadLanguageExtension(EditorLanguage.javascript);
    expect(thirdResult).toBe(fakeExtension);
    expect(mockJavascript).toHaveBeenCalledTimes(2);
  });

  it('returns an empty extension for undefined or unsupported languages', async () => {
    expect(await loadLanguageExtension(undefined)).toEqual([]);
    expect(await loadLanguageExtension('unknown-lang')).toEqual([]);
  });
});
