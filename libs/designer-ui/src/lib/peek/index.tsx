import { MonacoEditor } from '../editor/monaco';
import { EditorLanguage } from '@microsoft/logic-apps-shared';
import { usePeekStyles } from './styles';

export * from './editableCodeView';

export interface PeekProps {
  input: string;
  originalValue?: string;
  showDiff?: boolean;
}

export function Peek({ input, originalValue, showDiff }: PeekProps): JSX.Element {
  const styles = usePeekStyles();
  const options = {
    contextmenu: false,
    fontSize: 13,
    lineNumbers: (showDiff ? 'on' : 'off') as 'on' | 'off',
    readOnly: true,
    scrollBeyondLastLine: false,
    wordWrap: 'on' as const,
    defaultValue: '',
    folding: false,
  };

  return (
    <div data-automation-id="msla-peek" className={`msla-card-inner-body ${styles.root}`}>
      <MonacoEditor
        className={'msla-monaco-peek'}
        value={input}
        originalValue={showDiff ? (originalValue ?? '') : undefined}
        showMerge={showDiff}
        mergeMode={showDiff ? 'unified' : undefined}
        fontSize={options.fontSize}
        readOnly={options.readOnly}
        folding={options.folding}
        lineNumbers={options.lineNumbers}
        wordWrap={options.wordWrap}
        language={EditorLanguage.json}
        label="code-view"
        noBorder
        monacoContainerStyle={{ height: '100%' }}
      />
    </div>
  );
}
