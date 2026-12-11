import { forwardRef, useEffect, useImperativeHandle, useRef, useMemo } from 'react';
import { EditorState, Compartment } from '@codemirror/state';
import { EditorView, lineNumbers as lineNumbersExtension, highlightActiveLine, highlightActiveLineGutter, keymap } from '@codemirror/view';
import { history, defaultKeymap } from '@codemirror/commands';
import { bracketMatching, foldGutter, indentOnInput, StreamLanguage } from '@codemirror/language';
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap } from '@codemirror/autocomplete';
import { linter } from '@codemirror/lint';
import { search, searchKeymap } from '@codemirror/search';
import { json, jsonParseLinter } from '@codemirror/lang-json';
import { python } from '@codemirror/lang-python';
import { javascript } from '@codemirror/lang-javascript';
import { xml } from '@codemirror/lang-xml';
import { yaml } from '@codemirror/lang-yaml';
import { csharp } from '@codemirror/legacy-modes/mode/clike';
import { powerShell } from '@codemirror/legacy-modes/mode/powershell';
import { MergeView, unifiedMergeView } from '@codemirror/merge';
import { useTheme } from '@fluentui/react';
import { EditorLanguage } from '@microsoft/logic-apps-shared';
import { createFluentTheme } from './themes/fluent';
import { createEventExtensions } from './extensions/events';
import { createKeybindingExtensions } from './extensions/keybindings';
import { workflow } from './languages';
import type { CodeMirrorEditorProps, CodeMirrorEditorRef } from './types';

const themeCompartment = new Compartment();
const languageCompartment = new Compartment();
const readOnlyCompartment = new Compartment();
const keybindingsCompartment = new Compartment();

const getLanguageExtension = (language?: string, disableLinting = false) => {
  switch (language) {
    case EditorLanguage.javascript:
      return javascript();
    case EditorLanguage.json:
      return disableLinting ? [json()] : [json(), linter(jsonParseLinter())];
    case EditorLanguage.xml:
      return xml();
    case EditorLanguage.yaml:
      return yaml();
    case EditorLanguage.csharp:
      return StreamLanguage.define(csharp);
    case EditorLanguage.powershell:
      return StreamLanguage.define(powerShell);
    case EditorLanguage.python:
      return python();
    case EditorLanguage.templateExpressionLanguage:
      return workflow();
    default:
      return [];
  }
};

// Check if language already includes autocompletion (workflow has its own)
const languageHasBuiltInCompletion = (language?: string) => {
  return language === EditorLanguage.templateExpressionLanguage;
};

export const CodeMirrorEditor = forwardRef<CodeMirrorEditorRef, CodeMirrorEditorProps>(
  (
    {
      className,
      defaultValue = '',
      value,
      originalValue,
      showMerge,
      mergeMode = 'side-by-side',
      language,
      height,
      width,
      label,
      readOnly = false,
      lineNumbers = 'on',
      wordWrap = 'off',
      folding = false,
      fontSize = 14,
      monacoContainerStyle,
      onBlur,
      onBlurText,
      onFocus,
      onFocusText,
      onContentChanged,
      onCursorPositionChanged,
      onScrollChanged,
      onEditorLoaded,
      onEditorRef,
      onMouseDown,
      openTokenPicker,
      noBorder,
      indentWithTab,
    },
    ref
  ) => {
    const { isInverted } = useTheme();
    const containerRef = useRef<HTMLDivElement>(null);
    const viewRef = useRef<EditorView | null>(null);
    const mergeViewRef = useRef<MergeView | null>(null);
    const isInitializedRef = useRef(false);

    // Create ref methods
    const editorRef = useMemo<CodeMirrorEditorRef>(
      () => ({
        getValue: () => viewRef.current?.state.doc.toString() ?? '',
        getModel: () => (viewRef.current ? { getValue: () => viewRef.current!.state.doc.toString() } : null),
        setValue: (text: string) => {
          if (viewRef.current) {
            viewRef.current.dispatch({
              changes: { from: 0, to: viewRef.current.state.doc.length, insert: text },
            });
          }
        },
        getSelection: () => viewRef.current?.state.selection.main ?? null,
        setSelection: (range) => {
          if (viewRef.current) {
            const doc = viewRef.current.state.doc;
            // Clamp line/column to valid ranges. Monaco silently clamped out-of-range
            // positions, but CodeMirror's doc.line() throws a RangeError, so we guard here.
            const toPos = (lineNumber: number, column: number) => {
              const clampedLine = Math.min(Math.max(lineNumber, 1), doc.lines);
              const line = doc.line(clampedLine);
              return Math.min(Math.max(line.from + column - 1, line.from), line.to);
            };
            const startPos = toPos(range.startLineNumber, range.startColumn);
            const endPos = toPos(range.endLineNumber, range.endColumn);
            viewRef.current.dispatch({
              selection: { anchor: startPos, head: endPos },
            });
          }
        },
        getPosition: () => {
          if (!viewRef.current) {
            return null;
          }
          const pos = viewRef.current.state.selection.main.head;
          const line = viewRef.current.state.doc.lineAt(pos);
          return { lineNumber: line.number, column: pos - line.from + 1 };
        },
        executeEdits: (_source, edits) => {
          if (viewRef.current) {
            const changes = edits.map((edit) => {
              const doc = viewRef.current!.state.doc;
              const from = doc.line(edit.range.startLineNumber).from + edit.range.startColumn - 1;
              const to = doc.line(edit.range.endLineNumber).from + edit.range.endColumn - 1;
              return { from, to, insert: edit.text };
            });
            viewRef.current.dispatch({ changes });
          }
        },
        focus: () => viewRef.current?.focus(),
        layout: () => {
          // CodeMirror handles layout automatically
        },
        getView: () => viewRef.current,
      }),
      []
    );

    useImperativeHandle(ref, () => editorRef, [editorRef]);

    // Initialize editor
    useEffect(() => {
      if (!containerRef.current || isInitializedRef.current) {
        return;
      }
      isInitializedRef.current = true;

      const baseThemeSpec = {
        '&': {
          fontSize: `${fontSize}px`,
          height: '100%',
          minHeight: '100px',
          boxSizing: 'border-box',
        },
        '.cm-scroller': {
          overflow: 'auto',
          fontFamily: '"SF Mono", Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
          fontWeight: '500',
          letterSpacing: '0.5px',
          lineHeight: '1.4',
        },
        '.cm-content': {
          textAlign: 'left',
          padding: '4px 0',
          fontVariantLigatures: 'none',
        },
        '.cm-line': {
          padding: '0 4px',
        },
        '.cm-gutterElement': {
          fontFamily: '"SF Mono", Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
          fontWeight: '500',
        },
      };

      const disableLinting = Boolean(showMerge && readOnly);
      const isUnifiedMerge = Boolean(showMerge && mergeMode === 'unified');

      const editorTheme = EditorView.theme({
        ...baseThemeSpec,
        '&': {
          ...baseThemeSpec['&'],
          ...(noBorder
            ? { border: 'none', borderRadius: '0' }
            : { border: `1px solid ${isInverted ? '#605e5c' : '#8a8886'}`, borderRadius: '2px' }),
        },
        '&.cm-focused': {
          outline: 'none',
          ...(noBorder ? {} : { borderColor: '#0078d4' }),
        },
        '.cm-gutters': {
          borderRight: `1px solid ${isInverted ? '#3b3a39' : '#e1e1e1'}`,
          backgroundColor: isInverted ? '#252423' : '#f3f3f3',
        },
      });

      const extensions = [
        history(),
        bracketMatching(),
        closeBrackets(),
        indentOnInput(),
        highlightActiveLine(),
        highlightActiveLineGutter(),
        keymap.of([...closeBracketsKeymap, ...completionKeymap, ...searchKeymap, ...defaultKeymap]),
        // Center the match in the viewport when navigating search results so users don't
        // have to scroll after each "Find Next" (default reveals at the nearest edge).
        search({ scrollToMatch: (range) => EditorView.scrollIntoView(range, { y: 'center' }) }),
        themeCompartment.of(createFluentTheme(isInverted)),
        languageCompartment.of(getLanguageExtension(language, disableLinting)),
        readOnlyCompartment.of([EditorState.readOnly.of(readOnly), ...(isUnifiedMerge && readOnly ? [EditorView.editable.of(false)] : [])]),
        // Add autocompletion for languages that don't have built-in completion
        ...(languageHasBuiltInCompletion(language) ? [] : [autocompletion()]),
        ...createEventExtensions({
          onFocus,
          onFocusText,
          onBlur,
          onBlurText,
          onContentChanged,
          onCursorPositionChanged,
          onScrollChanged,
          onMouseDown,
        }),
        keybindingsCompartment.of(createKeybindingExtensions({ openTokenPicker, indentWithTab })),
        editorTheme,
      ];

      if (lineNumbers === 'on') {
        extensions.push(lineNumbersExtension());
      }

      if (folding) {
        extensions.push(foldGutter());
      }

      if (wordWrap === 'on' || wordWrap === 'bounded') {
        extensions.push(EditorView.lineWrapping);
      }

      if (isUnifiedMerge) {
        extensions.push(
          unifiedMergeView({
            original: originalValue ?? '',
            highlightChanges: true,
            gutter: true,
            mergeControls: false,
          })
        );
      }

      if (showMerge && !isUnifiedMerge) {
        const mergeView = new MergeView({
          a: {
            doc: originalValue ?? '',
            extensions: [
              EditorView.editable.of(false),
              EditorState.readOnly.of(true),
              themeCompartment.of(createFluentTheme(isInverted)),
              languageCompartment.of(getLanguageExtension(language, disableLinting)),
              EditorView.theme({
                ...baseThemeSpec,
                '.cm-content': {
                  backgroundColor: isInverted ? '#252423' : '#f3f3f3',
                },
              }),
              ...(lineNumbers === 'on' ? [lineNumbersExtension()] : []),
            ],
          },
          b: {
            doc: value ?? defaultValue,
            extensions,
          },
          parent: containerRef.current,
        });

        mergeViewRef.current = mergeView;
        viewRef.current = mergeView.b;
        onEditorRef?.(editorRef);
        onEditorLoaded?.();

        return () => {
          mergeView.destroy();
          mergeViewRef.current = null;
          viewRef.current = null;
          isInitializedRef.current = false;
        };
      }

      const state = EditorState.create({
        doc: value ?? defaultValue,
        extensions,
      });

      const view = new EditorView({
        state,
        parent: containerRef.current,
      });

      viewRef.current = view;
      onEditorRef?.(editorRef);
      onEditorLoaded?.();

      return () => {
        view.destroy();
        viewRef.current = null;
        isInitializedRef.current = false;
      };
    }, [showMerge, mergeMode, originalValue]); // Recreate editor when merge configuration changes

    // Update theme when inverted changes
    useEffect(() => {
      const newTheme = createFluentTheme(isInverted);
      if (viewRef.current) {
        viewRef.current.dispatch({
          effects: themeCompartment.reconfigure(newTheme),
        });
      }
      // Also update panel A in merge view
      if (mergeViewRef.current) {
        mergeViewRef.current.a.dispatch({
          effects: themeCompartment.reconfigure(newTheme),
        });
      }
    }, [isInverted]);

    // Update language when it changes
    useEffect(() => {
      const newLang = getLanguageExtension(language, Boolean(showMerge && readOnly));
      if (viewRef.current) {
        viewRef.current.dispatch({
          effects: languageCompartment.reconfigure(newLang),
        });
      }
      // Also update panel A in merge view
      if (mergeViewRef.current) {
        mergeViewRef.current.a.dispatch({
          effects: languageCompartment.reconfigure(newLang),
        });
      }
    }, [language, readOnly, showMerge]);

    // Update originalValue in merge view panel A when it changes
    useEffect(() => {
      if (mergeViewRef.current && originalValue !== undefined) {
        const panelA = mergeViewRef.current.a;
        const currentValue = panelA.state.doc.toString();
        if (originalValue !== currentValue) {
          panelA.dispatch({
            changes: { from: 0, to: panelA.state.doc.length, insert: originalValue },
          });
        }
      }
    }, [originalValue]);

    // Update readOnly when it changes
    useEffect(() => {
      if (viewRef.current) {
        const isUnifiedMerge = Boolean(showMerge && mergeMode === 'unified');
        viewRef.current.dispatch({
          effects: readOnlyCompartment.reconfigure([
            EditorState.readOnly.of(readOnly),
            ...(isUnifiedMerge && readOnly ? [EditorView.editable.of(false)] : []),
          ]),
        });
      }
    }, [mergeMode, readOnly, showMerge]);

    // Update keybindings when openTokenPicker changes
    useEffect(() => {
      if (viewRef.current) {
        viewRef.current.dispatch({
          effects: keybindingsCompartment.reconfigure(createKeybindingExtensions({ openTokenPicker, indentWithTab })),
        });
      }
    }, [openTokenPicker, indentWithTab]);

    // Update value when controlled value changes
    useEffect(() => {
      if (value !== undefined && viewRef.current) {
        const currentValue = viewRef.current.state.doc.toString();
        if (value !== currentValue) {
          viewRef.current.dispatch({
            changes: { from: 0, to: viewRef.current.state.doc.length, insert: value },
          });
        }
      }
    }, [value]);

    const containerStyle: React.CSSProperties = {
      height: height ?? '100%',
      width: width ?? '100%',
      overflow: 'auto',
      ...monacoContainerStyle,
    };

    return (
      <div
        ref={containerRef}
        className={className}
        style={containerStyle}
        role="code"
        aria-label={label}
        data-automation-id={`codemirror-editor-${label}`}
      />
    );
  }
);

CodeMirrorEditor.displayName = 'CodeMirrorEditor';
