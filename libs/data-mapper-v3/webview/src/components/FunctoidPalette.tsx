import { Button, FluentProvider, Input, makeStyles } from '@fluentui/react-components';
import {
  ChevronDoubleLeft20Regular,
  ChevronDoubleRight20Regular,
  ChevronDown12Regular,
  ChevronRight12Regular,
  Search16Regular,
} from '@fluentui/react-icons';
// biome-ignore lint/style/useImportType: The classic JSX transform requires React at runtime.
import React, { useMemo, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { getVsCodeFluentTheme } from '../fluentTheme';
import { getFunctoidBrand, getFunctoidIcon } from './functoidCategoryIcons';
import { getFunctoidDisplayName } from './functoidDisplayName';
import type { FunctoidSummary, MapperMode } from '../../../src/protocol/mapEditorProtocol';
import { getFunctoidUnavailableReason, isFunctoidAvailableInMode } from './mapperCapabilities';
import type { MapperSnippetDefinition, MapperSnippetId } from './mapperSnippets';

const useStyles = makeStyles({
  header: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: '4px 8px 4px 12px',
    fontWeight: 600,
    fontSize: '11px',
    textTransform: 'uppercase',
    letterSpacing: '0.5px',
    color: 'var(--vscode-sideBarSectionHeader-foreground)',
    backgroundColor: 'var(--vscode-sideBarSectionHeader-background)',
    borderBottom: '1px solid var(--vscode-panel-border, #333)',
  },
  collapsedStrip: {
    display: 'flex',
    justifyContent: 'center',
    padding: '6px 0',
  },
  search: { width: 'calc(100% - 16px)', margin: '6px 8px', fontSize: '11px' },
  categoryHeader: {
    display: 'flex',
    width: '100%',
    minHeight: '30px',
    alignItems: 'center',
    justifyContent: 'flex-start',
    gap: '6px',
    padding: '0 10px',
    cursor: 'pointer',
    fontSize: '14px',
    fontWeight: 600,
    color: 'var(--vscode-foreground)',
    ':hover': { backgroundColor: 'var(--vscode-list-hoverBackground, #2a2d2e)' },
    '& .fui-Button__content': {
      display: 'flex',
      flex: 1,
      minWidth: 0,
      alignItems: 'center',
      justifyContent: 'flex-start',
      textAlign: 'left',
    },
  },
  categoryCount: { marginLeft: 'auto', fontSize: '9px', color: 'var(--vscode-descriptionForeground)' },
  categoryItems: { padding: '2px 10px 4px 15px' },
  item: {
    display: 'flex',
    width: '100%',
    height: '30px',
    minHeight: '30px',
    alignItems: 'center',
    justifyContent: 'flex-start',
    padding: '1px 4px',
    cursor: 'grab',
    fontSize: '13px',
    borderRadius: '3px',
    textAlign: 'left',
    ':active': { cursor: 'grabbing' },
    ':hover': { backgroundColor: 'var(--vscode-list-hoverBackground, #2a2d2e)' },
    '&:disabled': {
      color: 'var(--vscode-disabledForeground, #858585)',
      opacity: 0.45,
      cursor: 'not-allowed',
      ':active': { cursor: 'not-allowed' },
      ':hover': { backgroundColor: 'transparent' },
    },
  },
  itemContent: {
    display: 'flex',
    flex: 1,
    width: '100%',
    minWidth: 0,
    alignItems: 'center',
    justifyContent: 'flex-start',
    gap: '8px',
    textAlign: 'left',
  },
  itemIcon: {
    width: '18px',
    height: '18px',
    flex: '0 0 18px',
    borderRadius: '50%',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    fontSize: '12px',
  },
  itemName: { minWidth: 0, overflow: 'hidden', fontSize: '13px', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
});

export interface FunctoidPaletteItem {
  id: number;
  name: string;
  category?: string;
  tooltip?: string;
  description?: string;
  liquidOnly?: boolean;
  liquidSupport?: FunctoidSummary['liquidSupport'];
}

interface FunctoidPaletteViewProps {
  functoids: FunctoidPaletteItem[];
  collapsed: boolean;
  mode: MapperMode;
  snippets: readonly MapperSnippetDefinition[];
  onInsertSnippet(id: MapperSnippetId): void;
  onSelect(functoid: FunctoidPaletteItem): void;
  onCollapsedChange(collapsed: boolean): void;
}

function FunctoidPaletteView({
  functoids,
  collapsed,
  mode,
  snippets,
  onInsertSnippet,
  onSelect,
  onCollapsedChange,
}: FunctoidPaletteViewProps): React.ReactElement {
  const styles = useStyles();
  const [expandedCategories, setExpandedCategories] = useState(() => new Set(['String', 'Math', 'Logical']));
  const [searchTerm, setSearchTerm] = useState('');
  const groups = useMemo(() => {
    const grouped = new Map<string, FunctoidPaletteItem[]>();
    for (const functoid of functoids) {
      const category = functoid.category || 'Custom';
      grouped.set(category, [...(grouped.get(category) || []), functoid]);
    }
    return grouped;
  }, [functoids]);

  const toggleCategory = (category: string): void => {
    setExpandedCategories((current) => {
      const next = new Set(current);
      if (next.has(category)) {
        next.delete(category);
      } else {
        next.add(category);
      }
      return next;
    });
  };

  if (collapsed) {
    return (
      <FluentProvider theme={getVsCodeFluentTheme()} style={{ display: 'contents' }}>
        <div className={styles.collapsedStrip}>
          <Button
            appearance="subtle"
            size="small"
            aria-label="Expand functoids"
            title="Expand functoids"
            icon={<ChevronDoubleRight20Regular />}
            onClick={() => onCollapsedChange(false)}
          />
        </div>
      </FluentProvider>
    );
  }

  return (
    <FluentProvider theme={getVsCodeFluentTheme()} style={{ display: 'contents' }}>
      <div className={styles.header}>
        <span>Functoids</span>
        <Button
          appearance="subtle"
          size="small"
          aria-label="Collapse functoids"
          title="Collapse functoids"
          icon={<ChevronDoubleLeft20Regular />}
          onClick={() => onCollapsedChange(true)}
        />
      </div>
      <Input
        className={styles.search}
        placeholder="Search functoids..."
        size="small"
        contentBefore={<Search16Regular />}
        value={searchTerm}
        onChange={(_event, data) => setSearchTerm(data.value)}
      />
      {mode === 'liquid' && snippets.some((snippet) => snippet.label.toLowerCase().includes(searchTerm.toLowerCase())) && (
        <div className="palette-category">
          <div className={styles.categoryHeader}>Snippets</div>
          <div className={styles.categoryItems}>
            {snippets
              .filter((snippet) => snippet.label.toLowerCase().includes(searchTerm.toLowerCase()))
              .map((snippet) => (
                <Button
                  key={snippet.id}
                  appearance="transparent"
                  className={`palette-item ${styles.item}`}
                  title="Connect the source array to Iteration, and the final functoid to a target field inside the mapped array."
                  onClick={() => onInsertSnippet(snippet.id)}
                >
                  {snippet.label}
                </Button>
              ))}
          </div>
        </div>
      )}
      {Array.from(groups, ([category, items]) => {
        const filteredItems = searchTerm ? items.filter((item) => item.name.toLowerCase().includes(searchTerm.toLowerCase())) : items;
        if (filteredItems.length === 0) {
          return null;
        }

        const isExpanded = expandedCategories.has(category) || searchTerm.length > 0;
        const brand = getFunctoidBrand(category);
        return (
          <div className="palette-category" key={category}>
            <Button
              appearance="transparent"
              className={`category-header ${styles.categoryHeader}`}
              icon={isExpanded ? <ChevronDown12Regular /> : <ChevronRight12Regular />}
              onClick={() => toggleCategory(category)}
            >
              <span className="category-name">{category}</span>
              <span className={styles.categoryCount}>{filteredItems.length}</span>
            </Button>
            {isExpanded && (
              <div className={styles.categoryItems}>
                {filteredItems.map((item) => {
                  const FunctoidIcon = getFunctoidIcon(item.name, category);
                  const available = isFunctoidAvailableInMode(item, mode);
                  const unavailableReason = getFunctoidUnavailableReason(item, mode);
                  return (
                    <span key={item.id} title={available ? undefined : unavailableReason}>
                      <Button
                        appearance="transparent"
                        className={`palette-item ${styles.item}`}
                        title={available ? item.tooltip || item.description || '' : unavailableReason}
                        disabled={!available}
                        draggable={available}
                        onClick={() => onSelect(item)}
                        onDragStart={(event) => {
                          event.dataTransfer.setData('functoid', JSON.stringify(item));
                        }}
                      >
                        <span className={`${styles.itemContent} palette-item-content`}>
                          <span className={`${styles.itemIcon} item-icon`} style={{ backgroundColor: brand.color, color: brand.iconColor }}>
                            <FunctoidIcon />
                          </span>
                          <span className={`${styles.itemName} item-name`}>{getFunctoidDisplayName(item.name)}</span>
                        </span>
                      </Button>
                    </span>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
    </FluentProvider>
  );
}

export class FunctoidPalette extends HTMLElement {
  private reactRoot: Root | null = null;
  private functoids: FunctoidPaletteItem[] = [];
  private onSelect: (functoid: FunctoidPaletteItem) => void = () => {};
  private renderVersion = 0;
  private collapsed = false;
  private mode: MapperMode = 'incomplete';
  private snippets: readonly MapperSnippetDefinition[] = [];
  private onInsertSnippet: (id: MapperSnippetId) => void = () => {};

  public configure(
    functoids: FunctoidPaletteItem[],
    onSelect: (functoid: FunctoidPaletteItem) => void,
    mode: MapperMode = 'incomplete',
    snippets: readonly MapperSnippetDefinition[] = [],
    onInsertSnippet: (id: MapperSnippetId) => void = () => {}
  ): void {
    this.functoids = functoids;
    this.onSelect = onSelect;
    this.mode = mode;
    this.snippets = snippets;
    this.onInsertSnippet = onInsertSnippet;
    this.renderVersion++;
    this.renderReact();
  }

  public connectedCallback(): void {
    this.renderReact();
  }

  public disconnectedCallback(): void {
    this.reactRoot?.unmount();
    this.reactRoot = null;
  }

  private renderReact(): void {
    if (!this.isConnected) {
      return;
    }
    this.reactRoot ??= createRoot(this);
    this.toggleAttribute('collapsed', this.collapsed);
    this.reactRoot.render(
      <FunctoidPaletteView
        key={this.renderVersion}
        functoids={this.functoids}
        collapsed={this.collapsed}
        mode={this.mode}
        snippets={this.snippets}
        onInsertSnippet={this.onInsertSnippet}
        onSelect={this.onSelect}
        onCollapsedChange={(collapsed) => {
          this.collapsed = collapsed;
          this.renderReact();
        }}
      />
    );
  }
}

customElements.define('biztalk-functoid-palette', FunctoidPalette);

declare global {
  interface HTMLElementTagNameMap {
    'biztalk-functoid-palette': FunctoidPalette;
  }
}
