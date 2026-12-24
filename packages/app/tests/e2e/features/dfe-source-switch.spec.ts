/**
 * Switching source never sends one source's default sort to the other's table,
 * and a sort chosen for the search outlives a reload.
 *
 * Each source here sorts by a column only its own table has, so a crossed query
 * is one ClickHouse refuses as an unknown identifier.
 */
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

test.describe('Search: switching source', { tag: ['@search'] }, () => {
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
    const queries: string[] = [];
    page.on('request', request => {
      const sql = request.postData() ?? '';
      if (sql.includes('ORDER BY ServiceName ASC')) queries.push(sql);
    });
    await page.goto(`/search?source=${SPANS.id}&orderBy=ServiceName+ASC`);
    await expect.poll(() => queries.length).toBeGreaterThan(0);

    const before = queries.length;
    await page.reload();
    await expect.poll(() => queries.length).toBeGreaterThan(before);
  });

  test("sorts each table by its own source's default", async ({ page }) => {
    const queries: string[] = [];
    page.on('request', request => {
      const sql = `${request.url()} ${request.postData() ?? ''}`;
      if (sql.includes('ORDER')) queries.push(sql);
    });
    const refused: string[] = [];
    page.on('response', response => {
      if (response.status() >= 400 && response.url().includes('query_id')) {
        refused.push(`${response.status()} ${response.url()}`);
      }
    });

    const searchPage = new SearchPage(page);
    await page.goto(`/search?source=${LOGS.id}`);
    await expect.poll(() => queries.length).toBeGreaterThan(0);

    for (const target of [SPANS, LOGS, SPANS]) {
      const before = queries.length;
      await searchPage.selectSource(target.name);
      await expect.poll(() => queries.length).toBeGreaterThan(before);
      await page.waitForLoadState('networkidle');
    }

    expect(refused).toEqual([]);
  });
});
