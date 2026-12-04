import { useIsDarkMode } from '../../../../core/state/designerOptions/designerOptionsSelectors';
import { EmptyTrafficLightDot, TrafficLightDot } from '@microsoft/designer-ui';
import { RUN_AFTER_COLORS, RUN_AFTER_STATUS } from '@microsoft/logic-apps-shared';
import { useCallback } from 'react';

export interface RunAfterTrafficLightsProps {
  statuses: string[];
}

export function RunAfterTrafficLights({ statuses = [] }: RunAfterTrafficLightsProps): JSX.Element {
  const isDarkMode = useIsDarkMode();
  const themeName = isDarkMode ? 'dark' : 'light';
  const normalizedStatuses = statuses.map((status) => status.toUpperCase());

  const Dot = useCallback(
    (props: { status: RUN_AFTER_STATUS }) => (
      <div className="msla-run-after-light">
        {normalizedStatuses.includes(props.status) ? (
          <TrafficLightDot fill={RUN_AFTER_COLORS[themeName][props.status]} />
        ) : (
          <EmptyTrafficLightDot fill={RUN_AFTER_COLORS[themeName]['EMPTY']} />
        )}
      </div>
    ),
    [normalizedStatuses, themeName]
  );

  return (
    <div className="msla-run-after-traffic-lights">
      <Dot status={RUN_AFTER_STATUS.SUCCEEDED} />
      <Dot status={RUN_AFTER_STATUS.TIMEDOUT} />
      <Dot status={RUN_AFTER_STATUS.SKIPPED} />
      <Dot status={RUN_AFTER_STATUS.FAILED} />
    </div>
  );
}
