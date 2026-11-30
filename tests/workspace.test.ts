import { describe, expect, it } from 'vitest';
import { initialState, validateState, type Snapshot } from '../src/domain/model';
import { mutate } from '../src/domain/workspace';
import { reconcile, relink, wandered } from '../src/services/tabs';
import { Controller } from '../src/services/controller';
import { Repository } from '../src/storage/repository';
import { FakeBrowser, MemoryStore, tab } from './helpers';
const addSpace = { type: 'space-save', name: '仕事', icon: '◎', color: 'purple', archiveHours: null } as const;
describe('Phase 1 Spaces', () => {
  it('creates, selects, edits, reorders and deletes while moving every child', () => {
    const s = initialState(); const home = s.currentSpaceId;
    reconcile(s, [tab()], crypto.randomUUID(), 1000);
    mutate(s, addSpace); const work = s.currentSpaceId;
    mutate(s, { ...addSpace, id: work, name: '仕事2' });
    expect(s.spaces[1].name).toBe('仕事2');
    mutate(s, { type: 'reorder', kind: 'spaces', id: work, delta: -1 }); expect(s.spaces[0].id).toBe(work);
    mutate(s, { type: 'space-delete', id: home, target: work });
    expect(s.tabs[0].spaceId).toBe(work); expect(s.tabs[0].tabId).toBe(1); expect(validateState(s)).toBeDefined();
    expect(() => mutate(s, { type: 'space-delete', id: work, target: work })).toThrow();
  });
  it('switches never close, activate or recreate browser tabs; FIFO survives rejection', async () => {
    const store = new MemoryStore(); const browser = new FakeBrowser(); const c = new Controller(new Repository(store), browser, crypto.randomUUID());
    const a = await c.execute({ type: 'get' }) as Snapshot;
    await c.execute(addSpace);
    await expect(c.execute({ type: 'switch', spaceId: crypto.randomUUID() })).rejects.toThrow();
    await Promise.all([c.execute({ type: 'switch', spaceId: a.state.currentSpaceId }), c.execute({ type: 'step', delta: 1 }), c.execute({ type: 'step', delta: -1 })]);
    const current = await c.execute({ type: 'get' }) as Snapshot;
    expect(current.state.currentSpaceId).toBe(a.state.currentSpaceId);
    expect(browser.removed).toEqual([]); expect(browser.created).toEqual([]); expect(browser.activated).toEqual([]);
  });
  it('rejects malformed commands without storage changes', async () => {
    const store = new MemoryStore(); const c = new Controller(new Repository(store), new FakeBrowser(), crypto.randomUUID());
    await expect(c.execute({ type: 'space-save', name: '<x>' })).rejects.toThrow(); expect(store.writes).toEqual([]);
  });
});
describe('Phase 2 Collections and pinning', () => {
  it('moves folders and their contents on Space deletion; deleting folder lifts contents', () => {
    const s = initialState(); const home = s.currentSpaceId;
    reconcile(s, [tab()], crypto.randomUUID(), 1000);
    mutate(s, { type: 'folder-save', spaceId: home, name: '研究', color: 'green', collapsed: false, kind: 'group' });
    const f = s.folders[0];
    mutate(s, { type: 'move', kind: 'tabs', id: s.tabs[0].id, spaceId: home, folderId: f.id });
    mutate(s, { type: 'pin', id: s.tabs[0].id });
    mutate(s, addSpace); const work = s.currentSpaceId;
    mutate(s, { type: 'space-delete', id: home, target: work });
    expect(s.pins[0].spaceId).toBe(work); expect(s.folders[0].spaceId).toBe(work);
    mutate(s, { type: 'folder-delete', id: f.id });
    expect(s.tabs[0].folderId).toBeUndefined(); expect(s.pins[0].folderId).toBeUndefined(); validateState(s);
  });
  it('never deduplicates independent tabs by URL and propagates pinned item moves', () => {
    const s = initialState(); reconcile(s, [tab(1), tab(2)], crypto.randomUUID(), 1000);
    for (const t of s.tabs) mutate(s, { type: 'pin', id: t.id });
    expect(s.pins).toHaveLength(2); mutate(s, addSpace);
    mutate(s, { type: 'move', kind: 'pins', id: s.pins[0].id, spaceId: s.currentSpaceId });
    expect(s.tabs[0].spaceId).toBe(s.currentSpaceId); expect(s.tabs[1].spaceId).not.toBe(s.currentSpaceId); validateState(s);
  });
  it('rejects cross-Space folder assignment', () => {
    const s = initialState(); reconcile(s, [tab()], crypto.randomUUID(), 1000); const home = s.currentSpaceId;
    mutate(s, addSpace); mutate(s, { type: 'folder-save', spaceId: s.currentSpaceId, name: 'folder', kind: 'folder', color: 'blue', collapsed: false });
    expect(() => mutate(s, { type: 'move', kind: 'tabs', id: s.tabs[0].id, spaceId: home, folderId: s.folders[0].id })).toThrow();
  });
});
describe('Lifecycle and reconciliation', () => {
  it('keeps IDs across worker restart and window moves', async () => {
    const store = new MemoryStore(); const browser = new FakeBrowser(); const epoch = crypto.randomUUID();
    const first = await new Controller(new Repository(store), browser, epoch).sync() as Snapshot;
    browser.tabs[0].windowId = 7;
    const second = await new Controller(new Repository(store), browser, epoch).sync() as Snapshot;
    expect(second.state.tabs[0].id).toBe(first.state.tabs[0].id); expect(second.state.tabs[0].windowId).toBe(7);
  });
  it('does not trust recycled tabIds after restart, and leaves duplicate URLs with unequal counts to the user', () => {
    const s = initialState(); reconcile(s, [tab(1, { index: 0 }), tab(2, { index: 1 })], crypto.randomUUID(), 1000); const old = s.tabs.map(t => t.id);
    // Tab id 2 is recycled for one of the two same-URL tabs: counts differ, so nothing is guessed.
    reconcile(s, [tab(2, { index: 0 })], crypto.randomUUID(), 2000);
    expect(s.tabs).toHaveLength(3); expect(s.tabs.filter(t => old.includes(t.id)).every(t => t.tabId === undefined)).toBe(true);
    relink(s, old[0], s.tabs[2].id); expect(s.tabs[0].tabId).toBe(2); expect(s.tabs).toHaveLength(2); validateState(s);
  });
  it('onReplaced transfers only the event-identified binding', async () => {
    const store = new MemoryStore(); const browser = new FakeBrowser(); const c = new Controller(new Repository(store), browser, crypto.randomUUID());
    const first = await c.sync() as Snapshot; browser.tabs[0].id = 10; await c.replaced(10, 1);
    const second = await c.sync() as Snapshot; expect(second.state.tabs[0].id).toBe(first.state.tabs[0].id); expect(second.state.tabs[0].tabId).toBe(10);
  });
  it('unknown last use starts now; deactivation records end of a long active session', () => {
    const s = initialState(); const epoch = crypto.randomUUID();
    reconcile(s, [tab(1, { active: true, lastAccessed: 1 })], epoch, 10000); expect(s.activity[0].lastActiveAt).toBe(10000);
    reconcile(s, [tab(1, { active: false, lastAccessed: 1 })], epoch, 999999); expect(s.activity[0].lastActiveAt).toBe(999999);
  });
  it('ignores incognito tabs', () => { const s = initialState(); reconcile(s, [tab(1, { incognito: true })], crypto.randomUUID(), 1000); expect(s.tabs).toEqual([]); });
  it('reconciles 1000 tabs without identity loss', () => {
    const s = initialState(); const epoch = crypto.randomUUID(); const live = Array.from({ length: 1000 }, (_, i) => tab(i + 1));
    const start = performance.now(); reconcile(s, live, epoch, 1000); const ids = s.tabs.map(t => t.id); reconcile(s, live, epoch, 2000);
    expect(s.tabs.map(t => t.id)).toEqual(ids); expect(performance.now() - start).toBeLessThan(2000); validateState(s);
  });
});

describe('Drag and drop placement', () => {
  const setup = () => {
    const s = initialState(); const space = s.spaces[0].id;
    reconcile(s, [1, 2, 3, 4].map(i => tab(i, { url: `https://example.org/${i}` })), crypto.randomUUID(), 1000);
    mutate(s, { type: 'folder-save', spaceId: space, name: 'A', kind: 'folder', color: 'blue', collapsed: false });
    mutate(s, { type: 'folder-save', spaceId: space, name: 'B', kind: 'folder', color: 'green', collapsed: false });
    const [a, b] = s.folders; const ids = s.tabs.map(t => t.id);
    return { s, space, a, b, ids };
  };
  it('puts a tab before or after a target, and appends without one', () => {
    const { s, space, ids } = setup();
    mutate(s, { type: 'place', kind: 'tabs', id: ids[3], spaceId: space, targetId: ids[0], after: false });
    expect(s.tabs.map(t => t.id)).toEqual([ids[3], ids[0], ids[1], ids[2]]);
    mutate(s, { type: 'place', kind: 'tabs', id: ids[3], spaceId: space, targetId: ids[1], after: true });
    expect(s.tabs.map(t => t.id)).toEqual([ids[0], ids[1], ids[3], ids[2]]);
    mutate(s, { type: 'place', kind: 'tabs', id: ids[0], spaceId: space, after: true });
    expect(s.tabs.at(-1)!.id).toBe(ids[0]);
  });
  it('moves into a folder, ignoring a target that lives elsewhere', () => {
    const { s, space, a, ids } = setup();
    mutate(s, { type: 'place', kind: 'tabs', id: ids[0], spaceId: space, folderId: a.id, targetId: ids[2], after: false });
    expect(s.tabs.find(t => t.id === ids[0])!.folderId).toBe(a.id);
    expect(s.tabs.at(-1)!.id).toBe(ids[0]);
  });
  it('pins a dragged tab next to an existing pin, once', () => {
    const { s, space, ids } = setup();
    mutate(s, { type: 'pin', id: ids[0] });
    mutate(s, { type: 'place', kind: 'tabs', id: ids[1], spaceId: space, targetId: s.pins[0].id, after: false, asPin: true });
    expect(s.pins.map(p => p.tabUid)).toEqual([ids[1], ids[0]]);
    mutate(s, { type: 'place', kind: 'tabs', id: ids[1], spaceId: space, after: true, asPin: true });
    expect(s.pins.map(p => p.tabUid)).toEqual([ids[0], ids[1]]);
    s.tabs[2].url = 'chrome://settings';
    expect(() => mutate(s, { type: 'place', kind: 'tabs', id: ids[2], spaceId: space, after: true, asPin: true })).toThrow('保存対象外');
  });
  it('reorders folders, favorites and Spaces by position', () => {
    const { s, a, b, ids } = setup();
    mutate(s, { type: 'position', kind: 'folders', id: b.id, targetId: a.id, after: false });
    expect(s.folders.map(f => f.name)).toEqual(['B', 'A']);
    mutate(s, { type: 'favorite', id: ids[0] }); mutate(s, { type: 'favorite', id: ids[1] });
    mutate(s, { type: 'position', kind: 'favorites', id: s.favorites[1].id, targetId: s.favorites[0].id, after: false });
    expect(s.favorites.map(f => f.tabUid)).toEqual([ids[1], ids[0]]);
    mutate(s, { type: 'space-save', name: '仕事', icon: '◎', color: 'purple', archiveHours: null });
    mutate(s, { type: 'position', kind: 'spaces', id: s.spaces[1].id, targetId: s.spaces[0].id, after: false });
    expect(s.spaces.map(x => x.name)).toEqual(['仕事', 'ホーム']);
  });
  it('refuses to order folders across Spaces', () => {
    const { s, a } = setup();
    mutate(s, { type: 'space-save', name: '別', icon: '◎', color: 'purple', archiveHours: null });
    mutate(s, { type: 'folder-save', spaceId: s.currentSpaceId, name: 'C', kind: 'folder', color: 'blue', collapsed: false });
    expect(() => mutate(s, { type: 'position', kind: 'folders', id: s.folders[2].id, targetId: a.id, after: true })).toThrow('別のSpace');
  });
});

describe('Pinned tabs return to their pinned URL', () => {
  async function pinned() {
    const browser = new FakeBrowser(); browser.tabs = [tab(1, { url: 'https://example.org/home', title: 'ホーム' })];
    const c = new Controller(new Repository(new MemoryStore()), browser, crypto.randomUUID());
    const first = await c.execute({ type: 'get' }) as Snapshot;
    const snap = await c.execute({ type: 'pin', id: first.state.tabs[0].id }) as Snapshot;
    return { browser, c, pin: snap.state.pins[0] };
  }
  it('notices a wandered tab, sends it back, or re-pins the current page', async () => {
    const { browser, c, pin } = await pinned();
    expect(wandered(pin.url, 'https://example.org/home#top')).toBe(false);
    expect(wandered(pin.url, '')).toBe(false);
    Object.assign(browser.tabs[0], { url: 'https://example.org/elsewhere', title: '別のページ' });
    let snap = await c.sync() as Snapshot;
    expect(wandered(pin.url, snap.state.tabs[0].url)).toBe(true);
    snap = await c.execute({ type: 'pin-reset', id: pin.id }) as Snapshot;
    expect(browser.navigated).toEqual([[1, 'https://example.org/home']]);
    expect(wandered(pin.url, snap.state.tabs[0].url)).toBe(false);
    Object.assign(browser.tabs[0], { url: 'https://example.org/next', title: '次のページ' });
    await c.sync();
    snap = await c.execute({ type: 'pin-update', id: pin.id }) as Snapshot;
    expect(snap.state.pins[0]).toMatchObject({ url: 'https://example.org/next', title: '次のページ' });
    expect(browser.removed).toEqual([]); expect(browser.created).toEqual([]);
  });
  it('refuses to re-pin an unstorable page and to reset a closed tab', async () => {
    const { browser, c, pin } = await pinned();
    browser.tabs[0].url = 'chrome://settings'; await c.sync();
    await expect(c.execute({ type: 'pin-update', id: pin.id })).rejects.toThrow('保存対象外');
    browser.tabs = []; await c.sync();
    await expect(c.execute({ type: 'pin-reset', id: pin.id })).rejects.toThrow('開いていません');
    expect(browser.navigated).toEqual([]);
  });
});

describe('Favorites return to their saved URL', () => {
  it('notices a wandered favorite, sends it back, or updates it to the current page', async () => {
    const browser = new FakeBrowser(); browser.tabs = [tab(1, { url: 'https://example.org/inbox', title: '受信箱' })];
    const c = new Controller(new Repository(new MemoryStore()), browser, crypto.randomUUID());
    const first = await c.execute({ type: 'get' }) as Snapshot;
    let snap = await c.execute({ type: 'favorite', id: first.state.tabs[0].id }) as Snapshot;
    const fav = snap.state.favorites[0];
    Object.assign(browser.tabs[0], { url: 'https://example.org/mail/42', title: 'メール' });
    snap = await c.sync() as Snapshot;
    expect(wandered(fav.url, snap.state.tabs[0].url)).toBe(true);
    snap = await c.execute({ type: 'favorite-reset', id: fav.id }) as Snapshot;
    expect(browser.navigated).toEqual([[1, 'https://example.org/inbox']]);
    expect(wandered(fav.url, snap.state.tabs[0].url)).toBe(false);
    Object.assign(browser.tabs[0], { url: 'https://example.org/archive', title: 'アーカイブ' });
    await c.sync();
    snap = await c.execute({ type: 'favorite-update', id: fav.id }) as Snapshot;
    expect(snap.state.favorites[0]).toMatchObject({ url: 'https://example.org/archive', title: 'アーカイブ' });
    expect(browser.removed).toEqual([]); expect(browser.created).toEqual([]);
  });
  it('refuses when the favorite is not open', async () => {
    const browser = new FakeBrowser(); browser.tabs = [tab(1, { url: 'https://example.org/inbox', title: '受信箱' })];
    const c = new Controller(new Repository(new MemoryStore()), browser, crypto.randomUUID());
    const first = await c.execute({ type: 'get' }) as Snapshot;
    const fav = (await c.execute({ type: 'favorite', id: first.state.tabs[0].id }) as Snapshot).state.favorites[0];
    browser.tabs = []; await c.sync();
    await expect(c.execute({ type: 'favorite-reset', id: fav.id })).rejects.toThrow('お気に入りのタブは開いていません');
    await expect(c.execute({ type: 'favorite-update', id: fav.id })).rejects.toThrow('お気に入りのタブは開いていません');
    expect(browser.navigated).toEqual([]);
  });
});
