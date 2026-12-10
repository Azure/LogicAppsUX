import type { IntlShape } from 'react-intl';
import { isWorkflowGraph } from '../parsers/models/workflowNode';
import type { WorkflowEdge, WorkflowNode } from '../parsers/models/workflowNode';
import type { NodeMetadata, NodesMetadata, Operations, WorkflowState } from '../state/workflow/workflowInterfaces';
import {
  isTemplateExpression,
  hasInvalidChars,
  startsWith,
  equals,
  WORKFLOW_EDGE_TYPES,
  WORKFLOW_NODE_TYPES,
  getRecordEntry,
  SUBGRAPH_TYPES,
} from '@microsoft/logic-apps-shared';
import type { SubgraphType, WorkflowEdgeType, WorkflowNodeType } from '@microsoft/logic-apps-shared';
import type { ElkExtendedEdge, ElkNode } from '@microsoft/logic-apps-graph-layout';
import {
  compactNodeMetrics,
  getCompactNodeHeight,
  getSwitchNodeSize,
  nodeMetrics,
  type CompactTitleLines,
} from '@microsoft/designer-ui-v2/metrics';
import { getCompactTitleLines } from '@microsoft/designer-ui-v2';

export const isRootNode = (nodeId: string, nodesMetadata: NodesMetadata) => {
  return !!getRecordEntry(nodesMetadata, nodeId)?.isRoot;
};

export const isTriggerNode = (nodeId: string, nodesMetadata: NodesMetadata) => {
  return !!getRecordEntry(nodesMetadata, nodeId)?.isTrigger;
};

export const getTriggerNode = (state: WorkflowState): WorkflowNode => {
  const rootGraph = state.graph as WorkflowNode;
  const rootNode = rootGraph?.children?.find((child) => isTriggerNode(child.id, state.nodesMetadata)) as WorkflowNode;
  return rootNode;
};

export const getTriggerNodeId = (state: WorkflowState): string => {
  return getTriggerNode(state)?.id;
};

export const isLeafNodeFromEdges = (edges: WorkflowEdge[]) => {
  return edges.filter((edge) => edge.type !== WORKFLOW_EDGE_TYPES.HIDDEN_EDGE).length === 0;
};

// This is the starting size for all nodes
export const DEFAULT_NODE_SIZE = {
  width: 200,
  height: 40,
};
// Host measurements match the connector label and branch CSS, not unrelated equal-sized glyph metrics.
const SHARED_CONNECTOR_LABEL_HEIGHT = 16;
const SHARED_CONNECTOR_LABEL_GAP = 8;
const SHARED_BRANCH_HEADER_PADDING = 16;
// Canonical attached connector: half diamond + gap + label + spacing + line + half dot.
export const AGENT_TOOL_CONNECTOR_HEIGHT =
  nodeMetrics.toolConnector.diamond / 2 +
  nodeMetrics.toolConnector.gap +
  SHARED_CONNECTOR_LABEL_HEIGHT +
  SHARED_CONNECTOR_LABEL_GAP +
  nodeMetrics.toolConnector.line +
  nodeMetrics.handle.size / 2;
// ELK/ports/drop-zones all consume this accepted add-card height; derive it once from shared metrics.
const SHARED_ADD_NODE_HEIGHT = nodeMetrics.actionAdd.containerHeight;

export const hasMcpToolPager = (metadata: NodeMetadata | undefined, parentType: string | undefined, isMonitoringView = false): boolean =>
  isMonitoringView &&
  parentType?.toLowerCase() === 'agent' &&
  metadata?.subgraphType === SUBGRAPH_TYPES.MCP_CLIENT &&
  (metadata.toolRunData?.repetitionCount ?? 0) > 1;

export interface NodePresentationContext {
  operationType?: string;
  subgraphType?: SubgraphType;
  caseCount?: number;
  handleAxis?: 'horizontal' | 'vertical';
  toolKind?: 'action' | 'mcp' | 'subWorkflow';
  hasToolPager?: boolean;
  hasLoopPager?: boolean;
  /** Display title; Standard compact cards grow to two lines when it overflows the text column. */
  title?: string;
}

export interface NodePresentation {
  shared: boolean;
  size?: { width: number; height: number };
  family?: 'scope' | 'if' | 'switch' | 'loop' | 'agent' | 'branch' | 'tool' | 'add' | 'frame' | 'placeholder' | 'collapsed';
  toolKind?: NodePresentationContext['toolKind'];
  hasLoopPager?: boolean;
  /** Standard compact title clamp; the renderer must apply the same count ELK sized for. */
  titleLines?: CompactTitleLines;
}

// Single-row action, trigger and scope headers use the Standard compact preset; the title line count is decided
// once here so ELK geometry and the rendered clamp never disagree.
/**
 * Compact scope headers host the collapse chevron in their top-end corner (inside the text column), so the title
 * column gives up this much width. Layout and the renderer must use the same value or ELK and the clamp disagree.
 */
export const SHARED_SCOPE_TITLE_RESERVE = 20;

const getCompactCardPresentation = (title: string | undefined, textEndReserve = 0, width: number = compactNodeMetrics.card.width) => {
  const titleLines = getCompactTitleLines(title ?? '', textEndReserve + compactNodeMetrics.card.width - width);
  return { titleLines, size: { width, height: getCompactNodeHeight(titleLines) } };
};

/** One admission decision for the renderer AND ELK. Raw identity is resolved by the host, never from a caption. */
export const getNodePresentation = (
  type: WorkflowNodeType | undefined,
  useSharedNodeUi = false,
  context: NodePresentationContext = {}
): NodePresentation => {
  const operation = type === undefined || type === WORKFLOW_NODE_TYPES.OPERATION_NODE;
  if (!useSharedNodeUi) {
    return { shared: false };
  }
  // Monitoring status now uses the in-card secondary line/perimeter, so tool rows keep their canonical 56px body.
  const toolSize = {
    width: nodeMetrics.cards.tool.width,
    height: nodeMetrics.cards.tool.smallHeight,
  };
  if (operation) {
    if (context.toolKind) {
      return {
        shared: true,
        family: 'tool',
        toolKind: context.toolKind,
        // The pager sits below the 56px card and must be included in the allocated row bounds.
        size: context.hasToolPager ? { ...toolSize, height: toolSize.height + nodeMetrics.iterationPager.height } : toolSize,
      };
    }
    return { shared: true, ...getCompactCardPresentation(context.title) };
  }
  const { operationType, subgraphType } = context;
  if (type === WORKFLOW_NODE_TYPES.SCOPE_CARD_NODE) {
    switch (operationType?.toLowerCase()) {
      case 'if':
        return { shared: true, family: 'if', size: nodeMetrics.cards.condition };
      case 'switch':
        return {
          shared: true,
          family: 'switch',
          size: getSwitchNodeSize(context.caseCount, context.handleAxis),
        };
      case 'foreach':
      case 'until': {
        const compact = getCompactCardPresentation(context.title, SHARED_SCOPE_TITLE_RESERVE, nodeMetrics.cards.loop.width);
        return {
          shared: true,
          family: 'loop',
          ...compact,
          ...(context.hasLoopPager && {
            hasLoopPager: true,
            size: { ...compact.size, height: compact.size.height + nodeMetrics.iterationPager.height },
          }),
        };
      }
      case 'agent':
        return {
          shared: true,
          family: 'agent',
          size: {
            width: nodeMetrics.cards.agent.width,
            height: nodeMetrics.cards.agent.headerHeight + nodeMetrics.cards.agent.modelHeight + AGENT_TOOL_CONNECTOR_HEIGHT,
          },
        };
      case 'scope':
        return { shared: true, family: 'scope', ...getCompactCardPresentation(context.title, SHARED_SCOPE_TITLE_RESERVE) };
      default:
        return { shared: false };
    }
  }
  if (type === WORKFLOW_NODE_TYPES.SUBGRAPH_CARD_NODE && subgraphType) {
    if (subgraphType === SUBGRAPH_TYPES.AGENT_CONDITION || subgraphType === SUBGRAPH_TYPES.MCP_CLIENT) {
      return {
        shared: true,
        family: 'tool',
        toolKind: context.toolKind ?? (subgraphType === SUBGRAPH_TYPES.MCP_CLIENT ? 'mcp' : 'action'),
        size: toolSize,
      };
    }
    if (subgraphType === SUBGRAPH_TYPES.SWITCH_ADD_CASE || subgraphType === SUBGRAPH_TYPES.AGENT_ADD_CONDITON) {
      return { shared: true, family: 'add', size: { width: nodeMetrics.cards.action.width, height: SHARED_ADD_NODE_HEIGHT } };
    }
    return {
      shared: true,
      family: 'branch',
      size: { width: nodeMetrics.frame.minWidth, height: nodeMetrics.handle.labeledHeight + SHARED_BRANCH_HEADER_PADDING },
    };
  }
  if (type === WORKFLOW_NODE_TYPES.GRAPH_NODE || type === WORKFLOW_NODE_TYPES.SUBGRAPH_NODE) {
    return { shared: true, family: 'frame' };
  }
  if (type === WORKFLOW_NODE_TYPES.PLACEHOLDER_NODE) {
    return { shared: true, family: 'placeholder', size: nodeMetrics.cards.trigger };
  }
  if (type === WORKFLOW_NODE_TYPES.COLLAPSED_NODE) {
    return {
      shared: true,
      family: 'collapsed',
      size: { width: compactNodeMetrics.card.width, height: compactNodeMetrics.card.wrappedHeight },
    };
  }
  // Notes keep their editor/position contract. Hidden nodes remain layout-only, including children.
  return { shared: false };
};

// Initial sizes of the rendered legacy cards, used until the DOM measurement is observed.
// Action, scope header and large branch cards: 2px border + 8px padding + 24px icon/20px title row (workflowCardStyles.ts).
const LEGACY_LARGE_NODE_SIZE = { width: 200, height: 44 };
// Small branch cards: 120px wide, 6px padding + 16px line height + border (card.styles.ts).
const SMALL_SUBGRAPH_CARD_SIZE = { width: 120, height: 32 };
// Add-case cards: a 44px tall grid that shrink-wraps its 20px add button (subgraphCard.tsx).
const ADD_SUBGRAPH_CARD_SIZE = { width: 20, height: 44 };
// AddActionCardV2: 64px card plus its label (addActionCardV2.styles.ts).
const PLACEHOLDER_NODE_SIZE = { width: 64, height: 96 };
// CollapsedCardNode renders a fixed 50px tall wrapper.
export const COLLAPSED_NODE_SIZE = { width: 200, height: 50 };

const smallSubgraphTypes = new Set<SubgraphType>([
  SUBGRAPH_TYPES.CONDITIONAL_TRUE,
  SUBGRAPH_TYPES.CONDITIONAL_FALSE,
  SUBGRAPH_TYPES.SWITCH_DEFAULT,
  SUBGRAPH_TYPES.UNTIL_DO,
]);

export const getDefaultNodeSize = (type?: WorkflowNodeType, subgraphType?: SubgraphType): { width: number; height: number } => {
  switch (type ?? WORKFLOW_NODE_TYPES.OPERATION_NODE) {
    case WORKFLOW_NODE_TYPES.OPERATION_NODE:
    case WORKFLOW_NODE_TYPES.SCOPE_CARD_NODE:
      return { ...LEGACY_LARGE_NODE_SIZE };
    case WORKFLOW_NODE_TYPES.SUBGRAPH_CARD_NODE: {
      if (subgraphType && smallSubgraphTypes.has(subgraphType)) {
        return { ...SMALL_SUBGRAPH_CARD_SIZE };
      }
      if (subgraphType === SUBGRAPH_TYPES.SWITCH_ADD_CASE || subgraphType === SUBGRAPH_TYPES.AGENT_ADD_CONDITON) {
        return { ...ADD_SUBGRAPH_CARD_SIZE };
      }
      return { ...LEGACY_LARGE_NODE_SIZE };
    }
    case WORKFLOW_NODE_TYPES.PLACEHOLDER_NODE:
      return { ...PLACEHOLDER_NODE_SIZE };
    case WORKFLOW_NODE_TYPES.COLLAPSED_NODE:
      return { ...COLLAPSED_NODE_SIZE };
    default:
      // Hidden nodes and graph containers are layout-only; containers are sized by the layout.
      return { ...DEFAULT_NODE_SIZE };
  }
};

// Creating generic layout nodes and edges below

export const createWorkflowNode = (id: string, type?: WorkflowNodeType, subgraphType?: SubgraphType): WorkflowNode => ({
  id,
  ...getDefaultNodeSize(type, subgraphType),
  type: type ?? WORKFLOW_NODE_TYPES.OPERATION_NODE,
});

export const createElkNode = (id: string, type?: WorkflowNodeType, subgraphType?: SubgraphType): ElkNode => ({
  id,
  ...getDefaultNodeSize(type, subgraphType),
  layoutOptions: {
    nodeType: type ?? WORKFLOW_NODE_TYPES.OPERATION_NODE,
  },
});

// Escape the separator and escape marker so different endpoint pairs cannot share an ID.
const escapeEdgeIdPart = (id: string): string => id.replace(/%/g, '%25').replace(/-/g, '%2D');

export const getWorkflowEdgeId = (source: string, target: string): string => `${escapeEdgeIdPart(source)}-${escapeEdgeIdPart(target)}`;

export const createWorkflowEdge = (source: string, target: string, type?: WorkflowEdgeType): WorkflowEdge => ({
  id: getWorkflowEdgeId(source, target),
  source,
  target,
  type: type ?? WORKFLOW_EDGE_TYPES.BUTTON_EDGE,
});

export const createElkEdge = (source: string, target: string, type?: WorkflowEdgeType): ElkExtendedEdge => ({
  id: getWorkflowEdgeId(source, target),
  sources: [source],
  targets: [target],
  layoutOptions: {
    edgeType: type ?? WORKFLOW_EDGE_TYPES.BUTTON_EDGE,
  },
});

export const getUpstreamNodeIds = (
  nodeId: string,
  rootGraph: WorkflowNode,
  nodesMetadata: NodesMetadata,
  operationMap: Record<string, string>,
  isEdgeExcluded?: (source: string, target: string) => boolean
): string[] => {
  const graph = getGraphNode(nodeId, rootGraph, nodesMetadata) as WorkflowNode;
  const sourceNodeIds = isWorkflowGraph(graph) ? getAllSourceNodeIds(graph, nodeId, operationMap, isEdgeExcluded) : [];
  const allParentNodeIds = getAllParentsForNode(nodeId, nodesMetadata);

  for (const parentNodeId of allParentNodeIds) {
    const graphContainingNode = getGraphNode(parentNodeId, rootGraph, nodesMetadata);
    if (graphContainingNode) {
      sourceNodeIds.push(...getAllSourceNodeIds(graphContainingNode, parentNodeId, operationMap, isEdgeExcluded), parentNodeId);
    }
  }
  return sourceNodeIds;
};

export const getNode = (nodeId: string, currentNode: WorkflowNode): WorkflowNode | undefined => {
  if (currentNode.id === nodeId) {
    return currentNode;
  }
  let result: WorkflowNode | undefined;
  for (const child of currentNode.children ?? []) {
    result = getNode(nodeId, child as WorkflowNode);

    if (result) {
      return result;
    }
  }

  return result;
};

export const getGraphNode = (nodeId: string, node: WorkflowNode, nodesMetadata: NodesMetadata): WorkflowNode | undefined => {
  const nodeMetadata = getRecordEntry(nodesMetadata, nodeId);
  if (!nodeMetadata) {
    return undefined;
  }
  return getNode(nodeMetadata.graphId, node);
};

export const getImmediateSourceNodeIds = (
  graph: WorkflowNode,
  nodeId: string,
  isEdgeExcluded?: (source: string, target: string) => boolean
): string[] => {
  return (graph?.edges ?? [])
    .filter((edge) => edge.target === nodeId && !/#(scope|subgraph|footer)/i.test(edge.id) && !isEdgeExcluded?.(edge.source, edge.target))
    .map((edge) => edge.source);
};

export const getNewNodeId = (state: WorkflowState, nodeId: string): string => {
  let newNodeId = nodeId;
  let count = 1;
  while (getRecordEntry(state.operations, newNodeId)) {
    newNodeId = `${nodeId}_${count}`;
    count++;
  }

  return newNodeId;
};

const getAllSourceNodeIds = (
  graph: WorkflowNode,
  nodeId: string,
  operationMap: Record<string, string>,
  isEdgeExcluded?: (source: string, target: string) => boolean
): string[] => {
  const visited: string[] = [];
  const visit = [...getImmediateSourceNodeIds(graph, nodeId, isEdgeExcluded)];

  while (visit.length) {
    const current = visit.shift() as string;
    if (visited.indexOf(current) < 0) {
      visited.push(current);
      visited.push(...getAllNodesInsideNode(current, graph, operationMap));
      visit.push(...getImmediateSourceNodeIds(graph, current, isEdgeExcluded));
    }
  }
  return visited;
};

export const getAllParentsForNode = (nodeId: string, nodesMetadata: NodesMetadata, useGraphParents = false): string[] => {
  const { parentNodeId, graphId } = getRecordEntry(nodesMetadata, nodeId) ?? {};
  let currentParent = useGraphParents ? graphId : parentNodeId;
  const result: string[] = [];

  while (currentParent) {
    result.push(currentParent);
    const { parentNodeId, graphId } = getRecordEntry(nodesMetadata, currentParent) ?? {};
    currentParent = useGraphParents ? graphId : parentNodeId;
  }

  // Add any nodes that are a handoff parent of the node
  for (const [id, metadata] of Object.entries(nodesMetadata)) {
    if (Object.values(metadata.handoffs ?? {})?.includes(nodeId)) {
      result.push(id);
    }
  }

  return result;
};

export const getAllNodesInsideNode = (nodeId: string, graph: WorkflowNode, operationMap: Record<string, string>): string[] => {
  const currentGraph = getNode(nodeId, graph) as WorkflowNode;
  const result: string[] = [];

  if (isWorkflowGraph(currentGraph)) {
    for (const child of currentGraph.children as WorkflowNode[]) {
      const childId = child.id;
      if (getRecordEntry(operationMap, childId)) {
        result.push(childId);
      }

      result.push(...getAllNodesInsideNode(childId, child, operationMap));
    }
  }

  return result;
};

export const getFirstParentOfType = (
  nodeId: string,
  type: string,
  nodesMetadata: NodesMetadata,
  operations: Operations
): string | undefined => {
  const parentNodeId = getRecordEntry(nodesMetadata, nodeId)?.parentNodeId;

  if (parentNodeId) {
    if (equals(getRecordEntry(operations, parentNodeId)?.type, type)) {
      return parentNodeId;
    }

    return getRecordEntry(nodesMetadata, parentNodeId)?.parentNodeId
      ? getFirstParentOfType(getRecordEntry(nodesMetadata, parentNodeId)?.parentNodeId as string, type, nodesMetadata, operations)
      : getFirstParentOfType(parentNodeId, type, nodesMetadata, operations);
  }

  return undefined;
};

export const isOperationNameValid = (
  nodeId: string,
  newName: string,
  isTrigger: boolean,
  nodesMetadata: NodesMetadata,
  idReplacements: Record<string, string>,
  intl: IntlShape
): { isValid: boolean; message: string } => {
  const name = transformOperationTitle(newName);
  const subgraphType = getRecordEntry(nodesMetadata, nodeId)?.subgraphType;

  const messages = {
    DEFAULT: intl.formatMessage({
      id: '0xLWzG',
      defaultMessage: 'The name already exists or is invalid. Update the name before you continue.',
      description: 'Text for invalid operation title name',
    }),
    AGENT_CONDITION: intl.formatMessage({
      id: 'cd+qhI',
      defaultMessage: 'Enter a valid tool name using only alphanumeric characters, starting with a letter (max 48 characters).',
      description: 'Text for invalid agent tool name',
    }),
  };

  // Check for invalid characters.
  if (!subgraphType && !isTrigger && startsWith(name, 'internal.')) {
    return { isValid: false, message: messages.DEFAULT };
  }

  if (!name || isTemplateExpression(name) || name.length > 80 || hasInvalidChars(name, [':', '#', '<', '>', '%', '&', '\\', '?', '/'])) {
    return { isValid: false, message: messages.DEFAULT };
  }

  // Agent condition specific validation
  if (subgraphType === 'AGENT_CONDITION') {
    const agentPattern = /^[A-Za-z_][A-Za-z0-9_]{0,47}$/;
    if (!agentPattern.test(name)) {
      return { isValid: false, message: messages.AGENT_CONDITION };
    }
  }

  // Check for name uniqueness.
  const existingNames = Object.keys(nodesMetadata).map((id) => getRecordEntry(idReplacements, id) ?? id);
  const isDuplicateName = existingNames.some((nodeName) => equals(nodeName, name));
  if (isDuplicateName) {
    return { isValid: false, message: messages.DEFAULT };
  }
  return { isValid: true, message: '' };
};

export const transformOperationTitle = (title: string): string => title.replaceAll(' ', '_');
