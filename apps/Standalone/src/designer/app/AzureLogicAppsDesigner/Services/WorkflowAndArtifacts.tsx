import { environment } from '../../../../environments/environment';
import type { CallbackInfo, ConnectionsData, Note, ParametersData, Workflow } from '../Models/Workflow';
import { Artifact } from '../Models/Workflow';
import { validateResourceId } from '../Utilities/resourceUtilities';
import { convertDesignerWorkflowToConsumptionWorkflow } from './ConsumptionSerializationHelpers';
import { getReactQueryClient, runsQueriesKeys } from '@microsoft/logic-apps-designer';
import type { CustomCodeFileNameMapping, ServerNotificationData, AllCustomCodeFiles } from '@microsoft/logic-apps-designer';
import {
  CustomCodeService,
  LogEntryLevel,
  LoggerService,
  StandardManagementError,
  isStandardManagementError,
  equals,
  getAppFileForFileExtension,
} from '@microsoft/logic-apps-shared';
import type {
  AgentQueryParams,
  AgentURL,
  LogicAppsV2,
  McpServer,
  StandardManagementHttpClient,
  UploadFile,
  VFSObject,
} from '@microsoft/logic-apps-shared';
import axios from 'axios';
import jwt_decode from 'jwt-decode';
import { useQuery } from '@tanstack/react-query';
import { isSuccessResponse } from './HttpClient';
import { fetchFileData, fetchFilesFromFolder } from './vfsService';
import { HybridAppUtility, hybridApiVersion } from '../Utilities/HybridAppUtilities';
import type { HostingPlanTypes } from '../../../state/workflowLoadingSlice';
import { ArmParser } from '../Utilities/ArmParser';
import { armOnlyStandardManagement, getStandardManagementCacheKey } from './StandardManagement';

const baseUrl = 'https://management.azure.com';
const standardApiVersion = '2020-06-01';
const consumptionApiVersion = '2019-05-01';
const consumptionListApiKeysVersion = '2016-10-01';
const apiKeyExpiryMs = 86400000; // 24 hours in milliseconds

export const useConnectionsData = (appId?: string, enabled = true) => {
  return useQuery(['getConnectionsData', appId], async () => getConnectionsData(appId as string), {
    enabled: !!appId && enabled,
    refetchOnMount: false,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
  });
};

export const getConnectionsData = async (appId: string): Promise<ConnectionsData> => {
  const uri = `${baseUrl}${appId}/workflowsconfiguration/connections?api-version=2018-11-01`;
  try {
    const response = await axios.get(uri, {
      headers: {
        Authorization: `Bearer ${environment.armToken}`,
      },
    });
    const { files, health } = response.data.properties;
    if (equals(health.state, 'healthy')) {
      return files['connections.json'];
    }
    const { error } = health;
    throw new Error(error.message);
  } catch {
    return {};
  }
};

export const useParametersData = (appId?: string, enabled = true) => {
  return useQuery(['getParametersData', appId], async () => getParametersData(appId as string), {
    enabled: !!appId && enabled,
    refetchOnMount: false,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
  });
};

export const getParametersData = async (appId: string): Promise<ParametersData> => {
  const uri = `${baseUrl}${appId}/hostruntime/admin/vfs/parameters.json?api-version=2018-11-01&relativepath=1`;
  try {
    const response = await axios.get(uri, {
      headers: {
        'If-Match': '*',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${environment.armToken}`,
      },
    });
    return response.data;
  } catch {
    return {};
  }
};

export const useWorkflowAndArtifactsStandard = (workflowId: string) => {
  return useQuery(
    ['workflowArtifactsStandard', workflowId],
    async () => {
      const artifacts = [Artifact.ConnectionsFile, Artifact.ParametersFile, Artifact.DraftConnectionsFile, Artifact.DraftParametersFile];
      const uri = `${baseUrl}${validateResourceId(workflowId)}?api-version=${
        HybridAppUtility.isHybridLogicApp(workflowId) ? hybridApiVersion : standardApiVersion
      }&$expand=${artifacts.join(',')}`;
      const response = await axios.get(uri, {
        headers: {
          Authorization: `Bearer ${environment.armToken}`,
          'if-match': '*',
        },
      });

      return response.data;
    },
    {
      refetchOnMount: false,
      refetchOnReconnect: false,
      refetchOnWindowFocus: false,
    }
  );
};

export const useAllCustomCodeFiles = (appId?: string, workflowName?: string, isHybridLogicApp?: boolean) => {
  return useQuery({
    ...customCodeQueryOptions(appId, workflowName, isHybridLogicApp),
    select: (data) => data.files,
  });
};

export const useAllCustomCodeFilesWithMetadata = (appId?: string, workflowName?: string, isHybridLogicApp?: boolean) => {
  return useQuery(customCodeQueryOptions(appId, workflowName, isHybridLogicApp));
};

const customCodeQueryOptions = (appId?: string, workflowName?: string, isHybridLogicApp?: boolean) => ({
  queryKey: ['workflowCustomCodeWithMetadata', appId, workflowName],
  queryFn: () => getAllCustomCodeFiles(appId, workflowName, isHybridLogicApp),
  enabled: !!appId && !!workflowName,
  refetchOnMount: false,
  refetchOnReconnect: false,
  refetchOnWindowFocus: false,
});

interface HostJSON {
  managedDependency?: {
    enabled: boolean;
  };
  version?: string;
  extensionBundle?: {
    id?: string;
    version?: string;
  };
}

// we want to eventually move this logic to the backend that way we don't increase save time fetching files
export const getCustomCodeAppFiles = async (
  appId?: string,
  customCodeFiles?: CustomCodeFileNameMapping
): Promise<Record<string, string>> => {
  // only powershell files have custom app files
  // to reduce the number of requests, we only check if there are any modified powershell files
  if (!customCodeFiles || !Object.values(customCodeFiles).some((file) => file.isModified && file.fileExtension === '.ps1')) {
    return {};
  }
  const appFiles: Record<string, string> = {};
  const uri = `${baseUrl}${appId}/hostruntime/admin/vfs`;
  const vfsObjects: VFSObject[] = await fetchFilesFromFolder(uri);
  if (vfsObjects.find((file) => file.name === 'host.json')) {
    try {
      const response = await fetchFileData<HostJSON>(`${uri}/host.json`);
      if (!response.managedDependency?.enabled) {
        response.managedDependency = {
          enabled: true,
        };
        appFiles['host.json'] = JSON.stringify(response, null, 2);
      }
    } catch (error) {
      const errorMessage = `Failed to parse Host.json: ${error}`;
      LoggerService().log({
        level: LogEntryLevel.Error,
        area: 'serializeCustomcode',
        message: errorMessage,
        error: error instanceof Error ? error : undefined,
      });
    }
  }
  if (!vfsObjects.find((file) => file.name === 'requirements.psd1')) {
    appFiles['requirements.psd1'] = getAppFileForFileExtension('.ps1');
  }
  return appFiles;
};

const getAllCustomCodeFiles = async (
  appId?: string,
  workflowName?: string,
  isHybridLogicApp?: boolean
): Promise<{ files: Record<string, string>; metadata: Record<string, VFSObject> }> => {
  if (isHybridLogicApp) {
    return { files: {}, metadata: {} };
  }
  const customCodeFiles: Record<string, string> = {};
  const uri = `${baseUrl}${appId}/hostruntime/admin/vfs/${workflowName}`;
  const vfsObjects = await fetchFilesFromFolder(uri);

  const filesData = await Promise.all(
    vfsObjects
      .filter((file) => file.name !== Artifact.WorkflowFile)
      .map(async (file) => {
        const response = await fetchFileData<string>(`${uri}/${file.name}`);
        return { name: file.name, data: response };
      })
  );

  filesData.forEach((file) => {
    customCodeFiles[file.name] = file.data;
  });

  return { files: customCodeFiles, metadata: Object.fromEntries(vfsObjects.map((file) => [file.name, file])) };
};

export const useWorkflowAndArtifactsConsumption = (workflowId: string, isDraft = false) => {
  return useQuery(['workflowArtifactsConsumption', workflowId, isDraft], () => getWorkflowAndArtifactsConsumption(workflowId, isDraft), {
    refetchOnMount: false,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
  });
};

export const getWorkflowAndArtifactsConsumption = async (workflowId: string, isDraft = false): Promise<Workflow> => {
  const uri = `${baseUrl}${workflowId}${isDraft ? '/drafts/default' : ''}?api-version=${consumptionApiVersion}`;
  const response = await axios.get(uri, {
    headers: {
      Authorization: `Bearer ${environment.armToken}`,
    },
  });
  return response.data;
};

export const useRunInstanceStandard = (
  workflowName: string,
  appId?: string,
  runId?: string,
  standardManagement = armOnlyStandardManagement
) => {
  return useQuery(
    [runsQueriesKeys.useRunInstance, appId, workflowName, runId, getStandardManagementCacheKey(standardManagement)],
    async () => {
      if (!appId) {
        return;
      }
      if (HybridAppUtility.isHybridLogicApp(appId)) {
        return HybridAppUtility.getProxy<LogicAppsV2.RunInstanceDefinition>(
          `${baseUrl}${appId}/hostruntime/runtime/webhooks/workflow/api/management/workflows/${workflowName}/runs/${runId}?$expand=properties/actions,workflow/properties`,
          null,
          {
            Authorization: `Bearer ${environment.armToken}`,
          }
        );
      }

      return getRunInstanceStandard(workflowName, appId, runId, standardManagement);
    },
    {
      enabled: !!workflowName && !!runId,
      refetchOnMount: false,
      refetchOnReconnect: false,
      refetchOnWindowFocus: false,
    }
  );
};

export const getRunInstanceStandard = async (
  workflowName: string,
  appId: string,
  runId?: string,
  standardManagement = armOnlyStandardManagement
): Promise<LogicAppsV2.RunInstanceDefinition> => {
  const legacyRequest = async () => {
    const results = await axios.get<LogicAppsV2.RunInstanceDefinition>(
      `${baseUrl}${appId}/hostruntime/runtime/webhooks/workflow/api/management/workflows/${workflowName}/runs/${runId}?api-version=2018-11-01&$expand=properties/actions,workflow/properties`,
      { headers: { Authorization: `Bearer ${environment.armToken}` } }
    );
    return results.data;
  };
  if (await standardManagement.isEnabled()) {
    return standardManagement.getRun<LogicAppsV2.RunInstanceDefinition>(
      {
        uri: `${baseUrl}${appId}/hostruntime/runtime/webhooks/workflow/api/management/workflows/${workflowName}/runs/${runId}?api-version=2018-11-01&$expand=properties/actions,workflow/properties`,
      },
      legacyRequest
    );
  }
  return legacyRequest();
};

export const useRunInstanceConsumption = (workflowname: string, appId?: string, runId?: string) => {
  return useQuery(
    [runsQueriesKeys.useRunInstance, workflowname, runId],
    async () => {
      const results = await axios.get<LogicAppsV2.RunInstanceDefinition>(
        `${baseUrl}${appId}/runs/${runId}?api-version=${consumptionApiVersion}&$expand=properties/actions,workflow/properties`,
        {
          headers: {
            Authorization: `Bearer ${environment.armToken}`,
          },
        }
      );
      return results.data;
    },
    {
      enabled: !!workflowname && !!runId,
      refetchOnMount: false,
      refetchOnReconnect: false,
      refetchOnWindowFocus: false,
    }
  );
};

export const listCallbackUrl = async (
  workflowId: string,
  triggerName: string | undefined,
  isConsumption = false,
  standardManagement = armOnlyStandardManagement
): Promise<CallbackInfo> => {
  return getReactQueryClient().fetchQuery(
    ['callbackUrl', workflowId, triggerName, getStandardManagementCacheKey(standardManagement)],
    async () => {
      let callbackInfo: any;
      if (triggerName) {
        const authToken = {
          Authorization: `Bearer ${environment.armToken}`,
        };
        if (HybridAppUtility.isHybridLogicApp(workflowId)) {
          callbackInfo = await HybridAppUtility.postProxy(
            `${baseUrl}${workflowId}/triggers/${triggerName}/listCallbackUrl`,
            null,
            authToken
          );
        } else if (isConsumption) {
          const result = await axios.post(
            `${baseUrl}${workflowId}/triggers/${triggerName}/listCallbackUrl?api-version=${
              isConsumption ? '2016-10-01' : standardApiVersion
            }`,
            null,
            {
              headers: {
                ...authToken,
              },
            }
          );
          callbackInfo = result.data;
        } else {
          const legacyRequest = async () => {
            const result = await axios.post(
              `${baseUrl}${workflowId}/triggers/${triggerName}/listCallbackUrl?api-version=${standardApiVersion}`,
              null,
              { headers: authToken }
            );
            return result.data;
          };
          if (await standardManagement.isEnabled()) {
            callbackInfo = await standardManagement.getCallbackUrl(
              {
                uri: `${baseUrl}${workflowId}/triggers/${triggerName}/listCallbackUrl?api-version=${standardApiVersion}`,
                content: null,
                headers: authToken,
              },
              legacyRequest
            );
          } else {
            callbackInfo = await legacyRequest();
          }
        }
      } else {
        callbackInfo = {
          basePath: '',
          method: '',
          queries: {},
          value: '',
        };
      }

      let callbackUri: URL;
      if (callbackInfo.relativePath) {
        callbackUri = new URL(`${callbackInfo.basePath}${validateResourceId(callbackInfo.relativePath)}`);
        Object.entries(callbackInfo.queries).forEach(([key, value]) => callbackUri.searchParams.append(key, (value as any) ?? ''));
      } else {
        callbackUri = callbackInfo.value;
      }

      return {
        method: callbackInfo.method,
        value: callbackUri.toString(),
      };
    }
  );
};

// Helper function to fetch A2A authentication key
export const fetchA2AAuthKey = async (
  siteResourceId: string,
  workflowName: string,
  isDraftMode?: boolean,
  standardManagement = armOnlyStandardManagement
) => {
  const currentDate: Date = new Date();
  if (isDraftMode) {
    const uri = `${baseUrl}${siteResourceId}/hostruntime/runtime/webhooks/workflow/api/management/workflows/${workflowName}/listDraftApiKeys?api-version=2018-11-01`;
    const content = {
      expiry: new Date(currentDate.getTime() + 86400000).toISOString(),
      keyType: 'Primary',
    };
    const legacyRequest = async () => {
      const response = await axios.post(uri, content, { headers: { Authorization: `Bearer ${environment.armToken}` } });
      return response.data;
    };
    if (await standardManagement.isEnabled()) {
      return standardManagement.getDraftAgentKeys({ uri, content }, legacyRequest);
    }
    return legacyRequest();
  }

  const response = await axios.post(
    `${baseUrl}${siteResourceId}/hostruntime/runtime/webhooks/workflow/api/management/workflows/${workflowName}/listApiKeys?api-version=2018-11-01`,
    {
      expiry: new Date(currentDate.getTime() + 86400000).toISOString(),
      keyType: 'Primary',
    },
    {
      headers: {
        Authorization: `Bearer ${environment.armToken}`,
      },
    }
  );
  return response.data;
};

// Helper function to fetch EasyAuth
const fetchAuthentication = async (siteResourceId: string) => {
  try {
    const response = await axios.post(`${baseUrl}${siteResourceId}/config/authsettings/list?api-version=${standardApiVersion}`, null, {
      headers: {
        Authorization: `Bearer ${environment.armToken}`,
      },
    });
    return response.data;
  } catch (error) {
    LoggerService().log({
      level: LogEntryLevel.Error,
      message: `Failed to get authentication settings: ${error}`,
      area: 'fetchAuthentication',
    });
    return null;
  }
};

// Helper function to fetch OBO (On-Behalf-Of) data
const fetchOBOData = async (siteResourceId: string) => {
  try {
    const connectionsResponse = await axios.get(`${baseUrl}${siteResourceId}/workflowsconfiguration/connections?api-version=2018-11-01`, {
      headers: {
        Authorization: `Bearer ${environment.armToken}`,
      },
    });
    const connectionsData = connectionsResponse.data.properties.files['connections.json'];

    // Find dynamic connection
    const apiConnections = connectionsData?.managedApiConnections ?? {};
    let connectionId = '';
    for (const key of Object.keys(apiConnections)) {
      if (equals(apiConnections[key].runtimeSource ?? '', 'Dynamic', true)) {
        connectionId = apiConnections[key].connection.id;
        break;
      }
    }

    if (connectionId) {
      const oboResponse = await axios.post(`${baseUrl}${connectionId}/listDynamicConnectionKeys?api-version=2015-08-01-preview`, null, {
        headers: {
          Authorization: `Bearer ${environment.armToken}`,
        },
      });
      return oboResponse.data;
    }
    return null;
  } catch (error) {
    // OBO is optional, continue without it
    LoggerService().log({
      level: LogEntryLevel.Error,
      message: `Failed to get OBO data: ${error}`,
      area: 'fetchAgentUrl',
    });
    return null;
  }
};

// Helper function to fetch OBO (On-Behalf-Of) data for Consumption workflows
const fetchOBODataConsumption = async (workflowId: string): Promise<string | null> => {
  try {
    // Get the workflow to access its connections
    const workflowResponse = await axios.get(`${baseUrl}${workflowId}?api-version=${consumptionApiVersion}`, {
      headers: {
        Authorization: `Bearer ${environment.armToken}`,
      },
    });

    // Find dynamic connection in workflow parameters
    const connections = workflowResponse.data?.properties?.parameters?.$connections?.value ?? {};
    let connectionId = '';

    for (const key of Object.keys(connections)) {
      if (equals(connections[key].runtimeSource ?? '', 'Dynamic', true)) {
        connectionId = connections[key].connectionId;
        break;
      }
    }

    if (connectionId) {
      const oboResponse = await axios.post(
        `${baseUrl}${connectionId}/listDynamicConnectionKeys?api-version=${consumptionListApiKeysVersion}`,
        null,
        {
          headers: {
            Authorization: `Bearer ${environment.armToken}`,
          },
        }
      );
      return oboResponse.data?.properties?.key ?? null;
    }
    return null;
  } catch (error) {
    // OBO is optional, continue without it
    LoggerService().log({
      level: LogEntryLevel.Error,
      message: `Failed to get OBO data for Consumption: ${error}`,
      area: 'fetchOBODataConsumption',
    });
    return null;
  }
};

// Async function to get Agent URL with authentication tokens (uses React Query for memoization)
export const fetchAgentUrl = (
  siteResourceId: string,
  workflowName: string,
  hostName: string,
  isDraftMode?: boolean,
  standardManagement = armOnlyStandardManagement
): Promise<AgentURL> => {
  const queryClient = getReactQueryClient();

  return queryClient.fetchQuery(
    ['agentUrl', siteResourceId, workflowName, hostName, isDraftMode, getStandardManagementCacheKey(standardManagement)],
    async (): Promise<AgentURL> => {
      if (!workflowName || !hostName) {
        return { agentUrl: '', chatUrl: '', hostName: '' };
      }

      try {
        let queryParams: AgentQueryParams | undefined = undefined;
        let a2aKey = '';
        let a2aCodeForDraft = '';
        const authentication = await fetchAuthentication(siteResourceId);

        if (!authentication?.properties?.enabled || isDraftMode) {
          // Get A2A authentication key
          const a2aData: any = await fetchA2AAuthKey(siteResourceId, workflowName, isDraftMode, standardManagement);
          const endpoint = a2aData?.endpoint as string;
          if (isDraftMode && endpoint) {
            const endpointData = endpoint.split('?');
            a2aCodeForDraft = endpointData.pop() ?? '';
          }
          // Get OBO data if available
          const oboData = await fetchOBOData(siteResourceId);

          // Add authentication tokens if available
          a2aKey = a2aData?.key;
          if (a2aKey) {
            queryParams = { apiKey: a2aKey };

            // Add OBO token if available
            const oboKey = oboData?.properties?.key || oboData?.key;
            if (oboKey) {
              queryParams.oboUserToken = oboKey;
            }
          }
        }

        const agentBaseUrl = hostName.startsWith('https://') ? hostName : `https://${hostName}`;

        const agentUrl = `${agentBaseUrl}/api/Agents/${workflowName}`;
        const prodChatUrl = `${agentBaseUrl}/api/agentsChat/${workflowName}/IFrame`;

        const agentCardUrlForDraft = new URL(
          `${agentBaseUrl}/runtime/webhooks/workflow/scaleUnits/prod-00/agents/${workflowName}/draft/.well-known/agent-card.json`
        );
        if (a2aKey) {
          agentCardUrlForDraft.searchParams.append('x-api-key', a2aKey);
        }
        if (a2aCodeForDraft) {
          const codeParamParts = a2aCodeForDraft.split('=');
          if (codeParamParts.length > 1 && codeParamParts[1]) {
            agentCardUrlForDraft.searchParams.append('code', decodeURIComponent(codeParamParts[1]));
          }
        }

        const draftChatUrl = new URL(`${agentBaseUrl}/api/draftAgentsChat/${workflowName}/IFrame`);
        draftChatUrl.searchParams.append('api-version', '2022-05-01');
        draftChatUrl.searchParams.append('agentCard', agentCardUrlForDraft.href);

        const localChatUrl = new URL('https://localhost:3001');
        if (isDraftMode) {
          localChatUrl.searchParams.append('agentCard', agentCardUrlForDraft.href);
        } else {
          const agentCardUrlForLocal = new URL(`${agentBaseUrl}/api/agents/${workflowName}/.well-known/agent-card.json`);
          localChatUrl.searchParams.append('agentCard', agentCardUrlForLocal.href);
        }

        const isDev = process.env.NODE_ENV === 'development';
        const chatUrl = isDev ? localChatUrl.href : isDraftMode ? draftChatUrl.href : prodChatUrl;

        return {
          agentUrl,
          chatUrl,
          queryParams,
          hostName,
        };
      } catch (error) {
        LoggerService().log({
          level: LogEntryLevel.Error,
          message: `Failed to get agent URL: ${error}`,
          area: 'fetchAgentUrl',
        });
        return { agentUrl: '', chatUrl: '', hostName };
      }
    }
  );
};

export const fetchAgentUrlConsumption = async (
  workflowId: string,
  workflowName: string,
  accessEndpoint: string,
  _isDraftMode?: boolean
): Promise<AgentURL> => {
  if (!accessEndpoint || !workflowName) {
    return { agentUrl: '', chatUrl: '', hostName: '' };
  }

  const resolveEndpointParts = (endpoint: string) => {
    const normalized = endpoint.startsWith('https://') ? endpoint : `https://${endpoint}`;
    const hostName = new URL(normalized).hostname;
    return { normalized, hostName };
  };

  const buildAgentUrls = (baseUrl: string, workflowName: string) => {
    return {
      agentUrl: `${baseUrl}/api/Agents/${workflowName}`,
      chatUrl: `${baseUrl}/api/agentsChat/${workflowName}/AgentChatIFrame`,
    };
  };

  try {
    // Get the API keys for authentication
    const currentDate = new Date();
    const apiKeysResponse = await axios.post(
      `${baseUrl}${workflowId}/listApiKeys?api-version=${consumptionListApiKeysVersion}`,
      {
        expiry: new Date(currentDate.getTime() + apiKeyExpiryMs).toISOString(),
        keyType: 'Primary',
      },
      {
        headers: {
          Authorization: `Bearer ${environment.armToken}`,
        },
      }
    );

    const apiKey = apiKeysResponse.data?.key;
    const apiEndpoint = apiKeysResponse.data?.endpoint;

    let agentUrl: string;
    let chatUrl: string;
    let hostName: string;

    // The listApiKeys endpoint returns a full agent URL path, not a base URL
    // Use it directly if available, otherwise construct from accessEndpoint
    if (apiEndpoint) {
      // apiEndpoint is already the complete agent URL: https://app-XX.region.logic.azure.com/api/agents/{guid}
      const { normalized, hostName: extractedHostName } = resolveEndpointParts(apiEndpoint);
      agentUrl = normalized;
      hostName = extractedHostName;

      // Extract flow GUID from agent URL
      const flowGuid = normalized.split('/api/agents/')[1];

      // Extract scale unit from hostname (e.g., "app-11" -> "CU11")
      const scaleUnitMatch = extractedHostName.match(/^app-(\d+)\./);
      const scaleUnit = scaleUnitMatch ? `CU${scaleUnitMatch[1].padStart(2, '0')}` : 'CU00';

      // Construct chat URL with agents.{region}.logic.azure.com domain
      // Change "app-XX" to "agents" in the hostname
      const regionAndDomain = extractedHostName.replace(/^app-\d+\./, '');
      const chatBaseUrl = `https://agents.${regionAndDomain}`;
      chatUrl = `${chatBaseUrl}/scaleunits/${scaleUnit}/flows/${flowGuid}/agentchat/IFrame`;
    } else {
      // Fallback: construct URLs from accessEndpoint
      const { normalized: agentBaseUrl, hostName: extractedHostName } = resolveEndpointParts(accessEndpoint);
      const urls = buildAgentUrls(agentBaseUrl, workflowName);
      agentUrl = urls.agentUrl;
      chatUrl = urls.chatUrl;
      hostName = extractedHostName;
    }

    const queryParams: AgentQueryParams | undefined = apiKey
      ? { apiKey, 'api-version': consumptionApiVersion }
      : { 'api-version': consumptionApiVersion };

    // Get OBO token if available (for dynamic connections)
    const oboToken = await fetchOBODataConsumption(workflowId);
    if (oboToken && queryParams) {
      queryParams.oboUserToken = oboToken;
    }

    return {
      agentUrl,
      chatUrl,
      queryParams,
      hostName,
    };
  } catch (error) {
    // Fallback if API key fetch fails
    LoggerService().log({
      level: LogEntryLevel.Error,
      message: `Failed to fetch API keys for consumption workflow, falling back to no authentication: ${error}`,
      area: 'fetchAgentUrlConsumption',
    });

    const { normalized: agentBaseUrl, hostName } = resolveEndpointParts(accessEndpoint);
    const { agentUrl, chatUrl } = buildAgentUrls(agentBaseUrl, workflowName);

    return {
      agentUrl,
      chatUrl,
      queryParams: { 'api-version': consumptionApiVersion },
      hostName,
    };
  }
};

export const useWorkflowApp = (siteResourceId: string, hostingPlan: HostingPlanTypes, enabled = true) => {
  return useQuery(['workflowApp', siteResourceId], async () => getWorkflowApp(siteResourceId, hostingPlan), {
    refetchOnMount: false,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
    enabled,
  });
};

export const getWorkflowAppFromCache = async (siteResourceId: string, hostingPlan: HostingPlanTypes) => {
  const queryClient = getReactQueryClient();
  return queryClient.fetchQuery(['workflowApp', siteResourceId], async () => getWorkflowApp(siteResourceId, hostingPlan));
};

const getWorkflowApp = async (siteResourceId: string, hostingPlan: HostingPlanTypes) => {
  const apiVersions = {
    consumption: '2016-10-01',
    standard: '2018-11-01',
    hybrid: '2023-11-02-preview',
  };
  const uri = `${baseUrl}${siteResourceId}?api-version=${apiVersions[hostingPlan] || '2018-11-01'}`;
  const response = await axios.get(uri, {
    headers: {
      Authorization: `Bearer ${environment.armToken}`,
    },
  });

  return response.data;
};

export const useAppSettings = (siteResourceId: string) => {
  return useQuery(['appSettings', siteResourceId], async () => getAppSettings(siteResourceId), {
    refetchOnMount: false,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
  });
};

export const getAppSettings = async (siteResourceId: string) => {
  if (HybridAppUtility.isHybridLogicApp(siteResourceId)) {
    const containerAppInfo = (
      await axios.get(`${baseUrl}${siteResourceId}?api-version=${hybridApiVersion}`, {
        headers: {
          Authorization: `Bearer ${environment.armToken}`,
        },
      })
    ).data;
    containerAppInfo.properties = containerAppInfo.properties.template.containers[0].env;
    containerAppInfo.properties = containerAppInfo.properties.reduce((acc: any, cur: any) => {
      acc[cur.name] = cur.value;
      return acc;
    }, {});
    return containerAppInfo;
  }

  const uri = `${baseUrl}${siteResourceId}/config/appsettings/list?api-version=2018-11-01`;
  return (
    await axios.post(uri, null, {
      headers: {
        Authorization: `Bearer ${environment.armToken}`,
      },
    })
  ).data;
};

export const useCurrentTenantId = () => {
  return useQuery(
    ['tenantId'],
    async () => {
      const jwt = jwt_decode<{ tid: string }>(environment.armToken ?? '');
      return jwt.tid;
    },
    {
      refetchOnMount: false,
      refetchOnReconnect: false,
      refetchOnWindowFocus: false,
    }
  );
};

export const useCurrentObjectId = () => {
  return useQuery(
    ['objectId'],
    async () => {
      const jwt = jwt_decode<{ oid: string }>(environment.armToken ?? '');
      return jwt.oid;
    },
    {
      refetchOnMount: false,
      refetchOnReconnect: false,
      refetchOnWindowFocus: false,
    }
  );
};

export const getConnectionStandard = async (connectionId: string) => {
  const response = await axios.get(`${baseUrl}${connectionId}?api-version=2018-07-01-preview`, {
    headers: {
      Authorization: `Bearer ${environment.armToken}`,
    },
  });

  return response.data;
};

export const getConnectionConsumption = async (connectionId: string) => {
  const response = await axios.get(`${baseUrl}${connectionId}?api-version=2018-07-01-preview`, {
    headers: {
      Authorization: `Bearer ${environment.armToken}`,
    },
  });

  return response.data;
};

export const saveCustomCodeStandard = async (allCustomCodeFiles?: AllCustomCodeFiles): Promise<void> => {
  const { customCodeFiles: customCode, appFiles } = allCustomCodeFiles ?? {};
  const hasCustomCode = Boolean(customCode && Object.keys(customCode).length > 0);
  const hasAppFiles = Boolean(appFiles && Object.keys(appFiles).length > 0);
  if (!hasCustomCode && !hasAppFiles) {
    return;
  }
  try {
    const operations: Promise<void>[] = [];
    // to prevent 404's we first check which custom code files are already present before deleting
    Object.entries(customCode ?? {}).forEach(([fileName, customCodeData]) => {
      const { fileExtension, isModified, isDeleted, fileData } = customCodeData;
      if (isDeleted) {
        operations.push(Promise.resolve().then(() => CustomCodeService().deleteCustomCode(fileName)));
        LoggerService().log({
          level: LogEntryLevel.Verbose,
          area: 'serializeCustomcode',
          message: `Deleting custom code file: ${fileName}`,
        });
      } else if (isModified && typeof fileData === 'string') {
        operations.push(
          Promise.resolve().then(() =>
            CustomCodeService().uploadCustomCode({
              fileData,
              fileName,
              fileExtension,
            })
          )
        );
        LoggerService().log({
          level: LogEntryLevel.Verbose,
          area: 'serializeCustomcode',
          message: `Uploading/Updating custom code file: ${fileName}`,
        });
      }
    });
    Object.entries(appFiles ?? {}).forEach(([fileName, fileData]) => {
      operations.push(Promise.resolve().then(() => CustomCodeService().uploadCustomCodeAppFile({ fileName, fileData })));
    });
    const failedWrite = (await Promise.allSettled(operations)).find((result) => result.status === 'rejected');
    if (failedWrite?.status === 'rejected') {
      throw failedWrite.reason;
    }
  } catch (error) {
    const errorMessage = `Failed to save custom code: ${error}`;
    LoggerService().log({
      level: LogEntryLevel.Error,
      area: 'serializeCustomcode',
      message: errorMessage,
      error: error instanceof Error ? error : undefined,
    });
    throw error;
  }
};

export const saveNotesStandard = async (notesData?: Record<string, Note>): Promise<void> => {
  if (!notesData) {
    return;
  }
  try {
    await CustomCodeService().uploadCustomCode({
      fileName: 'notes.json',
      fileData: JSON.stringify(notesData),
      fileExtension: '.json',
    });
  } catch (error) {
    const errorMessage = `Failed to save notes: ${error}`;
    LoggerService().log({
      level: LogEntryLevel.Error,
      area: 'serializeNotes',
      message: errorMessage,
      error: error instanceof Error ? error : undefined,
    });
    throw error;
  }
};

export const createOrUpdateConnection = async (
  siteResourceId: string,
  connectionsData: ConnectionsData,
  settings: Record<string, string> | undefined,
  isDraft = false
): Promise<any> => {
  try {
    await saveWorkflowStandard(
      siteResourceId,
      /* workflows */ [],
      connectionsData,
      /* parametersData */ undefined,
      settings,
      /* hostConfig */ undefined,
      /* customCodeData */ undefined,
      /* notes */ undefined,
      /* mcpServers */ undefined,
      /* clearDirtyState */ () => {},
      { skipValidation: true, throwError: true },
      isDraft
    );
  } catch (error) {
    console.log(error);
    throw error;
  }
};

export const createMcpServer = async (
  siteResourceId: string,
  workflows: {
    name: string;
    workflow: any;
  }[],
  connectionsData: ConnectionsData | undefined,
  serverInfo: { name: string; description: string },
  standardManagement = armOnlyStandardManagement
): Promise<{ name: string; description: string; url: string; tools: { name: string }[] }> => {
  const mcpServers = await listMcpServers(siteResourceId, standardManagement);

  mcpServers.push({ name: serverInfo.name, description: serverInfo.description, tools: workflows.map((wf) => ({ name: wf.name })) });

  try {
    await saveWorkflowStandard(
      siteResourceId,
      workflows,
      connectionsData,
      /* parametersData */ undefined,
      /* settingsProperties */ undefined,
      /* hostConfig */ undefined,
      /* customCodeData */ undefined,
      /* notes */ undefined,
      { mcpServers },
      /* clearDirtyState */ () => {},
      { skipValidation: true, throwError: true }
    );

    const finalServers = await listMcpServers(siteResourceId, standardManagement);
    const formedServer = finalServers.find((server: any) => server.name === serverInfo.name);
    return formedServer;
  } catch (error) {
    console.log(error);
    throw error;
  }
};

export const updateMcpServers = async (
  siteResourceId: string,
  servers: McpServer[],
  notificationData: ServerNotificationData
): Promise<void> => {
  const mcpServers = servers.map((server) => ({
    name: server.name,
    description: server.description,
    tools: server.tools,
    enabled: server.enabled,
  }));

  try {
    const hostConfig = await getHostConfig(siteResourceId);
    const areAllServersDeleted = servers.length === 0;
    let updatedHostConfig: any;
    const queryClient = getReactQueryClient();

    if (!areAllServersDeleted && !hostConfig?.properties.extensions?.workflow?.McpServerEndpoints?.enable) {
      updatedHostConfig = {
        ...(hostConfig.properties ?? {}),
        extensions: {
          ...(hostConfig.properties.extensions ?? {}),
          workflow: {
            ...(hostConfig.properties.extensions?.workflow ?? {}),
            McpServerEndpoints: {
              ...(hostConfig.properties.extensions?.workflow?.McpServerEndpoints ?? {}),
              enable: true,
            },
          },
        },
      };
    } else if (areAllServersDeleted && hostConfig?.properties.extensions?.workflow?.McpServerEndpoints?.enable === true) {
      updatedHostConfig = {
        ...(hostConfig.properties ?? {}),
        extensions: {
          ...(hostConfig.properties.extensions ?? {}),
          workflow: {
            ...(hostConfig.properties.extensions?.workflow ?? {}),
            McpServerEndpoints: {
              ...(hostConfig.properties.extensions?.workflow?.McpServerEndpoints ?? {}),
              enable: false,
            },
          },
        },
      };
    }

    if (updatedHostConfig) {
      await queryClient.invalidateQueries(['hostconfig', siteResourceId]);
    }

    await saveWorkflowStandard(
      siteResourceId,
      /* workflows */ [],
      /* connectionsData */ undefined,
      /* parametersData */ undefined,
      /* settingsProperties */ undefined,
      updatedHostConfig,
      /* customCodeData */ undefined,
      /* notes */ undefined,
      { mcpServers },
      /* clearDirtyState */ () => {},
      { skipValidation: true, throwError: true }
    );

    const message = `${notificationData.title} \n\n${notificationData.content}`;
    console.log(message);
    window.alert(message);
  } catch (error) {
    console.log(error);
    throw error;
  }
};

export const saveWorkflowStandard = async (
  siteResourceId: string,
  workflows: {
    name: string;
    workflow: any;
  }[],
  connectionsData: ConnectionsData | undefined,
  parametersData: ParametersData | undefined,
  settings: Record<string, string> | undefined,
  hostConfig: any | undefined,
  customCodeData: AllCustomCodeFiles | undefined,
  notesData: Record<string, Note> | undefined,
  mcpServers: { mcpServers: any[] } | undefined,
  clearDirtyState: () => void,
  options?: {
    skipValidation?: boolean;
    throwError?: boolean;
    standardManagement?: StandardManagementHttpClient;
    beforePublish?: () => Promise<boolean>;
  },
  isDraftSave?: boolean
): Promise<any> => {
  const data: any = {
    files: {},
  };

  if (isDraftSave) {
    if (workflows.length > 0) {
      return deployArtifacts(
        siteResourceId,
        workflows[0].name,
        workflows[0].workflow,
        connectionsData,
        parametersData,
        settings,
        true,
        notesData
      );
    }

    if (!connectionsData) {
      return;
    }
  }

  for (const { name, workflow } of workflows) {
    data.files[`${name}/workflow.json`] = workflow;
  }

  if (connectionsData) {
    data.files[isDraftSave ? 'connections-draft.json' : 'connections.json'] = connectionsData;
  }

  if (parametersData) {
    data.files['parameters.json'] = parametersData;
  }

  if (hostConfig) {
    data.files['host.json'] = hostConfig;
  }

  if (mcpServers) {
    data.files['mcpservers.json'] = mcpServers;
  }

  if (settings) {
    data.appSettings = settings;
  }

  let artifactWriteFailed = false;
  try {
    if (!options?.skipValidation) {
      for (const { name, workflow } of workflows) {
        try {
          await validateWorkflowStandard(
            siteResourceId,
            name,
            workflow,
            connectionsData,
            parametersData,
            settings,
            options?.standardManagement
          );
        } catch (error: any) {
          const missingValidationRoute =
            error instanceof StandardManagementError
              ? error.phase === 'business' && error.status === 404
              : isStandardManagementError(error)
                ? (error.response?.status ?? error.status) === 404
                : error.status === 404;
          if (isStandardManagementError(error) && (options?.throwError || !missingValidationRoute)) {
            throw error;
          }
          if (!missingValidationRoute) {
            return;
          }
        }
      }
    }

    if (options?.beforePublish && !(await options.beforePublish())) {
      return;
    }

    let url = null;
    if (HybridAppUtility.isHybridLogicApp(siteResourceId)) {
      url = `${baseUrl}${HybridAppUtility.getHybridAppBaseRelativeUrl(
        siteResourceId
      )}/deployWorkflowArtifacts?api-version=${hybridApiVersion}`;
    } else {
      url = `${baseUrl}${siteResourceId}/deployWorkflowArtifacts?api-version=${standardApiVersion}`;
    }
    // Both VFS and deployment can restart the host. Start them together, but don't
    // release Publish for retry or Discard until all in-flight writes have settled.
    const [customCodeResult, notesResult, deployResult] = await Promise.allSettled([
      saveCustomCodeStandard(customCodeData),
      saveNotesStandard(notesData),
      axios.post(url, data, {
        headers: {
          'If-Match': '*',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${environment.armToken}`,
        },
      }),
    ]);
    if (deployResult.status === 'rejected') {
      throw deployResult.reason;
    }
    const response = deployResult.value;

    if (!isSuccessResponse(response.status)) {
      alert('Failed to save workflow');
      if (options?.throwError) {
        throw Error('Failed to save workflow');
      }
      return;
    }
    const failedArtifact = [customCodeResult, notesResult].find((result) => result.status === 'rejected');
    if (failedArtifact?.status === 'rejected') {
      artifactWriteFailed = true;
      throw failedArtifact.reason;
    }
    clearDirtyState?.();

    return data;
  } catch (error) {
    if (artifactWriteFailed || isStandardManagementError(error)) {
      throw error;
    }
    console.log(error);
    if (options?.throwError) {
      throw error;
    }
  }
};

export const saveWorkflowConsumption = async (
  outdatedWorkflow: Workflow,
  workflow: any,
  clearDirtyState: () => void,
  options?: {
    shouldConvertToConsumption?: boolean /* false when saving from code view*/;
    throwError?: boolean;
  },
  isDraftSave?: boolean
): Promise<any> => {
  const shouldConvertToConsumption = options?.shouldConvertToConsumption ?? true;

  const workflowToSave = shouldConvertToConsumption ? await convertDesignerWorkflowToConsumptionWorkflow(workflow) : workflow;

  const outputWorkflow: Workflow = {
    ...outdatedWorkflow,
    properties: {
      ...outdatedWorkflow.properties,
      ...workflowToSave,
    },
  };

  if (isDraftSave) {
    return putConsumptionDraftWorkflow(outdatedWorkflow.id, outputWorkflow, { throwError: options?.throwError });
  }

  try {
    await axios.put(`${baseUrl}${validateResourceId(outdatedWorkflow.id)}?api-version=2016-10-01`, JSON.stringify(outputWorkflow), {
      headers: {
        'If-Match': '*',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${environment.armToken}`,
      },
    });
    clearDirtyState?.();
  } catch (error) {
    console.log(error);
    if (options?.throwError) {
      throw error;
    }
  }
};

const putConsumptionDraftWorkflow = async (workflowId: string, workflow: any, options?: { throwError?: boolean }): Promise<any> => {
  try {
    const response = await axios.put(
      `${baseUrl}${validateResourceId(workflowId)}/drafts/default?api-version=${consumptionApiVersion}`,
      JSON.stringify(workflow),
      {
        headers: {
          'If-Match': '*',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${environment.armToken}`,
        },
      }
    );
    return response;
  } catch (error) {
    console.log(error);
    if (options?.throwError) {
      throw error;
    }
  }
};

export const validateWorkflowStandard = async (
  siteResourceId: string,
  workflowName: string,
  workflow: any,
  connectionsData?: ConnectionsData,
  parametersData?: ParametersData,
  settings?: Record<string, string>,
  standardManagement = armOnlyStandardManagement
): Promise<any> => {
  const requestPayload = { properties: { ...workflow } };

  if (connectionsData) {
    requestPayload.properties.connections = connectionsData;
  }

  if (parametersData) {
    requestPayload.properties.parameters = parametersData;
  }

  if (settings) {
    requestPayload.properties.appsettings = { Values: settings };
  }

  let response = null;
  if (HybridAppUtility.isHybridLogicApp(siteResourceId)) {
    response = await HybridAppUtility.postProxyResponse(
      `${baseUrl}${siteResourceId}/hostruntime/runtime/webhooks/workflow/api/management/workflows/${workflowName}/validate`,
      requestPayload,
      {
        Authorization: `Bearer ${environment.armToken}`,
      }
    );
  } else {
    const uri = `${baseUrl}${siteResourceId}/hostruntime/runtime/webhooks/workflow/api/management/workflows/${workflowName}/validate?api-version=${standardApiVersion}`;
    const legacyRequest = async () => {
      const result = await axios.post(uri, requestPayload, {
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${environment.armToken}`,
        },
      });
      if (result.status !== 200) {
        return Promise.reject(result);
      }
    };
    if (await standardManagement.isEnabled()) {
      await standardManagement.validateWorkflow(
        {
          uri,
          content: requestPayload,
          headers: { 'Content-Type': 'application/json' },
        },
        legacyRequest
      );
    } else {
      await legacyRequest();
    }
    return;
  }

  if (response.status !== 200) {
    return Promise.reject(response);
  }
};

export const validateWorkflowConsumption = async (
  siteResourceId: string,
  location: string,
  outdatedWorkflow: any,
  workflow: any
): Promise<any> => {
  const { subscriptionId, resourceGroup, topResourceName } = new ArmParser(siteResourceId);
  const logicApp = {
    ...outdatedWorkflow,
    properties: {
      ...outdatedWorkflow?.properties,
      definition: workflow.definition,
      parameters: workflow.parameters,
      notes: workflow.notes,
      connectionReferences: workflow.connectionReferences,
    },
  };
  const response = await axios.post(
    `${baseUrl}/subscriptions/${subscriptionId}/resourceGroups/${resourceGroup}/providers/Microsoft.Logic/locations/${location}/workflows/${topResourceName}/validate?api-version=2016-10-01`,
    logicApp,
    {
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${environment.armToken}`,
      },
    }
  );

  if (response.status !== 200) {
    return Promise.reject(response);
  }
};

export const cloneConsumptionToStandard = async (
  sourceApps: {
    subscriptionId: string;
    resourceGroup: string;
    logicAppName: string;
    targetWorkflowName: string;
  }[],
  destinationApp: {
    subscriptionId: string;
    resourceGroup: string;
    logicAppName: string;
  }
): Promise<any> => {
  try {
    for (const sourceApp of sourceApps) {
      await validateCloneConsumption(sourceApp, destinationApp);
    }

    for (const sourceApp of sourceApps) {
      const url = `${baseUrl}/subscriptions/${sourceApp.subscriptionId}/resourceGroups/${sourceApp.resourceGroup}/providers/Microsoft.Logic/workflows/${sourceApp.logicAppName}/clone?api-version=${consumptionApiVersion}`;
      const data = {
        target: {
          workflow: {
            id: `/subscriptions/${destinationApp.subscriptionId}/resourceGroups/${destinationApp.resourceGroup}/providers/Microsoft.Web/sites/${destinationApp.logicAppName}/workflows/${sourceApp.targetWorkflowName}`,
          },
          kind: 'stateful',
        },
      };
      const response = await axios.post(url, data, {
        headers: {
          'If-Match': '*',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${environment.armToken}`,
        },
      });
      if (!isSuccessResponse(response.status)) {
        alert('Failed to clone the logic app');
        throw Error('Failed to clone the logic app');
      }
    }
  } catch (error) {
    console.log(error);
    throw error;
  }
};

export const validateCloneConsumption = async (
  sourceApp: {
    subscriptionId: string;
    resourceGroup: string;
    logicAppName: string;
    targetWorkflowName: string;
  },
  destinationApp: {
    subscriptionId: string;
    resourceGroup: string;
    logicAppName: string;
  }
): Promise<any> => {
  const response = await axios.post(
    `${baseUrl}/subscriptions/${sourceApp.subscriptionId}/resourceGroups/${sourceApp.resourceGroup}/providers/Microsoft.Logic/workflows/${sourceApp.logicAppName}/validateClone?api-version=${consumptionApiVersion}`,
    {
      target: {
        workflow: {
          id: `/subscriptions/${destinationApp.subscriptionId}/resourceGroups/${destinationApp.resourceGroup}/providers/Microsoft.Web/sites/${destinationApp.logicAppName}/workflows/${sourceApp.targetWorkflowName}`,
        },
        kind: 'stateful',
      },
    },
    {
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${environment.armToken}`,
      },
    }
  );

  if (response.status !== 200) {
    return Promise.reject(response);
  }
};

export const deployArtifacts = async (
  siteResourceId: string,
  workflowName: string,
  workflow: any,
  connectionsData?: ConnectionsData,
  parametersData?: ParametersData,
  settings?: Record<string, string>,
  isDraft?: boolean,
  notesData?: Record<string, Note>
) => {
  const data: any = {
    files: {},
  };

  data.files[`${workflowName}/${isDraft ? Artifact.DraftFile : Artifact.WorkflowFile}`] = workflow;

  if (connectionsData) {
    data.files[isDraft ? Artifact.DraftConnectionsFile : Artifact.ConnectionsFile] = connectionsData;
  }

  if (parametersData) {
    data.files[isDraft ? Artifact.DraftParametersFile : Artifact.ParametersFile] = parametersData;
  }

  if (notesData) {
    // Always write to draft notes file; additionally write to prod notes file on publish
    data.files[`${workflowName}/${Artifact.DraftNotesFile}`] = notesData;
    if (!isDraft) {
      data.files[`${workflowName}/${Artifact.NotesFile}`] = notesData;
    }
  }

  if (settings) {
    data.appSettings = settings;
  }

  let url = null;
  if (HybridAppUtility.isHybridLogicApp(siteResourceId)) {
    url = `${baseUrl}${HybridAppUtility.getHybridAppBaseRelativeUrl(
      siteResourceId
    )}/deployWorkflowArtifacts?api-version=${hybridApiVersion}`;
  } else {
    url = `${baseUrl}${siteResourceId}/deployWorkflowArtifacts?api-version=${standardApiVersion}`;
  }
  const response = await axios.post(url, data, {
    headers: {
      'If-Match': '*',
      'Content-Type': 'application/json',
      Authorization: `Bearer ${environment.armToken}`,
    },
  });

  return response;
};

export const listMcpServers = async (siteResourceId: string, standardManagement = armOnlyStandardManagement): Promise<any[]> => {
  let mcpServers: any[] = [];
  try {
    const uri = `${baseUrl}${siteResourceId}/hostruntime/runtime/webhooks/workflow/api/management/listMcpServers?api-version=2024-11-01`;
    const legacyRequest = async () => {
      const result = await axios.post(uri, undefined, { headers: { Authorization: `Bearer ${environment.armToken}` } });
      return result.data;
    };
    const response = (await standardManagement.isEnabled())
      ? await standardManagement.listMcpServers<{ value?: any[] }>({ uri }, legacyRequest)
      : await legacyRequest();
    mcpServers = [...(response?.value ?? [])];
  } catch (error: any) {
    if (isStandardManagementError(error)) {
      throw error;
    }
    console.error('Error fetching MCP servers:', error);

    mcpServers = [];
  }
  return mcpServers;
};

export const uploadFileToKnowledgeHub = async (
  siteResourceId: string,
  hubName: string,
  content: { file: UploadFile; name: string; description?: string },
  setIsLoading: (isLoading: boolean) => void
): Promise<void> => {
  const { file, name, description } = content;
  const contentType = file.file.type || 'application/octet-stream';

  const uri = `https://management.azure.com${siteResourceId}/hostruntime/runtime/webhooks/workflow/api/management/knowledgehubs/${hubName}/knowledgeArtifacts/${name}?api-version=2018-11-01`;

  return new Promise((resolve, reject) => {
    const reader = new FileReader();

    reader.onload = () => {
      const base64Content = (reader.result as string).split(',')[1]; // Remove data URL prefix

      const payload = {
        description: description,
        payload: {
          '$content-type': contentType,
          $content: base64Content,
        },
      };

      const xhr = new XMLHttpRequest();

      xhr.onloadstart = () => {
        setIsLoading(true);
      };

      xhr.onloadend = () => {
        setIsLoading(false);
        file.setProgress?.(1);

        if (xhr.status >= 200 && xhr.status < 300) {
          resolve();
        } else {
          reject(new Error(`Upload failed with status ${xhr.status}: ${xhr.statusText}`));
        }
      };

      xhr.onerror = () => {
        setIsLoading(false);
        reject(new Error('Upload failed due to network error'));
      };

      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) {
          file.setProgress?.(e.loaded / e.total);
        }
      };

      xhr.open('PUT', uri, true);
      xhr.setRequestHeader('Content-Type', 'application/json');
      xhr.setRequestHeader('Authorization', `Bearer ${environment.armToken}`);
      xhr.setRequestHeader('Cache-Control', 'no-cache');

      xhr.send(JSON.stringify(payload));
    };

    reader.onerror = () => {
      setIsLoading(false);
      reject(new Error('Failed to read file'));
    };

    reader.readAsDataURL(file.file);
  });
};
