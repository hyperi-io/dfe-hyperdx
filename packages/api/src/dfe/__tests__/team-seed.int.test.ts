/**
 * The seed claim's settled mark, and the first-login race it closes, against a
 * real store (`yarn ci:int`). CI runs this file on DocumentDB as well
 * (.github/workflows/dfe-documentdb.yml).
 *
 * The engine is the only stub: its connection read answers from `global.fetch`.
 */
/* eslint-disable @typescript-eslint/no-unsafe-type-assertion --
 * Reading jest.Mock off the global fetch asserts a narrower type than the real one.
 */

jest.mock('@/dfe/config', () => ({
  __esModule: true,
  ...jest.requireActual('@/dfe/config'),
  DFE_AUTH_MODE: 'oidc-proxy',
  DFE_ENGINE_JWKS_URL: 'http://engine.test:8000/.well-known/jwks.json',
}));

import { setTimeout as delay } from 'node:timers/promises';

import mongoose from 'mongoose';

import * as config from '@/config';
import { getSavedSearches } from '@/controllers/savedSearch';
import { getSources } from '@/controllers/sources';
import { dropTestStore } from '@/dfe/__tests__/dropTestStore';
import { seedFields } from '@/dfe/__tests__/engineMaterial';
import { sendNextTwice } from '@/dfe/__tests__/sendTwice';
import { putPack } from '@/dfe/controllers/dfe-packs';
import { upsertEverywhere } from '@/dfe/controllers/dfe-sources';
import {
  clearTeamSeedCache,
  ensureOrgConnection,
} from '@/dfe/controllers/org-connection';
import DfeTeamSeed, {
  awaitTeamSeed,
  claimTeamSeed,
  settleTeamSeed,
} from '@/dfe/models/team-seed';
import Team from '@/models/team';

// These tests race on purpose, and a retry would pass a race that was lost.
jest.retryTimes(0);

const ORG = 'dfe_org_acme';

const material = {
  name: 'acme',
  host: 'http://ch:8123',
  username: ORG,
  password: 'pw',
  ...seedFields(false),
};

// Slow enough that every request reaches the store while the first is still seeding.
const ENGINE_DELAY_MS = 300;

async function takeClaim(team: string, leaseMs: number) {
  const claim = await claimTeamSeed(team, leaseMs);
  if (claim === null) {
    throw new Error('another attempt holds the claim');
  }
  return claim;
}

describe('the team seed claim against a real store', () => {
  beforeAll(async () => {
    if (!config.IS_CI || config.MONGO_URI == null) {
      throw new Error('needs NODE_ENV=test and a disposable MONGO_URI');
    }
    await mongoose.connect(config.MONGO_URI);
    await DfeTeamSeed.init();
  });

  afterEach(async () => {
    clearTeamSeedCache();
    await Promise.all(
      Object.values(mongoose.connection.collections).map(collection =>
        collection.deleteMany({}),
      ),
    );
  });

  afterAll(async () => {
    await dropTestStore();
  });

  test('every first-login request on a new team answers only once the registered sources and packs are on it', async () => {
    // Registered before the team exists, so only the team's seed can put it there.
    await upsertEverywhere('filebeat', {
      kind: 'log',
      from: { databaseName: 'dfe', tableName: 'filebeat' },
      timestampValueExpression: '_timestamp',
    });
    await putPack('bakery', {
      digest: 'd1',
      teams: [ORG],
      objects: [
        {
          kind: 'search',
          name: 'cold',
          spec: {
            name: 'cold',
            select: '',
            source: 'filebeat',
            where: 'cold',
            whereLanguage: 'lucene',
          },
        },
      ],
    });
    const team = String((await Team.create({ name: ORG }))._id);
    (global.fetch as jest.Mock).mockImplementation(async () => {
      await delay(ENGINE_DELAY_MS);
      return { ok: true, status: 200, json: async () => material };
    });

    const seen = await Promise.all(
      [1, 2, 3].map(async () => {
        const outcome = await ensureOrgConnection('tok', team, ORG);
        const sources = await getSources(team);
        const searches = await getSavedSearches(team);
        return {
          outcome,
          names: sources.map(s => s.name).sort(),
          searches: searches.map(s => s.name),
        };
      }),
    );

    expect(seen.map(s => s.outcome).sort()).toEqual([
      'present',
      'present',
      'seeded',
    ]);
    for (const { names, searches } of seen) {
      expect(names).toEqual(['filebeat', 'hunts', 'main']);
      expect(searches).toEqual(['cold']);
    }
  });

  test('a team with no claim, or a lapsed one, has nothing to wait for', async () => {
    const team = String(new mongoose.Types.ObjectId());
    expect(await awaitTeamSeed(team, 30_000)).toBe('idle');

    await claimTeamSeed(team, 30_000);
    await DfeTeamSeed.updateOne({ team }, { $set: { claimedAt: new Date(0) } });
    expect(await awaitTeamSeed(team, 30_000)).toBe('idle');
  });

  test('a first or lapsed claim sent twice is still held by its attempt', async () => {
    const team = String(new mongoose.Types.ObjectId());
    sendNextTwice(DfeTeamSeed, 'insertOne');
    expect(await claimTeamSeed(team, 30_000)).not.toBeNull();
    expect(await claimTeamSeed(team, 30_000)).toBeNull();

    await DfeTeamSeed.updateOne({ team }, { $set: { claimedAt: new Date(0) } });
    sendNextTwice(DfeTeamSeed, 'updateOne');
    expect(await claimTeamSeed(team, 30_000)).not.toBeNull();
    expect(await claimTeamSeed(team, 30_000)).toBeNull();
  });

  test('a waiter returns once the claim holder settles', async () => {
    const team = String(new mongoose.Types.ObjectId());
    const claim = await takeClaim(team, 30_000);

    const [wait] = await Promise.all([
      awaitTeamSeed(team, 30_000),
      delay(ENGINE_DELAY_MS).then(() => settleTeamSeed(team, claim)),
    ]);

    expect(wait).toBe('settled');
  });

  test('an attempt that outran its lease does not settle the one that took over', async () => {
    const team = String(new mongoose.Types.ObjectId());
    const leaseMs = 500;
    const lapsed = await takeClaim(team, leaseMs);
    await DfeTeamSeed.updateOne({ team }, { $set: { claimedAt: new Date(0) } });
    await takeClaim(team, leaseMs);

    await settleTeamSeed(team, lapsed);

    expect(await awaitTeamSeed(team, leaseMs)).toBe('timeout');
  });

  test('a claim that lapses unsettled ends the wait as a timeout', async () => {
    const team = String(new mongoose.Types.ObjectId());
    const leaseMs = 500;
    expect(await claimTeamSeed(team, leaseMs)).not.toBeNull();

    const started = Date.now();
    expect(await awaitTeamSeed(team, leaseMs)).toBe('timeout');
    expect(Date.now() - started).toBeLessThan(leaseMs + 1_000);
  });

  test('a claim taken again after an earlier attempt settled is in flight again', async () => {
    const team = String(new mongoose.Types.ObjectId());
    const leaseMs = 500;
    await settleTeamSeed(team, await takeClaim(team, leaseMs));
    expect(await awaitTeamSeed(team, leaseMs)).toBe('idle');

    await DfeTeamSeed.updateOne({ team }, { $set: { claimedAt: new Date(0) } });
    expect(await claimTeamSeed(team, leaseMs)).not.toBeNull();

    expect(await awaitTeamSeed(team, leaseMs)).toBe('timeout');
  });
});
