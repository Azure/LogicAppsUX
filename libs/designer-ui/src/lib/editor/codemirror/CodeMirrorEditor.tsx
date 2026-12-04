import { forwardRef, useEffect, useImperativeHandle, useRef, useMemo } from 'react';
import { EditorState, Compartment, type Extension } from '@codemirror/state';
import { EditorView, lineNumbers as lineNumbersExtension, highlightActiveLine, highlightActiveLineGutter, keymap } from '@codemirror/view';
import { history, defaultKeymap } from '@codemirror/commands';
import { bracketMatching, foldGutter, indentOnInput, StreamLanguage } from '@codemirror/language';
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap } from '@codemirror/autocomplete';
import { search, searchKeymap } from '@codemirror/search';
import { MergeView } from '@codemirror/merge';
import { useTheme } from '@fluentui/react';
import { EditorLanguage } from '@microsoft/logic-apps-shared';
import { createFluentTheme } from './themes/fluent';
import { createEventExtensions } from './extensions/events';
import { createKeybindingExtensions } from './extensions/keybindings';
import type { CodeMirrorEditorProps, CodeMirrorEditorRef } from './types';

const languageExtensionCache = new Map<string, Promise<Extension>>();

export const loadLanguageExtension = (language?: string): Promise<Extension> => {
  if (!language) {
    return Promise.resolve([]);
  }
  const cached = languageExtensionCache.get(language);
  if (cached) {
    return cached;
  }

  let loader: Promise<Extension>;
  switch (language) {
    case EditorLanguage.javascript:
      loader = import('@codemirror/lang-javascript').then(({ javascript }) => javascript());
      break;
    case EditorLanguage.json:
      loader = Promise.all([import('@codemirror/lang-json'), import('@codemirror/lint')]).then(
        ([{ json, jsonParseLinter }, { linter }]) => [json(), linter(jsonParseLinter())]
      );
      break;
    case EditorLanguage.xml:
      loader = import('@codemirror/lang-xml').then(({ xml }) => xml());
      break;
    case EditorLanguage.yaml:
      loader = import('@codemirror/lang-yaml').then(({ yaml }) => yaml());
      break;
    case EditorLanguage.csharp:
      loader = import('@codemirror/legacy-modes/mode/clike').then(({ csharp }) => StreamLanguage.define(csharp));
      break;
    case EditorLanguage.powershell:
      loader = import('@codemirror/legacy-modes/mode/powershell').then(({ powerShell }) => StreamLanguage.define(powerShell));
      break;
    case EditorLanguage.python:
      loader = import('@codemirror/lang-python').then(({ python }) => python());
      break;
    case EditorLanguage.templateExpressionLanguage:
      loader = import('./languages').then(({ workflow }) => workflow());
      break;
    default:
      return Promise.resolve([]);
  }

  const guardedLoader = loader.catch(() => {
    if (languageExtensionCache.get(language) === guardedLoader) {
      languageExtensionCache.delete(language);
    }
    return [] as Extension;
  });

  languageExtensionCache.set(language, guardedLoader);
  return guardedLoader;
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
    const onEditorLoadedRef = useRef(onEditorLoaded);
    onEditorLoadedRef.current = onEditorLoaded;
    const { themeCompartment, languageCompartment, readOnlyCompartment, keybindingsCompartment } = useMemo(
      () => ({
        themeCompartment: new Compartment(),
        languageCompartment: new Compartment(),
        readOnlyCompartment: new Compartment(),
        keybindingsCompartment: new Compartment(),
      }),
      []
    );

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
        '.cm-changedLine': {
          backgroundColor: 'rgba(100, 255, 128, .12) !important',
        },
      };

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
        languageCompartment.of([]),
        readOnlyCompartment.of(EditorState.readOnly.of(readOnly)),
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

      if (showMerge) {
        const mergeView = new MergeView({
          a: {
            doc: originalValue ?? '',
            extensions: [
              EditorView.editable.of(false),
              EditorState.readOnly.of(true),
              themeCompartment.of(createFluentTheme(isInverted)),
              languageCompartment.of([]),
              EditorView.theme({
                ...baseThemeSpec,
                '.cm-changedLine': {
                  backgroundColor: 'rgba(255, 128, 100, .12) !important',
                },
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
        onEditorLoadedRef.current?.();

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
      onEditorLoadedRef.current?.();

      return () => {
        view.destroy();
        viewRef.current = null;
        isInitializedRef.current = false;
      };
    }, [showMerge, originalValue]); // Recreate editor when merge values change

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

    // Update language when it changes (or when editor is recreated for merge view)
    useEffect(() => {
      let cancelled = false;
      loadLanguageExtension(language).then((newLang) => {
        if (cancelled) {
          return;
        }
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
      });
      return () => {
        cancelled = true;
      };
    }, [language, showMerge, originalValue, languageCompartment]);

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
        viewRef.current.dispatch({
          effects: readOnlyCompartment.reconfigure(EditorState.readOnly.of(readOnly)),
        });
      }
    }, [readOnly]);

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
