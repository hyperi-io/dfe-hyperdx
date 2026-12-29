// Put a pack's console content on the teams the engine names, or take it off.
//
// This is a NEW file - it does not modify any upstream HyperDX files.

import express from 'express';
import mongoose from 'mongoose';
import { z } from 'zod/v3';
import { validateRequest } from 'zod-express-middleware';

import { listPacks, putPack, removePack } from '@/dfe/controllers/dfe-packs';
import { packObjectProblem } from '@/dfe/controllers/pack-content';
import { requireServicePrincipal } from '@/dfe/middleware/admin-lockdown';
import { PACK_OBJECT_KINDS, type PackObjectSpec } from '@/dfe/models/dfe-pack';
import logger from '@/utils/logger';

// eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- the driver exports BSON and its types leave it out
const { BSON } = mongoose.mongo as typeof mongoose.mongo & {
  BSON: { calculateObjectSize(value: object): number };
};

const router = express.Router();

// These writes and the listing span teams, so they are the engine's alone.
router.use(requireServicePrincipal);

const nameSchema = z
  .string()
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9_.-]*$/);

const paramsSchema = z.object({ name: nameSchema });

const packSchema = z.object({
  digest: z.string().min(1).max(128),
  teams: z.array(z.string().min(1).max(256)),
  objects: z.array(
    z.object({
      kind: z.enum(PACK_OBJECT_KINDS),
      name: nameSchema,
      spec: z.record(z.unknown()),
    }),
  ),
});

// MongoDB keeps the whole set in one document, which it limits to 16 MB.
const MAX_PACK_BYTES = 15_000_000;

/** Why MongoDB would not keep the pack, which names the object to cut, or null. */
function sizeProblem(objects: PackObjectSpec[], teams: string[]) {
  const bytes = BSON.calculateObjectSize({ objects, teams });
  if (bytes <= MAX_PACK_BYTES) {
    return null;
  }
  const [largest] = objects
    .map(object => ({ ...object, bytes: BSON.calculateObjectSize(object) }))
    .sort((a, b) => b.bytes - a.bytes);
  const most = largest
    ? ` The largest object is ${largest.kind} ${largest.name}, at ${largest.bytes}.`
    : '';
  return `The pack takes ${bytes} bytes to store, over the ${MAX_PACK_BYTES} the console keeps for one.${most}`;
}

const BUSY = { error: 'busy: another run is writing the pack' };

/** The kind and name of each object that comes more than once. */
function repeated(objects: { kind: string; name: string }[]): string[] {
  const seen = new Set<string>();
  const again = new Set<string>();
  for (const { kind, name } of objects) {
    const key = `${kind} ${name}`;
    (seen.has(key) ? again : seen).add(key);
  }
  return [...again];
}

/** The first key in `value` that DocumentDB refuses to store, or null. */
function unstorableKey(value: unknown): string | null {
  const pending: unknown[] = [value];
  while (pending.length > 0) {
    const next = pending.pop();
    if (typeof next !== 'object' || next === null) {
      continue;
    }
    for (const [key, child] of Object.entries(next)) {
      if (key.startsWith('$') || key.includes('.') || key.includes('\0')) {
        return key;
      }
      pending.push(child);
    }
  }
  return null;
}

/** Why the console would refuse the object, or null. */
function objectProblem(object: PackObjectSpec): string | null {
  const key = unstorableKey(object.spec);
  return key === null
    ? packObjectProblem(object)
    : `the store takes no key ${JSON.stringify(key)}`;
}

/**
 * PUT /dfe/packs/:name
 *
 * Bring the named teams to the pack's set, and take it off any other. An object a
 * user has edited stays as it is. A team that does not exist yet, or holds no
 * connection, is given the set when it is seeded.
 *
 * An object that could not be written is in `failed` on a 200, as the engine reads
 * a 5xx as a console that is down. A 409 is another run writing the pack, and the
 * engine sends this one again on its next pass.
 *
 * Response: { name, failed: [{ team, kind, name, reason }] }
 */
router.put(
  '/:name',
  validateRequest({ params: paramsSchema, body: packSchema }),
  async (req, res, next) => {
    try {
      const { name } = req.params;
      const { digest, teams, objects } = req.body;
      const tooBig = sizeProblem(objects, teams);
      if (tooBig) {
        return res.status(413).json({ error: tooBig });
      }
      const problems = objects.flatMap(object => {
        const problem = objectProblem(object);
        return problem ? [`${object.kind} ${object.name}: ${problem}`] : [];
      });
      problems.push(
        ...repeated(objects).map(key => `${key}: in the pack more than once`),
      );
      if (problems.length > 0) {
        return res.status(400).json({ error: problems.join('\n') });
      }
      const failed = await putPack(name, { digest, teams, objects });
      if (!failed) {
        return res.status(409).json(BUSY);
      }
      logger.info(
        { pack: name, teams: teams.length, failed: failed.length },
        'DFE: pack written',
      );
      return res.json({ name, failed });
    } catch (err) {
      logger.error({ err }, 'DFE: pack write failed');
      next(err);
    }
  },
);

/**
 * DELETE /dfe/packs/:name
 *
 * Take the pack's set off every team, leaving each object a user has edited. The
 * same DELETE again finishes one that failed part way.
 *
 * Response: { name, failed: [{ team, kind, name, reason }] }
 */
router.delete(
  '/:name',
  validateRequest({ params: paramsSchema }),
  async (req, res, next) => {
    try {
      const { name } = req.params;
      const failed = await removePack(name);
      if (!failed) {
        return res.status(409).json(BUSY);
      }
      logger.info({ pack: name, failed: failed.length }, 'DFE: pack removed');
      return res.json({ name, failed });
    } catch (err) {
      logger.error({ err }, 'DFE: pack removal failed');
      next(err);
    }
  },
);

/**
 * GET /dfe/packs
 *
 * Every pack with something here, and whether its teams hold what was last pushed.
 *
 * Response: { packs: [{ name, digest, applied }] }
 */
router.get('/', async (_req, res, next) => {
  try {
    return res.json({ packs: await listPacks() });
  } catch (err) {
    logger.error({ err }, 'DFE: pack listing failed');
    next(err);
  }
});

export default router;
