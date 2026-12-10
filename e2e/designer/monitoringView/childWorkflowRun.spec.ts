import { expect, test, type Page } from '@playwright/test';
import { GoToMockWorkflow, LoadRunFile } from '../utils/GoToWorkflow';

const showRunDetails = (page: Page) => page.getByRole('button', { name: 'Show Logic App run details' });

const openMonitoringRun = async (page: Page, route: string) => {
  await page.goto(route);
  await GoToMockWorkflow(page, 'Monitoring view child workflow');
  await LoadRunFile(page, 'runningChild');
  // Workflow action metadata is loaded once the card names its connector.
  await expect(page.getByTestId('card-call_running_child')).toHaveAttribute('aria-label', /Azure Logic Apps connector/);
};

const expectOpensChildRun = async (page: Page, open: () => Promise<void>, workflowId: string, runName: string) => {
  const navigation = page.waitForEvent('console', (message) => message.text().startsWith('openMonitorView:'));
  await open();
  expect((await navigation).text()).toBe(`openMonitorView: ${workflowId} ${runName}`);
};

// Regression coverage for IcM 21000002593488: while a child workflow is Running, the parent Workflow action has no
// outputs (and so no x-ms-workflow-run-id header); the child run must be found by the action's client tracking ID.
for (const { designer, route } of [
  { designer: 'designer', route: '/' },
  { designer: 'designer-v2', route: '/v2' },
]) {
  test.describe(
    `Child workflow run navigation (${designer})`,
    {
      tag: '@mock',
    },
    () => {
      test('Shows run details for a running child workflow', async ({ page }) => {
        await openMonitoringRun(page, route);

        await page.getByTestId('card-call_running_child').click();

        await expect(showRunDetails(page)).toBeVisible();
        await expectOpensChildRun(page, () => showRunDetails(page).click(), 'ChildWorkflow', 'running-child-run');
      });

      test('Shows run details for a completed child workflow from its output header', async ({ page }) => {
        await openMonitoringRun(page, route);

        await page.getByTestId('card-call_completed_child').click();

        await expect(showRunDetails(page)).toBeVisible();
        await expectOpensChildRun(page, () => showRunDetails(page).click(), 'CompletedChildWorkflow', 'completed-child-run');
      });

      test('Hides run details when several child runs match', async ({ page }) => {
        await openMonitoringRun(page, route);

        // Load the unambiguous running child first so the lookup path is known to have resolved.
        await page.getByTestId('card-call_running_child').click();
        await expect(showRunDetails(page)).toBeVisible();
        // The open panel can push the looped card out of the culled viewport.
        await page.getByTestId('msla-panel-header-close-nav').click();

        await page.getByTestId('card-call_looped_child').click();

        await expect(page.getByLabel('Card title')).toHaveValue('Call looped child');
        await expect(page.getByText('Show raw inputs')).toBeVisible();
        await expect(showRunDetails(page)).toHaveCount(0);
      });
    }
  );
}

test.describe(
  'Child workflow run navigation context menu (designer-v2)',
  {
    tag: '@mock',
  },
  () => {
    test('Shows run details in the context menu for a running child workflow', async ({ page }) => {
      await openMonitoringRun(page, '/v2');

      await page.getByTestId('card-call_running_child').click({ button: 'right' });

      const menuItem = page.getByRole('menuitem', { name: 'Show Logic App run' });
      await expect(menuItem).toBeVisible();
      await expectOpensChildRun(page, () => menuItem.click(), 'ChildWorkflow', 'running-child-run');
    });
  }
);
