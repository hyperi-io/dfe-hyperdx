/**
 * A pack's dashboards and saved searches on the teams it is for, against a real
 * store (`yarn ci:int`).
 */

jest.mock('@/dfe/config', () => ({
  __esModule: true,
  ...jest.requireActual('@/dfe/config'),
  isDfeEnabled: true,
}));

import express from 'express';
import mongoose from 'mongoose';
import request from 'supertest';

import * as config from '@/config';
import { createConnection } from '@/controllers/connection';
import {
  createDashboard,
  deleteDashboard,
  getDashboards,
  updateDashboard,
} from '@/controllers/dashboard';
import {
  createSavedSearch,
  getSavedSearches,
  updateSavedSearch,
} from '@/controllers/savedSearch';
import { getSources } from '@/controllers/sources';
import { dropTestStore } from '@/dfe/__tests__/dropTestStore';
import { listPacks, seedPacks } from '@/dfe/controllers/dfe-packs';
import { upsertEverywhere } from '@/dfe/controllers/dfe-sources';
import DfePackObject from '@/dfe/models/dfe-pack-object';
import dfePacksRouter from '@/dfe/routers/dfe-packs';
import Dashboard from '@/models/dashboard';
import Team from '@/models/team';

const ACME = 'dfe_org_acme';
const OTHER = 'dfe_org_other';

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  req.dfeIsServicePrincipal = true;
  next();
});
app.use('/dfe/packs', dfePacksRouter);

const tile = (sql: string) => ({
  id: 'one',
  x: 0,
  y: 0,
  w: 12,
  h: 6,
  config: {
    configType: 'sql',
    displayType: 'table',
    name: 'Ovens',
    source: 'oven-temps',
    sqlTemplate: sql,
  },
});

const dashboard = (name: string, sql = 'SELECT 1') => ({
  kind: 'dashboard',
  name,
  spec: { name, tags: ['bakery'], tiles: [tile(sql)] },
});

const search = (name: string, where = 'cold') => ({
  kind: 'search',
  name,
  spec: {
    name,
    select: '_timestamp',
    source: 'oven-temps',
    where,
    whereLanguage: 'lucene',
  },
});

const SET = [dashboard('ovens'), dashboard('doors'), search('cold')];

async function push(
  objects: unknown[],
  { teams = [ACME], digest = 'd1' }: { teams?: string[]; digest?: string } = {},
) {
  const res = await request(app)
    .put('/dfe/packs/bakery')
    .send({ digest, teams, objects });
  expect(res.status).toBe(200);
  return res.body.failed;
}

async function remove() {
  const res = await request(app).delete('/dfe/packs/bakery');
  expect(res.status).toBe(200);
  return res.body.failed;
}

const oid = (id: string) => new mongoose.Types.ObjectId(id);

async function connect(team: string) {
  await createConnection(team, {
    team: oid(team),
    name: 'own',
    host: 'http://ch:8123',
    username: 'own',
    password: 'pw',
  });
}

async function newTeam(name: string) {
  const id = String((await Team.create({ name }))._id);
  await connect(id);
  return id;
}

const addSource = () =>
  upsertEverywhere('oven-temps', {
    kind: 'log',
    from: { databaseName: 'dfe', tableName: 'oven-temps' },
    timestampValueExpression: '_timestamp',
  });

async function held(team: string) {
  const dashboards = await getDashboards(oid(team));
  const searches = await getSavedSearches(team);
  return [...dashboards, ...searches].map(({ name }) => name).sort();
}

async function dashboardOf(team: string, name: string) {
  const found = (await getDashboards(oid(team))).find(d => d.name === name);
  if (!found) {
    throw new Error(`no dashboard ${name}`);
  }
  return found;
}

async function sqlOf(team: string, name: string) {
  const { config: tileConfig } = (await dashboardOf(team, name)).tiles[0];
  return 'sqlTemplate' in tileConfig ? tileConfig.sqlTemplate : undefined;
}

async function rename(team: string, from: string, name: string) {
  const { _id } = await dashboardOf(team, from);
  await updateDashboard(String(_id), oid(team), { name });
}

describe('a pack on its teams', () => {
  let acme: string;
  let other: string;

  beforeAll(async () => {
    if (!config.IS_CI || config.MONGO_URI == null) {
      throw new Error('needs NODE_ENV=test and a disposable MONGO_URI');
    }
    await mongoose.connect(config.MONGO_URI);
  });

  beforeEach(async () => {
    acme = await newTeam(ACME);
    other = await newTeam(OTHER);
    await addSource();
  });

  afterEach(async () => {
    await Promise.all(
      Object.values(mongoose.connection.collections).map(collection =>
        collection.deleteMany({}),
      ),
    );
  });

  afterAll(async () => {
    await dropTestStore();
  });

  test('the set lands on the teams named and no other, over their own source and connection', async () => {
    expect(await push(SET)).toEqual([]);

    expect(await held(acme)).toEqual(['cold', 'doors', 'ovens']);
    expect(await held(other)).toEqual([]);
    const [source] = await getSources(acme);
    expect((await dashboardOf(acme, 'ovens')).tiles[0].config).toMatchObject({
      source: String(source._id),
      connection: String(source.connection),
    });
    expect(String((await getSavedSearches(acme))[0].source)).toBe(
      String(source._id),
    );
    expect(await listPacks()).toEqual([
      { name: 'bakery', digest: 'd1', applied: true },
    ]);
  });

  test('a repeated push writes nothing', async () => {
    await push(SET);
    const before = await Dashboard.find({ team: acme }).lean();

    await push(SET);

    expect(await Dashboard.find({ team: acme }).lean()).toEqual(before);
  });

  test('an update follows the pack and leaves what a user edited or deleted', async () => {
    await push([...SET, dashboard('floors')]);
    await rename(acme, 'doors', 'our doors');
    const { _id } = await dashboardOf(acme, 'floors');
    await deleteDashboard(String(_id), oid(acme));

    const next = [
      dashboard('ovens', 'SELECT 2'),
      dashboard('doors', 'SELECT 2'),
      dashboard('floors', 'SELECT 2'),
    ];
    expect(await push(next, { digest: 'd2' })).toEqual([]);

    expect(await held(acme)).toEqual(['our doors', 'ovens']);
    expect(await sqlOf(acme, 'ovens')).toBe('SELECT 2');
    expect(await sqlOf(acme, 'our doors')).toBe('SELECT 1');
  });

  test('a remove takes what the pack wrote, not an edited one or the team’s own', async () => {
    const [source] = await getSources(acme);
    const own = {
      select: '',
      whereLanguage: 'lucene' as const,
      source: String(source._id),
      tags: [],
    };
    await createDashboard(oid(acme), { name: 'ovens', tiles: [], tags: [] });
    await createSavedSearch(acme, { ...own, name: 'mine', where: '' });
    await push([...SET, search('hot')]);
    await rename(acme, 'doors', 'our doors');
    const hot = (await getSavedSearches(acme)).find(s => s.name === 'hot');
    await updateSavedSearch(acme, String(hot?.id), {
      ...own,
      name: 'hot',
      where: 'very hot',
    });

    expect(await remove()).toEqual([]);

    expect(await held(acme)).toEqual(['hot', 'mine', 'our doors', 'ovens']);
    expect(await listPacks()).toEqual([]);
    expect(await DfePackObject.countDocuments({})).toBe(0);
  });

  test('a push for other teams takes the set off the ones left out', async () => {
    await push(SET);
    await rename(acme, 'doors', 'our doors');

    await push(SET, { teams: [OTHER], digest: 'd2' });

    expect(await held(acme)).toEqual(['our doors']);
    expect(await held(other)).toEqual(['cold', 'doors', 'ovens']);
  });

  test('a team made after the push is seeded, and only with the packs for it', async () => {
    await push(SET, { teams: [ACME, 'dfe_org_late'] });
    const late = await newTeam('dfe_org_late');
    await addSource();

    await seedPacks(late);
    await seedPacks(other);

    expect(await held(late)).toEqual(['cold', 'doors', 'ovens']);
    expect(await held(other)).toEqual([]);
  });

  test('a team with no connection waits for its seed without failing the push', async () => {
    const bare = String((await Team.create({ name: 'dfe_org_bare' }))._id);

    expect(await push(SET, { teams: [ACME, 'dfe_org_bare'] })).toEqual([]);
    expect(await held(bare)).toEqual([]);

    await connect(bare);
    await addSource();
    await seedPacks(bare);
    expect(await held(bare)).toEqual(['cold', 'doors', 'ovens']);
  });

  test('a source the team lacks fails that object alone, and a later push puts it on', async () => {
    const early = {
      ...search('early'),
      spec: { ...search('early').spec, source: 'deliveries' },
    };

    expect(await push([...SET, early])).toEqual([
      {
        team: ACME,
        kind: 'search',
        name: 'early',
        reason: "the team does not hold the source 'deliveries'",
      },
    ]);
    expect(await held(acme)).toEqual(['cold', 'doors', 'ovens']);
    expect((await listPacks())[0].applied).toBe(false);

    await upsertEverywhere('deliveries', {
      kind: 'log',
      from: { databaseName: 'dfe', tableName: 'deliveries' },
      timestampValueExpression: '_timestamp',
    });
    expect(await push([...SET, early])).toEqual([]);
    expect(await held(acme)).toEqual(['cold', 'doors', 'early', 'ovens']);
    expect((await listPacks())[0].applied).toBe(true);
  });

  test('a push that stopped right after a write is finished by the next one', async () => {
    await push(SET);
    await DfePackObject.updateMany({}, { $unset: { made: '' } });

    await push([dashboard('ovens', 'SELECT 2')], { digest: 'd2' });

    expect(await held(acme)).toEqual(['ovens']);
    expect(await sqlOf(acme, 'ovens')).toBe('SELECT 2');
  });

  test('two pushes at once leave one of each object', async () => {
    await Promise.all([push(SET), push(SET)]);
    await push(SET);

    expect(await held(acme)).toEqual(['cold', 'doors', 'ovens']);
  });

  test('a set the console would refuse writes nothing', async () => {
    const bad = { kind: 'dashboard', name: 'bad', spec: { name: 'bad' } };

    const res = await request(app)
      .put('/dfe/packs/bakery')
      .send({ digest: 'd1', teams: [ACME], objects: [...SET, bad] });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('dashboard bad: tiles: Required');
    expect(await held(acme)).toEqual([]);
    expect(await listPacks()).toEqual([]);
  });

  test('what a seed left after a remove is listed for another remove', async () => {
    await push(SET);
    await mongoose.connection.collection('dfepacks').deleteMany({});

    expect(await listPacks()).toEqual([
      { name: 'bakery', digest: '', applied: false },
    ]);
    await remove();
    expect(await held(acme)).toEqual([]);
    expect(await listPacks()).toEqual([]);
  });
});
