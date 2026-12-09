import type { ContentLink, Runs, Run, RunError, LogicAppsV2, MessageEntry } from '../../utils/src';
import { AssertionException, AssertionErrorCode } from '../../utils/src';
import type { CallbackInfo } from './callbackInfo';

export interface RunFilterOptions {
  status?: string;
  startTimeFrom?: string;
  startTimeTo?: string;
}

export interface RunServiceDevData {
  inputs: Record<string, unknown>;
  outputs: Record<string, unknown>;
}

export interface IRunService {
  getContent(contentLink: ContentLink): Promise<any>;
  getMoreRuns(continuationToken: string): Promise<Runs>;
  getRun(runId: string): Promise<Run | RunError>;
  getRuns(filters?: RunFilterOptions): Promise<Runs>;
  /** Finds a child workflow run by the parent action's client tracking ID; resolves undefined unless exactly one run matches. */
  findChildWorkflowRun?(workflowName: string, clientTrackingId: string, startTimeFrom?: string): Promise<Run | undefined>;
  runTrigger(callbackInfo: CallbackInfo, options?: any): Promise<any>;
  getActionLinks(action: any, nodeId: string): Promise<any>;
  getScopeRepetitions(
    action: { nodeId: string; runId: string | undefined },
    status?: string
  ): Promise<{ value: LogicAppsV2.RunRepetition[]; nextLink?: string }>;
  getMoreScopeRepetitions(continuationToken: string): Promise<{ value: LogicAppsV2.RunRepetition[]; nextLink?: string }>;
  getTimelineRepetitions(runId: string): Promise<any>;
  getAgentRepetition(action: { nodeId: string; runId: string | undefined }, repetitionId: string): Promise<LogicAppsV2.RunRepetition>;
  getAgentRepetitions(action: { nodeId: string; runId: string | undefined }): Promise<LogicAppsV2.RunRepetition[]>;
  getAgentActionsRepetition(action: { nodeId: string; runId: string | undefined }, repetitionId: string): Promise<any>;
  getMoreAgentActionsRepetition(continuationToken: string): Promise<any>;
  getRepetition(action: { nodeId: string; runId: string | undefined }, repetitionId: string): Promise<LogicAppsV2.RunRepetition>;
  getRepetitions(action: { nodeId: string; runId: string | undefined }): Promise<LogicAppsV2.RunRepetition[]>;
  getActionChatHistory(action: { nodeId: string; runId: string | undefined }): Promise<MessageEntry[]>;
  getRunChatHistory(runId: string): Promise<MessageEntry[]>;
  getAgentChatInvokeUri(action: { idSuffix: string }): Promise<any>;
  invokeAgentChat(action: { id: string; data: any }): Promise<any>;
  resubmitRun(runId: string, triggerName: string): Promise<void>;
  cancelRun(runId: string): Promise<any>;
}

let service: IRunService;

export const InitRunService = (RunService: IRunService): void => {
  service = RunService;
};

export const RunService = (): IRunService => {
  if (!service) {
    throw new AssertionException(AssertionErrorCode.SERVICE_NOT_INITIALIZED, 'Run Service need to be initialized before using');
  }

  return service;
};
