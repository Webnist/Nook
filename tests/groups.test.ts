import { describe, expect, it } from 'vitest';
import type { Snapshot } from '../src/domain/model';
import { Controller } from '../src/services/controller';
import { Repository } from '../src/storage/repository';
import type { GroupInfo, TabGroupsApi } from '../src/services/groups';
import { FakeBrowser, MemoryStore, tab } from './helpers';

class GroupBrowser extends FakeBrowser {
  async activate(id: number) {
    await super.activate(id);
    const w = this.tabs.find(t => t.id === id)!.windowId;
    for (const t of this.tabs) if (t.windowId === w) t.active = t.id === id;
  }
}
/** Mimics chrome.tabGroups: empty groups disappear, and a group holding the active tab cannot collapse. */
class FakeGroups implements TabGroupsApi {
  groups = new Map<number, GroupInfo & { windowId: number }>();
  map: Record<string, number> = {};
  next = 100;
  constructor(readonly browser: FakeBrowser) {}
  private prune() { for (const id of [...this.groups.keys()]) if (!this.browser.tabs.some(t => t.groupId === id)) this.groups.delete(id); }
  async focusedWindow() { return 1; }
  async list(windowId: number) { this.prune(); return [...this.groups.values()].filter(g => g.windowId === windowId).map(g => ({ id: g.id, title: g.title, color: g.color, collapsed: g.collapsed })); }
  async group(tabIds: number[], windowId: number, groupId?: number) {
    const id = groupId ?? this.next++;
    if (!this.groups.has(id)) this.groups.set(id, { id, windowId, title: '', color: 'grey', collapsed: false });
    for (const t of this.browser.tabs) if (tabIds.includes(t.id)) t.groupId = id;
    return id;
  }
  async update(id: number, props: Partial<GroupInfo>) {
    if (props.collapsed && this.browser.tabs.some(t => t.active && t.groupId === id)) throw new Error('cannot collapse the active group');
    Object.assign(this.groups.get(id)!, props);
  }
  async ungroup(ids: number[]) { for (const t of this.browser.tabs) if (ids.includes(t.id)) t.groupId = -1; }
  async owned() { return { ...this.map }; }
  async setOwned(map: Record<string, number>) { this.map = { ...map }; }
  of(tabId: number) { return this.groups.get(this.browser.tabs.find(t => t.id === tabId)!.groupId!); }
}
const addSpace = { type: 'space-save', name: '仕事', icon: '◎', color: 'purple', archiveHours: null } as const;
async function setup() {
  const browser = new GroupBrowser();
  browser.tabs = [tab(1, { active: true, url: 'https://example.org/a' }), tab(2, { url: 'https://example.org/b' })];
  const groups = new FakeGroups(browser); const store = new MemoryStore();
  const c = new Controller(new Repository(store), browser, crypto.randomUUID(), groups);
  const first = await c.execute({ type: 'get' }) as Snapshot;
  const home = first.state.currentSpaceId;
  await c.execute({ type: 'settings', value: { ...first.state.settings, hideOtherSpaces: true } });
  const created = await c.execute(addSpace) as Snapshot;
  return { browser, groups, store, c, home, work: created.state.currentSpaceId, created };
}

describe('Arc-like Space switching with tab groups', () => {
  it('is off by default and never touches the tab strip', async () => {
    const browser = new GroupBrowser(); const groups = new FakeGroups(browser);
    const c = new Controller(new Repository(new MemoryStore()), browser, crypto.randomUUID(), groups);
    await c.execute({ type: 'get' }); await c.execute(addSpace);
    expect(groups.groups.size).toBe(0); expect(browser.created).toEqual([]); expect(browser.tabs.every(t => t.groupId === undefined)).toBe(true);
  });
  it('groups each Space, opens a tab for an empty Space and collapses the others', async () => {
    const { browser, groups, home, work, created } = await setup();
    expect(browser.created).toHaveLength(1);
    const newTab = browser.tabs.find(t => t.id === 3)!;
    expect(newTab.active).toBe(true);
    expect(created.state.tabs.find(t => t.tabId === 3)!.spaceId).toBe(work);
    expect(groups.of(1)).toBe(groups.of(2));
    expect(groups.of(1)!.title).toBe('◈ ホーム'); expect(groups.of(1)!.collapsed).toBe(true);
    expect(groups.of(3)!.title).toBe('◎ 仕事'); expect(groups.of(3)!.color).toBe('purple'); expect(groups.of(3)!.collapsed).toBe(false);
    expect(Object.keys(groups.map).sort()).toEqual([`1:${home}`, `1:${work}`].sort());
    expect(browser.removed).toEqual([]);
  });
  it('switching back activates a tab of that Space and swaps the collapsed groups', async () => {
    const { browser, groups, c, home } = await setup();
    const snap = await c.execute({ type: 'switch', spaceId: home }) as Snapshot;
    expect(snap.state.currentSpaceId).toBe(home);
    const active = browser.tabs.find(t => t.active)!;
    expect([1, 2]).toContain(active.id);
    expect(groups.of(1)!.collapsed).toBe(false); expect(groups.of(3)!.collapsed).toBe(true);
    expect(browser.created).toHaveLength(1); expect(browser.removed).toEqual([]);
  });
  it('follows the tab strip: activating a tab of another Space makes it current', async () => {
    const { browser, groups, c, home } = await setup();
    for (const t of browser.tabs) t.active = t.id === 1;
    const snap = await c.sync() as Snapshot;
    expect(snap.state.currentSpaceId).toBe(home);
    expect(groups.of(1)!.collapsed).toBe(false); expect(groups.of(3)!.collapsed).toBe(true);
  });
  it('a tab dragged into another Space group moves to that Space; panel moves regroup the tab', async () => {
    const { browser, groups, c, home, work } = await setup();
    browser.tabs.find(t => t.id === 2)!.groupId = groups.of(3)!.id;
    let snap = await c.sync() as Snapshot;
    const second = snap.state.tabs.find(t => t.tabId === 2)!;
    expect(second.spaceId).toBe(work);
    snap = await c.execute({ type: 'move', kind: 'tabs', id: second.id, spaceId: home }) as Snapshot;
    expect(snap.state.tabs.find(t => t.tabId === 2)!.spaceId).toBe(home);
    expect(groups.of(2)).toBe(groups.of(1));
    snap = await c.sync() as Snapshot;
    expect(snap.state.tabs.find(t => t.tabId === 2)!.spaceId).toBe(home);
  });
  it('leaves user-made groups, Chrome-pinned tabs and favorites visible', async () => {
    const { browser, groups, c } = await setup();
    browser.tabs.push(tab(7, { url: 'https://example.org/mine', groupId: 900 }), tab(8, { url: 'https://example.org/pinned', pinned: true }));
    groups.groups.set(900, { id: 900, windowId: 1, title: '自分のグループ', color: 'red', collapsed: false });
    let snap = await c.sync() as Snapshot;
    expect(browser.tabs.find(t => t.id === 7)!.groupId).toBe(900); expect(groups.groups.get(900)!.collapsed).toBe(false);
    expect(browser.tabs.find(t => t.id === 8)!.groupId).toBeUndefined();
    const first = snap.state.tabs.find(t => t.tabId === 1)!;
    snap = await c.execute({ type: 'favorite', id: first.id }) as Snapshot;
    expect(snap.state.favorites).toHaveLength(1);
    expect(browser.tabs.find(t => t.id === 1)!.groupId).toBe(-1);
  });
  it('turning the setting off dissolves only our groups', async () => {
    const { browser, groups, c } = await setup();
    browser.tabs.push(tab(7, { url: 'https://example.org/mine', groupId: 900 }));
    groups.groups.set(900, { id: 900, windowId: 1, title: '自分のグループ', color: 'red', collapsed: false });
    const snap = await c.sync() as Snapshot;
    await c.execute({ type: 'settings', value: { ...snap.state.settings, hideOtherSpaces: false } });
    expect(browser.tabs.filter(t => t.id !== 7).every(t => t.groupId === -1)).toBe(true);
    expect(browser.tabs.find(t => t.id === 7)!.groupId).toBe(900);
    expect(groups.map).toEqual({}); expect(browser.removed).toEqual([]);
  });
  it('after a browser restart adopts restored groups by title and reassigns their tabs', async () => {
    const { store, c, home, work } = await setup();
    await c.execute({ type: 'switch', spaceId: home });
    const browser = new GroupBrowser();
    browser.tabs = [tab(10, { url: 'https://example.org/work', groupId: 500 }), tab(11, { url: 'https://example.org/home', active: true })];
    const groups = new FakeGroups(browser);
    groups.groups.set(500, { id: 500, windowId: 1, title: '◎ 仕事', color: 'purple', collapsed: false });
    const restarted = new Controller(new Repository(store), browser, crypto.randomUUID(), groups);
    const snap = await restarted.sync() as Snapshot;
    expect(snap.state.tabs.find(t => t.tabId === 10)!.spaceId).toBe(work);
    expect(snap.state.tabs.find(t => t.tabId === 11)!.spaceId).toBe(home);
    expect(groups.groups.get(500)!.collapsed).toBe(true);
    expect(groups.map[`1:${work}`]).toBe(500);
  });
});
