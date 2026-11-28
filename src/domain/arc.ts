import type { ArcImport } from './commands';
import { color as colorSchema, validateState, type Settings, type State } from './model';
import { storableUrl } from './privacy';

/**
 * Arc stores its sidebar in StorableSidebar.json:
 *   sidebar.containers[] → the entry holding `spaces` and `items` arrays.
 *   spaces/items are flat lists mixing id strings and objects; objects carry the data.
 *   space.newContainerIDs (older: containerIDs) alternates a marker ({pinned:{}} or "pinned") and a container id.
 *   items link to their parent via parentID; parents may list childrenIds for ordering.
 *   item.data.tab.savedURL/savedTitle → a tab; an item without a tab but with children/title → a folder.
 *   topAppsContainerIDs (or an itemContainer of type topApps) → favorites.
 * Only the pinned side and favorites are imported. Today (unpinned) tabs are not opened.
 */
type Obj = Record<string, unknown>;
type UrlItem = { title: string; url: string };
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => typeof v === 'string' && v.trim() ? v.trim() : undefined;
const palette = colorSchema.options;
const MAX_DEPTH = 32;

export type ArcPreview = ArcImport & { source: 'arc' | 'sidebar'; skipped: number; todayTabs: number };

function dataContainer(root: unknown): Obj {
  const containers = isObj(root) && isObj(root.sidebar) ? root.sidebar.containers : undefined;
  const found = Array.isArray(containers) ? containers.find(c => isObj(c) && Array.isArray(c.spaces) && Array.isArray(c.items)) : undefined;
  if (!isObj(found)) throw new Error('ArcのStorableSidebar.jsonとして読み取れません。対応していない版の可能性があります。');
  return found;
}
function markers(list: unknown): Map<string, string> {
  const out = new Map<string, string>();
  if (!Array.isArray(list)) return out;
  for (let i = 0; i < list.length - 1; i++) {
    const m = list[i];
    const kind = typeof m === 'string' ? m : isObj(m) ? Object.keys(m)[0] : undefined;
    const next = list[i + 1];
    if (kind && typeof next === 'string' && !out.has(kind)) out.set(kind, next);
  }
  return out;
}
function icon(space: Obj): string {
  const info = isObj(space.customInfo) && isObj(space.customInfo.iconType) ? space.customInfo.iconType : undefined;
  const emoji = info?.emoji_v2 ?? info?.emoji;
  let value: string | undefined;
  if (typeof emoji === 'string') value = emoji.trim();
  else if (typeof emoji === 'number' && Number.isInteger(emoji) && emoji > 0 && emoji <= 0x10ffff) value = String.fromCodePoint(emoji);
  return value && value.length <= 8 ? value : '◈';
}
/** Cuts at a code point boundary while keeping the UTF-16 length the schemas count. */
function clip(value: string, max: number): string {
  let out = '';
  for (const ch of value) { if (out.length + ch.length > max) break; out += ch; }
  return out;
}

export function parseArcSidebar(root: unknown, settings: Pick<Settings, 'excludedHosts'>): ArcPreview {
  const data = dataContainer(root);
  const items = new Map<string, Obj>();
  for (const item of data.items as unknown[]) if (isObj(item) && typeof item.id === 'string') items.set(item.id, item);
  const byParent = new Map<string, Obj[]>();
  for (const item of items.values()) {
    const parent = typeof item.parentID === 'string' ? item.parentID : undefined;
    if (parent) byParent.set(parent, [...(byParent.get(parent) ?? []), item]);
  }
  let skipped = 0;
  const children = (id: string): Obj[] => {
    const ordered = Array.isArray(items.get(id)?.childrenIds) ? (items.get(id)!.childrenIds as unknown[]).flatMap(x => typeof x === 'string' && items.get(x)?.parentID === id ? [items.get(x)!] : []) : [];
    const rest = (byParent.get(id) ?? []).filter(x => !ordered.includes(x));
    return [...ordered, ...rest];
  };
  const tabOf = (item: Obj): UrlItem | undefined => {
    const tab = isObj(item.data) && isObj(item.data.tab) ? item.data.tab : undefined;
    if (!tab) return undefined;
    const url = str(tab.savedURL) ?? '';
    return { url, title: clip(str(item.title) ?? str(tab.savedTitle) ?? url, 500) };
  };
  const accept = (t: UrlItem, out: UrlItem[]) => { if (storableUrl(t.url, settings)) out.push(t); else skipped++; };
  /** Arc folders nest; ours are one level, so nested folder contents are flattened in order. */
  const flatten = (id: string, out: UrlItem[], depth = 0, seen = new Set<string>()) => {
    if (depth > MAX_DEPTH || seen.has(id)) return; seen.add(id);
    for (const child of children(id)) {
      const t = tabOf(child);
      if (t) accept(t, out); else if (typeof child.id === 'string') flatten(child.id, out, depth + 1, seen);
    }
  };
  const isContainer = (item: Obj) => isObj(item.data) && isObj(item.data.itemContainer);

  const spaces: ArcImport['spaces'] = [];
  let todayTabs = 0;
  const spaceObjects = (data.spaces as unknown[]).filter(isObj);
  for (const [index, space] of spaceObjects.entries()) {
    const ids = markers(space.newContainerIDs ?? space.containerIDs);
    const pinned = ids.get('pinned');
    const pins: UrlItem[] = []; const folders: ArcImport['spaces'][number]['folders'] = [];
    if (pinned) for (const child of children(pinned)) {
      const t = tabOf(child);
      if (t) { accept(t, pins); continue; }
      if (isContainer(child) || typeof child.id !== 'string') continue;
      const content: UrlItem[] = []; flatten(child.id, content);
      folders.push({ name: clip(str(child.title) ?? 'フォルダ', 80), pins: content.slice(0, 5000) });
    }
    const unpinned = ids.get('unpinned');
    if (unpinned) { const today: UrlItem[] = []; flatten(unpinned, today); todayTabs += today.length; }
    spaces.push({ name: clip(str(space.title) ?? `Arc ${index + 1}`, 80), icon: icon(space), color: palette[index % palette.length], pins: pins.slice(0, 5000), folders: folders.slice(0, 1000) });
  }

  const favoriteContainers = new Set<string>();
  if (Array.isArray(data.topAppsContainerIDs)) for (const x of data.topAppsContainerIDs) if (typeof x === 'string') favoriteContainers.add(x);
  for (const item of items.values()) {
    const type = isObj(item.data) && isObj(item.data.itemContainer) ? item.data.itemContainer.containerType : undefined;
    if (isObj(type) && 'topApps' in type && typeof item.id === 'string') favoriteContainers.add(item.id);
  }
  const favorites: UrlItem[] = [];
  for (const id of favoriteContainers) flatten(id, favorites);
  const unique = favorites.filter((f, i) => favorites.findIndex(x => x.url === f.url) === i);
  if (!spaces.length && !unique.length) throw new Error('取り込めるSpaceやお気に入りが見つかりませんでした。');
  return { source: 'arc', spaces: spaces.slice(0, 99), favorites: unique.slice(0, 100), skipped, todayTabs };
}

/**
 * Backup JSON of the Chrome extension "Side Bar for Arc Users" (version 1):
 *   pinnedSites[] {title,url,favicon}      → favorites (the data-URL favicon is ignored)
 *   bookmarks[]   Chrome bookmark roots     → each Space owns the folder at spaces[].bookmarkFolderSegments
 *   spaces[]      {name,icon,color,bookmarkFolderSegments|bookmarkFolderPath}
 *   tabGroups[]   tabs open at export time  → counted only, like Arc's Today tabs
 * Inside a Space folder, bookmarks become pins and sub-folders become folders (nested ones flattened).
 */
const chromeColors: Record<string, ArcImport['spaces'][number]['color']> = { grey: 'grey', blue: 'blue', cyan: 'blue', red: 'pink', pink: 'pink', yellow: 'orange', orange: 'orange', green: 'green', purple: 'purple' };
const iconNames: Record<string, string> = { home: '🏠', house: '🏠', work: '💼', briefcase: '💼', star: '⭐', heart: '❤️', book: '📚', books: '📚', code: '💻', laptop: '💻', music: '🎵', game: '🎮', games: '🎮', cart: '🛒', shopping: '🛒', mail: '✉️', globe: '🌐', world: '🌐', folder: '📁', camera: '📷', photo: '📷', chat: '💬', money: '💰', school: '🎓', travel: '✈️', plane: '✈️', idea: '💡', bulb: '💡', tool: '🔧', tools: '🔧', news: '📰', video: '🎬', movie: '🎬', art: '🎨', palette: '🎨', rocket: '🚀', fire: '🔥', bolt: '⚡', flag: '🚩', search: '🔍', calendar: '📅' };
function backupIcon(value: unknown): string {
  const v = str(value);
  if (!v) return '◈';
  if (/\p{Extended_Pictographic}/u.test(v) && v.length <= 8) return v;
  return iconNames[v.toLowerCase()] ?? '◈';
}
export function isSidebarBackup(root: unknown): boolean {
  return isObj(root) && !('sidebar' in root) && Array.isArray(root.spaces) && (Array.isArray(root.bookmarks) || Array.isArray(root.pinnedSites));
}
export function parseSidebarBackup(root: unknown, settings: Pick<Settings, 'excludedHosts'>): ArcPreview {
  if (!isSidebarBackup(root)) throw new Error('Side Bar for Arc Usersのバックアップとして読み取れません。');
  const data = root as Obj;
  let skipped = 0;
  const accept = (node: Obj, out: UrlItem[]) => {
    const url = str(node.url) ?? '';
    if (storableUrl(url, settings)) out.push({ url, title: clip(str(node.title) ?? url, 500) }); else skipped++;
  };
  const kids = (node: Obj): Obj[] => Array.isArray(node.children) ? node.children.filter(isObj) : [];
  const isFolder = (node: Obj) => typeof node.url !== 'string';
  const flatten = (node: Obj, out: UrlItem[], depth = 0) => {
    if (depth > MAX_DEPTH) return;
    for (const child of kids(node)) if (isFolder(child)) flatten(child, out, depth + 1); else accept(child, out);
  };
  const roots = Array.isArray(data.bookmarks) ? data.bookmarks.filter(isObj) : [];
  const find = (segments: string[]): Obj | undefined => {
    let level = roots; let node: Obj | undefined;
    for (const name of segments) {
      node = level.find(x => isFolder(x) && str(x.title) === name);
      if (!node) return undefined;
      level = kids(node);
    }
    return node;
  };
  const spaces: ArcImport['spaces'] = [];
  for (const [index, space] of (data.spaces as unknown[]).filter(isObj).entries()) {
    const segments = Array.isArray(space.bookmarkFolderSegments) ? space.bookmarkFolderSegments.flatMap(x => str(x) ?? []) : (str(space.bookmarkFolderPath)?.split('/').map(x => x.trim()).filter(Boolean) ?? []);
    const folder = segments.length ? find(segments) : undefined;
    const pins: UrlItem[] = []; const folders: ArcImport['spaces'][number]['folders'] = [];
    if (folder) for (const child of kids(folder)) {
      if (!isFolder(child)) { accept(child, pins); continue; }
      const content: UrlItem[] = []; flatten(child, content);
      folders.push({ name: clip(str(child.title) ?? 'フォルダ', 80), pins: content.slice(0, 5000) });
    }
    const colour = str(space.color)?.toLowerCase();
    spaces.push({ name: clip(str(space.name) ?? `Space ${index + 1}`, 80), icon: backupIcon(space.icon), color: (colour ? chromeColors[colour] : undefined) ?? palette[index % palette.length], pins: pins.slice(0, 5000), folders: folders.slice(0, 1000) });
  }
  const favorites: UrlItem[] = [];
  if (Array.isArray(data.pinnedSites)) for (const site of data.pinnedSites.filter(isObj)) accept(site, favorites);
  const unique = favorites.filter((f, i) => favorites.findIndex(x => x.url === f.url) === i);
  let todayTabs = 0;
  if (Array.isArray(data.tabGroups)) for (const g of data.tabGroups.filter(isObj)) if (Array.isArray(g.tabs)) todayTabs += g.tabs.length;
  if (!spaces.length && !unique.length) throw new Error('取り込めるSpaceやお気に入りが見つかりませんでした。');
  return { source: 'sidebar', spaces: spaces.slice(0, 99), favorites: unique.slice(0, 100), skipped, todayTabs };
}
/** Picks the parser from the file's shape: Arc's StorableSidebar.json or a Side Bar for Arc Users backup. */
export function parseImportFile(root: unknown, settings: Pick<Settings, 'excludedHosts'>): ArcPreview {
  return isSidebarBackup(root) ? parseSidebarBackup(root, settings) : parseArcSidebar(root, settings);
}

/** Adds Arc spaces/pins/folders/favorites as new records. Tabs are never opened or closed. */
export function applyArcImport(state: State, data: ArcImport): { spaces: number; pins: number; folders: number; favorites: number } {
  const s = structuredClone(state);
  if (s.spaces.length + data.spaces.length > 100) throw new Error(`Spaceは合計100件までです（現在${s.spaces.length}件、取り込み${data.spaces.length}件）`);
  let pins = 0; let folders = 0; let favorites = 0;
  const addPins = (list: UrlItem[], spaceId: string, folderId?: string) => {
    for (const p of list) if (storableUrl(p.url, s.settings)) { s.pins.push({ id: crypto.randomUUID(), spaceId, folderId, title: p.title || p.url, url: p.url }); pins++; }
  };
  for (const sp of data.spaces) {
    const spaceId = crypto.randomUUID();
    s.spaces.push({ id: spaceId, name: sp.name, icon: sp.icon || '◈', color: sp.color, archiveHours: null });
    addPins(sp.pins, spaceId);
    for (const f of sp.folders) {
      const folderId = crypto.randomUUID();
      s.folders.push({ id: folderId, spaceId, name: f.name, kind: 'folder', color: sp.color, collapsed: false }); folders++;
      addPins(f.pins, spaceId, folderId);
    }
  }
  const known = new Set(s.favorites.map(f => f.url));
  for (const f of data.favorites) {
    if (known.has(f.url) || s.favorites.length >= 100 || !storableUrl(f.url, s.settings)) continue;
    s.favorites.push({ id: crypto.randomUUID(), title: f.title || f.url, url: f.url }); known.add(f.url); favorites++;
  }
  Object.assign(state, validateState(s));
  return { spaces: data.spaces.length, pins, folders, favorites };
}
