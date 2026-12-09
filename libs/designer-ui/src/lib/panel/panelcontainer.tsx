import type { ILayerProps } from '@fluentui/react';
import {
  Divider,
  mergeClasses,
  MessageBar,
  MessageBarBody,
  Text,
  Drawer,
  Spinner,
  MessageBarTitle,
  createPresenceComponent,
  motionTokens,
} from '@fluentui/react-components';
import type { DrawerProps } from '@fluentui/react-components';
import type { CSSProperties } from 'react';
import { useCallback, useMemo, useRef, useState, useEffect } from 'react';
import { useIntl } from 'react-intl';
import type { PageActionTelemetryData } from '../telemetry/models';
import { PanelContent } from './panelcontent';
import { PanelHeader } from './panelheader/panelheader';
import type { TitleChangeHandler } from './panelheader/panelheadertitle';
import { PanelResizer } from './panelResizer';
import type { CommonPanelProps, PanelScope } from './panelUtil';
import { PanelLocation, PanelSize } from './panelUtil';
import type { PanelNodeData } from './types';
import { equals, guid, SUBGRAPH_TYPES } from '@microsoft/logic-apps-shared';
import constants from '../constants';
import { TeachingPopup } from '../teachingPopup';

// Animate layout width, not just the surface transform, so the canvas follows the drawer.
const PanelWidthMotion = createPresenceComponent(() => {
  const keyframes = [{ width: '0px' }, { width: 'var(--msla-panel-width)' }];
  return {
    enter: { keyframes, duration: motionTokens.durationFast, easing: motionTokens.curveDecelerateMid },
    exit: { keyframes: [...keyframes].reverse(), duration: motionTokens.durationFast, easing: motionTokens.curveDecelerateMid },
  };
});

const panelSurfaceMotion: DrawerProps['surfaceMotion'] = {
  children: (_Component, motionProps) => <PanelWidthMotion {...motionProps} appear />,
};

export type PanelContainerProps = {
  enableNodeNavigation?: boolean;
  panelScope: PanelScope;
  suppressDefaultNodeSelectFunctionality?: boolean;
  pivotDisabled?: boolean;
  readOnlyMode?: boolean;
  node: PanelNodeData | undefined;
  nodeHeaderItems: JSX.Element[];
  alternateSelectedNode: PanelNodeData | undefined;
  alternateSelectedNodeHeaderItems: JSX.Element[];
  alternateSelectedNodePersistence: 'pinned' | 'selected';
  /** Mount a host observer only while this node's details pane is rendered. */
  renderNodeObserver?: (nodeId: string) => React.ReactNode;
  layerProps?: ILayerProps;
  canResubmit?: boolean;
  overrideWidth?: string;
  resubmitOperation?: (nodeId: string) => void;
  onUnpinAction?: () => void;
  trackEvent(data: PageActionTelemetryData): void;
  onClose: () => void;
  onCommentChange: (nodeId: string, panelCommentChangeEvent?: string) => void;
  onTitleChange: TitleChangeHandler;
  handleTitleUpdate: (originalId: string, newId: string) => void;
  setOverrideWidth?: (width: string | undefined) => void;
  canShowLogicAppRun?: boolean;
  showLogicAppRun?: () => void;
  showTriggerInfo?: boolean;
  isTrigger?: boolean;
  hideComment?: boolean;
  // When provided, the panel renders this content instead of the node-based body. Used for
  // surfaces (e.g. multi-select) that share the same Drawer chrome but don't operate on a single node.
  customContent?: JSX.Element;
  customAriaLabel?: string;
} & CommonPanelProps;

export const PanelContainer = ({
  enableNodeNavigation = false,
  isCollapsed,
  panelLocation,
  panelScope,
  suppressDefaultNodeSelectFunctionality,
  canResubmit,
  resubmitOperation,
  onUnpinAction,
  readOnlyMode,
  node,
  nodeHeaderItems,
  alternateSelectedNodeHeaderItems,
  alternateSelectedNodePersistence,
  renderNodeObserver,
  onClose,
  trackEvent,
  onCommentChange,
  onTitleChange,
  handleTitleUpdate,
  setOverrideWidth,
  overrideWidth,
  isResizeable,
  mountNode,
  canShowLogicAppRun,
  showLogicAppRun,
  showTriggerInfo,
  isTrigger,
  hideComment,
  customContent,
  customAriaLabel,
  ...rest
}: PanelContainerProps) => {
  const intl = useIntl();
  const canResize = !!(isResizeable && setOverrideWidth);
  const isRight = panelLocation === PanelLocation.Right;
  const alternateSelectedNode = useMemo(
    () => (rest.alternateSelectedNode && rest.alternateSelectedNode.nodeId !== node?.nodeId ? rest.alternateSelectedNode : undefined),
    [node, rest.alternateSelectedNode]
  );

  // Dual view = a selected node AND a distinct pinned/alternate node are both shown side-by-side.
  // A pinned node can also render on its own (no selected node), which is a single-pane view.
  const isDualView = !!node && !!alternateSelectedNode;

  const alternateSelectedNodeContainerId = useMemo(
    () =>
      alternateSelectedNode?.subgraphType &&
      alternateSelectedNodePersistence === 'selected' &&
      equals(alternateSelectedNode.subgraphType, SUBGRAPH_TYPES['AGENT_CONDITION'], true)
        ? guid()
        : undefined,
    [alternateSelectedNode?.subgraphType, alternateSelectedNodePersistence]
  );

  const targetElement = alternateSelectedNodeContainerId && document.getElementById(alternateSelectedNodeContainerId);
  const [shouldDisplayPopup, setShouldDisplayPopup] = useState(
    localStorage.getItem(constants.TEACHING_POPOVER_ID.agentToolPanel) !== 'true'
  );
  const panelRef = useRef<HTMLDivElement>(null);

  const open = !isCollapsed && !!(customContent || node || alternateSelectedNode);

  // Viewport- and host-aware panel width so narrow embedded hosts don't clip outer controls.
  const [viewportWidth, setViewportWidth] = useState(window.innerWidth);
  const [hostWidth, setHostWidth] = useState<number | undefined>(undefined);

  useEffect(() => {
    const handleResize = () => {
      setViewportWidth(window.innerWidth);
    };

    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  useEffect(() => {
    const host = panelRef.current?.parentElement;
    if (!host) {
      return;
    }

    const updateHostWidth = () => {
      const width = host.clientWidth;
      if (width > 0) {
        setHostWidth(width);
      }
    };

    updateHostWidth();
    if (typeof ResizeObserver === 'undefined') {
      return;
    }

    const observer = new ResizeObserver(updateHostWidth);
    observer.observe(host);
    return () => observer.disconnect();
  }, [open]);

  // Calculate panel width: use manual resize if set, otherwise pick a default based on panel type.
  const drawerWidth = useMemo(() => {
    const maxAvailableWidth = hostWidth ? Math.min(hostWidth, viewportWidth) : viewportWidth;

    // If the user has manually resized, honour that width (capped to viewport and host).
    if (canResize && overrideWidth) {
      const numericWidth = Number.parseInt(overrideWidth, 10);
      const maxWidth = Math.min(viewportWidth * 0.9, maxAvailableWidth);
      return `${Math.min(numericWidth, maxWidth)}px`;
    }

    // Dual-view (pinned / alternate selected node) → 680px
    if (isDualView) {
      return `${Math.min(Number.parseInt(PanelSize.DualView, 10), maxAvailableWidth)}px`;
    }

    // Single-node or multi-select → 480px
    return `${Math.min(480, maxAvailableWidth)}px`;
  }, [canResize, overrideWidth, isDualView, viewportWidth, hostWidth]);

  const lastOpenContent = useRef({
    width: drawerWidth,
    node,
    alternateSelectedNode,
    customContent,
    isDualView,
  });
  if (open) {
    lastOpenContent.current = {
      width: drawerWidth,
      node,
      alternateSelectedNode,
      customContent,
      isDualView,
    };
  }

  const displayedNode = open ? node : lastOpenContent.current.node;
  const displayedAlternateNode = open ? alternateSelectedNode : lastOpenContent.current.alternateSelectedNode;
  const displayedCustomContent = open ? customContent : lastOpenContent.current.customContent;
  const displayedIsDualView = open ? isDualView : lastOpenContent.current.isDualView;

  const renderHeader = useCallback(
    (headerNode: PanelNodeData): JSX.Element => {
      const { nodeId } = headerNode;
      const isAlternateNode = !!displayedAlternateNode && displayedAlternateNode.nodeId === nodeId;
      const canUnpin = !!onUnpinAction && isAlternateNode && alternateSelectedNodePersistence === 'pinned';

      return (
        <PanelHeader
          enableNodeNavigation={enableNodeNavigation}
          nodeData={headerNode}
          headerItems={isAlternateNode ? alternateSelectedNodeHeaderItems : nodeHeaderItems}
          headerLocation={panelLocation}
          panelScope={panelScope}
          suppressDefaultNodeSelectFunctionality={suppressDefaultNodeSelectFunctionality}
          readOnlyMode={readOnlyMode}
          canResubmit={canResubmit}
          canShowLogicAppRun={canShowLogicAppRun}
          showLogicAppRun={showLogicAppRun}
          onUnpinAction={canUnpin ? onUnpinAction : undefined}
          resubmitOperation={() => resubmitOperation?.(nodeId)}
          commentChange={(newValue) => onCommentChange(nodeId, newValue)}
          // Closing the pinned pane should only unpin it (keep the selected node); closing the
          // selected pane uses onClose (which keeps a pinned node open). This prevents one pane's
          // close button from dismissing the other pane.
          onClose={canUnpin ? onUnpinAction : onClose}
          onTitleChange={onTitleChange}
          handleTitleUpdate={handleTitleUpdate}
          showTriggerInfo={showTriggerInfo}
          isTrigger={isTrigger}
          hideComment={hideComment}
        />
      );
    },
    [
      enableNodeNavigation,
      displayedAlternateNode,
      onUnpinAction,
      alternateSelectedNodePersistence,
      alternateSelectedNodeHeaderItems,
      nodeHeaderItems,
      panelLocation,
      panelScope,
      suppressDefaultNodeSelectFunctionality,
      readOnlyMode,
      canResubmit,
      canShowLogicAppRun,
      showLogicAppRun,
      onClose,
      onTitleChange,
      handleTitleUpdate,
      showTriggerInfo,
      isTrigger,
      hideComment,
      resubmitOperation,
      onCommentChange,
    ]
  );

  const panelLabel = intl.formatMessage({
    defaultMessage: 'Operation details panel',
    id: 'nV2Spt',
    description: 'label for operation details panel component',
  });

  const panelErrorTitle = intl.formatMessage({
    defaultMessage: 'Operation details error',
    id: 'ir+plQ',
    description: 'title for panel error',
  });

  const panelErrorMessage = intl.formatMessage({
    defaultMessage: 'Error loading operation data',
    id: '62Ypnr',
    description: 'label for panel error',
  });

  const toolBranchTitle = intl.formatMessage({
    defaultMessage: 'Tool branch for the Agent',
    id: 'TgtIUN',
    description: 'Text of Tooltip to show tool branch',
  });

  const toolBranchMessage = intl.formatMessage({
    defaultMessage: 'Each action provided to the agent should be within a tool branch. We are adding a tool branch by default for you.',
    id: 'n55ef6',
    description: 'Text of Tooltip to show tool branch',
  });

  const renderPanelContents = useCallback(
    (contentsNode: NonNullable<typeof node>, type: 'pinned' | 'selected', isAlternateSelectedNode: boolean): JSX.Element => {
      const { errorMessage, isError, isLoading, nodeId, onSelectTab, selectedTab, tabs } = contentsNode;
      return (
        <div
          className={mergeClasses('msla-panel-layout', `msla-panel-border-${type}`, isAlternateSelectedNode && 'msla-panel-layout-pinned')}
          id={isAlternateSelectedNode ? alternateSelectedNodeContainerId : undefined}
        >
          {open ? renderNodeObserver?.(nodeId) : null}
          {renderHeader(contentsNode)}
          <div className={`${isError ? 'msla-panel-contents--error' : 'msla-panel-contents'}`}>
            {isLoading ? (
              <div className="msla-loading-container">
                <Spinner size={'large'} />
              </div>
            ) : isError ? (
              <MessageBar intent={'error'}>
                <MessageBarBody>
                  <MessageBarTitle>{panelErrorTitle}</MessageBarTitle>
                  <Text>{errorMessage ?? panelErrorMessage}</Text>
                </MessageBarBody>
              </MessageBar>
            ) : (
              <PanelContent
                enableNodeNavigation={enableNodeNavigation}
                tabs={tabs}
                trackEvent={trackEvent}
                nodeId={nodeId}
                selectedTab={selectedTab}
                selectTab={onSelectTab}
              />
            )}
          </div>
        </div>
      );
    },
    [
      open,
      renderHeader,
      renderNodeObserver,
      panelErrorMessage,
      trackEvent,
      panelErrorTitle,
      alternateSelectedNodeContainerId,
      enableNodeNavigation,
    ]
  );

  const minWidth = displayedIsDualView ? Number.parseInt(PanelSize.DualView, 10) : undefined;

  if (suppressDefaultNodeSelectFunctionality) {
    // Used in cases like BPT where we do not want to show the panel during node selection
    return null;
  }

  const targetWidth = open ? drawerWidth : lastOpenContent.current.width;
  const drawerStyle: CSSProperties & { '--msla-panel-width': string } = {
    '--msla-panel-width': targetWidth,
    position: 'relative',
    maxWidth: '100%',
    minWidth: 0,
    flexShrink: 0,
    // Anchor content to the canvas-facing edge and use clip (not hidden) so focus inside the
    // opening panel cannot scroll the drawer horizontally and cause a wipe effect.
    alignItems: isRight ? 'flex-start' : 'flex-end',
    overflow: 'clip',
    pointerEvents: open ? undefined : 'none',
    width: targetWidth,
    height: '100%',
  };

  return (
    <Drawer
      aria-label={displayedCustomContent ? (customAriaLabel ?? panelLabel) : panelLabel}
      className="msla-panel-container"
      type="inline"
      modalType="non-modal"
      mountNode={{
        className: 'msla-panel-host-container',
        element: mountNode,
      }}
      open={open}
      surfaceMotion={panelSurfaceMotion}
      ref={panelRef}
      position={isRight ? 'end' : 'start'}
      style={drawerStyle}
    >
      {displayedCustomContent ? (
        displayedCustomContent
      ) : (
        <div
          className={mergeClasses(
            'msla-panel-container-nested',
            `msla-panel-container-nested-${panelLocation.toLowerCase()}`,
            displayedIsDualView && 'msla-panel-container-nested-dual'
          )}
        >
          {displayedNode ? renderPanelContents(displayedNode, 'selected', false) : null}
          {displayedAlternateNode ? (
            <>
              {displayedNode ? <Divider vertical={true} /> : null}
              {renderPanelContents(displayedAlternateNode, alternateSelectedNodePersistence, true)}
              {open && shouldDisplayPopup && targetElement ? (
                <TeachingPopup
                  targetElement={targetElement}
                  title={toolBranchTitle}
                  message={toolBranchMessage}
                  withArrow={true}
                  handlePopupPrimaryOnClick={() => {
                    localStorage.setItem(constants.TEACHING_POPOVER_ID.agentToolPanel, 'true');
                    setShouldDisplayPopup(false);
                  }}
                />
              ) : null}
            </>
          ) : null}
        </div>
      )}
      {open && canResize ? <PanelResizer minWidth={minWidth} panelRef={panelRef} updatePanelWidth={setOverrideWidth} /> : null}
    </Drawer>
  );
};
