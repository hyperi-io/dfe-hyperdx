/** DFE: lets a server answer other requests while it renders many charts. */
import { isBrowser } from '@/core/utils';

// Read once, so a test's fake timers can't hold up a render.
const { setImmediate } = globalThis;

/** The work waiting in each chart, the chart that has waited longest first. */
const waiting = new Map<object, (() => void)[]>();

function takeTurn(): void {
  for (const [chart, work] of waiting) {
    const next = work.shift();
    waiting.delete(chart);
    if (work.length > 0) waiting.set(chart, work);
    if (waiting.size > 0) setImmediate(takeTurn);
    next?.();
    return;
  }
}

/**
 * Wait for a turn of the event loop. Callers waiting at the same time get one
 * turn each, as work resumed in the same turn runs with nothing in between.
 * The charts take turns, so a small one doesn't wait for all of a large one.
 */
export function dfeNextTurn(chart: object): Promise<void> {
  if (isBrowser) return Promise.resolve();
  return new Promise(resolve => {
    if (waiting.size === 0) setImmediate(takeTurn);
    const work = waiting.get(chart);
    if (work) work.push(resolve);
    else waiting.set(chart, [resolve]);
  });
}
