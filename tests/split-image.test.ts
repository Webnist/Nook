import { describe, expect, it } from 'vitest';
import type { Snapshot } from '../src/domain/model';
import { commandSchema } from '../src/domain/commands';
import { exportData, importData } from '../src/domain/transfer';
import { initialState } from '../src/domain/model';
import { mutate } from '../src/domain/workspace';
import { Controller } from '../src/services/controller';
import { Repository } from '../src/storage/repository';
import { FakeBrowser, MemoryStore, tab } from './helpers';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

/** Mimics tabs.createSplit / unsplit: pairs share a splitViewId, -1 means none. */
class SplitBrowser extends FakeBrowser {
  splits: [number, number][] = [];
  next = 1;
  async split(a: number, b: number) {
    const id = this.next++; this.splits.push([a, b]);
    for (const t of this.tabs) if (t.id === a || t.id === b) t.splitViewId = id;
  }
  async unsplit(splitViewId: number) { for (const t of this.tabs) if (t.splitViewId === splitViewId) t.splitViewId = -1; }
}
async function setup(browser: FakeBrowser) {
  browser.tabs = [tab(1, { url: 'https://example.org/a' }), tab(2, { url: 'https://example.org/b' }), tab(3, { url: 'https://example.org/c', pinned: true })];
  const c = new Controller(new Repository(new MemoryStore()), browser, crypto.randomUUID());
  const snap = await c.execute({ type: 'get' }) as Snapshot;
  const uid = (tabId: number) => snap.state.tabs.find(t => t.tabId === tabId)!.id;
  return { c, snap, uid };
}

describe('Space image', () => {
  it('is set, kept when omitted, removed with null, and survives export/import', () => {
    const s = initialState(); const id = s.spaces[0].id;
    const base = { type: 'space-save', id, name: 'ホーム', icon: '◈', color: 'blue', archiveHours: null } as const;
    mutate(s, { ...base, image: PNG }); expect(s.spaces[0].image).toBe(PNG);
    mutate(s, base); expect(s.spaces[0].image).toBe(PNG);
    const other = initialState(); importData(other, exportData(s, false));
    expect(other.spaces.find(x => x.image)?.image).toBe(PNG);
    mutate(s, { ...base, image: null }); expect(s.spaces[0].image).toBeUndefined();
    mutate(s, { ...base, id: undefined, name: '画像つき', image: PNG }); expect(s.spaces.at(-1)!.image).toBe(PNG);
  });
  it('accepts only small raster data URLs', () => {
    const save = (image: unknown) => commandSchema.safeParse({ type: 'space-save', name: 'x', icon: '◈', color: 'blue', archiveHours: null, image }).success;
    expect(save(PNG)).toBe(true); expect(save(null)).toBe(true); expect(save(undefined)).toBe(true);
    expect(save('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=')).toBe(false);
    expect(save('https://example.org/icon.png')).toBe(false);
    expect(save('data:image/png;base64,' + 'A'.repeat(24000))).toBe(false);
  });
});

describe('Chrome Split View', () => {
  it('pairs two tabs, moves the partner into the same Space, and unsplits', async () => {
    const browser = new SplitBrowser(); const { c, uid } = await setup(browser);
    const work = (await c.execute({ type: 'space-save', name: '仕事', icon: '◎', color: 'purple', archiveHours: null }) as Snapshot).state.currentSpaceId;
    await c.execute({ type: 'move', kind: 'tabs', id: uid(1), spaceId: work });
    let snap = await c.execute({ type: 'split', id: uid(1), withId: uid(2) }) as Snapshot;
    expect(browser.splits).toEqual([[1, 2]]);
    expect(snap.state.tabs.find(t => t.tabId === 2)!.spaceId).toBe(work);
    expect(snap.live.find(t => t.id === 1)!.splitViewId).toBe(1);
    await expect(c.execute({ type: 'split', id: uid(1), withId: uid(2) })).rejects.toThrow('すでに分割ビュー');
    snap = await c.execute({ type: 'unsplit', id: uid(2) }) as Snapshot;
    expect(snap.live.every(t => t.splitViewId === undefined || t.splitViewId === -1)).toBe(true);
    await expect(c.execute({ type: 'unsplit', id: uid(2) })).rejects.toThrow('分割ビューではありません');
    expect(browser.removed).toEqual([]);
  });
  it('pairs panel rows picked together, opening a closed pin first in the same window', async () => {
    const browser = new SplitBrowser(); const { c, uid } = await setup(browser);
    let snap = await c.execute({ type: 'pin', id: uid(2) }) as Snapshot;
    const pinId = snap.state.pins[0].id;
    browser.tabs = browser.tabs.filter(t => t.id !== 2); c.removed(2, false);
    snap = await c.execute({ type: 'get' }) as Snapshot;
    expect(snap.state.tabs.some(t => t.id === snap.state.pins[0].tabUid && t.tabId !== undefined)).toBe(false);
    snap = await c.execute({ type: 'split-items', items: [{ kind: 'tabs', id: uid(1) }, { kind: 'pins', id: pinId }] }) as Snapshot;
    expect(browser.created).toEqual(['https://example.org/b']);
    const opened = browser.tabs.at(-1)!.id;
    expect(browser.splits).toEqual([[1, opened]]);
    expect(snap.state.tabs.find(t => t.id === snap.state.pins[0].tabUid)!.tabId).toBe(opened);
    await expect(c.execute({ type: 'split-items', items: [{ kind: 'tabs', id: uid(1) }, { kind: 'tabs', id: uid(1) }] })).rejects.toThrow('別のタブ');
    expect(commandSchema.safeParse({ type: 'split-items', items: [{ kind: 'tabs', id: uid(1) }] }).success).toBe(false);
  });
  it('reopens a tab of a closed Space and pairs it, moving it into the picked tab\'s Space', async () => {
    const browser = new SplitBrowser(); const { c, snap: first, uid } = await setup(browser);
    const home = first.state.currentSpaceId;
    const work = (await c.execute({ type: 'space-save', name: '仕事', icon: '◎', color: 'purple', archiveHours: null }) as Snapshot).state.currentSpaceId;
    await c.execute({ type: 'move', kind: 'tabs', id: uid(1), spaceId: work });
    const closedId = uid(2);
    await c.execute({ type: 'close-space', spaceId: home, confirmed: true });
    expect(browser.removed).toEqual([2]);
    const snap = await c.execute({ type: 'split-items', items: [{ kind: 'tabs', id: uid(1) }, { kind: 'tabs', id: closedId }] }) as Snapshot;
    expect(browser.created).toEqual(['https://example.org/b']);
    const opened = browser.tabs.at(-1)!.id;
    expect(browser.splits).toEqual([[1, opened]]);
    const back = snap.state.tabs.find(t => t.id === closedId)!;
    expect(back).toMatchObject({ tabId: opened, spaceId: work }); expect(back.parkedAt).toBeUndefined();
  });
  it('refuses favorites, mixed pinned state, the same tab and unsupported browsers', async () => {
    const browser = new SplitBrowser(); const { c, uid } = await setup(browser);
    await expect(c.execute({ type: 'split', id: uid(1), withId: uid(1) })).rejects.toThrow('別のタブ');
    await expect(c.execute({ type: 'split', id: uid(1), withId: uid(3) })).rejects.toThrow('ピン留め');
    await c.execute({ type: 'favorite', id: uid(2) });
    await expect(c.execute({ type: 'split', id: uid(1), withId: uid(2) })).rejects.toThrow('お気に入り');
    expect(browser.splits).toEqual([]);
    const plain = await setup(new FakeBrowser());
    await expect(plain.c.execute({ type: 'split', id: plain.uid(1), withId: plain.uid(2) })).rejects.toThrow('対応していません');
  });
});

describe('Rename to Nook', () => {
  it('exports as "nook" and still imports backups written as "chrome-spaces"', () => {
    const s = initialState(); const json = JSON.parse(exportData(s, false));
    expect(json.format).toBe('nook');
    const other = initialState(); importData(other, JSON.stringify({ ...json, format: 'chrome-spaces' }));
    expect(other.spaces).toHaveLength(2);
    expect(() => importData(initialState(), JSON.stringify({ ...json, format: 'other' }))).toThrow();
  });
});
