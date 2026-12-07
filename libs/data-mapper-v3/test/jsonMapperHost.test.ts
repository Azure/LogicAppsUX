import type * as VscodeMock from './__mocks__/vscode';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as vscode from 'vscode';
import { MapEditorProvider } from '../src/mapEditorProvider';
import { LinkEndpointType, SourceLinkOption, TargetLinkOption } from '../src/model/mapModel';
import { BtmSerializer } from '../src/schema/btmSerializer';
import { copySchemaWithDependencies, listWorkspaceSchemas } from '../src/workspaceStructure';
import {
  assertSafeJsonSchemaBaseIdentifiers,
  collectJsonSchemaImports,
  getJsonSchemaReferences,
  resolveLocalJsonSchemaReference,
  toJsonSchemaDocumentUris,
} from '../src/jsonSchemaWorkspace';
import { planJsonMapImport, prefixJsonMapImport } from '../src/jsonMapImport';
import { importExistingMap } from '../src/projectCommands';
import { outputChannel, window as mockWindow } from './__mocks__/vscode';

const mocks = vi.hoisted(() => ({
  compileLiquid: vi.fn(),
  compileXslt: vi.fn(),
  testXslt: vi.fn(),
  testLiquid: vi.fn(),
}));

vi.mock('../src/compiler/liquid/liquidCompiler', () => ({
  LiquidCompiler: class {
    compile = mocks.compileLiquid;
  },
}));
vi.mock('../src/worker/compilerWorkerClient', () => ({
  CompilerWorkerClient: class {
    compileMap = mocks.compileXslt;
    testMap = mocks.testXslt;
    liquidTestMap = mocks.testLiquid;
  },
}));
vi.mock('vscode', async () => {
  const base = await vi.importActual<typeof VscodeMock>('./__mocks__/vscode');
  const uri = Object.assign(class {}, base.Uri);
  return {
    ...base,
    Uri: uri,
    Range: class {
      constructor(
        public start: unknown,
        public end: unknown
      ) {}
    },
    WorkspaceEdit: class {
      replacement?: { uri: vscode.Uri; content: string };
      updates?: { uri: vscode.Uri; edits: Array<{ newText?: string }> };
      replace(uri: vscode.Uri, _range: unknown, content: string) {
        this.replacement = { uri, content };
      }
      set(uri: vscode.Uri, edits: Array<{ newText?: string }>) {
        this.updates = { uri, edits };
      }
    },
    TextEdit: {
      replace: (_range: unknown, newText: string) => ({ newText }),
      setEndOfLine: () => ({}),
    },
    EndOfLine: { LF: 1 },
    ProgressLocation: { Notification: 15 },
    ViewColumn: { Beside: 2 },
    window: { ...base.window, showTextDocument: vi.fn(), showQuickPick: vi.fn(), withProgress: vi.fn() },
    authentication: { getSession: vi.fn() },
    workspace: {
      ...base.workspace,
      fs: { ...base.workspace.fs, stat: vi.fn() },
      getWorkspaceFolder: vi.fn(),
      textDocuments: [] as vscode.TextDocument[],
      applyEdit: vi.fn(),
      openTextDocument: vi.fn(),
    },
  };
});

const serializer = new BtmSerializer();
const source = JSON.stringify({ title: 'Source', type: 'object', properties: { name: { type: 'string' } }, required: ['name'] });
const target = JSON.stringify({ title: 'Target', type: 'object', properties: { result: { type: 'string' } }, required: ['result'] });
const xsd = '<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema"><xs:element name="Target" type="xs:string"/></xs:schema>';
let root: string;

async function write(relative: string, value: string): Promise<void> {
  const file = path.join(root, relative);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, value, 'utf8');
}

async function host(sourceLocation = 'Schemas/source.schema.json', targetLocation = 'Schemas/target.schema.json') {
  const map = serializer.createNew('', '', 'map');
  map.sourceSchema = { location: sourceLocation, ...(sourceLocation.endsWith('.json') ? { format: 'jsonSchema' as const } : {}) };
  map.targetSchema = { location: targetLocation, ...(targetLocation.endsWith('.json') ? { format: 'jsonSchema' as const } : {}) };
  let contents = serializer.serialize(map);
  const document = {
    uri: vscode.Uri.file(path.join(root, 'map.btm')),
    version: 1,
    lineCount: 1,
    getText: () => contents,
  } as vscode.TextDocument;
  const receive = vi.fn();
  const postMessage = vi.fn().mockResolvedValue(true);
  const panel = {
    webview: {
      options: {},
      html: '',
      cspSource: '',
      onDidReceiveMessage: receive,
      postMessage,
      asWebviewUri: () => vscode.Uri.file('script'),
    },
    onDidDispose: vi.fn(),
  } as unknown as vscode.WebviewPanel;
  vi.mocked(vscode.workspace.applyEdit).mockImplementation(async (edit) => {
    const operation = edit as unknown as {
      replacement?: { content: string };
      updates?: { uri: vscode.Uri; edits: Array<{ newText?: string }> };
    };
    if (operation.replacement) {
      contents = operation.replacement.content;
      (document as { version: number }).version++;
      const callback = vi.mocked(vscode.workspace.onDidChangeTextDocument).mock.calls[0]?.[0];
      await callback?.({ document } as vscode.TextDocumentChangeEvent);
    }
    if (operation.updates) {
      const open = vscode.workspace.textDocuments.find((item) => item.uri.toString() === operation.updates?.uri.toString()) as
        | (vscode.TextDocument & { contents: string })
        | undefined;
      if (open) {
        open.contents = operation.updates.edits[0].newText ?? '';
      }
    }
    return true;
  });
  const provider = new MapEditorProvider({
    extensionUri: vscode.Uri.file(root),
    workspaceState: { get: vi.fn(), update: vi.fn() },
  } as unknown as vscode.ExtensionContext);
  await provider.resolveCustomTextEditor(document, panel, {} as vscode.CancellationToken);
  return { map, document, provider, postMessage, send: (message: unknown) => receive.mock.calls[0][0](message) };
}

describe('JSON schema workspace and mapper host', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    mockWindow.createOutputChannel.mockReturnValue(outputChannel);
    root = path.join(process.cwd(), `mapper-host-${randomUUID()}`);
    await fs.mkdir(root, { recursive: true });
    vi.mocked(vscode.workspace.fs.readFile).mockImplementation((uri) => fs.readFile(uri.fsPath));
    vi.mocked(vscode.workspace.fs.writeFile).mockImplementation(async (uri, bytes) => {
      await fs.writeFile(uri.fsPath, bytes);
    });
    vi.mocked(vscode.workspace.fs.createDirectory).mockImplementation(async (uri) => {
      await fs.mkdir(uri.fsPath, { recursive: true });
    });
    vi.mocked(vscode.workspace.fs.readDirectory).mockImplementation(async (uri) => {
      try {
        return (await fs.readdir(uri.fsPath, { withFileTypes: true })).map((entry) => [
          entry.name,
          entry.isDirectory() ? vscode.FileType.Directory : vscode.FileType.File,
        ]);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          throw Object.assign(new Error('Missing folder'), { code: 'FileNotFound' });
        }
        throw error;
      }
    });
    vi.mocked(vscode.workspace.fs.delete).mockImplementation(async (uri) => {
      await fs.rm(uri.fsPath, { force: true });
    });
    vi.mocked(vscode.workspace.fs.stat).mockImplementation(async (uri) => {
      const stat = await fs.stat(uri.fsPath);
      return {
        type: stat.isDirectory() ? vscode.FileType.Directory : vscode.FileType.File,
        ctime: stat.ctimeMs,
        mtime: stat.mtimeMs,
        size: stat.size,
      };
    });
    (vscode.workspace.textDocuments as vscode.TextDocument[]).length = 0;
    mocks.compileLiquid.mockReturnValue({ success: true, liquid: '{"result":"{{ content.name }}"}', errors: [], warnings: [] });
    mocks.testLiquid.mockResolvedValue({ success: true, outputJson: '{"result":"hello"}', diagnostics: [] });
    await write('Schemas/source.schema.json', source);
    await write('Schemas/target.schema.json', target);
  });

  afterEach(async () => {
    (vscode.workspace.textDocuments as vscode.TextDocument[]).length = 0;
    await fs.rm(root, { recursive: true, force: true });
  });

  it('lists JSON Schemas alongside XSD but excludes ordinary JSON and invalid files', async () => {
    await write('Schemas/data.json', '{"name":"sample"}');
    await write('Schemas/broken.json', '{');
    await write('Schemas/nested/shape.json', '{"type":"object"}');
    await write('Schemas/legacy.XSD', xsd);
    expect(await listWorkspaceSchemas(vscode.Uri.file(path.join(root, 'map.btm')))).toEqual([
      'legacy.XSD',
      'nested/shape.json',
      'source.schema.json',
      'target.schema.json',
    ]);
  });

  it('copies local JSON $ref dependencies without overwriting conflicting schemas', async () => {
    await write('input/order.json', '{"$ref":"./shared.json#/$defs/Order"}');
    await write('input/shared.json', '{"$defs":{"Order":{"type":"object"}}}');
    await write('Schemas/order.json', '{"type":"string"}');
    await write('Schemas/shared.json', '{"type":"number"}');
    const result = await copySchemaWithDependencies(
      vscode.Uri.file(path.join(root, 'input/order.json')),
      vscode.Uri.file(path.join(root, 'map.btm'))
    );
    expect(result?.relativePath).toBe('Schemas/order/order.json');
    expect(await fs.readFile(path.join(root, 'Schemas/order/shared.json'), 'utf8')).toContain('"Order"');
    expect(await fs.readFile(path.join(root, 'Schemas/order.json'), 'utf8')).toBe('{"type":"string"}');
    expect(await fs.readFile(path.join(root, 'Schemas/shared.json'), 'utf8')).toBe('{"type":"number"}');
  });

  it('distinguishes schema references from property names and instance annotations', async () => {
    const schema = JSON.stringify({
      properties: {
        $ref: { type: 'string' },
        enum: { $ref: './shared.json#/$defs/Value' },
      },
      default: { $ref: 'https://example.test/instance-data' },
      examples: [{ $ref: 'also-instance-data' }],
    });
    expect(getJsonSchemaReferences(schema, 'order.json')).toEqual(['./shared.json#/$defs/Value']);
    await write('input/order.json', schema);
    await write('input/shared.json', '{"$defs":{"Value":{"type":"string"}}}');
    const result = await copySchemaWithDependencies(
      vscode.Uri.file(path.join(root, 'input/order.json')),
      vscode.Uri.file(path.join(root, 'map.btm'))
    );
    expect(result?.relativePath).toBe('Schemas/order.json');
    expect(await fs.readFile(path.join(root, 'Schemas/shared.json'), 'utf8')).toContain('"Value"');
  });

  it.each(['https://example.test/schema.json', '../outside.json', '..%2foutside.json', 'shared%3Fquery.json', 'missing.json'])(
    'rejects unsafe or missing JSON $ref %s before copying',
    async (reference) => {
      await write('input/order.json', JSON.stringify({ $ref: reference }));
      await write('outside.json', '{"type":"object"}');
      await expect(
        copySchemaWithDependencies(vscode.Uri.file(path.join(root, 'input/order.json')), vscode.Uri.file(path.join(root, 'map.btm')))
      ).rejects.toThrow();
      await expect(fs.stat(path.join(root, 'Schemas/order.json'))).rejects.toThrow();
    }
  );

  it('rejects references that escape the Schemas folder through a directory link', async () => {
    await write('outside/secret.json', '{"type":"string"}');
    await fs.symlink(path.join(root, 'outside'), path.join(root, 'Schemas/link'), 'junction');
    expect(() =>
      resolveLocalJsonSchemaReference('link/secret.json', path.join(root, 'Schemas/source.schema.json'), path.join(root, 'Schemas'))
    ).toThrow(/symbolic link/);
  });

  it('persists JSON schema format when a schema is selected in the editor', async () => {
    const editor = await host('', '');
    await editor.send({ type: 'loadSchema', side: 'source', path: 'source.schema.json', browse: false });
    const updated = serializer.deserialize(editor.document.getText());
    expect(updated.sourceSchema).toEqual(
      expect.objectContaining({ location: 'Schemas/source.schema.json', format: 'jsonSchema', rootName: 'Source' })
    );
    expect(editor.document.getText()).toContain('Format="JsonSchema"');
  });

  it('imports JSON BTM schemas and their local dependencies without overwriting existing files', async () => {
    const map = serializer.createNew('', '', 'imported');
    map.sourceSchema = { location: 'Schemas/order/source.schema.json', format: 'jsonSchema' };
    map.targetSchema = { location: 'Schemas/target.schema.json', format: 'jsonSchema' };
    await write('input/imported.btm', serializer.serialize(map));
    await write('input/Schemas/order/source.schema.json', '{"$ref":"../shared.json#/$defs/Source"}');
    await write('input/Schemas/shared.json', '{"$defs":{"Source":{"type":"object"}}}');
    await write('input/Schemas/target.schema.json', target);
    await write('Schemas/target.schema.json', '{"type":"string"}');
    const importedPath = path.join(root, 'input/imported.btm');
    const plan = planJsonMapImport(importedPath)!;
    expect(plan.schemaFiles.map((file) => file.relativePath).sort()).toEqual([
      'order/source.schema.json',
      'shared.json',
      'target.schema.json',
    ]);
    const prefixed = prefixJsonMapImport(plan, 'imported');
    expect(serializer.deserialize(prefixed.mapContent).sourceSchema).toEqual(
      expect.objectContaining({ location: 'Schemas/imported/order/source.schema.json', format: 'jsonSchema' })
    );

    vi.mocked(vscode.window.showOpenDialog).mockResolvedValue([vscode.Uri.file(importedPath)]);
    vi.mocked(vscode.workspace.getWorkspaceFolder).mockReturnValue({ name: 'project', index: 0, uri: vscode.Uri.file(root) });
    const changed = vi.fn();
    const context = { globalState: { get: vi.fn(), update: vi.fn() } } as unknown as vscode.ExtensionContext;
    await importExistingMap({ resourceUri: vscode.Uri.file(root) }, changed, context);
    const importedMap = serializer.deserialize(await fs.readFile(path.join(root, 'imported.btm'), 'utf8'));
    expect(importedMap.sourceSchema.location).toBe('Schemas/imported/order/source.schema.json');
    expect(importedMap.targetSchema.location).toBe('Schemas/imported/target.schema.json');
    expect(await fs.readFile(path.join(root, 'Schemas/imported/shared.json'), 'utf8')).toContain('"Source"');
    expect(await fs.readFile(path.join(root, 'Schemas/target.schema.json'), 'utf8')).toBe('{"type":"string"}');
    expect(vscode.window.showWarningMessage).not.toHaveBeenCalled();
    expect(changed).toHaveBeenCalled();
  });

  it('rejects unsafe or mixed-schema JSON map imports and leaves XSD imports unchanged', async () => {
    const map = serializer.createNew('', '', 'imported');
    map.sourceSchema = { location: '../outside.json', format: 'jsonSchema' };
    await write('outside.json', source);
    await write('input/imported.btm', serializer.serialize(map));
    const importedPath = path.join(root, 'input/imported.btm');
    expect(() => planJsonMapImport(importedPath)).toThrow(/inside/);
    map.sourceSchema = { location: 'Schemas/source.json', format: 'jsonSchema' };
    map.targetSchema = { location: 'Schemas/target.xsd' };
    await write('input/imported.btm', serializer.serialize(map));
    expect(() => planJsonMapImport(importedPath)).toThrow(/Mixed JSON\/XML/);
    map.sourceSchema = { location: 'Schemas/source.xsd' };
    await write('input/imported.btm', serializer.serialize(map));
    expect(planJsonMapImport(importedPath)).toBeUndefined();
  });

  it('passes loaded local schema documents and their original content to the offline worker', async () => {
    const main = JSON.stringify({
      type: 'object',
      $defs: { __logicapps_mapper_schema_0: { type: 'number' } },
      properties: { customer: { $ref: './shared.json#/$defs/Customer' } },
      required: ['customer'],
      examples: [{ $ref: 'unchanged instance data' }],
    });
    const shared = JSON.stringify({
      $id: 'urn:shared-schema',
      $defs: {
        Customer: { type: 'object', properties: { name: { $ref: '#/$defs/Name' } }, required: ['name'] },
        Name: { type: 'string', minLength: 2 },
      },
    });
    await write('Schemas/source.schema.json', main);
    await write('Schemas/shared.json', shared);
    const editor = await host();
    await write('Schemas/shared.json', '{"type":"integer"}');
    await editor.send({ type: 'testMapWithInput', data: { inputJson: '{"customer":{"name":"Jane"}}', map: editor.map } });
    const request = mocks.testLiquid.mock.calls[0][0];
    expect(request.sourceSchema).toBe(main);
    expect(request.sourceSchemaBaseUri).toBe(pathToFileURL(path.join(root, 'Schemas/source.schema.json')).href);
    expect(request.sourceSchemaDocuments).toEqual({ [pathToFileURL(path.join(root, 'Schemas/shared.json')).href]: shared });
  });

  it('preserves draft-07 pointers for imported and main-schema references', async () => {
    const main = JSON.stringify({
      $schema: 'http://json-schema.org/draft-07/schema#',
      definitions: { RootValue: { type: 'integer', minimum: 3 } },
      type: 'object',
      properties: { value: { $ref: './shared.json#/definitions/Imported' } },
    });
    await write('Schemas/source.schema.json', main);
    const shared = JSON.stringify({ definitions: { Imported: { $ref: './source.schema.json#/definitions/RootValue' } } });
    await write('Schemas/shared.json', shared);
    const editor = await host();
    await editor.send({ type: 'testMapWithInput', data: { inputJson: '{"value":5}', map: editor.map } });
    expect(mocks.testLiquid.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        sourceSchema: main,
        sourceSchemaBaseUri: pathToFileURL(path.join(root, 'Schemas/source.schema.json')).href,
        sourceSchemaDocuments: { [pathToFileURL(path.join(root, 'Schemas/shared.json')).href]: shared },
      })
    );
  });

  it('rejects unsafe base identifiers without rewriting schemas', () => {
    expect(() => assertSafeJsonSchemaBaseIdentifiers('{"$id":"urn:root","$ref":"./shared.json"}', 'schema.json')).toThrow(
      /base identifier/
    );
    expect(() => assertSafeJsonSchemaBaseIdentifiers('{"properties":{"nested":{"$id":"urn:nested"}}}', 'schema.json')).toThrow(
      /base identifier/
    );
    expect(() => assertSafeJsonSchemaBaseIdentifiers('{"properties":{"$id":{"type":"string"}}}', 'schema.json')).not.toThrow();
  });

  it('preloads every local URI alias without resolving through worker filesystem access', async () => {
    const main = '{"properties":{"a":{"$ref":"./shared/value.json"},"b":{"$ref":"./alias/value.json"}}}';
    await write('Schemas/source.schema.json', main);
    await write('Schemas/shared/value.json', '{"type":"string"}');
    await fs.symlink(path.join(root, 'Schemas/shared'), path.join(root, 'Schemas/alias'), 'junction');
    const imports = collectJsonSchemaImports(main, path.join(root, 'Schemas/source.schema.json'), path.join(root, 'Schemas'));
    const documents = toJsonSchemaDocumentUris(imports);
    expect(Object.keys(documents).sort()).toEqual(
      [
        pathToFileURL(path.join(root, 'Schemas/alias/value.json')).href,
        pathToFileURL(path.join(root, 'Schemas/shared/value.json')).href,
      ].sort()
    );
  });

  it('compiles, previews, tests, and deploys a JSON map without invoking XSLT', async () => {
    const editor = await host();
    await editor.send({ type: 'ready' });
    expect(editor.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'init',
        data: expect.objectContaining({
          sourceSchema: expect.objectContaining({ sourceFormat: 'jsonSchema' }),
          targetSchema: expect.objectContaining({ sourceFormat: 'jsonSchema' }),
        }),
      })
    );
    await editor.send({ type: 'compile', data: editor.map });
    expect(await fs.readFile(path.join(root, '__generated/map.liquid'), 'utf8')).toBe('{"result":"{{ content.name }}"}');
    expect(editor.postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'compileResult', data: expect.objectContaining({ outputKind: 'liquid' }) })
    );
    const inputJson = '{"name":"hello\\n\\"world\\""}';
    await editor.send({ type: 'testMapWithInput', data: { inputJson, map: editor.map } });
    expect(mocks.testLiquid).toHaveBeenCalledWith({
      template: '{"result":"{{ content.name }}"}',
      inputJson,
      sourceSchema: source,
      sourceSchemaBaseUri: pathToFileURL(path.join(root, 'Schemas/source.schema.json')).href,
      sourceSchemaDocuments: {},
      targetSchema: target,
      targetSchemaBaseUri: pathToFileURL(path.join(root, 'Schemas/target.schema.json')).href,
      targetSchemaDocuments: {},
    });

    expect(await fs.readFile(path.join(root, '__generated/map_output.json'), 'utf8')).toBe('{\n  "result": "hello"\n}\n');
    expect(editor.postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'testMapResult', data: expect.objectContaining({ outputFormat: 'json' }) })
    );
    const deploy = vi.spyOn(editor.provider as any, 'deployToLogicApps').mockResolvedValue(undefined);
    await editor.send({ type: 'deployToLogicApps', data: editor.map });
    expect(deploy).toHaveBeenCalledWith('{"result":"{{ content.name }}"}', editor.document, [], 'liquid');
    expect(mocks.compileXslt).not.toHaveBeenCalled();
    expect(mocks.testXslt).not.toHaveBeenCalled();
  });

  it('echoes request correlation for compile, preview, test, and test errors', async () => {
    const editor = await host();
    await editor.send({ type: 'compile', data: editor.map, requestId: 'compile-1' });
    expect(editor.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'compileResult', requestId: 'compile-1' }));
    await editor.send({ type: 'viewGeneratedArtifact', data: editor.map, requestId: 'view-1' });
    expect(editor.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'compileResult', requestId: 'view-1' }));
    await editor.send({ type: 'testMapWithInput', data: { inputJson: '{"name":"hello"}', map: editor.map }, requestId: 'test-1' });
    expect(editor.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'compileResult', requestId: 'test-1' }));
    expect(editor.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'testMapResult', requestId: 'test-1' }));
    await editor.send({ type: 'testMapWithInput', data: { inputJson: '{', map: editor.map }, requestId: 'invalid-1' });
    expect(editor.postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: 'testMapResult',
        requestId: 'invalid-1',
        data: expect.objectContaining({ error: expect.stringContaining('invalid') }),
      })
    );
  });

  it('uploads the generated Liquid artifact to the Logic App maps folder without assemblies', async () => {
    const editor = await host();
    vi.mocked(vscode.authentication.getSession).mockResolvedValue({ accessToken: 'test-token' } as vscode.AuthenticationSession);
    vi.mocked(vscode.window.showQuickPick).mockImplementation(async (items: any) => items[0]);
    vi.mocked(vscode.window.withProgress).mockImplementation(async (_options: any, task: any) => task({ report: vi.fn() }, {}));
    vi.spyOn(editor.provider as any, 'azureGet')
      .mockResolvedValueOnce({ value: [{ displayName: 'Test', subscriptionId: 'subscription' }] })
      .mockResolvedValueOnce({
        value: [
          {
            name: 'workflow',
            kind: 'functionapp,workflowapp',
            id: '/subscriptions/subscription/resourceGroups/group/providers/Microsoft.Web/sites/workflow',
          },
        ],
      });
    const put = vi.spyOn(editor.provider as any, 'azurePut').mockResolvedValue(undefined);
    const putBinary = vi.spyOn(editor.provider as any, 'azurePutBinary').mockResolvedValue(undefined);

    await editor.send({ type: 'deployToLogicApps', data: editor.map });

    expect(put).toHaveBeenCalledWith(
      'test-token',
      expect.stringContaining(
        '/resourceGroups/group/providers/Microsoft.Web/sites/workflow/extensions/api/vfs/site/wwwroot/Artifacts/Maps/map.liquid?'
      ),
      '{"result":"{{ content.name }}"}'
    );
    expect(putBinary).not.toHaveBeenCalled();
    expect(mockWindow.showInformationMessage).toHaveBeenCalledWith(expect.stringContaining('Transform JSON to JSON'));
  });

  it('reports invalid input and worker failures without invoking XML or saving a fake JSON output', async () => {
    const editor = await host();
    await editor.send({ type: 'testMapWithInput', data: { inputJson: '{', map: editor.map } });
    expect(mocks.compileLiquid).not.toHaveBeenCalled();
    expect(mocks.testLiquid).not.toHaveBeenCalled();
    expect(editor.postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ error: expect.stringContaining('invalid') }) })
    );
    mocks.testLiquid.mockResolvedValue({ success: false, error: 'Schema validation failed', diagnostics: ['input is required'] });
    await editor.send({ type: 'testMapWithInput', data: { inputJson: '{"name":"hello"}', map: editor.map } });
    expect(editor.postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ error: 'Schema validation failed', diagnostics: ['input is required'] }) })
    );
    await expect(fs.stat(path.join(root, '__generated/map_output.json'))).rejects.toThrow();
    expect(mocks.compileXslt).not.toHaveBeenCalled();
    expect(mocks.testXslt).not.toHaveBeenCalled();
  });

  it('rejects mixed and missing JSON schemas before calling either compiler', async () => {
    await write('Schemas/target.xsd', xsd);
    const mixed = await host('Schemas/source.schema.json', 'Schemas/target.xsd');
    await mixed.send({ type: 'compile', data: mixed.map });
    expect(mixed.postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ errors: [expect.objectContaining({ message: expect.stringContaining('Mixed JSON/XML') })] }),
      })
    );
    const missing = await host('Schemas/missing.json', 'Schemas/target.schema.json');
    await missing.send({ type: 'testMapWithInput', data: { inputJson: '{}', map: missing.map } });
    expect(missing.postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ error: expect.stringContaining('both source and target JSON Schemas') }) })
    );
    expect(mocks.compileLiquid).not.toHaveBeenCalled();
    expect(mocks.compileXslt).not.toHaveBeenCalled();
    expect(mocks.testXslt).not.toHaveBeenCalled();
  });

  it('reports XML-only link directives before Liquid compilation', async () => {
    const editor = await host();
    const page = editor.map.pages[0];
    page.links.push({
      id: 'legacy-link',
      sourceId: '/Source/name',
      targetId: '/Target/result',
      sourceType: LinkEndpointType.SchemaNode,
      targetType: LinkEndpointType.SchemaNode,
      sourceLinkOption: SourceLinkOption.MixedCopy,
      targetLinkOption: TargetLinkOption.TopDown,
    });
    await editor.send({ type: 'compile', data: editor.map });
    expect(editor.postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: 'compileResult',
        data: expect.objectContaining({
          errors: [expect.objectContaining({ pageId: page.id, elementId: 'legacy-link', message: expect.stringContaining('XML-only') })],
        }),
      })
    );
    expect(mocks.compileLiquid).not.toHaveBeenCalled();
    expect(mocks.compileXslt).not.toHaveBeenCalled();
  });

  it('updates and saves an already-open generated Liquid document through VS Code', async () => {
    const editor = await host();
    const outputPath = path.join(root, '__generated/map.liquid');
    await fs.mkdir(path.dirname(outputPath), { recursive: true });
    await fs.writeFile(outputPath, 'old', 'utf8');
    const open = {
      uri: vscode.Uri.file(outputPath),
      contents: 'unsaved text',
      getText() {
        return this.contents;
      },
      positionAt(offset: number) {
        return offset;
      },
      save: vi.fn(async function (this: { contents: string }) {
        await fs.writeFile(outputPath, this.contents, 'utf8');
        return true;
      }),
    };
    (vscode.workspace.textDocuments as vscode.TextDocument[]).push(open as unknown as vscode.TextDocument);
    await editor.send({ type: 'compile', data: editor.map });
    expect(vscode.workspace.applyEdit).toHaveBeenCalled();
    expect(open.save).toHaveBeenCalled();
    expect(await fs.readFile(outputPath, 'utf8')).toBe('{"result":"{{ content.name }}"}');
  });
});
