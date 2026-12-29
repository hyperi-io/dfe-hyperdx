import { Anchor, Stack, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';

import { DFE_UI_BASE_URL } from '@/config';
import { parseWarnings } from '@/dfe/ruleCheck';
import { CreatedRule } from '@/dfe/ruleRequests';

const NOTICE_ID = 'dfe-rule-notice';

// The search that the notice on screen is about.
let noticeSearch: string | undefined;

/** Take the notice down, for one about `search` to replace it. */
function replaceNotice(search: string): void {
  notifications.hide(NOTICE_ID);
  noticeSearch = search;
}

/** Say that a create went unanswered, so the rule may already be in Rules. */
export function showUnconfirmedRuleNotice(
  search: string,
  savedSearchName?: string | null,
): void {
  replaceNotice(search);
  notifications.show({
    id: NOTICE_ID,
    color: 'yellow',
    title: savedSearchName
      ? `The rule for ${savedSearchName} may have been created`
      : 'The rule may have been created',
    message: (
      <Stack gap="xs" c="var(--mantine-color-text)">
        <Text size="sm">
          The DFE engine did not confirm it. Check Rules before you create it
          again.
        </Text>
        <Anchor
          href={`${DFE_UI_BASE_URL}/rules`}
          target="_blank"
          rel="noopener noreferrer"
          size="sm"
        >
          Open Rules
        </Anchor>
      </Stack>
    ),
    autoClose: false,
    closeButtonProps: { 'aria-label': 'Close' },
    styles: { title: { overflowWrap: 'anywhere' } },
  });
}

/**
 * Say that a rule waits for review, and show any warning the create returned
 * that is not in `listed`. The notice stays until it is closed, because a rule
 * that landed opens in a new tab over it. A later rule's notice takes its place,
 * so they never fill the stack and hold back another message. A rule with nothing
 * to say takes down only a notice about its own `search`.
 */
export function showRuleNotice(
  rule: CreatedRule,
  listed: string[],
  search: string,
): void {
  const held = rule.review_required === true;
  const warnings = parseWarnings(rule).filter(
    warning => !listed.includes(warning),
  );
  if (!held && warnings.length === 0) {
    if (noticeSearch === search) {
      notifications.hide(NOTICE_ID);
    }
    return;
  }
  replaceNotice(search);
  const name = rule.display_name || rule.id;
  notifications.show({
    id: NOTICE_ID,
    color: 'yellow',
    title: held ? `${name} is waiting for review` : `Check this rule: ${name}`,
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
        {warnings.length > 0 && (
          <Stack
            gap="xs"
            mah="40vh"
            // A search term can be longer than the notice, with no space in it.
            style={{ overflowY: 'auto', overflowWrap: 'anywhere' }}
            data-testid="rule-notice-warnings"
          >
            {warnings.map(warning => (
              <Text key={warning} size="sm">
                {warning}
              </Text>
            ))}
          </Stack>
        )}
      </Stack>
    ),
    autoClose: false,
    closeButtonProps: { 'aria-label': 'Close' },
    // Mantine cuts a notice off at 200px. The warnings scroll instead.
    style: { maxHeight: 'none' },
    styles: { title: { overflowWrap: 'anywhere' } },
  });
}
