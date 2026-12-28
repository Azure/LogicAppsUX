import type { AppDispatch, RootState } from '../../state/store';
import { synchronizeAppliedLocalWorkflow } from '../../state/workflowLoadingSlice';
import { CustomConnectionParameterEditorService } from './customConnection/customConnectionParameterEditorService';
import { CustomEditorService } from './customEditorService';
import { HttpClient } from './httpClient';
import { PseudoCommandBarV2 } from './pseudoCommandBar';
import { compareDraftWorkflow, compareProdWorkflow } from './compareSampleWorkflows';
import { localRunDevData, localSearchDevData } from './localServiceDevData';
import {
  createConsumptionWorkflowConnectorService,
  createLocalWorkflowConnectorService,
  createStandardWorkflowConnectorService,
  LocalWorkflowManifestService,
  selectWorkflowConnectorService,
} from './localWorkflowManifest';
import { localWorkflowPrefix, localWorkflowRegistry } from './localWorkflowRegistry';
import { LocalOperationManifestService, offlineComposeOperation, offlineWorkflowOperation } from './localOperationManifestService';
import {
  StandardConnectionService,
  StandardSearchService,
  BaseOAuthService,
  BaseGatewayService,
  ConsumptionSearchService,
  BaseFunctionService,
  BaseAppServiceService,
  StandardRunService,
  ConsumptionOperationManifestService,
  ConsumptionConnectionService,
  StandardCustomCodeService,
  ResourceIdentityType,
  BaseTenantService,
  BaseCognitiveServiceService,
  BaseRoleService,
} from '@microsoft/logic-apps-shared';
import type { ContentType } from '@microsoft/logic-apps-shared';
import {
  DesignerProvider,
  BJSWorkflowProvider,
  Designer,
  CombineInitializeVariableDialog,
  TriggerDescriptionDialog,
  getActiveGraphLoadGeneration,
  isActiveGraphMetadataReady,
  serializeBJSWorkflow,
  store as DesignerStore,
  type CompareDisplayAction,
  type Workflow,
} from '@microsoft/logic-apps-designer-v2';
import { useDispatch, useSelector } from 'react-redux';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { serializeFreshDraftWorkflow } from '../AzureLogicAppsDesigner/Utilities/compareTransition';

const httpClient = new HttpClient();
const connectionServiceStandard = new StandardConnectionService({
  baseUrl: '/url',
  apiVersion: '2018-11-01',
  httpClient,
  writeConnection: () => Promise.resolve(),
  apiHubServiceDetails: {
    apiVersion: '2018-07-01-preview',
    baseUrl: '/baseUrl',
    subscriptionId: '',
    resourceGroup: '',
    location: '',
    httpClient,
  },
  workflowAppDetails: {
    appName: 'app',
    identity: { type: ResourceIdentityType.SYSTEM_ASSIGNED },
  },
  readConnections: () => Promise.resolve({}),
});

const connectionServiceConsumption = new ConsumptionConnectionService({
  apiVersion: '2018-07-01-preview',
  baseUrl: '/baseUrl',
  subscriptionId: '',
  resourceGroup: '',
  location: '',
  httpClient,
});

const operationManifestServiceStandard = new LocalOperationManifestService(
  {
    apiVersion: '2018-11-01',
    baseUrl: '/url',
    httpClient,
  },
  [offlineComposeOperation, offlineWorkflowOperation]
);
const operationManifestServiceLocal = new LocalWorkflowManifestService(
  {
    apiVersion: '2018-11-01',
    baseUrl: '/url',
    httpClient,
  },
  localWorkflowRegistry
);
const connectorServiceLocal = createLocalWorkflowConnectorService(httpClient, localWorkflowRegistry);
const connectorServiceStandard = createStandardWorkflowConnectorService(httpClient);
const connectorServiceConsumption = createConsumptionWorkflowConnectorService(httpClient);

const operationManifestServiceConsumption = new ConsumptionOperationManifestService({
  apiVersion: '2018-11-01',
  baseUrl: '/url',
  httpClient,
  subscriptionId: 'subid',
  location: 'location',
});

const searchServiceStandard = new StandardSearchService({
  baseUrl: '/url',
  apiVersion: '2018-11-01',
  httpClient,
  apiHubServiceDetails: {
    apiVersion: '2018-07-01-preview',
    subscriptionId: '',
    location: '',
  },
  isDev: true,
  devData: localSearchDevData,
  showStatefulOperations: true,
});

const searchServiceConsumption = new ConsumptionSearchService({
  httpClient,
  apiHubServiceDetails: {
    apiVersion: '2018-07-01-preview',
    subscriptionId: '',
    location: '',
  },
  isDev: true,
  devData: localSearchDevData,
});

const oAuthService = new BaseOAuthService({
  apiVersion: '2018-11-01',
  baseUrl: '/url',
  httpClient,
  subscriptionId: '',
  resourceGroup: '',
  location: '',
});

const gatewayService = new BaseGatewayService({
  baseUrl: '/url',
  httpClient,
  apiVersions: {
    subscription: '2018-11-01',
    gateway: '2016-06-01',
  },
});

const tenantService = new BaseTenantService({
  baseUrl: '/url',
  apiVersion: '2017-08-01',
  httpClient,
});

const uiInteractionsService = {
  getAddButtonMenuItems: () => [],
  getNodeContextMenuItems: () => [],
};

const functionService = new BaseFunctionService({
  baseUrl: '/url',
  apiVersion: '2018-11-01',
  httpClient,
  subscriptionId: 'test',
});

const appServiceService = new BaseAppServiceService({
  baseUrl: '/url',
  apiVersion: '2018-11-01',
  httpClient,
  subscriptionId: 'test',
});

const runService = new StandardRunService({
  apiVersion: '2018-11-01',
  baseUrl: '/url',
  workflowName: 'app',
  httpClient,
  isDev: true,
  devData: localRunDevData,
});

const roleService = new BaseRoleService({
  baseUrl: '/url',
  apiVersion: '2022-05-01-preview',
  httpClient,
  subscriptionId: 'test',
  tenantId: 'test',
  userIdentityId: 'test',
  appIdentityId: 'test',
});

const cognitiveServiceService = new BaseCognitiveServiceService({
  apiVersion: '2023-10-01-preview',
  baseUrl: '/url',
  httpClient,
});

const customCodeService = new StandardCustomCodeService({
  apiVersion: '2018-11-01',
  baseUrl: '/url',
  subscriptionId: 'test',
  resourceGroup: 'test',
  appName: 'app',
  workflowName: 'workflow',
  httpClient,
});

const workflowService = {
  getCallbackUrl: () => Promise.resolve({ method: 'POST', value: 'Dummy url' }),
};

const hostService = {
  fetchAndDisplayContent: (title: string, url: string, type: ContentType) => console.log(title, url, type),
  openWorkflowParametersBlade: () => console.log('openWorkflowParametersBlade'),
  openConnectionResource: (connectionId: string) => console.log('openConnectionResource:', connectionId),
  openMonitorView: (workflowId: string, runName: string) => console.log('openMonitorView:', workflowId, runName),
};
const editorService = new CustomEditorService();

const connectionParameterEditorService = new CustomConnectionParameterEditorService();

export const LocalDesigner = () => {
  const { search } = useLocation();
  const dispatch = useDispatch<AppDispatch>();
  const {
    workflowDefinition,
    appliedWorkflow,
    resourcePath,
    loadedResourcePath,
    workflowLoadRequestId,
    workflowLoadError,
    notes,
    parameters,
    isReadOnly,
    isMonitoringView,
    isDarkMode,
    hostingPlan,
    connections,
    runInstance,
    workflowKind,
    language,
    areCustomEditorsEnabled,
    showEdgeDrawing,
    hostOptions,
    suppressDefaultNodeSelect,
  } = useSelector((state: RootState) => state.workflowLoader);
  editorService.areCustomEditorsEnabled = !!areCustomEditorsEnabled;
  connectionParameterEditorService.areCustomEditorsEnabled = !!areCustomEditorsEnabled;
  const isConsumption = hostingPlan === 'consumption';
  const enableWorkflowExtraction =
    hostingPlan === 'standard' && !!hostOptions.enableWorkflowExtraction && !workflowLoadRequestId && loadedResourcePath === resourcePath;
  const workflowExtractionService = useMemo(
    () =>
      enableWorkflowExtraction && resourcePath
        ? {
            ...localWorkflowRegistry.createService(
              resourcePath,
              resourcePath.replace(new RegExp(`^${localWorkflowPrefix}`), '').replace(/\.json$/, '')
            ),
            onApplied: (workflow: Workflow) => dispatch(synchronizeAppliedLocalWorkflow({ sourceId: resourcePath, workflow })),
          }
        : undefined,
    [enableWorkflowExtraction, resourcePath, dispatch]
  );
  const designerProviderProps = {
    services: {
      connectionService: isConsumption ? connectionServiceConsumption : connectionServiceStandard,
      operationManifestService: isConsumption
        ? operationManifestServiceConsumption
        : enableWorkflowExtraction
          ? operationManifestServiceLocal
          : operationManifestServiceStandard,
      connectorService: selectWorkflowConnectorService(isConsumption, enableWorkflowExtraction, {
        consumption: connectorServiceConsumption,
        local: connectorServiceLocal,
        standard: connectorServiceStandard,
      }),
      workflowExtractionService,
      searchService: isConsumption ? searchServiceConsumption : searchServiceStandard,
      oAuthService,
      gatewayService,
      tenantService,
      functionService,
      appServiceService,
      workflowService,
      hostService,
      runService,
      roleService,
      editorService,
      connectionParameterEditorService,
      customCodeService,
      uiInteractionsService,
      cognitiveServiceService,
    },
    readOnly: isReadOnly,
    isMonitoringView,
    isDarkMode,
    useLegacyWorkflowParameters: isConsumption,
    useSharedNodeUi: new URLSearchParams(search).get('useSharedNodeUi') === 'true',
    showEdgeDrawing,
    suppressDefaultNodeSelectFunctionality: suppressDefaultNodeSelect,
    hostOptions,
  };

  const isCompareDemoParam = useMemo(() => new URLSearchParams(search).get('compareDemo') === 'true', [search]);
  const [isCompareView, setIsCompareView] = useState(isCompareDemoParam);
  const [isCompareDemo, setIsCompareDemo] = useState(isCompareDemoParam);
  const [draftSnapshot, setDraftSnapshot] = useState<Workflow | undefined>(isCompareDemoParam ? compareDraftWorkflow : undefined);

  useEffect(() => {
    const startInDemo = isCompareDemoParam && !resourcePath;
    setIsCompareView(startInDemo);
    setIsCompareDemo(startInDemo);
    setDraftSnapshot(startInDemo ? compareDraftWorkflow : undefined);
  }, [isCompareDemoParam, resourcePath]);

  useEffect(() => {
    if (appliedWorkflow && !isCompareDemo) {
      setDraftSnapshot(undefined);
    }
  }, [appliedWorkflow, isCompareDemo]);

  const baselineWorkflow: Workflow | undefined = useMemo(
    () =>
      workflowDefinition
        ? {
            definition: workflowDefinition,
            connectionReferences: connections,
            parameters: parameters,
            notes: notes,
            kind: workflowKind,
          }
        : undefined,
    [workflowDefinition, connections, parameters, notes, workflowKind]
  );

  const effectiveBaseline = baselineWorkflow ?? (isCompareDemoParam ? compareProdWorkflow : undefined);

  const handleToggleCompare = useCallback((serializedDraft?: Workflow) => {
    setIsCompareDemo(false);
    if (serializedDraft) {
      setDraftSnapshot(serializedDraft);
    }
    setIsCompareView((prev) => !prev);
  }, []);

  const handleToggleCompareDemo = useCallback(
    (serializedDraft?: Workflow) => {
      setIsCompareDemo((prev) => {
        const next = !prev;
        setIsCompareView(next);
        if (next) {
          setDraftSnapshot(compareDraftWorkflow);
        } else if (serializedDraft) {
          setDraftSnapshot(serializedDraft);
        } else {
          setDraftSnapshot(baselineWorkflow ? undefined : compareDraftWorkflow);
        }
        return next;
      });
    },
    [baselineWorkflow]
  );

  const activeWorkflow = isCompareDemo ? (draftSnapshot ?? compareDraftWorkflow) : (draftSnapshot ?? baselineWorkflow);
  const activeCompareWorkflow = isCompareView ? (isCompareDemo ? compareProdWorkflow : effectiveBaseline) : undefined;

  const isCompareCloseSerializingRef = useRef(false);
  const handleCloseCompare = useCallback(async () => {
    try {
      const serialized = await serializeFreshDraftWorkflow({
        getState: () => DesignerStore.getState(),
        isReady: isActiveGraphMetadataReady,
        getLoadGeneration: getActiveGraphLoadGeneration,
        serialize: (snapshot) =>
          serializeBJSWorkflow(snapshot, {
            skipValidation: true,
            ignoreNonCriticalErrors: true,
          }),
        inFlightRef: isCompareCloseSerializingRef,
      });
      if (!serialized) {
        return;
      }
      handleToggleCompare(serialized);
    } catch (error) {
      console.error('Failed to serialize workflow before exiting compare view:', error);
    }
  }, [handleToggleCompare]);

  const compareActions = useMemo<CompareDisplayAction[]>(
    () => [
      {
        id: 'close',
        label: 'Close',
        onClick: handleCloseCompare,
      },
    ],
    [handleCloseCompare]
  );

  return (
    <DesignerProvider locale={language} options={{ ...designerProviderProps }}>
      {workflowLoadError ? <div role="alert">{workflowLoadError}</div> : null}
      {activeWorkflow ? (
        <BJSWorkflowProvider
          externallyAppliedWorkflow={isCompareDemo ? undefined : appliedWorkflow}
          workflow={activeWorkflow}
          compareWorkflow={activeCompareWorkflow}
          isCompareView={isCompareView}
          runInstance={runInstance}
          isMultiVariableEnabled={hostOptions.enableMultiVariable}
        >
          <PseudoCommandBarV2
            isCompareView={isCompareView}
            isCompareDemo={isCompareDemo}
            onToggleCompare={handleToggleCompare}
            onToggleCompareDemo={handleToggleCompareDemo}
          />
          <Designer compareActions={compareActions} />
          <CombineInitializeVariableDialog />
          <TriggerDescriptionDialog workflowId={'local'} />
        </BJSWorkflowProvider>
      ) : null}
    </DesignerProvider>
  );
};
