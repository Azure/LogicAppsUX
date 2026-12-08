import { useAllConnectionErrors } from '../../../../core';
import { useConnectionReferenceCompareMap, useIsCompareView } from '../../../../core/state/compare';
import { ConnectionEntry, type ConnectionReferenceWithNodes } from './connectionEntry';
import { AccordionHeader, AccordionItem, AccordionPanel, Badge, Spinner, Text } from '@fluentui/react-components';
import { getConnectorCategoryString, isBuiltInConnector } from '@microsoft/designer-ui';
import type { Connector } from '@microsoft/logic-apps-shared';
import {
  fallbackConnectorIconUrl,
  getBrandColorFromConnector,
  getDisplayNameFromConnector,
  getIconUriFromConnector,
} from '@microsoft/logic-apps-shared';
import { useMemo } from 'react';

const formatFallbackConnectorTitle = (connectorId: string): string => {
  const lastSegment = connectorId.split('/').filter(Boolean).pop();
  return lastSegment || connectorId;
};

export interface ConnectorConnectionsCardProps {
  connectorId: string;
  connector: Connector | undefined;
  connectionRefs?: Record<string, ConnectionReferenceWithNodes>;
  disconnectedNodes?: string[];
  runtimeNodes?: string[];
  isLoading?: boolean;
}

export const ConnectorConnectionsCard: React.FC<ConnectorConnectionsCardProps> = ({
  connectorId,
  connector,
  connectionRefs = {},
  disconnectedNodes = [],
  runtimeNodes = [],
  isLoading = false,
}) => {
  const isCompareView = useIsCompareView();
  const connectionRefCompareMap = useConnectionReferenceCompareMap();
  const displayName = getDisplayNameFromConnector(connector);
  const title = displayName || (isCompareView ? formatFallbackConnectorTitle(connectorId) : connectorId);
  const iconUri = getIconUriFromConnector(connector);
  const brandColor = getBrandColorFromConnector(connector);

  const isBuiltIn = isBuiltInConnector(connector ?? connectorId);
  const category = getConnectorCategoryString(connector ?? connectorId);

  const hasCompareChanges = useMemo(() => {
    if (!isCompareView) {
      return false;
    }
    return Object.keys(connectionRefs).some((refId) => {
      const status = connectionRefCompareMap[refId]?.status;
      return status !== undefined && status !== 'unchanged';
    });
  }, [connectionRefCompareMap, connectionRefs, isCompareView]);

  const allErrors = useAllConnectionErrors();
  const hasErrors = useMemo(() => {
    if (disconnectedNodes?.length > 0) {
      return true;
    }
    const nodesWithErrors = Object.keys(allErrors);
    const connectorNodeIds = [...Object.values(connectionRefs).flatMap((obj) => obj.nodes), ...runtimeNodes];
    return nodesWithErrors.some((nodeId) => connectorNodeIds.includes(nodeId));
  }, [allErrors, connectionRefs, disconnectedNodes?.length, runtimeNodes]);

  return (
    <AccordionItem key={connectorId} value={connectorId} className="msla-connector-connections-card">
      <AccordionHeader>
        <div className="msla-flex-header">
          {isLoading ? (
            <div className="msla-action-icon large">
              <Spinner size="extra-small" style={{ margin: '4px' }} label={title} />
            </div>
          ) : (
            <>
              <img className="msla-action-icon large" src={fallbackConnectorIconUrl(iconUri)} alt="" />
              <Text size={300} weight="semibold" className="msla-flex-header-title">
                {title}
              </Text>
              {isBuiltIn && (
                <Badge shape="rounded" appearance="outline">
                  {category}
                </Badge>
              )}
              {hasCompareChanges && <Badge size="small" color="brand" data-testid={`connector-compare-dot-${connectorId}`} />}
              {hasErrors && <Badge size="extra-small" color="danger" />}
            </>
          )}
        </div>
      </AccordionHeader>
      <AccordionPanel>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          {Object.entries(connectionRefs).map(([refId, connectionReference]) => (
            <ConnectionEntry
              key={refId}
              connectorId={connectorId}
              refId={refId}
              connectionReference={connectionReference}
              iconUri={iconUri}
              brandColor={brandColor}
            />
          ))}
          {runtimeNodes.length > 0 && (
            <ConnectionEntry runtimeNodeIds={runtimeNodes} connectorId={connectorId} iconUri={iconUri} brandColor={brandColor} />
          )}
          {disconnectedNodes?.length > 0 && (
            <ConnectionEntry disconnectedNodeIds={disconnectedNodes} connectorId={connectorId} iconUri={iconUri} brandColor={brandColor} />
          )}
        </div>
      </AccordionPanel>
    </AccordionItem>
  );
};
