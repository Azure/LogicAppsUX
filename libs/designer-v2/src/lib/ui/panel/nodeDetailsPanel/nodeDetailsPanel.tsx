import { shouldEncodeParameterValueForOperationBasedOnMetadata } from '../../../core/utils/parameters/helper';
import constants from '../../../common/constants';
import type { AppDispatch, RootState } from '../../../core';
import { clearPanel, collapsePanel, updateParameterValidation, validateParameter } from '../../../core';
import { revertCompareNode } from '../../../core/actions/bjsworkflow/compareRevert';
import { useCompareRevertVersion, useIsCompareEditable } from '../../../core/state/compare/compareSelectors';
import { isNodeOrAncestorRemovedInCompare, isRevertibleCompareNode } from '../../../core/utils/compare';
import { useReadOnly, useSuppressDefaultNodeSelectFunctionality } from '../../../core/state/designerOptions/designerOptionsSelectors';
import { setShowDeleteModalNodeId } from '../../../core/state/designerView/designerViewSlice';
import { useIsA2AWorkflow, useIsStatelessWorkflow } from '../../../core/state/designerView/designerViewSelectors';
import {
  useIsPanelCollapsed,
  useOperationAlternateSelectedNode,
  useOperationPanelSelectedNodeId,
} from '../../../core/state/panel/panelSelectors';
import { setAlternateSelectedNode, updatePanelLocation } from '../../../core/state/panel/panelSlice';
import { useUndoRedoClickToggle } from '../../../core/state/undoRedo/undoRedoSelectors';
import { useRawInputParameters } from '../../../core/state/operation/operationSelector';
import {
  selectEffectiveNodesMetadata,
  selectEffectiveOperations,
  useActionMetadata,
  useRunData,
  useRunInstance,
  useRunMode,
} from '../../../core/state/workflow/workflowSelectors';
import { replaceId, setNodeDescription } from '../../../core/state/workflow/workflowSlice';
import { isOperationNameValid, isTriggerNode } from '../../../core/utils/graph';
import { CommentMenuItem } from '../../menuItems/commentMenuItem';
import { DeleteMenuItem } from '../../menuItems/deleteMenuItem';
import { PinMenuItem } from '../../menuItems/pinMenuItem';
import { MenuItem } from '@fluentui/react-components';
import { ArrowUndo24Filled, ArrowUndo24Regular, bundleIcon } from '@fluentui/react-icons';
import { getChildWorkflowIdFromInputs } from './childWorkflowHelpers';
import { useChildWorkflowRunName } from './useChildWorkflowRunName';
import { useRawInputsOutputs } from './useRawInputsOutputs';
import { usePanelNodeData } from './usePanelNodeData';
import { PanelLoopRunData } from './PanelLoopRunData';
import type { CommonPanelProps, PageActionTelemetryData } from '@microsoft/designer-ui';
import { PanelContainer, PanelScope } from '@microsoft/designer-ui';
import { equals, getRecordEntry, HostService, isNullOrUndefined, SUBGRAPH_TYPES, WorkflowService } from '@microsoft/logic-apps-shared';
import { useCallback, useEffect, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { useIntl } from 'react-intl';

const RevertIcon = bundleIcon(ArrowUndo24Filled, ArrowUndo24Regular);

export const NodeDetailsPanel = (props: CommonPanelProps): JSX.Element => {
  const { isResizeable, panelLocation } = props;

  const dispatch = useDispatch<AppDispatch>();
  const intl = useIntl();

  const readOnly = useReadOnly();
  const collapsed = useIsPanelCollapsed();
  const isCompareEditable = useIsCompareEditable();

  const alternateSelectedNode = useOperationAlternateSelectedNode();
  const isA2AWorkflow = useIsA2AWorkflow();
  const isStatelessWorkflow = useIsStatelessWorkflow();
  const statelessRetryDisabledTooltip = intl.formatMessage({
    defaultMessage: 'Retrying runs is disabled for stateless workflows. Switch to stateful in workflow settings to enable this.',
    description: 'Tooltip shown when retry is disabled for stateless workflows',
    id: 'ZFkH2i',
  });
  const alternateSelectedNodeId = alternateSelectedNode?.nodeId ?? '';
  const alternateSelectedNodePersistence = alternateSelectedNode?.persistence ?? 'selected';

  const selectedNode = useOperationPanelSelectedNodeId();
  const compareRevertVersion = useCompareRevertVersion();
  const compareState = useSelector((state: RootState) => state.compare);
  const workflowNodesMetadata = useSelector((state: RootState) => state.workflow?.nodesMetadata);

  const runMode = useRunMode();
  const runData = useRunData(selectedNode);
  const { isTrigger, nodesMetadata, idReplacements, operationInfo, showTriggerInfo } = useSelector((state: RootState) => {
    const effectiveOperations = selectEffectiveOperations(state);
    const effectiveNodesMetadata = selectEffectiveNodesMetadata(state);
    const isAgent = equals(getRecordEntry(effectiveOperations, selectedNode)?.type, 'agent');
    const isTrigger = isTriggerNode(selectedNode, effectiveNodesMetadata) && !isAgent;
    const operationInfo =
      getRecordEntry(state.operations.operationInfo, selectedNode) ??
      (state.compare?.isCompareView ? getRecordEntry(state.compare.baselineMetadata?.operationInfo, selectedNode) : undefined);
    return {
      isTrigger,
      nodesMetadata: effectiveNodesMetadata,
      idReplacements: state.workflow.idReplacements,
      operationInfo,
      showTriggerInfo: isTrigger && operationInfo?.type === constants.SERIALIZED_TYPE.REQUEST && !isA2AWorkflow,
    };
  });

  const [overrideWidth, setOverrideWidth] = useState<string | undefined>(undefined);

  const inputs = useRawInputParameters(selectedNode);

  const alternateSelectedNodeData = usePanelNodeData(alternateSelectedNodeId);
  const selectedNodeData = usePanelNodeData(selectedNode);
  const actionMetadata = useActionMetadata(selectedNode);
  const nodeType = actionMetadata?.type ?? '';

  const suppressDefaultNodeSelectFunctionality = useSuppressDefaultNodeSelectFunctionality();

  useEffect(() => {
    dispatch(updatePanelLocation(panelLocation));
  }, [dispatch, panelLocation]);

  const collapse = useCallback(() => {
    dispatch(collapsePanel());
  }, [dispatch]);

  const handleDeleteClick = useCallback(
    (nodeId: string) => {
      if (readOnly || isNodeOrAncestorRemovedInCompare(compareState, workflowNodesMetadata, nodeId)) {
        return;
      }
      dispatch(setShowDeleteModalNodeId(nodeId));
    },
    [compareState, workflowNodesMetadata, dispatch, readOnly]
  );

  const handlePinClick = useCallback(
    (nodeId: string) => {
      dispatch(setAlternateSelectedNode({ nodeId }));
    },
    [dispatch]
  );

  const handleCommentMenuClick = useCallback(
    (nodeId: string): void => {
      if (readOnly || isNodeOrAncestorRemovedInCompare(compareState, workflowNodesMetadata, nodeId)) {
        return;
      }
      const nodeData = nodeId === alternateSelectedNodeId ? alternateSelectedNodeData : selectedNodeData;
      const comment = nodeData?.comment;
      const showCommentBox = !isNullOrUndefined(comment);
      dispatch(
        setNodeDescription({
          nodeId,
          description: showCommentBox ? undefined : '',
        })
      );
    },
    [compareState, workflowNodesMetadata, dispatch, alternateSelectedNodeId, alternateSelectedNodeData, readOnly, selectedNodeData]
  );

  const revertMenuText = intl.formatMessage({
    defaultMessage: 'Revert',
    id: 'OIyLoI',
    description: 'Header menu item text to revert an added, modified, or removed action in compare view',
  });

  const handleRevertClick = useCallback(
    (nodeId: string) => {
      dispatch(revertCompareNode({ nodeId }));
    },
    [dispatch]
  );

  const getHeaderMenuItems = useCallback(
    (nodeId: string): JSX.Element[] => {
      const nodeData = nodeId === alternateSelectedNodeId ? alternateSelectedNodeData : selectedNodeData;
      const comment = nodeData?.comment;
      const nodeCompareStatus = compareState?.nodes?.[nodeId]?.status;
      const isNodeRemoved = isNodeOrAncestorRemovedInCompare(compareState, workflowNodesMetadata, nodeId);

      // Removing the 'add a description' button for subgraph nodes
      const isSubgraphContainer = nodeData?.subgraphType === SUBGRAPH_TYPES.SWITCH_CASE;
      const headerMenuItems: JSX.Element[] = [];
      if (isCompareEditable && isRevertibleCompareNode(nodeData?.subgraphType) && nodeCompareStatus && nodeCompareStatus !== 'unchanged') {
        headerMenuItems.push(
          <MenuItem
            key={'revert'}
            icon={<RevertIcon />}
            data-automation-id="msla-panel-revert-menu-option"
            onClick={() => handleRevertClick(nodeId)}
          >
            {revertMenuText}
          </MenuItem>
        );
      }
      if (!isNodeRemoved && !isSubgraphContainer && !isTrigger) {
        headerMenuItems.push(
          <CommentMenuItem key={'comment'} onClick={() => handleCommentMenuClick(nodeId)} hasComment={!isNullOrUndefined(comment)} />
        );
      }
      if (nodeId !== alternateSelectedNodeId) {
        headerMenuItems.push(<PinMenuItem key={'pin'} nodeId={selectedNode} onClick={() => handlePinClick(nodeId)} />);
      }
      if (!isNodeRemoved) {
        headerMenuItems.push(
          <DeleteMenuItem
            key={'delete'}
            onClick={() => handleDeleteClick(nodeId)}
            isTrigger={isTrigger}
            operationType={operationInfo?.type}
          />
        );
      }
      return headerMenuItems;
    },
    [
      compareState,
      workflowNodesMetadata,
      handleCommentMenuClick,
      handleDeleteClick,
      handlePinClick,
      handleRevertClick,
      isCompareEditable,
      isTrigger,
      alternateSelectedNodeId,
      alternateSelectedNodeData,
      revertMenuText,
      selectedNode,
      selectedNodeData,
      operationInfo?.type,
    ]
  );

  const onTitleChange = (originalId: string, newId: string): { valid: boolean; oldValue?: string; message: string } => {
    const validation = isOperationNameValid(originalId, newId, isTrigger, nodesMetadata, idReplacements, intl);
    return { valid: validation.isValid, oldValue: validation.isValid ? newId : originalId, message: validation.message };
  };

  const handleTitleUpdate = (originalId: string, newId: string) => {
    if (readOnly || isNodeOrAncestorRemovedInCompare(compareState, workflowNodesMetadata, originalId)) {
      return;
    }
    dispatch(replaceId({ originalId, newId }));
  };

  const onCommentChange = (nodeId: string, newDescription?: string) => {
    if (readOnly || isNodeOrAncestorRemovedInCompare(compareState, workflowNodesMetadata, nodeId)) {
      return;
    }
    dispatch(setNodeDescription({ nodeId, description: newDescription }));
  };

  const dismissPanel = () => dispatch(clearPanel());

  const unpinAction = () => dispatch(setAlternateSelectedNode({ nodeId: '', updatePanelOpenState: true }));

  const runInstance = useRunInstance();

  const resubmitClick = useCallback(
    (nodeId: string) => {
      if (!runInstance) {
        return;
      }
      WorkflowService().resubmitWorkflow?.(runInstance?.name ?? '', [nodeId]);
      dispatch(clearPanel());
    },
    [dispatch, runInstance]
  );

  const layerProps = {
    hostId: 'msla-layer-host',
    eventBubblingEnabled: true,
  };

  const commonPanelProps: CommonPanelProps = {
    ...props,
    isCollapsed: collapsed,
    toggleCollapse: dismissPanel,
    overrideWidth,
    layerProps,
    panelLocation,
    isResizeable,
  };

  // Read raw (pre-binding) inputs/outputs from the shared React Query cache.
  // The MonitoringTab populates this cache; we subscribe here to get the raw data
  // before ManifestOutputsBinder drops properties not in the operation manifest schema.
  const { data: rawInputsOutputs } = useRawInputsOutputs(selectedNode);

  const isWorkflowNode = equals(nodeType, constants.NODE.TYPE.WORKFLOW);
  const runName = useChildWorkflowRunName(selectedNode, rawInputsOutputs, isWorkflowNode && !collapsed);

  const canShowLogicAppRun = isWorkflowNode && !!runName && !!HostService()?.openMonitorView;

  const showLogicAppRunClick = useCallback(() => {
    const workflowId = getChildWorkflowIdFromInputs(rawInputsOutputs?.inputs);
    if (workflowId && runName && !!HostService()) {
      HostService().openMonitorView?.(workflowId, runName);
    }
  }, [rawInputsOutputs?.inputs, runName]);

  // Re-render panel when undo/redo is performed to update panel parameter values, title etc.
  const undoRedoClickToggle = useUndoRedoClickToggle();

  return (
    <PanelContainer
      key={`${undoRedoClickToggle}-${compareRevertVersion}`}
      {...commonPanelProps}
      enableNodeNavigation
      panelScope={PanelScope.CardLevel}
      suppressDefaultNodeSelectFunctionality={suppressDefaultNodeSelectFunctionality}
      node={selectedNodeData}
      nodeHeaderItems={getHeaderMenuItems(selectedNode)}
      alternateSelectedNode={alternateSelectedNodeData}
      alternateSelectedNodePersistence={alternateSelectedNodePersistence}
      renderNodeObserver={(nodeId) => <PanelLoopRunData key={nodeId} nodeId={nodeId} />}
      alternateSelectedNodeHeaderItems={getHeaderMenuItems(alternateSelectedNodeId)}
      readOnlyMode={readOnly}
      canResubmit={(runData?.canResubmit ?? false) && runMode !== 'Draft'}
      resubmitDisabled={isStatelessWorkflow}
      resubmitDisabledTooltip={isStatelessWorkflow ? statelessRetryDisabledTooltip : undefined}
      canShowLogicAppRun={canShowLogicAppRun}
      showLogicAppRun={showLogicAppRunClick}
      resubmitOperation={resubmitClick}
      onUnpinAction={unpinAction}
      onClose={() => {
        Object.keys(inputs?.parameterGroups ?? {}).forEach((parameterGroup) => {
          inputs?.parameterGroups[parameterGroup].parameters.forEach((parameter: any) => {
            const validationErrors = validateParameter(
              parameter,
              parameter.value,
              /* shouldValidateUnknownParameterAsError */ undefined,
              operationInfo ? shouldEncodeParameterValueForOperationBasedOnMetadata(operationInfo) : false
            );
            dispatch(
              updateParameterValidation({
                nodeId: selectedNode,
                groupId: parameterGroup,
                parameterId: parameter.id,
                validationErrors,
              })
            );
          });
        });
        // Closing the non-pinned (selected) action should keep a distinct pinned action open;
        // clearPanel preserves the pinned alternate node. When the pinned node is the same as the
        // selected node (single-pane), there is no separate pane to keep, so collapse the panel.
        if (alternateSelectedNodeId && alternateSelectedNodeId !== selectedNode && alternateSelectedNodePersistence === 'pinned') {
          dispatch(clearPanel());
        } else {
          // When the pinned action is the currently selected node (single-pane), closing the panel
          // should also unpin it so its context menu no longer shows "Unpin".
          if (alternateSelectedNodeId === selectedNode && alternateSelectedNodePersistence === 'pinned') {
            dispatch(setAlternateSelectedNode({ nodeId: '' }));
          }
          collapse();
        }
      }}
      showTriggerInfo={showTriggerInfo && !readOnly}
      isTrigger={isTrigger}
      hideComment={isA2AWorkflow && isTrigger}
      trackEvent={handleTrackEvent}
      onCommentChange={onCommentChange}
      onTitleChange={onTitleChange}
      handleTitleUpdate={handleTitleUpdate}
      setOverrideWidth={setOverrideWidth}
    />
  );
};

// TODO: 12798935 Analytics (event logging)

const handleTrackEvent = (_data: PageActionTelemetryData): void => {};
