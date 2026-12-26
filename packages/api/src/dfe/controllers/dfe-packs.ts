// The dashboards and saved searches an installed pack puts on the teams it is for.
//
// This is a NEW file - it does not modify any upstream HyperDX files.

import mongoose from 'mongoose';

import { getConnectionsByTeam } from '@/controllers/connection';
import { deleteDashboard } from '@/controllers/dashboard';
import { deleteSavedSearch } from '@/controllers/savedSearch';
import { getSources } from '@/controllers/sources';
import {
  contentForTeam,
  contentHash,
  type TeamRefs,
  UnresolvedRefError,
} from '@/dfe/controllers/pack-content';
import DfePack, {
  type IDfePack,
  type PackObjectKind,
  type PackObjectSpec,
} from '@/dfe/models/dfe-pack';
import DfePackObject, {
  type IDfePackObject,
} from '@/dfe/models/dfe-pack-object';
import { retryUpsertRace } from '@/dfe/models/duplicate-key';
import Dashboard from '@/models/dashboard';
import { SavedSearch } from '@/models/savedSearch';
import Team from '@/models/team';
import logger from '@/utils/logger';

export interface PackFailure {
  // The team's name, or its id where the pack is being taken off it.
  team: string;
  kind: PackObjectKind;
  name: string;
  reason: string;
}

interface PackTeam {
  id: string;
  name: string;
}

type Content = Record<string, unknown>;

interface Stored {
  content: Content;
  updatedAt: Date;
}

interface ObjectStore {
  read(team: string, id: string): Promise<Stored | null>;
  create(team: string, id: string, content: Content): Promise<unknown>;
  /** Replace what was read. Null when it has changed since. */
  replace(
    team: string,
    id: string,
    seen: Stored,
    content: Content,
  ): Promise<unknown>;
  remove(team: string, id: string): Promise<unknown>;
}

const DASHBOARDS: ObjectStore = {
  read: async (team, id) => {
    const doc = await Dashboard.findOne({ _id: id, team }).lean();
    return doc && { content: { ...doc }, updatedAt: doc.updatedAt };
  },
  create: (team, id, content) =>
    Dashboard.create({ ...content, _id: id, team }),
  replace: async (team, id, { updatedAt }, content) =>
    Dashboard.findOneAndUpdate({ _id: id, team, updatedAt }, { $set: content }),
  remove: (team, id) => deleteDashboard(id, new mongoose.Types.ObjectId(team)),
};

const SEARCHES: ObjectStore = {
  read: async (team, id) => {
    const doc = await SavedSearch.findOne({ _id: id, team }).lean();
    return doc && { content: { ...doc }, updatedAt: doc.updatedAt };
  },
  create: (team, id, content) =>
    SavedSearch.create({ ...content, _id: id, team }),
  replace: async (team, id, { updatedAt }, content) =>
    SavedSearch.findOneAndUpdate(
      { _id: id, team, updatedAt },
      { $set: content },
    ),
  remove: deleteSavedSearch,
};

const storeOf = (kind: PackObjectKind) =>
  kind === 'dashboard' ? DASHBOARDS : SEARCHES;

// How often an object is read again when a user saves it at the same moment.
const WRITE_TRIES = 3;

/** Put one object on one team, unless a user has edited or deleted it. */
async function writeObject(
  pack: string,
  team: PackTeam,
  object: PackObjectSpec,
  refs: TeamRefs,
): Promise<void> {
  const { kind, name } = object;
  const store = storeOf(kind);
  const content = contentForTeam(object, refs);
  const hash = contentHash(kind, content);
  // Recorded ahead of the write, so a write that lands is never taken for an edit.
  const owned = await retryUpsertRace(async () =>
    DfePackObject.findOneAndUpdate(
      { pack: { $eq: pack }, team: team.id, kind, name: { $eq: name } },
      {
        $addToSet: { hashes: hash },
        $setOnInsert: { object: new mongoose.Types.ObjectId() },
      },
      { upsert: true, new: true },
    ),
  );
  const id = String(owned.object);
  const markMade = () =>
    DfePackObject.updateOne({ _id: owned._id }, { $set: { made: true } });
  for (let tries = 0; tries < WRITE_TRIES; tries++) {
    const stored = await store.read(team.id, id);
    if (!stored) {
      if (!owned.made) {
        await store.create(team.id, id, content);
        await markMade();
      }
      return;
    }
    if (!owned.made) {
      await markMade();
    }
    const held = contentHash(kind, stored.content);
    if (held === hash || !owned.hashes.includes(held)) {
      return;
    }
    if (await store.replace(team.id, id, stored, content)) {
      return;
    }
  }
  throw new Error('it kept changing while the pack was written');
}

/** End the pack's hold on one object, deleting it unless a user has edited it. */
async function dropObject(owned: IDfePackObject): Promise<void> {
  const team = String(owned.team);
  const id = String(owned.object);
  const store = storeOf(owned.kind);
  const stored = await store.read(team, id);
  if (
    stored &&
    owned.hashes.includes(contentHash(owned.kind, stored.content))
  ) {
    await store.remove(team, id);
  }
  await DfePackObject.deleteOne({ _id: owned._id });
}

/** Run one object's change, and answer why it failed where it did. */
async function failureOf(
  pack: string,
  object: Omit<PackFailure, 'reason'>,
  change: () => Promise<void>,
): Promise<PackFailure[]> {
  try {
    await change();
    return [];
  } catch (err) {
    logger.warn({ err, pack, ...object }, 'DFE: pack object not changed');
    const reason =
      err instanceof UnresolvedRefError ? err.message : 'the write failed';
    return [{ ...object, reason }];
  }
}

/** Put the pack's set on one team. One with no connection is given it by its seed. */
async function writeTeam(
  pack: string,
  objects: PackObjectSpec[],
  team: PackTeam,
): Promise<PackFailure[]> {
  const [sources, connections] = await Promise.all([
    getSources(team.id),
    getConnectionsByTeam(team.id),
  ]);
  const connection = connections[0];
  if (!connection) {
    return [];
  }
  const refs: TeamRefs = {
    sources: sources.map(({ _id, name }) => ({ id: String(_id), name })),
    connection: String(connection._id),
  };
  const failures: PackFailure[] = [];
  for (const object of objects) {
    const { kind, name } = object;
    failures.push(
      ...(await failureOf(pack, { team: team.name, kind, name }, () =>
        writeObject(pack, team, object, refs),
      )),
    );
  }
  return failures;
}

async function dropObjects(
  pack: string,
  owned: IDfePackObject[],
): Promise<PackFailure[]> {
  const failures: PackFailure[] = [];
  for (const object of owned) {
    const { kind, name } = object;
    const team = String(object.team);
    failures.push(
      ...(await failureOf(pack, { team, kind, name }, () =>
        dropObject(object),
      )),
    );
  }
  return failures;
}

/**
 * Bring every team the pack is for to the set pushed, and take the set off every
 * team it is no longer for. Repeating a push changes nothing.
 */
export async function putPack(
  name: string,
  { digest, teams, objects }: Pick<IDfePack, 'digest' | 'teams' | 'objects'>,
): Promise<PackFailure[]> {
  // Kept first, so a team made meanwhile is given the set by its own seed.
  await retryUpsertRace(async () =>
    DfePack.findOneAndUpdate(
      { name: { $eq: name } },
      {
        $set: { name, digest, teams, objects, pending: true },
        $unset: { deleting: '' },
      },
      { upsert: true },
    ),
  );
  const failures: PackFailure[] = [];
  const kept = new Set<string>();
  for (const team of await Team.find({ name: { $in: teams } })) {
    const id = String(team._id);
    failures.push(...(await writeTeam(name, objects, { id, name: team.name })));
    for (const object of objects) {
      kept.add(`${id}/${object.kind}/${object.name}`);
    }
  }
  const owned = await DfePackObject.find({ pack: { $eq: name } }).lean();
  const left = owned.filter(
    object => !kept.has(`${String(object.team)}/${object.kind}/${object.name}`),
  );
  failures.push(...(await dropObjects(name, left)));
  if (failures.length === 0) {
    // By digest, as a push that overtook this one answers for itself.
    await DfePack.updateOne(
      { name: { $eq: name }, digest: { $eq: digest } },
      { $unset: { pending: '' } },
    );
  }
  return failures;
}

/** Take a pack's set off every team, leaving each object a user has edited. */
export async function removePack(name: string): Promise<PackFailure[]> {
  await DfePack.updateOne(
    { name: { $eq: name } },
    { $set: { deleting: true } },
  );
  const owned = await DfePackObject.find({ pack: { $eq: name } }).lean();
  const failures = await dropObjects(name, owned);
  if (failures.length === 0) {
    await DfePack.deleteOne({ name: { $eq: name } });
  }
  return failures;
}

/**
 * Every pack with something here, and whether its teams hold what was last
 * pushed. One a team's seed wrote during its remove is listed as not applied.
 */
export async function listPacks(): Promise<
  { name: string; digest: string; applied: boolean }[]
> {
  const packs = await DfePack.find({}).select('-objects').lean();
  const listed = packs.map(({ name, digest, pending, deleting }) => ({
    name,
    digest,
    applied: !pending && !deleting,
  }));
  const known = new Set(packs.map(({ name }) => name));
  const owners = (await DfePackObject.distinct('pack')).map(String);
  const stray = owners
    .filter(name => !known.has(name))
    .map(name => ({ name, digest: '', applied: false }));
  return [...listed, ...stray];
}

/**
 * Give a team that now has its connection and sources every pack that is for it.
 *
 * An object that does not go on marks the pack for the engine to push again. It
 * never fails the seed, which would keep the team's users out of the console.
 */
export async function seedPacks(teamId: string): Promise<void> {
  const team = await Team.findById(teamId);
  if (!team) {
    return;
  }
  const packs = await DfePack.find({
    teams: team.name,
    deleting: { $ne: true },
  });
  for (const { name, objects } of packs) {
    const target = { id: teamId, name: team.name };
    if ((await writeTeam(name, objects, target)).length > 0) {
      await DfePack.updateOne({ name }, { $set: { pending: true } });
    }
  }
}
