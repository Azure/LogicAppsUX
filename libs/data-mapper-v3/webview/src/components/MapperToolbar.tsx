import {
  Badge,
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogTitle,
  makeStyles,
  Toolbar,
  ToolbarButton,
  ToolbarGroup,
  tokens,
} from '@fluentui/react-components';
import { Beaker20Regular, Bot20Regular, CloudArrowUp20Regular, ErrorCircle20Regular, PlayCircle20Regular } from '@fluentui/react-icons';
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MapperDialogSurface, VsCodeFluentProvider as FluentProvider, useTypographyStyles } from '../fluentTheme';
import { PublishDialog } from './PublishDialog';
import type { AzurePublishQuery, PublishContext, PublishDestination, PublishTarget } from '../../../src/protocol/publishProtocol';
import type { PageErrors } from './functoidIssues';

interface MapperToolbarViewProps {
  disabled: boolean;
  status: string;
  onCopilot(): void;
  loadPublishContext(): Promise<PublishContext>;
  loadAzureResources(query: AzurePublishQuery): Promise<PublishDestination[]>;
  onPublish(target: PublishTarget): Promise<boolean>;
  onTest(): void;
  onValidateAndCompile(): void;
  pageErrors: PageErrors[];
  onRevealError(pageId: string, functoidId: string): void;
}

const useStyles = makeStyles({
  toolbar: {
    boxSizing: 'border-box',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spacingHorizontalS,
    width: '100%',
    minHeight: '40px',
    padding: `0 ${tokens.spacingHorizontalS}`,
    flexShrink: 0,
    overflowX: 'auto',
    backgroundColor: 'var(--vscode-panel-background, var(--vscode-editor-background))',
    borderBottom: '1px solid var(--vscode-panel-border, transparent)',
  },
  group: {
    display: 'flex',
    gap: tokens.spacingHorizontalXS,
  },
  command: {
    color: 'var(--vscode-foreground)',
  },
  newBadge: {
    marginLeft: tokens.spacingHorizontalXS,
    flexShrink: 0,
  },
  primaryCommand: {
    color: 'var(--vscode-textLink-foreground)',
  },
  status: {
    marginLeft: 'auto',
    color: 'var(--vscode-descriptionForeground)',
  },
  statusActive: {
    color: 'var(--vscode-textLink-foreground, var(--vscode-foreground))',
  },
  showErrors: {
    flexShrink: 0,
    color: 'var(--vscode-errorForeground, var(--vscode-foreground))',
  },
  errorList: {
    display: 'grid',
    gap: tokens.spacingVerticalS,
    paddingLeft: tokens.spacingHorizontalL,
    marginBottom: tokens.spacingVerticalM,
  },
  errorLink: {
    justifyContent: 'flex-start',
    minWidth: 0,
    paddingLeft: 0,
    textAlign: 'left',
    whiteSpace: 'normal',
    color: 'var(--vscode-textLink-foreground, var(--vscode-foreground))',
    textDecorationLine: 'underline',
  },
  errorContent: { overflowY: 'auto', minHeight: 0 },
});

function MapperToolbarView({
  disabled,
  status,
  onCopilot,
  loadPublishContext,
  loadAzureResources,
  onPublish,
  onTest,
  onValidateAndCompile,
  pageErrors,
  onRevealError,
}: MapperToolbarViewProps): React.ReactElement {
  const styles = useStyles();
  const typographyStyles = useTypographyStyles();
  const [publishOpen, setPublishOpen] = React.useState(false);
  const [errorsOpen, setErrorsOpen] = React.useState(false);
  const affectedPages = pageErrors.filter(({ errors }) => errors.length > 0);

  return (
    // An inline style: Fluent copies provider classes onto its dialog portal, and `display: contents` there drops its z-index.
    <FluentProvider style={{ display: 'contents' }}>
      <Toolbar className={`mapper-toolbar ${styles.toolbar} ${typographyStyles.base}`} aria-label="Map commands">
        <ToolbarGroup className={styles.group}>
          <ToolbarButton
            id="btn-validate-compile"
            className={styles.primaryCommand}
            icon={<PlayCircle20Regular />}
            disabled={disabled}
            onClick={onValidateAndCompile}
          >
            Validate and Compile
          </ToolbarButton>
          <ToolbarButton id="btn-test-map" className={styles.command} icon={<Beaker20Regular />} disabled={disabled} onClick={onTest}>
            Test Map
          </ToolbarButton>
          <ToolbarButton
            id="btn-deploy-logicapp"
            className={styles.command}
            icon={<CloudArrowUp20Regular />}
            disabled={disabled}
            onClick={() => setPublishOpen(true)}
          >
            Publish
            <Badge appearance="tint" color="success" size="small" className={styles.newBadge}>
              New
            </Badge>
          </ToolbarButton>
          <ToolbarButton id="btn-copilot" className={styles.primaryCommand} icon={<Bot20Regular />} disabled={disabled} onClick={onCopilot}>
            Assistant
            <Badge appearance="tint" color="success" size="small" className={styles.newBadge}>
              New
            </Badge>
          </ToolbarButton>
        </ToolbarGroup>
        <span className={`${styles.status} ${status ? styles.statusActive : ''}`} id="toolbar-status" role="status">
          {status}
        </span>
        {affectedPages.length > 0 && (
          <ToolbarButton
            className={styles.showErrors}
            icon={<ErrorCircle20Regular />}
            disabled={disabled}
            onClick={() => setErrorsOpen(true)}
          >
            Show Errors
          </ToolbarButton>
        )}
      </Toolbar>
      <PublishDialog
        open={publishOpen}
        onClose={() => setPublishOpen(false)}
        loadContext={loadPublishContext}
        loadAzureResources={loadAzureResources}
        onPublish={onPublish}
      />
      <Dialog open={errorsOpen} onOpenChange={(_event, { open }) => setErrorsOpen(open)}>
        <MapperDialogSurface>
          <DialogBody>
            <DialogTitle>Map Errors</DialogTitle>
            <DialogContent className={styles.errorContent}>
              {affectedPages.length === 0 ? (
                <p>No functoid errors found.</p>
              ) : (
                affectedPages.map(({ pageId, name, errors }) => (
                  <section key={pageId}>
                    <h3>
                      {name} ({errors.length} {errors.length === 1 ? 'error' : 'errors'})
                    </h3>
                    <ul className={styles.errorList}>
                      {errors.map(({ functoidId, name, message, guidance }) => (
                        <li key={`${functoidId}:${message}`}>
                          <Button
                            appearance="subtle"
                            className={styles.errorLink}
                            onClick={() => {
                              setErrorsOpen(false);
                              onRevealError(pageId, functoidId);
                            }}
                          >
                            {name}: {message}
                          </Button>
                          {guidance && <p>{guidance}</p>}
                        </li>
                      ))}
                    </ul>
                  </section>
                ))
              )}
            </DialogContent>
            <DialogActions>
              <Button appearance="primary" onClick={() => setErrorsOpen(false)}>
                Close
              </Button>
            </DialogActions>
          </DialogBody>
        </MapperDialogSurface>
      </Dialog>
    </FluentProvider>
  );
}

export class MapperToolbar extends HTMLElement {
  private reactRoot: Root | null = null;
  private props: MapperToolbarViewProps = {
    disabled: true,
    status: '',
    onCopilot: () => {},
    loadPublishContext: async () => {
      throw new Error('The mapper is not ready to publish.');
    },
    loadAzureResources: async () => [],
    onPublish: async () => false,
    onTest: () => {},
    onValidateAndCompile: () => {},
    pageErrors: [],
    onRevealError: () => {},
  };

  public configure(props: MapperToolbarViewProps): void {
    this.props = props;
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
    this.reactRoot.render(<MapperToolbarView {...this.props} />);
  }
}

customElements.define('biztalk-mapper-toolbar', MapperToolbar);

declare global {
  interface HTMLElementTagNameMap {
    'biztalk-mapper-toolbar': MapperToolbar;
  }
}
