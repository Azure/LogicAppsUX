import type { Workflow } from '@microsoft/logic-apps-designer-v2';

/**
 * Sample production workflow definition used by the Standalone "Compare Demo" toggle
 * to demonstrate draft-vs-prod visual diffing without requiring an ARM connection.
 */
export const compareProdWorkflow: Workflow = {
  definition: {
    $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
    contentVersion: '1.0.0.0',
    triggers: {
      When_a_HTTP_request_is_received: {
        type: 'Request',
        kind: 'Http',
        inputs: {
          schema: {
            type: 'object',
            properties: {
              orderId: { type: 'string' },
              amount: { type: 'number' },
              customerTier: { type: 'string' },
            },
          },
        },
      },
    },
    actions: {
      Initialize_Order_Total: {
        type: 'InitializeVariable',
        inputs: {
          variables: [
            {
              name: 'orderTotal',
              type: 'float',
              value: "@triggerBody()?['amount']",
            },
          ],
        },
        runAfter: {},
      },
      Validate_Legacy_Format: {
        type: 'Compose',
        inputs: {
          legacyVersion: 'v1',
          orderId: "@triggerBody()?['orderId']",
        },
        runAfter: {
          Initialize_Order_Total: ['Succeeded'],
        },
      },
      Check_Order_Amount: {
        type: 'If',
        expression: {
          and: [
            {
              greater: ["@variables('orderTotal')", 100],
            },
          ],
        },
        actions: {
          Format_Approval_Payload: {
            type: 'Compose',
            inputs: {
              orderId: "@triggerBody()?['orderId']",
              approvalLevel: 'Manager',
              total: "@variables('orderTotal')",
            },
            runAfter: {},
          },
        },
        else: {
          actions: {
            Log_Standard_Order: {
              type: 'Compose',
              inputs: {
                message: 'Standard order processed automatically',
                orderId: "@triggerBody()?['orderId']",
              },
              runAfter: {},
            },
          },
        },
        runAfter: {
          Validate_Legacy_Format: ['Succeeded'],
        },
      },
      Send_Order_Response: {
        type: 'Response',
        kind: 'Http',
        inputs: {
          statusCode: 200,
          body: {
            status: 'accepted',
            orderId: "@triggerBody()?['orderId']",
          },
        },
        runAfter: {
          Check_Order_Amount: ['Succeeded'],
        },
      },
    },
    outputs: {},
  },
  connectionReferences: {
    serviceBusOrders: {
      api: { id: '/serviceProviders/serviceBus' },
      connection: { id: '/serviceProviders/serviceBus/connections/orders-sb-v1' },
      connectionName: 'orders-sb-v1',
      authentication: { type: 'Raw' },
    },
    legacySql: {
      api: { id: '/serviceProviders/sql' },
      connection: { id: '/serviceProviders/sql/connections/legacy-orders-sql' },
      connectionName: 'legacy-orders-sql',
      authentication: { type: 'Raw' },
    },
    notificationsQueue: {
      api: { id: '/serviceProviders/azurequeues' },
      connection: { id: '/serviceProviders/azurequeues/connections/order-notifications-queue' },
      connectionName: 'order-notifications-queue',
    },
  },
  parameters: {
    approvalThreshold: {
      type: 'Int',
      value: 100,
      description: 'Minimum order total requiring manager approval',
    },
    legacyApiVersion: {
      type: 'String',
      value: 'v1',
      description: 'Legacy payload format version validated before processing',
    },
    environmentName: {
      type: 'String',
      value: 'production',
      description: 'Target deployment environment',
    },
  },
  notes: {
    'note-approval-policy': {
      color: '#FFFBCC',
      content: '**Approval Policy**\nOrders over **$100** require Manager review.',
      metadata: {
        position: { x: 680, y: 20 },
        width: 250,
        height: 185,
      },
    },
    'note-legacy-validation': {
      color: '#FFCCCC',
      content: '**Legacy v1 Validation**\nValidates incoming v1 schema fields before routing.',
      metadata: {
        position: { x: 680, y: 320 },
        width: 250,
        height: 135,
      },
    },
    'note-sla': {
      color: '#FFFBCC',
      content: '**SLA Target**\nRespond to HTTP callers within 2 seconds.',
      metadata: {
        position: { x: 680, y: 640 },
        width: 250,
        height: 120,
      },
    },
  },
  kind: 'Stateful',
};

/**
 * Sample draft workflow definition containing added, modified, removed, and unchanged
 * nodes as well as added, modified, and removed edges relative to {@link compareProdWorkflow}.
 */
export const compareDraftWorkflow: Workflow = {
  definition: {
    $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
    contentVersion: '1.0.0.0',
    triggers: {
      When_a_HTTP_request_is_received: {
        type: 'Request',
        kind: 'Http',
        inputs: {
          schema: {
            type: 'object',
            properties: {
              orderId: { type: 'string' },
              amount: { type: 'number' },
              customerTier: { type: 'string' },
            },
          },
        },
      },
    },
    actions: {
      Initialize_Order_Total: {
        type: 'InitializeVariable',
        description: 'Defaults missing order amounts to 0 before discount calculations',
        inputs: {
          variables: [
            {
              name: 'orderTotal',
              type: 'float',
              value: "@coalesce(triggerBody()?['amount'], 0)",
            },
          ],
        },
        runAfter: {},
      },
      Check_Order_Amount: {
        type: 'If',
        expression: {
          and: [
            {
              greaterOrEquals: ["@variables('orderTotal')", 250],
            },
          ],
        },
        actions: {
          Calculate_VIP_Discount: {
            type: 'Compose',
            inputs: {
              discountRate: 0.15,
              discountedTotal: "@mul(variables('orderTotal'), 0.85)",
            },
            runAfter: {},
          },
          Format_Approval_Payload: {
            type: 'Compose',
            inputs: {
              orderId: "@triggerBody()?['orderId']",
              approvalLevel: 'Director',
              total: "@outputs('Calculate_VIP_Discount')?['discountedTotal']",
              discountApplied: true,
            },
            runAfter: {
              Calculate_VIP_Discount: ['Succeeded'],
            },
          },
        },
        else: {
          actions: {
            Log_Standard_Order: {
              type: 'Compose',
              inputs: {
                message: 'Standard order processed automatically',
                orderId: "@triggerBody()?['orderId']",
              },
              runAfter: {},
            },
          },
        },
        runAfter: {
          Initialize_Order_Total: ['Succeeded'],
        },
      },
      Audit_Order_Event: {
        type: 'Compose',
        inputs: {
          eventType: 'OrderReviewed',
          orderId: "@triggerBody()?['orderId']",
          timestamp: '@utcNow()',
        },
        runAfter: {
          Check_Order_Amount: ['Succeeded'],
        },
      },
      Send_Order_Response: {
        type: 'Response',
        kind: 'Http',
        inputs: {
          statusCode: 202,
          headers: {
            'x-workflow-version': 'draft-v2',
          },
          body: {
            status: 'queued',
            orderId: "@triggerBody()?['orderId']",
            audited: true,
          },
        },
        runAfter: {
          Check_Order_Amount: ['Succeeded', 'Skipped'],
          Audit_Order_Event: ['Succeeded'],
        },
      },
    },
    outputs: {},
  },
  connectionReferences: {
    serviceBusOrders: {
      api: { id: '/serviceProviders/serviceBus' },
      connection: { id: '/serviceProviders/serviceBus/connections/orders-sb-v2' },
      connectionName: 'orders-sb-v2',
      authentication: { type: 'ManagedServiceIdentity' },
    },
    auditStorage: {
      api: { id: '/serviceProviders/azureblob' },
      connection: { id: '/serviceProviders/azureblob/connections/audit-blob-prod' },
      connectionName: 'audit-blob-prod',
      authentication: { type: 'ManagedServiceIdentity' },
    },
    notificationsQueue: {
      api: { id: '/serviceProviders/azurequeues' },
      connection: { id: '/serviceProviders/azurequeues/connections/order-notifications-queue' },
      connectionName: 'order-notifications-queue',
    },
  },
  parameters: {
    approvalThreshold: {
      type: 'Int',
      value: 250,
      description: 'Minimum order total requiring director approval',
    },
    vipDiscountRate: {
      type: 'Float',
      value: 0.15,
      description: 'Discount rate applied to high-value orders',
    },
    environmentName: {
      type: 'String',
      value: 'production',
      description: 'Target deployment environment',
    },
  },
  notes: {
    'note-approval-policy': {
      color: '#CCE5FF',
      content: '**Approval Policy (v2)**\nOrders of **$250+** now require Director review after VIP discount.',
      metadata: {
        position: { x: 680, y: 20 },
        width: 250,
        height: 185,
      },
    },
    'note-vip-discount': {
      color: '#CCFFCC',
      content: '**VIP Discount**\nApplies a 15% discount to qualifying orders before approval.',
      metadata: {
        position: { x: 680, y: 480 },
        width: 250,
        height: 135,
      },
    },
    'note-sla': {
      color: '#FFFBCC',
      content: '**SLA Target**\nRespond to HTTP callers within 2 seconds.',
      metadata: {
        position: { x: 680, y: 640 },
        width: 250,
        height: 120,
      },
    },
  },
  kind: 'Stateful',
};
