import mongoose from 'mongoose';

// connect() starts each model's index builds without awaiting them, and a test
// that races a unique index before DocumentDB has built it inserts duplicates.
// init() is memoised, so only the first test after a connect waits.
beforeEach(async () => {
  if (mongoose.connection.readyState !== mongoose.ConnectionStates.connected) {
    return;
  }
  await Promise.all(Object.values(mongoose.models).map(model => model.init()));
});
