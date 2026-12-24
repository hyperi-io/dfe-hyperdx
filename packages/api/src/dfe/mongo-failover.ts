/**
 * One MongoClient per process, rebuilt when a failover leaves its pool on the
 * demoted primary. DocumentDB's gateway there holds a write and then refuses it
 * with code 50, and the driver keeps its pool for both, so writes fail.
 */
import type MongoStore from 'connect-mongo';
import mongoose, { type ConnectOptions, type Mongoose } from 'mongoose';

import { mongoFailoverResets } from '@/dfe/observability/metrics';
import { getCounter } from '@/utils/instrumentation';
import logger from '@/utils/logger';

type MongoClient = ReturnType<mongoose.Connection['getClient']>;
type StoreOptions = ConstructorParameters<typeof MongoStore>[0];
type StoreClient = StoreOptions['clientPromise'];

export type FailoverOptions = {
  /** Least time between rebuilds, counted from the end of the last one. */
  minIntervalMs?: number;
  retryDelayMs?: number;
  maxRetryDelayMs?: number;
};

const EXCEEDED_TIME_LIMIT = 50;
// NotWritablePrimary, NotPrimaryNoSecondaryOk, LegacyNotPrimary,
// NotPrimaryOrSecondary, PrimarySteppedDown, InterruptedDueToReplStateChange
const NOT_PRIMARY_CODES = new Set([10107, 13435, 10058, 13436, 189, 11602]);
// The demoted gateway holds a write for about 2 minutes before its refusal, so
// the socket times out first. A `socketTimeoutMS` in MONGO_URI replaces this.
const SOCKET_TIMEOUT_MS = 10_000;
const WRITE_COMMANDS = new Set(['insert', 'update', 'delete', 'findAndModify']);

const failoverResets = getCounter('hyperdx.mongodb.failover_resets', {
  description:
    'Count of MongoDB client rebuilds after a write reached a demoted primary, labeled by error code.',
});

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

async function rebuild(client: MongoClient, options: FailoverOptions) {
  const retryDelayMs = options.retryDelayMs ?? 1000;
  const maxRetryDelayMs = options.maxRetryDelayMs ?? 30_000;
  const started = Date.now();
  await client.close(true).catch((err: unknown) => {
    logger.warn({ err }, 'MongoDB client close failed during rebuild');
  });
  // A closed client never connects on its own, so keep trying
  for (let attempt = 1; ; attempt++) {
    try {
      await client.connect();
      logger.info(
        { attempt, elapsedMs: Date.now() - started },
        'MongoDB client rebuilt',
      );
      return;
    } catch (err) {
      const retryInMs = Math.min(
        retryDelayMs * 2 ** (attempt - 1),
        maxRetryDelayMs,
      );
      logger.error(
        { err, attempt, retryInMs },
        'MongoDB client rebuild failed, retrying',
      );
      await new Promise(resolve => setTimeout(resolve, retryInMs));
    }
  }
}

/**
 * Rebuild `client` on the first command a demoted primary refuses, one
 * rebuild at a time. Needs a client created with `monitorCommands: true`.
 */
export function watchForFailover(
  client: MongoClient | undefined,
  options: FailoverOptions = {},
): void {
  if (client === undefined || watched.has(client)) return;
  watched.add(client);
  const minIntervalMs = options.minIntervalMs ?? 5000;
  let rebuilding = false;
  let lastRebuiltAt = -Infinity;

  const trigger = (error: unknown, command: string) => {
    let code: string;
    if (isFailoverError(error)) code = String(error.code);
    else if (isWriteTimeout(error, command)) code = 'timeout';
    else return;
    if (rebuilding || Date.now() - lastRebuiltAt < minIntervalMs) return;
    rebuilding = true;
    failoverResets.add(1, { code });
    mongoFailoverResets.inc({ code });
    logger.warn(
      { code, command },
      'MongoDB write refused or unanswered, rebuilding the client',
    );
    void rebuild(client, options).finally(() => {
      rebuilding = false;
      lastRebuiltAt = Date.now();
    });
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
  const connected = await mongoose.connect(uri, {
    ...socketTimeout,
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
 * client it holds, after a failover rebuild or a reconnect.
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
