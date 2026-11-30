import { test, expect, type Page } from '@playwright/test';
import { GoToMockWorkflow } from '../utils/GoToWorkflow';
import { openSharedWorkflow } from '../utils/sharedNodeUi';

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
const OPERATOR_MIN_WIDTH = 116;

const measureConditionLayout = (page: Page) =>
  page.evaluate(() => {
    const isInside = (inner: DOMRect, outer: DOMRect) =>
      inner.top >= outer.top && inner.bottom <= outer.bottom && inner.left >= outer.left && inner.right <= outer.right;

    // True when an ancestor (below `stopAt`) that clips overflow cuts off part of `element`.
    const isClipped = (element: Element, stopAt: Element) => {
      const box = element.getBoundingClientRect();
      for (let ancestor = element.parentElement; ancestor && ancestor !== stopAt; ancestor = ancestor.parentElement) {
        if (getComputedStyle(ancestor).overflow !== 'visible' && !isInside(box, ancestor.getBoundingClientRect())) {
          return true;
        }
      }
      return false;
    };

    // How far a token extends past the right edge of the operand box it sits in.
    const overflowPastOperand = (token: Element, operands: DOMRect[]) => {
      const tokenBox = token.getBoundingClientRect();
      const centerY = tokenBox.top + tokenBox.height / 2;
      const operand = operands.find(
        (box) => centerY >= box.top && centerY <= box.bottom && tokenBox.left >= box.left - 1 && tokenBox.left <= box.right
      );
      return operand ? tokenBox.right - operand.right : Number.POSITIVE_INFINITY;
    };

    const rows = Array.from(document.querySelectorAll('.msla-querybuilder-row-content')).map((row) => {
      const columns = Array.from(row.children).map((column) => column.getBoundingClientRect());
      const operatorInput = row.querySelector<HTMLInputElement>('.msla-querybuilder-row-dropdown-container [role="combobox"]');
      const operatorBox = operatorInput?.parentElement;
      return {
        rowWidth: row.getBoundingClientRect().width,
        operatorWidth: columns[1]?.width ?? 0,
        operatorTruncated: !operatorInput || operatorInput.scrollWidth > operatorInput.clientWidth,
        operatorClipped: !operatorBox || isClipped(operatorBox, row),
        tokenOverflow: Array.from(row.querySelectorAll('.msla-token-wrapper')).map((token) => overflowPastOperand(token, columns)),
        // For a token truncated to fill its editor, the gap to the editor's left and right edges should match.
        truncatedTokenGapDifference: Array.from(row.querySelectorAll('.msla-token-wrapper'))
          .filter((token) => {
            const title = Array.from(token.children).find((child) => child.tagName === 'DIV' && child.textContent);
            return !!title && title.scrollWidth > title.clientWidth;
          })
          .map((token) => {
            const editor = token.closest('.editor-input')?.getBoundingClientRect();
            const tokenBox = token.getBoundingClientRect();
            return editor ? Math.abs(tokenBox.left - editor.left - (editor.right - tokenBox.right)) : Number.POSITIVE_INFINITY;
          }),
      };
    });

    // How far any descendant pokes out past the right edge of its nested group's background.
    const groupSpill = Array.from(document.querySelectorAll('.msla-querybuilder-group-content:not(.firstGroup):not(.collapsed)')).map(
      (group) =>
        Math.max(...Array.from(group.querySelectorAll('*')).map((child) => child.getBoundingClientRect().right)) -
        group.getBoundingClientRect().right
    );

    return { rows, groupSpill };
  });

const expectUsableConditionLayout = async (page: Page) => {
  const { rows, groupSpill } = await measureConditionLayout(page);
  for (const row of rows) {
    expect(row.operatorWidth).toBeGreaterThanOrEqual(OPERATOR_MIN_WIDTH);
    expect(row.operatorTruncated).toBe(false);
    expect(row.operatorClipped).toBe(false);
    for (const overflow of row.tokenOverflow) {
      expect(overflow).toBeLessThanOrEqual(1);
    }
    for (const difference of row.truncatedTokenGapDifference) {
      expect(difference).toBeLessThanOrEqual(1);
    }
  }
  for (const spill of groupSpill) {
    expect(spill).toBeLessThanOrEqual(1);
  }
};

const LONG_TOKEN_WORKFLOW = 'Conditionals (Long Tokens)';

// Both designer versions render the same shared query builder from designer-ui.
const designers = [
  {
    name: 'designer v1',
    openCondition: async (page: Page) => {
      await page.goto('/');
      await GoToMockWorkflow(page, LONG_TOKEN_WORKFLOW);
      await page.getByLabel('Condition operation').click();
    },
  },
  {
    name: 'designer v2',
    openCondition: async (page: Page) => {
      await openSharedWorkflow(page, LONG_TOKEN_WORKFLOW);
      await page.locator('.react-flow__node').getByText('Condition', { exact: true }).first().click();
    },
  },
];

for (const designer of designers) {
  test.describe(designer.name, () => {
    const openLongTokenCondition = async (page: Page) => {
      await designer.openCondition(page);
      await expect(page.locator('.msla-querybuilder-row-content')).toHaveCount(6);
    };

    test(
      'condition editor keeps the operator usable when operands are long tokens',
      {
        tag: '@mock',
      },
      async ({ page }) => {
        await openLongTokenCondition(page);
        await expectUsableConditionLayout(page);

        // Both operands of the first row are long tokens; the operator must still be selectable.
        const firstOperator = page.locator('.msla-querybuilder-row-dropdown-container').first().getByRole('combobox');
        await expect(firstOperator).toHaveValue('=');
        await firstOperator.click();
        // The focused combobox shifts up by its border; it must not be clipped by its wrapper.
        expect((await measureConditionLayout(page)).rows[0].operatorClipped).toBe(false);
        await page.getByRole('option', { name: 'not starts with', exact: true }).click();
        await expect(firstOperator).toHaveValue('not starts with');
        await expectUsableConditionLayout(page);
      }
    );

    test(
      'condition editor resizes with the panel',
      {
        tag: '@mock',
      },
      async ({ page }) => {
        await openLongTokenCondition(page);
        const before = (await measureConditionLayout(page)).rows[0];

        const resizer = page.getByRole('separator', { name: 'Resize panel' });
        const handle = await resizer.boundingBox();
        expect(handle).not.toBeNull();
        if (!handle) {
          return;
        }
        const x = handle.x + handle.width / 2;
        const y = handle.y + handle.height / 2;
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x - 300, y, { steps: 10 });
        await page.mouse.up();

        await expect.poll(async () => (await measureConditionLayout(page)).rows[0].rowWidth).toBeGreaterThan(before.rowWidth + 200);
        await expectUsableConditionLayout(page);

        // Shrink to the minimum width with the keyboard; the layout must stay usable.
        await resizer.focus();
        for (let i = 0; i < 10; i++) {
          await resizer.press('Shift+ArrowRight');
        }
        await expect(resizer).toHaveAttribute('aria-valuenow', '400');
        await expectUsableConditionLayout(page);
      }
    );

    test(
      'token picker buttons follow a focused operand when the condition editor scrolls horizontally',
      {
        tag: '@mock',
      },
      async ({ page }) => {
        await openLongTokenCondition(page);

        // Shrink to the minimum width so the nested groups overflow the query builder horizontally.
        const resizer = page.getByRole('separator', { name: 'Resize panel' });
        await resizer.focus();
        for (let i = 0; i < 10; i++) {
          await resizer.press('Shift+ArrowRight');
        }
        await expect(resizer).toHaveAttribute('aria-valuenow', '400');

        const container = page.locator('.msla-querybuilder-container').first();
        await expect.poll(() => container.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeGreaterThan(40);

        // Focus an operand in the most deeply nested row; click its far edge to avoid landing on a token.
        const operand = page.locator('.msla-querybuilder-row-value-input .editor-input').last();
        const operandBox = await operand.boundingBox();
        expect(operandBox).not.toBeNull();
        if (!operandBox) {
          return;
        }
        await operand.click({ position: { x: operandBox.width - 4, y: operandBox.height / 2 } });
        const button = page.locator('.msla-token-picker-entrypoint-button-container');
        await expect(button).toBeVisible();

        const measureOffset = () =>
          page.evaluate(() => {
            const buttonLeft =
              document.querySelector('.msla-token-picker-entrypoint-button-container')?.getBoundingClientRect().left ?? Number.NaN;
            const editorLeft = document.activeElement?.closest('.editor-input')?.getBoundingClientRect().left ?? Number.NaN;
            return buttonLeft - editorLeft;
          });
        const offsetBefore = await measureOffset();
        expect(Number.isNaN(offsetBefore)).toBe(false);

        await container.evaluate((element) => {
          element.scrollLeft = 40;
        });
        expect(await container.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
        await expect(operand).toBeFocused();
        await expect.poll(async () => Math.abs((await measureOffset()) - offsetBefore)).toBeLessThanOrEqual(1);
      }
    );
  });
}
