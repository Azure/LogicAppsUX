/**
 * @vitest-environment jsdom
 */
import { RUN_AFTER_COLORS, RUN_AFTER_STATUS } from '@microsoft/logic-apps-shared';
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockUseIsDarkMode = vi.fn<() => boolean>();

vi.mock('../../../../../core/state/designerOptions/designerOptionsSelectors', () => ({
  useIsDarkMode: () => mockUseIsDarkMode(),
}));

vi.mock('@microsoft/designer-ui', () => ({
  TrafficLightDot: ({ fill }: { fill: string }) => <span data-testid="filled-dot" data-fill={fill} />,
  EmptyTrafficLightDot: ({ fill }: { fill: string }) => <span data-testid="empty-dot" data-fill={fill} />,
}));

import { RunAfterTrafficLights } from '../runaftertrafficlights';

describe('ui/settings/sections/runafterconfiguration/RunAfterTrafficLights', () => {
  beforeEach(() => {
    mockUseIsDarkMode.mockReset();
  });

  it('renders filled and empty dots using light and dark theme colors from useIsDarkMode', () => {
    mockUseIsDarkMode.mockReturnValue(false);
    const { rerender } = render(<RunAfterTrafficLights statuses={['Succeeded', 'failed']} />);

    const lightFilled = screen.getAllByTestId('filled-dot').map((el) => el.getAttribute('data-fill'));
    const lightEmpty = screen.getAllByTestId('empty-dot').map((el) => el.getAttribute('data-fill'));
    expect(lightFilled).toEqual([RUN_AFTER_COLORS.light[RUN_AFTER_STATUS.SUCCEEDED], RUN_AFTER_COLORS.light[RUN_AFTER_STATUS.FAILED]]);
    expect(lightEmpty).toEqual([RUN_AFTER_COLORS.light.EMPTY, RUN_AFTER_COLORS.light.EMPTY]);

    mockUseIsDarkMode.mockReturnValue(true);
    rerender(<RunAfterTrafficLights statuses={['Succeeded', 'failed']} />);

    const darkFilled = screen.getAllByTestId('filled-dot').map((el) => el.getAttribute('data-fill'));
    const darkEmpty = screen.getAllByTestId('empty-dot').map((el) => el.getAttribute('data-fill'));
    expect(darkFilled).toEqual([RUN_AFTER_COLORS.dark[RUN_AFTER_STATUS.SUCCEEDED], RUN_AFTER_COLORS.dark[RUN_AFTER_STATUS.FAILED]]);
    expect(darkEmpty).toEqual([RUN_AFTER_COLORS.dark.EMPTY, RUN_AFTER_COLORS.dark.EMPTY]);
  });
});
