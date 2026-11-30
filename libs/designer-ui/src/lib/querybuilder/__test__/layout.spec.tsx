import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import { render } from '@testing-library/react';
import { TokenType } from '@microsoft/logic-apps-shared';
import { QueryBuilderEditor } from '../index';
import type { ValueSegment } from '../../editor';
import { ValueSegmentType } from '../../editor';
import { createTestGroup, createTestRow, createTestValueSegment, mockGetTokenPicker, QueryBuilderTestWrapper } from './test-utils';

// Regression coverage for ICM 21000002611615: long token names collapsed the condition operator dropdown.
const stylesheet = readFileSync(resolve(__dirname, '../querybuilder.less'), 'utf8');

// Measured width the operator combobox needs to show its longest label, "not starts with".
const LONGEST_OPERATOR_LABEL_WIDTH = 114;

const getPixelVariable = (name: string): number =>
  Number.parseFloat(stylesheet.match(new RegExp(`@${name}:\\s*([\\d.]+)px;`))?.[1] ?? 'NaN');

const getRowContentRules = (): string =>
  stylesheet.match(/\.msla-querybuilder-row-content\s*\{([\s\S]*?)\.msla-querybuilder-row-value-input/)?.[1] ?? '';

const createTokenSegment = (title: string): ValueSegment[] => [
  {
    id: `token-${title}`,
    type: ValueSegmentType.TOKEN,
    value: `variables('${title}')`,
    token: { key: `variables:${title}`, title, tokenType: TokenType.VARIABLE },
  },
];

describe('Query builder layout', () => {
  describe('stylesheet', () => {
    it('does not pin groups or rows to a fixed width', () => {
      expect(stylesheet).not.toMatch(/(?:^|[\s;{])(?:min-)?width:\s*550px/);
    });

    it('gives operands and the operator fixed minimums so long operands cannot collapse the operator', () => {
      const rowRules = getRowContentRules();

      expect(rowRules).toContain('min-width: @querybuilder-operand-min-width;');
      expect(rowRules).toContain('min-width: @querybuilder-operator-min-width;');
      expect(getPixelVariable('querybuilder-operand-min-width')).toBeGreaterThan(0);
      expect(getPixelVariable('querybuilder-operator-min-width')).toBeGreaterThanOrEqual(LONGEST_OPERATOR_LABEL_WIDTH);
    });

    it('wraps operands onto a new line instead of squeezing them when a row is too narrow', () => {
      expect(getRowContentRules()).toMatch(/flex-wrap:\s*wrap/);
    });

    it('scrolls horizontally inside the query builder instead of relying on the panel', () => {
      expect(stylesheet).toMatch(/\.msla-querybuilder-container\s*\{[^}]*overflow-x:\s*auto/);
    });
  });

  describe('rendered rows', () => {
    const longTokenName = 'forTestTooLongcharactorParameter';
    const renderLongTokenConditions = () =>
      render(
        <QueryBuilderTestWrapper>
          <QueryBuilderEditor
            groupProps={createTestGroup({
              items: [
                createTestRow({ operand1: createTokenSegment(longTokenName), operand2: createTokenSegment('paramJI3C001h04-ProcUpTime') }),
                createTestGroup({
                  items: [
                    createTestRow({
                      operand1: createTokenSegment('ExecutionDate'),
                      operand2: createTokenSegment('paramJI3C001h04-ProcDwTime'),
                    }),
                  ],
                }),
                createTestRow({ operand1: createTokenSegment(longTokenName), operand2: createTestValueSegment('short') }),
              ],
            })}
            getTokenPicker={mockGetTokenPicker}
            onChange={vi.fn()}
          />
        </QueryBuilderTestWrapper>
      );

    it('renders operand, operator, operand as the three items of every row, including nested groups', () => {
      const { container } = renderLongTokenConditions();
      const rows = container.querySelectorAll('.msla-querybuilder-row-content');

      expect(rows).toHaveLength(3);
      rows.forEach((row) => {
        const [operand1, operator, operand2] = Array.from(row.children) as HTMLElement[];
        expect(row.children).toHaveLength(3);
        expect(operand1.querySelector('.msla-querybuilder-row-value-input')).not.toBeNull();
        expect(operator).toHaveClass('msla-querybuilder-row-dropdown-container');
        expect(operator.querySelector('[role="combobox"]')).not.toBeNull();
        // An inline min-width would override the stylesheet's operator minimum.
        expect(operator.style.minWidth).toBe('');
        expect(operand2.querySelector('.msla-querybuilder-row-value-input')).not.toBeNull();
      });
    });

    it('keeps the operator enabled when the left operand is a long token', () => {
      const { container } = renderLongTokenConditions();
      const operators = container.querySelectorAll<HTMLInputElement>('.msla-querybuilder-row-dropdown-container [role="combobox"]');

      expect(operators).toHaveLength(3);
      operators.forEach((operator) => expect(operator).not.toBeDisabled());
    });

    it('renders operand tokens with the class the stylesheet uses to size them', () => {
      const { container } = renderLongTokenConditions();
      expect(stylesheet).toMatch(/\.msla-token-wrapper\s*\{\s*box-sizing:\s*border-box/);
      const tokens = container.querySelectorAll('.msla-querybuilder-row-value-input .msla-token-wrapper');
      expect(tokens).toHaveLength(5);
      expect(Array.from(tokens).map((token) => token.textContent)).toEqual(
        expect.arrayContaining([expect.stringContaining(longTokenName)])
      );
    });
  });
});
