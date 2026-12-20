/**
 * Sign-in after the server stops and starts again, as every integration suite
 * with two server blocks does. The second start opens a new MongoDB client,
 * and the session store has to follow it. MongoDB only: nothing here reads or
 * writes ClickHouse.
 */
import { clearDBCollections, getLoggedInAgent, getServer } from '@/fixtures';

describe('the session store across a server restart', () => {
  const first = getServer();
  const second = getServer();

  afterAll(async () => {
    await clearDBCollections();
    await second.stop();
  });

  test('a user signs in on the first start and again on the second', async () => {
    await first.start();
    await clearDBCollections();
    await expect(getLoggedInAgent(first)).resolves.toHaveProperty('user');
    // Registration takes the first team only, so the second start needs it gone
    await clearDBCollections();
    await first.stop();

    await second.start();
    await expect(getLoggedInAgent(second)).resolves.toHaveProperty('user');
  });
});
