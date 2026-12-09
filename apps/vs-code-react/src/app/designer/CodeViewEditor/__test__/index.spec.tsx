import { act, render } from '@testing-library/react';
import React, { createRef } from 'react';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import CodeViewEditor, { type CodeViewEditorRef } from '../index';

const { editorProps, workflowDirty } = vi.hoisted(() => ({
  editorProps: { value: undefined as any },
  workflowDirty: { value: false },
}));

vi.mock('@microsoft/designer-ui', () => ({
  MonacoEditor: (props: any) => {
    editorProps.value = props;
    return <div data-testid="monaco-editor" />;
  },
}));

vi.mock('@microsoft/logic-apps-designer-v2', () => ({
  setIsWorkflowDirty: (value: boolean) => ({ type: 'setIsWorkflowDirty', payload: value }),
  useIsWorkflowDirty: () => workflowDirty.value,
}));

vi.mock('@microsoft/logic-apps-shared', () => ({
  EditorLanguage: { json: 'json' },
  isNullOrUndefined: (value: unknown) => value === null || value === undefined,
}));

const store = configureStore({ reducer: (state = {}) => state });

const renderEditor = (workflowFile: Record<string, unknown>, ref: React.RefObject<CodeViewEditorRef | null>) =>
  render(
    <Provider store={store}>
      <CodeViewEditor ref={ref} workflowFile={workflowFile} />
    </Provider>
  );

describe('CodeViewEditor', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    editorProps.value = undefined;
    workflowDirty.value = false;
  });

  it('seeds from the provided workflow and treats prop refresh as a clean baseline', () => {
    const ref = createRef<CodeViewEditorRef>();
    const initial = { definition: { actions: { Compose: {} } }, kind: 'stateful' };
    const refreshed = { definition: { actions: { Response: {} } }, kind: 'stateful' };
    const rendered = renderEditor(initial, ref);

    expect(JSON.parse(editorProps.value.value)).toEqual(initial);
    expect(ref.current?.hasChanges()).toBe(false);

    rendered.rerender(
      <Provider store={store}>
        <CodeViewEditor ref={ref} workflowFile={refreshed} />
      </Provider>
    );

    expect(JSON.parse(editorProps.value.value)).toEqual(refreshed);
    expect(ref.current?.hasChanges()).toBe(false);
  });

  it('resetChanges preserves the edited text while clearing the dirty marker', () => {
    const ref = createRef<CodeViewEditorRef>();
    renderEditor({ definition: { actions: {} }, kind: 'stateful' }, ref);
    const edited = JSON.stringify({ definition: { actions: { Response: {} } }, kind: 'stateful' });

    act(() => editorProps.value.onContentChanged({ value: edited }));
    expect(ref.current?.getValue()).toBe(edited);
    expect(ref.current?.hasChanges()).toBe(true);

    act(() => ref.current?.resetChanges());
    expect(ref.current?.getValue()).toBe(edited);
    expect(ref.current?.hasChanges()).toBe(false);
  });

  it('only exposes definition and kind from a complete Designer session snapshot', () => {
    const ref = createRef<CodeViewEditorRef>();
    renderEditor(
      {
        definition: { actions: { Compose: {} } },
        kind: 'stateful',
        parameters: { draftParameter: { type: 'String' } },
        notes: { note: { content: 'draft note' } },
      },
      ref
    );

    expect(JSON.parse(editorProps.value.value)).toEqual({
      definition: { actions: { Compose: {} } },
      kind: 'stateful',
    });
  });
});
