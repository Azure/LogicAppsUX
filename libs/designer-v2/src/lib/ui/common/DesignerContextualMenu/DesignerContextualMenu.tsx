import { useCallback, useEffect, useMemo, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { useIntl } from 'react-intl';
import { CardContextMenu } from '@microsoft/designer-ui';
import { MenuItem } from '@fluentui/react-components';
import {
  ArrowUndo24Filled,
  ArrowUndo24Regular,
  bundleIcon,
  Clipboard24Filled,
  Clipboard24Regular,
  Cut24Filled,
  Cut24Regular,
  Delete24Filled,
  Delete24Regular,
} from '@fluentui/react-icons';
import type { LogicAppsV2 } from '@microsoft/logic-apps-shared';
import {
  SUBGRAPH_TYPES,
  UiInteractionsService,
  WorkflowService,
  equals,
  getRecordEntry,
  HostService,
  isScopeOperation,
  isUiInteractionsServiceEnabled,
} from '@microsoft/logic-apps-shared';

import { useIsStatelessWorkflow, useNodeContextMenuData } from '../../../core/state/designerView/designerViewSelectors';
import { DeleteMenuItem, CopyMenuItem, ResubmitMenuItem, ExpandCollapseMenuItem, CollapseMenuItem } from '../../../ui/menuItems';
import { ShowLogicAppRunMenuItem } from '../../../ui/menuItems/showLogicAppRunMenuItem';
import { PinMenuItem } from '../../../ui/menuItems/pinMenuItem';
import { RunAfterMenuItem } from '../../../ui/menuItems/runAfterMenuItem';
import { AddNoteMenuItem } from '../../../ui/menuItems/addNoteMenuItem';
import { useOperationInfo, type AppDispatch, type RootState } from '../../../core';
import { setShowDeleteModalNodeId, setShowMultiSelectDeleteModal } from '../../../core/state/designerView/designerViewSlice';
import { useOperationAlternateSelectedNodeId, useOperationPanelSelectedNodeIds } from '../../../core/state/panel/panelSelectors';
import {
  changePanelNode,
  setSelectedPanelActiveTab,
  setAlternateSelectedNode,
  setSelectedNodeId,
} from '../../../core/state/panel/panelSlice';
import { RUN_AFTER_PANEL_TAB } from '../../../ui/CustomNodes/constants';
import { shouldDisplayRunAfter } from '../../../ui/CustomNodes/helpers';
import {
  useIsActionCollapsed,
  useIsAgentLoop,
  useNodeDisplayName,
  useNodeMetadata,
  useRunData,
  useRunInstance,
  useRunMode,
} from '../../../core/state/workflow/workflowSelectors';
import {
  useSuppressDefaultNodeSelectFunctionality,
  useNodeSelectAdditionalCallback,
} from '../../../core/state/designerOptions/designerOptionsSelectors';
import { copyOperation, copyScopeOperation, copyOperations, cutOperations } from '../../../core/actions/bjsworkflow/copypaste';
import { revertCompareNode } from '../../../core/actions/bjsworkflow/compareRevert';
import { useIsCompareEditable, useIsNodeOrAncestorRemovedInCompare, useNodeCompareStatus } from '../../../core/state/compare';
import { isRevertibleCompareNode } from '../../../core/utils/compare';
import { CopyTooltip } from './CopyTooltip';
import { CustomMenu } from '../EdgeContextualMenu/customMenu';
import { NodeMenuPriorities } from './Priorities';
import type { DropdownMenuCustomNode } from '@microsoft/logic-apps-shared/src/utils/src/lib/models/dropdownMenuCustomNode';
import { toggleCollapsedActionId } from '../../../core/state/workflow/workflowSlice';
import { addNote } from '../../../core/state/notes/notesSlice';
import { useReactFlow } from '@xyflow/react';
import { getChildWorkflowIdFromInputs } from '../../panel/nodeDetailsPanel/childWorkflowHelpers';
import { useChildWorkflowRunName } from '../../panel/nodeDetailsPanel/useChildWorkflowRunName';
import { useRawInputsOutputs } from '../../panel/nodeDetailsPanel/useRawInputsOutputs';
import { WorkflowExtractionAction } from '../../panel/multiSelectPanel/workflowExtraction';
import { isWorkflowEditLocked } from '../../../core/state/designerOptions/workflowEditLock';

const BulkDeleteIcon = bundleIcon(Delete24Filled, Delete24Regular);
const BulkCopyIcon = bundleIcon(Clipboard24Filled, Clipboard24Regular);
const BulkCutIcon = bundleIcon(Cut24Filled, Cut24Regular);
const RevertIcon = bundleIcon(ArrowUndo24Filled, ArrowUndo24Regular);

export const DesignerContextualMenu = () => {
  const menuData = useNodeContextMenuData();
  const nodeId = useMemo(() => menuData?.nodeId ?? '', [menuData?.nodeId]);
  const isSharedLaneMoreEntryPoint = menuData?.entryPoint === 'shared-lane-more';
  const isNodeCollapsed = useIsActionCollapsed(nodeId);

  const title = useNodeDisplayName(nodeId);

  const [open, setOpen] = useState<boolean>(false);
  useEffect(() => setOpen(!!menuData?.location), [menuData?.location]);

  const dispatch = useDispatch<AppDispatch>();
  const intl = useIntl();
  const isStatelessWorkflow = useIsStatelessWorkflow();
  const statelessRetryDisabledTooltip = intl.formatMessage({
    defaultMessage: 'Retrying runs is disabled for stateless workflows. Switch to stateful in workflow settings to enable this.',
    description: 'Tooltip shown when retry is disabled for stateless workflows',
    id: 'ZFkH2i',
  });

  const rootState = useSelector((state: RootState) => state);
  const editLocked = isWorkflowEditLocked(rootState.designerOptions);
  const isCompareCanvasLocked = !nodeId && rootState.compare?.isCompareView && editLocked;
  const metadata = useNodeMetadata(nodeId);
  const isCompareEditable = useIsCompareEditable();
  const compareStatus = useNodeCompareStatus(nodeId);
  const isNodeOrAncestorRemoved = useIsNodeOrAncestorRemovedInCompare(nodeId);
  const canRevertNode =
    isCompareEditable &&
    !editLocked &&
    isRevertibleCompareNode(metadata?.subgraphType) &&
    (compareStatus === 'added' || compareStatus === 'modified' || compareStatus === 'removed');
  const isRemovedGhost = compareStatus === 'removed' || isNodeOrAncestorRemoved;
  const alternateSelectedNodeId = useOperationAlternateSelectedNodeId();

  const selectedNodeIds = useOperationPanelSelectedNodeIds();
  const isMultiSelect = useMemo(() => selectedNodeIds.length > 1 && selectedNodeIds.includes(nodeId), [selectedNodeIds, nodeId]);

  const runInstance = useRunInstance();
  const runMode = useRunMode();
  const runData = useRunData(nodeId);

  const suppressDefaultNodeSelect = useSuppressDefaultNodeSelectFunctionality();
  const nodeSelectCallbackOverride = useNodeSelectAdditionalCallback();

  const handleNodeSelection = useCallback(() => {
    if (nodeSelectCallbackOverride) {
      nodeSelectCallbackOverride(nodeId);
    }
    if (suppressDefaultNodeSelect) {
      dispatch(setSelectedNodeId(nodeId));
    } else {
      dispatch(changePanelNode(nodeId));
    }
  }, [dispatch, nodeId, nodeSelectCallbackOverride, suppressDefaultNodeSelect]);

  const runAfterClick = useCallback(() => {
    handleNodeSelection();
    dispatch(setSelectedPanelActiveTab(RUN_AFTER_PANEL_TAB));
  }, [dispatch, handleNodeSelection]);

  const deleteClick = useCallback(() => {
    dispatch(setShowDeleteModalNodeId(nodeId));
  }, [dispatch, nodeId]);

  const revertClick = useCallback(() => {
    setOpen(false);
    dispatch(revertCompareNode({ nodeId }));
  }, [dispatch, nodeId]);

  const revertText = intl.formatMessage({
    defaultMessage: 'Revert',
    id: 'bOWzMZ',
    description: 'Context menu label to revert an added, modified, or removed action in compare view',
  });

  const pinClick = useCallback(() => {
    dispatch(
      setAlternateSelectedNode({
        nodeId: nodeId === alternateSelectedNodeId ? '' : nodeId,
        updatePanelOpenState: true,
        panelPersistence: 'pinned',
      })
    );
  }, [dispatch, nodeId, alternateSelectedNodeId]);

  const collapseClick = useCallback(() => {
    dispatch(toggleCollapsedActionId(nodeId));
  }, [nodeId, dispatch]);

  const operationFromWorkflow = getRecordEntry(rootState.workflow.operations, nodeId) as LogicAppsV2.OperationDefinition;
  const isTrigger = useMemo(() => metadata?.isTrigger ?? false, [metadata]);
  const operationInfo = useOperationInfo(nodeId);
  const isScopeNode = useMemo(() => isScopeOperation(operationInfo?.type), [operationInfo?.type]);
  const runAfter = shouldDisplayRunAfter(operationFromWorkflow, isTrigger);
  const isAgentOperation = useIsAgentLoop(nodeId);
  const resubmitClick = useCallback(() => {
    WorkflowService().resubmitWorkflow?.(runInstance?.name ?? '', [nodeId]);
  }, [runInstance, nodeId]);

  // Read raw (pre-binding) inputs/outputs from the shared React Query cache.
  // The MonitoringTab populates this cache; we subscribe to get raw data before
  // ManifestOutputsBinder drops properties not in the operation manifest schema.
  const isWorkflowNode = equals(operationInfo?.type, 'workflow');
  const { data: rawInputsOutputs } = useRawInputsOutputs(nodeId, { enabled: isWorkflowNode });

  const runName = useChildWorkflowRunName(nodeId, rawInputsOutputs, isWorkflowNode && open);

  const canShowLogicAppRun = isWorkflowNode && !!runName && !!HostService()?.openMonitorView;

  const showLogicAppRunClick = useCallback(() => {
    const workflowId = getChildWorkflowIdFromInputs(rawInputsOutputs?.inputs);
    if (workflowId && runName) {
      HostService().openMonitorView?.(workflowId, runName);
    }
  }, [rawInputsOutputs?.inputs, runName]);

  const [showCopyCallout, setShowCopyCallout] = useState(false);
  const copyClick = useCallback(() => {
    setShowCopyCallout(true);
    dispatch((isScopeNode ? copyScopeOperation : copyOperation)?.({ nodeId }));
    setCopyCalloutTimeout(setTimeout(() => setShowCopyCallout(false), 3000));
  }, [dispatch, nodeId, isScopeNode]);

  const [copyCalloutTimeout, setCopyCalloutTimeout] = useState<NodeJS.Timeout>();
  const clearCopyCallout = useCallback(() => {
    copyCalloutTimeout && clearTimeout(copyCalloutTimeout);
    setShowCopyCallout(false);
  }, [copyCalloutTimeout]);

  const { screenToFlowPosition } = useReactFlow();

  const onAddNoteClick = useCallback(() => {
    if (menuData?.location) {
      const position = screenToFlowPosition({
        x: menuData.location.x,
        y: menuData.location.y,
      });
      dispatch(addNote(position));
    }
  }, [dispatch, menuData?.location, screenToFlowPosition]);

  const hostNodeContextMenuOptions: DropdownMenuCustomNode[] = useMemo(
    () =>
      isUiInteractionsServiceEnabled()
        ? (UiInteractionsService().getNodeContextMenuItems?.({ graphId: metadata?.graphId, nodeId: nodeId }) ?? []).map((item) => ({
            priority: item?.priority,
            renderCustomComponent: () => <CustomMenu item={item} />,
          }))
        : [],
    [metadata?.graphId, nodeId]
  );

  const actionContextMenuOptions: DropdownMenuCustomNode[] = useMemo(() => {
    isNodeCollapsed;

    const revertOption: DropdownMenuCustomNode[] = canRevertNode
      ? [
          {
            priority: NodeMenuPriorities.Revert,
            renderCustomComponent: () => (
              <MenuItem key={'revert'} icon={<RevertIcon />} onClick={revertClick} data-automation-id={'msla-revert-menu-option'}>
                {revertText}
              </MenuItem>
            ),
          },
        ]
      : [];

    const collapseActionOption = {
      priority: NodeMenuPriorities.Collapse,
      renderCustomComponent: () =>
        isTrigger || isAgentOperation ? null : <CollapseMenuItem key={'collapse'} nodeId={nodeId} onClick={collapseClick} />,
    };
    if (isNodeCollapsed) {
      return [...revertOption, collapseActionOption];
    }

    if (isRemovedGhost) {
      return [
        ...revertOption,
        { priority: NodeMenuPriorities.Pin, renderCustomComponent: () => <PinMenuItem key={'pin'} nodeId={nodeId} onClick={pinClick} /> },
        collapseActionOption,
      ];
    }

    return [
      ...revertOption,
      ...hostNodeContextMenuOptions,
      {
        priority: NodeMenuPriorities.Delete,
        renderCustomComponent: () => (
          <DeleteMenuItem key={'delete'} isTrigger={isTrigger} operationType={operationInfo?.type} onClick={deleteClick} showKey />
        ),
      },
      {
        priority: NodeMenuPriorities.Copy,
        renderCustomComponent: () => <CopyMenuItem key={'copy'} isTrigger={isTrigger} isScope={isScopeNode} onClick={copyClick} showKey />,
      },
      { priority: NodeMenuPriorities.Pin, renderCustomComponent: () => <PinMenuItem key={'pin'} nodeId={nodeId} onClick={pinClick} /> },
      ...(runData?.canResubmit && runMode !== 'Draft'
        ? [
            {
              priority: NodeMenuPriorities.Resubmit,
              renderCustomComponent: () => (
                <ResubmitMenuItem
                  key={'resubmit'}
                  disabled={isStatelessWorkflow}
                  tooltip={isStatelessWorkflow ? statelessRetryDisabledTooltip : undefined}
                  onClick={resubmitClick}
                />
              ),
            },
          ]
        : []),
      ...(canShowLogicAppRun
        ? [
            {
              priority: NodeMenuPriorities.ShowLogicAppRun,
              renderCustomComponent: () => <ShowLogicAppRunMenuItem key={'showLogicAppRun'} onClick={showLogicAppRunClick} />,
            },
          ]
        : []),
      ...(runAfter
        ? [
            {
              priority: NodeMenuPriorities.RunAfter,
              renderCustomComponent: () => <RunAfterMenuItem key={'run after'} onClick={runAfterClick} />,
            },
          ]
        : []),
      collapseActionOption,
    ];
  }, [
    isNodeCollapsed,
    canRevertNode,
    revertClick,
    revertText,
    isRemovedGhost,
    nodeId,
    runData?.canResubmit,
    isStatelessWorkflow,
    statelessRetryDisabledTooltip,
    runAfter,
    isTrigger,
    isAgentOperation,
    collapseClick,
    operationInfo?.type,
    deleteClick,
    isScopeNode,
    copyClick,
    pinClick,
    resubmitClick,
    canShowLogicAppRun,
    showLogicAppRunClick,
    runAfterClick,
    runMode,
    hostNodeContextMenuOptions,
  ]);

  const actionContextMenuItems: JSX.Element[] = actionContextMenuOptions
    .sort((a, b) => (a?.priority ?? NodeMenuPriorities.Default) - (b?.priority ?? NodeMenuPriorities.Default))
    .map((option) => option.renderCustomComponent() as JSX.Element);

  const subgraphMenuItems: JSX.Element[] = useMemo(
    () => [
      ...(canRevertNode
        ? [
            <MenuItem key={'revert'} icon={<RevertIcon />} onClick={revertClick} data-automation-id={'msla-revert-menu-option'}>
              {revertText}
            </MenuItem>,
          ]
        : []),
      ...(isSharedLaneMoreEntryPoint ? hostNodeContextMenuOptions : [])
        .slice()
        .sort((a, b) => (a?.priority ?? NodeMenuPriorities.Default) - (b?.priority ?? NodeMenuPriorities.Default))
        .map((option) => option.renderCustomComponent() as JSX.Element),
      ...(!isRemovedGhost &&
      (metadata?.subgraphType === SUBGRAPH_TYPES.SWITCH_CASE ||
        metadata?.subgraphType === SUBGRAPH_TYPES.AGENT_CONDITION ||
        metadata?.subgraphType === SUBGRAPH_TYPES.MCP_CLIENT)
        ? [<DeleteMenuItem key={'delete'} onClick={deleteClick} showKey />]
        : []),
    ],
    [
      canRevertNode,
      revertClick,
      revertText,
      deleteClick,
      isRemovedGhost,
      metadata?.subgraphType,
      hostNodeContextMenuOptions,
      isSharedLaneMoreEntryPoint,
    ]
  );

  const graphMenuItems: JSX.Element[] = useMemo(
    () => [<ExpandCollapseMenuItem key={'expand-collapse'} menuKey={'expand-collapse'} nodeId={nodeId} />],
    [nodeId]
  );

  const canvasMenuItems = useMemo(
    () => (isCompareCanvasLocked ? [] : [<AddNoteMenuItem onClick={onAddNoteClick} key="add-note" />]),
    [isCompareCanvasLocked, onAddNoteClick]
  );

  const bulkDeleteClick = useCallback(() => {
    setOpen(false);
    dispatch(setShowMultiSelectDeleteModal(true));
  }, [dispatch]);

  const bulkCopyClick = useCallback(() => {
    setOpen(false);
    setShowCopyCallout(true);
    dispatch(copyOperations({ nodeIds: selectedNodeIds }));
    setCopyCalloutTimeout(setTimeout(() => setShowCopyCallout(false), 3000));
  }, [dispatch, selectedNodeIds]);

  const bulkCutClick = useCallback(() => {
    setOpen(false);
    setShowCopyCallout(true);
    dispatch(cutOperations({ nodeIds: selectedNodeIds }));
    setCopyCalloutTimeout(setTimeout(() => setShowCopyCallout(false), 3000));
  }, [dispatch, selectedNodeIds]);

  const bulkMenuItems = useMemo(() => {
    const deleteText = intl.formatMessage(
      {
        defaultMessage: 'Delete {count} actions',
        id: 'Spxi/T',
        description: 'Context menu label to delete multiple selected actions',
      },
      { count: selectedNodeIds.length }
    );
    const copyText = intl.formatMessage(
      {
        defaultMessage: 'Copy {count} actions',
        id: 'BnRLjw',
        description: 'Context menu label to copy multiple selected actions',
      },
      { count: selectedNodeIds.length }
    );
    const cutText = intl.formatMessage(
      {
        defaultMessage: 'Cut {count} actions',
        id: 'gxAtNf',
        description: 'Context menu label to cut multiple selected actions',
      },
      { count: selectedNodeIds.length }
    );
    return [
      <MenuItem
        key={'bulk-cut'}
        icon={<BulkCutIcon />}
        disabled={editLocked}
        onClick={bulkCutClick}
        data-automation-id={'msla-bulk-cut-menu-option'}
      >
        {cutText}
      </MenuItem>,
      <MenuItem key={'bulk-copy'} icon={<BulkCopyIcon />} onClick={bulkCopyClick} data-automation-id={'msla-bulk-copy-menu-option'}>
        {copyText}
      </MenuItem>,
      <WorkflowExtractionAction key="bulk-extract" variant="menuItem" onClick={() => setOpen(false)} />,
      <MenuItem
        key={'bulk-delete'}
        icon={<BulkDeleteIcon />}
        disabled={editLocked}
        onClick={bulkDeleteClick}
        data-automation-id={'msla-bulk-delete-menu-option'}
      >
        {deleteText}
      </MenuItem>,
    ];
  }, [intl, selectedNodeIds.length, bulkDeleteClick, bulkCopyClick, bulkCutClick, editLocked]);

  const menuItems = useMemo(() => {
    // If no node id, show canvas menu items
    if (!nodeId) {
      return canvasMenuItems;
    }

    // If the right-clicked node is part of a multi-selection, show bulk actions
    if (isMultiSelect && !isSharedLaneMoreEntryPoint) {
      return bulkMenuItems;
    }

    const items: JSX.Element[] = [];

    if (metadata?.subgraphType === SUBGRAPH_TYPES.UNTIL_DO) {
      // Do-Until is a special case, we show normal action context menu items
      items.push(...actionContextMenuItems);
    } else {
      // For all other subgraph types, we show the subgraph context menu items
      items.push(...(metadata?.subgraphType ? subgraphMenuItems : actionContextMenuItems));
    }

    if ((metadata?.subgraphType && metadata?.subgraphType !== SUBGRAPH_TYPES.MCP_CLIENT) || isScopeNode) {
      // For subgraphs (except MCP_CLIENT) and scope nodes, we show graph context menu items
      items.push(...graphMenuItems);
    }

    return items;
  }, [
    nodeId,
    canvasMenuItems,
    isMultiSelect,
    isSharedLaneMoreEntryPoint,
    bulkMenuItems,
    metadata?.subgraphType,
    isScopeNode,
    actionContextMenuItems,
    subgraphMenuItems,
    graphMenuItems,
  ]);

  return (
    <>
      <CardContextMenu
        contextMenuLocation={menuData?.location}
        menuItems={menuItems}
        open={open && !isCompareCanvasLocked}
        title={title}
        setOpen={(o) => setOpen(o)}
      />
      {showCopyCallout ? <CopyTooltip id={nodeId} location={menuData?.location} hideTooltip={clearCopyCallout} /> : null}
    </>
  );
};
