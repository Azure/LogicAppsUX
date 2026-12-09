import { DesignerViewType } from './constants';
import type { StandardApp } from '@microsoft/vscode-extension-logic-apps';

export interface CodeSession {
  seed: StandardApp | undefined;
  baselineDefinition: StandardApp['definition'] | undefined;
}

export interface DesignerViewSession {
  view: DesignerViewType;
  saved: StandardApp | undefined;
  working: StandardApp | undefined;
  code: CodeSession | undefined;
  runId: string;
}

export type DesignerViewSessionAction =
  | { type: 'hostRefresh'; workflow: StandardApp | undefined; updateWorking: boolean }
  | { type: 'save'; workflow: StandardApp }
  | { type: 'setWorking'; workflow: StandardApp | undefined }
  | { type: 'enterCode'; workflow: StandardApp | undefined }
  | { type: 'commitCode'; workflow: StandardApp; saved: boolean }
  | { type: 'enterMonitoring'; workflow: StandardApp | undefined; runId?: string }
  | { type: 'setRunId'; runId: string }
  | { type: 'enterWorkflow'; workflow?: StandardApp | undefined }
  | { type: 'discard' };

export const createDesignerViewSession = (
  workflow: StandardApp | undefined,
  isMonitoringView: boolean,
  runId: string
): DesignerViewSession => ({
  view: isMonitoringView ? DesignerViewType.Monitoring : DesignerViewType.Workflow,
  saved: workflow,
  working: workflow,
  code: undefined,
  runId,
});

export const designerViewSessionReducer = (state: DesignerViewSession, action: DesignerViewSessionAction): DesignerViewSession => {
  switch (action.type) {
    case 'hostRefresh':
      return {
        ...state,
        saved: action.workflow,
        working: action.updateWorking ? action.workflow : state.working,
      };
    case 'save':
      return {
        ...state,
        saved: action.workflow,
        working: action.workflow,
        code: state.code ? { ...state.code, baselineDefinition: action.workflow.definition } : undefined,
      };
    case 'setWorking':
      return { ...state, working: action.workflow };
    case 'enterCode':
      return {
        ...state,
        view: DesignerViewType.Code,
        working: action.workflow,
        code: {
          seed: action.workflow,
          baselineDefinition: state.saved?.definition,
        },
        runId: '',
      };
    case 'commitCode':
      return {
        ...state,
        working: action.workflow,
        saved: action.saved ? action.workflow : state.saved,
        code: state.code
          ? {
              ...state.code,
              baselineDefinition: action.saved ? action.workflow.definition : state.code.baselineDefinition,
            }
          : undefined,
      };
    case 'enterMonitoring':
      return {
        ...state,
        view: DesignerViewType.Monitoring,
        working: action.workflow,
        code: undefined,
        runId: action.runId ?? state.runId,
      };
    case 'setRunId':
      return { ...state, runId: action.runId };
    case 'enterWorkflow':
      return {
        ...state,
        view: DesignerViewType.Workflow,
        working: action.workflow === undefined ? state.working : action.workflow,
        code: undefined,
        runId: '',
      };
    case 'discard':
      return {
        ...state,
        working: state.saved,
        code:
          state.view === DesignerViewType.Code
            ? {
                seed: state.saved,
                baselineDefinition: state.saved?.definition,
              }
            : undefined,
        runId: '',
      };
    default:
      return state;
  }
};
