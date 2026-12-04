import { createFileSystemConnection } from '../../state/DesignerSlice';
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
import { useContext, useMemo, useState, useEffect, useCallback, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useDispatch, useSelector } from 'react-redux';
import { XLargeText } from '@microsoft/designer-ui';
import { commonMessages, useIntlMessages } from '../../intl';
import { useAppStyles } from './appStyles';
import { DesignerViewType } from './constants';
import CodeViewEditor from './CodeViewEditor';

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
    runSelectionVersion,
    hostVersion,
    workflowRuntimeBaseUrl,
  } = vscodeState;

  const [currentView, setCurrentView] = useState(_isMonitoringView ? DesignerViewType.Monitoring : DesignerViewType.Workflow);
  const isDesignerView = useMemo(() => currentView === DesignerViewType.Workflow, [currentView]);
  const isCodeView = useMemo(() => currentView === DesignerViewType.Code, [currentView]);
  const isMonitoringView = useMemo(() => currentView === DesignerViewType.Monitoring, [currentView]);
  const currentViewRef = useRef(currentView);
  currentViewRef.current = currentView;

  const [runId, setRunId] = useState(_runId);
  const runIdRef = useRef(runId);
  runIdRef.current = runId;

  const [workflow, setWorkflow] = useState<StandardApp | undefined>(panelMetaData?.standardApp);
  const [codeViewWorkflow, setCodeViewWorkflow] = useState<StandardApp | undefined>(panelMetaData?.standardApp);
  const persistedWorkflowRef = useRef<StandardApp | undefined>(panelMetaData?.standardApp);
  const editableWorkflowRef = useRef<StandardApp | undefined>(panelMetaData?.standardApp);
  const monitoringRestoreWorkflowRef = useRef<StandardApp | undefined>(panelMetaData?.standardApp);
  const codeViewSourceWorkflowRef = useRef<StandardApp | undefined>(panelMetaData?.standardApp);
  const codeViewHasExternalRefreshRef = useRef(false);
  const transitionRequestRef = useRef(0);
  const [customCode, setCustomCode] = useState<Record<string, string> | undefined>(panelMetaData?.customCodeData);
  const isCodefulWorkflow = panelMetaData?.localSettings?.WORKFLOW_CODEFUL_ENABLED === 'true';

  const [designerID, setDesignerID] = useState(guid());
  const [workflowDefinitionId, setWorkflowDefinitionId] = useState<string>(guid());

  const codeEditorRef = useRef<{ getValue: () => string | undefined; hasChanges: () => boolean; resetChanges: () => void }>(null);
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
    const persistedWorkflow = persistedWorkflowRef.current;
    editableWorkflowRef.current = persistedWorkflow;
    monitoringRestoreWorkflowRef.current = persistedWorkflow;
    codeViewSourceWorkflowRef.current = persistedWorkflow;
    codeViewHasExternalRefreshRef.current = false;
    setWorkflow(persistedWorkflow);
    setCodeViewWorkflow(persistedWorkflow);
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
      setRunId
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

  const { data: runInstance, isError: isErrorRunInstance } = useRun(runId);

  useEffect(() => {
    const refreshedWorkflow = panelMetaData?.standardApp;
    const matchesPersistedWorkflow = JSON.stringify(refreshedWorkflow) === JSON.stringify(persistedWorkflowRef.current);
    if (matchesPersistedWorkflow) {
      return;
    }

    persistedWorkflowRef.current = refreshedWorkflow;
    if (currentViewRef.current === DesignerViewType.Code) {
      codeViewHasExternalRefreshRef.current = true;
      return;
    }

    const designerState = DesignerStore.getState();
    const isDesignerDirty = designerState.workflow?.isDirty || designerState.workflowParameters?.isDirty || designerState.notes?.isDirty;
    if (currentViewRef.current === DesignerViewType.Workflow && isDesignerDirty) {
      return;
    }

    editableWorkflowRef.current = refreshedWorkflow;
    monitoringRestoreWorkflowRef.current = refreshedWorkflow;
    codeViewSourceWorkflowRef.current = refreshedWorkflow;
    setCodeViewWorkflow(refreshedWorkflow);
    if (currentViewRef.current !== DesignerViewType.Monitoring) {
      setWorkflow(refreshedWorkflow);
    }
  }, [panelMetaData?.standardApp]);

  useEffect(() => {
    setCustomCode(panelMetaData?.customCodeData);
  }, [panelMetaData?.customCodeData]);

  useEffect(() => {
    if (runInstance) {
      const standardAppInstance = {
        ...editableWorkflowRef.current,
        definition: (runInstance.properties.workflow as any).properties.definition,
      } as StandardApp;
      setWorkflow(standardAppInstance);
      setWorkflowDefinitionId(guid());
    }
    // We don't want this to run when workflow is updated
  }, [runInstance]); // eslint-disable-line react-hooks/exhaustive-deps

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
        ...editableWorkflowRef.current,
        definition,
      } as StandardApp;
      persistedWorkflowRef.current = newWorkflow;
      editableWorkflowRef.current = newWorkflow;
      monitoringRestoreWorkflowRef.current = newWorkflow;
      codeViewSourceWorkflowRef.current = newWorkflow;
      setWorkflow(newWorkflow);
      setCodeViewWorkflow(newWorkflow);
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
    [vscode]
  );

  const validateAndSaveCodeView = useCallback(
    async (clearDirtyState?: () => void) => {
      try {
        const hasChanges = codeEditorRef.current?.hasChanges() ?? false;
        const code = codeEditorRef.current?.getValue();
        if (code === undefined) {
          return editableWorkflowRef.current;
        }
        const codeToConvert = JSON.parse(code);
        const { definition, parameters, connectionReferences } = codeToConvert;
        const codeMatchesSeed = JSON.stringify(definition) === JSON.stringify(codeViewSourceWorkflowRef.current?.definition);
        if (!hasChanges && codeViewHasExternalRefreshRef.current && codeMatchesSeed) {
          const refreshedWorkflow = persistedWorkflowRef.current;
          editableWorkflowRef.current = refreshedWorkflow;
          codeViewHasExternalRefreshRef.current = false;
          setWorkflow(refreshedWorkflow);
          return refreshedWorkflow;
        }
        const newWorkflow = {
          ...(codeViewHasExternalRefreshRef.current ? persistedWorkflowRef.current : editableWorkflowRef.current),
          definition,
        } as StandardApp;
        editableWorkflowRef.current = newWorkflow;
        setWorkflow(newWorkflow);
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
        persistedWorkflowRef.current = newWorkflow;
        codeViewHasExternalRefreshRef.current = false;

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
    [vscode]
  );

  /////////////////////////////////////////////////////////////////////////////
  // View Switching

  const hideMonitoringView = useCallback(() => {
    const workflowToRestore = monitoringRestoreWorkflowRef.current ?? editableWorkflowRef.current ?? persistedWorkflowRef.current;
    editableWorkflowRef.current = workflowToRestore;
    codeViewSourceWorkflowRef.current = workflowToRestore;
    setWorkflow(workflowToRestore);
    setCodeViewWorkflow(workflowToRestore);
    runIdRef.current = '';
    setRunId('');
    setWorkflowDefinitionId(guid());
    return workflowToRestore;
  }, []);

  const getDesignerWorkflowSnapshot = useCallback(async () => {
    const serializedWorkflow = await serializeBJSWorkflow(DesignerStore.getState(), {
      skipValidation: true,
      ignoreNonCriticalErrors: true,
    });
    const workflowSnapshot = {
      ...editableWorkflowRef.current,
      definition: serializedWorkflow.definition,
    } as StandardApp;
    return workflowSnapshot;
  }, []);

  const enterMonitoringView = useCallback(
    async (nextRunId?: string) => {
      if (currentViewRef.current === DesignerViewType.Monitoring) {
        if (nextRunId) {
          runIdRef.current = nextRunId;
          setRunId(nextRunId);
        }
        return;
      }

      const requestId = ++transitionRequestRef.current;
      const sourceView = currentViewRef.current;
      let workflowToRestore: StandardApp | undefined;
      try {
        workflowToRestore = sourceView === DesignerViewType.Code ? await validateAndSaveCodeView() : await getDesignerWorkflowSnapshot();
      } catch (error) {
        console.error('Error preparing workflow for monitoring:', error);
        return;
      }
      if (!workflowToRestore || requestId !== transitionRequestRef.current || currentViewRef.current !== sourceView) {
        return;
      }

      editableWorkflowRef.current = workflowToRestore;
      monitoringRestoreWorkflowRef.current = workflowToRestore;
      codeViewSourceWorkflowRef.current = workflowToRestore;
      setWorkflow(workflowToRestore);
      setCodeViewWorkflow(workflowToRestore);
      if (nextRunId) {
        runIdRef.current = nextRunId;
        setRunId(nextRunId);
      }
      currentViewRef.current = DesignerViewType.Monitoring;
      setCurrentView(DesignerViewType.Monitoring);
    },
    [getDesignerWorkflowSnapshot, validateAndSaveCodeView]
  );

  useEffect(() => {
    if (_isMonitoringView && _runId && _runId !== runIdRef.current) {
      enterMonitoringView(_runId);
    }
  }, [_isMonitoringView, _runId, runSelectionVersion, enterMonitoringView]);

  const switchToDesignerView = useCallback(async () => {
    if (isDesignerView) {
      return;
    }
    if (isCodeView) {
      const requestId = ++transitionRequestRef.current;
      const savedWorkflow = await validateAndSaveCodeView();
      if (!savedWorkflow || requestId !== transitionRequestRef.current || currentViewRef.current !== DesignerViewType.Code) {
        return;
      }
      monitoringRestoreWorkflowRef.current = savedWorkflow;
      codeViewSourceWorkflowRef.current = savedWorkflow;
      setCodeViewWorkflow(savedWorkflow);
      currentViewRef.current = DesignerViewType.Workflow;
      setCurrentView(DesignerViewType.Workflow);
    }
    if (isMonitoringView) {
      hideMonitoringView();
      currentViewRef.current = DesignerViewType.Workflow;
      setCurrentView(DesignerViewType.Workflow);
    }
  }, [isDesignerView, isCodeView, isMonitoringView, validateAndSaveCodeView, hideMonitoringView]);

  const switchToCodeView = useCallback(async () => {
    if (isCodeView) {
      return;
    }

    if (isDesignerView) {
      codeViewHasExternalRefreshRef.current = false;
      codeViewSourceWorkflowRef.current = editableWorkflowRef.current;
      setCodeViewWorkflow(editableWorkflowRef.current);
      currentViewRef.current = DesignerViewType.Code;
      setCurrentView(DesignerViewType.Code);
    }
    if (isMonitoringView) {
      const workflowToRestore = hideMonitoringView();
      codeViewHasExternalRefreshRef.current = false;
      codeViewSourceWorkflowRef.current = workflowToRestore;
      setCodeViewWorkflow(workflowToRestore);
      currentViewRef.current = DesignerViewType.Code;
      setCurrentView(DesignerViewType.Code);
    }
  }, [hideMonitoringView, isCodeView, isDesignerView, isMonitoringView]);

  const switchToMonitoringView = useCallback(async () => {
    await enterMonitoringView();
  }, [enterMonitoringView]);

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
              runId={runId}
              saveWorkflow={saveWorkflowFromDesigner}
              saveWorkflowFromCode={validateAndSaveCodeView}
              discard={discardAllChanges}
              isDesignerView={isDesignerView}
              isCodeView={isCodeView}
              isMonitoringView={isMonitoringView}
              switchToDesignerView={switchToDesignerView}
              switchToCodeView={switchToCodeView}
              switchToMonitoringView={switchToMonitoringView}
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
            {isCodeView && (
              <CodeViewEditor ref={codeEditorRef} workflowKind={workflow?.kind} workflowFile={codeViewWorkflow} readOnly={readOnly} />
            )}
          </BJSWorkflowProvider>
        ) : null}
      </DesignerProvider>
    </div>
  );
};
