import type { PageActionTelemetryData } from '../telemetry/models';
import type { PanelTab } from './panelUtil';
import type { SelectTabData, SelectTabEvent } from '@fluentui/react-components';
import {
  TabList,
  Tab,
  Overflow,
  OverflowItem,
  Badge,
  Button,
  Menu,
  MenuList,
  MenuPopover,
  MenuTrigger,
  useOverflowMenu,
  useIsOverflowItemVisible,
  MenuItem,
} from '@fluentui/react-components';
import { bundleIcon, MoreHorizontalFilled, MoreHorizontalRegular } from '@fluentui/react-icons';
import { useIntl } from 'react-intl';

const MoreHorizontal = bundleIcon(MoreHorizontalFilled, MoreHorizontalRegular);

export interface PanelContentProps {
  enableNodeNavigation?: boolean;
  nodeId: string;
  tabs: PanelTab[];
  selectedTab?: string;
  selectTab: (tabId: string) => void;
  trackEvent(data: PageActionTelemetryData): void;
}
export const PanelContent = ({
  nodeId,
  tabs = [],
  selectedTab,
  selectTab,
  enableNodeNavigation = false,
}: PanelContentProps): JSX.Element => {
  const intl = useIntl();

  const selectedTabId = enableNodeNavigation
    ? (tabs.find((tab) => tab.id === selectedTab)?.id ?? tabs[0]?.id)
    : (selectedTab ?? tabs[0]?.id);

  const onTabSelected = (e?: SelectTabEvent, data?: SelectTabData): void => {
    if (data) {
      const itemKey = data.value as string;
      trackEventHandler(itemKey);
      selectTab(itemKey);
    }
  };

  const trackEventHandler = (_itemKey?: string): void => {
    // TODO: 12798935 Analytics (event logging)
  };

  const overflowLabel = intl.formatMessage({
    defaultMessage: 'more panels',
    id: 'PP63jY',
    description: 'This is a label to access the overflowed panels',
  });
  return (
    <div id={`msla-node-details-panel-${nodeId}`} className="msla-node-details-panel">
      {tabs.length > 1 ? (
        <Overflow aria-label={overflowLabel}>
          <TabList selectedValue={selectedTabId} onTabSelect={onTabSelected} style={{ margin: '5px 5px 0px 5px' }}>
            {tabs.map(({ id, visible, hasErrors, hasChanges, title }) =>
              visible ? (
                <OverflowItem key={id} id={id} priority={id === selectedTabId ? 2 : 1}>
                  <Tab value={id} role={'tab'}>
                    {title}
                    {hasErrors ? (
                      <Badge size="extra-small" color="danger" style={{ marginLeft: '8px' }} />
                    ) : hasChanges ? (
                      <Badge size="extra-small" color="brand" style={{ marginLeft: '8px' }} data-testid={`panel-tab-changes-badge-${id}`} />
                    ) : null}
                  </Tab>
                </OverflowItem>
              ) : null
            )}
            <OverflowMenu tabs={tabs} onTabSelect={selectTab} />
          </TabList>
        </Overflow>
      ) : null}
      <div
        key={enableNodeNavigation ? nodeId : undefined}
        className="msla-panel-content-container"
        tabIndex={selectedTabId === 'ABOUT' ? 0 : undefined}
        role={selectedTabId === 'ABOUT' ? 'region' : undefined}
        aria-label={selectedTabId === 'ABOUT' ? tabs.find((tab) => tab.id === selectedTabId)?.title : undefined}
      >
        {tabs.find((tab) => tab.id === selectedTabId)?.content}
      </div>
    </div>
  );
};

type OverflowMenuProps = {
  tabs: PanelTab[];
  onTabSelect?: (tabId: string) => void;
};

const OverflowMenu = (props: OverflowMenuProps) => {
  const { tabs, onTabSelect } = props;
  const { ref, isOverflowing, overflowCount } = useOverflowMenu<HTMLButtonElement>();

  const onItemClick = (tabId: string) => onTabSelect?.(tabId);

  if (!isOverflowing) {
    return null;
  }

  return (
    <Menu>
      <MenuTrigger disableButtonEnhancement>
        <Button appearance="transparent" ref={ref} icon={<MoreHorizontal />} aria-label={`${overflowCount} more tabs`} role="tab" />
      </MenuTrigger>
      <MenuPopover>
        <MenuList>
          {tabs.map((tab) => (
            <OverflowMenuItem key={tab.id} tab={tab} onClick={() => onItemClick(tab.id)} />
          ))}
        </MenuList>
      </MenuPopover>
    </Menu>
  );
};

type OverflowMenuItemProps = {
  tab: PanelTab;
  onClick: React.MouseEventHandler;
};

const OverflowMenuItem = (props: OverflowMenuItemProps) => {
  const { tab, onClick } = props;
  const isVisible = useIsOverflowItemVisible(tab.id);

  if (isVisible) {
    return null;
  }

  return (
    <MenuItem key={tab.id} onClick={onClick}>
      {tab.title}
      {tab.hasErrors ? (
        <Badge size="extra-small" color="danger" style={{ marginLeft: '8px' }} />
      ) : tab.hasChanges ? (
        <Badge size="extra-small" color="brand" style={{ marginLeft: '8px' }} data-testid={`panel-tab-changes-badge-${tab.id}`} />
      ) : null}
    </MenuItem>
  );
};
