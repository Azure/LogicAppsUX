// @vitest-environment jsdom
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { IntlProvider } from 'react-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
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

  it('uses custom compareLabels in Before/After labels when provided', () => {
    render(
      <FluentProvider theme={webLightTheme}>
        <IntlProvider locale="en">
          <WorkflowParameter
            isReadOnly={true}
            isNewlyAdded={false}
            compareLabels={{ beforeLabel: 'v1.0', afterLabel: 'v2.0' }}
            definition={{
              id: 'approvalThreshold',
              name: 'approvalThreshold',
              type: 'Int',
              value: '250',
              compareDiff: {
                status: 'modified',
                before: {
                  type: 'Int',
                  value: '100',
                },
              },
            }}
          />
        </IntlProvider>
      </FluentProvider>
    );

    expect(screen.getByTestId('workflow-parameter-before-approvalThreshold-value')).toHaveTextContent('Before (v1.0)');
    expect(screen.getByTestId('workflow-parameter-after-approvalThreshold-value')).toHaveTextContent('After (v2.0)');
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

  it('supports editable After fields and item/field Revert buttons in editable compare mode', () => {
    const onRevert = vi.fn();
    const onChange = vi.fn();

    render(
      <FluentProvider theme={webLightTheme}>
        <IntlProvider locale="en">
          <WorkflowParameter
            isReadOnly={false}
            isNewlyAdded={false}
            onChange={onChange}
            onRevert={onRevert}
            definition={{
              id: 'approvalThreshold',
              name: 'approvalThreshold',
              type: 'Int',
              value: '250',
              compareDiff: {
                status: 'modified',
                before: {
                  type: 'Int',
                  value: '100',
                },
              },
            }}
          />
          <WorkflowParameter
            isReadOnly={false}
            isNewlyAdded={false}
            onRevert={onRevert}
            definition={{
              id: 'legacyApiVersion',
              name: 'legacyApiVersion',
              type: 'String',
              value: 'v1',
              compareDiff: {
                status: 'removed',
                before: {
                  type: 'String',
                  value: 'v1',
                },
              },
            }}
          />
        </IntlProvider>
      </FluentProvider>
    );

    // Item-level Revert on modified parameter
    fireEvent.click(screen.getByTestId('workflow-parameter-compare-revert-approvalThreshold'));
    expect(onRevert).toHaveBeenCalledWith({ id: 'approvalThreshold' });

    // Field-level Revert on modified Value field
    fireEvent.click(screen.getByTestId('workflow-parameter-revert-approvalThreshold-value'));
    expect(onRevert).toHaveBeenCalledWith({ id: 'approvalThreshold', field: 'value' });

    // Editable After input on modified parameter
    const afterBlock = screen.getByTestId('workflow-parameter-after-approvalThreshold-value');
    const afterInput = afterBlock.querySelector('input') as HTMLInputElement;
    expect(afterInput).not.toBeNull();
    expect(afterInput.disabled).toBe(false);
    fireEvent.change(afterInput, { target: { value: '500' } });
    expect(onChange).toHaveBeenCalled();

    // Removed parameter keeps its fields read-only while offering item-level Revert
    fireEvent.click(screen.getByTestId('workflow-parameter-compare-revert-legacyApiVersion'));
    expect(onRevert).toHaveBeenCalledWith({ id: 'legacyApiVersion' });
  });

  it('masks SecureString and SecureObject values per version type in compare diffs', () => {
    render(
      <FluentProvider theme={webLightTheme}>
        <IntlProvider locale="en">
          <WorkflowParameter
            isReadOnly={true}
            useLegacy={true}
            definition={{
              id: 'apiSecret',
              name: 'apiSecret',
              type: 'SecureString',
              value: 'new-super-secret',
              defaultValue: 'new-default-secret',
              compareDiff: {
                status: 'modified',
                before: {
                  type: 'SecureString',
                  value: 'old-super-secret',
                  defaultValue: 'old-default-secret',
                },
              },
            }}
          />
          <WorkflowParameter
            isReadOnly={true}
            useLegacy={true}
            definition={{
              id: 'changedTypeParam',
              name: 'changedTypeParam',
              type: 'String',
              value: 'now-public-value',
              compareDiff: {
                status: 'modified',
                before: {
                  type: 'SecureObject',
                  value: '{"token":"top-secret"}',
                },
              },
            }}
          />
        </IntlProvider>
      </FluentProvider>
    );

    const secretBefore = screen.getByTestId('workflow-parameter-before-apiSecret-value');
    const secretAfter = screen.getByTestId('workflow-parameter-after-apiSecret-value');
    expect(secretBefore).toHaveTextContent('••••••••');
    expect(secretAfter).toHaveTextContent('••••••••');
    expect(secretBefore).not.toHaveTextContent('old-super-secret');
    expect(secretAfter).not.toHaveTextContent('new-super-secret');

    const defaultBefore = screen.getByTestId('workflow-parameter-before-apiSecret-defaultValue');
    const defaultAfter = screen.getByTestId('workflow-parameter-after-apiSecret-defaultValue');
    expect(defaultBefore).toHaveTextContent('••••••••');
    expect(defaultAfter).toHaveTextContent('••••••••');
    expect(defaultBefore).not.toHaveTextContent('old-default-secret');
    expect(defaultAfter).not.toHaveTextContent('new-default-secret');

    const typeChangeBefore = screen.getByTestId('workflow-parameter-before-changedTypeParam-value');
    const typeChangeAfter = screen.getByTestId('workflow-parameter-after-changedTypeParam-value');
    expect(typeChangeBefore).toHaveTextContent('••••••••');
    expect(typeChangeBefore).not.toHaveTextContent('top-secret');
    expect(typeChangeAfter).toHaveTextContent('now-public-value');
  });
});
