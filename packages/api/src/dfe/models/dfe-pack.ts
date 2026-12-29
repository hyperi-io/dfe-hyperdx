// The engine's last push of each pack is kept so a later team is given it too,
// and only the next push rewrites it.

import mongoose, { Schema } from 'mongoose';

import type { ObjectId } from '@/models';

export const PACK_OBJECT_KINDS = ['dashboard', 'search'] as const;

export type PackObjectKind = (typeof PACK_OBJECT_KINDS)[number];

export interface PackObjectSpec {
  kind: PackObjectKind;
  name: string;
  // The body with its sources by name, as their ids differ per team.
  spec: Record<string, unknown>;
}

export interface IDfePack {
  name: string;
  // The engine's own hash of what it pushed, handed back so it knows whether to push again.
  digest: string;
  teams: string[];
  objects: PackObjectSpec[];
  // The run writing the pack's objects, and when its lease ends by the store's clock.
  holder?: ObjectId;
  heldUntil?: Date;
  // The last run to leave a listed team without the set, which alone clears this.
  pending?: ObjectId;
  // Set while a remove takes it off the teams, and kept until every copy is dealt with.
  deleting?: boolean;
}

export default mongoose.model<IDfePack>(
  'DfePack',
  new Schema<IDfePack>(
    {
      name: { type: String, required: true, unique: true },
      digest: { type: String, required: true },
      teams: { type: [String], default: [] },
      objects: { type: Schema.Types.Mixed, required: true },
      holder: { type: Schema.Types.ObjectId },
      heldUntil: { type: Date },
      pending: { type: Schema.Types.ObjectId },
      deleting: { type: Boolean },
    },
    { timestamps: true },
  ),
);
