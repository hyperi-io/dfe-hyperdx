// DFE: alerting is the engine's, and a dashboard carries no alert of its own.
//
// This is a NEW file - it does not modify any upstream HyperDX files.

import type { NextFunction, Request, Response } from 'express';

import { isDfeEnabled } from '@/dfe/config';
import { deleteTileAlerts } from '@/dfe/controllers/tile-alerts';

/**
 * Take `config.alert` off every tile a dashboard write sends (DFE mode only).
 * The rest of the save goes through.
 */
export function dropTileAlerts(
  req: Request,
  _res: Response,
  next: NextFunction,
) {
  if (!isDfeEnabled) {
    return next();
  }
  deleteTileAlerts(req.body);
  return next();
}
