/**
 * One MongoClient per process, whose connections are dropped when a failover
 * leaves them on the demoted primary. DocumentDB's gateway there holds a write
 * and then refuses it with code 50, and the driver keeps its pool for both, so
 * writes fail.
 */
import type MongoStore from 'connect-mongo';
import mongoose, { type ConnectOptions, type Mongoose } from 'mongoose';

import { mongoFailoverResets } from '@/dfe/observability/metrics';
import { getCounter } from '@/utils/instrumentation';
import logger from '@/utils/logger';

type MongoClient = ReturnType<mongoose.Connection['getClient']>;
type StoreOptions = ConstructorParameters<typeof MongoStore>[0];
type StoreClient = StoreOptions['clientPromise'];

/** The driver's connection pools, which its types leave out. */
type WithPools = {
  topology?: { s: { servers: Map<string, { s: { pool: Pool } }> } };
};
type Pool = {
  clear(options: { interruptInUseConnections: boolean }): void;
  ready(): void;
};

const EXCEEDED_TIME_LIMIT = 50;
// NotWritablePrimary, NotPrimaryNoSecondaryOk, LegacyNotPrimary,
// NotPrimaryOrSecondary, PrimarySteppedDown, InterruptedDueToReplStateChange
const NOT_PRIMARY_CODES = new Set([10107, 13435, 10058, 13436, 189, 11602]);
// The demoted gateway holds a write for about 2 minutes before its refusal, so
// the socket times out first. A `socketTimeoutMS` in MONGO_URI replaces this.
export const SOCKET_TIMEOUT_MS = 10_000;
// As long as the driver looks for a server, where its default waits for ever. A
// `waitQueueTimeoutMS` in MONGO_URI replaces this.
export const WAIT_QUEUE_TIMEOUT_MS = 30_000;
const WRITE_COMMANDS = new Set(['insert', 'update', 'delete', 'findAndModify']);
const MIN_RESET_INTERVAL_MS = 5000;

const failoverResets = getCounter('hyperdx.mongodb.failover_resets', {
  description:
    'Count of MongoDB connection resets after a write reached a demoted primary, labeled by error code.',
});

// Started at zero, so the first reset shows in a rate.
for (const code of [EXCEEDED_TIME_LIMIT, ...NOT_PRIMARY_CODES, 'timeout'])
  mongoFailoverResets.inc({ code }, 0);

const watched = new WeakSet<MongoClient>();

/** Whether a server error means this connection reaches a primary no longer. */
export function isFailoverError(error: unknown): error is { code: number } {
  if (typeof error !== 'object' || error === null) return false;
  const code = 'code' in error ? error.code : undefined;
  if (typeof code !== 'number') return false;
  if (NOT_PRIMARY_CODES.has(code)) return true;
  // Code 50 is also a plain maxTimeMS expiry, which a new client does not fix
  const text =
    ('errmsg' in error && error.errmsg) ||
    ('message' in error && error.message);
  return (
    code === EXCEEDED_TIME_LIMIT &&
    typeof text === 'string' &&
    /primary/i.test(text)
  );
}

/** Whether a write got no answer from the server within the socket timeout. */
export function isWriteTimeout(error: unknown, command: string): boolean {
  return (
    WRITE_COMMANDS.has(command) &&
    error instanceof Error &&
    error.name === 'MongoNetworkTimeoutError'
  );
}

/**
 * Drop every connection of `client`. The driver sends each write to one document
 * that was on one, or waiting for one, once more on a new connection. DocumentDB
 * reads no transaction number, so it can apply one twice, and an update has to
 * leave the same document when it does.
 */
function dropConnections(client: MongoClient): void {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
  const { topology } = client as unknown as WithPools;
  for (const { s } of topology?.s.servers.values() ?? []) {
    s.pool.clear({ interruptInUseConnections: true });
    s.pool.ready();
  }
}

/**
 * Drop the connections of `client` on the first command a demoted primary
 * refuses. Needs a client created with `monitorCommands: true`.
 */
export function watchForFailover(client: MongoClient | undefined): void {
  if (client === undefined || watched.has(client)) return;
  watched.add(client);
  let lastResetAt = -Infinity;

  const trigger = (error: unknown, command: string) => {
    let code: string;
    if (isFailoverError(error)) code = String(error.code);
    else if (isWriteTimeout(error, command)) code = 'timeout';
    else return;
    // A refused write was not applied, and the driver retries one so labelled.
    if (error instanceof mongoose.mongo.MongoError)
      error.addErrorLabel('RetryableWriteError');
    if (Date.now() - lastResetAt < MIN_RESET_INTERVAL_MS) return;
    lastResetAt = Date.now();
    failoverResets.add(1, { code });
    mongoFailoverResets.inc({ code });
    logger.warn(
      { code, command },
      'MongoDB write refused or unanswered, dropping the connections',
    );
    // The driver retries no write that fails on a connection already dropped.
    process.nextTick(dropConnections, client);
  };

  client.on('commandFailed', event =>
    trigger(event.failure, event.commandName),
  );
  // A write the server takes per document reports the refusal in writeErrors
  client.on('commandSucceeded', event => {
    const reply: unknown = event.reply;
    if (typeof reply !== 'object' || reply === null) return;
    const writeErrors = 'writeErrors' in reply ? reply.writeErrors : undefined;
    if (!Array.isArray(writeErrors)) return;
    const refusal = writeErrors.find(isFailoverError);
    if (refusal !== undefined) trigger(refusal, event.commandName);
  });
}

/** `mongoose.connect`, with every command reported to the failover watch. */
export async function dfeConnect(
  uri: string,
  options?: ConnectOptions,
): Promise<Mongoose> {
  const socketTimeout = /[?&]socketTimeoutMS=/i.test(uri)
    ? {}
    : { socketTimeoutMS: SOCKET_TIMEOUT_MS };
  const queueTimeout = /[?&]waitQueueTimeoutMS=/i.test(uri)
    ? {}
    : { waitQueueTimeoutMS: WAIT_QUEUE_TIMEOUT_MS };
  const connected = await mongoose.connect(uri, {
    ...socketTimeout,
    ...queueTimeout,
    ...options,
    monitorCommands: true,
  });
  watchForFailover(connected.connection.getClient());
  return connected;
}

function connected(): Promise<void> {
  const { connection } = mongoose;
  if (connection.readyState === mongoose.ConnectionStates.connected) {
    return Promise.resolve();
  }
  return new Promise(resolve => connection.once('connected', () => resolve()));
}

/**
 * connect-mongo options that go through mongoose's connection in place of a
 * second pool. Mongoose's collections follow the connection to whichever
 * client it holds, after a reconnect.
 */
export function dfeShareMongoClient(options: StoreOptions): StoreOptions {
  const { mongoUrl: _ownClient, ...shared } = options;
  const viaMongoose = {
    db: () => ({
      collection: (name: string) => mongoose.connection.collection(name),
    }),
    // The connection belongs to mongoose, so the store never closes it
    close: async () => {},
  };
  const client = connected().then(() => viaMongoose);
  // connect-mongo calls only db().collection() and close() on its client,
  // though its types name the api's mongodb 6 MongoClient
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion
  return { ...shared, clientPromise: client as unknown as StoreClient };
}
