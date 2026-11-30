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

const resolveLessVariables = (value: string): string =>
  value.replace(/@([\w-]+)/g, (match, name) => stylesheet.match(new RegExp(`@${name}:\\s*([^;]+);`))?.[1].trim() ?? match);

const getRowGridTracks = (): string[] => {
  const declaration = stylesheet.match(/\.msla-querybuilder-row-content\s*\{[^}]*?grid-template-columns:\s*([^;]+);/)?.[1];
  expect(declaration).toBeDefined();
  return resolveLessVariables(declaration ?? '').match(/minmax\([^)]*\)|\S+/g) ?? [];
};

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

    it('gives every row column a fixed, non-zero minimum so long operands cannot collapse the operator', () => {
      const tracks = getRowGridTracks();

      expect(tracks).toHaveLength(3);
      const minimums = tracks.map((track) => {
        const match = track.match(/^minmax\((\d+)px,\s*[\d.]+fr\)$/);
        expect(match, `track "${track}" should be minmax(<px>, <fr>)`).not.toBeNull();
        return Number(match?.[1]);
      });

      const [operand1Min, operatorMin, operand2Min] = minimums;
      expect(operand1Min).toBeGreaterThan(0);
      expect(operand2Min).toBeGreaterThan(0);
      expect(operatorMin).toBeGreaterThanOrEqual(64);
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

    it('renders operand, operator, operand as the three grid columns of every row, including nested groups', () => {
      const { container } = renderLongTokenConditions();
      const rows = container.querySelectorAll('.msla-querybuilder-row-content');

      expect(rows).toHaveLength(3);
      rows.forEach((row) => {
        const columns = Array.from(row.children);
        expect(columns).toHaveLength(3);
        expect(columns[0].querySelector('.msla-querybuilder-row-value-input')).not.toBeNull();
        expect(columns[1]).toHaveClass('msla-querybuilder-row-dropdown-container');
        expect(columns[1].querySelector('[role="combobox"]')).not.toBeNull();
        expect(columns[2].querySelector('.msla-querybuilder-row-value-input')).not.toBeNull();
      });
    });

    it('keeps the operator enabled when the left operand is a long token', () => {
      const { container } = renderLongTokenConditions();
      const operators = container.querySelectorAll<HTMLInputElement>('.msla-querybuilder-row-dropdown-container [role="combobox"]');

      expect(operators).toHaveLength(3);
      operators.forEach((operator) => expect(operator).not.toBeDisabled());
    });

    it('renders operand tokens with the automation id the stylesheet uses to size them', () => {
      const { container } = renderLongTokenConditions();
      const tokenSelector = stylesheet.match(/(\[data-automation-id\^="msla-token "\])\s*\{/)?.[1];

      expect(tokenSelector).toBeDefined();
      const tokens = container.querySelectorAll(`.msla-querybuilder-row-value-input ${tokenSelector}`);
      expect(tokens).toHaveLength(5);
      expect(Array.from(tokens).map((token) => token.textContent)).toEqual(
        expect.arrayContaining([expect.stringContaining(longTokenName)])
      );
    });
  });
});
