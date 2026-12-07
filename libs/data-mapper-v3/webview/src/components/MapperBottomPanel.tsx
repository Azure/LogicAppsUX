import { Button, FluentProvider, makeStyles, mergeClasses } from '@fluentui/react-components';
// biome-ignore lint/style/useImportType: The classic JSX transform requires React at runtime.
import React, { useEffect, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { MapperMode, MapperProblem } from '../../../src/protocol/mapEditorProtocol';
import { getVsCodeFluentTheme } from '../fluentTheme';

const editorFont = 'var(--vscode-editor-font-family, Consolas, "Courier New", monospace)';

const useStyles = makeStyles({
  panel: {
    display: 'flex',
    flexDirection: 'column',
    borderTop: '1px solid var(--vscode-panel-border, #444)',
    backgroundColor: 'var(--vscode-editor-background, #1e1e1e)',
    minHeight: '36px',
    maxHeight: '350px',
    transition: 'max-height 0.2s ease',
  },
  collapsed: { maxHeight: '36px', overflow: 'hidden' },
  header: {
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    flexWrap: 'wrap',
    padding: '4px 8px',
    backgroundColor: 'var(--vscode-sideBar-background, #252526)',
    borderBottom: '1px solid var(--vscode-panel-border, #444)',
    flexShrink: 0,
  },
  tabs: { display: 'flex', gap: '2px' },
  tab: {
    backgroundColor: 'transparent',
    border: 'none',
    color: 'var(--vscode-foreground, #ccc)',
    padding: '4px 12px',
    cursor: 'pointer',
    fontSize: '12px',
    borderBottom: '2px solid transparent',
    opacity: 0.7,
    ':hover': { opacity: 1 },
  },
  tabActive: { opacity: 1, borderBottomColor: 'var(--vscode-focusBorder, #007fd4)', color: 'var(--vscode-foreground, #fff)' },
  actions: { display: 'flex', gap: '4px', alignItems: 'center' },
  body: { flex: 1, overflow: 'hidden', minHeight: 0 },
  content: { display: 'none', height: '100%' },
  contentActive: { display: 'flex', height: '250px' },
  editor: {
    width: '100%',
    height: '100%',
    backgroundColor: 'var(--vscode-editor-background, #1e1e1e)',
    color: 'var(--vscode-editor-foreground, #d4d4d4)',
    border: 'none',
    padding: '8px 12px',
    fontFamily: editorFont,
    fontSize: '13px',
    lineHeight: 1.5,
    resize: 'none',
    outline: 'none',
    tabSize: 2,
    whiteSpace: 'pre',
    overflow: 'auto',
  },
  output: {
    width: '100%',
    height: '100%',
    backgroundColor: 'var(--vscode-editor-background, #1e1e1e)',
    color: 'var(--vscode-editor-foreground, #d4d4d4)',
    border: 'none',
    padding: '8px 12px',
    margin: 0,
    fontFamily: editorFont,
    fontSize: '13px',
    lineHeight: 1.5,
    whiteSpace: 'pre-wrap',
    overflow: 'auto',
  },
  outputError: { color: 'var(--vscode-errorForeground, #f48771)' },
  outputPanel: { flexDirection: 'column' },
  liquidLine: {
    '::before': {
      content: 'attr(data-line)',
      display: 'inline-block',
      width: '4em',
      paddingRight: '1em',
      textAlign: 'right',
      color: 'var(--vscode-editorLineNumber-foreground, #858585)',
      userSelect: 'none',
    },
  },
  liquidErrorLine: { backgroundColor: 'var(--vscode-editorError-background, var(--vscode-inputValidation-errorBackground, #5a1d1d))' },
});

export interface LiquidErrorLocation {
  line: number;
  column: number;
}

export function liquidErrorLocation(error: string | undefined, template: string): LiquidErrorLocation | undefined {
  if (!template || !error) {
    return undefined;
  }
  const match = /^Liquid (?:template parse|render) error at template line ([1-9]\d*), column ([1-9]\d*):/.exec(error);
  if (!match) {
    return undefined;
  }
  const line = Number(match[1]);
  const column = Number(match[2]);
  const lines = template.split(/\r\n|\r|\n/);
  return Number.isSafeInteger(line) && Number.isSafeInteger(column) && line <= lines.length && column <= lines[line - 1].length + 1
    ? { line, column }
    : undefined;
}

export type BottomPanelTab = 'instance' | 'output' | 'liquid' | 'problems';

export interface BottomPanelCallbacks {
  onGenerateInstance(): void;
  onRunTest(): void;
  onProblemSelect?(problem: MapperProblem): void;
  onViewStateChange?(tab: BottomPanelTab, collapsed: boolean): void;
}

interface BottomPanelViewProps extends BottomPanelCallbacks {
  hasMap: boolean;
  activeTab: BottomPanelTab;
  collapsed: boolean;
  inputXml: string;
  output: string;
  outputError: boolean;
  mode: MapperMode;
  liquid: string;
  problems: MapperProblem[];
  diagnostics: string[];
  liquidError?: LiquidErrorLocation;
  onTabChange(tab: BottomPanelTab): void;
  onToggleCollapsed(): void;
  onInputChange(value: string): void;
}

function BottomPanelView(props: BottomPanelViewProps): React.ReactElement {
  const styles = useStyles();
  const { hasMap, activeTab, collapsed, inputXml, output, outputError, mode, liquid, problems, diagnostics } = props;
  const json = mode === 'liquid';
  const errorLineRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (activeTab === 'liquid' && props.liquidError) {
      errorLineRef.current?.focus({ preventScroll: true });
      errorLineRef.current?.scrollIntoView?.({ block: 'center' });
    }
  }, [activeTab, props.liquidError]);
  return (
    <FluentProvider theme={getVsCodeFluentTheme()} style={{ display: 'contents' }}>
      <div
        className={collapsed ? `bottom-panel collapsed ${mergeClasses(styles.panel, styles.collapsed)}` : `bottom-panel ${styles.panel}`}
      >
        <div className={styles.header}>
          <div className={styles.tabs} role="tablist" aria-label="Map test and compilation results">
            <button
              type="button"
              id="mapper-input-tab"
              role="tab"
              aria-selected={activeTab === 'instance'}
              aria-controls="mapper-input-panel"
              className={mergeClasses(styles.tab, activeTab === 'instance' && styles.tabActive)}
              onClick={() => props.onTabChange('instance')}
            >
              {json ? '📝 Input (JSON)' : '📝 Input Instance'}
            </button>
            <button
              type="button"
              id="mapper-output-tab"
              role="tab"
              aria-selected={activeTab === 'output'}
              aria-controls="mapper-output-panel"
              className={mergeClasses(styles.tab, activeTab === 'output' && styles.tabActive)}
              onClick={() => props.onTabChange('output')}
            >
              {json ? '📤 Test Output (JSON)' : '📤 Test Output'}
            </button>
            {json && (
              <button
                type="button"
                id="mapper-liquid-tab"
                role="tab"
                aria-selected={activeTab === 'liquid'}
                aria-controls="mapper-liquid-panel"
                className={mergeClasses(styles.tab, activeTab === 'liquid' && styles.tabActive)}
                onClick={() => props.onTabChange('liquid')}
              >
                🧩 Liquid
              </button>
            )}
            <button
              type="button"
              id="mapper-problems-tab"
              role="tab"
              aria-selected={activeTab === 'problems'}
              aria-controls="mapper-problems-panel"
              className={mergeClasses(styles.tab, activeTab === 'problems' && styles.tabActive)}
              onClick={() => props.onTabChange('problems')}
            >
              ⚠ Problems ({problems.length})
            </button>
          </div>
          <div className={styles.actions}>
            <Button size="small" disabled={!hasMap} onClick={props.onGenerateInstance}>
              Generate Instance
            </Button>
            <Button size="small" appearance="primary" disabled={!hasMap} onClick={props.onRunTest}>
              ▶ Test Map
            </Button>
            <Button size="small" aria-label={collapsed ? 'Expand map results' : 'Collapse map results'} onClick={props.onToggleCollapsed}>
              {collapsed ? '▲' : '▼'}
            </Button>
          </div>
        </div>
        <div className={styles.body}>
          <div
            id="mapper-input-panel"
            role="tabpanel"
            aria-labelledby="mapper-input-tab"
            hidden={activeTab !== 'instance'}
            className={mergeClasses(styles.content, activeTab === 'instance' && styles.contentActive)}
          >
            <textarea
              className={styles.editor}
              aria-label={json ? 'Input JSON' : 'Input XML'}
              spellCheck={false}
              placeholder={
                json
                  ? "Paste source JSON here or click 'Generate Instance', then click 'Test Map'..."
                  : "Paste source XML here or click 'Generate Instance' to auto-generate, then click 'Test Map'..."
              }
              defaultValue={inputXml}
              onChange={(event) => props.onInputChange(event.target.value)}
            />
          </div>
          <div
            id="mapper-output-panel"
            role="tabpanel"
            aria-labelledby="mapper-output-tab"
            hidden={activeTab !== 'output'}
            className={mergeClasses(styles.content, activeTab === 'output' && styles.contentActive, styles.outputPanel)}
          >
            {json && props.liquidError && (
              <Button size="small" onClick={() => props.onTabChange('liquid')}>
                View Liquid template line {props.liquidError.line}, column {props.liquidError.column}
              </Button>
            )}
            <pre className={mergeClasses(styles.output, outputError && styles.outputError)} tabIndex={0}>
              {output}
              {diagnostics.length > 0 ? `\n\n${diagnostics.join('\n')}` : ''}
            </pre>
          </div>
          {json && (
            <div
              id="mapper-liquid-panel"
              role="tabpanel"
              aria-labelledby="mapper-liquid-tab"
              hidden={activeTab !== 'liquid'}
              className={mergeClasses(styles.content, activeTab === 'liquid' && styles.contentActive)}
            >
              <pre className={styles.output} role="document" aria-label="Read-only Liquid template preview" tabIndex={0}>
                {liquid
                  ? liquid.split(/(\r\n|\r|\n)/).map((part, index) => {
                      if (index % 2 === 1) {
                        return part;
                      }
                      const line = index / 2 + 1;
                      const highlighted = props.liquidError?.line === line;
                      return (
                        <span
                          key={index}
                          ref={highlighted ? errorLineRef : undefined}
                          data-line={line}
                          tabIndex={highlighted ? -1 : undefined}
                          role={highlighted ? 'group' : undefined}
                          aria-label={highlighted ? `Liquid template line ${line}, column ${props.liquidError?.column}` : undefined}
                          className={mergeClasses(styles.liquidLine, highlighted && styles.liquidErrorLine)}
                        >
                          {part}
                        </span>
                      );
                    })
                  : 'Compile the map to preview its Liquid template.'}
              </pre>
            </div>
          )}
          <div
            id="mapper-problems-panel"
            role="tabpanel"
            aria-labelledby="mapper-problems-tab"
            hidden={activeTab !== 'problems'}
            className={mergeClasses(styles.content, activeTab === 'problems' && styles.contentActive)}
          >
            <div className={styles.output} aria-live="polite">
              {problems.length === 0 ? (
                'No problems.'
              ) : (
                <ul>
                  {problems.map((problem, index) => (
                    <li key={`${problem.severity}-${problem.pageId ?? ''}-${problem.elementId ?? ''}-${index}`}>
                      {props.onProblemSelect && (problem.elementId || problem.targetPath) ? (
                        <button type="button" onClick={() => props.onProblemSelect?.(problem)}>
                          {problem.severity === 'error' ? 'Error' : 'Warning'}: {problem.message}
                        </button>
                      ) : (
                        <span>
                          {problem.severity === 'error' ? 'Error' : 'Warning'}: {problem.message}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      </div>
    </FluentProvider>
  );
}

export class MapperBottomPanel extends HTMLElement {
  private reactRoot: Root | null = null;
  private callbacks: BottomPanelCallbacks | null = null;
  private hasMap = false;
  private activeTab: BottomPanelTab = 'instance';
  private collapsed = true;
  private inputXml = '';
  private output = '';
  private outputError = false;
  private inputVersion = 0;
  private mode: MapperMode = 'incomplete';
  private liquid = '';
  private liquidError?: LiquidErrorLocation;
  private problems: MapperProblem[] = [];
  private diagnostics: string[] = [];

  public configure(
    hasMap: boolean,
    activeTab: BottomPanelTab,
    collapsed: boolean,
    callbacks: BottomPanelCallbacks,
    mode: MapperMode = 'incomplete'
  ): void {
    this.hasMap = hasMap;
    this.activeTab = activeTab === 'liquid' && mode !== 'liquid' ? 'instance' : activeTab;
    this.collapsed = collapsed;
    this.callbacks = callbacks;
    this.mode = mode;
    this.renderReact();
  }

  public getInputXml(): string {
    return this.inputXml.trim();
  }

  public setInputXml(value: string): void {
    this.inputXml = value;
    this.inputVersion++;
    this.renderReact();
  }

  public setOutput(text: string, isError: boolean): void {
    this.output = text;
    this.outputError = isError;
    this.renderReact();
  }

  public setDiagnostics(diagnostics: string[]): void {
    this.diagnostics = diagnostics;
    this.renderReact();
  }

  public setLiquid(template: string): void {
    this.liquid = template;
    this.liquidError = undefined;
    this.renderReact();
  }

  public setLiquidError(error?: string): void {
    this.liquidError = this.mode === 'liquid' ? liquidErrorLocation(error, this.liquid) : undefined;
    this.renderReact();
  }

  public setProblems(problems: MapperProblem[]): void {
    this.problems = problems;
    this.renderReact();
  }

  public setActiveTab(tab: BottomPanelTab): void {
    this.activeTab = tab;
    this.renderReact();
  }

  public setCollapsed(collapsed: boolean): void {
    this.collapsed = collapsed;
    this.renderReact();
  }

  public connectedCallback(): void {
    this.style.display = 'contents';
    this.renderReact();
  }

  public disconnectedCallback(): void {
    this.reactRoot?.unmount();
    this.reactRoot = null;
  }

  private renderReact(): void {
    if (!this.isConnected || !this.callbacks) {
      return;
    }
    this.reactRoot ??= createRoot(this);
    this.reactRoot.render(
      <BottomPanelView
        key={this.inputVersion}
        hasMap={this.hasMap}
        activeTab={this.activeTab}
        collapsed={this.collapsed}
        inputXml={this.inputXml}
        output={this.output}
        outputError={this.outputError}
        mode={this.mode}
        liquid={this.liquid}
        liquidError={this.liquidError}
        problems={this.problems}
        diagnostics={this.diagnostics}
        onGenerateInstance={this.callbacks.onGenerateInstance}
        onRunTest={this.callbacks.onRunTest}
        onProblemSelect={this.callbacks.onProblemSelect}
        onTabChange={(tab) => {
          this.activeTab = tab;
          this.collapsed = false;
          this.callbacks?.onViewStateChange?.(this.activeTab, this.collapsed);
          this.renderReact();
        }}
        onToggleCollapsed={() => {
          this.collapsed = !this.collapsed;
          this.callbacks?.onViewStateChange?.(this.activeTab, this.collapsed);
          this.renderReact();
        }}
        onInputChange={(value) => {
          this.inputXml = value;
        }}
      />
    );
  }
}

customElements.define('biztalk-mapper-bottom-panel', MapperBottomPanel);

declare global {
  interface HTMLElementTagNameMap {
    'biztalk-mapper-bottom-panel': MapperBottomPanel;
  }
}
