import { describe, expect, test } from 'vitest';
import type { MapFunctoid, MapPage } from '../src/model/mapModel';
import { getPageErrors } from '../webview/src/components/functoidIssues';

describe('page functoid errors', () => {
  const errorIds = (...functoids: Partial<MapFunctoid>[]): string[] => {
    const page = { id: 'page', name: 'Page', links: [], functoids } as unknown as MapPage;
    return getPageErrors([page], [{ id: 107 }, { id: 260 }])[0].errors.map((error) => error.functoidId);
  };

  test('does not report unconnected scripts that hold shared BizTalk declarations', () => {
    expect(
      errorIds(
        { id: 'key', functoidId: 260, scriptType: 'inlineXsltCallTemplate', scriptContent: '<xsl:key name="k" match="a" use="b"/>' },
        { id: 'helper', functoidId: 260, scriptType: 'inlineCSharp', scriptContent: 'public string F() { return ""; }' }
      )
    ).toEqual([]);
  });

  test('reports empty unconnected scripts and other unconnected functoids', () => {
    expect(errorIds({ id: 'empty', functoidId: 260, scriptContent: ' ' }, { id: 'concat', functoidId: 107 })).toEqual(['empty', 'concat']);
  });
});
