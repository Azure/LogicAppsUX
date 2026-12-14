import { describe, expect, it } from 'vitest';
import workflowParametersReducer, { initializeParameters, type WorkflowParametersState } from '../workflowparametersSlice';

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
});
