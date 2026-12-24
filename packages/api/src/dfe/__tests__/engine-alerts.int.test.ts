/**
 * Through the real app and a real store (`yarn ci:int`): a member's dashboard is
 * saved and the alert on its tile is not. The engine is the only stub.
 */
/* eslint-disable @typescript-eslint/no-unsafe-type-assertion --
 * Reading jest.Mock off the global fetch asserts a narrower type than the real one.
 */

jest.mock('@/dfe/config', () => ({
  __esModule: true,
  ...jest.requireActual('@/dfe/config'),
  DFE_AUTH_MODE: 'oidc-proxy',
  DFE_ENGINE_JWKS_URL: 'http://engine.test:8000/.well-known/jwks.json',
  DFE_ENGINE_ISSUER: 'http://engine.test:8000',
  isDfeEnabled: true,
}));

// The JWKS is the generated public key, and the signature check is real.
jest.mock('jose', () => ({
  ...jest.requireActual('jose'),
  createRemoteJWKSet: () => async () => mockPublicKey,
}));

let mockPublicKey: CryptoKey;

import { AlertThresholdType } from '@hyperdx/common-utils/dist/types';
import { generateKeyPair, SignJWT } from 'jose';
import mongoose from 'mongoose';
import request from 'supertest';

import app from '@/api-app';
import * as config from '@/config';
import { dropTestStore } from '@/dfe/__tests__/dropTestStore';
import { seedFields } from '@/dfe/__tests__/engineMaterial';
import { clearEngineSessionCache } from '@/dfe/controllers/engine-session';
import { clearTeamSeedCache } from '@/dfe/controllers/org-connection';
import { makeTile } from '@/fixtures';
import Alert from '@/models/alert';
import Dashboard from '@/models/dashboard';

const ISSUER = 'http://engine.test:8000';
const ORG = 'dfe_org_acme';
const MEMBER = 'member@example.test';

let token: string;

const answer = (body: unknown, status = 200) => ({
  ok: status < 400,
  status,
  json: async () => body,
  text: async () => JSON.stringify(body),
});

const member = () => ({ Authorization: `Bearer ${token}` });

const tileWithAlert = () =>
  makeTile({
    sourceId: new mongoose.Types.ObjectId().toHexString(),
    alert: {
      channel: { type: 'webhook', webhookId: 'test-webhook-id' },
      interval: '15m',
      threshold: 8,
      thresholdType: AlertThresholdType.ABOVE,
    },
  });

const storedTileAlerts = async () =>
  (await Dashboard.find({})).flatMap(dashboard =>
    dashboard.tiles.flatMap(tile => tile.config.alert ?? []),
  );

describe('a member saves a dashboard with an alert on a tile', () => {
  beforeAll(async () => {
    if (!config.IS_CI || config.MONGO_URI == null) {
      throw new Error('needs NODE_ENV=test and a disposable MONGO_URI');
    }
    await mongoose.connect(config.MONGO_URI);
    const pair = await generateKeyPair('ES384');
    mockPublicKey = pair.publicKey;
    token = await new SignJWT({ sub: MEMBER })
      .setProtectedHeader({ alg: 'ES384' })
      .setIssuedAt()
      .setIssuer(ISSUER)
      .setExpirationTime('5m')
      .sign(pair.privateKey);
  });

  beforeEach(() => {
    clearEngineSessionCache();
    clearTeamSeedCache();
    (global.fetch as jest.Mock).mockImplementation(async (url: string) => {
      if (url === `${ISSUER}/api/v1/auth/me`) {
        return answer({
          user_id: MEMBER,
          groups: ['acme'],
          hyperdx_identity: ORG,
          hyperdx_role: 'member',
        });
      }
      if (url === `${ISSUER}/api/v1/hyperdx/connection`) {
        return answer({
          name: 'acme',
          host: 'http://ch:8123',
          username: ORG,
          password: 'pw',
          ...seedFields(false),
        });
      }
      return answer({}, 404);
    });
  });

  afterEach(async () => {
    await Promise.all(
      Object.values(mongoose.connection.collections).map(collection =>
        collection.deleteMany({}),
      ),
    );
  });

  afterAll(async () => {
    await dropTestStore();
  });

  const save = (tiles: unknown[]) =>
    request(app)
      .post('/dashboards')
      .set(member())
      .send({ name: 'mine', tiles, tags: [] });

  it('keeps the dashboard and no alert on create', async () => {
    const created = await save([tileWithAlert()]);

    expect(created.status).toBe(200);
    expect(created.body.tiles).toHaveLength(1);
    await expect(Alert.countDocuments({})).resolves.toBe(0);
    await expect(storedTileAlerts()).resolves.toEqual([]);
  });

  it('keeps the change and no alert on update', async () => {
    const created = await save([]);

    const updated = await request(app)
      .patch(`/dashboards/${created.body.id}`)
      .set(member())
      .send({ name: 'renamed', tiles: [tileWithAlert()] });

    expect(updated.status).toBe(200);
    expect(updated.body.name).toBe('renamed');
    expect(updated.body.tiles).toHaveLength(1);
    await expect(Alert.countDocuments({})).resolves.toBe(0);
    await expect(storedTileAlerts()).resolves.toEqual([]);
  });
});
