import { ProjectType, WorkflowType } from '@microsoft/vscode-extension-logic-apps';

const codelessToCodefulWorkflowType: Readonly<Record<string, WorkflowType>> = {
  [WorkflowType.stateful]: WorkflowType.statefulCodeful,
  [WorkflowType.stateless]: WorkflowType.statelessCodeful,
  [WorkflowType.agentic]: WorkflowType.agenticCodeful,
  [WorkflowType.agent]: WorkflowType.agentCodeful,
};

const codefulToCodelessWorkflowType: Readonly<Record<string, WorkflowType>> = {
  [WorkflowType.statefulCodeful]: WorkflowType.stateful,
  [WorkflowType.statelessCodeful]: WorkflowType.stateless,
  [WorkflowType.agenticCodeful]: WorkflowType.agentic,
  [WorkflowType.agentCodeful]: WorkflowType.agent,
};

export function translateWorkflowType(workflowType: string, projectType: string): string {
  const workflowTypeTranslations = projectType === ProjectType.codeful ? codelessToCodefulWorkflowType : codefulToCodelessWorkflowType;

  return Object.prototype.hasOwnProperty.call(workflowTypeTranslations, workflowType)
    ? workflowTypeTranslations[workflowType]
    : workflowType;
}
