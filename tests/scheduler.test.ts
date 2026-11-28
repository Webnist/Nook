import { describe, expect, it } from 'vitest';
import { createSyncScheduler } from '../src/services/scheduler';

/** Manual clock: timers fire only when advanced. */
function fakeClock() {
  let now = 0; let next = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => now,
    set: (fn: () => void, ms: number) => { const id = next++; timers.set(id, { at: now + ms, fn }); return id; },
    clear: (id: unknown) => { timers.delete(id as number); },
    async advance(ms: number) {
      now += ms;
      for (const [id, t] of [...timers].sort((a, b) => a[1].at - b[1].at)) if (t.at <= now) { timers.delete(id); t.fn(); }
      for (let i = 0; i < 5; i++) await Promise.resolve();
    },
    pending: () => timers.size,
  };
}

describe('Sync scheduler', () => {
  it('runs a burst of events once (a tab switch no longer syncs twice)', async () => {
    const clock = fakeClock(); let runs = 0;
    const schedule = createSyncScheduler(async () => { runs++; }, () => undefined, clock);
    schedule(0); schedule(100); schedule(100); // onActivated + onUpdated + onFocusChanged
    await clock.advance(0); expect(runs).toBe(1);
    await clock.advance(200); expect(runs).toBe(1); expect(clock.pending()).toBe(0);
  });
  it('keeps the earliest deadline: a lazy request never delays an urgent one', async () => {
    const clock = fakeClock(); let runs = 0;
    const schedule = createSyncScheduler(async () => { runs++; }, () => undefined, clock);
    schedule(100); await clock.advance(50); schedule(0);
    await clock.advance(0); expect(runs).toBe(1);
  });
  it('runs once more after requests made during a run, never overlapping', async () => {
    const clock = fakeClock(); let runs = 0; let active = 0; let maxActive = 0; let release!: () => void;
    const schedule = createSyncScheduler(async () => {
      runs++; active++; maxActive = Math.max(maxActive, active);
      if (runs === 1) await new Promise<void>(r => { release = r; });
      active--;
    }, () => undefined, clock);
    schedule(0); await clock.advance(0); expect(runs).toBe(1);
    schedule(100); schedule(0); await clock.advance(200); expect(runs).toBe(1);
    release(); await clock.advance(0); await clock.advance(0);
    expect(runs).toBe(2); expect(maxActive).toBe(1);
  });
  it('reports a failing run and keeps working', async () => {
    const clock = fakeClock(); const errors: unknown[] = []; let runs = 0;
    const schedule = createSyncScheduler(async () => { runs++; if (runs === 1) throw new Error('boom'); }, e => errors.push(e), clock);
    schedule(0); await clock.advance(0); schedule(0); await clock.advance(0);
    expect(errors).toHaveLength(1); expect(runs).toBe(2);
  });
});
