// @vitest-environment jsdom
import React, { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createInitialMapperViewState } from '../src/protocol/mapEditorProtocol';
import { FunctoidPalette } from '../webview/src/components/FunctoidPalette';
import { FunctoidConfigDialog } from '../webview/src/components/FunctoidConfigDialog';
import { LinkPropertiesDialog } from '../webview/src/components/LinkPropertiesDialog';
import { validJsonLoopCount } from '../webview/src/components/JsonLoopOptions';
import { MapperAppController } from '../webview/src/components/MapperAppController';
import { liquidErrorLocation, MapperBottomPanel } from '../webview/src/components/MapperBottomPanel';
import { SchemaNodePropertiesContent } from '../webview/src/components/SchemaNodePropertiesDialog';
import { getSchemaNodePropertyRows } from '../webview/src/components/schemaNodePropertyRows';
import { mapperSnippets } from '../webview/src/components/mapperSnippets';
import { createRoot } from 'react-dom/client';

describe('JSON designer details', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    );
  });
  afterEach(async () => {
    await act(async () => document.body.replaceChildren());
    vi.unstubAllGlobals();
  });

  it('renders actual JSON metadata and constraints without XML properties', async () => {
    const node = {
      name: 'order/id',
      path: '/Root/order\\/id',
      json: {
        pointer: '/properties/order~1id',
        propertyName: 'order/id',
        accessPath: ['order/id'],
        jsonType: 'string' as const,
        required: false,
        nullable: true,
        isArrayItem: false,
        enumValues: ['', 'a,b', null],
        defaultValue: '',
        minItems: 0,
        maxItems: 2,
      },
      restrictions: { minLength: 0, maxLength: 8, maxInclusive: 0, enumeration: ['', 'a,b'] },
    };
    const rows = getSchemaNodePropertyRows(node, 'urn:xml');
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => root.render(SchemaNodePropertiesContentElement(rows)));
    const displayed = Object.fromEntries(
      [...container.querySelectorAll('dl > div')].map((row) => [row.querySelector('dt')?.textContent, row.querySelector('dd')?.textContent])
    );
    expect(displayed).toMatchObject({
      Property: 'order/id',
      'JSON Pointer': '/properties/order~1id',
      Required: 'false',
      Nullable: 'true',
      Enum: '["","a,b",null]',
      Default: '""',
      minLength: '0',
      maximum: '0',
      minItems: '0',
      maxItems: '2',
    });
    expect(displayed).not.toHaveProperty('Namespace');
    expect(displayed).not.toHaveProperty('Occurrence');
    expect(displayed).not.toHaveProperty('enumeration');
    expect(getSchemaNodePropertyRows({ ...node, json: { ...node.json, pointer: '' } })[1].value).toBe('(root)');
    const xmlRows = getSchemaNodePropertyRows({ name: 'field', path: '/Root/field', restrictions: { minLength: 2 } }, 'urn:xml');
    expect(xmlRows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: 'Namespace', value: 'urn:xml' }),
        expect.objectContaining({ label: 'minLength', value: '2' }),
      ])
    );
    await act(async () => root.unmount());
  });

  it('dims and disables incompatible functoids, refreshing the palette when schemas change', async () => {
    const palette = new FunctoidPalette();
    const select = vi.fn();
    const insertSnippet = vi.fn();
    const supported = { id: 102, name: 'Supported', category: 'String', liquidSupport: { level: 'native' } };
    const unsupported = {
      id: 600,
      name: 'Unsupported',
      category: 'String',
      liquidSupport: { level: 'unsupported', unsupportedReason: 'Scripting is unavailable.' },
    };
    const deferred = { id: 126, name: 'Deferred', category: 'String', liquidSupport: { level: 'deferred' } };
    const liquidOnly = { id: 9101, name: 'JsonOnly', category: 'String', liquidOnly: true, liquidSupport: { level: 'emulated' } };
    const functoids = [supported, unsupported, deferred, liquidOnly];
    await act(async () => {
      palette.configure(functoids, select, 'liquid', mapperSnippets, insertSnippet);
      document.body.append(palette);
    });
    expect(palette.textContent).toContain('Supported');
    expect(palette.textContent).toContain('Is first iteration');
    await act(async () =>
      [...palette.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent?.includes('Is first iteration'))?.click()
    );
    expect(insertSnippet).toHaveBeenCalledWith('firstIteration');
    expect(palette.textContent).toContain('Unsupported');
    expect(palette.textContent).toContain('Deferred');
    expect(palette.textContent).toContain('JsonOnly');
    const unsupportedButton = [...palette.querySelectorAll<HTMLButtonElement>('.palette-item')].find((item) =>
      item.textContent?.includes('Unsupported')
    );
    expect(unsupportedButton?.disabled).toBe(true);
    expect(unsupportedButton?.parentElement?.getAttribute('title')).toBe('Scripting is unavailable.');
    expect(
      [...palette.querySelectorAll<HTMLButtonElement>('.palette-item')].find((item) => item.textContent?.includes('Deferred'))?.disabled
    ).toBe(true);
    const search = palette.querySelector<HTMLInputElement>('input');
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(search, 'Unsupported');
      search?.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(palette.querySelectorAll('.palette-item')).toHaveLength(1);
    expect(palette.querySelector('.palette-item')?.textContent).toContain('Unsupported');
    expect((palette.querySelector('.palette-item') as HTMLButtonElement | null)?.disabled).toBe(true);
    expect(palette.querySelector('input[type="checkbox"]')).toBeNull();
    await act(async () => palette.configure(functoids, select, 'xslt'));
    expect(palette.textContent).toContain('Supported');
    expect(palette.textContent).toContain('Unsupported');
    expect(palette.textContent).toContain('Deferred');
    expect(palette.textContent).toContain('JsonOnly');
    expect(palette.textContent).not.toContain('Is first iteration');
    expect(
      [...palette.querySelectorAll<HTMLButtonElement>('.palette-item')].find((item) => item.textContent?.includes('JsonOnly'))?.disabled
    ).toBe(true);
    await act(async () => palette.configure(functoids, select, 'mixed', mapperSnippets, insertSnippet));
    expect(palette.querySelectorAll('.palette-item')).toHaveLength(functoids.length);
    expect([...palette.querySelectorAll<HTMLButtonElement>('.palette-item')].every((item) => item.disabled)).toBe(true);
    await act(async () => palette.configure(functoids, select, 'liquid'));
    const button = [...palette.querySelectorAll<HTMLButtonElement>('.palette-item')].find((item) => item.textContent === 'JsonOnly');
    expect(button?.disabled).toBe(false);
    expect(button?.draggable).toBe(true);
    await act(async () => button?.click());
    expect(select).toHaveBeenCalledWith(liquidOnly);
    expect(palette.textContent).toContain('Unsupported');
    expect(palette.textContent).toContain('Deferred');
    expect(
      [...palette.querySelectorAll<HTMLButtonElement>('.palette-item')].find((item) => item.textContent?.includes('Unsupported'))?.disabled
    ).toBe(true);
    expect(palette.querySelector('input[type="checkbox"]')).toBeNull();
  });

  it('uses both schemas to refresh functoids and blocks mixed-mode additions without changing saved mappings', () => {
    const palette = { configure: vi.fn() };
    const postMessage = vi.fn();
    const controller = new MapperAppController({ canvas: document.createElement('div'), palette } as never, { postMessage });
    const state = createInitialMapperViewState();
    const json = { sourceFormat: 'jsonSchema' } as never;
    const xml = { sourceFormat: 'xsd' } as never;
    const supported = { id: 102, name: 'Supported', category: 'String', liquidSupport: { level: 'native' } };
    const unsupported = { id: 600, name: 'Unsupported', category: 'String', liquidSupport: { level: 'unsupported' } };
    const liquidOnly = { id: 9101, name: 'JsonOnly', category: 'String', liquidOnly: true, liquidSupport: { level: 'emulated' } };
    state.functoids = [supported, unsupported, liquidOnly] as never;
    state.map = {
      pages: [{ id: 'one', functoids: [{ id: 'existing', functoidId: 600, parameters: ['saved'] }], links: [{ id: 'link' }] }],
    } as never;
    const savedMap = JSON.stringify(state.map);
    const internal = controller as any;
    internal.state = state;
    for (const [source, target, mode, visible] of [
      [json, json, 'liquid', state.functoids],
      [xml, xml, 'xslt', [supported, unsupported]],
      [json, xml, 'mixed', []],
      [xml, json, 'mixed', []],
      [json, json, 'liquid', state.functoids],
    ] as const) {
      state.sourceSchema = source;
      state.targetSchema = target;
      internal.syncPalette();
      expect(palette.configure).toHaveBeenLastCalledWith(visible, expect.any(Function), mode, expect.any(Array), expect.any(Function));
      if (mode === 'mixed') {
        for (const functoid of state.functoids) {
          internal.addFunctoidToCanvas(functoid);
          internal.addFunctoidAtPosition(functoid, 10, 20);
        }
      }
      expect(JSON.stringify(state.map)).toBe(savedMap);
    }
    expect(postMessage).not.toHaveBeenCalled();
  });

  it('navigates diagnostics to target nodes and elements on other pages', () => {
    const tree = { setSelectedPath: vi.fn(), revealNode: vi.fn() };
    const sourceTree = { setSelectedPath: vi.fn(), revealNode: vi.fn() };
    const controller = new MapperAppController({ canvas: document.createElement('div') } as never, { postMessage: vi.fn() });
    const state = createInitialMapperViewState();
    const node = { name: 'child', path: '/Root/child', type: 'element', children: [], attributes: [], isOptional: false };
    state.targetSchema = {
      rootElement: { name: 'Root', path: '/Root', type: 'element', children: [node], attributes: [], isOptional: false },
      namespaces: {},
      filePath: 'target.json',
    } as never;
    state.map = {
      options: {},
      pages: [
        { id: 'one', functoids: [], links: [] },
        { id: 'two', functoids: [{ id: 'f2' }], links: [{ id: 'l2' }] },
      ],
    } as never;
    const internal = controller as any;
    Object.assign(internal, {
      state,
      targetTree: tree,
      sourceTree,
      renderView: vi.fn(),
      updateLinkTrace: vi.fn(),
      redrawLinks: vi.fn(),
      syncBottom: vi.fn(),
    });

    internal.selectProblem({ severity: 'error', message: 'target', targetPath: '/Root/child' });
    expect(state.selectedSchemaNode).toEqual({ side: 'target', path: '/Root/child' });
    expect(tree.revealNode).toHaveBeenCalledWith('/Root/child');
    internal.selectProblem({ severity: 'error', message: 'functoid', pageId: 'two', elementId: 'f2' });
    expect(state.activePage).toBe(1);
    expect(state.selectedFunctoid).toBe('f2');
    internal.selectProblem({ severity: 'warning', message: 'link', elementId: 'l2' });
    expect(state.selectedLink).toBe('l2');
  });

  it('navigates only a verified template error location to the matching Liquid line', async () => {
    const template = 'first\nsecond\nthird';
    const error = 'Liquid render error at template line 2, column 3: invalid filter';
    expect(liquidErrorLocation(error, template)).toEqual({ line: 2, column: 3 });
    expect(liquidErrorLocation('Rendered output JSON is invalid at line 2, column 3:', template)).toBeUndefined();
    expect(liquidErrorLocation('Liquid render error at template line 4, column 1:', template)).toBeUndefined();
    expect(liquidErrorLocation('Liquid template parse error at template line 2, column 99:', template)).toBeUndefined();
    const panel = new MapperBottomPanel();
    await act(async () => {
      panel.configure(true, 'output', false, { onGenerateInstance: vi.fn(), onRunTest: vi.fn() }, 'liquid');
      panel.setLiquid(template);
      panel.setLiquidError(error);
      document.body.append(panel);
    });

    const viewLine = [...panel.querySelectorAll<HTMLButtonElement>('button')].find((button) =>
      button.textContent?.includes('View Liquid template line 2')
    );
    expect(viewLine).toBeDefined();
    await act(async () => viewLine?.click());
    expect(panel.querySelector('#mapper-liquid-tab')?.getAttribute('aria-selected')).toBe('true');
    const preview = panel.querySelector('[aria-label="Read-only Liquid template preview"]');
    expect(preview?.textContent).toBe(template);
    expect(preview?.querySelector('[data-line="2"]')?.textContent).toBe('second');
    expect(document.activeElement?.getAttribute('data-line')).toBe('2');
    await act(async () => panel.setLiquid('different'));
    expect(panel.textContent).not.toContain('View Liquid template line');
  });

  it('only accepts previews and template locations from the current unchanged compilation request', () => {
    const dialog = { setLiquidPreview: vi.fn() };
    const bottom = {
      setLiquid: vi.fn(),
      setLiquidError: vi.fn(),
      setProblems: vi.fn(),
      setDiagnostics: vi.fn(),
      setCollapsed: vi.fn(),
      setActiveTab: vi.fn(),
      setOutput: vi.fn(),
    };
    const controller = new MapperAppController({ canvas: document.createElement('div'), functoidDialog: dialog } as never, {
      postMessage: vi.fn(),
    });
    const state = createInitialMapperViewState();
    state.map = { options: {}, pages: [{ id: 'one', functoids: [{ id: 'f1' }], links: [] }] } as never;
    const internal = controller as any;
    Object.assign(internal, {
      state,
      bottomPanel: bottom,
      functoidPropertiesId: 'f1',
      syncStatus: vi.fn(),
      redrawLinks: vi.fn(),
      updateLinkTrace: vi.fn(),
      showNotification: vi.fn(),
      renderView: vi.fn(),
    });
    const oldRequest = internal.beginCompilationRequest();
    const request = internal.beginCompilationRequest();
    expect(request).not.toBe(oldRequest);
    const result = {
      success: true,
      errors: [],
      warnings: [],
      outputKind: 'liquid' as const,
      liquid: 'first\n{% assign value = 1 %}\nthird',
      functoidPreviews: [
        { pageId: 'other', elementId: 'f1', fragment: 'first' },
        { pageId: 'one', elementId: 'f1', fragment: '{% assign value = 1 %}' },
      ],
    };
    controller.handleMessage({ type: 'compileResult', data: result, requestId: oldRequest });
    expect(internal.getCurrentFunctoidPreview()).toBeUndefined();
    controller.handleMessage({ type: 'compileResult', data: result, requestId: request });
    expect(internal.getCurrentFunctoidPreview()).toBe('{% assign value = 1 %}');
    const error = 'Liquid render error at template line 2, column 1: failure';
    controller.handleMessage({ type: 'testMapResult', data: { output: '', error }, requestId: oldRequest });
    expect(bottom.setLiquidError).not.toHaveBeenCalled();
    controller.handleMessage({ type: 'testMapResult', data: { output: '', error }, requestId: request });
    expect(bottom.setLiquidError).toHaveBeenLastCalledWith(error);
    controller.handleMessage({ type: 'documentChanged', data: state.map! });
    expect(internal.getCurrentFunctoidPreview()).toBeUndefined();
    controller.handleMessage({ type: 'compileResult', data: result, requestId: request });
    expect(internal.getCurrentFunctoidPreview()).toBeUndefined();
    controller.handleMessage({ type: 'compileResult', data: result });
    expect(internal.getCurrentFunctoidPreview()).toBeUndefined();
    controller.handleMessage({ type: 'testMapResult', data: { output: '', error } });
    expect(bottom.setLiquidError).toHaveBeenLastCalledWith(undefined);
  });

  it('hides the contextual fragment for unsaved input or loop changes', async () => {
    const dialog = new FunctoidConfigDialog();
    await act(async () => {
      dialog.configure(
        {
          title: 'Looping',
          meta: '',
          description: '',
          minInputs: 0,
          maxInputs: 2,
          hasOutput: true,
          outputs: [],
          inputs: [{ isConstant: true, value: 'old', defaultValue: '', sourceLabel: '' }],
          label: '',
          comments: '',
          loopOptions: {},
          liquidPreview: { fragment: '{% assign value = 1 %}' },
        },
        { onSave: vi.fn(), onCancel: vi.fn() }
      );
      document.body.append(dialog);
    });
    const preview = () => document.querySelector('[aria-label="Liquid computation preview"]');
    expect(preview()?.textContent).toBe('{% assign value = 1 %}');
    await act(async () => setInputValue(inputForLabel('Value for input 1'), 'new'));
    expect(preview()).toBeNull();
    await act(async () => dialog.setLiquidPreview('{% assign value = 2 %}'));
    expect(preview()).toBeNull();
    expect(inputForLabel('Value for input 1').value).toBe('new');
    await act(async () => setInputValue(inputForLabel('Value for input 1'), 'old'));
    expect(preview()?.textContent).toBe('{% assign value = 2 %}');
    await act(async () => setInputValue(inputForLabel('Take'), '0'));
    expect(preview()).toBeNull();
  });

  it('only enables link JSON controls for supported direct schema links', () => {
    const configure = vi.fn();
    const controller = new MapperAppController({ canvas: document.createElement('div'), linkDialog: { configure } } as never, {
      postMessage: vi.fn(),
    });
    const state = createInitialMapperViewState();
    const schema = (type: 'string' | 'array', nullable = false) => ({
      sourceFormat: 'jsonSchema',
      namespaces: {},
      filePath: 'schema.json',
      rootElement: {
        name: 'Root',
        path: '/Root',
        type: 'element',
        children: [
          {
            name: 'value',
            path: '/Root/value',
            type: 'element',
            isOptional: false,
            children: [],
            attributes: [],
            json: { jsonType: type, nullable },
          },
        ],
        attributes: [],
        isOptional: false,
      },
    });
    state.sourceSchema = schema('string') as never;
    state.targetSchema = schema('string', true) as never;
    state.map = {
      options: {},
      pages: [
        {
          id: 'one',
          functoids: [],
          links: [{ id: 'l1', sourceType: 'schemaNode', sourceId: '/Root/value', targetType: 'schemaNode', targetId: '/Root/value' }],
        },
      ],
    } as never;
    const internal = controller as any;
    Object.assign(internal, {
      state,
      linkProperties: { pageId: 'one', linkIds: ['l1'] },
      closeLinkProperties: vi.fn(),
      updateMap: vi.fn(),
    });
    internal.configureLinkPropertiesModal();
    expect(configure.mock.calls.at(-1)?.[0]).toMatchObject({
      showJsonScalarOptions: true,
      showNullWhenMissing: true,
      showJsonLoopOptions: false,
    });
    configure.mock.calls.at(-1)?.[1].onSave({ jsonOptions: { omitWhenEmpty: true, nullWhenMissing: true } });
    expect(state.map?.pages[0].links[0].jsonOptions).toEqual({ omitWhenEmpty: true, nullWhenMissing: true });
    state.sourceSchema = schema('array') as never;
    state.targetSchema = schema('array') as never;
    internal.configureLinkPropertiesModal();
    expect(configure.mock.calls.at(-1)?.[0]).toMatchObject({
      showJsonScalarOptions: false,
      showNullWhenMissing: false,
      showJsonLoopOptions: true,
    });
    state.map!.pages[0].links[0].sourceType = 'functoid';
    internal.configureLinkPropertiesModal();
    expect(configure.mock.calls.at(-1)?.[0]).toMatchObject({ showJsonScalarOptions: false, showJsonLoopOptions: false });
  });

  it('saves JSON missing and empty options for a nullable target', async () => {
    const dialog = new LinkPropertiesDialog();
    const save = vi.fn();
    await act(async () => {
      dialog.configure(
        { source: 'source', target: 'target', mode: 'liquid', showJsonScalarOptions: true, showNullWhenMissing: true },
        { onSave: save, onCancel: vi.fn() }
      );
      document.body.append(dialog);
    });
    const boxes = [...document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    expect(boxes).toHaveLength(2);
    await act(async () => boxes[0].click());
    await act(async () => boxes[1].click());
    await act(async () =>
      [...document.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'OK')?.click()
    );
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ jsonOptions: { omitWhenEmpty: true, nullWhenMissing: true } }));
  });

  it('validates loop counts and saves explicitly configured zero without changing hidden JSON fields', async () => {
    expect(['', '0', '2147483646'].every(validJsonLoopCount)).toBe(true);
    expect(['-1', '1.5', '2147483647', ' 1'].some(validJsonLoopCount)).toBe(false);
    const dialog = new LinkPropertiesDialog();
    const save = vi.fn();
    await act(async () => {
      dialog.configure(
        { source: 'source', target: 'target', mode: 'liquid', showJsonLoopOptions: true, jsonOptions: { omitWhenEmpty: true } },
        { onSave: save, onCancel: vi.fn() }
      );
      document.body.append(dialog);
    });
    const skip = inputForLabel('Skip');
    const take = inputForLabel('Take');
    await act(async () => setInputValue(skip, '-1'));
    expect([...document.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'OK')?.disabled).toBe(true);
    await act(async () => setInputValue(skip, '0'));
    await act(async () => setInputValue(take, '2'));
    await act(async () =>
      [...document.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'OK')?.click()
    );
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ jsonOptions: { omitWhenEmpty: true, reverse: undefined, skip: 0, take: 2 } })
    );
  });

  it('configures loop functoid options independently of its inputs', async () => {
    const dialog = new FunctoidConfigDialog();
    const save = vi.fn();
    await act(async () => {
      dialog.configure(
        {
          title: 'Looping',
          meta: '',
          description: '',
          minInputs: 0,
          maxInputs: 1,
          hasOutput: true,
          outputs: [],
          inputs: [],
          label: '',
          comments: '',
          loopOptions: {},
        },
        { onSave: save, onCancel: vi.fn() }
      );
      document.body.append(dialog);
    });
    await act(async () => setInputValue(inputForLabel('Take'), '0'));
    await act(async () => document.querySelector<HTMLButtonElement>('#properties-save')?.click());
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ loopOptions: { reverse: undefined, skip: undefined, take: 0 } }));
  });
});

function SchemaNodePropertiesContentElement(rows: ReturnType<typeof getSchemaNodePropertyRows>) {
  return React.createElement(SchemaNodePropertiesContent, { model: { title: 'Properties', nodeName: 'order/id', rows } });
}

function inputForLabel(label: string): HTMLInputElement {
  const input = document.querySelector(`input[aria-label="${label}"]`);
  if (!(input instanceof HTMLInputElement)) {
    throw new Error(`Input not found: ${label}; dialog text: ${document.body.textContent}`);
  }
  return input;
}

function setInputValue(input: HTMLInputElement, value: string): void {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}
