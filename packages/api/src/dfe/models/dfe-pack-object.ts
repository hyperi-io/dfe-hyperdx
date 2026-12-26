// Which dashboards and saved searches a pack put on which team.
//
// This record is the pack's tag: upstream's models have no field for one, and
// adding it would edit them. An object with no record here is the team's own.
//
// This is a NEW file - it does not modify any upstream HyperDX files.

import mongoose, { Schema } from 'mongoose';

import { PACK_OBJECT_KINDS, type PackObjectKind } from '@/dfe/models/dfe-pack';
import type { ObjectId } from '@/models';

export interface IDfePackObject {
  _id: ObjectId;
  team: ObjectId;
  pack: string;
  kind: PackObjectKind;
  // The object's name in the pack, which a user renaming it does not change.
  name: string;
  // The dashboard or saved search, its id chosen before it is written.
  object: ObjectId;
  // A hash of the content the pack last wrote there, and of one being written now.
  // Any other content is a user's edit.
  hashes: string[];
  // The run writing or dropping it, which alone settles or deletes the record.
  run?: string;
  // Set once the object was there, so one that has gone was deleted by a user.
  made?: boolean;
}

const schema = new Schema<IDfePackObject>(
  {
    team: { type: Schema.Types.ObjectId, required: true, ref: 'Team' },
    pack: { type: String, required: true },
    kind: { type: String, enum: PACK_OBJECT_KINDS, required: true },
    name: { type: String, required: true },
    object: { type: Schema.Types.ObjectId, required: true },
    hashes: { type: [String], default: [] },
    run: { type: String },
    made: { type: Boolean },
  },
  { timestamps: true },
);

schema.index({ pack: 1, team: 1, kind: 1, name: 1 }, { unique: true });

export default mongoose.model<IDfePackObject>('DfePackObject', schema);
