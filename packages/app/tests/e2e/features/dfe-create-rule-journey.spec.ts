/**
 * A pasted indicator list of 1,000 addresses is searched and saved as a rule.
 *
 * The search and the SQL export are the real ones. The session's role and the
 * engine's two rule routes are stubbed, because no engine runs beside the stack.
 */
import { DFE_JSON_SOURCE_NAME } from '../dfe-json-seed';
import { SearchPage } from '../page-objects/SearchPage';
import { expect, test } from '../utils/base-test';

const CLICKHOUSE = `http://localhost:${process.env.HDX_E2E_CH_PORT || '20500'}`;

// ClickHouse's default `max_query_size`, which is also the engine's cap on the
// SQL a rule is made from.
const MAX_QUERY_SIZE = 256 * 1024;

// Two addresses the seed holds, among 998 it does not.
const HELD = ['10.1.0.45', '10.1.0.47'];
const PASTED = [
  ...HELD,
  ...Array.from(
    { length: 998 },
    (_, i) => `192.168.${100 + Math.floor(i / 250)}.${i % 250}`,
  ),
].join(' OR ');

test.describe(
  'Search: a rule from a pasted address list',
  { tag: ['@search', '@full-stack'] },
  () => {
    test.skip(
      process.env.HDX_E2E_DFE_SEEDED !== 'true',
      'needs full-stack mode and playwright.dfe.config.ts, which seeds the DFE sources',
    );

    test('saves 1,000 addresses as a rule', async ({ page, request }) => {
      // The waits below add up to more than the default test timeout.
      test.slow();
      let ruleSql = '';
      await page.route('**/dfe/session', route =>
        route.fulfill({ json: { role: 'admin', readOnly: false } }),
      );
      await page.route('**/dfe/validate-rule', route =>
        route.fulfill({ json: { warnings: [] } }),
      );
      await page.route('**/dfe/create-rule', route => {
        ruleSql = route.request().postDataJSON().rawSql;
        return route.fulfill({ status: 201, json: { id: 'e2e-rule' } });
      });

      const searchPage = new SearchPage(page);
      await searchPage.goto();
      await searchPage.timePicker.selectRelativeTime('Last 1 hour');
      await searchPage.selectSource(DFE_JSON_SOURCE_NAME);
      // Not performSearch, whose 5 s wait for rows is shorter than this search.
      await page.getByTestId('search-input').fill(PASTED);
      await page.keyboard.press('Escape');
      await searchPage.submitButton.click();
      await expect(searchPage.table.getRows()).toHaveCount(HELD.length, {
        timeout: 60_000,
      });

      const button = page.getByTestId('create-rule-from-search-button');
      await expect(button).toBeEnabled({ timeout: 30_000 });
      const popup = page.waitForEvent('popup');
      await button.click();
      // The new window starts blank, so its address is waited for.
      await (await popup).waitForURL(/\/rules\/e2e-rule/);

      expect(ruleSql.length).toBeLessThan(MAX_QUERY_SIZE);
      // The list is one regex in a SQL literal, so a dot has two backslashes.
      expect(ruleSql).toContain(String.raw`192\\.168\\.103\\.247`);

      // The rule's SELECT runs as the engine would be handed it.
      const answer = await request.post(
        `${CLICKHOUSE}/?user=default&default_format=JSON`,
        { data: ruleSql },
      );
      expect(answer.ok()).toBe(true);
      const { data } = await answer.json();
      expect(data).toHaveLength(HELD.length);
    });
  },
);
