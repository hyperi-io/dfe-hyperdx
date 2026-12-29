/**
 * Switching source never sends one source's default sort to the other's table,
 * and a sort chosen for the search outlives a reload.
 *
 * Each source here sorts by a column only its own table has, and every rows
 * query has to carry its own table's sort.
 */
import type { Page, Request } from '@playwright/test';

import { SearchPage } from '../page-objects/SearchPage';
import { expect, test } from '../utils/base-test';

const source = (
  id: string,
  name: string,
  tableName: string,
  sortColumn: string,
) => ({
  id,
  name,
  kind: 'log',
  connection: 'local',
  from: { databaseName: 'default', tableName },
  timestampValueExpression: 'Timestamp',
  defaultTableSelectExpression: 'Timestamp, ServiceName',
  implicitColumnExpression: 'ServiceName',
  orderByExpression: `${sortColumn} DESC`,
});

const CONNECTION = {
  id: 'local',
  name: 'local',
  host: `http://localhost:${process.env.HDX_E2E_CH_PORT || '20500'}`,
  username: 'default',
  password: '',
};

const LOGS = source('sw-logs', 'Sort Logs', 'e2e_otel_logs', 'SeverityNumber');
const SPANS = source('sw-spans', 'Sort Spans', 'e2e_otel_traces', 'SpanName');

// The sort of a results table's rows query, the one that pages by offset.
const ROWS_SORT = /ORDER BY ([\s\S]+?)\s+LIMIT \{\w+:Int32\} OFFSET/;

// A query sent late or in error has no event of its own to wait for, so the
// returned call waits for 2 s from its own start with no ClickHouse request or answer.
function watchQueries(page: Page) {
  let last = Date.now();
  const note = (request: Request) => {
    if (request.url().includes('query_id')) last = Date.now();
  };
  page.on('request', note);
  page.on('requestfinished', note);
  page.on('requestfailed', note);
  return () => {
    last = Date.now();
    return expect
      .poll(() => Date.now() - last, { timeout: 15_000 })
      .toBeGreaterThan(2_000);
  };
}

test.describe('Search: switching source', { tag: ['@search'] }, () => {
  test.skip(
    process.env.E2E_FULLSTACK === 'true',
    'needs local mode: full-stack reads sources from the API, not browser storage',
  );

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(
      ({ connections, sources }) => {
        sessionStorage.setItem('connections', connections);
        localStorage.setItem('hdx-local-source', sources);
      },
      {
        connections: JSON.stringify([CONNECTION]),
        sources: JSON.stringify([LOGS, SPANS]),
      },
    );
  });

  test('keeps a sort picked by hand across a reload', async ({ page }) => {
    let queries: string[] = [];
    page.on('request', request => {
      const sql = request.postData() ?? '';
      if (sql.includes('ORDER BY ')) queries.push(sql);
    });
    const sortedByHand = () =>
      queries.filter(sql => sql.includes('ORDER BY ServiceName ASC')).length;
    const queriesStopped = watchQueries(page);
    await page.goto(`/search?source=${SPANS.id}&orderBy=ServiceName+ASC`);
    await expect.poll(sortedByHand).toBeGreaterThan(0);

    // Cleared once the old document is gone, so what follows is the new one's.
    await page.reload({ waitUntil: 'commit' });
    queries = [];
    await expect.poll(sortedByHand).toBeGreaterThan(0);
    // The page can submit again 1 s after loading, which must keep the sort.
    await queriesStopped();

    expect(queries.filter(sql => sql.includes('ORDER BY SpanName'))).toEqual(
      [],
    );
  });

  test("sorts each table by its own source's default", async ({ page }) => {
    const sent = new Set<string>();
    page.on('request', request => {
      const sort = ROWS_SORT.exec(request.postData() ?? '')?.[1];
      if (!sort) return;
      // The table is a query parameter, so the SQL alone does not name it.
      const params = [...new URL(request.url()).searchParams.values()];
      const table = params.find(value => value.startsWith('e2e_otel_'));
      sent.add(`${table} ${sort}`);
    });
    const queriesStopped = watchQueries(page);
    const refused: string[] = [];
    page.on('response', response => {
      if (response.status() >= 400 && response.url().includes('query_id')) {
        refused.push(`${response.status()} ${response.url()}`);
      }
    });

    const searchPage = new SearchPage(page);
    // A fixed range, so a return to a source is answered from cache.
    const to = Date.now();
    await page.goto(
      `/search?source=${LOGS.id}&isLive=false&from=${to - 3_600_000}&to=${to}`,
    );
    await expect.poll(() => sent.size).toBeGreaterThan(0);

    // The page percent-encodes `orderBy` before the URL encodes it again.
    const inUrl = (name: string) => () =>
      decodeURIComponent(new URL(page.url()).searchParams.get(name) ?? '');
    for (const target of [SPANS, LOGS, SPANS]) {
      await searchPage.selectSource(target.name);
      await expect.poll(inUrl('source')).toBe(target.id);
      await expect.poll(inUrl('orderBy')).toBe(target.orderByExpression);
      await queriesStopped();
    }

    expect([...sent].sort()).toEqual([
      'e2e_otel_logs SeverityNumber DESC',
      'e2e_otel_traces SpanName DESC',
    ]);
    expect(refused).toEqual([]);
  });
});
