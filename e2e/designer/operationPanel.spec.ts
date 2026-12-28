import { test, expect, type Page } from '@playwright/test';
import { GoToMockWorkflow } from './utils/GoToWorkflow';

test.describe(
  'OperationPanel Tests',
  {
    tag: '@mock',
  },
  () => {
    const openSelectedAndPinnedPanels = async (page: Page) => {
      await page.goto('/');
      await GoToMockWorkflow(page, 'Panel');

      // Left-click on 'Parse JSON' node.
      await page.getByTestId('card-parse_json').click();
      await expect(page.locator('.msla-panel-border-selected .msla-panel-card-header input#Parse_JSON-title')).toBeVisible();

      // Right-click on 'Initialize ArrayVariable' node, and select 'Pin' from the menu.
      const card = page.getByTestId('card-initialize_arrayvariable');
      const pinMenuItem = page.getByTestId('msla-pin-menu-option');
      await expect(async () => {
        await card.click({ button: 'right' });
        await expect(pinMenuItem).toBeVisible({ timeout: 2_000 });
      }).toPass({ timeout: 20_000 });
      await pinMenuItem.click();

      const selectedPanel = page.locator('.msla-panel-border-selected');
      const pinnedPanel = page.locator('.msla-panel-layout-pinned');

      await expect(selectedPanel.locator('.msla-panel-card-header input#Parse_JSON-title')).toBeVisible();
      await expect(selectedPanel.locator('.msla-panel-card-header button[aria-label="Unpin action"]')).not.toBeVisible();
      await expect(pinnedPanel.locator('.msla-panel-card-header input#Initialize_ArrayVariable-title')).toBeVisible();
      await expect(pinnedPanel.locator('.msla-panel-card-header button[aria-label="Unpin action"]')).toBeVisible();
      await expect(page.locator('.msla-panel-container-nested')).toHaveClass(/msla-panel-container-nested-dual/);
      await expect(page.locator('.msla-panel-container')).toHaveCSS('width', '680px');
    };

    test('Can select a node, and close the panel', async ({ page }) => {
      const validatePanel = async (state: 'open' | 'closed') => {
        if (state === 'open') {
          await expect(page.locator('.msla-panel-container-nested .msla-panel-border-selected')).toBeVisible();
          await expect(page.locator('.msla-panel-card-header input#Initialize_ArrayVariable-title')).toBeVisible();
          await expect(page.locator('.msla-panel-card-header button[aria-label="Unpin action"]')).not.toBeVisible();
          return;
        }

        await expect(page.locator('.msla-panel-container-nested')).not.toBeVisible();
      };

      await page.goto('/');
      await GoToMockWorkflow(page, 'Panel');

      // Left-click on 'Initialize ArrayVariable' node.
      await page.getByTestId('card-initialize_arrayvariable').click();

      // Panel should be open, with 'Initialize Variable' action.
      await validatePanel('open');

      // Collapse the panel and verify.
      await page.getByTestId('msla-panel-header-close-nav').first().click();
      await validatePanel('closed');
    });

    test('Can pin a node, and close the panel', async ({ page }) => {
      await page.goto('/');
      await GoToMockWorkflow(page, 'Panel');

      // Left-click on 'Initialize ArrayVariable' node.
      await page.getByTestId('card-initialize_arrayvariable').click({ button: 'right' });
      await page.getByTestId('msla-pin-menu-option').click();

      // Panel should be open, with 'Initialize Variable' action.
      const selectedPanel = page.locator('.msla-panel-border-selected');
      await expect(selectedPanel).toBeVisible();
      await expect(selectedPanel.locator('.msla-panel-card-header input#Initialize_ArrayVariable-title')).toBeVisible();
      await expect(selectedPanel.locator('.msla-panel-card-header button[aria-label="Unpin action"]')).not.toBeVisible();

      // Closing the single selected+pinned panel should collapse the drawer and unpin the action.
      await selectedPanel.getByTestId('msla-panel-header-close-nav').click();
      await expect(page.locator('.msla-panel-container')).not.toBeVisible();

      await page.getByTestId('card-initialize_arrayvariable').click({ button: 'right' });
      await expect(page.getByTestId('msla-pin-menu-option')).toHaveText('Pin action');
    });

    test('Can have both selected and pinned operations open, and close the panel', async ({ page }) => {
      await openSelectedAndPinnedPanels(page);

      const drawer = page.locator('.msla-panel-container');
      const nestedPanel = page.locator('.msla-panel-container-nested');
      const selectedPanel = page.locator('.msla-panel-border-selected');
      const pinnedPanel = page.locator('.msla-panel-layout-pinned');

      // Closing the selected pane should leave the pinned action open in a single-width drawer.
      await selectedPanel.getByTestId('msla-panel-header-close-nav').click();
      await expect(selectedPanel.locator('.msla-panel-card-header input#Parse_JSON-title')).not.toBeVisible();
      await expect(pinnedPanel.locator('.msla-panel-card-header input#Initialize_ArrayVariable-title')).toBeVisible();
      await expect(drawer).toBeVisible();
      await expect(nestedPanel).not.toHaveClass(/msla-panel-container-nested-dual/);
      await expect(drawer).toHaveCSS('width', '480px');

      // Closing the remaining pinned pane should collapse the drawer.
      await pinnedPanel.getByTestId('msla-panel-header-close-nav').click();
      await expect(drawer).not.toBeVisible();
    });

    test('Closing the pinned operation keeps the selected operation open', async ({ page }) => {
      await openSelectedAndPinnedPanels(page);

      const drawer = page.locator('.msla-panel-container');
      const nestedPanel = page.locator('.msla-panel-container-nested');
      const selectedPanel = page.locator('.msla-panel-border-selected');
      const pinnedPanel = page.locator('.msla-panel-layout-pinned');

      await pinnedPanel.getByTestId('msla-panel-header-close-nav').click();
      await expect(pinnedPanel.locator('.msla-panel-card-header input#Initialize_ArrayVariable-title')).not.toBeVisible();
      await expect(selectedPanel.locator('.msla-panel-card-header input#Parse_JSON-title')).toBeVisible();
      await expect(drawer).toBeVisible();
      await expect(nestedPanel).not.toHaveClass(/msla-panel-container-nested-dual/);
      await expect(drawer).toHaveCSS('width', '480px');
    });

    test('Can switch between different tabs independently in selected/pinned panels', async ({ page }) => {
      await openSelectedAndPinnedPanels(page);

      // Click on 'Settings' tab for 'Parse JSON' and on 'Code view' tab for 'Initialize ArrayVariable'.
      await page.locator('.msla-panel-border-selected #msla-node-details-panel-Parse_JSON button[value=SETTINGS]').click();
      await page.locator('.msla-panel-layout-pinned #msla-node-details-panel-Initialize_ArrayVariable button[value=CODE_VIEW]').click();

      // Operation panels should have their respective tabs open.
      await expect(page.locator('.msla-panel-border-selected .msla-setting-section').first()).toBeVisible();
      await expect(page.locator('.msla-panel-layout-pinned').getByTestId('msla-peek')).toBeVisible();
    });

    test('Should only show the panel info message when trigger type is request', async ({ page }) => {
      await page.goto('/');
      await GoToMockWorkflow(page, 'Panel');

      // Left-click on 'manual' trigger.
      await page.getByTestId('card-manual').click();

      // Panel should be open, with 'manual' action.
      await expect(page.locator('.msla-panel-container-nested .msla-panel-border-selected')).toBeVisible();
      await expect(page.locator('.msla-panel-card-header input#manual-title')).toBeVisible();
      await expect(page.getByTestId('msla-panel-header-trigger-info')).toBeVisible();

      // Left-click on 'Initialize ArrayVariable' node.
      await page.getByTestId('card-initialize_arrayvariable').click();
      await expect(page.locator('.msla-panel-card-header input#Initialize_ArrayVariable-title')).toBeVisible();
      await expect(page.getByTestId('msla-panel-header-trigger-info')).not.toBeVisible();
    });

    test('Should show proper operation panel tabs', async ({ page }) => {
      await page.goto('/');
      await GoToMockWorkflow(page, 'Panel');
      // Left-click on 'manual' trigger.
      await page.getByTestId('card-manual').click();
      await expect(page.getByRole('tab', { name: 'Parameters' })).toBeVisible();
      await expect(page.getByRole('tab', { name: 'Testing' })).not.toBeVisible();
      // Left-click on 'HTTP' node.
      await page.getByTestId('card-http').click();
      await expect(page.getByRole('tab', { name: 'Parameters' })).toBeVisible();
      await expect(page.getByRole('tab', { name: 'Testing' })).toBeVisible();
    });

    for (const { designer, route } of [
      { designer: 'designer v1', route: '/' },
      { designer: 'designer v2', route: '/v2' },
    ]) {
      test(`Should keep dynamic output failure details inside the panel in ${designer}`, async ({ page }) => {
        await page.goto(route);
        await GoToMockWorkflow(page, 'Dynamic Outputs Overflow');

        await page.getByTestId('card-manual').click();

        const errorMessage = page.getByTestId('msla-operation-error-message');
        await expect(errorMessage).toContainText('DYNAMIC-OUTPUTS-SENTINEL');

        const dimensions = await errorMessage.evaluate((element) => {
          const panelContent = element.closest('.msla-panel-content-container');
          if (!panelContent) {
            throw new Error('Operation error message is not inside the panel content container.');
          }

          return {
            clientWidth: element.clientWidth,
            scrollWidth: element.scrollWidth,
            errorRight: element.getBoundingClientRect().right,
            panelRight: panelContent.getBoundingClientRect().right,
          };
        });

        expect(dimensions.scrollWidth).toBeLessThanOrEqual(dimensions.clientWidth + 1);
        expect(dimensions.errorRight).toBeLessThanOrEqual(dimensions.panelRight + 1);
      });
    }
  }
);
