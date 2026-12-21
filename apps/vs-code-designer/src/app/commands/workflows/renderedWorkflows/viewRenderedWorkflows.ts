import { RenderedWorkflowsPanel } from './panels/renderedWorkflowsPanel';
import { ext } from '../../../../extensionVariables';
import { localize } from '../../../../localize';
import type { IActionContext } from '@microsoft/vscode-azext-utils';
import type { StandardApp } from '@microsoft/vscode-extension-logic-apps';
import { workspace } from 'vscode';

interface RenderedWorkflowsResponse {
  workflows: Array<StandardApp & { name: string }>;
  assemblyPath?: string;
  buildTimeUtc?: string;
  sourceIsNewerThanBuild: boolean;
  error?: string;
}

export async function viewRenderedWorkflows(context: IActionContext, documentPath?: string, providerTypeName?: string): Promise<void> {
  if (!documentPath?.trim()) {
    throw new Error(
      localize(
        'renderedWorkflowDocumentPathMissing',
        'Unable to view rendered workflows because the source document path was not provided.'
      )
    );
  }

  if (!providerTypeName?.trim()) {
    throw new Error(
      localize(
        'renderedWorkflowProviderTypeMissing',
        'Unable to view rendered workflows because the workflow provider type was not provided.'
      )
    );
  }

  if (!workspace.isTrusted) {
    throw new Error(
      localize(
        'renderedWorkflowWorkspaceTrustRequired',
        'Trust this workspace before viewing rendered workflows because rendering executes project code.'
      )
    );
  }

  const languageClient = ext.languageClientRegistry.getClientForDocument(documentPath);
  if (!languageClient) {
    throw new Error(
      localize(
        'renderedWorkflowLanguageClientMissing',
        'Unable to view rendered workflows because the Logic Apps language server is not running for this project.'
      )
    );
  }

  const response = await languageClient.sendRequest<RenderedWorkflowsResponse>('custom/renderWorkflows', {
    uri: documentPath,
    providerTypeName,
  });

  if (response.error) {
    throw new Error(response.error);
  }
  if (!response.workflows.length) {
    throw new Error(`Workflow provider "${providerTypeName}" did not return any workflows.`);
  }

  const panel = new RenderedWorkflowsPanel(context, languageClient.projectRoot, documentPath, providerTypeName, response);
  await panel.create();
}
