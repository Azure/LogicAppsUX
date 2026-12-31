import { describe, expect, it } from 'vitest';
import { acknowledgeRunSelection, designerSlice, initializeDesigner, selectRenderedWorkflow, selectRun } from '../DesignerSlice';

const reducer = designerSlice.reducer;

describe('DesignerSlice', () => {
  describe('selectRun', () => {
    it('sets runId and isMonitoringView to true', () => {
      const initialState = reducer(undefined, { type: '@@INIT' });
      expect(initialState.runId).toBe('');
      expect(initialState.isMonitoringView).toBe(false);

      const nextState = reducer(initialState, selectRun('08585123456789012345678901234CU01'));

      expect(nextState.runId).toBe('08585123456789012345678901234CU01');
      expect(nextState.isMonitoringView).toBe(true);
    });

    it('updates runId when called multiple times', () => {
      const initialState = reducer(undefined, { type: '@@INIT' });
      const state1 = reducer(initialState, selectRun('run-1'));
      const state2 = reducer(state1, selectRun('run-2'));

      expect(state2.runId).toBe('run-2');
      expect(state2.isMonitoringView).toBe(true);
    });

    it('allows the same run to be selected again after the pending request is acknowledged', () => {
      const initialState = reducer(undefined, { type: '@@INIT' });
      const state1 = reducer(initialState, selectRun('run-1'));
      const acknowledged = reducer(state1, acknowledgeRunSelection());
      const state2 = reducer(acknowledged, selectRun('run-1'));

      expect(acknowledged.runId).toBe('');
      expect(state2.runId).toBe('run-1');
    });

    it('preserves other state when selecting a run', () => {
      const initialState = reducer(undefined, { type: '@@INIT' });
      const initializedState = reducer(
        initialState,
        initializeDesigner({
          panelMetadata: { workflowName: 'myWorkflow' },
          connectionData: { managedApiConnections: {} },
          baseUrl: 'http://localhost:7071',
          workflowRuntimeBaseUrl: 'http://localhost:8080',
          apiVersion: '2019-10-01',
          apiHubServiceDetails: {},
          readOnly: false,
          isLocal: true,
          isMonitoringView: false,
          runId: '',
          oauthRedirectUrl: '',
          hostVersion: '1.0.0',
        })
      );

      const nextState = reducer(initializedState, selectRun('my-run-id'));

      expect(nextState.runId).toBe('my-run-id');
      expect(nextState.isMonitoringView).toBe(true);
      expect(nextState.baseUrl).toBe('http://localhost:7071');
      expect(nextState.isLocal).toBe(true);
      expect(nextState.panelMetaData?.workflowName).toBe('myWorkflow');
    });

    it('selects a rendered workflow and updates the active designer workflow', () => {
      const initializedState = reducer(
        undefined,
        initializeDesigner({
          panelMetadata: {
            workflowName: 'first',
            standardApp: { name: 'first', kind: 'Stateful', definition: { triggers: {}, actions: {} } },
            renderedWorkflows: [
              { name: 'first', kind: 'Stateful', definition: { triggers: {}, actions: {} } },
              { name: 'second', kind: 'Stateless', definition: { triggers: { manual: {} }, actions: {} } },
            ],
          },
          connectionData: {},
          baseUrl: 'http://localhost:8000',
          workflowRuntimeBaseUrl: '',
          apiVersion: '2019-10-01',
          apiHubServiceDetails: {},
          readOnly: true,
          isLocal: true,
          isMonitoringView: false,
          runId: '',
          oauthRedirectUrl: '',
          hostVersion: '1.0.0',
        })
      );

      const nextState = reducer(initializedState, selectRenderedWorkflow('second'));

      expect(nextState.panelMetaData?.workflowName).toBe('second');
      expect(nextState.panelMetaData?.standardApp).toMatchObject({
        name: 'second',
        kind: 'Stateless',
        stateful: false,
      });
    });
  });
});
