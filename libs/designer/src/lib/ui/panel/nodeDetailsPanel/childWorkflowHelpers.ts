import { getObjectPropertyValue, isNullOrEmpty } from '@microsoft/logic-apps-shared';

/** Extracts the child run ID from the bound outputs of a Workflow action. */
export const getChildRunNameFromOutputs = (outputs: any): string | undefined => {
  if (!isNullOrEmpty(outputs)) {
    return getObjectPropertyValue(outputs, ['headers', 'value', 'x-ms-workflow-run-id']);
  }
  return undefined;
};

/** Extracts the child workflow ID from the bound inputs of a Workflow action. */
export const getChildWorkflowIdFromInputs = (childWorkflowInputs: any): string | undefined => {
  if (!isNullOrEmpty(childWorkflowInputs)) {
    const workflow = getObjectPropertyValue(childWorkflowInputs, ['host.workflow.id']);
    if (!isNullOrEmpty(workflow)) {
      return workflow.value;
    }
  }
  return undefined;
};
