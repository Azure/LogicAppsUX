import type {
  AdditionalProjectType,
  WorkspaceAppType,
  WorkspaceCreationCase,
  WorkflowTemplateContract,
  WorkflowType,
} from './createWorkspaceTypes';
import { uniqueName } from './testUtils';

export function filterCreationCases(cases: WorkspaceCreationCase[], caseFilter: string | undefined): WorkspaceCreationCase[] {
  if (!caseFilter) {
    return cases;
  }

  const labels = caseFilter
    .split(',')
    .map((label) => label.trim())
    .filter(Boolean);
  return cases.filter((creationCase) => labels.includes(creationCase.label));
}

export function getReviewBackCases(): WorkspaceCreationCase[] {
  return [
    createWorkspaceCase('review-standard', 'standard', 'Codeless', 'Stateful', 'clirvstd'),
    createWorkspaceCase('review-custom-code', 'customCode', 'Custom Code', 'Stateful', 'clirvcc'),
    createWorkspaceCase('review-rules-engine', 'rulesEngine', 'Rules Engine', 'Stateful', 'clirvre'),
  ];
}

export function getCoreCreationCases(): WorkspaceCreationCase[] {
  return [
    createWorkspaceCase('standard-stateful', 'standard', 'Codeless', 'Stateful', 'clistdsf'),
    createWorkspaceCase('standard-stateless', 'standard', 'Codeless', 'Stateless', 'clistdsl'),
    createWorkspaceCase('custom-code-stateful', 'customCode', 'Custom Code', 'Stateful', 'cliccsf'),
    createWorkspaceCase('custom-code-stateless', 'customCode', 'Custom Code', 'Stateless', 'cliccsl'),
    createWorkspaceCase('rules-engine-stateful', 'rulesEngine', 'Rules Engine', 'Stateful', 'cliresf'),
    createWorkspaceCase('rules-engine-stateless', 'rulesEngine', 'Rules Engine', 'Stateless', 'cliresl'),
  ];
}

export function getFixtureManifestCreationCases(): WorkspaceCreationCase[] {
  return [
    createWorkspaceCase('standard-stateful', 'standard', 'Codeless', 'Stateful', 'clifixstdsf'),
    createWorkspaceCase('standard-stateless', 'standard', 'Codeless', 'Stateless', 'clifixstdsl'),
    createWorkspaceCase('custom-code-stateful', 'customCode', 'Custom Code', 'Stateful', 'clifixccsf'),
    createWorkspaceCase('rules-engine-stateful', 'rulesEngine', 'Rules Engine', 'Stateful', 'clifixresf'),
  ];
}

export function getPreviewCreationCases(): WorkspaceCreationCase[] {
  return [
    createWorkspaceCase('standard-autonomous-agent', 'standard', 'Codeless', 'Autonomous agents (Preview)', 'clistdaa'),
    createWorkspaceCase('standard-conversational-agent', 'standard', 'Codeless', 'Conversational agents (Preview)', 'clistdca'),
    createWorkspaceCase('custom-code-autonomous-agent', 'customCode', 'Custom Code', 'Autonomous agents (Preview)', 'cliccaa'),
    createWorkspaceCase('custom-code-conversational-agent', 'customCode', 'Custom Code', 'Conversational agents (Preview)', 'cliccca'),
    createWorkspaceCase('rules-engine-autonomous-agent', 'rulesEngine', 'Rules Engine', 'Autonomous agents (Preview)', 'clireaa'),
    createWorkspaceCase('rules-engine-conversational-agent', 'rulesEngine', 'Rules Engine', 'Conversational agents (Preview)', 'clireca'),
  ];
}

export function getCodefulCreationCases(): WorkspaceCreationCase[] {
  const modern = createWorkspaceCase('codeful-modern-control', 'codeful', 'Codeful', 'Stateful', 'clicodemodern');
  modern.codefulControlVariant = 'modern-control';

  const legacy = createWorkspaceCase('codeful-legacy-control', 'codeful', 'Codeful', 'Stateful', 'clicodelegacy');
  legacy.codefulControlVariant = 'legacy-control';

  return [modern, legacy];
}

export function createWorkspaceCase(
  label: string,
  appType: WorkspaceAppType,
  radioLabel: string,
  workflowType: WorkflowType,
  prefix: string
): WorkspaceCreationCase {
  const baseName = uniqueName(prefix);
  const creationCase: WorkspaceCreationCase = {
    label,
    appType,
    baseWorkflowType: appType === 'codeful' ? 'codeful' : 'codeless',
    additionalProject: getAdditionalProject(appType),
    radioLabel,
    wsName: `${baseName}ws`,
    appName: `${baseName}app`,
    wfName: `${baseName}wf`,
    workflowType,
  };

  if (appType === 'customCode' || appType === 'rulesEngine') {
    creationCase.functionFolderName = `${baseName}funcfolder`;
    creationCase.functionNamespace = appType === 'rulesEngine' ? 'RulesEngineNamespace' : 'MyCompany.Functions';
    creationCase.functionName = `${baseName}fn`;
  }

  return creationCase;
}

export function getWorkflowTemplateContract(creationCase: WorkspaceCreationCase): WorkflowTemplateContract {
  if (creationCase.baseWorkflowType === 'codeful') {
    return 'codeful';
  }

  if (creationCase.workflowType === 'Autonomous agents (Preview)' || creationCase.workflowType === 'Conversational agents (Preview)') {
    return 'agent';
  }

  return creationCase.additionalProject ?? 'standard';
}

function getAdditionalProject(appType: WorkspaceAppType): AdditionalProjectType | undefined {
  return appType === 'customCode' || appType === 'rulesEngine' ? appType : undefined;
}
