/**
 * The SQL POST /dfe/export-sql gives for a rule, through the real renderer.
 *
 * The engine rejects a condition that names a value with an alias.
 */
jest.mock('@/controllers/connection', () => ({ getConnectionById: jest.fn() }));
jest.mock('@/controllers/sources', () => ({ getSource: jest.fn() }));
jest.mock('@/dfe/middleware/jwt-verify', () => ({ extractToken: jest.fn() }));
jest.mock('@/middleware/auth', () => ({ getNonNullUserWithTeam: jest.fn() }));

import { Metadata } from '@hyperdx/common-utils/dist/core/metadata';
import express from 'express';
import mongoose from 'mongoose';
import request from 'supertest';

import { getConnectionById } from '@/controllers/connection';
import { getSource } from '@/controllers/sources';
import { makeDocument } from '@/dfe/__tests__/doubles';
import router from '@/dfe/routers/query-export';
import { getNonNullUserWithTeam } from '@/middleware/auth';

const app = express();
app.use(express.json());
app.use('/dfe', router);

const SOURCE = '507f1f77bcf86cd799439011';

const column = (name: string, type: string) => ({
  name,
  type,
  codec_expression: '',
  comment: '',
  default_expression: '',
  default_type: '' as const,
  ttl_expression: '',
});
const COLUMNS = [
  column('_json', 'JSON'),
  column('_timestamp', 'DateTime64(3)'),
];

beforeEach(() => {
  jest.spyOn(Metadata.prototype, 'getColumns').mockResolvedValue(COLUMNS);
  jest.spyOn(Metadata.prototype, 'getSkipIndices').mockResolvedValue([]);
  jest
    .spyOn(Metadata.prototype, 'getMaterializedColumnsLookupTable')
    .mockResolvedValue(new Map());
  jest.mocked(getNonNullUserWithTeam).mockReturnValue({
    teamId: new mongoose.Types.ObjectId(),
    userId: new mongoose.Types.ObjectId(),
    email: 'analyst@dfe.test',
  });
  jest.mocked(getSource).mockResolvedValue(
    makeDocument<Awaited<ReturnType<typeof getSource>>>({
      name: 'JSON Demo',
      kind: 'log',
      from: { databaseName: 'dfe', tableName: 'default' },
      connection: SOURCE,
    }),
  );
  jest.mocked(getConnectionById).mockResolvedValue(
    makeDocument<Awaited<ReturnType<typeof getConnectionById>>>({
      host: 'http://clickhouse.test:8123',
      username: 'default',
      password: '',
    }),
  );
});

afterEach(() => jest.restoreAllMocks());

const addresses = Array.from(
  { length: 1001 },
  (_, i) => `10.0.${Math.floor(i / 250)}.${i % 250}`,
).join(' OR ');

it.each([
  ['two words', 'denied tcp', 2],
  ['two words joined by AND', 'denied AND outside', 2],
  ['words joined by OR', 'logon failed OR denied', 3],
  ['a negated word', 'denied -tcp', 2],
  ['a phrase beside a word', '"logon failed" denied', 2],
  ['1,001 addresses', addresses, 2],
])('writes the event text out at each use: %s', async (_name, where, uses) => {
  const res = await request(app)
    .post('/dfe/export-sql')
    .send({
      chartConfig: {
        source: SOURCE,
        select: '_timestamp,_json',
        where,
        whereLanguage: 'lucene',
        implicitColumnExpression: '_json',
      },
    });

  expect(res.status).toBe(200);
  expect(res.body.rawSql).not.toMatch(/ AS |dfe_text_/);
  expect(res.body.rawSql.split('toString(_json)')).toHaveLength(uses + 1);
});
