import lucene from '@hyperdx/lucene';

import { ClickhouseClient } from '@/clickhouse/node';
import { getMetadata } from '@/core/metadata';
import {
  type ChartConfigWithOptDateRangeEx,
  renderChartConfig,
} from '@/core/renderChartConfig';
import { charsRead } from '@/dfe/__tests__/charsRead';
import {
  dfeSubstituteChartConfigVariables,
  dfeSubstituteSearchVariables,
  MAX_CHART_TEXT_CHARS as MAX,
} from '@/dfe/chartText';
import {
  type BuilderChartConfigWithOptDateRange,
  MetricsDataType,
} from '@/types';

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
  .mockResolvedValue(new Map());

const base: BuilderChartConfigWithOptDateRange = {
  connection: 'c1',
  from: { databaseName: 'dfe', tableName: 'main' },
  timestampValueExpression: 'ts',
  where: '',
  whereLanguage: 'sql',
  select: 'a',
};
const rawSql: ChartConfigWithOptDateRangeEx = {
  configType: 'sql',
  connection: 'c1',
  source: 's1',
  from: base.from,
  sqlTemplate: 'SELECT 1 WHERE $__filters',
};
const render = (config: ChartConfigWithOptDateRangeEx, maxWhere?: number) =>
  renderChartConfig(config, metadata, undefined, maxWhere);

/** A condition of exactly `length` characters. */
const condition = (length: number) => `a = '${'x'.repeat(length - 6)}'`;
const series = (...lengths: number[]) =>
  lengths.map(length => ({
    aggFn: 'count' as const,
    valueExpression: '',
    aggCondition: condition(length),
    aggConditionLanguage: 'sql' as const,
  }));
const twoMetrics = (aggCondition: string) =>
  [MetricsDataType.Gauge, MetricsDataType.Sum].map(metricType => ({
    aggFn: 'avg' as const,
    valueExpression: 'Value',
    aggCondition,
    aggConditionLanguage: 'sql' as const,
    metricType,
    metricName: 'm',
  }));
const picked = (...values: string[]) => [
  { name: 'v', values, expression: 'a' },
];

const lucene15 = (search: (i: number) => string) => ({
  select: Array.from({ length: 15 }, (_, i) => ({
    aggFn: 'count' as const,
    valueExpression: '',
    aggCondition: search(i),
    aggConditionLanguage: 'lucene' as const,
  })),
  variables: ['v', 'v0', 'v1'].map(name => ({ ...picked('b')[0], name })),
});

describe('the text of a chart rendered on a server', () => {
  it.each<[string, ChartConfigWithOptDateRangeEx]>([
    ['a search', { ...base, where: condition(MAX) }],
    ['series', { ...base, select: series(MAX / 2, MAX / 2) }],
    [
      'a search, a series and a filter',
      {
        ...base,
        where: condition(MAX / 4),
        select: series(MAX / 4),
        filters: [
          { type: 'sql', condition: condition(MAX / 4) },
          { type: 'sql_ast', left: 'a', operator: '=', right: '1' },
        ],
      },
    ],
    [
      'one search in 20 series and a filter',
      {
        ...base,
        where: condition(8000),
        filters: [{ type: 'sql', condition: condition(8000) }],
        select: series(...Array<number>(20).fill(8000)),
      },
    ],
    ['an expression', { ...base, groupBy: 'a'.repeat(MAX) }],
    [
      'a search of many metrics, one value to a line',
      {
        ...base,
        where: `a IN (${"\n        'b',".repeat(900)} 'c')`,
        select: Array.from({ length: 25 }, () => twoMetrics('')[0]),
      },
    ],
    [
      'a search with long variable names',
      {
        ...base,
        where: Array(400)
          .fill(`a:"\${${'v'.repeat(64)}}"`)
          .join(' OR '),
        whereLanguage: 'lucene',
        variables: [{ ...picked('b')[0], name: 'v'.repeat(64) }],
      },
    ],
    [
      'a variable',
      { ...base, where: 'a = $v', variables: picked('x'.repeat(MAX - 20)) },
    ],
    [
      'a raw SQL chart',
      { ...rawSql, filters: [{ type: 'sql', condition: condition(MAX) }] },
    ],
  ])('takes %s at its limit', async (_name, config) => {
    await expect(render(config)).resolves.toHaveProperty('sql');
  });

  const together = 'The searches and filters in this chart are together too';
  const expression = 'An expression in this chart is too long';
  it.each<[string, string, ChartConfigWithOptDateRangeEx]>([
    ['a search', together, { ...base, where: condition(MAX + 1) }],
    ['series', together, { ...base, select: series(MAX / 2, MAX / 2 + 1) }],
    [
      '20 searches in 20 series',
      together,
      {
        ...base,
        select: series(...Array.from({ length: 20 }, (_, i) => 8000 - i)),
      },
    ],
    [
      'one text in two languages',
      together,
      {
        ...base,
        where: 'x'.repeat(MAX / 2 + 1),
        filters: [{ type: 'lucene', condition: 'x'.repeat(MAX / 2 + 1) }],
      },
    ],
    [
      'one series search of two tables',
      together,
      { ...base, select: twoMetrics(condition(MAX / 2 + 1)) },
    ],
    [
      'one search of two tables',
      together,
      { ...base, where: condition(MAX / 2 + 1), select: twoMetrics('') },
    ],
    [
      'one filter of two tables',
      together,
      {
        ...base,
        filters: [{ type: 'sql', condition: condition(MAX / 2 + 1) }],
        select: twoMetrics(''),
      },
    ],
    [
      'searches as columns',
      together,
      {
        ...base,
        select: ['x', 'y'].map(letter => ({
          valueExpression: letter.repeat(MAX / 2 + 1),
          valueExpressionLanguage: 'lucene' as const,
        })),
      },
    ],
    [
      'one picked filter twice',
      together,
      {
        ...base,
        filters: Array.from({ length: 2 }, () => ({
          type: 'sql_ast' as const,
          left: 'x'.repeat(MAX / 2),
          operator: '=' as const,
          right: '1',
        })),
      },
    ],
    [
      'filters',
      together,
      {
        ...base,
        where: condition(MAX / 2),
        filters: [
          { type: 'lucene', condition: 'x'.repeat(MAX / 4) },
          {
            type: 'sql_ast',
            left: 'x'.repeat(MAX / 4),
            operator: '=',
            right: '1',
          },
        ],
      },
    ],
    [
      'a variable in a search',
      together,
      { ...base, where: 'a = $v', variables: picked('x'.repeat(MAX)) },
    ],
    [
      'a variable in an expression',
      expression,
      { ...base, groupBy: 'f($v)', variables: picked('x'.repeat(MAX)) },
    ],
    ['an expression', expression, { ...base, groupBy: 'a'.repeat(MAX + 1) }],
    [
      'the searches of a group by',
      together,
      { ...base, groupBy: series(MAX / 2, MAX / 2 + 1) },
    ],
    [
      'one search written into many series',
      'The series in this chart are together too long',
      { ...base, select: series(...Array<number>(17).fill(MAX)) },
    ],
    [
      'one search written into many metric series',
      'The series in this chart are together too long',
      {
        ...base,
        where: condition(MAX),
        select: Array.from({ length: 17 }, () => twoMetrics('')[0]),
      },
    ],
    ...Object.entries({
      text: 'a'.repeat(MAX),
      list: [{ valueExpression: 'a'.repeat(MAX) }],
      alias: [{ valueExpression: 'a', alias: 'a'.repeat(MAX) }],
    }).map(
      ([kind, groupBy]): [string, string, ChartConfigWithOptDateRangeEx] => [
        `a group by (${kind}) written into many metric series`,
        'The series in this chart are together too long',
        {
          ...base,
          groupBy,
          select: Array.from({ length: 17 }, () => twoMetrics('')[0]),
        },
      ],
    ),
    [
      'a metric name',
      expression,
      {
        ...base,
        select: [
          {
            aggFn: 'avg',
            valueExpression: 'Value',
            aggCondition: '',
            metricType: MetricsDataType.Gauge,
            metricName: 'm'.repeat(MAX + 1),
          },
        ],
      },
    ],
    [
      'a raw SQL chart',
      together,
      { ...rawSql, filters: [{ type: 'sql', condition: condition(MAX + 1) }] },
    ],
  ])('rejects %s past it', async (_name, message, config) => {
    await expect(render(config)).rejects.toThrow(message);
  });

  it.each<[string, ChartConfigWithOptDateRangeEx]>([
    ['a chart', { ...base, where: 'a = $v' }],
    ['a raw SQL chart', { ...rawSql, sqlTemplate: 'SELECT $v' }],
  ])('does not write very long values into %s', async (_name, config) => {
    const variables = picked('x'.repeat(1024 * 1024 + 1));
    await expect(render({ ...config, variables })).rejects.toThrow(
      'The variable values in this chart are too long',
    );
  });

  it('is not read where it is far too long', () => {
    const config = {
      ...base,
      select: Array.from({ length: 100 }, () => ({
        valueExpression: '$v '.repeat(1000),
      })),
      variables: picked('b'),
    };
    const fill = () => dfeSubstituteChartConfigVariables(config);
    expect(fill).toThrow('The series in this chart are together too long');
    expect(charsRead(fill, 1000)).toBe(0);
  });

  it.each<[string, (text: string) => unknown]>([
    [
      'a search',
      where =>
        dfeSubstituteChartConfigVariables({
          ...base,
          where,
          whereLanguage: 'lucene',
          variables: picked('b'),
        }),
    ],
    [
      'the searches of a list',
      text =>
        dfeSubstituteChartConfigVariables({
          ...base,
          select: [text, `${text}c`].map(search => ({
            valueExpression: search.slice(MAX / 2),
            valueExpressionLanguage: 'lucene' as const,
          })),
          variables: picked('b'),
        }),
    ],
    [
      'a having',
      having =>
        dfeSubstituteChartConfigVariables({
          ...base,
          having,
          havingLanguage: 'lucene',
          variables: picked('b'),
        }),
    ],
    [
      'searches that differ in a variable name',
      text =>
        dfeSubstituteChartConfigVariables({
          ...base,
          ...lucene15(i => text.slice(MAX / 2).replaceAll('$v', `$v${i % 2}`)),
        }),
    ],
    [
      'text that is not quite a variable name',
      text =>
        dfeSubstituteChartConfigVariables({
          ...base,
          ...lucene15(() =>
            text
              .slice(-MAX / 4)
              .replaceAll('"$v"', `"$v" $1${'x'.repeat(40)} \${1:x} \${v:x:x}`),
          ),
        }),
    ],
    [
      'a search outside a chart',
      search =>
        dfeSubstituteSearchVariables(search, {
          variables: picked('b'),
          inputLanguage: 'lucene',
        }),
    ],
  ])('is not parsed as Lucene past its limit: %s', (_name, fill) => {
    const parse = jest.spyOn(lucene, 'parse');
    expect(() => fill('a:"$v" OR '.repeat(MAX / 9 + 10))).toThrow('too long');
    expect(parse).not.toHaveBeenCalled();
    fill(`${' '.repeat(MAX / 2)}a:"$v"`);
    expect(parse).toHaveBeenCalled();
    parse.mockRestore();
  });

  it('reads a search once as Lucene, however many series share it', () => {
    const parse = jest.spyOn(lucene, 'parse');
    dfeSubstituteChartConfigVariables({ ...base, ...lucene15(() => 'a:"$v"') });
    expect(parse).toHaveBeenCalledTimes(1);
    parse.mockRestore();
  });

  it('takes a higher limit from its caller', async () => {
    const config = { ...base, where: condition(MAX * 2) };
    await expect(render(config, MAX * 2)).resolves.toHaveProperty('sql');
  });

  it('holds a search outside a chart to the same limit', () => {
    const fill = (value: string) =>
      dfeSubstituteSearchVariables('a = $v', {
        variables: picked(value),
        inputLanguage: 'sql',
      });
    expect(fill('b')).toBe("a = 'b'");
    expect(() => fill('x'.repeat(MAX))).toThrow(together);
  });
});

describe('in a browser', () => {
  it('has no limit', () => {
    const text = condition(MAX * 10);
    const long = { ...base, where: text, groupBy: text };
    expect(() => dfeSubstituteChartConfigVariables(long)).toThrow();

    jest.isolateModules(() => {
      jest.doMock('@/core/utils', () => ({
        ...jest.requireActual('@/core/utils'),
        isBrowser: true,
      }));
      const { dfeSubstituteChartConfigVariables: fill } =
        jest.requireActual<typeof import('@/dfe/chartText')>('@/dfe/chartText');
      expect(fill(long)).toEqual(long);
      jest.dontMock('@/core/utils');
    });
  });
});
