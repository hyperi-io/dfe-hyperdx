/**
 * The Create Rule popover opens clear of the search controls, which wrap in a
 * narrow window and take the clicks of whatever it covers.
 *
 * The API's answers are stubbed: the session is writable, and the engine's dry
 * run refuses the search unless a test has it warn.
 */
import type { Page } from '@playwright/test';

import { expect, test } from '../utils/base-test';

const VIEWPORTS = [
  { name: 'wide', width: 1600, height: 900 },
  { name: 'narrow', width: 800, height: 900 },
];

// A search with no `where` is refused by the page itself, without asking.
const TIME_ONLY = 'Timestamp >= now() - INTERVAL 1 DAY';

async function searchOnTimeAlone(page: Page) {
  await page.goto('/search');
  // A `where` is only searched beside a source, which the page picks first.
  await expect(page).toHaveURL(/[?&]source=/);
  const url = new URL(page.url());
  url.searchParams.set('where', TIME_ONLY);
  url.searchParams.set('whereLanguage', 'sql');
  await page.goto(url.toString());
}

test.describe('Search: Create Rule popover', { tag: ['@search'] }, () => {
  let asked: string[] = [];

  test.beforeEach(async ({ page }) => {
    asked = [];
    await page.route('**/dfe/session', route =>
      route.fulfill({ json: { role: 'admin', readOnly: false } }),
    );
    await page.route('**/dfe/export-sql', route => {
      asked.push('export-sql');
      return route.fulfill({ json: { rawSql: 'SELECT 1' } });
    });
    await page.route('**/dfe/validate-rule', route => {
      asked.push('validate-rule');
      return route.fulfill({
        status: 422,
        contentType: 'application/problem+json',
        body: JSON.stringify({
          code: 'rule_empty_filter',
          detail: 'no filter',
          dropped_bounds: [TIME_ONLY],
        }),
      });
    });
  });

  for (const { name, width, height } of VIEWPORTS) {
    test(`covers no search control at a ${name} viewport`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await searchOnTimeAlone(page);

      const button = page.getByTestId('create-rule-from-search-button');
      await expect(button).toHaveAttribute('aria-disabled', 'true', {
        timeout: 30_000,
      });
      // The button is aria-disabled, which `click()` would wait out.
      await button.hover();
      await page.mouse.down();
      await page.mouse.up();

      const explanation = page.getByTestId('create-rule-precheck');
      await expect(explanation).toContainText(
        'This search only filters on time.',
      );
      await expect(explanation).toContainText(TIME_ONLY);
      expect(asked).toContain('export-sql');
      expect(asked).toContain('validate-rule');

      // Polled, as the popover moves into place over its opening transition.
      const controls = page.getByTestId('search-form');
      await expect
        .poll(async () => {
          const popover = await explanation.boundingBox();
          const form = await controls.boundingBox();
          if (!popover || !form) return -1;
          // The gap below the form or above it, negative where they overlap.
          return Math.max(
            popover.y - (form.y + form.height),
            form.y - (popover.y + popover.height),
          );
        })
        .toBeGreaterThanOrEqual(0);

      await page.screenshot({
        path: test.info().outputPath(`create-rule-${name}.png`),
      });
    });
  }

  test('reaches the confirm button by Tab from the warnings', async ({
    page,
  }) => {
    await page.route('**/dfe/validate-rule', route =>
      route.fulfill({ json: { warnings: ['This rule matches every host.'] } }),
    );
    await searchOnTimeAlone(page);

    const button = page.getByTestId('create-rule-from-search-button');
    // Set once the warnings are in, so that the click lists them.
    await expect(button).toHaveAttribute('aria-expanded', 'false', {
      timeout: 30_000,
    });
    await button.click();
    await expect(page.getByTestId('create-rule-warnings')).toBeFocused();

    await page.keyboard.press('Tab');

    await expect(page.getByTestId('create-rule-confirm')).toBeFocused();
  });
});
