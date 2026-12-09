import React from 'react';
import { useResizeObserver } from '@react-hookz/web';
import { useReactFlow } from '@xyflow/react';
import { useLayout } from '../core/graphlayout';
import { useIsPanelCollapsed, useOperationPanelSelectedNodeId } from '../core/state/panel/panelSelectors';
import { DEFAULT_NODE_SIZE } from '../core/utils/graph';
import { clamp } from '@microsoft/logic-apps-shared';

const PANEL_CLEARANCE = 24;

interface Size {
  width: number;
  height: number;
  zoom?: number;
}

interface CanvasRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface CanvasSizeMonitorProps {
  canvasRef: React.RefObject<Element>;
}

export const CanvasSizeMonitor = (props: CanvasSizeMonitorProps) => {
  const { canvasRef } = props;

  const { getViewport, setViewport, getInternalNode } = useReactFlow();
  const [_nodes, _edges, flowSize] = useLayout();
  const selectedNodeId = useOperationPanelSelectedNodeId();
  const isPanelCollapsed = useIsPanelCollapsed();

  const selectedNodeIdRef = React.useRef(selectedNodeId);
  selectedNodeIdRef.current = selectedNodeId;
  const isPanelCollapsedRef = React.useRef(isPanelCollapsed);
  isPanelCollapsedRef.current = isPanelCollapsed;

  const initialRect = canvasRef.current?.getBoundingClientRect();
  const prevRect = React.useRef<CanvasRect | null>(
    initialRect && (initialRect.width > 0 || initialRect.height > 0)
      ? { left: initialRect.left, top: initialRect.top, width: initialRect.width, height: initialRect.height }
      : null
  );

  const getTranslateExtent = React.useCallback(
    ({
      width,
      height,
      zoom = 1,
    }: Size): {
      x: { min: number; max: number };
      y: { min: number; max: number };
    } => {
      const padding = 64 * zoom;
      const [flowWidth, flowHeight] = flowSize;

      return {
        x: {
          min: -flowWidth * zoom + DEFAULT_NODE_SIZE.width * zoom + padding,
          max: width - DEFAULT_NODE_SIZE.width * zoom - padding,
        },
        y: {
          min: -flowHeight * zoom + DEFAULT_NODE_SIZE.height * zoom + padding,
          max: height - DEFAULT_NODE_SIZE.height * zoom - padding,
        },
      };
    },
    [flowSize]
  );

  const updateCanvas = React.useCallback(
    ({ width, height }: Size) => {
      const currentRect = canvasRef.current?.getBoundingClientRect();
      const left = currentRect?.left ?? prevRect.current?.left ?? 0;
      const top = currentRect?.top ?? prevRect.current?.top ?? 0;

      if (!prevRect.current) {
        prevRect.current = { left, top, width, height };
        return;
      }

      const prev = prevRect.current;
      const leftDiff = left - prev.left;
      const topDiff = top - prev.top;
      const widthShrank = width < prev.width;
      prevRect.current = { left, top, width, height };

      const v = getViewport();
      // Keep the graph stationary in screen space when the canvas origin moves (e.g. a left-side panel).
      let nextX = v.x - leftDiff;
      let nextY = v.y - topDiff;

      const nodeId = selectedNodeIdRef.current;
      if (widthShrank && !isPanelCollapsedRef.current && nodeId) {
        const targetNode = getInternalNode(`${nodeId}-#scope`) ?? getInternalNode(`${nodeId}-#subgraph`) ?? getInternalNode(nodeId);
        if (targetNode) {
          const nodeX = targetNode.internals?.positionAbsolute?.x ?? targetNode.position.x;
          const nodeWidth = targetNode.measured?.width ?? DEFAULT_NODE_SIZE.width;
          const nodeLeft = nodeX * v.zoom + nextX;
          const nodeRight = (nodeX + nodeWidth) * v.zoom + nextX;

          if (leftDiff > 0) {
            // Left edge moved inward: shift right only if the left panel would cover the selected node.
            if (nodeLeft < PANEL_CLEARANCE && nodeRight < width - PANEL_CLEARANCE) {
              nextX += Math.min(PANEL_CLEARANCE - nodeLeft, width - PANEL_CLEARANCE - nodeRight);
            }
          } else if (nodeRight > width - PANEL_CLEARANCE && nodeLeft > PANEL_CLEARANCE) {
            // Right edge moved inward: shift left only if the right panel would cover the selected node.
            nextX += Math.max(width - PANEL_CLEARANCE - nodeRight, PANEL_CLEARANCE - nodeLeft);
          }
        }
      }

      const translateExtent = getTranslateExtent({ width, height, zoom: v.zoom });

      nextX = clamp(nextX, translateExtent.x.min, translateExtent.x.max);
      nextY = clamp(nextY, translateExtent.y.min, translateExtent.y.max);

      if (nextX !== v.x || nextY !== v.y) {
        setViewport({ ...v, x: nextX, y: nextY });
      }
    },
    [canvasRef, getViewport, setViewport, getInternalNode, getTranslateExtent]
  );

  useResizeObserver(canvasRef, (el) => updateCanvas(el.contentRect));

  return null;
};
