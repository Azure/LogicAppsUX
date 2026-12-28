// @vitest-environment jsdom
import { FluentProvider, webLightTheme } from '@fluentui/react-components';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import React from 'react';
import { IntlProvider } from 'react-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkflowParameter } from '../workflowparameter';

const renderWrapped = (ui: React.ReactElement) =>
  render(
    <FluentProvider theme={webLightTheme}>
      <IntlProvider locale="en">{ui}</IntlProvider>
    </FluentProvider>
  );

describe('WorkflowParameter compare view', () => {
  afterEach(() => cleanup());

  it('renders modified Before/After diffs with custom labels alongside added, removed, and unchanged states', () => {
    const { container } = renderWrapped(
      <>
        <WorkflowParameter
          isReadOnly={true}
          compareLabels={{ beforeLabel: 'v1.0', afterLabel: 'v2.0' }}
          definition={{
            id: 'approvalThreshold',
            name: 'approvalThreshold',
            type: 'Int',
            value: '250',
            description: 'director approval',
            compareDiff: { status: 'modified', before: { type: 'Int', value: '100', description: 'manager approval' } },
          }}
        />
        <WorkflowParameter
          isReadOnly={true}
          definition={{ id: 'vipRate', name: 'vipRate', type: 'Float', value: '0.15', compareDiff: { status: 'added' } }}
        />
        <WorkflowParameter
          isReadOnly={true}
          definition={{ id: 'legacyApi', name: 'legacyApi', type: 'String', value: 'v1', compareDiff: { status: 'removed' } }}
        />
        <WorkflowParameter
          isReadOnly={true}
          definition={{ id: 'env', name: 'env', type: 'String', value: 'prod', compareDiff: { status: 'unchanged' } }}
        />
      </>
    );

    expect(screen.getByTestId('workflow-parameter-compare-badge-approvalThreshold')).toHaveTextContent('Modified');
    expect(screen.getByTestId('workflow-parameter-before-approvalThreshold-value')).toHaveTextContent('Before (v1.0)');
    expect(screen.getByTestId('workflow-parameter-before-approvalThreshold-value')).toHaveTextContent('100');
    expect(screen.getByTestId('workflow-parameter-after-approvalThreshold-value')).toHaveTextContent('After (v2.0)');
    expect(screen.getByTestId('workflow-parameter-after-approvalThreshold-value')).toHaveTextContent('250');
    expect(screen.getByTestId('workflow-parameter-before-approvalThreshold-description')).toHaveTextContent('manager approval');
    expect(screen.getByTestId('workflow-parameter-compare-badge-vipRate')).toHaveTextContent('Added');
    expect(screen.getByTestId('workflow-parameter-compare-badge-legacyApi')).toHaveTextContent('Removed');
    expect(screen.queryByTestId('workflow-parameter-compare-badge-env')).not.toBeInTheDocument();
    expect(container.querySelector('[data-compare-status="unchanged"]')).not.toBeNull();
  });

  it('masks SecureString and SecureObject values per version type and on removed Consumption parameters', () => {
    renderWrapped(
      <>
        <WorkflowParameter
          isReadOnly={true}
          useLegacy={true}
          definition={{
            id: 'apiSecret',
            name: 'apiSecret',
            type: 'SecureString',
            value: 'new-secret',
            defaultValue: 'new-default-secret',
            compareDiff: {
              status: 'modified',
              before: { type: 'SecureString', value: 'old-secret', defaultValue: 'old-default-secret' },
            },
          }}
        />
        <WorkflowParameter
          isReadOnly={true}
          useLegacy={true}
          definition={{
            id: 'typeChanged',
            name: 'typeChanged',
            type: 'String',
            value: 'public-val',
            compareDiff: { status: 'modified', before: { type: 'SecureObject', value: '{"token":"top-secret"}' } },
          }}
        />
        <WorkflowParameter
          isReadOnly={false}
          useLegacy={true}
          definition={{
            id: 'removedSecure',
            name: 'removedSecure',
            type: 'SecureString',
            defaultValue: 'removed-secret-default',
            value: 'removed-secret-val',
            compareDiff: {
              status: 'removed',
              before: { type: 'SecureString', defaultValue: 'removed-secret-default', value: 'removed-secret-val' },
            },
          }}
        />
      </>
    );

    expect(screen.getByTestId('workflow-parameter-before-apiSecret-value')).toHaveTextContent('••••••••');
    expect(screen.getByTestId('workflow-parameter-after-apiSecret-value')).toHaveTextContent('••••••••');
    expect(screen.getByTestId('workflow-parameter-before-apiSecret-defaultValue')).toHaveTextContent('••••••••');
    expect(screen.getByTestId('workflow-parameter-before-typeChanged-value')).toHaveTextContent('••••••••');
    expect(screen.getByTestId('workflow-parameter-after-typeChanged-value')).toHaveTextContent('public-val');
    for (const secret of ['old-secret', 'new-secret', 'old-default-secret', 'top-secret', 'removed-secret-default', 'removed-secret-val']) {
      expect(document.body.textContent).not.toContain(secret);
      expect(screen.queryByDisplayValue(secret)).not.toBeInTheDocument();
    }
  });

  it('preserves input DOM identity and focus when an editable compare field transitions from unchanged to modified', () => {
    const Wrapper = () => {
      const [val, setVal] = React.useState('prod-value');
      return (
        <WorkflowParameter
          isReadOnly={false}
          useLegacy={false}
          definition={{
            id: 'liveParam',
            name: 'liveParam',
            type: 'String',
            value: val,
            compareDiff: {
              status: val === 'prod-value' ? 'unchanged' : 'modified',
              before: { type: 'String', value: 'prod-value' },
              after: { type: 'String', value: val },
            },
          }}
          onChange={(event) => setVal(event.newDefinition.value ?? '')}
        />
      );
    };

    renderWrapped(<Wrapper />);
    fireEvent.click(screen.getByRole('button', { name: /liveParam/i }));
    const inputBefore = screen.getByDisplayValue('prod-value') as HTMLInputElement;
    inputBefore.focus();
    fireEvent.change(inputBefore, { target: { value: 'prod-value-edited' } });

    expect(screen.getByDisplayValue('prod-value-edited')).toBe(inputBefore);
    expect(document.activeElement).toBe(inputBefore);
    expect(screen.getByTestId('workflow-parameter-before-liveParam-value')).toHaveTextContent('prod-value');
  });

  it('invokes onRevert for whole-parameter and field-level revert buttons when editable, and hides them when read-only', () => {
    const onRevert = vi.fn();
    renderWrapped(
      <>
        <WorkflowParameter
          isReadOnly={false}
          onRevert={onRevert}
          definition={{
            id: 'modParam',
            name: 'modParam',
            type: 'Int',
            value: '250',
            compareDiff: { status: 'modified', before: { type: 'Int', value: '100' } },
          }}
        />
        <WorkflowParameter
          isReadOnly={false}
          onRevert={onRevert}
          definition={{
            id: 'remParam',
            name: 'remParam',
            type: 'String',
            value: 'legacy',
            compareDiff: { status: 'removed', before: { type: 'String', value: 'legacy' } },
          }}
        />
        <WorkflowParameter
          isReadOnly={true}
          onRevert={onRevert}
          definition={{
            id: 'lockedParam',
            name: 'lockedParam',
            type: 'Int',
            value: '2',
            compareDiff: { status: 'modified', before: { type: 'Int', value: '1' } },
          }}
        />
      </>
    );

    fireEvent.click(screen.getByTestId('workflow-parameter-compare-revert-modParam'));
    expect(onRevert).toHaveBeenCalledWith({ id: 'modParam' });

    fireEvent.click(screen.getByTestId('workflow-parameter-revert-modParam-value'));
    expect(onRevert).toHaveBeenCalledWith({ id: 'modParam', field: 'value' });

    fireEvent.click(screen.getByTestId('workflow-parameter-compare-revert-remParam'));
    expect(onRevert).toHaveBeenCalledWith({ id: 'remParam' });

    expect(screen.queryByTestId('workflow-parameter-compare-revert-lockedParam')).not.toBeInTheDocument();
  });
});
