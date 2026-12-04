/**
 * @vitest-environment jsdom
 */
import { LexicalComposer } from '@lexical/react/LexicalComposer';
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext';
import { InitLoggerService, LOCAL_STORAGE_KEYS, TokenType, type ParameterInfo, type TokenGroup } from '@microsoft/logic-apps-shared';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { LexicalEditor } from 'lexical';
import React from 'react';
import { IntlProvider } from 'react-intl';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CodeMirrorEditorRef } from '../../editor/monaco';
import { TokenNode } from '../../editor/base/nodes/tokenNode';
import { ValueSegmentType } from '../../editor';
import { TokenPicker, TokenPickerMode } from '../index';
import { INITIALIZE_TOKENPICKER_EXPRESSION } from '../plugins/InitializeTokenPickerExpressionHandler';

let latestMockEditorProps: {
  editorRef?: React.MutableRefObject<CodeMirrorEditorRef | null>;
  onEditorLoaded?: () => void;
  initialValue: string;
} | null = null;

vi.mock('../../expressioneditor', () => ({
  ExpressionEditor: (props: {
    editorRef?: React.MutableRefObject<CodeMirrorEditorRef | null>;
    onEditorLoaded?: () => void;
    initialValue: string;
  }) => {
    latestMockEditorProps = props;
    return <div data-testid="mock-expression-editor">{props.initialValue}</div>;
  },
}));

vi.mock('@fluentui/react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@fluentui/react')>();
  return {
    ...actual,
    Callout: ({ children }: { children?: React.ReactNode }) => <div data-testid="mock-callout">{children}</div>,
  };
});

const createMockCodeMirrorRef = (initial = '') => {
  let currentValue = initial;
  const mockRef: CodeMirrorEditorRef = {
    getValue: vi.fn(() => currentValue),
    getModel: vi.fn(() => ({ getValue: () => currentValue })),
    setValue: vi.fn((text: string) => {
      currentValue = text;
    }),
    getSelection: vi.fn(() => null),
    setSelection: vi.fn(),
    getPosition: vi.fn(() => ({ lineNumber: 1, column: currentValue.length + 1 })),
    executeEdits: vi.fn(),
    focus: vi.fn(),
    layout: vi.fn(),
    getScrollHeight: vi.fn(() => 0),
    getScrollTop: vi.fn(() => 0),
    setScrollTop: vi.fn(),
    getDomNode: vi.fn(() => null),
    getView: vi.fn(() => null),
  };
  return mockRef;
};

const expressionGroup: TokenGroup[] = [
  {
    id: 'string',
    label: 'String functions',
    tokens: [
      {
        key: 'concat',
        brandColor: '#0078d4',
        title: 'concat',
        name: 'concat',
        type: 'string',
        description: 'Combines two or more strings',
        tokenType: TokenType.FX,
        outputInfo: { type: 'string', isSecure: false },
      },
    ],
  },
];

const tokenGroup: TokenGroup[] = [
  {
    id: 'outputs',
    label: 'Trigger outputs',
    tokens: [
      {
        key: 'body',
        brandColor: '#0078d4',
        title: 'Body',
        name: 'body',
        type: 'string',
        description: 'Trigger body',
        tokenType: TokenType.OUTPUTS,
        outputInfo: { type: 'string', isSecure: false },
      },
    ],
  },
];

const baseParameter: ParameterInfo = {
  id: 'param-1',
  info: {},
  label: 'Test',
  parameterKey: 'inputs.$.test',
  parameterName: 'test',
  required: false,
  type: 'string',
  value: [],
};

let capturedLexicalEditor: LexicalEditor | null = null;

function CaptureEditorPlugin() {
  const [editor] = useLexicalComposerContext();
  capturedLexicalEditor = editor;
  return null;
}

const renderTokenPicker = (mode: TokenPickerMode = TokenPickerMode.EXPRESSION) =>
  render(
    <IntlProvider locale="en" defaultLocale="en">
      <LexicalComposer initialConfig={{ namespace: 'tokenpicker-test', nodes: [TokenNode], onError: () => {} }}>
        <CaptureEditorPlugin />
        <TokenPicker
          editorId="test-editor"
          labelId="test-label"
          initialMode={mode}
          parameter={baseParameter}
          expressionGroup={expressionGroup}
          tokenGroup={tokenGroup}
          getValueSegmentFromToken={async (token) => ({
            id: 'seg-1',
            type: ValueSegmentType.TOKEN,
            value: `triggerBody()?['${token.key}']`,
            token,
          })}
        />
      </LexicalComposer>
    </IntlProvider>
  );

describe('ui/tokenpicker lazy ExpressionEditor deferral', () => {
  beforeAll(() => {
    InitLoggerService([]);
  });

  beforeEach(() => {
    latestMockEditorProps = null;
    capturedLexicalEditor = null;
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('focuses the expression editor when it loads after the initial 300ms timer', () => {
    vi.useFakeTimers();
    try {
      renderTokenPicker(TokenPickerMode.EXPRESSION);

      // Simulate the 300ms timer firing before the lazy editor chunk finishes loading
      act(() => {
        vi.advanceTimersByTime(350);
      });

      const mockRef = createMockCodeMirrorRef('');
      expect(latestMockEditorProps?.editorRef).toBeDefined();
      act(() => {
        if (latestMockEditorProps?.editorRef) {
          latestMockEditorProps.editorRef.current = mockRef;
        }
        latestMockEditorProps?.onEditorLoaded?.();
      });

      expect(mockRef.focus).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('queues expression function clicks before editor mount and applies value, caret selection, and focus on load', () => {
    renderTokenPicker(TokenPickerMode.EXPRESSION);

    // Click the 'concat' expression option before expressionEditorRef.current is attached
    const concatButton = screen.getByRole('button', { name: /concat/i });
    fireEvent.click(concatButton);

    const mockRef = createMockCodeMirrorRef('');
    act(() => {
      if (latestMockEditorProps?.editorRef) {
        latestMockEditorProps.editorRef.current = mockRef;
      }
      latestMockEditorProps?.onEditorLoaded?.();
    });

    expect(mockRef.setValue).toHaveBeenCalledWith('concat()');
    expect(mockRef.setSelection).toHaveBeenCalledWith({
      startLineNumber: 1,
      startColumn: 8, // caret placed inside concat(|)
      endLineNumber: 1,
      endColumn: 8,
    });
    expect(mockRef.focus).toHaveBeenCalledTimes(1);
  });

  it('queues pasted last-used expression before editor mount and applies value, caret at end, and focus on load', () => {
    const pastedExpression = "toLower('HELLO')";
    window.localStorage.setItem(LOCAL_STORAGE_KEYS.TOKEN_PICKER_EXPRESSION, pastedExpression);
    renderTokenPicker(TokenPickerMode.EXPRESSION);

    // Queue a function insert first so a buffered caret selection exists before pasting
    const concatButton = screen.getByRole('button', { name: /concat/i });
    fireEvent.click(concatButton);

    const pasteButton = screen.getByRole('button', { name: /paste/i });
    fireEvent.click(pasteButton);

    const mockRef = createMockCodeMirrorRef('');
    act(() => {
      if (latestMockEditorProps?.editorRef) {
        latestMockEditorProps.editorRef.current = mockRef;
      }
      latestMockEditorProps?.onEditorLoaded?.();
    });

    expect(mockRef.setValue).toHaveBeenCalledWith(pastedExpression);
    expect(mockRef.setSelection).toHaveBeenCalledWith({
      startLineNumber: 1,
      startColumn: pastedExpression.length + 1,
      endLineNumber: 1,
      endColumn: pastedExpression.length + 1,
    });
    expect(mockRef.focus).toHaveBeenCalledTimes(1);
  });

  it('does not overwrite live edits when initialization timer fires after editor load', () => {
    vi.useFakeTimers();
    try {
      renderTokenPicker(TokenPickerMode.EXPRESSION);
      expect(capturedLexicalEditor).not.toBeNull();

      act(() => {
        capturedLexicalEditor?.dispatchCommand(INITIALIZE_TOKENPICKER_EXPRESSION, {
          nodeKey: 'node-1',
          token: {
            key: 'expr-1',
            brandColor: '#0078d4',
            title: "concat('a')",
            name: "concat('a')",
            type: 'string',
            tokenType: TokenType.FX,
            value: "concat('a')",
          },
        });
      });

      const mockRef = createMockCodeMirrorRef('');
      act(() => {
        if (latestMockEditorProps?.editorRef) {
          latestMockEditorProps.editorRef.current = mockRef;
        }
        latestMockEditorProps?.onEditorLoaded?.();
      });

      expect(mockRef.setValue).toHaveBeenCalledWith("concat('a')");
      expect(mockRef.focus).toHaveBeenCalledTimes(1);

      // Simulate user typing into CodeMirror before the 100ms init timer fires
      mockRef.setValue("concat('a', 'b')");
      (mockRef.setValue as ReturnType<typeof vi.fn>).mockClear();
      (mockRef.focus as ReturnType<typeof vi.fn>).mockClear();

      act(() => {
        vi.advanceTimersByTime(350);
        latestMockEditorProps?.onEditorLoaded?.();
      });

      expect(mockRef.setValue).not.toHaveBeenCalled();
      expect(mockRef.focus).not.toHaveBeenCalled();
      expect(mockRef.getValue()).toBe("concat('a', 'b')");
    } finally {
      vi.useRealTimers();
    }
  });

  it('consumes initialization immediately when editor is already ready before INITIALIZE_TOKENPICKER_EXPRESSION', () => {
    vi.useFakeTimers();
    try {
      renderTokenPicker(TokenPickerMode.EXPRESSION);
      expect(capturedLexicalEditor).not.toBeNull();

      // Cached editor mounts and fires onEditorLoaded before the next animation frame dispatches init
      const mockRef = createMockCodeMirrorRef('');
      act(() => {
        if (latestMockEditorProps?.editorRef) {
          latestMockEditorProps.editorRef.current = mockRef;
        }
        latestMockEditorProps?.onEditorLoaded?.();
      });

      (mockRef.setValue as ReturnType<typeof vi.fn>).mockClear();
      (mockRef.focus as ReturnType<typeof vi.fn>).mockClear();

      act(() => {
        capturedLexicalEditor?.dispatchCommand(INITIALIZE_TOKENPICKER_EXPRESSION, {
          nodeKey: 'node-2',
          token: {
            key: 'expr-2',
            brandColor: '#0078d4',
            title: "concat('x')",
            name: "concat('x')",
            type: 'string',
            tokenType: TokenType.FX,
            value: "concat('x')",
          },
        });
      });

      // Applied synchronously before any timers advance
      expect(mockRef.setValue).toHaveBeenCalledTimes(1);
      expect(mockRef.setValue).toHaveBeenCalledWith("concat('x')");
      expect(mockRef.focus).toHaveBeenCalledTimes(1);

      // Intervening user edit before 100ms must not be overwritten when timers elapse
      mockRef.setValue("concat('x', 'y')");
      (mockRef.setValue as ReturnType<typeof vi.fn>).mockClear();
      (mockRef.focus as ReturnType<typeof vi.fn>).mockClear();

      act(() => {
        vi.advanceTimersByTime(350);
      });

      expect(mockRef.setValue).not.toHaveBeenCalled();
      expect(mockRef.focus).not.toHaveBeenCalled();
      expect(mockRef.getValue()).toBe("concat('x', 'y')");
    } finally {
      vi.useRealTimers();
    }
  });

  it('inserts functions into LF-delimited multiline expressions in the loaded editor without throwing', () => {
    vi.useFakeTimers();
    try {
      renderTokenPicker(TokenPickerMode.EXPRESSION);
      expect(capturedLexicalEditor).not.toBeNull();

      const multilineExpr = "concat(\n  'a',\n  ";
      const mockRef = createMockCodeMirrorRef('');
      act(() => {
        if (latestMockEditorProps?.editorRef) {
          latestMockEditorProps.editorRef.current = mockRef;
        }
        latestMockEditorProps?.onEditorLoaded?.();
      });

      act(() => {
        capturedLexicalEditor?.dispatchCommand(INITIALIZE_TOKENPICKER_EXPRESSION, {
          nodeKey: 'node-multiline',
          token: {
            key: 'expr-multiline',
            brandColor: '#0078d4',
            title: multilineExpr,
            name: multilineExpr,
            type: 'string',
            tokenType: TokenType.FX,
            value: multilineExpr,
          },
        });
      });

      expect(mockRef.setValue).toHaveBeenCalledWith(multilineExpr);
      expect(mockRef.setSelection).toHaveBeenCalledWith({
        startLineNumber: 3,
        startColumn: 3,
        endLineNumber: 3,
        endColumn: 3,
      });

      // Simulate loaded editor reporting line 3 and null/live selection for LF-delimited doc
      (mockRef.getPosition as ReturnType<typeof vi.fn>).mockReturnValue({ lineNumber: 3, column: 3 });
      (mockRef.setValue as ReturnType<typeof vi.fn>).mockClear();
      (mockRef.setSelection as ReturnType<typeof vi.fn>).mockClear();

      const concatButton = screen.getByRole('button', { name: /concat/i });
      fireEvent.click(concatButton);

      act(() => {
        vi.runAllTimers();
      });

      expect(mockRef.setValue).toHaveBeenCalledWith(`${multilineExpr}concat()`);
      expect(mockRef.setSelection).toHaveBeenCalledWith({
        startLineNumber: 3,
        startColumn: 10, // line 3 is "  concat(" -> caret inside ()
        endLineNumber: 3,
        endColumn: 10,
      });
      expect(mockRef.focus).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
