import { InitOperationManifestService } from '@microsoft/logic-apps-shared';
import type React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { IntlProvider } from 'react-intl';
import { Provider } from 'react-redux';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SettingsSection } from '../settingsection';
import { GeneralSettings } from '../index';
import { areRunAfterMapsEqual } from '../sections/runafter';
import { RunAfter } from '../sections/runafterconfiguration';
import * as PanelSelectors from '../../../core/state/panel/panelSelectors';

const baseState = {
  designerOptions: { readOnly: true, hostOptions: {} },
  compare: { isCompareView: true, labels: { beforeLabel: 'Production', afterLabel: 'Draft' } },
  workflow: { operations: {}, nodesMetadata: {} },
  operations: { operationInfo: {} },
  panel: { operationContent: { selectedNodeId: 'Action_1', selectedNodeIds: ['Action_1'] } },
};

const renderWithProviders = (node: React.ReactElement, state = baseState) => {
  const store = { getState: () => state, dispatch: vi.fn(), subscribe: () => () => undefined, replaceReducer: () => undefined } as any;
  return render(
    <Provider store={store}>
      <IntlProvider locale="en" messages={{}}>
        {node}
      </IntlProvider>
    </Provider>
  );
};

vi.mock('@microsoft/designer-ui', async (importOriginal) => ({
  ...((await importOriginal()) as Record<string, unknown>),
  SettingTokenField: ({ id, hideLabel, readOnly, value }: any) => (
    <div data-testid={`mock-token-field-${id}`} data-hide-label={String(!!hideLabel)} data-readonly={String(!!readOnly)}>
      {value?.[0]?.value ?? ''}
    </div>
  ),
  SettingTextField: ({ id, value }: any) => <div data-testid={`mock-text-field-${id ?? 'none'}`}>{value ?? ''}</div>,
}));

const tokenProp = (id: string, label: string, val: string) => ({
  id,
  label,
  readOnly: true,
  value: [{ id: `${id}-seg`, type: 'literal', value: val }],
});

describe('SettingsSection compare diff rendering', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('renders Before/After read-only editors for modified, added, and removed settings', () => {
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
            settingProp: tokenProp('param-mod', 'Value', '250') as any,
            compareDiff: { status: 'modified', beforeSettingProp: tokenProp('param-mod', 'Value', '100') as any },
          },
          {
            settingType: 'SettingTokenField',
            visible: true,
            settingProp: tokenProp('param-add', 'New Header', 'v2') as any,
            compareDiff: { status: 'added' },
          },
          {
            settingType: 'SettingTokenField',
            visible: true,
            settingProp: tokenProp('param-rem', 'Legacy Header', '') as any,
            compareDiff: { status: 'removed', beforeSettingProp: tokenProp('param-rem', 'Legacy Header', 'v1') as any },
          },
        ]}
      />
    );

    expect(screen.getByText('Modified')).toBeInTheDocument();
    expect(screen.getAllByText('Before (Production)')).toHaveLength(2);
    expect(screen.getAllByText('After (Draft)')).toHaveLength(2);
    expect(screen.getByTestId('mock-token-field-param-mod-compare-before')).toHaveTextContent('100');
    expect(screen.getByTestId('mock-token-field-param-mod')).toHaveTextContent('250');
    expect(screen.getByTestId('mock-token-field-param-add')).toHaveTextContent('v2');
    expect(screen.queryByTestId('mock-token-field-param-add-compare-before')).not.toBeInTheDocument();
    expect(screen.getByTestId('mock-token-field-param-rem-compare-before')).toHaveTextContent('v1');
    expect(screen.queryByTestId('mock-token-field-param-rem')).not.toBeInTheDocument();
  });

  it('compares runAfter maps order-insensitively and hides Select actions when readOnly', () => {
    expect(areRunAfterMapsEqual({ A: ['Succeeded', 'Failed'] }, { A: ['Failed', 'Succeeded'] })).toBe(true);
    expect(areRunAfterMapsEqual({ A: ['Succeeded'] }, { A: ['Succeeded', 'TimedOut'] })).toBe(false);
    expect(areRunAfterMapsEqual(undefined, {})).toBe(true);

    renderWithProviders(<RunAfter items={[]} readOnly={true} onEdgeAddition={vi.fn()} />);
    expect(screen.queryByText('Select actions')).not.toBeInTheDocument();
  });

  it('renders GeneralSettings from passed nodeSettings prop rather than Redux Draft settings', () => {
    InitOperationManifestService({ isSupported: () => false } as any);
    renderWithProviders(
      <GeneralSettings
        nodeId="Action_1"
        readOnly={true}
        nodeSettings={{ timeout: { isSupported: true, value: 'PT10S' } }}
        isExpanded={true}
        showHeading={false}
        showSeparator={false}
        expandSettingSection={vi.fn()}
        dispatch={vi.fn()}
        updateSettings={vi.fn()}
      />,
      {
        ...baseState,
        workflow: { operations: {}, nodesMetadata: { Action_1: { graphId: 'root', isTrigger: false } } },
        operations: {
          operationInfo: { Action_1: { type: 'Http', connectorId: 'http', operationId: 'http' } },
          inputParameters: { Action_1: { parameterGroups: {} } },
          settings: { Action_1: { timeout: { isSupported: true, value: 'PT99S' } } },
        },
      } as any
    );

    expect(screen.getByTestId('mock-text-field-timeoutDuration')).toHaveTextContent('PT10S');
  });

  it('renders CompareRevertButton and invokes onRevert for editable compare settings', () => {
    vi.spyOn(PanelSelectors, 'useOperationPanelSelectedNodeId').mockReturnValue('Init_Order');
    const onRevert = vi.fn();

    renderWithProviders(
      <SettingsSection
        id="Init_Order"
        expanded={true}
        showHeading={false}
        settings={[
          {
            settingType: 'SettingTokenField',
            visible: true,
            settingProp: { ...tokenProp('param-mod', 'Value', '250'), readOnly: false } as any,
            compareDiff: {
              status: 'modified',
              beforeSettingProp: tokenProp('param-mod', 'Value', '100') as any,
              onRevert,
            },
          },
        ]}
      />,
      { ...baseState, designerOptions: { readOnly: false, hostOptions: {} } }
    );

    const revertButton = screen.getByRole('button', { name: 'Revert' });
    fireEvent.click(revertButton);
    expect(onRevert).toHaveBeenCalledTimes(1);
  });
});
