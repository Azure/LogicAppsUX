import {
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Field,
  FluentProvider,
  Input,
  Select,
  makeStyles,
  mergeClasses,
  tokens,
} from '@fluentui/react-components';
// biome-ignore lint/style/useImportType: The classic JSX transform requires React at runtime.
import React, { useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { SourceLinkOption, TargetLinkOption, type JsonLinkOptions } from '../../../src/model/mapModel';
import type { MapperMode } from '../../../src/protocol/mapEditorProtocol';
import { getVsCodeFluentTheme, useTypographyStyles } from '../fluentTheme';
import { JsonLoopOptions, toJsonLoopOptions, validJsonLoopCount } from './JsonLoopOptions';

export interface LinkPropertiesResult {
  label?: string;
  sourceLinkOption?: SourceLinkOption;
  targetLinkOption?: TargetLinkOption;
  jsonOptions?: JsonLinkOptions;
}

export interface LinkPropertiesViewModel extends LinkPropertiesResult {
  source: string;
  target: string;
  selectionCount?: number;
  mode?: MapperMode;
  mixedFields?: { label: boolean; sourceLinkOption: boolean; targetLinkOption: boolean };
  showJsonScalarOptions?: boolean;
  showNullWhenMissing?: boolean;
  showJsonLoopOptions?: boolean;
}

interface LinkPropertiesCallbacks {
  onSave(result: LinkPropertiesResult): void;
  onCancel(): void;
}

const useStyles = makeStyles({
  surface: { width: '520px', maxWidth: '90vw', maxHeight: '90vh', display: 'flex', flexDirection: 'column' },
  body: { flex: 1, minHeight: 0, minWidth: 0, gridTemplateRows: 'auto minmax(0, 1fr) auto' },
  content: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spacingVerticalM,
    minHeight: 0,
    overflowY: 'auto',
  },
});

function LinkPropertiesDialogView({
  model,
  onSave,
  onCancel,
}: { model: LinkPropertiesViewModel } & LinkPropertiesCallbacks): React.ReactElement {
  const styles = useStyles();
  const typographyStyles = useTypographyStyles();
  const [label, setLabel] = useState(model.label ?? '');
  const [sourceLinkOption, setSourceLinkOption] = useState<SourceLinkOption | ''>(
    model.mixedFields?.sourceLinkOption ? '' : (model.sourceLinkOption ?? SourceLinkOption.ValueCopy)
  );
  const [targetLinkOption, setTargetLinkOption] = useState<TargetLinkOption | ''>(
    model.mixedFields?.targetLinkOption ? '' : (model.targetLinkOption ?? TargetLinkOption.Flattening)
  );
  const [labelChanged, setLabelChanged] = useState(false);
  const [sourceChanged, setSourceChanged] = useState(false);
  const [targetChanged, setTargetChanged] = useState(false);
  const [omitWhenEmpty, setOmitWhenEmpty] = useState(model.jsonOptions?.omitWhenEmpty ?? false);
  const [nullWhenMissing, setNullWhenMissing] = useState(model.jsonOptions?.nullWhenMissing ?? false);
  const [loopOptions, setLoopOptions] = useState(() => ({
    reverse: model.jsonOptions?.reverse ?? false,
    skip: model.jsonOptions?.skip?.toString() ?? '',
    take: model.jsonOptions?.take?.toString() ?? '',
  }));
  const [jsonChanged, setJsonChanged] = useState(false);
  const bulk = (model.selectionCount ?? 1) > 1;
  const liquid = model.mode === 'liquid';
  const hasLegacyTarget =
    model.mixedFields?.targetLinkOption || (model.targetLinkOption !== undefined && model.targetLinkOption !== TargetLinkOption.Flattening);

  return (
    <FluentProvider theme={getVsCodeFluentTheme()} style={{ display: 'contents' }}>
      <Dialog
        open
        modalType="modal"
        onOpenChange={(_event, data) => {
          if (!data.open) {
            onCancel();
          }
        }}
      >
        <DialogSurface className={mergeClasses(styles.surface, typographyStyles.base)}>
          <DialogBody className={styles.body}>
            <DialogTitle>{bulk ? `Link Properties (${model.selectionCount})` : 'Link Properties'}</DialogTitle>
            <DialogContent className={styles.content}>
              <Field label="Label">
                <Input
                  value={label}
                  placeholder={model.mixedFields?.label ? 'Multiple values' : undefined}
                  onChange={(_event, data) => {
                    setLabel(data.value);
                    setLabelChanged(true);
                  }}
                />
              </Field>
              <Field label="Link source">
                <Input readOnly value={model.source} title={model.source} />
              </Field>
              <Field label="Link target">
                <Input readOnly value={model.target} title={model.target} />
              </Field>
              <Field label="Source link directive">
                <Select
                  value={sourceLinkOption}
                  onChange={(_event, data) => {
                    setSourceLinkOption(data.value as SourceLinkOption);
                    setSourceChanged(true);
                  }}
                >
                  {model.mixedFields?.sourceLinkOption && (
                    <option value="" disabled>
                      Multiple values
                    </option>
                  )}
                  <option value={SourceLinkOption.ValueCopy}>Value Copy</option>
                  <option value={SourceLinkOption.NameCopy}>Name Copy</option>
                  {(!liquid || sourceLinkOption === SourceLinkOption.MixedCopy) && (
                    <option value={SourceLinkOption.MixedCopy} disabled={liquid}>
                      {liquid ? 'Mixed Copy (XML only)' : 'Mixed Copy'}
                    </option>
                  )}
                </Select>
              </Field>
              {(!liquid || hasLegacyTarget) && (
                <Field label={liquid ? 'Unsupported XML target directive' : 'Target link directive'}>
                  <Select
                    value={targetLinkOption}
                    onChange={(_event, data) => {
                      setTargetLinkOption(data.value as TargetLinkOption);
                      setTargetChanged(true);
                    }}
                  >
                    {model.mixedFields?.targetLinkOption && (
                      <option value="" disabled>
                        Multiple values
                      </option>
                    )}
                    <option value={TargetLinkOption.Flattening}>{liquid ? 'Reset to automatic' : 'Flattening'}</option>
                    {(!liquid || targetLinkOption === TargetLinkOption.TopDown) && (
                      <option value={TargetLinkOption.TopDown} disabled={liquid}>
                        Top Down{liquid ? ' (XML only)' : ''}
                      </option>
                    )}
                    {(!liquid || targetLinkOption === TargetLinkOption.BottomUp) && (
                      <option value={TargetLinkOption.BottomUp} disabled={liquid}>
                        Bottom Up{liquid ? ' (XML only)' : ''}
                      </option>
                    )}
                  </Select>
                </Field>
              )}
              {liquid && model.showJsonScalarOptions && (
                <>
                  <Checkbox
                    label="Omit when empty"
                    checked={omitWhenEmpty}
                    onChange={(_event, data) => {
                      setOmitWhenEmpty(data.checked === true);
                      setJsonChanged(true);
                    }}
                  />
                  {model.showNullWhenMissing && (
                    <Checkbox
                      label="Null when missing"
                      checked={nullWhenMissing}
                      onChange={(_event, data) => {
                        setNullWhenMissing(data.checked === true);
                        setJsonChanged(true);
                      }}
                    />
                  )}
                </>
              )}
              {liquid && model.showJsonLoopOptions && (
                <JsonLoopOptions
                  value={loopOptions}
                  onChange={(value) => {
                    setLoopOptions(value);
                    setJsonChanged(true);
                  }}
                />
              )}
            </DialogContent>
            <DialogActions>
              <Button appearance="secondary" onClick={onCancel}>
                Cancel
              </Button>
              <Button
                appearance="primary"
                disabled={!!model.showJsonLoopOptions && (!validJsonLoopCount(loopOptions.skip) || !validJsonLoopCount(loopOptions.take))}
                onClick={() =>
                  onSave({
                    label: !bulk || labelChanged ? label : undefined,
                    sourceLinkOption: (!bulk || sourceChanged) && sourceLinkOption ? sourceLinkOption : undefined,
                    targetLinkOption: (!bulk || targetChanged) && targetLinkOption ? targetLinkOption : undefined,
                    ...(liquid && jsonChanged
                      ? {
                          jsonOptions: {
                            ...model.jsonOptions,
                            ...(model.showJsonScalarOptions ? { omitWhenEmpty: omitWhenEmpty || undefined } : {}),
                            ...(model.showNullWhenMissing ? { nullWhenMissing: nullWhenMissing || undefined } : {}),
                            ...(model.showJsonLoopOptions ? toJsonLoopOptions(loopOptions) : {}),
                          },
                        }
                      : {}),
                  })
                }
              >
                OK
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </FluentProvider>
  );
}

export class LinkPropertiesDialog extends HTMLElement {
  private reactRoot: Root | null = null;
  private model: LinkPropertiesViewModel | null = null;
  private callbacks: LinkPropertiesCallbacks | null = null;
  private renderVersion = 0;

  public configure(model: LinkPropertiesViewModel, callbacks: LinkPropertiesCallbacks): void {
    this.model = model;
    this.callbacks = callbacks;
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

  public clear(): void {
    this.reactRoot?.unmount();
    this.reactRoot = null;
    this.model = null;
    this.callbacks = null;
  }

  private renderReact(): void {
    if (!this.isConnected || !this.model || !this.callbacks) {
      return;
    }
    this.reactRoot ??= createRoot(this);
    this.reactRoot.render(<LinkPropertiesDialogView key={this.renderVersion} model={this.model} {...this.callbacks} />);
  }
}

customElements.define('biztalk-link-properties-dialog', LinkPropertiesDialog);

declare global {
  interface HTMLElementTagNameMap {
    'biztalk-link-properties-dialog': LinkPropertiesDialog;
  }
}
