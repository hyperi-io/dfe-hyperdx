// The packs the engine has installed that hold console content, fork side.
//
// The engine pushes a pack's whole set (PUT /dfe/packs/:name) and drops it on
// remove. The set is kept so a team made after the push is given it too.
//
// The engine remains the source of truth. This is a record of what it pushed,
// rebuilt by the next push, and never edited by a human.
//
// This is a NEW file - it does not modify any upstream HyperDX files.

import mongoose, { Schema } from 'mongoose';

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
  // The push or remove the pack is on. An older one that finds another here stops.
  run: string;
  // Set until every listed team that exists holds the set.
  pending?: boolean;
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
      run: { type: String, required: true },
      pending: { type: Boolean },
      deleting: { type: Boolean },
    },
    { timestamps: true },
  ),
);
