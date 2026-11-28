import { describe, expect, it, vi } from 'vitest';
import { initialState, type Snapshot } from '../src/domain/model';
import { reconcile } from '../src/services/tabs';
import { reviewCandidates, snoozeCandidates } from '../src/services/archive';
import { Repository } from '../src/storage/repository';
import { Controller } from '../src/services/controller';
import { FakeBrowser, MemoryStore, tab } from './helpers';
const hour = 3600000;
async function fixture(count = 3) {
  const s = initialState(); s.settings.detectionEnabled = true; const epoch = crypto.randomUUID();
  const browser = new FakeBrowser(); browser.tabs = Array.from({ length: count }, (_, i) => tab(i + 1, { url: `https://example.org/${i + 1}` }));
  reconcile(s, browser.tabs, epoch, Date.now() - 13 * hour);
  const repo = new Repository(new MemoryStore()); await repo.save(s);
  const controller = new Controller(repo, browser, epoch);
  return { s, epoch, browser, repo, controller };
}
describe('v1.0 review queue', () => {
  it('automatically adds expired tabs, persists candidates, and never closes on scheduled sync', async () => {
    const { controller, browser, repo } = await fixture();
    const snap = await controller.sync() as Snapshot;
    expect(snap.state.candidates).toHaveLength(3); expect((await repo.read()).candidates).toHaveLength(3); expect(browser.removed).toEqual([]);
    const detectedAt = snap.state.candidates[0].detectedAt;
    expect((await controller.sync() as Snapshot).state.candidates[0].detectedAt).toBe(detectedAt);
  });
  it('defaults to opt-in and excludes unknown initial timestamps', () => {
    const s = initialState(); const epoch = crypto.randomUUID(); reconcile(s, [tab()], epoch, 1000);
    reviewCandidates(s, [tab()], 1000 + 13 * hour); expect(s.candidates).toEqual([]);
    s.settings.detectionEnabled = true; reviewCandidates(s, [tab()], 1000); expect(s.candidates).toEqual([]);
  });
  it.each([{ active: true }, { pinned: true }, { audible: true }, { pendingUrl: 'https://other.test/' }, { status: 'loading' }])('removes an existing candidate after state changes %j', async changes => {
    const { controller, browser } = await fixture(1); expect((await controller.sync() as Snapshot).state.candidates).toHaveLength(1);
    Object.assign(browser.tabs[0], changes); expect((await controller.sync() as Snapshot).state.candidates).toHaveLength(0); expect(browser.removed).toEqual([]);
  });
  it('excludes app pins and explicitly protected tabs', async () => {
    const { controller } = await fixture(); const a = await controller.sync() as Snapshot;
    await controller.execute({ type: 'pin', id: a.state.tabs[0].id }); await controller.execute({ type: 'protect', id: a.state.tabs[1].id, value: true });
    expect((await controller.sync() as Snapshot).state.candidates.map(c => c.tabUid)).toEqual([a.state.tabs[2].id]);
  });
  it('snoozes once without rewriting last use, persists across worker restart, and returns after configured interval', async () => {
    const { controller, browser, repo, epoch } = await fixture(1); const a = await controller.sync() as Snapshot; const id = a.state.tabs[0].id;
    await controller.execute({ type: 'snooze-candidates', ids: [id] });
    const b = await new Controller(repo, browser, epoch).sync() as Snapshot;
    expect(b.state.candidates).toHaveLength(0); expect(b.state.activity[0].lastActiveAt).toBe(a.state.activity[0].lastActiveAt);
    const until = b.state.activity[0].snoozedUntil!; reviewCandidates(b.state, browser.tabs, until - 1); expect(b.state.candidates).toHaveLength(0);
    reviewCandidates(b.state, browser.tabs, until); expect(b.state.candidates).toHaveLength(1);
  });
  it('honors per-Space snooze interval and moving to fixed area', async () => {
    const { s, browser, controller } = await fixture(2); s.spaces[0].archiveHours = 1; reviewCandidates(s, browser.tabs, Date.now()); const now = Date.now();
    snoozeCandidates(s, [s.tabs[0].id], now); expect(s.activity[0].snoozedUntil).toBe(now + hour);
    const a = await controller.sync() as Snapshot;
    const b = await controller.execute({ type: 'pin-candidates', ids: a.state.candidates.map(c => c.tabUid) }) as Snapshot;
    expect(b.state.candidates).toHaveLength(0); expect(b.state.pins).toHaveLength(2); expect(browser.removed).toEqual([]);
  });
  it('requires explicit confirmation for bulk close and handles empty/malformed selection', async () => {
    const { controller, browser } = await fixture(); const a = await controller.sync() as Snapshot;
    const items = a.state.tabs.map(t => ({ id: t.id, expectedUrl: t.url }));
    await expect(controller.execute({ type: 'archive-candidates', items })).rejects.toThrow('形式');
    await expect(controller.execute({ type: 'archive-candidates', items: [], confirmed: true })).rejects.toThrow('形式'); expect(browser.removed).toEqual([]);
  });
  it('bulk close skips newly protected and URL-changed tabs; others save before close', async () => {
    const { controller, browser, repo } = await fixture(); const a = await controller.sync() as Snapshot;
    const items = a.state.tabs.map(t => ({ id: t.id, expectedUrl: t.url }));
    let gets = 0;
    browser.beforeGet = () => { gets++; if (gets === 2) browser.tabs.find(t => t.id === 1)!.audible = true; };
    browser.tabs.find(t => t.id === 2)!.url = 'https://example.org/changed';
    browser.onRemove = () => { const saved = (repo.store as MemoryStore).values.get('state') as typeof a.state; expect(saved.archive.some(a => a.status === 'pending')).toBe(true); };
    const b = await controller.execute({ type: 'archive-candidates', items, confirmed: true }) as Snapshot;
    expect(browser.removed).toEqual([3]); expect(b.batchResult).toEqual({ closed: 1, skipped: 2 }); expect(b.state.archive.filter(a => a.status === 'closed')).toHaveLength(1);
  });
  it('a storage failure stops the entire remaining batch without closing', async () => {
    const { controller, browser, repo } = await fixture(); const a = await controller.sync() as Snapshot;
    (repo.store as MemoryStore).failWrite = true;
    await expect(controller.execute({ type: 'archive-candidates', items: a.state.tabs.map(t => ({ id: t.id, expectedUrl: t.url })), confirmed: true })).rejects.toThrow('一括処理を停止');
    expect(browser.removed).toEqual([]);
  });
  it('two simultaneous confirmations do not close any tab twice', async () => {
    const { controller, browser } = await fixture(); const a = await controller.sync() as Snapshot;
    const command = { type: 'archive-candidates' as const, items: a.state.tabs.map(t => ({ id: t.id, expectedUrl: t.url })), confirmed: true as const };
    const replies = await Promise.all([controller.execute(command), controller.execute(command)]) as Snapshot[];
    expect(browser.removed).toEqual([1, 2, 3]); expect(replies[1].batchResult).toEqual({ closed: 0, skipped: 3 });
  });
  it('a partial batch interruption keeps earlier archive records and never replays on restart', async () => {
    const { controller, browser, repo, epoch } = await fixture(); const a = await controller.sync() as Snapshot;
    const remove = browser.remove.bind(browser); vi.spyOn(browser, 'remove').mockImplementation(async id => { if (id === 2) throw new Error('browser failure'); return remove(id); });
    await expect(controller.execute({ type: 'archive-candidates', items: a.state.tabs.map(t => ({ id: t.id, expectedUrl: t.url })), confirmed: true })).rejects.toThrow('1件閉鎖済み');
    const b = await new Controller(repo, browser, epoch).sync() as Snapshot;
    expect(browser.removed).toEqual([1]); expect(b.state.archive.map(a => a.status)).toContain('uncertain'); expect(browser.tabs.map(t => t.id)).toEqual([2, 3]);
  });
  it('API permission failure does not mutate storage or close tabs', async () => {
    const { controller, browser, repo } = await fixture(); const before = await repo.read();
    vi.spyOn(browser, 'list').mockRejectedValue(new Error('permission denied'));
    await expect(controller.sync()).rejects.toThrow('permission'); expect(await repo.read()).toEqual(before); expect(browser.removed).toEqual([]);
  });
});
