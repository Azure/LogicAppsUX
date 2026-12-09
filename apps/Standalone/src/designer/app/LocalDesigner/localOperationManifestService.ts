import { ConsumptionOperationManifestService, StandardOperationManifestService } from '@microsoft/logic-apps-shared';

interface OfflineOperation {
  connectorId: string;
  operationId: string;
}

export const offlineComposeOperation: OfflineOperation = { connectorId: 'connectionproviders/dataoperationnew', operationId: 'composenew' };
export const offlineWorkflowOperation: OfflineOperation = {
  connectorId: 'connectionproviders/localworkflowoperation',
  operationId: 'invokeworkflow',
};

/** Local Standard has no runtime endpoint for these operations; reuse the complete repository-owned offline manifests. */
export class LocalOperationManifestService extends StandardOperationManifestService {
  private readonly offline: ConsumptionOperationManifestService;

  constructor(
    options: ConstructorParameters<typeof StandardOperationManifestService>[0],
    private readonly offlineOperations: OfflineOperation[] = [offlineComposeOperation]
  ) {
    super(options);
    this.offline = new ConsumptionOperationManifestService({ ...options, subscriptionId: 'subid', location: 'location' });
  }

  private isOffline(connectorId: string, operationId: string) {
    return this.offlineOperations.some(
      (operation) => connectorId.toLowerCase() === operation.connectorId && operationId.toLowerCase() === operation.operationId
    );
  }

  override async getOperationManifest(connectorId: string, operationId: string) {
    return this.isOffline(connectorId, operationId)
      ? this.offline.getOperationManifest(connectorId.toLowerCase(), operationId.toLowerCase())
      : super.getOperationManifest(connectorId, operationId);
  }

  override async getOperation(connectorId: string, operationId: string, useCachedData = false) {
    return this.isOffline(connectorId, operationId)
      ? this.offline.getOperation(connectorId.toLowerCase(), operationId.toLowerCase())
      : super.getOperation(connectorId, operationId, useCachedData);
  }
}
