// @vitest-environment jsdom
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { cleanup, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { IntlProvider } from 'react-intl';
import { afterEach, describe, expect, it } from 'vitest';
import { WorkflowParameter } from '../workflowparameter';

describe('WorkflowParameter compare view', () => {
  afterEach(() => {
    cleanup();
  });

  it('auto-expands modified parameters and displays Before/After diffs with a Modified badge', () => {
    render(
      <FluentProvider theme={webLightTheme}>
        <IntlProvider locale="en">
          <WorkflowParameter
            isReadOnly={true}
            isNewlyAdded={false}
            definition={{
              id: 'approvalThreshold',
              name: 'approvalThreshold',
              type: 'Int',
              value: '250',
              description: 'Minimum order total requiring director approval',
              compareDiff: {
                status: 'modified',
                before: {
                  type: 'Int',
                  value: '100',
                  description: 'Minimum order total requiring manager approval',
                },
              },
            }}
          />
        </IntlProvider>
      </FluentProvider>
    );

    expect(screen.getByTestId('workflow-parameter-compare-badge-approvalThreshold')).toHaveTextContent('Modified');
    expect(screen.getByTestId('workflow-parameter-before-approvalThreshold-value')).toHaveTextContent('100');
    expect(screen.getByTestId('workflow-parameter-after-approvalThreshold-value')).toHaveTextContent('250');
    expect(screen.getByTestId('workflow-parameter-before-approvalThreshold-description')).toHaveTextContent('manager approval');
    expect(screen.getByTestId('workflow-parameter-after-approvalThreshold-description')).toHaveTextContent('director approval');
  });

  it('renders Added, Removed, and dimmed Unchanged compare states', () => {
    const { container } = render(
      <FluentProvider theme={webLightTheme}>
        <IntlProvider locale="en">
          <WorkflowParameter
            isReadOnly={true}
            definition={{
              id: 'vipDiscountRate',
              name: 'vipDiscountRate',
              type: 'Float',
              value: '0.15',
              compareDiff: { status: 'added' },
            }}
          />
          <WorkflowParameter
            isReadOnly={true}
            definition={{
              id: 'legacyApiVersion',
              name: 'legacyApiVersion',
              type: 'String',
              value: 'v1',
              compareDiff: { status: 'removed' },
            }}
          />
          <WorkflowParameter
            isReadOnly={true}
            definition={{
              id: 'environmentName',
              name: 'environmentName',
              type: 'String',
              value: 'production',
              compareDiff: { status: 'unchanged' },
            }}
          />
        </IntlProvider>
      </FluentProvider>
    );

    expect(screen.getByTestId('workflow-parameter-compare-badge-vipDiscountRate')).toHaveTextContent('Added');
    expect(screen.getByTestId('workflow-parameter-compare-badge-legacyApiVersion')).toHaveTextContent('Removed');
    expect(screen.queryByTestId('workflow-parameter-compare-badge-environmentName')).not.toBeInTheDocument();
    expect(container.querySelector('[data-compare-status="unchanged"]')).not.toBeNull();
  });
});
