import type { Assignment, BrowserTab, State } from '../domain/model';
import type { Repository } from '../storage/repository';
import type { Browser } from './tabs';
import { storableUrl } from '../domain/privacy';
export class ArchiveProtectionError extends Error {}
export function closeBlock(s: State, t: Assignment, tab: BrowserTab): string | undefined {
  if (tab.incognito || !storableUrl(tab.url, s.settings)) return '保存対象外';
  if (t.url !== tab.url || tab.pendingUrl || tab.status !== 'complete') return '読み込み中・URL変更';
  if (tab.active) return '使用中';
  if (tab.pinned || s.pins.some(p => p.tabUid === t.id)) return '固定';
  if (s.favorites.some(f => f.tabUid === t.id)) return 'お気に入り';
  if (tab.audible) return '音声再生中';
  if (t.protected) return '保護';
  return undefined;
}
export function deadline(s: State, t: Assignment): number | undefined {
  const hours = s.spaces.find(x => x.id === t.spaceId)?.archiveHours ?? s.settings.archiveHours;
  const activity = s.activity.find(a => a.tabUid === t.id);
  if (!s.settings.detectionEnabled || !hours || !activity) return undefined;
  return activity.lastActiveAt + hours * 3_600_000;
}
export function archiveDecision(s: State, t: Assignment, tab: BrowserTab, now: number): { due: boolean; canAutoClose: false; reason: string } {
  const block = closeBlock(s, t, tab);
  const dueAt = deadline(s, t);
  if (block) return { due: false, canAutoClose: false, reason: block };
  const snoozed = s.activity.find(a => a.tabUid === t.id)?.snoozedUntil ?? 0;
  if (dueAt === undefined || now < dueAt || now < snoozed) return { due: false, canAutoClose: false, reason: '期限前・無効' };
  // Chrome has no API proving arbitrary-page unsaved state is absent. Never infer safety from discarded/autoDiscardable.
  return { due: true, canAutoClose: false, reason: '未保存状態を確認できないため、自動では閉じません' };
}
export function prune(s: State, now: number): boolean {
  const before = s.archive.length;
  const cutoff = now - s.settings.retentionDays * 86400000;
  // Incomplete operations must remain reviewable; they may temporarily consume the configured capacity.
  const unfinished = s.archive.filter(a => ['pending', 'uncertain', 'restoring'].includes(a.status));
  const finished = s.archive.filter(a => !unfinished.includes(a) && a.archivedAt >= cutoff).sort((a, b) => b.archivedAt - a.archivedAt);
  s.archive = [...unfinished, ...finished.slice(0, Math.max(0, s.settings.maxArchive - unfinished.length))];
  return s.archive.length !== before;
}
export async function archiveManually(s: State, t: Assignment & { tabId: number }, expectedUrl: string, browser: Browser, repo: Repository, reason: 'manual' | 'expired' = 'manual'): Promise<void> {
  const current = await browser.get(t.tabId);
  const block = closeBlock(s, t, current);
  if (block || current.url !== expectedUrl) throw new ArchiveProtectionError(`アーカイブを中止しました: ${block ?? '確認後にURLが変わりました'}`);
  if (s.archive.some(a => a.tabUid === t.id && ['pending', 'uncertain', 'restoring'].includes(a.status))) throw new Error('前回の結果不明レコードを確認・削除してから再操作してください');
  prune(s, Date.now());
  if (s.archive.length >= s.settings.maxArchive) throw new Error('アーカイブが上限です。履歴を整理してください');
  const record: State['archive'][number] = { id: crypto.randomUUID(), tabUid: t.id, spaceId: t.spaceId, folderId: t.folderId, title: t.title, url: t.url, lastActiveAt: s.activity.find(a => a.tabUid === t.id)?.lastActiveAt ?? Date.now(), archivedAt: Date.now(), reason, status: 'pending' };
  s.archive.unshift(record);
  await repo.save(s); // Failure here must make remove unreachable.
  const fresh = await browser.get(t.tabId).catch(() => undefined);
  if (!fresh || closeBlock(s, t, fresh) || fresh.url !== expectedUrl) {
    record.status = 'failed'; await repo.save(s); throw new ArchiveProtectionError('タブの状態が変わったため閉じませんでした');
  }
  try { await browser.remove(t.tabId); } catch { record.status = 'uncertain'; await repo.save(s); throw new Error('閉鎖結果を確認できません。履歴と実際のタブを確認してください'); }
  record.status = 'closed';
  s.candidates = s.candidates.filter(c => c.tabUid !== t.id);
  s.tabs = s.tabs.filter(x => x.id !== t.id); s.activity = s.activity.filter(a => a.tabUid !== t.id);
  await repo.save(s);
}

/** A persisted review queue, refreshed by alarms/events. It never authorizes closing by itself. */
export function reviewCandidates(s: State, live: BrowserTab[], now: number): void {
  const previous = new Map(s.candidates.map(c => [c.tabUid, c]));
  const actual = new Map(live.map(t => [t.id, t]));
  s.candidates = [];
  for (const t of s.tabs) {
    const tab = t.tabId === undefined ? undefined : actual.get(t.tabId);
    if (!tab || !archiveDecision(s, t, tab, now).due) continue;
    const dueAt = Math.max(deadline(s, t)!, s.activity.find(a => a.tabUid === t.id)?.snoozedUntil ?? 0);
    const old = previous.get(t.id);
    s.candidates.push(old?.dueAt === dueAt ? old : { tabUid: t.id, dueAt, detectedAt: now });
  }
}
export function snoozeCandidates(s: State, ids: string[], now: number): number {
  const candidates = new Set(s.candidates.map(c => c.tabUid));
  let count = 0;
  for (const uid of new Set(ids)) {
    const t = s.tabs.find(t => t.id === uid); const activity = s.activity.find(a => a.tabUid === uid);
    if (!t || !activity || !candidates.has(uid)) continue;
    const hours = s.spaces.find(x => x.id === t.spaceId)?.archiveHours ?? s.settings.archiveHours;
    activity.snoozedUntil = now + (hours || 12) * 3600000; count++;
  }
  s.candidates = s.candidates.filter(c => !ids.includes(c.tabUid));
  return count;
}
