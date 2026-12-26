// The dashboards and saved searches an installed pack puts on the teams it is for.
//
// This is a NEW file - it does not modify any upstream HyperDX files.

import { randomUUID } from 'crypto';
import mongoose from 'mongoose';

import {
  deleteDashboardAlerts,
  deleteSavedSearchAlerts,
} from '@/controllers/alerts';
import { getConnectionsByTeam } from '@/controllers/connection';
import { getSources } from '@/controllers/sources';
import {
  contentForTeam,
  contentHash,
  linksToDashboard,
  type TeamRefs,
  UnresolvedRefError,
} from '@/dfe/controllers/pack-content';
import { foreignUsers } from '@/dfe/controllers/team-identity';
import DfePack, {
  type IDfePack,
  type PackObjectKind,
  type PackObjectSpec,
} from '@/dfe/models/dfe-pack';
import DfePackObject, {
  type IDfePackObject,
} from '@/dfe/models/dfe-pack-object';
import { isDuplicateKey, retryUpsertRace } from '@/dfe/models/duplicate-key';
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
  /** Null when another run made it first. */
  create(team: string, id: string, content: Content): Promise<Stored | null>;
  /** Replace what was read. Null when it has changed since. */
  replace(
    team: string,
    id: string,
    seen: Stored,
    content: Content,
  ): Promise<unknown>;
  /** Delete what was read. Null when it has changed since. */
  remove(team: string, id: string, seen: Stored): Promise<unknown>;
  clearAlerts(team: string, id: string): Promise<unknown>;
}

async function unlessTaken<T>(insert: Promise<T>): Promise<T | null> {
  try {
    return await insert;
  } catch (err) {
    if (isDuplicateKey(err)) {
      return null;
    }
    throw err;
  }
}

const DASHBOARDS: ObjectStore = {
  read: async (team, id) => {
    const doc = await Dashboard.findOne({ _id: id, team }).lean();
    return doc && { content: { ...doc }, updatedAt: doc.updatedAt };
  },
  create: async (team, id, content) => {
    const doc = await unlessTaken(
      Dashboard.create({ ...content, _id: id, team }),
    );
    return doc && { content, updatedAt: doc.updatedAt };
  },
  replace: async (team, id, { updatedAt }, content) =>
    Dashboard.findOneAndUpdate({ _id: id, team, updatedAt }, { $set: content }),
  remove: async (team, id, { updatedAt }) =>
    Dashboard.findOneAndDelete({ _id: id, team, updatedAt }),
  clearAlerts: (team, id) =>
    deleteDashboardAlerts(id, new mongoose.Types.ObjectId(team)),
};

const SEARCHES: ObjectStore = {
  read: async (team, id) => {
    const doc = await SavedSearch.findOne({ _id: id, team }).lean();
    return doc && { content: { ...doc }, updatedAt: doc.updatedAt };
  },
  create: async (team, id, content) => {
    const doc = await unlessTaken(
      SavedSearch.create({ ...content, _id: id, team }),
    );
    return doc && { content, updatedAt: doc.updatedAt };
  },
  replace: async (team, id, { updatedAt }, content) =>
    SavedSearch.findOneAndUpdate(
      { _id: id, team, updatedAt },
      { $set: content },
    ),
  remove: async (team, id, { updatedAt }) =>
    SavedSearch.findOneAndDelete({ _id: id, team, updatedAt }),
  clearAlerts: (team, id) => deleteSavedSearchAlerts(id, team),
};

const storeOf = (kind: PackObjectKind) =>
  kind === 'dashboard' ? DASHBOARDS : SEARCHES;

/** One push or remove of a pack. A seed works under the last push's. */
interface Run {
  pack: string;
  id: string;
}

class OvertakenError extends Error {}

/** Throw OvertakenError once a later push or remove has the pack. */
async function checkRun({ pack, id }: Run): Promise<void> {
  if (!(await DfePack.exists({ name: { $eq: pack }, run: { $eq: id } }))) {
    throw new OvertakenError(`a later run has the pack ${pack}`);
  }
}

/** Do a run's work, stopping quietly where a later run takes the pack. */
async function untilOvertaken(
  { pack }: Run,
  work: () => Promise<PackFailure[]>,
): Promise<PackFailure[]> {
  try {
    return await work();
  } catch (err) {
    if (err instanceof OvertakenError) {
      logger.info({ pack }, 'DFE: pack run stopped, as a later one has it');
      return [];
    }
    throw err;
  }
}

/** The pack's record of one object on one team, which holds the object's id. */
const recordOf = (
  { pack }: Run,
  team: PackTeam,
  { kind, name }: Pick<PackObjectSpec, 'kind' | 'name'>,
) =>
  retryUpsertRace(async () =>
    DfePackObject.findOneAndUpdate(
      { pack: { $eq: pack }, team: team.id, kind, name: { $eq: name } },
      { $setOnInsert: { object: new mongoose.Types.ObjectId() } },
      { upsert: true, new: true },
    ),
  );

// How often an object is read again when something else changes it meanwhile.
const TRIES = 5;

/**
 * Put one object on one team, unless a user has edited or deleted it.
 *
 * A run records the write or delete it is about to do before it last checks that
 * the pack is still its own, so a later run sees one that may yet land. It then
 * writes the object even if the content is right, because every write and delete
 * is conditional on `updatedAt` and the older one's then misses.
 */
async function writeObject(
  run: Run,
  team: PackTeam,
  object: PackObjectSpec,
  refs: TeamRefs,
): Promise<void> {
  const { kind } = object;
  const store = storeOf(kind);
  const content = contentForTeam(object, refs);
  const hash = contentHash(kind, content);
  for (let tries = 0; tries < TRIES; tries++) {
    await checkRun(run);
    const owned = await recordOf(run, team, object);
    const { _id } = owned;
    const id = String(owned.object);
    const stored = await store.read(team.id, id);
    if (!stored && owned.made) {
      return;
    }
    if (stored) {
      const held = contentHash(kind, stored.content);
      if (held === hash && owned.made && owned.hashes.join() === hash) {
        return;
      }
      if (held !== hash && !owned.hashes.includes(held)) {
        await DfePackObject.updateOne({ _id }, { $set: { made: true } });
        return;
      }
    }
    await DfePackObject.updateOne(
      { _id },
      {
        $addToSet: { hashes: hash },
        $set: { run: run.id, ...(stored && { made: true }) },
      },
    );
    await checkRun(run);
    const made = stored ? null : await store.create(team.id, id, content);
    if (
      !made &&
      !(stored && (await store.replace(team.id, id, stored, content)))
    ) {
      continue;
    }
    const { matchedCount } = await DfePackObject.updateOne(
      { _id, run: run.id },
      { $set: { hashes: [hash], made: true }, $unset: { run: '' } },
    );
    if (made && matchedCount === 0) {
      // A later run took the record. A remove may have looked before this object
      // was there, and a push makes its own.
      await store.remove(team.id, id, made);
    }
    return;
  }
  throw new Error('it kept changing while the pack was written');
}

/** End the pack's hold on one object, deleting it unless a user has edited it. */
async function dropObject(run: Run, _id: IDfePackObject['_id']): Promise<void> {
  for (let tries = 0; tries < TRIES; tries++) {
    await checkRun(run);
    const owned = await DfePackObject.findById(_id).lean();
    if (!owned) {
      return;
    }
    const team = String(owned.team);
    const id = String(owned.object);
    const store = storeOf(owned.kind);
    const stored = await store.read(team, id);
    const ours =
      stored !== null &&
      owned.hashes.includes(contentHash(owned.kind, stored.content));
    await DfePackObject.updateOne(
      { _id },
      // Not `made` once it may be deleted, so a later push makes it again.
      { $set: { run: run.id }, ...(ours && { $unset: { made: '' } }) },
    );
    await checkRun(run);
    if (ours && !(await store.remove(team, id, stored))) {
      continue;
    }
    if (ours || !stored) {
      await store.clearAlerts(team, id);
    }
    const { deletedCount } = await DfePackObject.deleteOne({
      _id,
      run: run.id,
    });
    if (deletedCount > 0) {
      return;
    }
  }
  throw new Error('it kept changing while the pack was taken off');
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
    if (err instanceof OvertakenError) {
      throw err;
    }
    logger.warn({ err, pack, ...object }, 'DFE: pack object not changed');
    const reason =
      err instanceof UnresolvedRefError ? err.message : 'the write failed';
    return [{ ...object, reason }];
  }
}

/**
 * What the team resolves references with, or null where it has no connection yet.
 *
 * Throws UnresolvedRefError when a connection is another ClickHouse user's.
 */
async function refsOf(
  run: Run,
  objects: PackObjectSpec[],
  team: PackTeam,
): Promise<TeamRefs | null> {
  const [sources, connections] = await Promise.all([
    getSources(team.id),
    getConnectionsByTeam(team.id),
  ]);
  if (connections.length === 0) {
    return null;
  }
  if (foreignUsers(connections, team.name).length > 0) {
    throw new UnresolvedRefError(
      'the team holds a connection that is not its own ClickHouse user',
    );
  }
  const dashboards: TeamRefs['dashboards'] = [];
  if (objects.some(({ spec }) => linksToDashboard(spec))) {
    await checkRun(run);
    for (const object of objects.filter(({ kind }) => kind === 'dashboard')) {
      const { object: id } = await recordOf(run, team, object);
      dashboards.push({ id: String(id), name: String(object.spec.name) });
    }
    const held = await Dashboard.find({ team: team.id }).select('name').lean();
    dashboards.push(...held.map(d => ({ id: String(d._id), name: d.name })));
  }
  return {
    sources: sources.map(({ _id, name, kind, connection }) => ({
      id: String(_id),
      name,
      kind,
      connection: String(connection),
    })),
    dashboards,
    connection: String(connections[0]._id),
  };
}

async function writeObjects(
  run: Run,
  objects: PackObjectSpec[],
  team: PackTeam,
  refs: TeamRefs,
): Promise<PackFailure[]> {
  const failures: PackFailure[] = [];
  for (const object of objects) {
    const { kind, name } = object;
    failures.push(
      ...(await failureOf(run.pack, { team: team.name, kind, name }, () =>
        writeObject(run, team, object, refs),
      )),
    );
  }
  return failures;
}

/** Put the pack's set on one team. One with no connection is given it by its seed. */
async function writeTeam(
  run: Run,
  objects: PackObjectSpec[],
  team: PackTeam,
): Promise<PackFailure[]> {
  let refs: TeamRefs | null;
  try {
    refs = await refsOf(run, objects, team);
  } catch (err) {
    if (err instanceof OvertakenError) {
      throw err;
    }
    logger.warn(
      { err, pack: run.pack, team: team.name },
      'DFE: pack not put on a team',
    );
    const reason =
      err instanceof UnresolvedRefError
        ? err.message
        : 'the team could not be read';
    return objects.map(({ kind, name }) => ({
      team: team.name,
      kind,
      name,
      reason,
    }));
  }
  return refs ? writeObjects(run, objects, team, refs) : [];
}

async function dropObjects(
  run: Run,
  owned: IDfePackObject[],
): Promise<PackFailure[]> {
  const failures: PackFailure[] = [];
  for (const object of owned) {
    const { kind, name } = object;
    const team = String(object.team);
    failures.push(
      ...(await failureOf(run.pack, { team, kind, name }, () =>
        dropObject(run, object._id),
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
  const run: Run = { pack: name, id: randomUUID() };
  // Kept first, so a team made meanwhile is given the set by its own seed.
  await retryUpsertRace(async () =>
    DfePack.findOneAndUpdate(
      { name: { $eq: name } },
      {
        $set: { name, digest, teams, objects, run: run.id, pending: true },
        $unset: { deleting: '' },
      },
      { upsert: true },
    ),
  );
  return untilOvertaken(run, async () => {
    const failures: PackFailure[] = [];
    const kept = new Set<string>();
    const unfinished = new Set<string>();
    for (const team of await Team.find({ name: { $in: teams } })) {
      const id = String(team._id);
      const failed = await writeTeam(run, objects, { id, name: team.name });
      failures.push(...failed);
      if (failed.length > 0) {
        unfinished.add(id);
      }
      for (const object of objects) {
        kept.add(`${id}/${object.kind}/${object.name}`);
      }
    }
    const owned = await DfePackObject.find({ pack: { $eq: name } }).lean();
    // A team keeps what the set dropped until it holds all that replaces it.
    const left = owned.filter(object => {
      const id = String(object.team);
      const key = `${id}/${object.kind}/${object.name}`;
      return !unfinished.has(id) && !kept.has(key);
    });
    failures.push(...(await dropObjects(run, left)));
    if (failures.length === 0) {
      await DfePack.updateOne(
        { name: { $eq: name }, run: run.id },
        { $unset: { pending: '' } },
      );
    }
    return failures;
  });
}

/** Take a pack's set off every team, leaving each object a user has edited. */
export async function removePack(name: string): Promise<PackFailure[]> {
  const run: Run = { pack: name, id: randomUUID() };
  // Made where it is missing, so objects left with no pack come off the same way.
  await retryUpsertRace(async () =>
    DfePack.findOneAndUpdate(
      { name: { $eq: name } },
      {
        $set: { name, run: run.id, deleting: true },
        $setOnInsert: { digest: '', teams: [], objects: [] },
      },
      { upsert: true },
    ),
  );
  return untilOvertaken(run, async () => {
    const owned = await DfePackObject.find({ pack: { $eq: name } }).lean();
    const failures = await dropObjects(run, owned);
    if (failures.length === 0) {
      await DfePack.deleteOne({ name: { $eq: name }, run: run.id });
    }
    return failures;
  });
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
 * It works under the run of the push it read. So it stops when a later one takes
 * the pack, which reaches this team itself, and never stops a push to the others.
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
  const target = { id: teamId, name: team.name };
  for (const { name, objects, run: id } of packs) {
    const run: Run = { pack: name, id };
    const failed = await untilOvertaken(run, () =>
      writeTeam(run, objects, target),
    );
    if (failed.length > 0) {
      await DfePack.updateOne({ name, run: id }, { $set: { pending: true } });
    }
  }
}
