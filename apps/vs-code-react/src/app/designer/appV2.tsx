import { acknowledgeRunSelection, createFileSystemConnection } from '../../state/DesignerSlice';
import type { AppDispatch, RootState } from '../../state/store';
import { VSCodeContext } from '../../webviewCommunication';
import { DesignerCommandBar } from './DesignerCommandBar/indexV2';
import { getDesignerServices } from './servicesHelper';
import { convertConnectionsDataToReferences } from './utilities/workflow';
import type { ConnectionCreationInfo, Workflow } from '@microsoft/logic-apps-shared';
import type { ConnectionReferences } from '@microsoft/logic-apps-designer-v2';
import {
  DesignerProvider,
  BJSWorkflowProvider,
  Designer,
  getTheme,
  useThemeObserver,
  FloatingRunButton,
  useRun,
  serializeBJSWorkflow,
  store as DesignerStore,
} from '@microsoft/logic-apps-designer-v2';
import { BundleVersionRequirements, guid, isEmptyString, isVersionSupported, Theme } from '@microsoft/logic-apps-shared';
import type { FileSystemConnectionInfo, MessageToVsix, StandardApp } from '@microsoft/vscode-extension-logic-apps';
import { ExtensionCommand } from '@microsoft/vscode-extension-logic-apps';
import { useContext, useMemo, useState, useEffect, useCallback, useRef, useReducer } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useDispatch, useSelector } from 'react-redux';
import { XLargeText } from '@microsoft/designer-ui';
import { commonMessages, useIntlMessages } from '../../intl';
import { useAppStyles } from './appStyles';
import { DesignerViewType } from './constants';
import CodeViewEditor, { type CodeViewEditorRef } from './CodeViewEditor';
import { createDesignerViewSession, designerViewSessionReducer } from './designerViewSession';

export const DesignerApp = () => {
  const vscode = useContext(VSCodeContext);
  const dispatch: AppDispatch = useDispatch();
  const vscodeState = useSelector((state: RootState) => state.designer);
  const styles = useAppStyles();
  const {
    panelMetaData,
    connectionData,
    baseUrl,
    apiHubServiceDetails,
    readOnly,
    isLocal,
    apiVersion,
    oauthRedirectUrl,
    isMonitoringView: _isMonitoringView,
    runId: _runId,
    hostVersion,
    workflowRuntimeBaseUrl,
  } = vscodeState;

  const [session, sessionDispatch] = useReducer(designerViewSessionReducer, undefined, () =>
    createDesignerViewSession(panelMetaData?.standardApp, _isMonitoringView, _runId)
  );
  const isDesignerView = session.view === DesignerViewType.Workflow;
  const isCodeView = session.view === DesignerViewType.Code;
  const isMonitoringView = session.view === DesignerViewType.Monitoring;
  const transitionRequestRef = useRef(0);
  const [customCode, setCustomCode] = useState<Record<string, string> | undefined>(panelMetaData?.customCodeData);
  const isCodefulWorkflow = panelMetaData?.localSettings?.WORKFLOW_CODEFUL_ENABLED === 'true';

  const [designerID, setDesignerID] = useState(guid());
  const [workflowDefinitionId, setWorkflowDefinitionId] = useState<string>(guid());

  const codeEditorRef = useRef<CodeViewEditorRef>(null);
  const [theme, setTheme] = useState<Theme>(getTheme(document.body));
  const queryClient = useQueryClient();

  const commonText = useIntlMessages(commonMessages);
  const isRuntimeAvailable = !isEmptyString(workflowRuntimeBaseUrl);

  useThemeObserver(document.body, theme, setTheme, {
    attributes: true,
  });

  const sendMsgToVsix = useCallback(
    (msg: MessageToVsix) => {
      vscode.postMessage(msg);
    },
    [vscode]
  );

  const discardAllChanges = useCallback(() => {
    transitionRequestRef.current += 1;
    sessionDispatch({ type: 'discard' });
    setDesignerID(guid());
  }, []);

  const services = useMemo(() => {
    const fileSystemConnectionCreate = async (
      connectionInfo: FileSystemConnectionInfo,
      connectionName: string
    ): Promise<ConnectionCreationInfo> => {
      vscode.postMessage({
        command: ExtensionCommand.createFileSystemConnection,
        connectionInfo,
        connectionName,
      });
      return new Promise((resolve, reject) => {
        dispatch(createFileSystemConnection({ connectionName, resolve, reject }));
      });
    };
    return getDesignerServices(
      baseUrl,
      workflowRuntimeBaseUrl,
      true,
      apiVersion,
      apiHubServiceDetails ?? {},
      isLocal,
      connectionData as any,
      panelMetaData,
      fileSystemConnectionCreate,
      vscode,
      oauthRedirectUrl,
      hostVersion,
      queryClient,
      sendMsgToVsix,
      (newRunId) => sessionDispatch({ type: 'setRunId', runId: newRunId })
    );
  }, [
    baseUrl,
    workflowRuntimeBaseUrl,
    apiVersion,
    apiHubServiceDetails,
    isLocal,
    connectionData,
    panelMetaData,
    vscode,
    oauthRedirectUrl,
    dispatch,
    hostVersion,
    queryClient,
    sendMsgToVsix,
  ]);

  const connectionReferences: ConnectionReferences = useMemo(() => {
    return convertConnectionsDataToReferences(connectionData);
  }, [connectionData]);

  const isMultiVariableSupportEnabled = useMemo(
    () => isVersionSupported(panelMetaData?.extensionBundleVersion ?? '', BundleVersionRequirements.MULTI_VARIABLE),
    [panelMetaData?.extensionBundleVersion]
  );

  const isNestedAgentLoopsSupportEnabled = useMemo(
    () => isVersionSupported(panelMetaData?.extensionBundleVersion ?? '', BundleVersionRequirements.NESTED_AGENT_LOOPS),
    [panelMetaData?.extensionBundleVersion]
  );

  const { data: runInstance, isError: isErrorRunInstance } = useRun(session.runId);
  const workflow = useMemo(() => {
    if (!isMonitoringView || !runInstance) {
      return session.working;
    }
    return {
      ...session.working,
      definition: (runInstance.properties.workflow as any).properties.definition,
    } as StandardApp;
  }, [isMonitoringView, runInstance, session.working]);

  useEffect(() => {
    const refreshedWorkflow = panelMetaData?.standardApp;
    if (JSON.stringify(refreshedWorkflow) === JSON.stringify(session.saved)) {
      return;
    }

    const designerState = DesignerStore.getState();
    const isDesignerDirty = designerState.workflow?.isDirty || designerState.workflowParameters?.isDirty || designerState.notes?.isDirty;
    const hasLocalWorkingDraft = JSON.stringify(session.working) !== JSON.stringify(session.saved);
    sessionDispatch({
      type: 'hostRefresh',
      workflow: refreshedWorkflow,
      updateWorking: (isMonitoringView && !hasLocalWorkingDraft) || (isDesignerView && !isDesignerDirty),
    });
    // Host refreshes are owned by panel metadata changes. Local optimistic saves
    // must not reprocess the last host snapshot before the extension confirms them.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panelMetaData?.standardApp]);

  useEffect(() => {
    setCustomCode(panelMetaData?.customCodeData);
  }, [panelMetaData?.customCodeData]);

  useEffect(() => {
    if (runInstance) {
      setWorkflowDefinitionId(guid());
    }
  }, [runInstance]);

  /////////////////////////////////////////////////////////////////////////////
  // Saving

  const saveWorkflowFromDesigner = useCallback(
    async (workflowToSave: Workflow, customCodeData: Record<string, string> | undefined, _clearDirtyState?: () => void) => {
      const { definition, parameters, connectionReferences } = workflowToSave;
      vscode.postMessage({
        command: ExtensionCommand.save,
        definition,
        parameters,
        connectionReferences,
        customCodeData,
      });
      const newWorkflow = {
        ...session.working,
        definition,
      } as StandardApp;
      sessionDispatch({ type: 'save', workflow: newWorkflow });
      // clearDirtyState is intentionally NOT called here — the extension host
      // sends resetDesignerDirtyState after a successful file write, which
      // properly resets dirty state only on confirmed persistence.
      return {
        definition,
        parameters,
        connectionReferences,
        customCodeData,
      };
    },
    [session.working, vscode]
  );

  const validateAndSaveCodeView = useCallback(
    async (clearDirtyState?: () => void) => {
      try {
        const hasChanges = codeEditorRef.current?.hasChanges() ?? false;
        const code = codeEditorRef.current?.getValue();
        if (code === undefined) {
          return session.working;
        }
        const codeToConvert = JSON.parse(code);
        const { definition, parameters, connectionReferences } = codeToConvert;
        const ownsDefinition = hasChanges || JSON.stringify(definition) !== JSON.stringify(session.code?.baselineDefinition);
        const newWorkflow = {
          ...(session.saved ?? session.working),
          definition: ownsDefinition ? definition : (session.saved?.definition ?? definition),
        } as StandardApp;
        sessionDispatch({ type: 'commitCode', workflow: newWorkflow, saved: hasChanges });
        if (!hasChanges) {
          return newWorkflow;
        }
        // code view editor cannot add/remove connections, parameters, settings, or customcode
        vscode.postMessage({
          command: ExtensionCommand.save,
          definition,
          parameters,
          connectionReferences,
        });
        clearDirtyState?.();
        codeEditorRef.current?.resetChanges();
        return newWorkflow;
      } catch (error: any) {
        if (error.status !== 404) {
          alert(`Error converting code to workflow ${error}`);
        }
      }
      return undefined;
    },
    [session.code?.baselineDefinition, session.saved, session.working, vscode]
  );

  /////////////////////////////////////////////////////////////////////////////
  // View Switching

  const getDesignerWorkflowSnapshot = useCallback(async () => {
    const serializedWorkflow = await serializeBJSWorkflow(DesignerStore.getState(), {
      skipValidation: true,
      ignoreNonCriticalErrors: true,
    });
    const workflowSnapshot = {
      ...session.working,
      definition: serializedWorkflow.definition,
    } as StandardApp;
    return workflowSnapshot;
  }, [session.working]);

  const enterMonitoringView = useCallback(
    async (nextRunId?: string) => {
      if (isMonitoringView) {
        if (nextRunId) {
          sessionDispatch({ type: 'setRunId', runId: nextRunId });
        }
        return;
      }

      const requestId = ++transitionRequestRef.current;
      const sourceView = session.view;
      let workflowToRestore: StandardApp | undefined;
      try {
        workflowToRestore = sourceView === DesignerViewType.Code ? await validateAndSaveCodeView() : await getDesignerWorkflowSnapshot();
      } catch (error) {
        console.error('Error preparing workflow for monitoring:', error);
        return;
      }
      if (!workflowToRestore || requestId !== transitionRequestRef.current) {
        return;
      }

      sessionDispatch({ type: 'enterMonitoring', workflow: workflowToRestore, runId: nextRunId });
    },
    [getDesignerWorkflowSnapshot, isMonitoringView, session.view, validateAndSaveCodeView]
  );

  useEffect(() => {
    if (_isMonitoringView && _runId) {
      dispatch(acknowledgeRunSelection());
      enterMonitoringView(_runId);
    }
  }, [_isMonitoringView, _runId, dispatch, enterMonitoringView]);

  const switchToDesignerView = useCallback(async () => {
    if (isDesignerView) {
      return;
    }
    if (isCodeView) {
      const requestId = ++transitionRequestRef.current;
      const savedWorkflow = await validateAndSaveCodeView();
      if (!savedWorkflow || requestId !== transitionRequestRef.current) {
        return;
      }
      sessionDispatch({ type: 'enterWorkflow', workflow: savedWorkflow });
    }
    if (isMonitoringView) {
      sessionDispatch({ type: 'enterWorkflow' });
      setWorkflowDefinitionId(guid());
    }
  }, [isDesignerView, isCodeView, isMonitoringView, validateAndSaveCodeView]);

  const switchToCodeView = useCallback(async () => {
    if (isCodeView) {
      return;
    }

    if (isDesignerView) {
      const requestId = ++transitionRequestRef.current;
      const workflowSnapshot = await getDesignerWorkflowSnapshot();
      if (requestId !== transitionRequestRef.current) {
        return;
      }
      sessionDispatch({ type: 'enterCode', workflow: workflowSnapshot });
    }
    if (isMonitoringView) {
      sessionDispatch({ type: 'enterCode', workflow: session.working });
      setWorkflowDefinitionId(guid());
    }
  }, [getDesignerWorkflowSnapshot, isCodeView, isDesignerView, isMonitoringView, session.working]);

  /////////////////////////////////////////////////////////////////////////////
  // Rendering

  const ErrorComponent = () => (
    <XLargeText text={`${commonText.SOMETHING_WENT_WRONG} `} className={styles.designerError} style={{ display: 'block' }} />
  );
  if (isErrorRunInstance) {
    return <ErrorComponent />;
  }

  return (
    <div key={designerID} style={{ height: '100vh' }}>
      <DesignerProvider
        id={workflowDefinitionId}
        key={designerID}
        locale="en-US"
        options={{
          isDarkMode: theme === Theme.Dark,
          isVSCode: true,
          readOnly: readOnly || isMonitoringView,
          isMonitoringView,
          services: services,
          hostOptions: {
            displayRuntimeInfo: true,
            enableMultiVariable: isMultiVariableSupportEnabled,
            enableNestedAgentLoops: isNestedAgentLoopsSupportEnabled,
          },
        }}
      >
        {workflow?.definition ? (
          <BJSWorkflowProvider
            workflow={{
              definition: workflow.definition,
              connectionReferences,
              parameters: panelMetaData?.parametersData,
              kind: workflow.kind,
            }}
            workflowId={workflowDefinitionId}
            customCode={customCode}
            runInstance={runInstance as any}
            appSettings={panelMetaData?.localSettings}
          >
            <DesignerCommandBar
              isDarkMode={theme === Theme.Dark}
              isLocal={isLocal}
              runId={session.runId}
              saveWorkflow={saveWorkflowFromDesigner}
              saveWorkflowFromCode={validateAndSaveCodeView}
              discard={discardAllChanges}
              isDesignerView={isDesignerView}
              isCodeView={isCodeView}
              isMonitoringView={isMonitoringView}
              switchToDesignerView={switchToDesignerView}
              switchToCodeView={switchToCodeView}
              switchToMonitoringView={enterMonitoringView}
              showRunHistory={!isCodefulWorkflow && isRuntimeAvailable}
            />

            {!isCodeView && (
              <div style={{ display: 'flex', flexDirection: 'row', flexGrow: 1, height: '80%', position: 'relative' }}>
                <Designer />
                <FloatingRunButton
                  saveDraftWorkflow={saveWorkflowFromDesigner}
                  onRun={(newRunId: string) => {
                    enterMonitoringView(newRunId);
                  }}
                  isDarkMode={theme === Theme.Dark}
                  isDisabled={!isRuntimeAvailable}
                  tooltipOverride={isRuntimeAvailable ? undefined : commonText.RUNTIME_NOT_AVAILABLE}
                />
              </div>
            )}
            {isCodeView && <CodeViewEditor ref={codeEditorRef} workflowFile={session.code?.seed} readOnly={readOnly} />}
          </BJSWorkflowProvider>
        ) : null}
      </DesignerProvider>
    </div>
  );
};
