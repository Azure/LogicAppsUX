import type { HttpRequestOptions, IHttpClient } from '../httpClient';
import type { IRunService, RunFilterOptions, RunServiceDevData } from '../run';
import type { CallbackInfo } from '../callbackInfo';
import type { ContentLink, Runs, ArmResources, Run, LogicAppsV2 } from '../../../utils/src';
import {
  HTTP_METHODS,
  getCallbackUrl,
  getRecordEntry,
  UnsupportedException,
  isNullOrUndefined,
  validateRequiredServiceArguments,
  isArmResourceId,
  parseErrorMessage,
} from '../../../utils/src';
import { hybridApiVersion, isHybridLogicApp } from './hybrid';
import { createHttpRequestError } from '../helpers';
import { LogEntryLevel } from '../logging/logEntry';
import { LoggerService } from '../logger';
import { isStandardManagementError, StandardManagementError, type StandardManagementHttpClient } from './management';

export interface RunServiceOptions {
  apiVersion: string;
  baseUrl: string;
  httpClient: IHttpClient;
  updateCors?: () => void;
  workflowName: string;
  isDev?: boolean;
  /** Required by getActionLinks when isDev is true. */
  devData?: RunServiceDevData;
  standardManagement?: StandardManagementHttpClient;
}

export class StandardRunService implements IRunService {
  _isDev = false;

  constructor(public readonly options: RunServiceOptions) {
    const { apiVersion, baseUrl, isDev } = options;
    validateRequiredServiceArguments({ apiVersion, baseUrl });

    this._isDev = isDev || false;
  }

  async getContent(contentLink: ContentLink): Promise<any> {
    const { uri, contentSize } = contentLink;
    const { httpClient } = this.options;

    if (!uri) {
      throw new Error();
    }

    LoggerService().log({
      level: LogEntryLevel.Verbose,
      area: 'getContent standard run service',
      message: `Content size: ${contentSize}`,
      args: [`size: ${contentSize}`],
    });

    // 2MB
    if (contentSize > 2097152) {
      return undefined;
    }

    try {
      const response = await httpClient.get<any>({
        uri,
        noAuth: true,
        headers: { 'Access-Control-Allow-Origin': '*' },
      });
      // API may return 204 No Content (empty response) — normalize to empty object
      return response || {};
    } catch (e: any) {
      throw new Error(e.message);
    }
  }

  async getMoreRuns(continuationToken: string): Promise<Runs> {
    const { baseUrl, httpClient, standardManagement } = this.options;

    try {
      const request = {
        uri: continuationToken,
      };
      const directContinuation = standardManagement?.isDirectManagementUrl(continuationToken) === true;
      if (standardManagement && !directContinuation) {
        // A replacement client may not remember an endpoint that issued this continuation.
        let isArmContinuation = false;
        try {
          const armUrl = new URL(baseUrl);
          const continuationUrl = new URL(continuationToken, armUrl);
          isArmContinuation = (armUrl.protocol === 'https:' || armUrl.protocol === 'http:') && continuationUrl.origin === armUrl.origin;
        } catch {
          // Invalid URLs cannot be safely passed to the legacy transport.
        }
        if (!isArmContinuation) {
          throw new StandardManagementError(
            'InvalidManagementContinuation',
            'The run history continuation is no longer available. Refresh run history to continue.'
          );
        }
      }
      const legacyRequest = () => {
        if (directContinuation) {
          throw new StandardManagementError(
            'InvalidManagementContinuation',
            'Direct management run history is no longer available. Refresh run history to continue.'
          );
        }
        return httpClient.get<ArmResources<Run>>(request);
      };
      const response = await (standardManagement && (await standardManagement.isEnabled())
        ? standardManagement.listRuns<ArmResources<Run>>(request, directContinuation ? undefined : legacyRequest)
        : legacyRequest());

      const { nextLink, value: runs }: ArmResources<Run> = response;
      return { nextLink, runs };
    } catch (e: any) {
      if (isStandardManagementError(e)) {
        throw e;
      }
      throw new Error(e.message);
    }
  }

  public static getProxyUrl(uri: string): { uri: string; headerPath: string } {
    const [baseUri, path] = uri.split('hostruntime');
    const appName = baseUri.split('/');
    appName.pop();
    return {
      uri: `${baseUri}/providers/Microsoft.App/logicapps/${appName.pop()}/invoke?api-version=${hybridApiVersion}`,
      headerPath: path,
    };
  }

  /**
   * Gets run details.
   * @param {string} runId - Run id.
   * @returns {Promise<Run>} Workflow runs.
   */
  async getRun(runId: string): Promise<Run> {
    const { apiVersion, baseUrl, httpClient, workflowName } = this.options;
    const onlyRunId = runId.split('/')?.at(-1);
    let uri = `${baseUrl}/workflows/${workflowName}/runs/${onlyRunId}?api-version=${apiVersion}&$expand=properties/actions,workflow/properties`;

    try {
      if (isHybridLogicApp(uri)) {
        uri = `${baseUrl}/workflows/${workflowName}/runs/${onlyRunId}?$expand=properties/actions,workflow/properties`;
        return this.fetchHybridLogicAppRunRepetitions<Run>(uri, 'GET', httpClient);
      }
      const request = { uri };
      const standardManagement = this.options.standardManagement;
      const legacyRequest = () => httpClient.get<Run>(request);
      const response = await (standardManagement && (await standardManagement.isEnabled())
        ? standardManagement.getRun<Run>(request, legacyRequest)
        : legacyRequest());
      return response;
    } catch (e: any) {
      if (isStandardManagementError(e)) {
        throw e;
      }
      throw createHttpRequestError(e);
    }
  }

  private buildFilterString(filters?: RunFilterOptions): string {
    const parts: string[] = [];
    if (filters?.status) {
      const status = filters.status.replace(/'/g, "''");
      parts.push(`status eq '${status}'`);
    }
    if (filters?.startTimeFrom) {
      parts.push(`startTime ge ${filters.startTimeFrom}`);
    }
    if (filters?.startTimeTo) {
      parts.push(`startTime le ${filters.startTimeTo}`);
    }
    return parts.join(' and ');
  }

  /**
   * Gets workflow run history
   * @param {RunFilterOptions} filters - Optional server-side filters.
   * @returns {Promise<Runs>} Workflow runs.
   */
  async getRuns(filters?: RunFilterOptions): Promise<Runs> {
    return this.listWorkflowRuns(this.options.workflowName, this.buildFilterString(filters));
  }

  /**
   * Finds the run of a child workflow invoked by a parent Workflow action that has not yet
   * written its outputs (for example, while the child is still running).
   * The child run inherits the parent's client tracking ID, so runs are matched on it.
   * @param {string} workflowName - The child workflow name.
   * @param {string} clientTrackingId - The parent action's client tracking ID.
   * @param {string} startTimeFrom - Optional lower bound for the child run start time.
   * @returns {Promise<Run | undefined>} The child run when exactly one run matches; otherwise undefined.
   */
  async findChildWorkflowRun(workflowName: string, clientTrackingId: string, startTimeFrom?: string): Promise<Run | undefined> {
    const childWorkflowName = workflowName.split('/').filter(Boolean).pop();
    if (!childWorkflowName || !clientTrackingId) {
      return undefined;
    }

    const filterString = `ClientTrackingId eq '${clientTrackingId.replace(/'/g, "''")}'`;
    const { runs, nextLink } = await this.listWorkflowRuns(encodeURIComponent(childWorkflowName), filterString);
    if (nextLink) {
      return undefined;
    }

    const minStartTime = startTimeFrom ? Date.parse(startTimeFrom) : Number.NaN;
    const candidates = (runs ?? []).filter(
      (run) => Number.isNaN(minStartTime) || Date.parse(run.properties?.startTime ?? '') >= minStartTime
    );
    // Several candidates (loops, parallel calls, shared tracking IDs) cannot be attributed safely.
    return candidates.length === 1 ? candidates[0] : undefined;
  }

  private async listWorkflowRuns(workflowName: string, filterString: string): Promise<Runs> {
    const { apiVersion, baseUrl, httpClient } = this.options;

    const filterParam = filterString ? `&$filter=${encodeURIComponent(filterString)}` : '';
    const uri = `${baseUrl}/workflows/${workflowName}/runs?api-version=${apiVersion}${filterParam}`;
    try {
      const request = { uri };
      const standardManagement = this.options.standardManagement;
      const legacyRequest = () => httpClient.get<ArmResources<Run>>(request);
      const response = await (standardManagement && (await standardManagement.isEnabled())
        ? standardManagement.listRuns<ArmResources<Run>>(request, legacyRequest)
        : legacyRequest());

      const { nextLink, value: runs }: ArmResources<Run> = response;
      return { nextLink, runs };
    } catch (e: any) {
      if (isStandardManagementError(e)) {
        throw e;
      }
      throw new Error(e.message);
    }
  }

  /**
   * Gets an array of scope repetition records for a node with the specified status.
   * @param {{ actionId: string, runId: string }} action - An object with nodeId and the runId of the workflow
   * @param {string} status - The status of scope repetition records to fetch
   * @return {Promise<RunScopeRepetition[]>}
   */
  async getScopeRepetitions(
    action: { nodeId: string; runId: string | undefined },
    status?: string
  ): Promise<{ value: LogicAppsV2.RunRepetition[] }> {
    const { nodeId, runId } = action;

    if (this._isDev) {
      return Promise.resolve({ value: [] });
    }

    const { apiVersion, baseUrl, httpClient } = this.options;

    const queryParameters: Record<string, string> = {};
    if (status) {
      queryParameters['$filter'] = `status eq '${status}'`;
    }
    const uri = `${baseUrl}${runId}/actions/${nodeId}/scopeRepetitions`;

    try {
      if (isHybridLogicApp(uri)) {
        return this.fetchHybridLogicAppRunRepetitions<{ value: LogicAppsV2.RunRepetition[] }>(uri, 'GET', httpClient, queryParameters);
      }

      const response = await httpClient.get<{ value: LogicAppsV2.RunRepetition[] }>({
        uri,
        queryParameters: {
          ...queryParameters,
          'api-version': apiVersion,
        },
      });

      return response;
    } catch (e: any) {
      throw new Error(e.message);
    }
  }

  /**
   * Retrieves additional scope repetitions for a Logic App run using a continuation token.
   *
   * @param continuationToken - The token used to fetch the next set of scope repetitions.
   * @returns A promise that resolves to the response containing the scope repetitions.
   * @throws Throws an error if the HTTP request fails.
   */
  async getMoreScopeRepetitions(continuationToken: string): Promise<{ value: LogicAppsV2.RunRepetition[]; nextLink?: string }> {
    const { httpClient } = this.options;

    try {
      const response = await httpClient.get<{ value: LogicAppsV2.RunRepetition[] }>({
        uri: continuationToken,
      });

      return response;
    } catch (e: any) {
      throw new Error(e.message);
    }
  }

  /**
   * Gets an array of workflow-level action repetitions for a run.
   * @param {string} runId - The ID of the workflow run.
   * @returns {Promise<any>}
   */

  async getTimelineRepetitions(runId: string): Promise<any> {
    const { baseUrl, workflowName, httpClient } = this.options;

    const onlyRunId = runId.split('/')?.at(-1);
    const uri = `${baseUrl}/workflows/${workflowName}/runs/${onlyRunId}/timeline?api-version=2024-04-01`;

    try {
      const response = await httpClient.get<Run>({
        uri,
      });

      return response;
    } catch (e: any) {
      throw new Error(e.message);
    }
  }

  /**
   * Retrieves the repetition details of a specific agent action run.
   *
   * This function constructs the request URI using the provided run ID, action node ID, and repetition ID,
   * and then uses an HTTP client to fetch the run repetition data.
   * @param action - An object containing the identifier for the action node and the run ID.
   * @param action.nodeId - The unique identifier for the action node.
   * @param action.runId - The identifier of the run; can be undefined.
   * @param repetitionId - The identifier for the specific repetition of the agent action.
   * @returns A promise that resolves to the run repetition details.
   * @throws Will throw an error if the HTTP request fails.
   */
  async getAgentRepetition(
    action: { nodeId: string; runId: string | undefined },
    repetitionId: string
  ): Promise<LogicAppsV2.RunRepetition> {
    const { nodeId, runId } = action;
    const { apiVersion, baseUrl, httpClient } = this.options;
    const uri = `${baseUrl}${runId}/actions/${nodeId}/agentRepetitions/${repetitionId}`;

    try {
      if (isHybridLogicApp(uri)) {
        return this.fetchHybridLogicAppRunRepetitions(uri, 'GET', httpClient);
      }

      const response = await httpClient.get<LogicAppsV2.RunRepetition>({
        uri: `${uri}?api-version=${apiVersion}`,
      });

      return response;
    } catch (e: any) {
      throw new Error(e.message);
    }
  }

  /**
   * Retrieves the agent repetitions for a specific action node and run.
   * @param action - An object containing the identifier for the action node and the run ID.
   * @param action.nodeId - The unique identifier for the action node.
   * @param action.runId - The identifier of the run; can be undefined.
   * @returns A promise that resolves to an array of agent repetitions.
   * @throws Will throw an error if the HTTP request fails.
   */
  async getAgentRepetitions(action: { nodeId: string; runId: string | undefined }): Promise<LogicAppsV2.RunRepetition[]> {
    const { nodeId, runId } = action;
    const { apiVersion, baseUrl, httpClient } = this.options;
    const uri = `${baseUrl}${runId}/actions/${nodeId}/agentRepetitions`;
    try {
      if (isHybridLogicApp(uri)) {
        return this.fetchHybridLogicAppRunRepetitions(uri, 'GET', httpClient);
      }
      const response = await httpClient.get<LogicAppsV2.RunRepetition[]>({
        uri: `${uri}?api-version=${apiVersion}`,
      });
      return (response as any).value;
    } catch (e: any) {
      throw new Error(e.message);
    }
  }

  /**
   * Retrieves the actions of an agent repetition for a specific node and run.
   *
   * This function constructs the API endpoint URI using the provided node and run identifiers,
   * along with the given repetition ID, then sends an HTTP GET request to fetch the corresponding actions.
   * @param action - An object containing:
   *   - nodeId: The identifier for the node.
   *   - runId: The identifier for the run (may be undefined).
   * @param repetitionId - The identifier for the repetition to query.
   * @returns A promise that resolves with the run repetition actions retrieved from the API.
   * @throws An error if the HTTP request fails, propagating the error message.
   */
  async getAgentActionsRepetition(action: { nodeId: string; runId: string | undefined }, repetitionId: string): Promise<any> {
    const { nodeId, runId } = action;
    const { apiVersion, baseUrl, httpClient } = this.options;
    const uri = `${baseUrl}${runId}/actions/${nodeId}/agentRepetitions/${repetitionId}/actions`;

    try {
      if (isHybridLogicApp(uri)) {
        return this.fetchHybridLogicAppRunRepetitions<{ value: LogicAppsV2.RunRepetition[] }>(uri, 'GET', httpClient);
      }

      const response = await httpClient.get<LogicAppsV2.RunRepetition>({
        uri: `${uri}?api-version=${apiVersion}`,
      });

      return response;
    } catch (e: any) {
      throw new Error(e.message);
    }
  }

  /**
   * Retrieves additional agent actions repetition data based on the provided continuation token.
   *
   * This method constructs an HTTP GET request using the continuation token as the URI and leverages the authorized HTTP client.
   * It returns a promise that resolves with the run repetition data in the form of a [[LogicAppsV2.RunRepetition]] object.
   * @param continuationToken - A string token used to fetch the next set of agent actions repetition data.
   * @returns A promise that resolves with the run repetition data.
   * @throws Will throw an error with the corresponding message if the HTTP request fails.
   */
  async getMoreAgentActionsRepetition(continuationToken: string): Promise<any> {
    const { httpClient } = this.options;

    try {
      const response = await httpClient.get<LogicAppsV2.RunRepetition>({
        uri: continuationToken,
      });

      return response;
    } catch (e: any) {
      throw new Error(e.message);
    }
  }

  /**
   * Gets the repetition record for the repetition item with the specified ID
   * @param {{ actionId: string, runId: string }} action - An object with nodeId and the runId of the workflow
   * @param {string} repetitionId - A string with the resource ID of a repetition record
   * @return {Promise<any>}
   */
  async getRepetition(action: { nodeId: string; runId: string | undefined }, repetitionId: string): Promise<LogicAppsV2.RunRepetition> {
    const { apiVersion, baseUrl, httpClient } = this.options;
    const { nodeId, runId } = action;

    const uri = `${baseUrl}${runId}/actions/${nodeId}/repetitions/${repetitionId}`;

    try {
      if (isHybridLogicApp(uri)) {
        return this.fetchHybridLogicAppRunRepetitions<LogicAppsV2.RunRepetition>(uri, 'GET', httpClient);
      }

      const response = await httpClient.get<LogicAppsV2.RunRepetition>({
        uri: `${uri}?api-version=${apiVersion}`,
      });

      return response;
    } catch (e: any) {
      throw new Error(e.message);
    }
  }

  /**
   * Gets all repetitions for the action
   * @param {{ actionId: string, runId: string }} action - An object with nodeId and the runId of the workflow
   */
  async getRepetitions(action: { nodeId: string; runId: string | undefined }): Promise<LogicAppsV2.RunRepetition[]> {
    const { apiVersion, baseUrl, httpClient } = this.options;
    const { nodeId, runId } = action;

    const uri = `${baseUrl}${runId}/actions/${nodeId}/repetitions`;

    try {
      if (isHybridLogicApp(uri)) {
        return this.fetchHybridLogicAppRunRepetitions<LogicAppsV2.RunRepetition[]>(uri, 'GET', httpClient);
      }

      const response = await httpClient.get<LogicAppsV2.RunRepetition[]>({
        uri: `${uri}?api-version=${apiVersion}`,
      });

      return (response as any).value;
    } catch (e: any) {
      throw new Error(e.message);
    }
  }

  /**
   * Triggers a workflow run
   * @param {CallbackInfo} callbackInfo - Information to call Api to trigger workflow.
   * @param {any} options - Options for the trigger call including headers, queries and body.
   */
  async runTrigger(callbackInfo: CallbackInfo, options?: any): Promise<any> {
    const { httpClient, apiVersion } = this.options;
    const method = callbackInfo?.method ?? HTTP_METHODS.POST;
    const uri = getCallbackUrl(callbackInfo);
    if (!uri) {
      throw new Error();
    }

    try {
      // Parse query params from uri
      let [baseUri, queryString] = uri.split('?');
      const urlSearchParams = new URLSearchParams(queryString ?? '');
      const uriParams: Record<string, string> = {};
      urlSearchParams.forEach((value, key) => {
        uriParams[key] = value;
      });

      // Merge with options?.queries (options take precedence)
      const mergedParams = { ...uriParams, ...(options?.queries ?? {}) };

      let noAuth = true;
      if (isArmResourceId(baseUri)) {
        baseUri = `${baseUri}?api-version=${apiVersion}`;
        noAuth = false;
      }

      // Parse JSON body string to avoid double-encoding when HttpClient calls JSON.stringify
      let bodyContent = options?.body;
      if (typeof bodyContent === 'string') {
        const trimmed = bodyContent.trim();
        if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
          try {
            bodyContent = JSON.parse(bodyContent);
          } catch {
            // Not valid JSON, send as-is
          }
        }
      }

      const request = {
        uri: baseUri,
        noAuth,
        returnHeaders: true,
        headers: options?.headers,
        queryParameters: mergedParams,
        content: bodyContent,
      };
      const standardManagement = this.options.standardManagement;
      const legacyRequest = () => this.getHttpRequestByMethod(httpClient, method, request);
      return await (method.toLowerCase() === 'post' && standardManagement && (await standardManagement.isEnabled())
        ? standardManagement.runTrigger(request, legacyRequest)
        : legacyRequest());
    } catch (e: any) {
      if (isStandardManagementError(e)) {
        throw e;
      }
      throw new Error(parseErrorMessage(e));
    }
  }

  /**
   * Gets the inputs and outputs for an action repetition from a workflow run
   * @param {{inputsLink: ContentLink, outputsLink: ContentLink}} actionMetadata - Workflow file path.
   * @param {string} nodeId - Action ID.
   * @returns {Promise<any>} Action inputs and outputs.
   */
  async getActionLinks(actionMetadata: { inputsLink?: ContentLink; outputsLink?: ContentLink }, nodeId: string): Promise<any> {
    const { inputsLink, outputsLink } = actionMetadata ?? {};
    const { updateCors } = this.options;
    let inputs: Record<string, any> = {};
    let outputs: Record<string, any> = {};

    if (this._isDev) {
      const { devData } = this.options;
      if (!devData) {
        throw new Error('Run service devData is required by getActionLinks when isDev is true');
      }
      return {
        inputs: getRecordEntry(devData.inputs, nodeId) ?? {},
        outputs: getRecordEntry(devData.outputs, nodeId) ?? {},
      };
    }

    try {
      if (outputsLink && outputsLink.uri) {
        outputs = await this.getContent(outputsLink);
      }
      if (inputsLink && inputsLink.uri) {
        inputs = await this.getContent(inputsLink);
      }
    } catch (e: any) {
      if (e.message.includes('Failed to fetch') && !isNullOrUndefined(updateCors)) {
        updateCors();
      } else {
        throw new Error(e.message);
      }
    }

    return { inputs, outputs };
  }

  /**
   * Gets http request acording to method.
   * @param {IHttpClient} httpClient - HTTP Client.
   * @param {string} method - HTTP method.
   * @param {HttpRequestOptions<unknown>} options - Request options.
   * @returns {Promise<any>}
   */
  getHttpRequestByMethod(httpClient: IHttpClient, method: string, options: HttpRequestOptions<unknown>): Promise<any> {
    switch (method.toLowerCase()) {
      case 'get':
        return httpClient.get(options);
      case 'post':
        return httpClient.post(options);
      case 'put':
        return httpClient.put(options);
      default:
        throw new UnsupportedException(`Unsupported call connector method - '${method}'`);
    }
  }

  /**
   * Retrieves the chat history for a specified run.
   * @param runId - The unique identifier of the run.
   * @returns
   */

  async getRunChatHistory(runId: string): Promise<any> {
    const { apiVersion, baseUrl, httpClient } = this.options;
    const uri = `${baseUrl}${runId}/chatHistory?api-version=${apiVersion}&$expand=properties/actions,workflow/properties`;

    try {
      const response = await httpClient.get<any>({
        uri,
      });
      return response.value;
    } catch (e: any) {
      throw new Error(e.message);
    }
  }

  /**
   * Retrieves the chat history for a specified action.
   *
   * This function constructs a URI based on the provided runId and nodeId, along with the
   * baseUrl and apiVersion from the options. It then sends an HTTP GET request to obtain the
   * chat history information associated with the specified action.
   * @param action - An object containing the necessary identifiers.
   * @param action.nodeId - The unique identifier of the node to retrieve the chat history for.
   * @param action.runId - The unique identifier of the run; may be undefined.
   * @returns A promise that resolves with the chat history response.
   * @throws {Error} Throws an error with a message if the HTTP request fails.
   */
  async getActionChatHistory(action: { nodeId: string; runId: string | undefined }): Promise<any> {
    const { apiVersion, baseUrl, httpClient } = this.options;
    const { nodeId, runId } = action;
    const uri = `${baseUrl}${runId}/actions/${nodeId}/chatHistory`;

    try {
      if (isHybridLogicApp(uri)) {
        const response = await this.fetchHybridLogicAppRunRepetitions<any>(uri, 'GET', httpClient);
        return response.value;
      }

      const response = await httpClient.get<any>({
        uri: `${uri}?api-version=${apiVersion}`,
      });

      return response.value;
    } catch (e: any) {
      throw new Error(e.message);
    }
  }

  /**
   * Retrieves the chat history for a specified action.
   *
   * This function constructs a URI based on the provided runId and nodeId, along with the
   * baseUrl and apiVersion from the options. It then sends an HTTP GET request to obtain the
   * chat history information associated with the specified action.
   * @param action - An object containing the necessary identifiers.
   * @param action.id - Id suffix for agent and channel.
   * @returns A promise that resolves with the agent chat url.
   * @throws {Error} Throws an error with a message if the HTTP request fails.
   */
  async getAgentChatInvokeUri(action: { idSuffix: string }): Promise<any> {
    const { apiVersion, baseUrl, httpClient } = this.options;
    const { idSuffix } = action;

    const uri = `${baseUrl}${idSuffix}/listCallBackUrl`;

    try {
      if (isHybridLogicApp(uri)) {
        const response = await this.fetchHybridLogicAppRunRepetitions<any>(uri, 'POST', httpClient);
        return response?.value;
      }

      const response = await httpClient.post<any, any>({
        uri: `${uri}?api-version=${apiVersion}`,
      });

      return response?.value;
    } catch (e: any) {
      throw new Error(e.message);
    }
  }

  async invokeAgentChat(action: { id: string; data: any }): Promise<any> {
    const { httpClient } = this.options;
    const { id: uri, data } = action;

    try {
      const response = await httpClient.post<any, any>({
        uri,
        noAuth: true,
        content: data,
      });

      return response;
    } catch (e: any) {
      throw new Error(e.message);
    }
  }

  async resubmitRun(runId: string, triggerName: string): Promise<any> {
    const { apiVersion, baseUrl, workflowName, httpClient } = this.options;

    try {
      const isHybrid = isHybridLogicApp(baseUrl);
      const resubmitUrl = isHybrid
        ? `${baseUrl}/invoke?api-version=${hybridApiVersion}`
        : `${baseUrl}/workflows/${workflowName}/triggers/${triggerName}/histories/${runId}/resubmit?api-version=${apiVersion}`;
      const hybridHeaders = {
        'x-ms-logicapps-proxy-path': `/runtime/webhooks/workflow/api/management/workflows/${workflowName}/triggers/${triggerName}/histories/${runId}/resubmit`,
        'x-ms-logicapps-proxy-method': 'POST',
      };
      const headers = isHybrid ? hybridHeaders : { 'If-Match': '*' };

      const request = {
        uri: resubmitUrl,
        headers,
      };
      const standardManagement = this.options.standardManagement;
      const legacyRequest = () => httpClient.post(request);
      const response = await (standardManagement && (await standardManagement.isEnabled())
        ? standardManagement.resubmitTrigger(request, legacyRequest)
        : legacyRequest());
      return response;
    } catch (e: any) {
      if (isStandardManagementError(e)) {
        throw e;
      }
      return new Error(e.message);
    }
  }

  async cancelRun(runId: string): Promise<any> {
    const { apiVersion, baseUrl, httpClient } = this.options;

    let uri = `${baseUrl}${runId}/cancel?api-version=${apiVersion}`;
    try {
      if (isHybridLogicApp(uri)) {
        uri = `${baseUrl}${runId}/cancel`;

        return this.fetchHybridLogicAppRunRepetitions(uri, 'POST', httpClient);
      }
      const request = { uri };
      const standardManagement = this.options.standardManagement;
      const legacyRequest = () => httpClient.post(request);
      const response = await (standardManagement && (await standardManagement.isEnabled())
        ? standardManagement.cancelRun(request, legacyRequest)
        : legacyRequest());
      return response;
    } catch (e: any) {
      if (isStandardManagementError(e)) {
        throw e;
      }
      return new Error(e.message);
    }
  }

  private async fetchHybridLogicAppRunRepetitions<T>(
    uri: string,
    httpMethod: string,
    httpClient: IHttpClient,
    queryParameters?: Record<string, string>
  ) {
    const { uri: newUri, headerPath } = StandardRunService.getProxyUrl(uri);
    const response = await httpClient.post<T, undefined>({
      uri: newUri,
      queryParameters,
      headers: {
        'X-Ms-Logicapps-Proxy-Path': headerPath,
        'X-Ms-Logicapps-Proxy-Method': httpMethod,
      },
    });
    return response;
  }
}
