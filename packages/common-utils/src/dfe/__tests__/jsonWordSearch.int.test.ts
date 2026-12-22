/**
 * A plain-word search over a native JSON column, against a real ClickHouse.
 *
 * Every row a term must return is listed, so a row it must not return fails too.
 */
import { createClient } from '@clickhouse/client';

import { ClickhouseClient } from '@/clickhouse/node';
import { getMetadata } from '@/core/metadata';
import { renderWhereExpressionStr } from '@/core/renderChartConfig';

const TABLE = 'dfe_json_word_search_int_test';

const ROWS: Record<string, unknown>[] = [
  { user: 'u1' },
  { user: 'u10' },
  { user: 'xu1y' },
  { app: 'foo-bar' },
  { app: 'bar foo' },
  { app: 'foo_bar' },
  { host: 'web01.corp.example' },
  { url: '/api/v1/users' },
  { url: 'api v1' },
  { path: 'C:\\temp\\new' },
  { msg: 'said "stop" loudly' },
  { src: '10.0.0.15' },
  { src: '10.0.0.150' },
  { to: 'kim.lee@example.com' },
  { to: 'lee.kim@example.com' },
  { name: 'Zo\u00eb M\u00fcller' },
  { name: 'ERROR Timeout' },
  { msg: 'first line\nsecond\ttabbed' },
  { note: 'nsecond' },
  { name: 'm\u00fcller' },
];
const ALL = ROWS.map((_, i) => i + 1);

const CASES: [string, number[]][] = [
  ['u1', [1]],
  ['"u1"', [1]],
  ['-u1', ALL.slice(1)],
  ['u1*', [1, 2]],
  ['*u1', [1]],
  ['-u1*', ALL.slice(2)],
  ['*u1*', [1, 2, 3]],
  ['foo-bar', [4]],
  ['foo_bar', [6]],
  ['web01.corp.example', [7]],
  ['/api/v1', [8]],
  ['"C:\\\\temp"', [10]],
  ['"temp\\\\new"', [10]],
  ['"said \\"stop\\""', [11]],
  ['10.0.0.15', [12]],
  ['kim.lee@example.com', [14]],
  ['zo\u00eb', [16]],
  ['M\u00fcller', [16, 20]],
  // A non-ASCII letter is part of its word, so this one starts no word.
  ['ller*', []],
  ['timeout', [17]],
  ['second', [18]],
  ['tabbed', [18]],
  // toString() writes the keys too, so a key name matches every row holding it.
  ['user', [1, 2, 3]],
  ['nomatch', []],
];

describe('plain-word search on a JSON column', () => {
  const url = process.env.CLICKHOUSE_HOST || 'http://localhost:8123';
  const username = process.env.CLICKHOUSE_USER || 'default';
  const password = process.env.CLICKHOUSE_PASSWORD || '';
  const client = new ClickhouseClient({ host: url, username, password });
  const raw = createClient({ url, username, password });

  beforeAll(async () => {
    await raw.command({
      query: `CREATE OR REPLACE TABLE default.${TABLE} (Id UInt32, _json JSON)
        ENGINE = MergeTree ORDER BY Id`,
    });
    await raw.insert({
      table: `default.${TABLE}`,
      values: ROWS.map((row, i) => ({ Id: i + 1, _json: row })),
      format: 'JSONEachRow',
    });
  });

  afterAll(async () => {
    await raw.command({ query: `DROP TABLE IF EXISTS default.${TABLE}` });
    await raw.close();
    await client.close();
  });

  it.each(CASES)('%s returns its rows and no other', async (term, expected) => {
    const where = await renderWhereExpressionStr({
      condition: term,
      language: 'lucene',
      metadata: getMetadata(client),
      from: { databaseName: 'default', tableName: TABLE },
      implicitColumnExpression: '_json',
      bodyExpression: '_json',
      connectionId: 'int-test',
    });
    const result = await raw.query({
      query: `SELECT Id FROM default.${TABLE} WHERE ${where} ORDER BY Id`,
      format: 'JSONEachRow',
    });
    const rows = await result.json<{ Id: number }>();
    expect(rows.map(r => Number(r.Id))).toEqual(expected);
  });
});
