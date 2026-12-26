import { ClickhouseClient } from '@/clickhouse/node';
import { getMetadata } from '@/core/metadata';
import {
  type ChartConfigWithOptDateRangeEx,
  renderChartConfig,
} from '@/core/renderChartConfig';
import { BoundedSqlParser } from '@/dfe/boundedSqlParser';
import { SearchQueryBuilder } from '@/queryParser';
import {
  type BuilderChartConfigWithOptDateRange,
  MetricsDataType,
} from '@/types';

const metadata = getMetadata(
  new ClickhouseClient({ host: 'http://localhost:8123' }),
);
jest.spyOn(metadata, 'getColumns').mockResolvedValue([]);
jest.spyOn(metadata, 'getColumn').mockResolvedValue(undefined);
const getSetting = jest.spyOn(metadata, 'getSetting').mockResolvedValue('0');
jest.spyOn(metadata, 'getSkipIndices').mockResolvedValue([]);
jest.spyOn(metadata, 'getServerVersion').mockResolvedValue([26, 8, 1, 1]);
jest.spyOn(metadata, 'isClickHouseCloud').mockResolvedValue(false);
jest
  .spyOn(metadata, 'getMaterializedColumnsLookupTable')
  .mockResolvedValue(new Map());

type Config = BuilderChartConfigWithOptDateRange;

const base: Config = {
  connection: 'c1',
  from: { databaseName: 'dfe', tableName: 'main' },
  timestampValueExpression: 'ts',
  implicitColumnExpression: 'Body',
  where: '',
  whereLanguage: 'lucene',
  select: 'a',
};
const rawSql: ChartConfigWithOptDateRangeEx = {
  configType: 'sql',
  connection: 'c1',
  source: 's1',
  from: base.from,
  implicitColumnExpression: 'Body',
  sqlTemplate: 'SELECT 1 WHERE $__filters',
  filters: [{ type: 'lucene', condition: 'error' }],
};
const max = (column: string, search: string, extra = {}) => ({
  aggFn: 'max' as const,
  valueExpression: column,
  aggCondition: search,
  aggConditionLanguage: 'lucene' as const,
  ...extra,
});
const metric = (metricType: MetricsDataType) =>
  max('Value', '', { metricType, metricName: 'm' });
const metricTables = {
  gauge: 'gauges',
  sum: 'sums',
  histogram: 'histograms',
  summary: 'summaries',
  'exponential histogram': 'exponentials',
};

describe('the searches of one render', () => {
  let build: jest.SpyInstance;
  beforeEach(() => {
    build = jest.spyOn(SearchQueryBuilder.prototype, 'build');
  });
  afterEach(() => build.mockRestore());

  const render = async (config: Partial<Config>) =>
    (await renderChartConfig({ ...base, ...config }, metadata, undefined)).sql;

  it.each<[string, number, Partial<Config>]>([
    [
      'the series, the search and a filter share one',
      1,
      {
        where: 'error',
        filters: [{ type: 'lucene', condition: 'error' }],
        select: ['a', 'b', 'c'].map(column => max(column, 'error')),
      },
    ],
    [
      'each series has its own',
      3,
      { select: ['a', 'b', 'c'].map(column => max(column, column)) },
    ],
    [
      'the metrics are in one table',
      1,
      {
        where: 'error',
        metricTables,
        select: [metric(MetricsDataType.Gauge), metric(MetricsDataType.Gauge)],
      },
    ],
    [
      'the metrics are in two tables',
      2,
      {
        where: 'error',
        metricTables,
        select: [
          metric(MetricsDataType.Gauge),
          metric(MetricsDataType.Sum),
          metric(MetricsDataType.Gauge),
        ],
      },
    ],
  ])('are read once each where %s', async (_, times, config) => {
    await render(config);
    expect(build).toHaveBeenCalledTimes(times);
  });

  it('are read again in the next render', async () => {
    const config = { where: 'error' };
    expect(await render(config)).toBe(await render(config));
    expect(build).toHaveBeenCalledTimes(2);
  });

  it.each<[string, Partial<Config>]>([
    ['a chart', {}],
    [
      'a chart with a series limit',
      {
        groupBy: 'a',
        seriesLimit: 5,
        granularity: '1 hour',
        dateRange: [new Date(0), new Date(1)],
      },
    ],
  ])('may write as much as the server reads in %s', async (_, config) => {
    const chart = (series: number) =>
      render({
        ...config,
        implicitColumnExpression: 'c'.repeat(1000),
        select: Array.from({ length: series }, (_, i) =>
          max(`c${i}`, i === 0 ? '' : Array(70).fill('error').join(' ')),
        ),
      });
    const chars = (await chart(5)).length;
    expect(chars).toBeGreaterThan(256 * 1024);

    getSetting.mockResolvedValue(`${chars}`);
    await expect(chart(5)).resolves.toHaveLength(chars);
    await expect(chart(6)).rejects.toThrow('This search is too long');

    getSetting.mockResolvedValue('0');
    await expect(chart(5)).resolves.toHaveLength(chars);
    await expect(chart(30)).rejects.toThrow(
      /^This search is too long.* and this console writes 1,048,576 at most\./,
    );
  });

  it.each([
    ['SELECT 1', 0],
    ['SELECT 1 WHERE $__filters', 1],
  ])(
    'are read for a raw SQL chart that writes them: %s',
    async (sql, times) => {
      await renderChartConfig(
        { ...rawSql, sqlTemplate: sql },
        metadata,
        undefined,
      );
      expect(build).toHaveBeenCalledTimes(times);
    },
  );
});

describe('charts rendered together', () => {
  it('take turns, so a small one is done before a large one', async () => {
    const chart = (name: string, series: number) =>
      renderChartConfig(
        {
          ...base,
          select: Array.from({ length: series }, (_, i) =>
            max(`c${i}`, `${name}${i}`),
          ),
        },
        metadata,
        undefined,
      );
    const build = jest.spyOn(SearchQueryBuilder.prototype, 'build');
    const large = chart('large', 20);
    await chart('small', 2);
    const before = build.mock.calls.length;
    await large;
    const all = build.mock.calls.length;
    build.mockRestore();
    expect(all).toBe(22);
    expect(before).toBeLessThan(8);
  });

  it.each<[string, ChartConfigWithOptDateRangeEx, () => jest.SpyInstance]>([
    [
      'search',
      { ...base, where: 'error' },
      () => jest.spyOn(SearchQueryBuilder.prototype, 'build'),
    ],
    [
      'filter of a raw SQL chart',
      rawSql,
      () => jest.spyOn(SearchQueryBuilder.prototype, 'build'),
    ],
    [
      'aggregate',
      { ...base, select: [max('a', '')] },
      () => jest.spyOn(BoundedSqlParser.prototype, 'parse'),
    ],
  ])('give other work a turn before each %s', async (_, config, spy) => {
    const work = spy();
    let next: NodeJS.Immediate;
    const other = jest.fn(() => {
      next = setImmediate(other);
    });
    other();
    const charts = [1, 2, 3].map(() =>
      renderChartConfig(config, metadata, undefined),
    );
    await Promise.all(charts).finally(() => clearImmediate(next));

    const turnsBefore = work.mock.invocationCallOrder.map(
      call => other.mock.invocationCallOrder.filter(o => o < call).length,
    );
    work.mockRestore();
    expect(turnsBefore).toHaveLength(3);
    // The first call to `other` is before any chart.
    expect(new Set([1, ...turnsBefore]).size).toBe(4);
  });
});
