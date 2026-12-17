import constants from '../../../../../common/constants';
import { revertCompareCodeFile } from '../../../../../core/actions/bjsworkflow/compare/revertThunks';
import { storeStateToUndoRedoHistory } from '../../../../../core/actions/bjsworkflow/undoRedo';
import { bumpCompareRevertVersion } from '../../../../../core/state/compare/compareSlice';
import {
  useBeforeInputParameters,
  useIsCompareEditable,
  useIsNodeReadOnly,
  useNodeCompareData,
} from '../../../../../core/state/compare/compareSelectors';
import { useConnectorByNodeId, useShowIdentitySelectorQuery } from '../../../../../core/state/connection/connectionSelector';
import { addOrUpdateCustomCode, renameCustomCodeFile } from '../../../../../core/state/customcode/customcodeSlice';
import { useHostOptions } from '../../../../../core/state/designerOptions/designerOptionsSelectors';
import type { NodeInputs, ParameterGroup } from '../../../../../core/state/operation/operationMetadataSlice';
import {
  DynamicLoadStatus,
  ErrorLevel,
  updateAgentParametersInNode,
  updateNodeParameters,
} from '../../../../../core/state/operation/operationMetadataSlice';
import {
  cloneCompareValue,
  findMatchingBeforeParameter,
  getParameterCompareStatus,
  isParameterEffectivelyEmpty,
} from '../../../../../core/utils/compare';
import { useDependencies, useNodesInitialized, useOperationErrorInfo } from '../../../../../core/state/operation/operationSelector';
import { useIsPanelInPinnedViewMode, usePanelLocation } from '../../../../../core/state/panel/panelSelectors';
import {
  useAllowUserToChangeConnection,
  useConnectorName,
  useNodeConnectionName,
  useOperationInfo,
} from '../../../../../core/state/selectors/actionMetadataSelector';
import type { AgentParameterDeclaration, VariableDeclaration } from '../../../../../core/state/tokens/tokensSlice';
import { addAgentParameterToNode, updateAgentParameter, updateVariableInfo } from '../../../../../core/state/tokens/tokensSlice';
import {
  selectEffectiveNodesMetadata,
  selectEffectiveOperations,
  useGetSwitchOrAgentParentId,
  useIsWithinAgenticLoop,
  useNodeMetadata,
  useReplacedIds,
} from '../../../../../core/state/workflow/workflowSelectors';
import { useIsA2AWorkflow } from '../../../../../core/state/designerView/designerViewSelectors';
import type { AppDispatch, RootState } from '../../../../../core/store';
import { getConnectionReference } from '../../../../../core/utils/connectors/connections';
import { isTriggerNode } from '../../../../../core/utils/graph';
import {
  getDisplayValueFromPickerSelectedItem,
  getTypeForTokenFiltering,
  getValueFromPickerSelectedItem,
  loadDynamicTreeItemsForParameter,
  loadDynamicValuesForParameter,
  loadParameterValueFromString,
  ParameterGroupKeys,
  parameterValueToString,
  remapEditorViewModelWithNewIds,
  remapValueSegmentsWithNewIds,
  shouldEncodeParameterValueForOperationBasedOnMetadata,
  shouldUseParameterInGroup,
  updateParameterAndDependencies,
} from '../../../../../core/utils/parameters/helper';
import type { TokenGroup } from '../../../../../core/utils/tokens';
import { createValueSegmentFromToken, getExpressionTokenSections, getOutputTokenSections } from '../../../../../core/utils/tokens';
import { getAvailableVariables } from '../../../../../core/utils/variables';
import { SettingsSection } from '../../../../settings/settingsection';
import type { Settings } from '../../../../settings/settingsection';
import { ConnectionDisplay } from './connectionDisplay';
import { IdentitySelector } from './identityselector';
import { FoundryAgentDetails, buildFoundryPortalUrl, NavigateIcon, useFoundryAgentDetailsStyles } from '@microsoft/designer-ui';
import { ArrowClockwise16Filled, ArrowClockwise16Regular, bundleIcon } from '@fluentui/react-icons';
import {
  Button,
  Divider,
  Dropdown,
  Field,
  Input,
  Link,
  makeStyles,
  MessageBar,
  MessageBarBody,
  Option,
  Spinner,
  Text,
  Textarea,
  tokens,
} from '@fluentui/react-components';
import {
  PanelLocation,
  TokenPicker,
  TokenPickerButtonLocation,
  TokenType,
  convertSegmentsToString,
  convertVariableEditorSegmentsAsSchema,
  createLiteralValueSegment,
  isCustomCodeParameter,
  isInitializeVariableOperation,
  parseSchemaAsVariableEditorSegments,
  toCustomEditorAndOptions,
  type ChangeState,
  type ParameterInfo,
  type ValueSegment,
  type OutputToken,
  type TokenPickerMode,
  type PanelTabFn,
  type PanelTabProps,
  type InitializeVariableProps,
  type NewResourceProps,
} from '@microsoft/designer-ui';
import {
  clone,
  ConnectionService,
  EditorService,
  equals,
  ExtensionProperties,
  getPropertyValue,
  getRecordEntry,
  isNullOrUndefined,
  isRecordNotEmpty,
  AGENT_MSI_REQUIRED_ROLE_DEFINITION_IDS,
  RoleService,
  SUBGRAPH_TYPES,
} from '@microsoft/logic-apps-shared';
import type { Connection, Connector, CreateFoundryAgentOptions, FoundryAgentVersion, OperationInfo } from '@microsoft/logic-apps-shared';
import { getRoleDefinitionsToAssign } from '../../../../../core/queries/role';
import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useIntl } from 'react-intl';
import { useDispatch, useSelector } from 'react-redux';
import { ConnectionInline } from './connectionInline';
import { ConnectionsSubMenu } from './connectionsSubMenu';
import {
  getAvailableModelsForConnection,
  useAvailableModelsForAccount,
  useCognitiveServiceAccountDeploymentsForNode,
  useCognitiveServiceAccountId,
  useFoundryAccountResourceIdForNode,
  useFoundryAgentsForNode,
  useFoundryAgentVersions,
  useFoundryModelsForNode,
  useFoundryProjectEndpointForNode,
  useFoundryProjectResourceIdForNode,
  useCreateFoundryAgent,
} from '../../../connectionsPanel/createConnection/custom/useCognitiveService';
import {
  categorizeConnections,
  extractSystemInstructionsFromMessages,
  getConnectionToAssign,
  getDeploymentIdParameter,
  agentModelTypeParameterKey,
  getFirstDeploymentInfo,
  isAgentConnectorAndAgentModel,
  isAgentConnectorAndAgentServiceModel,
  isAgentConnectorAndDeploymentId,
  isAgentConnectorAndFoundryAgentName,
  reconcilePendingFoundryUpdateOnMessagesRevert,
} from './helpers';
import type { AnyAction, ThunkDispatch } from '@reduxjs/toolkit';
import { createAsyncThunk } from '@reduxjs/toolkit';
import { getConnectionsForConnector } from '../../../../../core/queries/connections';
import { updateNodeConnection } from '../../../../../core/actions/bjsworkflow/connections';
import { removeNodeConnectionData } from '../../../../../core/state/connection/connectionSlice';
import {
  setPendingFoundryUpdate,
  clearPendingFoundryUpdate,
  getPendingFoundryUpdate,
  consumeVersionRefresh,
  needsVersionRefresh,
  setIsWorkflowDirty,
} from '../../../../../core';

// TODO: Add a readonly per settings section/group
export interface ParametersTabProps extends PanelTabProps {
  isTabReadOnly?: boolean;
}

const useParametersTabStyles = makeStyles({
  errorMessageBody: {
    minWidth: 0,
    overflowWrap: 'anywhere',
  },
});

export const ParametersTab: React.FC<ParametersTabProps> = (props) => {
  const { nodeId: selectedNodeId, isTabReadOnly } = props;
  const styles = useParametersTabStyles();
  const nodeMetadata = useNodeMetadata(selectedNodeId);
  const inputs = useSelector((state: RootState) => state.operations.inputParameters[selectedNodeId]);
  const { tokenState, workflowParametersState, workflowState } = useSelector((state: RootState) => ({
    tokenState: state.tokens,
    workflowParametersState: state.workflowParameters,
    workflowState: state.workflow,
  }));
  const isNodeReadOnly = useIsNodeReadOnly(selectedNodeId);
  const nodesInitialized = useNodesInitialized();
  const nodeCompareData = useNodeCompareData(selectedNodeId);
  const isCompareEditable = useIsCompareEditable();
  const beforeNodeInputs = useBeforeInputParameters(selectedNodeId);
  const isRemovedInCompare = nodeCompareData?.status === 'removed';
  const effectiveInputs = isRemovedInCompare && beforeNodeInputs ? beforeNodeInputs : inputs;
  const compareBeforeInputs = nodeCompareData?.status === 'modified' ? beforeNodeInputs : undefined;
  const effectiveReadOnly = Boolean(isNodeReadOnly || isTabReadOnly);

  const connectionName = useNodeConnectionName(selectedNodeId);
  const operationInfo = useOperationInfo(selectedNodeId);
  const nodeType = operationInfo?.type;
  const showConnectionDisplay = useAllowUserToChangeConnection(operationInfo);
  const showIdentitySelector = useShowIdentitySelectorQuery(selectedNodeId);
  const errorInfo = useOperationErrorInfo(selectedNodeId);
  const replacedIds = useReplacedIds();
  const switchOrAgentParentInfo = useGetSwitchOrAgentParentId(selectedNodeId);

  const isPaneInPinnedViewMode = useIsPanelInPinnedViewMode();

  const intl = useIntl();

  const emptyParametersMessage = intl.formatMessage({
    defaultMessage: 'No additional information is needed for this step. You will be able to use the outputs in subsequent steps.',
    id: 'BtL7UI',
    description: 'Message to show when there are no parameters to author in operation.',
  });
  const cannotUpdateConnectionIfPinnedMessage = intl.formatMessage({
    defaultMessage: 'Connections cannot be edited in pinned view. Release the pinned action to make connection changes.',
    id: 'rl9UOO',
    description:
      'Descriptive message to show if the connection for an action cannot be changed or edited due to being shown in dual-pane (pinned action) view.',
  });

  const isLoading = useMemo(() => {
    if (!operationInfo && !nodeMetadata?.subgraphType) {
      return true;
    }
    if (!nodesInitialized) {
      return true;
    }
    if (effectiveInputs?.dynamicLoadStatus === DynamicLoadStatus.LOADING) {
      return true;
    }
    return false;
  }, [effectiveInputs?.dynamicLoadStatus, nodeMetadata?.subgraphType, nodesInitialized, operationInfo]);

  const noVisibleParams = useMemo(() => {
    return (
      !hasParametersToAuthor(effectiveInputs?.parameterGroups ?? {}) &&
      !(compareBeforeInputs && hasParametersToAuthor(compareBeforeInputs.parameterGroups ?? {}))
    );
  }, [compareBeforeInputs, effectiveInputs?.parameterGroups]);
  const showNoParamsMessage = useMemo(() => {
    const haveDynamicInputsError = errorInfo?.level === ErrorLevel.DynamicInputs;
    return noVisibleParams && !haveDynamicInputsError;
  }, [errorInfo?.level, noVisibleParams]);

  if (isLoading) {
    return (
      <div className="msla-loading-container">
        <Spinner size="large" />
      </div>
    );
  }

  const tokenGroup = getOutputTokenSections(
    switchOrAgentParentInfo?.parentId ?? selectedNodeId,
    switchOrAgentParentInfo?.type ?? nodeType,
    tokenState,
    workflowParametersState,
    workflowState,
    replacedIds,
    false
  );
  const expressionGroup = getExpressionTokenSections();

  return (
    <>
      {errorInfo ? (
        <MessageBar
          intent={
            errorInfo.level === ErrorLevel.DynamicInputs || errorInfo.level === ErrorLevel.Default
              ? 'warning'
              : errorInfo.level === ErrorLevel.DynamicOutputs
                ? 'warning'
                : 'error'
          }
          layout="multiline"
        >
          <MessageBarBody className={styles.errorMessageBody} data-automation-id="msla-operation-error-message">
            <Text>{errorInfo.message}</Text>
          </MessageBarBody>
        </MessageBar>
      ) : null}
      {showNoParamsMessage ? (
        <MessageBar layout="multiline">
          <MessageBarBody>
            <Text>{emptyParametersMessage}</Text>
          </MessageBarBody>
        </MessageBar>
      ) : null}
      {Object.keys(effectiveInputs?.parameterGroups ?? {}).map((sectionName) => (
        <div key={sectionName}>
          <ParameterSection
            key={selectedNodeId}
            nodeId={selectedNodeId}
            group={effectiveInputs.parameterGroups[sectionName]}
            beforeNodeInputs={compareBeforeInputs}
            readOnly={effectiveReadOnly}
            isCompareEditable={isCompareEditable}
            tokenGroup={tokenGroup}
            expressionGroup={expressionGroup}
          />
        </div>
      ))}
      {operationInfo && showConnectionDisplay && connectionName.isLoading !== undefined ? (
        <>
          <Divider style={{ padding: '16px 0px' }} />
          <ConnectionDisplay
            connectionName={connectionName.result}
            nodeId={selectedNodeId}
            isLoading={connectionName.isLoading}
            readOnly={effectiveReadOnly || isPaneInPinnedViewMode}
            readOnlyReason={isPaneInPinnedViewMode ? cannotUpdateConnectionIfPinnedMessage : undefined}
            hasError={errorInfo?.level === ErrorLevel.Connection}
          />
        </>
      ) : null}
      {!showIdentitySelector.isLoading && showIdentitySelector.result ? (
        <IdentitySelector nodeId={selectedNodeId} readOnly={effectiveReadOnly} />
      ) : null}
    </>
  );
};

const clearConnectionAndDeploymentModel = (
  dispatch: ThunkDispatch<unknown, unknown, AnyAction>,
  nodeId: string,
  deploymentIdParam: string
): void => {
  dispatch(removeNodeConnectionData({ nodeId }));
  dispatch(
    updateNodeParameters({
      nodeId,
      parameters: [
        {
          groupId: ParameterGroupKeys.DEFAULT,
          parameterId: deploymentIdParam,
          propertiesToUpdate: {
            value: [createLiteralValueSegment('')],
          },
        },
      ],
    })
  );
};

const updateConnectionAndDeployment = async (
  dispatch: ThunkDispatch<unknown, unknown, AnyAction>,
  nodeId: string,
  connector: Connector,
  connection: Connection,
  deploymentIdParamId: string,
  state?: RootState,
  modelType?: string
): Promise<void> => {
  try {
    // Update connection
    dispatch(
      updateNodeConnection({
        nodeId,
        connection,
        connector,
      })
    );

    ConnectionService().setupConnectionIfNeeded(connection);

    // Get deployment info (name + model properties)
    const deploymentInfo = await getFirstDeploymentInfo(connection);
    const deploymentModelName = deploymentInfo?.deploymentName ?? '';

    // Update deployment model parameter
    const parametersToUpdate: Array<{
      groupId: string;
      parameterId: string;
      propertiesToUpdate: { value: any[] };
    }> = [
      {
        groupId: ParameterGroupKeys.DEFAULT,
        parameterId: deploymentIdParamId,
        propertiesToUpdate: {
          value: [createLiteralValueSegment(deploymentModelName)],
        },
      },
    ];

    // Also populate deploymentModelProperties for MicrosoftFoundry
    if (modelType === 'MicrosoftFoundry' && state && deploymentInfo) {
      const parameterGroups = state.operations.inputParameters[nodeId]?.parameterGroups;
      const defaultGroup = parameterGroups?.[ParameterGroupKeys.DEFAULT];
      if (defaultGroup) {
        const modelName = deploymentInfo.modelName;
        let modelFormat = deploymentInfo.modelFormat;
        let modelVersion = deploymentInfo.modelVersion;
        if (!modelFormat || !modelVersion) {
          const availableModels = await getAvailableModelsForConnection(connection);
          const match = availableModels.find((entry: any) => entry?.model?.name === modelName);
          if (!modelFormat) {
            modelFormat = match?.model?.format ?? 'OpenAI';
          }
          if (!modelVersion) {
            modelVersion = match?.model?.version;
          }
        }

        const deploymentModelPropertiesMap: Record<string, string | undefined> = {
          'inputs.$.agentModelSettings.deploymentModelProperties.name': modelName,
          'inputs.$.agentModelSettings.deploymentModelProperties.format': modelFormat,
          'inputs.$.agentModelSettings.deploymentModelProperties.version': modelVersion,
        };

        for (const [key, val] of Object.entries(deploymentModelPropertiesMap)) {
          const param = defaultGroup.parameters.find((p) => p.parameterKey === key);
          if (param && val) {
            parametersToUpdate.push({
              groupId: ParameterGroupKeys.DEFAULT,
              parameterId: param.id,
              propertiesToUpdate: {
                value: [createLiteralValueSegment(val)],
              },
            });
          }
        }
      }
    }

    dispatch(updateNodeParameters({ nodeId, parameters: parametersToUpdate }));
  } catch {
    clearConnectionAndDeploymentModel(dispatch, nodeId, deploymentIdParamId);
  }
};

export const dynamicallyLoadAgentConnection = createAsyncThunk(
  'dynamicallyLoadAgentConnection',
  async (
    { nodeId, connector, modelType }: { nodeId: string; connector: Connector; modelType: string },
    { dispatch, getState }
  ): Promise<void> => {
    // Fetch and categorize connections
    const connections = await getConnectionsForConnector(connector.id);
    const categorizedConnections = categorizeConnections(connections);

    // Validate node parameters
    const deploymentIdParam = getDeploymentIdParameter(getState() as RootState, nodeId);
    if (!deploymentIdParam) {
      return;
    }

    // Find appropriate connection for the model type
    const connectionToAssign = getConnectionToAssign(modelType, categorizedConnections.azureOpenAI, categorizedConnections.foundry);

    if (!connectionToAssign) {
      await clearConnectionAndDeploymentModel(dispatch, nodeId, deploymentIdParam.id);
      return;
    }

    // Update connection and deployment model
    await updateConnectionAndDeployment(
      dispatch,
      nodeId,
      connector,
      connectionToAssign,
      deploymentIdParam.id,
      getState() as RootState,
      modelType
    );
  }
);

// Stable parameter keys for Foundry-managed fields (not locale-dependent)
const FOUNDRY_DEPLOYMENT_KEY = 'inputs.$.deploymentId';
const FOUNDRY_MESSAGES_KEY = 'inputs.$.messages';
const FOUNDRY_AGENT_KEY = 'inputs.$.foundryAgentName';

const EMPTY_PARAM_GROUPS: Record<string, ParameterGroup> = {};
type FoundryRbacStatus = 'idle' | 'checking' | 'assigning' | 'assigned' | 'not-needed' | 'failed';
const RBAC_READY_STATUSES: ReadonlySet<FoundryRbacStatus> = new Set(['assigned', 'not-needed', 'failed']);
const RefreshIcon = bundleIcon(ArrowClockwise16Filled, ArrowClockwise16Regular);

export const ParameterSection = ({
  nodeId,
  group,
  beforeNodeInputs,
  readOnly,
  isCompareEditable,
  tokenGroup,
  expressionGroup,
}: {
  nodeId: string;
  group: ParameterGroup;
  beforeNodeInputs?: NodeInputs;
  readOnly: boolean | undefined;
  isCompareEditable?: boolean;
  tokenGroup: TokenGroup[];
  expressionGroup: TokenGroup[];
}) => {
  const dispatch = useDispatch<AppDispatch>();
  const intl = useIntl();
  const [sectionExpanded, setSectionExpanded] = useState<boolean>(false);
  const isTrigger = useSelector((state: RootState) => isTriggerNode(nodeId, selectEffectiveNodesMetadata(state)));
  const operationInfo = useOperationInfo(nodeId);
  const dependencies = useDependencies(nodeId);

  // Specific for agentic scenarios
  const cognitiveServiceAccountId = useCognitiveServiceAccountId(nodeId, operationInfo?.connectorId);
  const { data: availableModelsForCognitiveServiceAccount } = useAvailableModelsForAccount(cognitiveServiceAccountId);
  const { data: deploymentsForCognitiveServiceAccount, refetch } = useCognitiveServiceAccountDeploymentsForNode(
    nodeId,
    operationInfo?.connectorId
  );
  const foundryProjectEndpoint = useFoundryProjectEndpointForNode(nodeId);
  const foundryProjectResourceId = useFoundryProjectResourceIdForNode(nodeId);
  const foundryAccountResourceId = useFoundryAccountResourceIdForNode(nodeId);

  // Compute isAgentServiceConnection early so we can gate proxy queries behind RBAC completion.
  const earlyParamGroups = useSelector(
    (state: RootState) => state.operations.inputParameters[nodeId]?.parameterGroups ?? EMPTY_PARAM_GROUPS
  );
  const isAgentServiceConnection = useMemo(() => {
    return isAgentConnectorAndAgentServiceModel(operationInfo.connectorId, group.id, earlyParamGroups);
  }, [group.id, earlyParamGroups, operationInfo.connectorId]);

  // Track RBAC assignment status so proxy queries don't fire before roles are assigned.
  const [foundryRbacStatus, setFoundryRbacStatus] = useState<FoundryRbacStatus>('idle');
  const rbacAssignedResourceRef = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (!isAgentServiceConnection || !foundryAccountResourceId) {
      return;
    }
    if (rbacAssignedResourceRef.current === foundryAccountResourceId) {
      return;
    }
    let cancelled = false;
    const targetResourceId = foundryAccountResourceId;
    rbacAssignedResourceRef.current = targetResourceId;
    setFoundryRbacStatus('checking');
    getRoleDefinitionsToAssign(targetResourceId, AGENT_MSI_REQUIRED_ROLE_DEFINITION_IDS)
      .then((rolesToAssign) => {
        if (cancelled || rbacAssignedResourceRef.current !== targetResourceId) {
          return;
        }
        if (rolesToAssign.length === 0) {
          setFoundryRbacStatus('not-needed');
          return;
        }
        setFoundryRbacStatus('assigning');
        return Promise.all(rolesToAssign.map((role) => RoleService().addAppRoleAssignmentForResource(targetResourceId, role.id))).then(
          () => {
            if (!cancelled && rbacAssignedResourceRef.current === targetResourceId) {
              setFoundryRbacStatus('assigned');
            }
          }
        );
      })
      .catch((err) => {
        console.error('Foundry RBAC assignment failed:', err);
        if (!cancelled && rbacAssignedResourceRef.current === targetResourceId) {
          rbacAssignedResourceRef.current = undefined;
          setFoundryRbacStatus('failed');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [isAgentServiceConnection, foundryAccountResourceId]);

  // Foundry proxy queries fire immediately — the query's own retry logic handles auth errors.
  const { data: foundryAgentsForNode, isFetching: foundryAgentsFetching, refetch: refetchFoundryAgents } = useFoundryAgentsForNode(nodeId);
  const { data: foundryModelsForNode, isLoading: foundryModelsLoading } = useFoundryModelsForNode(nodeId);
  const createFoundryAgent = useCreateFoundryAgent(nodeId);
  const [isCreatingNewAgent, setIsCreatingNewAgent] = useState(false);

  // Track whether loading has been ongoing long enough to show a hint (new connections may take a minute for RBAC propagation).
  const [showSlowLoadingHint, setShowSlowLoadingHint] = useState(false);
  const isFoundryLoading = foundryRbacStatus === 'checking' || foundryRbacStatus === 'assigning' || foundryAgentsFetching;
  useEffect(() => {
    if (!isAgentServiceConnection || !isFoundryLoading) {
      setShowSlowLoadingHint(false);
      return;
    }
    const timer = setTimeout(() => setShowSlowLoadingHint(true), 10_000);
    return () => clearTimeout(timer);
  }, [isAgentServiceConnection, isFoundryLoading]);

  // Track the selected Foundry agent and pending edits (restore from module-level store on remount)
  const existingPendingUpdate = getPendingFoundryUpdate(nodeId);
  // Capture in a ref so the version-init effect can read it without re-triggering on every render.
  const existingPendingUpdateRef = useRef(existingPendingUpdate);
  const [pendingFoundryModel, setPendingFoundryModel] = useState<string | undefined>(existingPendingUpdate?.updates?.model);
  const [pendingFoundryInstructions, setPendingFoundryInstructions] = useState<string | undefined>(
    existingPendingUpdate?.updates?.instructions
  );

  const { variables, upstreamNodeIds, operationDefinition, connectionReference, idReplacements, workflowParameters, nodesMetadata } =
    useSelector((state: RootState) => {
      return {
        upstreamNodeIds: getRecordEntry(state.tokens.outputTokens, nodeId)?.upstreamNodeIds,
        variables: state.tokens.variables,
        operationDefinition: getRecordEntry(state.workflow.newlyAddedOperations, nodeId)
          ? undefined
          : getRecordEntry(selectEffectiveOperations(state), nodeId),
        connectionReference: getConnectionReference(state.connections, nodeId),
        idReplacements: state.workflow.idReplacements,
        workflowParameters: state.workflowParameters.definitions,
        nodesMetadata: selectEffectiveNodesMetadata(state),
      };
    });
  const nodeGraphId = getRecordEntry(nodesMetadata, nodeId)?.graphId;
  const isWithinAgenticLoop = useIsWithinAgenticLoop(nodeGraphId);
  const isA2AWorkflow = useIsA2AWorkflow();
  const rootState = useSelector((state: RootState) => state);
  const displayNameResult = useConnectorName(operationInfo);
  const panelLocation = usePanelLocation();
  const connector = useConnectorByNodeId(nodeId);

  const { suppressCastingForSerialize, enableMultiVariable } = useHostOptions();

  const [tokenMapping, setTokenMapping] = useState<Record<string, ValueSegment>>({});

  const nodeInputs = useMemo(
    () => rootState.operations.inputParameters[nodeId] ?? { parameterGroups: {} },
    [nodeId, rootState.operations.inputParameters]
  );

  // Detect if the node already has a foundryAgentName but agentModelType hasn't been populated yet.
  // This avoids flashing the generic agent UI while the connection type is still resolving.
  // Only applies when agentModelType is truly empty (not yet loaded); if it's set to a
  // non-Foundry value (e.g. after switching connections) this must return false.
  const isFoundryAgentPending = useMemo(() => {
    if (isAgentServiceConnection) {
      return false;
    }
    const agentModelType = findFoundryParam(nodeInputs.parameterGroups, group.id, agentModelTypeParameterKey)?.value?.[0]?.value;
    if (agentModelType) {
      return false;
    }
    return !!findFoundryParam(nodeInputs.parameterGroups, group.id, 'inputs.$.foundryAgentName')?.value?.[0]?.value;
  }, [isAgentServiceConnection, nodeInputs.parameterGroups, group.id]);

  // Derive the currently selected Foundry agent from parameter values
  const selectedFoundryAgent = useMemo(() => {
    if (!isAgentServiceConnection || !foundryAgentsForNode?.length) {
      return undefined;
    }
    const agentName = findFoundryParam(nodeInputs.parameterGroups, group.id, 'inputs.$.foundryAgentName')?.value?.[0]?.value;
    if (!agentName) {
      return undefined;
    }
    return foundryAgentsForNode.find((a) => a.name === agentName || a.id === agentName);
  }, [isAgentServiceConnection, foundryAgentsForNode, nodeInputs.parameterGroups, group.id]);

  // Fetch versions for the selected Foundry agent
  const { data: foundryVersions, isLoading: foundryVersionsLoading } = useFoundryAgentVersions(nodeId, selectedFoundryAgent?.id);
  const [selectedFoundryVersion, setSelectedFoundryVersion] = useState<string | undefined>(existingPendingUpdate?.selectedVersion);

  // Flag set by the agent-switch reset effect to force effectiveFoundryVersion to
  // ignore stale selectedFoundryVersion/storedVersion during the transition render.
  const agentSwitchPendingRef = useRef(false);

  // Derive the effective version: explicit selection > stored param > latest available.
  // foundryVersionName stores the version name (e.g. "v7") for the backend.
  // The UI state (selectedFoundryVersion) uses the version number (e.g. "7") for dropdown matching.
  const effectiveFoundryVersion = useMemo(() => {
    if (agentSwitchPendingRef.current) {
      // Agent just switched — ignore stale selections, wait for new versions to load
      if (foundryVersions?.length) {
        return String(foundryVersions[0].version);
      }
      return undefined;
    }
    if (selectedFoundryVersion && foundryVersions?.some((v) => String(v.version) === selectedFoundryVersion)) {
      return selectedFoundryVersion;
    }
    if (foundryVersions?.length) {
      const storedVersionName = findFoundryParam(nodeInputs.parameterGroups, group.id, 'inputs.$.foundryVersionName')?.value?.[0]?.value;
      if (storedVersionName) {
        const match = foundryVersions.find((v) => `v${v.version}` === storedVersionName);
        if (match) {
          return String(match.version);
        }
      }
      return String(foundryVersions[0].version);
    }
    return undefined;
  }, [selectedFoundryVersion, foundryVersions, nodeInputs.parameterGroups, group.id]);

  // Persist the derived version into state AND sync to workflow parameters on initial load
  // or after an agent switch (hasInitializedVersion is reset when the agent changes).
  // Skip instructions sync when pending edits exist (restored from module store after panel reopen).
  const hasInitializedVersion = useRef(false);
  useEffect(() => {
    if (readOnly || !effectiveFoundryVersion || hasInitializedVersion.current) {
      return;
    }
    hasInitializedVersion.current = true;
    // Clear the agent-switch flag now that we've initialized with the correct version
    agentSwitchPendingRef.current = false;

    // Only overwrite selectedFoundryVersion if we don't already have a restored pending version
    if (!existingPendingUpdateRef.current?.selectedVersion) {
      setSelectedFoundryVersion(effectiveFoundryVersion);
    }

    // Write version name (e.g. "v7") to workflow parameter for the backend
    const versionParam = findFoundryParam(nodeInputs.parameterGroups, group.id, 'inputs.$.foundryVersionName');
    const selectedVersionData = foundryVersions?.find((v) => String(v.version) === effectiveFoundryVersion);
    if (versionParam && selectedVersionData) {
      dispatchParamUpdate(dispatch, nodeId, group.id, versionParam, `v${selectedVersionData.version}`);
    }

    // Sync model and instructions from the selected version to local state.
    // Skip only when the user has pending edits from a prior session (panel reopen).
    const hasPendingEdits =
      existingPendingUpdateRef.current?.updates?.model !== undefined ||
      existingPendingUpdateRef.current?.updates?.instructions !== undefined;
    if (!hasPendingEdits) {
      const model = selectedVersionData?.definition?.model;
      const instructions = selectedVersionData?.definition?.instructions ?? selectedFoundryAgent?.instructions;

      if (model) {
        setPendingFoundryModel(model);
        const deploymentParam = findFoundryParam(nodeInputs.parameterGroups, group.id, 'inputs.$.deploymentId');
        if (deploymentParam) {
          dispatchParamUpdate(dispatch, nodeId, group.id, deploymentParam, model);
        }
      }

      if (instructions) {
        setPendingFoundryInstructions(instructions);
        const messagesParam = findFoundryParam(nodeInputs.parameterGroups, group.id, 'inputs.$.messages');
        if (messagesParam) {
          const currentValue = convertSegmentsToString(messagesParam.value ?? []);
          const newMessagesJson = buildMessagesWithSystemInstructions(currentValue, instructions);
          dispatchParamUpdate(dispatch, nodeId, group.id, messagesParam, newMessagesJson);
        }
      }
    }
  }, [readOnly, effectiveFoundryVersion, foundryVersions, selectedFoundryAgent, nodeInputs.parameterGroups, group.id, nodeId, dispatch]);

  // After a save, Foundry creates a new version — auto-select it
  useEffect(() => {
    if (readOnly) {
      return;
    }
    if (foundryVersions?.length && needsVersionRefresh(nodeId)) {
      // Always consume the flag to prevent leaks (even if version didn't change)
      consumeVersionRefresh(nodeId);

      const latestVersion = String(foundryVersions[0].version);
      if (latestVersion !== selectedFoundryVersion) {
        setSelectedFoundryVersion(latestVersion);
        const versionParam = findFoundryParam(nodeInputs.parameterGroups, group.id, 'inputs.$.foundryVersionName');
        if (versionParam) {
          dispatchParamUpdate(dispatch, nodeId, group.id, versionParam, `v${foundryVersions[0].version}`);
        }
      }
    }
  }, [readOnly, foundryVersions, nodeInputs.parameterGroups, group.id, nodeId, dispatch, selectedFoundryVersion]);

  // Reset pending overrides when the user switches to a different agent (not on initial load).
  // On remount, selectedFoundryAgent?.id goes undefined → actual ID as React Query resolves;
  // that transition must NOT clear the pending edits we just restored from the module store.
  // Track the raw foundryAgentName parameter value to reliably detect agent switches,
  // since selectedFoundryAgent depends on the React Query agents list loading.
  const rawFoundryAgentName = useMemo(
    () => findFoundryParam(nodeInputs.parameterGroups, group.id, 'inputs.$.foundryAgentName')?.value?.[0]?.value as string | undefined,
    [nodeInputs.parameterGroups, group.id]
  );
  const prevRawAgentNameRef = useRef<string | undefined>(rawFoundryAgentName);
  useEffect(() => {
    if (readOnly || !isAgentServiceConnection) {
      prevRawAgentNameRef.current = rawFoundryAgentName;
      return;
    }
    const prevId = prevRawAgentNameRef.current;
    prevRawAgentNameRef.current = rawFoundryAgentName;

    // Only clear when the agent param truly changes from one name to another
    if (prevId && rawFoundryAgentName && prevId !== rawFoundryAgentName) {
      setPendingFoundryModel(undefined);
      setPendingFoundryInstructions(undefined);
      setSelectedFoundryVersion(undefined);
      clearPendingFoundryUpdate(nodeId);
      // Allow the version-init effect to run again for the new agent's versions
      hasInitializedVersion.current = false;
      // Signal effectiveFoundryVersion to ignore stale state during the transition
      agentSwitchPendingRef.current = true;

      // Clear the stored version parameter so effectiveFoundryVersion
      // falls through to the latest version for the new agent.
      const versionParam = findFoundryParam(nodeInputs.parameterGroups, group.id, 'inputs.$.foundryVersionName');
      if (versionParam) {
        dispatchParamUpdate(dispatch, nodeId, group.id, versionParam, '');
      }
    }
  }, [readOnly, isAgentServiceConnection, rawFoundryAgentName, nodeId, nodeInputs.parameterGroups, group.id, dispatch]);

  // Sync pending Foundry changes to the update store for save-time flushing
  const handleFoundryModelChange = useCallback(
    (modelId: string) => {
      if (readOnly) {
        return;
      }
      setPendingFoundryModel(modelId);
      dispatch(setIsWorkflowDirty(true));
      if (foundryProjectEndpoint && selectedFoundryAgent) {
        setPendingFoundryUpdate(nodeId, {
          projectEndpoint: foundryProjectEndpoint,
          agentId: selectedFoundryAgent.id,
          updates: { model: modelId, instructions: pendingFoundryInstructions ?? selectedFoundryAgent.instructions ?? undefined },
          selectedVersion: selectedFoundryVersion,
        });
      }
      // Sync deploymentId parameter so the serialized workflow includes the model
      const deploymentParam = findFoundryParam(nodeInputs.parameterGroups, group.id, 'inputs.$.deploymentId');
      if (deploymentParam) {
        dispatchParamUpdate(dispatch, nodeId, group.id, deploymentParam, modelId);
      }
    },
    [
      readOnly,
      foundryProjectEndpoint,
      selectedFoundryAgent,
      nodeId,
      pendingFoundryInstructions,
      selectedFoundryVersion,
      nodeInputs.parameterGroups,
      group.id,
      dispatch,
    ]
  );

  const handleFoundryInstructionsChange = useCallback(
    (instructions: string) => {
      if (readOnly) {
        return;
      }
      setPendingFoundryInstructions(instructions);
      dispatch(setIsWorkflowDirty(true));
      if (foundryProjectEndpoint && selectedFoundryAgent) {
        setPendingFoundryUpdate(nodeId, {
          projectEndpoint: foundryProjectEndpoint,
          agentId: selectedFoundryAgent.id,
          updates: { model: pendingFoundryModel ?? selectedFoundryAgent.model, instructions },
          selectedVersion: selectedFoundryVersion,
        });
      }
      // Sync system instructions to the messages parameter so the workflow definition stays in sync
      const messagesParam = findFoundryParam(nodeInputs.parameterGroups, group.id, 'inputs.$.messages');
      if (messagesParam) {
        const currentValue = convertSegmentsToString(messagesParam.value ?? []);
        const newMessagesJson = buildMessagesWithSystemInstructions(currentValue, instructions);
        dispatchParamUpdate(dispatch, nodeId, group.id, messagesParam, newMessagesJson);
      }
    },
    [
      readOnly,
      foundryProjectEndpoint,
      selectedFoundryAgent,
      nodeId,
      pendingFoundryModel,
      selectedFoundryVersion,
      nodeInputs.parameterGroups,
      group.id,
      dispatch,
    ]
  );

  // Sync deploymentId and foundryAgentName when the selected Foundry agent changes
  const prevFoundryAgentIdRef = useRef<string | undefined>(selectedFoundryAgent?.id);
  useEffect(() => {
    if (readOnly || !selectedFoundryAgent || selectedFoundryAgent.id === prevFoundryAgentIdRef.current) {
      prevFoundryAgentIdRef.current = selectedFoundryAgent?.id;
      return;
    }
    prevFoundryAgentIdRef.current = selectedFoundryAgent.id;

    const deploymentParam = findFoundryParam(nodeInputs.parameterGroups, group.id, 'inputs.$.deploymentId');
    if (deploymentParam) {
      const modelValue = pendingFoundryModel ?? selectedFoundryAgent.model;
      dispatchParamUpdate(dispatch, nodeId, group.id, deploymentParam, modelValue);
    }

    // Sync foundryAgentName so the serialized workflow always has the correct agent name
    const nameParam = findFoundryParam(nodeInputs.parameterGroups, group.id, 'inputs.$.foundryAgentName');
    if (nameParam) {
      dispatchParamUpdate(dispatch, nodeId, group.id, nameParam, selectedFoundryAgent.name ?? selectedFoundryAgent.id);
    }
  }, [readOnly, selectedFoundryAgent, pendingFoundryModel, nodeInputs.parameterGroups, group.id, nodeId, dispatch]);

  // Handle version selection — update model/instructions to match the selected version
  const handleFoundryVersionChange = useCallback(
    (version: FoundryAgentVersion) => {
      if (readOnly) {
        return;
      }
      setSelectedFoundryVersion(version.version);
      dispatch(setIsWorkflowDirty(true));

      const model = version.definition?.model;
      const instructions = version.definition?.instructions;

      // Update pending model/instructions to reflect the selected version
      if (model) {
        setPendingFoundryModel(model);
      }
      if (instructions !== undefined) {
        setPendingFoundryInstructions(instructions);
      }

      // Persist version + model/instructions to the module-level store so edits survive panel close/reopen
      if (foundryProjectEndpoint && selectedFoundryAgent) {
        setPendingFoundryUpdate(nodeId, {
          projectEndpoint: foundryProjectEndpoint,
          agentId: selectedFoundryAgent.id,
          updates: {
            model: model ?? pendingFoundryModel ?? selectedFoundryAgent.model,
            instructions: instructions ?? pendingFoundryInstructions ?? selectedFoundryAgent.instructions ?? undefined,
          },
          selectedVersion: version.version,
        });
      }

      // Sync version name (e.g. "v7") to workflow parameter
      const versionParam = findFoundryParam(nodeInputs.parameterGroups, group.id, 'inputs.$.foundryVersionName');
      if (versionParam) {
        dispatchParamUpdate(dispatch, nodeId, group.id, versionParam, `v${version.version}`);
      }

      // Sync deploymentId to the version's model
      if (model) {
        const deploymentParam = findFoundryParam(nodeInputs.parameterGroups, group.id, 'inputs.$.deploymentId');
        if (deploymentParam) {
          dispatchParamUpdate(dispatch, nodeId, group.id, deploymentParam, model);
        }
      }
    },
    [
      readOnly,
      nodeInputs.parameterGroups,
      group.id,
      dispatch,
      nodeId,
      foundryProjectEndpoint,
      selectedFoundryAgent,
      pendingFoundryModel,
      pendingFoundryInstructions,
    ]
  );

  const addFoundryDependentUpdates = useCallback((_currentDependencies: typeof dependencies, _parameterId: string) => {
    // foundryVersionName is written by the version init effect after
    // versions load — no eager default needed here.
  }, []);

  const handleCreateFoundryAgent = useCallback(
    async (options: CreateFoundryAgentOptions) => {
      if (readOnly) {
        return;
      }
      const newAgent = await createFoundryAgent.mutateAsync(options);
      const foundryAgentParam = findFoundryParam(nodeInputs.parameterGroups, group.id, 'inputs.$.foundryAgentName');

      if (foundryAgentParam) {
        const updatedDependencies = clone(dependencies);
        addFoundryDependentUpdates(updatedDependencies, foundryAgentParam.id);

        dispatch(
          updateParameterAndDependencies({
            nodeId,
            groupId: group.id,
            parameterId: foundryAgentParam.id,
            properties: { value: [createLiteralValueSegment(newAgent.name ?? newAgent.id)] },
            isTrigger,
            operationInfo,
            connectionReference,
            nodeInputs,
            dependencies: updatedDependencies,
            operationDefinition,
          })
        );
      }

      return newAgent;
    },
    [
      readOnly,
      createFoundryAgent,
      nodeInputs,
      group.id,
      dependencies,
      addFoundryDependentUpdates,
      dispatch,
      nodeId,
      isTrigger,
      operationInfo,
      connectionReference,
      operationDefinition,
    ]
  );

  const onValueChange = useCallback(
    (id: string, newState: ChangeState, skipStateSave?: boolean) => {
      const { value, viewModel } = newState;
      const parameterGroup = nodeInputs.parameterGroups[group.id];
      const parameter = parameterGroup.parameters.find((param: any) => param.id === id);
      const updatedDependencies = clone(dependencies);

      const propertiesToUpdate: Partial<ParameterInfo> = {
        value,
        preservedValue: undefined,
        ...(viewModel && { editorViewModel: viewModel }),
      };

      // Handle Initialize Variable operation
      if (isInitializeVariableOperation(operationInfo)) {
        const variables = viewModel?.variables as InitializeVariableProps[] | undefined;
        if (variables?.length) {
          dispatch(
            updateVariableInfo({
              id: nodeId,
              variables: variables.map(({ name, type }) => ({
                name: name[0]?.value,
                type: type[0]?.value,
              })),
            })
          );
        }
      }

      // Handle Agent Condition subgraph
      const nodeMetadataInfo = getRecordEntry(nodesMetadata, nodeId);

      if (nodeMetadataInfo?.subgraphType === SUBGRAPH_TYPES.AGENT_CONDITION && nodeMetadataInfo?.parentNodeId) {
        const agentParameters = (viewModel?.variables ?? []) as InitializeVariableProps[];

        const agentParameterMap: Record<string, AgentParameterDeclaration> = Object.fromEntries(
          agentParameters.map(({ name, type, description }) => [
            name?.[0]?.value,
            {
              name: name?.[0]?.value,
              type: type?.[0]?.value,
              description: convertSegmentsToString(description ?? []),
            },
          ])
        );

        dispatch(
          updateAgentParameter({
            id: nodeId,
            agent: nodeMetadataInfo.parentNodeId,
            agentParameter: agentParameterMap,
          })
        );

        const agentParameterUpdates = agentParameters
          .map(({ name, type, description }) => {
            const paramName = name?.[0]?.value;
            if (!paramName) {
              return null;
            }

            return {
              name: paramName,
              type: type?.[0]?.value ?? '',
              description: convertSegmentsToString(description ?? []),
            };
          })
          .filter(Boolean) as Array<{
          name: string;
          type: string;
          description: string;
        }>;

        dispatch(updateAgentParametersInNode(agentParameterUpdates));
      }

      // Handle custom code parameters
      if (parameter && isCustomCodeParameter(parameter)) {
        const { fileData, fileExtension, fileName } = viewModel.customCodeData;
        dispatch(addOrUpdateCustomCode({ nodeId, fileData, fileExtension, fileName }));
      }

      if (isAgentConnectorAndAgentModel(operationInfo.connectorId ?? '', parameter?.parameterName ?? '')) {
        const newValue = value.length > 0 ? value[0].value : undefined;
        const oldValue = parameter?.value && parameter.value.length > 0 ? parameter.value[0].value : undefined;
        if (!isNullOrUndefined(newValue) && !isNullOrUndefined(oldValue) && newValue !== oldValue && !isNullOrUndefined(connector)) {
          dispatch(dynamicallyLoadAgentConnection({ nodeId, connector, modelType: newValue }));
        }
      }

      const isAgentDeployment = isAgentConnectorAndDeploymentId(operationInfo.connectorId ?? '', parameter?.parameterName ?? '');

      // Shared helper for building dependent parameter update entries
      const buildDependentParam = (key: string, val?: string) => {
        const targetParam = parameterGroup.parameters.find((param) => equals(key, param.parameterKey, true));
        const resolvedValue = val ?? targetParam?.schema?.default;
        if (!resolvedValue) {
          return undefined;
        }
        return {
          definition: targetParam?.schema,
          dependencyType: 'AgentSchema' as const,
          dependentParameters: { [id]: { isValid: true } },
          parameter: {
            key,
            name: targetParam?.parameterName ?? '',
            type: targetParam?.type ?? '',
            value: [createLiteralValueSegment(resolvedValue)],
          },
        };
      };

      if (isAgentDeployment) {
        const selectedModelId = value?.length ? value[0]?.value : undefined;

        if (selectedModelId) {
          // Look up the deployment from the API response (deployment.name = deploymentId, deployment.properties.model.name = modelId)
          const deploymentInfo = deploymentsForCognitiveServiceAccount?.find((deployment: any) => deployment.name === selectedModelId);

          const modelName = deploymentInfo?.properties?.model?.name;
          let modelFormat = deploymentInfo?.properties?.model?.format;
          let modelVersion = deploymentInfo?.properties?.model?.version;

          // For MicrosoftFoundry, format and version are not in the ARM response — fill from the account's model catalog
          if (!modelFormat || !modelVersion) {
            const match = availableModelsForCognitiveServiceAccount?.find((entry: any) => entry?.model?.name === modelName);
            if (!modelFormat) {
              modelFormat = match?.model?.format ?? 'OpenAI';
            }
            if (!modelVersion) {
              modelVersion = match?.model?.version;
            }
          }

          updatedDependencies.inputs ??= {};

          const agentDeploymentKeys = [
            {
              key: 'inputs.$.agentModelSettings.deploymentModelProperties.name',
              default: modelName,
            },
            {
              key: 'inputs.$.agentModelSettings.deploymentModelProperties.format',
              default: modelFormat,
            },
            {
              key: 'inputs.$.agentModelSettings.deploymentModelProperties.version',
              default: modelVersion,
            },
          ];

          for (const { key, default: defaultValue } of agentDeploymentKeys) {
            const dependency = buildDependentParam(key, defaultValue);
            if (dependency) {
              updatedDependencies.inputs[key] = dependency;
            }
          }
        }
      }

      // foundryVersionName is written by the version init effect after
      // versions load — no eager default needed here.

      // Final dispatch to update parameter and dependencies
      dispatch(
        updateParameterAndDependencies({
          nodeId,
          groupId: group.id,
          parameterId: id,
          properties: propertiesToUpdate,
          isTrigger,
          operationInfo,
          connectionReference,
          nodeInputs,
          dependencies: updatedDependencies,
          operationDefinition,
          skipStateSave,
        })
      );
    },
    [
      nodeInputs,
      group.id,
      dependencies,
      operationInfo,
      nodesMetadata,
      nodeId,
      dispatch,
      isTrigger,
      connectionReference,
      operationDefinition,
      connector,
      deploymentsForCognitiveServiceAccount,
      availableModelsForCognitiveServiceAccount,
      foundryAgentsForNode,
    ]
  );

  const onComboboxMenuOpen = (parameter: ParameterInfo): void => {
    if (parameter.dynamicData?.status === DynamicLoadStatus.FAILED || parameter.dynamicData?.status === DynamicLoadStatus.NOTSTARTED) {
      loadDynamicValuesForParameter(
        nodeId,
        group.id,
        parameter.id,
        operationInfo,
        connectionReference,
        nodeInputs,
        dependencies,
        true /* showErrorWhenNotReady */,
        dispatch,
        idReplacements,
        workflowParameters
      );
    }
  };

  const fileNameChange = useCallback(
    (originalFileName: string, fileName: string): void => {
      dispatch(
        renameCustomCodeFile({
          newFileName: fileName,
          oldFileName: originalFileName,
        })
      );
    },
    [dispatch]
  );

  const getPickerCallbacks = (parameter: ParameterInfo) => ({
    getFileSourceName: (): string => {
      return displayNameResult.result;
    },
    getDisplayValueFromSelectedItem: (selectedItem: any) => getDisplayValueFromPickerSelectedItem(selectedItem, parameter, dependencies),
    getValueFromSelectedItem: (selectedItem: any) => getValueFromPickerSelectedItem(selectedItem, parameter, dependencies),
    onFolderNavigation: (selectedItem: any | undefined): void => {
      loadDynamicTreeItemsForParameter(
        nodeId,
        group.id,
        parameter.id,
        selectedItem,
        operationInfo,
        connectionReference,
        nodeInputs,
        dependencies,
        true /* showErrorWhenNotReady */,
        dispatch,
        idReplacements,
        workflowParameters
      );
    },
  });

  const getValueSegmentFromToken = useCallback(
    async (
      parameterId: string,
      token: OutputToken,
      addImplicitForeachIfNeeded: boolean,
      addLatestActionName: boolean
    ): Promise<ValueSegment> => {
      return createValueSegmentFromToken(nodeId, parameterId, token, addImplicitForeachIfNeeded, addLatestActionName, rootState, dispatch);
    },
    [dispatch, nodeId, rootState]
  );

  const showAgentParameterButton = useMemo(() => {
    let nodeGraphId = getRecordEntry(nodesMetadata, nodeId)?.graphId;

    while (nodeGraphId) {
      const nodeMetadata = getRecordEntry(nodesMetadata, nodeGraphId);
      if (!nodeMetadata) {
        return undefined;
      }

      const isAgentCondition = nodeMetadata.subgraphType === SUBGRAPH_TYPES.AGENT_CONDITION;
      if (isAgentCondition) {
        break;
      }

      nodeGraphId = nodeMetadata.graphId;
    }
    return !!nodeGraphId;
  }, [nodesMetadata, nodeId]);

  const createOrUpdateAgentParameter = (name: string, type: string, description: string, isUpdating?: boolean) => {
    let nodeGraphId = getRecordEntry(nodesMetadata, nodeId)?.graphId;

    while (nodeGraphId) {
      const nodeMetadata = getRecordEntry(nodesMetadata, nodeGraphId);
      if (!nodeMetadata) {
        return undefined;
      }

      const isAgentCondition = nodeMetadata.subgraphType === SUBGRAPH_TYPES.AGENT_CONDITION;
      if (isAgentCondition) {
        break;
      }

      nodeGraphId = nodeMetadata.graphId;
    }

    if (!nodeGraphId) {
      return undefined;
    }

    const upstreamAgentNodeId = getRecordEntry(nodesMetadata, nodeGraphId)?.parentNodeId;
    if (!upstreamAgentNodeId) {
      return undefined;
    }
    dispatch(
      addAgentParameterToNode({
        conditionId: nodeGraphId,
        agentId: upstreamAgentNodeId,
        agentParameter: { name, type, description },
      })
    );

    const conditionParameter = rootState.operations.inputParameters[nodeGraphId].parameterGroups[
      ParameterGroupKeys.DEFAULT
    ].parameters.find((param: any) => param.parameterName === 'agentParameterSchema');
    if (!conditionParameter?.id) {
      return;
    }
    const previousToolValue = parseSchemaAsVariableEditorSegments(conditionParameter.value) ?? [];
    previousToolValue.push({
      name: [createLiteralValueSegment(name)],
      type: [createLiteralValueSegment(type)],
      description: [createLiteralValueSegment(description)],
      value: [],
    });

    const newToolValue = convertVariableEditorSegmentsAsSchema(previousToolValue);

    dispatch(
      updateNodeParameters({
        nodeId: nodeGraphId,
        parameters: [
          {
            groupId: ParameterGroupKeys.DEFAULT,
            parameterId: conditionParameter.id,
            propertiesToUpdate: {
              value: newToolValue,
              preservedValue: undefined,
            },
          },
        ],
      })
    );

    if (isUpdating) {
      dispatch(updateAgentParametersInNode([{ name, type, description }]));
    }

    return undefined;
  };

  const getTokenPicker = (
    parameter: ParameterInfo,
    editorId: string,
    labelId: string,
    tokenPickerMode?: TokenPickerMode,
    editorType?: string,
    isCodeEditor?: boolean,
    tokenClickedCallback?: (token: ValueSegment) => void
  ): JSX.Element => {
    const parameterType = editorType ?? parameter?.type;
    const supportedTypes: string[] = getPropertyValue(constants.TOKENS, getTypeForTokenFiltering(parameterType));

    const filteredTokenGroup = tokenGroup.map((group) => ({
      ...group,
      tokens: group.tokens.filter((token: OutputToken) => {
        if (isCodeEditor) {
          return !(
            token.outputInfo.type === TokenType.VARIABLE ||
            token.outputInfo.type === TokenType.PARAMETER ||
            token.outputInfo.type === TokenType.AGENTPARAMETER ||
            token.outputInfo.arrayDetails ||
            token.key === constants.UNTIL_CURRENT_ITERATION_INDEX_KEY ||
            token.key === constants.FOREACH_CURRENT_ITEM_KEY
          );
        }
        return supportedTypes.some((supportedType) => {
          return !Array.isArray(token.type) && equals(supportedType, token.type);
        });
      }),
    }));

    return (
      <TokenPicker
        editorId={editorId}
        labelId={labelId}
        tokenGroup={tokenGroup}
        filteredTokenGroup={filteredTokenGroup}
        expressionGroup={expressionGroup}
        initialMode={tokenPickerMode}
        getValueSegmentFromToken={(token: OutputToken, addImplicitForeach: boolean) =>
          getValueSegmentFromToken(parameter.id, token, addImplicitForeach, !!isCodeEditor)
        }
        valueType={parameterType}
        parameter={parameter}
        tokenClickedCallback={tokenClickedCallback}
        createOrUpdateAgentParameter={createOrUpdateAgentParameter}
      />
    );
  };

  const refetchAndSetDeploymentForCognitiveServiceAccount = useCallback(
    (name?: string) => {
      if (name) {
        refetch();
        // TODO: Set default value for the deployment
      }
    },
    [refetch]
  );

  useEffect(() => {
    const callback = async () => {
      const mapping: Record<string, ValueSegment> = {};
      for (const group of tokenGroup) {
        for (const token of group.tokens) {
          if (!token.value) {
            continue;
          }

          mapping[token.value] = await getValueSegmentFromToken(nodeId, token, false, false);
        }
      }
      setTokenMapping(mapping);
    };

    callback();
  }, [getValueSegmentFromToken, nodeId, tokenGroup]);

  const onExpandSection = (sectionName: string) => {
    if (sectionName) {
      setSectionExpanded(!sectionExpanded);
    }
  };

  const currentAgentModelType = findFoundryParam(nodeInputs.parameterGroups, group.id, agentModelTypeParameterKey)?.value?.[0]?.value as
    | string
    | undefined;

  const buildSettingTokenFieldProp = (param: ParameterInfo, forceReadOnly?: boolean, forceVisible?: boolean) => {
    const {
      id,
      label,
      value,
      required,
      showTokens,
      placeholder,
      helpText,
      editorViewModel,
      dynamicData,
      conditionalVisibility,
      validationErrors,
      parameterKey,
      agentUrlMetadata,
    } = param;

    const remappedEditorViewModel = isRecordNotEmpty(idReplacements)
      ? remapEditorViewModelWithNewIds(editorViewModel, idReplacements)
      : editorViewModel;

    const paramSubset = {
      id,
      label,
      required,
      showTokens,
      placeholder,
      helpText,
      editorViewModel: remappedEditorViewModel,
      conditionalVisibility: forceVisible && conditionalVisibility === false ? true : conditionalVisibility,
      parameterKey,
      agentUrlMetadata,
    };

    const { editor, editorOptions } = getEditorAndOptions(
      operationInfo,
      param,
      upstreamNodeIds ?? [],
      variables,
      deploymentsForCognitiveServiceAccount ?? [],
      isA2AWorkflow,
      foundryAgentsForNode ?? []
    );

    const createNewResourceEditorProps = getCustomEditorForNewResource(
      operationInfo,
      param,
      cognitiveServiceAccountId,
      refetchAndSetDeploymentForCognitiveServiceAccount,
      currentAgentModelType
    );

    const { value: remappedValues } = isRecordNotEmpty(idReplacements) ? remapValueSegmentsWithNewIds(value, idReplacements) : { value };

    const isCodeEditor = editor?.toLowerCase() === constants.EDITOR.CODE;

    const { subMenu, subComponent } = getConnectionElements(param);
    const effectiveFieldReadOnly = Boolean(forceReadOnly || readOnly);
    return {
      ...paramSubset,
      readOnly: effectiveFieldReadOnly || editorOptions?.readOnly,
      value: remappedValues,
      editor,
      editorOptions,
      tokenEditor: true as const,
      isDynamic: dynamicData !== undefined,
      isLoading:
        dynamicData?.status === DynamicLoadStatus.LOADING ||
        (isAgentConnectorAndFoundryAgentName(operationInfo.connectorId ?? '', param.parameterName ?? '') && !foundryAgentsForNode),
      errorDetails: dynamicData?.error ? { message: dynamicData.error.message } : undefined,
      validationErrors: effectiveFieldReadOnly ? undefined : validationErrors,
      tokenMapping,
      loadParameterValueFromString,
      onValueChange: effectiveFieldReadOnly
        ? () => undefined
        : (newState: ChangeState, skipStateSave?: boolean) => onValueChange(id, newState, skipStateSave),
      onComboboxMenuOpen: effectiveFieldReadOnly ? undefined : () => onComboboxMenuOpen(param),
      onFileNameChange: effectiveFieldReadOnly ? undefined : fileNameChange,
      pickerCallbacks: getPickerCallbacks(param),
      tokenpickerButtonProps: {
        location: panelLocation === PanelLocation.Left ? TokenPickerButtonLocation.Right : TokenPickerButtonLocation.Left,
        hideButtonOptions: {
          hideDynamicContent: isAgentServiceConnection,
          hideExpression: isAgentServiceConnection,
        },
      },
      agentParameterButtonProps: { showAgentParameterButton },
      hostOptions: {
        suppressCastingForSerialize,
        isMultiVariableEnabled: enableMultiVariable,
      },
      onCastParameter: (value: ValueSegment[], type?: string, format?: string, suppressCasting?: boolean) =>
        parameterValueToString(
          {
            value,
            type: type ?? 'string',
            info: { format },
            suppressCasting,
          } as ParameterInfo,
          false,
          idReplacements,
          shouldEncodeParameterValueForOperationBasedOnMetadata(operationInfo)
        ) ?? '',
      getTokenPicker: (
        editorId: string,
        labelId: string,
        tokenPickerMode?: TokenPickerMode,
        editorType?: string,
        tokenClickedCallback?: (token: ValueSegment) => void
      ) => getTokenPicker(param, editorId, labelId, tokenPickerMode, editorType, isCodeEditor, tokenClickedCallback),
      subComponent: effectiveFieldReadOnly ? undefined : subComponent,
      subMenu: effectiveFieldReadOnly ? undefined : subMenu,
      newResourceProps: effectiveFieldReadOnly ? undefined : createNewResourceEditorProps,
      hideTokenPicker: effectiveFieldReadOnly || !isWithinAgenticLoop /* only used in python code editor */,
    };
  };

  const handleRevertParameter = useCallback(
    (param: ParameterInfo, beforeParam: ParameterInfo | undefined, diffStatus: 'added' | 'modified' | 'removed') => {
      if (readOnly || !isCompareEditable) {
        return;
      }
      const beforeCodeFile = beforeParam?.value?.[0]?.value;
      if (
        beforeCodeFile &&
        beforeCodeFile !== param.value?.[0]?.value &&
        isCustomCodeParameter(param) &&
        equals(param.parameterName, constants.DEFAULT_CUSTOM_CODE_INPUT, true)
      ) {
        dispatch(revertCompareCodeFile({ nodeId }));
        return;
      }
      const clonedBeforeValue = Array.isArray(beforeParam?.value) ? cloneCompareValue(beforeParam.value) : [];
      const clonedBeforeViewModel = beforeParam?.editorViewModel !== undefined ? cloneCompareValue(beforeParam.editorViewModel) : undefined;
      const clonedPreservedValue = beforeParam?.preservedValue !== undefined ? cloneCompareValue(beforeParam.preservedValue) : undefined;

      const propertiesToUpdate: Partial<ParameterInfo> =
        diffStatus === 'added'
          ? beforeParam
            ? {
                value: clonedBeforeValue,
                preservedValue: clonedPreservedValue,
                editorViewModel: clonedBeforeViewModel,
                conditionalVisibility: param.conditionalVisibility !== undefined ? (beforeParam.conditionalVisibility ?? false) : undefined,
              }
            : {
                value: [],
                preservedValue: undefined,
                editorViewModel: undefined,
                conditionalVisibility: param.conditionalVisibility === true ? false : param.conditionalVisibility,
              }
          : beforeParam
            ? {
                value: clonedBeforeValue,
                preservedValue: clonedPreservedValue,
                editorViewModel: clonedBeforeViewModel,
                conditionalVisibility: param.conditionalVisibility !== undefined ? true : undefined,
              }
            : {
                value: [],
                preservedValue: undefined,
                editorViewModel: undefined,
              };

      dispatch(storeStateToUndoRedoHistory({ type: updateNodeParameters.type }));
      if (
        equals(param.parameterKey, FOUNDRY_AGENT_KEY, true) ||
        equals(param.parameterName, 'foundryAgentName', true) ||
        equals(param.parameterKey, agentModelTypeParameterKey, true)
      ) {
        clearPendingFoundryUpdate(nodeId);
        existingPendingUpdateRef.current = undefined;
        setPendingFoundryModel(undefined);
        setPendingFoundryInstructions(undefined);
        setSelectedFoundryVersion(undefined);
        hasInitializedVersion.current = false;
        agentSwitchPendingRef.current = true;
      } else if (
        (isAgentServiceConnection || Boolean(getPendingFoundryUpdate(nodeId))) &&
        (equals(param.parameterKey, FOUNDRY_MESSAGES_KEY, true) || equals(param.parameterName, 'messages', true))
      ) {
        const currentPending = getPendingFoundryUpdate(nodeId);
        const activeVersionData = foundryVersions?.find((v) => String(v.version) === effectiveFoundryVersion);
        const baselineAgentModel = activeVersionData?.definition?.model ?? selectedFoundryAgent?.model;
        const baselineAgentInstructions = activeVersionData?.definition?.instructions ?? selectedFoundryAgent?.instructions ?? undefined;
        const latestVersionNumber = foundryVersions?.[0] ? String(foundryVersions[0].version) : undefined;
        const revertedInstructions = extractSystemInstructionsFromMessages(propertiesToUpdate.value, propertiesToUpdate.preservedValue);
        const { nextPendingUpdate, nextPendingInstructions } = reconcilePendingFoundryUpdateOnMessagesRevert({
          currentPending,
          selectedAgent:
            foundryProjectEndpoint && selectedFoundryAgent
              ? { projectEndpoint: foundryProjectEndpoint, agentId: selectedFoundryAgent.id, selectedVersion: effectiveFoundryVersion }
              : undefined,
          revertedInstructions,
          baselineAgentModel,
          baselineAgentInstructions,
          latestVersionNumber,
        });
        if (nextPendingUpdate) {
          setPendingFoundryUpdate(nodeId, nextPendingUpdate);
        } else {
          clearPendingFoundryUpdate(nodeId);
        }
        existingPendingUpdateRef.current = nextPendingUpdate;
        setPendingFoundryInstructions(nextPendingInstructions);
      }

      if (isInitializeVariableOperation(operationInfo)) {
        const variablesList = clonedBeforeViewModel?.variables;
        if (Array.isArray(variablesList)) {
          dispatch(
            updateVariableInfo({
              id: nodeId,
              variables: variablesList.map((v: InitializeVariableProps) => ({
                name: v.name?.[0]?.value ?? '',
                type: v.type?.[0]?.value ?? '',
              })),
            })
          );
        }
      }

      const nodeMetadataInfo = getRecordEntry(nodesMetadata, nodeId);
      if (nodeMetadataInfo?.subgraphType === SUBGRAPH_TYPES.AGENT_CONDITION && nodeMetadataInfo?.parentNodeId) {
        const agentParameters = (clonedBeforeViewModel?.variables ?? []) as InitializeVariableProps[];
        const agentParameterMap: Record<string, AgentParameterDeclaration> = Object.fromEntries(
          agentParameters.map(({ name, type, description }) => [
            name?.[0]?.value,
            {
              name: name?.[0]?.value,
              type: type?.[0]?.value,
              description: convertSegmentsToString(description ?? []),
            },
          ])
        );
        dispatch(
          updateAgentParameter({
            id: nodeId,
            agent: nodeMetadataInfo.parentNodeId,
            agentParameter: agentParameterMap,
          })
        );
        const agentParameterUpdates = agentParameters
          .map(({ name, type, description }) => {
            const paramName = name?.[0]?.value;
            if (!paramName) {
              return null;
            }
            return {
              name: paramName,
              type: type?.[0]?.value ?? '',
              description: convertSegmentsToString(description ?? []),
            };
          })
          .filter((entry): entry is { name: string; type: string; description: string } => entry !== null);
        if (agentParameterUpdates.length > 0) {
          dispatch(updateAgentParametersInNode(agentParameterUpdates));
        }
      }

      dispatch(
        updateParameterAndDependencies({
          nodeId,
          groupId: group.id,
          parameterId: param.id,
          properties: propertiesToUpdate,
          isTrigger,
          operationInfo,
          connectionReference,
          nodeInputs,
          dependencies: clone(dependencies),
          operationDefinition,
          skipStateSave: true,
        })
      );

      dispatch(bumpCompareRevertVersion());
    },
    [
      connectionReference,
      dependencies,
      dispatch,
      effectiveFoundryVersion,
      foundryProjectEndpoint,
      foundryVersions,
      group.id,
      isAgentServiceConnection,
      isCompareEditable,
      isTrigger,
      nodeId,
      nodeInputs,
      nodesMetadata,
      operationDefinition,
      operationInfo,
      readOnly,
      selectedFoundryAgent,
    ]
  );

  const matchedBeforeKeys = new Set<string>();
  const settings: Settings[] = group?.parameters
    .filter((x) => !x.hideInUI && shouldUseParameterInGroup(x, group.parameters))
    .map((param): Settings => {
      if (beforeNodeInputs) {
        const beforeParam = findMatchingBeforeParameter(beforeNodeInputs, param);
        if (beforeParam) {
          matchedBeforeKeys.add(beforeParam.parameterKey);
        }
        const diffStatus = getParameterCompareStatus(beforeParam, param);
        if (diffStatus !== 'unchanged') {
          const beforeSettingProp =
            beforeParam && (diffStatus === 'modified' || diffStatus === 'removed')
              ? buildSettingTokenFieldProp(beforeParam, true, true)
              : undefined;
          return {
            settingType: 'SettingTokenField',
            settingProp: buildSettingTokenFieldProp(param, false, true),
            compareDiff: {
              status: diffStatus,
              beforeSettingProp,
              onRevert: isCompareEditable && !readOnly ? () => handleRevertParameter(param, beforeParam, diffStatus) : undefined,
            },
          };
        }
      }

      return {
        settingType: 'SettingTokenField',
        settingProp: buildSettingTokenFieldProp(param),
      };
    });

  if (beforeNodeInputs) {
    const beforeGroup = beforeNodeInputs.parameterGroups?.[group.id];
    for (const beforeParam of beforeGroup?.parameters ?? []) {
      if (beforeParam.hideInUI || matchedBeforeKeys.has(beforeParam.parameterKey) || isParameterEffectivelyEmpty(beforeParam)) {
        continue;
      }
      const beforeSettingProp = buildSettingTokenFieldProp(beforeParam, true, true);
      const matchingDraftParam = group?.parameters.find((p) => p.parameterKey === beforeParam.parameterKey || p.id === beforeParam.id);
      settings.push({
        settingType: 'SettingTokenField',
        settingProp: beforeSettingProp,
        compareDiff: {
          status: 'removed',
          beforeSettingProp,
          onRevert:
            isCompareEditable && !readOnly && matchingDraftParam
              ? () => handleRevertParameter(matchingDraftParam, beforeParam, 'removed')
              : undefined,
        },
      });
    }
  }

  // Hide AI model and system instructions when Foundry manages them
  const filterFoundryManagedSettings = (items: typeof settings) =>
    items
      .filter((s) => !(s.settingType === 'SettingTokenField' && (s.settingProp as any)?.parameterKey === FOUNDRY_DEPLOYMENT_KEY))
      .map((s) => {
        if (s.settingType === 'SettingTokenField' && (s.settingProp as any)?.parameterKey === FOUNDRY_MESSAGES_KEY) {
          return {
            ...s,
            settingProp: {
              ...s.settingProp,
              editorOptions: {
                ...(s.settingProp as any).editorOptions,
                hideSystemInstructions: true,
                hideLabel: true,
              },
            },
          };
        }
        return s;
      });

  const handleRefreshFoundryAgents = useCallback(() => {
    // Ungate the query in case RBAC is still checking/assigning, then refetch
    if (!RBAC_READY_STATUSES.has(foundryRbacStatus)) {
      setFoundryRbacStatus('not-needed');
    }
    // Small delay to let React re-render with enabled: true before refetching
    setTimeout(() => refetchFoundryAgents(), 0);
  }, [foundryRbacStatus, refetchFoundryAgents]);

  const createAgentInline = (
    <CreateFoundryAgentInline
      models={foundryModelsForNode ?? []}
      modelsLoading={foundryModelsLoading}
      onCreateAgent={handleCreateFoundryAgent}
      isCreating={createFoundryAgent.isLoading}
      disabled={readOnly}
      showForm={isCreatingNewAgent}
      onShowFormChange={setIsCreatingNewAgent}
      onRefresh={handleRefreshFoundryAgents}
      isRefreshing={foundryAgentsFetching}
    />
  );

  // Show a loading state while RBAC roles are being set up or agents are loading.
  // Keeps messaging simple — no mention of RBAC/permissions. Retries happen silently in the background.
  if (isAgentServiceConnection && !foundryAgentsForNode) {
    const agentPickerSetting = settings.find(
      (s) => s.settingType === 'SettingTokenField' && (s.settingProp as any)?.parameterKey === FOUNDRY_AGENT_KEY
    );
    const filtered = filterFoundryManagedSettings(settings.filter((s) => s !== agentPickerSetting));
    const loadingAgentsLabel = intl.formatMessage({
      defaultMessage: 'Loading agents...',
      id: '7oWsJU',
      description: 'Spinner label shown while Foundry agents list is loading.',
    });
    const slowHintLabel = intl.formatMessage({
      defaultMessage: 'This may take a moment for new connections.',
      id: 'p+zBbS',
      description: 'Hint shown after 10 seconds when loading Foundry agents takes longer than expected.',
    });

    return (
      <>
        {agentPickerSetting && (
          <SettingsSection
            id={group.id}
            nodeId={nodeId}
            sectionName={group.description}
            title={group.description}
            settings={[agentPickerSetting]}
            showHeading={!!group.description}
            expanded={sectionExpanded}
            onHeaderClick={onExpandSection}
            showSeparator={false}
          />
        )}
        <div role="status" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '4px', padding: '16px 0' }}>
          <Spinner size="tiny" label={loadingAgentsLabel} />
          {showSlowLoadingHint && (
            <Text size={200} style={{ color: tokens.colorNeutralForeground3 }}>
              {slowHintLabel}
            </Text>
          )}
        </div>
        {filtered.length > 0 && (
          <SettingsSection id={`${group.id}-after-foundry`} nodeId={nodeId} settings={filtered} showHeading={false} showSeparator={false} />
        )}
      </>
    );
  }

  // Show a loading indicator while Foundry agent data is resolving.
  // This prevents the generic agent parameters from flashing before the Foundry-specific UI loads.
  if (isAgentServiceConnection && rawFoundryAgentName && !selectedFoundryAgent && !foundryAgentsForNode) {
    const agentPickerSetting = settings.find(
      (s) => s.settingType === 'SettingTokenField' && (s.settingProp as any)?.parameterKey === FOUNDRY_AGENT_KEY
    );

    return (
      <>
        {agentPickerSetting && (
          <SettingsSection
            id={group.id}
            nodeId={nodeId}
            sectionName={group.description}
            title={group.description}
            settings={[agentPickerSetting]}
            showHeading={!!group.description}
            expanded={sectionExpanded}
            onHeaderClick={onExpandSection}
            showSeparator={false}
          />
        )}
        <div style={{ display: 'flex', justifyContent: 'center', padding: '24px 0' }}>
          <Spinner size="tiny" label="Loading agent details..." />
        </div>
      </>
    );
  }

  // Insert FoundryAgentDetails inline after the Agent picker when a Foundry agent is selected
  if (isAgentServiceConnection && selectedFoundryAgent) {
    const foundryAgentSettingIndex = settings.findIndex(
      (s) => s.settingType === 'SettingTokenField' && (s.settingProp as any)?.parameterKey === FOUNDRY_AGENT_KEY
    );

    if (foundryAgentSettingIndex >= 0) {
      // Extract the agent picker setting and filter Foundry-managed fields from all other settings
      const agentPickerSetting = settings[foundryAgentSettingIndex];
      const remainingSettings = filterFoundryManagedSettings([
        ...settings.slice(0, foundryAgentSettingIndex),
        ...settings.slice(foundryAgentSettingIndex + 1),
      ]);

      return (
        <>
          <div style={isCreatingNewAgent ? { opacity: 0.5 } : undefined} {...(isCreatingNewAgent ? { inert: '' } : {})}>
            <SettingsSection
              id={group.id}
              nodeId={nodeId}
              sectionName={group.description}
              title={group.description}
              settings={[agentPickerSetting]}
              showHeading={!!group.description}
              expanded={sectionExpanded}
              onHeaderClick={onExpandSection}
              showSeparator={false}
            />
          </div>
          {isCreatingNewAgent ? (
            createAgentInline
          ) : (
            <>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <FoundryPortalLink
                  projectResourceId={foundryProjectResourceId}
                  agentId={selectedFoundryAgent.id}
                  versionNumber={effectiveFoundryVersion}
                />
                {createAgentInline}
              </div>
              <FoundryAgentDetails
                agent={selectedFoundryAgent}
                models={foundryModelsForNode ?? []}
                modelsLoading={foundryModelsLoading}
                selectedModel={pendingFoundryModel}
                selectedInstructions={pendingFoundryInstructions}
                onModelChange={handleFoundryModelChange}
                onInstructionsChange={handleFoundryInstructionsChange}
                disabled={readOnly}
                versions={foundryVersions}
                versionsLoading={foundryVersionsLoading}
                selectedVersion={effectiveFoundryVersion}
                onVersionChange={handleFoundryVersionChange}
              />
            </>
          )}
          {remainingSettings.length > 0 && (
            <SettingsSection
              id={`${group.id}-after-foundry`}
              nodeId={nodeId}
              settings={remainingSettings}
              showHeading={false}
              showSeparator={false}
            />
          )}
        </>
      );
    }
  }

  // When Foundry connection is active but no agent selected yet, hide system instructions
  // and deploymentId since they'll be managed via FoundryAgentDetails once an agent is picked.
  // Also move the Agent picker to the top for consistent ordering.
  // Also applies when the connection type is still resolving (isFoundryAgentPending) to prevent
  // the generic agent UI from flashing before the Foundry-specific UI loads.
  if (isAgentServiceConnection || isFoundryAgentPending) {
    const filtered = filterFoundryManagedSettings(settings);
    const agentIdx = filtered.findIndex(
      (s) => s.settingType === 'SettingTokenField' && (s.settingProp as any)?.parameterKey === FOUNDRY_AGENT_KEY
    );

    // Split: agent picker goes first, then create button, then remaining settings
    if (agentIdx >= 0) {
      const agentPickerSetting = filtered[agentIdx];
      const otherSettings = [...filtered.slice(0, agentIdx), ...filtered.slice(agentIdx + 1)];

      return (
        <>
          <SettingsSection
            key={`${group.id}-agents-${foundryAgentsForNode?.length ?? 0}`}
            id={group.id}
            nodeId={nodeId}
            sectionName={group.description}
            title={group.description}
            settings={[agentPickerSetting]}
            showHeading={!!group.description}
            expanded={sectionExpanded}
            onHeaderClick={onExpandSection}
            showSeparator={false}
          />
          {createAgentInline}
          {otherSettings.length > 0 && (
            <SettingsSection
              id={`${group.id}-after-foundry`}
              nodeId={nodeId}
              settings={otherSettings}
              showHeading={false}
              showSeparator={false}
            />
          )}
        </>
      );
    }

    // Fallback: no agent picker found, render all with create at end
    return (
      <>
        <SettingsSection
          id={group.id}
          nodeId={nodeId}
          sectionName={group.description}
          title={group.description}
          settings={filtered}
          showHeading={!!group.description}
          expanded={sectionExpanded}
          onHeaderClick={onExpandSection}
          showSeparator={false}
        />
        {createAgentInline}
      </>
    );
  }

  return (
    <SettingsSection
      id={group.id}
      nodeId={nodeId}
      sectionName={group.description}
      title={group.description}
      settings={settings}
      isReadOnly={readOnly}
      showHeading={!!group.description}
      expanded={sectionExpanded}
      onHeaderClick={onExpandSection}
      showSeparator={false}
    />
  );
};

const getConnectionElements = (parameter: ParameterInfo) => {
  const hasConnectionInline = getPropertyValue(parameter.schema, ExtensionProperties.InlineConnection);
  return {
    subComponent: hasConnectionInline ? <ConnectionInline /> : null,
    subMenu: hasConnectionInline ? <ConnectionsSubMenu /> : null,
  };
};

export const getCustomEditorForNewResource = (
  operationInfo: OperationInfo,
  parameter: ParameterInfo,
  cognitiveServiceAccountId: string | undefined,
  refetchDeploymentModels: (name?: string) => void,
  agentModelType?: string
): NewResourceProps | undefined => {
  const hasInlineCreateResource = getPropertyValue(parameter.schema, ExtensionProperties.InlineCreateNewResource);

  // Adding agent check spefically since create new is specific to agentic for now, will generalize and remove it later
  if (hasInlineCreateResource) {
    const customEditor = EditorService()?.getNewResourceEditor({
      operationInfo,
      parameter,
    });

    // Create new resource editor is only available when Connection is enabled
    if (customEditor && cognitiveServiceAccountId) {
      return {
        component: customEditor.EditorComponent,
        hideLabel: customEditor.hideLabel,
        editor: customEditor.editor,
        onClose: refetchDeploymentModels,
        metadata: { cognitiveServiceAccountId: cognitiveServiceAccountId, agentModelType },
      };
    }
  }

  return undefined;
};

export const getEditorAndOptions = (
  operationInfo: OperationInfo,
  parameter: ParameterInfo,
  upstreamNodeIds: string[],
  variables: Record<string, VariableDeclaration[]>,
  deploymentsForCognitiveServiceAccount: any[] = [],
  isA2AWorkflow?: boolean,
  foundryAgents: any[] = []
): { editor?: string; editorOptions?: any } => {
  const customEditor = EditorService()?.getEditor({
    operationInfo,
    parameter,
  });
  if (customEditor) {
    return toCustomEditorAndOptions(customEditor);
  }

  const { editor, editorOptions } = parameter;
  const supportedTypes: string[] = editorOptions?.supportedTypes ?? [];

  // Handle variable dropdown editor
  if (equals(editor, constants.EDITOR.VARIABLE_NAME)) {
    const options = getAvailableVariables(variables, upstreamNodeIds)
      .filter((variable) => supportedTypes.length === 0 || supportedTypes.includes(variable.type))
      .map((variable) => ({
        value: variable.name,
        displayName: variable.name,
      }));

    return {
      editor: 'dropdown',
      editorOptions: { options },
    };
  }

  // Handle agent connector with supported deployments.
  // Mirror the backend, which accepts any deployment whose model supports chat completions,
  // instead of restricting to a hardcoded model list (which drops newly released models).
  const isAgent = isAgentConnectorAndDeploymentId(operationInfo?.connectorId, parameter.parameterName);
  if (equals(editor, 'combobox') && isAgent) {
    const options = deploymentsForCognitiveServiceAccount
      .filter((deployment) => {
        // ARM returns capability flags as strings (e.g. "true"); coerce so a non-string shape can't
        // throw, and compare case-insensitively.
        const isChatCompletion = equals(String(deployment.properties?.capabilities?.chatCompletion ?? ''), 'true');
        // Only offer deployments that are ready to use; skip Creating/Failed/Deleting. A missing state
        // (older API versions) is treated as usable so valid deployments are never hidden.
        const provisioningState = deployment.properties?.provisioningState;
        const isReady = !provisioningState || equals(String(provisioningState), 'Succeeded');
        return isChatCompletion && isReady;
      })
      .map((deployment) => ({
        value: deployment.name,
        displayName: `${deployment.name}${deployment.properties?.model?.name ? ` (${deployment.properties.model.name})` : ''}`,
      }));

    return {
      editor,
      editorOptions: { options },
    };
  }

  // Handle Foundry agent picker combobox
  const isFoundryAgent = isAgentConnectorAndFoundryAgentName(operationInfo?.connectorId, parameter.parameterName);
  if (equals(editor, 'combobox') && isFoundryAgent) {
    const options = foundryAgents.map((agent: any) => ({
      value: agent.name ?? agent.id,
      displayName: `${agent.name ?? agent.id}${agent.model ? ` (${agent.model})` : ''}`,
    }));

    return {
      editor,
      editorOptions: { options },
    };
  }

  // Hide user instruction editor for A2A workflows
  if (equals(editor, constants.EDITOR.AGENT_INSTRUCTION) && isA2AWorkflow) {
    return {
      editor,
      editorOptions: {
        ...editorOptions,
        hideUserInstructions: true,
      },
    };
  }

  return { editor, editorOptions };
};

const hasParametersToAuthor = (parameterGroups: Record<string, ParameterGroup>): boolean => {
  return Object.keys(parameterGroups).some((key) => parameterGroups[key].parameters.filter((p) => !p.hideInUI).length > 0);
};

// --- Foundry parameter helpers ---

/** Find a parameter in a group by its parameterKey. */
function findFoundryParam(parameterGroups: Record<string, ParameterGroup>, groupId: string, key: string): ParameterInfo | undefined {
  return parameterGroups[groupId]?.parameters?.find((p: ParameterInfo) => p.parameterKey === key);
}

/** Dispatch a single parameter value update to the Redux store. */
function dispatchParamUpdate(dispatch: AppDispatch, nodeId: string, groupId: string, param: ParameterInfo, value: string): void {
  dispatch(
    updateNodeParameters({
      nodeId,
      parameters: [
        {
          groupId,
          parameterId: param.id,
          propertiesToUpdate: { value: [createLiteralValueSegment(String(value))], preservedValue: undefined },
        },
      ],
    })
  );
}

/**
 * Build a messages JSON array with updated system instructions, preserving user messages.
 */
function buildMessagesWithSystemInstructions(currentMessagesValue: string, systemInstructions: string): string {
  let userMessages: { role: string; content: string }[] = [];
  try {
    const parsed = JSON.parse(currentMessagesValue || '[]');
    if (Array.isArray(parsed)) {
      userMessages = parsed.filter((m: { role: string }) => m.role === 'user');
    }
  } catch {
    // preserve nothing on parse failure
  }
  return JSON.stringify([{ role: 'system', content: systemInstructions }, ...userMessages], null, 4);
}

interface CreateFoundryAgentInlineProps {
  models: Array<{ id: string; name: string }>;
  modelsLoading: boolean;
  onCreateAgent: (options: CreateFoundryAgentOptions) => Promise<unknown>;
  isCreating: boolean;
  disabled?: boolean;
  /** Controlled form visibility — lifted to parent so it can toggle other sections. */
  showForm: boolean;
  onShowFormChange: (show: boolean) => void;
  /** Callback to refresh the agents list. */
  onRefresh?: () => void;
  /** Whether agents are currently loading — shows spinner on refresh icon. */
  isRefreshing?: boolean;
}

function CreateFoundryAgentInline({
  models,
  modelsLoading,
  onCreateAgent,
  isCreating,
  disabled,
  showForm,
  onShowFormChange,
  onRefresh,
  isRefreshing,
}: CreateFoundryAgentInlineProps) {
  const intl = useIntl();
  const [name, setName] = useState('');
  const [model, setModel] = useState('');
  const [instructions, setInstructions] = useState('');
  const [error, setError] = useState<string>();

  const createNewLabel = intl.formatMessage({
    defaultMessage: 'Create new agent',
    id: 'p4xMOj',
    description: 'Button text for opening the inline Foundry agent creation form',
  });
  const agentNameLabel = intl.formatMessage({
    defaultMessage: 'Agent name',
    id: '613mcC',
    description: 'Label for the Foundry agent name input',
  });
  const agentNamePlaceholder = intl.formatMessage({
    defaultMessage: 'Enter agent name',
    id: 'fYtcZk',
    description: 'Placeholder for the Foundry agent name input',
  });
  const modelLabel = intl.formatMessage({
    defaultMessage: 'Model',
    id: 'TC0zK+',
    description: 'Label for the Foundry agent model picker',
  });
  const modelPlaceholder = intl.formatMessage({
    defaultMessage: 'Select a model',
    id: 'Y+MQKB',
    description: 'Placeholder for the Foundry agent model picker',
  });
  const loadingModelsLabel = intl.formatMessage({
    defaultMessage: 'Loading models...',
    id: 'atEeTB',
    description: 'Placeholder shown while Foundry models are loading',
  });
  const instructionsLabel = intl.formatMessage({
    defaultMessage: 'Instructions',
    id: 't306o+',
    description: 'Label for the Foundry agent instructions input',
  });
  const instructionsPlaceholder = intl.formatMessage({
    defaultMessage: 'Enter agent instructions',
    id: 'RSU2+t',
    description: 'Placeholder for the Foundry agent instructions input',
  });
  const createLabel = intl.formatMessage({
    defaultMessage: 'Create',
    id: 'uzC6bF',
    description: 'Button text for creating a Foundry agent',
  });
  const creatingLabel = intl.formatMessage({
    defaultMessage: 'Creating...',
    id: 'sYIWaR',
    description: 'Button text shown while a Foundry agent is being created',
  });
  const cancelLabel = intl.formatMessage({
    defaultMessage: 'Cancel',
    id: 'focYsW',
    description: 'Button text for canceling inline Foundry agent creation',
  });
  const createErrorLabel = intl.formatMessage({
    defaultMessage: 'Failed to create agent',
    id: '9CPgcj',
    description: 'Fallback error message shown when Foundry agent creation fails',
  });

  const resetForm = useCallback(() => {
    onShowFormChange(false);
    setName('');
    setModel('');
    setInstructions('');
    setError(undefined);
  }, [onShowFormChange]);

  const handleSubmit = useCallback(async () => {
    const trimmedName = name.trim();
    const trimmedInstructions = instructions.trim();
    if (!trimmedName || !model) {
      return;
    }

    setError(undefined);
    try {
      await onCreateAgent({
        name: trimmedName,
        model,
        ...(trimmedInstructions && { instructions: trimmedInstructions }),
      });
      resetForm();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : createErrorLabel);
    }
  }, [createErrorLabel, instructions, model, name, onCreateAgent, resetForm]);

  if (!showForm) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <Button
          appearance="transparent"
          size="small"
          onClick={() => onShowFormChange(true)}
          disabled={disabled}
          style={{ justifyContent: 'flex-start', paddingLeft: 0, color: 'var(--colorBrandForeground1)' }}
        >
          + {createNewLabel}
        </Button>
        {onRefresh && (
          <Button
            icon={isRefreshing ? <Spinner size="extra-tiny" /> : <RefreshIcon />}
            appearance="transparent"
            size="small"
            onClick={onRefresh}
            aria-label={intl.formatMessage({
              defaultMessage: 'Refresh agents list',
              id: '5Bxb+T',
              description: 'Accessible label for the button that refreshes the list of Foundry agents.',
            })}
            style={{ minWidth: 'auto' }}
          />
        )}
      </div>
    );
  }

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: '8px',
        padding: '8px',
        marginTop: '4px',
        backgroundColor: 'var(--colorNeutralBackground2)',
        borderRadius: '4px',
        border: '1px solid var(--colorBrandStroke1)',
      }}
    >
      <Text weight="semibold" size={300}>
        {createNewLabel}
      </Text>
      <Field label={agentNameLabel} required>
        <Input
          value={name}
          onChange={(_, data) => setName(data.value)}
          placeholder={agentNamePlaceholder}
          size="small"
          disabled={isCreating}
        />
      </Field>
      <Field label={modelLabel} required>
        <Dropdown
          value={models.find((entry) => entry.id === model)?.name ?? ''}
          selectedOptions={model ? [model] : []}
          onOptionSelect={(_, data) => setModel(data.optionValue ?? '')}
          placeholder={modelsLoading ? loadingModelsLabel : modelPlaceholder}
          disabled={isCreating || modelsLoading}
        >
          {models.map((entry) => (
            <Option key={entry.id} value={entry.id} text={entry.name}>
              {entry.name}
            </Option>
          ))}
        </Dropdown>
      </Field>
      <Field label={instructionsLabel}>
        <Textarea
          value={instructions}
          onChange={(_, data) => setInstructions(data.value)}
          placeholder={instructionsPlaceholder}
          resize="vertical"
          disabled={isCreating}
        />
      </Field>
      {error ? (
        <Text size={200} style={{ color: 'var(--colorPaletteRedForeground1)' }}>
          {error}
        </Text>
      ) : null}
      <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
        <Button appearance="primary" size="small" onClick={handleSubmit} disabled={!name.trim() || !model || isCreating}>
          {isCreating ? creatingLabel : createLabel}
        </Button>
        {isCreating ? <Spinner size="tiny" /> : null}
        <Button appearance="outline" size="small" onClick={resetForm} disabled={isCreating}>
          {cancelLabel}
        </Button>
      </div>
    </div>
  );
}

interface FoundryPortalLinkProps {
  projectResourceId?: string;
  agentId: string;
  versionNumber?: string;
}

function FoundryPortalLink({ projectResourceId, agentId, versionNumber }: FoundryPortalLinkProps) {
  const styles = useFoundryAgentDetailsStyles();
  const intl = useIntl();
  const portalUrl = useMemo(
    () => buildFoundryPortalUrl(projectResourceId, agentId, versionNumber),
    [projectResourceId, agentId, versionNumber]
  );
  const editInPortal = intl.formatMessage({
    defaultMessage: 'Edit in foundry portal',
    id: '1r967W',
    description: 'Link to edit agent in Foundry Portal',
  });

  if (!portalUrl) {
    return null;
  }

  return (
    <Link className={styles.portalLink} href={portalUrl} target="_blank" rel="noopener noreferrer">
      <NavigateIcon />
      {editInPortal}
    </Link>
  );
}

export const parametersTab: PanelTabFn = (intl, props) => ({
  id: constants.PANEL_TAB_NAMES.PARAMETERS,
  title: props.isAgenticConditionPanel
    ? intl.formatMessage({
        defaultMessage: 'Details',
        id: 'RXj9tF',
        description: 'Details tab title',
      })
    : intl.formatMessage({
        defaultMessage: 'Parameters',
        id: 'uxKRO/',
        description: 'Parameters tab title',
      }),
  description: props.isAgenticConditionPanel
    ? intl.formatMessage({
        defaultMessage: 'Configure details for this node',
        id: 'or0uUQ',
        description: 'Details tab description',
      })
    : intl.formatMessage({
        defaultMessage: 'Configure parameters for this node',
        id: 'SToblZ',
        description: 'Parameters tab description',
      }),
  visible: true,
  content: <ParametersTab {...props} />,
  order: 0,
  icon: 'Info',
});
