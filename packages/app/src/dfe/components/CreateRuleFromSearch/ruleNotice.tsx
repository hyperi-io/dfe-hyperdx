import { Anchor, Stack, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';

import { parseWarnings } from '@/dfe/ruleCheck';
import { CreatedRule } from '@/dfe/ruleRequests';

/**
 * Say that a rule waits for review, and show any warning the create returned
 * that is not in `listed`. The notice stays until it is closed, because a rule
 * that landed opens in a new tab over it.
 */
export function showRuleNotice(rule: CreatedRule, listed: string[]): void {
  const held = rule.review_required === true;
  const warnings = parseWarnings(rule).filter(
    warning => !listed.includes(warning),
  );
  if (!held && warnings.length === 0) {
    return;
  }
  notifications.show({
    color: 'yellow',
    title: held ? 'Your rule is waiting for review' : 'Check this rule',
    message: (
      // A notice's own grey is too faint for text the user has to act on.
      <Stack gap="xs" c="var(--mantine-color-text)">
        {held && (
          <Text size="sm">
            It is saved but not in Rules yet. It appears there once a reviewer
            accepts it.
            {!rule.pr_url && ' Ask your DFE administrator to review it.'}
          </Text>
        )}
        {held && rule.pr_url && (
          <Anchor
            href={rule.pr_url}
            target="_blank"
            rel="noopener noreferrer"
            size="sm"
          >
            Open the review request
          </Anchor>
        )}
        {warnings.map(warning => (
          // A search term can be longer than the notice, with no space in it.
          <Text key={warning} size="sm" style={{ overflowWrap: 'anywhere' }}>
            {warning}
          </Text>
        ))}
      </Stack>
    ),
    autoClose: false,
    closeButtonProps: { 'aria-label': 'Close' },
  });
}
