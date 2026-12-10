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
  useEdgeCompareData,
  useEdgeCompareStatus,
  useIsCompareView,
  useNodeCompareData,
  useNodeCompareStatus,
  useOrderedChangedNodeIds,
} from '../compareSelectors';
import { compareSlice, setCompareBaselineData, setCompareState } from '../compareSlice';

const createWrapper = (isCompareView: boolean, labels?: { beforeLabel?: string; afterLabel?: string }) => {
  const store = configureStore({
    reducer: {
      compare: compareSlice.reducer,
    },
  });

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
    expect(renderHook(() => useOrderedChangedNodeIds(), { wrapper }).result.current).toEqual([]);
    expect(renderHook(() => useCompareLabels(), { wrapper }).result.current).toEqual({
      beforeLabel: 'Production',
      afterLabel: 'Draft',
    });
  });

  it('resolves node and edge compare data including tagged graph node IDs and custom labels', () => {
    const wrapper = createWrapper(true, { beforeLabel: 'v1.0', afterLabel: 'v2.0' });
    expect(renderHook(() => useIsCompareView(), { wrapper }).result.current).toBe(true);
    expect(renderHook(() => useCompareLabels(), { wrapper }).result.current).toEqual({
      beforeLabel: 'v1.0',
      afterLabel: 'v2.0',
    });
    expect(renderHook(() => useCompareSummary(), { wrapper }).result.current.modified).toBe(1);
    expect(renderHook(() => useNodeCompareData('Action_1'), { wrapper }).result.current?.status).toBe('modified');
    expect(renderHook(() => useNodeCompareStatus('Action_1-#scope'), { wrapper }).result.current).toBe('modified');
    expect(renderHook(() => useEdgeCompareData('Trigger', 'Action_1'), { wrapper }).result.current?.status).toBe('added');
    expect(renderHook(() => useEdgeCompareStatus('Trigger-#scope', 'Action_1-#scope'), { wrapper }).result.current).toBe('added');
    expect(renderHook(() => useBeforeInputParameters('Action_1-#scope'), { wrapper }).result.current?.default).toBeDefined();
    expect(renderHook(() => useBeforeSettings('Action_1-#scope'), { wrapper }).result.current?.timeout?.value).toBe('PT2M');
    expect(renderHook(() => useOrderedChangedNodeIds(), { wrapper }).result.current).toEqual(['Action_1']);
  });

  it('localizes default compare labels from IntlProvider and preserves partial custom overrides', () => {
    const messages = {
      w1Zlwh: 'Production (FR)',
      qpjV4A: 'Brouillon',
    };
    const baseWrapper = createWrapper(true);
    const localizedWrapper = ({ children }: { children: React.ReactNode }) => (
      <IntlProvider locale="fr" messages={messages}>
        {baseWrapper({ children })}
      </IntlProvider>
    );
    expect(renderHook(() => useCompareLabels(), { wrapper: localizedWrapper }).result.current).toEqual({
      beforeLabel: 'Production (FR)',
      afterLabel: 'Brouillon',
    });

    const partialOverrideWrapper = createWrapper(true, { beforeLabel: 'Live v1' });
    const localizedPartialWrapper = ({ children }: { children: React.ReactNode }) => (
      <IntlProvider locale="fr" messages={messages}>
        {partialOverrideWrapper({ children })}
      </IntlProvider>
    );
    expect(renderHook(() => useCompareLabels(), { wrapper: localizedPartialWrapper }).result.current).toEqual({
      beforeLabel: 'Live v1',
      afterLabel: 'Brouillon',
    });
  });
});
