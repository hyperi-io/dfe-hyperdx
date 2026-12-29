import lucene from '@hyperdx/lucene';

import type { ColumnMeta } from '@/clickhouse';
import { ClickhouseClient } from '@/clickhouse/node';
import { getMetadata } from '@/core/metadata';
import { renderWhereExpressionStr } from '@/core/renderChartConfig';
import { dfeParseLucene } from '@/dfe/longSearch';
import { substituteVariables } from '@/variables';

const address = (i: number) => `10.${i >> 16}.${(i >> 8) & 255}.${i & 255}`;
const list = (
  length: number,
  value: (i: number) => string = address,
  separator = ' OR ',
) => Array.from({ length }, (_, i) => value(i)).join(separator);

/**
 * What a serializer reads from a tree, in the order it reads it, and where each
 * value starts. A loop, so a deep tree can be compared too.
 */
function written(tree: unknown): string[] {
  const out: string[] = [];
  const waiting: unknown[] = [tree];
  while (waiting.length > 0) {
    const node = waiting.pop();
    if (typeof node === 'string') out.push(node);
    if (typeof node !== 'object' || node === null) continue;
    if (!('left' in node)) {
      out.push(
        JSON.stringify(node, (k, v) =>
          /ocation/.test(k) ? v?.start.offset : v,
        ),
      );
      continue;
    }
    const { left, operator, right, parenthesized, field, start } =
      node as Record<string, unknown>;
    // Popped last to first.
    if (parenthesized) waiting.push(')');
    waiting.push(right, operator, left);
    if (start) waiting.push(start);
    if (parenthesized) waiting.push(`${field ?? ''}(`);
  }
  return out;
}

describe('dfeParseLucene reads a long search as the parser would', () => {
  const N = 1_500;
  it.each([
    ['addresses', list(N)],
    ['quoted values that hold OR', list(N, i => `"a OR b ${i}"`)],
    ['quoted values that hold a quote', list(N, i => `"say \\"hi\\" ${i}"`)],
    ['quoted values that hold a bracket', list(N, i => `"f(${i} OR"`)],
    ['escaped brackets', list(N, i => `a\\(${i}\\)`)],
    ['||', list(N, address, ' || ')],
    ['one value a line', list(N, address, ' OR\n')],
    ['a field on each value', list(N, i => `src.ip:"${address(i)}"`)],
    ['values that start with an operator', list(N, i => `ORD-${i}`)],
    ['OR NOT', list(N, address, ' OR NOT ')],
    ['AND', list(N, address, ' AND ')],
    ['no operator', list(N, address, ' ')],
    ['NOT first', `NOT ${list(N)}`],
    ['AND before the list', `user:bob AND ${list(N)}`],
    ['AND after the list', `${list(N)} AND user:bob`],
    ['a group', `user:bob AND (${list(N)})`],
    ['a group in a group', `a AND (b OR (${list(N)}) OR c) d`],
    ['a field on a group', `src.ip:(${list(N)}) OR user:bob`],
    ['a negated field on a group', `-src.ip:(${list(N)}) AND user:bob`],
    ['two groups', `(${list(N)}) AND NOT (${list(N, i => `u${i}`)})`],
    ['short groups', list(N, i => `(a${i} AND b${i})`)],
    ['OR in a longer word', list(500, i => `xOR ORx${i} OR" b"`)],
    ['OR beside a bracket or a quote', list(500, i => `(a${i})OR "b"OR c`)],
    ['long groups 8 deep', `${'(a OR '.repeat(8)}${list(N)}${')'.repeat(8)}`],
    ['no-break spaces', list(N, address, '\u00a0OR\u00a0')],
    ['OR as the value of a field', list(700, i => `f: OR x${i}`)],
    ['a group named like a placeholder', `(HDX_GROUP_0) AND (${list(N)})`],
    ['a long run of spaces', `${list(N)}${' '.repeat(5_000)}OR b`],
  ])('%s', (_name, search) => {
    const words = (tree: unknown) =>
      written(tree).map(word => (word === '||' ? 'OR' : word));
    expect(words(dfeParseLucene(search))).toEqual(words(lucene.parse(search)));
  });

  it.each([
    ['a list', list(20_000)],
    ['a group', `user:bob AND (${list(20_000)})`],
    ['a field on a group', `src.ip:(${list(20_000)})`],
    ['a list of groups', list(20_000, i => `(a${i} AND b${i})`)],
  ])('%s of 20,000', (_name, search) => {
    expect(written(dfeParseLucene(search)).join(' ')).toContain(
      search.includes('AND b') ? 'b19999' : address(19_999),
    );
  });

  it('says so when a list with no OR is too long', () => {
    expect(() => dfeParseLucene(list(20_000, address, ' '))).toThrow(
      'This search has too many values to read. Put OR between the values',
    );
  });

  describe('with a variable', () => {
    const substitute = (search: string) =>
      substituteVariables(`ServiceName:"$service" AND (${search})`, {
        variables: [
          { name: 'service', values: ['api', 'web x'], expression: '' },
        ],
        inputLanguage: 'lucene',
      });

    it('writes the variable out beside 12,000 values', () => {
      expect(substitute(list(12_000))).toBe(
        `(ServiceName:"api" OR ServiceName:"web x") AND (${list(12_000)})`,
      );
    });

    it('says so when the list is too long', () => {
      expect(() => substitute(list(20_000, address, ' '))).toThrow(
        'This search has too many values to read.',
      );
    });
  });

  it("keeps the parser's own error", () => {
    expect(() => dfeParseLucene(`${list(1_500)} OR "open`)).toThrow(
      expect.objectContaining({ name: 'SyntaxError' }),
    );
  });
});

describe('a malformed search', () => {
  const message = (parse: (search: string) => unknown, search: string) => {
    try {
      parse(search);
      return 'no error';
    } catch (error) {
      return String(error);
    }
  };

  it.each([
    ['an open group', 'a AND (b OR c'],
    ['a stray bracket', 'a) AND b'],
    ['an empty group', '(a OR (b AND ()))'],
    ['an open quote', '(a OR (b AND "c))'],
    ['a field with no value', 'f:(a OR (b AND g:))'],
    ['an open range', '(a OR [1 TO )'],
    ['a boost with no number', 'NOT (a OR (b^))'],
    ['a mistake before a group', '(a OR ^ (b OR c'],
    ['a mistake after a group', '(a OR (b)) ^'],
    ['two mistakes', '(a OR b:c:d (^)'],
    ['a backslash at the end', '(a OR b\\'],
  ])("gets the parser's message for %s", (_name, search) => {
    const expected = message(lucene.parse, search);
    expect(expected).toMatch(/^SyntaxError: /);
    expect(message(dfeParseLucene, search)).toBe(expected);
  });

  it('stops the parser at its limit, and says where it got to', () => {
    const parse = jest.spyOn(lucene, 'parse').mockImplementation(text => {
      for (let i = 0; i < 1_000_000; i++) text.charAt(i % 7);
      return {} as lucene.AST;
    });
    const got = message(dfeParseLucene, 'user:bob AND host:a');
    parse.mockRestore();
    expect(got).toBe('Error: This search is not valid near "user:bo".');
  });

  it('has each of its groups read alone', () => {
    const parse = jest.spyOn(lucene, 'parse');
    message(dfeParseLucene, 'a OR (b OR (c OR (d OR (e ^) f) g) h) i');
    const read = parse.mock.calls.map(([text]) => text.replace(/\(x\)/g, 'x'));
    parse.mockRestore();
    expect(read.filter(text => /\(.*\(/.test(text))).toEqual([]);
    expect(read.length).toBeLessThan(10);
  });

  it.each([
    ['a group', 0, new RangeError('stack')],
    ['the text round a group', 1, new RangeError('stack')],
    [
      'a group, in Firefox',
      0,
      Object.assign(new Error('stack'), { name: 'InternalError' }),
    ],
  ])('keeps the first error in %s', (_name, readsBefore, error) => {
    const real = lucene.parse;
    let reads = 0;
    const parse = jest.spyOn(lucene, 'parse').mockImplementation(text => {
      if (reads++ === readsBefore) throw error;
      return real(text);
    });
    const got = message(dfeParseLucene, 'a OR (b OR c)');
    parse.mockRestore();
    expect(got).toContain('too many values to read');
  });
});

describe('a long search in a chart', () => {
  const metadata = getMetadata(
    new ClickhouseClient({ host: 'http://localhost:8123' }),
  );
  const columns = [
    ['_json', 'JSON'],
    ['body', 'String'],
  ].map(([name, type]): ColumnMeta => ({
    name,
    type,
    codec_expression: '',
    comment: '',
    default_expression: '',
    default_type: '',
    ttl_expression: '',
  }));
  jest
    .spyOn(metadata, 'getColumn')
    .mockImplementation(async ({ column }) =>
      columns.find(c => c.name === column),
    );
  jest.spyOn(metadata, 'getColumns').mockResolvedValue(columns);
  jest
    .spyOn(metadata, 'getMaterializedColumnsLookupTable')
    .mockResolvedValue(new Map());
  jest.spyOn(metadata, 'getSkipIndices').mockResolvedValue([]);
  jest.spyOn(metadata, 'getServerVersion').mockResolvedValue([26, 8, 66, 20]);
  jest.spyOn(metadata, 'isClickHouseCloud').mockResolvedValue(false);

  const render = (
    condition: string,
    {
      column = '_json',
      maxQuerySize = '262144',
    }: { column?: string; maxQuerySize?: string | null } = {},
  ) => {
    jest
      .spyOn(metadata, 'getSetting')
      .mockImplementation(async ({ settingName }) =>
        settingName === 'max_query_size' ? (maxQuerySize ?? undefined) : '0',
      );
    return renderWhereExpressionStr({
      condition,
      language: 'lucene',
      metadata,
      from: { databaseName: 'dfe', tableName: 'main' },
      implicitColumnExpression: column,
      connectionId: 'c1',
    });
  };
  const calls = (sql: string) => sql.split('match(').length - 1;

  it('folds 7,000 values into 7 patterns', async () => {
    const sql = await render(list(7_000));
    expect(calls(sql)).toBe(7);
    expect(sql.length).toBeLessThan(262_144);
  });

  it.each([
    ['20,000 values on a JSON column', list(20_000), '_json'],
    ['7,000 values on a String column', list(7_000), 'body'],
  ])('names the limit for %s', async (_name, search, column) => {
    await expect(render(search, { column })).rejects.toThrow(
      /^This search is too long\. It makes a query of [\d,]+ characters and ClickHouse reads 262,144 at most \(max_query_size\)/,
    );
  });

  it.each([
    ['raised', '1000000'],
    ['unreadable', null],
  ])('sends 20,000 values when the limit is %s', async (_name, size) => {
    const sql = await render(list(20_000), { maxQuerySize: size });
    expect(calls(sql)).toBe(20);
  });
});
