/**
 * A primary failover behind one address: pooled connections still reach the
 * demoted primary, which refuses every write, so the app recovers only by
 * dropping them.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import MongoStore from 'connect-mongo';
import session, { type SessionData } from 'express-session';
import mongoose, { type ConnectOptions } from 'mongoose';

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
} from '@/dfe/mongo-failover';
import { connectDB } from '@/models';

const mongo = { uri: '' };

jest.mock('@/config', () => ({
  ...jest.requireActual('@/config'),
  get MONGO_URI() {
    return mongo.uri;
  },
}));

const SESSION: SessionData = { cookie: new session.Cookie() };

// A disconnect fails the indexes still being made.
const OPTIONS = { serverSelectionTimeoutMS: 2000, autoIndex: false };

const range = (from: number, count: number) =>
  Array.from({ length: count }, (_, i) => from + i);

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
    await connectDB(OPTIONS);
    // The store has made its index once it takes a session
    await setSession('ready');
  });

  afterAll(async () => {
    await mongoose.connection.close(true);
    await fake.close();
  });

  /** A client of its own, whose last reset doesn't hold up the next. */
  const reconnect = async (options: ConnectOptions = {}) => {
    await mongoose.disconnect();
    await connectDB({ ...OPTIONS, socketTimeoutMS: 500, ...options });
    fake.inserted.length = 0;
    fake.received.clear();
    return mongoose.connection.db.collection('notes');
  };

  test.each<Refusal>(['reply', 'silence'])(
    'the writes in flight are each applied once on the new primary (%s)',
    async refusal => {
      expect(dfeShareMongoClient({ mongoUrl: mongo.uri })).not.toHaveProperty(
        'mongoUrl',
      );
      const notes = await reconnect();
      await Promise.all(range(0, 5).map(n => notes.insertOne({ n })));
      await setSession('before');

      fake.demote(refusal);
      const inFlight = range(5, 3).map(n => notes.insertOne({ n }));
      await sleep(300);
      inFlight.push(...range(8, 3).map(n => notes.insertOne({ n })));
      await expect(Promise.all(inFlight)).resolves.toHaveLength(6);

      await notes.insertOne({ n: 11 });
      await expect(setSession('after')).resolves.toBeUndefined();
      expect(fake.inserted.sort((a, b) => a - b)).toEqual(range(0, 12));
    },
  );

  test('a write applied and never answered is sent again', async () => {
    const notes = await reconnect();
    // Two at once, so the pool has a connection for each write below
    await Promise.all([notes.insertOne({ n: 0 }), notes.insertOne({ n: 1 })]);

    fake.demote('silentlyApplied');
    const [insert, update] = await Promise.allSettled([
      notes.insertOne({ n: 2 }),
      notes.updateOne({ n: 0 }, { $set: { read: true } }),
    ]);
    expect(insert).toMatchObject({ reason: { code: 11000 } });
    expect(update.status).toBe('fulfilled');
    expect(fake.inserted).toHaveLength(3);
    expect(fake.received.get('update')).toBe(2);
  });

  test('the API makes no update that changes a document again when sent twice', () => {
    const src = join(__dirname, '../..');
    const files = readdirSync(src, { recursive: true, encoding: 'utf-8' })
      .filter(file => /\.ts$/.test(file) && !/__tests__|\.test\./.test(file))
      // Its $push is in aggregations, which write nothing
      .filter(file => file !== join('controllers', 'alertHistory.ts'));
    expect(files.length).toBeGreaterThan(100);
    expect(
      files.filter(file => {
        // eslint-disable-next-line security/detect-non-literal-fs-filename
        const source = readFileSync(join(src, file), 'utf-8');
        return /\$(?:inc|mul|push|pop|bit)\b/.test(source);
      }),
    ).toEqual([]);
  });

  test('a write waiting for a connection goes to the new primary', async () => {
    const notes = await reconnect({ maxPoolSize: 1 });
    await notes.insertOne({ n: 0 });

    fake.demote('silence');
    await expect(
      Promise.all(range(1, 4).map(n => notes.insertOne({ n }))),
    ).resolves.toHaveLength(4);
    expect(fake.inserted.sort((a, b) => a - b)).toEqual(range(0, 5));
  });

  test('a write to many documents is an error and is sent once', async () => {
    const notes = await reconnect();
    await notes.insertOne({ n: 0 });

    fake.demote('silentlyApplied');
    await expect(
      notes.updateMany({ n: 0 }, { $inc: { times: 1 } }),
    ).rejects.toMatchObject({ name: 'MongoNetworkTimeoutError' });
    expect(fake.received.get('update')).toBe(1);

    await expect(notes.insertOne({ n: 1 })).resolves.toMatchObject({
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
    await connectDB(OPTIONS);
    mongo.uri = base;

    const { options } = mongoose.connection.getClient();
    expect(options.socketTimeoutMS).toBe(expected);
  });

  test('the session store follows mongoose to the client a reconnect opens', async () => {
    const before = mongoose.connection.getClient();
    await setSession('first');

    await mongoose.disconnect();
    await connectDB(OPTIONS);

    expect(mongoose.connection.getClient()).not.toBe(before);
    await expect(setSession('second')).resolves.toBeUndefined();
  });

  test.each<Refusal>(['reply', 'writeErrors'])(
    'writes work once the new primary takes connections (refused in the %s)',
    async refusal => {
      const notes = await reconnect({ serverSelectionTimeoutMS: 300 });
      await notes.insertOne({ n: 1 });

      fake.demote(refusal);
      fake.refuse(true);
      await expect(notes.insertOne({ n: 2 })).rejects.toThrow();
      await sleep(1000);

      fake.refuse(false);
      await sleep(1000);
      await expect(notes.insertOne({ n: 3 })).resolves.toMatchObject({
        acknowledged: true,
      });
      expect(fake.inserted).toEqual([1, 3]);
    },
  );
});
