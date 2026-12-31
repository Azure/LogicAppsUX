import type {
  Node,
  Connection,
  Edge,
  EdgeTypes,
  NodeChange,
  ReactFlowInstance,
  NodeDimensionChange,
  XYPosition,
  OnSelectionChangeParams,
} from '@xyflow/react';
import { tokens } from '@fluentui/react-components';
import { ReactFlow, SelectionMode, useUpdateNodeInternals } from '@xyflow/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import {
  agentOperation,
  containsIdTag,
  customLengthGuid,
  guid,
  removeIdTag,
  WORKFLOW_NODE_TYPES,
  DEFAULT_NOTE_SIZE,
  type WorkflowNodeType,
} from '@microsoft/logic-apps-shared';
import { useDispatch } from 'react-redux';
import { useCompareEdges, useCompareNodes } from '../core/state/compare';
import { getEdgeCompareKey } from '../core/utils/compare';
import { useResizeObserver } from '@react-hookz/web';
import { useIntl } from 'react-intl';

import { useAllAgentIds, useDisconnectedNodes, useIsGraphEmpty, useNodesMetadata } from '../core/state/workflow/workflowSelectors';
import { useNodesInitialized } from '../core/state/operation/operationSelector';
import { setFlowErrors, updateNodeSizes } from '../core/state/workflow/workflowSlice';
import { addOperation, type AppDispatch } from '../core';
import { clearPanel, expandDiscoveryPanel, setNodeSelection } from '../core/state/panel/panelSlice';
import { useOperationPanelSelectedNodeIds } from '../core/state/panel/panelSelectors';
import { addOperationRunAfter, removeOperationRunAfter } from '../core/actions/bjsworkflow/runafter';
import { useClampPan, useIsA2AWorkflow } from '../core/state/designerView/designerViewSelectors';
import { DEFAULT_NODE_SIZE, getNodePresentation } from '../core/utils/graph';
import { DraftEdge } from './connections/draftEdge';
import { useLoopGroupHover } from './CustomNodes/useLoopGroupHover';
import { MergeHoverContext } from './connections/mergeHover';
import { useIsDarkMode, useReadOnly, useSharedNodeUi } from '../core/state/designerOptions/designerOptionsSelectors';
import { useLayout } from '../core/graphlayout';
import { DesignerFlowViewPadding } from '../core/utils/designerLayoutHelpers';
import { addAgentHandoff } from '../core/actions/bjsworkflow/handoff';
import { setNodeContextMenuData } from '../core/state/designerView/designerViewSlice';
import { useDraftNotes, useNotes } from '../core/state/notes/notesSelectors';
import { updateNote } from '../core/state/notes/notesSlice';

import GraphNode from './CustomNodes/GraphContainerNode';
import HiddenNode from './CustomNodes/HiddenNode';
import OperationNode from './CustomNodes/OperationCardNode';
import PlaceholderNode from './CustomNodes/PlaceholderNode';
import CollapsedNode from './CustomNodes/CollapsedCardNode';
import ScopeCardNode from './CustomNodes/ScopeCardNode';
import SubgraphCardNode from './CustomNodes/SubgraphCardNode';
import NoteNode from './CustomNodes/NoteNode';
import ButtonEdge from './connections/edge';
import HandoffEdge from './connections/handoffEdge';
import HiddenEdge from './connections/hiddenEdge';
import { OnlyEdge } from './connections/onlyEdge';
import { NodeNavigation } from './NodeNavigation';
import { designerUiTokens, useNodeOverviewStyles } from '@microsoft/designer-ui-v2';
import { DESIGNER_MIN_ZOOM, fitSharedDesignerViewport } from './designerViewport';

export const isValidDesignerConnection = (
  connection: Pick<Connection, 'source' | 'target'>,
  edges: readonly Pick<Edge, 'source' | 'target'>[],
  compareNodes?: Record<string, { status: string }>,
  compareEdges?: Record<string, { status: string }>
): boolean => {
  if (!connection.source || !connection.target) {
    return false;
  }

  const sourceId = containsIdTag(connection.source) ? removeIdTag(connection.source) : connection.source;
  const targetId = containsIdTag(connection.target) ? removeIdTag(connection.target) : connection.target;
  // Prevent self-connection
  if (sourceId === targetId) {
    return false;
  }
  if (compareNodes?.[sourceId]?.status === 'removed' || compareNodes?.[targetId]?.status === 'removed') {
    return false;
  }
  // Edge already exists (ignore removed comparison edges so users can reconnect live nodes)
  if (
    edges.some((edge) => {
      if (edge.source !== sourceId || edge.target !== targetId) {
        return false;
      }
      const edgeStatus =
        compareEdges?.[getEdgeCompareKey(edge.source, edge.target)]?.status ??
        compareEdges?.[getEdgeCompareKey(removeIdTag(edge.source), removeIdTag(edge.target))]?.status;
      return edgeStatus !== 'removed';
    })
  ) {
    return false;
  }
  return true;
};

const DesignerReactFlow = (props: any) => {
  const { canvasRef } = props;

  const dispatch = useDispatch<AppDispatch>();
  const isInitialized = useNodesInitialized();

  const isReadOnly = useReadOnly();
  const sharedOption = useSharedNodeUi();
  const loopGroupHover = useLoopGroupHover(sharedOption);
  const [hoveredMerge, setHoveredMerge] = useState<string>();
  const isEmpty = useIsGraphEmpty();

  type NodeTypesObj = Record<WorkflowNodeType, React.ComponentType<any>>;
  const nodeTypes: NodeTypesObj = {
    OPERATION_NODE: OperationNode,
    GRAPH_NODE: GraphNode,
    SUBGRAPH_NODE: GraphNode,
    SCOPE_CARD_NODE: ScopeCardNode,
    SUBGRAPH_CARD_NODE: SubgraphCardNode,
    HIDDEN_NODE: HiddenNode,
    PLACEHOLDER_NODE: PlaceholderNode,
    COLLAPSED_NODE: CollapsedNode,
    NOTE_NODE: NoteNode,
  };

  const edgeTypes = {
    BUTTON_EDGE: ButtonEdge,
    HEADING_EDGE: ButtonEdge,
    HANDOFF_EDGE: HandoffEdge,
    ONLY_EDGE: OnlyEdge,
    HIDDEN_EDGE: HiddenEdge,
  } as EdgeTypes;

  const [actionNodes, edges, flowSize] = useLayout();
  const updateNodeInternals = useUpdateNodeInternals();
  useEffect(() => {
    // XYFlow caches real port rectangles; accepted family extents and lane order can move them.
    updateNodeInternals(actionNodes.map((node) => node.id));
  }, [actionNodes, updateNodeInternals]);

  const [reactFlowInstance, setReactFlowInstance] = useState<ReactFlowInstance | null>(null);
  const [containerDimensions, setContainerDimensions] = useState(canvasRef.current?.getBoundingClientRect() ?? { width: 0, height: 0 });

  // Ensure the container dimensions are set
  useEffect(() => {
    setContainerDimensions(canvasRef.current?.getBoundingClientRect() ?? { width: 0, height: 0 });
  }, [canvasRef]);

  const onInit = useCallback((instance: ReactFlowInstance) => {
    setReactFlowInstance(instance);
  }, []);

  const hasFitViewRun = useRef(false);

  // Fit view to nodes on initial load
  useEffect(() => {
    if (containerDimensions.width === 0 || containerDimensions.height === 0) {
      return;
    }
    if (!hasFitViewRun.current && actionNodes.length > 0 && reactFlowInstance && isInitialized) {
      requestAnimationFrame(() => {
        if (canvasRef.current && actionNodes.some((node) => (node.data.presentation as { shared?: boolean } | undefined)?.shared)) {
          fitSharedDesignerViewport(reactFlowInstance, canvasRef.current, flowSize);
          hasFitViewRun.current = true;
          return;
        }
        const defaultZoom = 1.0;
        const topNode = actionNodes.reduce((top, node) => ((node.position?.y ?? 0) < (top.position?.y ?? 0) ? node : top));

        const centerX = containerDimensions.width / 2;
        const topPadding = 120;

        reactFlowInstance.setViewport({
          x: centerX - ((topNode.position?.x ?? 0) + (topNode.width || DEFAULT_NODE_SIZE.width) / 2) * defaultZoom,
          y: topPadding - (topNode.position?.y ?? 0) * defaultZoom,
          zoom: defaultZoom,
        });

        hasFitViewRun.current = true;
      });
    }
  }, [actionNodes, reactFlowInstance, isInitialized, containerDimensions, canvasRef, flowSize]);

  const emptyWorkflowPlaceholderNodes = useMemo(
    () => [
      {
        id: 'newWorkflowTrigger',
        position: { x: 0, y: 0 },
        data: { label: 'newWorkflowTrigger' },
        parentId: undefined,
        type: WORKFLOW_NODE_TYPES.PLACEHOLDER_NODE,
        style: getNodePresentation(WORKFLOW_NODE_TYPES.PLACEHOLDER_NODE, sharedOption).size ?? DEFAULT_NODE_SIZE,
      } as Node,
    ],
    [sharedOption]
  );

  const [draggedNotePositions, setDraggedNotePositions] = useState<Partial<Record<string, XYPosition>>>({});
  const notes = useNotes();
  const draftNotes = useDraftNotes();
  const noteNodes: Node[] = useMemo(() => {
    return Object.entries(notes).map(
      ([id, note]) =>
        ({
          id,
          type: WORKFLOW_NODE_TYPES.NOTE_NODE,
          position: (!isReadOnly && draftNotes[id] ? draggedNotePositions[id] : undefined) ?? note.metadata?.position ?? { x: 0, y: 0 },
          draggable: !isReadOnly && !!draftNotes[id],
          dragHandle: '.note-drag-handle',
          measured: {
            width: note.metadata?.width ?? DEFAULT_NOTE_SIZE.width,
            height: note.metadata?.height ?? DEFAULT_NOTE_SIZE.height,
          },
        }) as Node
    );
  }, [notes, draftNotes, draggedNotePositions, isReadOnly]);

  ///

  // Stamp `selected: true` on the card nodes that are in the Redux selection so React Flow
  // renders them with their selected visual. Without this, starting a new marquee clears React
  // Flow's internal selection state and the previously-selected nodes lose their highlight.
  //
  // Redux `selectedNodeIds` holds bare action ids (e.g. 'WorkflowAgent'), but the visible card
  // for a scope/agent is `SCOPE_CARD_NODE` with id `'WorkflowAgent-#scope'`. We must normalize
  // the idTag suffix when looking up, and only stamp the user-facing card variants — stamping a
  // GRAPH/SUBGRAPH container would shift React Flow's internal selection onto a node that has
  // no visible selected state and would then be filtered out of `onSelectionChange`, causing
  // spurious empty selection events.
  const panelSelectedNodeIds = useOperationPanelSelectedNodeIds();
  const [transientSelectedNodeIds, setTransientSelectedNodeIds] = useState<string[] | null>(null);
  const allNodes = useMemo(() => {
    const nodesWithPlaceholder = isEmpty ? (isReadOnly ? [] : emptyWorkflowPlaceholderNodes) : actionNodes;
    const selectedSet = new Set(transientSelectedNodeIds ?? panelSelectedNodeIds);
    return [...nodesWithPlaceholder, ...noteNodes].map((node) => {
      // Notes manage their own selection independently of redux.
      if (node.type === WORKFLOW_NODE_TYPES.NOTE_NODE) {
        return node;
      }
      // Only operation and scope card nodes participate in selection (both marquee and click).
      // All other node types (containers, subgraph cards, placeholders, hidden, etc.) must be
      // marked selectable:false so React Flow excludes them from the selection bounding box.
      const isSelectable = node.type === WORKFLOW_NODE_TYPES.OPERATION_NODE || node.type === WORKFLOW_NODE_TYPES.SCOPE_CARD_NODE;
      if (!isSelectable) {
        return node.selected || node.selectable !== false ? { ...node, selected: false, selectable: false } : node;
      }
      const baseId = containsIdTag(node.id) ? removeIdTag(node.id) : node.id;
      const shouldBeSelected = selectedSet.has(baseId);
      if (shouldBeSelected) {
        return node.selected ? node : { ...node, selected: true };
      }
      return node.selected ? { ...node, selected: false } : node;
    });
  }, [isEmpty, isReadOnly, emptyWorkflowPlaceholderNodes, actionNodes, noteNodes, panelSelectedNodeIds, transientSelectedNodeIds]);

  const clampPan = useClampPan();

  useResizeObserver(canvasRef, (el) => setContainerDimensions(el.contentRect));

  const [zoom, setZoom] = useState(1);

  const translateExtent = useMemo((): [[number, number], [number, number]] => {
    if (containerDimensions.width === 0 || containerDimensions.height === 0) {
      return [
        [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY],
        [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY],
      ];
    }

    const padding = DesignerFlowViewPadding;
    const [flowWidth, flowHeight] = flowSize;

    const xVal = containerDimensions.width / zoom - padding - DEFAULT_NODE_SIZE.width;
    const yVal = containerDimensions.height / zoom - padding - DEFAULT_NODE_SIZE.height;

    return [
      [-xVal, -yVal],
      [xVal + flowWidth, yVal + flowHeight - 30],
    ];
  }, [flowSize, containerDimensions, zoom]);

  // Our "onlyRenderVisibleElements" prop makes offscreen nodes inaccessible to tab navigation.
  // In order to maintain accessibility, we are disabling this prop for tab navigation users
  // We are inferring tab nav users if they press the tab key 5 times within the first 10 seconds
  // This is not exact but should cover most cases
  const [userInferredTabNavigation, setUserInferredTabNavigation] = useState(false);
  useEffect(() => {
    if (!isInitialized) {
      return;
    }
    const tabCountTimeout = 10;
    const tabCountThreshold = 4;
    let tabCount = 0;
    const tabListener = (e: KeyboardEvent) => {
      if (e.key === 'Tab') {
        tabCount++;
        if (tabCount > tabCountThreshold) {
          document.removeEventListener('keydown', tabListener);
          setUserInferredTabNavigation(true);
        }
      }
    };
    document.addEventListener('keydown', tabListener);
    setTimeout(() => {
      document.removeEventListener('keydown', tabListener);
    }, tabCountTimeout * 1000);
  }, [isInitialized]);

  const nodesMetadata = useNodesMetadata();

  const isA2AWorkflow = useIsA2AWorkflow();
  const allAgentIds = useAllAgentIds();
  const compareNodes = useCompareNodes();
  const compareEdges = useCompareEdges();

  const [isDraggingConnection, setIsDraggingConnection] = useState(false);

  const onConnectStart = useCallback(() => setIsDraggingConnection(true), []);

  const onConnectEnd = useCallback(
    (event: any, connectionState: any) => {
      const { isValid, fromNode, toNode } = connectionState;
      const parentId = containsIdTag(fromNode?.id) ? removeIdTag(fromNode?.id) : fromNode?.id;
      const targetId = containsIdTag(toNode?.id) ? removeIdTag(toNode?.id) : toNode?.id;

      setIsDraggingConnection(false);

      if (parentId === targetId) {
        // Prevent self-connection
        return;
      }

      if ((parentId && compareNodes?.[parentId]?.status === 'removed') || (targetId && compareNodes?.[targetId]?.status === 'removed')) {
        return;
      }

      if (isValid && parentId && targetId) {
        // In A2A, create a handoff edge if both nodes are agents
        if (isA2AWorkflow && allAgentIds.includes(parentId) && allAgentIds.includes(targetId)) {
          dispatch(
            addAgentHandoff({
              sourceId: parentId,
              targetId,
            })
          );
          return;
        }
        // Not in A2A, create a run-after edge
        dispatch(
          addOperationRunAfter({
            parentOperationId: parentId,
            childOperationId: targetId,
          })
        );
        return;
      }

      const targetIsPane = event.target.classList.contains('react-flow__pane');
      // Dropping onto pane
      if (targetIsPane && parentId) {
        setIsDraggingConnection(true); // Prevent clicks on the pane from clearing the panel
        const newId = guid();
        const relationshipIds = {
          graphId: nodesMetadata[parentId]?.graphId ?? '',
          parentId,
          childId: undefined,
        };

        // Add an agent if connecting from an agent in A2A
        if (isA2AWorkflow && allAgentIds.includes(parentId)) {
          const newAgentId = `Agent_${customLengthGuid(4)}`;
          dispatch(addOperation({ nodeId: newAgentId, relationshipIds, operation: agentOperation }));
          // Remove the connecting edge and replace it with a handoff
          dispatch(
            removeOperationRunAfter({
              parentOperationId: parentId,
              childOperationId: newAgentId,
            })
          );
          dispatch(
            addAgentHandoff({
              sourceId: parentId,
              targetId: newAgentId,
            })
          );
        } else {
          dispatch(
            expandDiscoveryPanel({
              nodeId: newId,
              relationshipIds,
              isParallelBranch: true,
            })
          );
        }
      }
    },
    [nodesMetadata, dispatch, isA2AWorkflow, allAgentIds, compareNodes]
  );

  const isValidConnection = useCallback(
    (connection: Edge | Connection): boolean => isValidDesignerConnection(connection, edges, compareNodes, compareEdges),
    [edges, compareNodes, compareEdges]
  );

  const intl = useIntl();
  const disconnectedNodeErrorMessage = intl.formatMessage({
    defaultMessage: 'Action is unreachable in flow structure',
    id: 'KmW31k',
    description: 'Error message for disconnected nodes',
  });
  const disconnectedNodes = useDisconnectedNodes();

  useEffect(() => {
    const errors: Record<string, string[]> = {};
    if (disconnectedNodes.length > 0) {
      for (const nodeId of disconnectedNodes) {
        errors[nodeId] = [disconnectedNodeErrorMessage];
      }
    }
    dispatch(setFlowErrors({ flowErrors: errors }));
  }, [disconnectedNodeErrorMessage, disconnectedNodes, dispatch]);

  // Track modifier keys ourselves so we can toggle selectionOnDrag / panOnDrag reliably.
  // React Flow's built-in selectionKeyCode uses key-up/down listeners that can miss events
  // (e.g. key released while window is blurred), causing "sticky" marquee mode.
  const [isSelectionKeyHeld, setIsSelectionKeyHeld] = useState(false);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Shift' || e.key === 'Control') {
        setIsSelectionKeyHeld(true);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Shift' || e.key === 'Control') {
        setIsSelectionKeyHeld(false);
      }
    };
    // If the window loses focus while a modifier is held, reset to avoid sticky state.
    const onBlur = () => setIsSelectionKeyHeld(false);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  const onPaneClick = useCallback(() => {
    if (isDraggingConnection) {
      setIsDraggingConnection(false);
    } else {
      dispatch(clearPanel());
    }
  }, [isDraggingConnection, dispatch]);

  // Only action and scope cards participate in box selection; notes, containers, and placeholders
  // are ignored.
  const toSelectableNodeIds = useCallback(
    (nodes: { id: string; type?: string; selected?: boolean }[]): string[] =>
      nodes
        .filter((node) => node.type === WORKFLOW_NODE_TYPES.OPERATION_NODE || node.type === WORKFLOW_NODE_TYPES.SCOPE_CARD_NODE)
        .map((node) => (containsIdTag(node.id) ? removeIdTag(node.id) : node.id)),
    []
  );

  // Marquee selection is committed to redux only when the drag is released — committing on every
  // change is jarring because the panel re-renders continuously while the box is still being drawn.
  //
  // React Flow runs here in controlled mode (`nodes={allNodes}`), so selection changes must be
  // mirrored into a transient node selection before its deferred `onSelectionChange` subscription
  // can expose the marquee contents. The Redux selection remains unchanged until release.
  //
  // To be robust we commit from whichever of the two fires last:
  //   - slow release: the final `onSelectionChange` arrives during the drag, then `onSelectionEnd`
  //     commits from the ref.
  //   - quick release: `onSelectionEnd` runs first (ref possibly stale/empty), then the deferred
  //     `onSelectionChange` arrives after the drag has ended and commits the final set.
  const pendingBoxSelectionRef = useRef<string[]>([]);
  const isBoxSelectingRef = useRef(false);
  const lastCommittedSelectionRef = useRef('');

  // Additive marquee: track the current redux selection and snapshot it when a marquee begins.
  const currentSelectionRef = useRef<string[]>([]);
  useEffect(() => {
    currentSelectionRef.current = panelSelectedNodeIds;
  }, [panelSelectedNodeIds]);
  const selectionAtMarqueeStartRef = useRef<string[] | null>(null);

  const commitBoxSelection = useCallback(
    (ids: string[]) => {
      const snapshot = selectionAtMarqueeStartRef.current;
      let finalIds: string[];
      if (snapshot !== null) {
        selectionAtMarqueeStartRef.current = null;
        if (ids.length === 0) {
          // Shift-click on empty space with nothing marquee'd: clear the selection.
          lastCommittedSelectionRef.current = '';
          dispatch(clearPanel());
          return;
        }
        // Toggle: if ALL marquee'd nodes were already selected, deselect them; otherwise add all.
        const allAlreadySelected = ids.every((id) => snapshot.includes(id));
        if (allAlreadySelected) {
          finalIds = snapshot.filter((id) => !ids.includes(id));
        } else {
          finalIds = [...new Set([...snapshot, ...ids])];
        }
      } else {
        finalIds = ids;
      }

      if (finalIds.length === 0) {
        lastCommittedSelectionRef.current = '';
        dispatch(clearPanel());
        return;
      }
      const key = [...finalIds].sort().join('|');
      if (key === lastCommittedSelectionRef.current) {
        return;
      }
      lastCommittedSelectionRef.current = key;
      dispatch(setNodeSelection(finalIds));
    },
    [dispatch]
  );

  // Track whether a box-selection gesture has occurred so we can ignore spurious
  // onSelectionChange calls caused by single-click node selection.  Without this guard,
  // clicking a node whose type is not in `toSelectableNodeIds` (e.g. SUBGRAPH_CARD_NODE)
  // produces an empty id list which races with the node's own `changePanelNode` dispatch
  // and clears the panel.
  const hasBoxSelectedRef = useRef(false);

  const onSelectionChange = useCallback(
    (params: OnSelectionChangeParams) => {
      const rawNodes = params?.nodes ?? [];
      const ids = toSelectableNodeIds(rawNodes);
      pendingBoxSelectionRef.current = ids;

      // Only commit if a box-selection gesture is active or has just ended.  Single-click
      // selections also fire onSelectionChange but should be handled by the individual node
      // click handlers, not the box-selection pipeline.
      if (!hasBoxSelectedRef.current) {
        return;
      }

      // If the marquee has already ended, this is the deferred final flush — commit it now. During
      // the drag we hold off so the panel doesn't thrash while the box is still being drawn.
      if (!isBoxSelectingRef.current) {
        // Distinguish a true pane deselect (no nodes at all) from selecting a non-card node such
        // as a note. For the latter, leave the operation selection untouched — clearing it would
        // both close the user's panel and cause a re-render storm: `clearPanel` always builds new
        // state refs, which would re-fire `onSelectionChange` against the still-internally-selected
        // note, looping until React bails with "Maximum update depth exceeded".
        if (rawNodes.length > 0 && ids.length === 0) {
          return;
        }
        commitBoxSelection(ids);
      }
    },
    [toSelectableNodeIds, commitBoxSelection]
  );

  // Reset tracking when a new marquee begins. Without clearing the ref, a fresh marquee that selects
  // nothing won't fire onSelectionChange, leaving the ref holding the previous marquee's ids — which
  // would then be wrongly re-committed.
  const onSelectionStart = useCallback(() => {
    flushSync(() => setTransientSelectedNodeIds([]));
    isBoxSelectingRef.current = true;
    hasBoxSelectedRef.current = true;
    pendingBoxSelectionRef.current = [];
    lastCommittedSelectionRef.current = '';
    selectionAtMarqueeStartRef.current = [...currentSelectionRef.current];
  }, []);

  const onSelectionEnd = useCallback(() => {
    isBoxSelectingRef.current = false;
    // Commit what we have. If the final onSelectionChange hasn't flushed yet (quick release), the
    // ref may be stale/empty here — the deferred onSelectionChange will then commit the final set.
    commitBoxSelection(pendingBoxSelectionRef.current);
    // Allow one more deferred onSelectionChange flush, then stop listening until the next marquee.
    requestAnimationFrame(() => {
      hasBoxSelectedRef.current = false;
      setTransientSelectedNodeIds(null);
    });
  }, [commitBoxSelection]);

  const onPaneContextMenu = useCallback(
    (e: React.MouseEvent | MouseEvent) => {
      e.preventDefault();
      dispatch(
        setNodeContextMenuData({
          location: {
            x: e.clientX,
            y: e.clientY,
          },
        })
      );
    },
    [dispatch]
  );

  // Handle node changes (position, size)

  const handSizeChanges = useCallback(
    (changes: NodeChange[]) => {
      const validChanges = changes.filter(
        (change) =>
          change.type === 'dimensions' &&
          change?.id &&
          change?.dimensions &&
          !Number.isNaN(change.dimensions.width) &&
          !Number.isNaN(change.dimensions.height)
      ) as NodeDimensionChange[];
      if (validChanges.length === 0) {
        return;
      }
      const actionChanges = [];
      for (const change of validChanges) {
        if (notes[change.id]) {
          if (draftNotes[change.id]) {
            dispatch(updateNote({ id: change.id, note: { metadata: change.dimensions } }));
          }
        } else if (!(actionNodes.find((node) => node.id === change.id)?.data.presentation as { shared?: boolean } | undefined)?.shared) {
          // Shared geometry is derived, not workflow state. Persisting it would leak into rollback.
          actionChanges.push(change);
        }
      }
      if (actionChanges.length > 0) {
        dispatch(updateNodeSizes(actionChanges));
      }
    },
    [dispatch, notes, draftNotes, actionNodes]
  );

  const handlePositionChanges = useCallback(
    (changes: NodeChange[]) => {
      if (isReadOnly) {
        return;
      }
      for (const change of changes) {
        if (change.type !== 'position' || !draftNotes[change.id]) {
          continue;
        }
        const { id, position, dragging } = change;
        if (!position || !Number.isFinite(position.x) || !Number.isFinite(position.y)) {
          continue;
        }
        if (dragging) {
          setDraggedNotePositions((previous) => ({ ...previous, [id]: position }));
          continue;
        }
        // Commit on release so a delayed write can't overwrite a subsequent Revert.
        dispatch(updateNote({ id, note: { metadata: { position } } }));
        setDraggedNotePositions((previous) => {
          if (!previous[id]) {
            return previous;
          }
          const remaining = { ...previous };
          delete remaining[id];
          return remaining;
        });
      }
    },
    [dispatch, draftNotes, isReadOnly]
  );

  const onNodesChange = useCallback(
    (changes: NodeChange[]) => {
      const selectionChanges = changes.filter((change) => change.type === 'select');
      if (isBoxSelectingRef.current && selectionChanges.length > 0) {
        setTransientSelectedNodeIds((selectedNodeIds) => {
          const nextSelectedNodeIds = new Set(selectedNodeIds ?? []);
          for (const change of selectionChanges) {
            const node = allNodes.find((candidate) => candidate.id === change.id);
            if (!node || (node.type !== WORKFLOW_NODE_TYPES.OPERATION_NODE && node.type !== WORKFLOW_NODE_TYPES.SCOPE_CARD_NODE)) {
              continue;
            }
            const nodeId = containsIdTag(change.id) ? removeIdTag(change.id) : change.id;
            if (change.selected) {
              nextSelectedNodeIds.add(nodeId);
            } else {
              nextSelectedNodeIds.delete(nodeId);
            }
          }
          return [...nextSelectedNodeIds];
        });
      }
      handSizeChanges(changes);
      handlePositionChanges(changes);
    },
    [allNodes, handSizeChanges, handlePositionChanges]
  );

  const isDarkMode = useIsDarkMode();
  const overviewStyles = useNodeOverviewStyles();
  // Switch only paint at overview zoom. Keeping node dimensions fixed preserves the fitted viewport and port positions.
  const overview = sharedOption && zoom < 0.5;

  return (
    <MergeHoverContext.Provider value={sharedOption ? hoveredMerge : undefined}>
      <ReactFlow
        className={overview ? overviewStyles.canvas : undefined}
        data-node-overview={overview || undefined}
        colorMode={isDarkMode ? 'dark' : 'light'}
        // The flow root, xy variable and <Background> share one canvas role so the pane never shows two tones;
        // outside DesignerUiScope the role falls back to Background1.
        style={
          sharedOption
            ? { backgroundColor: designerUiTokens.canvasBackground }
            : isDarkMode
              ? undefined
              : { backgroundColor: tokens.colorNeutralBackground2 }
        }
        ref={canvasRef}
        {...loopGroupHover}
        onPointerMoveCapture={
          sharedOption
            ? (event) => {
                loopGroupHover?.onPointerMoveCapture(event);
                const ownerWindow = event.currentTarget.ownerDocument.defaultView;
                const merge =
                  event.buttons === 0 && event.pointerType !== 'touch' && ownerWindow && event.target instanceof ownerWindow.Element
                    ? event.target.closest('[data-merge-add-source]')
                    : null;
                setHoveredMerge(
                  merge && event.currentTarget.contains(merge) ? (merge.getAttribute('data-merge-add-source') ?? undefined) : undefined
                );
              }
            : undefined
        }
        onPointerLeave={() => {
          loopGroupHover?.onPointerLeave();
          setHoveredMerge(undefined);
        }}
        onPointerCancel={() => {
          loopGroupHover?.onPointerCancel();
          setHoveredMerge(undefined);
        }}
        onInit={onInit}
        nodeTypes={nodeTypes}
        nodes={allNodes}
        edges={edges}
        onNodesChange={onNodesChange}
        nodesConnectable={true}
        nodesDraggable={false}
        nodesFocusable={false}
        edgesFocusable={false}
        edgeTypes={edgeTypes}
        elementsSelectable={true}
        selectionOnDrag={isSelectionKeyHeld}
        selectionMode={SelectionMode.Full}
        selectionKeyCode={null}
        multiSelectionKeyCode={['Meta', 'Control', 'Shift']}
        panOnDrag={!isSelectionKeyHeld}
        onSelectionChange={onSelectionChange}
        onSelectionStart={onSelectionStart}
        onSelectionEnd={onSelectionEnd}
        panOnScroll={true}
        deleteKeyCode={null}
        zoomActivationKeyCode={['Ctrl', 'Meta', 'Alt', 'Control']}
        translateExtent={clampPan ? translateExtent : undefined}
        onMove={(_e, viewport) => setZoom(viewport.zoom)}
        connectionLineComponent={DraftEdge}
        onConnectStart={onConnectStart}
        onConnectEnd={onConnectEnd}
        isValidConnection={isValidConnection}
        connectionRadius={0}
        minZoom={DESIGNER_MIN_ZOOM}
        snapGrid={[20, 20]}
        snapToGrid={true}
        onPaneClick={onPaneClick}
        onPaneContextMenu={onPaneContextMenu}
        disableKeyboardA11y={true}
        onlyRenderVisibleElements={!userInferredTabNavigation}
        proOptions={{
          account: 'paid-sponsor',
          hideAttribution: true,
        }}
      >
        <NodeNavigation
          canvasRef={canvasRef}
          onNavigate={() => {
            if (!userInferredTabNavigation) {
              // Mount off-screen cards before dispatching the one-shot canvas focus request.
              flushSync(() => setUserInferredTabNavigation(true));
            }
          }}
        />
        {props.children}
      </ReactFlow>
    </MergeHoverContext.Provider>
  );
};

export default DesignerReactFlow;
