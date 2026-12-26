// Put a pack's console content on the teams the engine names, or take it off.
//
// This is a NEW file - it does not modify any upstream HyperDX files.

import express, { type RequestHandler } from 'express';
import { z } from 'zod/v3';
import { validateRequest } from 'zod-express-middleware';

import { listPacks, putPack, removePack } from '@/dfe/controllers/dfe-packs';
import { packObjectProblem } from '@/dfe/controllers/pack-content';
import { requireServicePrincipal } from '@/dfe/middleware/admin-lockdown';
import { PACK_OBJECT_KINDS } from '@/dfe/models/dfe-pack';
import logger from '@/utils/logger';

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
export const MAX_PACK_BYTES = 15_000_000;

const boundPackBytes: RequestHandler = (req, res, next) => {
  if (Buffer.byteLength(JSON.stringify(req.body ?? null)) > MAX_PACK_BYTES) {
    return res.status(413).json({
      error: `The pack is over ${MAX_PACK_BYTES} bytes, the most the console keeps for one.`,
    });
  }
  return next();
};

/** The kind and name of each object that comes more than once. */
function repeated(objects: { kind: string; name: string }[]): string[] {
  const keys = objects.map(({ kind, name }) => `${kind} ${name}`);
  return [...new Set(keys.filter((key, i) => keys.indexOf(key) !== i))];
}

/**
 * PUT /dfe/packs/:name
 *
 * Bring the named teams to the pack's set, and take it off any other. An object a
 * user has edited stays as it is. A team that does not exist yet, or holds no
 * connection, is given the set when it is seeded.
 *
 * An object that could not be written is in `failed` on a 200, as the engine reads
 * a 5xx as a console that is down. A push that a later one overtook stops, and
 * GET answers for the later one.
 *
 * Response: { name, failed: [{ team, kind, name, reason }] }
 */
router.put(
  '/:name',
  boundPackBytes,
  validateRequest({ params: paramsSchema, body: packSchema }),
  async (req, res, next) => {
    try {
      const { name } = req.params;
      const { digest, teams, objects } = req.body;
      const problems = objects.flatMap(object => {
        const problem = packObjectProblem(object);
        return problem ? [`${object.kind} ${object.name}: ${problem}`] : [];
      });
      problems.push(
        ...repeated(objects).map(key => `${key}: in the pack more than once`),
      );
      if (problems.length > 0) {
        return res.status(400).json({ error: problems.join('\n') });
      }
      const failed = await putPack(name, { digest, teams, objects });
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
