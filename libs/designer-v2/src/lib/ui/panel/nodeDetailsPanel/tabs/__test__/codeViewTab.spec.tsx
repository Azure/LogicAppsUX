import React from 'react';
import { describe, test, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { QueryClientProvider, QueryClient } from '@tanstack/react-query';
import { Provider } from 'react-redux';
import { CodeViewTab } from '../codeViewTab';
import * as serializer from '../../../../../core/actions/bjsworkflow/serializer';
import * as updateNodeModule from '../../../../../core/actions/bjsworkflow/updateNodeFromCodeView';
import * as designerOptionsSelectors from '../../../../../core/state/designerOptions/designerOptionsSelectors';
import * as workflowSelectors from '../../../../../core/state/workflow/workflowSelectors';
import * as compareSelectors from '../../../../../core/state/compare/compareSelectors';

// Lightweight stand-ins for the designer-ui peek components so we can drive the container's
// callbacks directly and assert on the props it passes down.
vi.mock('@microsoft/designer-ui', async (importOriginal) => {
  const original = (await importOriginal()) as Record<string, unknown>;
  return {
    ...original,
    Peek: ({ input, originalValue, showDiff }: { input: string; originalValue?: string; showDiff?: boolean }) => (
      <div data-testid="peek" data-show-diff={String(Boolean(showDiff))} data-original-value={originalValue ?? ''}>
        {input}
      </div>
    ),
    EditableCodeView: ({ value, onChange, onSave, onDiscard, isDirty, isSaving, errorMessage, labels }: any) => (
      <div data-testid="editable-code-view">
        <textarea data-testid="editor" value={value} onChange={(e) => onChange(e.target.value)} />
        <span data-testid="dirty">{String(!!isDirty)}</span>
        <span data-testid="saving">{String(!!isSaving)}</span>
        <span data-testid="error">{errorMessage ?? ''}</span>
        <button type="button" data-testid="save" onClick={onSave}>
          {labels.save}
        </button>
        <button type="button" data-testid="discard" onClick={onDiscard}>
          {labels.discard}
        </button>
      </div>
    ),
  };
});

vi.mock('../../../../../core/actions/bjsworkflow/serializer', () => ({
  serializeOperation: vi.fn(),
}));

vi.mock('../../../../../core/actions/bjsworkflow/updateNodeFromCodeView', () => ({
  updateNodeFromCodeView: vi.fn(() => ({ type: 'mock/updateNodeFromCodeView' })),
}));

const mockSerialize = vi.mocked(serializer.serializeOperation);
const mockUpdateNode = vi.mocked(updateNodeModule.updateNodeFromCodeView);

const originalDefinition = { type: 'Compose', inputs: { value: 'original' } };

const renderTab = (dispatchImpl?: (...args: any[]) => any) => {
  const dispatch = vi.fn(dispatchImpl ?? (() => ({ unwrap: () => Promise.resolve() })));
  const store = {
    getState: () => ({}),
    dispatch,
    subscribe: () => () => undefined,
    replaceReducer: () => undefined,
  } as any;
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const utils = render(
    <Provider store={store}>
      <QueryClientProvider client={queryClient}>
        <CodeViewTab nodeId="Compose" {...({} as any)} />
      </QueryClientProvider>
    </Provider>
  );
  return { dispatch, ...utils };
};

describe('CodeViewTab', () => {
  beforeEach(() => {
    cleanup();
    vi.clearAllMocks();
    mockSerialize.mockResolvedValue(originalDefinition as any);
    vi.spyOn(designerOptionsSelectors, 'useReadOnly').mockReturnValue(false);
    vi.spyOn(designerOptionsSelectors, 'useEditableCodeViewEnabled').mockReturnValue(true);
    vi.spyOn(workflowSelectors, 'useActionMetadata').mockReturnValue({ inputs: {} } as any);
    vi.spyOn(compareSelectors, 'useIsCompareView').mockReturnValue(false);
    vi.spyOn(compareSelectors, 'useCompareLabels').mockReturnValue({ beforeLabel: 'Production', afterLabel: 'Draft' });
    vi.spyOn(compareSelectors, 'useNodeCompareData').mockReturnValue(undefined);
    mockUpdateNode.mockReturnValue({ type: 'mock/updateNodeFromCodeView' } as any);
  });

  test('renders the editable editor seeded with the serialized operation', async () => {
    renderTab();
    const editor = (await screen.findByTestId('editor')) as HTMLTextAreaElement;
    expect(editor.value).toBe(JSON.stringify(originalDefinition, null, 2));
    expect(screen.getByTestId('dirty')).toHaveTextContent('false');
  });

  test('renders a read-only peek when the designer is read-only', async () => {
    vi.spyOn(designerOptionsSelectors, 'useReadOnly').mockReturnValue(true);
    renderTab();
    const peek = await screen.findByTestId('peek');
    expect(peek.textContent).toBe(JSON.stringify(originalDefinition, null, 2));
    expect(screen.queryByTestId('editable-code-view')).not.toBeInTheDocument();
  });

  test('renders a read-only peek when the editable code view host option is disabled', async () => {
    vi.spyOn(designerOptionsSelectors, 'useEditableCodeViewEnabled').mockReturnValue(false);
    renderTab();
    const peek = await screen.findByTestId('peek');
    expect(peek.textContent).toBe(JSON.stringify(originalDefinition, null, 2));
    expect(screen.queryByTestId('editable-code-view')).not.toBeInTheDocument();
  });

  test('marks the editor dirty and surfaces a validation error for invalid JSON', async () => {
    renderTab();
    const editor = await screen.findByTestId('editor');
    fireEvent.change(editor, { target: { value: '{ not valid json' } });
    expect(screen.getByTestId('dirty')).toHaveTextContent('true');
    expect(screen.getByTestId('error')).toHaveTextContent('Invalid JSON');
  });

  test('discard reverts edits back to the serialized content', async () => {
    renderTab();
    const editor = (await screen.findByTestId('editor')) as HTMLTextAreaElement;
    fireEvent.change(editor, { target: { value: '{"type":"Compose","inputs":{"value":"changed"}}' } });
    expect(screen.getByTestId('dirty')).toHaveTextContent('true');
    fireEvent.click(screen.getByTestId('discard'));
    expect((screen.getByTestId('editor') as HTMLTextAreaElement).value).toBe(JSON.stringify(originalDefinition, null, 2));
    expect(screen.getByTestId('dirty')).toHaveTextContent('false');
  });

  test('saving a valid edit dispatches updateNodeFromCodeView with the parsed operation', async () => {
    const { dispatch } = renderTab();
    const editor = await screen.findByTestId('editor');
    const edited = { type: 'Compose', inputs: { value: 'changed' } };
    fireEvent.change(editor, { target: { value: JSON.stringify(edited) } });

    fireEvent.click(screen.getByTestId('save'));

    await waitFor(() => expect(mockUpdateNode).toHaveBeenCalledTimes(1));
    expect(mockUpdateNode).toHaveBeenCalledWith({ nodeId: 'Compose', serializedOperation: edited });
    expect(dispatch).toHaveBeenCalledWith({ type: 'mock/updateNodeFromCodeView' });
  });

  test('does not dispatch when attempting to save invalid JSON', async () => {
    renderTab();
    const editor = await screen.findByTestId('editor');
    fireEvent.change(editor, { target: { value: '{ broken' } });
    fireEvent.click(screen.getByTestId('save'));
    expect(mockUpdateNode).not.toHaveBeenCalled();
  });

  test('renders unified Peek diff in compare mode for modified nodes', () => {
    const before = { type: 'Compose', inputs: { amount: 100 } };
    const after = { type: 'Compose', inputs: { amount: 250 } };
    vi.spyOn(compareSelectors, 'useIsCompareView').mockReturnValue(true);
    vi.spyOn(compareSelectors, 'useNodeCompareData').mockReturnValue({
      nodeId: 'Compose',
      status: 'modified',
      before,
      after,
    });

    renderTab();
    expect(screen.getByTestId('msla-code-view-compare-diff')).toBeInTheDocument();
    expect(screen.getByText('Modified in Draft')).toBeInTheDocument();
    expect(screen.getByText('- Production')).toBeInTheDocument();
    expect(screen.getByText('+ Draft')).toBeInTheDocument();
    const peek = screen.getByTestId('peek');
    expect(peek).toHaveAttribute('data-show-diff', 'true');
    expect(peek).toHaveAttribute('data-original-value', JSON.stringify(before, null, 2));
    expect(peek.textContent).toBe(JSON.stringify(after, null, 2));
    expect(screen.queryByTestId('editable-code-view')).not.toBeInTheDocument();
  });

  test('renders added and removed node banners with Peek diff in compare mode', () => {
    const added = { type: 'Compose', inputs: { fresh: true } };
    vi.spyOn(compareSelectors, 'useIsCompareView').mockReturnValue(true);
    vi.spyOn(compareSelectors, 'useNodeCompareData').mockReturnValue({
      nodeId: 'Compose',
      status: 'added',
      after: added,
    });

    const { rerender } = renderTab();
    expect(screen.getByTestId('msla-code-view-compare-diff')).toBeInTheDocument();
    expect(screen.getByText('Added in Draft')).toBeInTheDocument();
    let peek = screen.getByTestId('peek');
    expect(peek).toHaveAttribute('data-show-diff', 'true');
    expect(peek).toHaveAttribute('data-original-value', '');
    expect(peek.textContent).toBe(JSON.stringify(added, null, 2));

    const removed = { type: 'Compose', inputs: { legacy: true } };
    vi.spyOn(compareSelectors, 'useNodeCompareData').mockReturnValue({
      nodeId: 'Compose',
      status: 'removed',
      before: removed,
    });

    const store = {
      getState: () => ({}),
      dispatch: vi.fn(),
      subscribe: () => () => undefined,
      replaceReducer: () => undefined,
    } as any;
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    rerender(
      <Provider store={store}>
        <QueryClientProvider client={queryClient}>
          <CodeViewTab nodeId="Compose" {...({} as any)} />
        </QueryClientProvider>
      </Provider>
    );

    expect(screen.getByText('Removed from Draft')).toBeInTheDocument();
    peek = screen.getByTestId('peek');
    expect(peek).toHaveAttribute('data-show-diff', 'true');
    expect(peek).toHaveAttribute('data-original-value', JSON.stringify(removed, null, 2));
    expect(peek.textContent).toBe('');
  });

  test('uses configured beforeLabel and afterLabel in compare mode banners', () => {
    vi.spyOn(compareSelectors, 'useIsCompareView').mockReturnValue(true);
    vi.spyOn(compareSelectors, 'useCompareLabels').mockReturnValue({ beforeLabel: 'v1.0', afterLabel: 'v2.0' });
    vi.spyOn(compareSelectors, 'useNodeCompareData').mockReturnValue({
      nodeId: 'Compose',
      status: 'modified',
      before: { type: 'Compose', inputs: { amount: 1 } },
      after: { type: 'Compose', inputs: { amount: 2 } },
    });

    renderTab();
    expect(screen.getByText('Modified in v2.0')).toBeInTheDocument();
    expect(screen.getByText('- v1.0')).toBeInTheDocument();
    expect(screen.getByText('+ v2.0')).toBeInTheDocument();
  });

  test('uses full baseline and serialized scope definitions in compare mode', async () => {
    const beforeScope = {
      type: 'Scope',
      actions: { Child_A: { type: 'Compose', inputs: 'before' } },
      runAfter: {},
    };
    const afterScope = {
      type: 'Scope',
      actions: { Child_A: { type: 'Compose', inputs: 'after' }, Child_B: { type: 'Compose', inputs: 'new' } },
      runAfter: {},
    };
    vi.spyOn(compareSelectors, 'useIsCompareView').mockReturnValue(true);
    vi.spyOn(compareSelectors, 'useNodeCompareData').mockReturnValue({
      nodeId: 'Compose',
      status: 'modified',
      // Stripped top-level representation without nested actions
      before: { type: 'Scope', runAfter: {} },
      after: { type: 'Scope', runAfter: {} },
    });
    mockSerialize.mockResolvedValue(afterScope as any);

    const state = {
      compare: {
        baselineWorkflow: {
          definition: {
            $schema: '',
            contentVersion: '1.0.0.0',
            triggers: {},
            actions: { Compose: beforeScope },
          },
        },
      },
    };
    const store = {
      getState: () => state,
      dispatch: vi.fn(),
      subscribe: () => () => undefined,
      replaceReducer: () => undefined,
    } as any;
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <Provider store={store}>
        <QueryClientProvider client={queryClient}>
          <CodeViewTab nodeId="Compose" {...({} as any)} />
        </QueryClientProvider>
      </Provider>
    );

    await waitFor(() => {
      const peek = screen.getByTestId('peek');
      expect(peek).toHaveAttribute('data-original-value', JSON.stringify(beforeScope, null, 2));
      expect(peek.textContent).toBe(JSON.stringify(afterScope, null, 2));
    });
  });

  test('excludes removed ghost children from After JSON for a modified scope by reading clean Draft originalDefinition', () => {
    const beforeScope = {
      type: 'Scope',
      actions: {
        Kept: { type: 'Compose', inputs: 'same' },
        Deleted_Child: { type: 'Compose', inputs: 'prod-only' },
      },
      runAfter: {},
    };
    const cleanAfterScope = {
      type: 'Scope',
      actions: {
        Kept: { type: 'Compose', inputs: 'same' },
      },
      runAfter: {},
    };
    const mergedGraphWithGhost = {
      type: 'Scope',
      actions: {
        Kept: { type: 'Compose', inputs: 'same' },
        Deleted_Child: { type: 'Compose', inputs: 'prod-only' },
      },
      runAfter: {},
    };
    vi.spyOn(compareSelectors, 'useIsCompareView').mockReturnValue(true);
    vi.spyOn(compareSelectors, 'useNodeCompareData').mockReturnValue({
      nodeId: 'My_Scope',
      status: 'modified',
      before: { type: 'Scope', runAfter: {} },
      after: { type: 'Scope', runAfter: {} },
    });
    mockSerialize.mockResolvedValue(mergedGraphWithGhost as any);

    const state = {
      compare: {
        baselineWorkflow: {
          definition: { $schema: '', contentVersion: '1.0.0.0', triggers: {}, actions: { My_Scope: beforeScope } },
        },
      },
      workflow: {
        originalDefinition: { $schema: '', contentVersion: '1.0.0.0', triggers: {}, actions: { My_Scope: cleanAfterScope } },
      },
    };
    const store = {
      getState: () => state,
      dispatch: vi.fn(),
      subscribe: () => () => undefined,
      replaceReducer: () => undefined,
    } as any;
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <Provider store={store}>
        <QueryClientProvider client={queryClient}>
          <CodeViewTab nodeId="My_Scope" {...({} as any)} />
        </QueryClientProvider>
      </Provider>
    );

    const peek = screen.getByTestId('peek');
    expect(peek).toHaveAttribute('data-original-value', JSON.stringify(beforeScope, null, 2));
    expect(peek.textContent).toBe(JSON.stringify(cleanAfterScope, null, 2));
    expect(peek.textContent).not.toContain('Deleted_Child');
    expect(mockSerialize).not.toHaveBeenCalled();
  });

  test('refetches scope code preview when compare diffRevision increments', async () => {
    const beforeScope = { type: 'Scope', actions: { Child_A: { type: 'Compose', inputs: 'v1' } }, runAfter: {} };
    const afterScopeV1 = { type: 'Scope', actions: { Child_A: { type: 'Compose', inputs: 'v2' } }, runAfter: {} };
    const afterScopeV2 = { type: 'Scope', actions: { Child_A: { type: 'Compose', inputs: 'v3' } }, runAfter: {} };
    vi.spyOn(compareSelectors, 'useIsCompareView').mockReturnValue(true);
    vi.spyOn(compareSelectors, 'useNodeCompareData').mockReturnValue({
      nodeId: 'Compose',
      status: 'modified',
      before: { type: 'Scope', runAfter: {} },
      after: { type: 'Scope', runAfter: {} },
    });
    mockSerialize.mockResolvedValueOnce(afterScopeV1 as any).mockResolvedValueOnce(afterScopeV2 as any);

    const listeners = new Set<() => void>();
    let currentState: any = {
      compare: {
        diffRevision: 1,
        baselineWorkflow: {
          definition: { $schema: '', contentVersion: '1.0.0.0', triggers: {}, actions: { Compose: beforeScope } },
        },
      },
      workflow: { changeCount: 1 },
    };
    const store = {
      getState: () => currentState,
      dispatch: vi.fn(),
      subscribe: (fn: () => void) => {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
      replaceReducer: () => undefined,
    } as any;
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <Provider store={store}>
        <QueryClientProvider client={queryClient}>
          <CodeViewTab nodeId="Compose" {...({} as any)} />
        </QueryClientProvider>
      </Provider>
    );

    await waitFor(() => {
      expect(screen.getByTestId('peek').textContent).toBe(JSON.stringify(afterScopeV1, null, 2));
    });

    currentState = {
      ...currentState,
      compare: { ...currentState.compare, diffRevision: 2 },
    };
    for (const fn of listeners) {
      fn();
    }

    await waitFor(() => {
      expect(screen.getByTestId('peek').textContent).toBe(JSON.stringify(afterScopeV2, null, 2));
    });
  });

  test('falls back to read-only peek for unchanged nodes in compare mode', async () => {
    vi.spyOn(compareSelectors, 'useIsCompareView').mockReturnValue(true);
    vi.spyOn(compareSelectors, 'useNodeCompareData').mockReturnValue({
      nodeId: 'Compose',
      status: 'unchanged',
      before: originalDefinition,
      after: originalDefinition,
    });

    renderTab();
    await waitFor(() => {
      expect(screen.getByTestId('peek').textContent).toBe(JSON.stringify(originalDefinition, null, 2));
    });
    expect(screen.queryByTestId('msla-code-view-compare-diff')).not.toBeInTheDocument();
    expect(screen.queryByTestId('editable-code-view')).not.toBeInTheDocument();
  });
});
