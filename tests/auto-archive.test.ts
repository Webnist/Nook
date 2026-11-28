import { describe, expect, it } from 'vitest';
import { initialState, type Snapshot } from '../src/domain/model';
import { reconcile } from '../src/services/tabs';
import { Repository } from '../src/storage/repository';
import { Controller } from '../src/services/controller';
import { FakeBrowser, MemoryStore, tab } from './helpers';
const hour = 3600000;
async function fixture(autoArchive: boolean, detectionEnabled = true) {
  const s = initialState(); Object.assign(s.settings, { detectionEnabled, autoArchive }); const epoch = crypto.randomUUID();
  const browser = new FakeBrowser(); browser.tabs = Array.from({ length: 4 }, (_, i) => tab(i + 1, { url: `https://example.org/${i + 1}` }));
  reconcile(s, browser.tabs, epoch, Date.now() - 13 * hour);
  const store = new MemoryStore(); const repo = new Repository(store); await repo.save(s);
  return { s, epoch, browser, repo, store, controller: new Controller(repo, browser, epoch) };
}
describe('Opt-in unattended archive', () => {
  it('is off by default for new and migrated settings', () => {
    expect(initialState().settings.autoArchive).toBe(false);
  });
  it('does nothing unless both detection and auto archive are enabled', async () => {
    for (const [auto, detect] of [[false, true], [true, false]] as const) {
      const { controller, browser } = await fixture(auto, detect);
      await controller.sync(); expect(browser.removed).toEqual([]);
    }
  });
  it('archives expired tabs on sync, saving each record before closing', async () => {
    const { controller, browser, store } = await fixture(true);
    const writesBefore = store.writes.length;
    browser.onRemove = () => { expect(store.writes.length).toBeGreaterThan(writesBefore); };
    const snap = await controller.sync() as Snapshot;
    expect(browser.removed.sort()).toEqual([1, 2, 3, 4]);
    expect(snap.state.archive.filter(a => a.status === 'closed' && a.reason === 'expired')).toHaveLength(4);
    expect(snap.state.tabs.filter(t => t.tabId !== undefined)).toHaveLength(0);
  });
  it('skips active, audible, protected and favorite tabs', async () => {
    const { s, controller, browser, repo } = await fixture(true);
    Object.assign(browser.tabs[0], { active: true }); Object.assign(browser.tabs[1], { audible: true });
    s.tabs[2].protected = true;
    s.favorites.push({ id: crypto.randomUUID(), title: 'fav', url: s.tabs[3].url, tabUid: s.tabs[3].id });
    await repo.save(s);
    const snap = await controller.sync() as Snapshot;
    expect(browser.removed).toEqual([]); expect(snap.state.archive).toEqual([]);
  });
  it('stops without closing when the record cannot be saved', async () => {
    const { controller, browser, store } = await fixture(true);
    store.failWrite = true;
    await expect(controller.sync()).rejects.toThrow(); expect(browser.removed).toEqual([]);
  });
  it('leaves tabs whose URL changed after detection open', async () => {
    const { controller, browser } = await fixture(true);
    browser.beforeGet = () => { browser.tabs[0].url = 'https://example.org/changed'; };
    await controller.sync();
    expect(browser.removed).not.toContain(1);
  });
});
