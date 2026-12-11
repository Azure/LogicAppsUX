import { InitOperationManifestService } from '@microsoft/logic-apps-shared';
import type React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { IntlProvider } from 'react-intl';
import { Provider } from 'react-redux';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CompareDiffIndicator, SettingsSection } from '../settingsection';
import { buildSettingSectionRevertPatch, GeneralSettings } from '../index';
import { SettingSectionName } from '../index';
import { areRunAfterMapsEqual } from '../sections/runafter';
import { RunAfter } from '../sections/runafterconfiguration';
import * as PanelSelectors from '../../../core/state/panel/panelSelectors';

const mockState = {
  designerOptions: { readOnly: true },
  compare: { isCompareView: true, labels: { beforeLabel: 'Production', afterLabel: 'Draft' } },
  workflow: { operations: {}, nodesMetadata: {} },
  operations: { operationInfo: {} },
  panel: { operationContent: { selectedNodeId: 'Action_1', selectedNodeIds: ['Action_1'] } },
};

const mockStore = {
  getState: () => mockState,
  dispatch: vi.fn(),
  subscribe: () => () => undefined,
  replaceReducer: () => undefined,
} as any;

const renderWithProviders = (node: React.ReactElement) =>
  render(
    <Provider store={mockStore}>
      <IntlProvider locale="en" messages={{}}>
        {node}
      </IntlProvider>
    </Provider>
  );

vi.mock('@microsoft/designer-ui', async (importOriginal) => {
  const original = (await importOriginal()) as Record<string, unknown>;
  return {
    ...original,
    SettingTokenField: ({ id, label, hideLabel, readOnly, value }: any) => (
      <div
        data-testid={`mock-token-field-${id}`}
        data-hide-label={String(!!hideLabel)}
        data-readonly={String(!!readOnly)}
        data-label={label ?? ''}
      >
        {value?.[0]?.value ?? ''}
      </div>
    ),
    SettingTextField: ({ id, label, value, readOnly }: any) => (
      <div data-testid={`mock-text-field-${id ?? 'none'}`} data-readonly={String(!!readOnly)} data-label={label ?? ''}>
        {value ?? ''}
      </div>
    ),
  };
});

describe('SettingsSection compare diff rendering', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('renders CompareDiffIndicator with the appropriate label for each status', () => {
    const { rerender } = render(
      <IntlProvider locale="en" messages={{}}>
        <CompareDiffIndicator status="added" />
      </IntlProvider>
    );
    expect(screen.getByText('Added')).toBeInTheDocument();

    rerender(
      <IntlProvider locale="en" messages={{}}>
        <CompareDiffIndicator status="modified" />
      </IntlProvider>
    );
    expect(screen.getByText('Modified')).toBeInTheDocument();

    rerender(
      <IntlProvider locale="en" messages={{}}>
        <CompareDiffIndicator status="removed" />
      </IntlProvider>
    );
    expect(screen.getByText('Removed')).toBeInTheDocument();
  });

  it('renders a single parameter label with changed badge and read-only Before/After token editors', () => {
    vi.spyOn(PanelSelectors, 'useOperationPanelSelectedNodeId').mockReturnValue('Init_Order');

    renderWithProviders(
      <SettingsSection
        id="Init_Order"
        expanded={true}
        showHeading={false}
        settings={[
          {
            settingType: 'SettingTokenField',
            visible: true,
            settingProp: {
              id: 'param-value',
              label: 'Value',
              readOnly: true,
              value: [{ id: 'after-seg', type: 'literal', value: '250' }],
            } as any,
            compareDiff: {
              status: 'modified',
              beforeSettingProp: {
                id: 'param-value',
                label: 'Value',
                readOnly: true,
                value: [{ id: 'before-seg', type: 'literal', value: '100' }],
              } as any,
            },
          },
        ]}
      />
    );

    expect(screen.getByText('Value')).toBeInTheDocument();
    expect(screen.getByText('Modified')).toBeInTheDocument();
    expect(screen.getByText('Before (Production)')).toBeInTheDocument();
    expect(screen.getByText('After (Draft)')).toBeInTheDocument();

    const beforeField = screen.getByTestId('mock-token-field-param-value-compare-before');
    const afterField = screen.getByTestId('mock-token-field-param-value');
    expect(beforeField).toHaveAttribute('data-hide-label', 'true');
    expect(beforeField).toHaveAttribute('data-readonly', 'true');
    expect(beforeField).toHaveTextContent('100');
    expect(afterField).toHaveAttribute('data-hide-label', 'true');
    expect(afterField).toHaveAttribute('data-readonly', 'true');
    expect(afterField).toHaveTextContent('250');
  });

  it('renders only the Before block for removed parameters and only the After block for added parameters', () => {
    vi.spyOn(PanelSelectors, 'useOperationPanelSelectedNodeId').mockReturnValue('Compose');

    renderWithProviders(
      <SettingsSection
        id="Compose"
        expanded={true}
        showHeading={false}
        settings={[
          {
            settingType: 'SettingTokenField',
            visible: true,
            settingProp: {
              id: 'param-added',
              label: 'New Header',
              readOnly: true,
              value: [{ id: 'a', type: 'literal', value: 'v2' }],
            } as any,
            compareDiff: { status: 'added' },
          },
          {
            settingType: 'SettingTokenField',
            visible: true,
            settingProp: {
              id: 'param-removed',
              label: 'Legacy Header',
              readOnly: true,
              value: [{ id: 'r', type: 'literal', value: '' }],
            } as any,
            compareDiff: {
              status: 'removed',
              beforeSettingProp: {
                id: 'param-removed',
                label: 'Legacy Header',
                readOnly: true,
                value: [{ id: 'rb', type: 'literal', value: 'v1' }],
              } as any,
            },
          },
        ]}
      />
    );

    expect(screen.getByTestId('mock-token-field-param-added')).toHaveTextContent('v2');
    expect(screen.queryByTestId('mock-token-field-param-added-compare-before')).not.toBeInTheDocument();
    expect(screen.getByTestId('mock-token-field-param-removed-compare-before')).toHaveTextContent('v1');
    expect(screen.queryByTestId('mock-token-field-param-removed')).not.toBeInTheDocument();
  });

  it('renders a Revert button on CompareDiffIndicator when onRevert is provided and invokes it on click', () => {
    const onRevert = vi.fn();
    render(
      <IntlProvider locale="en" messages={{}}>
        <CompareDiffIndicator status="modified" onRevert={onRevert} />
      </IntlProvider>
    );

    const revertButton = screen.getByTestId('compare-revert-modified');
    expect(revertButton).toHaveTextContent('Revert');
    revertButton.click();
    expect(onRevert).toHaveBeenCalledTimes(1);
  });

  it('keeps Before read-only, makes After editable, and invokes compareDiff.onRevert in editable compare mode', () => {
    vi.spyOn(PanelSelectors, 'useOperationPanelSelectedNodeId').mockReturnValue('Init_Order');
    const onRevert = vi.fn();

    renderWithProviders(
      <SettingsSection
        id="Init_Order"
        expanded={true}
        showHeading={false}
        isReadOnly={false}
        settings={[
          {
            settingType: 'SettingTokenField',
            visible: true,
            settingProp: {
              id: 'param-value',
              label: 'Value',
              readOnly: false,
              value: [{ id: 'after-seg', type: 'literal', value: '250' }],
            } as any,
            compareDiff: {
              status: 'modified',
              beforeSettingProp: {
                id: 'param-value',
                label: 'Value',
                readOnly: true,
                value: [{ id: 'before-seg', type: 'literal', value: '100' }],
              } as any,
              onRevert,
            },
          },
        ]}
      />
    );

    expect(screen.getByTestId('mock-token-field-param-value-compare-before')).toHaveAttribute('data-readonly', 'true');
    expect(screen.getByTestId('mock-token-field-param-value')).toHaveAttribute('data-readonly', 'false');

    const revertButton = screen.getByTestId('compare-revert-param-param-value');
    revertButton.click();
    expect(onRevert).toHaveBeenCalledTimes(1);
  });

  it('preserves the mounted After SettingTokenField DOM node when a parameter transitions from unchanged to modified', () => {
    vi.spyOn(PanelSelectors, 'useOperationPanelSelectedNodeId').mockReturnValue('Unchanged_Node');

    const { rerender } = renderWithProviders(
      <SettingsSection
        id="Unchanged_Node"
        expanded={true}
        showHeading={false}
        isReadOnly={false}
        settings={[
          {
            settingType: 'SettingTokenField',
            visible: true,
            settingProp: {
              id: 'param-inputs',
              label: 'Inputs',
              readOnly: false,
              value: [{ id: 'seg-1', type: 'literal', value: 'hello' }],
            } as any,
          },
        ]}
      />
    );

    const initialElement = screen.getByTestId('mock-token-field-param-inputs');
    expect(initialElement).toHaveTextContent('hello');
    expect(screen.queryByTestId('compare-setting-before')).not.toBeInTheDocument();

    rerender(
      <Provider store={mockStore}>
        <IntlProvider locale="en" messages={{}}>
          <SettingsSection
            id="Unchanged_Node"
            expanded={true}
            showHeading={false}
            isReadOnly={false}
            settings={[
              {
                settingType: 'SettingTokenField',
                visible: true,
                settingProp: {
                  id: 'param-inputs',
                  label: 'Inputs',
                  readOnly: false,
                  value: [{ id: 'seg-1', type: 'literal', value: 'hello-edited' }],
                } as any,
                compareDiff: {
                  status: 'modified',
                  beforeSettingProp: {
                    id: 'param-inputs',
                    label: 'Inputs',
                    readOnly: true,
                    value: [{ id: 'seg-before', type: 'literal', value: 'hello' }],
                  } as any,
                },
              },
            ]}
          />
        </IntlProvider>
      </Provider>
    );

    const afterElement = screen.getByTestId('mock-token-field-param-inputs');
    expect(afterElement).toBe(initialElement);
    expect(afterElement).toHaveTextContent('hello-edited');
    expect(screen.getByTestId('mock-token-field-param-inputs-compare-before')).toHaveTextContent('hello');
  });

  it('renders a section-level Revert button next to the section heading when compareStatus and onCompareRevert are provided', () => {
    const onCompareRevert = vi.fn();

    renderWithProviders(
      <SettingsSection
        id="Action_1"
        title="Tracking"
        sectionName="tracking"
        expanded={true}
        showHeading={true}
        compareStatus="modified"
        onCompareRevert={onCompareRevert}
        settings={[
          {
            settingType: 'SettingTextField',
            visible: true,
            settingProp: {
              id: 'client-tracking-id',
              label: 'Tracked ID',
              value: 'abc',
            } as any,
          },
        ]}
      />
    );

    expect(screen.getByText('Tracking')).toBeInTheDocument();
    const revertButton = screen.getByTestId('compare-revert-section-tracking');
    revertButton.click();
    expect(onCompareRevert).toHaveBeenCalledTimes(1);
  });

  it('compares runAfter maps order-insensitively with areRunAfterMapsEqual', () => {
    expect(areRunAfterMapsEqual({ A: ['Succeeded', 'Failed'] }, { A: ['Failed', 'Succeeded'] })).toBe(true);
    expect(areRunAfterMapsEqual({ A: ['Succeeded'] }, { A: ['Succeeded', 'TimedOut'] })).toBe(false);
    expect(areRunAfterMapsEqual({ A: ['Succeeded'] }, { B: ['Succeeded'] })).toBe(false);
    expect(areRunAfterMapsEqual(undefined, {})).toBe(true);
  });

  it('hides the Select actions dropdown in RunAfter when readOnly is true', () => {
    const { rerender } = renderWithProviders(<RunAfter items={[]} readOnly={true} onEdgeAddition={vi.fn()} />);
    expect(screen.queryByText('Select actions')).not.toBeInTheDocument();

    rerender(
      <Provider store={mockStore}>
        <IntlProvider locale="en" messages={{}}>
          <RunAfter items={[]} readOnly={false} onEdgeAddition={vi.fn()} />
        </IntlProvider>
      </Provider>
    );
    expect(screen.getByText('Select actions')).toBeInTheDocument();
  });

  it('clears absent unwrapped objects and primitive settings to undefined in buildSettingSectionRevertPatch', () => {
    const patch = buildSettingSectionRevertPatch(
      SettingSectionName.GENERAL,
      {},
      {
        timeout: { isSupported: true, value: 'PT30S' },
        splitOnConfiguration: { correlation: { clientTrackingId: 'draft-id' } },
        singleInstance: true,
      }
    );

    expect(patch.timeout).toEqual({ isSupported: true, value: undefined });
    expect('splitOnConfiguration' in patch).toBe(true);
    expect(patch.splitOnConfiguration).toBeUndefined();
    expect('singleInstance' in patch).toBe(true);
    expect(patch.singleInstance).toBeUndefined();
  });

  it('renders GeneralSettings from passed nodeSettings prop rather than Redux Draft settings', () => {
    InitOperationManifestService({ isSupported: () => false } as any);
    const draftState = {
      ...mockState,
      designerOptions: { readOnly: true, hostOptions: {} },
      workflow: { operations: {}, nodesMetadata: { Action_1: { graphId: 'root', isTrigger: false } } },
      operations: {
        operationInfo: { Action_1: { type: 'Http', connectorId: 'http', operationId: 'http' } },
        inputParameters: { Action_1: { parameterGroups: {} } },
        settings: {
          Action_1: {
            timeout: { isSupported: true, value: 'PT99S' },
          },
        },
      },
    };
    const storeWithDraftSettings = {
      getState: () => draftState,
      dispatch: vi.fn(),
      subscribe: () => () => undefined,
      replaceReducer: () => undefined,
    } as any;

    render(
      <Provider store={storeWithDraftSettings}>
        <IntlProvider locale="en" messages={{}}>
          <GeneralSettings
            nodeId="Action_1"
            readOnly={true}
            nodeSettings={{
              timeout: { isSupported: true, value: 'PT10S' },
            }}
            isExpanded={true}
            showHeading={false}
            showSeparator={false}
            expandSettingSection={vi.fn()}
            dispatch={vi.fn()}
            updateSettings={vi.fn()}
          />
        </IntlProvider>
      </Provider>
    );

    const timeoutField = screen.getByTestId('mock-text-field-timeoutDuration');
    expect(timeoutField).toHaveTextContent('PT10S');
    expect(timeoutField).not.toHaveTextContent('PT99S');
  });
});
