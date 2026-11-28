import type { BrowserTab, State, Assignment } from '../domain/model';
import { storableUrl } from '../domain/privacy';
import { forgetTab } from '../domain/workspace';
/** Upper bound for unlinked (recovery) records, far below the 20000-tab schema limit. */
export const MAX_DETACHED = 500;
export interface Browser {
  list(): Promise<BrowserTab[]>;
  get(id: number): Promise<BrowserTab>;
  create(url?: string, windowId?: number): Promise<BrowserTab>;
  activate(id: number): Promise<void>;
  /** Loads url in an existing tab (used to return a pinned tab to its pinned URL). */
  navigate(id: number, url: string): Promise<void>;
  remove(id: number): Promise<void>;
  /** Chrome Split View (tabs.createSplit, Chrome 155+). Undefined or throwing when unsupported. */
  split?(a: number, b: number): Promise<void>;
  unsplit?(splitViewId: number): Promise<void>;
}
/** tabs.SPLIT_VIEW_ID_NONE */
export const NO_SPLIT = -1;
/** A pinned tab has wandered when its page differs from the pinned URL (the #fragment is ignored). */
export function wandered(pinUrl: string, current: string): boolean {
  const strip = (u: string) => u.split('#')[0];
  return current !== '' && strip(pinUrl) !== strip(current);
}
export const isSplit = (t: Pick<BrowserTab, 'splitViewId'>) => t.splitViewId !== undefined && t.splitViewId !== NO_SPLIT;
export function reconcile(s: State, live: BrowserTab[], epoch: string, now: number): void {
  const eligible = live.filter(t => !t.incognito);
  const seen = new Set(eligible.map(t => t.id));
  for (const t of s.tabs) {
    if (t.sessionEpoch !== epoch || t.tabId === undefined || !seen.has(t.tabId)) { delete t.tabId; delete t.sessionEpoch; delete t.windowId; }
    if (t.tabId === undefined) t.detachedAt ??= now; else delete t.detachedAt;
  }
  const assigned = new Map(s.tabs.filter(t => t.tabId !== undefined).map(t => [t.tabId, t]));
  const activity = new Map(s.activity.map(a => [a.tabUid, a]));
  for (const tab of eligible) {
    let t = assigned.get(tab.id);
    const allowed = storableUrl(tab.url, s.settings);
    if (!t) {
      const opener = assigned.get(tab.openerTabId);
      t = { id: crypto.randomUUID(), tabId: tab.id, sessionEpoch: epoch, windowId: tab.windowId, spaceId: opener?.spaceId ?? s.currentSpaceId, title: '', url: '', protected: false };
      s.tabs.push(t); assigned.set(tab.id, t);
      const a = { tabUid: t.id, lastActiveAt: now, observedAt: now }; s.activity.push(a); activity.set(t.id, a);
    }
    t.url = allowed ? tab.url : ''; t.title = allowed ? tab.title.slice(0, 500) : '保存対象外のタブ'; t.windowId = tab.windowId;
    let a = activity.get(t.id);
    if (!a) { a = { tabUid: t.id, lastActiveAt: now, observedAt: now }; s.activity.push(a); activity.set(t.id, a); }
    // Active throughout a long reading session counts as in use, not just the activation instant.
    if ((tab.active && now - a.lastActiveAt >= 60_000) || (a.wasActive && !tab.active)) a.lastActiveAt = now;
    else if (tab.lastAccessed !== undefined && Number.isFinite(tab.lastAccessed)) a.lastActiveAt = Math.max(a.lastActiveAt, Math.min(tab.lastAccessed, now));
    a.wasActive = tab.active;
  }
}
/** Tabs the user closed during this browser session are gone on purpose, not lost: drop their records. */
export function forgetClosed(s: State, closed: ReadonlySet<number>, epoch: string): void {
  for (const t of s.tabs.filter(t => t.sessionEpoch === epoch && t.tabId !== undefined && closed.has(t.tabId))) forgetTab(s, t.id);
}
/** Recovery records expire with the history retention period and are capped, newest kept. */
export function pruneDetached(s: State, now: number): boolean {
  const cutoff = now - s.settings.retentionDays * 86_400_000;
  const detached = s.tabs.filter(t => t.tabId === undefined).sort((a, b) => (b.detachedAt ?? now) - (a.detachedAt ?? now));
  const drop = detached.filter((t, i) => i >= MAX_DETACHED || (t.detachedAt ?? now) < cutoff);
  for (const t of drop) forgetTab(s, t.id);
  return drop.length > 0;
}
export function relink(s: State, oldId: string, liveId: string): void {
  const old = s.tabs.find(t => t.id === oldId); const live = s.tabs.find(t => t.id === liveId);
  if (!old || !live || old.id === live.id || old.tabId !== undefined || live.tabId === undefined) throw new Error('復旧対象が変わりました');
  if (s.pins.some(p => p.tabUid === liveId)) throw new Error('移動先の固定を解除してから関連付けてください');
  delete old.detachedAt;
  Object.assign(old, { tabId: live.tabId, sessionEpoch: live.sessionEpoch, windowId: live.windowId, url: live.url, title: live.title, protected: old.protected || live.protected });
  s.candidates = s.candidates.filter(c => c.tabUid !== oldId && c.tabUid !== liveId);
  s.tabs = s.tabs.filter(t => t.id !== liveId);
  s.activity = s.activity.filter(a => a.tabUid !== oldId && a.tabUid !== liveId);
  s.activity.push({ tabUid: oldId, lastActiveAt: Date.now(), observedAt: Date.now() });
}
export function binding(s: State, uid: string, epoch: string): Assignment & { tabId: number } {
  const t = s.tabs.find(t => t.id === uid);
  if (!t || t.tabId === undefined || t.sessionEpoch !== epoch) throw new Error('開いているタブとの関連付けがありません');
  return t as Assignment & { tabId: number };
}
