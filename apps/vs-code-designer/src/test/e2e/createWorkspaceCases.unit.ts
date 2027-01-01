import * as assert from 'assert';
import {
  getCodefulCreationCases,
  getCoreCreationCases,
  getPreviewCreationCases,
  getWorkflowTemplateContract,
} from './createWorkspaceCases';
import type { WorkspaceCreationCase } from './createWorkspaceTypes';

function main(): void {
  testPreviewCasesUseAgentWorkflowWithIndependentSiblingProjects();
  testStatefulAndStatelessCasesRetainLocalProjectTemplates();
  testCoreAndPreviewMatricesBeginWithStandardProjects();
  testCodefulCasesRetainCodefulContract();
  console.log('[createWorkspaceCases.unit] all tests passed');
}

function testPreviewCasesUseAgentWorkflowWithIndependentSiblingProjects(): void {
  const previewCases = getPreviewCreationCases();

  for (const creationCase of previewCases) {
    assert.strictEqual(creationCase.baseWorkflowType, 'codeless', `${creationCase.label} should create a codeless base workflow`);
    assert.strictEqual(getWorkflowTemplateContract(creationCase), 'agent', `${creationCase.label} should use the agent workflow template`);
  }

  assertPreviewSiblingProject(previewCases, 'custom-code-autonomous-agent', 'customCode');
  assertPreviewSiblingProject(previewCases, 'custom-code-conversational-agent', 'customCode');
  assertPreviewSiblingProject(previewCases, 'rules-engine-autonomous-agent', 'rulesEngine');
  assertPreviewSiblingProject(previewCases, 'rules-engine-conversational-agent', 'rulesEngine');

  for (const label of ['standard-autonomous-agent', 'standard-conversational-agent']) {
    const creationCase = requiredCase(previewCases, label);
    assert.strictEqual(creationCase.additionalProject, undefined, `${label} should not create a sibling project`);
  }
}

function testStatefulAndStatelessCasesRetainLocalProjectTemplates(): void {
  const coreCases = getCoreCreationCases();

  for (const creationCase of coreCases) {
    const expectedContract =
      creationCase.additionalProject === 'customCode'
        ? 'customCode'
        : creationCase.additionalProject === 'rulesEngine'
          ? 'rulesEngine'
          : 'standard';
    assert.strictEqual(
      getWorkflowTemplateContract(creationCase),
      expectedContract,
      `${creationCase.label} should retain its Stateful/Stateless workflow template`
    );
  }
}

function testCoreAndPreviewMatricesBeginWithStandardProjects(): void {
  const firstCoreCase = getCoreCreationCases()[0];
  const firstPreviewCase = getPreviewCreationCases()[0];

  assert.strictEqual(firstCoreCase?.label, 'standard-stateful');
  assert.strictEqual(firstCoreCase?.appType, 'standard');
  assert.strictEqual(firstCoreCase?.additionalProject, undefined);
  assert.strictEqual(firstPreviewCase?.label, 'standard-autonomous-agent');
  assert.strictEqual(firstPreviewCase?.appType, 'standard');
  assert.strictEqual(firstPreviewCase?.additionalProject, undefined);
}

function testCodefulCasesRetainCodefulContract(): void {
  for (const creationCase of getCodefulCreationCases()) {
    assert.strictEqual(creationCase.baseWorkflowType, 'codeful');
    assert.strictEqual(creationCase.additionalProject, undefined);
    assert.strictEqual(getWorkflowTemplateContract(creationCase), 'codeful');
  }
}

function assertPreviewSiblingProject(
  previewCases: ReturnType<typeof getPreviewCreationCases>,
  label: string,
  expectedProject: 'customCode' | 'rulesEngine'
): void {
  const creationCase = requiredCase(previewCases, label);
  assert.strictEqual(creationCase.additionalProject, expectedProject, `${label} should create a sibling ${expectedProject} project`);
  assert.ok(creationCase.functionFolderName, `${label} should define the sibling project folder`);
  assert.ok(creationCase.functionName, `${label} should define the sibling project function`);
}

function requiredCase(cases: WorkspaceCreationCase[], label: string): WorkspaceCreationCase {
  const creationCase = cases.find((candidate) => candidate.label === label);
  assert.ok(creationCase, `Expected create-workspace case ${label}`);
  return creationCase;
}

main();
