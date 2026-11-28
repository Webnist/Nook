import { z } from 'zod';
import { spaceSchema, folderSchema, pinSchema, favoriteSchema, archiveSchema, settingsSchema, validateState, type State } from './model';
import { storableUrl } from './privacy';
const transferSchema = z.object({ format: z.enum(['nook', 'chrome-spaces']), version: z.literal(1), spaces: z.array(spaceSchema).min(1).max(100), folders: z.array(folderSchema).max(1000), pins: z.array(pinSchema).max(5000), favorites: z.array(favoriteSchema).max(100).optional(), settings: settingsSchema, archive: z.array(archiveSchema).max(5000).optional() }).strict();
export function exportData(s: State, includeArchive: boolean): string {
  return JSON.stringify({ format: 'nook', version: 1, spaces: s.spaces, folders: s.folders, pins: s.pins.map(({ tabUid: _tabUid, ...p }) => p), favorites: s.favorites.map(({ tabUid: _tabUid, ...f }) => f), settings: s.settings, ...(includeArchive ? { archive: s.archive } : {}) }, null, 2);
}
export function importData(state: State, json: string): void {
  const s = structuredClone(state);
  if (json.length > 4_000_000) throw new Error('JSONは4MB以下にしてください');
  const d = transferSchema.parse(JSON.parse(json));
  const allIds = [...d.spaces, ...d.folders, ...d.pins, ...(d.archive ?? [])].map(x => x.id);
  if (new Set(allIds).size !== allIds.length) throw new Error('重複IDがあります');
  const mapping = new Map(allIds.map(id => [id, crypto.randomUUID()]));
  const get = (id: string): string => { const v = mapping.get(id); if (!v) throw new Error('参照先がありません'); return v; };
  const spaceIds = new Set(d.spaces.map(x => x.id));
  for (const x of [...d.folders, ...d.pins, ...(d.archive ?? [])]) {
    if (!spaceIds.has(x.spaceId)) throw new Error('importの所属Spaceが不正です');
    if ('folderId' in x && x.folderId && !d.folders.some(f => f.id === x.folderId && f.spaceId === x.spaceId)) throw new Error('importのフォルダが不正です');
  }
  s.settings = { ...d.settings, detectionEnabled: false, autoArchive: false, hideOtherSpaces: s.settings.hideOtherSpaces, excludedHosts: [...new Set([...s.settings.excludedHosts, ...d.settings.excludedHosts])], keepAwakeHosts: [...new Set([...s.settings.keepAwakeHosts, ...d.settings.keepAwakeHosts])].slice(0, 100) };
  for (const x of [...d.pins, ...(d.favorites ?? []), ...(d.archive ?? [])]) if (!storableUrl(x.url, s.settings)) throw new Error('importに保存禁止URLが含まれています');
  s.spaces.push(...d.spaces.map(x => ({ ...x, id: get(x.id) })));
  s.folders.push(...d.folders.map(x => ({ ...x, id: get(x.id), spaceId: get(x.spaceId) })));
  s.pins.push(...d.pins.map(x => ({ ...x, id: get(x.id), spaceId: get(x.spaceId), folderId: x.folderId ? get(x.folderId) : undefined, tabUid: undefined })));
  const known = new Set(s.favorites.map(f => f.url));
  for (const f of d.favorites ?? []) if (!known.has(f.url) && s.favorites.length < 100) { s.favorites.push({ id: crypto.randomUUID(), title: f.title, url: f.url }); known.add(f.url); }
  s.archive.push(...(d.archive ?? []).map(x => ({ ...x, id: get(x.id), spaceId: get(x.spaceId), folderId: x.folderId ? get(x.folderId) : undefined, tabUid: crypto.randomUUID(), status: 'closed' as const })));
  Object.assign(state, validateState(s));
}
