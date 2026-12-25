/**
 * A Mongo wire-protocol server behind one address, as a Kubernetes service
 * fronts a DocumentDB primary. After `demote()`, every connection already open
 * refuses writes as DocumentDB's gateway does in recovery, and a new connection
 * reaches the new primary.
 */
import net from 'node:net';

import { BSON } from 'mongodb';

const OP_REPLY = 1;
const OP_QUERY = 2004;
const OP_MSG = 2013;
const MORE_TO_COME = 0x2;
const WRITES = new Set(['insert', 'update', 'delete', 'findAndModify']);
const CURSORS = new Set(['find', 'aggregate', 'listIndexes']);

export const DEMOTED_REPLY = {
  ok: 0,
  code: 50,
  codeName: 'ExceededTimeLimit',
  errmsg: 'Exceeded time limit while waiting for a new primary to be elected',
};

const DUPLICATE_KEY_REPLY = {
  ok: 1,
  n: 0,
  writeErrors: [{ index: 0, code: 11000, errmsg: 'E11000 duplicate key' }],
};

export type Refusal = 'reply' | 'writeErrors' | 'silence' | 'silentlyApplied';

export type FakeMongo = {
  uri: string;
  /** The `n` of each document inserted, once each time it was. */
  inserted: number[];
  /** How many times each write command has arrived. */
  received: Map<string, number>;
  /**
   * Leave every open connection on a primary that has stepped down, refusing
   * a write as the whole reply or, per document, in its `writeErrors`, or
   * never answering it, having applied it or not.
   */
  demote(refusal?: Refusal): void;
  /** Drop new connections, as a service with no ready endpoint does. */
  refuse(refusing: boolean): void;
  close(): Promise<void>;
};

function answer(cmd: BSON.Document, refusal?: Refusal): BSON.Document {
  const [name = '', target] = Object.entries(cmd)[0] ?? [];
  if (name === 'hello' || name.toLowerCase() === 'ismaster') {
    // DocumentDB's gateway answers hello as a mongos
    return {
      ismaster: true,
      isWritablePrimary: true,
      helloOk: true,
      msg: 'isdbgrid',
      maxBsonObjectSize: 16 * 1024 * 1024,
      maxMessageSizeBytes: 48_000_000,
      maxWriteBatchSize: 100_000,
      localTime: new Date(),
      logicalSessionTimeoutMinutes: 30,
      minWireVersion: 0,
      maxWireVersion: 13,
      ok: 1,
    };
  }
  if (WRITES.has(name)) {
    // A findAndModify has no writeErrors to report in
    if (refusal === 'reply' || (refusal && name === 'findAndModify'))
      return DEMOTED_REPLY;
    if (refusal === 'writeErrors') {
      const { code, errmsg } = DEMOTED_REPLY;
      return { ok: 1, n: 0, writeErrors: [{ index: 0, code, errmsg }] };
    }
    return { ok: 1, n: 1, nModified: 1 };
  }
  if (CURSORS.has(name)) {
    const ns = `${cmd.$db}.${target}`;
    return { ok: 1, cursor: { id: BSON.Long.ZERO, ns, firstBatch: [] } };
  }
  return { ok: 1 };
}

let lastRequestId = 0;

function frame(opCode: number, responseTo: number, body: Buffer): Buffer {
  const header = Buffer.alloc(16);
  header.writeInt32LE(16 + body.length, 0);
  header.writeInt32LE(++lastRequestId, 4);
  header.writeInt32LE(responseTo, 8);
  header.writeInt32LE(opCode, 12);
  return Buffer.concat([header, body]);
}

function readDocument(msg: Buffer, at: number): BSON.Document {
  return BSON.deserialize(msg.subarray(at, at + msg.readInt32LE(at)));
}

function reply(
  socket: net.Socket,
  msg: Buffer,
  write: (cmd: BSON.Document, applied: boolean) => BSON.Document | undefined,
  refusal?: Refusal,
): void {
  const requestId = msg.readInt32LE(4);
  const opCode = msg.readInt32LE(12);
  if (opCode === OP_QUERY) {
    // The handshake: flags, collection name, skip and limit, then the query
    const query = readDocument(msg, msg.indexOf(0, 20) + 1 + 8);
    const doc = BSON.serialize(answer(query.$query ?? query, refusal));
    // Flags, cursor id and starting point are zero, one document returned
    const prefix = Buffer.alloc(20);
    prefix.writeInt32LE(1, 16);
    socket.write(frame(OP_REPLY, requestId, Buffer.concat([prefix, doc])));
  } else if (opCode === OP_MSG) {
    // The driver sends the command as one kind-0 section after the flags
    const cmd = readDocument(msg, 21);
    if (msg.readUInt32LE(16) & MORE_TO_COME) return;
    const [name = ''] = Object.keys(cmd);
    let written: BSON.Document | undefined;
    if (WRITES.has(name)) {
      const applied = refusal === undefined || refusal === 'silentlyApplied';
      written = write(cmd, applied);
      if (refusal?.startsWith('silen')) return;
    }
    const doc = BSON.serialize(written ?? answer(cmd, refusal));
    socket.write(
      frame(OP_MSG, requestId, Buffer.concat([Buffer.alloc(5), doc])),
    );
  }
}

export async function startFakeMongo(): Promise<FakeMongo> {
  const sockets = new Set<net.Socket>();
  const demoted = new WeakMap<net.Socket, Refusal>();
  let refusing = false;
  const inserted: number[] = [];
  const received = new Map<string, number>();
  const ids = new Set<string>();
  // Transaction numbers are not read, as DocumentDB's gateway reads none
  const write = (cmd: BSON.Document, applied: boolean) => {
    const [name = ''] = Object.keys(cmd);
    received.set(name, (received.get(name) ?? 0) + 1);
    if (!applied) return undefined;
    for (const { _id, n } of cmd.documents ?? []) {
      if (ids.has(String(_id))) return DUPLICATE_KEY_REPLY;
      ids.add(String(_id));
      inserted.push(n);
    }
    if (name !== 'findAndModify') return undefined;
    // Every document asked for is there until it is removed
    const { _id } = cmd.query;
    const value = ids.has(`removed ${_id}`) ? null : { _id };
    if (cmd.remove) ids.add(`removed ${_id}`);
    return { ok: 1, value };
  };

  const server = net.createServer(socket => {
    if (refusing) {
      socket.destroy();
      return;
    }
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy());
    let pending = Buffer.alloc(0);
    socket.on('data', chunk => {
      pending = Buffer.concat([pending, chunk]);
      while (pending.length >= 4 && pending.length >= pending.readInt32LE(0)) {
        const length = pending.readInt32LE(0);
        const msg = pending.subarray(0, length);
        reply(socket, msg, write, demoted.get(socket));
        pending = pending.subarray(length);
      }
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('the fake Mongo server has no TCP port');
  }

  return {
    uri: `mongodb://127.0.0.1:${address.port}/failover-test`,
    inserted,
    received,
    demote(refusal = 'reply') {
      for (const socket of sockets) demoted.set(socket, refusal);
    },
    refuse(value) {
      refusing = value;
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise(resolve => server.close(resolve));
    },
  };
}
