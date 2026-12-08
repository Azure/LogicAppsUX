import type { RootState } from '../../state/store';
import { CustomConnectionParameterEditorService } from './customConnection/customConnectionParameterEditorService';
import { CustomEditorService } from './customEditorService';
import { HttpClient } from './httpClient';
import { PseudoCommandBar } from './pseudoCommandBar';
import { localRunDevData, localSearchDevData } from './localServiceDevData';
import { LocalOperationManifestService, offlineWorkflowOperation } from './localOperationManifestService';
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
} from '@microsoft/logic-apps-designer';
import { useSelector } from 'react-redux';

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
  [offlineWorkflowOperation]
);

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
  const {
    workflowDefinition,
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
  const designerProviderProps = {
    services: {
      connectionService: isConsumption ? connectionServiceConsumption : connectionServiceStandard,
      operationManifestService: isConsumption ? operationManifestServiceConsumption : operationManifestServiceStandard,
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
    showEdgeDrawing,
    suppressDefaultNodeSelectFunctionality: suppressDefaultNodeSelect,
    hostOptions,
  };

  return (
    <DesignerProvider locale={language} options={{ ...designerProviderProps }}>
      {workflowDefinition ? (
        <BJSWorkflowProvider
          workflow={{
            definition: workflowDefinition,
            connectionReferences: connections,
            parameters: parameters,
            kind: workflowKind,
          }}
          runInstance={runInstance}
          isMultiVariableEnabled={hostOptions.enableMultiVariable}
        >
          <PseudoCommandBar />
          <Designer />
          <CombineInitializeVariableDialog />
          <TriggerDescriptionDialog workflowId={'local'} />
        </BJSWorkflowProvider>
      ) : null}
    </DesignerProvider>
  );
};
