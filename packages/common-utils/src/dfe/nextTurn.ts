/** DFE: lets a server answer other requests while it renders many charts. */
import { isBrowser } from '@/core/utils';

// Read once, so a test's fake timers can't hold up a render.
const { setImmediate } = globalThis;

let last: Promise<void> = Promise.resolve();

/**
 * Wait for a turn of the event loop. Callers waiting at the same time get one
 * turn each, as work resumed in the same turn runs with nothing in between.
 */
export async function dfeNextTurn(): Promise<void> {
  if (isBrowser) return;
  last = last.then(() => new Promise(resolve => setImmediate(resolve)));
  await last;
}
