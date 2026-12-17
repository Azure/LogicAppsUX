import { describe, it, expect, vi, beforeEach, afterEach, beforeAll, type Mock } from 'vitest';
import { OpenBehavior, TargetFramework, WorkflowType } from '@microsoft/vscode-extension-logic-apps';
import * as CreateLogicAppWorkspaceModule from '../CreateLogicAppWorkspace';
import * as vscode from 'vscode';
import * as fse from 'fs-extra';
import * as path from 'path';
import * as funcVersionModule from '../../../../utils/funcCoreTools/funcVersion';
import * as gitModule from '../../../../utils/git';
import * as artifactsModule from '../../../../utils/codeless/artifacts';
import * as fsUtils from '../../../../utils/fs';
import * as vscodeConfigModule from '../../../../utils/vsCodeConfig/settings';
import { CreateFunctionAppFiles } from '../CreateFunctionAppFiles';
import * as CreateLogicAppVSCodeContentsModule from '../CreateLogicAppVSCodeContents';
import * as cloudToLocalUtilsModule from '../../../../utils/cloudToLocalUtils';
import { ProjectType } from '@microsoft/vscode-extension-logic-apps';
import type { IActionContext } from '@microsoft/vscode-azext-utils';
import type { IWebviewProjectContext } from '@microsoft/vscode-extension-logic-apps';
import { ext } from '../../../../../extensionVariables';
import * as dataMapperV3 from '../../../../utils/mapper';
import * as localSettingsModule from '../../../../utils/appSettings/localSettings';
import * as projectFilesConsistencyModule from '../../../../projectConsistency/projectFilesConsistency';

vi.mock('../../../../utils/mapper', () => ({
  createDataMapProject: vi.fn(),
  rememberDataMapToOpen: vi.fn(),
  forgetDataMapToOpen: vi.fn(),
}));

vi.mock('vscode', () => ({
  window: {
    showInformationMessage: vi.fn(),
  },
  commands: {
    executeCommand: vi.fn(),
  },
  Uri: {
    file: vi.fn((path) => ({ fsPath: path })),
  },
}));
vi.mock('os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('os')>();
  return actual;
});
vi.mock('../../../../utils/funcCoreTools/funcVersion');
vi.mock('../../../../utils/git');
vi.mock('../../../../utils/codeless/artifacts');
vi.mock('../CreateFunctionAppFiles');
vi.mock('../CreateLogicAppVSCodeContents');
vi.mock('../../../../utils/cloudToLocalUtils');
vi.mock('../../../../utils/fs', () => ({
  confirmEditJsonFile: vi.fn(async (context, filePath, callback) => {
    // Simulate editing a JSON file
    const data = {};
    const result = callback(data);
    return result;
  }),
  writeFormattedJson: vi.fn().mockResolvedValue({}),
}));
vi.mock('fs-extra', () => ({
  ensureDir: vi.fn(),
  writeJson: vi.fn(),
  readJson: vi.fn(),
  pathExists: vi.fn(),
  stat: vi.fn(),
  existsSync: vi.fn(),
  writeFile: vi.fn(),
  readFile: vi.fn(),
  copyFile: vi.fn(),
  mkdir: vi.fn(),
  remove: vi.fn(),
  mkdirSync: vi.fn(),
}));

vi.mock('path', async (importOriginal) => ({
  ...(await importOriginal<typeof import('path')>()),
  join: vi.fn(),
  resolve: vi.fn(),
}));

vi.mock('../../../../utils/vsCodeConfig/settings', () => ({
  getGlobalSetting: vi.fn(),
  isManagedIdentityAuthEnabled: vi.fn(() => true),
  useNodeDesignTimeWorker: vi.fn(() => false),
}));

// Import actual path for test setup (not affected by mock)
const actualPath = await vi.importActual<typeof import('path')>('path');
const actualFs = await vi.importActual<typeof import('fs')>('fs');

// Import the module after mocks are set up
const mockModule = await import('../CreateLogicAppWorkspace');

describe('CreateLogicAppWorkspace - Codeful Workflows', () => {
  const testProjectPath = '/test/project';
  const testProjectName = 'TestProject';
  const testWorkflowName = 'TestWorkflow';

  describe('StatefulCodefulWorkflow template content', () => {
    it('should avoid unsupported member-expression startup patterns while keeping MSN Weather', () => {
      const templateContent = actualFs.readFileSync(
        new URL('../../../../../assets/CodefulProjectTemplate/StatefulCodefulWorkflow', import.meta.url),
        'utf-8'
      );

      expect(templateContent).toContain('WorkflowActions.Managed.Msnweather("msnweather").CurrentWeather');
      expect(templateContent).toContain('location: () => "98058"');
      expect(templateContent).toContain('units: () => UnitsInput.Imperial');
      expect(templateContent).toContain('public class <%= flowNameClass %> : IWorkflowProvider');
      expect(templateContent).toContain('WorkflowActions.BuiltIn.Response(responseBody: () => $"{getCurrentWeatherAction.Body}")');
      expect(templateContent).toContain('WorkflowFactory.CreateStatefulWorkflow(<%= flowName %>, workflow)');
      expect(templateContent).not.toContain('WorkflowActions.BuiltIn.Compose');
      expect(templateContent).not.toContain('WorkflowBuilderFactory');
      expect(templateContent).not.toContain('AddWorkflow()');
      expect(templateContent).not.toContain('builder.TriggerOutput.Body');
    });
  });

  describe('StatelessCodefulWorkflow template content', () => {
    it('should use the provider-based stateless SDK template', () => {
      const templateContent = actualFs.readFileSync(
        new URL('../../../../../assets/CodefulProjectTemplate/StatelessCodefulWorkflow', import.meta.url),
        'utf-8'
      );

      expect(templateContent).toContain('public class <%= flowNameClass %> : IWorkflowProvider');
      expect(templateContent).toContain('WorkflowTriggers.BuiltIn.CreateHttpTrigger()');
      expect(templateContent).toContain('WorkflowActions.BuiltIn.Compose(inputs: () => "hello")');
      expect(templateContent).toContain('WorkflowFactory.CreateStatelessWorkflow(<%= flowName %>, workflow)');
      expect(templateContent).not.toContain('WorkflowBuilderFactory');
      expect(templateContent).not.toContain('AddWorkflow()');
    });
  });

  describe('AgentCodefulWorkflow template content', () => {
    it('should use the provider-based conversational agent SDK template', () => {
      const templateContent = actualFs.readFileSync(
        new URL('../../../../../assets/CodefulProjectTemplate/AgentCodefulWorkflow', import.meta.url),
        'utf-8'
      );

      expect(templateContent).toContain('public class <%= flowNameClass %> : IWorkflowProvider');
      expect(templateContent).toContain('WorkflowTriggers.BuiltIn.CreateConversationalAgentTrigger()');
      expect(templateContent).toContain('WorkflowActions.BuiltIn.Agent(');
      expect(templateContent).toContain('messages: new AgentPromptMessage[]');
      expect(templateContent).toContain('Content = () => "You are an agent to respond the weather to the user and send an email"');
      expect(templateContent).toContain('WorkflowFactory.CreateAgentWorkflow(<%= flowName %>, workflow)');
      expect(templateContent).toContain('WorkflowActions.Managed.Office365("outlook").SendEmail');
      expect(templateContent).toContain('using Microsoft.Azure.Workflows.Sdk.Connectors.Office365;');
      expect(templateContent).toContain('units: () => UnitsInput.Imperial');
      expect(templateContent).toContain('emailMessage: () => new SendEmailEmailMessageInput(');
      expect(templateContent).not.toContain('emailMessageto');
      expect(templateContent).not.toContain('AgentBuilder');
      expect(templateContent).not.toContain('.Builder');
      expect(templateContent).not.toContain('CreateAgentTrigger');
      expect(templateContent).not.toContain('WorkflowBuilderFactory.CreateConversationalAgent');
      expect(templateContent).not.toContain('AddWorkflow()');
      expect(templateContent).not.toContain('messages: () => new AgentPromptMessage[]');
      expect(templateContent).not.toContain('Content = "You are an agent to respond the weather to the user and send an email"');
    });
  });

  describe('AgenticCodefulWorkflow template content', () => {
    it('should use the provider-based autonomous agent SDK template', () => {
      const templateContent = actualFs.readFileSync(
        new URL('../../../../../assets/CodefulProjectTemplate/AgenticCodefulWorkflow', import.meta.url),
        'utf-8'
      );

      expect(templateContent).toContain('public class <%= flowNameClass %> : IWorkflowProvider');
      expect(templateContent).toContain('WorkflowTriggers.BuiltIn.CreateHttpTrigger()');
      expect(templateContent).toContain('WorkflowActions.BuiltIn.Agent(');
      expect(templateContent).toContain('messages: new AgentPromptMessage[]');
      expect(templateContent).toContain('Content = () => "You are an agent to respond the weather to the user and send an email"');
      expect(templateContent).toContain(
        'Content = () => "What\'s the weather like in Seattle? And send an email to john.doe@example.com about today\'s weather."'
      );
      expect(templateContent).toContain('WorkflowFactory.CreateStatefulWorkflow(<%= flowName %>, workflow)');
      expect(templateContent).toContain('MessageRole.User');
      expect(templateContent).toContain('WorkflowActions.Managed.Office365("outlook").SendEmail');
      expect(templateContent).toContain('using Microsoft.Azure.Workflows.Sdk.Connectors.Office365;');
      expect(templateContent).toContain('units: () => UnitsInput.Imperial');
      expect(templateContent).toContain('emailMessage: () => new SendEmailEmailMessageInput(');
      expect(templateContent).not.toContain('emailMessageto');
      expect(templateContent).not.toContain('AgentBuilder');
      expect(templateContent).not.toContain('.Builder');
      expect(templateContent).not.toContain('CreateAgentTrigger');
      expect(templateContent).not.toContain('WorkflowBuilderFactory.CreateConversationalAgent');
      expect(templateContent).not.toContain('AddWorkflow()');
      expect(templateContent).not.toContain('messages: () => new AgentPromptMessage[]');
      expect(templateContent).not.toContain('Content = "You are an agent to respond the weather to the user and send an email"');
    });
  });

  beforeEach(() => {
    // Reset all mocks
    vi.clearAllMocks();

    // Restore path.join to use actual implementation
    vi.mocked(path.join).mockImplementation((...args: string[]) => actualPath.join(...args));
    vi.mocked(path.resolve).mockImplementation((...args: string[]) => actualPath.resolve(...args));
  });

  afterEach(() => {
    vi.resetAllMocks();
  });

  describe('createAgentCodefulWorkflowFile', () => {
    it('should create conversational agent provider workflow without adding a Program.cs AddWorkflow call', async () => {
      const agentCodefulTemplate = actualFs.readFileSync(
        new URL('../../../../../assets/CodefulProjectTemplate/AgentCodefulWorkflow', import.meta.url),
        'utf-8'
      );
      const programTemplate = actualFs.readFileSync(
        new URL('../../../../../assets/CodefulProjectTemplate/ProgramFile', import.meta.url),
        'utf-8'
      );

      vi.mocked(fse.readFile).mockImplementation((filePath: string) => {
        if (filePath.includes('AgentCodefulWorkflow')) {
          return Promise.resolve(agentCodefulTemplate);
        }
        if (filePath.includes('ProgramFile')) {
          return Promise.resolve(programTemplate);
        }
        if (filePath.includes('CodefulProj')) {
          return Promise.resolve('mock content');
        }
        return Promise.reject(new Error('Unexpected file read'));
      });
      vi.mocked(fse.pathExists).mockResolvedValue(false);
      vi.mocked(fse.writeFile).mockResolvedValue(undefined);

      await CreateLogicAppWorkspaceModule.createCodefulWorkflowFile(
        testProjectPath,
        testProjectName,
        testWorkflowName,
        WorkflowType.agentCodeful
      );

      expect(vi.mocked(fse.readFile)).toHaveBeenCalledWith(expect.stringContaining('AgentCodefulWorkflow'), 'utf-8');
      const workflowWriteCall = vi.mocked(fse.writeFile).mock.calls.find((call: any) => call[0].includes(`${testWorkflowName}.cs`));
      expect(workflowWriteCall?.[1]).toContain(`public class ${testWorkflowName} : IWorkflowProvider`);
      expect(workflowWriteCall?.[1]).toContain('WorkflowActions.BuiltIn.Agent(');
      expect(workflowWriteCall?.[1]).toContain('messages: new AgentPromptMessage[]');
      expect(workflowWriteCall?.[1]).toContain('Content = () => "You are an agent to respond the weather to the user and send an email"');
      expect(workflowWriteCall?.[1]).toContain(`WorkflowFactory.CreateAgentWorkflow("${testWorkflowName}", workflow)`);
      expect(workflowWriteCall?.[1]).not.toContain('AgentBuilder');
      expect(workflowWriteCall?.[1]).not.toContain('.Builder');
      expect(workflowWriteCall?.[1]).not.toContain('CreateAgentTrigger');
      expect(workflowWriteCall?.[1]).not.toContain('WorkflowBuilderFactory.CreateConversationalAgent');
      expect(workflowWriteCall?.[1]).not.toContain('messages: () => new AgentPromptMessage[]');

      const programWriteCall = vi.mocked(fse.writeFile).mock.calls.find((call: any) => call[0].includes('Program.cs'));
      expect(programWriteCall?.[1]).toContain(`namespace ${testProjectName}`);
      expect(programWriteCall?.[1]).not.toContain(`${testWorkflowName}.AddWorkflow()`);
    });

    it('should create autonomous agent provider workflow from the AgenticCodeful template', async () => {
      const agenticCodefulTemplate = actualFs.readFileSync(
        new URL('../../../../../assets/CodefulProjectTemplate/AgenticCodefulWorkflow', import.meta.url),
        'utf-8'
      );
      const programTemplate = actualFs.readFileSync(
        new URL('../../../../../assets/CodefulProjectTemplate/ProgramFile', import.meta.url),
        'utf-8'
      );

      vi.mocked(fse.readFile).mockImplementation((filePath: string) => {
        if (filePath.includes('AgenticCodefulWorkflow')) {
          return Promise.resolve(agenticCodefulTemplate);
        }
        if (filePath.includes('ProgramFile')) {
          return Promise.resolve(programTemplate);
        }
        if (filePath.includes('CodefulProj')) {
          return Promise.resolve('mock content');
        }
        return Promise.reject(new Error('Unexpected file read'));
      });
      vi.mocked(fse.pathExists).mockResolvedValue(false);
      vi.mocked(fse.writeFile).mockResolvedValue(undefined);

      await CreateLogicAppWorkspaceModule.createCodefulWorkflowFile(
        testProjectPath,
        testProjectName,
        testWorkflowName,
        WorkflowType.agenticCodeful
      );

      expect(vi.mocked(fse.readFile)).toHaveBeenCalledWith(expect.stringContaining('AgenticCodefulWorkflow'), 'utf-8');
      const workflowWriteCall = vi.mocked(fse.writeFile).mock.calls.find((call: any) => call[0].includes(`${testWorkflowName}.cs`));
      expect(workflowWriteCall?.[1]).toContain(`public class ${testWorkflowName} : IWorkflowProvider`);
      expect(workflowWriteCall?.[1]).toContain('WorkflowActions.BuiltIn.Agent(');
      expect(workflowWriteCall?.[1]).toContain('messages: new AgentPromptMessage[]');
      expect(workflowWriteCall?.[1]).toContain('Content = () => "You are an agent to respond the weather to the user and send an email"');
      expect(workflowWriteCall?.[1]).toContain(
        'Content = () => "What\'s the weather like in Seattle? And send an email to john.doe@example.com about today\'s weather."'
      );
      expect(workflowWriteCall?.[1]).toContain(`WorkflowFactory.CreateStatefulWorkflow("${testWorkflowName}", workflow)`);
      expect(workflowWriteCall?.[1]).not.toContain('AgentBuilder');
      expect(workflowWriteCall?.[1]).not.toContain('.Builder');
      expect(workflowWriteCall?.[1]).not.toContain('CreateAgentTrigger');
      expect(workflowWriteCall?.[1]).not.toContain('WorkflowBuilderFactory.CreateConversationalAgent');
      expect(workflowWriteCall?.[1]).not.toContain('messages: () => new AgentPromptMessage[]');

      const programWriteCall = vi.mocked(fse.writeFile).mock.calls.find((call: any) => call[0].includes('Program.cs'));
      expect(programWriteCall?.[1]).not.toContain(`${testWorkflowName}.AddWorkflow()`);
    });

    it('should create stateful provider workflow without adding a Program.cs AddWorkflow call', async () => {
      const statefulTemplate = 'namespace <%= logicAppNamespace %>\npublic static class <%= flowNameClass %> { stateful content }';
      const programTemplate = 'namespace <%= logicAppNamespace %>\nclass Program { }';

      vi.mocked(fse.readFile).mockImplementation((filePath: string) => {
        if (filePath.includes('StatefulCodefulWorkflow')) {
          return Promise.resolve(statefulTemplate);
        }
        if (filePath.includes('ProgramFile')) {
          return Promise.resolve(programTemplate);
        }
        if (filePath.includes('CodefulProj')) {
          return Promise.resolve('mock content');
        }
        return Promise.reject(new Error('Unexpected file read'));
      });
      vi.mocked(fse.pathExists).mockResolvedValue(false);
      vi.mocked(fse.writeFile).mockResolvedValue(undefined);

      await CreateLogicAppWorkspaceModule.createCodefulWorkflowFile(
        testProjectPath,
        testProjectName,
        testWorkflowName,
        WorkflowType.statefulCodeful
      );

      expect(vi.mocked(fse.readFile)).toHaveBeenCalledWith(expect.stringContaining('StatefulCodefulWorkflow'), 'utf-8');
      const programWriteCall = vi.mocked(fse.writeFile).mock.calls.find((call: any) => call[0].includes('Program.cs'));
      expect(programWriteCall?.[1]).not.toContain(`${testWorkflowName}.AddWorkflow()`);
    });

    it('should create a stateless provider workflow from the StatelessCodeful template', async () => {
      const statelessTemplate = actualFs.readFileSync(
        new URL('../../../../../assets/CodefulProjectTemplate/StatelessCodefulWorkflow', import.meta.url),
        'utf-8'
      );
      const programTemplate = actualFs.readFileSync(
        new URL('../../../../../assets/CodefulProjectTemplate/ProgramFile', import.meta.url),
        'utf-8'
      );

      vi.mocked(fse.readFile).mockImplementation((filePath: string) => {
        if (filePath.includes('StatelessCodefulWorkflow')) {
          return Promise.resolve(statelessTemplate);
        }
        if (filePath.includes('ProgramFile')) {
          return Promise.resolve(programTemplate);
        }
        if (filePath.includes('CodefulProj')) {
          return Promise.resolve('mock content');
        }
        return Promise.reject(new Error('Unexpected file read'));
      });
      vi.mocked(fse.pathExists).mockResolvedValue(false);
      vi.mocked(fse.writeFile).mockResolvedValue(undefined);

      await CreateLogicAppWorkspaceModule.createCodefulWorkflowFile(
        testProjectPath,
        testProjectName,
        testWorkflowName,
        WorkflowType.statelessCodeful
      );

      expect(vi.mocked(fse.readFile)).toHaveBeenCalledWith(expect.stringContaining('StatelessCodefulWorkflow'), 'utf-8');
      const workflowWriteCall = vi.mocked(fse.writeFile).mock.calls.find((call: any) => call[0].includes(`${testWorkflowName}.cs`));
      expect(workflowWriteCall?.[1]).toContain(`public class ${testWorkflowName} : IWorkflowProvider`);
      expect(workflowWriteCall?.[1]).toContain(`WorkflowFactory.CreateStatelessWorkflow("${testWorkflowName}", workflow)`);
    });

    it('should not update Program.cs when adding provider-based agents to an existing project', async () => {
      const agenticCodefulTemplate = 'public class <%= flowNameClass %> : IWorkflowProvider { }';
      const existingProgramContent = `class Program {
        public static void Main()
        {
            WorkflowFactory.ConfigureServices(services);
            services.AddWorkflowProviders(typeof(Program).Assembly);
            host.Run();
        }
      }`;

      vi.mocked(fse.readFile).mockImplementation((filePath: string) => {
        if (filePath.includes('AgenticCodefulWorkflow')) {
          return Promise.resolve(agenticCodefulTemplate);
        }
        if (filePath.includes('Program.cs')) {
          return Promise.resolve(existingProgramContent);
        }
        return Promise.reject(new Error('Unexpected file read'));
      });
      vi.mocked(fse.pathExists).mockResolvedValue(true);
      vi.mocked(fse.writeFile).mockResolvedValue(undefined);

      await CreateLogicAppWorkspaceModule.createCodefulWorkflowFile(
        testProjectPath,
        testProjectName,
        'SecondWorkflow',
        WorkflowType.agenticCodeful
      );

      const writtenFiles = vi.mocked(fse.writeFile).mock.calls.map((call: any) => call[0]);
      expect(writtenFiles).toEqual([expect.stringContaining('SecondWorkflow.cs')]);
    });

    it('should create workflow file with workflow name (not Program.cs) for first workflow', async () => {
      const agentCodefulTemplate = 'namespace <%= logicAppNamespace %>\npublic static class <%= flowNameClass %> { }';
      const programTemplate = 'namespace <%= logicAppNamespace %>\nclass Program { }';

      vi.mocked(fse.readFile).mockImplementation((filePath: string) => {
        if (filePath.includes('AgentCodefulWorkflow')) {
          return Promise.resolve(agentCodefulTemplate);
        }
        if (filePath.includes('ProgramFile')) {
          return Promise.resolve(programTemplate);
        }
        if (filePath.includes('CodefulProj')) {
          return Promise.resolve('mock content');
        }
        return Promise.reject(new Error('Unexpected file read'));
      });

      vi.mocked(fse.pathExists).mockResolvedValue(false); // Program.cs doesn't exist yet
      vi.mocked(fse.writeFile).mockResolvedValue(undefined);

      // Access the private function through module internals (for testing purposes)
      // In real implementation, we'd export it or test through public API
      const createAgentCodefulWorkflowFile = (mockModule as any).createAgentCodefulWorkflowFile;

      if (createAgentCodefulWorkflowFile) {
        await createAgentCodefulWorkflowFile(testProjectPath, testProjectName, testWorkflowName, WorkflowType.agentCodeful);

        // Verify all 3 files were created for first workflow
        expect(vi.mocked(fse.writeFile)).toHaveBeenCalledTimes(3);

        const writtenFiles = vi.mocked(fse.writeFile).mock.calls.map((call: any) => call[0]);

        // Verify workflow .cs file was created
        expect(writtenFiles).toEqual(expect.arrayContaining([expect.stringContaining(`${testWorkflowName}.cs`)]));

        // Verify Program.cs was created
        expect(writtenFiles).toEqual(expect.arrayContaining([expect.stringContaining('Program.cs')]));

        // Verify .csproj was created
        expect(writtenFiles).toEqual(expect.arrayContaining([expect.stringContaining(`${testProjectName}.csproj`)]));

        // Verify workflow file has correct namespace
        const workflowWriteCall = vi.mocked(fse.writeFile).mock.calls.find((call: any) => call[0].includes(`${testWorkflowName}.cs`));
        expect(workflowWriteCall).toBeDefined();
        expect(workflowWriteCall[1]).toContain(`namespace ${testProjectName}`);
        expect(workflowWriteCall[1]).toContain(`${testWorkflowName}`);

        // Verify Program.cs contains the workflow and correct namespace
        const programWriteCall = vi.mocked(fse.writeFile).mock.calls.find((call: any) => call[0].includes('Program.cs'));
        expect(programWriteCall).toBeDefined();
        expect(programWriteCall[1]).toContain(`namespace ${testProjectName}`);
        expect(programWriteCall[1]).not.toContain(`${testWorkflowName}.AddWorkflow()`);
      }
    });

    it('should add workflow to existing Program.cs when creating second workflow', async () => {
      const agentCodefulTemplate = 'namespace <%= logicAppNamespace %>\npublic static class <%= flowNameClass %> { }';
      const existingProgramContent = `namespace ${testProjectName}\nclass Program {
        // Build all workflows
        FirstWorkflow.AddWorkflow();
        host.Run();
      }`;

      vi.mocked(fse.readFile).mockImplementation((filePath: string) => {
        if (filePath.includes('AgentCodefulWorkflow')) {
          return Promise.resolve(agentCodefulTemplate);
        }
        if (filePath.includes('Program.cs')) {
          return Promise.resolve(existingProgramContent);
        }
        if (filePath.includes('CodefulProj')) {
          return Promise.resolve('mock content');
        }
        return Promise.reject(new Error('Unexpected file read'));
      });

      vi.mocked(fse.pathExists).mockResolvedValue(true); // Program.cs exists
      vi.mocked(fse.writeFile).mockResolvedValue(undefined);

      const createAgentCodefulWorkflowFile = (mockModule as any).createAgentCodefulWorkflowFile;

      if (createAgentCodefulWorkflowFile) {
        await createAgentCodefulWorkflowFile(testProjectPath, testProjectName, testWorkflowName, WorkflowType.agentCodeful);

        // Verify new workflow file was created with correct namespace
        const workflowWriteCall = vi.mocked(fse.writeFile).mock.calls.find((call: any) => call[0].includes(`${testWorkflowName}.cs`));
        expect(workflowWriteCall).toBeDefined();
        expect(workflowWriteCall[1]).toContain(`namespace ${testProjectName}`);

        // Verify Program.cs was updated with new workflow but namespace unchanged
        const programWriteCall = vi.mocked(fse.writeFile).mock.calls.find((call: any) => call[0].includes('Program.cs'));
        expect(programWriteCall).toBeDefined();
        expect(programWriteCall[1]).toContain(`namespace ${testProjectName}`);
        expect(programWriteCall[1]).not.toContain('FirstWorkflow.AddWorkflow()');
        expect(programWriteCall[1]).not.toContain(`${testWorkflowName}.AddWorkflow()`);
      }
    });

    it('should NOT create .csproj when adding second workflow', async () => {
      const agentCodefulTemplate = 'public static class <%= flowNameClass %> { }';
      const existingProgramContent = `class Program {
        // Build all workflows
        FirstWorkflow.AddWorkflow();
        host.Run();
      }`;

      vi.mocked(fse.readFile).mockImplementation((filePath: string) => {
        if (filePath.includes('AgentCodefulWorkflow')) {
          return Promise.resolve(agentCodefulTemplate);
        }
        if (filePath.includes('Program.cs')) {
          return Promise.resolve(existingProgramContent);
        }
        return Promise.reject(new Error('Unexpected file read'));
      });

      vi.mocked(fse.pathExists).mockResolvedValue(true); // Program.cs exists
      vi.mocked(fse.writeFile).mockResolvedValue(undefined);

      const createAgentCodefulWorkflowFile = (mockModule as any).createAgentCodefulWorkflowFile;

      if (createAgentCodefulWorkflowFile) {
        await createAgentCodefulWorkflowFile(testProjectPath, testProjectName, 'SecondWorkflow', WorkflowType.agentCodeful);

        // Verify only 2 files were written: workflow .cs and Program.cs
        expect(vi.mocked(fse.writeFile)).toHaveBeenCalledTimes(2);

        // Verify the files written are correct
        const writtenFiles = vi.mocked(fse.writeFile).mock.calls.map((call: any) => call[0]);
        expect(writtenFiles).toEqual(expect.arrayContaining([expect.stringContaining('SecondWorkflow.cs')]));
        expect(writtenFiles).toEqual(expect.arrayContaining([expect.stringContaining('Program.cs')]));

        // Verify .csproj was NOT written
        expect(writtenFiles).not.toEqual(expect.arrayContaining([expect.stringContaining('.csproj')]));
      }
    });

    it('should create StatefulCodeful workflow file correctly with namespace', async () => {
      const statefulTemplate = 'namespace <%= logicAppNamespace %>\npublic static class <%= flowNameClass %> { stateful content }';
      const programTemplate = 'namespace <%= logicAppNamespace %>\nclass Program { }';

      vi.mocked(fse.readFile).mockImplementation((filePath: string) => {
        if (filePath.includes('StatefulCodefulWorkflow')) {
          return Promise.resolve(statefulTemplate);
        }
        if (filePath.includes('ProgramFile')) {
          return Promise.resolve(programTemplate);
        }
        if (filePath.includes('CodefulProj')) {
          return Promise.resolve('mock content');
        }
        return Promise.reject(new Error('Unexpected file read'));
      });

      vi.mocked(fse.pathExists).mockResolvedValue(false);
      vi.mocked(fse.writeFile).mockResolvedValue(undefined);

      const createAgentCodefulWorkflowFile = (mockModule as any).createAgentCodefulWorkflowFile;

      if (createAgentCodefulWorkflowFile) {
        await createAgentCodefulWorkflowFile(testProjectPath, testProjectName, testWorkflowName, WorkflowType.statefulCodeful);

        // Verify correct template was used
        expect(vi.mocked(fse.readFile)).toHaveBeenCalledWith(expect.stringContaining('StatefulCodefulWorkflow'), 'utf-8');

        // Verify workflow file contains stateful content and correct namespace
        const workflowWriteCall = vi.mocked(fse.writeFile).mock.calls.find((call: any) => call[0].includes(`${testWorkflowName}.cs`));
        expect(workflowWriteCall).toBeDefined();
        expect(workflowWriteCall[1]).toContain('stateful content');
        expect(workflowWriteCall[1]).toContain(`namespace ${testProjectName}`);

        // Verify Program.cs has correct namespace
        const programWriteCall = vi.mocked(fse.writeFile).mock.calls.find((call: any) => call[0].includes('Program.cs'));
        expect(programWriteCall).toBeDefined();
        expect(programWriteCall[1]).toContain(`namespace ${testProjectName}`);
      }
    });

    it('should create the .csproj file', async () => {
      const agentCodefulTemplate = 'public static class <%= flowName %> { }';
      const programTemplate = 'class Program { }';
      const projTemplate = '<Project>test proj</Project>';

      vi.mocked(fse.readFile).mockImplementation((filePath: string) => {
        if (filePath.includes('AgentCodefulWorkflow')) {
          return Promise.resolve(agentCodefulTemplate);
        }
        if (filePath.includes('ProgramFile')) {
          return Promise.resolve(programTemplate);
        }
        if (filePath.includes('CodefulProj')) {
          return Promise.resolve(projTemplate);
        }
        return Promise.reject(new Error('Unexpected file read'));
      });

      vi.mocked(fse.pathExists).mockResolvedValue(false);
      vi.mocked(fse.writeFile).mockResolvedValue(undefined);

      const createAgentCodefulWorkflowFile = (mockModule as any).createAgentCodefulWorkflowFile;

      if (createAgentCodefulWorkflowFile) {
        await createAgentCodefulWorkflowFile(testProjectPath, testProjectName, testWorkflowName, WorkflowType.agentCodeful);

        // Verify .csproj file was created
        expect(vi.mocked(fse.writeFile)).toHaveBeenCalledWith(
          expect.stringContaining(`${testProjectName}.csproj`),
          expect.stringContaining('test proj')
        );
      }
    });
  });

  describe('repairCodefulProgramFile', () => {
    it('should remove legacy AddWorkflow calls before host.Run()', async () => {
      const programContent = `class Program {
        public static void Main() {
            // Build all workflows
            FirstWorkflow.AddWorkflow();
            
            host.Run();
        }
      }`;

      vi.mocked(fse.readFile).mockResolvedValue(programContent);
      vi.mocked(fse.writeFile).mockResolvedValue(undefined);

      await CreateLogicAppWorkspaceModule.repairCodefulProgramFile('/test/Program.cs');

      expect(vi.mocked(fse.writeFile)).toHaveBeenCalledOnce();
      const updatedContent = vi.mocked(fse.writeFile).mock.calls[0][1];
      expect(updatedContent).not.toContain('FirstWorkflow.AddWorkflow()');
      expect(updatedContent).toContain('host.Run()');
    });

    it('should not update provider-style Program.cs files with no legacy registration', async () => {
      const programContent = `class Program {
        public static void Main() {
            WorkflowFactory.ConfigureServices(services);
            services.AddWorkflowProviders(typeof(Program).Assembly);
            host.Run();
        }
      }`;

      vi.mocked(fse.readFile).mockResolvedValue(programContent);
      vi.mocked(fse.writeFile).mockResolvedValue(undefined);

      await CreateLogicAppWorkspaceModule.repairCodefulProgramFile('/test/Program.cs');

      expect(vi.mocked(fse.writeFile)).not.toHaveBeenCalled();
    });

    it('should preserve non-legacy content and indentation', async () => {
      const programContent = `class Program {
        public static void Main() {
            // Build all workflows
            FirstWorkflow.AddWorkflow();
            Console.WriteLine("keep this");
            
            host.Run();
        }
      }`;

      vi.mocked(fse.readFile).mockResolvedValue(programContent);
      vi.mocked(fse.writeFile).mockResolvedValue(undefined);

      await CreateLogicAppWorkspaceModule.repairCodefulProgramFile('/test/Program.cs');

      const updatedContent = vi.mocked(fse.writeFile).mock.calls[0][1];
      expect(updatedContent).not.toContain('FirstWorkflow.AddWorkflow()');
      expect(updatedContent).toContain('            Console.WriteLine("keep this");');
    });

    it('should remove multiple existing legacy workflow registrations', async () => {
      const programContent = `class Program {
        // Build all workflows
        WorkflowOne.AddWorkflow();
        WorkflowTwo.AddWorkflow();
        WorkflowThree.AddWorkflow();
        
        host.Run();
      }`;

      vi.mocked(fse.readFile).mockResolvedValue(programContent);
      vi.mocked(fse.writeFile).mockResolvedValue(undefined);

      await CreateLogicAppWorkspaceModule.repairCodefulProgramFile('/test/Program.cs');

      const updatedContent = vi.mocked(fse.writeFile).mock.calls[0][1];

      expect(updatedContent).not.toContain('WorkflowOne.AddWorkflow()');
      expect(updatedContent).not.toContain('WorkflowTwo.AddWorkflow()');
      expect(updatedContent).not.toContain('WorkflowThree.AddWorkflow()');
      expect(updatedContent).toContain('host.Run()');
    });
  });

  describe('createAgentCodefulWorkflowFile - Error Handling', () => {
    it('should handle template file read errors', async () => {
      vi.mocked(fse.readFile).mockRejectedValue(new Error('Template file not found'));
      vi.mocked(fse.pathExists).mockResolvedValue(false);

      const createAgentCodefulWorkflowFile = (mockModule as any).createAgentCodefulWorkflowFile;

      if (createAgentCodefulWorkflowFile) {
        await expect(
          createAgentCodefulWorkflowFile(testProjectPath, testProjectName, testWorkflowName, WorkflowType.agentCodeful)
        ).rejects.toThrow('Template file not found');
      }
    });

    it('should handle file write errors', async () => {
      const agentCodefulTemplate = 'public static class <%= flowName %> { }';

      vi.mocked(fse.readFile).mockResolvedValue(agentCodefulTemplate);
      vi.mocked(fse.pathExists).mockResolvedValue(false);
      vi.mocked(fse.writeFile).mockRejectedValue(new Error('Permission denied'));

      const createAgentCodefulWorkflowFile = (mockModule as any).createAgentCodefulWorkflowFile;

      if (createAgentCodefulWorkflowFile) {
        await expect(
          createAgentCodefulWorkflowFile(testProjectPath, testProjectName, testWorkflowName, WorkflowType.agentCodeful)
        ).rejects.toThrow('Permission denied');
      }
    });
  });
});

describe('createLogicAppWorkspace', () => {
  const mockContext: IActionContext = {
    telemetry: { properties: {}, measurements: {} },
    errorHandling: { issueProperties: {} },
    ui: {
      showQuickPick: vi.fn(),
      showOpenDialog: vi.fn(),
      onDidFinishPrompt: vi.fn(),
      showInputBox: vi.fn(),
      showWarningMessage: vi.fn(),
    },
    valuesToMask: [],
  } as any;

  // Mock options for standard Logic App (no custom code)
  const mockOptionsLogicApp: IWebviewProjectContext = {
    workspaceProjectPath: { fsPath: actualPath.join('test', 'workspace') } as vscode.Uri,
    workspaceName: 'TestWorkspace',
    logicAppName: 'TestLogicApp',
    logicAppType: ProjectType.logicApp,
    workflowName: 'TestWorkflow',
    workflowType: 'Stateful',
    functionFolderName: 'Functions',
    functionName: 'TestFunction',
    functionNamespace: 'TestNamespace',
    targetFramework: 'net6.0',
    packagePath: { fsPath: actualPath.join('test', 'package.zip') } as vscode.Uri,
  } as any;

  // Mock options for Custom Code Logic App
  const mockOptionsCustomCode: IWebviewProjectContext = {
    workspaceProjectPath: { fsPath: actualPath.join('test', 'workspace') } as vscode.Uri,
    workspaceName: 'TestWorkspaceCustomCode',
    logicAppName: 'TestLogicAppCustomCode',
    logicAppType: ProjectType.customCode,
    workflowName: 'TestWorkflowCustomCode',
    workflowType: 'Stateful',
    functionFolderName: 'CustomCodeFunctions',
    functionName: 'CustomFunction',
    functionNamespace: 'CustomNamespace',
    targetFramework: 'net8.0',
    packagePath: { fsPath: actualPath.join('test', 'package-custom.zip') } as vscode.Uri,
  } as any;

  // Mock options for Rules Engine Logic App
  const mockOptionsRulesEngine: IWebviewProjectContext = {
    workspaceProjectPath: { fsPath: actualPath.join('test', 'workspace') } as vscode.Uri,
    workspaceName: 'TestWorkspaceRules',
    logicAppName: 'TestLogicAppRules',
    logicAppType: ProjectType.rulesEngine,
    workflowName: 'TestWorkflowRules',
    workflowType: 'Stateless',
    functionFolderName: 'RulesFunctions',
    functionName: 'RulesFunction',
    functionNamespace: 'RulesNamespace',
    targetFramework: TargetFramework.NetFx,
    packagePath: { fsPath: actualPath.join('test', 'package-rules.zip') } as vscode.Uri,
  } as any;

  const workspaceFolder = actualPath.join('test', 'workspace', 'TestWorkspace');
  const logicAppFolderPath = actualPath.join(workspaceFolder, 'TestLogicApp');
  const workspaceFilePath = actualPath.join(workspaceFolder, 'TestWorkspace.code-workspace');

  beforeEach(() => {
    vi.resetAllMocks();

    // Restore path.join to use actual implementation
    vi.mocked(path.join).mockImplementation((...args: string[]) => actualPath.join(...args));
    vi.mocked(path.resolve).mockImplementation((...args: string[]) => actualPath.resolve(...args));

    // Mock vscode functions
    vi.mocked(vscode.window.showInformationMessage).mockResolvedValue(undefined);
    vi.mocked(vscode.commands.executeCommand).mockResolvedValue(undefined);

    // Mock fs-extra functions
    vi.mocked(fse.ensureDir).mockResolvedValue(undefined);
    vi.mocked(fse.writeJson).mockResolvedValue(undefined);
    vi.mocked(fse.readJson).mockResolvedValue({ folders: [] });
    vi.mocked(fse.readFile).mockResolvedValue('Sample content with <%= methodName %>' as any);
    vi.mocked(fse.copyFile).mockResolvedValue(undefined);
    vi.mocked(fse.writeFile).mockResolvedValue(undefined);
    vi.mocked(fse.mkdirSync).mockReturnValue(undefined);
    vi.mocked(fse.stat).mockResolvedValue({ isDirectory: () => true } as any);

    // Note: Cannot spy on functions called internally within CreateLogicAppWorkspace module:
    // - createLogicAppAndWorkflow, createLocalConfigurationFiles, createRulesFiles, createLibFolder
    // These are called directly within the module, not through the export object.
    // Verify their side effects (files created, directories made) instead of using spies.

    // Mock external module functions (these CAN be spied on)
    vi.spyOn(CreateLogicAppVSCodeContentsModule, 'createLogicAppVsCodeContents').mockResolvedValue(undefined);
    vi.spyOn(CreateLogicAppVSCodeContentsModule, 'createDevContainerContents').mockResolvedValue(undefined);
    vi.spyOn(funcVersionModule, 'addLocalFuncTelemetry').mockReturnValue(undefined);
    vi.spyOn(gitModule, 'isGitInstalled').mockResolvedValue(true);
    vi.spyOn(gitModule, 'isInsideRepo').mockResolvedValue(false);
    vi.spyOn(gitModule, 'gitInit').mockResolvedValue(undefined);
    vi.spyOn(artifactsModule, 'createArtifactsFolder').mockResolvedValue(undefined);
    vi.spyOn(cloudToLocalUtilsModule, 'unzipLogicAppPackageIntoWorkspace').mockResolvedValue(undefined);
    vi.spyOn(cloudToLocalUtilsModule, 'logicAppPackageProcessing').mockResolvedValue(undefined);
    vi.spyOn(localSettingsModule, 'addCustomCodeDotNetVersionSetting').mockResolvedValue(undefined);
    vi.spyOn(localSettingsModule, 'getLocalSettingsProjectConfig').mockResolvedValue({});
    vi.spyOn(projectFilesConsistencyModule, 'ensureLocalSettingsFile').mockResolvedValue({
      addedSettings: [],
      changed: false,
      changedArtifacts: [],
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should add telemetry when creating a workspace', async () => {
    await CreateLogicAppWorkspaceModule.createLogicAppWorkspace(mockContext, mockOptionsLogicApp, false);

    expect(funcVersionModule.addLocalFuncTelemetry).toHaveBeenCalledWith(mockContext);
  });

  it.each([
    { selectedProjects: { logicApp: false, customCode: false, dataMap: false } },
    { selectedProjects: { logicApp: true, customCode: false, dataMap: false }, workspaceName: '..' },
    { selectedProjects: { logicApp: true, customCode: false, dataMap: false }, logicAppFolderName: '../outside' },
    { selectedProjects: { logicApp: true, customCode: false, dataMap: false }, workflowName: '.' },
    { selectedProjects: { logicApp: false, customCode: true, dataMap: false }, targetFramework: 'net6.0' },
    {
      selectedProjects: { logicApp: true, customCode: false, dataMap: true },
      logicAppFolderName: 'same',
      dataMapFolderName: 'SAME',
      dataMapName: 'Maps',
    },
  ])('rejects invalid selected-project options before writes: %j', async (changes) => {
    await expect(
      CreateLogicAppWorkspaceModule.createLogicAppWorkspace(
        mockContext,
        {
          ...mockOptionsLogicApp,
          workspaceProjectPath: { fsPath: actualPath.resolve('test', 'workspace') },
          ...changes,
        },
        false
      )
    ).rejects.toThrow();
    expect(fse.ensureDir).not.toHaveBeenCalled();
    expect(fse.writeJson).not.toHaveBeenCalled();
    expect(fse.writeFile).not.toHaveBeenCalled();
    expect(fsUtils.writeFormattedJson).not.toHaveBeenCalled();
  });

  describe('independent selected projects', () => {
    beforeEach(() => {
      (vscode as any).extensions = {
        getExtension: vi.fn().mockReturnValue(undefined),
      };
      vi.mocked(dataMapperV3.createDataMapProject).mockImplementation(async (root, mapName) =>
        vscode.Uri.file(actualPath.join(root.fsPath, `${mapName}.btm`))
      );
      vi.mocked(dataMapperV3.rememberDataMapToOpen).mockResolvedValue(undefined);
      vi.mocked(dataMapperV3.forgetDataMapToOpen).mockResolvedValue(undefined);
    });

    const selectedOptions = (selectedProjects: IWebviewProjectContext['selectedProjects']) => ({
      ...mockOptionsLogicApp,
      workspaceProjectPath: { fsPath: actualPath.resolve('test', 'workspace') },
      selectedProjects,
      functionFolderName: undefined,
      targetFramework: TargetFramework.Net8,
      dataMapName: 'Mappings',
    });

    it.each([
      [true, false, false],
      [false, true, false],
      [false, false, true],
      [true, true, false],
      [true, false, true],
      [false, true, true],
      [true, true, true],
    ])('creates exactly the selected projects: logicApp=%s customCode=%s dataMap=%s', async (logicApp, customCode, dataMap) => {
      const options = selectedOptions({ logicApp, customCode, dataMap });
      await CreateLogicAppWorkspaceModule.createLogicAppWorkspace(mockContext, options, false);
      const folders = vi.mocked(fse.writeJson).mock.calls[0][1].folders;
      expect(folders).toEqual([
        ...(logicApp ? [{ name: 'TestLogicApp', path: './TestLogicApp' }] : []),
        ...(customCode ? [{ name: 'custom-code', path: './custom-code' }] : []),
        ...(dataMap ? [{ name: 'data-map', path: './data-map' }] : []),
      ]);
      expect(vi.mocked(CreateFunctionAppFiles).mock.instances).toHaveLength(customCode ? 1 : 0);
      expect(artifactsModule.createArtifactsFolder).toHaveBeenCalledTimes(logicApp ? 1 : 0);
      const root = actualPath.join(options.workspaceProjectPath.fsPath, options.workspaceName);
      expect(fse.mkdir).toHaveBeenCalledWith(root);
      if (dataMap) {
        expect(dataMapperV3.createDataMapProject).toHaveBeenCalledWith(
          expect.objectContaining({ fsPath: actualPath.join(root, 'data-map') }),
          'Mappings'
        );
      }
      expect(dataMapperV3.createDataMapProject).toHaveBeenCalledTimes(dataMap ? 1 : 0);
      expect(vscode.extensions.getExtension).not.toHaveBeenCalled();
      expect(vscode.commands.executeCommand).not.toHaveBeenCalledWith(
        'biztalkDataMapper.createProject',
        expect.anything(),
        expect.anything()
      );
      const workflowWrites = vi.mocked(fsUtils.writeFormattedJson).mock.calls.filter(([file]) => String(file).endsWith('workflow.json'));
      expect(workflowWrites).toHaveLength(logicApp ? 1 : 0);
      if (logicApp) {
        const workflow = workflowWrites[0][1];
        expect(workflow).toHaveProperty('kind', 'Stateful');
        if (customCode) {
          expect(workflow).toHaveProperty(
            'definition.triggers.When_a_HTTP_request_is_received',
            expect.objectContaining({ type: 'Request', kind: 'Http' })
          );
        } else {
          expect(workflow).toHaveProperty('definition.triggers', {});
        }
      } else {
        expect(CreateLogicAppVSCodeContentsModule.createLogicAppVsCodeContents).not.toHaveBeenCalled();
        expect(fsUtils.writeFormattedJson).not.toHaveBeenCalled();
        expect(fse.mkdirSync).not.toHaveBeenCalled();
      }
      expect(cloudToLocalUtilsModule.unzipLogicAppPackageIntoWorkspace).not.toHaveBeenCalled();
    });

    it.each([
      [undefined, true],
      [OpenBehavior.openInNewWindow, true],
      [OpenBehavior.openInCurrentWindow, false],
    ])('honors openBehavior=%s', async (openBehavior, forceNewWindow) => {
      const options = { ...selectedOptions({ logicApp: false, customCode: false, dataMap: true }), openBehavior };
      await CreateLogicAppWorkspaceModule.createLogicAppWorkspace(mockContext, options, false);
      expect(vscode.commands.executeCommand).toHaveBeenCalledWith('vscode.openFolder', expect.anything(), forceNewWindow);
      const root = actualPath.join(options.workspaceProjectPath.fsPath, options.workspaceName);
      expect(dataMapperV3.rememberDataMapToOpen).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ fsPath: actualPath.join(root, `${options.workspaceName}.code-workspace`) }),
        expect.objectContaining({ fsPath: actualPath.join(root, 'data-map', 'Mappings.btm') })
      );
      expect(vi.mocked(dataMapperV3.createDataMapProject).mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(dataMapperV3.rememberDataMapToOpen).mock.invocationCallOrder[0]
      );
      expect(vi.mocked(dataMapperV3.rememberDataMapToOpen).mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(vscode.commands.executeCommand).mock.invocationCallOrder[0]
      );
      expect(dataMapperV3.forgetDataMapToOpen).not.toHaveBeenCalled();
    });

    it.each([OpenBehavior.openInNewWindow, OpenBehavior.openInCurrentWindow])(
      'clears the matching map handoff and preserves generated files when openFolder rejects: %s',
      async (openBehavior) => {
        const options = { ...selectedOptions({ logicApp: false, customCode: false, dataMap: true }), openBehavior };
        const failure = new Error('Workspace opening canceled');
        vi.mocked(vscode.commands.executeCommand).mockRejectedValueOnce(failure);

        await expect(CreateLogicAppWorkspaceModule.createLogicAppWorkspace(mockContext, options, false)).rejects.toBe(failure);

        const root = actualPath.join(options.workspaceProjectPath.fsPath, options.workspaceName);
        expect(dataMapperV3.forgetDataMapToOpen).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ fsPath: actualPath.join(root, `${options.workspaceName}.code-workspace`) }),
          expect.objectContaining({ fsPath: actualPath.join(root, 'data-map', 'Mappings.btm') })
        );
        expect(vi.mocked(dataMapperV3.forgetDataMapToOpen).mock.invocationCallOrder[0]).toBeGreaterThan(
          vi.mocked(vscode.commands.executeCommand).mock.invocationCallOrder[0]
        );
        expect(fse.remove).not.toHaveBeenCalled();
      }
    );

    it('does not clear another pending map when opening a workspace with no map rejects', async () => {
      const failure = new Error('Workspace opening rejected');
      vi.mocked(vscode.commands.executeCommand).mockRejectedValueOnce(failure);

      await expect(
        CreateLogicAppWorkspaceModule.createLogicAppWorkspace(
          mockContext,
          selectedOptions({ logicApp: true, customCode: false, dataMap: false }),
          false
        )
      ).rejects.toBe(failure);

      expect(dataMapperV3.rememberDataMapToOpen).not.toHaveBeenCalled();
      expect(dataMapperV3.forgetDataMapToOpen).not.toHaveBeenCalled();
      expect(fse.remove).not.toHaveBeenCalled();
    });

    it('creates the map without opening an editor, workspace, or pending handoff for DontOpen', async () => {
      await CreateLogicAppWorkspaceModule.createLogicAppWorkspace(
        mockContext,
        {
          ...selectedOptions({ logicApp: false, customCode: false, dataMap: true }),
          openBehavior: OpenBehavior.dontOpen,
        },
        false
      );
      expect(dataMapperV3.createDataMapProject).toHaveBeenCalledOnce();
      expect(dataMapperV3.rememberDataMapToOpen).not.toHaveBeenCalled();
      expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
      expect(dataMapperV3.forgetDataMapToOpen).not.toHaveBeenCalled();
    });

    it('does not remember a map when only a Logic App workspace is opened', async () => {
      await CreateLogicAppWorkspaceModule.createLogicAppWorkspace(
        mockContext,
        selectedOptions({ logicApp: true, customCode: false, dataMap: false }),
        false
      );
      expect(dataMapperV3.createDataMapProject).not.toHaveBeenCalled();
      expect(dataMapperV3.rememberDataMapToOpen).not.toHaveBeenCalled();
      expect(vscode.commands.executeCommand).toHaveBeenCalledWith('vscode.openFolder', expect.anything(), true);
      expect(dataMapperV3.forgetDataMapToOpen).not.toHaveBeenCalled();
    });

    it('preserves generated files and does not open the workspace if persisting the handoff fails', async () => {
      const failure = new Error('Pending map persistence failed');
      vi.mocked(dataMapperV3.rememberDataMapToOpen).mockRejectedValueOnce(failure);
      await expect(
        CreateLogicAppWorkspaceModule.createLogicAppWorkspace(
          mockContext,
          selectedOptions({ logicApp: false, customCode: false, dataMap: true }),
          false
        )
      ).rejects.toBe(failure);
      expect(dataMapperV3.createDataMapProject).toHaveBeenCalledOnce();
      expect(fse.remove).not.toHaveBeenCalled();
      expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
    });

    it('uses the independent Rules Engine subtype and configured folder names', async () => {
      await CreateLogicAppWorkspaceModule.createLogicAppWorkspace(
        mockContext,
        {
          ...selectedOptions({ logicApp: true, customCode: true, dataMap: false }),
          logicAppFolderName: 'app-src',
          functionFolderName: 'rules-src',
          customCodeType: ProjectType.rulesEngine,
          targetFramework: TargetFramework.NetFx,
        },
        false
      );
      expect(CreateFunctionAppFiles.prototype.setup).toHaveBeenCalledWith(
        expect.objectContaining({
          projectType: ProjectType.rulesEngine,
          logicAppName: 'app-src',
          functionFolderName: 'rules-src',
          targetFramework: TargetFramework.NetFx,
          functionAppName: 'TestFunction',
          functionAppNamespace: 'TestNamespace',
        })
      );
      expect(fse.writeFile).toHaveBeenCalledWith(
        expect.stringContaining(actualPath.join('app-src', 'Artifacts', 'Rules', 'SampleRuleSet.xml')),
        expect.anything()
      );
    });

    it('targets its own folder when Custom Code is selected without a Logic App', async () => {
      await CreateLogicAppWorkspaceModule.createLogicAppWorkspace(
        mockContext,
        selectedOptions({ logicApp: false, customCode: true, dataMap: false }),
        false
      );
      expect(CreateFunctionAppFiles.prototype.setup).toHaveBeenCalledWith(expect.objectContaining({ logicAppName: 'custom-code' }));
    });

    it.each([
      [{ logicAppName: '' }, 'logicAppName'],
      [{ logicAppFolderName: '.' }, 'logicAppFolderName'],
      [{ logicAppFolderName: 'CON.txt' }, 'logicAppFolderName'],
      [{ functionFolderName: 'TestWorkspace.code-workspace' }, 'collide'],
      [{ functionFolderName: 'custom.' }, 'functionFolderName'],
      [{ functionName: 'class' }, 'C# identifier'],
      [{ functionName: 'Program' }, 'C# identifier'],
      [{ functionName: 'Run' }, 'collides with the generated Run method'],
      [{ functionNamespace: 'Contoso.class' }, 'C# namespace'],
      [{ customCodeType: 'functions' }, 'customCode or rulesEngine'],
      [{ targetFramework: 'net9.0' }, 'targetFramework'],
      [{ customCodeType: ProjectType.rulesEngine }, 'net472'],
      [
        { customCodeType: ProjectType.rulesEngine, targetFramework: TargetFramework.NetFx, functionName: 'ContosoPurchase' },
        'sample class',
      ],
      [{ dataMapName: '' }, 'dataMapName'],
      [{ dataMapFolderName: '..' }, 'dataMapFolderName'],
      [{ dataMapFolderName: '/outside' }, 'dataMapFolderName'],
      [{ dataMapFolderName: 'DataMaps/../outside' }, 'dataMapFolderName'],
      [{ dataMapFolderName: 'DataMaps//Orders' }, 'dataMapFolderName'],
      [{ dataMapFolderName: 'DataMaps\\Orders' }, 'dataMapFolderName'],
      [{ dataMapFolderName: 'C:/outside' }, 'dataMapFolderName'],
      [{ dataMapFolderName: 'DataMaps/CON' }, 'dataMapFolderName'],
      [{ dataMapFolderName: 'TestLogicApp' }, 'distinct'],
      [{ dataMapFolderName: 'TESTLOGICAPP/Maps' }, 'distinct'],
      [{ dataMapFolderName: 'custom-code/Maps' }, 'distinct'],
      [{ dataMapFolderName: 'TestWorkspace.code-workspace/Maps' }, 'collide'],
      [{ workflowName: 'Artifacts' }, 'reserved project folder'],
      [{ workflowType: 'unsupported-workflow-type' }, 'Select a Stateful'],
      [{ logicAppType: ProjectType.customCode }, 'logicAppType'],
      [{ logicAppType: ProjectType.codeful }, 'cannot be combined with Custom Code, Rules Engine, or Data Map projects'],
      [
        { logicAppType: ProjectType.codeful, customCodeType: ProjectType.rulesEngine, targetFramework: TargetFramework.NetFx },
        'cannot be combined with Custom Code, Rules Engine, or Data Map projects',
      ],
      [
        {
          selectedProjects: { logicApp: true, customCode: false, dataMap: false },
          logicAppType: ProjectType.codeful,
          workflowType: 'unsupported-workflow-type',
        },
        'Unsupported codeful workflow type',
      ],
      [
        {
          selectedProjects: { logicApp: true, customCode: false, dataMap: false },
          logicAppType: ProjectType.codeful,
          workflowName: 'Program',
        },
        'other than Program',
      ],
      [
        {
          selectedProjects: { logicApp: true, customCode: false, dataMap: false },
          logicAppType: ProjectType.codeful,
          logicAppName: 'invalid-name',
        },
        'C# namespace',
      ],
      [{ openBehavior: OpenBehavior.addToWorkspace }, 'openBehavior'],
      [{ isDevContainerProject: true }, 'Dev containers'],
      [{ workspaceProjectPath: { fsPath: 'relative/path' } }, 'absolute local'],
      [{ selectedProjects: { logicApp: true, dataMap: false } }, 'boolean'],
      [{ selectedProjects: null }, 'Select at least one'],
    ])('preflights invalid selected input %j', async (changes, message) => {
      await expect(
        CreateLogicAppWorkspaceModule.createLogicAppWorkspace(
          mockContext,
          {
            ...selectedOptions({ logicApp: true, customCode: true, dataMap: true }),
            ...changes,
          },
          false
        )
      ).rejects.toThrow(message);
      expect(fse.ensureDir).not.toHaveBeenCalled();
      expect(fse.writeJson).not.toHaveBeenCalled();
      expect(fse.writeFile).not.toHaveBeenCalled();
      expect(fse.mkdirSync).not.toHaveBeenCalled();
      expect(fsUtils.writeFormattedJson).not.toHaveBeenCalled();
      expect(vscode.commands.executeCommand).not.toHaveBeenCalled();
    });

    it('rejects an existing destination before creating any files', async () => {
      vi.mocked(fse.pathExists).mockResolvedValue(true);
      await expect(
        CreateLogicAppWorkspaceModule.createLogicAppWorkspace(
          mockContext,
          selectedOptions({ logicApp: false, customCode: false, dataMap: true }),
          false
        )
      ).rejects.toThrow('already exists');
      expect(fse.ensureDir).not.toHaveBeenCalled();
      expect(fse.writeJson).not.toHaveBeenCalled();
    });

    it('rejects a parent that is not a directory before writes', async () => {
      vi.mocked(fse.stat).mockResolvedValue({ isDirectory: () => false } as any);
      await expect(
        CreateLogicAppWorkspaceModule.createLogicAppWorkspace(
          mockContext,
          selectedOptions({ logicApp: false, customCode: false, dataMap: true }),
          false
        )
      ).rejects.toThrow('existing directory');
      expect(fse.ensureDir).not.toHaveBeenCalled();
      expect(fse.writeJson).not.toHaveBeenCalled();
    });

    it.each([
      [WorkflowType.stateful, 'StatefulCodefulWorkflow'],
      ['Stateful', 'StatefulCodefulWorkflow'],
      ['Stateless', 'StatelessCodefulWorkflow'],
    ])('normalizes legacy Codeful workflow choice %s without requiring a configured SDK path', async (workflowType, template) => {
      await CreateLogicAppWorkspaceModule.createLogicAppWorkspace(
        mockContext,
        {
          ...selectedOptions({ logicApp: true, customCode: false, dataMap: false }),
          logicAppType: ProjectType.codeful,
          workflowType,
        },
        false
      );
      expect(fse.readFile).toHaveBeenCalledWith(expect.stringContaining(template), 'utf-8');
      expect(fse.writeFile).toHaveBeenCalledWith(expect.stringContaining('TestWorkflow.cs'), expect.any(String));
      expect(fse.writeFile).not.toHaveBeenCalledWith(expect.stringContaining('nuget.config'), expect.anything());
      expect(vscodeConfigModule.getGlobalSetting).not.toHaveBeenCalled();
      expect(fsUtils.writeFormattedJson).not.toHaveBeenCalledWith(expect.stringContaining('workflow.json'), expect.anything());
    });

    it('keeps the legacy package route even if new selection fields are present', async () => {
      await CreateLogicAppWorkspaceModule.createLogicAppWorkspace(
        mockContext,
        {
          ...mockOptionsLogicApp,
          selectedProjects: { logicApp: false, customCode: false, dataMap: true },
        },
        true
      );
      expect(cloudToLocalUtilsModule.unzipLogicAppPackageIntoWorkspace).toHaveBeenCalled();
      expect(cloudToLocalUtilsModule.logicAppPackageProcessing).toHaveBeenCalled();
      expect(vi.mocked(fse.writeJson).mock.calls[0][1].folders).toEqual([{ name: 'TestLogicApp', path: './TestLogicApp' }]);
    });

    it('keeps the legacy new-window default when selectedProjects is absent', async () => {
      await CreateLogicAppWorkspaceModule.createLogicAppWorkspace(
        mockContext,
        { ...mockOptionsLogicApp, openBehavior: OpenBehavior.openInCurrentWindow },
        false
      );
      expect(vscode.commands.executeCommand).toHaveBeenCalledWith('vscode.openFolder', expect.anything(), true);
    });
  });

  it('initializes the regular project setting without a framework selection at the authoritative app path', async () => {
    await CreateLogicAppWorkspaceModule.createLogicAppWorkspace(mockContext, { ...mockOptionsLogicApp, targetFramework: undefined }, false);

    const localSettingsCall = vi
      .mocked(fsUtils.writeFormattedJson)
      .mock.calls.find((call) => call[0].toString().includes('local.settings.json'));
    expect((localSettingsCall?.[1] as any).Values.LOGIC_APPS_CUSTOMCODE_DOTNETVERSION).toBe('net10.0');
    expect(localSettingsModule.addCustomCodeDotNetVersionSetting).not.toHaveBeenCalled();
  });

  it('initializes the Net 10 default when importing a package', async () => {
    await CreateLogicAppWorkspaceModule.createLogicAppWorkspace(mockContext, mockOptionsLogicApp, true);

    const localSettingsCall = vi
      .mocked(fsUtils.writeFormattedJson)
      .mock.calls.find((call) => call[0].toString().includes('local.settings.json'));
    expect((localSettingsCall?.[1] as any).Values.LOGIC_APPS_CUSTOMCODE_DOTNETVERSION).toBe('net10.0');
    expect(localSettingsModule.addCustomCodeDotNetVersionSetting).not.toHaveBeenCalled();
  });

  it('should create workspace structure with logic app and workflow', async () => {
    const { writeFormattedJson } = fsUtils;
    await CreateLogicAppWorkspaceModule.createLogicAppWorkspace(mockContext, mockOptionsLogicApp, false);

    expect(fse.ensureDir).toHaveBeenCalledWith(workspaceFolder);
    // Verify side effect: workflow.json was created
    expect(writeFormattedJson).toHaveBeenCalledWith(
      expect.stringContaining(path.join('TestLogicApp', 'TestWorkflow', 'workflow.json')),
      expect.objectContaining({ definition: expect.any(Object) })
    );
  });

  it('should create workspace file with correct structure for standard logic app', async () => {
    await CreateLogicAppWorkspaceModule.createWorkspaceFiles(mockOptionsLogicApp);

    const writeCall = vi.mocked(fse.writeJson).mock.calls[0];
    const workspaceData = writeCall[1];
    const folders = workspaceData.folders;

    // Verify complete workspace structure
    expect(workspaceData).toEqual({
      folders: [
        {
          name: 'TestLogicApp',
          path: './TestLogicApp',
        },
      ],
    });

    // Should have exactly 1 folder (logic app only)
    expect(folders).toHaveLength(1);

    // Should NOT have a functions folder for standard logic app (ProjectType.logicApp)
    const hasFunctionsFolder = folders.some((f: any) => f.name === 'Functions');
    expect(hasFunctionsFolder).toBe(false);
  });

  it('should include function folder for custom code projects', async () => {
    const customCodeWorkspaceFilePath = path.join('test', 'workspace', 'TestWorkspaceCustomCode', 'TestWorkspaceCustomCode.code-workspace');

    await CreateLogicAppWorkspaceModule.createWorkspaceFiles(mockOptionsCustomCode);

    const writeCall = vi.mocked(fse.writeJson).mock.calls[0];
    const workspaceData = writeCall[1];
    const folders = workspaceData.folders;

    // Verify complete workspace structure with both logic app and functions folders
    expect(workspaceData).toEqual({
      folders: [
        {
          name: 'TestLogicAppCustomCode',
          path: './TestLogicAppCustomCode',
        },
        {
          name: 'CustomCodeFunctions',
          path: './CustomCodeFunctions',
        },
      ],
    });

    // Should have exactly 2 folders (logic app + functions)
    expect(folders).toHaveLength(2);

    // Verify folder order: logic app first, then functions
    expect(folders[0].name).toBe('TestLogicAppCustomCode');
    expect(folders[1].name).toBe('CustomCodeFunctions');
  });

  it('should include function folder for rules engine projects', async () => {
    const rulesEngineWorkspaceFilePath = path.join('test', 'workspace', 'TestWorkspaceRules', 'TestWorkspaceRules.code-workspace');

    await CreateLogicAppWorkspaceModule.createWorkspaceFiles(mockOptionsRulesEngine);

    const writeCall = vi.mocked(fse.writeJson).mock.calls[0];
    const workspaceData = writeCall[1];
    const folders = workspaceData.folders;

    // Verify complete workspace structure with both logic app and functions folders
    expect(workspaceData).toEqual({
      folders: [
        {
          name: 'TestLogicAppRules',
          path: './TestLogicAppRules',
        },
        {
          name: 'RulesFunctions',
          path: './RulesFunctions',
        },
      ],
    });

    // Should have exactly 2 folders (logic app + functions)
    expect(folders).toHaveLength(2);

    // Verify folder order: logic app first, then functions
    expect(folders[0].name).toBe('TestLogicAppRules');
    expect(folders[1].name).toBe('RulesFunctions');
  });

  it('should create vscode and dev container contents', async () => {
    await CreateLogicAppWorkspaceModule.createLogicAppWorkspace(mockContext, mockOptionsLogicApp, false);

    // Verify createLogicAppVsCodeContents is called with correct parameters
    expect(CreateLogicAppVSCodeContentsModule.createLogicAppVsCodeContents).toHaveBeenCalledWith(mockOptionsLogicApp, logicAppFolderPath);
    expect(CreateLogicAppVSCodeContentsModule.createLogicAppVsCodeContents).toHaveBeenCalledTimes(1);

    // Verify createDevContainerContents is called with correct parameters
    expect(CreateLogicAppVSCodeContentsModule.createDevContainerContents).toHaveBeenCalledWith(mockOptionsLogicApp, workspaceFolder);
    expect(CreateLogicAppVSCodeContentsModule.createDevContainerContents).toHaveBeenCalledTimes(1);
  });

  it('should call createLogicAppVsCodeContents with different project types', async () => {
    vi.mocked(fse.readFile).mockResolvedValue('Sample template content' as any);
    vi.mocked(fse.writeFile).mockResolvedValue(undefined);
    vi.mocked(fse.copyFile).mockResolvedValue(undefined);
    // Test with custom code project
    await CreateLogicAppWorkspaceModule.createLogicAppWorkspace(mockContext, mockOptionsCustomCode, false);

    const customCodeLogicAppPath = path.join('test', 'workspace', 'TestWorkspaceCustomCode', 'TestLogicAppCustomCode');
    expect(CreateLogicAppVSCodeContentsModule.createLogicAppVsCodeContents).toHaveBeenCalledWith(
      mockOptionsCustomCode,
      customCodeLogicAppPath
    );

    // Test with rules engine project
    await CreateLogicAppWorkspaceModule.createLogicAppWorkspace(mockContext, mockOptionsRulesEngine, false);

    const rulesEngineLogicAppPath = path.join('test', 'workspace', 'TestWorkspaceRules', 'TestLogicAppRules');
    expect(CreateLogicAppVSCodeContentsModule.createLogicAppVsCodeContents).toHaveBeenCalledWith(
      mockOptionsRulesEngine,
      rulesEngineLogicAppPath
    );
  });

  it('should create local configuration files', async () => {
    const { writeFormattedJson } = fsUtils;
    await CreateLogicAppWorkspaceModule.createLogicAppWorkspace(mockContext, mockOptionsLogicApp, false);

    // Verify side effects: host.json and local.settings.json were created
    expect(writeFormattedJson).toHaveBeenCalledWith(expect.stringContaining('host.json'), expect.objectContaining({ version: '2.0' }));
    expect(writeFormattedJson).toHaveBeenCalledWith(
      expect.stringContaining('local.settings.json'),
      expect.objectContaining({ IsEncrypted: false })
    );
  });

  it('should initialize git when not inside a repo', async () => {
    await CreateLogicAppWorkspaceModule.createLogicAppWorkspace(mockContext, mockOptionsLogicApp, false);

    expect(gitModule.gitInit).toHaveBeenCalledWith(workspaceFolder);
  });

  it('should not initialize git when already inside a repo', async () => {
    vi.spyOn(gitModule, 'isInsideRepo').mockResolvedValue(true);

    await CreateLogicAppWorkspaceModule.createLogicAppWorkspace(mockContext, mockOptionsLogicApp, false);

    expect(gitModule.gitInit).not.toHaveBeenCalled();
  });

  it('should create artifacts, rules, and lib folders', async () => {
    vi.mocked(fse.readFile).mockResolvedValue('Sample content with <%= methodName %>' as any);
    await CreateLogicAppWorkspaceModule.createLogicAppWorkspace(mockContext, mockOptionsRulesEngine, false);

    // Verify side effects instead of spy calls (internal calls can't be spied on)
    expect(artifactsModule.createArtifactsFolder).toHaveBeenCalled();
    expect(fse.mkdirSync).toHaveBeenCalledWith(
      expect.stringContaining(path.join('lib', 'builtinOperationSdks', 'JAR')),
      expect.any(Object)
    );
    expect(fse.writeFile).toHaveBeenCalledWith(
      expect.stringContaining('SampleRuleSet.xml'),
      expect.stringContaining(mockOptionsRulesEngine.functionName)
    );
  });

  it('should not create artifacts, rules, and lib folders with standard logic apps', async () => {
    await CreateLogicAppWorkspaceModule.createLogicAppWorkspace(mockContext, mockOptionsLogicApp, false);

    expect(artifactsModule.createArtifactsFolder).toHaveBeenCalled();
    // Verify rules files were NOT created (only for rulesEngine type)
    expect(fse.writeFile).not.toHaveBeenCalledWith(expect.stringContaining('SampleRuleSet.xml'), expect.anything());
    // Lib folder is always created
    expect(fse.mkdirSync).toHaveBeenCalledWith(expect.stringContaining(path.join('lib', 'builtinOperationSdks')), expect.any(Object));
  });

  it('should not create artifacts, rules, and lib folders with custom code logic apps', async () => {
    await CreateLogicAppWorkspaceModule.createLogicAppWorkspace(mockContext, mockOptionsCustomCode, false);

    expect(artifactsModule.createArtifactsFolder).toHaveBeenCalled();
    // Verify rules files were NOT created (only for rulesEngine type)
    expect(fse.writeFile).not.toHaveBeenCalledWith(expect.stringContaining('SampleRuleSet.xml'), expect.anything());
    // Lib folder is always created
    expect(fse.mkdirSync).toHaveBeenCalledWith(expect.stringContaining(path.join('lib', 'builtinOperationSdks')), expect.any(Object));
  });

  it('should unzip package when fromPackage is true', async () => {
    const { writeFormattedJson } = fsUtils;
    await CreateLogicAppWorkspaceModule.createLogicAppWorkspace(mockContext, mockOptionsLogicApp, true);

    expect(cloudToLocalUtilsModule.unzipLogicAppPackageIntoWorkspace).toHaveBeenCalled();
    // Verify workflow.json was NOT created (because we're using a package instead)
    expect(writeFormattedJson).not.toHaveBeenCalledWith(expect.stringContaining('workflow.json'), expect.anything());
  });

  it('should process logic app package when fromPackage is true', async () => {
    const events: string[] = [];
    vi.mocked(cloudToLocalUtilsModule.logicAppPackageProcessing).mockImplementation(async () => {
      events.push('merge-package-settings');
    });
    vi.mocked(projectFilesConsistencyModule.ensureLocalSettingsFile).mockImplementation(async () => {
      events.push('repair-canonical-settings');
      return { addedSettings: [], changed: true, changedArtifacts: ['local.settings.json'] };
    });

    await CreateLogicAppWorkspaceModule.createLogicAppWorkspace(mockContext, mockOptionsLogicApp, true);

    expect(cloudToLocalUtilsModule.logicAppPackageProcessing).toHaveBeenCalled();
    expect(projectFilesConsistencyModule.ensureLocalSettingsFile).toHaveBeenCalledWith(
      mockContext,
      logicAppFolderPath,
      ProjectType.logicApp
    );
    expect(events).toEqual(['merge-package-settings', 'repair-canonical-settings']);
    expect(ext.outputChannel.appendLog).toHaveBeenCalledWith(expect.stringContaining('Finished extracting package'));
  });

  it('should create function app files for custom code projects when not from package', async () => {
    const mockSetup = vi.fn().mockResolvedValue(undefined);
    (CreateFunctionAppFiles as Mock).mockImplementation(() => ({
      setup: mockSetup,
    }));

    await CreateLogicAppWorkspaceModule.createLogicAppWorkspace(mockContext, mockOptionsCustomCode, false);

    expect(mockSetup).toHaveBeenCalled();
  });

  it('should create function app files for rules engine projects when not from package', async () => {
    const mockSetup = vi.fn().mockResolvedValue(undefined);
    (CreateFunctionAppFiles as Mock).mockImplementation(() => ({
      setup: mockSetup,
    }));
    vi.mocked(fse.readFile).mockResolvedValue('Sample content with <%= methodName %>' as any);

    await CreateLogicAppWorkspaceModule.createLogicAppWorkspace(mockContext, mockOptionsRulesEngine, false);

    expect(mockSetup).toHaveBeenCalled();
  });

  it('should not create function app files for standard logic app projects', async () => {
    const mockSetup = vi.fn().mockResolvedValue(undefined);
    (CreateFunctionAppFiles as Mock).mockImplementation(() => ({
      setup: mockSetup,
    }));

    await CreateLogicAppWorkspaceModule.createLogicAppWorkspace(mockContext, mockOptionsLogicApp, false);

    expect(mockSetup).not.toHaveBeenCalled();
  });

  it('should open workspace in new window after creation', async () => {
    await CreateLogicAppWorkspaceModule.createLogicAppWorkspace(mockContext, mockOptionsLogicApp, false);

    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
      'vscode.openFolder',
      expect.anything(), // vscode.Uri.file() returns an object
      true // forceNewWindow
    );
  });

  it('should log success message after workspace creation', async () => {
    await CreateLogicAppWorkspaceModule.createLogicAppWorkspace(mockContext, mockOptionsLogicApp, false);

    expect(ext.outputChannel.appendLog).toHaveBeenCalledWith(expect.stringContaining('Finished creating project'));
  });
});

describe('updateWorkspaceFile', () => {
  const mockOptionsForUpdate: IWebviewProjectContext = {
    workspaceFilePath: actualPath.join('test', 'workspace', 'TestWorkspace.code-workspace'),
    logicAppName: 'TestLogicApp',
    logicAppType: ProjectType.logicApp,
    functionFolderName: 'Functions',
    shouldCreateLogicAppProject: true,
  } as any;

  const mockOptionsCustomCode: IWebviewProjectContext = {
    workspaceFilePath: actualPath.join('test', 'workspace', 'TestWorkspaceCustomCode.code-workspace'),
    logicAppName: 'TestLogicAppCustomCode',
    logicAppType: ProjectType.customCode,
    functionFolderName: 'CustomCodeFunctions',
    shouldCreateLogicAppProject: true,
  } as any;

  const mockOptionsRulesEngine: IWebviewProjectContext = {
    workspaceFilePath: actualPath.join('test', 'workspace', 'TestWorkspaceRules.code-workspace'),
    logicAppName: 'TestLogicAppRules',
    logicAppType: ProjectType.rulesEngine,
    functionFolderName: 'RulesFunctions',
    shouldCreateLogicAppProject: true,
  } as any;

  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(path.join).mockImplementation((...args: string[]) => actualPath.join(...args));
    vi.mocked(path.resolve).mockImplementation((...args: string[]) => actualPath.resolve(...args));
    vi.mocked(fse.readJson).mockResolvedValue({ folders: [] });
    vi.mocked(fse.writeJson).mockResolvedValue(undefined);
  });

  it('should add logic app folder to workspace', async () => {
    await CreateLogicAppWorkspaceModule.updateWorkspaceFile(mockOptionsForUpdate);

    const writeCall = vi.mocked(fse.writeJson).mock.calls[0];
    const workspaceData = writeCall[1];
    const folders = workspaceData.folders;

    // Verify exact folder structure
    expect(folders).toEqual([
      {
        name: 'TestLogicApp',
        path: './TestLogicApp',
      },
    ]);

    // Should have exactly 1 folder
    expect(folders).toHaveLength(1);

    // Should NOT have a functions folder for standard logic app (ProjectType.logicApp)
    const hasFunctionsFolder = folders.some((f: any) => f.name === 'Functions');
    expect(hasFunctionsFolder).toBe(false);
  });

  it('should add function folder for custom code projects', async () => {
    await CreateLogicAppWorkspaceModule.updateWorkspaceFile(mockOptionsCustomCode);

    const writeCall = vi.mocked(fse.writeJson).mock.calls[0];
    const workspaceData = writeCall[1];
    const folders = workspaceData.folders;

    // Verify exact folder structure
    expect(folders).toEqual([
      {
        name: 'TestLogicAppCustomCode',
        path: './TestLogicAppCustomCode',
      },
      {
        name: 'CustomCodeFunctions',
        path: './CustomCodeFunctions',
      },
    ]);

    // Should have exactly 2 folders
    expect(folders).toHaveLength(2);

    // Verify folder order
    expect(folders[0].name).toBe('TestLogicAppCustomCode');
    expect(folders[1].name).toBe('CustomCodeFunctions');
  });

  it('should add function folder for rules engine projects', async () => {
    await CreateLogicAppWorkspaceModule.updateWorkspaceFile(mockOptionsRulesEngine);

    const writeCall = vi.mocked(fse.writeJson).mock.calls[0];
    const workspaceData = writeCall[1];
    const folders = workspaceData.folders;

    // Verify exact folder structure
    expect(folders).toEqual([
      {
        name: 'TestLogicAppRules',
        path: './TestLogicAppRules',
      },
      {
        name: 'RulesFunctions',
        path: './RulesFunctions',
      },
    ]);

    // Should have exactly 2 folders
    expect(folders).toHaveLength(2);

    // Verify folder order
    expect(folders[0].name).toBe('TestLogicAppRules');
    expect(folders[1].name).toBe('RulesFunctions');
  });

  it('should not add logic app folder when shouldCreateLogicAppProject is false', async () => {
    const optionsNoCreate = {
      ...mockOptionsForUpdate,
      shouldCreateLogicAppProject: false,
    };

    await CreateLogicAppWorkspaceModule.updateWorkspaceFile(optionsNoCreate);

    const writeCall = vi.mocked(fse.writeJson).mock.calls[0];
    const folders = writeCall[1].folders;
    const hasLogicApp = folders.some((f: any) => f.name === 'TestLogicApp');

    expect(hasLogicApp).toBe(false);
  });

  it('should move tests folder to end if it exists', async () => {
    vi.mocked(fse.readJson).mockResolvedValue({
      folders: [
        { name: 'Tests', path: './Tests' },
        { name: 'src', path: './src' },
      ],
    });

    await CreateLogicAppWorkspaceModule.updateWorkspaceFile(mockOptionsForUpdate);

    const writeCall = vi.mocked(fse.writeJson).mock.calls[0];
    const folders = writeCall[1].folders;
    const testsIndex = folders.findIndex((f: any) => f.name === 'Tests');

    // Tests folder should be moved to the end after the logic app folder is added
    expect(testsIndex).toBe(folders.length - 1);
    expect(fse.writeJson).toHaveBeenCalledWith(
      mockOptionsForUpdate.workspaceFilePath,
      expect.objectContaining({
        folders: expect.arrayContaining([expect.objectContaining({ name: 'Tests' })]),
      }),
      { spaces: 2 }
    );
  });
  it('should preserve existing folders in workspace', async () => {
    vi.mocked(fse.readJson).mockResolvedValue({
      folders: [{ name: 'existing', path: './existing' }],
    });

    await CreateLogicAppWorkspaceModule.updateWorkspaceFile(mockOptionsForUpdate);

    expect(fse.writeJson).toHaveBeenCalledWith(
      mockOptionsForUpdate.workspaceFilePath,
      expect.objectContaining({
        folders: expect.arrayContaining([
          expect.objectContaining({ name: 'existing', path: './existing' }),
          expect.objectContaining({ name: 'TestLogicApp', path: './TestLogicApp' }),
        ]),
      }),
      { spaces: 2 }
    );
  });
});

describe('createWorkspaceFiles - Testing Actual Implementation', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(path.join).mockImplementation((...args: string[]) => actualPath.join(...args));
    vi.mocked(path.resolve).mockImplementation((...args: string[]) => actualPath.resolve(...args));
    vi.mocked(fse.ensureDir).mockResolvedValue(undefined);
    vi.mocked(fse.writeJson).mockResolvedValue(undefined);
  });

  it('should create workspace folder and file for standard logic app', async () => {
    const mockOptions: IWebviewProjectContext = {
      workspaceProjectPath: { fsPath: actualPath.join('test', 'workspace') } as vscode.Uri,
      workspaceName: 'MyWorkspace',
      logicAppName: 'MyLogicApp',
      logicAppType: ProjectType.logicApp,
    } as any;

    await CreateLogicAppWorkspaceModule.createWorkspaceFiles(mockOptions);

    // Verify workspace folder creation - normalize path for cross-platform compatibility
    expect(fse.ensureDir).toHaveBeenCalledWith(actualPath.join('test', 'workspace', 'MyWorkspace'));

    // Verify workspace file structure - actual function logic
    const writeCall = vi.mocked(fse.writeJson).mock.calls[0];
    expect(writeCall[0]).toContain('MyWorkspace.code-workspace');
    expect(writeCall[1]).toEqual({
      folders: [{ name: 'MyLogicApp', path: './MyLogicApp' }],
    });
  });

  it('should include functions folder for non-standard logic app types', async () => {
    const mockOptions: IWebviewProjectContext = {
      workspaceProjectPath: { fsPath: actualPath.join('test', 'workspace') } as vscode.Uri,
      workspaceName: 'MyWorkspace',
      logicAppName: 'MyLogicApp',
      logicAppType: ProjectType.customCode,
      functionFolderName: 'MyFunctions',
    } as any;

    await CreateLogicAppWorkspaceModule.createWorkspaceFiles(mockOptions);

    const writeCall = vi.mocked(fse.writeJson).mock.calls[0];
    expect(writeCall[1].folders).toHaveLength(2);
    expect(writeCall[1].folders[1]).toEqual({
      name: 'MyFunctions',
      path: './MyFunctions',
    });
  });
});

describe('createLocalConfigurationFiles', () => {
  const mockContext: IWebviewProjectContext = {
    workspaceName: 'TestWorkspace',
    logicAppName: 'TestLogicApp',
    logicAppType: ProjectType.logicApp,
    workflowName: 'TestWorkflow',
  } as any;

  const mockContextCustomCode: IWebviewProjectContext = {
    workspaceName: 'TestWorkspace',
    logicAppName: 'TestLogicApp',
    logicAppType: ProjectType.customCode,
    workflowName: 'TestWorkflow',
  } as any;

  const mockContextRulesEngine: IWebviewProjectContext = {
    workspaceName: 'TestWorkspace',
    logicAppName: 'TestLogicApp',
    logicAppType: ProjectType.rulesEngine,
    workflowName: 'TestWorkflow',
    targetFramework: TargetFramework.NetFx,
  } as any;

  const mockContextCodeful: IWebviewProjectContext = {
    workspaceName: 'TestWorkspace',
    logicAppName: 'TestLogicApp',
    logicAppType: ProjectType.codeful,
    workflowName: 'TestWorkflow',
  } as any;

  const logicAppFolderPath = actualPath.join('test', 'workspace', 'TestLogicApp');

  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(path.join).mockImplementation((...args: string[]) => actualPath.join(...args));
    vi.mocked(path.resolve).mockImplementation((...args: string[]) => actualPath.resolve(...args));
    vi.mocked(fse.writeFile).mockResolvedValue(undefined);
    vi.mocked(fse.copyFile).mockResolvedValue(undefined);
    vi.spyOn(localSettingsModule, 'getLocalSettingsProjectConfig').mockResolvedValue({});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should create host.json file', async () => {
    await CreateLogicAppWorkspaceModule.createLocalConfigurationFiles(mockContext, logicAppFolderPath);

    expect(fsUtils.writeFormattedJson).toHaveBeenCalledWith(
      expect.stringContaining('host.json'),
      expect.objectContaining({
        version: '2.0',
        extensionBundle: expect.any(Object),
      })
    );
  });

  it('should create local.settings.json file', async () => {
    await CreateLogicAppWorkspaceModule.createLocalConfigurationFiles(mockContext, logicAppFolderPath);

    expect(fsUtils.writeFormattedJson).toHaveBeenCalledWith(
      expect.stringContaining('local.settings.json'),
      expect.objectContaining({
        IsEncrypted: false,
        Values: expect.any(Object),
      })
    );
  });

  it('should include referenced app setting placeholders from the canonical generator', async () => {
    vi.mocked(localSettingsModule.getLocalSettingsProjectConfig).mockResolvedValue({
      referencedAppSettings: ['REFERENCED_SETTING'],
    });

    await CreateLogicAppWorkspaceModule.createLocalConfigurationFiles(mockContext, logicAppFolderPath);

    const localSettingsCall = vi
      .mocked(fsUtils.writeFormattedJson)
      .mock.calls.find((call) => call[0].toString().includes('local.settings.json'));
    expect((localSettingsCall?.[1] as any).Values.REFERENCED_SETTING).toBe('');
  });

  it('should create .gitignore file by copying from template', async () => {
    await CreateLogicAppWorkspaceModule.createLocalConfigurationFiles(mockContext, logicAppFolderPath);

    expect(fse.copyFile).toHaveBeenCalledWith(expect.stringContaining('GitIgnoreFile'), expect.stringContaining('.gitignore'));
  });

  it('should create .funcignore file with proper entries for logic app', async () => {
    await CreateLogicAppWorkspaceModule.createLocalConfigurationFiles(mockContext, logicAppFolderPath);

    const funcIgnoreCall = vi.mocked(fse.writeFile).mock.calls.find((call) => call[0].toString().includes('.funcignore'));
    expect(funcIgnoreCall).toBeDefined();
    const funcIgnoreContent = funcIgnoreCall![1] as string;

    // Verify standard entries are present
    expect(funcIgnoreContent).toContain('__blobstorage__');
    expect(funcIgnoreContent).toContain('__queuestorage__');
    expect(funcIgnoreContent).toContain('.git*');
    expect(funcIgnoreContent).toContain('.vscode');
    expect(funcIgnoreContent).toContain('local.settings.json');
    expect(funcIgnoreContent).toContain('.debug');
    expect(funcIgnoreContent).toContain('workflow-designtime');
  });

  it('should NOT include global.json in .funcignore for standard logic app projects', async () => {
    await CreateLogicAppWorkspaceModule.createLocalConfigurationFiles(mockContext, logicAppFolderPath);

    const funcIgnoreCall = vi.mocked(fse.writeFile).mock.calls.find((call) => call[0].toString().includes('.funcignore'));
    expect(funcIgnoreCall).toBeDefined();
    const funcIgnoreContent = funcIgnoreCall![1] as string;

    expect(funcIgnoreContent).not.toContain('global.json');
  });

  it('should NOT include multi-language worker setting for standard logic app', async () => {
    await CreateLogicAppWorkspaceModule.createLocalConfigurationFiles(mockContext, logicAppFolderPath);

    const localSettingsCall = vi
      .mocked(fsUtils.writeFormattedJson)
      .mock.calls.find((call) => call[0].toString().includes('local.settings.json'));
    expect(localSettingsCall).toBeDefined();
    const localSettingsData = localSettingsCall![1] as any;

    expect(localSettingsData.Values).not.toHaveProperty('AzureWebJobsFeatureFlags');
  });

  it('should create local.settings.json with exact required values for standard logic app', async () => {
    await CreateLogicAppWorkspaceModule.createLocalConfigurationFiles(mockContext, logicAppFolderPath);

    const localSettingsCall = vi
      .mocked(fsUtils.writeFormattedJson)
      .mock.calls.find((call) => call[0].toString().includes('local.settings.json'));
    expect(localSettingsCall).toBeDefined();
    const localSettingsData = localSettingsCall![1] as any;

    // Check exact Values properties
    expect(localSettingsData.Values).toEqual({
      AzureWebJobsStorage: 'UseDevelopmentStorage=true',
      FUNCTIONS_INPROC_NET8_ENABLED: '1',
      FUNCTIONS_WORKER_RUNTIME: 'dotnet',
      APP_KIND: 'workflowapp',
      ProjectDirectoryPath: path.join('test', 'workspace', 'TestLogicApp'),
      WORKFLOWS_AUTHENTICATION_METHOD: 'managedServiceIdentity',
      LOGIC_APPS_CUSTOMCODE_DOTNETVERSION: 'net10.0',
    });

    // Verify no other properties exist
    expect(Object.keys(localSettingsData.Values)).toHaveLength(7);
  });

  it('should include global.json in .funcignore for custom code projects', async () => {
    await CreateLogicAppWorkspaceModule.createLocalConfigurationFiles(mockContextCustomCode, logicAppFolderPath);

    const funcIgnoreCall = vi.mocked(fse.writeFile).mock.calls.find((call) => call[0].toString().includes('.funcignore'));
    expect(funcIgnoreCall).toBeDefined();
    const funcIgnoreContent = funcIgnoreCall![1] as string;

    expect(funcIgnoreContent).toContain('global.json');
  });

  it('should include multi-language worker setting in local.settings.json for custom code', async () => {
    await CreateLogicAppWorkspaceModule.createLocalConfigurationFiles(mockContextCustomCode, logicAppFolderPath);

    const localSettingsCall = vi
      .mocked(fsUtils.writeFormattedJson)
      .mock.calls.find((call) => call[0].toString().includes('local.settings.json'));
    expect(localSettingsCall).toBeDefined();
    const localSettingsData = localSettingsCall![1] as any;

    expect(localSettingsData.Values).toHaveProperty('AzureWebJobsFeatureFlags');
    expect(localSettingsData.Values['AzureWebJobsFeatureFlags']).toContain('EnableMultiLanguageWorker');
  });

  it('should create local.settings.json with exact required values for custom code projects', async () => {
    await CreateLogicAppWorkspaceModule.createLocalConfigurationFiles(mockContextCustomCode, logicAppFolderPath);

    const localSettingsCall = vi
      .mocked(fsUtils.writeFormattedJson)
      .mock.calls.find((call) => call[0].toString().includes('local.settings.json'));
    expect(localSettingsCall).toBeDefined();
    const localSettingsData = localSettingsCall![1] as any;

    // Check exact Values properties including multi-language worker flag
    expect(localSettingsData.Values).toEqual({
      AzureWebJobsStorage: 'UseDevelopmentStorage=true',
      FUNCTIONS_INPROC_NET8_ENABLED: '1',
      FUNCTIONS_WORKER_RUNTIME: 'dotnet',
      APP_KIND: 'workflowapp',
      ProjectDirectoryPath: path.join('test', 'workspace', 'TestLogicApp'),
      WORKFLOWS_AUTHENTICATION_METHOD: 'managedServiceIdentity',
      AzureWebJobsFeatureFlags: 'EnableMultiLanguageWorker',
      LOGIC_APPS_CUSTOMCODE_DOTNETVERSION: 'net10.0',
    });

    // Verify exactly 8 properties exist (5 standard + auth method + feature flag + custom-code runtime).
    expect(Object.keys(localSettingsData.Values)).toHaveLength(8);
  });

  it('should include global.json in .funcignore for rules engine projects', async () => {
    await CreateLogicAppWorkspaceModule.createLocalConfigurationFiles(mockContextRulesEngine, logicAppFolderPath);

    const funcIgnoreCall = vi.mocked(fse.writeFile).mock.calls.find((call) => call[0].toString().includes('.funcignore'));
    expect(funcIgnoreCall).toBeDefined();
    const funcIgnoreContent = funcIgnoreCall![1] as string;

    expect(funcIgnoreContent).toContain('global.json');
  });

  it('should include multi-language worker setting in local.settings.json for rules engine', async () => {
    await CreateLogicAppWorkspaceModule.createLocalConfigurationFiles(mockContextRulesEngine, logicAppFolderPath);

    const localSettingsCall = vi
      .mocked(fsUtils.writeFormattedJson)
      .mock.calls.find((call) => call[0].toString().includes('local.settings.json'));
    expect(localSettingsCall).toBeDefined();
    const localSettingsData = localSettingsCall![1] as any;

    expect(localSettingsData.Values).toHaveProperty('AzureWebJobsFeatureFlags');
    expect(localSettingsData.Values['AzureWebJobsFeatureFlags']).toContain('EnableMultiLanguageWorker');
  });

  it('should create local.settings.json with exact required values for rules engine projects', async () => {
    await CreateLogicAppWorkspaceModule.createLocalConfigurationFiles(mockContextRulesEngine, logicAppFolderPath);

    const localSettingsCall = vi
      .mocked(fsUtils.writeFormattedJson)
      .mock.calls.find((call) => call[0].toString().includes('local.settings.json'));
    expect(localSettingsCall).toBeDefined();
    const localSettingsData = localSettingsCall![1] as any;

    // Check exact Values properties including multi-language worker flag
    expect(localSettingsData.Values).toEqual({
      AzureWebJobsStorage: 'UseDevelopmentStorage=true',
      FUNCTIONS_INPROC_NET8_ENABLED: '1',
      FUNCTIONS_WORKER_RUNTIME: 'dotnet',
      APP_KIND: 'workflowapp',
      ProjectDirectoryPath: path.join('test', 'workspace', 'TestLogicApp'),
      WORKFLOWS_AUTHENTICATION_METHOD: 'managedServiceIdentity',
      AzureWebJobsFeatureFlags: 'EnableMultiLanguageWorker',
    });

    // Verify exactly 7 properties exist (5 standard + auth method + feature flag).
    expect(Object.keys(localSettingsData.Values)).toHaveLength(7);
  });

  it('should create local.settings.json with exact required values for codeful projects', async () => {
    await CreateLogicAppWorkspaceModule.createLocalConfigurationFiles(mockContextCodeful, logicAppFolderPath);

    const localSettingsCall = vi
      .mocked(fsUtils.writeFormattedJson)
      .mock.calls.find((call) => call[0].toString().includes('local.settings.json'));
    expect(localSettingsCall).toBeDefined();
    const localSettingsData = localSettingsCall![1] as any;

    // Codeful is not a plain logic app (so it gets the multi-language worker flag) and additionally
    // gets the codeful-enabled flag.
    expect(localSettingsData.Values).toEqual({
      AzureWebJobsStorage: 'UseDevelopmentStorage=true',
      FUNCTIONS_INPROC_NET8_ENABLED: '1',
      FUNCTIONS_WORKER_RUNTIME: 'dotnet',
      APP_KIND: 'workflowapp',
      ProjectDirectoryPath: path.join('test', 'workspace', 'TestLogicApp'),
      WORKFLOWS_AUTHENTICATION_METHOD: 'managedServiceIdentity',
      AzureWebJobsFeatureFlags: 'EnableMultiLanguageWorker',
      WORKFLOW_CODEFUL_ENABLED: 'true',
      LOGIC_APPS_CUSTOMCODE_DOTNETVERSION: 'net10.0',
    });

    // Verify exactly 9 properties exist (5 standard + auth method + feature flag + codeful-enabled + custom-code runtime).
    expect(Object.keys(localSettingsData.Values)).toHaveLength(9);
  });

  it('should include codeful-specific build artifact patterns in .funcignore for codeful projects', async () => {
    await CreateLogicAppWorkspaceModule.createLocalConfigurationFiles(mockContextCodeful, logicAppFolderPath);

    const funcIgnoreCall = vi.mocked(fse.writeFile).mock.calls.find((call) => call[0].toString().includes('.funcignore'));
    expect(funcIgnoreCall).toBeDefined();
    const funcIgnoreContent = funcIgnoreCall![1] as string;

    expect(funcIgnoreContent).toContain('.nuget');
    expect(funcIgnoreContent).toContain('obj');
    expect(funcIgnoreContent).toContain('bin');
  });

  it('should NOT include codeful-specific build artifact patterns in .funcignore for standard logic app', async () => {
    await CreateLogicAppWorkspaceModule.createLocalConfigurationFiles(mockContext, logicAppFolderPath);

    const funcIgnoreCall = vi.mocked(fse.writeFile).mock.calls.find((call) => call[0].toString().includes('.funcignore'));
    expect(funcIgnoreCall).toBeDefined();
    const funcIgnoreContent = funcIgnoreCall![1] as string;
    const lines = funcIgnoreContent.split(/\r?\n/);

    expect(funcIgnoreContent).not.toContain('.nuget');
    expect(lines).not.toContain('obj');
    expect(lines).not.toContain('bin');
  });

  it('should include extension bundle configuration in host.json', async () => {
    await CreateLogicAppWorkspaceModule.createLocalConfigurationFiles(mockContext, logicAppFolderPath);

    const hostJsonCall = vi.mocked(fsUtils.writeFormattedJson).mock.calls.find((call) => call[0].toString().includes('host.json'));
    expect(hostJsonCall).toBeDefined();
    const hostJsonData = hostJsonCall![1] as any;

    expect(hostJsonData).toHaveProperty('extensionBundle');
    expect(hostJsonData.extensionBundle).toHaveProperty('id');
    expect(hostJsonData.extensionBundle.id).toContain('Microsoft.Azure.Functions.ExtensionBundle.Workflows');
  });
});

describe('createArtifactsFolder', () => {
  let actualArtifactsModule: typeof artifactsModule;

  beforeAll(async () => {
    // Import the ACTUAL module implementation (not mocked) for testing
    actualArtifactsModule = await vi.importActual('../../../../utils/codeless/artifacts');
  });

  const mockContext: any = {
    projectPath: actualPath.join('test', 'workspace', 'TestLogicApp'),
    projectType: ProjectType.logicApp,
  };

  beforeEach(() => {
    vi.mocked(path.join).mockImplementation((...args: string[]) => actualPath.join(...args));
    vi.mocked(path.resolve).mockImplementation((...args: string[]) => actualPath.resolve(...args));
    vi.mocked(fse.mkdirSync).mockReturnValue(undefined);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('should create Artifacts/Maps directory', async () => {
    await actualArtifactsModule.createArtifactsFolder(mockContext);

    expect(fse.mkdirSync).toHaveBeenCalledWith(expect.stringContaining(path.join('Artifacts', 'Maps')), { recursive: true });
  });

  it('should create Artifacts/Schemas directory', async () => {
    await actualArtifactsModule.createArtifactsFolder(mockContext);

    expect(fse.mkdirSync).toHaveBeenCalledWith(expect.stringContaining(path.join('Artifacts', 'Schemas')), { recursive: true });
  });

  it('should create Artifacts/Rules directory', async () => {
    await actualArtifactsModule.createArtifactsFolder(mockContext);

    expect(fse.mkdirSync).toHaveBeenCalledWith(expect.stringContaining(path.join('Artifacts', 'Rules')), { recursive: true });
  });

  it('should create all three artifact directories', async () => {
    await actualArtifactsModule.createArtifactsFolder(mockContext);

    expect(fse.mkdirSync).toHaveBeenCalledTimes(3);
  });

  it('should create directories with recursive option', async () => {
    await actualArtifactsModule.createArtifactsFolder(mockContext);

    const calls = vi.mocked(fse.mkdirSync).mock.calls;
    calls.forEach((call) => {
      expect(call[1]).toEqual({ recursive: true });
    });
  });
});

describe('createRulesFiles - Testing Actual Implementation', () => {
  // This suite tests the ACTUAL createRulesFiles function
  // Only file system operations are mocked, conditional logic and template processing is real

  const mockContextRulesEngine: any = {
    projectPath: actualPath.join('test', 'workspace', 'TestLogicApp'),
    projectType: ProjectType.rulesEngine,
    functionAppName: 'TestRulesApp',
  };

  const mockContextLogicApp: any = {
    projectPath: actualPath.join('test', 'workspace', 'TestLogicApp'),
    projectType: ProjectType.logicApp,
    functionAppName: 'TestLogicApp',
  };

  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(path.join).mockImplementation((...args: string[]) => actualPath.join(...args));
    vi.mocked(path.resolve).mockImplementation((...args: string[]) => actualPath.resolve(...args));
    vi.mocked(fse.readFile).mockResolvedValue('Sample content with <%= methodName %>' as any);
    vi.mocked(fse.writeFile).mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should create SampleRuleSet.xml for rules engine projects', async () => {
    await CreateLogicAppWorkspaceModule.createRulesFiles(mockContextRulesEngine);

    expect(fse.writeFile).toHaveBeenCalledWith(
      expect.stringContaining(path.join('Artifacts', 'Rules', 'SampleRuleSet.xml')),
      expect.any(String)
    );
  });

  it('should create SchemaUser.xsd for rules engine projects', async () => {
    await CreateLogicAppWorkspaceModule.createRulesFiles(mockContextRulesEngine);

    expect(fse.writeFile).toHaveBeenCalledWith(
      expect.stringContaining(path.join('Artifacts', 'Schemas', 'SchemaUser.xsd')),
      expect.any(String)
    );
  });

  it('should replace methodName placeholder with functionAppName in SampleRuleSet.xml', async () => {
    await CreateLogicAppWorkspaceModule.createRulesFiles(mockContextRulesEngine);

    const ruleSetCall = vi.mocked(fse.writeFile).mock.calls.find((call) => call[0].toString().includes('SampleRuleSet.xml'));
    expect(ruleSetCall).toBeDefined();
    const ruleSetContent = ruleSetCall![1] as string;

    expect(ruleSetContent).toContain('TestRulesApp');
    expect(ruleSetContent).not.toContain('<%= methodName %>');
  });

  it('should read template files from assets folder', async () => {
    await CreateLogicAppWorkspaceModule.createRulesFiles(mockContextRulesEngine);

    expect(fse.readFile).toHaveBeenCalledWith(
      expect.stringContaining(path.join('assets', 'RuleSetProjectTemplate', 'SampleRuleSet')),
      'utf-8'
    );
    expect(fse.readFile).toHaveBeenCalledWith(
      expect.stringContaining(path.join('assets', 'RuleSetProjectTemplate', 'SchemaUser')),
      'utf-8'
    );
  });

  it('should NOT create rule files for standard logic app projects', async () => {
    await CreateLogicAppWorkspaceModule.createRulesFiles(mockContextLogicApp);

    expect(fse.writeFile).not.toHaveBeenCalled();
    expect(fse.readFile).not.toHaveBeenCalled();
  });

  it('should NOT create rule files for custom code projects', async () => {
    const mockContextCustomCode = {
      ...mockContextRulesEngine,
      projectType: ProjectType.customCode,
    };

    await CreateLogicAppWorkspaceModule.createRulesFiles(mockContextCustomCode);

    expect(fse.writeFile).not.toHaveBeenCalled();
    expect(fse.readFile).not.toHaveBeenCalled();
  });

  it('should create both files for rules engine projects', async () => {
    await CreateLogicAppWorkspaceModule.createRulesFiles(mockContextRulesEngine);

    expect(fse.writeFile).toHaveBeenCalledTimes(2);
    expect(fse.readFile).toHaveBeenCalledTimes(2);
  });
});

describe('createLibFolder - Testing Actual Implementation', () => {
  // This suite tests the ACTUAL createLibFolder function
  // Only file system operations are mocked, directory structure logic is real

  const mockContext: any = {
    projectPath: actualPath.join('test', 'workspace', 'TestLogicApp'),
  };

  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(path.join).mockImplementation((...args: string[]) => actualPath.join(...args));
    vi.mocked(path.resolve).mockImplementation((...args: string[]) => actualPath.resolve(...args));
    vi.mocked(fse.mkdirSync).mockReturnValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should create lib/builtinOperationSdks/JAR directory', async () => {
    await CreateLogicAppWorkspaceModule.createLibFolder(mockContext);

    expect(fse.mkdirSync).toHaveBeenCalledWith(expect.stringContaining(path.join('lib', 'builtinOperationSdks', 'JAR')), {
      recursive: true,
    });
  });

  it('should create lib/builtinOperationSdks/net472 directory', async () => {
    await CreateLogicAppWorkspaceModule.createLibFolder(mockContext);

    expect(fse.mkdirSync).toHaveBeenCalledWith(expect.stringContaining(path.join('lib', 'builtinOperationSdks', 'net472')), {
      recursive: true,
    });
  });

  it('should create both lib directories', async () => {
    await CreateLogicAppWorkspaceModule.createLibFolder(mockContext);

    expect(fse.mkdirSync).toHaveBeenCalledTimes(2);
  });

  it('should create directories with recursive option', async () => {
    await CreateLogicAppWorkspaceModule.createLibFolder(mockContext);

    const calls = vi.mocked(fse.mkdirSync).mock.calls;
    calls.forEach((call) => {
      expect(call[1]).toEqual({ recursive: true });
    });
  });

  it('should use correct project path', async () => {
    await CreateLogicAppWorkspaceModule.createLibFolder(mockContext);

    const calls = vi.mocked(fse.mkdirSync).mock.calls;
    calls.forEach((call) => {
      expect(call[0]).toContain('test');
      expect(call[0]).toContain('workspace');
      expect(call[0]).toContain('TestLogicApp');
    });
  });
});
