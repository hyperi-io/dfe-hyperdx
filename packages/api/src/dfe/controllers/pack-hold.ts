// The lease on an installed pack, which one run at a time writes its objects under.
//
// This is a NEW file - it does not modify any upstream HyperDX files.

import mongoose, { type FilterQuery, type UpdateQuery } from 'mongoose';

import DfePack, { type IDfePack } from '@/dfe/models/dfe-pack';
import { SOCKET_TIMEOUT_MS, WAIT_QUEUE_TIMEOUT_MS } from '@/dfe/mongo-failover';
import logger from '@/utils/logger';

/** What each write to a pack is sent with. */
export const WRITE_LIMITS = { maxTimeMS: 10_000 };

/**
 * The most that one write takes by the client's own limits: two sends, each with a
 * server and a connection to wait for, and the store's time on the last. A limit of 0
 * in MONGO_URI is none at all, so the engine's own is counted.
 */
function writeMs(): number {
  const { serverSelectionTimeoutMS, waitQueueTimeoutMS, socketTimeoutMS } =
    mongoose.connection.getClient().options;
  const send =
    serverSelectionTimeoutMS +
    (waitQueueTimeoutMS || WAIT_QUEUE_TIMEOUT_MS) +
    (socketTimeoutMS || SOCKET_TIMEOUT_MS);
  return 2 * send + WRITE_LIMITS.maxTimeMS;
}

/** The store's own clock, which every replica judges a lease by. */
async function storeTime(): Promise<number> {
  const client = mongoose.connection.getClient();
  const { localTime } = await client.db().command({ hello: 1 });
  return Number(localTime);
}

/** Whether a failed write may still land: one the store answered can be the driver's second send. */
const mayStillLand = (err: unknown) => err instanceof mongoose.mongo.MongoError;

/** Thrown before a write by a run that no longer has the pack. */
export class LostPackError extends Error {}

/** One run's hold on a pack. */
export class PackHold {
  readonly id = new mongoose.Types.ObjectId();
  // On this process's steady clock, read before the store's and so never late.
  private until = -Infinity;
  private unsettled = false;

  constructor(readonly pack: string) {}

  /** Write the lease on the pack, with `update`. Null where it is not one of `whose`. */
  private async lease(
    whose: (now: Date) => FilterQuery<IDfePack>,
    update: UpdateQuery<IDfePack> = {},
  ): Promise<IDfePack | null> {
    const asked = performance.now();
    const now = await storeTime();
    const leaseMs = 2 * writeMs();
    const heldUntil = new Date(now + leaseMs);
    const doc = await DfePack.findOneAndUpdate(
      { ...whose(new Date(now)), name: { $eq: this.pack } },
      { ...update, $set: { ...update.$set, holder: this.id, heldUntil } },
      { ...WRITE_LIMITS, new: true },
    ).lean();
    this.until = doc ? asked + leaseMs : -Infinity;
    return doc;
  }

  /**
   * Extend the lease while this run's id is on the pack. Another run that took the
   * pack wrote its own there and cleared it at its end, so neither gives it back.
   */
  private async renew(): Promise<void> {
    let renewed: IDfePack | null = null;
    try {
      renewed = await this.lease(() => ({ holder: this.id }));
    } catch (err) {
      logger.warn({ err, pack: this.pack }, 'DFE: pack lease not extended');
    }
    if (!renewed) {
      throw new LostPackError(`the run lost the pack ${this.pack}`);
    }
  }

  /** Send one write, with time left on the lease for it to be sent twice. */
  async write<T>(send: () => Promise<T>): Promise<T> {
    const isShort = () => this.until - performance.now() <= writeMs();
    if (isShort()) {
      await this.renew();
      if (isShort()) {
        throw new LostPackError(`the pack ${this.pack} took too long to renew`);
      }
    }
    try {
      return await send();
    } catch (err) {
      this.unsettled ||= mayStillLand(err);
      throw err;
    }
  }

  /**
   * Take the pack with `update`, do `work` and let the pack go. Null while another
   * run has it, with nothing written.
   */
  async during<T>(
    update: UpdateQuery<IDfePack>,
    work: (pack: IDfePack) => Promise<T>,
  ): Promise<T | null> {
    const free = (now: Date) => ({
      // Its own id is there where the driver sent this twice.
      $or: [
        { holder: this.id },
        { heldUntil: { $lt: now } },
        { heldUntil: null },
      ],
    });
    const pack = await this.lease(free, update);
    if (!pack) {
      return null;
    }
    try {
      return await work(pack);
    } catch (err) {
      if (err instanceof LostPackError) {
        logger.warn({ err }, 'DFE: pack run stopped');
        return null;
      }
      throw err;
    } finally {
      await this.release();
    }
  }

  /** Let the pack go, unless a failed write may still land and the lease has to outlast it. */
  private async release(): Promise<void> {
    if (this.unsettled) {
      return;
    }
    try {
      await DfePack.updateOne(
        { name: { $eq: this.pack }, holder: this.id },
        { $unset: { holder: '', heldUntil: '' } },
        WRITE_LIMITS,
      );
    } catch (err) {
      logger.warn({ err, pack: this.pack }, 'DFE: pack lease left to run out');
    }
  }
}
