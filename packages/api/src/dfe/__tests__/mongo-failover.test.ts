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

/** What in `source` changes a document again when its write is sent twice. */
function repeatedChanges(source: string): string[] {
  const code = source.replace(/^\s*(?:\/\/|\*).*$/gm, '');
  // An accumulator is under the field it fills, one level inside $group
  const updates = code.replace(/\b(?!update\b)\w+: \{\s*\$push: (?=[{'])/g, '');
  const operators =
    updates.match(/\$(?:inc|mul|push|pop|bit|currentDate)\b/g) ?? [];
  const appends = [...code.matchAll(/\b(\w+)[?.][\w?.]*\.push\(/g)]
    .filter(([, name]) => code.includes(`${name}.save(`))
    .map(([append]) => append);
  return [...operators, ...appends];
}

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

  test.each<Refusal>(['reply', 'silence'])(
    'a findOneAndUpdate and a findOneAndDelete in flight are sent again (%s)',
    async refusal => {
      const notes = await reconnect();
      await Promise.all([notes.insertOne({ n: 0 }), notes.insertOne({ n: 1 })]);

      const updated = { _id: new mongoose.mongo.ObjectId() };
      const removed = { _id: new mongoose.mongo.ObjectId() };
      fake.demote(refusal);
      const both = await Promise.all([
        notes.findOneAndUpdate(updated, { $set: { read: true } }),
        notes.findOneAndDelete(removed),
      ]);
      expect(both.map(({ value }) => value)).toEqual([updated, removed]);
      expect(fake.received.get('findAndModify')).toBe(4);
    },
  );

  test('a findOneAndDelete applied and never answered finds nothing the second time', async () => {
    const notes = await reconnect();
    await notes.insertOne({ n: 0 });

    fake.demote('silentlyApplied');
    await expect(
      notes.findOneAndDelete({ _id: new mongoose.mongo.ObjectId() }),
    ).resolves.toMatchObject({ value: null });
  });

  test('no update in the API counts or appends, as one sent twice would do it twice', () => {
    const src = join(__dirname, '../..');
    const files = readdirSync(src, {
      recursive: true,
      encoding: 'utf-8',
    }).filter(file => /\.ts$/.test(file) && !/__tests__|\.test\./.test(file));
    expect(files.length).toBeGreaterThan(100);
    const found = files.flatMap(file => {
      // eslint-disable-next-line security/detect-non-literal-fs-filename
      const source = readFileSync(join(src, file), 'utf-8');
      return repeatedChanges(source).map(change => `${file}: ${change}`);
    });
    expect(found).toEqual([]);
  });

  test.each([
    ['a counter', '{ $inc: { hits: 1 } }', ['$inc']],
    [
      'the time on the server',
      '{ $currentDate: { at: true } }',
      ['$currentDate'],
    ],
    ['an append', "{ $push: { tags: 'a' } }", ['$push']],
    ['a bulk append', "update: { $push: { tags: 'a' } }", ['$push']],
    [
      'an append to a loaded document',
      'team.tags.push(1);\nteam.save()',
      ['team.tags.push('],
    ],
    [
      'an aggregation',
      "$group: {\n _id: '$a',\n all: {\n $push: { b: '$b' } } }",
      [],
    ],
    ['an array of its own', 'names.push(1); team.save()', []],
  ])('the scan reads %s', (_case, source, expected) => {
    expect(repeatedChanges(source)).toEqual(expected);
  });

  test('a write waiting for a connection goes to the new primary', async () => {
    const notes = await reconnect({ maxPoolSize: 1 });
    await notes.insertOne({ n: 0 });

    fake.demote('reply');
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
    ['gives writes 10 s on the socket by default', '', 10_000, 30_000],
    [
      'takes the timeouts MONGO_URI names',
      '?socketTimeoutMS=3000&waitQueueTimeoutMS=4000',
      3000,
      4000,
    ],
  ])('%s', async (_case, query, expected, queue) => {
    const base = mongo.uri;
    mongo.uri = `${base}${query}`;
    await mongoose.disconnect();
    await connectDB(OPTIONS);
    mongo.uri = base;

    const { options } = mongoose.connection.getClient();
    expect(options.socketTimeoutMS).toBe(expected);
    expect(options.waitQueueTimeoutMS).toBe(queue);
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
