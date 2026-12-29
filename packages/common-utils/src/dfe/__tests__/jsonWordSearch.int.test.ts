/**
 * A plain-word search over a native JSON column, against a real ClickHouse.
 *
 * Every row a term must return is listed, so a row it must not return fails too.
 */
import { createClient } from '@clickhouse/client';

import { ClickhouseClient } from '@/clickhouse/node';
import { getMetadata } from '@/core/metadata';
import {
  renderChartConfig,
  renderWhereExpressionStr,
} from '@/core/renderChartConfig';
import { dfeRenderForRule } from '@/dfe/jsonPath';
import { dfeParameterizedQueryToSql } from '@/dfe/parameterizedQuery';
import { DisplayType } from '@/types';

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
  { src: '198.51.100.105', port: 10 },
  { src: '198.51.100.10' },
  { src: '1198.51.100.10', vlan: 198 },
  { log: 'Denied TCP from outside' },
  { log: 'tcp reset, then denied' },
  { log: 'logon failed' },
  { log: 'logon as admin' },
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
  // The address inside a longer one, beside the word that is missing.
  ['198.51.100.10', [22]],
  ['-198.51.100.10', ALL.filter(id => id !== 22)],
  ['198.51.100.10 OR 10.0.0.15 OR u1', [1, 12, 22]],
  [
    'NOT (198.51.100.10 OR 10.0.0.15)',
    ALL.filter(id => ![12, 22].includes(id)),
  ],
  ['user AND u1 OR 198.51.100.10', [1, 22]],
  ['198.51.100.10 OR u1 AND nomatch', [22]],
  ['"/api/v1/" OR foo-bar', [4, 8]],
  ['198.51.100.10*', [21, 22]],
  ['denied tcp', [24, 25]],
  ['"denied tcp"', [24]],
  ['denied AND outside', [24]],
  ['denied -outside', [25]],
  ['logon failed OR denied', [24, 25, 26]],
  ['NOT (logon OR denied)', ALL.slice(0, 23)],
];

// A pasted indicator list, two addresses of which a row holds.
const pasted = (length: number) =>
  [
    '10.0.0.15',
    '10.0.0.150',
    ...Array.from(
      { length: length - 2 },
      (_, i) => `192.168.${100 + Math.floor(i / 250)}.${i % 250}`,
    ),
  ].join(' OR ');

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

  const render = (term: string) =>
    renderWhereExpressionStr({
      condition: term,
      language: 'lucene',
      metadata: getMetadata(client),
      from: { databaseName: 'default', tableName: TABLE },
      implicitColumnExpression: '_json',
      bodyExpression: '_json',
      connectionId: 'int-test',
    });

  const search = async (term: string) => {
    const where = await render(term);
    const result = await raw.query({
      query: `SELECT Id FROM default.${TABLE} WHERE ${where} ORDER BY Id`,
      format: 'JSONEachRow',
    });
    const rows = await result.json<{ Id: number }>();
    return rows.map(r => Number(r.Id));
  };

  it.each(CASES)('%s returns its rows and no other', async (term, expected) => {
    expect(await search(term)).toEqual(expected);
  });

  it('runs 1,000 pasted addresses in one search', async () => {
    expect(await search(pasted(1000))).toEqual([12, 13]);
  });

  it('runs a list too long for one regex', async () => {
    expect(await search(pasted(7000))).toEqual([12, 13]);
  });

  it("names the server's limit for a list it would not read", async () => {
    await expect(search(pasted(20_000))).rejects.toThrow(
      /ClickHouse reads 262,144 at most \(max_query_size\)/,
    );
  });

  it('counts the same rows in a dashboard tile', async () => {
    const chSql = await renderChartConfig(
      {
        displayType: DisplayType.Table,
        connection: 'int-test',
        from: { databaseName: 'default', tableName: TABLE },
        select: [
          {
            aggFn: 'count',
            valueExpression: '',
            aggCondition: '198.51.100.10 OR "foo-bar"',
            aggConditionLanguage: 'lucene',
            alias: 'hits',
          },
          { aggFn: 'count', valueExpression: '', alias: 'all' },
        ],
        where: '',
        whereLanguage: 'lucene',
        implicitColumnExpression: '_json',
        timestampValueExpression: '',
      },
      getMetadata(client),
      undefined,
    );
    const result = await raw.query({
      query: dfeParameterizedQueryToSql(chSql),
      format: 'JSONEachRow',
    });
    // A count comes back quoted or not by server setting.
    const [counts] = await result.json<Record<string, string | number>>();
    expect(Number(counts?.hits)).toBe(2);
    expect(Number(counts?.all)).toBe(ROWS.length);
  });

  it('runs two filters that each define the shared text', async () => {
    const first = await render('10.0.0.15 OR u1*');
    const second = await render('10.0.0.15 OR foo*');
    for (const filter of [first, second]) {
      expect(filter).toContain(' AS `dfe_text__json`)');
    }
    const result = await raw.query({
      query: `SELECT Id FROM default.${TABLE} WHERE ${first} AND ${second}`,
      format: 'JSONEachRow',
    });
    expect(await result.json()).toEqual([{ Id: 12 }]);
  });

  // The rawSql Create Rule sends to the engine, which the rule then runs.
  it.each([
    ...CASES,
    ['1,000 pasted addresses', [12, 13], pasted(1000)],
    ['a list too long for one regex', [12, 13], pasted(1001)],
  ] satisfies [string, number[], string?][])(
    '%s returns the same rows from a rule, with no alias',
    async (name, expected, where = name) => {
      const chSql = await renderChartConfig(
        {
          connection: 'int-test',
          from: { databaseName: 'default', tableName: TABLE },
          select: 'Id',
          where,
          whereLanguage: 'lucene',
          implicitColumnExpression: '_json',
          orderBy: 'Id',
          timestampValueExpression: '',
        },
        dfeRenderForRule(getMetadata(client)),
        undefined,
        // A rule has a larger limit than a dashboard tile.
        where.length,
      );
      const query = dfeParameterizedQueryToSql(chSql);
      expect(query).not.toContain('dfe_text_');
      const result = await raw.query({ query, format: 'JSONEachRow' });
      const rows = await result.json<{ Id: number }>();
      expect(rows.map(r => r.Id)).toEqual(expected);
    },
  );

  it('says a query past max_query_size is too long', async () => {
    await expect(
      client.query({
        query: `SELECT '${'x'.repeat(200)}'`,
        clickhouse_settings: { max_query_size: '100' },
      }),
    ).rejects.toThrow('too long for ClickHouse');
  });
});
