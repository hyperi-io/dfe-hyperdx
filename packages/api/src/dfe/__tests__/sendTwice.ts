import type { Model } from 'mongoose';

/**
 * Send the next `method` on the model's collection twice and answer with the
 * second reply, as the driver does for a write that a failover left unanswered.
 */
export function sendNextTwice<T>(
  { collection }: Model<T>,
  method: 'insertOne' | 'updateOne' | 'findOneAndUpdate',
): void {
  // eslint-disable-next-line security/detect-object-injection
  const original = collection[method];
  const send = (...args: unknown[]): unknown =>
    Reflect.apply(original, collection, args);
  jest
    .spyOn(collection, method)
    .mockImplementationOnce((...args: unknown[]) => {
      const done = args.at(-1);
      if (typeof done !== 'function') {
        return Promise.resolve(send(...args)).then(() => send(...args));
      }
      return send(...args.slice(0, -1), () => send(...args));
    });
}
