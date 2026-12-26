import { ClickhouseClient } from '@/clickhouse/node';
import { getMetadata } from '@/core/metadata';
import { renderChartConfig } from '@/core/renderChartConfig';
import {
  type BuilderChartConfigWithOptDateRange,
  MetricsDataType,
} from '@/types';

const metadata = getMetadata(
  new ClickhouseClient({ host: 'http://localhost:8123' }),
);
jest.spyOn(metadata, 'getColumns').mockResolvedValue([]);
jest.spyOn(metadata, 'getColumn').mockResolvedValue(undefined);
const getSetting = jest.spyOn(metadata, 'getSetting');
jest.spyOn(metadata, 'getSkipIndices').mockResolvedValue([]);
jest.spyOn(metadata, 'getServerVersion').mockResolvedValue([26, 8, 1, 1]);
jest.spyOn(metadata, 'isClickHouseCloud').mockResolvedValue(false);
jest
  .spyOn(metadata, 'getMaterializedColumnsLookupTable')
  .mockResolvedValue(new Map());

type Config = BuilderChartConfigWithOptDateRange;

const DEFAULT = 256 * 1024;
const search = 'error '.repeat(70).trim();
const series = (...searches: string[]) =>
  searches.map((aggCondition, i) => ({
    aggFn: 'max' as const,
    valueExpression: `c${i}`,
    aggCondition,
    aggConditionLanguage: 'lucene' as const,
  }));
const events: Config = {
  connection: 'c1',
  from: { databaseName: 'dfe', tableName: 'main' },
  timestampValueExpression: 'ts',
  // Makes 70 words about 73,000 characters of SQL.
  implicitColumnExpression: 'c'.repeat(1000),
  where: '',
  whereLanguage: 'lucene',
  select: series(search, ''),
};
const metrics: Config = {
  ...events,
  metricTables: {
    gauge: 'gauges',
    sum: 'sums',
    histogram: 'histograms',
    summary: 'summaries',
    'exponential histogram': 'exponentials',
  },
  select: series('', '').map(item => ({
    ...item,
    metricType: MetricsDataType.Gauge,
    metricName: 'm',
  })),
};
const render = async (config: Config) =>
  (await renderChartConfig(config, metadata, undefined)).sql;
const copies = (count: number, expression: string) =>
  Array.from({ length: count }, () => ({ expression }));
const sumOf = (count: number) => Array(count).fill('A').join(' + ');

describe('the formulas of a chart', () => {
  beforeEach(() => getSetting.mockResolvedValue(`${DEFAULT}`));

  it.each<[string, Config, (size: number) => Config['formulas']]>([
    ['one formula', events, size => copies(1, sumOf(size))],
    ['many formulas', events, size => copies(size, 'A / B * 100')],
    [
      'the formulas of a metric chart',
      metrics,
      size => copies(100 * size, sumOf(10)),
    ],
  ])('may write what the server reads: %s', async (_, config, formulas) => {
    const chart = (size: number) =>
      render({ ...config, formulas: formulas(size), showOperandSeries: false });
    expect((await chart(2)).length).toBeLessThan(DEFAULT);
    await expect(chart(5)).rejects.toThrow('The formulas in this chart are');

    // The setting of a server with no limit.
    getSetting.mockResolvedValue('0');
    expect((await chart(5)).length).toBeGreaterThan(DEFAULT);
    await expect(chart(20)).rejects.toThrow(
      /^The formulas in this chart are.* and this console writes 1,048,576 at most\./,
    );

    getSetting.mockResolvedValue(`${100 * DEFAULT}`);
    const { length } = await chart(5);
    expect(length).toBeGreaterThan(DEFAULT);
    getSetting.mockResolvedValue(`${length}`);
    await expect(chart(5)).resolves.toHaveLength(length);
    await expect(chart(6)).rejects.toThrow('The formulas in this chart are');
  });

  it.each<[string, Config]>([
    ['no formula', { ...metrics, formulas: undefined }],
    ['a short one', { ...metrics, formulas: copies(1, 'A / B') }],
  ])('leave long searches to a server with no limit: %s', async (_, chart) => {
    getSetting.mockResolvedValue('0');
    const sql = await render({ ...chart, where: `${search} ${search}` });
    expect(sql.length).toBeGreaterThan(DEFAULT);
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
  ])('do not count a hidden series none refers to: %s', async (_, config) => {
    const sql = await render({
      ...events,
      ...config,
      select: series('', ...Array<string>(10).fill(search)),
      formulas: [{ expression: 'A * 100', alias: 'percent' }],
      showOperandSeries: false,
    });
    expect(sql).toContain('* 100) AS "percent"');
    expect(sql).not.toContain('ccc');
  });
});
