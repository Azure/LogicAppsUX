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

const renderTab = (dispatchImpl?: (...args: any[]) => any, state: any = {}, nodeId = 'Compose') => {
  const dispatch = vi.fn(dispatchImpl ?? (() => ({ unwrap: () => Promise.resolve() })));
  const listeners = new Set<() => void>();
  let currentState = state;
  const store = {
    getState: () => currentState,
    dispatch,
    subscribe: (fn: () => void) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    replaceReducer: () => undefined,
  } as any;
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const utils = render(
    <Provider store={store}>
      <QueryClientProvider client={queryClient}>
        <CodeViewTab nodeId={nodeId} {...({} as any)} />
      </QueryClientProvider>
    </Provider>
  );
  const setState = (next: any) => {
    currentState = next;
    for (const fn of listeners) {
      fn();
    }
  };
  return { dispatch, setState, ...utils };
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

  test('renders unified Peek diff banners for modified, added, removed, and unchanged nodes with custom labels', async () => {
    const before = { type: 'Compose', inputs: { amount: 100 } };
    const after = { type: 'Compose', inputs: { amount: 250 } };
    vi.spyOn(compareSelectors, 'useIsCompareView').mockReturnValue(true);
    vi.spyOn(compareSelectors, 'useCompareLabels').mockReturnValue({ beforeLabel: 'v1.0', afterLabel: 'v2.0' });
    vi.spyOn(compareSelectors, 'useNodeCompareData').mockReturnValue({ nodeId: 'Compose', status: 'modified', before, after });

    renderTab();
    expect(screen.getByText('Modified in v2.0')).toBeInTheDocument();
    expect(screen.getByText('- v1.0')).toBeInTheDocument();
    expect(screen.getByText('+ v2.0')).toBeInTheDocument();
    expect(screen.getByTestId('peek')).toHaveAttribute('data-original-value', JSON.stringify(before, null, 2));
    expect(screen.getByTestId('peek').textContent).toBe(JSON.stringify(after, null, 2));
    expect(screen.queryByTestId('editable-code-view')).not.toBeInTheDocument();

    cleanup();
    vi.spyOn(compareSelectors, 'useNodeCompareData').mockReturnValue({ nodeId: 'Compose', status: 'added', after });
    renderTab();
    expect(screen.getByText('Added in v2.0')).toBeInTheDocument();
    expect(screen.getByTestId('peek')).toHaveAttribute('data-original-value', '');

    cleanup();
    vi.spyOn(compareSelectors, 'useNodeCompareData').mockReturnValue({ nodeId: 'Compose', status: 'removed', before });
    renderTab();
    expect(screen.getByText('Removed from v2.0')).toBeInTheDocument();
    expect(screen.getByTestId('peek').textContent).toBe('');

    cleanup();
    vi.spyOn(compareSelectors, 'useNodeCompareData').mockReturnValue({
      nodeId: 'Compose',
      status: 'unchanged',
      before: originalDefinition,
      after: originalDefinition,
    });
    renderTab();
    await waitFor(() => expect(screen.getByTestId('peek').textContent).toBe(JSON.stringify(originalDefinition, null, 2)));
    expect(screen.queryByTestId('msla-code-view-compare-diff')).not.toBeInTheDocument();
  });

  test('reads clean Draft originalDefinition for modified scopes to exclude ghost children and refetches on diffRevision', async () => {
    const beforeScope = {
      type: 'Scope',
      actions: { Kept: { type: 'Compose', inputs: 'same' }, Deleted_Child: { type: 'Compose', inputs: 'prod-only' } },
      runAfter: {},
    };
    const cleanAfterScope = { type: 'Scope', actions: { Kept: { type: 'Compose', inputs: 'same' } }, runAfter: {} };
    vi.spyOn(compareSelectors, 'useIsCompareView').mockReturnValue(true);
    vi.spyOn(compareSelectors, 'useNodeCompareData').mockReturnValue({
      nodeId: 'My_Scope',
      status: 'modified',
      before: { type: 'Scope', runAfter: {} },
      after: { type: 'Scope', runAfter: {} },
    });

    renderTab(
      undefined,
      {
        compare: {
          baselineWorkflow: { definition: { $schema: '', contentVersion: '1.0.0.0', triggers: {}, actions: { My_Scope: beforeScope } } },
        },
        workflow: {
          originalDefinition: { $schema: '', contentVersion: '1.0.0.0', triggers: {}, actions: { My_Scope: cleanAfterScope } },
        },
      },
      'My_Scope'
    );

    const peek = screen.getByTestId('peek');
    expect(peek).toHaveAttribute('data-original-value', JSON.stringify(beforeScope, null, 2));
    expect(peek.textContent).toBe(JSON.stringify(cleanAfterScope, null, 2));
    expect(peek.textContent).not.toContain('Deleted_Child');
    expect(mockSerialize).not.toHaveBeenCalled();

    // Unchanged scope header in Compare mode still reads clean Draft originalDefinition (no deleted ghost children)
    cleanup();
    vi.spyOn(compareSelectors, 'useNodeCompareData').mockReturnValue({
      nodeId: 'My_Scope',
      status: 'unchanged',
      before: { type: 'Scope', runAfter: {} },
      after: { type: 'Scope', runAfter: {} },
    });
    renderTab(
      undefined,
      {
        compare: {
          baselineWorkflow: { definition: { $schema: '', contentVersion: '1.0.0.0', triggers: {}, actions: { My_Scope: beforeScope } } },
        },
        workflow: {
          originalDefinition: { $schema: '', contentVersion: '1.0.0.0', triggers: {}, actions: { My_Scope: cleanAfterScope } },
        },
      },
      'My_Scope'
    );
    expect(screen.getByTestId('peek').textContent).toBe(JSON.stringify(cleanAfterScope, null, 2));
    expect(screen.getByTestId('peek').textContent).not.toContain('Deleted_Child');
    expect(mockSerialize).not.toHaveBeenCalled();

    // When originalDefinition is absent, falls back to serializeOperation and refetches on diffRevision increment
    cleanup();
    vi.spyOn(compareSelectors, 'useNodeCompareData').mockReturnValue({
      nodeId: 'Compose',
      status: 'modified',
      before: { type: 'Scope', runAfter: {} },
      after: { type: 'Scope', runAfter: {} },
    });
    const afterV1 = { type: 'Scope', actions: { Child_A: { type: 'Compose', inputs: 'v2' } }, runAfter: {} };
    const afterV2 = { type: 'Scope', actions: { Child_A: { type: 'Compose', inputs: 'v3' } }, runAfter: {} };
    mockSerialize.mockResolvedValueOnce(afterV1 as any).mockResolvedValueOnce(afterV2 as any);
    const initialState = {
      compare: {
        diffRevision: 1,
        baselineWorkflow: { definition: { $schema: '', contentVersion: '1.0.0.0', triggers: {}, actions: { Compose: beforeScope } } },
      },
      workflow: { changeCount: 1 },
    };
    const { setState } = renderTab(undefined, initialState, 'Compose');
    await waitFor(() => expect(screen.getByTestId('peek').textContent).toBe(JSON.stringify(afterV1, null, 2)));
    setState({ ...initialState, compare: { ...initialState.compare, diffRevision: 2 } });
    await waitFor(() => expect(screen.getByTestId('peek').textContent).toBe(JSON.stringify(afterV2, null, 2)));
  });
});
