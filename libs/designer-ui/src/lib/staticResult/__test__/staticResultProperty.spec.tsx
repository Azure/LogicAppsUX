import { StaticResultProperty } from '../staticResultProperty';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { IntlProvider } from 'react-intl';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const renderProperty = (
  schema: { type: string; title?: string; enum: unknown[]; default?: unknown },
  updateParentProperties = vi.fn(),
  props: { title?: string; required?: boolean; isRoot?: boolean } = {}
) => {
  render(
    <IntlProvider locale="en" messages={{}}>
      <StaticResultProperty
        title={props.title ?? 'Property title'}
        required={props.required}
        isRoot={props.isRoot}
        schema={schema}
        updateParentProperties={updateParentProperties}
      />
    </IntlProvider>
  );

  return updateParentProperties;
};

const openDropdown = async (accessibleName: string) => {
  const user = userEvent.setup();
  const combobox = screen.getByRole('combobox', { name: accessibleName });
  await user.click(combobox);
  return { combobox, user };
};

describe('StaticResultProperty string enum dropdown', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('sorts enum options without mutating the schema', async () => {
    const enumValues = ['Unauthorized', 'BadRequest', 'ActionFailed'];
    renderProperty({ type: 'string', title: 'Error Code', enum: enumValues });

    await openDropdown('Error Code');

    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual(['ActionFailed', 'BadRequest', 'Unauthorized']);
    expect(enumValues).toEqual(['Unauthorized', 'BadRequest', 'ActionFailed']);
  });

  it('filters enum options case-insensitively', async () => {
    renderProperty({ type: 'string', title: 'Error Code', enum: ['AuthorizationFailed', 'BadRequest', 'AuthenticationFailed'] });
    const { combobox, user } = await openDropdown('Error Code');

    await user.type(combobox, 'aUtH');
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual(['AuthenticationFailed', 'AuthorizationFailed']);

    await user.clear(combobox);
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      'AuthenticationFailed',
      'AuthorizationFailed',
      'BadRequest',
    ]);
  });

  it('submits the selected enum value', async () => {
    const updateParentProperties = renderProperty({ type: 'string', title: 'Status', enum: ['ALPHA', 'Alpha', 'alpha'] }, vi.fn());
    await waitFor(() => expect(updateParentProperties).toHaveBeenCalledWith(''));
    updateParentProperties.mockClear();
    const { combobox, user } = await openDropdown('Status');

    await user.type(combobox, 'alp');
    await user.click(screen.getByRole('option', { name: 'alpha' }));

    expect(updateParentProperties).toHaveBeenCalledTimes(1);
    expect(updateParentProperties).toHaveBeenCalledWith('alpha');
  });

  it('preserves non-string enum values when selected', async () => {
    const updateParentProperties = renderProperty({ type: 'string', title: 'Status', enum: [20, 3, 1] }, vi.fn());
    await waitFor(() => expect(updateParentProperties).toHaveBeenCalledWith(''));
    updateParentProperties.mockClear();
    const { user } = await openDropdown('Status');

    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual(['1', '20', '3']);
    await user.click(screen.getByRole('option', { name: '20' }));

    expect(updateParentProperties).toHaveBeenCalledTimes(1);
    expect(updateParentProperties).toHaveBeenCalledWith(20);
  });

  it('preserves an existing case-sensitive enum selection', () => {
    renderProperty({ type: 'string', title: 'Status', enum: ['alpha', 'ALPHA', 'Alpha'], default: 'ALPHA' });

    expect(screen.getByRole('combobox', { name: 'Status' })).toHaveValue('ALPHA');
  });

  it('allows clearing and searching from an existing selection', async () => {
    renderProperty({ type: 'string', title: 'Status', enum: ['AuthenticationFailed', 'BadRequest'], default: 'BadRequest' });
    const { combobox, user } = await openDropdown('Status');

    await user.clear(combobox);
    expect(combobox).toHaveValue('');
    await user.type(combobox, 'auth');

    expect(combobox).toHaveValue('auth');
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual(['AuthenticationFailed']);
  });

  it.each([
    { value: 20, displayValue: '20' },
    { value: true, displayValue: 'true' },
  ])('preserves an existing $displayValue enum selection', ({ value, displayValue }) => {
    renderProperty({ type: 'string', title: 'Status', enum: [value], default: value });

    expect(screen.getByRole('combobox', { name: 'Status' })).toHaveValue(displayValue);
  });

  it('renders the enum label and required marker', () => {
    const { container } = render(
      <IntlProvider locale="en" messages={{}}>
        <StaticResultProperty
          title="Fallback title"
          required
          isRoot
          schema={{ type: 'string', title: 'Schema title', enum: ['One'] }}
          updateParentProperties={vi.fn()}
        />
      </IntlProvider>
    );

    const label = screen.getByText('Schema title', { selector: 'label' });
    expect(label).toHaveClass('msla-static-result-label');
    expect(within(label).getByLabelText('Required')).toHaveTextContent('*');
    const combobox = screen.getByRole('combobox', { name: 'Schema title' });
    expect(combobox).toBeRequired();
    expect(label).toHaveAttribute('for', combobox.id);
    expect(container.querySelectorAll('label')).toHaveLength(1);
  });

  it.each(['Tab', 'Escape', 'chevron'])('does not accept unmatched text when dismissed with %s', async (dismissal) => {
    const updateParentProperties = renderProperty({ type: 'string', title: 'Status', enum: ['Alpha', 'Bravo'], default: 'Alpha' }, vi.fn());
    await waitFor(() => expect(updateParentProperties).toHaveBeenCalledWith('Alpha'));
    updateParentProperties.mockClear();
    const { combobox, user } = await openDropdown('Status');

    await user.clear(combobox);
    await user.type(combobox, 'not-an-option');

    expect(combobox).toHaveValue('not-an-option');
    expect(await screen.findByText('No results found')).toBeInTheDocument();
    expect(screen.queryAllByRole('option')).toHaveLength(0);
    expect(updateParentProperties).not.toHaveBeenCalled();

    if (dismissal === 'Tab') {
      await user.tab();
    } else if (dismissal === 'Escape') {
      await user.keyboard('{Escape}');
    } else {
      await user.click(screen.getByRole('button', { name: 'Open Status' }));
    }

    expect(combobox).toHaveAttribute('aria-expanded', 'false');
    expect(combobox).toHaveValue('Alpha');
    expect(updateParentProperties).not.toHaveBeenCalled();
  });
});
