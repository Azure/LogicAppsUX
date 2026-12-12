import type { IWorkerRuntime } from './cliFeed';
import type { FuncVersion } from './functions';
import type { IParsedHostJson } from './host';
import type { ProjectLanguage } from './language';
import type { TargetFramework, ProjectPackageType, WorkflowType } from './workflow';
import type { IActionContext } from '@microsoft/vscode-azext-utils';
import type { Uri, WorkspaceFolder } from 'vscode';

export const ProjectName = {
  export: 'export',
  overview: 'overview',
  review: 'review',
  designer: 'designer',
  dataMapper: 'dataMapper',
  connectionView: 'connectionView',
  createWorkspace: 'createWorkspace',
  addProject: 'addProject',
  createWorkspaceFromPackage: 'createWorkspaceFromPackage',
  createLogicApp: 'createLogicApp',
  createWorkflow: 'createWorkflow',
  createWorkspaceStructure: 'createWorkspaceStructure',
} as const;
export type ProjectNameType = (typeof ProjectName)[keyof typeof ProjectName];

export const ProjectSource = {
  Remote: 'Remote',
  Local: 'Local',
} as const;
export type ProjectSource = (typeof ProjectSource)[keyof typeof ProjectSource];

export const ProjectAccess = {
  ReadOnly: 'ReadOnly',
  ReadWrite: 'ReadWrite',
} as const;
export type ProjectAccess = (typeof ProjectAccess)[keyof typeof ProjectAccess];

export const ProjectResource = {
  Functions: 'Functions',
  Function: 'Function',
  Workflows: 'Workflows',
  Workflow: 'Workflow',
  Configurations: 'Configurations',
  Connections: 'Connections',
  Connection: 'Connection',
  Parameters: 'Parameters',
  Parameter: 'Parameter',
} as const;
export type ProjectResource = (typeof ProjectResource)[keyof typeof ProjectResource];

export type ProjectVersion = '~1' | '~2' | '~3' | '~4';

export type ApplicationSettings = { [propertyName: string]: string };

export type FuncHostRequest = { url: string; rejectUnauthorized?: boolean };

export interface IProjectTreeItem {
  source: ProjectSource;
  getHostRequest(context: IActionContext): Promise<FuncHostRequest>;
  getHostJson(context: IActionContext): Promise<IParsedHostJson>;
  getVersion(context: IActionContext): Promise<FuncVersion>;
  getApplicationSettings(context: IActionContext): Promise<ApplicationSettings>;
  setApplicationSetting(context: IActionContext, key: string, value: string): Promise<void>;
}

export interface IProjectWizardContext extends IActionContext {
  functionFolderName?: string;
  functionAppNamespace?: string;
  functionAppName?: string;
  customCodeFunctionName?: string;
  functionFolderPath?: string;
  projectPath: string;
  version: FuncVersion;
  workspacePath: string;
  workspaceFilePath?: string;
  workspaceFolder: WorkspaceFolder | undefined;
  projectTemplateKey: string | undefined;
  isCodeless?: boolean;
  language?: ProjectLanguage;
  languageFilter?: RegExp;
  workerRuntime?: IWorkerRuntime;
  openBehavior?: OpenBehavior;
  workspaceName?: string;
  projectPackageType?: ProjectPackageType;
  generateFromOpenAPI?: boolean;
  openApiSpecificationFile?: Uri[];
  targetFramework?: TargetFramework;
  projectType?: ProjectType;
  shouldCreateLogicAppProject?: boolean;
  isWorkspaceWithFunctions?: boolean;
  logicAppName?: string;
  logicAppHostPath?: string;
  packagePath?: string;
  deploymentScriptType?: DeploymentScriptType;
  MSIenabled?: boolean;
}

export interface IWebviewProjectContext extends IActionContext {
  workspaceFilePath: string;
  workspaceProjectPath: ITargetDirectory;
  workspaceName: string;
  logicAppName: string;
  logicAppType: ProjectType;
  projectPackageType?: ProjectPackageType;
  targetFramework?: TargetFramework;
  workflowName: string;
  workflowType?: WorkflowType;
  functionFolderName?: string;
  functionName?: string;
  functionNamespace?: string;
  shouldCreateLogicAppProject: boolean;
  isDevContainerProject: boolean;
  selectedProjects?: {
    logicApp: boolean;
    customCode: boolean;
    dataMap: boolean;
  };
  logicAppFolderName?: string;
  customCodeType?: 'customCode' | 'rulesEngine';
  dataMapName?: string;
  dataMapFolderName?: string;
  openBehavior?: OpenBehavior;
}

export const OpenBehavior = {
  addToWorkspace: 'AddToWorkspace',
  openInNewWindow: 'OpenInNewWindow',
  openInCurrentWindow: 'OpenInCurrentWindow',
  alreadyOpen: 'AlreadyOpen',
  dontOpen: 'DontOpen',
} as const;
export type OpenBehavior = (typeof OpenBehavior)[keyof typeof OpenBehavior];

export const ProjectType = {
  logicApp: 'logicApp',
  customCode: 'customCode',
  rulesEngine: 'rulesEngine',
  codeful: 'codeful',
} as const;
export type ProjectType = (typeof ProjectType)[keyof typeof ProjectType];

export const DeploymentScriptType = {
  azureDevOpsPipeline: 'azureDevOpsPipeline',
  azureDeploymentCenter: 'azureDeploymentCenter',
} as const;
export type DeploymentScriptType = (typeof DeploymentScriptType)[keyof typeof DeploymentScriptType];

// Standard deploys to App Service, Hybrid deploys to Container Apps.
export const DeploymentTargetType = {
  standard: 'standard',
  hybrid: 'hybrid',
} as const;
export type DeploymentTargetType = (typeof DeploymentTargetType)[keyof typeof DeploymentTargetType];

export const RouteName = {
  export: 'export',
  instance_selection: 'instance-selection',
  workflows_selection: 'workflows-selection',
  validation: 'validation',
  overview: 'overview',
  summary: 'summary',
  status: 'status',
  review: 'review',
  designer: 'designer',
  dataMapper: 'dataMapper',
  connectionView: 'connectionView',
  createWorkspace: 'createWorkspace',
  createWorkspaceFromPackage: 'createWorkspaceFromPackage',
  createLogicApp: 'createLogicApp',
  createWorkspaceStructure: 'createWorkspaceStructure',
  createWorkflow: 'createWorkflow',
};

export type RouteNameType = (typeof RouteName)[keyof typeof RouteName];
export interface ITargetDirectory {
  fsPath: string;
  path: string;
}
