/* eslint-disable security/detect-non-literal-fs-filename -- files in a temp dir */
/**
 * In DFE mode alerts are the engine's: a dashboard write loses its tiles' alerts,
 * and the image's entry script starts no alert checker.
 */
jest.mock('@/dfe/config', () => ({
  __esModule: true,
  isDfeEnabled: true,
}));

import { execFile } from 'child_process';
import type { Request, Response } from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { promisify } from 'util';

import { makeDocument } from '@/dfe/__tests__/doubles';
import { dropTileAlerts } from '@/dfe/middleware/engine-alerts';

it.each([true, false])(
  "drops a tile's alert, sent by the engine: %s",
  dfeIsServicePrincipal => {
    const body = { tiles: [{ config: { name: 'logins', alert: {} } }] };
    const next = jest.fn();

    dropTileAlerts(
      makeDocument<Request>({ body, dfeIsServicePrincipal }),
      makeDocument<Response>({}),
      next,
    );

    expect(body).toEqual({ tiles: [{ config: { name: 'logins' } }] });
    expect(next).toHaveBeenCalledWith();
  },
);

const ENTRY = path.resolve(
  __dirname,
  '../../../../../docker/hyperdx/entry.prod.sh',
);

it.each([
  ['oidc-proxy', false],
  ['header-dev', false],
  ['', true],
])(
  'with DFE_AUTH_MODE "%s" the image starts the alert checker: %s',
  async (mode, starts) => {
    const image = fs.mkdtempSync(path.join(os.tmpdir(), 'entry-'));
    const bin = path.join(image, 'node_modules/.bin');
    fs.mkdirSync(bin, { recursive: true });
    // Prints what it was asked to run, and runs none of it.
    fs.writeFileSync(
      path.join(bin, 'concurrently'),
      '#!/bin/sh\nprintf "%s\\n" "$@"\n',
      { mode: 0o755 },
    );

    const { stdout } = await promisify(execFile)('sh', [ENTRY], {
      cwd: image,
      env: {
        PATH: `${path.dirname(process.execPath)}:${process.env.PATH}`,
        DFE_AUTH_MODE: mode,
      },
    });
    fs.rmSync(image, { recursive: true });

    const lines = stdout.split('\n');
    expect(lines).toContain(
      starts ? '--names=API,APP,ALERT-TASK' : '--names=API,APP',
    );
    expect(lines.includes('./packages/api/bin/hyperdx task check-alerts')).toBe(
      starts,
    );
  },
);
