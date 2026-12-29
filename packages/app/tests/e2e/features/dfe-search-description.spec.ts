/**
 * The search box's long "Searching for" text is read by key and by scrollbar
 * without the panel closing under it.
 */
import { expect, test } from '../utils/base-test';

// Headless Chromium hides scrollbars, which leaves none to drag.
test.use({ launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] } });

const TERMS = Array.from({ length: 100 }, (_, i) => `term${i}`).join(' OR ');

test.describe('Search: a long query description', { tag: ['@search'] }, () => {
  test('scrolls by key and keeps the panel through a scrollbar drag', async ({
    page,
  }) => {
    await page.goto('/search?whereLanguage=lucene');
    await expect(page.getByTestId('source-selector')).not.toHaveValue('');
    const input = page.getByTestId('search-input');
    await input.fill(TERMS);

    const text = page.getByTestId('search-query-description');
    const scrolled = () => text.evaluate(el => el.scrollTop);
    await expect
      .poll(() => text.evaluate(el => el.scrollHeight - el.clientHeight))
      .toBeGreaterThan(0);

    await input.press('PageDown');
    await expect.poll(scrolled).toBeGreaterThan(0);
    await input.press('PageUp');
    await expect.poll(scrolled).toBe(0);

    const bar = await text.evaluate(el => {
      const box = el.getBoundingClientRect();
      const width = box.width - el.clientWidth;
      return { width, x: box.right - width / 2, y: box.top };
    });
    // Over 1 px, as clientWidth is rounded.
    expect(bar.width).toBeGreaterThan(1);
    // From the thumb, which starts below the top arrow.
    await page.mouse.move(bar.x, bar.y + bar.width + 5);
    await page.mouse.down();
    await page.mouse.move(bar.x, bar.y + bar.width + 45, { steps: 5 });
    await page.mouse.up();

    await expect.poll(scrolled).toBeGreaterThan(0);
    await expect(input).toBeFocused();
    await expect(text).toBeVisible();
  });
});
