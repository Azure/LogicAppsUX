import constants from '../../../common/constants';
import type { NodesMetadata, Operations } from '../../../core/state/workflow/workflowInterfaces';
import { getAllParentsForNode } from '../../../core/utils/graph';
import { equals, getObjectPropertyValue, getRecordEntry, isNullOrEmpty, isTemplateExpression } from '@microsoft/logic-apps-shared';

/**
 * Extracts the child workflow run name/ID from the outputs of a Workflow-type action.
 * Supports both raw API format and BoundParameters format.
 */
export const getChildRunNameFromOutputs = (outputs: any): string | undefined => {
  if (!isNullOrEmpty(outputs)) {
    // Raw API format: outputs.headers['x-ms-workflow-run-id']
    const rawRunId = getObjectPropertyValue(outputs, ['headers', 'x-ms-workflow-run-id']);
    if (!isNullOrEmpty(rawRunId)) {
      return rawRunId;
    }

    // BoundParameters format: outputs.headers.value['x-ms-workflow-run-id']
    return getObjectPropertyValue(outputs, ['headers', 'value', 'x-ms-workflow-run-id']);
  }
  return undefined;
};

/**
 * Extracts the child workflow ID from the inputs of a Workflow-type action.
 * Supports both raw API format and BoundParameters format.
 */
export const getChildWorkflowIdFromInputs = (childWorkflowInputs: any): string | undefined => {
  if (!isNullOrEmpty(childWorkflowInputs)) {
    // Raw API format: inputs.host.workflow.id
    const rawWorkflowId = getObjectPropertyValue(childWorkflowInputs, ['host', 'workflow', 'id']);
    if (!isNullOrEmpty(rawWorkflowId)) {
      return rawWorkflowId;
    }

    // BoundParameters format: inputs['host.workflow.id'].value
    const workflow = getObjectPropertyValue(childWorkflowInputs, ['host.workflow.id']);
    if (!isNullOrEmpty(workflow)) {
      return workflow.value;
    }
  }
  return undefined;
};

const repeatingNodeTypes = [constants.NODE.TYPE.FOREACH, constants.NODE.TYPE.UNTIL, constants.NODE.TYPE.AGENT];

/**
 * Whether a running child run can be attributed to this Workflow action by client tracking ID alone.
 * Child runs inherit the parent run's client tracking ID, so the lookup is ambiguous whenever another
 * invocation of the same child workflow could overlap with this one: the action repeats inside a loop or
 * agent, or another Workflow action targets the same (or a dynamically resolved) child workflow.
 */
export const canAttributeRunningChildRun = (
  nodeId: string,
  childWorkflowId: string,
  operations: Operations,
  nodesMetadata: NodesMetadata
): boolean => {
  const isRepeating = getAllParentsForNode(nodeId, nodesMetadata).some((parentId) =>
    repeatingNodeTypes.some((type) => equals(getRecordEntry(operations, parentId)?.type, type))
  );
  if (isRepeating) {
    return false;
  }

  return !Object.entries(operations).some(([operationId, operation]) => {
    if (operationId === nodeId || !equals(operation?.type, constants.NODE.TYPE.WORKFLOW)) {
      return false;
    }
    const targetWorkflowId = getObjectPropertyValue(operation, ['inputs', 'host', 'workflow', 'id']);
    return typeof targetWorkflowId !== 'string' || isTemplateExpression(targetWorkflowId) || equals(targetWorkflowId, childWorkflowId);
  });
};
