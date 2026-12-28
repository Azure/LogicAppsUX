import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as ts from 'typescript';
import * as vm from 'vm';
import {
  functionAppExtensionRecommendations,
  logicAppExtensionRecommendations,
  sanitizeCreateWorkspaceCheckpoint,
  supportedCustomCodeDotNetVersionLabel,
  supportedCustomCodeTarget,
} from './createWorkspaceContracts';

const sourcePath = path.resolve(__dirname, '..', '..', '..', 'src', 'test', 'e2e', 'createWorkspace.test.ts');
const sourceText = fs.readFileSync(sourcePath, 'utf-8');
const source = ts.createSourceFile(sourcePath, sourceText, ts.ScriptTarget.Latest, true);

const runtimeFunctionNames = new Set(['getCurrentCreateWorkspaceStepFieldContracts']);

function main(): void {
  const { exported } = loadRuntimeHarness();
  testCreateWorkspaceContractConstants();
  testCreateWorkspaceDiagnosticCheckpointNormalization();
  testCurrentWizardStepFieldContracts(exported);
  console.log('[createWorkspaceDiagnostics.unit] all tests passed');
}

function testCreateWorkspaceDiagnosticCheckpointNormalization(): void {
  const prefix = 'failure-createWorkspaceBehavior-Create Workspace Experience Tests Should validate fields_';
  const checkpoint = sanitizeCreateWorkspaceCheckpoint(`${prefix}${'x'.repeat(220)}`);
  const differentCheckpoint = sanitizeCreateWorkspaceCheckpoint(`${prefix}${'y'.repeat(220)}`);
  assert.match(checkpoint, /^[a-z0-9][a-z0-9-]{0,199}$/);
  assert.ok(!checkpoint.includes('_'));
  assert.strictEqual(checkpoint, checkpoint.toLowerCase());
  assert.notStrictEqual(checkpoint, differentCheckpoint);
}

function testCreateWorkspaceContractConstants(): void {
  assert.strictEqual(supportedCustomCodeTarget, 'net10');
  assert.strictEqual(supportedCustomCodeDotNetVersionLabel, '.NET 10');
  assert.deepStrictEqual(
    [...logicAppExtensionRecommendations],
    ['ms-azuretools.vscode-azurelogicapps', 'ms-dotnettools.csharp', 'ms-dotnettools.csdevkit']
  );
  assert.deepStrictEqual([...functionAppExtensionRecommendations], ['ms-azuretools.vscode-azurefunctions', 'ms-dotnettools.csharp']);
  assert.ok(!logicAppExtensionRecommendations.includes('ms-azuretools.vscode-azurefunctions'));
  assert.ok(!functionAppExtensionRecommendations.includes('ms-azuretools.vscode-azurelogicapps'));
}

function loadRuntimeHarness(): { exported: Record<string, any> } {
  const selected = source.statements.filter(
    (node): node is ts.FunctionDeclaration => ts.isFunctionDeclaration(node) && runtimeFunctionNames.has(node.name?.text ?? '')
  );
  assert.strictEqual(selected.length, runtimeFunctionNames.size, 'Expected all create-workspace diagnostic functions to be extracted');

  const implementation = ts.transpileModule(selected.map((node) => `export ${node.getText(source)}`).join('\n'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;

  const exported: Record<string, any> = {};
  vm.runInNewContext(implementation, {
    exports: exported,
    requiredValue: (value: string | undefined) => {
      assert.ok(value, 'Expected test fixture to provide required create-workspace value');
      return value;
    },
  });

  return { exported };
}

function testCurrentWizardStepFieldContracts(exported: Record<string, any>): void {
  const standard = workspaceCreationCase('standard');
  const customCode = workspaceCreationCase('customCode');
  const rulesEngine = workspaceCreationCase('rulesEngine');
  const codeful = workspaceCreationCase('codeful');

  assert.deepStrictEqual(toPlainObject(exported.getCurrentCreateWorkspaceStepFieldContracts(standard)), [
    { labels: ['Logic App project name'], value: 'WeatherApp' },
    { labels: ['Workflow name'], value: 'WeatherWorkflow' },
  ]);
  assert.deepStrictEqual(toPlainObject(exported.getCurrentCreateWorkspaceStepFieldContracts(codeful)), [
    { labels: ['Logic App project name'], value: 'WeatherApp' },
    { labels: ['Workflow name'], value: 'WeatherWorkflow' },
  ]);
  assert.deepStrictEqual(toPlainObject(exported.getCurrentCreateWorkspaceStepFieldContracts(customCode)), [
    { labels: ['Custom code folder name', 'custom code folder', 'Code folder name', 'Folder name'], value: 'WeatherCode' },
    { labels: ['Function namespace', 'Namespace', 'namespace'], value: 'Contoso.Workflow' },
    { labels: ['Function name'], value: 'WeatherFunction' },
  ]);
  assert.deepStrictEqual(toPlainObject(exported.getCurrentCreateWorkspaceStepFieldContracts(rulesEngine)), [
    { labels: ['Rules engine folder name', 'rules engine folder', 'Folder name'], value: 'WeatherCode' },
    { labels: ['Function namespace', 'Namespace', 'namespace'], value: 'Contoso.Workflow' },
    { labels: ['Function name'], value: 'WeatherFunction' },
  ]);
}

function workspaceCreationCase(appType: string): Record<string, string | undefined> {
  return {
    label: `standard-${appType}`,
    appType,
    baseWorkflowType: appType === 'codeful' ? 'codeful' : 'codeless',
    additionalProject: appType === 'customCode' || appType === 'rulesEngine' ? appType : undefined,
    wsName: 'WeatherWorkspace',
    appName: 'WeatherApp',
    wfName: 'WeatherWorkflow',
    workflowType: 'Stateful',
    radioLabel: 'Codeless',
    functionFolderName: 'WeatherCode',
    functionNamespace: 'Contoso.Workflow',
    functionName: 'WeatherFunction',
  };
}

function toPlainObject<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

main();
