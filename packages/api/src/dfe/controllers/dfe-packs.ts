// The dashboards and saved searches an installed pack puts on the teams it is for.
//
// This is a NEW file - it does not modify any upstream HyperDX files.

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
import {
  LostPackError,
  PackHold,
  WRITE_LIMITS,
} from '@/dfe/controllers/pack-hold';
import { foreignUsers } from '@/dfe/controllers/team-identity';
import DfePack, {
  type IDfePack,
  type PackObjectKind,
  type PackObjectSpec,
} from '@/dfe/models/dfe-pack';
import DfePackObject, {
  type IDfePackObject,
} from '@/dfe/models/dfe-pack-object';
import { retryUpsertRace } from '@/dfe/models/duplicate-key';
import { indexOnce } from '@/dfe/models/index-once';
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
  /** Delete what was read. Null when it has changed since. */
  remove(team: string, id: string, seen: Stored): Promise<unknown>;
  clearAlerts(team: string, id: string): Promise<unknown>;
}

const DASHBOARDS: ObjectStore = {
  read: async (team, id) => {
    const doc = await Dashboard.findOne({ _id: id, team }).lean();
    return doc && { content: { ...doc }, updatedAt: doc.updatedAt };
  },
  // An upsert, as mongoose gives an insert no time limit. Sent twice, it finds its own.
  create: async (team, id, content) =>
    Dashboard.findOneAndUpdate(
      { _id: id, team },
      { $setOnInsert: content },
      { ...WRITE_LIMITS, upsert: true, new: true },
    ),
  replace: async (team, id, { updatedAt }, content) =>
    Dashboard.findOneAndUpdate(
      { _id: id, team, updatedAt },
      { $set: content },
      WRITE_LIMITS,
    ),
  remove: async (team, id, { updatedAt }) =>
    Dashboard.findOneAndDelete({ _id: id, team, updatedAt }, WRITE_LIMITS),
  clearAlerts: (team, id) =>
    deleteDashboardAlerts(id, new mongoose.Types.ObjectId(team)),
};

const SEARCHES: ObjectStore = {
  read: async (team, id) => {
    const doc = await SavedSearch.findOne({ _id: id, team }).lean();
    return doc && { content: { ...doc }, updatedAt: doc.updatedAt };
  },
  create: async (team, id, content) =>
    SavedSearch.findOneAndUpdate(
      { _id: id, team },
      { $setOnInsert: content },
      { ...WRITE_LIMITS, upsert: true, new: true },
    ),
  replace: async (team, id, { updatedAt }, content) =>
    SavedSearch.findOneAndUpdate(
      { _id: id, team, updatedAt },
      { $set: content },
      WRITE_LIMITS,
    ),
  remove: async (team, id, { updatedAt }) =>
    SavedSearch.findOneAndDelete({ _id: id, team, updatedAt }, WRITE_LIMITS),
  clearAlerts: (team, id) => deleteSavedSearchAlerts(id, team),
};

const storeOf = (kind: PackObjectKind) =>
  kind === 'dashboard' ? DASHBOARDS : SEARCHES;

/** The pack's record of one object on one team, which holds the object's id. */
const recordOf = async (
  hold: PackHold,
  team: PackTeam,
  { kind, name }: Pick<PackObjectSpec, 'kind' | 'name'>,
) => {
  const key = {
    pack: { $eq: hold.pack },
    team: team.id,
    kind,
    name: { $eq: name },
  };
  // An upsert moves `updatedAt` on a record that is already there.
  return (
    (await DfePackObject.findOne(key)) ??
    hold.write(async () =>
      DfePackObject.findOneAndUpdate(
        key,
        { $setOnInsert: { object: new mongoose.Types.ObjectId() } },
        { ...WRITE_LIMITS, upsert: true, new: true },
      ),
    )
  );
};

/** A pack's record as it was read, so a late second send finds nothing to change. */
const asRead = (_id: IDfePackObject['_id'], hashes: string[]) => ({
  _id,
  hashes: { $eq: hashes },
});

// How often an object is read again when a user changes it meanwhile.
const TRIES = 5;

/** Put one object on one team, unless a user has edited or deleted it. */
async function writeObject(
  hold: PackHold,
  team: PackTeam,
  object: PackObjectSpec,
  refs: TeamRefs,
): Promise<void> {
  const { kind } = object;
  const store = storeOf(kind);
  const content = contentForTeam(object, refs);
  const hash = contentHash(kind, content);
  const { _id, object: ref, hashes, made } = await recordOf(hold, team, object);
  const id = String(ref);
  let known = [...hashes];
  const record = async (changed: Pick<IDfePackObject, 'hashes' | 'made'>) => {
    await hold.write(async () =>
      DfePackObject.updateOne(
        asRead(_id, known),
        { $set: changed },
        WRITE_LIMITS,
      ),
    );
    known = changed.hashes;
  };
  for (let tries = 0; tries < TRIES; tries++) {
    const stored = await store.read(team.id, id);
    if (!stored && made) {
      return;
    }
    const held = stored && contentHash(kind, stored.content);
    const current = held === hash;
    if (held && !current && !hashes.includes(held)) {
      await record({ hashes: known, made: true });
      return;
    }
    if (!current) {
      // Recorded first, so what a run that dies leaves is known as the pack's.
      await record({ hashes: [...new Set([...known, hash])] });
      const landed = await hold.write(() =>
        stored
          ? store.replace(team.id, id, stored, content)
          : store.create(team.id, id, content),
      );
      if (!landed) {
        continue;
      }
    }
    if (!made || hashes.join() !== hash) {
      await record({ hashes: [hash], made: true });
    }
    return;
  }
  throw new Error('it kept changing while the pack was written');
}

/** End the pack's hold on one object, deleting it unless a user has edited it. */
async function dropObject(
  hold: PackHold,
  { _id, kind, hashes, object, team: teamId }: IDfePackObject,
): Promise<void> {
  const team = String(teamId);
  const id = String(object);
  const store = storeOf(kind);
  for (let tries = 0; tries < TRIES; tries++) {
    const stored = await store.read(team, id);
    if (stored && hashes.includes(contentHash(kind, stored.content))) {
      // So that `made` on an object that has gone means a user deleted it.
      await hold.write(async () =>
        DfePackObject.updateOne(
          asRead(_id, hashes),
          { $unset: { made: '' } },
          WRITE_LIMITS,
        ),
      );
      await hold.write(() => store.remove(team, id, stored));
      continue;
    }
    if (!stored) {
      await hold.write(() => store.clearAlerts(team, id));
    }
    await hold.write(async () =>
      DfePackObject.deleteOne({ _id }, WRITE_LIMITS),
    );
    return;
  }
  throw new Error('it kept changing while the pack was taken off');
}

/** Change each object, going on past one that fails, and answer why it did. */
async function changeEach<T extends Pick<PackObjectSpec, 'kind' | 'name'>>(
  { pack }: PackHold,
  objects: T[],
  teamOf: (object: T) => string,
  change: (object: T) => Promise<void>,
): Promise<PackFailure[]> {
  const failures: PackFailure[] = [];
  for (const object of objects) {
    try {
      await change(object);
    } catch (err) {
      if (err instanceof LostPackError) {
        throw err;
      }
      const { kind, name } = object;
      const failed = { team: teamOf(object), kind, name };
      logger.warn({ err, pack, ...failed }, 'DFE: pack object not changed');
      const reason =
        err instanceof UnresolvedRefError ? err.message : 'the write failed';
      failures.push({ ...failed, reason });
    }
  }
  return failures;
}

/**
 * What the team resolves references with, or null where it has no connection yet.
 *
 * Throws UnresolvedRefError when a connection is another ClickHouse user's.
 */
async function refsOf(
  hold: PackHold,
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
    const held = await Dashboard.find({ team: team.id }).select('name').lean();
    const there = held.map(d => ({ id: String(d._id), name: d.name }));
    for (const object of objects.filter(({ kind }) => kind === 'dashboard')) {
      const record = await recordOf(hold, team, object);
      const id = String(record.object);
      // One a user deleted gives way to the team's own of that name.
      if (!record.made || there.some(d => d.id === id)) {
        dashboards.push({ id, name: String(object.spec.name) });
      }
    }
    dashboards.push(...there);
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

/**
 * Put the pack's set on one team, answering what failed. One with no connection is
 * `bare`, and nothing there changes before its seed.
 */
async function writeTeam(
  hold: PackHold,
  objects: PackObjectSpec[],
  team: PackTeam,
): Promise<{ failed: PackFailure[]; bare: boolean }> {
  let resolved: Promise<TeamRefs | null> | undefined;
  let bare = false;
  const failed = await changeEach(
    hold,
    objects,
    () => team.name,
    async object => {
      resolved ??= refsOf(hold, objects, team);
      const refs = await resolved;
      if (refs) {
        await writeObject(hold, team, object, refs);
      } else {
        bare = true;
      }
    },
  );
  return { failed, bare };
}

const dropObjects = (hold: PackHold, owned: IDfePackObject[]) =>
  changeEach(
    hold,
    owned,
    ({ team }) => String(team),
    object => dropObject(hold, object),
  );

/** Clear the mark this run left on the pack, unless a later one has replaced it. */
const settle = async ({ pack, id }: PackHold) =>
  DfePack.updateOne(
    { name: { $eq: pack }, pending: id },
    { $unset: { pending: '' } },
    WRITE_LIMITS,
  );

// Without them two upserts of one key can each insert it.
const uniqueKeys = indexOnce(
  () => Promise.all([DfePack.createIndexes(), DfePackObject.createIndexes()]),
  'one document per pack and per pack object',
);

async function ensureUniqueKeys(): Promise<void> {
  if (!(await uniqueKeys())) {
    throw new Error('no pack is written without its unique indexes');
  }
}

/**
 * Bring every team the pack is for to the set pushed, and take the set off every
 * team it is no longer for. Repeating a push changes nothing. Null while another
 * run has the pack.
 */
export async function putPack(
  name: string,
  set: Pick<IDfePack, 'digest' | 'teams' | 'objects'>,
): Promise<PackFailure[] | null> {
  await ensureUniqueKeys();
  const hold = new PackHold(name);
  const mark = { ...set, pending: hold.id };
  // The lease is taken on the pack's own document, so there has to be one.
  await retryUpsertRace(async () =>
    DfePack.updateOne(
      { name: { $eq: name } },
      { $setOnInsert: mark },
      { ...WRITE_LIMITS, upsert: true, timestamps: false },
    ),
  );
  const taking = { $set: mark, $unset: { deleting: '' } };
  return hold.during(taking, async ({ teams, objects }) => {
    const failures: PackFailure[] = [];
    const kept = new Set<string>();
    const unfinished = new Set<string>();
    const unconnected = new Set<string>();
    for (const team of await Team.find({ name: { $in: teams } })) {
      const id = String(team._id);
      const { failed, bare } = await writeTeam(hold, objects, {
        id,
        name: team.name,
      });
      failures.push(...failed);
      if (failed.length > 0) {
        unfinished.add(id);
      }
      if (bare) {
        unconnected.add(id);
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
    const waits = ({ team }: IDfePackObject) => unconnected.has(String(team));
    failures.push(
      ...(await dropObjects(
        hold,
        left.filter(o => !waits(o)),
      )),
    );
    // The seed of a team gives it the set, and only a push takes the rest off it.
    if (failures.length === 0 && !left.some(waits)) {
      await hold.write(() => settle(hold));
    }
    return failures;
  });
}

/**
 * Take a pack's set off every team, leaving each object a user has edited. Null
 * while another run has the pack.
 */
export async function removePack(name: string): Promise<PackFailure[] | null> {
  if (!(await DfePack.exists({ name: { $eq: name } }))) {
    return [];
  }
  const hold = new PackHold(name);
  return hold.during({ $set: { deleting: true } }, async () => {
    const owned = await DfePackObject.find({ pack: { $eq: name } }).lean();
    const failures = await dropObjects(hold, owned);
    if (failures.length === 0) {
      // Matched on its holder, so one that lands late leaves a later push's pack.
      await hold.write(async () =>
        DfePack.deleteOne(
          { name: { $eq: name }, holder: hold.id },
          WRITE_LIMITS,
        ),
      );
    }
    return failures;
  });
}

/** Every pack here, and whether its teams hold what was last pushed. */
export async function listPacks(): Promise<
  { name: string; digest: string; applied: boolean }[]
> {
  const packs = await DfePack.find({}).select('-objects').lean();
  return packs.map(({ name, digest, pending, deleting }) => ({
    name,
    digest,
    applied: !pending && !deleting,
  }));
}

/**
 * Give a team that now has its connection and sources every pack that is for it.
 *
 * It waits for no other run, as the team's users are waiting on it. Its mark on a
 * pack has the engine push again where another run has the pack or an object does
 * not go on.
 */
export function seedPacks(teamId: string): Promise<void> {
  // One at a time per team, as a second would find each pack held by the first.
  let seed = seeding.get(teamId);
  if (!seed) {
    seed = giveEveryPack(teamId).finally(() => seeding.delete(teamId));
    seeding.set(teamId, seed);
  }
  return seed;
}

const seeding = new Map<string, Promise<void>>();

async function giveEveryPack(teamId: string): Promise<void> {
  await ensureUniqueKeys();
  const team = await Team.findById(teamId);
  if (!team) {
    return;
  }
  const mine = { teams: team.name, deleting: { $ne: true } };
  for (const { name } of await DfePack.find(mine).select('name').lean()) {
    const hold = new PackHold(name);
    const before = await DfePack.findOneAndUpdate(
      { name, ...mine },
      { $set: { pending: hold.id } },
      WRITE_LIMITS,
    ).lean();
    const wrote = await hold.during({}, async pack =>
      pack.teams.includes(team.name) && !pack.deleting
        ? writeTeam(hold, pack.objects, { id: teamId, name: team.name })
        : { failed: [] },
    );
    // A mark already there was an unfinished run's, for the engine to clear.
    if (wrote?.failed.length === 0 && before && !before.pending) {
      await settle(hold);
    }
  }
}
