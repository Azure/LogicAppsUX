import { openPanel, useNodesInitialized, onUndoClick, onRedoClick, useCanUndo, useCanRedo } from '../core';
import { useIsUnsupportedMultipleTriggers } from '../core/BJSWorkflowProvider';
import { usePreloadOperationsQuery, usePreloadConnectorsQuery } from '../core/queries/browse';
import {
  useMonitoringView,
  useReadOnly,
  useHostOptions,
  useIsVSCode,
  useIsDarkMode,
  useSharedNodeUi,
} from '../core/state/designerOptions/designerOptionsSelectors';
import { useOperationPanelSelectedNodeId, useOperationPanelSelectedNodeIds } from '../core/state/panel/panelSelectors';
import { useIsNodeOrAncestorRemovedInCompare } from '../core/state/compare';
import { isNodeOrAncestorRemovedInCompare } from '../core/utils/compare';
import { setNodeSelection } from '../core/state/panel/panelSlice';
import { setShowDeleteModalNodeId, setShowMultiSelectDeleteModal } from '../core/state/designerView/designerViewSlice';
import { useAllSelectableNodeIds, useRunInstance } from '../core/state/workflow/workflowSelectors';
import { copyOperation, copyOperations, cutOperations, duplicateOperations } from '../core/actions/bjsworkflow/copypaste';
import type { AppDispatch, RootState } from '../core/store';
import Controls from './Controls';
import Minimap from './Minimap';
import DeleteModal from './common/DeleteModal/DeleteModal';
import { MultiSelectDeleteModal } from './common/DeleteModal/MultiSelectDeleteModal';
import { DesignerDialog } from './DesignerDialog';
import { PanelRoot } from './panel/panelRoot';
import { tokens } from '@fluentui/react-components';
import { css, setLayerHostSelector } from '@fluentui/react';
import { mergeClasses, PanelLocation, MultiTriggerUnsupportedMessage } from '@microsoft/designer-ui';
import type { CustomPanelLocation } from '@microsoft/designer-ui';
import { HostService } from '@microsoft/logic-apps-shared';
import { useEffect, useMemo, useRef } from 'react';
import KeyboardBackendFactory, { isKeyboardDragTrigger } from 'react-dnd-accessible-backend';
import { HTML5Backend } from 'react-dnd-html5-backend';
import { DndProvider, createTransition, MouseTransition } from 'react-dnd-multi-backend';
import { useHotkeys } from 'react-hotkeys-hook';
import { useQuery } from '@tanstack/react-query';
import { useDispatch, useSelector } from 'react-redux';
import { Background, ReactFlowProvider } from '@xyflow/react';
import type { BackgroundProps } from '@xyflow/react';
import { PerformanceDebugTool } from './common/PerformanceDebug/PerformanceDebug';
import { CanvasFinder } from './CanvasFinder';
import { DesignerContextualMenu } from './common/DesignerContextualMenu/DesignerContextualMenu';
import { EdgeContextualMenu } from './common/EdgeContextualMenu/EdgeContextualMenu';
import { DragPanMonitor } from './common/DragPanMonitor/DragPanMonitor';
import { CanvasSizeMonitor } from './CanvasSizeMonitor';
import DesignerReactFlow from './DesignerReactFlow';
import { RunHistoryPanel } from './panel';
import { useDesignerStyles } from './Designer.styles';
import { RunDisplay } from './RunDisplay';
import { CompareDisplay, type CompareDisplayAction } from './CompareDisplay';
import { KindChangeDialog } from './common/KindChangeDialog/KindChangeDialog';
import { WorkflowExtractionDialog } from './panel/multiSelectPanel/workflowExtraction';
import { designerUiTokens } from '@microsoft/designer-ui-v2';

export interface DesignerProps {
  backgroundProps?: BackgroundProps;
  panelLocation?: PanelLocation;
  customPanelLocations?: CustomPanelLocation[];
  displayRuntimeInfo?: boolean;
  compareActions?: CompareDisplayAction[];
}

export const SearchPreloader = () => {
  usePreloadOperationsQuery();
  usePreloadConnectorsQuery();
  return null;
};

export const Designer = (props: DesignerProps) => {
  const { backgroundProps, panelLocation = PanelLocation.Right, customPanelLocations, compareActions } = props;

  const isVSCode = useIsVSCode();
  const readOnly = useReadOnly();
  const isMonitoringView = useMonitoringView();
  const extractionOpen = useSelector((state: RootState) => !!state.designerView.workflowExtractionDialogOpen);
  const isReadOnly = readOnly || extractionOpen;
  const canEdit = !isReadOnly && !isMonitoringView;
  const dispatch = useDispatch<AppDispatch>();

  const isDarkMode = useIsDarkMode();
  const sharedOption = useSharedNodeUi();

  const styles = useDesignerStyles();

  const designerContainerRef = useRef<HTMLDivElement>(null);

  const canvasRef = useRef<HTMLDivElement>(null);

  useEffect(() => setLayerHostSelector('#msla-layer-host'), []);
  const KeyboardTransition = createTransition('keydown', (event) => {
    if (!isKeyboardDragTrigger(event as KeyboardEvent)) {
      return false;
    }
    event.preventDefault();
    return true;
  });

  useHotkeys(
    ['meta+shift+p', 'ctrl+shift+p'],
    (event) => {
      event.preventDefault();
      dispatch(openPanel({ panelMode: 'NodeSearch' }));
    },
    { enabled: !isVSCode && !extractionOpen }
  );

  useHotkeys(
    ['meta+alt+p', 'ctrl+alt+p', 'meta+option+p', 'ctrl+option+p'],
    (event) => {
      event.preventDefault();
      dispatch(openPanel({ panelMode: 'NodeSearch' }));
    },
    { enabled: isVSCode && !extractionOpen }
  );

  const canUndo = useCanUndo();
  const canRedo = useCanRedo();

  useHotkeys(
    ['meta+z', 'ctrl+z'],
    (event) => {
      event.preventDefault();
      dispatch(onUndoClick());
    },
    { enabled: canEdit && canUndo }
  );

  useHotkeys(
    ['meta+y', 'ctrl+y', 'meta+shift+z', 'ctrl+shift+z'],
    (event) => {
      event.preventDefault();
      dispatch(onRedoClick());
    },
    { enabled: canEdit && canRedo }
  );

  const selectedNodeId = useOperationPanelSelectedNodeId();
  const selectedNodeIds = useOperationPanelSelectedNodeIds();
  const isSelectedNodeRemovedInCompare = useIsNodeOrAncestorRemovedInCompare(selectedNodeId);
  const hasDeletableMultiSelection = useSelector((state: RootState) =>
    selectedNodeIds.some((id) => !isNodeOrAncestorRemovedInCompare(state.compare, state.workflow?.nodesMetadata, id))
  );
  const allSelectableNodeIds = useAllSelectableNodeIds();

  // Delete / Backspace: open the delete confirmation for the current selection (single or multi).
  useHotkeys(
    ['delete', 'backspace'],
    (event) => {
      if (selectedNodeIds.length > 1) {
        if (!hasDeletableMultiSelection) {
          return;
        }
        event.preventDefault();
        dispatch(setShowMultiSelectDeleteModal(true));
      } else if (selectedNodeId && !isSelectedNodeRemovedInCompare) {
        event.preventDefault();
        dispatch(setShowDeleteModalNodeId(selectedNodeId));
      }
    },
    { enabled: canEdit }
  );

  // Ctrl/Cmd+D: duplicate the selected node(s) directly below themselves.
  useHotkeys(
    ['meta+d', 'ctrl+d'],
    (event) => {
      event.preventDefault();
      const idsToDuplicate = selectedNodeIds.length > 0 ? selectedNodeIds : selectedNodeId ? [selectedNodeId] : [];
      if (idsToDuplicate.length > 0) {
        dispatch(duplicateOperations({ nodeIds: idsToDuplicate }));
      }
    },
    { enabled: canEdit }
  );

  // Ctrl/Cmd+C: copy selected node(s) to clipboard.
  useHotkeys(
    ['meta+c', 'ctrl+c'],
    (event) => {
      event.preventDefault();
      if (selectedNodeIds.length > 1) {
        dispatch(copyOperations({ nodeIds: selectedNodeIds }));
      } else if (selectedNodeId) {
        dispatch(copyOperation({ nodeId: selectedNodeId }));
      }
    },
    { enabled: !isReadOnly }
  );

  // Ctrl/Cmd+X: cut selected node(s) (copy + delete).
  useHotkeys(
    ['meta+x', 'ctrl+x'],
    (event) => {
      event.preventDefault();
      if (selectedNodeIds.length > 1) {
        dispatch(cutOperations({ nodeIds: selectedNodeIds }));
      } else if (selectedNodeId) {
        dispatch(cutOperations({ nodeIds: [selectedNodeId] }));
      }
    },
    { enabled: canEdit }
  );

  // Ctrl/Cmd+A: select all actions on the canvas.
  useHotkeys(
    ['meta+a', 'ctrl+a'],
    (event) => {
      event.preventDefault();
      if (allSelectableNodeIds.length > 0) {
        dispatch(setNodeSelection(allSelectableNodeIds));
      }
    },
    { enabled: !isReadOnly }
  );

  const DND_OPTIONS: any = {
    backends: [
      {
        id: 'html5',
        backend: HTML5Backend,
        transition: MouseTransition,
      },
      {
        id: 'keyboard',
        backend: KeyboardBackendFactory,
        context: { window, document },
        preview: true,
        transition: KeyboardTransition,
      },
    ],
  };

  const isInitialized = useNodesInitialized();
  const preloadSearch = useMemo(() => !(isMonitoringView || isReadOnly) && isInitialized, [isMonitoringView, isReadOnly, isInitialized]);

  // Adding recurrence interval to the query to access outside of functional components
  const recurrenceInterval = useHostOptions().recurrenceInterval;
  useQuery({
    queryKey: ['recurrenceInterval'],
    initialData: recurrenceInterval,
    queryFn: () => {
      return recurrenceInterval ?? null;
    },
  });

  // Adding workflowKind (stateful or stateless) to the query to access outside of functional components
  const workflowKind = useSelector((state: RootState) => state.workflow.workflowKind);
  // This delayes the query until the workflowKind is available
  useQuery({ queryKey: ['workflowKind'], initialData: undefined, enabled: !!workflowKind, queryFn: () => workflowKind });

  // Consumption workflows have no workflowKind; Standard sets it to stateful/stateless/agentic/agent.
  const isStandard = !!workflowKind;
  const hasUnsupportedMultipleTriggers = useIsUnsupportedMultipleTriggers();
  const runInstance = useRunInstance();

  // Neither Consumption nor Standard support designer/monitoring rendering of workflows with more
  // than one trigger, so no graph/designer state was initialized for this workflow (see
  // BJSWorkflowProvider's pre-check, which makes BJSDeserializer's RENDER_MULTIPLE_TRIGGERS throw
  // unreachable in the normal flow). Only the canvas/graph region is replaced with a centered
  // message here -- the surrounding shell (run-history panel, side panels, and other host-facing
  // controls) still renders and functions normally.
  const canShowRunDetails = !isStandard && isMonitoringView && !!runInstance?.id;

  return (
    <DndProvider options={DND_OPTIONS}>
      {preloadSearch ? <SearchPreloader /> : null}
      <div
        ref={designerContainerRef}
        className={mergeClasses('msla-designer-canvas', 'msla-panel-mode', styles.vars, isDarkMode ? styles.darkVars : styles.lightVars)}
      >
        <ReactFlowProvider>
          <RunHistoryPanel />
          <div style={{ flexGrow: 1, display: 'flex', flexDirection: 'row', position: 'relative' }} ref={canvasRef}>
            {hasUnsupportedMultipleTriggers ? (
              <MultiTriggerUnsupportedMessage
                isStandard={isStandard}
                onRunDetailsClick={canShowRunDetails ? () => HostService().openRunDetails?.(runInstance!.id) : undefined}
              />
            ) : (
              <DesignerReactFlow canvasRef={canvasRef}>
                {backgroundProps ? (
                  <Background {...backgroundProps} />
                ) : sharedOption ? (
                  // The shared canvas role resolves inside DesignerUiScope and falls back to Background1 outside it,
                  // so hosts that do not mount the scope keep the previous flag-on color.
                  <Background bgColor={designerUiTokens.canvasBackground} />
                ) : (
                  <Background
                    bgColor={isDarkMode ? (isReadOnly ? '#80808010' : undefined) : tokens.colorNeutralBackground2}
                    color={isReadOnly ? '#00000000' : '#80808080'}
                    size={2}
                    // gap={[19.9, 20.3333]} // I don't know why, but it renders not exact by default
                    gap={[20, 20]}
                    offset={[10, 10]}
                  />
                )}
                <DeleteModal />
                <MultiSelectDeleteModal />
                <DesignerDialog containerRef={designerContainerRef} />
                <DesignerContextualMenu />
                <EdgeContextualMenu />
                <RunDisplay />
                <CompareDisplay actions={compareActions} />
                <div className={css('msla-designer-tools', panelLocation === PanelLocation.Left && 'left-panel')}>
                  <Controls canvasRef={canvasRef} />
                  <Minimap />
                </div>
              </DesignerReactFlow>
            )}
          </div>
          <PanelRoot
            panelContainerRef={designerContainerRef}
            panelLocation={panelLocation}
            customPanelLocations={customPanelLocations}
            isResizeable={true}
          />
          <PerformanceDebugTool />
          <CanvasFinder />
          <CanvasSizeMonitor canvasRef={canvasRef} />
          <DragPanMonitor canvasRef={canvasRef} />
          <KindChangeDialog />
          <WorkflowExtractionDialog />
        </ReactFlowProvider>
        <div id={'msla-layer-host'} className={styles.layerHost} />
      </div>
    </DndProvider>
  );
};
