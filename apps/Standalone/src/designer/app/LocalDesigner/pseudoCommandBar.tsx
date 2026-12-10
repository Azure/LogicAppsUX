import './pseudoCommandBar.less';
import type { IModalStyles } from '@fluentui/react';
import { ActionButton, Modal } from '@fluentui/react';
import { MonacoEditor } from '@microsoft/designer-ui';
import type { AppDispatch, RootState } from '@microsoft/logic-apps-designer';
import * as DesignerV2 from '@microsoft/logic-apps-designer-v2';
import {
  useIsDesignerDirty,
  resetDesignerDirtyState,
  serializeWorkflow,
  openPanel,
  onRedoClick,
  onUndoClick,
  useCanUndo,
  useCanRedo,
  useTotalNumErrors,
} from '@microsoft/logic-apps-designer';
import { EditorLanguage, RUN_AFTER_COLORS } from '@microsoft/logic-apps-shared';
import { useMemo, useRef, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { serializeFreshDraftWorkflow } from '../AzureLogicAppsDesigner/Utilities/compareTransition';

const modalStyles: Partial<IModalStyles> = {
  scrollableContent: {
    maxHeight: '100%',
  },
};

interface CommandBarBindings {
  isDarkMode: boolean;
  isDirty: boolean;
  numErrors: number;
  canUndo: boolean;
  canRedo: boolean;
  serialize: () => Promise<unknown>;
  resetDirty: () => void;
  openPanel: (panelMode: 'WorkflowParameters' | 'Connection' | 'Error') => void;
  undo: () => void;
  redo: () => void;
  isCompareView?: boolean;
  isCompareDemo?: boolean;
  onToggleCompare?: () => void;
  onToggleCompareDemo?: () => void;
}

export interface PseudoCommandBarV2Props {
  isCompareView?: boolean;
  isCompareDemo?: boolean;
  onToggleCompare?: (serializedDraft?: DesignerV2.Workflow) => void;
  onToggleCompareDemo?: (serializedDraft?: DesignerV2.Workflow) => void;
}

export const PseudoCommandBar = () => {
  const state = useSelector((state: RootState) => state);
  const dispatch = useDispatch<AppDispatch>();
  const bindings: CommandBarBindings = {
    isDarkMode: state.designerOptions.isDarkMode ?? false,
    isDirty: useIsDesignerDirty(),
    numErrors: useTotalNumErrors(),
    canUndo: useCanUndo(),
    canRedo: useCanRedo(),
    serialize: () => serializeWorkflow(state),
    resetDirty: () => dispatch(resetDesignerDirtyState(undefined)),
    openPanel: (panelMode) => dispatch(openPanel({ panelMode })),
    undo: () => dispatch(onUndoClick()),
    redo: () => dispatch(onRedoClick()),
  };
  return <CommandBar {...bindings} />;
};

export const PseudoCommandBarV2 = ({ isCompareView, isCompareDemo, onToggleCompare, onToggleCompareDemo }: PseudoCommandBarV2Props) => {
  const state = useSelector((state: DesignerV2.RootState) => state);
  const dispatch = useDispatch<DesignerV2.AppDispatch>();
  const isTransitionSerializingRef = useRef(false);
  const serializeCurrentDraft = async (): Promise<{ ok: true; workflow: DesignerV2.Workflow } | { ok: false }> => {
    try {
      const workflow = await serializeFreshDraftWorkflow({
        getState: () => DesignerV2.store.getState(),
        isReady: DesignerV2.isActiveGraphMetadataReady,
        getLoadGeneration: DesignerV2.getActiveGraphLoadGeneration,
        serialize: (snapshot) =>
          DesignerV2.serializeBJSWorkflow(snapshot, {
            skipValidation: true,
            ignoreNonCriticalErrors: true,
          }),
        inFlightRef: isTransitionSerializingRef,
      });
      if (!workflow) {
        return { ok: false };
      }
      return { ok: true, workflow };
    } catch (error) {
      console.error('Failed to serialize draft workflow before toggling compare view:', error);
      return { ok: false };
    }
  };
  const handleToggleCompare = onToggleCompare
    ? async () => {
        const result = await serializeCurrentDraft();
        if (!result.ok) {
          return;
        }
        onToggleCompare(result.workflow);
      }
    : undefined;
  const handleToggleCompareDemo = onToggleCompareDemo
    ? async () => {
        if (isCompareDemo) {
          const result = await serializeCurrentDraft();
          if (!result.ok) {
            return;
          }
          onToggleCompareDemo(result.workflow);
          return;
        }
        onToggleCompareDemo();
      }
    : undefined;
  const bindings: CommandBarBindings = {
    isDarkMode: state.designerOptions.isDarkMode ?? false,
    isDirty: DesignerV2.useIsDesignerDirty(),
    numErrors: DesignerV2.useTotalNumErrors(),
    canUndo: DesignerV2.useCanUndo(),
    canRedo: DesignerV2.useCanRedo(),
    serialize: () => DesignerV2.serializeWorkflow(state),
    resetDirty: () => dispatch(DesignerV2.resetDesignerDirtyState(undefined)),
    openPanel: (panelMode) => dispatch(DesignerV2.openPanel({ panelMode })),
    undo: () => dispatch(DesignerV2.onUndoClick()),
    redo: () => dispatch(DesignerV2.onRedoClick()),
    isCompareView,
    isCompareDemo,
    onToggleCompare: handleToggleCompare,
    onToggleCompareDemo: handleToggleCompareDemo,
  };
  return <CommandBar {...bindings} />;
};

const CommandBar = ({
  isDarkMode,
  isDirty,
  numErrors,
  canUndo,
  canRedo,
  serialize,
  resetDirty,
  openPanel,
  undo,
  redo,
  isCompareView,
  isCompareDemo,
  onToggleCompare,
  onToggleCompareDemo,
}: CommandBarBindings) => {
  const [showSerialization, setShowSeralization] = useState(false);
  const [serializedWorkflow, setSerializedWorkflow] = useState<unknown>();
  const serializeCallback = () => {
    serialize().then((serialized) => setSerializedWorkflow(serialized));
    setShowSeralization(true);
  };

  const haveErrors = useMemo(() => numErrors > 0, [numErrors]);

  return (
    <div className="pseudo-command-bar" data-designer-viewport-inset="bottom">
      <ActionButton
        iconProps={{ iconName: 'Save' }}
        text="Save"
        disabled={!isDirty}
        onClick={() => {
          alert("Congrats you saved the workflow! (Not really, you're in standalone)");
          resetDirty();
        }}
      />
      <ActionButton
        iconProps={{ iconName: 'Clear' }}
        text="Discard"
        disabled={!isDirty}
        onClick={() => {
          resetDirty();
        }}
      />
      <ActionButton iconProps={{ iconName: 'Parameter' }} text="Workflow Parameters" onClick={() => openPanel('WorkflowParameters')} />
      <ActionButton iconProps={{ iconName: 'Link12' }} text="Connections" onClick={() => openPanel('Connection')} />
      <ActionButton iconProps={{ iconName: 'Code' }} text="Code View" onClick={serializeCallback} />
      <ActionButton
        iconProps={{
          iconName: haveErrors ? 'StatusErrorFull' : 'ErrorBadge',
          style: haveErrors ? { color: RUN_AFTER_COLORS[isDarkMode ? 'dark' : 'light']['FAILED'] } : undefined,
        }}
        text="Errors"
        onClick={() => openPanel('Error')}
        disabled={!haveErrors}
      />
      <ActionButton iconProps={{ iconName: 'Undo' }} text="Undo" onClick={undo} disabled={!canUndo} />
      <ActionButton iconProps={{ iconName: 'Redo' }} text="Redo" onClick={redo} disabled={!canRedo} />
      {onToggleCompare ? (
        <ActionButton
          iconProps={{ iconName: isCompareView && !isCompareDemo ? 'Cancel' : 'BranchCompare' }}
          text={isCompareView && !isCompareDemo ? 'Exit Compare' : 'Compare'}
          disabled={!!isCompareDemo}
          onClick={onToggleCompare}
        />
      ) : null}
      {onToggleCompareDemo ? (
        <ActionButton
          iconProps={{ iconName: isCompareDemo ? 'Cancel' : 'DiffSideBySide' }}
          text={isCompareDemo ? 'Exit Compare Demo' : 'Compare Demo'}
          onClick={onToggleCompareDemo}
        />
      ) : null}

      {/* Code view modal */}
      <Modal
        isOpen={showSerialization}
        onDismiss={() => setShowSeralization(false)}
        layerProps={{ eventBubblingEnabled: true }}
        styles={modalStyles}
      >
        <div style={{ padding: '24px' }}>
          <h1>Serialized Workflow</h1>
          <MonacoEditor
            language={EditorLanguage.json}
            value={JSON.stringify(serializedWorkflow, null, 2)}
            readOnly
            folding
            lineNumbers="on"
            scrollbar={{ horizontal: 'auto', vertical: 'auto' }}
            wordWrap="on"
            height="800px"
            width="800px"
          />
        </div>
      </Modal>
    </div>
  );
};
