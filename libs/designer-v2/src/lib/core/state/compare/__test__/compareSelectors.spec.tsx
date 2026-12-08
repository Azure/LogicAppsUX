import type React from 'react';
import { configureStore } from '@reduxjs/toolkit';
import { renderHook } from '@testing-library/react';
import { Provider } from 'react-redux';
import { describe, expect, it } from 'vitest';
import { getEdgeCompareKey } from '../../../utils/compare';
import {
  useBeforeInputParameters,
  useBeforeSettings,
  useCompareSummary,
  useEdgeCompareData,
  useEdgeCompareStatus,
  useIsCompareView,
  useNodeCompareData,
  useNodeCompareStatus,
} from '../compareSelectors';
import { compareSlice, setCompareBaselineData, setCompareState } from '../compareSlice';

const createWrapper = (isCompareView: boolean) => {
  const store = configureStore({
    reducer: {
      compare: compareSlice.reducer,
    },
  });

  if (isCompareView) {
    store.dispatch(
      setCompareState({
        isCompareView: true,
        diff: {
          nodes: {
            Action_1: {
              nodeId: 'Action_1',
              status: 'modified',
              before: { type: 'Compose', inputs: 'old' },
              after: { type: 'Compose', inputs: 'new' },
              propertyDiffs: [],
            },
          },
          edges: {
            [getEdgeCompareKey('Trigger', 'Action_1')]: {
              source: 'Trigger',
              target: 'Action_1',
              status: 'added',
            },
          },
          summary: {
            added: 0,
            modified: 1,
            removed: 0,
            unchanged: 1,
            edgeChanges: 1,
          },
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

  return ({ children }: { children: React.ReactNode }) => <Provider store={store}>{children}</Provider>;
};

describe('compareSelectors', () => {
  it('returns inactive defaults when compare view is off', () => {
    const wrapper = createWrapper(false);
    expect(renderHook(() => useIsCompareView(), { wrapper }).result.current).toBe(false);
    expect(renderHook(() => useCompareSummary(), { wrapper }).result.current.modified).toBe(0);
    expect(renderHook(() => useNodeCompareData('Action_1'), { wrapper }).result.current).toBeUndefined();
    expect(renderHook(() => useNodeCompareStatus('Action_1'), { wrapper }).result.current).toBeUndefined();
    expect(renderHook(() => useEdgeCompareData('Trigger', 'Action_1'), { wrapper }).result.current).toBeUndefined();
    expect(renderHook(() => useEdgeCompareStatus('Trigger', 'Action_1'), { wrapper }).result.current).toBeUndefined();
    expect(renderHook(() => useBeforeInputParameters('Action_1'), { wrapper }).result.current).toBeUndefined();
    expect(renderHook(() => useBeforeSettings('Action_1'), { wrapper }).result.current).toBeUndefined();
  });

  it('resolves node and edge compare data including tagged graph node IDs', () => {
    const wrapper = createWrapper(true);
    expect(renderHook(() => useIsCompareView(), { wrapper }).result.current).toBe(true);
    expect(renderHook(() => useCompareSummary(), { wrapper }).result.current.modified).toBe(1);
    expect(renderHook(() => useNodeCompareData('Action_1'), { wrapper }).result.current?.status).toBe('modified');
    expect(renderHook(() => useNodeCompareStatus('Action_1-#scope'), { wrapper }).result.current).toBe('modified');
    expect(renderHook(() => useEdgeCompareData('Trigger', 'Action_1'), { wrapper }).result.current?.status).toBe('added');
    expect(renderHook(() => useEdgeCompareStatus('Trigger-#scope', 'Action_1-#scope'), { wrapper }).result.current).toBe('added');
    expect(renderHook(() => useBeforeInputParameters('Action_1-#scope'), { wrapper }).result.current?.default).toBeDefined();
    expect(renderHook(() => useBeforeSettings('Action_1-#scope'), { wrapper }).result.current?.timeout?.value).toBe('PT2M');
  });
});
