import { describe, expect, it } from 'vitest';
import { initialState, validateState, type Snapshot } from '../src/domain/model';
import { applyArcImport, parseArcSidebar, parseImportFile, parseSidebarBackup } from '../src/domain/arc';
import { mutate } from '../src/domain/workspace';
import { exportData, importData } from '../src/domain/transfer';
import { redact } from '../src/domain/privacy';
import { reconcile } from '../src/services/tabs';
import { closeBlock } from '../src/services/archive';
import { Controller } from '../src/services/controller';
import { Repository } from '../src/storage/repository';
import { FakeBrowser, MemoryStore, tab } from './helpers';

const tabItem = (id: string, parentID: string, url: string, title?: string) => [id, { id, parentID, title: title ?? null, childrenIds: [], data: { tab: { savedURL: url, savedTitle: `${url} の保存タイトル` } } }];
const folder = (id: string, parentID: string, title: string, childrenIds: string[]) => [id, { id, parentID, title, childrenIds, data: { list: {} } }];
/** Synthetic StorableSidebar.json in the marker/id alternating layout Arc uses. */
function sidebar(markerStyle: 'object' | 'string' = 'object') {
  const marker = (kind: string) => markerStyle === 'object' ? { [kind]: {} } : kind;
  return {
    version: 1,
    sidebar: {
      containers: [
        { global: {} },
        {
          spaces: [
            'space-a', { id: 'space-a', title: '仕事', customInfo: { iconType: { emoji_v2: '💼' } }, [markerStyle === 'object' ? 'newContainerIDs' : 'containerIDs']: [marker('pinned'), 'pin-a', marker('unpinned'), 'today-a'] },
            'space-b', { id: 'space-b', title: null, customInfo: { iconType: { emoji: 0x1f3a8 } }, [markerStyle === 'object' ? 'newContainerIDs' : 'containerIDs']: [marker('pinned'), 'pin-b', marker('unpinned'), 'today-b'] },
          ],
          items: [
            'pin-a', { id: 'pin-a', parentID: null, childrenIds: ['t2', 'f1', 't1'], data: { itemContainer: { containerType: { spaceItems: { _0: 'space-a' } } } } },
            ...tabItem('t1', 'pin-a', 'https://example.org/docs', 'ドキュメント'),
            ...tabItem('t2', 'pin-a', 'https://example.org/mail'),
            ...folder('f1', 'pin-a', '資料', ['t3', 'f2']),
            ...tabItem('t3', 'f1', 'https://example.org/spec'),
            ...folder('f2', 'f1', '入れ子', ['t4', 't5']),
            ...tabItem('t4', 'f2', 'https://example.org/nested'),
            ...tabItem('t5', 'f2', 'chrome://settings'),
            ...tabItem('t6', 'today-a', 'https://example.org/today'),
            ...tabItem('t7', 'pin-b', 'https://example.org/oauth/callback?code=1'),
            ...tabItem('t8', 'pin-b', 'https://example.org/art'),
            'top', { id: 'top', parentID: null, childrenIds: ['fav1', 'fav2'], data: { itemContainer: { containerType: { topApps: { _0: { default: {} } } } } } },
            ...tabItem('fav1', 'top', 'https://example.org/calendar', 'カレンダー'),
            ...tabItem('fav2', 'top', 'https://example.org/calendar', '重複'),
          ],
          topAppsContainerIDs: [{ default: {} }, 'top'],
        },
      ],
    },
  };
}

describe('Arc import', () => {
  it.each(['object', 'string'] as const)('parses spaces, ordered pins, flattened folders and favorites (%s markers)', style => {
    const r = parseArcSidebar(sidebar(style), { excludedHosts: [] });
    expect(r.spaces.map(s => [s.name, s.icon])).toEqual([['仕事', '💼'], ['Arc 2', '🎨']]);
    expect(r.spaces[0].pins.map(p => p.title)).toEqual(['https://example.org/mail の保存タイトル', 'ドキュメント']);
    expect(r.spaces[0].folders).toEqual([{ name: '資料', pins: [{ title: 'https://example.org/spec の保存タイトル', url: 'https://example.org/spec' }, { title: 'https://example.org/nested の保存タイトル', url: 'https://example.org/nested' }] }]);
    expect(r.spaces[1].pins.map(p => p.url)).toEqual(['https://example.org/art']);
    expect(r.favorites).toEqual([{ title: 'カレンダー', url: 'https://example.org/calendar' }]);
    expect(r.skipped).toBe(2); expect(r.todayTabs).toBe(1);
  });
  it('honours excluded hosts while parsing', () => {
    const r = parseArcSidebar(sidebar(), { excludedHosts: ['example.org'] });
    expect(r.spaces[0].pins).toEqual([]); expect(r.favorites).toEqual([]);
  });
  it.each([null, {}, { sidebar: { containers: [] } }, { sidebar: { containers: [{ global: {} }, { spaces: [], items: [] }] } }])('rejects files without importable content', root => {
    expect(() => parseArcSidebar(root, { excludedHosts: [] })).toThrow();
  });
  it('clips long names and falls back to a default icon', () => {
    const root = sidebar(); const space = (root.sidebar.containers[1] as { spaces: unknown[] }).spaces[1] as Record<string, unknown>;
    space.title = '長'.repeat(200); space.customInfo = { iconType: { icon: 'star' } };
    const r = parseArcSidebar(root, { excludedHosts: [] });
    expect(r.spaces[0].name).toHaveLength(80); expect(r.spaces[0].icon).toBe('◈');
  });
  it('adds new records only, never opening tabs, and de-duplicates favorites', async () => {
    const browser = new FakeBrowser(); const c = new Controller(new Repository(new MemoryStore()), browser, crypto.randomUUID());
    const before = await c.execute({ type: 'get' }) as Snapshot;
    const { spaces, favorites } = parseArcSidebar(sidebar(), { excludedHosts: [] });
    const data = { spaces, favorites };
    let snap = await c.execute({ type: 'arc-import', data }) as Snapshot;
    expect(snap.state.spaces.map(s => s.name)).toEqual(['ホーム', '仕事', 'Arc 2']);
    expect(snap.state.currentSpaceId).toBe(before.state.currentSpaceId);
    expect(snap.state.folders.map(f => f.name)).toEqual(['資料']);
    expect(snap.state.pins).toHaveLength(5); expect(snap.state.favorites).toHaveLength(1);
    expect(snap.notice).toContain('2件のSpace');
    snap = await c.execute({ type: 'arc-import', data }) as Snapshot;
    expect(snap.state.spaces).toHaveLength(5); expect(snap.state.favorites).toHaveLength(1);
    expect(browser.created).toEqual([]); expect(browser.removed).toEqual([]);
  });
  it('refuses to exceed 100 Spaces and re-filters URLs in the worker', () => {
    const s = initialState();
    const space = { name: 'x', icon: '◈', color: 'blue' as const, pins: [], folders: [] };
    expect(() => applyArcImport(s, { spaces: Array.from({ length: 99 }, () => space), favorites: [] })).not.toThrow();
    expect(() => applyArcImport(s, { spaces: [space, space], favorites: [] })).toThrow('100件');
    const t = initialState();
    applyArcImport(t, { spaces: [{ ...space, pins: [{ title: 'bad', url: 'javascript:alert(1)' }] }], favorites: [{ title: 'bad', url: 'file:///etc/passwd' }] });
    expect(t.pins).toEqual([]); expect(t.favorites).toEqual([]);
  });
});

/** Synthetic backup in the shape exported by "Side Bar for Arc Users" (version 1). */
function backup() {
  const bm = (id: string, title: string, url: string) => ({ id, title, url, index: 0, parentId: 'x', dateAdded: 1, syncing: true });
  return {
    version: 1, exportedAt: '2026-11-28T00:00:00.000Z',
    pinnedSites: [{ id: 'p1', title: 'メール', url: 'https://example.org/mail', favicon: 'data:image/png;base64,AAAA' }, { id: 'p2', title: '重複', url: 'https://example.org/mail', favicon: '' }, { id: 'p3', title: '設定', url: 'chrome://settings', favicon: '' }],
    bookmarks: [
      { id: '1', title: 'ブックマーク バー', folderType: 'bookmarks-bar', children: [bm('b1', 'バー', 'https://example.org/bar')] },
      { id: '2', title: 'その他のブックマーク', folderType: 'other', children: [
        { id: '10', title: '仕事', children: [bm('t1', '資料', 'https://example.org/docs'), { id: '11', title: '案件', children: [bm('t2', '仕様', 'https://example.org/spec'), { id: '12', title: '入れ子', children: [bm('t3', '詳細', 'https://example.org/detail')] }] }, bm('t4', 'ログイン', 'https://example.org/oauth/callback?code=1')] },
        { id: '20', title: '趣味', children: [bm('t5', '絵', 'https://example.org/art')] },
      ] },
    ],
    tabGroups: [{ title: '仕事', color: 'blue', tabs: [{ url: 'https://example.org/open', title: '開いていた', pinned: false }, { url: 'https://example.org/open2', title: '開いていた2', pinned: false }] }],
    spaces: [
      { id: 's1', name: '仕事', icon: 'work', color: 'blue', bookmarkFolderPath: 'その他のブックマーク/仕事', bookmarkFolderSegments: ['その他のブックマーク', '仕事'] },
      { id: 's2', name: '趣味', icon: '🎨', color: 'red', bookmarkFolderPath: 'その他のブックマーク/趣味' },
      { id: 's3', name: '空', icon: 'unknown-icon', color: 'cyan', bookmarkFolderSegments: ['その他のブックマーク', '存在しない'] },
    ],
  };
}

describe('Side Bar for Arc Users backup import', () => {
  it('maps spaces to their bookmark folders, sub-folders to folders and pinned sites to favorites', () => {
    const r = parseSidebarBackup(backup(), { excludedHosts: [] });
    expect(r.source).toBe('sidebar');
    expect(r.spaces.map(s => [s.name, s.icon, s.color])).toEqual([['仕事', '💼', 'blue'], ['趣味', '🎨', 'pink'], ['空', '◈', 'blue']]);
    expect(r.spaces[0].pins).toEqual([{ title: '資料', url: 'https://example.org/docs' }]);
    expect(r.spaces[0].folders).toEqual([{ name: '案件', pins: [{ title: '仕様', url: 'https://example.org/spec' }, { title: '詳細', url: 'https://example.org/detail' }] }]);
    expect(r.spaces[1].pins.map(p => p.url)).toEqual(['https://example.org/art']);
    expect(r.spaces[2].pins).toEqual([]);
    expect(r.favorites).toEqual([{ title: 'メール', url: 'https://example.org/mail' }]);
    expect(r.skipped).toBe(2); expect(r.todayTabs).toBe(2);
  });
  it('is detected automatically, while Arc files still go to the Arc parser', () => {
    expect(parseImportFile(backup(), { excludedHosts: [] }).source).toBe('sidebar');
    expect(parseImportFile(sidebar(), { excludedHosts: [] }).source).toBe('arc');
    expect(() => parseSidebarBackup({ spaces: 'x' }, { excludedHosts: [] })).toThrow();
    expect(() => parseImportFile({ spaces: [], bookmarks: [], pinnedSites: [] }, { excludedHosts: [] })).toThrow();
  });
  it('imports through the same command without opening tabs', async () => {
    const browser = new FakeBrowser(); const c = new Controller(new Repository(new MemoryStore()), browser, crypto.randomUUID());
    await c.execute({ type: 'get' });
    const { spaces, favorites } = parseImportFile(backup(), { excludedHosts: [] });
    const snap = await c.execute({ type: 'arc-import', data: { spaces, favorites } }) as Snapshot;
    expect(snap.state.spaces.map(s => s.name)).toEqual(['ホーム', '仕事', '趣味', '空']);
    expect(snap.state.pins).toHaveLength(4); expect(snap.state.folders.map(f => f.name)).toEqual(['案件']); expect(snap.state.favorites).toHaveLength(1);
    expect(snap.notice).toContain('3件のSpace');
    expect(browser.created).toEqual([]); expect(browser.removed).toEqual([]);
  });
});

describe('Favorites', () => {
  it('are global, bound to a tab, protected from archiving, exported and redacted', () => {
    const s = initialState(); const epoch = crypto.randomUUID();
    reconcile(s, [tab(1)], epoch, 1000);
    const t = s.tabs[0];
    mutate(s, { type: 'favorite', id: t.id }); mutate(s, { type: 'favorite', id: t.id });
    expect(s.favorites).toHaveLength(1); expect(s.favorites[0].tabUid).toBe(t.id);
    expect(closeBlock(s, t, tab(1))).toBe('お気に入り');
    expect(validateState(s)).toBeDefined();
    const exported = JSON.parse(exportData(s, false));
    expect(exported.favorites[0].tabUid).toBeUndefined();
    const other = initialState(); importData(other, JSON.stringify(exported));
    expect(other.favorites.map(f => f.url)).toEqual([t.url]);
    delete t.tabId; mutate(s, { type: 'forget', id: t.id });
    expect(s.favorites[0].tabUid).toBeUndefined();
    s.settings.excludedHosts = ['example.org']; redact(s); expect(s.favorites).toEqual([]);
  });
  it('open-favorite focuses the bound tab, or opens the URL once', async () => {
    const browser = new FakeBrowser(); const c = new Controller(new Repository(new MemoryStore()), browser, crypto.randomUUID());
    const a = await c.execute({ type: 'get' }) as Snapshot;
    const b = await c.execute({ type: 'favorite', id: a.state.tabs[0].id }) as Snapshot;
    const fav = b.state.favorites[0];
    await c.execute({ type: 'open-favorite', id: fav.id }); expect(browser.activated).toEqual([1]); expect(browser.created).toEqual([]);
    browser.tabs = []; await c.sync();
    const d = await c.execute({ type: 'open-favorite', id: fav.id }) as Snapshot;
    expect(browser.created).toEqual([fav.url]); expect(d.state.favorites[0].tabUid).toBe(d.state.tabs.find(t => t.tabId === browser.tabs[0].id)!.id);
  });
  it('rejects more than 100 favorites and unsafe URLs', () => {
    const s = initialState(); reconcile(s, [tab(1), tab(2, { url: 'chrome://settings' })], crypto.randomUUID(), 1000);
    expect(() => mutate(s, { type: 'favorite', id: s.tabs[1].id })).toThrow('保存対象外');
    for (let i = 0; i < 100; i++) s.favorites.push({ id: crypto.randomUUID(), title: `${i}`, url: `https://example.org/${i}` });
    expect(() => mutate(s, { type: 'favorite', id: s.tabs[0].id })).toThrow('100件');
  });
});
