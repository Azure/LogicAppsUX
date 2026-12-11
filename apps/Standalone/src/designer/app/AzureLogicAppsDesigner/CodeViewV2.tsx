import { useMount } from '@fluentui/react-hooks';
import type { EditorContentChangedEventArgs } from '@microsoft/designer-ui';
import { CodeMirrorEditor } from '@microsoft/designer-ui';
import { serializeBJSWorkflow, store as DesignerStore, setIsWorkflowDirty, useIsWorkflowDirty } from '@microsoft/logic-apps-designer-v2';
import type { AppDispatch } from '@microsoft/logic-apps-designer-v2';
import { EditorLanguage, isNullOrUndefined } from '@microsoft/logic-apps-shared';
import { useDispatch } from 'react-redux';
import { convertDesignerWorkflowToConsumptionWorkflow } from './Services/ConsumptionSerializationHelpers';
import { useState, forwardRef, useImperativeHandle } from 'react';

interface CodeViewProps {
  workflowKind?: string;
  isConsumption?: boolean;
  initialWorkflow?: {
    definition: any;
    kind?: string;
    connectionReferences?: any;
    parameters?: any;
  };
}

// eslint-disable-next-line react/display-name
const CodeViewEditor = forwardRef(({ workflowKind, isConsumption, initialWorkflow }: CodeViewProps, ref) => {
  const dispatch = useDispatch<AppDispatch>();
  const isWorkflowIsDirty = useIsWorkflowDirty();
  const [code, setCode] = useState<string | undefined>();
  const [changesMade, setChangesMade] = useState(false);

  useMount(async () => {
    const serializedWorkflowDefinition = initialWorkflow?.definition
      ? isConsumption
        ? await convertDesignerWorkflowToConsumptionWorkflow({
            definition: initialWorkflow.definition,
            parameters: initialWorkflow.parameters,
            connectionReferences: initialWorkflow.connectionReferences,
          })
        : { definition: initialWorkflow.definition, kind: initialWorkflow.kind ?? workflowKind }
      : await serializeBJSWorkflow(DesignerStore.getState(), {
          skipValidation: true,
          ignoreNonCriticalErrors: true,
        }).then(async (serializedWorkflow) => {
          if (isConsumption) {
            const { definition, connectionReferences, parameters } = serializedWorkflow;
            const workflowToSave = {
              definition,
              parameters,
              connectionReferences,
            };

            const workflow = await convertDesignerWorkflowToConsumptionWorkflow(workflowToSave);
            return workflow;
          }

          return { definition: serializedWorkflow.definition, kind: workflowKind };
        });

    setCode(JSON.stringify(serializedWorkflowDefinition, null, 2));
  });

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
  }));

  return isNullOrUndefined(code) ? null : (
    <div style={{ flex: '1 1 0', minHeight: 0, overflow: 'hidden' }}>
      <CodeMirrorEditor
        height="100%"
        language={EditorLanguage.json}
        value={code}
        overviewRulerBorder={true}
        scrollBeyondLastLine={false}
        noBorder={true}
        fontSize={13}
        onContentChanged={handleContentChanged}
        indentWithTab={true}
      />
    </div>
  );
});

export default CodeViewEditor;
