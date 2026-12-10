import type { EditorContentChangedEventArgs } from '@microsoft/designer-ui';
import { MonacoEditor } from '@microsoft/designer-ui';
import { setIsWorkflowDirty, useIsWorkflowDirty } from '@microsoft/logic-apps-designer-v2';
import type { AppDispatch } from '@microsoft/logic-apps-designer-v2';
import { EditorLanguage, isNullOrUndefined } from '@microsoft/logic-apps-shared';
import { useDispatch } from 'react-redux';
import { useState, forwardRef, useImperativeHandle, useEffect } from 'react';

interface CodeViewProps {
  workflowFile?: any;
  readOnly?: boolean;
}

export interface CodeViewEditorRef {
  getValue: () => string | undefined;
  hasChanges: () => boolean;
  resetChanges: () => void;
}

const CodeViewEditor = forwardRef<CodeViewEditorRef, CodeViewProps>(({ workflowFile, readOnly }, ref) => {
  const dispatch = useDispatch<AppDispatch>();
  const isWorkflowIsDirty = useIsWorkflowDirty();
  const [code, setCode] = useState<string | undefined>();
  const [changesMade, setChangesMade] = useState(false);

  useEffect(() => {
    setCode(
      isNullOrUndefined(workflowFile)
        ? undefined
        : JSON.stringify({ definition: workflowFile.definition, kind: workflowFile.kind }, null, 2)
    );
    setChangesMade(false);
  }, [workflowFile]);

  const handleContentChanged = (e: EditorContentChangedEventArgs): void => {
    if (!isWorkflowIsDirty) {
      dispatch(setIsWorkflowDirty(true));
    }
    if (e.value !== undefined) {
      setCode(e.value);
      setChangesMade(true);
    }
  };

  useImperativeHandle(ref, () => ({
    getValue: () => code,
    hasChanges: () => changesMade,
    resetChanges: () => setChangesMade(false),
  }));

  return isNullOrUndefined(code) ? null : (
    <div style={{ flex: '1 1 0', minHeight: 0, overflow: 'hidden' }}>
      <MonacoEditor
        height="100%"
        language={EditorLanguage.json}
        value={code}
        readOnly={readOnly}
        overviewRulerBorder={true}
        scrollBeyondLastLine={false}
        noBorder={true}
        fontSize={13}
        onContentChanged={readOnly ? undefined : handleContentChanged}
      />
    </div>
  );
});

CodeViewEditor.displayName = 'CodeViewEditor';
export default CodeViewEditor;
