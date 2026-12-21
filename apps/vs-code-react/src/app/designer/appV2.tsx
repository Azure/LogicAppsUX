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
  setIsWorkflowDirty,
  store as DesignerStore,
} from '@microsoft/logic-apps-designer-v2';
import { BundleVersionRequirements, guid, isEmptyString, isVersionSupported, Theme } from '@microsoft/logic-apps-shared';
import type { FileSystemConnectionInfo, MessageToVsix, StandardWorkflow } from '@microsoft/vscode-extension-logic-apps';
import { ExtensionCommand } from '@microsoft/vscode-extension-logic-apps';
import { useContext, useMemo, useState, useEffect, useCallback, useRef, useReducer } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useDispatch, useSelector } from 'react-redux';
import { XLargeText } from '@microsoft/designer-ui';
import { commonMessages, useIntlMessages } from '../../intl';
import { useAppStyles } from './appStyles';
import { DesignerViewType } from './constants';
import CodeViewEditor, { type CodeViewEditorRef } from './CodeViewEditor';
import { createDesignerViewSession, designerViewSessionReducer, type DesignerSessionWorkflow } from './designerViewSession';
import { RenderedWorkflowHeader } from './RenderedWorkflowHeader';

const getDesignerChangeCount = (designerState: ReturnType<typeof DesignerStore.getState>): number =>
  (designerState.workflow?.changeCount ?? 0) +
  (designerState.workflowParameters?.changeCount ?? 0) +
  (designerState.notes?.changeCount ?? 0);

interface CodeViewValidationResult {
  workflow: DesignerSessionWorkflow | undefined;
  applyWorking: boolean;
  ownsDefinition: boolean;
  saved: boolean;
}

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

  const connectionReferences: ConnectionReferences = useMemo(() => {
    return convertConnectionsDataToReferences(connectionData);
  }, [connectionData]);
  const hostWorkflow = useMemo<DesignerSessionWorkflow | undefined>(
    () =>
      panelMetaData?.standardApp
        ? {
            ...panelMetaData.standardApp,
            connectionReferences,
            parameters: panelMetaData.parametersData,
          }
        : undefined,
    [connectionReferences, panelMetaData?.parametersData, panelMetaData?.standardApp]
  );
  const [session, sessionDispatch] = useReducer(designerViewSessionReducer, undefined, () =>
    createDesignerViewSession(hostWorkflow, _isMonitoringView, _runId)
  );
  const isDesignerView = session.view === DesignerViewType.Workflow;
  const isCodeView = session.view === DesignerViewType.Code;
  const isMonitoringView = session.view === DesignerViewType.Monitoring;
  const transitionRequestRef = useRef(0);
  const monitoringDraftDirtyRef = useRef(false);
  const restoreWorkflowDirtyRef = useRef(false);
  const [customCode, setCustomCode] = useState<Record<string, string> | undefined>(panelMetaData?.customCodeData);
  const isCodefulWorkflow = panelMetaData?.localSettings?.WORKFLOW_CODEFUL_ENABLED === 'true';
  const isRenderedWorkflowView = !!panelMetaData?.renderedWorkflows?.length;

  const [designerID, setDesignerID] = useState(guid());
  const [workflowDefinitionId, setWorkflowDefinitionId] = useState<string>(guid());
  const [providerResetVersion, setProviderResetVersion] = useState(0);
  const [providerWorkflow, setProviderWorkflow] = useState<DesignerSessionWorkflow | undefined>(hostWorkflow);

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
    setProviderWorkflow(session.saved);
    sessionDispatch({ type: 'discard' });
    setDesignerID(guid());
  }, [session.saved]);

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
      !isRenderedWorkflowView && isRuntimeAvailable,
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
    isRenderedWorkflowView,
    isRuntimeAvailable,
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
      return providerWorkflow;
    }
    return {
      ...session.working,
      definition: (runInstance.properties.workflow as any).properties.definition,
    } as StandardWorkflow;
  }, [isMonitoringView, providerWorkflow, runInstance, session.working]);

  const hostWorkflowChanged = JSON.stringify(hostWorkflow) !== JSON.stringify(session.saved);
  const designerState = DesignerStore.getState();
  const isDesignerDirty = designerState.workflow?.isDirty || designerState.workflowParameters?.isDirty || designerState.notes?.isDirty;
  const hasLocalWorkingDraft = JSON.stringify(session.working) !== JSON.stringify(session.saved);
  const hostRefreshUpdatesWorking =
    hostWorkflowChanged && ((isMonitoringView && !hasLocalWorkingDraft) || (isDesignerView && !isDesignerDirty));

  useEffect(() => {
    const refreshedWorkflow = hostWorkflow;
    if (!hostWorkflowChanged) {
      return;
    }

    if (hostRefreshUpdatesWorking) {
      transitionRequestRef.current += 1;
      setProviderWorkflow(refreshedWorkflow);
    }
    sessionDispatch({
      type: 'hostRefresh',
      workflow: refreshedWorkflow,
      updateWorking: hostRefreshUpdatesWorking,
    });
    // Host refreshes are owned by panel metadata changes. Local optimistic saves
    // must not reprocess the last host snapshot before the extension confirms them.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hostWorkflow]);

  useEffect(() => {
    if (DesignerStore.getState().workflow?.isDirty) {
      restoreWorkflowDirtyRef.current = true;
      setProviderResetVersion((version) => version + 1);
    }
    setProviderWorkflow(hostRefreshUpdatesWorking ? hostWorkflow : session.working);
    setCustomCode(panelMetaData?.customCodeData);
    // Apply custom-code host refreshes without rehydrating from a stale workflow snapshot.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panelMetaData?.customCodeData]);

  useEffect(() => {
    if (runInstance) {
      setWorkflowDefinitionId(guid());
    }
  }, [runInstance]);

  useEffect(() => {
    if (isRenderedWorkflowView) {
      setDesignerID(guid());
      setWorkflowDefinitionId(guid());
    }
  }, [isRenderedWorkflowView, panelMetaData?.workflowName]);

  useEffect(() => {
    if (restoreWorkflowDirtyRef.current) {
      restoreWorkflowDirtyRef.current = false;
      DesignerStore.dispatch(setIsWorkflowDirty(true));
    }
  }, [providerResetVersion, workflowDefinitionId]);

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
        connectionReferences,
        notes: workflowToSave.notes,
        parameters,
      } as DesignerSessionWorkflow;
      setProviderWorkflow(newWorkflow);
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
    async (clearDirtyState?: () => void): Promise<CodeViewValidationResult | undefined> => {
      try {
        const hasChanges = codeEditorRef.current?.hasChanges() ?? false;
        const code = codeEditorRef.current?.getValue();
        if (code === undefined) {
          return { workflow: session.working, applyWorking: false, ownsDefinition: false, saved: false };
        }
        const codeToConvert = JSON.parse(code);
        const { definition } = codeToConvert;
        const ownsDefinition = hasChanges || JSON.stringify(definition) !== JSON.stringify(session.code?.baselineDefinition);
        const ownsWorkingDraft = session.code?.ownsWorkingDraft ?? false;
        const newWorkflow = {
          ...(session.saved ?? session.working),
          ...(ownsWorkingDraft ? session.working : {}),
          definition: ownsDefinition ? definition : (session.saved?.definition ?? definition),
        } as DesignerSessionWorkflow;
        const shouldSave = hasChanges || (clearDirtyState !== undefined && JSON.stringify(newWorkflow) !== JSON.stringify(session.saved));
        const applyWorking = shouldSave || !ownsDefinition;
        if (applyWorking) {
          if (hasChanges || !ownsDefinition) {
            setProviderWorkflow(newWorkflow);
          }
          sessionDispatch({ type: 'commitCode', workflow: newWorkflow, saved: shouldSave });
        }
        if (!shouldSave) {
          return { workflow: newWorkflow, applyWorking, ownsDefinition, saved: false };
        }
        // code view editor cannot add/remove connections, parameters, settings, or customcode
        vscode.postMessage({
          command: ExtensionCommand.save,
          definition: newWorkflow.definition,
          parameters: newWorkflow.parameters,
          connectionReferences: newWorkflow.connectionReferences,
        });
        clearDirtyState?.();
        codeEditorRef.current?.resetChanges();
        return { workflow: newWorkflow, applyWorking, ownsDefinition, saved: true };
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
    const designerState = DesignerStore.getState();
    if (!designerState.workflow?.graph) {
      return session.working;
    }
    const changeCount = getDesignerChangeCount(designerState);
    const serializedWorkflow = await serializeBJSWorkflow(designerState, {
      skipValidation: true,
      ignoreNonCriticalErrors: true,
    });
    if (getDesignerChangeCount(DesignerStore.getState()) !== changeCount) {
      return undefined;
    }
    const workflowSnapshot = {
      ...session.working,
      definition: serializedWorkflow.definition,
      connectionReferences: serializedWorkflow.connectionReferences ?? session.working?.connectionReferences,
      notes: serializedWorkflow.notes ?? session.working?.notes,
      parameters: serializedWorkflow.parameters ?? session.working?.parameters,
    } as DesignerSessionWorkflow;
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
      const designerState = DesignerStore.getState();
      const wasWorkflowDirty = Boolean(designerState.workflow?.isDirty);
      let workflowToRestore: DesignerSessionWorkflow | undefined;
      let codeResult: CodeViewValidationResult | undefined;
      try {
        if (sourceView === DesignerViewType.Code) {
          codeResult = await validateAndSaveCodeView();
          workflowToRestore = codeResult?.workflow;
        } else {
          workflowToRestore = await getDesignerWorkflowSnapshot();
        }
      } catch (error) {
        console.error('Error preparing workflow for monitoring:', error);
        return;
      }
      if (!workflowToRestore || requestId !== transitionRequestRef.current) {
        return;
      }

      monitoringDraftDirtyRef.current =
        wasWorkflowDirty && (sourceView === DesignerViewType.Workflow || Boolean(codeResult?.ownsDefinition && !codeResult.saved));
      setProviderWorkflow(workflowToRestore);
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
      const result = await validateAndSaveCodeView();
      if (!result?.workflow || requestId !== transitionRequestRef.current) {
        return;
      }
      sessionDispatch({ type: 'enterWorkflow', workflow: result.applyWorking ? result.workflow : undefined });
    }
    if (isMonitoringView) {
      restoreWorkflowDirtyRef.current = monitoringDraftDirtyRef.current;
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
      if (!workflowSnapshot || requestId !== transitionRequestRef.current) {
        return;
      }
      sessionDispatch({ type: 'enterCode', workflow: workflowSnapshot });
    }
    if (isMonitoringView) {
      restoreWorkflowDirtyRef.current = monitoringDraftDirtyRef.current;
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
    <div key={designerID} style={{ height: '100vh', display: 'flex', flexDirection: 'column', position: 'relative' }}>
      {isRenderedWorkflowView ? <RenderedWorkflowHeader /> : null}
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
            skipDynamicDataInitialization: isRenderedWorkflowView,
          },
        }}
      >
        {workflow?.definition ? (
          <BJSWorkflowProvider
            workflow={{
              definition: workflow.definition,
              connectionReferences: workflow.connectionReferences ?? connectionReferences,
              notes: workflow.notes,
              parameters: workflow.parameters ?? panelMetaData?.parametersData,
              kind: workflow.kind,
            }}
            workflowId={workflowDefinitionId}
            customCode={customCode}
            runInstance={runInstance as any}
            appSettings={panelMetaData?.localSettings}
          >
            {isRenderedWorkflowView ? null : (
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
            )}

            {!isCodeView && (
              <div style={{ display: 'flex', flexDirection: 'row', flexGrow: 1, height: '80%', position: 'relative' }}>
                <Designer />
                {isRenderedWorkflowView ? null : (
                  <FloatingRunButton
                    saveDraftWorkflow={saveWorkflowFromDesigner}
                    onRun={(newRunId: string) => {
                      enterMonitoringView(newRunId);
                    }}
                    isDarkMode={theme === Theme.Dark}
                    isDisabled={!isRuntimeAvailable}
                    tooltipOverride={isRuntimeAvailable ? undefined : commonText.RUNTIME_NOT_AVAILABLE}
                  />
                )}
              </div>
            )}
            {isCodeView && <CodeViewEditor ref={codeEditorRef} workflowFile={session.code?.seed} readOnly={readOnly} />}
          </BJSWorkflowProvider>
        ) : null}
      </DesignerProvider>
    </div>
  );
};
