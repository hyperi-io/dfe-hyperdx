import { SourceKind } from '@hyperdx/common-utils/dist/types';

import {
  contentForTeam,
  contentHash,
  packObjectProblem,
} from '@/dfe/controllers/pack-content';

const CONNECTION = '507f1f77bcf86cd799439012';
const OVENS = '507f1f77bcf86cd799439011';
const PROM = '507f1f77bcf86cd799439013';
const DOORS = '507f1f77bcf86cd799439014';

const REFS = {
  sources: [
    {
      id: OVENS,
      name: 'oven-temps',
      kind: SourceKind.Log,
      connection: CONNECTION,
    },
    { id: PROM, name: 'prom', kind: SourceKind.Promql, connection: CONNECTION },
  ],
  dashboards: [{ id: DOORS, name: 'Doors' }],
  connection: CONNECTION,
};

const tile = {
  id: 'one',
  x: 0,
  y: 0,
  w: 12,
  h: 6,
  config: {
    configType: 'sql',
    displayType: 'table',
    source: 'oven-temps',
    sqlTemplate: 'SELECT 1',
  },
};

const dashboard = (spec: Record<string, unknown> = {}) => ({
  kind: 'dashboard' as const,
  spec: { name: 'ovens', tiles: [tile], ...spec },
});

const variable = {
  minSelections: 1,
  maxSelections: 1,
  isBroadcastEnabled: false,
  isVariableEnabled: true,
};
const SOURCE_VARIABLE = {
  ...variable,
  id: 'src',
  name: 'src',
  variableName: 'src',
  type: 'DATA_SOURCE',
  allowedSourceKinds: ['log'],
};
const CONNECTION_VARIABLE = {
  ...variable,
  id: 'conn',
  name: 'conn',
  variableName: 'conn',
  type: 'CONNECTION',
};
const QUERY_FILTER = {
  id: 'f',
  name: 'oven',
  type: 'QUERY_EXPRESSION',
  expression: 'oven',
  source: 'oven-temps',
};
const ADHOC_FILTER = {
  id: 'f',
  name: 'any',
  type: 'ADHOC',
  sourceType: 'sql',
  sources: ['Oven-Temps'],
  isBroadcastEnabled: true,
  isVariableEnabled: true,
};
const LABEL_FILTER = {
  id: 'f',
  name: 'label',
  type: 'PROMETHEUS_LABEL',
  source: 'prom',
  label: 'oven',
  isBroadcastEnabled: false,
  isVariableEnabled: true,
};
const SQL_FILTER = {
  id: 'f',
  name: 'oven',
  type: 'SQL_QUERY',
  sqlTemplate: 'SELECT oven FROM ovens',
  isBroadcastEnabled: false,
  isVariableEnabled: true,
};
const withConfig = (config: Record<string, unknown>) => ({
  ...tile,
  config: { ...tile.config, ...config },
});
const link = (type: string, id: string) =>
  withConfig({
    onClick: { type, target: { mode: 'id', id }, whereLanguage: 'sql' },
  });

const search = (spec: Record<string, unknown> = {}) => ({
  kind: 'search' as const,
  spec: {
    name: 'cold',
    select: '',
    source: 'oven-temps',
    where: 'cold',
    whereLanguage: 'lucene',
    ...spec,
  },
});

describe('contentForTeam', () => {
  test('a markdown tile that names a source the team lacks reads none', () => {
    const { configType: _sql, sqlTemplate: _query, ...config } = tile.config;
    const note = {
      ...config,
      displayType: 'markdown',
      markdown: '# Ovens',
      source: 'otel_logs',
      select: [],
      where: '',
    };

    const { tiles } = contentForTeam(
      dashboard({ tiles: [{ ...tile, config: note }] }),
      REFS,
    );

    expect(tiles).toMatchObject([{ config: { source: '' } }]);
  });

  test('names become the team’s ids, and a tile’s alert is dropped', () => {
    const alerting = {
      ...tile,
      config: { ...tile.config, alert: { threshold: 1 } },
    };

    const content = contentForTeam(dashboard({ tiles: [alerting] }), REFS);

    expect(content.tiles).toEqual([
      {
        ...tile,
        config: {
          ...tile.config,
          source: REFS.sources[0].id,
          connection: REFS.connection,
        },
      },
    ]);
    expect(contentForTeam(search(), REFS).source).toBe(REFS.sources[0].id);
  });

  test.each([
    [
      'a filter and what it applies to',
      { filters: [{ ...QUERY_FILTER, appliesToSourceIds: ['oven-temps'] }] },
      { filters: [{ source: OVENS, appliesToSourceIds: [OVENS] }] },
    ],
    [
      'an ad hoc filter’s sources',
      { filters: [{ ...ADHOC_FILTER, appliesToSourceIds: ['oven-temps'] }] },
      { filters: [{ sources: [OVENS], appliesToSourceIds: [OVENS] }] },
    ],
    [
      'a filter over a label',
      { filters: [LABEL_FILTER] },
      { filters: [{ source: PROM }] },
    ],
    [
      'a source variable’s connection',
      { filters: [{ ...SOURCE_VARIABLE, connection: 'theirs' }] },
      { filters: [{ connection: CONNECTION }] },
    ],
    [
      'a query filter’s connection',
      { filters: [{ ...SQL_FILTER, connection: 'theirs' }] },
      { filters: [{ connection: CONNECTION }] },
    ],
    [
      'a query filter that names no connection',
      { filters: [SQL_FILTER] },
      { filters: [{ connection: CONNECTION }] },
    ],
    [
      'a link to a search',
      { tiles: [link('search', 'oven-temps')] },
      { tiles: [{ config: { onClick: { target: { id: OVENS } } } }] },
    ],
    [
      'a link to a dashboard',
      { tiles: [link('dashboard', 'doors')] },
      { tiles: [{ config: { onClick: { target: { id: DOORS } } } }] },
    ],
    [
      'the source a tile’s exemplars open in',
      { tiles: [withConfig({ exemplarTraceSourceId: 'Oven-Temps' })] },
      { tiles: [{ config: { exemplarTraceSourceId: OVENS } }] },
    ],
    [
      'a variable, which stays one',
      {
        tiles: [withConfig({ source: '$src', connection: '$conn' })],
        filters: [
          { ...SOURCE_VARIABLE, connection: '$conn' },
          CONNECTION_VARIABLE,
          { ...ADHOC_FILTER, sources: ['$src'] },
        ],
      },
      {
        tiles: [{ config: { source: '$src', connection: '$conn' } }],
        filters: [{ connection: '$conn' }, {}, { sources: ['$src'] }],
      },
    ],
  ])('%s', (_, spec, content) => {
    expect(packObjectProblem(dashboard(spec))).toBeNull();
    expect(contentForTeam(dashboard(spec), REFS)).toMatchObject(content);
  });

  test('exemplars from a source the team lacks are left to the tile’s own', () => {
    const exported = dashboard({
      tiles: [
        withConfig({ exemplarTraceSourceId: '0123456789abcdef01234567' }),
      ],
    });

    expect(contentForTeam(exported, REFS)).not.toHaveProperty(
      'tiles.0.config.exemplarTraceSourceId',
    );
  });

  test.each([
    ['a tile', dashboard({ tiles: [withConfig({ source: 'nope' })] }), 'nope'],
    ['a search', search({ source: 'nope' }), 'nope'],
    [
      'what a filter applies to',
      dashboard({
        filters: [{ ...QUERY_FILTER, appliesToSourceIds: ['nope'] }],
      }),
      'nope',
    ],
    [
      'an ad hoc filter',
      dashboard({ filters: [{ ...ADHOC_FILTER, sources: ['nope'] }] }),
      'nope',
    ],
    [
      'a link to a search',
      dashboard({ tiles: [link('search', '$src')] }),
      "source '$src'",
    ],
    [
      'a link to a dashboard',
      dashboard({ tiles: [link('dashboard', 'floors')] }),
      "dashboard 'floors'",
    ],
    [
      'a label filter over a log source',
      dashboard({ filters: [{ ...LABEL_FILTER, source: 'oven-temps' }] }),
      'not a kind of source the filter supports',
    ],
  ])('%s the team can’t satisfy is refused', (_, object, reason) => {
    expect(packObjectProblem(object)).toBeNull();
    expect(() => contentForTeam(object, REFS)).toThrow(reason);
  });
});

describe('packObjectProblem', () => {
  test.each([
    ['a good dashboard', dashboard(), null],
    ['a good search', search(), null],
    ['no tiles', dashboard({ tiles: undefined }), 'tiles: Required'],
    [
      'an unknown query language',
      search({ whereLanguage: 'cobol' }),
      'whereLanguage: Invalid enum value',
    ],
    ['a blank name', search({ name: ' ' }), 'name: String must contain'],
    [
      'a colour since renamed',
      dashboard({ tiles: [withConfig({ color: 'chart-1' })] }),
      null,
    ],
    [
      'a gap above the first tile',
      dashboard({ tiles: [{ ...tile, y: 2 }] }),
      "tiles.0: tile 'one' has a gap above it",
    ],
    [
      'a gap between tiles, though another column reaches down',
      dashboard({
        tiles: [
          tile,
          { ...tile, id: 'side', x: 12, h: 9 },
          { ...tile, id: 'two', y: 9 },
        ],
      }),
      "tiles.2: tile 'two' has a gap above it",
    ],
    [
      'an overlap',
      dashboard({ tiles: [tile, { ...tile, id: 'two', y: 3 }] }),
      "tiles.0: tile 'one' overlaps another",
    ],
    [
      'a tile off the grid',
      dashboard({ tiles: [{ ...tile, x: 16 }] }),
      "tiles.0: tile 'one' runs past column 24",
    ],
    ...(
      [
        [500, null],
        [501, 'tiles: there are 501, and a dashboard holds 500 at most'],
      ] as const
    ).map(
      ([count, reason]): [
        string,
        ReturnType<typeof dashboard>,
        string | null,
      ] => [
        `${count} tiles`,
        dashboard({
          tiles: Array.from({ length: count }, (_, i) => ({
            ...tile,
            id: `t${i}`,
            y: i * tile.h,
          })),
        }),
        reason,
      ],
    ),
    [
      'one tile id twice',
      dashboard({ tiles: [tile, { ...tile, x: 12 }] }),
      'tiles.1.id: Duplicate tile ID: one',
    ],
    ...[{ x: -1 }, { y: -1 }, { x: 0.5 }, { w: 1.5 }].map(
      (at): [string, ReturnType<typeof dashboard>, string] => [
        `a tile at ${JSON.stringify(at)}`,
        dashboard({ tiles: [{ ...tile, ...at }] }),
        "tiles.0: tile 'one' is not on a whole row and column",
      ],
    ),
    ...[{ w: 0 }, { h: 0 }, { w: -1 }].map(
      (size): [string, ReturnType<typeof dashboard>, string] => [
        `a tile of ${JSON.stringify(size)}`,
        dashboard({ tiles: [{ ...tile, ...size }] }),
        "tiles.0: tile 'one' has no size",
      ],
    ),
    [
      'groups and tabs, each a grid of its own',
      dashboard({
        tiles: [
          tile,
          { ...tile, id: 'two', containerId: 'g', tabId: 'a' },
          { ...tile, id: 'three', containerId: 'g', tabId: 'b' },
        ],
        containers: [
          {
            id: 'g',
            title: 'Group',
            collapsed: false,
            tabs: [
              { id: 'a', title: 'A' },
              { id: 'b', title: 'B' },
            ],
          },
        ],
      }),
      null,
    ],
  ])('%s', (_, object, problem) => {
    const found = packObjectProblem(object);

    expect(found === null ? null : found.slice(0, problem?.length)).toBe(
      problem,
    );
  });
});

describe('contentHash', () => {
  const base = { name: 'ovens', tiles: [{ id: 'one', w: 6 }], tags: [] };

  test.each([
    ['the order of keys', { ...base, tiles: [{ w: 6, id: 'one' }] }, true],
    ['an empty field', { ...base, savedQuery: null, filters: [] }, true],
    ['a field no user sets', { ...base, _id: 'x', updatedAt: 1 }, true],
    ['a renamed dashboard', { ...base, name: 'our ovens' }, false],
    ['a tag', { ...base, tags: ['mine'] }, false],
    ['a resized tile', { ...base, tiles: [{ id: 'one', w: 8 }] }, false],
    ['a deleted tile', { ...base, tiles: [] }, false],
  ])('%s', (_, content, same) => {
    expect(
      contentHash('dashboard', content) === contentHash('dashboard', base),
    ).toBe(same);
  });
});
