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
import { isEqual } from 'lodash';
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
import {
  listPacks,
  putPack,
  removePack,
  seedPacks,
} from '@/dfe/controllers/dfe-packs';
import { upsertEverywhere } from '@/dfe/controllers/dfe-sources';
import DfePack, { type PackObjectSpec } from '@/dfe/models/dfe-pack';
import DfePackObject from '@/dfe/models/dfe-pack-object';
import dfePacksRouter from '@/dfe/routers/dfe-packs';
import Alert from '@/models/alert';
import Connection from '@/models/connection';
import Dashboard from '@/models/dashboard';
import { SavedSearch } from '@/models/savedSearch';
import { Source } from '@/models/source';
import Team from '@/models/team';

// These tests lose races on purpose, and a retry would pass a race that was lost.
jest.retryTimes(0);

const ACME = 'dfe_org_acme';
const OTHER = 'dfe_org_other';
const LATE = 'dfe_org_late';

// Every write the store is sent.
const WRITES = [
  'insertOne',
  'updateOne',
  'findOneAndUpdate',
  'findOneAndDelete',
  'deleteOne',
  'deleteMany',
] as const;

const app = express();
app.use(express.json({ limit: '32mb' }));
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

const dashboard = (name: string, sql = 'SELECT 1'): PackObjectSpec => ({
  kind: 'dashboard',
  name,
  spec: { name, tags: ['bakery'], tiles: [tile(sql)] },
});

const search = (name: string, where = 'cold'): PackObjectSpec => ({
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

async function connect(team: string, username: string) {
  await createConnection(team, {
    team: oid(team),
    name: 'own',
    host: 'http://ch:8123',
    username,
    password: 'pw',
  });
}

async function newTeam(name: string) {
  const id = String((await Team.create({ name }))._id);
  await connect(id, name);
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
    const stored = async () => ({
      dashboards: await Dashboard.find({ team: acme }).lean(),
      searches: await SavedSearch.find({ team: acme }).lean(),
      records: await DfePackObject.find({ team: acme }).lean(),
    });
    await push(SET);
    const before = await stored();
    expect(before.searches).toHaveLength(1);
    expect(before.records).toHaveLength(SET.length);

    await push(SET);

    expect(await stored()).toEqual(before);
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

    const watch = async (name: string) =>
      Alert.collection.insertOne({
        team: oid(acme),
        source: 'saved_search',
        savedSearch: oid(
          String((await getSavedSearches(acme)).find(s => s.name === name)?.id),
        ),
      });
    await watch('cold');
    const { insertedId: kept } = await watch('hot');

    expect(await remove()).toEqual([]);

    expect(await Alert.distinct('_id')).toEqual([kept]);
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
    await push(SET, { teams: [ACME, LATE] });
    const late = await newTeam(LATE);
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

    await connect(bare, 'dfe_org_bare');
    await addSource();
    await seedPacks(bare);
    expect(await held(bare)).toEqual(['cold', 'doors', 'ovens']);
  });

  test('a team that lost its connection keeps all it has until it is back', async () => {
    await push(SET);
    await Connection.deleteMany({ team: acme });
    const next = [dashboard('ovens', 'SELECT 2'), dashboard('floors')];

    expect(await push(next, { digest: 'd2' })).toEqual([]);

    expect(await held(acme)).toEqual(['cold', 'doors', 'ovens']);
    expect((await listPacks())[0].applied).toBe(false);

    await connect(acme, ACME);
    await addSource();
    expect(await push(next, { digest: 'd2' })).toEqual([]);
    expect(await held(acme)).toEqual(['floors', 'ovens']);
    expect((await listPacks())[0].applied).toBe(true);
  });

  test('two seeds of a team at once are one, and leave the pack applied', async () => {
    await push(SET, { teams: [ACME, LATE] });
    const late = await newTeam(LATE);
    await addSource();

    await Promise.all([seedPacks(late), seedPacks(late), seedPacks(late)]);

    expect(await held(late)).toEqual(['cold', 'doors', 'ovens']);
    expect((await listPacks())[0].applied).toBe(true);
  });

  test('a search that drops its language follows the pack from then on', async () => {
    const plain = (where: string) => {
      const { whereLanguage: _none, ...spec } = search('cold', where).spec;
      return [{ ...search('cold'), spec }];
    };
    await push([search('cold')]);
    await push(plain('colder'), { digest: 'd2' });

    await push(plain('coldest'), { digest: 'd3' });

    expect(await getSavedSearches(acme)).toMatchObject([
      { name: 'cold', where: 'coldest', whereLanguage: null },
    ]);
  });

  test.each([
    [
      'that never reached the store lets the pack go',
      () => new mongoose.Error('no'),
      200,
    ],
    [
      'answered with an error keeps it held',
      () => new mongoose.mongo.MongoServerError({ message: 'no', code: 50 }),
      409,
    ],
    [
      'left unanswered keeps it held',
      () => new mongoose.mongo.MongoNetworkTimeoutError('no answer'),
      409,
    ],
  ])('a write %s', async (_, fault, status) => {
    const failing = jest
      .spyOn(Dashboard, 'findOneAndUpdate')
      .mockImplementationOnce(() => {
        throw fault();
      });
    expect(await push([dashboard('ovens')])).toHaveLength(1);
    failing.mockRestore();

    const again = await request(app)
      .put('/dfe/packs/bakery')
      .send({ digest: 'd1', teams: [ACME], objects: [dashboard('ovens')] });

    expect(again.status).toBe(status);
  });

  test('a record sent again after a later push leaves the object to the pack', async () => {
    const updateOne = DfePackObject.updateOne.bind(DfePackObject);
    const again: (() => Promise<unknown>)[] = [];
    const sent = jest.spyOn(DfePackObject, 'updateOne');
    sent.mockImplementation((...args) => {
      again.push(async () => updateOne(...args));
      return updateOne(...args);
    });
    await push([dashboard('ovens')]);
    sent.mockRestore();
    await push([dashboard('ovens', 'SELECT 2')], { digest: 'd2' });

    for (const send of again) {
      await send();
    }
    await push([dashboard('ovens', 'SELECT 3')], { digest: 'd3' });

    expect(again.length).toBeGreaterThan(0);
    expect(await sqlOf(acme, 'ovens')).toBe('SELECT 3');
  });

  test('a run whose lease ends as it is renewed writes no more', async () => {
    await push([dashboard('ovens')]);
    const now = performance.now.bind(performance);
    let skew = 0;
    const clock = jest
      .spyOn(performance, 'now')
      .mockImplementation(() => now() + skew);
    const renew = DfePack.findOneAndUpdate.bind(DfePack);
    const renewed = jest.spyOn(DfePack, 'findOneAndUpdate');
    renewed.mockImplementation((...args) => {
      skew += 86_400_000;
      return renew(...args);
    });

    const res = await request(app)
      .put('/dfe/packs/bakery')
      .send({
        digest: 'd2',
        teams: [ACME],
        objects: [dashboard('ovens', 'SELECT 2')],
      });
    renewed.mockRestore();
    clock.mockRestore();

    expect(res.status).toBe(409);
    expect(await sqlOf(acme, 'ovens')).toBe('SELECT 1');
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

  test('a team keeps what the set dropped until it holds what replaces it', async () => {
    await push([dashboard('ovens')]);
    const early = {
      ...search('early'),
      spec: { ...search('early').spec, source: 'deliveries' },
    };

    expect(await push([early], { digest: 'd2' })).toHaveLength(1);

    expect(await held(acme)).toEqual(['ovens']);
  });

  test('a team that cannot be read fails its objects and the next team goes on', async () => {
    const find = jest.spyOn(Source, 'find').mockImplementationOnce(() => {
      throw new Error('the store is away');
    });

    const failed = await push(SET, { teams: [ACME, OTHER] });
    find.mockRestore();

    expect(failed).toEqual(
      SET.map(({ kind, name }) => ({
        team: ACME,
        kind,
        name,
        reason: 'the write failed',
      })),
    );
    expect(await held(other)).toEqual(['cold', 'doors', 'ovens']);
  });

  test('a team on another ClickHouse user’s connection is given nothing', async () => {
    const stale = String((await Team.create({ name: 'dfe_org_stale' }))._id);
    await connect(stale, OTHER);
    await addSource();

    const failed = await push([dashboard('ovens')], {
      teams: ['dfe_org_stale'],
    });

    expect(failed).toEqual([
      {
        team: 'dfe_org_stale',
        kind: 'dashboard',
        name: 'ovens',
        reason:
          'the team holds a connection that is not its own ClickHouse user',
      },
    ]);
    expect(await held(stale)).toEqual([]);
  });

  describe('a link between two of the pack’s dashboards', () => {
    const linked = (name: string, to: string, sql?: string) => {
      const one = tile(sql ?? 'SELECT 1');
      const onClick = {
        type: 'dashboard',
        target: { mode: 'id', id: to },
        whereLanguage: 'sql',
      };
      const config = { ...one.config, onClick };
      return {
        ...dashboard(name),
        spec: { name, tags: [], tiles: [{ ...one, config }] },
      };
    };
    const linkOf = async (name: string) =>
      (await dashboardOf(acme, name)).tiles[0].config.onClick;

    test('opens the team’s copy', async () => {
      // Each names the other, so no order of writing finds both already there.
      const set = [linked('ovens', 'Doors'), linked('doors', 'ovens')];
      expect(await push(set)).toEqual([]);

      const ovens = await dashboardOf(acme, 'ovens');
      const doors = await dashboardOf(acme, 'doors');
      expect(await linkOf('ovens')).toMatchObject({
        target: { id: String(doors._id) },
      });
      expect(await linkOf('doors')).toMatchObject({
        target: { id: String(ovens._id) },
      });
    });

    test('opens the team’s own once a user deletes the copy, and else is reported', async () => {
      await push([linked('ovens', 'doors'), dashboard('doors')]);
      const { _id } = await dashboardOf(acme, 'doors');
      await deleteDashboard(String(_id), oid(acme));
      const next = [linked('ovens', 'doors', 'SELECT 2'), dashboard('doors')];

      expect(await push(next, { digest: 'd2' })).toMatchObject([
        {
          name: 'ovens',
          reason: "the team does not hold the dashboard 'doors'",
        },
      ]);

      const own = { name: 'doors', tiles: [], tags: [] };
      const { _id: ownId } = await createDashboard(oid(acme), own);
      expect(await push(next, { digest: 'd2' })).toEqual([]);
      expect(await linkOf('ovens')).toMatchObject({
        target: { id: String(ownId) },
      });
    });
  });

  test('a pack another run holds is busy, and left as it is', async () => {
    await push(SET);
    await DfePack.updateOne(
      {},
      {
        $set: {
          holder: new mongoose.Types.ObjectId(),
          heldUntil: new Date(Date.now() + 60_000),
        },
      },
    );
    const before = await DfePack.find({}).lean();

    const answers = [
      await request(app)
        .put('/dfe/packs/bakery')
        .send({ digest: 'd2', teams: [], objects: [] }),
      await request(app).delete('/dfe/packs/bakery'),
    ];

    expect(answers.map(({ status }) => status)).toEqual([409, 409]);
    expect(answers[0].body.error).toContain('busy');
    expect(await DfePack.find({}).lean()).toEqual(before);
    expect(await held(acme)).toEqual(['cold', 'doors', 'ovens']);
  });

  const { kind, name, spec } = search('cold');
  const big = { kind, name, spec: { ...spec, pad: Array(1_400_000).fill(1) } };

  test.each<[string, object, number, string]>([
    [
      'one name twice',
      { objects: [dashboard('ovens'), dashboard('ovens', 'SELECT 2')] },
      400,
      'dashboard ovens: in the pack more than once',
    ],
    [
      'more than MongoDB keeps in a document, though its JSON is a fifth of that,',
      { objects: [dashboard('ovens'), big] },
      413,
      'The largest object is search cold, at ',
    ],
    ...['$schema', 'a.b', 'nul\0'].map(
      (key): [string, object, number, string] => [
        `a key ${JSON.stringify(key)} the store refuses`,
        { objects: [{ kind, name, spec: { ...spec, pad: [{ [key]: 1 }] } }] },
        400,
        `search cold: the store takes no key ${JSON.stringify(key)}`,
      ],
    ),
  ])('%s is refused', async (_, body, status, error) => {
    const res = await request(app)
      .put('/dfe/packs/bakery')
      .send({ digest: 'd1', teams: [ACME], ...body });

    expect(res.status).toBe(status);
    expect(res.body.error).toContain(error);
    expect(await held(acme)).toEqual([]);
  });

  describe('at each write of a run', () => {
    const FIRST = [dashboard('ovens'), dashboard('doors'), search('cold')];
    const SECOND = [
      dashboard('ovens', 'SELECT 2'),
      dashboard('floors'),
      search('cold', 'colder'),
    ];
    const put = (digest: string, objects: PackObjectSpec[]) =>
      putPack('bakery', { digest, teams: [ACME, LATE], objects });
    const first = () => put('d1', FIRST);
    const second = () => put('d2', SECOND);
    const drop = () => removePack('bakery');
    const seed = () => seedPacks(acme);
    const wipe = async () => {
      for (const { collection } of [DfePackObject, Dashboard, SavedSearch]) {
        await collection.deleteMany({});
      }
    };
    /** Pushed before the team was there. */
    const unseeded = async () => {
      await first();
      await wipe();
    };

    type Send = () => Promise<unknown>;

    /** Do `work`, handing its nth write and those after it to `act`. */
    async function fromWrite(
      at: number,
      work: Send,
      act: (send: Send, nth: boolean) => Promise<unknown>,
    ) {
      const { prototype } = mongoose.mongo.Collection;
      let writes = 0;
      const unlimited: string[] = [];
      const spies = WRITES.map(method => {
        // eslint-disable-next-line security/detect-object-injection
        const original = prototype[method];
        return jest.spyOn(prototype, method).mockImplementation(function (
          this: { collectionName: string },
          ...args: unknown[]
        ) {
          const limited = args.some(
            arg =>
              typeof arg === 'object' && arg !== null && 'maxTimeMS' in arg,
          );
          // Upstream's own delete of alerts has no limit.
          if (!limited && this.collectionName !== 'alerts') {
            unlimited.push(`${this.collectionName}.${method}`);
          }
          const done = args.at(-1);
          const called = typeof done === 'function';
          const given = called ? args.slice(0, -1) : args;
          const send = async () => Reflect.apply(original, this, given);
          writes += 1;
          const sent = writes < at ? send() : act(send, writes === at);
          if (!called) {
            return sent;
          }
          sent.then(
            answer => done(null, answer),
            err => done(err),
          );
        });
      });
      try {
        const answer = await work().catch(() => 'threw');
        return { answer, reached: writes >= at, unlimited };
      } finally {
        spies.forEach(spy => spy.mockRestore());
      }
    }

    /** What the engine's next pass does for a wanted push or remove. */
    async function pass(wanted: Send) {
      await DfePack.updateMany({}, { $set: { heldUntil: new Date(0) } });
      expect(await wanted()).toEqual([]);
    }

    async function state() {
      const objects = [
        ...(await Dashboard.find({}).lean()),
        ...(await SavedSearch.find({}).lean()),
      ];
      const records = await DfePackObject.find({}).lean();
      const ids = (held: unknown[]) => held.map(String).sort();
      return {
        held: await held(acme),
        updated: JSON.stringify(objects).includes('SELECT 2'),
        // An object with no record is one that no later pass would find.
        recorded: isEqual(
          ids(objects.map(({ _id }) => _id)),
          ids(records.map(({ object }) => object)),
        ),
        applied: (await listPacks()).map(({ applied }) => applied),
      };
    }

    const NOTHING = { held: [], updated: false, recorded: true, applied: [] };
    const AFTER = new Map<Send, Awaited<ReturnType<typeof state>>>([
      [
        first,
        {
          held: ['cold', 'doors', 'ovens'],
          updated: false,
          recorded: true,
          applied: [true],
        },
      ],
      [
        second,
        {
          held: ['cold', 'floors', 'ovens'],
          updated: true,
          recorded: true,
          applied: [true],
        },
      ],
      [drop, NOTHING],
    ]);

    const RUNS: [string, Send | null, Send][] = [
      ['a first push', null, first],
      ['an update', first, second],
      ['a remove', first, drop],
      ['a seed', unseeded, seed],
    ];

    const NEXT: [string, Send][] = [
      ['the first set', first],
      ['the second set', second],
      ['a remove', drop],
    ];

    /** Do `check` for each write of the run, on a pack put back each time. */
    async function each(
      before: Send | null,
      check: (at: number) => Promise<boolean>,
    ) {
      for (let at = 1; ; at++) {
        await before?.();
        if (!(await check(at))) {
          expect(at).toBeGreaterThan(2);
          return;
        }
        await wipe();
        await DfePack.deleteMany({});
      }
    }

    test.each(RUNS)(
      '%s sends every write with a time limit',
      async (_, before, run) => {
        await before?.();

        const { answer, unlimited } = await fromWrite(Infinity, run, send =>
          send(),
        );

        expect(answer).not.toBe('threw');
        expect(unlimited).toEqual([]);
      },
    );

    test.each(RUNS)(
      '%s that stalls holds off a second run, which the next pass does',
      async (_, before, run) => {
        const later = run === second ? drop : second;
        let busy = 0;
        await each(before, async at => {
          let found: unknown;
          let left: unknown;
          const { reached } = await fromWrite(at, run, async (send, nth) => {
            if (nth) {
              found = await state();
              if ((await later()) === null) {
                left = await state();
                busy += 1;
              }
            }
            return send();
          });
          expect({ at, left }).toEqual({ at, left: left && found });
          await pass(later);
          expect({ at, ...(await state()) }).toEqual({
            at,
            ...AFTER.get(later),
          });
          return reached;
        });
        expect(busy).toBeGreaterThan(5);
      },
      120_000,
    );

    test.each(
      RUNS.flatMap(([name, before, run]) =>
        NEXT.flatMap(([then, next]) =>
          [false, true].map(
            landed => [name, landed, then, next, before, run] as const,
          ),
        ),
      ),
    )(
      '%s killed, its write landed %s, is put right by %s',
      (_, landed, _then, next, before, run) =>
        each(before, async at => {
          const { reached } = await fromWrite(at, run, async (send, nth) => {
            if (nth && landed) {
              await send();
            }
            throw new Error('killed');
          });
          await pass(next);
          expect({ at, ...(await state()) }).toEqual({
            at,
            ...AFTER.get(next),
          });
          return reached;
        }),
      120_000,
    );

    test.each(RUNS)(
      '%s with a write sent twice ends as it would have',
      (_, before, run) =>
        each(before, async at => {
          const { answer, reached } = await fromWrite(
            at,
            run,
            async (send, nth) => {
              if (nth) {
                await send();
              }
              return send();
            },
          );
          expect(answer).toEqual(run === seed ? undefined : []);
          const { applied, ...found } = await state();
          const { applied: all, ...after } =
            AFTER.get(run === seed ? first : run) ?? NOTHING;
          expect({ at, ...found }).toEqual({ at, ...after });
          // A seed can't tell its own first send from an unfinished push's mark.
          expect(run === seed || isEqual(applied, all)).toBe(true);
          return reached;
        }),
      120_000,
    );

    test.each(RUNS.slice(0, 2))(
      'a team made during %s has the set after the next pass',
      (_, before, run) =>
        each(before, async at => {
          let late = '';
          const { reached } = await fromWrite(at, run, async (send, nth) => {
            if (nth) {
              late = await newTeam(LATE);
              await addSource();
              await seedPacks(late);
            }
            return send();
          });
          if (late) {
            if (!(await listPacks()).every(({ applied }) => applied)) {
              await pass(run);
            }
            const names = AFTER.get(run)?.held;
            expect({ at, late: await held(late) }).toEqual({ at, late: names });
            await Team.deleteOne({ _id: late });
          }
          return reached;
        }),
      120_000,
    );

    const edit = () =>
      Dashboard.findOneAndUpdate(
        { name: 'ovens' },
        { $set: { name: 'our ovens' } },
      );
    const erase = () => Dashboard.findOneAndDelete({ name: 'ovens' });

    test.each([
      ['an edit', 'an update', edit, second, ['our ovens']],
      ['an edit', 'a remove', edit, drop, ['our ovens']],
      ['a delete', 'an update', erase, second, []],
      ['a delete', 'a remove', erase, drop, []],
    ])(
      '%s by a user during %s is kept',
      (_what, _during, change, run, kept) =>
        each(first, async at => {
          let changed = false;
          const { reached } = await fromWrite(at, run, async (send, nth) => {
            if (nth) {
              changed = (await change()) !== null;
            }
            return send();
          });
          const names = await held(acme);
          expect({ at, kept: names.filter(n => /oven/.test(n)) }).toEqual({
            at,
            kept: changed
              ? kept
              : (AFTER.get(run)?.held ?? []).filter(n => n === 'ovens'),
          });
          return reached;
        }),
      120_000,
    );

    const third = () => put('d3', FIRST);

    test.each<[string, Send | null]>([
      ['goes on where no other run took the pack', null],
      ['stops where a remove took it', drop],
      ['stops where a push took it, finished and let it go', third],
    ])(
      'a run paused past its lease %s',
      (_, taken) =>
        each(first, async at => {
          const now = performance.now.bind(performance);
          let skew = 0;
          const clock = jest
            .spyOn(performance, 'now')
            .mockImplementation(() => now() + skew);
          const { reached } = await fromWrite(at, second, async (send, nth) => {
            const answer = await send();
            if (nth) {
              skew = 86_400_000;
              if (taken) {
                await pass(taken);
              }
            }
            return answer;
          });
          clock.mockRestore();
          let wanted = reached ? (taken ?? second) : second;
          if (wanted === third) {
            // The first write is before it takes the pack, so there it runs after.
            wanted = at === 1 ? second : first;
          }
          expect({ at, ...(await state()) }).toEqual({
            at,
            ...AFTER.get(wanted),
          });
          return reached;
        }),
      120_000,
    );

    test('the last delete of a remove, landing late, leaves a later push its pack', async () => {
      await first();
      const deleteOne = DfePack.deleteOne.bind(DfePack);
      const last = jest.spyOn(DfePack, 'deleteOne');
      let late: Send = async () => undefined;
      last.mockImplementationOnce((...args) => {
        late = async () => deleteOne(...args);
        throw new mongoose.mongo.MongoNetworkTimeoutError('no answer');
      });
      await expect(drop()).rejects.toThrow('no answer');
      last.mockRestore();
      await pass(third);

      await late();

      expect(await state()).toEqual(AFTER.get(first));
    });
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
});
