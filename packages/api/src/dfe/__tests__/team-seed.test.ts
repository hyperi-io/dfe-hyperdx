/**
 * The team seed claim: the claim id an attempt settles on, and the unique index
 * it needs. team-seed.int.test.ts covers the claim against a real store.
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

import mongoose from 'mongoose';

import DfeTeamSeed, {
  claimTeamSeed,
  settleTeamSeed,
} from '@/dfe/models/team-seed';

const TEAM = String(new mongoose.Types.ObjectId());
const matched = {
  acknowledged: true,
  matchedCount: 1,
  modifiedCount: 1,
  upsertedCount: 0,
  upsertedId: new mongoose.Types.ObjectId(),
};

afterEach(() => {
  jest.restoreAllMocks();
});

test('an index build that fails refuses the claim, and the next claim builds it again', async () => {
  const build = jest
    .spyOn(DfeTeamSeed, 'createIndexes')
    .mockRejectedValueOnce(new Error('index build failed'))
    .mockResolvedValue(undefined);
  const update = jest
    .spyOn(DfeTeamSeed, 'updateOne')
    .mockResolvedValue(matched);

  await expect(claimTeamSeed(TEAM, 30_000)).rejects.toThrow('unique index');
  expect(update).not.toHaveBeenCalled();

  await expect(claimTeamSeed(TEAM, 30_000)).resolves.not.toBeNull();
  expect(build).toHaveBeenCalledTimes(2);
});

test('an attempt settles only the claim it was handed', async () => {
  jest.spyOn(DfeTeamSeed, 'createIndexes').mockResolvedValue(undefined);
  const update = jest
    .spyOn(DfeTeamSeed, 'updateOne')
    .mockResolvedValue(matched);

  const claim = await claimTeamSeed(TEAM, 30_000);
  if (claim === null) {
    throw new Error('the claim was refused');
  }
  expect(update.mock.calls[0]?.[1]).toMatchObject({ $set: { claim } });

  await settleTeamSeed(TEAM, claim);
  expect(update.mock.calls[1]?.[0]).toEqual({ team: TEAM, claim });
});
