// The lease on an installed pack, which one run at a time writes its objects under.
//
// This is a NEW file - it does not modify any upstream HyperDX files.

import mongoose, { type UpdateQuery } from 'mongoose';

import DfePack, { type IDfePack } from '@/dfe/models/dfe-pack';
import logger from '@/utils/logger';

/** The most that one write takes: two sends, each once a server is found. */
function writeMs(): number {
  const { serverSelectionTimeoutMS, socketTimeoutMS } =
    mongoose.connection.getClient().options;
  return 2 * (serverSelectionTimeoutMS + socketTimeoutMS);
}

/** The store's own clock, which every replica judges a lease by. */
async function storeTime(): Promise<number> {
  const client = mongoose.connection.getClient();
  const { localTime } = await client.db().command({ hello: 1 });
  return Number(localTime);
}

/** Thrown before a write by a run that no longer has the pack. */
export class LostPackError extends Error {}

/** One run's hold on a pack. */
export class PackHold {
  readonly id = new mongoose.Types.ObjectId();
  // On this process's steady clock, read before the store's and so never late.
  private until = -Infinity;
  private unanswered = false;

  constructor(readonly pack: string) {}

  /** Take or extend the lease, with `update`. Null while another run has it. */
  private async lease(
    update: UpdateQuery<IDfePack> = {},
  ): Promise<IDfePack | null> {
    const asked = performance.now();
    const now = await storeTime();
    const leaseMs = 3 * writeMs();
    const heldUntil = new Date(now + leaseMs);
    const doc = await DfePack.findOneAndUpdate(
      {
        name: { $eq: this.pack },
        $or: [
          { holder: this.id },
          { heldUntil: { $lt: new Date(now) } },
          { heldUntil: null },
        ],
      },
      { ...update, $set: { ...update.$set, holder: this.id, heldUntil } },
      { new: true },
    ).lean();
    this.until = doc ? asked + leaseMs : -Infinity;
    return doc;
  }

  /** Send one write, with time left on the lease for it to be sent twice. */
  async write<T>(send: () => Promise<T>): Promise<T> {
    const lasts = () => this.until - performance.now() > writeMs();
    if (!lasts() && !((await this.lease()) && lasts())) {
      throw new LostPackError(`another run has the pack ${this.pack}`);
    }
    try {
      return await send();
    } catch (err) {
      this.unanswered = true;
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
    const pack = await this.lease(update);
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

  private async release(): Promise<void> {
    // A write that failed may still land, so its lease is left to run out.
    if (this.unanswered) {
      return;
    }
    try {
      await DfePack.updateOne(
        { name: { $eq: this.pack }, holder: this.id },
        { $unset: { holder: '', heldUntil: '' } },
      );
    } catch (err) {
      logger.warn({ err, pack: this.pack }, 'DFE: pack lease left to run out');
    }
  }
}
