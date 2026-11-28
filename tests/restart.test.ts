import { describe, expect, it } from 'vitest';
import { initialState } from '../src/domain/model';
import { mutate } from '../src/domain/workspace';
import { reconcile, RESTORE_WINDOW } from '../src/services/tabs';
import { tab } from './helpers';

/** A session with tabs placed in a second Space and a folder, then a browser restart (new epoch, new ids). */
function beforeRestart() {
  const s = initialState(); const home = s.currentSpaceId; const before = crypto.randomUUID();
  reconcile(s, [
    tab(1, { url: 'https://example.org/docs', index: 0 }),
    tab(2, { url: 'https://example.org/dup', index: 1 }),
    tab(3, { url: 'https://example.org/dup', index: 2 }),
    tab(4, { url: 'https://example.org/other', windowId: 2, index: 0 }),
  ], before, 1000);
  mutate(s, { type: 'space-save', name: '仕事', icon: '◎', color: 'purple', archiveHours: null });
  const work = s.currentSpaceId;
  mutate(s, { type: 'folder-save', spaceId: work, name: '資料', kind: 'folder', color: 'blue', collapsed: false });
  const uid = (id: number) => s.tabs.find(t => t.tabId === id)!.id;
  const ids = { docs: uid(1), dupA: uid(2), dupB: uid(3), other: uid(4) };
  mutate(s, { type: 'move', kind: 'tabs', id: ids.docs, spaceId: work, folderId: s.folders[0].id });
  mutate(s, { type: 'move', kind: 'tabs', id: ids.dupB, spaceId: work });
  mutate(s, { type: 'pin', id: ids.docs });
  return { s, home, work, ids };
}

describe('Browser restart', () => {
  it('rebinds restored tabs by URL, keeping Space, folder and pin links', () => {
    const { s, work, ids } = beforeRestart();
    reconcile(s, [
      tab(101, { url: 'https://example.org/docs', windowId: 10, index: 0 }),
      tab(102, { url: 'https://example.org/dup', windowId: 10, index: 1 }),
      tab(103, { url: 'https://example.org/dup', windowId: 10, index: 2 }),
      tab(104, { url: 'https://example.org/other', windowId: 11, index: 0 }),
    ], crypto.randomUUID(), 2000);
    const docs = s.tabs.find(t => t.id === ids.docs)!;
    expect(docs.tabId).toBe(101); expect(docs.spaceId).toBe(work); expect(docs.folderId).toBe(s.folders[0].id); expect(docs.detachedAt).toBeUndefined();
    expect(s.pins[0].tabUid).toBe(ids.docs);
    // Same URL twice: paired by position, so the one moved to 仕事 stays the third tab.
    expect(s.tabs.find(t => t.id === ids.dupA)!.tabId).toBe(102);
    expect(s.tabs.find(t => t.id === ids.dupB)!.tabId).toBe(103);
    expect(s.tabs.find(t => t.id === ids.dupB)!.spaceId).toBe(work);
    expect(s.tabs.find(t => t.id === ids.other)!.tabId).toBe(104);
    expect(s.tabs).toHaveLength(4);
  });
  it('leaves ambiguous records as recovery candidates instead of guessing', () => {
    const { s, ids } = beforeRestart();
    reconcile(s, [
      tab(201, { url: 'https://example.org/dup', index: 0 }),
      tab(202, { url: 'https://example.org/docs', index: 1 }),
    ], crypto.randomUUID(), 2000);
    expect(s.tabs.find(t => t.id === ids.docs)!.tabId).toBe(202);
    for (const id of [ids.dupA, ids.dupB, ids.other]) { const t = s.tabs.find(x => x.id === id)!; expect(t.tabId).toBeUndefined(); expect(t.detachedAt).toBe(2000); }
    expect(s.tabs.find(t => t.tabId === 201)!.id).not.toBe(ids.dupA);
  });
  it('still rebinds tabs that Chrome restores a little later, but not after the restore window', () => {
    const { s, ids } = beforeRestart(); const after = crypto.randomUUID();
    reconcile(s, [tab(301, { url: 'https://example.org/elsewhere', index: 0 })], after, 2000);
    expect(s.tabs.find(t => t.id === ids.docs)!.tabId).toBeUndefined();
    reconcile(s, [tab(301, { url: 'https://example.org/elsewhere', index: 0 }), tab(302, { url: 'https://example.org/docs', index: 1 })], after, 2000 + 60_000);
    expect(s.tabs.find(t => t.id === ids.docs)!.tabId).toBe(302);
    expect(s.tabs.find(t => t.id === ids.docs)!.restoreUntil).toBeUndefined();
    reconcile(s, [tab(301, { url: 'https://example.org/elsewhere', index: 0 }), tab(302, { url: 'https://example.org/docs', index: 1 }), tab(303, { url: 'https://example.org/other', windowId: 2, index: 0 })], after, 2000 + RESTORE_WINDOW + 1);
    const other = s.tabs.find(t => t.id === ids.other)!;
    expect(other.tabId).toBeUndefined(); expect(other.restoreUntil).toBeUndefined();
  });
  it('does not touch bindings when the worker restarts within the same session', () => {
    const { s, ids } = beforeRestart(); const epoch = s.tabs[0].sessionEpoch!;
    reconcile(s, [tab(1, { url: 'https://example.org/docs', index: 0 }), tab(2, { url: 'https://example.org/dup', index: 1 }), tab(3, { url: 'https://example.org/dup', index: 2 }), tab(4, { url: 'https://example.org/other', windowId: 2, index: 0 })], epoch, 2000);
    expect(s.tabs.find(t => t.id === ids.dupB)!.tabId).toBe(3);
  });
});
