import { forwardRef, lazy, Suspense } from 'react';
import type { CodeMirrorEditorProps, CodeMirrorEditorRef } from './types';

const LazyCodeMirrorEditor = lazy(() => import('./CodeMirrorEditor').then((module) => ({ default: module.CodeMirrorEditor })));

export const CodeMirrorEditor = forwardRef<CodeMirrorEditorRef, CodeMirrorEditorProps>((props, ref) => (
  <Suspense
    fallback={
      <div
        className={props.className}
        style={{
          height: props.height ?? '100%',
          width: props.width ?? '100%',
          ...props.monacoContainerStyle,
        }}
        role="code"
        aria-label={props.label}
      />
    }
  >
    <LazyCodeMirrorEditor {...props} ref={ref} />
  </Suspense>
));

CodeMirrorEditor.displayName = 'CodeMirrorEditor';

export type {
  CodeMirrorEditorProps,
  CodeMirrorEditorRef,
  EditorContentChangedEvent,
  CursorPositionChangedEvent,
  ScrollChangedEvent,
} from './types';
