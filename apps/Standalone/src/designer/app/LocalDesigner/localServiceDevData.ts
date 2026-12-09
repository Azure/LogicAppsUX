import { connectorsSearchResultsMock } from '@microsoft/logic-apps-shared';
import type { RunServiceDevData, SearchServiceDevData } from '@microsoft/logic-apps-shared';
import { azureOperationsResponse } from '../../../../../../libs/logic-apps-shared/src/designer-client-services/lib/__test__/__mocks__/azureOperationResponse';
import { AzureConnectorMock } from '../../../../../../libs/logic-apps-shared/src/designer-client-services/lib/__test__/__mocks__/azureConnectorResponse';
import { almostAllBuiltInOperations } from '../../../../../../libs/logic-apps-shared/src/designer-client-services/lib/__test__/__mocks__/builtInOperationResponse';
import {
  inputsResponse,
  outputsResponse,
} from '../../../../../../libs/logic-apps-shared/src/designer-client-services/lib/__test__/__mocks__/monitoringInputsOutputsResponse';

export const localSearchDevData: SearchServiceDevData = {
  azureOperations: azureOperationsResponse,
  azureConnectors: AzureConnectorMock.value,
  builtInOperations: almostAllBuiltInOperations,
  builtInConnectors: connectorsSearchResultsMock,
};

// Workflow actions in __mocks__/workflows/MonitoringViewChildWorkflow.json
const childWorkflowInputs = (workflowId: string) => ({ host: { workflow: { id: workflowId } } });

export const localRunDevData: RunServiceDevData = {
  inputs: {
    ...inputsResponse,
    Call_running_child: childWorkflowInputs('ChildWorkflow'),
    Call_completed_child: childWorkflowInputs('CompletedChildWorkflow'),
    Call_looped_child: childWorkflowInputs('LoopedChildWorkflow'),
  },
  outputs: {
    ...outputsResponse,
    // Only a completed Workflow action has outputs carrying the child run ID header.
    Call_completed_child: { statusCode: 200, headers: { 'x-ms-workflow-run-id': 'completed-child-run' } },
  },
};

const childRun = (name: string, status: string) => ({
  id: `/workflows/child/runs/${name}`,
  name,
  type: 'workflows/runs',
  properties: { status, startTime: '2026-12-08T17:35:08.0000000Z' },
});

/** Child workflow runs returned for client tracking ID lookups, keyed by child workflow name. */
export const localChildWorkflowRuns: Record<string, ReturnType<typeof childRun>[]> = {
  ChildWorkflow: [childRun('running-child-run', 'Running')],
  LoopedChildWorkflow: [childRun('looped-child-run-1', 'Succeeded'), childRun('looped-child-run-2', 'Running')],
};
