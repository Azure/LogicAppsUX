import {
  isExpressionConnectionMapping,
  type ConnectionMapping,
  type ConnectionReference,
  type ConnectionReferences,
} from '../../../common/models/workflow';
import { useConnectionResource, useConnectionsForConnector } from '../../queries/connections';
import type { RootState } from '../../store';
import { getConnectionReference, isConnectionMultiAuthManagedIdentityType } from '../../utils/connectors/connections';
import { useNodeConnectorId } from '../operation/operationSelector';
import { useOperationManifest, useOperationInfo } from '../selectors/actionMetadataSelector';
import {
  type Gateway,
  ConnectionService,
  GatewayService,
  OperationManifestService,
  isServiceProviderOperation,
  getRecordEntry,
  type Connector,
  TenantService,
} from '@microsoft/logic-apps-shared';
import { useMemo } from 'react';
import type { UseQueryResult } from '@tanstack/react-query';
import { useQuery } from '@tanstack/react-query';
import { useSelector } from 'react-redux';
import type { ConnectionsStoreState, CopiedConnectionData } from './connectionSlice';
import Constants from '../../../common/constants';
import { isNodeRemovedInCompare } from '../../utils/compare';

export const useConnector = (connectorId?: string, enabled = true, useCachedData = false): UseQueryResult<Connector | undefined, unknown> =>
  useQuery(
    ['connector', { connectorId: connectorId?.toLowerCase() }],
    async () => {
      if (!connectorId) {
        return null;
      }
      return ConnectionService().getConnector(connectorId, useCachedData);
    },
    {
      enabled: !!connectorId && enabled,
      cacheTime: 1000 * 60 * 60 * 24,
      refetchOnMount: false,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
    }
  );

export const useConnectors = (connectorIds?: string[]) =>
  useQuery(
    ['connectors', connectorIds],
    async () => {
      if (!connectorIds) {
        return null;
      }
      const data = connectorIds.map((connectorId) => ConnectionService().getConnector(connectorId));
      return Promise.all(data);
    },
    {
      enabled: !!connectorIds,
      cacheTime: 1000 * 60 * 60 * 24,
      refetchOnMount: false,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
    }
  );

export const useSwagger = (connectorId?: string, enabled = true) =>
  useQuery(['swagger', { connectorId }], async () => ConnectionService().getSwaggerFromConnector(connectorId ?? ''), {
    enabled: !!connectorId && enabled,
    cacheTime: 1000 * 60 * 60 * 24,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

export const useGateways = (subscriptionId: string, connectorName: string): UseQueryResult<Gateway[], unknown> =>
  useQuery(['gateways', { subscriptionId }, { connectorName }], async () => GatewayService().getGateways(subscriptionId, connectorName), {
    enabled: !!connectorName,
  });

export const useSubscriptions = () => useQuery(['subscriptions'], async () => GatewayService().getSubscriptions());

export const useGatewayServiceConfig = () => useMemo(() => GatewayService().getConfig?.() ?? {}, []);

export const useTenants = () => useQuery(['tenants'], async () => TenantService().getTenants?.());

export const useConnectorByNodeId = (nodeId: string): Connector | undefined => {
  const connectorFromManifest = useOperationManifest(useOperationInfo(nodeId)).data?.properties.connector;
  const storeConnectorId = useNodeConnectorId(nodeId);
  const operationInfo = useOperationInfo(nodeId);

  // Connector data inside of operation manifests is missing some connection data currently (7/24/2023).
  // The below logic is to only use the manifest connector data when we expect a service call to fail. (i.e. our built-in local operations)
  const isManifestSupported = OperationManifestService().isSupported(operationInfo?.type ?? '', operationInfo?.kind ?? '');
  const isServiceProvider = isServiceProviderOperation(operationInfo?.type);
  const isConnectorNode = operationInfo?.type === Constants.NODE.TYPE.CONNECTOR;
  const useManifestConnector = isManifestSupported && !isServiceProvider;
  const enableConnectorFromService = (!connectorFromManifest || !useManifestConnector) && !isConnectorNode;
  const connectorFromService = useConnector(storeConnectorId, enableConnectorFromService)?.data;
  return connectorFromService ?? connectorFromManifest;
};

const useEffectiveConnectionRefs = (nodeId: string): ConnectionReferences => {
  const connectionReferences = useConnectionRefs();
  const isRemoved = useSelector((state: RootState) => isNodeRemovedInCompare(state.compare, nodeId));
  const compareConnectionDiff = useSelector((state: RootState) => state.compare?.connectionReferences);
  const rawBaselineRefs = useSelector((state: RootState) => state.compare?.baselineWorkflow?.connectionReferences);

  return useMemo(() => {
    if (!isRemoved) {
      return connectionReferences;
    }
    if (compareConnectionDiff) {
      const beforeRefs: ConnectionReferences = {};
      for (const [key, entry] of Object.entries(compareConnectionDiff)) {
        if (entry?.before) {
          beforeRefs[key] = entry.before;
        }
      }
      if (Object.keys(beforeRefs).length > 0) {
        return beforeRefs;
      }
    }
    return rawBaselineRefs ?? connectionReferences;
  }, [compareConnectionDiff, connectionReferences, isRemoved, rawBaselineRefs]);
};

const useEffectiveConnectionMapping = (nodeId: string): ConnectionMapping => {
  const connectionsMapping = useConnectionMapping();
  const isRemoved = useSelector((state: RootState) => isNodeRemovedInCompare(state.compare, nodeId));
  const baselineMapping = useSelector((state: RootState) => state.compare?.baselineMetadata?.connectionsMapping);
  return isRemoved && baselineMapping && getRecordEntry(baselineMapping, nodeId) !== undefined ? baselineMapping : connectionsMapping;
};

export const useNodeConnectionId = (nodeId: string): string => {
  const connectionsMapping = useEffectiveConnectionMapping(nodeId);
  const connectionReferences = useEffectiveConnectionRefs(nodeId);
  return useMemo(() => {
    const reference = getConnectionReference({ connectionsMapping, connectionReferences }, nodeId);
    if (reference?.connection?.id.startsWith('__MOCK')) {
      return '';
    }
    return reference?.connection?.id ?? '';
  }, [connectionsMapping, connectionReferences, nodeId]);
};

export const useConnectionMapping = (): ConnectionMapping => {
  return useSelector((state: RootState) => {
    return state.connections.connectionsMapping;
  });
};

export const useNodeConnectionMapping = (nodeId: string): ConnectionMapping[string] | undefined =>
  useSelector(
    (state: RootState) =>
      getRecordEntry(state.connections.connectionsMapping, nodeId) ??
      (state.compare?.isCompareView ? getRecordEntry(state.compare.baselineMetadata?.connectionsMapping, nodeId) : undefined)
  );

export const useConnectionRefs = (): ConnectionReferences => {
  return useSelector((state: RootState) => {
    return state.connections.connectionReferences;
  });
};

export const useConnectionRefsByConnectorId = (connectorId?: string) => {
  const connectionReferences = useSelector((state: RootState) => state.connections.connectionReferences);
  return useMemo(
    () => Object.values(connectionReferences).filter((ref: ConnectionReference) => ref.api.id === connectorId),
    [connectionReferences, connectorId]
  );
};

export const useIsOperationMissingConnection = (nodeId: string) => {
  const connectionsMapping = useSelector((state: RootState) => state.connections.connectionsMapping) ?? {};
  return getRecordEntry(connectionsMapping, nodeId) === null || getRecordEntry(connectionsMapping, nodeId) === undefined;
};

export const useShowIdentitySelectorQuery = (nodeId: string) => {
  const connector = useConnectorByNodeId(nodeId);
  const connectionId = useNodeConnectionId(nodeId);
  const { data: connection, isLoading } = useConnectionResource(connectionId);
  const operationInfo = useOperationInfo(nodeId);
  const connectionsMapping = useEffectiveConnectionMapping(nodeId);
  const connectionReferences = useEffectiveConnectionRefs(nodeId);
  const connectionReference = useMemo(
    () => getConnectionReference({ connectionsMapping, connectionReferences }, nodeId),
    [connectionsMapping, connectionReferences, nodeId]
  );

  return useMemo(() => {
    if (!connectionId || !connector?.id) {
      return { isLoading: false, result: false };
    }

    if (connectionReference && !isServiceProviderOperation(operationInfo?.type)) {
      return { isLoading, result: isLoading ? undefined : isConnectionMultiAuthManagedIdentityType(connection, connector) };
    }

    return { isLoading: false, result: false };
  }, [connectionId, connector, connectionReference, operationInfo?.type, isLoading, connection]);
};

export const getConnectionReferenceForNodeId = (
  connectionState: ConnectionsStoreState,
  nodeId: string
): CopiedConnectionData | undefined => {
  const { connectionReferences, connectionsMapping } = connectionState;
  const referenceKey = connectionsMapping[nodeId];
  if (isExpressionConnectionMapping(referenceKey)) {
    const designTimeReferenceKey = referenceKey.designTimeReferenceKey;
    return {
      mapping: referenceKey,
      referenceKey: designTimeReferenceKey,
      connectionReference: designTimeReferenceKey ? connectionReferences[designTimeReferenceKey] : undefined,
    };
  }
  return referenceKey ? { connectionReference: connectionReferences[referenceKey], referenceKey } : undefined;
};

export const useSelectedConnection = (nodeId: string) => {
  const connector = useConnectorByNodeId(nodeId);
  const connectionQuery = useConnectionsForConnector(connector?.id ?? '');
  const connections = useMemo(() => connectionQuery?.data ?? [], [connectionQuery]);
  const currentConnectionId = useNodeConnectionId(nodeId);
  return connections.find((connection) => connection.id === currentConnectionId);
};
