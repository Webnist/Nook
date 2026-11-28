import { describe, expect, it } from 'vitest';
import { initialState, type Snapshot } from '../src/domain/model';
import { reconcile, binding } from '../src/services/tabs';
import { archiveDecision, archiveManually, closeBlock, deadline, prune } from '../src/services/archive';
import { Repository } from '../src/storage/repository';
import { FakeBrowser, MemoryStore, tab } from './helpers';
import { Controller } from '../src/services/controller';
function fixture() {
  const s = initialState(); s.settings.detectionEnabled = true; const epoch = crypto.randomUUID();
  const browser = new FakeBrowser(); const store = new MemoryStore(); const repo = new Repository(store);
  reconcile(s, browser.tabs, epoch, 1000); return { s, epoch, t: binding(s, s.tabs[0].id, epoch), browser, store, repo };
}
describe('Phase 3 archive safety gate', () => {
  it('uses last active time and exact 12-hour boundary; safety-unknown never auto-closes', () => {
    const { s, t, browser } = fixture(); const at = 1000 + 12 * 3600000;
    expect(archiveDecision(s, t, browser.tabs[0], at - 1).due).toBe(false);
    expect(archiveDecision(s, t, browser.tabs[0], at)).toMatchObject({ due: true, canAutoClose: false });
    browser.tabs[0].discarded = true; expect(archiveDecision(s, t, browser.tabs[0], at).canAutoClose).toBe(false);
    s.spaces[0].archiveHours = 0; expect(deadline(s, t)).toBeUndefined();
    s.spaces[0].archiveHours = 1; expect(deadline(s, t)).toBe(1000 + 3600000);
    s.settings.detectionEnabled = false; expect(deadline(s, t)).toBeUndefined();
  });
  it.each([{ active: true }, { pinned: true }, { audible: true }, { incognito: true }, { status: 'loading' }, { pendingUrl: 'https://example.org/next' }, { url: 'chrome://settings' }, { url: 'https://example.org/changed' }])('protects browser condition %j', async changes => {
    const { s, t, browser, repo } = fixture(); Object.assign(browser.tabs[0], changes);
    await expect(archiveManually(s, t, t.url, browser, repo)).rejects.toThrow(); expect(browser.removed).toEqual([]);
  });
  it('protects explicit and app pins, including active tabs in another window', () => {
    const { s, t } = fixture(); t.protected = true; expect(closeBlock(s, t, tab())).toBe('保護');
    t.protected = false; s.pins.push({ id: crypto.randomUUID(), spaceId: t.spaceId, tabUid: t.id, title: t.title, url: t.url });
    expect(closeBlock(s, t, tab())).toBe('固定'); s.pins = []; expect(closeBlock(s, t, tab(1, { windowId: 7, active: true }))).toBe('使用中');
  });
  it('saves and reads back before close, then records result', async () => {
    const { s, t, browser, repo, store } = fixture();
    browser.onRemove = () => { expect((store.values.get('state') as typeof s).archive[0].status).toBe('pending'); };
    await archiveManually(s, t, t.url, browser, repo);
    expect(s.archive[0].status).toBe('closed'); expect(browser.removed).toEqual([1]); expect(s.tabs).toHaveLength(0);
  });
  it('never closes after quota/storage failure', async () => {
    const { s, t, browser, repo, store } = fixture(); store.failWrite = true;
    await expect(archiveManually(s, t, t.url, browser, repo)).rejects.toThrow('QUOTA'); expect(browser.removed).toEqual([]);
  });
  it('readback mismatch prevents closing', async () => {
    const { s, t, browser, store } = fixture();
    const repo = new Repository({ ...store, clear: () => store.clear(), set: (k, v) => store.set(k, v), get: async k => { const v = await store.get(k); if (k === 'state' && v) (v as typeof s).revision++; return v; } });
    await expect(archiveManually(s, t, t.url, browser, repo)).rejects.toThrow('保存結果'); expect(browser.removed).toEqual([]);
  });
  it('rechecks activation after storage writes', async () => {
    const { s, t, browser, repo } = fixture(); let gets = 0; browser.beforeGet = () => { if (++gets === 2) browser.tabs[0].active = true; };
    await expect(archiveManually(s, t, t.url, browser, repo)).rejects.toThrow('状態が変わった'); expect(browser.removed).toEqual([]); expect(s.archive[0].status).toBe('failed');
  });
  it('does not close when confirmed URL differs or history capacity is full', async () => {
    const { s, t, browser, repo } = fixture();
    await expect(archiveManually(s, t, 'https://other.test/', browser, repo)).rejects.toThrow();
    s.settings.maxArchive = 1; s.archive.push({ id: crypto.randomUUID(), tabUid: crypto.randomUUID(), spaceId: t.spaceId, title: 'old', url: t.url, lastActiveAt: 1000, archivedAt: Date.now(), reason: 'manual', status: 'closed' });
    await expect(archiveManually(s, t, t.url, browser, repo)).rejects.toThrow('上限'); expect(browser.removed).toEqual([]);
  });
  it('restores by URL once; repeated click cannot create a duplicate', async () => {
    const { s, t, browser, repo, epoch } = fixture(); await archiveManually(s, t, t.url, browser, repo); const id = s.archive[0].id;
    const c = new Controller(repo, browser, epoch); await c.execute({ type: 'restore', ids: [id] });
    await expect(c.execute({ type: 'restore', ids: [id] })).rejects.toThrow(); expect(browser.created).toEqual([t.url]);
    expect((await c.sync() as Snapshot).state.tabs[0].spaceId).toBe(t.spaceId);
  });
  it('marks interrupted pending operations uncertain on worker restart and never repeats them', async () => {
    const { s, t, browser, repo, epoch } = fixture(); await archiveManually(s, t, t.url, browser, repo);
    s.archive[0].status = 'restoring'; await repo.save(s);
    const c = new Controller(repo, browser, epoch); const snap = await c.sync() as Snapshot;
    expect(snap.state.archive[0].status).toBe('uncertain'); expect(browser.created).toEqual([]);
  });
  it('retains unresolved operations but expires finished history', () => {
    const { s, t } = fixture(); const now = Date.now();
    s.archive = ['closed', 'uncertain'].map(status => ({ id: crypto.randomUUID(), tabUid: t.id, spaceId: t.spaceId, title: t.title, url: t.url, lastActiveAt: 1, archivedAt: 1, reason: 'manual' as const, status: status as 'closed' | 'uncertain' }));
    prune(s, now); expect(s.archive).toHaveLength(1); expect(s.archive[0].status).toBe('uncertain');
  });
});
