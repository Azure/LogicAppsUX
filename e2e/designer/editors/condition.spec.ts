import { test, expect, type Page } from '@playwright/test';
import { GoToMockWorkflow } from '../utils/GoToWorkflow';

test(
  'condition editor',
  {
    tag: '@mock',
  },
  async ({ page }) => {
    await page.goto('/');

    await GoToMockWorkflow(page, 'Conditionals');
    await expect(page.getByLabel('Condition operation')).toBeVisible();

    await page.getByLabel('Condition operation').click();

    await page.getByLabel('Open', { exact: true }).first().click();
    await page.getByRole('option', { name: 'AND' }).click();

    await expect(page.getByRole('alert')).toContainText('Enter a valid condition statement.');
  }
);

// Regression coverage for ICM 21000002611615: long token names collapsed the operator dropdown.
const OPERATOR_MIN_WIDTH = 72;

const measureConditionRows = (page: Page) =>
  page.evaluate(() =>
    Array.from(document.querySelectorAll('.msla-querybuilder-row-content')).map((row) => {
      const columns = Array.from(row.children).map((column) => column.getBoundingClientRect());
      const tokenOverflow = Array.from(row.querySelectorAll('[data-automation-id^="msla-token "]')).map((token) => {
        const tokenRect = token.getBoundingClientRect();
        const operand = columns.find((column) => tokenRect.left >= column.left - 1 && tokenRect.left <= column.right);
        return operand ? tokenRect.right - operand.right : Number.POSITIVE_INFINITY;
      });
      return { rowWidth: row.getBoundingClientRect().width, operatorWidth: columns[1]?.width ?? 0, tokenOverflow };
    })
  );

const openLongTokenCondition = async (page: Page) => {
  await page.goto('/');
  await GoToMockWorkflow(page, 'Conditionals (Long Tokens)');
  await page.getByLabel('Condition operation').click();
  await expect(page.locator('.msla-querybuilder-row-content')).toHaveCount(6);
};

test(
  'condition editor keeps the operator usable when operands are long tokens',
  {
    tag: '@mock',
  },
  async ({ page }) => {
    await openLongTokenCondition(page);

    const rows = await measureConditionRows(page);
    for (const row of rows) {
      expect(row.operatorWidth).toBeGreaterThanOrEqual(OPERATOR_MIN_WIDTH);
      for (const overflow of row.tokenOverflow) {
        expect(overflow).toBeLessThanOrEqual(1);
      }
    }

    // Both operands of the first row are long tokens; the operator must still be selectable.
    const firstOperator = page.locator('.msla-querybuilder-row-dropdown-container').first().getByRole('combobox');
    await expect(firstOperator).toHaveValue('=');
    await firstOperator.click();
    await page.getByRole('option', { name: '≠', exact: true }).click();
    await expect(firstOperator).toHaveValue('≠');

    // Deeply nested rows scroll inside the query builder rather than being clipped by the panel.
    const scroll = await page
      .locator('.msla-querybuilder-container')
      .evaluate((element) => ({ overflowX: getComputedStyle(element).overflowX }));
    expect(scroll.overflowX).toBe('auto');
  }
);

test(
  'condition editor grows when the panel is widened',
  {
    tag: '@mock',
  },
  async ({ page }) => {
    await openLongTokenCondition(page);
    const [before] = await measureConditionRows(page);

    const resizer = await page.evaluate(() => {
      const handle = Array.from(document.querySelectorAll('.msla-panel-container > div')).find(
        (element) => getComputedStyle(element).cursor === 'col-resize'
      );
      const rect = handle?.getBoundingClientRect();
      return rect ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 } : null;
    });
    expect(resizer).not.toBeNull();
    if (!resizer) {
      return;
    }

    await page.mouse.move(resizer.x, resizer.y);
    await page.mouse.down();
    await page.mouse.move(resizer.x - 300, resizer.y, { steps: 10 });
    await page.mouse.up();

    await expect.poll(async () => (await measureConditionRows(page))[0].rowWidth).toBeGreaterThan(before.rowWidth + 200);
    const [after] = await measureConditionRows(page);
    expect(after.operatorWidth).toBeGreaterThanOrEqual(before.operatorWidth);
  }
);
