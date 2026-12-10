import { openPanel } from '../core';
import { useShowMinimap } from '../core/state/designerView/designerViewSelectors';
import { toggleMinimap } from '../core/state/designerView/designerViewSlice';
import { LogEntryLevel, LoggerService } from '@microsoft/logic-apps-shared';
import { useIntl } from 'react-intl';
import { useDispatch } from 'react-redux';
import { ControlButton, Controls, useReactFlow, useStore } from '@xyflow/react';
import type { ReactFlowState } from '@xyflow/react';
import CollapseExpandControl from './common/controls/collapseExpandControl';
import { AddRegular, MapFilled, MapRegular, SearchRegular, SubtractRegular, ZoomFitRegular } from '@fluentui/react-icons';
import { useMemo, useRef, type RefObject } from 'react';
import { fitDesignerViewport } from './designerViewport';

const ZOOM_STEP = 1.2;
const ZOOM_ANIMATION_DURATION = 250;

export const searchControlId = 'control-search-button';
export const minimapControlId = 'control-minimap-button';
export const zoomFitControlId = 'control-zoom-fit-button';
export const zoomInControlId = 'control-zoom-in-button';
export const zoomOutControlId = 'control-zoom-out-button';

const CustomControls = ({ canvasRef }: { canvasRef?: RefObject<HTMLDivElement> }) => {
  const intl = useIntl();
  const dispatch = useDispatch();
  const showMinimap = useShowMinimap();
  const searchId = 'control-search-button';

  const flow = useReactFlow();
  const { zoomIn, zoomOut } = flow;
  const pendingZoomRef = useRef<{ target: number; expiresAt: number } | null>(null);

  // Select only node/edge counts and zoom bounds to avoid unnecessary re-renders
  const nodeCount = useStore((state: ReactFlowState) => state.nodes.length);
  const edgeCount = useStore((state: ReactFlowState) => state.edges.length);
  const minZoom = useStore((state: ReactFlowState) => state.minZoom) ?? 0.05;
  const maxZoom = useStore((state: ReactFlowState) => state.maxZoom) ?? 2;

  // Calculate toolbar tabIndex to come after all workflow elements
  // Each node has nodeIndex and nodeLeafIndex, edges have edgeIndex
  // So we need: (nodes * 2) + edges + 1 to ensure toolbar comes last
  const toolbarTabIndex = useMemo(() => {
    return nodeCount * 2 + edgeCount + 1;
  }, [nodeCount, edgeCount]);

  const minimapToggleClick = () => {
    LoggerService().log({
      area: 'CustomControls:onToggleMiniMapClick',
      level: LogEntryLevel.Verbose,
      message: 'Minimap toggled.',
    });
    dispatch(toggleMinimap());
  };

  const searchToggleClick = () => {
    LoggerService().log({
      area: 'CustomControls:searchToggleClick',
      level: LogEntryLevel.Verbose,
      message: 'Node search opened.',
    });
    dispatch(openPanel({ panelMode: 'NodeSearch', focusReturnElementId: searchId }));
  };

  const minimapAria = intl.formatMessage({
    defaultMessage: 'Toggle minimap',
    id: 'yOyeBT',
    description: 'Turn the minimap on or off',
  });

  const searchAria = intl.formatMessage({
    defaultMessage: 'Search workflow actions',
    id: 'yqF/Ew',
    description: 'Aria label for a button that opens a search panel to search the actions in the users workflow',
  });

  const zoomFitAria = intl.formatMessage({
    defaultMessage: 'Zoom view to fit',
    id: 'nAEN7n',
    description: 'Aria label for a button that fits the workflow to the window',
  });
  const zoomInAria = intl.formatMessage({
    defaultMessage: 'Zoom in',
    id: 'LeR+TX',
    description: 'Aria label for a button that zooms in on the workflow',
  });
  const zoomOutAria = intl.formatMessage({
    defaultMessage: 'Zoom out',
    id: 'JyYLq1',
    description: 'Aria label for a button that zooms out on the workflow',
  });

  const zoomFitClick = () => {
    pendingZoomRef.current = null;
    const options = { duration: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : ZOOM_ANIMATION_DURATION };
    LoggerService().log({
      area: 'CustomControls:onFitWindowClick',
      level: LogEntryLevel.Verbose,
      message: 'Canvas control clicked.',
    });
    if (canvasRef?.current) {
      fitDesignerViewport(flow, canvasRef.current, options);
    } else {
      const nodes = flow.getNodes().filter((node) => !node.hidden);
      if (nodes.length) {
        flow.fitBounds(flow.getNodesBounds(nodes), options);
      }
    }
  };

  const clampZoom = (zoom: number) => Math.min(maxZoom, Math.max(minZoom, zoom));

  const applyZoomStep = (factor: number, fallback: (options: { duration: number }) => void) => {
    const duration = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : ZOOM_ANIMATION_DURATION;
    if (duration === 0) {
      pendingZoomRef.current = null;
      fallback({ duration: 0 });
      return;
    }

    const now = Date.now();
    if (pendingZoomRef.current && now < pendingZoomRef.current.expiresAt && typeof flow.zoomTo === 'function') {
      const target = clampZoom(pendingZoomRef.current.target * factor);
      pendingZoomRef.current = { target, expiresAt: now + duration };
      flow.zoomTo(target, { duration });
      return;
    }

    if (typeof flow.getZoom === 'function') {
      pendingZoomRef.current = { target: clampZoom(flow.getZoom() * factor), expiresAt: now + duration };
    }
    fallback({ duration });
  };

  const zoomInClick = () => {
    LoggerService().log({
      area: 'CustomControls:onZoomInClick',
      level: LogEntryLevel.Verbose,
      message: 'Canvas control clicked.',
    });
    applyZoomStep(ZOOM_STEP, zoomIn);
  };

  const zoomOutClick = () => {
    LoggerService().log({
      area: 'CustomControls:onZoomOutClick',
      level: LogEntryLevel.Verbose,
      message: 'Canvas control clicked.',
    });
    applyZoomStep(1 / ZOOM_STEP, zoomOut);
  };

  return (
    <Controls showFitView={false} showInteractive={false} showZoom={false}>
      <CollapseExpandControl tabIndex={toolbarTabIndex} />
      <ControlButton id={zoomInControlId} aria-label={zoomInAria} title={zoomInAria} onClick={zoomInClick} tabIndex={toolbarTabIndex}>
        <AddRegular />
      </ControlButton>
      <ControlButton id={zoomOutControlId} aria-label={zoomOutAria} title={zoomOutAria} onClick={zoomOutClick} tabIndex={toolbarTabIndex}>
        <SubtractRegular />
      </ControlButton>
      <ControlButton id={zoomFitControlId} aria-label={zoomFitAria} title={zoomFitAria} onClick={zoomFitClick} tabIndex={toolbarTabIndex}>
        <ZoomFitRegular />
      </ControlButton>
      <ControlButton id={searchId} aria-label={searchAria} title={searchAria} onClick={searchToggleClick} tabIndex={toolbarTabIndex}>
        <SearchRegular />
      </ControlButton>
      <ControlButton
        id={minimapControlId}
        aria-label={minimapAria}
        title={minimapAria}
        onClick={minimapToggleClick}
        tabIndex={toolbarTabIndex}
      >
        {showMinimap ? <MapFilled /> : <MapRegular />}
      </ControlButton>
    </Controls>
  );
};

export default CustomControls;
