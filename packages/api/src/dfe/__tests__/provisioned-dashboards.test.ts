/**
 * Name -> id resolution for provisioned dashboards.
 *
 * A dashboard file written by hand has no way to know a team's source ObjectIds,
 * so it names sources instead. A name nothing resolves passes through unchanged
 * by default, as upstream's own integration fixture relies on, or skips the
 * dashboard when the caller asks for strictness.
 */

jest.mock('@/utils/logger', () => ({
  __esModule: true,
  default: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

let mockDfeEnabled = true;

jest.mock('@/dfe/config', () => ({
  __esModule: true,
  get isDfeEnabled() {
    return mockDfeEnabled;
  },
}));
jest.mock('@/controllers/connection', () => ({
  getConnectionsByTeam: async () => [],
}));
jest.mock('@/controllers/sources', () => ({ getSources: async () => [] }));
jest.mock('@/dfe/models/dashboard-tombstone', () => ({
  suppressedDashboardNames: async () => new Set(),
}));

import type { DashboardWithoutId } from '@hyperdx/common-utils/dist/types';

import { makeDocument } from '@/dfe/__tests__/doubles';
import {
  dashboardsForTeam,
  resolveDashboardRefs,
} from '@/dfe/controllers/provisioned-dashboards';
import logger from '@/utils/logger';

const SOURCES = [
  { id: '507f1f77bcf86cd799439011', name: 'default' },
  { id: '507f1f77bcf86cd799439012', name: 'otel_metrics' },
];

const CONNECTIONS = [{ id: '507f1f77bcf86cd799439021', name: 'platform' }];

function dashboard(
  tileConfigs: Record<string, unknown>[],
  filters?: Record<string, unknown>[],
): DashboardWithoutId {
  return makeDocument<DashboardWithoutId>({
    name: 'Test',
    tags: [],
    tiles: tileConfigs.map((config, i) => ({
      id: `tile-${i}`,
      x: 0,
      y: 0,
      w: 4,
      h: 3,
      config,
    })),
    ...(filters ? { filters } : {}),
  });
}

function sourceOf(resolved: DashboardWithoutId | undefined, index = 0) {
  const config = resolved?.tiles.at(index)?.config as
    | { source?: string }
    | undefined;
  return config?.source;
}

describe('dashboardsForTeam', () => {
  test.each([
    ['drops a tile alert in DFE mode', true, { name: 'logins' }],
    ['keeps it as upstream does', false, { name: 'logins', alert: {} }],
  ])('%s', async (_name, enabled, config) => {
    mockDfeEnabled = enabled;

    const [written] = await dashboardsForTeam(
      'team-1',
      [dashboard([{ name: 'logins', alert: {} }])],
      false,
    );

    expect(written?.tiles[0]?.config).toEqual(config);
  });
});

describe('resolveDashboardRefs', () => {
  test('a source NAME is rewritten to its id', () => {
    const resolved = resolveDashboardRefs(
      dashboard([{ source: 'default' }]),
      SOURCES,
      CONNECTIONS,
    );

    expect(sourceOf(resolved)).toBe('507f1f77bcf86cd799439011');
  });

  test('matching is case-insensitive, like the import UI', () => {
    const resolved = resolveDashboardRefs(
      dashboard([{ source: 'OTEL_Metrics' }]),
      SOURCES,
      CONNECTIONS,
    );

    expect(sourceOf(resolved)).toBe('507f1f77bcf86cd799439012');
  });

  test('a name in the exact case comes before another in any case', () => {
    const resolved = resolveDashboardRefs(
      dashboard([{ source: 'syslog' }]),
      [
        { id: 'upper', name: 'Syslog' },
        { id: 'exact', name: 'syslog' },
      ],
      CONNECTIONS,
    );

    expect(sourceOf(resolved)).toBe('exact');
  });

  test('exemplars from a source the team lacks do not cost it the dashboard', () => {
    const resolved = resolveDashboardRefs(
      dashboard([{ source: 'default', exemplarTraceSourceId: 'nope' }]),
      SOURCES,
      CONNECTIONS,
      true,
    );

    expect(resolved?.tiles[0]?.config).toEqual({ source: SOURCES[0]?.id });
  });

  test('an id is left alone, so id-based files keep working', () => {
    const resolved = resolveDashboardRefs(
      dashboard([{ source: '507f1f77bcf86cd799439012' }]),
      SOURCES,
      CONNECTIONS,
    );

    expect(sourceOf(resolved)).toBe('507f1f77bcf86cd799439012');
  });

  test('a connection name is rewritten too', () => {
    const resolved = resolveDashboardRefs(
      dashboard([{ source: 'default', connection: 'platform' }]),
      SOURCES,
      CONNECTIONS,
    );

    expect(resolved?.tiles[0]?.config).toHaveProperty(
      'connection',
      '507f1f77bcf86cd799439021',
    );
  });

  test('every tile is resolved, not just the first', () => {
    const resolved = resolveDashboardRefs(
      dashboard([{ source: 'default' }, { source: 'otel_metrics' }]),
      SOURCES,
      CONNECTIONS,
    );

    expect(sourceOf(resolved, 0)).toBe('507f1f77bcf86cd799439011');
    expect(sourceOf(resolved, 1)).toBe('507f1f77bcf86cd799439012');
  });

  test('dashboard filters carry a source reference and are resolved as well', () => {
    const resolved = resolveDashboardRefs(
      dashboard([{ source: 'default' }], [{ source: 'otel_metrics' }]),
      SOURCES,
      CONNECTIONS,
    );

    expect(resolved?.filters?.[0]).toHaveProperty(
      'source',
      '507f1f77bcf86cd799439012',
    );
  });

  test('the input is not mutated', () => {
    const input = dashboard([{ source: 'default' }]);

    resolveDashboardRefs(input, SOURCES, CONNECTIONS);

    expect((input.tiles[0].config as { source?: string }).source).toBe(
      'default',
    );
  });

  test('an unresolvable name passes through unchanged by default', () => {
    const resolved = resolveDashboardRefs(
      dashboard([{ source: 'nope' }]),
      SOURCES,
      CONNECTIONS,
    );

    expect(resolved).toBeDefined();
    expect(sourceOf(resolved)).toBe('nope');
  });

  test('under requireResolvable the whole dashboard is skipped', () => {
    const resolved = resolveDashboardRefs(
      dashboard([{ source: 'default' }, { source: 'otel_metrics' }]),
      [SOURCES[0]],
      CONNECTIONS,
      true,
    );

    expect(resolved).toBeUndefined();
  });

  test('a requireResolvable skip is not a warning', () => {
    // Every tick skips the platform dashboards for every team without the
    // platform sources, so a warning here floods the log once a minute.
    jest.mocked(logger.warn).mockClear();

    resolveDashboardRefs(dashboard([{ source: 'otel_metrics' }]), [], [], true);

    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.debug).toHaveBeenCalledWith(
      expect.objectContaining({ unresolved: 'source:otel_metrics' }),
      expect.any(String),
    );
  });

  test('an unresolved ref written with dead tiles is still a warning', () => {
    jest.mocked(logger.warn).mockClear();

    resolveDashboardRefs(dashboard([{ source: 'nope' }]), SOURCES, CONNECTIONS);

    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ unresolved: 'source:nope' }),
      expect.any(String),
    );
  });

  test('requireResolvable keeps a dashboard whose refs all resolve', () => {
    const resolved = resolveDashboardRefs(
      dashboard([{ source: 'default' }]),
      SOURCES,
      CONNECTIONS,
      true,
    );

    expect(sourceOf(resolved)).toBe('507f1f77bcf86cd799439011');
  });

  test('requireResolvable keeps a dashboard whose refs are variables', () => {
    const refs = { source: '$src', connection: '$conn' };
    const input = dashboard([refs], [refs]);

    const resolved = resolveDashboardRefs(input, SOURCES, CONNECTIONS, true);

    expect(resolved).toEqual(input);
  });

  test('every other reference a tile or a filter holds is resolved', () => {
    const resolved = resolveDashboardRefs(
      dashboard(
        [{ source: 'default', exemplarTraceSourceId: 'otel_metrics' }],
        [
          {
            source: 'default',
            connection: 'platform',
            appliesToSourceIds: ['otel_metrics', '$src'],
          },
          { sources: ['default', 'otel_metrics'] },
        ],
      ),
      SOURCES,
      CONNECTIONS,
      true,
    );

    const [logs, metrics] = SOURCES.map(({ id }) => id);
    expect(resolved?.tiles[0]?.config).toEqual({
      source: logs,
      exemplarTraceSourceId: metrics,
    });
    expect(resolved?.filters).toEqual([
      {
        source: logs,
        connection: CONNECTIONS[0]?.id,
        appliesToSourceIds: [metrics, '$src'],
      },
      { sources: [logs, metrics] },
    ]);
  });

  test('a tile with no source (markdown) is untouched', () => {
    const resolved = resolveDashboardRefs(
      dashboard([{ markdown: '# hello' }]),
      SOURCES,
      CONNECTIONS,
      true,
    );

    expect(resolved).toBeDefined();
    expect(sourceOf(resolved)).toBeUndefined();
  });
});
