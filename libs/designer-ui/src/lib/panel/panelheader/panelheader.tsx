import type { PanelLocation, PanelScope } from '../panelUtil';
import type { PanelNodeData } from '../types';
import { PanelHeaderComment } from './panelheadercomment';
import type { TitleChangeHandler } from './panelheadertitle';
import { PanelHeaderTitle } from './panelheadertitle';
import {
  Button,
  makeStyles,
  Menu,
  MenuList,
  MenuPopover,
  MenuTrigger,
  MessageBar,
  MessageBarActions,
  MessageBarBody,
  Spinner,
  Tooltip,
  useRestoreFocusSource,
  useRestoreFocusTarget,
} from '@fluentui/react-components';
import {
  bundleIcon,
  DismissFilled,
  DismissRegular,
  MoreVertical24Filled,
  MoreVertical24Regular,
  PinOffRegular,
  ReplayFilled,
  ReplayRegular,
  ChevronRightFilled,
  ChevronRightRegular,
} from '@fluentui/react-icons';
import { Icon } from '@fluentui/react/lib/Icon';
import { isNullOrUndefined } from '@microsoft/logic-apps-shared';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useIntl } from 'react-intl';

export const handleOnEscapeDown = (e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>): void => {
  if (e.key === 'Escape') {
    e.preventDefault();
  }
};

export interface PanelHeaderProps {
  enableNodeNavigation?: boolean;
  nodeData: PanelNodeData;
  headerItems: JSX.Element[];
  headerLocation: PanelLocation;
  panelScope: PanelScope;
  suppressDefaultNodeSelectFunctionality?: boolean;
  readOnlyMode?: boolean;
  renameTitleDisabled?: boolean;
  canResubmit?: boolean;
  resubmitDisabled?: boolean;
  resubmitDisabledTooltip?: string;
  resubmitOperation?: () => void;
  onUnpinAction?: () => void;
  commentChange(newValue?: string): void;
  onRenderWarningMessage?(): JSX.Element;
  onClose: () => void;
  onTitleChange: TitleChangeHandler;
  handleTitleUpdate: (originalId: string, newId: string) => void;
  canShowLogicAppRun?: boolean;
  showLogicAppRun?: () => void;
  showTriggerInfo?: boolean;
  isTrigger?: boolean;
  hideComment?: boolean;
  // When provided, replaces the default node icon (e.g. count badge for multi-select panel).
  customIcon?: JSX.Element;
}

const DismissIcon = bundleIcon(DismissFilled, DismissRegular);
const OverflowIcon = bundleIcon(MoreVertical24Filled, MoreVertical24Regular);
const ResubmitIcon = bundleIcon(ReplayFilled, ReplayRegular);
const ChevronRightIcon = bundleIcon(ChevronRightFilled, ChevronRightRegular);

const useStyles = makeStyles({
  operationIcon: {
    marginRight: '4px',
    flexShrink: 0,
  },
});

const CloseButton = (props: PanelHeaderProps & { nodeId: string }): JSX.Element => {
  const { nodeId, onClose, enableNodeNavigation = false } = props;

  const intl = useIntl();

  const menuButtonRef = useRef<HTMLButtonElement>(null);

  const panelCloseTitle = intl.formatMessage({
    defaultMessage: 'Close',
    id: 'ZYSWRU',
    description: 'Text of Tooltip to close',
  });
  const buttonText = panelCloseTitle;

  // Default panel focus must precede an explicit canvas focus request.
  useLayoutEffect(() => {
    if (!nodeId || !enableNodeNavigation) {
      return;
    }

    menuButtonRef.current?.focus();
  }, [nodeId, enableNodeNavigation]);

  useEffect(() => {
    if (nodeId && !enableNodeNavigation) {
      menuButtonRef.current?.focus();
    }
  }, [nodeId, enableNodeNavigation]);

  const restoreFocusSourceAttribute = useRestoreFocusSource();

  return (
    <Tooltip relationship="label" positioning={'before'} content={buttonText}>
      <Button
        {...restoreFocusSourceAttribute}
        id="msla-panel-header-close-nav"
        ref={menuButtonRef}
        appearance="subtle"
        icon={<DismissIcon />}
        aria-label={buttonText}
        onClick={onClose}
        data-automation-id="msla-panel-header-close-nav"
      />
    </Tooltip>
  );
};

const OverflowButton = (props: PanelHeaderProps): JSX.Element => {
  const { headerItems } = props;
  const restoreFocusTargetAttribute = useRestoreFocusTarget();
  const intl = useIntl();

  const panelHeaderMenuCommands = intl.formatMessage({
    defaultMessage: 'More commands',
    id: '0y5eia',
    description: 'Label for commands in panel header',
  });

  return (
    <Menu>
      <MenuTrigger>
        <Tooltip relationship={'label'} positioning={'before'} content={panelHeaderMenuCommands}>
          <Button
            {...restoreFocusTargetAttribute}
            appearance="subtle"
            icon={<OverflowIcon />}
            aria-label={panelHeaderMenuCommands}
            data-automation-id="msla-panel-header-more-options"
          />
        </Tooltip>
      </MenuTrigger>
      <MenuPopover>
        <MenuList>{headerItems}</MenuList>
      </MenuPopover>
    </Menu>
  );
};

export const PanelHeader = (props: PanelHeaderProps): JSX.Element => {
  const styles = useStyles();
  const {
    nodeData,
    suppressDefaultNodeSelectFunctionality,
    readOnlyMode,
    renameTitleDisabled,
    canResubmit,
    resubmitDisabled,
    resubmitDisabledTooltip,
    resubmitOperation,
    onUnpinAction,
    commentChange,
    onRenderWarningMessage,
    onTitleChange,
    handleTitleUpdate,
    canShowLogicAppRun,
    showLogicAppRun,
    showTriggerInfo,
    isTrigger,
    hideComment,
    customIcon,
  } = props;

  const { comment, displayName: title, iconUri: cardIcon, isError, isLoading, nodeId, operationIcon } = nodeData;

  const intl = useIntl();
  const [isTriggerInfoDismissed, setIsTriggerInfoDismissed] = useState(false);

  const resubmitButtonText = intl.formatMessage({
    defaultMessage: 'Submit from this action',
    id: 'I+85NV',
    description: 'Button label for submitting a workflow to rerun from this action',
  });

  const unpinButtonText = intl.formatMessage({
    defaultMessage: 'Unpin action',
    id: 'iTz1lp',
    description: 'Text indicating a menu button to unpin a pinned action from the side panel',
  });

  const showLogicAppRunText = intl.formatMessage({
    defaultMessage: 'Show Logic App run details',
    id: 'y6aoMi',
    description: 'Show Logic App run details text',
  });

  const triggerInfoMessageBar = {
    text: intl.formatMessage({
      defaultMessage: 'Changing the trigger name updates the callback URL when you save the workflow.',
      id: 'Se0HAU',
      description: 'Trigger name update information message',
    }),
    ariaLabel: intl.formatMessage({
      defaultMessage: 'Trigger name update message information bar',
      id: 'u7pNIX',
      description: 'Accessible label for trigger name update information',
    }),
  };

  const shouldHideCloseButton = suppressDefaultNodeSelectFunctionality;
  const titleId = `${nodeId}-title`;

  // loading -> connector icon -> error -> backup loading
  const iconComponent = useMemo(
    () =>
      isLoading ? (
        <div className="msla-panel-card-icon">
          <Spinner size={'tiny'} style={{ padding: '6px' }} />
        </div>
      ) : cardIcon ? (
        <img className="msla-panel-card-icon" src={cardIcon} alt="panel card icon" />
      ) : isError ? (
        <div className="msla-panel-card-icon default">
          <Icon iconName="PlugDisconnected" style={{ fontSize: '20px', textAlign: 'center', color: 'white' }} />
        </div>
      ) : (
        <Spinner className="msla-card-header-spinner" size={'tiny'} />
      ),
    [isLoading, cardIcon, isError]
  );

  return (
    <>
      <div className="msla-panel-header" id={title}>
        <div className={'msla-panel-card-header'}>
          {customIcon ??
            (!isLoading && !isError && operationIcon ? <span className={styles.operationIcon}>{operationIcon}</span> : iconComponent)}
          <div className={'msla-panel-card-title-container'}>
            <PanelHeaderTitle
              key={nodeId}
              titleId={titleId}
              readOnlyMode={readOnlyMode}
              renameTitleDisabled={renameTitleDisabled}
              titleValue={title}
              onChange={(newId) => onTitleChange(nodeId, newId)}
              handleTitleUpdate={(newId) => handleTitleUpdate(nodeId, newId)}
            />
          </div>
          {onUnpinAction ? (
            <Tooltip content={unpinButtonText} relationship="label">
              <Button appearance="subtle" icon={<PinOffRegular />} onClick={onUnpinAction} />
            </Tooltip>
          ) : null}
          {props.headerItems.length > 0 ? <OverflowButton {...props} /> : null}
          {shouldHideCloseButton ? undefined : <CloseButton {...props} nodeId={nodeId} />}
        </div>
        {onRenderWarningMessage ? onRenderWarningMessage() : null}
      </div>
      {showTriggerInfo && !isTriggerInfoDismissed ? (
        <div className="msla-panel-header-messages">
          <MessageBar
            aria-label={triggerInfoMessageBar.ariaLabel}
            layout="multiline"
            data-automation-id="msla-panel-header-trigger-info"
            data-testid="msla-panel-header-trigger-info"
            intent="info"
          >
            <MessageBarBody>{triggerInfoMessageBar.text}</MessageBarBody>
            <MessageBarActions
              containerAction={
                <Button
                  aria-label={intl.formatMessage({
                    defaultMessage: 'Dismiss trigger info message',
                    id: 'IjvmvR',
                    description: 'Dismiss button label for trigger info',
                  })}
                  appearance="transparent"
                  icon={<DismissRegular />}
                  onClick={() => setIsTriggerInfoDismissed(true)}
                />
              }
            />
          </MessageBar>
        </div>
      ) : null}
      {(isTrigger || !isNullOrUndefined(comment)) && !hideComment ? (
        <PanelHeaderComment comment={comment} readOnlyMode={readOnlyMode} commentChange={commentChange} isTrigger={isTrigger} />
      ) : null}
      {canResubmit || canShowLogicAppRun ? (
        <div className="msla-panel-header-buttons">
          {canResubmit ? (
            resubmitDisabled && resubmitDisabledTooltip ? (
              <Tooltip content={resubmitDisabledTooltip} relationship="description" withArrow>
                <span style={{ display: 'inline-flex' }}>
                  <Button icon={<ResubmitIcon />} disabled onClick={() => resubmitOperation?.()}>
                    {resubmitButtonText}
                  </Button>
                </span>
              </Tooltip>
            ) : (
              <Button icon={<ResubmitIcon />} disabled={resubmitDisabled} onClick={() => resubmitOperation?.()}>
                {resubmitButtonText}
              </Button>
            )
          ) : null}
          {canShowLogicAppRun ? (
            <Button iconPosition="after" icon={<ChevronRightIcon />} onClick={() => showLogicAppRun?.()}>
              {showLogicAppRunText}
            </Button>
          ) : null}
        </div>
      ) : null}
    </>
  );
};
