/**
 * The Create Rule explanation opens clear of the search controls, which wrap in
 * a narrow window and take the clicks of whatever it covers.
 *
 * The API's answers are stubbed: the session is writable, and the engine's dry
 * run refuses the search.
 */
import { expect, test } from '../utils/base-test';

const VIEWPORTS = [
  { name: 'wide', width: 1600, height: 900 },
  { name: 'narrow', width: 800, height: 900 },
];

test.describe('Search: Create Rule explanation', { tag: ['@search'] }, () => {
  test.beforeEach(async ({ page }) => {
    await page.route('**/dfe/session', route =>
      route.fulfill({ json: { role: 'admin', readOnly: false } }),
    );
    await page.route('**/dfe/export-sql', route =>
      route.fulfill({ json: { rawSql: 'SELECT 1' } }),
    );
    await page.route('**/dfe/validate-rule', route =>
      route.fulfill({
        status: 422,
        contentType: 'application/problem+json',
        body: JSON.stringify({
          code: 'rule_empty_filter',
          detail: 'no filter',
          dropped_bounds: ['TimestampTime >= 1'],
        }),
      }),
    );
  });

  for (const { name, width, height } of VIEWPORTS) {
    test(`covers no search control at a ${name} viewport`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await page.goto('/search');

      const button = page.getByTestId('create-rule-from-search-button');
      await expect(button).toHaveAttribute('aria-disabled', 'true', {
        timeout: 30_000,
      });
      // The button is aria-disabled, which Playwright would otherwise wait out.
      await button.click({ force: true });

      const explanation = page.getByTestId('create-rule-precheck');
      await expect(explanation).toBeVisible();

      // Polled, as the popover moves into place over its opening transition.
      const controls = page.getByTestId('search-form');
      await expect
        .poll(async () => {
          const popover = await explanation.boundingBox();
          const form = await controls.boundingBox();
          return popover && form ? popover.y - (form.y + form.height) : -1;
        })
        .toBeGreaterThanOrEqual(0);

      await page.screenshot({
        path: test.info().outputPath(`create-rule-${name}.png`),
      });
    });
  }
});
