/**
 * Opening a row on the Detections source, whose match column reads two native
 * JSON paths. The row query is rebuilt from the column aliases, so every path
 * has to be restored or ClickHouse rejects the query.
 */
import {
  DFE_DETECTION_HOST,
  DFE_DETECTION_RULE,
  DFE_DETECTION_SOURCE_NAME,
} from '../dfe-json-seed';
import { SearchPage } from '../page-objects/SearchPage';
import { expect, test } from '../utils/base-test';

const QUERY_TIMEOUT = 20_000;

test.describe(
  'Search: detection rows',
  { tag: ['@search', '@full-stack'] },
  () => {
    test('opens a row whose column reads two JSON paths', async ({ page }) => {
      const searchPage = new SearchPage(page);
      await searchPage.goto();
      await searchPage.timePicker.selectRelativeTime('Last 1 hour');
      await searchPage.selectSource(DFE_DETECTION_SOURCE_NAME);
      const row = searchPage.table
        .getRows()
        .filter({ hasText: 'capped: 100 of 5000 kept' });
      await expect(row).toBeVisible({ timeout: QUERY_TIMEOUT });

      await searchPage.table.clickRowContaining('capped: 100 of 5000 kept');

      const panel = searchPage.sidePanel;
      const error = panel.container.getByText('Error loading row data');
      await expect(panel.tabs.or(error).first()).toBeVisible({
        timeout: QUERY_TIMEOUT,
      });
      await expect(error).toHaveCount(0);
      await expect(panel.container).toContainText(DFE_DETECTION_RULE);
      await expect(panel.container).toContainText('5000');
    });

    test('shows a record that arrived late, with its host', async ({
      page,
    }) => {
      const searchPage = new SearchPage(page);
      await searchPage.goto();
      await searchPage.timePicker.selectRelativeTime('Last 1 hour');
      await searchPage.selectSource(DFE_DETECTION_SOURCE_NAME);
      await expect(
        searchPage.table.getRows().filter({ hasText: DFE_DETECTION_HOST }),
      ).toBeVisible({ timeout: QUERY_TIMEOUT });
    });
  },
);
