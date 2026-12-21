import type { Artifacts, FileDetails } from './artifact';
import type { Parameter } from './parameter';
import type { LogicAppsV2 } from '@microsoft/logic-apps-shared';

export interface ILocalSettingsJson {
  IsEncrypted?: boolean;
  Values?: { [key: string]: string };
  Host?: { [key: string]: string };
  ConnectionStrings?: { [key: string]: string };
}

export interface DesignerPanelMetadata {
  panelId: string;
  appSettingNames?: string[];
  standardApp: StandardWorkflow;
  connectionsData: string;
  parametersData: Record<string, Parameter>;
  customCodeData?: Record<string, string>;
  localSettings: Record<string, string>;
  azureDetails: AzureConnectorDetails;
  workflowDetails: Record<string, any>;
  workflowName: string;
  artifacts: Artifacts;
  workflowContent?: any;
  configuredWebhookEndpoint?: string;
  accessToken?: string;
  schemaArtifacts: FileDetails[];
  mapArtifacts: Record<string, FileDetails[]>;
  extensionBundleVersion?: string;
  renderedWorkflows?: Array<StandardWorkflow & { name: string }>;
  renderedWorkflowSource?: RenderedWorkflowSource;
}

export interface RenderedWorkflowSource {
  providerTypeName: string;
  sourceFilePath: string;
  buildTimeUtc?: string;
  sourceIsNewerThanBuild: boolean;
}

export interface CompleteFileSystemConnectionData {
  connectionName: string;
  connection: any;
  error: string;
}

export interface StandardWorkflow {
  statelessRunMode?: string;
  definition: LogicAppsV2.WorkflowDefinition;
  name?: string;
  stateful?: boolean;
  kind: string;
  operationOptions?: string;
}

export interface AzureConnectorDetails {
  enabled: boolean;
  accessToken?: string;
  location?: string;
  resourceGroupName?: string;
  subscriptionId?: string;
  tenantId?: string;
  clientId?: string;
  workflowManagementBaseUrl?: string;
  defaultHostName?: string;
}

export interface WorkflowParameter {
  type: string;
  value?: any;
  defaultValue?: any;
  allowedValues?: any[];
  metadata?: any;
}

export interface IWorkflowFileContent {
  name: string;
  definition: any; // Work to be done
  kind: string;
  runtimeConfiguration: {
    statelessRunMode: string;
    operationOptions: string;
  };
}

export interface ICallbackUrlResponse {
  value: string;
  method: string;
  basePath?: string;
  relativePath?: string;
  relativeParameters?: [];
  queries?: Record<string, any>;
}

export const ProjectPackageType = {
  Nuget: 'Nuget',
  Bundle: 'Bundle',
} as const;
export type ProjectPackageType = (typeof ProjectPackageType)[keyof typeof ProjectPackageType];

export interface ISettingToAdd {
  key: string;
  value: string | boolean | Record<string, any>;
  prefix?: string;
}

export interface IWorkflowStateTypeStepOptions {
  isProjectWizard: boolean;
  templateId: string | undefined;
  triggerSettings: { [key: string]: string | undefined } | undefined;
}

export const MismatchBehavior = {
  /**
   * Asks the user if they want to overwrite
   */
  Prompt: 'Prompt',

  /**
   * Overwrites without prompting
   */
  Overwrite: 'Overwrite',

  /**
   * Returns without changing anything
   */
  DontChange: 'DontChange',
} as const;
export type MismatchBehavior = (typeof MismatchBehavior)[keyof typeof MismatchBehavior];

export const TargetFramework = {
  NetFx: 'net472',
  Net8: 'net8',
  Net10: 'net10.0',
} as const;
export type TargetFramework = (typeof TargetFramework)[keyof typeof TargetFramework];

export const WorkflowType = {
  stateful: 'Stateful-Codeless',
  stateless: 'Stateless-Codeless',
  agentic: 'Agentic-Codeless',
  agent: 'Agent-Codeless',
  statefulCodeful: 'Stateful-Codeful',
  statelessCodeful: 'Stateless-Codeful',
  agenticCodeful: 'Agentic-Codeful',
  agentCodeful: 'Agent-Codeful',
} as const;
export type WorkflowType = (typeof WorkflowType)[keyof typeof WorkflowType];
