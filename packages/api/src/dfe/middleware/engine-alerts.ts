// DFE: alerting is the engine's, and a dashboard carries no alert of its own.
//
// This is a NEW file - it does not modify any upstream HyperDX files.

import type { NextFunction, Request, Response } from 'express';

import { isDfeEnabled } from '@/dfe/config';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * Take `config.alert` off every tile a dashboard write sends, unless the engine
 * sends it (DFE mode only). The rest of the save goes through.
 */
export function dropTileAlerts(
  req: Request,
  _res: Response,
  next: NextFunction,
) {
  if (!isDfeEnabled || req.dfeIsServicePrincipal) {
    return next();
  }
  const body: unknown = req.body;
  if (isRecord(body) && Array.isArray(body.tiles)) {
    const tiles: unknown[] = body.tiles;
    for (const tile of tiles) {
      if (isRecord(tile) && isRecord(tile.config)) {
        delete tile.config.alert;
      }
    }
  }
  return next();
}
