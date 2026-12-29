import type { ConnectionReference } from '@microsoft/logic-apps-shared';

// Consumption workflows store connections in parameters.$connections.value rather than
// connectionReferences. Reconstruct a Record<string, ConnectionReference> so downstream
// deserialization can resolve connector metadata. connectionProperties is preserved so
// managed-identity workflows surface their auth on load.
export function buildConnectionReferencesFromConnectionsParameter(
  connectionsParam: Record<string, any> | undefined
): Record<string, ConnectionReference> {
  const references: Record<string, ConnectionReference> = {};
  for (const [key, conn] of Object.entries(connectionsParam ?? {})) {
    if (!conn?.id) {
      continue;
    }
    references[key] = {
      api: { id: conn.id },
      connection: { id: conn.connectionId ?? '' },
      connectionName: conn.connectionName ?? key,
      ...(conn.connectionProperties ? { connectionProperties: conn.connectionProperties } : {}),
    };
  }
  return references;
}
