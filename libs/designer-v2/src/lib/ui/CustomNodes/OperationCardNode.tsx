import Constants from '../../common/constants';
import { useNodeRepetition, type AppDispatch } from '../../core';
import { copyOperation } from '../../core/actions/bjsworkflow/copypaste';
import { moveOperation } from '../../core/actions/bjsworkflow/move';
import { StaticResultOption } from '../../core/actions/bjsworkflow/staticresults';
import {
  useMonitoringView,
  useNodeSelectAdditionalCallback,
  usePanelTabHideKeys,
  useReadOnly,
  useSharedNodeUi,
  useSuppressDefaultNodeSelectFunctionality,
} from '../../core/state/designerOptions/designerOptionsSelectors';
import { setNodeContextMenuData, setShowDeleteModalNodeId } from '../../core/state/designerView/designerViewSlice';
import { ErrorLevel } from '../../core/state/operation/operationMetadataSlice';
import {
  useOperationErrorInfo,
  useParameterStaticResult,
  useParameterValidationErrors,
  useSecureInputsOutputs,
  useTokenDependencies,
  useOperationVisuals,
  useIsNodeLoadingDynamicData,
} from '../../core/state/operation/operationSelector';
import {
  useIsNodeSelectedInOperationPanel,
  useIsNodeInMultiSelection,
  useIsNodePinnedToOperationPanel,
} from '../../core/state/panel/panelSelectors';
import {
  changePanelNode,
  setPinnedPanelActiveTab,
  setSelectedNodeId,
  setSelectedPanelActiveTab,
  toggleNodeSelection,
} from '../../core/state/panel/panelSlice';
import { useHasSchema } from '../../core/state/staticresultschema/staitcresultsSelector';
import { useAllOperations, useConnectorName, useOperationInfo, useOperationQuery } from '../../core/state/selectors/actionMetadataSelector';
import { useSettingValidationErrors } from '../../core/state/setting/settingSelector';
import {
  useNodeDescription,
  useNodeDisplayName,
  useNodeMetadata,
  useRunData,
  useParentRunIndex,
  useRunInstance,
  useShouldNodeFocus,
  useParentNodeId,
  useIsLeafNode,
  useIsWithinAgenticLoop,
  useSubgraphRunData,
  useRunIndex,
  useFlowErrorsForNode,
  useToolRunIndex,
  useActionMetadata,
  useIsCopilotModifiedNode,
  useSelectedLoopRepetition,
} from '../../core/state/workflow/workflowSelectors';
import { useNodeCompareStatus } from '../../core/state/compare';
import { useIsA2AWorkflow } from '../../core/state/designerView/designerViewSelectors';
import { setRepetitionRunData } from '../../core/state/workflow/workflowSlice';
import { getAgentRepetitionIdentity, getScopeRepetitionName, useRepetitionName } from '../common/LoopsPager/helper';
import { LoopsPager } from '../common/LoopsPager/LoopsPager';
import { SharedLoopsPager } from '../common/LoopsPager/SharedLoopsPager';
import { DropZone } from '../connections/dropzone';
import { horizontalTerminalStyle } from '../connections/connections.styles';
import type { LogicAppsV2 } from '@microsoft/logic-apps-shared';
import { isNullOrUndefined, SUBGRAPH_TYPES, useNodeIndex } from '@microsoft/logic-apps-shared';
import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { useDrag } from 'react-dnd';
import { useIntl } from 'react-intl';
import { useDispatch } from 'react-redux';
import type { Node, NodeProps } from '@xyflow/react';
import { useHotkeys } from 'react-hotkeys-hook';
import { CopyTooltip } from '../common/DesignerContextualMenu/CopyTooltip';
import { EdgeDrawSourceHandle } from './components/handles/EdgeDrawSourceHandle';
import { EdgeDrawTargetHandle } from './components/handles/EdgeDrawTargetHandle';
import { OperationNodeCard } from './components/card/OperationNodeCard';
import { hasMcpToolPager, type NodePresentation } from '../../core/utils/graph';
import { nodeMetrics } from '@microsoft/designer-ui-v2/metrics';
import { useInitialMountSettled } from '../../core/hooks/useInitialMountSettled';
import { useLoopRepetitionAdmission } from '../../core/hooks/useLoopRepetitionAdmission';

type OperationGraphNode = Node<{ presentation?: NodePresentation; handleAxis?: 'vertical' | 'horizontal' }>;

interface NodeRunDataSyncProps {
  id: string;
  graphId: string;
  parentNodeId?: string;
  isMcpClientSubgraph: boolean;
  scopedAgentRepetitionIdentity?: string;
  selfActionTrackingId?: string;
  onFetchingChange: (isFetching: boolean) => void;
}

/** Loads repetition and agent tool run data; mounted only in monitoring view so editing cards skip these subscriptions. */
export const NodeRunDataSync = ({
  id,
  graphId,
  parentNodeId,
  isMcpClientSubgraph,
  scopedAgentRepetitionIdentity,
  selfActionTrackingId,
  onFetchingChange,
}: NodeRunDataSyncProps) => {
  const dispatch = useDispatch<AppDispatch>();
  const operationsInfo = useAllOperations();
  const parentRunIndex = useParentRunIndex(id);
  const runInstance = useRunInstance();
  const parentRunData = useRunData(parentNodeId ?? '');
  const repetitionName = useRepetitionName(parentRunIndex, id, operationsInfo);
  const loopRepetition = useSelectedLoopRepetition(id);
  const isWithinAgenticLoop = useIsWithinAgenticLoop(graphId);
  const parentSubgraphRunData = useSubgraphRunData(parentNodeId ?? '');
  const parentMetadata = useNodeMetadata(parentNodeId ?? '');
  const toolMetadata = useNodeMetadata(id);
  const toolRunIndex = useRunIndex(graphId);
  const ownRunIndex = useRunIndex(id);
  const mcpToolRunIndex = useToolRunIndex(id);

  const effectiveRepetitionName = loopRepetition ? (loopRepetition.isEmpty ? undefined : loopRepetition.name) : repetitionName;
  const { isFetching: isRepetitionFetching, data: repetitionRunData } = useNodeRepetition(
    !!runInstance && !loopRepetition?.isEmpty,
    id,
    runInstance?.id,
    effectiveRepetitionName,
    parentRunData?.status,
    parentRunIndex,
    isWithinAgenticLoop
  );

  useEffect(() => {
    onFetchingChange(isRepetitionFetching);
  }, [isRepetitionFetching, onFetchingChange]);

  useEffect(() => () => onFetchingChange(false), [onFetchingChange]);

  useLoopRepetitionAdmission(id, isWithinAgenticLoop ? undefined : loopRepetition, repetitionRunData);
  const legacyTrackingId = loopRepetition ? undefined : selfActionTrackingId;
  useEffect(() => {
    if (!loopRepetition && !isNullOrUndefined(repetitionRunData)) {
      if (!isNullOrUndefined(legacyTrackingId) && legacyTrackingId === repetitionRunData.properties?.correlation?.actionTrackingId) {
        // if the correlation id is the same, we don't need to update the repetition run data
        return;
      }
      dispatch(
        setRepetitionRunData({
          nodeId: id,
          runData: repetitionRunData.properties as LogicAppsV2.WorkflowRunAction,
        })
      );
    }
  }, [dispatch, repetitionRunData, id, legacyTrackingId, loopRepetition]);

  const actualToolRunIndex = isMcpClientSubgraph ? mcpToolRunIndex : scopedAgentRepetitionIdentity ? ownRunIndex : toolRunIndex;
  const hasCurrentToolResults =
    !scopedAgentRepetitionIdentity ||
    (parentMetadata?.subgraphRunDataIdentity === scopedAgentRepetitionIdentity &&
      toolMetadata?.agentRepetitionIdentity === scopedAgentRepetitionIdentity);

  useEffect(() => {
    if (isWithinAgenticLoop && hasCurrentToolResults && !isNullOrUndefined(actualToolRunIndex)) {
      const subgraphRunData = parentSubgraphRunData?.[id]?.actionResults?.[actualToolRunIndex];
      if (subgraphRunData) {
        dispatch(
          setRepetitionRunData({
            nodeId: id,
            runData: subgraphRunData as LogicAppsV2.WorkflowRunAction,
            ...(scopedAgentRepetitionIdentity && {
              agentToolInvocation: { agentRepetitionIdentity: scopedAgentRepetitionIdentity, page: actualToolRunIndex },
            }),
          })
        );
      }
    }
  }, [isWithinAgenticLoop, id, dispatch, actualToolRunIndex, parentSubgraphRunData, hasCurrentToolResults, scopedAgentRepetitionIdentity]);

  return null;
};

const DefaultNode = ({ id, data }: NodeProps<OperationGraphNode>) => {
  const readOnly = useReadOnly();
  const sharedOption = useSharedNodeUi();
  const shared = data?.presentation?.shared ?? sharedOption;
  const isMonitoringView = useMonitoringView();

  const intl = useIntl();

  const dispatch = useDispatch<AppDispatch>();
  const errorInfo = useOperationErrorInfo(id);
  const metadata = useNodeMetadata(id);
  const operationInfo = useOperationInfo(id);
  // Operation info is absent when connector metadata fails to load; the workflow definition still states the operation type,
  // so shared cards classify from it (e.g. an unresolved ApiConnection reads as 'Azure', never 'Built-in').
  const definition = useActionMetadata(id);
  const connectorName = useConnectorName(operationInfo);
  const isTrigger = useMemo(() => metadata?.isTrigger ?? false, [metadata]);
  const parentNodeId = useParentNodeId(id);
  const isLoadingDynamicData = useIsNodeLoadingDynamicData(id);
  const copilotModified = useIsCopilotModifiedNode(id);
  const compareStatus = useNodeCompareStatus(id);
  const effectiveReadOnly = readOnly || compareStatus === 'removed';
  const initialMountSettled = useInitialMountSettled();

  const suppressDefaultNodeSelect = useSuppressDefaultNodeSelectFunctionality();
  const nodeSelectCallbackOverride = useNodeSelectAdditionalCallback();
  const graphId = metadata?.graphId ?? '';
  const selfRunData = useRunData(id);
  const runInstance = useRunInstance();
  const isA2AWorkflow = useIsA2AWorkflow();
  const ownerParentNodeId = useParentNodeId(graphId);
  const ownerParentRunData = useRunData(ownerParentNodeId ?? '');
  const ownerRunIndex = useRunIndex(graphId);
  const ownerRepetitionName = useMemo(() => getScopeRepetitionName(ownerRunIndex), [ownerRunIndex]);
  const [isRepetitionFetching, setIsRepetitionFetching] = useState(false);

  const parentActionMetadata = useActionMetadata(parentNodeId);
  const isAgentTool = parentActionMetadata?.type?.toLowerCase() === Constants.NODE.TYPE.AGENT;
  // Actions inside a conditional tool also name the Agent as parent, but have their own repetition data.
  const isDirectAgentTool = isAgentTool && graphId === parentNodeId;
  const isMcpClientSubgraph = metadata?.subgraphType === SUBGRAPH_TYPES.MCP_CLIENT;
  const agentRepetitionIdentity = useMemo(
    () =>
      getAgentRepetitionIdentity({
        runId: runInstance?.id,
        ownerNodeId: graphId,
        repetitionName: ownerRepetitionName,
        repetitionIndex: ownerRunIndex,
        parentStatus: ownerParentRunData?.status,
      }),
    [runInstance?.id, graphId, ownerRepetitionName, ownerRunIndex, ownerParentRunData?.status]
  );
  const useScopedToolMonitoringData =
    shared && isMonitoringView && !isA2AWorkflow && !!agentRepetitionIdentity && (isDirectAgentTool || isMcpClientSubgraph);
  const hasCurrentToolMonitoringData = !useScopedToolMonitoringData || metadata?.agentRepetitionIdentity === agentRepetitionIdentity;
  const shouldShowPager =
    hasMcpToolPager(metadata, parentActionMetadata?.type, isMonitoringView) &&
    (!useScopedToolMonitoringData || hasCurrentToolMonitoringData);
  // MCP's aggregate drives the pager, but only the selected invocation can supply card details.
  const invocation = metadata?.agentToolInvocation;
  const hasCurrentMcpInvocation =
    invocation && invocation.agentRepetitionIdentity === agentRepetitionIdentity && invocation.page === metadata?.toolRunIndex;
  let scopedRunData = selfRunData;
  if (useScopedToolMonitoringData) {
    if (!hasCurrentToolMonitoringData) {
      scopedRunData = undefined;
    } else if (isMcpClientSubgraph) {
      scopedRunData = (hasCurrentMcpInvocation ? selfRunData : undefined) ?? metadata?.toolRunData;
    }
  }

  const { dependencies, loopSources } = useTokenDependencies(id);

  // Check if this is an MCP client node (either by subgraph type or operation type)
  const isMcpClient = useMemo(() => {
    return (
      metadata?.subgraphType === SUBGRAPH_TYPES.MCP_CLIENT ||
      operationInfo?.type?.toLowerCase() === 'mcpclienttool' ||
      operationInfo?.operationId === 'nativemcpclient'
    );
  }, [metadata?.subgraphType, operationInfo?.type, operationInfo?.operationId]);

  const [{ isDragging }, drag, dragPreview] = useDrag(
    () => ({
      type: 'BOX',
      end: (item, monitor) => {
        const dropResult = monitor.getDropResult<{
          graphId: string;
          parentId: string;
          childId: string;
        }>();
        if (item && dropResult) {
          dispatch(
            moveOperation({
              nodeId: id,
              oldGraphId: metadata?.graphId ?? 'root',
              newGraphId: dropResult.graphId,
              relationshipIds: dropResult,
            })
          );
        }
      },
      item: {
        id: id,
        dependencies,
        loopSources,
        graphId: metadata?.graphId,
      },
      canDrag: !effectiveReadOnly && !isTrigger && !isMcpClient,
      collect: (monitor) => ({
        isDragging: monitor.isDragging(),
      }),
    }),
    [effectiveReadOnly, metadata, dependencies]
  );

  const isSelected = useIsNodeSelectedInOperationPanel(id);
  const isMultiSelected = useIsNodeInMultiSelection(id);
  const isPinned = useIsNodePinnedToOperationPanel(id);
  const isLeaf = useIsLeafNode(id);
  const label = useNodeDisplayName(id);

  const showLeafComponents = useMemo(() => !effectiveReadOnly && isLeaf && !isMcpClient, [effectiveReadOnly, isLeaf, isMcpClient]);

  const { iconUri } = useOperationVisuals(id);

  const handleNodeSelection = useCallback(() => {
    if (nodeSelectCallbackOverride) {
      nodeSelectCallbackOverride(id);
    }
    if (suppressDefaultNodeSelect) {
      dispatch(setSelectedNodeId(id));
    } else {
      dispatch(changePanelNode(id));
    }
  }, [dispatch, id, nodeSelectCallbackOverride, suppressDefaultNodeSelect]);

  const nodeClick = useCallback(
    (e?: React.MouseEvent) => {
      // Shift/Ctrl/Meta-click toggles the node in the multi-selection set instead of opening its panel.
      if (e?.shiftKey || e?.ctrlKey || e?.metaKey) {
        // Stop React Flow's own click-selection from racing with our toggle and re-asserting the
        // node as selected after we just removed it from the set.
        e?.stopPropagation();
        dispatch(toggleNodeSelection(id));
        return;
      }
      handleNodeSelection();
    },
    [dispatch, id, handleNodeSelection]
  );

  const onContextMenu = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      dispatch(
        setNodeContextMenuData({
          nodeId: id,
          location: {
            x: e.clientX,
            y: e.clientY,
          },
        })
      );
    },
    [dispatch, id]
  );

  const deleteClick = useCallback(() => {
    dispatch(setShowDeleteModalNodeId(id));
  }, [dispatch, id]);

  const [showCopyCallout, setShowCopyCallout] = useState(false);
  const copyClick = useCallback(() => {
    setShowCopyCallout(true);
    dispatch(copyOperation({ nodeId: id }));
    setCopyCalloutTimeout(setTimeout(() => setShowCopyCallout(false), 3000));
  }, [dispatch, id]);

  const [copyCalloutTimeout, setCopyCalloutTimeout] = useState<NodeJS.Timeout>();
  const clearCopyTooltip = useCallback(() => {
    copyCalloutTimeout && clearTimeout(copyCalloutTimeout);
    setShowCopyCallout(false);
  }, [copyCalloutTimeout]);

  const ref = useHotkeys(['meta+c', 'ctrl+c'], copyClick, { preventDefault: true });

  const operationQuery = useOperationQuery(id);
  const { isFetching: isOperationQueryLoading, isError: isOperationQueryError } = operationQuery;
  const metadataUnavailable =
    operationQuery.isSuccess && (!operationQuery.data?.properties || Object.keys(operationQuery.data.properties).length === 0);

  const isLoading = useMemo(() => isRepetitionFetching || isOperationQueryLoading, [isRepetitionFetching, isOperationQueryLoading]);

  const opManifestErrorText = intl.formatMessage({
    defaultMessage: 'Error fetching manifest',
    id: 'HmcHoE',
    description: 'Error message when manifest fails to load',
  });

  const settingValidationErrors = useSettingValidationErrors(id);
  const settingValidationErrorText = intl.formatMessage({
    defaultMessage: 'Invalid settings',
    id: 'Jil/Wa',
    description: 'Text to explain that there are invalid settings for this node',
  });

  const parameterValidationErrors = useParameterValidationErrors(id);
  const parameterValidationErrorText = intl.formatMessage({
    defaultMessage: 'Invalid parameters',
    id: 'Tmr/9e',
    description: 'Text to explain that there are invalid parameters for this node',
  });

  const flowErrors = useFlowErrorsForNode(id);
  const flowErrorText = intl.formatMessage({
    defaultMessage: 'Action unreachable',
    id: 'PoPO/T',
    description: 'Text to explain that there are flow structure errors for this node',
  });

  const { errorMessages } = useMemo(() => {
    const allMessages: string[] = [];

    if (errorInfo && errorInfo.level !== ErrorLevel.DynamicOutputs) {
      const { message } = errorInfo;
      allMessages.push(message);
    }

    if (isOperationQueryError) {
      allMessages.push(opManifestErrorText);
    }

    if (settingValidationErrors?.length > 0) {
      allMessages.push(settingValidationErrorText);
    }

    if (parameterValidationErrors?.length > 0) {
      allMessages.push(parameterValidationErrorText);
    }

    if (flowErrors?.length > 0) {
      allMessages.push(flowErrorText);
    }

    return { errorMessages: allMessages };
  }, [
    errorInfo,
    isOperationQueryError,
    settingValidationErrors?.length,
    parameterValidationErrors?.length,
    flowErrors?.length,
    opManifestErrorText,
    settingValidationErrorText,
    parameterValidationErrorText,
    flowErrorText,
  ]);

  const shouldFocus = useShouldNodeFocus(id);
  const staticResults = useParameterStaticResult(id);
  const hasTestDataSchema = useHasSchema(operationInfo.connectorId, operationInfo.operationId);
  const hiddenPanelTabs = usePanelTabHideKeys();
  const canEditTestData =
    shared &&
    !isTrigger &&
    !readOnly &&
    !isMonitoringView &&
    !suppressDefaultNodeSelect &&
    hasTestDataSchema &&
    !hiddenPanelTabs.some((tab) => tab === Constants.PANEL_TAB_NAMES.TESTING);
  const openTesting = useCallback(() => {
    // Use the same selected/pinned panel state as the existing Testing tab.
    dispatch(changePanelNode(id));
    dispatch((isPinned ? setPinnedPanelActiveTab : setSelectedPanelActiveTab)(Constants.PANEL_TAB_NAMES.TESTING));
  }, [dispatch, id, isPinned]);
  const nodeComment = useNodeDescription(id);
  const isSecureInputsOutputs = useSecureInputsOutputs(id);

  const nodeIndex = useNodeIndex(id);
  const isCardActive = isMonitoringView ? !isNullOrUndefined(scopedRunData?.status) : true;
  const handleAxis = data?.handleAxis === 'horizontal' ? 'horizontal' : 'vertical';
  const toolKind = data?.presentation
    ? data.presentation.toolKind
    : isMcpClient
      ? 'mcp'
      : isDirectAgentTool
        ? operationInfo.type.toLowerCase() === 'workflow'
          ? 'subWorkflow'
          : 'action'
        : undefined;

  return (
    <>
      <div className="nopan" ref={ref as any}>
        <EdgeDrawTargetHandle axis={handleAxis} readOnly={effectiveReadOnly} />
        <OperationNodeCard
          id={id}
          sharedPresentation={data?.presentation?.shared}
          titleLines={data?.presentation?.titleLines}
          active={isCardActive}
          title={label}
          icon={iconUri}
          connectorName={connectorName?.result}
          isTrigger={isTrigger}
          operationType={operationInfo.type || definition?.type}
          operationKind={operationInfo.type ? operationInfo.kind : definition?.kind}
          metadataUnavailable={metadataUnavailable}
          description={operationQuery.data?.properties?.description}
          isMonitoringView={isMonitoringView}
          toolKind={toolKind}
          drag={drag}
          dragPreview={dragPreview}
          errorMessages={errorMessages}
          isDragging={isDragging}
          isLoading={isLoading}
          isSelected={isSelected || isMultiSelected}
          isPinned={isPinned}
          runData={scopedRunData}
          compareStatus={compareStatus}
          readOnly={effectiveReadOnly}
          onClick={nodeClick}
          onContextMenu={onContextMenu}
          onDeleteClick={effectiveReadOnly || isMonitoringView ? undefined : deleteClick}
          onCopyClick={copyClick}
          setFocus={shouldFocus}
          staticResultsEnabled={!!staticResults && staticResults.staticResultOptions === StaticResultOption.ENABLED}
          onEditTestData={canEditTestData ? openTesting : undefined}
          comment={nodeComment}
          isSecureInputsOutputs={isSecureInputsOutputs}
          isLoadingDynamicData={isLoadingDynamicData}
          nodeIndex={nodeIndex}
          handleAxis={handleAxis}
          subtleBackground={isA2AWorkflow && isTrigger}
          copilotModified={copilotModified}
        />
        {showCopyCallout ? <CopyTooltip id={id} targetRef={ref} hideTooltip={clearCopyTooltip} /> : null}
        {!isMcpClient && (
          <EdgeDrawSourceHandle axis={handleAxis} highlighted={isSelected || isMultiSelected} readOnly={effectiveReadOnly} />
        )}
      </div>
      {showLeafComponents && initialMountSettled ? (
        <div className={'edge-drop-zone-container'} style={shared && handleAxis === 'horizontal' ? horizontalTerminalStyle : undefined}>
          <DropZone
            graphId={metadata?.graphId ?? ''}
            parentId={id}
            isLeaf={isLeaf}
            tabIndex={nodeIndex}
            axis={handleAxis}
            sharedPresentation={shared}
          />
        </div>
      ) : null}
      {isMonitoringView ? (
        <NodeRunDataSync
          id={id}
          graphId={graphId}
          parentNodeId={parentNodeId}
          isMcpClientSubgraph={metadata?.subgraphType === SUBGRAPH_TYPES.MCP_CLIENT}
          scopedAgentRepetitionIdentity={useScopedToolMonitoringData ? agentRepetitionIdentity : undefined}
          selfActionTrackingId={selfRunData?.correlation?.actionTrackingId}
          onFetchingChange={setIsRepetitionFetching}
        />
      ) : null}
      {shouldShowPager ? (
        shared ? (
          <div style={{ display: 'flex', height: nodeMetrics.iterationPager.height }}>
            <SharedLoopsPager metadata={metadata} scopeId={id} collapsed={false} useToolRun={true} />
          </div>
        ) : (
          <LoopsPager metadata={metadata} scopeId={id} collapsed={false} useToolRun={true} />
        )
      ) : null}
    </>
  );
};

DefaultNode.displayName = 'DefaultNode';

export default memo(DefaultNode);
