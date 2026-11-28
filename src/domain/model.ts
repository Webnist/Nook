import { z } from 'zod';

export const id = z.string().uuid();
export const name = z.string().trim().min(1).max(80);
export const color = z.enum(['blue', 'purple', 'green', 'orange', 'pink', 'grey']);
/** Lower-case host name, as typed in the host lists of the settings. */
export const hostName = z.string().trim().toLowerCase().regex(/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/);
export const hours = z.union([z.literal(0), z.literal(1), z.literal(6), z.literal(12), z.literal(24), z.literal(168)]);
/** A small raster image (64px, made in the panel) used instead of the icon character. Only data: PNG/WebP/JPEG. */
export const spaceImage = z.string().max(24000).regex(/^data:image\/(png|webp|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/, '画像の形式が不正です');
export const spaceSchema = z.object({ id, name, icon: z.string().max(8), image: spaceImage.optional(), color, archiveHours: hours.nullable() }).strict();
export const folderSchema = z.object({ id, spaceId: id, name, kind: z.enum(['folder', 'group']), color, collapsed: z.boolean() }).strict();
export const pinSchema = z.object({ id, spaceId: id, folderId: id.optional(), title: z.string().max(500), url: z.string().max(8192), tabUid: id.optional(), keepAwake: z.boolean().optional() }).strict();
export const tabSchema = z.object({ id, tabId: z.number().int().nonnegative().optional(), sessionEpoch: id.optional(), windowId: z.number().int().optional(), spaceId: id, folderId: id.optional(), title: z.string().max(500), url: z.string().max(8192), protected: z.boolean(), detachedAt: z.number().nonnegative().optional(), position: z.number().int().nonnegative().optional(), restoreUntil: z.number().nonnegative().optional(), keepAwake: z.boolean().optional(), parkedAt: z.number().nonnegative().optional() }).strict();
export const favoriteSchema = z.object({ id, title: z.string().max(500), url: z.string().max(8192), tabUid: id.optional() }).strict();
export const activitySchema = z.object({ tabUid: id, lastActiveAt: z.number().nonnegative(), observedAt: z.number().nonnegative(), wasActive: z.boolean().optional(), snoozedUntil: z.number().nonnegative().optional() }).strict();
export const archiveSchema = z.object({ id, tabUid: id, spaceId: id, folderId: id.optional(), title: z.string().max(500), url: z.string().max(8192), lastActiveAt: z.number().nonnegative(), archivedAt: z.number().nonnegative(), reason: z.enum(['manual', 'expired']), status: z.enum(['pending', 'closed', 'uncertain', 'restoring', 'restored', 'failed']) }).strict();
export const settingsSchema = z.object({
  detectionEnabled: z.boolean(), archiveHours: hours,
  retentionDays: z.number().int().min(1).max(365), maxArchive: z.number().int().min(1).max(5000),
  excludedHosts: z.array(hostName).max(100),
  theme: z.enum(['system', 'light', 'dark']), swipeThreshold: z.number().int().min(60).max(300),
  // Added after v1.0 data existed: defaults keep old stored settings valid.
  hideOtherSpaces: z.boolean().default(false), autoArchive: z.boolean().default(false),
  /** Minutes unused before a tab of another Space is discarded from memory; 0 = off. */
  discardMinutes: z.union([z.literal(0), z.literal(1), z.literal(5), z.literal(15), z.literal(30), z.literal(60)]).default(0),
  /** Sites (and their subdomains) whose tabs are never discarded. */
  keepAwakeHosts: z.array(hostName).max(100).default([]),
}).strict();
export const candidateSchema = z.object({ tabUid: id, dueAt: z.number().nonnegative(), detectedAt: z.number().nonnegative() }).strict();
export const stateSchema = z.object({
  schemaVersion: z.literal(1), revision: z.number().int().nonnegative(), updatedAt: z.number().nonnegative(),
  currentSpaceId: id, spaces: z.array(spaceSchema).min(1).max(100), folders: z.array(folderSchema).max(1000),
  pins: z.array(pinSchema).max(5000), favorites: z.array(favoriteSchema).max(100).default([]), tabs: z.array(tabSchema).max(20000), activity: z.array(activitySchema).max(20000),
  archive: z.array(archiveSchema).max(5000), candidates: z.array(candidateSchema).max(20000).default([]), settings: settingsSchema,
}).strict();
export type State = z.infer<typeof stateSchema>;
export type Space = State['spaces'][number];
export type Folder = State['folders'][number];
export type Assignment = State['tabs'][number];
export type Favorite = State['favorites'][number];
export type ArchiveEntry = State['archive'][number];
export type Settings = State['settings'];
export type BrowserTab = { id: number; windowId: number; url: string; title: string; active: boolean; pinned: boolean; audible: boolean; discarded: boolean; incognito: boolean; status?: string; pendingUrl?: string; lastAccessed?: number; openerTabId?: number; groupId?: number; splitViewId?: number; index?: number };
export type Snapshot = { state: State; live: BrowserTab[]; warning?: string; notice?: string; batchResult?: { closed: number; skipped: number } };
export const defaults: Settings = { detectionEnabled: false, archiveHours: 12, retentionDays: 30, maxArchive: 500, excludedHosts: [], theme: 'system', swipeThreshold: 120, hideOtherSpaces: false, autoArchive: false, discardMinutes: 0, keepAwakeHosts: [] };
export function initialState(now = Date.now()): State {
  const spaceId = crypto.randomUUID();
  return { schemaVersion: 1, revision: 0, updatedAt: now, currentSpaceId: spaceId, spaces: [{ id: spaceId, name: 'ホーム', icon: '◈', color: 'blue', archiveHours: null }], folders: [], pins: [], favorites: [], tabs: [], activity: [], archive: [], candidates: [], settings: { ...defaults } };
}
export function validateState(value: unknown): State {
  const s = stateSchema.parse(value);
  const ids = [...s.spaces, ...s.folders, ...s.pins, ...s.favorites, ...s.tabs, ...s.archive].map(x => x.id);
  if (new Set(ids).size !== ids.length) throw new Error('IDが重複しています');
  const spaces = new Set(s.spaces.map(x => x.id));
  if (!spaces.has(s.currentSpaceId)) throw new Error('選択Spaceが見つかりません');
  for (const x of [...s.folders, ...s.pins, ...s.tabs, ...s.archive]) {
    if (!spaces.has(x.spaceId)) throw new Error('所属Spaceが見つかりません');
    if ('folderId' in x && x.folderId && !s.folders.some(f => f.id === x.folderId && f.spaceId === x.spaceId)) throw new Error('フォルダの所属が不正です');
  }
  const tabIds = new Set(s.tabs.map(x => x.id));
  if (s.activity.some(a => !tabIds.has(a.tabUid)) || new Set(s.activity.map(a => a.tabUid)).size !== s.activity.length) throw new Error('活動記録が不正です');
  if (s.candidates.some(c => !tabIds.has(c.tabUid)) || new Set(s.candidates.map(c => c.tabUid)).size !== s.candidates.length) throw new Error('候補の参照が不正です');
  const liveIds = s.tabs.filter(t => t.tabId !== undefined).map(t => `${t.sessionEpoch}:${t.tabId}`);
  if (new Set(liveIds).size !== liveIds.length) throw new Error('タブの関連付けが重複しています');
  for (const pin of s.pins) {
    if (pin.tabUid && !s.tabs.some(t => t.id === pin.tabUid && t.spaceId === pin.spaceId)) throw new Error('固定タブの所属が不正です');
  }
  const favoriteTabs = s.favorites.flatMap(f => f.tabUid ? [f.tabUid] : []);
  if (favoriteTabs.some(uid => !tabIds.has(uid)) || new Set(favoriteTabs).size !== favoriteTabs.length) throw new Error('お気に入りの関連付けが不正です');
  return s;
}
