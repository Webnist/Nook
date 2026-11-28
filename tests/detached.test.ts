import { describe, expect, it } from 'vitest';
import { initialState, validateState, type Snapshot } from '../src/domain/model';
import { mutate } from '../src/domain/workspace';
import { MAX_DETACHED, forgetClosed, pruneDetached, reconcile, relink } from '../src/services/tabs';
import { Controller } from '../src/services/controller';
import { Repository } from '../src/storage/repository';
import { FakeBrowser, MemoryStore, tab } from './helpers';
const DAY = 86_400_000;
describe('Closed tabs and recovery records', () => {
  it('drops records of tabs the user closed in this session, keeping the pin URL', async () => {
    const browser = new FakeBrowser(); browser.tabs = [tab(1), tab(2, { url: 'https://example.org/other' })];
    const c = new Controller(new Repository(new MemoryStore()), browser, crypto.randomUUID());
    const a = await c.execute({ type: 'get' }) as Snapshot;
    const first = a.state.tabs.find(t => t.tabId === 1)!;
    await c.execute({ type: 'pin', id: first.id });
    browser.tabs = browser.tabs.filter(t => t.id !== 1); c.removed(1, false);
    const b = await c.execute({ type: 'get' }) as Snapshot;
    expect(b.state.tabs.map(t => t.tabId)).toEqual([2]);
    expect(b.state.tabs.some(t => t.tabId === undefined)).toBe(false);
    expect(b.state.activity.map(x => x.tabUid)).toEqual([b.state.tabs[0].id]);
    expect(b.state.pins).toHaveLength(1); expect(b.state.pins[0].tabUid).toBeUndefined(); expect(b.state.pins[0].url).toBe(first.url);
    expect(browser.removed).toEqual([]);
  });
  it('keeps tabs closed with their window as recovery records', async () => {
    const browser = new FakeBrowser(); const c = new Controller(new Repository(new MemoryStore()), browser, crypto.randomUUID());
    await c.execute({ type: 'get' });
    browser.tabs = []; c.removed(1, true);
    const b = await c.execute({ type: 'get' }) as Snapshot;
    expect(b.state.tabs).toHaveLength(1); expect(b.state.tabs[0].tabId).toBeUndefined(); expect(b.state.tabs[0].detachedAt).toBeTypeOf('number');
  });
  it('ignores closed ids from another browser session', () => {
    const s = initialState(); const epoch = crypto.randomUUID();
    reconcile(s, [tab(1)], epoch, 1000);
    forgetClosed(s, new Set([1]), crypto.randomUUID());
    expect(s.tabs).toHaveLength(1);
  });
  it('stamps detachedAt when a binding is lost and clears it on relink', () => {
    const s = initialState(); const epoch = crypto.randomUUID();
    reconcile(s, [tab(1)], epoch, 1000);
    const next = crypto.randomUUID();
    reconcile(s, [tab(5, { url: 'https://example.org/another' })], next, 2000);
    const old = s.tabs.find(t => t.tabId === undefined)!; const live = s.tabs.find(t => t.tabId === 5)!;
    expect(old.detachedAt).toBe(2000); expect(live.detachedAt).toBeUndefined();
    reconcile(s, [tab(5, { url: 'https://example.org/another' })], next, 3000); expect(old.detachedAt).toBe(2000);
    relink(s, old.id, live.id);
    expect(old.detachedAt).toBeUndefined(); expect(old.tabId).toBe(5); expect(validateState(s)).toBeDefined();
  });
  it('expires recovery records after the retention period and caps their count', () => {
    const s = initialState(); s.settings.retentionDays = 30; const now = 100 * DAY;
    const live = { id: crypto.randomUUID(), tabId: 1, sessionEpoch: crypto.randomUUID(), spaceId: s.currentSpaceId, title: 'live', url: 'https://example.org/', protected: false };
    const old = { id: crypto.randomUUID(), spaceId: s.currentSpaceId, title: 'old', url: 'https://example.org/old', protected: false, detachedAt: now - 31 * DAY };
    s.tabs.push(live, old);
    for (let i = 0; i < MAX_DETACHED + 10; i++) s.tabs.push({ id: crypto.randomUUID(), spaceId: s.currentSpaceId, title: `${i}`, url: 'https://example.org/', protected: false, detachedAt: now - i * 1000 });
    for (const t of s.tabs) s.activity.push({ tabUid: t.id, lastActiveAt: 0, observedAt: 0 });
    s.pins.push({ id: crypto.randomUUID(), spaceId: s.currentSpaceId, title: 'old', url: old.url, tabUid: old.id });
    expect(pruneDetached(s, now)).toBe(true);
    const detached = s.tabs.filter(t => t.tabId === undefined);
    expect(detached).toHaveLength(MAX_DETACHED);
    expect(detached.map(t => t.title)).toEqual(Array.from({ length: MAX_DETACHED }, (_, i) => `${i}`));
    expect(s.tabs).toContain(live); expect(s.activity).toHaveLength(MAX_DETACHED + 1);
    expect(s.pins[0].tabUid).toBeUndefined(); expect(validateState(s)).toBeDefined();
    expect(pruneDetached(s, now)).toBe(false);
  });
  it('gives legacy unlinked records a fresh timestamp instead of deleting them', () => {
    const s = initialState();
    s.tabs.push({ id: crypto.randomUUID(), spaceId: s.currentSpaceId, title: 'legacy', url: 'https://example.org/', protected: false });
    reconcile(s, [], crypto.randomUUID(), 365 * DAY);
    pruneDetached(s, 365 * DAY);
    expect(s.tabs).toHaveLength(1); expect(s.tabs[0].detachedAt).toBe(365 * DAY);
  });
  it('forget still removes a single recovery record', () => {
    const s = initialState(); reconcile(s, [tab(1)], crypto.randomUUID(), 1000); reconcile(s, [], crypto.randomUUID(), 2000);
    mutate(s, { type: 'forget', id: s.tabs[0].id });
    expect(s.tabs).toEqual([]); expect(s.activity).toEqual([]);
  });
});
