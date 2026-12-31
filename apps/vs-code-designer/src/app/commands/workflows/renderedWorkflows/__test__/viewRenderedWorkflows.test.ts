import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  getClientForDocument: vi.fn(),
  isWorkspaceTrusted: true,
  panelConstructor: vi.fn(),
  sendRequest: vi.fn(),
}));

vi.mock('vscode', () => ({
  workspace: {
    get isTrusted() {
      return mocks.isWorkspaceTrusted;
    },
  },
}));

vi.mock('../../../../../extensionVariables', () => ({
  ext: {
    languageClientRegistry: {
      getClientForDocument: mocks.getClientForDocument,
    },
  },
}));

vi.mock('../panels/renderedWorkflowsPanel', () => ({
  RenderedWorkflowsPanel: class {
    constructor(...args: unknown[]) {
      mocks.panelConstructor(...args);
    }

    create = mocks.create;
  },
}));

import { viewRenderedWorkflows } from '../viewRenderedWorkflows';

describe('viewRenderedWorkflows', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isWorkspaceTrusted = true;
    mocks.create.mockResolvedValue(undefined);
    mocks.getClientForDocument.mockReturnValue({
      projectRoot: 'D:\\workspace',
      sendRequest: mocks.sendRequest,
    });
  });

  it('requests rendered workflows and opens the provider panel', async () => {
    const response = {
      workflows: [{ name: 'orders', kind: 'Stateful', definition: { triggers: {}, actions: {} } }],
      buildTimeUtc: '2026-12-21T18:00:00Z',
      sourceIsNewerThanBuild: false,
    };
    mocks.sendRequest.mockResolvedValue(response);
    const context = {} as any;

    await viewRenderedWorkflows(context, 'D:\\workspace\\Orders.cs', 'Contoso.OrdersProvider');

    expect(mocks.getClientForDocument).toHaveBeenCalledWith('D:\\workspace\\Orders.cs');
    expect(mocks.sendRequest).toHaveBeenCalledWith('custom/renderWorkflows', {
      uri: 'D:\\workspace\\Orders.cs',
      providerTypeName: 'Contoso.OrdersProvider',
    });
    expect(mocks.panelConstructor).toHaveBeenCalledWith(
      context,
      'D:\\workspace',
      'D:\\workspace\\Orders.cs',
      'Contoso.OrdersProvider',
      response
    );
    expect(mocks.create).toHaveBeenCalledOnce();
  });

  it('does not open a panel when rendering fails', async () => {
    mocks.sendRequest.mockResolvedValue({
      workflows: [],
      sourceIsNewerThanBuild: false,
      error: 'Build the project first.',
    });

    await expect(viewRenderedWorkflows({} as any, 'D:\\workspace\\Orders.cs', 'Contoso.OrdersProvider')).rejects.toThrow(
      'Build the project first.'
    );
    expect(mocks.panelConstructor).not.toHaveBeenCalled();
  });

  it('rejects a missing document path before calling the language server', async () => {
    await expect(viewRenderedWorkflows({} as any, undefined, 'Contoso.OrdersProvider')).rejects.toThrow(
      'Unable to view rendered workflows because the source document path was not provided.'
    );

    expect(mocks.getClientForDocument).not.toHaveBeenCalled();
  });

  it('rejects a missing provider type before calling the language server', async () => {
    await expect(viewRenderedWorkflows({} as any, 'D:\\workspace\\Orders.cs', undefined)).rejects.toThrow(
      'Unable to view rendered workflows because the workflow provider type was not provided.'
    );

    expect(mocks.getClientForDocument).not.toHaveBeenCalled();
  });

  it('rejects a document without a running project language client', async () => {
    mocks.getClientForDocument.mockReturnValue(undefined);

    await expect(viewRenderedWorkflows({} as any, 'D:\\workspace\\Orders.cs', 'Contoso.OrdersProvider')).rejects.toThrow(
      'Unable to view rendered workflows because the Logic Apps language server is not running for this project.'
    );

    expect(mocks.sendRequest).not.toHaveBeenCalled();
  });

  it('rejects rendering in an untrusted workspace before calling the language server', async () => {
    mocks.isWorkspaceTrusted = false;

    await expect(viewRenderedWorkflows({} as any, 'D:\\workspace\\Orders.cs', 'Contoso.OrdersProvider')).rejects.toThrow(
      'Trust this workspace before viewing rendered workflows because rendering executes project code.'
    );

    expect(mocks.getClientForDocument).not.toHaveBeenCalled();
    expect(mocks.sendRequest).not.toHaveBeenCalled();
  });
});
