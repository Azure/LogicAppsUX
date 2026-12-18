import { describe, expect, it } from 'vitest';
import workflowParametersReducer, { initializeParameters, updateParameter, type WorkflowParametersState } from '../workflowparametersSlice';

describe('workflowParametersSlice initializeParameters validationErrors reconciliation', () => {
  it('rekeys still-valid errors by parameter name when Compare reinitializes UUID IDs to name IDs', () => {
    const prevState: WorkflowParametersState = {
      definitions: {
        'uuid-1': { name: 'env', type: 'Int', value: 'not-an-int' },
        'uuid-2': { name: '', type: 'String', value: '' },
      },
      validationErrors: {
        'uuid-1': { value: 'Enter a valid integer.' },
        'uuid-2': { name: 'Must provide name for parameter.' },
      },
      isDirty: true,
    };

    const next = workflowParametersReducer(
      prevState,
      initializeParameters({
        env: { name: 'env', type: 'Int', value: 'not-an-int' },
      })
    );

    expect(next.validationErrors['uuid-1']).toBeUndefined();
    expect(next.validationErrors['uuid-2']).toBeUndefined();
    expect(next.validationErrors.env).toEqual({ value: 'Enter a valid integer.' });
  });

  it('prunes stale value/defaultValue/name errors when reinitialized definitions change or are discarded', () => {
    const prevState: WorkflowParametersState = {
      definitions: {
        'uuid-1': { name: 'count', type: 'Int', value: 'bad', defaultValue: 'bad-default' },
      },
      validationErrors: {
        'uuid-1': {
          name: 'Duplicate name',
          value: 'Enter a valid integer.',
          defaultValue: 'Enter a valid integer.',
        },
      },
      isDirty: true,
    };

    const next = workflowParametersReducer(
      prevState,
      initializeParameters({
        count: { name: 'count', type: 'Int', value: '42', defaultValue: '1' },
      })
    );

    expect(next.validationErrors).toEqual({});
  });

  it('preserves invalid Int errors when Compare serialization normalizes string values to numbers', () => {
    const prevState: WorkflowParametersState = {
      definitions: {
        'uuid-1': { name: 'ratio', type: 'Int', value: '1.5', defaultValue: '2.5', isEditable: true },
      },
      validationErrors: {
        'uuid-1': {
          value: 'Enter a valid integer.',
          defaultValue: 'Enter a valid integer.',
        },
      },
      isDirty: true,
      changeCount: 1,
    };

    const next = workflowParametersReducer(
      prevState,
      initializeParameters({
        ratio: { name: 'ratio', type: 'Int', value: 1.5 as unknown as string, defaultValue: 2.5 as unknown as string, isEditable: true },
      })
    );

    expect(next.validationErrors.ratio?.value).toBeTruthy();
    expect(next.validationErrors.ratio?.defaultValue).toBeTruthy();
  });

  it('clears a stale required-value error on Object null reinitialization and accepts the editor text', () => {
    const config = { name: 'config', type: 'Object', isEditable: true };
    const loaded = workflowParametersReducer(undefined, initializeParameters({ config }));
    const withMissingValue = workflowParametersReducer(loaded, updateParameter({ id: 'config', newDefinition: config }));
    expect(withMissingValue.validationErrors.config?.value).toBeTruthy();

    const reloaded = workflowParametersReducer(withMissingValue, initializeParameters({ config: { ...config, value: null } }));
    expect(reloaded.validationErrors.config).toBeUndefined();

    const edited = workflowParametersReducer(reloaded, updateParameter({ id: 'config', newDefinition: { ...config, value: 'null' } }));
    expect(edited.validationErrors.config).toBeUndefined();
  });
});
