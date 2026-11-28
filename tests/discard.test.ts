import { describe, expect, it } from 'vitest';
import { initialState, type Snapshot } from '../src/domain/model';
import { reconcile } from '../src/services/tabs';
import { discardTargets, DISCARD_BATCH, keptAwake, spaceDiscardTargets } from '../src/services/discard';
import { mutate } from '../src/domain/workspace';
import { commandSchema } from '../src/domain/commands';
import { Controller } from '../src/services/controller';
import { Repository } from '../src/storage/repository';
import { FakeBrowser, MemoryStore, tab } from './helpers';

const minute = 60_000;
/** Tabs 1-8 moved to a second Space and last used an hour ago; tab 9 stays in the current Space. */
function setup(discardMinutes: 0 | 1 | 5 | 15 | 30 | 60 = 15) {
  const s = initialState(); s.settings.discardMinutes = discardMinutes;
  const live = Array.from({ length: 9 }, (_, i) => tab(i + 1, { url: `https://example.org/${i + 1}` }));
  reconcile(s, live, crypto.randomUUID(), Date.now() - 60 * minute);
  const home = s.currentSpaceId; const work = crypto.randomUUID();
  s.spaces.push({ id: work, name: '仕事', icon: '◎', color: 'purple', archiveHours: null });
  for (const t of s.tabs) if (t.tabId !== 9) t.spaceId = work;
  return { s, live, home, work };
}

describe('Freeing memory of other Spaces', () => {
  it('is off by default', () => {
    expect(initialState().settings.discardMinutes).toBe(0);
    const { s, live } = setup(0); expect(discardTargets(s, live, Date.now())).toEqual([]);
  });
  it('discards idle tabs of other Spaces only, skipping anything in use or marked important', () => {
    const { s, live } = setup();
    Object.assign(live[0], { active: true }); Object.assign(live[1], { pinned: true }); Object.assign(live[2], { audible: true });
    Object.assign(live[3], { status: 'loading' }); Object.assign(live[4], { discarded: true }); Object.assign(live[5], { splitViewId: 3 });
    s.tabs[6].protected = true;
    s.favorites.push({ id: crypto.randomUUID(), title: 'fav', url: s.tabs[7].url, tabUid: s.tabs[7].id });
    expect(discardTargets(s, live, Date.now())).toEqual([]);
    s.tabs[6].protected = false;
    expect(discardTargets(s, live, Date.now())).toEqual([7]);
  });
  it('waits until the tab has been unused for the chosen time', () => {
    const { s, live } = setup(60);
    expect(discardTargets(s, live, Date.now() - 5 * minute)).toEqual([]);
    expect(discardTargets(s, live, Date.now() + minute)).toHaveLength(8);
  });
  it('caps one run', () => {
    const { s } = setup();
    const many = Array.from({ length: 40 }, (_, i) => tab(100 + i, { url: `https://example.org/m${i}` }));
    reconcile(s, many, s.tabs[0].sessionEpoch!, Date.now() - 60 * minute);
    for (const t of s.tabs) t.spaceId = s.spaces[1].id;
    expect(discardTargets(s, many, Date.now())).toHaveLength(DISCARD_BATCH);
  });
  it('runs on sync through the controller and never closes tabs', async () => {
    const { s, live } = setup();
    const browser = new FakeBrowser(); browser.tabs = live;
    const store = new MemoryStore(); await new Repository(store).save(s);
    const snap = await new Controller(new Repository(store), browser, s.tabs[0].sessionEpoch!).sync() as Snapshot;
    expect(browser.discarded.sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(browser.removed).toEqual([]); expect(snap.live.find(t => t.id === 9)!.discarded).toBe(false);
  });
  it('offers one minute', () => {
    const { s, live } = setup(1);
    expect(discardTargets(s, live, Date.now())).toHaveLength(8);
  });
  it('the minute alarm discards without writing state, and does nothing while off', async () => {
    const { s, live } = setup(0);
    const browser = new FakeBrowser(); browser.tabs = live;
    const store = new MemoryStore(); const repo = new Repository(store); await repo.save(s);
    const controller = new Controller(repo, browser, s.tabs[0].sessionEpoch!);
    await controller.discardIdle(); expect(browser.discarded).toEqual([]);
    const current = await repo.read(); current.settings.discardMinutes = 5; await repo.save(current); const saved = JSON.stringify(await repo.read());
    await controller.discardIdle();
    expect(browser.discarded).toHaveLength(8); expect(JSON.stringify(await repo.read())).toBe(saved);
  });
  it('"sleep this Space" works at once even when the setting is off, and still skips what is in use', async () => {
    const { s, live, work, home } = setup(0);
    Object.assign(live[0], { active: true }); s.tabs[1].protected = true;
    expect(spaceDiscardTargets(s, live, work)).toEqual([3, 4, 5, 6, 7, 8]);
    expect(spaceDiscardTargets(s, live, home)).toEqual([9]);
    const browser = new FakeBrowser(); browser.tabs = live;
    const store = new MemoryStore(); await new Repository(store).save(s);
    await new Controller(new Repository(store), browser, s.tabs[0].sessionEpoch!).execute({ type: 'discard-space', spaceId: work });
    expect(browser.discarded).toEqual([3, 4, 5, 6, 7, 8]); expect(browser.removed).toEqual([]);
  });
  it('skips a tab marked "keep awake", automatically and from the Space menu', () => {
    const { s, live, work } = setup();
    mutate(s, { type: 'keep-awake', id: s.tabs[0].id, value: true });
    expect(discardTargets(s, live, Date.now())).toEqual([2, 3, 4, 5, 6, 7, 8]);
    expect(spaceDiscardTargets(s, live, work)).toEqual([2, 3, 4, 5, 6, 7, 8]);
    mutate(s, { type: 'keep-awake', id: s.tabs[0].id, value: false });
    expect(s.tabs[0].keepAwake).toBeUndefined(); expect(discardTargets(s, live, Date.now())).toHaveLength(8);
  });
  it('skips sites kept awake, subdomains included, by the live URL', () => {
    const { s, live } = setup();
    Object.assign(live[0], { url: 'https://mail.example.com/inbox' }); Object.assign(live[1], { url: 'https://example.com/' });
    Object.assign(live[2], { url: 'https://notexample.com/' });
    mutate(s, { type: 'keep-awake-host', host: 'example.com', value: true });
    mutate(s, { type: 'keep-awake-host', host: 'example.com', value: true });
    expect(s.settings.keepAwakeHosts).toEqual(['example.com']);
    expect(discardTargets(s, live, Date.now())).toEqual([3, 4, 5, 6, 7, 8]);
    expect(keptAwake('not a url', ['example.com'])).toBe(false);
    mutate(s, { type: 'keep-awake-host', host: 'example.com', value: false });
    expect(s.settings.keepAwakeHosts).toEqual([]);
  });
  it('validates the host and old settings stay valid', () => {
    expect(commandSchema.safeParse({ type: 'keep-awake-host', host: 'Mail.Example.com', value: true }).data).toMatchObject({ host: 'mail.example.com' });
    expect(commandSchema.safeParse({ type: 'keep-awake-host', host: 'https://x/', value: true }).success).toBe(false);
    expect(commandSchema.safeParse({ type: 'keep-awake-host', host: '', value: true }).success).toBe(false);
    expect(initialState().settings.keepAwakeHosts).toEqual([]);
  });
  it('keeps the tab of a pin marked "keep awake" from sleeping', () => {
    const { s, live } = setup();
    mutate(s, { type: 'pin', id: s.tabs[0].id });
    const pin = s.pins[0]; expect(pin.tabUid).toBe(s.tabs[0].id);
    mutate(s, { type: 'pin-keep-awake', id: pin.id, value: true });
    expect(discardTargets(s, live, Date.now())).not.toContain(1);
    mutate(s, { type: 'pin-keep-awake', id: pin.id, value: false });
    expect(pin.keepAwake).toBeUndefined(); expect(discardTargets(s, live, Date.now())).toContain(1);
  });
});
