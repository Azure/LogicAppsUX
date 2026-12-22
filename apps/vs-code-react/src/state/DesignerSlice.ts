import type { ApiHubServiceDetails, ConnectionsData, ListDynamicValue } from '@microsoft/logic-apps-shared';
import type { CompleteFileSystemConnectionData, ICallbackUrlResponse, DesignerPanelMetadata } from '@microsoft/vscode-extension-logic-apps';
import type { PayloadAction, Slice } from '@reduxjs/toolkit';
import { createSlice } from '@reduxjs/toolkit';

export interface DesignerState {
  panelMetaData: DesignerPanelMetadata | null;
  connectionData: ConnectionsData;
  baseUrl: string;
  workflowRuntimeBaseUrl: string;
  apiVersion: string;
  apiHubServiceDetails: ApiHubServiceDetails;
  readOnly: boolean;
  isLocal: boolean;
  isMonitoringView: boolean;
  callbackInfo: ICallbackUrlResponse;
  runId: string;
  fileSystemConnections: Record<string, any>;
  iaMapArtifacts: ListDynamicValue[];
  oauthRedirectUrl: string;
  hostVersion: string;
}

const initialState: DesignerState = {
  panelMetaData: null,
  baseUrl: '/url',
  workflowRuntimeBaseUrl: '',
  apiVersion: '2018-11-01',
  connectionData: {},
  apiHubServiceDetails: {
    apiVersion: '2018-07-01-preview',
    baseUrl: '/url',
    subscriptionId: 'subscriptionId',
    resourceGroup: '',
    location: '',
    tenantId: '',
    httpClient: null as any,
  },
  readOnly: false,
  isLocal: true,
  isMonitoringView: false,
  callbackInfo: {
    value: '',
    method: '',
  },
  runId: '',
  fileSystemConnections: {},
  iaMapArtifacts: [],
  oauthRedirectUrl: '',
  hostVersion: '',
};

export const designerSlice: Slice<DesignerState> = createSlice({
  name: 'designer',
  initialState,
  reducers: {
    initializeDesigner: (state, action: PayloadAction<any>) => {
      const {
        panelMetadata,
        connectionData,
        baseUrl,
        apiVersion,
        apiHubServiceDetails,
        readOnly,
        isLocal,
        oauthRedirectUrl,
        isMonitoringView,
        runId,
        hostVersion,
        workflowRuntimeBaseUrl,
      } = action.payload;

      state.panelMetaData = panelMetadata;
      state.connectionData = connectionData;
      state.baseUrl = baseUrl;
      state.workflowRuntimeBaseUrl = workflowRuntimeBaseUrl ?? '';
      state.apiVersion = apiVersion;
      state.apiHubServiceDetails = apiHubServiceDetails;
      state.readOnly = readOnly;
      state.isLocal = isLocal;
      state.isMonitoringView = isMonitoringView;
      state.runId = runId;
      state.oauthRedirectUrl = oauthRedirectUrl;
      state.hostVersion = hostVersion;
    },
    updateRuntimeBaseUrl: (state, action: PayloadAction<string | undefined>) => {
      state.workflowRuntimeBaseUrl = action.payload ?? '';
    },
    updateCallbackUrl: (state, action: PayloadAction<any>) => {
      const { callbackInfo } = action.payload;
      state.callbackInfo = callbackInfo;
    },
    updatePanelMetadata: (
      state,
      action: PayloadAction<{
        panelMetadata: DesignerPanelMetadata;
        connectionData: ConnectionsData;
        apiHubServiceDetails: ApiHubServiceDetails;
      }>
    ) => {
      const { panelMetadata, connectionData, apiHubServiceDetails } = action.payload;
      state.panelMetaData = panelMetadata;
      state.connectionData = connectionData;
      state.apiHubServiceDetails = apiHubServiceDetails;
    },
    updateDesignerAccessToken: (state, action: PayloadAction<string | undefined>) => {
      if (state.panelMetaData) {
        state.panelMetaData = { ...state.panelMetaData, accessToken: action.payload };
      }
    },
    createFileSystemConnection: (state, action: PayloadAction<any>) => {
      const { connectionName, resolve, reject } = action.payload;
      state.fileSystemConnections[connectionName] = { resolveConnection: resolve, rejectConnection: reject };
    },
    updateFileSystemConnection: (state, action: PayloadAction<CompleteFileSystemConnectionData>) => {
      const { connectionName, connection, error } = action.payload;
      if (connection && state.fileSystemConnections[connectionName]) {
        state.fileSystemConnections[connectionName].resolveConnection(connection);
      }
      if (error && state.fileSystemConnections[connectionName]) {
        state.fileSystemConnections[connectionName].rejectConnection({ message: error });
      }
      delete state.fileSystemConnections[connectionName];
    },
    selectRun: (state, action: PayloadAction<string>) => {
      state.runId = action.payload;
      state.isMonitoringView = true;
    },
    acknowledgeRunSelection: (state) => {
      state.runId = '';
    },
    selectRenderedWorkflow: (state, action: PayloadAction<string>) => {
      const selectedWorkflow = state.panelMetaData?.renderedWorkflows?.find((workflow) => workflow.name === action.payload);
      if (!state.panelMetaData || !selectedWorkflow) {
        return;
      }

      state.panelMetaData = {
        ...state.panelMetaData,
        workflowName: selectedWorkflow.name,
        standardApp: {
          name: selectedWorkflow.name,
          definition: selectedWorkflow.definition,
          kind: selectedWorkflow.kind,
          stateful: selectedWorkflow.kind.toLowerCase() === 'stateful',
        },
      };
    },
  },
});

export const {
  initializeDesigner,
  updateRuntimeBaseUrl,
  updateCallbackUrl,
  createFileSystemConnection,
  updateFileSystemConnection,
  updatePanelMetadata,
  updateDesignerAccessToken,
  selectRun,
  acknowledgeRunSelection,
  selectRenderedWorkflow,
} = designerSlice.actions;
