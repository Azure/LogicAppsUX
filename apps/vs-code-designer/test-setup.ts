import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';
import { COMMON_ERRORS } from './src/constants';
import type { IActionContext } from '@microsoft/vscode-azext-utils';

// https://testing-library.com/docs/react-testing-library/api#cleanup
afterEach(() => cleanup());

vi.mock('@microsoft/vscode-azext-azureutils', () => ({
  ResourceGroupListStep: class ResourceGroupListStep {},
}));

vi.mock('@microsoft/vscode-azext-azureauth', () => ({
  getSessionFromVSCode: vi.fn(() => Promise.resolve({})), // example of a mocked function
  getConfiguredAzureEnv: vi.fn(),
  AzureDevOpsSubscriptionProvider: class AzureDevOpsSubscriptionProvider {},
  VSCodeAzureSubscriptionProvider: class VSCodeAzureSubscriptionProvider {},
}));

vi.mock('@microsoft/vscode-azext-utils', () => {
  return {
    AzureWizardExecuteStep: vi.fn().mockImplementation(() => {
      return {};
    }),
    AzureWizardPromptStep: vi.fn().mockImplementation(() => {
      return {};
    }),
    AzureWizard: class {
      async prompt() {}
      async execute() {}
    },
    nonNullProp: vi.fn(),
    nonNullValue: vi.fn(),
    callWithTelemetryAndErrorHandling: (_key: string, callback: (context: IActionContext) => any) => {
      // Simply invoke the callback with a fake telemetry context.
      return callback({
        telemetry: { properties: {}, measurements: {} },
        errorHandling: { issueProperties: {} },
        ui: {
          onDidFinishPrompt: vi.fn(),
          showQuickPick: vi.fn(),
          showInputBox: vi.fn(),
          showWarningMessage: vi.fn(),
          showOpenDialog: vi.fn(),
          showWorkspaceFolderPick: vi.fn(),
        },
        valuesToMask: [],
      });
    },
    parseError: vi.fn(() => {
      return { message: 'error' };
    }),
    UserCancelledError: class UserCancelledError extends Error {
      constructor() {
        super(COMMON_ERRORS.OPERATION_CANCELLED);
      }
    },
    DialogResponses: vi.fn(),
    AzExtTreeItem: class AzExtTreeItem {},
    AzExtParentTreeItem: class AzExtParentTreeItem {},
    openUrl: vi.fn(),
  };
});

vi.mock('os', () => ({
  type: vi.fn(() => 'Darwin'),
  release: vi.fn(() => '23.1.0'),
  arch: vi.fn(() => 'x64'),
  homedir: vi.fn(() => '/Users/testuser'),
  tmpdir: vi.fn(() => '/tmp'),
  platform: vi.fn(() => 'darwin'),
  EOL: '\n',
}));

vi.mock('fs', () => ({
  existsSync: vi.fn(),
  mkdirSync: vi.fn(),
  chmodSync: vi.fn(),
  createWriteStream: vi.fn(),
  createReadStream: vi.fn(),
  readdirSync: vi.fn(() => []),
  readFileSync: vi.fn(),
  realpathSync: Object.assign(
    vi.fn((value: string) => value),
    { native: vi.fn((value: string) => value) }
  ),
  writeFileSync: vi.fn(),
  renameSync: vi.fn(),
  rmSync: vi.fn(),
  statSync: vi.fn(() => ({
    isDirectory: vi.fn(() => false),
  })),
  promises: {
    stat: vi.fn(),
  },
  dirent: vi.fn().mockImplementation(() => ({
    isDirectory: vi.fn().mockImplementation(() => {
      return true;
    }),
  })),
}));

vi.mock('fs-extra', () => ({
  writeFile: vi.fn(() => Promise.resolve()),
  ensureDir: vi.fn(() => Promise.resolve()),
  readFile: vi.fn(() => Promise.resolve()),
  pathExists: vi.fn(() => Promise.resolve()),
  existsSync: vi.fn(() => {}),
  readdir: vi.fn(),
  stat: vi.fn(),
  statSync: vi.fn(() => ({
    isDirectory: () => false,
  })),
}));

vi.mock('child_process');

vi.mock('util');

vi.mock('axios');

vi.mock('vscode-languageclient/node', () => ({
  LanguageClient: vi.fn().mockImplementation(() => ({
    start: vi.fn(),
    stop: vi.fn(),
  })),
}));

vi.mock('vscode', () => ({
  ShellExecution: class {
    constructor(
      public commandLine: string,
      public options?: { env?: Record<string, string> }
    ) {}
  },
  ProcessExecution: class {
    constructor(
      public process: string,
      public args: string[] = [],
      public options?: { env?: Record<string, string> }
    ) {}
  },
  window: {
    showInformationMessage: vi.fn(),
    showErrorMessage: vi.fn(),
    showWarningMessage: vi.fn(),
    createWebviewPanel: vi.fn(() => ({
      webview: { html: '', onDidReceiveMessage: vi.fn(), postMessage: vi.fn() },
      onDidDispose: vi.fn(),
      onDidChangeViewState: vi.fn(),
      iconPath: undefined,
    })),
    withProgress: vi.fn((_opts: any, task: any) => task({ report: vi.fn() })),
  },
  workspace: {
    workspaceFolders: [],
    name: 'test-workspace',
    updateWorkspaceFolders: vi.fn(),
    fs: {
      readFile: vi.fn(),
      readDirectory: vi.fn(),
    },
    getConfiguration: vi.fn().mockReturnValue({
      get: vi.fn(),
      has: vi.fn().mockReturnValue(false),
      inspect: vi.fn(),
      update: vi.fn(),
    }),
  },
  Uri: {
    file: (p: string) => ({ fsPath: p, toString: () => p }),
    parse: (s: string) => ({ fsPath: s, toString: () => s }),
  },
  commands: {
    executeCommand: vi.fn(),
  },
  EventEmitter: vi.fn().mockImplementation(() => ({
    getUser: vi.fn(),
  })),
  FileType: {
    File: 'file',
    Directory: 'directory',
  },
  ConfigurationTarget: {
    Global: 1,
    Workspace: 2,
    WorkspaceFolder: 3,
  },
  ViewColumn: {
    Active: -1,
    Beside: -2,
    One: 1,
    Two: 2,
  },
  ProgressLocation: {
    Notification: 15,
    SourceControl: 1,
    Window: 10,
  },
  env: {
    clipboard: {
      writeText: vi.fn(),
    },
    sessionId: 'test-session-id',
    appName: 'Visual Studio Code',
    uriScheme: 'vscode',
    asExternalUri: vi.fn((uri: any) => Promise.resolve(uri)),
    openExternal: vi.fn(),
  },
  version: '1.85.0',
}));

vi.mock('./src/extensionVariables', () => ({
  ext: {
    outputChannel: {
      show: vi.fn(),
      appendLog: vi.fn(),
      appendLine: vi.fn(),
    },
    designTimeInstances: new Map(),
    runtimeInstances: new Map(),
    pinnedBundleVersion: new Map(),
    currentBundleVersion: new Map(),
    extensionVersion: '1.0.0',
    latestBundleVersion: '1.2.3',
    prefix: 'azureLogicAppsStandard',
    getWorkflowRuntimeBaseUrl: vi.fn(() => 'http://localhost:7071/runtime/webhooks/workflow/api/management'),
    webViewKey: {
      designerLocal: 'designerLocal',
      designerLocalV2: 'designerLocalV2',
      designerAzure: 'designerAzure',
      designerAzureV2: 'designerAzureV2',
      monitoring: 'monitoring',
      export: 'export',
      overview: 'overview',
      createWorkspace: 'createWorkspace',
      createWorkspaceFromPackage: 'createWorkspaceFromPackage',
      createLogicApp: 'createLogicApp',
      createWorkspaceStructure: 'createWorkspaceStructure',
    },
  },
}));
