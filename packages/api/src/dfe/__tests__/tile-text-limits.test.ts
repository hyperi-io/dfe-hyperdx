/** A stored tile past the text limit reports an error, and the others still run. */
const mockQuery = jest.fn();
const mockFindDashboard = jest.fn();
const SOURCE = '507f1f77bcf86cd799439011';
const CONNECTION = '507f1f77bcf86cd799439012';

jest.mock('@/models/dashboard', () => ({
  __esModule: true,
  default: { findOne: () => mockFindDashboard() },
}));
jest.mock('@/controllers/sources', () => ({
  getSources: async () => [],
  getSource: async () => ({
    _id: SOURCE,
    kind: 'log',
    connection: CONNECTION,
    timestampValueExpression: 'ts',
    implicitColumnExpression: 'Body',
    from: { databaseName: 'dfe', tableName: 'main' },
  }),
}));
jest.mock('@/controllers/connection', () => ({
  getConnectionsByTeam: async () => [],
  getConnectionById: async () => ({ host: 'http://localhost:8123' }),
}));
jest.mock('@hyperdx/common-utils/dist/core/metadata', () => ({
  ...jest.requireActual('@hyperdx/common-utils/dist/core/metadata'),
  getMetadata: () => ({
    getColumns: async () => [],
    getColumn: async () => undefined,
    getSetting: async () => '0',
    getSkipIndices: async () => [],
    getServerVersion: async () => [26, 8, 1, 1],
    isClickHouseCloud: async () => false,
    getMaterializedColumnsLookupTable: async () => new Map(),
  }),
}));

import { ClickhouseClient } from '@/clickhouse';
import { MAX_SQL_CHARS } from '@/dfe/textLimits';
import {
  callTool,
  createTestClient,
  getFirstText,
} from '@/mcp/__tests__/mcpTestUtils';

const tile = (id: string, searches: string[]) => ({
  id,
  x: 0,
  y: 0,
  w: 6,
  h: 6,
  config: {
    name: id,
    source: SOURCE,
    displayType: 'table',
    where: '',
    select: searches.map(aggCondition => ({
      aggFn: 'count',
      valueExpression: '',
      aggCondition,
      aggConditionLanguage: 'lucene',
    })),
  },
});

it('reports the tile that is too long and runs the rest', async () => {
  jest
    .spyOn(ClickhouseClient.prototype, 'query')
    .mockImplementation(async args => {
      mockQuery(args);
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the caller only reads json()
      return { json: async () => ({ data: [{ n: 1 }], rows: 1 }) } as never;
    });
  mockFindDashboard.mockResolvedValue({
    _id: '507f1f77bcf86cd799439013',
    name: 'd',
    tiles: [
      tile('short', ['level:error', 'level:warn']),
      tile(
        'long',
        Array.from({ length: 20 }, (_, i) => 'x'.repeat(8000 - i)),
      ),
      tile('shared', Array<string>(20).fill('x'.repeat(8000))),
    ],
  });

  const client = await createTestClient({ teamId: 't', userId: 'u' });
  const result = await callTool(client, 'clickstack_query_tiles', {
    dashboardId: '507f1f77bcf86cd799439013',
  });

  const { tiles } = JSON.parse(getFirstText(result));
  expect(tiles).toMatchObject([
    { tileId: 'short', status: 'ok' },
    {
      tileId: 'long',
      status: 'error',
      error:
        'The searches and filters in this chart are together too long. A chart may have 16,384 characters at most.',
    },
    { tileId: 'shared', status: 'ok' },
  ]);
  expect(mockQuery).toHaveBeenCalledTimes(2);
});

it('does not read a raw SQL query past its limit', async () => {
  const client = await createTestClient({ teamId: 't', userId: 'u' });
  const result = await callTool(client, 'clickstack_sql', {
    connectionId: CONNECTION,
    sql: `SELECT 1 ${' '.repeat(MAX_SQL_CHARS)}`,
  });
  expect(getFirstText(result)).toContain('The query is over 100000');
});
