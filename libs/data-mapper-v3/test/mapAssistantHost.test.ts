import { describe, test, expect, beforeEach, vi } from 'vitest';
import * as vscode from 'vscode';
import { MapEditorProvider } from '../src/mapEditorProvider';
import { BtmSerializer } from '../src/schema/btmSerializer';
import { DEFAULT_MAP_OPTIONS, FunctoidCategory } from '../src/model/mapModel';
import type { MapDocument } from '../src/model/mapModel';

vi.mock('vscode', async () => {
  const base = await vi.importActual<typeof vscode>('vscode');
  return {
    ...base,
    lm: { selectChatModels: vi.fn() },
    LanguageModelChatMessage: {
      User: (content: string) => ({ role: 'user', content }),
      Assistant: (content: string) => ({ role: 'assistant', content }),
    },
    Range: class {},
    WorkspaceEdit: class {
      replace = vi.fn();
    },
    workspace: {
      ...base.workspace,
      onDidChangeTextDocument: vi.fn(() => ({ dispose: vi.fn() })),
      applyEdit: vi.fn(),
    },
  };
});

vi.mock('../src/worker/compilerWorkerClient', () => ({
  CompilerWorkerClient: class {},
}));

const serializer = new BtmSerializer();
const confirm = vi.mocked<(message: string, options: vscode.MessageOptions, ...items: string[]) => Thenable<string | undefined>>(
  vscode.window.showInformationMessage
);

async function setup(layoutOnly = false) {
  const map: MapDocument = {
    name: 'Host layout',
    version: '1',
    sourceSchema: { location: '' },
    targetSchema: { location: '' },
    options: { ...DEFAULT_MAP_OPTIONS },
    pages: [0, 1].map((index) => ({
      id: `page${index}`,
      name: `Page ${index}`,
      links: [],
      functoids: [
        {
          id: String(index),
          functoidId: 107,
          category: FunctoidCategory.String,
          name: 'String Concatenate',
          x: 1,
          y: 1,
          inputLinks: [],
          outputLinks: [],
          parameters: [],
        },
      ],
    })),
  };
  const document = {
    uri: vscode.Uri.file('test.btm'),
    version: 1,
    lineCount: 1,
    getText: () => serializer.serialize(map),
  };
  const onDidReceiveMessage = vi.fn();
  const postMessage = vi.fn().mockResolvedValue(true);
  const panel: vscode.WebviewPanel = {
    viewType: 'test',
    title: 'test',
    options: {},
    viewColumn: undefined,
    visible: true,
    active: true,
    onDidChangeViewState: vi.fn(),
    reveal: vi.fn(),
    dispose: vi.fn(),
    webview: {
      options: {},
      html: '',
      cspSource: '',
      onDidReceiveMessage,
      postMessage,
      asWebviewUri: () => vscode.Uri.file('script'),
    },
    onDidDispose: vi.fn(),
  };
  const countTokens = vi
    .fn()
    .mockImplementation(async (prompt: string) => (layoutOnly && prompt.includes('Current MapDocument:') ? 20000 : 100));
  let responseText = '{"summary":"Arrange all pages","patches":[{"op":"layout","path":"/pages"}]}';
  const sendRequest = vi.fn().mockImplementation(async () => ({
    text: (async function* () {
      yield responseText;
    })(),
  }));
  vi.mocked(vscode.lm.selectChatModels).mockResolvedValue([
    {
      name: 'test',
      id: 'test',
      vendor: 'copilot',
      family: 'test',
      version: '1',
      maxInputTokens: 10000,
      countTokens,
      sendRequest,
    },
  ]);
  vi.mocked(vscode.workspace.applyEdit).mockResolvedValue(true);
  const provider = new MapEditorProvider({ extensionUri: vscode.Uri.file('.') } as vscode.ExtensionContext);
  await provider.resolveCustomTextEditor(document as vscode.TextDocument, panel, {
    isCancellationRequested: false,
    onCancellationRequested: vi.fn(),
  });
  return {
    document,
    map,
    postMessage,
    sendRequest,
    countTokens,
    setResponse: (text: string) => {
      responseText = text;
    },
    submit: () =>
      onDidReceiveMessage.mock.calls[0][0]({
        type: 'copilotPrompt',
        data: { prompt: 'Arrange every page', activePage: 1 },
      }),
  };
}

describe('Assistant layout host integration', () => {
  beforeEach(() => vi.clearAllMocks());

  test.each([false, true])('applies all pages in one confirmed edit (compact context: %s)', async (compact) => {
    const host = await setup(compact);
    confirm.mockResolvedValue('Apply Changes');
    await host.submit();
    expect(vscode.workspace.applyEdit).toHaveBeenCalledTimes(1);
    const edit = vi.mocked(vscode.workspace.applyEdit).mock.calls[0][0];
    expect(edit.replace).toHaveBeenCalledTimes(1);
    const [uri, , xml] = vi.mocked(edit.replace).mock.calls[0];
    expect(uri).toEqual(host.document.uri);
    const updated = serializer.deserialize(xml);
    expect(updated.pages.every((page) => page.functoids[0].x !== 1 && page.functoids[0].y !== 1)).toBe(true);
    expect(host.postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: 'copilotResult',
        data: expect.objectContaining({ success: true, applied: true }),
      })
    );
    const prompt = host.countTokens.mock.calls[host.countTokens.mock.calls.length - 1][0];
    expect(prompt.includes('Current MapDocument:')).toBe(!compact);
  });

  test('canceling confirmation leaves the document untouched', async () => {
    const host = await setup();
    confirm.mockResolvedValue(undefined);
    await host.submit();
    expect(vscode.workspace.applyEdit).not.toHaveBeenCalled();
    expect(host.postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ applied: false, success: true }),
      })
    );
  });

  test('sends Liquid capability information for JSON maps even before schemas load', async () => {
    const host = await setup();
    host.map.sourceSchema = { location: 'Schemas/source.json', format: 'jsonSchema' };
    host.map.targetSchema = { location: 'Schemas/target.json', format: 'jsonSchema' };
    await host.submit();
    const prompt = host.countTokens.mock.calls[0][0];
    const catalogText = prompt.split('Available functoids:\n')[1].split('\n\nUser-selected reference files:')[0];
    const catalog = JSON.parse(catalogText) as Array<{ id: number; liquidOnly?: boolean; liquidSupport?: { level: string } }>;
    expect(catalog.find((entry) => entry.id === 107)?.liquidSupport?.level).toBe('native');
    expect(catalog.find((entry) => entry.id === 260)?.liquidSupport?.level).toBe('unsupported');
    expect(catalog.find((entry) => entry.id === 9101)?.liquidOnly).toBe(true);
  });

  test('rejects graph edits when only the page summary fits', async () => {
    const host = await setup(true);
    host.setResponse('{"summary":"Rename","patches":[{"op":"replace","path":"/name","value":"wrong"}]}');
    await host.submit();
    expect(vscode.workspace.applyEdit).not.toHaveBeenCalled();
    expect(vscode.window.showInformationMessage).not.toHaveBeenCalled();
    expect(host.postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ applied: false, success: false, message: expect.stringContaining('Only layout operations') }),
      })
    );
  });

  test('reports an oversized page summary without sending an unbounded request', async () => {
    const host = await setup(true);
    host.countTokens.mockResolvedValue(20000);
    await host.submit();
    expect(host.sendRequest).not.toHaveBeenCalled();
    expect(vscode.workspace.applyEdit).not.toHaveBeenCalled();
    expect(host.postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ success: false, message: expect.stringContaining('page summary exceeds') }),
      })
    );
  });

  test('explains the context limitation when a compact-context request cannot be fulfilled', async () => {
    const host = await setup(true);
    host.setResponse('{"summary":"Need full context","patches":[]}');
    await host.submit();
    expect(vscode.workspace.applyEdit).not.toHaveBeenCalled();
    expect(host.postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ success: false, message: expect.stringContaining('larger context window') }),
      })
    );
  });

  test('rejects an out-of-range page without applying a partial layout', async () => {
    const host = await setup();
    host.setResponse('{"summary":"Arrange pages","patches":[{"op":"layout","path":"/pages/0"},{"op":"layout","path":"/pages/9"}]}');
    await host.submit();
    expect(host.sendRequest).toHaveBeenCalledTimes(2);
    expect(vscode.workspace.applyEdit).not.toHaveBeenCalled();
    expect(host.postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ success: false, message: expect.stringContaining('out of range') }),
      })
    );
  });

  test('rejects a stale proposal after confirmation', async () => {
    const host = await setup();
    confirm.mockImplementation(async () => {
      host.document.version++;
      return 'Apply Changes';
    });
    await host.submit();
    expect(vscode.workspace.applyEdit).not.toHaveBeenCalled();
    expect(host.postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ success: false, message: expect.stringContaining('map changed') }),
      })
    );
  });

  test('rejects a proposal when the document changes during the model request', async () => {
    const host = await setup(true);
    host.sendRequest.mockImplementationOnce(async () => {
      host.document.version++;
      return {
        text: (async function* () {
          yield '{"summary":"Arrange pages","patches":[{"op":"layout","path":"/pages"}]}';
        })(),
      };
    });
    await host.submit();
    expect(vscode.window.showInformationMessage).not.toHaveBeenCalled();
    expect(vscode.workspace.applyEdit).not.toHaveBeenCalled();
    expect(host.postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ success: false, message: expect.stringContaining('map changed') }),
      })
    );
  });

  test('reports failed document application instead of success', async () => {
    const host = await setup();
    confirm.mockResolvedValue('Apply Changes');
    vi.mocked(vscode.workspace.applyEdit).mockResolvedValue(false);
    await host.submit();
    expect(host.postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ applied: false, success: false, message: expect.stringContaining('could not apply') }),
      })
    );
  });
});
