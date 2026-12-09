import { openPanel } from '../core';
import { useShowMinimap } from '../core/state/designerView/designerViewSelectors';
import { toggleMinimap } from '../core/state/designerView/designerViewSlice';
import { LogEntryLevel, LoggerService } from '@microsoft/logic-apps-shared';
import { useIntl } from 'react-intl';
import { useDispatch } from 'react-redux';
import { ControlButton, Controls, useReactFlow } from '@xyflow/react';
import CollapseExpandControl from './common/controls/collapseExpandControl';
import { ZoomInRegular, ZoomOutRegular, MapFilled, MapRegular, SearchRegular, ZoomFitRegular } from '@fluentui/react-icons';
import type { RefObject } from 'react';
import { useLayout } from '../core/graphlayout';
import { fitNativeDesignerViewport, fitSharedDesignerViewport } from './designerViewport';
import { useSharedNodeUi } from '../core/state/designerOptions/designerOptionsSelectors';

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
  const [nodes, , flowSize] = useLayout();
  const sharedOption = useSharedNodeUi();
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
    const options = { duration: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 250 };
    LoggerService().log({
      area: 'CustomControls:onFitWindowClick',
      level: LogEntryLevel.Verbose,
      message: 'Canvas control clicked.',
    });
    const shared = nodes.length ? nodes.some((node) => (node.data.presentation as { shared?: boolean } | undefined)?.shared) : sharedOption;
    if (canvasRef?.current && shared) {
      fitSharedDesignerViewport(flow, canvasRef.current, flowSize, options);
    } else if (canvasRef?.current) {
      fitNativeDesignerViewport(flow, canvasRef.current, options);
    } else {
      // fitView ignores unmeasured, culled nodes; public bounds also include their initial dimensions.
      const visibleNodes = flow.getNodes().filter((node) => !node.hidden);
      if (visibleNodes.length) {
        flow.fitBounds(flow.getNodesBounds(visibleNodes), options);
      }
    }
  };

  const zoomInClick = () => {
    LoggerService().log({
      area: 'CustomControls:onZoomInClick',
      level: LogEntryLevel.Verbose,
      message: 'Canvas control clicked.',
    });
    zoomIn({ duration: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 250 });
  };

  const zoomOutClick = () => {
    LoggerService().log({
      area: 'CustomControls:onZoomOutClick',
      level: LogEntryLevel.Verbose,
      message: 'Canvas control clicked.',
    });
    zoomOut({ duration: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 250 });
  };

  return (
    <Controls showFitView={false} showInteractive={false} showZoom={false}>
      <CollapseExpandControl />
      <ControlButton id={zoomInControlId} aria-label={zoomInAria} title={zoomInAria} onClick={zoomInClick}>
        <ZoomInRegular />
      </ControlButton>
      <ControlButton id={zoomOutControlId} aria-label={zoomOutAria} title={zoomOutAria} onClick={zoomOutClick}>
        <ZoomOutRegular />
      </ControlButton>
      <ControlButton id={zoomFitControlId} aria-label={zoomFitAria} title={zoomFitAria} onClick={zoomFitClick}>
        <ZoomFitRegular />
      </ControlButton>
      <ControlButton id={searchId} aria-label={searchAria} title={searchAria} onClick={searchToggleClick}>
        <SearchRegular />
      </ControlButton>
      <ControlButton aria-label={minimapAria} title={minimapAria} onClick={minimapToggleClick}>
        {showMinimap ? <MapFilled /> : <MapRegular />}
      </ControlButton>
    </Controls>
  );
};

export default CustomControls;
