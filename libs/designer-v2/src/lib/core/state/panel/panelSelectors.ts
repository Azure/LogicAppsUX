import type { RootState } from '../../store';
import { isNodeOrAncestorRemovedInCompare } from '../../utils/compare';
import { canWrapSelectedNodes } from '../../utils/multiselect';
import { createSelector } from '@reduxjs/toolkit';
import { useSelector } from 'react-redux';

const getPanelState = (state: RootState) => state.panel;

export const useConnectionPanelSelectedNodeIds = () =>
  useSelector(createSelector(getPanelState, (state) => state.connectionContent.selectedNodeIds));

export const useCurrentPanelMode = () => useSelector(createSelector(getPanelState, (state) => state.currentPanelMode));

export const useDiscoveryPanelSelectedOperationGroupId = () =>
  useSelector(createSelector(getPanelState, (state) => state.discoveryContent.selectedOperationGroupId));

export const useDiscoveryPanelSelectedOperationId = () =>
  useSelector(createSelector(getPanelState, (state) => state.discoveryContent.selectedOperationId));

export const useDiscoveryPanelSelectedNodeIds = () =>
  useSelector(createSelector(getPanelState, (state) => state.discoveryContent.selectedNodeIds));

export const useDiscoveryPanelIsAddingTrigger = () =>
  useSelector(createSelector(getPanelState, (state) => state.discoveryContent.isAddingTrigger));

export const useDiscoveryPanelIsParallelBranch = () =>
  useSelector(createSelector(getPanelState, (state) => state.discoveryContent.isParallelBranch));

export const useDiscoveryPanelRelationshipIds = () =>
  useSelector(createSelector(getPanelState, (state) => state.discoveryContent.relationshipIds));

export const useDiscoveryPanelFavoriteOperations = () =>
  useSelector(createSelector(getPanelState, (state) => state.discoveryContent.favoriteOperations));

export const useDiscoveryPanelSelectedBrowseCategory = () =>
  useSelector(createSelector(getPanelState, (state) => state.discoveryContent.selectedBrowseCategory));

export const useDiscoveryPanelSelectionState = () =>
  useSelector(createSelector(getPanelState, (state) => state.discoveryContent.selectionState));

export const useDiscoveryPanelIsOperationFavorited = (connectorId: string, operationId?: string) =>
  useDiscoveryPanelFavoriteOperations().some((favorite) => favorite.connectorId === connectorId && favorite.operationId === operationId);

export const useErrorsPanelSelectedTabId = () => useSelector(createSelector(getPanelState, (state) => state.errorContent.selectedTabId));

export const useFocusReturnElementId = () => useSelector(createSelector(getPanelState, (state) => state.focusReturnElementId));

export const useIsCreatingConnection = () =>
  useSelector(createSelector(getPanelState, (state) => state.connectionContent.isCreatingConnection));

export const useIsPanelCollapsed = () => useSelector(createSelector(getPanelState, (state) => state.isCollapsed));

export const useIsPanelLoading = () => useSelector(createSelector(getPanelState, (state) => state.isLoading));

export const useIsNodePinnedToOperationPanel = (nodeId: string) =>
  useSelector(
    createSelector(getPanelState, (state) => {
      return (
        (state.operationContent.alternateSelectedNode?.nodeId ?? '') === nodeId &&
        (state.operationContent.alternateSelectedNode?.persistence ?? '') === 'pinned'
      );
    })
  );

export const useIsAlternateNodePinned = () =>
  useSelector(createSelector(getPanelState, (state) => (state.operationContent.alternateSelectedNode?.persistence ?? '') === 'pinned'));

export const useIsNodeSelectedInOperationPanel = (nodeId: string) =>
  useSelector(createSelector(getPanelState, (state) => (state.operationContent.selectedNodeId ?? '') === nodeId));

export const useIsPanelInPinnedViewMode = (): boolean => {
  const selectedNodeId = useOperationPanelSelectedNodeId();
  const alternateSelectedNode = useOperationAlternateSelectedNodeId();
  return !!(selectedNodeId && alternateSelectedNode && alternateSelectedNode !== selectedNodeId);
};

export const useOperationAlternateSelectedNodeId = () =>
  useSelector(createSelector(getPanelState, (state) => state.operationContent.alternateSelectedNode?.nodeId ?? ''));

export const useOperationAlternateSelectedNode = () =>
  useSelector(createSelector(getPanelState, (state) => state.operationContent.alternateSelectedNode ?? {}));

export const useOperationPanelAlternateNodeActiveTabId = () =>
  useSelector(createSelector(getPanelState, (state) => state.operationContent.alternateSelectedNode?.activeTabId));

export const useOperationPanelSelectedNodeId = () =>
  useSelector(createSelector(getPanelState, (state) => state.operationContent?.selectedNodeId ?? ''));

export const useOperationPanelSelectedNodeIds = () =>
  useSelector(createSelector(getPanelState, (state) => state.operationContent?.selectedNodeIds ?? []));

export const useCanWrapSelectedNodes = () =>
  useSelector((state: RootState) => {
    const selectedNodeIds = state.panel.operationContent?.selectedNodeIds ?? [];
    if (selectedNodeIds.some((id) => isNodeOrAncestorRemovedInCompare(state.compare, state.workflow?.nodesMetadata, id))) {
      return false;
    }
    return canWrapSelectedNodes(state.workflow, selectedNodeIds, state.compare);
  });

export const useIsNodeInMultiSelection = (nodeId: string) =>
  useSelector(createSelector(getPanelState, (state) => (state.operationContent?.selectedNodeIds ?? []).includes(nodeId)));

export const useOperationPanelSelectedNodeActiveTabId = () =>
  useSelector(createSelector(getPanelState, (state) => state.operationContent.selectedNodeActiveTabId));

export const usePanelLocation = () => useSelector(createSelector(getPanelState, (state) => state.location));

export const usePreviousPanelMode = () => useSelector(createSelector(getPanelState, (state) => state.previousPanelMode));

export const useIsAddingAgentTool = () => useSelector(createSelector(getPanelState, (state) => state.discoveryContent.isAddingAgentTool));

export const useDiscoveryPanelSearchTerm = () => useSelector(createSelector(getPanelState, (state) => state.discoveryContent.searchTerm));

export const useIsRunHistoryCollapsed = () => useSelector(createSelector(getPanelState, (state) => state.runHistoryCollapsed));

export const useMcpToolWizard = () => useSelector(createSelector(getPanelState, (state) => state.discoveryContent.mcpToolWizard));

export const useMcpWizardStep = () =>
  useSelector(createSelector(getPanelState, (state) => state.discoveryContent.mcpToolWizard?.currentStep));

export const useMcpWizardOperation = () =>
  useSelector(createSelector(getPanelState, (state) => state.discoveryContent.mcpToolWizard?.operation));

export const useMcpWizardConnectionId = () =>
  useSelector(createSelector(getPanelState, (state) => state.discoveryContent.mcpToolWizard?.connectionId));

export const useMcpWizardAllowedTools = () =>
  useSelector(createSelector(getPanelState, (state) => state.discoveryContent.mcpToolWizard?.allowedTools));

export const useMcpWizardHeaders = () =>
  useSelector(createSelector(getPanelState, (state) => state.discoveryContent.mcpToolWizard?.headers));
