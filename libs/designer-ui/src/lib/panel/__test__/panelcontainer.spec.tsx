import { PanelLocation, PanelScope } from '../panelUtil';
import type { PanelContainerProps } from '../panelcontainer';
import { PanelContainer } from '../panelcontainer';
import { PanelHeader } from '../panelheader/panelheader';
import * as React from 'react';
import * as ReactShallowRenderer from 'react-test-renderer/shallow';
import { describe, vi, beforeEach, afterEach, beforeAll, afterAll, it, test, expect } from 'vitest';

describe('ui/panel/panelContainer', () => {
  let minimal: PanelContainerProps, renderer: ReactShallowRenderer.ShallowRenderer;
  beforeEach(() => {
    minimal = {
      node: {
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
      alternateSelectedNodePersistence: 'selected',
      nodeHeaderItems: [],
      alternateSelectedNode: undefined,
      alternateSelectedNodeHeaderItems: [],
      isCollapsed: false,
      panelLocation: PanelLocation.Right,
      panelScope: PanelScope.CardLevel,
      overrideWidth: '630px',
      onCommentChange: vi.fn(),
      trackEvent: vi.fn(),
      setOverrideWidth: vi.fn(),
      onClose: vi.fn(),
      onTitleChange: vi.fn(),
      handleTitleUpdate: vi.fn(),
    };
    renderer = ReactShallowRenderer.createRenderer();
  });

  afterEach(() => {
    renderer.unmount();
  });

  it('should construct', () => {
    const panel = renderer.render(<PanelContainer {...minimal} />);
    expect(panel).toMatchSnapshot();
  });

  it('should render', () => {
    renderer.render(<PanelContainer {...minimal} />);
    const panel = renderer.getRenderOutput();

    expect(panel.props.className).toBe('msla-panel-container');
    expect(panel.props.style).toMatchObject({
      position: 'relative',
      height: '100%',
      maxWidth: '100%',
      width: '480px',
      '--msla-panel-width': '480px',
      minWidth: 0,
      flexShrink: 0,
    });
    expect(panel.props.open).toBe(true);
    expect(panel.props.surfaceMotion.children(null, { children: <div />, visible: true }).props.appear).toBe(true);
  });

  const makeNode = (nodeId: string) => ({
    comment: undefined,
    displayName: nodeId,
    errorMessage: undefined,
    iconUri: '',
    isError: false,
    isLoading: false,
    nodeId,
    onSelectTab: vi.fn(),
    runData: undefined,
    selectedTab: undefined,
    subgraphType: undefined,
    tabs: [],
  });

  const nestedContainer = (panel: any) => {
    const children = Array.isArray(panel.props.children) ? panel.props.children : [panel.props.children];
    return children.find((child: any) => child?.props?.className?.includes('msla-panel-container-nested'));
  };

  const findPanelHeaders = (element: any): any[] => {
    if (!element?.props) {
      return [];
    }

    const children = Array.isArray(element.props.children) ? element.props.children : [element.props.children];
    const childHeaders = children.flatMap(findPanelHeaders);

    return element.type === PanelHeader ? [element, ...childHeaders] : childHeaders;
  };

  it('should render the dual view when a selected node and a distinct pinned node are both present', () => {
    const props: PanelContainerProps = {
      ...minimal,
      alternateSelectedNode: makeNode('altNodeId'),
      alternateSelectedNodePersistence: 'pinned',
      onUnpinAction: vi.fn(),
    };
    renderer.render(<PanelContainer {...props} />);
    const panel = renderer.getRenderOutput();

    expect(panel.props.style.width).toBe('680px');
    expect(nestedContainer(panel).props.className).toContain('msla-panel-container-nested-dual');
  });

  it('should render a pinned node on its own (no selected node) at single-pane width', () => {
    const props: PanelContainerProps = {
      ...minimal,
      node: undefined,
      alternateSelectedNode: makeNode('altNodeId'),
      alternateSelectedNodePersistence: 'pinned',
      onUnpinAction: vi.fn(),
    };
    renderer.render(<PanelContainer {...props} />);
    const panel = renderer.getRenderOutput();

    // A single pinned pane is not a dual view: normal single-pane width and no dual class.
    expect(panel.props.style.width).toBe('480px');
    expect(nestedContainer(panel).props.className).not.toContain('msla-panel-container-nested-dual');
  });

  it('keeps each icon with its own header when selection changes or closes', () => {
    const selectedIcon = <span>Selected glyph</span>;
    const pinnedIcon = <span>Pinned glyph</span>;
    const props: PanelContainerProps = {
      ...minimal,
      node: { ...makeNode('selected'), operationIcon: selectedIcon },
      alternateSelectedNode: { ...makeNode('pinned'), operationIcon: pinnedIcon },
      alternateSelectedNodePersistence: 'pinned',
    };
    const iconsByNode = (node: PanelContainerProps['node']) => {
      renderer.render(<PanelContainer {...props} node={node} />);
      return Object.fromEntries(
        findPanelHeaders(renderer.getRenderOutput()).map(({ props }) => [props.nodeData.nodeId, props.nodeData.operationIcon])
      );
    };

    expect(iconsByNode(props.node)).toStrictEqual({ selected: selectedIcon, pinned: pinnedIcon });
    expect(iconsByNode(makeNode('connector'))).toStrictEqual({ connector: undefined, pinned: pinnedIcon });
    expect(iconsByNode(undefined)).toStrictEqual({ pinned: pinnedIcon });
  });

  it('should close the selected pane instead of unpinning when the pinned node matches the selected node', () => {
    const onClose = vi.fn();
    const onUnpinAction = vi.fn();
    const props: PanelContainerProps = {
      ...minimal,
      alternateSelectedNode: makeNode('nodeId'),
      alternateSelectedNodePersistence: 'pinned',
      onClose,
      onUnpinAction,
    };
    renderer.render(<PanelContainer {...props} />);
    const panel = renderer.getRenderOutput();
    const panelHeaders = findPanelHeaders(panel);

    expect(panelHeaders).toHaveLength(1);
    expect(panelHeaders[0].props.onClose).toBe(onClose);
    expect(panelHeaders[0].props.onUnpinAction).toBeUndefined();
  });

  it('closes the drawer through presence motion when there is no content', () => {
    const props: PanelContainerProps = {
      ...minimal,
      node: undefined,
      alternateSelectedNode: undefined,
    };
    renderer.render(<PanelContainer {...props} />);
    const panel = renderer.getRenderOutput();

    expect(panel.props.open).toBe(false);
    expect(panel.props.surfaceMotion.children).toBeDefined();
  });

  it('keeps a numeric width and the same motion component while collapsing and reopening', () => {
    renderer.render(<PanelContainer {...minimal} />);
    const motion = renderer.getRenderOutput().props.surfaceMotion.children;
    for (const isCollapsed of [true, false, true]) {
      renderer.render(<PanelContainer {...minimal} isCollapsed={isCollapsed} />);
      const panel = renderer.getRenderOutput();
      expect(panel.props.open).toBe(!isCollapsed);
      expect(panel.props.style['--msla-panel-width']).toBe('480px');
      expect(panel.props.surfaceMotion.children).toBe(motion);
    }
  });

  it('honors manual widths without changing the presence motion on every resize', () => {
    renderer.render(<PanelContainer {...minimal} isResizeable={true} overrideWidth="500px" />);
    const motion = renderer.getRenderOutput().props.surfaceMotion.children;
    renderer.render(<PanelContainer {...minimal} isResizeable={true} overrideWidth="550px" />);
    const panel = renderer.getRenderOutput();
    expect(panel.props.style.width).toBe('550px');
    expect(panel.props.style['--msla-panel-width']).toBe('550px');
    expect(panel.props.surfaceMotion.children).toBe(motion);
  });

  it('anchors content to the canvas-facing edge and unmounts live content immediately while closing', () => {
    renderer.render(<PanelContainer {...minimal} panelLocation={PanelLocation.Right} />);
    expect(renderer.getRenderOutput().props.style.alignItems).toBe('flex-start');

    renderer.render(<PanelContainer {...minimal} panelLocation={PanelLocation.Left} />);
    expect(renderer.getRenderOutput().props.style.alignItems).toBe('flex-end');

    // Closing unmounts live header/content immediately (preserving focus restoration and avoiding
    // stale-Redux renders on delete) while retaining the drawer width for the exit animation.
    renderer.render(<PanelContainer {...minimal} isCollapsed={true} node={undefined} />);
    const closingPanel = renderer.getRenderOutput();
    expect(closingPanel.props.open).toBe(false);
    expect(closingPanel.props.style.pointerEvents).toBe('none');
    expect(closingPanel.props.style['--msla-panel-width']).toBe('480px');
    expect(findPanelHeaders(closingPanel)).toHaveLength(0);
  });

  it('caps dual-view and single-pane width to narrow viewports/hosts', () => {
    const originalInnerWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 600 });
    try {
      renderer.render(
        <PanelContainer
          {...minimal}
          alternateSelectedNode={makeNode('altNodeId')}
          alternateSelectedNodePersistence="pinned"
          onUnpinAction={vi.fn()}
        />
      );
      const panel = renderer.getRenderOutput();
      expect(panel.props.style.width).toBe('600px');
      expect(panel.props.style['--msla-panel-width']).toBe('600px');
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalInnerWidth });
    }
  });
});
