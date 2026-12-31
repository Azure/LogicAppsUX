import { expect, test } from '@playwright/test';
import type { RootState } from '../../libs/designer-v2/src/lib/core/store';
import { getSerializedWorkflowFromStateV2 } from './utils/designerFunctions';
import { openSharedWorkflow, waitForViewport } from './utils/sharedNodeUi';

interface MarqueePointerEvidence {
  type: string;
  button: number;
  buttons: number;
  shiftKey: boolean;
  targetIsPane: boolean;
}

type MarqueeWindow = Window & { __marqueePointerEvidence?: MarqueePointerEvidence[] };

for (const flag of ['true', 'false'] as const) {
  test.describe(`Local graph commands, flag ${flag}`, { tag: ['@mock', '@shared-node-ui'] }, () => {
    test('collapses and expands all real nested graphs without changing definitions', async ({ page }) => {
      await openSharedWorkflow(page, 'All Scope Nodes', flag);
      const before = await getSerializedWorkflowFromStateV2(page);
      await expect(page.locator('#msla-node-Condition')).toHaveCount(1);
      await page.getByRole('button', { name: 'Collapse all', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Expand all', exact: true })).toBeVisible();
      await expect(page.locator('#msla-node-Condition')).toHaveCount(0);
      expect((await getSerializedWorkflowFromStateV2(page)).definition.actions).toEqual(before.definition.actions);
      await page.getByRole('button', { name: 'Expand all', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Collapse all', exact: true })).toBeVisible();
      await expect(page.locator('#msla-node-Condition')).toHaveCount(1);
      expect((await getSerializedWorkflowFromStateV2(page)).definition.actions).toEqual(before.definition.actions);
    });

    test('commits an actual full-enclosure marquee selection of the two parallel actions', async ({ page }) => {
      await openSharedWorkflow(page, 'General Run After', flag);
      const before = await getSerializedWorkflowFromStateV2(page);
      const cards = await Promise.all(
        ['Compose', 'Execute_a_navigation_plan'].map((id) => page.locator(`.react-flow__node[data-id="${id}"]`).boundingBox())
      );
      if (!cards[0] || !cards[1]) {
        throw new Error('Both actual parallel operation surfaces must be mounted for full-enclosure selection.');
      }
      const cardLeft = Math.min(cards[0].x, cards[1].x);
      const cardTop = Math.min(cards[0].y, cards[1].y);
      const right = Math.max(cards[0].x + cards[0].width, cards[1].x + cards[1].width) + 8;
      const bottom = Math.max(cards[0].y + cards[0].height, cards[1].y + cards[1].height) + 8;
      const origin = await page.evaluate(
        ({ cardLeft, cardTop }) => {
          const pane = document.querySelector('.react-flow__pane');
          if (!pane) {
            throw new Error('The React Flow pane must be mounted before marquee selection.');
          }
          const paneBounds = pane.getBoundingClientRect();
          for (let y = cardTop - 8; y > paneBounds.top; y -= 4) {
            for (let x = cardLeft - 8; x > paneBounds.left; x -= 4) {
              if (document.elementFromPoint(x, y) === pane) {
                return { x, y };
              }
            }
          }
          throw new Error('No React Flow pane point was available above and left of the selected cards.');
        },
        { cardLeft, cardTop }
      );
      await page.evaluate(() => {
        const pane = document.querySelector('.react-flow__pane');
        if (!pane) {
          throw new Error('The React Flow pane must be mounted before recording pointer evidence.');
        }
        const evidence: MarqueePointerEvidence[] = [];
        for (const type of ['pointerdown', 'pointermove', 'pointerup']) {
          pane.addEventListener(
            type,
            (event) => {
              const pointerEvent = event as PointerEvent;
              evidence.push({
                type,
                button: pointerEvent.button,
                buttons: pointerEvent.buttons,
                shiftKey: pointerEvent.shiftKey,
                targetIsPane: pointerEvent.target === pane,
              });
            },
            { capture: true }
          );
        }
        (window as MarqueeWindow).__marqueePointerEvidence = evidence;
      });
      await page.keyboard.down('Shift');
      await page.evaluate(
        () =>
          new Promise<void>((resolve) => {
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
          })
      );
      await page.mouse.move(origin.x, origin.y);
      await page.mouse.down();
      await page.mouse.move(origin.x + 5, origin.y + 5, { steps: 2 });
      const selection = page.locator('.react-flow__selection');
      await expect(selection).toBeVisible();
      await page.mouse.move(right, bottom, { steps: 12 });
      const selectionBounds = await selection.boundingBox();
      expect(selectionBounds).not.toBeNull();
      if (!selectionBounds) {
        throw new Error('The React Flow selection rectangle must be measurable before release.');
      }
      expect(selectionBounds.x).toBeLessThanOrEqual(cardLeft);
      expect(selectionBounds.y).toBeLessThanOrEqual(cardTop);
      expect(selectionBounds.x + selectionBounds.width).toBeGreaterThanOrEqual(right - 8);
      expect(selectionBounds.y + selectionBounds.height).toBeGreaterThanOrEqual(bottom - 8);
      await page.mouse.up();
      const pointerEvidence = await page.evaluate(() => (window as MarqueeWindow).__marqueePointerEvidence ?? []);
      expect(pointerEvidence.find((event) => event.type === 'pointerdown')).toMatchObject({
        type: 'pointerdown',
        button: 0,
        buttons: 1,
        shiftKey: true,
        targetIsPane: true,
      });
      expect(pointerEvidence.some((event) => event.type === 'pointermove' && event.buttons === 1 && event.shiftKey)).toBe(true);
      expect(pointerEvidence.find((event) => event.type === 'pointerup')).toMatchObject({
        type: 'pointerup',
        button: 0,
        buttons: 0,
        shiftKey: true,
        targetIsPane: true,
      });
      await expect
        .poll(() =>
          page.evaluate(() =>
            (window as Window & { DesignerStoreV2: { getState(): RootState } }).DesignerStoreV2.getState()
              .panel.operationContent.selectedNodeIds.slice()
              .sort()
          )
        )
        .toEqual(['Compose', 'Execute_a_navigation_plan']);
      await page.keyboard.up('Shift');
      expect((await getSerializedWorkflowFromStateV2(page)).definition.actions).toEqual(before.definition.actions);
    });

    test('uses host keyboard navigation and native panel focus for the actual adjacent operations', async ({ page }) => {
      await openSharedWorkflow(page, 'General Run After', flag);
      const before = await getSerializedWorkflowFromStateV2(page);
      const initial = page.locator('#msla-node-Init_all');
      await initial.press('Enter');
      await page.getByTestId('msla-panel-header-close-nav').click();
      await initial.focus();
      await page.keyboard.press('ControlOrMeta+ArrowUp');
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              (window as Window & { DesignerStoreV2: { getState(): RootState } }).DesignerStoreV2.getState().panel.operationContent
                .selectedNodeId
          )
        )
        .toBe('Http');
      await expect(page.getByTestId('msla-panel-header-close-nav')).toBeFocused();
      await page.keyboard.press('ControlOrMeta+ArrowDown');
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              (window as Window & { DesignerStoreV2: { getState(): RootState } }).DesignerStoreV2.getState().panel.operationContent
                .selectedNodeId
          )
        )
        .toBe('Init_all');
      await expect(page.locator('#msla-node-Init_all')).toBeFocused();
      expect((await getSerializedWorkflowFromStateV2(page)).definition.actions).toEqual(before.definition.actions);
    });
  });
}

test(
  'preserves the actual handoff spline midpoint and removes the handoff through its real menu',
  {
    tag: ['@mock', '@shared-node-ui'],
  },
  async ({ page }, testInfo) => {
    await openSharedWorkflow(page, 'Basic A2A');
    const before = await getSerializedWorkflowFromStateV2(page);
    const path = page.locator('.react-flow__edge-HANDOFF_EDGE path[data-line="dashedNeutral"]');
    await expect(path).toHaveCount(1);
    const edit = page.getByRole('button', { name: 'Edit handoff', exact: true });
    await expect(edit).toHaveCount(1);
    await waitForViewport(page);
    await expect
      .poll(() =>
        edit.evaluate((button) => {
          const path = document.querySelector<SVGPathElement>('.react-flow__edge-HANDOFF_EDGE path[data-line="dashedNeutral"]');
          if (!path || path.getTotalLength() <= 0 || !path.getScreenCTM()) {
            return Number.POSITIVE_INFINITY;
          }
          const point = path.getPointAtLength(path.getTotalLength() / 2).matrixTransform(path.getScreenCTM()!);
          const rect = button.getBoundingClientRect();
          return Math.max(Math.abs(point.x - rect.x - rect.width / 2), Math.abs(point.y - rect.y - rect.height / 2));
        })
      )
      .toBeLessThan(0.5);
    await edit.focus();
    await edit.press('Enter');
    await expect(page.getByRole('menuitem', { name: 'Edit handoff', exact: true })).toBeVisible();
    await page.getByRole('menuitem', { name: 'Delete handoff', exact: true }).click();
    await expect(path).toHaveCount(0);
    const after = await getSerializedWorkflowFromStateV2(page);
    expect(after.definition.actions.Another_Agent).toEqual(before.definition.actions.Another_Agent);
    const tools = { ...before.definition.actions.WorkflowAgent.tools };
    delete tools.handoff_from_WorkflowAgent_to_Another_Agent_tool;
    expect(after.definition.actions.WorkflowAgent.tools).toEqual(tools);
    await page.screenshot({ path: testInfo.outputPath('handoff-removed.png'), animations: 'disabled' });
  }
);
