/**
 * The alert checker leaves every stored alert alone in DFE mode: it loads no
 * provider, so it reads no alert and queries nothing.
 */
let mockDfeEnabled = true;

jest.mock('@/dfe/config', () => ({
  __esModule: true,
  get isDfeEnabled() {
    return mockDfeEnabled;
  },
}));

const mockLoadProvider = jest.fn();

jest.mock('@/tasks/checkAlerts/providers', () => ({
  ...jest.requireActual('@/tasks/checkAlerts/providers'),
  loadProvider: mockLoadProvider,
}));

import CheckAlertTask from '@/tasks/checkAlerts';
import { TaskName } from '@/tasks/types';

const run = () =>
  new CheckAlertTask({ taskName: TaskName.CHECK_ALERTS }).execute();

beforeEach(() => {
  mockLoadProvider.mockReset();
  mockLoadProvider.mockRejectedValue(new Error('provider loaded'));
});

it('evaluates nothing in DFE mode', async () => {
  mockDfeEnabled = true;

  await expect(run()).resolves.toBeUndefined();
  expect(mockLoadProvider).not.toHaveBeenCalled();
});

it('runs as upstream does when DFE mode is off', async () => {
  mockDfeEnabled = false;

  await expect(run()).rejects.toThrow('provider loaded');
});
