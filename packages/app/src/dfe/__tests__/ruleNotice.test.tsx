/**
 * The notice Create Rule leaves behind, drawn by Mantine's own stack rather than
 * a mock, because what the user sees depends on the stack's limits.
 */
import { MantineProvider } from '@mantine/core';
import { Notifications, notifications } from '@mantine/notifications';
import { act, render, screen } from '@testing-library/react';

import {
  showRuleNotice,
  showUnconfirmedRuleNotice,
} from '@/dfe/components/CreateRuleFromSearch/ruleNotice';
import { CreatedRule } from '@/dfe/ruleRequests';

const PR = 'https://git.example.com/deploy/pull/7';

const held = (name: string, extra: Partial<CreatedRule> = {}): CreatedRule => ({
  id: 'noisy-logins',
  display_name: name,
  review_required: true,
  ...extra,
});

const show = (...rules: CreatedRule[]) =>
  act(() => {
    rules.forEach(rule => showRuleNotice(rule, [], rule.id));
  });

beforeEach(() => {
  jest.useFakeTimers();
  render(
    <MantineProvider>
      <Notifications />
    </MantineProvider>,
  );
});

afterEach(() => {
  act(() => notifications.clean());
  jest.useRealTimers();
});

describe('the notice after Create Rule', () => {
  it.each([
    ['a held rule', held('Noisy logins'), 'Noisy logins is waiting for review'],
    ['a rule with no name', held(''), 'noisy-logins is waiting for review'],
    [
      'a landed rule',
      { id: 'r1', display_name: 'Noisy logins', warnings: ['w'] },
      'Check this rule: Noisy logins',
    ],
  ])('names %s', (_name, rule, title) => {
    show(rule);

    expect(screen.getByRole('alert')).toHaveTextContent(title);
  });

  it('opens the address in a tab that cannot reach back', () => {
    show(held('Noisy logins', { pr_url: PR }));

    const link = screen.getByRole('link');
    expect(link).toHaveAttribute('href', PR);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('stays until it is closed', () => {
    show(held('Noisy logins'));

    // The second wait lets a notice that closed itself leave the page.
    act(() => jest.advanceTimersByTime(60_000));
    act(() => jest.advanceTimersByTime(1000));

    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it.each([
    ['a held rule', () => show(held('Noisy logins'))],
    [
      'an unconfirmed one',
      () => act(() => showUnconfirmedRuleNotice('noisy-logins')),
    ],
  ])('outlives a quiet create but its own: %s', (_name, showNotice) => {
    showNotice();
    show({ id: 'another-search', display_name: 'Quiet rule' });
    act(() => jest.advanceTimersByTime(1000));
    expect(screen.getByRole('alert')).toBeInTheDocument();

    show({ id: 'noisy-logins', display_name: 'Noisy logins' });
    act(() => jest.advanceTimersByTime(1000));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('names the saved search of an unconfirmed rule', () => {
    act(() => showUnconfirmedRuleNotice('s1', 'Noisy logins'));

    expect(screen.getByRole('alert')).toHaveTextContent(
      'The rule for Noisy logins may have been created',
    );
  });

  it('gives way to the next rule, so other messages still show', () => {
    for (let n = 1; n <= 6; n++) {
      show(held(`Rule ${n}`));
      act(() => jest.advanceTimersByTime(1000));
    }
    act(() => {
      notifications.show({ message: 'Permission denied', autoClose: false });
      jest.advanceTimersByTime(1000);
    });

    const shown = screen.getAllByRole('alert').map(alert => alert.textContent);
    expect(shown).toHaveLength(2);
    expect(shown[0]).toContain('Rule 6 is waiting for review');
    expect(shown[1]).toContain('Permission denied');
  });

  it('scrolls the warnings and cuts off nothing above them', () => {
    show(held('Noisy logins', { pr_url: PR, warnings: ['One.', 'Two.'] }));

    expect(screen.getByRole('alert')).toHaveStyle({ maxHeight: 'none' });
    const warnings = screen.getByTestId('rule-notice-warnings');
    expect(warnings).toHaveStyle({ overflowY: 'auto', maxHeight: '40vh' });
    expect(warnings).toHaveTextContent('One.Two.');
    expect(warnings).not.toContainElement(screen.getByRole('link'));
  });
});
