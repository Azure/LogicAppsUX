// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import type { RootState as DesignerRootState, Workflow } from '@microsoft/logic-apps-designer-v2';
import { hasDraftStateChanged, serializeFreshDraftWorkflow } from '../Utilities/compareTransition';

const createMockDesignerState = (): DesignerRootState =>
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

const createDeferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const serializedWorkflowFixture: Workflow = {
  definition: {
    $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
    contentVersion: '1.0.0.0',
    triggers: { manual: { type: 'Request', kind: 'Http' } },
    actions: {},
  },
  connectionReferences: {},
  kind: 'Stateful',
};

describe('laDesignerV2 compare view transition serialization guards', () => {
  it('aborts the transition when a draft-relevant slice mutates while serialization is pending', async () => {
    let currentState = createMockDesignerState();
    const initialSnapshot = currentState;
    const deferred = createDeferred<Workflow>();
    const serialize = vi.fn((state: DesignerRootState) => {
      expect(state).toBe(initialSnapshot);
      return deferred.promise;
    });
    const inFlightRef = { current: false };

    const pendingResult = serializeFreshDraftWorkflow({
      getState: () => currentState,
      isReady: () => true,
      getLoadGeneration: () => 1,
      serialize,
      inFlightRef,
    });

    expect(inFlightRef.current).toBe(true);

    // Mutate a draft-relevant slice (notes) while serialization is in flight
    currentState = {
      ...currentState,
      notes: { notes: { note1: { content: 'edited mid-flight' } } } as any,
    };

    expect(hasDraftStateChanged(initialSnapshot, currentState)).toBe(true);

    deferred.resolve(serializedWorkflowFixture);
    const result = await pendingResult;

    expect(result).toBeNull();
    expect(inFlightRef.current).toBe(false);
    expect(serialize).toHaveBeenCalledTimes(1);
  });

  it('aborts the transition when operations slice mutates while serialization is pending', async () => {
    let currentState = createMockDesignerState();
    const deferred = createDeferred<Workflow>();
    const inFlightRef = { current: false };

    const pendingResult = serializeFreshDraftWorkflow({
      getState: () => currentState,
      isReady: () => true,
      getLoadGeneration: () => 3,
      serialize: () => deferred.promise,
      inFlightRef,
    });

    currentState = {
      ...currentState,
      operations: { operationInfo: { Compose: { connectorId: 'c', operationId: 'o' } } } as any,
    };

    deferred.resolve(serializedWorkflowFixture);
    expect(await pendingResult).toBeNull();
    expect(inFlightRef.current).toBe(false);
  });

  it('succeeds when only an unrelated UI slice (panel) changes while serialization is pending', async () => {
    let currentState = createMockDesignerState();
    const initialSnapshot = currentState;
    const deferred = createDeferred<Workflow>();
    const inFlightRef = { current: false };

    const pendingResult = serializeFreshDraftWorkflow({
      getState: () => currentState,
      isReady: () => true,
      getLoadGeneration: () => 2,
      serialize: () => deferred.promise,
      inFlightRef,
    });

    currentState = {
      ...currentState,
      panel: { isCollapsed: true } as any,
    };

    expect(hasDraftStateChanged(initialSnapshot, currentState)).toBe(false);

    deferred.resolve(serializedWorkflowFixture);
    expect(await pendingResult).toEqual(serializedWorkflowFixture);
    expect(inFlightRef.current).toBe(false);
  });

  it('rejects overlapping view-transition serializations while one is in flight and resets after error', async () => {
    const currentState = createMockDesignerState();
    const deferred = createDeferred<Workflow>();
    const serialize = vi.fn(() => deferred.promise);
    const inFlightRef = { current: false };

    const first = serializeFreshDraftWorkflow({
      getState: () => currentState,
      isReady: () => true,
      getLoadGeneration: () => 1,
      serialize,
      inFlightRef,
    });

    // Second overlapping call must return null immediately without invoking serialize again
    const second = await serializeFreshDraftWorkflow({
      getState: () => currentState,
      isReady: () => true,
      getLoadGeneration: () => 1,
      serialize,
      inFlightRef,
    });

    expect(second).toBeNull();
    expect(serialize).toHaveBeenCalledTimes(1);

    deferred.reject(new Error('serialization boom'));
    await expect(first).rejects.toThrow('serialization boom');
    expect(inFlightRef.current).toBe(false);
  });

  it('aborts when load generation changes or metadata becomes unready while serialization is pending', async () => {
    const currentState = createMockDesignerState();
    const deferred = createDeferred<Workflow>();
    let generation = 5;
    const inFlightRef = { current: false };

    const pendingResult = serializeFreshDraftWorkflow({
      getState: () => currentState,
      isReady: () => true,
      getLoadGeneration: () => generation,
      serialize: () => deferred.promise,
      inFlightRef,
    });

    generation = 6;
    deferred.resolve(serializedWorkflowFixture);
    expect(await pendingResult).toBeNull();
    expect(inFlightRef.current).toBe(false);
  });
});
