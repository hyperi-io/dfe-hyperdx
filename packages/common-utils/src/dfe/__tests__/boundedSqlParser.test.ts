import * as SQLParser from 'node-sql-parser';

import {
  chSqlToAliasMap,
  chSqlToSelectColumns,
  extractColumnReferencesFromKey,
} from '@/clickhouse';
import { ClickhouseClient } from '@/clickhouse/node';
import { getMetadata } from '@/core/metadata';
import {
  renderChartConfig,
  renderWhereExpressionStr,
  rewriteSqlFilterWithKvItems,
} from '@/core/renderChartConfig';
import {
  BoundedSqlParser,
  SqlReadLimitError,
  trimSqlEnd,
} from '@/dfe/boundedSqlParser';
import { isValidFilterCondition } from '@/filters';
import type { TextIndexInfoLookup } from '@/queryParser';
import type { BuilderChartConfigWithOptDateRange } from '@/types';

const list = (length: number, item: (i: number) => string, separator: string) =>
  Array.from({ length }, (_, i) => item(i)).join(separator);

const postgres = {
  database: 'Postgresql',
  parseOptions: { includeLocations: true },
};

describe('BoundedSqlParser', () => {
  const result = (parse: () => unknown) => {
    try {
      return parse();
    } catch (e) {
      return e;
    }
  };

  it.each([
    ['a filter', "SELECT * FROM `t` WHERE a = 1 AND b['k'] IN ('x', 'y')"],
    ['white space at both ends', '  SELECT a FROM t\n'],
    ['aliases', 'SELECT lower(a) AS x, count(*) AS n FROM t GROUP BY x'],
    ['a CTE', 'WITH c AS (SELECT a FROM t) SELECT a FROM c ORDER BY a DESC'],
    [
      '1,000 terms',
      `SELECT 1 FROM t WHERE ${list(1000, i => `c${i} = 'v${i}'`, ' OR ')}`,
    ],
    [
      '1,000 columns',
      `SELECT ${list(1000, i => `lower(c${i}) AS x${i}`, ', ')}`,
    ],
    ['SQL that is not valid', 'SELECT a FROM t WHERE a ='],
    ['no SQL', ''],
  ])('reads %s as the package does', (_, sql) => {
    const parser = new SQLParser.Parser();
    const bounded = new BoundedSqlParser();
    expect(result(() => bounded.astify(sql, postgres))).toEqual(
      result(() => parser.astify(sql, postgres)),
    );
    expect(result(() => bounded.columnList(sql))).toEqual(
      result(() => parser.columnList(sql)),
    );
  });

  it('stops at its limit', () => {
    const sql = 'SELECT a FROM t WHERE b = 1';
    expect(() => new BoundedSqlParser(100).astify(sql, postgres)).toThrow(
      SqlReadLimitError,
    );
  });

  it('holds every parse of one instance to one limit', () => {
    const parser = new BoundedSqlParser(5000);
    const sql = 'SELECT a FROM t WHERE b = 1';
    expect(() => parser.astify(sql, postgres)).not.toThrow();
    expect(() => {
      for (let i = 0; i < 50; i++) parser.astify(`${sql}${i}`, postgres);
    }).toThrow(SqlReadLimitError);
  });

  it('gives one text one answer, wherever the limit falls', () => {
    const parser = new BoundedSqlParser(5000);
    const [early, long, late] = [
      'SELECT a FROM t',
      `SELECT 1 FROM t WHERE ${list(1000, i => `c${i} = 1`, ' OR ')}`,
      'SELECT b FROM t',
    ];
    const read = (sql: string) => result(() => parser.astify(sql, postgres));
    const first = read(early);
    for (const sql of [long, late, long, late]) {
      expect(read(sql)).toBeInstanceOf(SqlReadLimitError);
    }
    expect(read(early)).toEqual(first);
  });

  it('gives each caller a tree of its own', () => {
    const parser = new BoundedSqlParser();
    const first = parser.astify('SELECT a FROM t', postgres);
    Object.assign(first, { type: 'changed' });
    expect(parser.astify('SELECT a FROM t', postgres)).toHaveProperty(
      'type',
      'select',
    );
  });
});

describe('trimSqlEnd', () => {
  it.each([
    ['a comment', "lower(a) = 'x' -- note", "lower(a) = 'x' "],
    ['a block comment', 'a = 1 /* note */ ', 'a = 1 '],
    ['a comment that starts with #', 'a = 1 # note', 'a = 1 '],
    ['a comment that starts with #!', 'a = 1 #! note', 'a = 1 '],
    ['no # in quotes', "a = '# b' OR `# c` = 1", "a = '# b' OR `# c` = 1"],
    ['a semicolon', 'a = 1 ;\n', 'a = 1 '],
    ['a semicolon and a comment', 'a = 1; -- b; c', 'a = 1'],
    ['no comment inside it', 'a /* b */ = 1', 'a /* b */ = 1'],
    ['no text in quotes', "a = '; -- it\\'s'", "a = '; -- it\\'s'"],
    ['no name with an escaped quote', '`a\\`--` = 1', '`a\\`--` = 1'],
    ['no name in quotes', '`a--` = "b;"', '`a--` = "b;"'],
    ['no minus', 'a - -1', 'a - -1'],
    ['no text in a heredoc', 'a = $$b -- c$$', 'a = $$b -- c$$'],
    ['no text in a named heredoc', 'a = $x$$$; --$x$', 'a = $x$$$; --$x$'],
    ['a comment after a name with $ in it', 'a$b$ = 1 -- c', 'a$b$ = 1 '],
  ])('drops %s', (_, sql, expected) => {
    expect(trimSqlEnd(sql)).toBe(expected);
  });
});

const CONDITION = "Attrs['k'] = 'v'";
const metadata = getMetadata(
  new ClickhouseClient({ host: 'http://localhost:8123' }),
);
jest.spyOn(metadata, 'getColumns').mockResolvedValue([]);
jest.spyOn(metadata, 'getColumn').mockResolvedValue(undefined);
jest.spyOn(metadata, 'getSetting').mockResolvedValue('0');
jest.spyOn(metadata, 'getSkipIndices').mockResolvedValue([]);
jest.spyOn(metadata, 'getServerVersion').mockResolvedValue([26, 8, 1, 1]);
jest.spyOn(metadata, 'isClickHouseCloud').mockResolvedValue(false);
jest
  .spyOn(metadata, 'getMaterializedColumnsLookupTable')
  .mockResolvedValue(new Map([["Attrs['k']", 'attr_k']]));

describe('a chart render', () => {
  it('holds all of its parses to one limit', async () => {
    const parse = jest.spyOn(BoundedSqlParser.prototype, 'parse');
    const config: BuilderChartConfigWithOptDateRange = {
      connection: 'c1',
      from: { databaseName: 'dfe', tableName: 'main' },
      timestampValueExpression: 'ts',
      where: CONDITION,
      whereLanguage: 'sql',
      having: 'x > 1',
      filters: [{ type: 'sql', condition: CONDITION }],
      select: [1, 2, 3].map(() => ({
        aggFn: 'max',
        valueExpression: 'a',
        aggCondition: CONDITION,
        aggConditionLanguage: 'sql',
      })),
    };
    await renderChartConfig(
      {
        ...config,
        with: [{ name: 'other', isSubquery: false, chartConfig: config }],
      },
      metadata,
      undefined,
    );
    // The condition, the having and three aggregates, in each of the two.
    expect(parse).toHaveBeenCalledTimes(10);
    const parsers = new Set(parse.mock.contexts).size;
    parse.mockRestore();
    expect(parsers).toBe(1);
  });
});

describe('SQL past the limit', () => {
  const past = () => new BoundedSqlParser(100);

  it('leaves a filter as written, on the map and not its column', async () => {
    const render = (sqlParser?: BoundedSqlParser, condition = CONDITION) =>
      renderWhereExpressionStr({
        condition,
        language: 'sql',
        metadata,
        from: { databaseName: 'dfe', tableName: 'main' },
        connectionId: 'c1',
        sqlParser,
      });
    expect(await render()).toBe("attr_k = 'v'");
    expect(await render(past())).toBe(CONDITION);
    expect(await render(past(), `${CONDITION} -- note`)).toBe(`${CONDITION} `);
  });

  it.each(['-- note', '# note', '/* note */', ';'])(
    'reads a filter that is only %s as no filter',
    async condition => {
      const { sql } = await renderChartConfig(
        {
          connection: 'c1',
          from: { databaseName: 'dfe', tableName: 'main' },
          timestampValueExpression: 'ts',
          select: 'a',
          where: condition,
          whereLanguage: 'sql',
          filters: [
            { type: 'sql', condition },
            { type: 'sql', condition: 'b = 1' },
          ],
        },
        metadata,
        undefined,
      );
      expect(sql).toMatch(/ WHERE \(+b = 1\)+\s*$/);
    },
  );

  it.each(['-- note', '# note', '/* note */', ';'])(
    'counts every row for a series whose condition is only %s',
    async condition => {
      const { sql } = await renderChartConfig(
        {
          connection: 'c1',
          from: { databaseName: 'dfe', tableName: 'main' },
          timestampValueExpression: 'ts',
          where: '',
          select: [condition, 'b = 1'].map(aggCondition => ({
            aggFn: 'count',
            valueExpression: '',
            aggCondition,
            aggConditionLanguage: 'sql',
          })),
        },
        metadata,
        undefined,
      );
      expect(sql).toMatch(/^SELECT count\(\),\s*countIf\(b = 1\)/);
      expect(sql).not.toContain('WHERE');
    },
  );

  it('groups by what it selects', async () => {
    const { sql } = await renderChartConfig(
      {
        connection: 'c1',
        from: { databaseName: 'dfe', tableName: 'main' },
        timestampValueExpression: 'ts',
        select: [{ aggFn: 'count', valueExpression: '', aggCondition: '' }],
        where: list(1000, i => `c${i} = 1`, ' OR '),
        whereLanguage: 'sql',
        groupBy: [{ valueExpression: "Attrs['k']" }],
        sqlParser: new BoundedSqlParser(20_000),
      },
      metadata,
      undefined,
    );
    expect(sql).toMatch(/^SELECT .*,attr_k FROM .* GROUP BY attr_k$/s);
  });

  it('leaves a filter as written, off the text index', () => {
    const lookup: TextIndexInfoLookup = new Map([
      [
        'Attrs',
        {
          kv: {
            useHasAny: true,
            indexName: 'items_idx',
            mapColumn: 'Attrs',
            columnName: 'items',
            separator: '=',
          },
        },
      ],
    ]);
    expect(rewriteSqlFilterWithKvItems(CONDITION, lookup)).toContain(
      'has(`items`',
    );
    expect(rewriteSqlFilterWithKvItems(CONDITION, lookup, past())).toBe(
      CONDITION,
    );
  });

  describe('in a parse of its own', () => {
    const stop = () => {
      throw new SqlReadLimitError();
    };
    const chSql = { sql: 'SELECT lower(a) AS x FROM t GROUP BY x', params: {} };
    let parse: jest.SpyInstance;
    beforeEach(() => {
      parse = jest.spyOn(BoundedSqlParser.prototype, 'parse');
      jest.spyOn(console, 'error').mockImplementation(() => {});
    });
    afterEach(() => jest.restoreAllMocks());

    it('still reads the aliases when only the filter is past it', () => {
      parse.mockImplementationOnce(stop);
      expect(chSqlToAliasMap(chSql)).toEqual({ x: 'lower(a)' });
      expect(parse).toHaveBeenCalledTimes(2);
    });

    it('gives no aliases and no columns when the select is past it', () => {
      parse.mockImplementation(stop);
      expect(chSqlToAliasMap(chSql)).toEqual({});
      expect(chSqlToSelectColumns(chSql)).toBeUndefined();
      expect(extractColumnReferencesFromKey('lower(a)')).toEqual([]);
    });

    it('does not call a filter invalid', () => {
      expect(isValidFilterCondition('a =', 'sql')).toBe(false);
      parse.mockImplementation(stop);
      expect(isValidFilterCondition('a = 1', 'sql')).toBe(true);
    });
  });

  it('reads the columns of a long key', () => {
    const key = list(1000, i => `lower(c${i})`, ', ');
    expect(extractColumnReferencesFromKey(key)).toHaveLength(1000);
  });
});
