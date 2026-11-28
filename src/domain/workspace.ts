import type { Command } from './commands';
import type { Space, State } from './model';
import { storableUrl, redact } from './privacy';
/** Moves a tab or pin (and its bound pin/tab) into a Space, optionally into one of its folders. */
function moveItem(s: State, kind: 'tabs' | 'pins', id: string, spaceId: string, folderId?: string): void {
  requireItem(s.spaces, spaceId);
  if (folderId && requireItem(s.folders, folderId).spaceId !== spaceId) throw new Error('フォルダのSpaceが不正です');
  const item = requireItem<{ id: string; spaceId: string; folderId?: string }>(s[kind], id);
  Object.assign(item, { spaceId, folderId });
  if (kind === 'tabs') for (const p of s.pins.filter(p => p.tabUid === id)) Object.assign(p, { spaceId, folderId });
  else { const pin = requireItem(s.pins, id); if (pin.tabUid) Object.assign(requireItem(s.tabs, pin.tabUid), { spaceId, folderId }); }
}
/** Takes the item out and puts it right before/after targetId, or at the end without a target. */
function reposition(list: { id: string }[], id: string, targetId: string | undefined, after: boolean): void {
  const from = list.findIndex(x => x.id === id); if (from < 0) return;
  const [item] = list.splice(from, 1);
  const to = targetId === undefined ? -1 : list.findIndex(x => x.id === targetId);
  if (to < 0) list.push(item); else list.splice(after ? to + 1 : to, 0, item);
}
export function requireItem<T extends { id: string }>(items: T[], id: string): T {
  const item = items.find(x => x.id === id);
  if (!item) throw new Error('対象が見つかりません。最新の状態を確認してください。');
  return item;
}
/** Drops a tab record and everything keyed by it. Pins keep their URL and only lose the live link. */
export function forgetTab(s: State, uid: string): void {
  s.candidates = s.candidates.filter(x => x.tabUid !== uid);
  s.tabs = s.tabs.filter(t => t.id !== uid); s.activity = s.activity.filter(a => a.tabUid !== uid);
  for (const pin of s.pins) if (pin.tabUid === uid) delete pin.tabUid;
  for (const f of s.favorites) if (f.tabUid === uid) delete f.tabUid;
}
export function switchSpace(s: State, spaceId: string): void {
  requireItem(s.spaces, spaceId); s.currentSpaceId = spaceId;
}
export function mutate(s: State, c: Command): boolean {
  switch (c.type) {
    case 'switch': switchSpace(s, c.spaceId); break;
    case 'step': switchSpace(s, s.spaces[(s.spaces.findIndex(x => x.id === s.currentSpaceId) + c.delta + s.spaces.length) % s.spaces.length].id); break;
    case 'space-save': {
      const values = { name: c.name, icon: c.icon, color: c.color, archiveHours: c.archiveHours };
      // image: undefined keeps the current one, null removes it.
      const withImage = <T extends { image?: string }>(item: T) => { if (c.image === null) delete item.image; else if (c.image) item.image = c.image; return item; };
      if (c.id) withImage(Object.assign(requireItem(s.spaces, c.id), values));
      else { const item = withImage<Space>({ id: crypto.randomUUID(), ...values }); s.spaces.push(item); switchSpace(s, item.id); }
      break;
    }
    case 'space-delete': {
      requireItem(s.spaces, c.id); requireItem(s.spaces, c.target);
      if (s.spaces.length === 1 || c.id === c.target) throw new Error('別の移動先Spaceを指定してください');
      for (const item of [...s.tabs, ...s.folders, ...s.pins, ...s.archive]) if (item.spaceId === c.id) item.spaceId = c.target;
      s.spaces = s.spaces.filter(x => x.id !== c.id);
      if (s.currentSpaceId === c.id) switchSpace(s, c.target);
      break;
    }
    case 'reorder': {
      const list: { id: string; spaceId?: string; folderId?: string }[] = s[c.kind];
      const item = requireItem(list, c.id);
      const siblings = list.filter(x => x.spaceId === item.spaceId && x.folderId === item.folderId);
      const other = siblings[siblings.indexOf(item) + c.delta];
      if (other) { const a = list.indexOf(item); const b = list.indexOf(other); [list[a], list[b]] = [list[b], list[a]]; }
      break;
    }
    case 'folder-save': {
      requireItem(s.spaces, c.spaceId);
      const uid = c.id; const values = { spaceId: c.spaceId, name: c.name, kind: c.kind, color: c.color, collapsed: c.collapsed };
      if (uid) { const f = requireItem(s.folders, uid); if (f.spaceId !== c.spaceId) throw new Error('フォルダのSpace変更はできません'); Object.assign(f, values); }
      else s.folders.push({ id: crypto.randomUUID(), ...values });
      break;
    }
    case 'folder-delete':
      requireItem(s.folders, c.id); s.folders = s.folders.filter(f => f.id !== c.id);
      for (const item of [...s.tabs, ...s.pins, ...s.archive]) if (item.folderId === c.id) delete item.folderId;
      break;
    case 'move': moveItem(s, c.kind, c.id, c.spaceId, c.folderId); break;
    case 'place': {
      moveItem(s, c.kind, c.id, c.spaceId, c.folderId);
      let kind = c.kind; let id = c.id;
      if (c.asPin) {
        if (c.kind !== 'tabs') throw new Error('固定できるのはタブです');
        const t = requireItem(s.tabs, c.id);
        if (!storableUrl(t.url, s.settings)) throw new Error('このURLは保存対象外です');
        let pin = s.pins.find(p => p.tabUid === t.id);
        if (!pin) { pin = { id: crypto.randomUUID(), tabUid: t.id, spaceId: t.spaceId, folderId: t.folderId, title: t.title, url: t.url }; s.pins.push(pin); }
        kind = 'pins'; id = pin.id;
      }
      const list: { id: string; spaceId: string; folderId?: string }[] = s[kind];
      // A target outside the destination (other Space/folder, or gone) just appends.
      const target = list.find(x => x.id === c.targetId && x.id !== id && x.spaceId === c.spaceId && x.folderId === c.folderId);
      reposition(list, id, target?.id, c.after);
      break;
    }
    case 'position': {
      const list: { id: string; spaceId?: string }[] = s[c.kind];
      const item = requireItem(list, c.id); const target = requireItem(list, c.targetId);
      if (item.spaceId !== target.spaceId) throw new Error('別のSpaceのフォルダとは並べ替えできません');
      if (item !== target) reposition(list, c.id, c.targetId, c.after);
      break;
    }
    case 'protect': requireItem(s.tabs, c.id).protected = c.value; break;
    case 'keep-awake': { const t = requireItem(s.tabs, c.id); if (c.value) t.keepAwake = true; else delete t.keepAwake; break; }
    case 'pin-keep-awake': { const p = requireItem(s.pins, c.id); if (c.value) p.keepAwake = true; else delete p.keepAwake; break; }
    case 'keep-awake-host': {
      const rest = s.settings.keepAwakeHosts.filter(h => h !== c.host);
      if (c.value && rest.length >= 100) throw new Error('休止しないサイトは100件までです');
      s.settings.keepAwakeHosts = c.value ? [...rest, c.host] : rest;
      break;
    }
    case 'pin': {
      const t = requireItem(s.tabs, c.id);
      if (!storableUrl(t.url, s.settings)) throw new Error('このURLは保存対象外です');
      if (!s.pins.some(p => p.tabUid === t.id)) s.pins.push({ id: crypto.randomUUID(), tabUid: t.id, spaceId: t.spaceId, folderId: t.folderId, title: t.title, url: t.url });
      break;
    }
    case 'unpin': requireItem(s.pins, c.id); s.pins = s.pins.filter(p => p.id !== c.id); break;
    case 'favorite': {
      const t = requireItem(s.tabs, c.id);
      if (!storableUrl(t.url, s.settings)) throw new Error('このURLは保存対象外です');
      if (s.favorites.some(f => f.tabUid === t.id)) break;
      if (s.favorites.length >= 100) throw new Error('お気に入りは100件までです');
      s.favorites.push({ id: crypto.randomUUID(), tabUid: t.id, title: t.title, url: t.url });
      break;
    }
    case 'unfavorite': requireItem(s.favorites, c.id); s.favorites = s.favorites.filter(f => f.id !== c.id); break;
    case 'archive-resolve': {
      const entry = requireItem(s.archive, c.id);
      if (!['uncertain', 'pending', 'restoring'].includes(entry.status)) throw new Error('結果不明の履歴ではありません');
      entry.status = 'closed'; break;
    }
    case 'archive-delete': s.archive = s.archive.filter(a => !c.ids.includes(a.id)); break;
    case 'settings': s.settings = c.value; redact(s); break;
    case 'forget': {
      const t = requireItem(s.tabs, c.id);
      if (t.tabId !== undefined) throw new Error('開いているタブは復旧候補から削除できません');
      forgetTab(s, c.id);
      break;
    }
    default: return false;
  }
  return true;
}
