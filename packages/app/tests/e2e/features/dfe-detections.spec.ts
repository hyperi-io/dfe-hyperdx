/**
 * Opening a row on the Detections source, whose match column reads two native
 * JSON paths. The row query is rebuilt from the column aliases, so every path
 * has to be restored or ClickHouse rejects the query.
 */
import type { Page } from '@playwright/test';

import {
  DFE_DETECTION_HOST,
  DFE_DETECTION_RANGE,
  DFE_DETECTION_RULE,
  DFE_DETECTION_SOURCE_NAME,
} from '../dfe-json-seed';
import { SearchPage } from '../page-objects/SearchPage';
import { expect, test } from '../utils/base-test';

const QUERY_TIMEOUT = 20_000;

async function openDetections(page: Page) {
  const { from, to } = DFE_DETECTION_RANGE;
  await page.goto(`/search?from=${from}&to=${to}&isLive=false`);
  // The page picks its default source on arrival, which would undo ours.
  await expect(page).toHaveURL(/[?&]source=/);
  const searchPage = new SearchPage(page);
  await searchPage.selectSource(DFE_DETECTION_SOURCE_NAME);
  return searchPage;
}

test.describe(
  'Search: detection rows',
  { tag: ['@search', '@full-stack'] },
  () => {
    test.skip(
      process.env.HDX_E2E_DFE_SEEDED !== 'true',
      'needs full-stack mode and playwright.dfe.config.ts, which seeds the DFE sources',
    );

    test('opens a row whose column reads two JSON paths', async ({ page }) => {
      const searchPage = await openDetections(page);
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
      const searchPage = await openDetections(page);
      await expect(
        searchPage.table.getRows().filter({ hasText: DFE_DETECTION_HOST }),
      ).toBeVisible({ timeout: QUERY_TIMEOUT });
    });
  },
);
