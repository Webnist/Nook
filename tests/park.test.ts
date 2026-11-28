import { describe, expect, it } from 'vitest';
import type { Snapshot } from '../src/domain/model';
import { Controller } from '../src/services/controller';
import { Repository } from '../src/storage/repository';
import { FakeBrowser, MemoryStore, tab } from './helpers';

/** Tabs open in the first Space; a second Space is created (and shown) so the first one can be closed. */
async function setup(count: number, changes: (i: number) => Parameters<typeof tab>[1] = () => ({})) {
  const browser = new FakeBrowser();
  browser.tabs = Array.from({ length: count }, (_, i) => tab(i + 1, { url: `https://example.org/${i + 1}`, ...changes(i + 1) }));
  const c = new Controller(new Repository(new MemoryStore()), browser, crypto.randomUUID());
  const first = await c.execute({ type: 'get' }) as Snapshot;
  const uid = (tabId: number) => first.state.tabs.find(t => t.tabId === tabId)!.id;
  return { browser, c, uid, home: first.state.currentSpaceId };
}
const newSpace = { type: 'space-save', name: '仕事', icon: '◎', color: 'purple', archiveHours: null } as const;

describe('Closing a Space and opening it again', () => {
  it('closes the tabs but keeps their records, skipping protected, favorite, Chrome-pinned tabs; a pin keeps its own URL', async () => {
    const { browser, c, uid, home } = await setup(5, i => ({ pinned: i === 4 }));
    await c.execute({ type: 'protect', id: uid(2), value: true });
    await c.execute({ type: 'favorite', id: uid(3) });
    await c.execute({ type: 'pin', id: uid(5) });
    const work = (await c.execute(newSpace) as Snapshot).state.currentSpaceId;
    await expect(c.execute({ type: 'close-space', spaceId: work, confirmed: true })).rejects.toThrow('今のSpace');
    let snap = await c.execute({ type: 'close-space', spaceId: home, confirmed: true }) as Snapshot;
    expect(browser.removed).toEqual([1, 5]); expect(browser.created).toEqual([]);
    const parked = snap.state.tabs.find(t => t.id === uid(1))!;
    expect(parked.tabId).toBeUndefined(); expect(parked.parkedAt).toBeDefined();
    expect(snap.state.tabs.some(t => t.id === uid(5))).toBe(false); expect(snap.state.pins[0].tabUid).toBeUndefined();
    // Chrome's onRemoved for our own closes, then a later sync: still parked, never a recovery candidate.
    c.removed(1, false); c.removed(5, false);
    snap = await c.execute({ type: 'get' }) as Snapshot;
    const kept = snap.state.tabs.find(t => t.id === uid(1))!;
    expect(kept.parkedAt).toBeDefined(); expect(kept.detachedAt).toBeUndefined();
    snap = await c.execute({ type: 'switch', spaceId: home }) as Snapshot;
    expect(browser.created).toEqual(['https://example.org/1']);
    const back = snap.state.tabs.find(t => t.id === uid(1))!;
    expect(back.parkedAt).toBeUndefined(); expect(back.tabId).toBe(browser.tabs.at(-1)!.id); expect(browser.tabs.at(-1)!.active).toBe(false);
  });
  it('keeps the window open when every tab in it closes, and reopens one row on click', async () => {
    const { browser, c, uid, home } = await setup(2);
    await c.execute(newSpace);
    await c.execute({ type: 'close-space', spaceId: home, confirmed: true });
    expect(browser.created).toEqual(['chrome://newtab/']); expect(browser.removed).toEqual([1, 2]);
    const snap = await c.execute({ type: 'open-parked', id: uid(2) }) as Snapshot;
    const opened = browser.tabs.at(-1)!;
    expect(opened.url).toBe('https://example.org/2'); expect(browser.activated).toEqual([opened.id]);
    expect(snap.state.tabs.find(t => t.id === uid(1))!.parkedAt).toBeDefined();
    await expect(c.execute({ type: 'open-parked', id: uid(2) })).rejects.toThrow('閉じた記録ではありません');
  });
});
