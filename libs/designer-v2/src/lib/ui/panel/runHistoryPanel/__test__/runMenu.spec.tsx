/**
 * @vitest-environment jsdom
 */
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { IntlProvider } from 'react-intl';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RunMenu } from '../runMenu';

let mockIsStatelessWorkflow = false;
const mockResubmitRun = vi.fn().mockResolvedValue(undefined);
const mockCancelRun = vi.fn().mockResolvedValue(undefined);
const mockRefetchRuns = vi.fn();
const mockRefetchRun = vi.fn();

vi.mock('../../../../core/queries/runs', () => ({
  useResubmitRun: () => ({ mutateAsync: mockResubmitRun }),
  useCancelRun: () => ({ mutateAsync: mockCancelRun }),
  useRun: () => ({ refetch: mockRefetchRun }),
  useRunsInfiniteQuery: () => ({ refetch: mockRefetchRuns }),
  runsQueriesKeys: { runs: 'runs' },
}));

vi.mock('../../../../core/state/designerView/designerViewSelectors', () => ({
  useIsStatelessWorkflow: () => mockIsStatelessWorkflow,
}));

vi.mock('@microsoft/logic-apps-shared', async (importOriginal) => {
  const actual = (await importOriginal()) as object;
  return {
    ...actual,
    equals: (a: string, b: string) => a?.toLowerCase() === b?.toLowerCase(),
    LogEntryLevel: { Verbose: 0 },
    LoggerService: () => ({ log: vi.fn() }),
  };
});

const createRun = (overrides: Record<string, any> = {}) =>
  ({
    id: '/subscriptions/sub1/resourceGroups/rg1/providers/Microsoft.Logic/workflows/wf1/runs/run1',
    name: 'run1',
    properties: {
      status: 'Succeeded',
      trigger: { name: 'manual' },
      workflow: { mode: 'Standard' },
      ...overrides.properties,
    },
    ...overrides,
  }) as any;

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false } },
});

const renderRunMenu = (run = createRun()) =>
  render(
    <QueryClientProvider client={queryClient}>
      <IntlProvider locale="en">
        <RunMenu run={run} />
      </IntlProvider>
    </QueryClientProvider>
  );

describe('RunMenu', () => {
  beforeEach(() => {
    mockIsStatelessWorkflow = false;
    mockResubmitRun.mockClear();
    mockCancelRun.mockClear();
  });

  it('enables Retry and calls resubmitRun for stateful workflows', async () => {
    renderRunMenu();
    fireEvent.click(screen.getByRole('button'));

    const retryItem = screen.getByText('Retry');
    expect(retryItem.closest('[aria-disabled="true"]')).toBeNull();

    fireEvent.click(retryItem);
    await waitFor(() => {
      expect(mockResubmitRun).toHaveBeenCalledTimes(1);
    });
  });

  it('disables Retry and shows stateless tooltip for stateless workflows', async () => {
    mockIsStatelessWorkflow = true;
    renderRunMenu();
    fireEvent.click(screen.getByRole('button'));

    const retryItem = screen.getByText('Retry');
    const disabledMenuItem = retryItem.closest('[aria-disabled="true"]');
    expect(disabledMenuItem).toBeTruthy();

    fireEvent.mouseEnter(disabledMenuItem!);
    await waitFor(() => {
      expect(
        screen.getByText('Retrying runs is disabled for stateless workflows. Switch to stateful in workflow settings to enable this.')
      ).toBeInTheDocument();
    });
  });
});
