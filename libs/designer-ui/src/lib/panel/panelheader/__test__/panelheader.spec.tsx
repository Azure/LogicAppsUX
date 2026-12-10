import { PanelLocation, PanelScope } from '../../panelUtil';
import type { PanelHeaderProps } from '../panelheader';
import { PanelHeader } from '../panelheader';
import { ThemeProvider, createTheme, initializeIcons } from '@fluentui/react';
import { MenuItem } from '@fluentui/react-components';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import renderer from 'react-test-renderer';
import * as ReactShallowRenderer from 'react-test-renderer/shallow';
import { describe, vi, beforeEach, afterEach, beforeAll, afterAll, it, test, expect } from 'vitest';

describe('lib/panel/panelHeader/main', () => {
  let minimal: PanelHeaderProps;
  let minimalWithHeader: PanelHeaderProps;
  let minimalWithButtons: PanelHeaderProps;
  let shallow: ReactShallowRenderer.ShallowRenderer;

  beforeAll(() => {
    initializeIcons();
  });

  beforeEach(() => {
    minimal = {
      nodeData: {
        comment: undefined,
        displayName: 'Node Title',
        errorMessage: undefined,
        iconUri: '',
        isError: false,
        isLoading: false,
        nodeId: 'nodeId',
        onSelectTab: vi.fn(),
        runData: undefined,
        selectedTab: undefined,
        subgraphType: undefined,
        tabs: [],
      },
      isOutermostPanel: true,
      headerItems: [],
      headerLocation: PanelLocation.Right,
      panelScope: PanelScope.CardLevel,
      onClose: vi.fn(),
      onTitleChange: vi.fn(),
      commentChange: vi.fn(),
      handleTitleUpdate: vi.fn(),
    };
    minimalWithHeader = {
      ...minimal,
      headerItems: [
        <MenuItem key={'Description'} disabled={false} icon={'Description'} onClick={vi.fn()}>
          Add a description
        </MenuItem>,
        <MenuItem key={'Delete'} disabled={false} icon={'Delete'} onClick={vi.fn()}>
          Delete
        </MenuItem>,
      ],
    };
    minimalWithButtons = {
      ...minimal,
      canResubmit: true,
      canShowLogicAppRun: true,
    };
    shallow = ReactShallowRenderer.createRenderer();
  });

  afterEach(() => {
    shallow.unmount();
  });

  it('should render', () => {
    const panelHeader = renderer
      .create(
        <ThemeProvider theme={createTheme()}>
          <PanelHeader {...minimal} />
        </ThemeProvider>
      )
      .toJSON();
    expect(panelHeader).toMatchSnapshot();
  });

  it('should render with panel header menu', () => {
    const props = {
      ...minimalWithHeader,
    };

    const panelHeader = renderer
      .create(
        <ThemeProvider theme={createTheme()}>
          <PanelHeader {...props} />
        </ThemeProvider>
      )
      .toJSON();
    expect(panelHeader).toMatchSnapshot();
  });

  it('should have display header content with Menu', () => {
    const props: PanelHeaderProps = {
      ...minimalWithHeader,
      nodeData: {
        ...minimalWithHeader.nodeData,
        comment: 'sample description',
        displayName: 'sample title',
        iconUri: 'sample icon url',
      },
      readOnlyMode: false,
      renameTitleDisabled: false,
      isOutermostPanel: true,
    };
    shallow.render(<PanelHeader {...props} />);
    const panelHeader = shallow.getRenderOutput().props.children[0];
    const comment = shallow.getRenderOutput().props.children[2];
    expect(panelHeader.props.className).toBe('msla-panel-header');

    const [cardHeader]: any[] = React.Children.toArray(panelHeader.props.children);
    expect(cardHeader.props.className).toBe('msla-panel-card-header');

    const [_, titleContainer]: any[] = React.Children.toArray(cardHeader.props.children);

    expect(titleContainer.props.className).toBe('msla-panel-card-title-container');

    const title = titleContainer.props.children;
    expect(title.props.titleId).toBe('nodeId-title');
    expect(title.props.readOnlyMode).toBe(props.readOnlyMode);
    expect(title.props.renameTitleDisabled).toBe(props.renameTitleDisabled);
    expect(title.props.titleValue).toBe(props.nodeData.displayName);

    expect(comment.props.comment).toBe(props.nodeData.comment);
    expect(comment.props.readOnlyMode).toBe(props.readOnlyMode);
  });

  it('should render with panel header buttons', () => {
    const panelHeader = renderer
      .create(
        <ThemeProvider theme={createTheme()}>
          <PanelHeader {...minimalWithButtons} />
        </ThemeProvider>
      )
      .toJSON();
    expect(panelHeader).toMatchSnapshot();
  });

  it('should render with panel header trigger info message', () => {
    const props = {
      ...minimalWithButtons,
      showTriggerInfo: true,
    };
    const panelHeader = renderer
      .create(
        <ThemeProvider theme={createTheme()}>
          <PanelHeader {...props} />
        </ThemeProvider>
      )
      .toJSON();
    expect(panelHeader).toMatchSnapshot();
  });

  it('renders operationIcon normally and suppresses it while loading or in error state', () => {
    const icon = <span data-testid="shared-panel-glyph" />;
    const renderHeader = (overrides: Partial<PanelHeaderProps['nodeData']>) => {
      const tree = renderer.create(
        <ThemeProvider theme={createTheme()}>
          <PanelHeader
            {...minimal}
            nodeData={{
              ...minimal.nodeData,
              operationIcon: icon,
              ...overrides,
            }}
          />
        </ThemeProvider>
      );
      return tree.root.findAllByProps({ 'data-testid': 'shared-panel-glyph' });
    };

    expect(renderHeader({ isLoading: false, isError: false })).toHaveLength(1);
    expect(renderHeader({ isLoading: true, isError: false })).toHaveLength(0);
    expect(renderHeader({ isLoading: false, isError: true })).toHaveLength(0);
  });

  it('disables resubmit button and attaches keyboard-accessible tooltip when resubmitDisabled and resubmitDisabledTooltip are provided', async () => {
    const onResubmit = vi.fn();
    const tooltipText = 'Retrying runs is disabled for stateless workflows. Switch to stateful in workflow settings to enable this.';
    render(
      <ThemeProvider theme={createTheme()}>
        <PanelHeader {...minimalWithButtons} resubmitOperation={onResubmit} resubmitDisabled={true} resubmitDisabledTooltip={tooltipText} />
      </ThemeProvider>
    );

    const resubmitButton = screen.getByRole('button', { name: 'Submit from this action' });
    expect(resubmitButton).toHaveAttribute('aria-disabled', 'true');
    expect(resubmitButton).not.toBeDisabled();

    fireEvent.click(resubmitButton);
    expect(onResubmit).not.toHaveBeenCalled();

    fireEvent.focus(resubmitButton);
    await waitFor(() => {
      expect(screen.getByText(tooltipText)).toBeInTheDocument();
    });
  });
});
