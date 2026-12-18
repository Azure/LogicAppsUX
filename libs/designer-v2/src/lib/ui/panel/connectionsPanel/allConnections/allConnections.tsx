import { useConnectionMapping, useConnectionRefs, type RootState } from '../../../../core';
import { useConnectionReferenceCompareMap, useIsCompareView } from '../../../../core/state/compare';
import { useConnector } from '../../../../core/state/connection/connectionSelector';
import { ConnectorConnectionsCard } from './connectorConnectionsCard';
import type { ConnectionReferenceWithNodes } from './connectionEntry';
import { Accordion, type AccordionToggleEventHandler } from '@fluentui/react-components';
import { getRecordEntry } from '@microsoft/logic-apps-shared';
import { useEffect, useMemo, useRef } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { setConnectionPanelExpandedConnectorIds } from '../../../../core/state/panel/panelSlice';
import { AllConnectionsEmptyState } from './allConnectionsEmptyState';
import { isExpressionConnectionMapping } from '../../../../common/models/workflow';

interface ConnectorConnectionGroup {
  connectionRefs: Record<string, ConnectionReferenceWithNodes>;
  disconnectedNodes: string[];
  runtimeNodes: string[];
}

export const AllConnections = () => {
  const dispatch = useDispatch();
  const connectionMapping = useConnectionMapping();
  const connectionReferences = useConnectionRefs();
  const isCompareView = useIsCompareView();
  const connectionRefCompareMap = useConnectionReferenceCompareMap();
  const allOperationInfo = useSelector((state: RootState) => state.operations.operationInfo);

  const groupedConnections = useMemo(() => {
    const grouped: Record<string, ConnectorConnectionGroup> = {};
    for (const [nodeId, mapping] of Object.entries(connectionMapping)) {
      const reference = typeof mapping === 'string' && mapping ? connectionReferences[mapping] : undefined;
      const apiId = typeof mapping === 'string' && mapping ? reference?.api.id : getRecordEntry(allOperationInfo, nodeId)?.connectorId;
      if (!apiId) {
        continue;
      }
      // Connector IDs are case-insensitive; connection reference keys are not.
      const connectorId = apiId.toLowerCase();
      const group = (grouped[connectorId] ??= { connectionRefs: {}, disconnectedNodes: [], runtimeNodes: [] });
      if (isExpressionConnectionMapping(mapping)) {
        group.runtimeNodes.push(nodeId);
      } else if (reference && typeof mapping === 'string') {
        const connection = (group.connectionRefs[mapping] ??= { ...reference, nodes: [] });
        connection.nodes.push(nodeId);
      } else {
        group.disconnectedNodes.push(nodeId);
      }
    }

    if (isCompareView) {
      for (const [refKey, compareData] of Object.entries(connectionRefCompareMap)) {
        const refData = compareData.after ?? compareData.before;
        const apiId = refData?.api?.id;
        if (!apiId || !refData) {
          continue;
        }
        const connectorId = apiId.toLowerCase();
        const group = (grouped[connectorId] ??= { connectionRefs: {}, disconnectedNodes: [], runtimeNodes: [] });
        if (!group.connectionRefs[refKey]) {
          group.connectionRefs[refKey] = { ...refData, nodes: [] };
        }
      }
    }

    return grouped;
  }, [allOperationInfo, connectionMapping, connectionRefCompareMap, connectionReferences, isCompareView]);

  const orderedGroupedEntries = useMemo(() => {
    const entries = Object.entries(groupedConnections);
    if (!isCompareView) {
      return entries;
    }

    const statusOrder: Record<string, number> = { added: 0, modified: 1, removed: 2, unchanged: 3 };
    const hasChangedRef = (group: ConnectorConnectionGroup) =>
      Object.keys(group.connectionRefs).some((refKey) => {
        const status = connectionRefCompareMap[refKey]?.status;
        return status !== undefined && status !== 'unchanged';
      });

    return entries
      .map(([apiId, group]): [string, ConnectorConnectionGroup] => {
        const sortedRefs = Object.fromEntries(
          Object.entries(group.connectionRefs).sort(([aKey], [bKey]) => {
            const aRank = statusOrder[connectionRefCompareMap[aKey]?.status ?? 'unchanged'] ?? 3;
            const bRank = statusOrder[connectionRefCompareMap[bKey]?.status ?? 'unchanged'] ?? 3;
            return aRank - bRank;
          })
        );
        return [apiId, { ...group, connectionRefs: sortedRefs }];
      })
      .sort(([, aGroup], [, bGroup]) => Number(hasChangedRef(bGroup)) - Number(hasChangedRef(aGroup)));
  }, [connectionRefCompareMap, groupedConnections, isCompareView]);

  const openConnectors = (useSelector((state: RootState) => state.panel.connectionContent.expandedConnectorIds) || []).map((id) =>
    id.toLowerCase()
  );

  const hasAutoExpandedRef = useRef(false);
  useEffect(() => {
    if (!isCompareView) {
      hasAutoExpandedRef.current = false;
      return;
    }
    if (hasAutoExpandedRef.current || openConnectors.length > 0) {
      return;
    }
    const changedConnectorIds = orderedGroupedEntries
      .filter(([, group]) =>
        Object.keys(group.connectionRefs).some((refKey) => {
          const status = connectionRefCompareMap[refKey]?.status;
          return status !== undefined && status !== 'unchanged';
        })
      )
      .map(([apiId]) => apiId);
    if (changedConnectorIds.length > 0) {
      hasAutoExpandedRef.current = true;
      dispatch(setConnectionPanelExpandedConnectorIds(changedConnectorIds));
    }
  }, [connectionRefCompareMap, dispatch, isCompareView, openConnectors.length, orderedGroupedEntries]);

  const handleToggle: AccordionToggleEventHandler = (_e, data) => {
    dispatch(setConnectionPanelExpandedConnectorIds(data.openItems.filter((id): id is string => typeof id === 'string')));
  };

  const hasConnections = orderedGroupedEntries.length > 0;

  if (!hasConnections) {
    return <AllConnectionsEmptyState />;
  }

  return (
    <Accordion collapsible multiple openItems={openConnectors} onToggle={handleToggle}>
      {orderedGroupedEntries.map(([apiId, group]) => (
        <ConnectorCardWrapper key={apiId} apiId={apiId} {...group} />
      ))}
    </Accordion>
  );
};

interface ConnectorCardWrapperProps extends ConnectorConnectionGroup {
  apiId: string;
}

const ConnectorCardWrapper = ({ apiId, connectionRefs, disconnectedNodes, runtimeNodes }: ConnectorCardWrapperProps) => {
  const { data: connector, isFetching } = useConnector(apiId);

  return (
    <div>
      <ConnectorConnectionsCard
        isLoading={isFetching}
        connectorId={apiId}
        connector={connector}
        connectionRefs={connectionRefs}
        disconnectedNodes={disconnectedNodes}
        runtimeNodes={runtimeNodes}
      />
    </div>
  );
};
