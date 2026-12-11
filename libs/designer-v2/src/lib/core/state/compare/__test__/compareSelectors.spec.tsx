import type React from 'react';
import { configureStore } from '@reduxjs/toolkit';
import { renderHook } from '@testing-library/react';
import { IntlProvider } from 'react-intl';
import { Provider } from 'react-redux';
import { describe, expect, it } from 'vitest';
import { getEdgeCompareKey } from '../../../utils/compare';
import {
  useBeforeInputParameters,
  useBeforeSettings,
  useCompareLabels,
  useCompareSummary,
  useEdgeCompareStatus,
  useIsCompareView,
  useNodeCompareStatus,
  useOrderedChangedNodeIds,
} from '../compareSelectors';
import { compareSlice, setCompareBaselineData, setCompareState } from '../compareSlice';

const createWrapper = (
  isCompareView: boolean,
  labels?: { beforeLabel?: string; afterLabel?: string },
  messages?: Record<string, string>
) => {
  const store = configureStore({ reducer: { compare: compareSlice.reducer } });
  if (isCompareView) {
    store.dispatch(
      setCompareState({
        isCompareView: true,
        labels,
        diff: {
          nodes: {
            Action_1: {
              nodeId: 'Action_1',
              status: 'modified',
              before: { type: 'Compose', inputs: 'old' },
              after: { type: 'Compose', inputs: 'new' },
            },
          },
          edges: { [getEdgeCompareKey('Trigger', 'Action_1')]: { source: 'Trigger', target: 'Action_1', status: 'added' } },
          summary: { added: 0, modified: 1, removed: 0, unchanged: 1, edgeChanges: 1 },
        },
      })
    );
    store.dispatch(
      setCompareBaselineData({
        beforeInputParameters: { Action_1: { default: { id: 'default', parameters: [] } } },
        beforeSettings: { Action_1: { timeout: { isSupported: true, value: 'PT2M' } } },
      })
    );
  }
  return ({ children }: { children: React.ReactNode }) => (
    <Provider store={store}>
      {messages ? (
        <IntlProvider locale="fr" messages={messages}>
          {children}
        </IntlProvider>
      ) : (
        children
      )}
    </Provider>
  );
};

describe('compareSelectors', () => {
  it('resolves inactive defaults and tagged scope IDs when compare view is active', () => {
    const off = createWrapper(false);
    expect(renderHook(() => useIsCompareView(), { wrapper: off }).result.current).toBe(false);
    expect(renderHook(() => useNodeCompareStatus('Action_1'), { wrapper: off }).result.current).toBeUndefined();
    expect(renderHook(() => useOrderedChangedNodeIds(), { wrapper: off }).result.current).toEqual([]);

    const on = createWrapper(true, { beforeLabel: 'v1.0', afterLabel: 'v2.0' });
    expect(renderHook(() => useIsCompareView(), { wrapper: on }).result.current).toBe(true);
    expect(renderHook(() => useCompareSummary(), { wrapper: on }).result.current.modified).toBe(1);
    expect(renderHook(() => useNodeCompareStatus('Action_1-#scope'), { wrapper: on }).result.current).toBe('modified');
    expect(renderHook(() => useEdgeCompareStatus('Trigger-#scope', 'Action_1-#scope'), { wrapper: on }).result.current).toBe('added');
    expect(renderHook(() => useBeforeInputParameters('Action_1-#scope'), { wrapper: on }).result.current?.default).toBeDefined();
    expect(renderHook(() => useBeforeSettings('Action_1-#scope'), { wrapper: on }).result.current?.timeout?.value).toBe('PT2M');
    expect(renderHook(() => useOrderedChangedNodeIds(), { wrapper: on }).result.current).toEqual(['Action_1']);
    expect(renderHook(() => useCompareLabels(), { wrapper: on }).result.current).toEqual({ beforeLabel: 'v1.0', afterLabel: 'v2.0' });
  });

  it('localizes default compare labels from IntlProvider and preserves partial overrides', () => {
    const messages = { w1Zlwh: 'Production (FR)', qpjV4A: 'Brouillon' };
    expect(renderHook(() => useCompareLabels(), { wrapper: createWrapper(true, undefined, messages) }).result.current).toEqual({
      beforeLabel: 'Production (FR)',
      afterLabel: 'Brouillon',
    });
    expect(
      renderHook(() => useCompareLabels(), { wrapper: createWrapper(true, { beforeLabel: 'Live v1' }, messages) }).result.current
    ).toEqual({
      beforeLabel: 'Live v1',
      afterLabel: 'Brouillon',
    });
  });
});
