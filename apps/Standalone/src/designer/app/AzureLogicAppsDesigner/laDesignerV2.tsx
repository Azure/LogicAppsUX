import { environment } from '../../../environments/environment';
import type { AppDispatch, RootState } from '../../state/store';
import { changeRunId, setIsChatBotEnabled, setMonitoringView, setReadOnly, setRunHistoryEnabled } from '../../state/workflowLoadingSlice';
import { DesignerCommandBar } from './DesignerCommandBarV2';
import type { ConnectionAndAppSetting, ConnectionsData, NotesData, ParametersData, WorkflowJson } from './Models/Workflow';
import { Artifact, VfsArtifact } from './Models/Workflow';
import type { WorkflowApp } from './Models/WorkflowApp';
import { ArtifactService } from './Services/Artifact';
import { ChildWorkflowService } from './Services/ChildWorkflow';
import { FileSystemConnectionCreationClient } from './Services/FileSystemConnectionCreationClient';
import { HttpClient, getExtraHeaders, getRequestUrl, isSuccessResponse } from './Services/HttpClient';
import { StandaloneOAuthService } from './Services/OAuthService';
import {
  getConnectionStandard,
  getCustomCodeAppFiles,
  createOrUpdateConnection,
  listCallbackUrl,
  saveWorkflowStandard,
  fetchAgentUrl,
  useAllCustomCodeFilesWithMetadata,
  useAppSettings,
  useCurrentObjectId,
  useCurrentTenantId,
  useWorkflowAndArtifactsStandard,
  useWorkflowApp,
  validateWorkflowStandard,
  deployArtifacts,
  uploadFileToKnowledgeHub,
} from './Services/WorkflowAndArtifacts';
import { ArmParser } from './Utilities/ArmParser';
import { WorkflowUtility, addConnectionInJson, addOrUpdateAppSettings } from './Utilities/Workflow';
import { mergeConnectionsData, shouldUseProductionArtifacts } from './Utilities/draftArtifacts';
import { isSharedNodeUiRequested } from './Utilities/sharedNodeUi';
import { CoPilotChatbot } from '@microsoft/logic-apps-chatbot';
import {
  BaseApiManagementService,
  BaseAppServiceService,
  BaseChatbotService,
  BaseCopilotWorkflowEditorService,
  BaseExperimentationService,
  BaseUserPreferenceService,
  BaseFunctionService,
  BaseGatewayService,
  BaseRoleService,
  BaseTenantService,
  StandardConnectionService,
  StandardConnectorService,
  StandardCustomCodeService,
  StandardOperationManifestService,
  StandardRunService,
  StandardSearchService,
  clone,
  equals,
  guid,
  isArmResourceId,
  optional,
  BaseCognitiveServiceService,
  BaseResourceService,
  AGENT_MSI_REQUIRED_ROLE_DEFINITION_IDS,
  RoleService,
  normalizeAgentConnectionResourceIdForRoleAssignment,
  resolveConnectionsReferences,
} from '@microsoft/logic-apps-shared';
import type { ContentType, IHostService, IWorkflowService, StandardManagementHttpClient } from '@microsoft/logic-apps-shared';
import type { AllCustomCodeFiles, CustomCodeFileNameMapping, Workflow } from '@microsoft/logic-apps-designer-v2';
import {
  DesignerProvider,
  BJSWorkflowProvider,
  Designer,
  getCustomCodeFilesWithData,
  getReactQueryClient,
  isConnectionReferenceRemovedInCompare,
  serializeBJSWorkflow,
  getActiveGraphLoadGeneration,
  isActiveGraphMetadataReady,
  store as DesignerStore,
  Constants,
  getSKUDefaultHostOptions,
  CombineInitializeVariableDialog,
  TriggerDescriptionDialog,
  getRoleDefinitionsToAssign,
  roleQueryKeys,
  useRun,
  setIsWorkflowDirty,
  setFocusNode,
  changePanelNode,
  setCopilotModifiedNodeIds,
  clearCopilotModifiedNodeIds,
} from '@microsoft/logic-apps-designer-v2';
import axios from 'axios';
import isEqual from 'lodash.isequal';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { QueryClient } from '@tanstack/react-query';
import { useDispatch, useSelector } from 'react-redux';
import CodeViewEditor from './CodeViewV2';
import { CustomConnectionParameterEditorServiceV2 } from './Services/customConnectionParameterEditorServiceV2';
import { CustomEditorService } from './Services/customEditorService';
import { FloatingRunButton } from '../../../../../../libs/designer-v2/src/lib/ui/FloatingRunButton';
import { useAzureStandardManagement, type AzureStandardManagementHostConfiguration } from './Services/StandardManagement';
import { useStandaloneManagementClient } from '../DesignerShell/standaloneManagementContext';
import { buildCodeViewPublishWorkflow, hasDraftStateChanged, serializeFreshDraftWorkflow } from './Utilities/compareTransition';

export { buildCodeViewPublishWorkflow, hasDraftStateChanged, serializeFreshDraftWorkflow };

const apiVersion = '2020-06-01';
const httpClient = new HttpClient();

const DesignerEditor = ({ managementHost }: { managementHost?: AzureStandardManagementHostConfiguration } = {}) => {
  const { id: workflowId } = useSelector((state: RootState) => ({
    id: state.workflowLoader.resourcePath!,
  }));

  const dispatch = useDispatch<AppDispatch>();
  const {
    isReadOnly,
    isDarkMode,
    isMonitoringView,
    runId,
    appId,
    showChatBot,
    language,
    hostOptions,
    hostingPlan,
    showPerformanceDebug,
    suppressDefaultNodeSelect,
    areCustomEditorsEnabled,
    isFirstDesignerV2Load,
  } = useSelector((state: RootState) => state.workflowLoader);
  const isHybridLogicApp = hostingPlan === 'hybrid';
  const workflowName = workflowId.split('/').splice(-1)[0];
  const siteResourceId = new ArmParser(workflowId).topmostResourceId;
  const {
    data: customCodeFiles,
    isLoading: customCodeLoading,
    isError: customCodeIsError,
    error: customCodeError,
    refetch: customCodeRefetch,
  } = useAllCustomCodeFilesWithMetadata(appId, workflowName, isHybridLogicApp);
  const customCodeData = customCodeFiles?.files;
  const isProductionNewerThanDraft = useMemo(
    () =>
      !!customCodeData?.[Artifact.DraftFile] &&
      shouldUseProductionArtifacts(
        customCodeFiles?.metadata[Artifact.WorkflowFile]?.mtime,
        customCodeFiles?.metadata[Artifact.DraftFile]?.mtime
      ),
    [customCodeData, customCodeFiles]
  );
  const {
    data: artifactData,
    isLoading: artifactsLoading,
    isError,
    error,
    refetch: artifactsRefetch,
  } = useWorkflowAndArtifactsStandard(workflowId);
  const { data: settingsData, isLoading: settingsLoading, isError: settingsIsError, error: settingsError } = useAppSettings(siteResourceId);
  const { data: workflowAppData, isLoading: appLoading } = useWorkflowApp(siteResourceId, hostingPlan);
  const { data: tenantId } = useCurrentTenantId();
  const { data: objectId } = useCurrentObjectId();
  const sharedManagement = useStandaloneManagementClient();
  const ownedManagement = useAzureStandardManagement(
    {
      resourceId: siteResourceId,
      runtimeHostName: workflowAppData?.properties?.defaultHostName,
      isHybrid: isHybridLogicApp,
    },
    sharedManagement.client ? undefined : managementHost
  );
  const standardManagement = sharedManagement.client ?? ownedManagement;

  // State props
  const [designerID, setDesignerID] = useState(guid());
  const [workflow, setWorkflow] = useState<WorkflowJson>(); // Current workflow on the designer
  const [isDesignerView, setIsDesignerView] = useState(true);
  const [isCodeView, setIsCodeView] = useState(false);
  const [isCompareView, setIsCompareView] = useState(false);
  const [isDraftMode, setIsDraftMode] = useState(true);
  const useSavedDraft = isDraftMode && !!customCodeData?.[Artifact.DraftFile] && !isProductionNewerThanDraft;

  const codeEditorRef = useRef<{ getValue: () => string | undefined; hasChanges: () => boolean }>(null);
  const prodConnectionsData = useMemo(
    () => artifactData?.properties.files[Artifact.ConnectionsFile] ?? {},
    [artifactData?.properties.files]
  );
  const draftConnectionsData = useMemo(
    () => artifactData?.properties.files[Artifact.DraftConnectionsFile],
    [artifactData?.properties.files]
  );
  const originalConnectionsData = useMemo(() => {
    if (useSavedDraft && draftConnectionsData) {
      return draftConnectionsData;
    }
    return prodConnectionsData;
  }, [useSavedDraft, draftConnectionsData, prodConnectionsData]);
  const originalCustomCodeData = useMemo(() => Object.keys(customCodeData ?? {}), [customCodeData]);
  const prodWorkflow = useMemo(() => artifactData?.properties.files[Artifact.WorkflowFile], [artifactData?.properties.files]);
  const draftWorkflow = useMemo(() => customCodeData?.[Artifact.DraftFile], [customCodeData]);
  const prodParameters = useMemo(() => artifactData?.properties.files[Artifact.ParametersFile] ?? {}, [artifactData?.properties.files]);
  const draftParameters = useMemo<ParametersData | undefined>(
    () => artifactData?.properties.files[Artifact.DraftParametersFile],
    [artifactData?.properties.files]
  );
  const parameters = useMemo(() => {
    if (useSavedDraft && draftParameters) {
      return draftParameters;
    }
    return prodParameters;
  }, [useSavedDraft, draftParameters, prodParameters]);
  const prodNotes = useMemo(() => customCodeData?.[VfsArtifact.NotesFile] ?? {}, [customCodeData]);
  const draftNotes = useMemo(() => customCodeData?.[VfsArtifact.DraftNotesFile], [customCodeData]);
  const initialNotes = useMemo(() => {
    if (useSavedDraft && draftNotes) {
      return draftNotes;
    }
    return prodNotes;
  }, [useSavedDraft, draftNotes, prodNotes]);
  const [currentNotes, setCurrentNotes] = useState<NotesData>(initialNotes);
  const [currentParameters, setCurrentParameters] = useState<ParametersData>(parameters ?? {});
  const [connectionReferencesOverride, setConnectionReferencesOverride] = useState<
    | {
        baseline: NonNullable<Workflow['connectionReferences']>;
        draft: NonNullable<Workflow['connectionReferences']>;
      }
    | undefined
  >();
  const [codeViewInitialWorkflow, setCodeViewInitialWorkflow] = useState<
    { definition: any; kind?: string; connectionReferences?: any; parameters?: any } | undefined
  >();
  const isCompareViewRef = useRef(isCompareView);
  isCompareViewRef.current = isCompareView;
  const [viewModeEpoch, setViewModeEpoch] = useState(0);
  const viewModeEpochRef = useRef(0);
  const bumpViewModeEpoch = useCallback(() => {
    viewModeEpochRef.current += 1;
    setViewModeEpoch(viewModeEpochRef.current);
  }, []);

  useEffect(() => {
    if (isCompareViewRef.current || customCodeLoading || artifactsLoading) {
      return;
    }
    setCurrentNotes(initialNotes);
  }, [initialNotes, customCodeLoading, artifactsLoading]);
  useEffect(() => {
    if (isCompareViewRef.current || customCodeLoading || artifactsLoading) {
      return;
    }
    setCurrentParameters(parameters ?? {});
  }, [parameters, customCodeLoading, artifactsLoading]);
  useEffect(() => {
    setConnectionReferencesOverride(undefined);
  }, [workflowId]);
  const queryClient = getReactQueryClient();
  const [connectionsData, setConnectionsData] = useState<ConnectionsData>({});
  const previousServerConnectionsRef = useRef<ConnectionsData>();
  useEffect(() => {
    if (customCodeLoading || artifactsLoading || settingsLoading) {
      return;
    }
    const fromServer = resolveConnectionsReferences(
      JSON.stringify(clone(originalConnectionsData ?? {})),
      currentParameters,
      settingsData?.properties ?? {}
    );
    const previousServer = previousServerConnectionsRef.current;
    previousServerConnectionsRef.current = clone(fromServer);
    setConnectionsData((prev) => {
      return mergeConnectionsData(fromServer, prev, previousServer);
    });
  }, [originalConnectionsData, currentParameters, settingsData?.properties, customCodeLoading, artifactsLoading, settingsLoading]);
  const connectionReferences = WorkflowUtility.convertConnectionsDataToReferences(connectionsData);
  const effectiveConnectionReferences = (() => {
    if (!connectionReferencesOverride) {
      return connectionReferences;
    }
    const merged: NonNullable<Workflow['connectionReferences']> = { ...connectionReferences };
    const { baseline, draft } = connectionReferencesOverride;
    for (const key of Object.keys(draft)) {
      const inBaseline = Object.prototype.hasOwnProperty.call(baseline, key);
      if (!inBaseline || !isEqual(draft[key], baseline[key])) {
        merged[key] = draft[key];
      }
    }
    return merged;
  })();
  const { data: runInstanceData } = useRun(runId);

  const addConnectionDataInternal = async (connectionAndSetting: ConnectionAndAppSetting): Promise<void> => {
    addConnectionInJson(connectionAndSetting, connectionsData ?? {});
    addOrUpdateAppSettings(connectionAndSetting.settings, settingsData?.properties ?? {});
  };

  const getReconciledDraftConnections = useCallback(
    () =>
      mergeConnectionsData(
        draftConnectionsData ?? {},
        mergeConnectionsData(originalConnectionsData, connectionsData, previousServerConnectionsRef.current),
        undefined
      ),
    [draftConnectionsData, originalConnectionsData, connectionsData]
  );
  const persistKnowledgeHubConnection = useCallback(
    async (): Promise<void> =>
      createOrUpdateConnection(siteResourceId, getReconciledDraftConnections(), settingsData?.properties, /* isDraft */ true),
    [siteResourceId, getReconciledDraftConnections, settingsData?.properties]
  );

  const switchWorkflowMode = useCallback(
    (draftMode: boolean) => {
      bumpViewModeEpoch();
      setCodeViewInitialWorkflow(undefined);
      setConnectionReferencesOverride(undefined);
      setIsDraftMode(draftMode);
      if (!draftMode) {
        isCompareViewRef.current = false;
        setIsCompareView(false);
        setIsDesignerView(true);
      }
    },
    [bumpViewModeEpoch]
  );

  const getConnectionConfiguration = async (connectionId: string, _manifest?: any, useMcpConnections?: boolean): Promise<any> => {
    if (!connectionId) {
      return Promise.resolve();
    }

    const connectionName = connectionId.split('/').splice(-1)[0];
    let connectionInfo: any;
    let isAgentMcpConnection = false;

    if (useMcpConnections) {
      connectionInfo = connectionsData?.agentMcpConnections?.[connectionName];

      if (connectionInfo) {
        isAgentMcpConnection = true;
      }

      connectionInfo = connectionInfo ?? connectionsData?.managedApiConnections?.[connectionName];
    } else {
      connectionInfo =
        connectionsData?.serviceProviderConnections?.[connectionName] ?? connectionsData?.apiManagementConnections?.[connectionName];
    }

    if (connectionInfo) {
      // TODO(psamband): Add new settings in this blade so that we do not resolve all the appsettings in the connectionInfo.
      const resolvedConnectionInfo = resolveConnectionsReferences(JSON.stringify(connectionInfo), {}, settingsData?.properties);
      delete resolvedConnectionInfo.displayName;

      if (useMcpConnections) {
        return {
          isAgentMcpConnection,
          connection: resolvedConnectionInfo,
        };
      }

      return {
        connection: resolvedConnectionInfo,
      };
    }

    return undefined;
  };

  const saveDraftWorkflow = useCallback(
    async (connections: ConnectionsData | undefined, parameters: ParametersData | undefined) => {
      const response = await deployArtifacts(
        siteResourceId,
        workflowName,
        prodWorkflow,
        connections,
        parameters,
        undefined,
        true,
        prodNotes
      );
      if (response.status < 200 || response.status >= 300) {
        throw new Error(`Error saving draft workflow: ${response.status} - ${response.statusText}`);
      }
      await Promise.all([customCodeRefetch({ throwOnError: true }), artifactsRefetch({ throwOnError: true })]);
    },
    [siteResourceId, workflowName, prodWorkflow, prodNotes, customCodeRefetch, artifactsRefetch]
  );

  const resetDraftWorkflow = useCallback(async () => {
    const resetConnections = mergeConnectionsData(draftConnectionsData ?? {}, prodConnectionsData, undefined);
    const resetParameters = {
      ...draftParameters,
      ...prodParameters,
    };
    await saveDraftWorkflow(resetConnections, resetParameters);
    const resolvedConnections = resolveConnectionsReferences(
      JSON.stringify(resetConnections),
      resetParameters,
      settingsData?.properties ?? {}
    );
    previousServerConnectionsRef.current = clone(resolvedConnections);
    setConnectionsData(resolvedConnections);
  }, [saveDraftWorkflow, draftConnectionsData, prodConnectionsData, draftParameters, prodParameters, settingsData?.properties]);
  const draftInitializationRef = useRef<{ workflowId: string; promise: Promise<void> }>();
  const initializeMissingDraftWorkflow = useCallback(() => {
    if (draftInitializationRef.current?.workflowId === workflowId) {
      return draftInitializationRef.current.promise;
    }
    const initialization = saveDraftWorkflow(
      draftConnectionsData === undefined ? prodConnectionsData : undefined,
      draftParameters === undefined ? prodParameters : undefined
    ).finally(() => {
      if (draftInitializationRef.current?.promise === initialization) {
        draftInitializationRef.current = undefined;
      }
    });
    draftInitializationRef.current = { workflowId, promise: initialization };
    return initialization;
  }, [workflowId, saveDraftWorkflow, draftConnectionsData, prodConnectionsData, draftParameters, prodParameters]);

  const discardAllChanges = useCallback(async () => {
    bumpViewModeEpoch();
    setCodeViewInitialWorkflow(undefined);
    setConnectionReferencesOverride(undefined);
    if (isDraftMode) {
      await resetDraftWorkflow();
    }
    setDesignerID(guid());
  }, [bumpViewModeEpoch, isDraftMode, resetDraftWorkflow]);

  const onRunSelected = useCallback(
    (runId: string) => {
      dispatch(changeRunId(runId));
    },
    [dispatch]
  );

  // RUN HISTORY

  type DraftCustomCode = ReturnType<typeof DesignerStore.getState>['customCode'];
  const compareDraftSnapshotRef = useRef<{
    workflow: WorkflowJson;
    customCode: DraftCustomCode;
    parameters?: ParametersData;
    notes?: NotesData;
    connectionReferencesOverride?: {
      baseline: NonNullable<Workflow['connectionReferences']>;
      draft: NonNullable<Workflow['connectionReferences']>;
    };
  } | null>(null);
  const skipNextServerWorkflowSyncRef = useRef(false);
  const restoredCustomCodeRef = useRef<{ definition: Workflow['definition']; customCode: DraftCustomCode } | undefined>(undefined);
  const takeRestoredCustomCode = useCallback((definition: Workflow['definition']) => {
    const snapshot = restoredCustomCodeRef.current;
    restoredCustomCodeRef.current = undefined;
    return snapshot && snapshot.definition === definition ? snapshot.customCode : undefined;
  }, []);

  const toggleMonitoringView = useCallback(() => {
    dispatch(setMonitoringView(!isMonitoringView));
    dispatch(setReadOnly(!isMonitoringView));
    dispatch(setRunHistoryEnabled(!isMonitoringView));
    if (runId) {
      dispatch(changeRunId(undefined));
    }
  }, [dispatch, isMonitoringView, runId]);

  const showMonitoringView = useCallback(() => {
    if (!isMonitoringView) {
      bumpViewModeEpoch();
      setCodeViewInitialWorkflow(undefined);
      setIsDesignerView(false);
      setIsCodeView(false);
      toggleMonitoringView();
    }
  }, [bumpViewModeEpoch, isMonitoringView, toggleMonitoringView]);

  const hideMonitoringView = useCallback(async () => {
    if (isMonitoringView) {
      // Restore the workflow *before* leaving monitoring view. toggleMonitoringView() clears
      // read-only, so if it ran first there would be a transient window — widened by the await
      // below on slow networks — where the designer is editable while the canvas still shows the
      // selected run's definition. Editing in that window reintroduces the data-loss scenario.
      // Setting the workflow first guarantees the first render outside monitoring view already
      // has the correct draft/published definition.
      const savedCompareDraft = compareDraftSnapshotRef.current;
      if (savedCompareDraft) {
        compareDraftSnapshotRef.current = null;
        restoredCustomCodeRef.current = { definition: savedCompareDraft.workflow.definition, customCode: savedCompareDraft.customCode };
        skipNextServerWorkflowSyncRef.current = true;
        flushSync(() => {
          setWorkflow(savedCompareDraft.workflow);
          if (savedCompareDraft.parameters) {
            setCurrentParameters(savedCompareDraft.parameters);
          }
          if (savedCompareDraft.notes) {
            setCurrentNotes(savedCompareDraft.notes);
          }
          setConnectionReferencesOverride(savedCompareDraft.connectionReferencesOverride);
        });
        toggleMonitoringView();
        return true;
      }
      try {
        const [freshCustomCodeFiles, freshArtifacts] = await Promise.all([
          customCodeRefetch({ throwOnError: true }),
          artifactsRefetch({ throwOnError: true }),
        ]);
        const files = freshCustomCodeFiles.data;
        const wf = freshArtifacts.data?.properties.files[Artifact.WorkflowFile];
        if (!wf) {
          throw new Error('Unable to reload the production workflow after monitoring.');
        }
        const draft = isDraftMode && files?.files[Artifact.DraftFile];
        if (
          draft &&
          !shouldUseProductionArtifacts(files?.metadata[Artifact.WorkflowFile]?.mtime, files?.metadata[Artifact.DraftFile]?.mtime)
        ) {
          flushSync(() => setWorkflow(draft as any));
        } else {
          flushSync(() => setWorkflow(wf));
        }
        toggleMonitoringView();
      } catch (error) {
        alert(`Unable to restore the workflow after monitoring: ${error}`);
        return false;
      }
    }
    return true;
  }, [isMonitoringView, toggleMonitoringView, isDraftMode, customCodeRefetch, artifactsRefetch]);

  const onRun = useCallback(
    (runId: string | undefined) => {
      showMonitoringView();
      dispatch(changeRunId(runId));
    },
    [dispatch, showMonitoringView]
  );

  // Services
  const canonicalLocation = WorkflowUtility.convertToCanonicalFormat(workflowAppData?.location ?? '');
  const supportsStateful = !equals(workflow?.kind, 'stateless');
  const services = useMemo(
    () =>
      getDesignerServices(
        workflowId,
        supportsStateful,
        isHybridLogicApp,
        connectionsData ?? {},
        workflowAppData as WorkflowApp,
        addConnectionDataInternal,
        persistKnowledgeHubConnection,
        getConnectionConfiguration,
        tenantId,
        objectId,
        canonicalLocation,
        language,
        queryClient,
        settingsData?.properties ?? {},
        dispatch,
        onRunSelected,
        areCustomEditorsEnabled,
        standardManagement
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      workflow,
      workflowId,
      connectionsData,
      settingsData,
      workflowAppData,
      tenantId,
      designerID,
      runId,
      language,
      areCustomEditorsEnabled,
      standardManagement,
      persistKnowledgeHubConnection,
    ]
  );

  const originalSettings: Record<string, string> = useMemo(() => {
    return { ...(settingsData?.properties ?? {}) };
  }, [settingsData?.properties]);

  const originalParametersData: ParametersData = useMemo(() => clone(parameters ?? {}), [parameters]);
  const originalNotesData: NotesData = useMemo(() => clone(initialNotes ?? {}), [initialNotes]);

  const saveWorkflowFromDesigner = useCallback(
    async (
      workflowFromDesigner: Workflow,
      customCode: CustomCodeFileNameMapping | undefined,
      clearDirtyState: () => void,
      isDraftSave?: boolean,
      beforePublish?: () => Promise<boolean>
    ): Promise<any> => {
      const { definition, connectionReferences, parameters, notes, kind } = workflowFromDesigner;
      const workflowToSave = {
        ...workflow,
        definition,
        kind,
      };

      const newManagedApiConnections = {
        ...(connectionsData?.managedApiConnections ?? {}),
      };
      const newServiceProviderConnections: Record<string, any> = {};
      const newAgentConnections: Record<string, any> = {};

      const referenceKeys = Object.keys(connectionReferences ?? {});
      if (referenceKeys.length) {
        await Promise.all(
          referenceKeys.map(async (referenceKey) => {
            const reference = connectionReferences[referenceKey];
            if (isArmResourceId(reference?.connection?.id) && !newManagedApiConnections[referenceKey]) {
              // Managed API Connection
              const {
                api: { id: apiId },
                connection: { id: connectionId },
                connectionProperties,
              } = reference;
              const connection = await getConnectionStandard(connectionId);
              const userIdentity = connectionProperties?.authentication?.identity;
              const newConnectionObj = {
                api: { id: apiId },
                connection: { id: connectionId },
                authentication: {
                  type: 'ManagedServiceIdentity',
                  ...optional('identity', userIdentity),
                },
                connectionRuntimeUrl: connection?.properties?.connectionRuntimeUrl ?? '',
                connectionProperties,
              };
              newManagedApiConnections[referenceKey] = newConnectionObj;
            } else if (reference?.connection?.id.startsWith('/connectionProviders/agent/')) {
              // Service Provider Connection
              const connectionKey = reference.connection.id.split('/').splice(-1)[0];
              // We can't apply this directly in case there is a temporary key overlap
              // We need to move the data out to a new object, delete the old data, then apply the new data at the end
              newAgentConnections[referenceKey] = connectionsData?.agentConnections?.[connectionKey];
              delete connectionsData?.agentConnections?.[connectionKey];
            } else if (reference?.connection?.id.startsWith('/serviceProviders/')) {
              // Service Provider Connection
              const connectionKey = reference.connection.id.split('/').splice(-1)[0];
              // We can't apply this directly in case there is a temporary key overlap
              // We need to move the data out to a new object, delete the old data, then apply the new data at the end
              newServiceProviderConnections[referenceKey] = connectionsData?.serviceProviderConnections?.[connectionKey];
              delete connectionsData?.serviceProviderConnections?.[connectionKey];
            }
          })
        );
        (connectionsData as ConnectionsData).managedApiConnections = newManagedApiConnections;
        (connectionsData as ConnectionsData).serviceProviderConnections = {
          ...connectionsData?.serviceProviderConnections,
          ...newServiceProviderConnections,
        };
        (connectionsData as ConnectionsData).agentConnections = {
          ...connectionsData?.agentConnections,
          ...newAgentConnections,
        };

        // Assign MSI roles if needed.
        /**
         *  This is keyed off the connection, not the workflow kind: agent actions are allowed in
         *  stateful workflows too (see `useIsAgenticWorkflow`), and the runtime needs the data-plane
         *  role for any agent action regardless of the kind of workflow hosting it.
         *  We should work to make this generic for all connection types in the future.
         *  The issue with making it generic is that we don't have a good way of getting the required definition ids for any given connection reference
         *  The required roles are listed on connection parameters which we don't have access to here,
         *    and would take several requests to check for each connection, when most will not need it, leading to unnecessary slowdown during save
         *  One option is to populate that info somewhere in the connection reference for use here,
         *    but that is unavailable at authoring time when we are populating the values that require the roles
         */
        for (const [_refKey, agentConnection] of Object.entries(newAgentConnections)) {
          if (agentConnection?.authentication?.type === 'ManagedServiceIdentity') {
            const roleAssignmentResourceId = normalizeAgentConnectionResourceIdForRoleAssignment(agentConnection?.resourceId);
            const rolesToAssign = await getRoleDefinitionsToAssign(roleAssignmentResourceId, AGENT_MSI_REQUIRED_ROLE_DEFINITION_IDS);
            const assignmentPromises = [];
            for (const roleDefinition of rolesToAssign) {
              assignmentPromises.push(RoleService().addAppRoleAssignmentForResource(roleAssignmentResourceId, roleDefinition.id));
            }
            await Promise.all(assignmentPromises);

            // Invalidate the cache for the role assignments
            const cacheKey = [roleQueryKeys.appIdentityRoleAssignments, roleAssignmentResourceId];
            const queryClient = getReactQueryClient();
            queryClient.invalidateQueries(cacheKey);
          }
        }
      }

      const isPublishing = !isDraftSave;
      const baselineConnectionsData = isPublishing ? prodConnectionsData : originalConnectionsData;
      const baselineParametersData = isPublishing ? prodParameters : originalParametersData;
      const baselineNotesData = isPublishing ? prodNotes : originalNotesData;
      const effectiveParameters = parameters ?? currentParameters;
      const resolvedBaselineConnections = resolveConnectionsReferences(
        JSON.stringify(clone(baselineConnectionsData ?? {})),
        baselineParametersData,
        settingsData?.properties ?? {}
      );
      const resolvedBaselineWithCurrentParameters = resolveConnectionsReferences(
        JSON.stringify(clone(baselineConnectionsData ?? {})),
        effectiveParameters,
        settingsData?.properties ?? {}
      );
      const rawDraftConnectionsForPublish = isPublishing && useSavedDraft ? draftConnectionsData : undefined;
      const resolvedDraftWithLoadedParameters = rawDraftConnectionsForPublish
        ? resolveConnectionsReferences(
            JSON.stringify(clone(rawDraftConnectionsForPublish)),
            originalParametersData,
            settingsData?.properties ?? {}
          )
        : undefined;
      const resolvedDraftConnectionsForPublish = rawDraftConnectionsForPublish
        ? resolveConnectionsReferences(
            JSON.stringify(clone(rawDraftConnectionsForPublish)),
            effectiveParameters,
            settingsData?.properties ?? {}
          )
        : undefined;

      const replaceStaleDraftArtifacts = Boolean(isDraftSave && isProductionNewerThanDraft);
      const connectionsToUpdate = replaceStaleDraftArtifacts
        ? getReconciledDraftConnections()
        : getConnectionsToUpdate(
            baselineConnectionsData,
            connectionsData ?? {},
            resolvedBaselineConnections,
            rawDraftConnectionsForPublish,
            resolvedDraftConnectionsForPublish,
            resolvedBaselineWithCurrentParameters,
            resolvedDraftWithLoadedParameters
          );
      const customCodeToUpdate = await getCustomCodeToUpdate(originalCustomCodeData, customCode ?? {}, appId);
      const parametersForSave =
        isPublishing && parameters !== undefined
          ? preserveConnectionParameters(connectionsToUpdate ?? baselineConnectionsData, prodParameters, parameters as ParametersData)
          : (parameters as ParametersData | undefined);
      const parametersToUpdate = replaceStaleDraftArtifacts
        ? {
            ...Object.fromEntries(
              Object.entries(draftParameters ?? {}).filter(([name]) => !Object.prototype.hasOwnProperty.call(prodParameters, name))
            ),
            ...((parameters ?? currentParameters) as ParametersData),
          }
        : isEqual(baselineParametersData, parametersForSave)
          ? undefined
          : parametersForSave;
      const settingsToUpdate = isEqual(settingsData?.properties, originalSettings) ? undefined : settingsData?.properties;
      const notesToUpdate = replaceStaleDraftArtifacts
        ? (notes ?? currentNotes)
        : isEqual(baselineNotesData, notes)
          ? undefined
          : (notes as NotesData);

      const saved = await saveWorkflowStandard(
        siteResourceId,
        [{ name: workflowName, workflow: workflowToSave }],
        connectionsToUpdate,
        parametersToUpdate,
        settingsToUpdate,
        /*hostConfig*/ undefined,
        customCodeToUpdate,
        notesToUpdate,
        /*mcpServer*/ undefined,
        clearDirtyState,
        { standardManagement, throwError: true, beforePublish },
        isDraftSave
      );
      if (!beforePublish || saved) {
        setConnectionReferencesOverride(undefined);
      }

      return workflowToSave;
    },
    [
      appId,
      isProductionNewerThanDraft,
      useSavedDraft,
      getReconciledDraftConnections,
      draftConnectionsData,
      draftParameters,
      connectionsData,
      currentNotes,
      currentParameters,
      originalConnectionsData,
      originalCustomCodeData,
      originalNotesData,
      originalParametersData,
      prodConnectionsData,
      prodNotes,
      prodParameters,
      originalSettings,
      settingsData?.properties,
      siteResourceId,
      workflow,
      workflowName,
      standardManagement,
    ]
  );

  const saveWorkflowFromCode = async (clearDirtyState: () => void, beforePublish: () => Promise<boolean>) => {
    try {
      const code = codeEditorRef.current?.getValue();
      const codeToConvert = JSON.parse(code ?? '');
      const startEpoch = viewModeEpochRef.current;
      const designerState = DesignerStore.getState();
      const loadGeneration = getActiveGraphLoadGeneration();
      const isSnapshotCurrent = () => {
        const latestState = DesignerStore.getState();
        return (
          viewModeEpochRef.current === startEpoch &&
          codeEditorRef.current?.getValue() === code &&
          getActiveGraphLoadGeneration() === loadGeneration &&
          isActiveGraphMetadataReady(latestState) &&
          !hasDraftStateChanged(designerState, latestState)
        );
      };
      const assertSnapshotIsCurrent = () => {
        if (!isSnapshotCurrent()) {
          throw new Error('The Draft was not ready or changed while preparing to publish. Try again.');
        }
      };
      const liveDraft = await serializeLiveDraft();
      if (!liveDraft) {
        throw new Error('The Draft was not ready or changed while preparing to publish. Try again.');
      }
      assertSnapshotIsCurrent();

      const customCodeFilesWithData = getCustomCodeFilesWithData(designerState.customCode);
      const workflowBundle = buildCodeViewPublishWorkflow(codeToConvert, {
        fallbackKind: liveDraft.kind ?? workflow?.kind,
        connectionReferences: {
          ...designerState.connections?.connectionReferences,
          ...liveDraft.connectionReferences,
        },
        parameters: liveDraft.parameters,
        notes: liveDraft.notes,
      });
      await saveWorkflowFromDesigner(workflowBundle, customCodeFilesWithData, clearDirtyState, false, async () => {
        assertSnapshotIsCurrent();
        if (!(await beforePublish())) {
          return false;
        }
        assertSnapshotIsCurrent();
        return true;
      });
    } catch (error: any) {
      if (error.status !== 404) {
        alert(`Error converting code to workflow ${error}`);
      }
    }
  };

  const getCleanHostDraftSnapshot = (): Workflow => ({
    definition: workflow?.definition as any,
    kind: workflow?.kind,
    connectionReferences: effectiveConnectionReferences,
    parameters: currentParameters as any,
    notes: currentNotes,
  });

  const getUpdatedWorkflow = async (): Promise<Workflow> => {
    if (isCompareViewRef.current) {
      return getCleanHostDraftSnapshot();
    }
    const startEpoch = viewModeEpochRef.current;
    const designerState = DesignerStore.getState();
    const serializedWorkflow = await serializeBJSWorkflow(designerState, {
      skipValidation: true,
      ignoreNonCriticalErrors: true,
    });
    if (isCompareViewRef.current || viewModeEpochRef.current !== startEpoch) {
      return getCleanHostDraftSnapshot();
    }
    return serializedWorkflow;
  };

  const handleWorkflowProposed = useCallback(
    (newWorkflow: Workflow, changes?: { nodeIds: string[] }[]) => {
      if (isCompareViewRef.current || viewModeEpoch !== viewModeEpochRef.current) {
        return;
      }
      setCurrentNotes(newWorkflow.notes ?? {});
      if (newWorkflow.parameters) {
        setCurrentParameters(newWorkflow.parameters as unknown as ParametersData);
      }
      setWorkflow((prevWorkflow) => ({
        definition: newWorkflow.definition,
        kind: newWorkflow.kind ?? 'stateful',
        metadata: (newWorkflow as any)?.metadata ?? prevWorkflow?.metadata,
      }));
      DesignerStore.dispatch(setIsWorkflowDirty(true));
      if (changes) {
        const nodeIds = changes.flatMap((change) => change.nodeIds);
        DesignerStore.dispatch(setCopilotModifiedNodeIds(nodeIds));
        setTimeout(() => DesignerStore.dispatch(clearCopilotModifiedNodeIds()), 3000);
      } else {
        DesignerStore.dispatch(clearCopilotModifiedNodeIds());
      }
    },
    [viewModeEpoch]
  );

  // This is a callback used in Azure Portal, but not supported in standalone
  const openPanel = (s: string) => {
    alert(s);
  };

  const getAuthToken = async () => {
    return environment?.armToken ? `Bearer ${environment.armToken}` : '';
  };

  const isDraftSerializingRef = useRef(false);

  const serializeLiveDraft = () =>
    serializeFreshDraftWorkflow({
      getState: () => DesignerStore.getState(),
      isReady: isActiveGraphMetadataReady,
      getLoadGeneration: getActiveGraphLoadGeneration,
      serialize: (state) =>
        serializeBJSWorkflow(state, {
          skipValidation: true,
          ignoreNonCriticalErrors: true,
        }),
      inFlightRef: isDraftSerializingRef,
    });

  const syncDraftFromCompare = async (preserveSnapshotForMonitoring = false): Promise<Workflow | null> => {
    const startEpoch = viewModeEpochRef.current;
    try {
      const updatedDraft = await serializeLiveDraft();
      if (!updatedDraft || viewModeEpochRef.current !== startEpoch) {
        return null;
      }
      const nextWorkflow: WorkflowJson = {
        ...workflow,
        definition: updatedDraft.definition,
        kind: updatedDraft.kind ?? workflow?.kind ?? 'Stateful',
      };
      const nextParameters = updatedDraft.parameters as unknown as ParametersData | undefined;
      const nextNotes = updatedDraft.notes as unknown as NotesData | undefined;
      const designerState = DesignerStore.getState();
      const reduxConnectionReferences = designerState.connections?.connectionReferences;
      const liveReduxConnectionReferences = reduxConnectionReferences
        ? Object.fromEntries(
            Object.entries(reduxConnectionReferences).filter(
              ([referenceKey]) => !isConnectionReferenceRemovedInCompare(designerState.compare, referenceKey)
            )
          )
        : undefined;
      const nextConnectionReferencesOverride =
        updatedDraft.connectionReferences || (liveReduxConnectionReferences && Object.keys(liveReduxConnectionReferences).length > 0)
          ? {
              baseline: connectionReferencesOverride?.baseline ?? clone(connectionReferences),
              draft: clone({
                ...liveReduxConnectionReferences,
                ...updatedDraft.connectionReferences,
              }),
            }
          : connectionReferencesOverride;
      if (preserveSnapshotForMonitoring) {
        compareDraftSnapshotRef.current = {
          workflow: nextWorkflow,
          customCode: designerState.customCode,
          parameters: nextParameters ?? currentParameters,
          notes: nextNotes ?? currentNotes,
          connectionReferencesOverride: nextConnectionReferencesOverride,
        };
      }
      setWorkflow(nextWorkflow);
      if (nextParameters) {
        setCurrentParameters(nextParameters);
      }
      if (nextNotes) {
        setCurrentNotes(nextNotes);
      }
      if (nextConnectionReferencesOverride !== connectionReferencesOverride) {
        setConnectionReferencesOverride(nextConnectionReferencesOverride);
      }
      return updatedDraft;
    } catch (error) {
      console.error('Error serializing draft before exiting compare:', error);
      alert(`Unable to serialize draft changes from compare view: ${error}`);
      return null;
    }
  };

  const showCodeView = async () => {
    if (isCodeView) {
      return;
    }

    if (isMonitoringView) {
      if (!(await hideMonitoringView())) {
        return;
      }
      bumpViewModeEpoch();
      setCodeViewInitialWorkflow(undefined);
      setIsCodeView(true);
    }

    if (isCompareView) {
      const updatedDraft = await syncDraftFromCompare();
      if (!updatedDraft) {
        return;
      }
      bumpViewModeEpoch();
      isCompareViewRef.current = false;
      setCodeViewInitialWorkflow({
        definition: updatedDraft.definition,
        kind: updatedDraft.kind ?? workflow?.kind,
        connectionReferences: updatedDraft.connectionReferences,
        parameters: updatedDraft.parameters,
      });
      setIsDesignerView(false);
      setIsCompareView(false);
      setIsCodeView(true);
      return;
    }

    if (isDesignerView) {
      bumpViewModeEpoch();
      setCodeViewInitialWorkflow(undefined);
      setIsDesignerView(false);
      setIsCodeView(true);
    }
  };

  const applyCodeViewWorkflow = ({ definition, kind }: WorkflowJson) => {
    restoredCustomCodeRef.current = { definition, customCode: DesignerStore.getState().customCode };
    setWorkflow((prevState) => ({
      ...prevState,
      definition,
      kind: kind ?? prevState?.kind,
    }));
  };

  const showDesignerView = async () => {
    if (isDesignerView) {
      return;
    }

    if (isMonitoringView) {
      if (!(await hideMonitoringView())) {
        return;
      }
      bumpViewModeEpoch();
      setCodeViewInitialWorkflow(undefined);
      setIsDesignerView(true);
    }

    if (isCompareView) {
      if (!(await syncDraftFromCompare())) {
        return;
      }
      bumpViewModeEpoch();
      isCompareViewRef.current = false;
      setCodeViewInitialWorkflow(undefined);
      setIsCompareView(false);
      setIsDesignerView(true);
      return;
    }

    if (isCodeView) {
      try {
        const startEpoch = viewModeEpochRef.current;
        const rawCode = codeEditorRef.current?.getValue() ?? '';
        const codeToConvert = JSON.parse(rawCode);
        if (codeEditorRef.current?.hasChanges() && !isEqual(codeToConvert, { definition: workflow?.definition, kind: workflow?.kind })) {
          await validateWorkflowStandard(siteResourceId, workflowName, codeToConvert, undefined, undefined, undefined, standardManagement);
          if (viewModeEpochRef.current !== startEpoch || (codeEditorRef.current?.getValue() ?? '') !== rawCode) {
            return;
          }
        }
        bumpViewModeEpoch();
        setCodeViewInitialWorkflow(undefined);
        applyCodeViewWorkflow(codeToConvert);
        setIsDesignerView(true);
        setIsCodeView(false);
      } catch (error: any) {
        if (error.status !== 404) {
          alert(`Error converting code to workflow ${error}`);
        }
      }
    }
  };

  const showCompareView = async () => {
    if (isCompareView || !isDraftMode || !prodWorkflow) {
      return;
    }

    const startEpoch = viewModeEpochRef.current;

    if (isMonitoringView) {
      if (!(await hideMonitoringView()) || viewModeEpochRef.current !== startEpoch) {
        return;
      }
    }

    if (isDesignerView) {
      try {
        const updatedDraft = await serializeLiveDraft();
        if (!updatedDraft || viewModeEpochRef.current !== startEpoch) {
          return;
        }
        setWorkflow((prevState) => ({
          ...prevState,
          definition: updatedDraft.definition,
          kind: updatedDraft.kind ?? prevState?.kind ?? 'Stateful',
        }));
        if (updatedDraft.parameters) {
          setCurrentParameters(updatedDraft.parameters as unknown as ParametersData);
        }
        if (updatedDraft.notes) {
          setCurrentNotes(updatedDraft.notes);
        }
        const reduxConnectionReferences = DesignerStore.getState().connections?.connectionReferences;
        if (updatedDraft.connectionReferences || (reduxConnectionReferences && Object.keys(reduxConnectionReferences).length > 0)) {
          setConnectionReferencesOverride({
            baseline: clone(connectionReferences),
            draft: clone({
              ...reduxConnectionReferences,
              ...updatedDraft.connectionReferences,
            }),
          });
        }
      } catch (error) {
        console.error('Error serializing draft before compare:', error);
        return;
      }
    }

    if (isCodeView) {
      try {
        const rawCode = codeEditorRef.current?.getValue() ?? '';
        const codeToConvert = JSON.parse(rawCode);
        if (
          !codeToConvert ||
          typeof codeToConvert !== 'object' ||
          !codeToConvert.definition ||
          typeof codeToConvert.definition !== 'object' ||
          Array.isArray(codeToConvert.definition)
        ) {
          alert('Error converting code to workflow: workflow JSON must contain a valid "definition" object.');
          return;
        }
        if (codeEditorRef.current?.hasChanges() && !isEqual(codeToConvert, { definition: workflow?.definition, kind: workflow?.kind })) {
          try {
            await validateWorkflowStandard(
              siteResourceId,
              workflowName,
              codeToConvert,
              undefined,
              undefined,
              undefined,
              standardManagement
            );
          } catch (validationError: any) {
            if (validationError?.status !== 404) {
              throw validationError;
            }
          }
          if (viewModeEpochRef.current !== startEpoch || (codeEditorRef.current?.getValue() ?? '') !== rawCode) {
            return;
          }
        }
        applyCodeViewWorkflow(codeToConvert);
      } catch (error: any) {
        alert(`Error converting code to workflow ${error}`);
        return;
      }
    }

    bumpViewModeEpoch();
    isCompareViewRef.current = true;
    setCodeViewInitialWorkflow(undefined);
    setIsDesignerView(false);
    setIsCodeView(false);
    setIsCompareView(true);
  };

  // Our iframe root element is given a strange padding (not in this repo), this removes it
  useEffect(() => {
    const root = document.getElementById('root');
    if (root) {
      root.style.padding = '0px';
      root.style.overflow = 'hidden';
    }
  }, []);

  useEffect(() => {
    if (isMonitoringView && prodWorkflow) {
      setWorkflow((previousWorkflow?: WorkflowJson) => {
        if (!runInstanceData) {
          return previousWorkflow ?? prodWorkflow;
        }
        return {
          ...(previousWorkflow ?? prodWorkflow),
          definition: (runInstanceData.properties.workflow as any).properties.definition,
        };
      });
    }
  }, [isMonitoringView, runInstanceData, prodWorkflow]);

  useEffect(() => {
    if (isMonitoringView || isCompareViewRef.current || customCodeLoading || artifactsLoading || !prodWorkflow) {
      return;
    }
    if (skipNextServerWorkflowSyncRef.current) {
      skipNextServerWorkflowSyncRef.current = false;
      return;
    }

    let active = true;
    if (isDraftMode) {
      if (draftWorkflow) {
        setWorkflow(isProductionNewerThanDraft ? prodWorkflow : (draftWorkflow as any));
      } else {
        initializeMissingDraftWorkflow().catch((error) => {
          if (active) {
            alert(`Unable to initialize the draft workflow: ${error}`);
            setIsDraftMode(false);
            setWorkflow(prodWorkflow as any);
          }
        });
      }
    } else {
      setWorkflow(prodWorkflow as any);
    }
    return () => {
      active = false;
    };
  }, [
    artifactsLoading,
    customCodeLoading,
    draftWorkflow,
    isDraftMode,
    isMonitoringView,
    isProductionNewerThanDraft,
    prodWorkflow,
    initializeMissingDraftWorkflow,
  ]);

  const derivedIsReadOnly = useMemo(() => {
    return isReadOnly || isMonitoringView || !isDraftMode;
  }, [isReadOnly, isMonitoringView, isDraftMode]);

  if ((isError && !artifactData) || (customCodeIsError && !customCodeFiles) || settingsIsError) {
    throw error ?? customCodeError ?? settingsError;
  }

  if (artifactsLoading || appLoading || settingsLoading || customCodeLoading) {
    return <></>;
  }

  return (
    <div key={designerID} style={{ height: 'inherit', width: 'inherit' }}>
      <DesignerProvider
        id={designerID}
        key={designerID}
        locale={language}
        options={{
          services,
          isDarkMode,
          readOnly: derivedIsReadOnly,
          isMonitoringView,
          isDraft: isDraftMode,
          // Read the URL directly instead of useLocation: this editor is also mounted without a
          // router (for example in its own specs), and the flag is a top-level provider option,
          // never a host option, so legacy hosts are unaffected when it is absent.
          useSharedNodeUi: isSharedNodeUiRequested(window.location.search),
          suppressDefaultNodeSelectFunctionality: suppressDefaultNodeSelect,
          hostOptions: {
            ...hostOptions,
            ...getSKUDefaultHostOptions(Constants.SKU.STANDARD),
          },
          showPerformanceDebug,
          isFirstDesignerV2Load,
        }}
      >
        {workflow?.definition ? (
          <BJSWorkflowProvider
            workflow={{
              definition: workflow?.definition,
              connectionReferences: effectiveConnectionReferences,
              parameters: currentParameters,
              notes: currentNotes,
              kind: workflow?.kind,
            }}
            compareWorkflow={
              isCompareView && prodWorkflow?.definition
                ? {
                    definition: prodWorkflow.definition,
                    connectionReferences: WorkflowUtility.convertConnectionsDataToReferences(prodConnectionsData),
                    parameters: prodParameters,
                    notes: prodNotes,
                    kind: prodWorkflow.kind,
                  }
                : undefined
            }
            isCompareView={isCompareView}
            workflowId={designerID}
            customCode={customCodeData}
            takeRestoredCustomCode={takeRestoredCustomCode}
            runInstance={isMonitoringView ? (runInstanceData as any) : undefined}
            appSettings={settingsData?.properties}
            isMultiVariableEnabled={hostOptions.enableMultiVariable && !isMonitoringView}
          >
            <DesignerCommandBar
              id={workflowId}
              saveWorkflow={saveWorkflowFromDesigner}
              discard={discardAllChanges}
              location={canonicalLocation}
              isReadOnly={derivedIsReadOnly}
              isDarkMode={isDarkMode}
              isMonitoringView={isMonitoringView}
              isDesignerView={isDesignerView}
              isCodeView={isCodeView}
              isCompareView={isCompareView}
              enableCopilot={() => dispatch(setIsChatBotEnabled(!showChatBot))}
              saveWorkflowFromCode={saveWorkflowFromCode}
              showMonitoringView={async () => {
                if (isCompareView) {
                  if (!(await syncDraftFromCompare(true))) {
                    return;
                  }
                  bumpViewModeEpoch();
                  isCompareViewRef.current = false;
                  setIsCompareView(false);
                }
                showMonitoringView();
              }}
              showDesignerView={showDesignerView}
              showCodeView={showCodeView}
              showCompareView={showCompareView}
              switchWorkflowMode={switchWorkflowMode}
              isDraftMode={isDraftMode}
              prodWorkflow={artifactData?.properties.files[Artifact.WorkflowFile]}
            />
            <div
              style={{
                display: 'flex',
                flexDirection: 'row',
                flex: '1 1 0',
                minHeight: 0,
                minWidth: 0,
                overflow: 'hidden',
                position: 'relative',
              }}
            >
              <div>
                <CoPilotChatbot
                  isOpen={showChatBot}
                  openAzureCopilotPanel={() => openPanel('Azure Copilot Panel has been opened')}
                  getAuthToken={getAuthToken}
                  getUpdatedWorkflow={getUpdatedWorkflow}
                  openFeedbackPanel={() => openPanel('Azure Feedback Panel has been opened')}
                  closeChatBot={() => dispatch(setIsChatBotEnabled(false))}
                  enableWorkflowEditing={!isCompareView}
                  autoApply={!isCompareView}
                  onWorkflowProposed={handleWorkflowProposed}
                  getNodeVisuals={(nodeId) => {
                    const meta = DesignerStore.getState().operations.operationMetadata[nodeId];
                    return meta ? { iconUri: meta.iconUri, brandColor: meta.brandColor } : undefined;
                  }}
                  onNodeClick={(nodeId) => {
                    DesignerStore.dispatch(setFocusNode(nodeId));
                    DesignerStore.dispatch(changePanelNode(nodeId));
                  }}
                />
              </div>
              {!isCodeView && (
                <div style={{ flexGrow: 1, display: 'inherit' }}>
                  <Designer
                    compareActions={[
                      {
                        id: 'close',
                        label: 'Close',
                        onClick: showDesignerView,
                      },
                    ]}
                  />
                  {!isCompareView && (
                    <FloatingRunButton
                      siteResourceId={siteResourceId}
                      workflowName={workflowName}
                      saveDraftWorkflow={saveWorkflowFromDesigner}
                      onRun={onRun}
                      isDarkMode={isDarkMode}
                      isDraftMode={isDraftMode}
                      forceSave={isDraftMode && isProductionNewerThanDraft}
                      isDisabled={derivedIsReadOnly && isDraftMode && isProductionNewerThanDraft}
                      tooltipOverride={
                        derivedIsReadOnly && isDraftMode && isProductionNewerThanDraft
                          ? 'Switch to the published version to run the current workflow without saving a draft.'
                          : undefined
                      }
                      workflowReadOnly={derivedIsReadOnly}
                    />
                  )}
                </div>
              )}
              {isCodeView && <CodeViewEditor ref={codeEditorRef} workflowKind={workflow?.kind} initialWorkflow={codeViewInitialWorkflow} />}
              <CombineInitializeVariableDialog />
              <TriggerDescriptionDialog workflowId={workflowId} />
            </div>
          </BJSWorkflowProvider>
        ) : null}
      </DesignerProvider>
    </div>
  );
};

const getDesignerServices = (
  workflowId: string,
  isStateful: boolean,
  isHybrid: boolean,
  connectionsData: ConnectionsData,
  workflowApp: WorkflowApp,
  addConnection: (data: ConnectionAndAppSetting) => Promise<void>,
  persistKnowledgeHubConnection: () => Promise<void>,
  getConfiguration: (connectionId: string) => Promise<any>,
  tenantId: string | undefined,
  objectId: string | undefined,
  location: string,
  locale: string | undefined,
  queryClient: QueryClient,
  appSettings: Record<string, string>,
  dispatch: AppDispatch,
  openRun: (runId: string) => void,
  areCustomEditorsEnabled?: boolean,
  standardManagement?: StandardManagementHttpClient
): any => {
  const siteResourceId = new ArmParser(workflowId).topmostResourceId;
  const armUrl = 'https://management.azure.com';
  const baseUrl = `${armUrl}${siteResourceId}/hostruntime/runtime/webhooks/workflow/api/management`;
  const workflowName = workflowId.split('/').splice(-1)[0];
  const workflowIdWithHostRuntime = `${siteResourceId}/hostruntime/runtime/webhooks/workflow/api/management/workflows/${workflowName}`;
  const appName = siteResourceId.split('/').splice(-1)[0];
  const { subscriptionId, resourceGroup } = new ArmParser(workflowId);

  const defaultServiceParams = { baseUrl, httpClient, apiVersion, standardManagement };
  const armServiceParams = {
    ...defaultServiceParams,
    baseUrl: armUrl,
    siteResourceId,
  };

  const connectionService = new StandardConnectionService({
    ...defaultServiceParams,
    apiHubServiceDetails: {
      apiVersion: '2018-07-01-preview',
      baseUrl: armUrl,
      subscriptionId,
      resourceGroup,
      location,
      tenantId,
      httpClient,
    },
    workflowAppDetails: isHybrid
      ? {
          appName,
          identity: {
            principalId: appSettings['WORKFLOWAPP_AAD_OBJECTID'],
            tenantId: appSettings['WORKFLOWAPP_AAD_TENANTID'],
          },
        }
      : { appName, identity: workflowApp?.identity as any },
    readConnections: () => {
      return resolveConnectionsReferences(JSON.stringify(clone(connectionsData ?? {})), undefined, appSettings);
    },
    writeConnection: addConnection as any,
    persistKnowledgeHubConnection,
    connectionCreationClients: {
      FileSystem: new FileSystemConnectionCreationClient({
        baseUrl: armUrl,
        subscriptionId,
        resourceGroup,
        appName,
        apiVersion: '2022-03-01',
        httpClient,
      }),
    },
  });
  const apiManagementService = new BaseApiManagementService({
    apiVersion: '2021-08-01',
    baseUrl,
    subscriptionId,
    httpClient,
    queryClient,
  });
  const childWorkflowService = new ChildWorkflowService({
    apiVersion,
    baseUrl: armUrl,
    siteResourceId,
    httpClient,
    workflowName,
    isHybrid,
  });
  const artifactService = new ArtifactService({
    ...armServiceParams,
    siteResourceId,
    integrationAccountCallbackUrl: appSettings['WORKFLOW_INTEGRATION_ACCOUNT_CALLBACK_URL'],
  });
  const appService = new BaseAppServiceService({
    baseUrl: armUrl,
    apiVersion,
    subscriptionId,
    httpClient,
  });
  const connectorService = new StandardConnectorService({
    ...defaultServiceParams,
    workflowName,
    clientSupportedOperations: [
      ['connectionProviders/localWorkflowOperation', 'invokeWorkflow'],
      ['connectionProviders/xmlOperations', 'xmlValidation'],
      ['connectionProviders/xmlOperations', 'xmlTransform'],
      ['connectionProviders/liquidOperations', 'liquidJsonToJson'],
      ['connectionProviders/liquidOperations', 'liquidJsonToText'],
      ['connectionProviders/liquidOperations', 'liquidXmlToJson'],
      ['connectionProviders/liquidOperations', 'liquidXmlToText'],
      ['connectionProviders/flatFileOperations', 'flatFileDecoding'],
      ['connectionProviders/flatFileOperations', 'flatFileEncoding'],
      ['connectionProviders/swiftOperations', 'SwiftDecode'],
      ['connectionProviders/swiftOperations', 'SwiftEncode'],
      ['/connectionProviders/apiManagementOperation', 'apiManagement'],
      ['connectionProviders/http', 'httpswaggeraction'],
      ['connectionProviders/http', 'httpswaggertrigger'],
    ].map(([connectorId, operationId]) => ({ connectorId, operationId })),
    getConfiguration,
    schemaClient: {
      getWorkflowSwagger: (args: any) => childWorkflowService.getWorkflowTriggerSchema(args.parameters.name),
      getApimOperationSchema: (args: any) => {
        const { configuration, parameters, isInput } = args;
        if (!configuration?.connection?.apiId) {
          throw new Error('Missing api information to make dynamic call');
        }
        return apiManagementService.getOperationSchema(configuration.connection.apiId, parameters.operationId, isInput);
      },
      getSwaggerOperationSchema: (args: any) => {
        const { parameters, isInput } = args;
        return appService.getOperationSchema(
          parameters.swaggerUrl,
          parameters.operationId,
          isInput,
          true /* supportsAuthenticationParameter */
        );
      },
      getWorkflowSubSchema: (args: any) => {
        const { parameters } = args;
        if (parameters.param1 && parameters.param2 && parameters.param3) {
          const objectType = `${parameters.param1}Type`;
          return Promise.resolve({
            type: 'object',
            properties: {
              numberType: {
                type: 'number',
              },
              [objectType]: {
                type: 'object',
                properties: {
                  o1: {
                    type: 'integer',
                  },
                  dynamicObject2: {
                    type: 'object',
                    properties: {},
                    'x-ms-dynamic-properties': {
                      dynamicState: {
                        extension: {
                          operationId: 'getWorkflowSubSubSchema',
                        },
                        isInput: true,
                      },
                      parameters: {
                        param1: {
                          parameterReference: 'host.workflow.id',
                          required: true,
                        },
                        param2: {
                          parameterReference: 'body.objectType.p1',
                          required: true,
                        },
                        param3: {
                          parameterReference: `body.dynamicObject.${objectType}.o1`,
                          required: true,
                        },
                      },
                    },
                  },
                },
              },
            },
          });
        }

        return Promise.resolve({
          type: 'object',
          properties: {
            mockString: {
              type: 'string',
            },
          },
        });
      },
      getWorkflowSubSubSchema: (args: any) => {
        const { parameters } = args;
        if (parameters.param1 && parameters.param2 && parameters.param3) {
          return Promise.resolve({
            type: 'object',
            properties: {
              [`${parameters.param1}-Type`]: {
                type: 'string',
              },
              [`${parameters.param2}-Type`]: {
                type: 'string',
              },
              [`${parameters.param3}-Type`]: {
                type: 'string',
              },
            },
          });
        }

        return Promise.resolve({
          type: 'object',
          properties: {
            mockBool: {
              type: 'boolean',
            },
          },
        });
      },
    },
    valuesClient: {
      getWorkflows: () => childWorkflowService.getWorkflowsWithRequestTrigger(),
      getMapArtifacts: (args: any) => {
        const { mapType, mapSource } = args.parameters;
        return artifactService.getMapArtifacts(mapType, mapSource);
      },
      getSwaggerOperations: (args: any) => {
        const { parameters } = args;
        return appService.getOperations(parameters.swaggerUrl);
      },
      getSchemaArtifacts: (args: any) => artifactService.getSchemaArtifacts(args.parameters.schemaSource),
      getApimOperations: (args: any) => {
        const { configuration } = args;
        if (!configuration?.connection?.apiId) {
          throw new Error('Missing api information to make dynamic call');
        }

        return apiManagementService.getOperations(configuration?.connection?.apiId);
      },
    },
    apiHubServiceDetails: {
      apiVersion: '2018-07-01-preview',
      baseUrl: armUrl,
    },
  });
  const gatewayService = new BaseGatewayService({
    baseUrl: armUrl,
    httpClient,
    apiVersions: {
      subscription: apiVersion,
      gateway: '2016-06-01',
    },
  });

  const tenantService = new BaseTenantService({
    baseUrl: armUrl,
    apiVersion: '2017-08-01',
    httpClient,
  });

  const operationManifestService = new StandardOperationManifestService(defaultServiceParams);
  const searchService = new StandardSearchService({
    ...defaultServiceParams,
    apiHubServiceDetails: {
      apiVersion: '2018-07-01-preview',
      subscriptionId,
      location,
    },
    showStatefulOperations: isStateful,
    isDev: false,
    hybridLogicApp: isHybrid,
    locale,
    unsupportedConnectorIds: ['/subscriptions/#subscription#/providers/Microsoft.Web/locations/#location#/managedApis/gmail'],
  });

  const oAuthService = new StandaloneOAuthService({
    ...defaultServiceParams,
    apiVersion: '2018-07-01-preview',
    subscriptionId,
    resourceGroup,
    location,
    tenantId,
    objectId,
  });

  const workflowService: IWorkflowService = {
    getCallbackUrl: (triggerName: string) => listCallbackUrl(workflowIdWithHostRuntime, triggerName, false, standardManagement),
    getAgentUrl: (isDraftMode?: boolean) =>
      fetchAgentUrl(siteResourceId, workflowName, workflowApp?.properties?.defaultHostName ?? '', isDraftMode, standardManagement),
    getAppIdentity: () => workflowApp?.identity,
    getLogicAppId: () => siteResourceId,
    isExplicitAuthRequiredForManagedIdentity: () => true,
    isSplitOnSupported: () => !!isStateful,
    resubmitWorkflow: async (runId, actionsToResubmit) => {
      const options = {
        uri: `${workflowIdWithHostRuntime}/runs/${runId}/resubmit?api-version=2018-11-01`,
        content: {
          actionsToResubmit: actionsToResubmit.map((name) => ({
            name,
          })),
        },
      };
      const response = await axios.post(getRequestUrl(options), options.content, {
        headers: {
          ...getExtraHeaders(),
          'Content-Type': 'application/json',
          Authorization: `Bearer ${environment.armToken}`,
        },
      });

      if (!isSuccessResponse(response.status)) {
        return Promise.reject(response);
      }

      const workflowId: string = response.headers['x-ms-workflow-run-id'];
      dispatch(changeRunId(workflowId));
    },
    notifyCallbackUrlUpdate: (triggerName, newTriggerId) => {
      alert(`Callback URL for ${triggerName} trigger updated to ${newTriggerId}`);
    },
    uploadFileArtifact: uploadFileToKnowledgeHub,
    isKnowledgeHubEnabled: () => true,
  };

  const hostService: IHostService = {
    fetchAndDisplayContent: (title: string, url: string, type: ContentType) => console.log(title, url, type),
    openWorkflowParametersBlade: () => console.log('openWorkflowParametersBlade'),
    openConnectionResource: (connectionId: string) => console.log('openConnectionResource:', connectionId),
    openMonitorView: (workflowName: string, runName: string) => console.log('openMonitorView:', workflowName, runName),
    openRun,
  };

  const functionService = new BaseFunctionService({
    baseUrl: armUrl,
    apiVersion,
    subscriptionId,
    httpClient,
  });

  const runService = new StandardRunService({
    apiVersion,
    baseUrl,
    workflowName,
    httpClient,
    standardManagement,
  });

  const roleService = new BaseRoleService({
    baseUrl: armUrl,
    httpClient,
    apiVersion: '2022-04-01',
    subscriptionId,
    tenantId: tenantId ?? '',
    userIdentityId: objectId ?? '',
    appIdentityId: workflowApp?.identity?.principalId ?? '',
  });

  const chatbotService = new BaseChatbotService({
    baseUrl: armUrl,
    apiVersion: '2024-06-01-preview',
    subscriptionId,
    location,
  });

  // Initialize CopilotWorkflowEditorService
  const copilotWorkflowEditorService = new BaseCopilotWorkflowEditorService({
    baseUrl: armUrl,
    subscriptionId,
    location: 'centralusstage',
    apiVersion: '2026-03-01-preview',
    getAccessToken: async () => (environment?.armToken ? `Bearer ${environment.armToken}` : ''),
  });

  const customCodeService = new StandardCustomCodeService({
    apiVersion: '2018-11-01',
    baseUrl: armUrl,
    subscriptionId,
    resourceGroup,
    appName,
    workflowName,
    httpClient,
  });

  const cognitiveServiceService = new BaseCognitiveServiceService({
    apiVersion: '2023-10-01-preview',
    baseUrl: armUrl,
    httpClient,
    identity: workflowApp?.identity,
  });
  // All Foundry calls go through the backend proxy — no direct Foundry token needed.
  // The proxy handles auth server-side via MSI (production) or Bearer token (local POC).
  cognitiveServiceService.foundryProxyBaseUrl = `${baseUrl}/foundryProxy`;

  const connectionParameterEditorService = new CustomConnectionParameterEditorServiceV2();
  const editorService = new CustomEditorService(areCustomEditorsEnabled ?? false);
  const resourceService = new BaseResourceService({ baseUrl: armUrl, httpClient, apiVersion, standardManagement });

  return {
    appService,
    connectionService,
    connectorService,
    gatewayService,
    tenantService,
    operationManifestService,
    searchService,
    loggerService: null,
    oAuthService,
    workflowService,
    apimService: apiManagementService,
    functionService,
    runService,
    roleService,
    hostService,
    chatbotService,
    copilotWorkflowEditorService,
    customCodeService,
    cognitiveServiceService,
    connectionParameterEditorService,
    editorService,
    resourceService,
    userPreferenceService: new BaseUserPreferenceService(),
    experimentationService: new BaseExperimentationService(),
  };
};
const hasNewKeys = (original: Record<string, any>, updated: Record<string, any>) => {
  return Object.keys(updated).some((key) => !Object.keys(original).includes(key));
};

const CONNECTION_SECTION_KEYS = [
  'functionConnections',
  'apiManagementConnections',
  'managedApiConnections',
  'serviceProviderConnections',
  'agentConnections',
  'agentMcpConnections',
  'knowledgeHubConnections',
] as const;

const isPlainObject = (value: unknown): value is Record<string, any> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Recursively preserves raw `@appsetting(...)` / `@parameters(...)` expressions from baseline or
 * draft connection entries whenever the corresponding field in `updatedValue` still matches one
 * of the known resolved snapshots (resolved with baseline or current parameters).
 */
const preserveUnchangedRawFields = (updatedValue: any, candidates: Array<{ raw: any; resolvedValues: any[] }>): any => {
  for (const { raw, resolvedValues } of candidates) {
    if (raw === undefined) {
      continue;
    }
    if (resolvedValues.some((resolved) => isEqual(resolved, updatedValue))) {
      return typeof raw === 'object' && raw !== null ? clone(raw) : raw;
    }
  }

  if (Array.isArray(updatedValue)) {
    return updatedValue.map((item, idx) =>
      preserveUnchangedRawFields(
        item,
        candidates
          .filter((c) => Array.isArray(c.raw) && idx < c.raw.length)
          .map((c) => ({
            raw: c.raw[idx],
            resolvedValues: c.resolvedValues.filter((rv) => Array.isArray(rv) && idx < rv.length).map((rv) => rv[idx]),
          }))
      )
    );
  }

  if (isPlainObject(updatedValue)) {
    const result: Record<string, any> = {};
    for (const field of Object.keys(updatedValue)) {
      result[field] = preserveUnchangedRawFields(
        updatedValue[field],
        candidates
          .filter((c) => isPlainObject(c.raw) && Object.prototype.hasOwnProperty.call(c.raw, field))
          .map((c) => ({
            raw: c.raw[field],
            resolvedValues: c.resolvedValues
              .filter((rv) => isPlainObject(rv) && Object.prototype.hasOwnProperty.call(rv, field))
              .map((rv) => rv[field]),
          }))
      );
    }
    return result;
  }

  return updatedValue;
};

export const getConnectionsToUpdate = (
  originalConnectionsJson: ConnectionsData,
  connectionsJson: ConnectionsData,
  resolvedOriginalConnectionsJson?: ConnectionsData,
  rawDraftConnectionsJson?: ConnectionsData,
  resolvedDraftConnectionsJson?: ConnectionsData,
  resolvedOriginalWithCurrentParamsJson?: ConnectionsData,
  resolvedDraftWithLoadedParamsJson?: ConnectionsData
): ConnectionsData | undefined => {
  const resolvedBaseline = resolvedOriginalConnectionsJson ?? originalConnectionsJson;

  let hasChanges = false;
  const connectionsToUpdate: ConnectionsData = { ...connectionsJson };

  for (const section of CONNECTION_SECTION_KEYS) {
    const updatedSection = (connectionsJson[section] ?? {}) as Record<string, any>;
    const originalSection = (originalConnectionsJson[section] ?? {}) as Record<string, any>;
    const resolvedBaselineSection = (resolvedBaseline[section] ?? {}) as Record<string, any>;
    const resolvedBaselineCurrentSection = (resolvedOriginalWithCurrentParamsJson?.[section] ?? {}) as Record<string, any>;
    const rawDraftSection = (rawDraftConnectionsJson?.[section] ?? {}) as Record<string, any>;
    const resolvedDraftSection = (resolvedDraftConnectionsJson?.[section] ?? {}) as Record<string, any>;
    const resolvedDraftLoadedSection = (resolvedDraftWithLoadedParamsJson?.[section] ?? {}) as Record<string, any>;

    const sectionHasNewKeys = hasNewKeys(originalSection, updatedSection);
    let sectionHasModifiedKeys = false;

    if (connectionsJson[section] || Object.keys(originalSection).length > 0) {
      const nextSection: Record<string, any> = { ...clone(originalSection) };
      for (const key of Object.keys(updatedSection)) {
        const hasOriginal = Object.prototype.hasOwnProperty.call(originalSection, key);
        const hasRawDraft = Object.prototype.hasOwnProperty.call(rawDraftSection, key);
        const candidates: Array<{ raw: any; resolvedValues: any[] }> = [];
        if (hasRawDraft) {
          const resolvedValues: any[] = [];
          if (Object.prototype.hasOwnProperty.call(resolvedDraftLoadedSection, key)) {
            resolvedValues.push(resolvedDraftLoadedSection[key]);
          }
          if (Object.prototype.hasOwnProperty.call(resolvedDraftSection, key)) {
            resolvedValues.push(resolvedDraftSection[key]);
          }
          candidates.push({ raw: rawDraftSection[key], resolvedValues });
        }
        if (hasOriginal) {
          const resolvedValues: any[] = [];
          if (Object.prototype.hasOwnProperty.call(resolvedBaselineSection, key)) {
            resolvedValues.push(resolvedBaselineSection[key]);
          }
          if (Object.prototype.hasOwnProperty.call(resolvedBaselineCurrentSection, key)) {
            resolvedValues.push(resolvedBaselineCurrentSection[key]);
          }
          candidates.push({ raw: originalSection[key], resolvedValues });
        }

        const preserved = candidates.length > 0 ? preserveUnchangedRawFields(updatedSection[key], candidates) : updatedSection[key];
        nextSection[key] = preserved;
        if (hasOriginal && !isEqual(originalSection[key], preserved)) {
          sectionHasModifiedKeys = true;
        }
      }
      (connectionsToUpdate as any)[section] = nextSection;
    }

    if (sectionHasNewKeys || sectionHasModifiedKeys) {
      hasChanges = true;
    }
  }

  return hasChanges ? connectionsToUpdate : undefined;
};

const preserveConnectionParameters = (connections: ConnectionsData, production: ParametersData, draft: ParametersData): ParametersData => {
  const requiredNames = new Set<string>();
  const collectReferences = (value: unknown): void => {
    if (typeof value === 'string') {
      for (const match of value.matchAll(/^@parameters\('([^']+)'\)$|(?<!@)@\{parameters\('([^']+)'\)\}/gi)) {
        requiredNames.add((match[1] ?? match[2]).toLowerCase());
      }
    } else if (value !== null && typeof value === 'object') {
      Object.values(value).forEach(collectReferences);
    }
  };
  collectReferences(connections);
  const draftNames = new Set(Object.keys(draft).map((name) => name.toLowerCase()));
  return {
    ...Object.fromEntries(
      Object.entries(production).filter(([name]) => requiredNames.has(name.toLowerCase()) && !draftNames.has(name.toLowerCase()))
    ),
    ...draft,
  };
};

const getCustomCodeToUpdate = async (
  originalCustomCodeData: string[],
  customCode: CustomCodeFileNameMapping,
  appId?: string
): Promise<AllCustomCodeFiles | undefined> => {
  const filteredCustomCodeMapping: CustomCodeFileNameMapping = {};
  if (!customCode || Object.keys(customCode).length === 0) {
    return;
  }
  const appFiles = await getCustomCodeAppFiles(appId, customCode);

  Object.entries(customCode).forEach(([fileName, customCodeData]) => {
    const { isModified, isDeleted } = customCodeData;

    if ((isDeleted && originalCustomCodeData.includes(fileName)) || (isModified && !isDeleted)) {
      filteredCustomCodeMapping[fileName] = { ...customCodeData };
    }
  });
  return { customCodeFiles: filteredCustomCodeMapping, appFiles };
};

export default DesignerEditor;
