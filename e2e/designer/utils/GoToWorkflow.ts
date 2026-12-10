import { expect, type Page } from '@playwright/test';

export const waitForViewportToSettle = async (page: Page) => {
  let previous: string | null = null;
  await expect
    .poll(
      async () => {
        const current = await page.locator('.react-flow__viewport').getAttribute('style');
        const settled = current !== null && current === previous;
        previous = current;
        return settled;
      },
      { intervals: [150] }
    )
    .toBe(true);
};

export const GoToRealWorkflow = async (page: Page, appName: string, workflowName: string) => {
  await page.getByPlaceholder('Select an App').click();
  await page.getByPlaceholder('Select an App').fill(appName);
  await page.getByPlaceholder('Select an App').press('Enter');
  await page.getByLabel('Workflow').locator('span').filter({ hasText: '' }).click();
  await page.getByRole('option', { name: workflowName }).click();
  await page.waitForSelector('[data-testid^="card-"]', { timeout: 30000 });
  await page.getByRole('button', { name: 'Toolbox' }).click();
  await page.getByLabel('Zoom view to fit').click({ force: true });
  await waitForViewportToSettle(page);
};

export const GoToMockWorkflow = async (page: Page, workflowName: string) => {
  await page.getByText('Local', { exact: true }).click();
  await page.getByText('Select an option').click();
  await page.getByRole('option', { name: workflowName, exact: true }).click();
  await page.waitForSelector('[data-testid^="card-"]', { timeout: 30000 });
  await page.getByRole('button', { name: 'Toolbox' }).click();
  await page.getByLabel('Zoom view to fit').click({ force: true });
  await waitForViewportToSettle(page);
};

export const LoadRunFile = async (page: Page, runName: string) => {
  await page.getByRole('button', { name: 'Toolbox' }).click();
  await page.getByRole('heading', { name: '▼ Context Settings' }).click();
  await page.getByText('Monitoring View', { exact: true }).click();
  await page.getByText('Select a run file to load').click();
  await page.getByRole('option', { name: runName, exact: true }).click();
  await page.getByRole('button', { name: 'Toolbox' }).click();
};
