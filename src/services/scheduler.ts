/**
 * Coalesces sync requests from browser events into as few runs as possible.
 * - A burst of events runs the task once, at the earliest requested time (an urgent request is not
 *   delayed by later, lazier ones).
 * - Requests that arrive while the task runs trigger exactly one more run afterwards, so no change
 *   is missed and runs never overlap.
 */
export function createSyncScheduler(task: () => Promise<void>, onError: (e: unknown) => void, clock: { now(): number; set(fn: () => void, ms: number): unknown; clear(handle: unknown): void } = {
  now: () => Date.now(),
  set: (fn, ms) => setTimeout(fn, ms),
  clear: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
}) {
  let handle: unknown; let due = Infinity; let running = false; let again = false;
  async function run() {
    handle = undefined; due = Infinity;
    if (running) { again = true; return; }
    running = true;
    try { await task(); } catch (e) { onError(e); } finally {
      running = false;
      if (again) { again = false; schedule(0); }
    }
  }
  function schedule(delay = 100) {
    if (running) { again = true; return; }
    const at = clock.now() + delay;
    if (handle !== undefined && at >= due) return;
    if (handle !== undefined) clock.clear(handle);
    due = at; handle = clock.set(() => void run(), delay);
  }
  return schedule;
}
