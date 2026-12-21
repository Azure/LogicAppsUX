import { DesignerViewType } from './constants';
import type { Workflow } from '@microsoft/logic-apps-shared';
import type { StandardWorkflow } from '@microsoft/vscode-extension-logic-apps';

export type DesignerSessionWorkflow = StandardWorkflow & Partial<Pick<Workflow, 'connectionReferences' | 'notes' | 'parameters'>>;

export interface CodeSession {
  seed: DesignerSessionWorkflow | undefined;
  baselineDefinition: DesignerSessionWorkflow['definition'] | undefined;
  ownsWorkingDraft: boolean;
}

export interface DesignerViewSession {
  view: DesignerViewType;
  saved: DesignerSessionWorkflow | undefined;
  working: DesignerSessionWorkflow | undefined;
  code: CodeSession | undefined;
  runId: string;
}

export type DesignerViewSessionAction =
  | { type: 'hostRefresh'; workflow: DesignerSessionWorkflow | undefined; updateWorking: boolean }
  | { type: 'save'; workflow: DesignerSessionWorkflow }
  | { type: 'setWorking'; workflow: DesignerSessionWorkflow | undefined }
  | { type: 'enterCode'; workflow: DesignerSessionWorkflow | undefined }
  | { type: 'commitCode'; workflow: DesignerSessionWorkflow; saved: boolean }
  | { type: 'enterMonitoring'; workflow: DesignerSessionWorkflow | undefined; runId?: string }
  | { type: 'setRunId'; runId: string }
  | { type: 'enterWorkflow'; workflow?: StandardWorkflow | undefined }
  | { type: 'discard' };

export const createDesignerViewSession = (
  workflow: DesignerSessionWorkflow | undefined,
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
          ownsWorkingDraft: JSON.stringify(action.workflow) !== JSON.stringify(state.saved),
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
              ownsWorkingDraft: action.saved ? false : state.code.ownsWorkingDraft,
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
                ownsWorkingDraft: false,
              }
            : undefined,
        runId: '',
      };
    default:
      return state;
  }
};
