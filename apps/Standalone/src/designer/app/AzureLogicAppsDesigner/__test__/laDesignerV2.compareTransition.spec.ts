// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import type { RootState as DesignerRootState, Workflow } from '@microsoft/logic-apps-designer-v2';
import { hasDraftStateChanged, serializeFreshDraftWorkflow } from '../Utilities/compareTransition';

const mockState = (): DesignerRootState =>
  ({
    workflow: { operations: {} },
    operations: { operationInfo: {} },
    workflowParameters: { definitions: {} },
    connections: { connectionsMapping: {} },
    notes: { notes: {} },
    staticResults: { properties: {} },
    compare: { isCompareView: true },
    customCode: { files: {} },
    panel: { isCollapsed: false },
  }) as unknown as DesignerRootState;

const defer = <T>() => {
  let resolve!: (v: T) => void;
  let reject!: (e?: unknown) => void;
  return { promise: new Promise<T>((res, rej) => ((resolve = res), (reject = rej))), resolve, reject };
};

const fixture: Workflow = {
  definition: { $schema: '', contentVersion: '1.0.0.0', triggers: { manual: { type: 'Request', kind: 'Http' } }, actions: {} },
  connectionReferences: {},
  kind: 'Stateful',
};

describe('laDesignerV2 compare view transition serialization guards', () => {
  it('aborts on draft-slice mutation (notes/operations) or load-generation change, but succeeds on UI-only panel change', async () => {
    for (const mutate of [
      (s: any) => ({ ...s, notes: { notes: { n1: { content: 'edited' } } } }),
      (s: any) => ({ ...s, operations: { operationInfo: { Compose: { connectorId: 'c', operationId: 'o' } } } }),
    ]) {
      let state = mockState();
      const d = defer<Workflow>();
      const inFlightRef = { current: false };
      const pending = serializeFreshDraftWorkflow({
        getState: () => state,
        isReady: () => true,
        getLoadGeneration: () => 1,
        serialize: () => d.promise,
        inFlightRef,
      });
      expect(inFlightRef.current).toBe(true);
      state = mutate(state);
      d.resolve(fixture);
      expect(await pending).toBeNull();
      expect(inFlightRef.current).toBe(false);
    }

    // Generation change aborts
    let gen = 5;
    const dGen = defer<Workflow>();
    const genRef = { current: false };
    const pGen = serializeFreshDraftWorkflow({
      getState: mockState,
      isReady: () => true,
      getLoadGeneration: () => gen,
      serialize: () => dGen.promise,
      inFlightRef: genRef,
    });
    gen = 6;
    dGen.resolve(fixture);
    expect(await pGen).toBeNull();

    // Unrelated UI slice (panel) change succeeds
    let uiState = mockState();
    const initial = uiState;
    const dUi = defer<Workflow>();
    const uiRef = { current: false };
    const pUi = serializeFreshDraftWorkflow({
      getState: () => uiState,
      isReady: () => true,
      getLoadGeneration: () => 2,
      serialize: () => dUi.promise,
      inFlightRef: uiRef,
    });
    uiState = { ...uiState, panel: { isCollapsed: true } as any };
    expect(hasDraftStateChanged(initial, uiState)).toBe(false);
    dUi.resolve(fixture);
    expect(await pUi).toEqual(fixture);
  });

  it('rejects overlapping serializations and resets inFlightRef on error', async () => {
    const state = mockState();
    const d = defer<Workflow>();
    const serialize = vi.fn(() => d.promise);
    const inFlightRef = { current: false };
    const opts = { getState: () => state, isReady: () => true, getLoadGeneration: () => 1, serialize, inFlightRef };

    const first = serializeFreshDraftWorkflow(opts);
    expect(await serializeFreshDraftWorkflow(opts)).toBeNull();
    expect(serialize).toHaveBeenCalledTimes(1);

    d.reject(new Error('serialization boom'));
    await expect(first).rejects.toThrow('serialization boom');
    expect(inFlightRef.current).toBe(false);
  });

  it('rejects transitions when workflow parameters contain empty or duplicate names', async () => {
    const serialize = vi.fn(async () => fixture);
    const inFlightRef = { current: false };

    const emptyParamState = {
      ...mockState(),
      workflowParameters: {
        definitions: {
          p1: { name: '  ', type: 'String', value: 'a' },
        },
      },
    } as unknown as DesignerRootState;
    expect(
      await serializeFreshDraftWorkflow({
        getState: () => emptyParamState,
        isReady: () => true,
        getLoadGeneration: () => 1,
        serialize,
        inFlightRef,
      })
    ).toBeNull();

    const duplicateParamState = {
      ...mockState(),
      workflowParameters: {
        definitions: {
          p1: { name: 'Env', type: 'String', value: 'dev' },
          p2: { name: 'env', type: 'String', value: 'prod' },
        },
      },
    } as unknown as DesignerRootState;
    expect(
      await serializeFreshDraftWorkflow({
        getState: () => duplicateParamState,
        isReady: () => true,
        getLoadGeneration: () => 1,
        serialize,
        inFlightRef,
      })
    ).toBeNull();
    expect(serialize).not.toHaveBeenCalled();

    const uniqueParamState = {
      ...mockState(),
      compare: { isCompareView: true, workflowParameters: { Removed: { status: 'removed' } } },
      workflowParameters: {
        definitions: {
          p1: { name: 'Env', type: 'String', value: 'dev' },
          p2: { name: 'Region', type: 'String', value: 'westus' },
        },
      },
    } as unknown as DesignerRootState;
    expect(
      await serializeFreshDraftWorkflow({
        getState: () => uniqueParamState,
        isReady: () => true,
        getLoadGeneration: () => 1,
        serialize,
        inFlightRef,
      })
    ).toEqual(fixture);
    expect(serialize).toHaveBeenCalledTimes(1);

    // The Compare diff can still show Env as removed while the Draft already contains it.
    const staleCompareState = {
      ...mockState(),
      compare: { isCompareView: true, workflowParameters: { Env: { status: 'removed' } } },
      workflowParameters: {
        definitions: {
          'p-first': { name: 'Env', type: 'String', value: 'dev' },
          'p-second': { name: 'ENV', type: 'String', value: 'prod' },
        },
      },
    } as unknown as DesignerRootState;
    expect(
      await serializeFreshDraftWorkflow({
        getState: () => staleCompareState,
        isReady: () => true,
        getLoadGeneration: () => 1,
        serialize,
        inFlightRef,
      })
    ).toBeNull();
    expect(serialize).toHaveBeenCalledTimes(1);
  });
});
