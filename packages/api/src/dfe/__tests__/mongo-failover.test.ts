/**
 * A primary failover behind one address: pooled connections still reach the
 * demoted primary, which refuses every write, so the app recovers only by
 * rebuilding its client.
 */
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';

import MongoStore from 'connect-mongo';
import session, { type SessionData } from 'express-session';
import mongoose from 'mongoose';

import {
  DEMOTED_REPLY,
  type FakeMongo,
  type Refusal,
  startFakeMongo,
} from '@/dfe/__tests__/fake-mongo';
import {
  dfeShareMongoClient,
  isFailoverError,
  isWriteTimeout,
  watchForFailover,
} from '@/dfe/mongo-failover';
import { connectDB } from '@/models';
import logger from '@/utils/logger';

const mongo = { uri: '' };

jest.mock('@/config', () => ({
  ...jest.requireActual('@/config'),
  get MONGO_URI() {
    return mongo.uri;
  },
}));

const SESSION: SessionData = { cookie: new session.Cookie() };

/** Wait for `event`, or `ms`, leaving no timer behind. */
async function within(event: Promise<unknown>, ms: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise(resolve => {
    timer = setTimeout(resolve, ms);
  });
  await Promise.race([event, timeout]);
  clearTimeout(timer);
}

describe('isFailoverError', () => {
  test.each([
    ['code 50 from a demoted DocumentDB primary', DEMOTED_REPLY, true],
    [
      'the same as a driver error',
      { code: 50, message: DEMOTED_REPLY.errmsg },
      true,
    ],
    ['NotWritablePrimary', { code: 10107, errmsg: 'not primary' }, true],
    ['PrimarySteppedDown', { code: 189 }, true],
    [
      'code 50 from a maxTimeMS expiry',
      { code: 50, errmsg: 'operation exceeded time limit' },
      false,
    ],
    ['a duplicate key', { code: 11000, errmsg: 'E11000 duplicate key' }, false],
    [
      'a network error, which has no code',
      new Error('connection reset'),
      false,
    ],
    [
      'a code that is not a number',
      { code: '50', errmsg: DEMOTED_REPLY.errmsg },
      false,
    ],
    ['null', null, false],
    ['undefined', undefined, false],
    ['a string', 'primary', false],
  ])('%s', (_case, error, expected) => {
    expect(isFailoverError(error)).toBe(expected);
  });
});

describe('isWriteTimeout', () => {
  const timeout = Object.assign(new Error('timed out'), {
    name: 'MongoNetworkTimeoutError',
  });

  test.each([
    ['an insert', 'insert', timeout, true],
    ['a findAndModify', 'findAndModify', timeout, true],
    ['a read, which may only be slow', 'find', timeout, false],
    ['a write reset by the network', 'update', new Error('reset'), false],
    ['no error', 'delete', undefined, false],
  ])('%s', (_case, command, error, expected) => {
    expect(isWriteTimeout(error, command)).toBe(expected);
  });
});

describe('a primary failover', () => {
  let fake: FakeMongo;
  let setSession: (sid: string) => Promise<void>;

  beforeAll(async () => {
    fake = await startFakeMongo();
    mongo.uri = fake.uri;
    // As api-app.ts builds its store, before mongoose connects
    const store = new MongoStore(dfeShareMongoClient({ mongoUrl: mongo.uri }));
    setSession = sid =>
      new Promise<void>((resolve, reject) =>
        store.set(sid, SESSION, err => (err ? reject(err) : resolve())),
      );
    await connectDB({ serverSelectionTimeoutMS: 2000 });
  });

  afterAll(async () => {
    await mongoose.connection.close(true);
    await fake.close();
  });

  test('a write the demoted primary refuses rebuilds the client for every user of it', async () => {
    expect(dfeShareMongoClient({ mongoUrl: mongo.uri })).not.toHaveProperty(
      'mongoUrl',
    );
    const client = mongoose.connection.getClient();
    const notes = mongoose.connection.db.collection('notes');
    await notes.insertOne({ n: 1 });
    await setSession('before');

    fake.demote();
    let rebuilds = 0;
    client.on('open', () => rebuilds++);
    const rebuilt = once(client, 'open');

    const refused = await Promise.allSettled([
      notes.insertOne({ n: 2 }),
      notes.insertOne({ n: 3 }),
    ]);
    expect(refused).toEqual([
      expect.objectContaining({
        reason: expect.objectContaining({ code: 50 }),
      }),
      expect.objectContaining({
        reason: expect.objectContaining({ code: 50 }),
      }),
    ]);

    await within(rebuilt, 3000);
    await expect(notes.insertOne({ n: 4 })).resolves.toMatchObject({
      acknowledged: true,
    });
    await expect(setSession('after')).resolves.toBeUndefined();
    expect(rebuilds).toBe(1);
  });

  test('a write the demoted primary never answers times out and rebuilds the client', async () => {
    await mongoose.disconnect();
    await connectDB({ serverSelectionTimeoutMS: 2000, socketTimeoutMS: 500 });
    const client = mongoose.connection.getClient();
    const notes = mongoose.connection.db.collection('notes');
    await notes.insertOne({ n: 1 });

    fake.demote('silence');
    let rebuilds = 0;
    client.on('open', () => rebuilds++);
    const rebuilt = once(client, 'open');
    await expect(notes.insertOne({ n: 2 })).rejects.toMatchObject({
      name: 'MongoNetworkTimeoutError',
    });

    await within(rebuilt, 3000);
    expect(rebuilds).toBe(1);
    await expect(notes.insertOne({ n: 3 })).resolves.toMatchObject({
      acknowledged: true,
    });
  });

  test.each([
    ['gives writes 10 s on the socket by default', '', 10_000],
    ['takes the timeout MONGO_URI names', '?socketTimeoutMS=3000', 3000],
  ])('%s', async (_case, query, expected) => {
    const base = mongo.uri;
    mongo.uri = `${base}${query}`;
    await mongoose.disconnect();
    await connectDB({ serverSelectionTimeoutMS: 2000 });
    mongo.uri = base;

    const { options } = mongoose.connection.getClient();
    expect(options.socketTimeoutMS).toBe(expected);
  });

  test('the session store follows mongoose to the client a reconnect opens', async () => {
    const before = mongoose.connection.getClient();
    await setSession('first');

    await mongoose.disconnect();
    await connectDB({ serverSelectionTimeoutMS: 2000 });

    expect(mongoose.connection.getClient()).not.toBe(before);
    await expect(setSession('second')).resolves.toBeUndefined();
  });

  test.each<Refusal>(['reply', 'writeErrors'])(
    'a rebuild retries until the new primary takes connections (refused in the %s)',
    async refusal => {
      const failed = jest.spyOn(logger, 'error');
      const connection = await mongoose
        .createConnection(fake.uri, {
          monitorCommands: true,
          serverSelectionTimeoutMS: 300,
        })
        .asPromise();
      const client = connection.getClient();
      watchForFailover(client, { retryDelayMs: 50, maxRetryDelayMs: 50 });
      const notes = connection.db.collection('notes');
      await notes.insertOne({ n: 1 });

      fake.demote(refusal);
      fake.refuse(true);
      const rebuilt = once(client, 'open');
      await expect(notes.insertOne({ n: 2 })).rejects.toMatchObject({
        code: 50,
      });
      await sleep(1000);
      expect(failed).toHaveBeenCalledWith(
        expect.objectContaining({ attempt: 1 }),
        'MongoDB client rebuild failed, retrying',
      );

      fake.refuse(false);
      await within(rebuilt, 3000);
      await expect(notes.insertOne({ n: 3 })).resolves.toMatchObject({
        acknowledged: true,
      });
      failed.mockRestore();
      await connection.close(true);
    },
  );
});
