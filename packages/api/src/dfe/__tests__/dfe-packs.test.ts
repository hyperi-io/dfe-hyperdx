/**
 * What a pack write needs before it touches the store. dfe-packs.int.test.ts
 * covers the writes against a real one.
 */
jest.mock('@/utils/logger', () => ({
  __esModule: true,
  default: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

import fs from 'fs';
import mongoose from 'mongoose';
import path from 'path';

import { putPack, seedPacks } from '@/dfe/controllers/dfe-packs';
import DfePack from '@/dfe/models/dfe-pack';
import DfePackObject from '@/dfe/models/dfe-pack-object';
import Team from '@/models/team';

afterEach(() => {
  jest.restoreAllMocks();
});

const push = () => putPack('bakery', { digest: 'd1', teams: [], objects: [] });
const seed = () => seedPacks(String(new mongoose.Types.ObjectId()));

it.each([
  ['a push without the index on packs', 'packs', push],
  ['a push without the index on pack objects', 'objects', push],
  ['a new team’s packs without the index on packs', 'packs', seed],
])('refuses %s, and builds it again next time', async (_, broken, write) => {
  const fail = new Error('index build failed');
  const packs = jest.spyOn(DfePack, 'createIndexes').mockResolvedValue();
  const objects = jest
    .spyOn(DfePackObject, 'createIndexes')
    .mockResolvedValue();
  (broken === 'packs' ? packs : objects).mockRejectedValue(fail);
  const update = jest
    .spyOn(DfePack, 'updateOne')
    .mockRejectedValue(new Error('written'));
  const find = jest
    .spyOn(Team, 'findById')
    .mockRejectedValue(new Error('read'));

  await expect(write()).rejects.toThrow('unique indexes');
  await expect(write()).rejects.toThrow('unique indexes');

  expect(packs).toHaveBeenCalledTimes(2);
  expect(objects).toHaveBeenCalledTimes(2);
  expect(update).not.toHaveBeenCalled();
  expect(find).not.toHaveBeenCalled();
});

it('no file of ours loads a MongoDB driver but mongoose’s', () => {
  const root = path.resolve(__dirname, '..');
  const ours = fs
    .readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter(name => name.endsWith('.ts') && !name.includes('__tests__'));

  expect(ours).toContain(path.join('routers', 'dfe-packs.ts'));
  expect(
    ours.filter(
      name =>
        // Joins our own source folder with the names readdir gives for it.
        // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
        /from 'mongodb'/.test(fs.readFileSync(path.join(root, name), 'utf8')), // eslint-disable-line security/detect-non-literal-fs-filename -- our own source
    ),
  ).toEqual([]);
});
