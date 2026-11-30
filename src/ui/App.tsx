import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { send, watch, favicon, canSplit, closePanel } from '../adapters/chrome';
import { isSplit, wandered } from '../services/tabs';
import { SpaceIcon, SpaceImageField } from './SpaceImage';
import type { Command, ItemRef } from '../domain/commands';
import type { Snapshot, State, Space, Folder, Assignment, Settings } from '../domain/model';
import { defaults } from '../domain/model';
import { archiveDecision, closeBlock, deadline } from '../services/archive';
import { keptAwake } from '../services/discard';
import { windowLabel } from './format';
import { Candidates } from './Candidates';
import { ArcImportPanel } from './ArcImport';
import { SwipeGesture, gestureBlocked } from './gesture';
import { ContextMenu, type MenuEntry, type MenuState } from './ContextMenu';
import { Icon } from './Icon';
import { keyAction, spaceIndex, SHORTCUTS } from './keys';

type Editor = { kind: 'space'; value?: Space } | { kind: 'folder'; value?: Folder } | { kind: 'delete-space'; space: Space } | { kind: 'confirm'; title: string; text: string; command: Command } | { kind: 'settings' } | { kind: 'help' };
/** What is being dragged inside the panel. */
type Drag = { kind: 'tabs' | 'pins' | 'folders' | 'favorites' | 'spaces'; id: string };
/** The kind travels in the MIME type: only types (not data) are readable during dragover. */
const DRAG_PREFIX = 'application/x-nook-';
const DRAG_KINDS: Drag['kind'][] = ['tabs', 'pins', 'folders', 'favorites', 'spaces'];
type View = 'candidates' | 'tabs' | 'archive' | 'search' | 'recovery';
const colors = { blue: '青', purple: '紫', green: '緑', orange: '橙', pink: '桃', grey: '灰' };
const durations = [[0, '無効'], [1, '1時間'], [6, '6時間'], [12, '12時間'], [24, '24時間'], [168, '7日']] as const;
const SEP: MenuEntry = { separator: true };
/** Host of a saved URL for the "keep this site awake" menu; empty when the URL is not stored. */
const siteOf = (url: string) => { try { return /^https?:$/.test(new URL(url).protocol) ? new URL(url).hostname.toLowerCase() : ''; } catch { return ''; } };
const date = (time: number) => new Date(time).toLocaleString('ja-JP', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
function Modal({ title, children, close }: { title: string; children: ReactNode; close(): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = ref.current!; d.showModal(); return () => d.close(); }, []);
  return <dialog ref={ref} aria-labelledby="dialog-title" onCancel={close}><header className="dialog-header"><h2 id="dialog-title">{title}</h2><button type="button" onClick={close} aria-label="ダイアログを閉じる">×</button></header>{children}</dialog>;
}
function DurationOptions({ inherit = false }: { inherit?: boolean }) { return <>{inherit && <option value="inherit">共通設定を使用</option>}{durations.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</>; }
/** Hidden field of SpaceImageField: 'keep' → leave as is, 'remove' → delete, otherwise the new data URL. */
const imageValue = (v: FormDataEntryValue | null) => v === null || v === 'keep' ? undefined : v === 'remove' ? null : String(v);
function formValues(e: FormEvent<HTMLFormElement>) { e.preventDefault(); return new FormData(e.currentTarget); }
function download(value: string) {
  const blob = new Blob([value], { type: 'application/json' }); const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href = url; a.download = `nook-${new Date().toISOString().slice(0, 10)}.json`; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function App() {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [error, setError] = useState('');
  const [pending, setPending] = useState(0);
  const [editor, setEditor] = useState<Editor>();
  const [view, setView] = useState<View>('tabs');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [archiveScope, setArchiveScope] = useState<'space' | 'all'>('space');
  const [archiveReason, setArchiveReason] = useState<'all' | 'expired' | 'manual'>('all');
  const [limit, setLimit] = useState(150);
  const [now, setNow] = useState(Date.now());
  const [announcement, setAnnouncement] = useState('');
  const [operationNotice, setOperationNotice] = useState('');
  const [menu, setMenu] = useState<MenuState>();
  const [dragging, setDragging] = useState<Drag>();
  const [hint, setHint] = useState<{ id: string; after: boolean }>();
  /** Rows picked with Shift/⌘-click for Split View (two at most; a third replaces the oldest). */
  const [pair, setPair] = useState<ItemRef[]>([]);
  const shell = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  /** Replaced on every render so the single window listener always sees the current state. */
  const keyHandler = useRef<(e: KeyboardEvent) => void>(undefined);
  useEffect(() => {
    const listener = (e: KeyboardEvent) => keyHandler.current?.(e);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);
  const accept = useCallback((data: Snapshot | string) => {
    if (typeof data !== 'string') setSnapshot(old => !old || data.state.updatedAt > old.state.updatedAt || (data.state.updatedAt === old.state.updatedAt && data.state.revision >= old.state.revision) ? data : old);
  }, []);
  const load = useCallback(() => { void send({ type: 'get' }).then(accept).catch(e => setError(e.message)); }, [accept]);
  const run = useCallback(async (command: Command) => {
    setPending(n => n + 1); setError(''); setOperationNotice('');
    try { const result = await send(command); accept(result); setAnnouncement(typeof result === 'string' ? 'JSONを作成しました' : result.notice ?? '変更を保存しました'); if (typeof result !== 'string') setOperationNotice(result.notice ?? ''); return result; }
    catch (e) { setError(e instanceof Error ? e.message : '操作に失敗しました'); return undefined; }
    finally { setPending(n => n - 1); }
  }, [accept]);
  useEffect(() => {
    load();
    if (!globalThis.chrome?.runtime?.id) return;
    let timer: ReturnType<typeof setTimeout>;
    const off = watch(() => { clearTimeout(timer); timer = setTimeout(load, 120); });
    const clock = setInterval(() => setNow(Date.now()), 30_000);
    return () => { off(); clearTimeout(timer); clearInterval(clock); };
  }, [load]);
  const threshold = snapshot?.state.settings.swipeThreshold ?? 120;
  const loaded = snapshot !== undefined;
  useEffect(() => {
    const node = shell.current; if (!node) return;
    const gesture = new SwipeGesture();
    const listener = (event: WheelEvent) => {
      const blocked = Boolean(editor) || Boolean(menu) || gestureBlocked(event.target) || gestureBlocked(document.activeElement) || event.ctrlKey;
      const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? node.clientWidth : 1;
      const delta = gesture.feed(event.deltaX * scale, event.deltaY * scale, event.timeStamp, threshold, blocked);
      if (delta) { event.preventDefault(); void run({ type: 'step', delta }); }
    };
    node.addEventListener('wheel', listener, { passive: false });
    return () => node.removeEventListener('wheel', listener);
  }, [threshold, run, editor, menu, loaded]);
  useEffect(() => { document.documentElement.dataset.theme = snapshot?.state.settings.theme ?? 'system'; }, [snapshot?.state.settings.theme]);
  const spaceColor = snapshot?.state.spaces.find(x => x.id === snapshot.state.currentSpaceId)?.color;
  useEffect(() => { if (spaceColor) document.documentElement.dataset.space = spaceColor; }, [spaceColor]);
  const closeMenu = useCallback(() => {
    setMenu(old => {
      const o = old?.origin;
      if (o?.isConnected) requestAnimationFrame(() => { if (!document.querySelector('dialog[open]')) (o.matches('button, select') ? o : o.querySelector<HTMLElement>('button, select'))?.focus(); });
      return undefined;
    });
  }, []);
  const close = () => setEditor(undefined);
  const confirm = (title: string, text: string, command: Command) => setEditor({ kind: 'confirm', title, text, command });
  if (!snapshot) return <main className="startup"><h1>Nook</h1><p>{error || 'タブを読み込んでいます…'}</p><button onClick={load}>再試行</button>{error && <button onClick={() => { if (window.confirm('保存データをすべて削除します。Chromeのタブは閉じません。続けますか？')) void run({ type: 'reset', confirmed: true }); }}>保存データをリセット</button>}</main>;
  const { state: s, live } = snapshot;
  const space = s.spaces.find(x => x.id === s.currentSpaceId)!;
  const open = s.tabs.filter(t => t.tabId !== undefined && live.some(x => x.id === t.tabId));
  const missing = s.tabs.filter(t => t.tabId === undefined && t.parkedAt === undefined);
  /** Tabs of a closed Space: kept in place, reopened when the Space is shown again or the row is clicked. */
  const parked = s.tabs.filter(t => t.tabId === undefined && t.parkedAt !== undefined);
  const favoriteIds = new Set(s.favorites.map(f => f.tabUid));
  const spaceTabs = open.filter(t => t.spaceId === space.id && !favoriteIds.has(t.id));
  const pinnedIds = new Set(s.pins.map(p => p.tabUid));
  const openIds = new Set(open.map(t => t.id));
  const pairKey = (r: ItemRef) => `${r.kind}:${r.id}`;
  const picked = (r: ItemRef) => pair.some(x => pairKey(x) === pairKey(r));
  /** Shift/⌘-click: toggle the row in the Split View pair instead of opening it. */
  const pick = (r: ItemRef) => (e: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean; preventDefault(): void }) => {
    if (!(e.shiftKey || e.metaKey || e.ctrlKey)) return false;
    e.preventDefault();
    setPair(old => picked(r) ? old.filter(x => pairKey(x) !== pairKey(r)) : [...old, r].slice(-2));
    return true;
  };
  // Newest first: new tabs are appended to the stored list, so Today shows it reversed (drag order is kept).
  const today = spaceTabs.filter(t => !t.folderId && !pinnedIds.has(t.id)).reverse();
  const matches = (title: string, url = '', spaceId = '', folderId = '') => `${title} ${url} ${s.spaces.find(x => x.id === spaceId)?.name ?? ''} ${s.folders.find(x => x.id === folderId)?.name ?? ''}`.toLowerCase().includes(query.toLowerCase().trim());
  const busy = !!pending;
  /** Archive view: newest first, filtered by Space and reason, grouped per local day. */
  const archived = s.archive.filter(a => (archiveScope === 'all' || a.spaceId === space.id) && (archiveReason === 'all' || a.reason === archiveReason) && matches(a.title, a.url, a.spaceId, a.folderId)).sort((a, b) => b.archivedAt - a.archivedAt).slice(0, limit);
  const dayKey = (t: number) => new Date(t).toDateString();
  const dayLabel = (t: number) => dayKey(t) === dayKey(now) ? '今日' : dayKey(t) === dayKey(now - 86_400_000) ? '昨日' : new Date(t).toLocaleDateString('ja-JP', { month: 'long', day: 'numeric', weekday: 'short' });
  const archiveGroups: { key: string; label: string; items: typeof archived; restorable: typeof archived }[] = [];
  for (const a of archived) {
    const key = dayKey(a.archivedAt);
    let g = archiveGroups.find(x => x.key === key);
    if (!g) { g = { key, label: dayLabel(a.archivedAt), items: [], restorable: [] }; archiveGroups.push(g); }
    g.items.push(a); if (a.status === 'closed') g.restorable.push(a);
  }
  const exec = (c: Command) => () => { void run(c); };
  const order = (kind: 'spaces' | 'folders' | 'tabs' | 'pins' | 'favorites', id: string) => <span className="order"><button type="button" disabled={busy} aria-label="上へ移動" title="上へ移動" onClick={exec({ type: 'reorder', kind, id, delta: -1 })}>↑</button><button type="button" disabled={busy} aria-label="下へ移動" title="下へ移動" onClick={exec({ type: 'reorder', kind, id, delta: 1 })}>↓</button></span>;
  const drag = (kind: Drag['kind'], id: string) => ({
    draggable: true,
    // The state update is deferred: changing the page during dragstart can make Chrome cancel the drag.
    onDragStart: (e: React.DragEvent) => { e.stopPropagation(); e.dataTransfer.setData(DRAG_PREFIX + kind, id); e.dataTransfer.effectAllowed = 'move'; setTimeout(() => setDragging({ kind, id }), 0); },
    onDragEnd: () => { setDragging(undefined); setHint(undefined); },
  });
  /** The dragged item, from the event itself; the id is known on drop (and from state while dragging). */
  const peek = (e: React.DragEvent): Drag | undefined => {
    const type = [...e.dataTransfer.types].find(t => t.startsWith(DRAG_PREFIX));
    const kind = type?.slice(DRAG_PREFIX.length) as Drag['kind'] | undefined;
    if (!type || !kind || !DRAG_KINDS.includes(kind)) return undefined;
    const id = e.type === 'drop' ? e.dataTransfer.getData(type) : dragging?.kind === kind ? dragging.id : '';
    return { kind, id };
  };
  /** Before/after the middle of the element under the pointer. */
  const side = (e: React.DragEvent, horizontal?: boolean) => { const r = e.currentTarget.getBoundingClientRect(); return horizontal ? e.clientX > r.left + r.width / 2 : e.clientY > r.top + r.height / 2; };
  const hintClass = (id: string) => hint?.id === id ? (hint.after ? ' drop-after' : ' drop-before') : '';
  /**
   * Drop zone. A row zone (target) inserts next to that row and shows a line; a container zone appends.
   * Zones that do not accept the drag let the event bubble to the enclosing container.
   */
  const zone = (o: { accepts: (d: Drag) => boolean; target?: string; horizontal?: boolean; act: (d: Drag, after: boolean) => Command | undefined }) => ({
    onDragOver: (e: React.DragEvent) => {
      const d = peek(e); if (!d || !o.accepts(d)) return;
      e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'move';
      const next = o.target ? { id: o.target, after: side(e, o.horizontal) } : undefined;
      setHint(h => h?.id === next?.id && h?.after === next?.after ? h : next);
    },
    onDrop: (e: React.DragEvent) => {
      const d = peek(e); if (!d || !d.id || !o.accepts(d)) return;
      e.preventDefault(); e.stopPropagation();
      const c = o.act(d, o.target ? side(e, o.horizontal) : true);
      setDragging(undefined); setHint(undefined);
      if (c) void run(c);
    },
  });
  const isRow = (d: Drag) => d.kind === 'tabs' || d.kind === 'pins';
  /** Container drops: into a folder (end), or into the Space root of the pinned area (tabs become pins). */
  const intoFolder = (f: Folder) => zone({ accepts: isRow, act: d => ({ type: 'place', kind: d.kind as 'tabs' | 'pins', id: d.id, spaceId: f.spaceId, folderId: f.id, after: true }) });
  const intoPinned = zone({ accepts: isRow, act: d => ({ type: 'place', kind: d.kind as 'tabs' | 'pins', id: d.id, spaceId: space.id, after: true, ...(d.kind === 'tabs' ? { asPin: true as const } : {}) }) });
  /** Today is shown newest first; appending there means "below the oldest row", i.e. before it in storage. */
  const intoToday = zone({ accepts: d => d.kind === 'tabs', act: d => { const last = today[Math.min(today.length, limit) - 1]; return last?.id === d.id ? undefined : { type: 'place', kind: 'tabs', id: d.id, spaceId: space.id, targetId: last?.id, after: false }; } });
  const copy = (url: string) => { void navigator.clipboard.writeText(url).then(() => { setOperationNotice('URLをコピーしました'); setAnnouncement('URLをコピーしました'); }).catch(() => setError('URLをコピーできませんでした')); };
  // Always ask the worker: the panel may still show the previous Space while an earlier switch is in flight
  // (fast key presses), and switching to the current Space is a harmless no-op there.
  const switchTo = (id: string): Promise<Snapshot | string | undefined> => { setView('tabs'); setLimit(150); return run({ type: 'switch', spaceId: id }); };
  /** Opens a context menu at the pointer, or under the element when opened from a button or the keyboard. */
  const openMenu = (title: string, items: () => MenuEntry[], notes?: () => string[]) => (e: React.MouseEvent<HTMLElement>) => {
    if (e.type === 'contextmenu' && (e.target as HTMLElement).closest('input, textarea')) return;
    e.preventDefault(); e.stopPropagation();
    const el = e.currentTarget; const r = el.getBoundingClientRect();
    const pointer = e.type === 'contextmenu' && (e.clientX !== 0 || e.clientY !== 0);
    setMenu({ title, items: items(), notes: notes?.(), x: pointer ? e.clientX : r.left, y: pointer ? e.clientY : r.bottom, origin: el });
  };
  const sub = (label: string, children: MenuEntry[]): MenuEntry => ({ label, children, disabled: !children.length });
  const moveTo = (kind: 'tabs' | 'pins', item: { id: string; spaceId: string; folderId?: string }): MenuEntry[] => [
    sub('Spaceへ移動', s.spaces.filter(x => x.id !== item.spaceId).map(x => ({ label: `${x.icon} ${x.name}`, onSelect: exec({ type: 'move', kind, id: item.id, spaceId: x.id }) }))),
    sub('フォルダへ移動', [
      ...(item.folderId ? [{ label: 'フォルダから出す', onSelect: exec({ type: 'move', kind, id: item.id, spaceId: item.spaceId }) }] : []),
      ...s.folders.filter(f => f.spaceId === item.spaceId && f.id !== item.folderId).map(f => ({ label: f.name, onSelect: exec({ type: 'move', kind, id: item.id, spaceId: item.spaceId, folderId: f.id }) })),
    ]),
  ];
  /** flip: the list is shown in reverse of the stored order (Today). */
  const orderItems = (kind: 'spaces' | 'folders' | 'tabs' | 'pins' | 'favorites', id: string, [up, down] = ['上へ移動', '下へ移動'], flip = false): MenuEntry[] => [
    { label: up, onSelect: exec({ type: 'reorder', kind, id, delta: flip ? 1 : -1 }) },
    { label: down, onSelect: exec({ type: 'reorder', kind, id, delta: flip ? -1 : 1 }) },
  ];
  const spaceItems = (x: Space): MenuEntry[] => [
    ...(x.id !== space.id ? [{ label: 'このSpaceに切り替え', onSelect: () => void switchTo(x.id) }] : []),
    { label: '新しいタブ', onSelect: () => { void switchTo(x.id).then(r => { if (r) void run({ type: 'new-tab', spaceId: x.id }); }); } },
    { label: 'Spaceを編集…', onSelect: () => setEditor({ kind: 'space', value: x }) },
    { label: 'このSpaceのタブを休止', onSelect: exec({ type: 'discard-space', spaceId: x.id }) },
    { label: 'このSpaceのタブを閉じる（あとで開く）…', disabled: x.id === space.id, onSelect: () => confirm('Spaceのタブを閉じる', `「${x.name}」のタブを閉じます。URL・フォルダ・順番はパネルに残り、このSpaceに切り替えると開き直します。フォームの入力やスクロール位置は戻りません。保護中・お気に入り・Chromeのピン留めのタブは閉じません。`, { type: 'close-space', spaceId: x.id, confirmed: true }) },
    ...orderItems('spaces', x.id, ['左へ移動', '右へ移動']),
    SEP,
    { label: '新しいSpace…', onSelect: () => setEditor({ kind: 'space' }) },
    { label: 'Spaceを削除…', danger: true, disabled: s.spaces.length < 2, onSelect: () => setEditor({ kind: 'delete-space', space: x }) },
  ];
  const backgroundItems = (): MenuEntry[] => [
    { label: '新しいタブ', onSelect: exec({ type: 'new-tab', spaceId: space.id }) },
    { label: 'フォルダを作成…', onSelect: () => setEditor({ kind: 'folder' }) },
    { label: '新しいSpace…', onSelect: () => setEditor({ kind: 'space' }) },
    SEP,
    { label: `アーカイブ候補を確認（${s.candidates.length}）`, onSelect: () => setView('candidates') },
    { label: '設定…', onSelect: () => setEditor({ kind: 'settings' }) },
    { label: 'キーボードショートカット', onSelect: () => setEditor({ kind: 'help' }) },
  ];
  const chromeRuntime = Boolean(globalThis.chrome?.runtime?.id);
  const splitSupported = chromeRuntime && canSplit();
  /**
   * Tabs Chrome can pair with this one (not split yet, same pinned state): the same Space first, then
   * one submenu per other Space. A tab from another Space moves into this tab's Space when paired.
   */
  const pairable = (self: ItemRef, spaceId: string, pinned: boolean): MenuEntry[] => {
    const split = (other: ItemRef): Command => ({ type: 'split-items', items: [self, other] });
    // Closed pins open as normal tabs, so they only pair with tabs that are not pinned in Chrome.
    const choices = (sid: string): MenuEntry[] => [...open.filter(x => x.spaceId === sid && x.id !== self.id && !favoriteIds.has(x.id)).flatMap(x => {
      const other = live.find(y => y.id === x.tabId);
      return other && !isSplit(other) && other.pinned === pinned ? [{ label: x.title || x.url || '（無題）', onSelect: exec(split({ kind: 'tabs', id: x.id })) }] : [];
    }), ...(pinned ? [] : [
      ...s.pins.filter(p => p.spaceId === sid && p.id !== self.id && !openIds.has(p.tabUid ?? '')).map(p => ({ label: `${p.title || p.url}（閉じた固定）`, onSelect: exec(split({ kind: 'pins', id: p.id })) })),
      ...parked.filter(x => x.spaceId === sid && x.id !== self.id).map(x => ({ label: `${x.title || x.url}（閉じたタブ）`, onSelect: exec(split({ kind: 'tabs', id: x.id })) })),
    ])].slice(0, 60);
    const others = s.spaces.filter(x => x.id !== spaceId).map(x => ({ x, items: choices(x.id) })).filter(o => o.items.length);
    const here = choices(spaceId);
    return [...here, ...(here.length && others.length ? [SEP] : []), ...others.map(o => sub(`${o.x.name}（${o.items.length}）`, o.items))];
  };
  /** "Keep this site awake" toggle for a tab or pin; registers the host of the saved URL. */
  const siteAwakeItem = (url: string, liveUrl: string): MenuEntry => {
    const host = siteOf(url);
    return host && s.settings.keepAwakeHosts.includes(host) ? { label: `${host} の休止を許可`, onSelect: exec({ type: 'keep-awake-host', host, value: false }) }
      : { label: 'このサイトは休止しない', disabled: !host || keptAwake(liveUrl, s.settings.keepAwakeHosts) || s.settings.keepAwakeHosts.length >= 100, onSelect: exec({ type: 'keep-awake-host', host, value: true }) };
  };
  const icon = (url: string) => url ? <img src={favicon(url)} alt="" width="16" height="16" /> : <span className="blank-icon" aria-hidden="true" />;
  const tabRow = (t: Assignment, reversed = false) => {
    const actual = live.find(x => x.id === t.tabId)!;
    const block = closeBlock(s, t, actual);
    const due = deadline(s, t);
    const decision = archiveDecision(s, t, actual, now);
    const split = isSplit(actual);
    const awake = !!t.keepAwake || keptAwake(actual.url, s.settings.keepAwakeHosts);
    const where = `${actual.active ? '使用中 · ' : ''}${windowLabel(live, actual.windowId)}${t.protected ? ' · 保護中' : ''}${split ? ' · 分割ビュー' : ''}${actual.discarded ? ' · 休止中（メモリから解放済み）' : ''}${awake ? ' · 休止しない' : ''}`;
    const lastUsed = `最終利用 ${date(s.activity.find(a => a.tabUid === t.id)?.lastActiveAt ?? now)}`;
    const status = block ? `${block} · 整理対象外` : decision.due ? (s.settings.autoArchive ? '期限到来 · 次回の確認で自動アーカイブ' : '期限到来 · 確認待ち（自動では閉じません）') : due ? `整理候補まで ${Math.max(1, Math.ceil((due - now) / 3600000))}時間` : '自動整理は無効';
    const archiveIt = () => confirm('タブをアーカイブ', 'URLを保存してこのタブを閉じます。フォーム入力・未保存の編集・スクロール位置は復元できません。保存が必要な作業を終えたことを確認してください。', { type: 'archive', id: t.id, expectedUrl: t.url, confirmed: true });
    const items = (): MenuEntry[] => [
      { label: '固定する', disabled: !t.url, onSelect: exec({ type: 'pin', id: t.id }) },
      { label: 'お気に入りに追加', disabled: !t.url || s.favorites.length >= 100, onSelect: exec({ type: 'favorite', id: t.id }) },
      { label: t.protected ? '保護を解除' : '保護する', onSelect: exec({ type: 'protect', id: t.id, value: !t.protected }) },
      { label: t.keepAwake ? 'このタブの休止を許可' : 'このタブは休止しない', onSelect: exec({ type: 'keep-awake', id: t.id, value: !t.keepAwake }) },
      siteAwakeItem(t.url, actual.url),
      ...(splitSupported ? [split ? { label: '分割ビューを解除', onSelect: exec({ type: 'unsplit', id: t.id }) } : sub('分割ビューで並べる', pairable({ kind: 'tabs', id: t.id }, t.spaceId, actual.pinned))] : []),
      SEP, ...moveTo('tabs', t), ...orderItems('tabs', t.id, undefined, reversed), SEP,
      { label: 'URLをコピー', disabled: !t.url, onSelect: () => copy(t.url) },
      { label: 'アーカイブして閉じる…', danger: true, disabled: !!block, onSelect: archiveIt },
    ];
    const showMenu = openMenu(t.title, items, () => [where, lastUsed, status]);
    const rowZone = zone({ accepts: d => d.kind === 'tabs' && d.id !== t.id, target: t.id, act: (d, after) => ({ type: 'place', kind: 'tabs', id: d.id, spaceId: t.spaceId, folderId: t.folderId, targetId: t.id, after: reversed ? !after : after }) });
    const ref: ItemRef = { kind: 'tabs', id: t.id };
    return <li key={t.id} className={`tab-card row ${actual.active ? 'is-active' : ''}${actual.discarded ? ' is-sleeping' : ''}${picked(ref) ? ' is-picked' : ''}${hintClass(t.id)}`} {...drag('tabs', t.id)} {...rowZone} onContextMenu={showMenu} title={`${t.title}\n${lastUsed}\n${status}`}>
      <button className="tab-main" aria-pressed={picked(ref) || undefined} onClick={e => { if (!pick(ref)(e)) void run({ type: 'activate', id: t.id }); }} disabled={busy}>{icon(t.url)}<span className="row-title">{t.title}</span><span className="sr-only"> · {where}</span>{split && <span className="row-badge" aria-hidden="true" title="分割ビュー">◫</span>}{t.protected && <span className="row-badge" aria-hidden="true">🔒</span>}</button>
      <button className="row-tool" aria-label={`${t.title}の操作`} title="操作" onClick={showMenu}><Icon name="more" /></button>
      <button className="row-tool" aria-label={`${t.title}をアーカイブして閉じる`} title={block ? `${block}のため閉じられません` : 'アーカイブして閉じる'} disabled={busy || !!block} onClick={archiveIt}><Icon name="close" /></button>
    </li>;
  };
  const parkedRow = (t: Assignment) => {
    const reopen = exec({ type: 'open-parked', id: t.id });
    const ref: ItemRef = { kind: 'tabs', id: t.id };
    const items = (): MenuEntry[] => [
      { label: '開く', onSelect: reopen },
      ...(splitSupported ? [sub('分割ビューで並べる', pairable(ref, t.spaceId, false))] : []),
      { label: 'URLをコピー', disabled: !t.url, onSelect: () => copy(t.url) },
      SEP,
      { label: '記録を削除', danger: true, onSelect: exec({ type: 'forget', id: t.id }) },
    ];
    const showMenu = openMenu(t.title, items, () => ['閉じたSpaceのタブ · クリックで開き直す', t.url]);
    return <li key={t.id} className={`tab-card row is-closed${picked(ref) ? ' is-picked' : ''}`} onContextMenu={showMenu} title={`${t.title}\n${t.url}`}>
      <button className="tab-main" disabled={busy} aria-pressed={picked(ref) || undefined} onClick={e => { if (!pick(ref)(e)) reopen(); }}>{icon(t.url)}<span className="row-title">{t.title}</span><span className="sr-only"> · 閉じています（クリックで開く）</span></button>
      <button className="row-tool" aria-label={`${t.title}の操作`} title="操作" onClick={showMenu}><Icon name="more" /></button>
    </li>;
  };
  const pinRow = (p: State['pins'][number]) => {
    const bound = open.find(t => t.id === p.tabUid);
    const active = bound !== undefined && live.some(x => x.id === bound.tabId && x.active);
    const drift = bound !== undefined && wandered(p.url, bound.url);
    const reset = exec({ type: 'pin-reset', id: p.id });
    const actual = bound && live.find(x => x.id === bound.tabId);
    // An open pin pairs as its tab, so selecting the pin and its tab row is the same thing.
    const ref: ItemRef = bound ? { kind: 'tabs', id: bound.id } : { kind: 'pins', id: p.id };
    const split = !!actual && isSplit(actual);
    const awake = !!p.keepAwake || !!bound?.keepAwake || keptAwake(actual?.url ?? p.url, s.settings.keepAwakeHosts);
    const state = `${bound ? (drift ? '固定 · 別のページに移動中' : '固定 · 開いています') : '固定 · 閉じています'}${split ? ' · 分割ビュー' : ''}${actual?.discarded ? ' · 休止中（メモリから解放済み）' : ''}${awake ? ' · 休止しない' : ''}`;
    const items = (): MenuEntry[] => [
      { label: bound ? 'タブを表示' : 'URLから開く', onSelect: exec({ type: 'open-pin', id: p.id }) },
      ...(drift ? [{ label: '固定したURLに戻る', onSelect: reset }, { label: '今のページで固定し直す', onSelect: exec({ type: 'pin-update', id: p.id }) }] : []),
      { label: p.keepAwake ? 'この固定の休止を許可' : 'この固定は休止しない', onSelect: exec({ type: 'pin-keep-awake', id: p.id, value: !p.keepAwake }) },
      siteAwakeItem(p.url, actual?.url ?? p.url),
      ...(splitSupported ? [split && bound ? { label: '分割ビューを解除', onSelect: exec({ type: 'unsplit', id: bound.id }) } : sub('分割ビューで並べる', pairable(ref, p.spaceId, actual?.pinned ?? false))] : []),
      SEP, ...moveTo('pins', p), ...orderItems('pins', p.id), SEP,
      { label: 'URLをコピー', onSelect: () => copy(p.url) },
      { label: '固定を解除', danger: true, onSelect: exec({ type: 'unpin', id: p.id }) },
    ];
    const showMenu = openMenu(p.title, items, () => [state, `固定: ${p.url}`, ...(drift ? [`現在: ${bound.url}`] : [])]);
    const rowZone = zone({ accepts: d => isRow(d) && d.id !== p.id && d.id !== p.tabUid, target: p.id, act: (d, after) => ({ type: 'place', kind: d.kind as 'tabs' | 'pins', id: d.id, spaceId: p.spaceId, folderId: p.folderId, targetId: p.id, after, ...(d.kind === 'tabs' ? { asPin: true as const } : {}) }) });
    return <li className={`pin-card row ${active ? 'is-active' : ''} ${bound ? '' : 'is-closed'}${actual?.discarded ? ' is-sleeping' : ''}${picked(ref) ? ' is-picked' : ''}${hintClass(p.id)}`} key={p.id} {...drag('pins', p.id)} {...rowZone} onContextMenu={showMenu} title={`${p.title}\n${p.url}`}>
      <button className="tab-main" disabled={busy} aria-pressed={picked(ref) || undefined} onClick={e => { if (!pick(ref)(e)) void run({ type: 'open-pin', id: p.id }); }}>{icon(p.url)}<span className="row-title">{p.title}</span><span className="sr-only"> · {state}</span>{split && <span className="row-badge" aria-hidden="true" title="分割ビュー">◫</span>}{drift && <span className="row-badge drift-badge" aria-hidden="true" title="固定したURLから移動しています">↗</span>}</button>
      {drift && <button className="row-tool is-shown" aria-label={`${p.title}を固定したURLに戻す`} title="固定したURLに戻る" disabled={busy} onClick={reset}><Icon name="undo" /></button>}
      <button className="row-tool" aria-label={`${p.title}の操作`} title="操作" onClick={showMenu}><Icon name="more" /></button>
    </li>;
  };
  const folderSection = (f: Folder) => {
    const tabs = spaceTabs.filter(t => t.folderId === f.id && !pinnedIds.has(t.id));
    const pins = s.pins.filter(p => p.folderId === f.id);
    const rest = parked.filter(t => t.folderId === f.id);
    const items = (): MenuEntry[] => [
      { label: f.collapsed ? '展開する' : '折りたたむ', onSelect: exec({ type: 'folder-save', ...f, collapsed: !f.collapsed }) },
      { label: 'フォルダを編集…', onSelect: () => setEditor({ kind: 'folder', value: f }) },
      ...orderItems('folders', f.id), SEP,
      { label: 'フォルダを削除…', danger: true, onSelect: () => confirm('コレクションを削除', '内容はSpace直下へ移します。タブは閉じません。', { type: 'folder-delete', id: f.id }) },
    ];
    const showMenu = openMenu(f.name, items);
    const headingZone = zone({ accepts: d => d.kind === 'folders' && d.id !== f.id, target: f.id, act: (d, after) => ({ type: 'position', kind: 'folders', id: d.id, targetId: f.id, after }) });
    return <section className={`folder accent-${f.color}`} key={f.id} {...intoFolder(f)} aria-label={f.name}>
      <div className={`folder-heading row${hintClass(f.id)}`} {...drag('folders', f.id)} {...headingZone} onContextMenu={showMenu}>
        <button className="tab-main" aria-expanded={!f.collapsed} onClick={exec({ type: 'folder-save', ...f, collapsed: !f.collapsed })}><span className="caret" aria-hidden="true">{f.collapsed ? '▸' : '▾'}</span><span className="folder-icon" aria-hidden="true">{f.kind === 'folder' ? '▧' : '◉'}</span><span className="row-title">{f.name}</span><span className="count">{tabs.length + pins.length + rest.length}</span></button>
        <button className="row-tool" aria-label={`${f.name}の操作`} title="操作" onClick={showMenu}><Icon name="more" /></button>
      </div>
      {!f.collapsed && <ul className="cards rows folder-items">{pins.map(p => pinRow(p))}{tabs.slice(0, limit).map(t => tabRow(t))}{rest.map(parkedRow)}{!pins.length && !tabs.length && !rest.length && <li className="folder-empty">ここへドラッグ</li>}</ul>}
    </section>;
  };
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    const d = formValues(e); let c: Command | undefined;
    if (editor?.kind === 'space') c = { type: 'space-save', id: editor.value?.id, name: String(d.get('name')), icon: String(d.get('icon')), image: imageValue(d.get('image')), color: d.get('color') as Space['color'], archiveHours: d.get('hours') === 'inherit' ? null : Number(d.get('hours')) as Space['archiveHours'] };
    if (editor?.kind === 'folder') c = { type: 'folder-save', id: editor.value?.id, spaceId: space.id, name: String(d.get('name')), color: d.get('color') as Folder['color'], kind: d.get('kind') as Folder['kind'], collapsed: editor.value?.collapsed ?? false };
    if (editor?.kind === 'delete-space') c = { type: 'space-delete', id: editor.space.id, target: String(d.get('target')) };
    if (c && await run(c)) close();
  };
  const focusSearch = () => { setView('search'); setLimit(150); requestAnimationFrame(() => { searchInput.current?.focus(); searchInput.current?.select(); }); };
  /** Enter opens the first hit (open tab, then pin, then Space); Esc clears, then goes back. */
  const searchKeys = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Escape') { e.preventDefault(); if (query) setQuery(''); else { setView('tabs'); setLimit(150); } return; }
    if (e.key !== 'Enter' || view !== 'search' || !query.trim()) return;
    e.preventDefault();
    const t = open.find(x => matches(x.title, x.url, x.spaceId, x.folderId));
    if (t) { void run({ type: 'switch', spaceId: t.spaceId }).then(() => run({ type: 'activate', id: t.id })); return; }
    const p = s.pins.find(x => matches(x.title, x.url, x.spaceId, x.folderId));
    if (p) { void run({ type: 'switch', spaceId: p.spaceId }).then(() => run({ type: 'open-pin', id: p.id })); return; }
    const sp = s.spaces.find(x => matches(x.name)); if (sp) void switchTo(sp.id);
  };
  keyHandler.current = e => {
    if (editor || menu || e.defaultPrevented || e.isComposing) return;
    if (e.key === 'Escape' && pair.length && view === 'tabs') { e.preventDefault(); setPair([]); return; }
    const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const a = keyAction(e, Boolean(focused?.closest('input, textarea, select, [contenteditable="true"]')));
    if (!a) return;
    if (a.type === 'space') { const i = spaceIndex(s.spaces.length, a.index); if (i === undefined) return; e.preventDefault(); void switchTo(s.spaces[i].id); }
    else if (a.type === 'search') { e.preventDefault(); focusSearch(); }
    else if (a.type === 'new-tab') { e.preventDefault(); void run({ type: 'new-tab', spaceId: space.id }); }
    else if (a.type === 'help') { e.preventDefault(); setEditor({ kind: 'help' }); }
    else {
      const rows = [...(shell.current?.querySelectorAll<HTMLElement>('main .row .tab-main, main .new-tab-row') ?? [])];
      const i = focused ? rows.indexOf(focused) : -1; if (i < 0) return;
      e.preventDefault(); rows[Math.max(0, Math.min(rows.length - 1, i + a.delta))].focus();
    }
  };
  const back = <button className="back-link" onClick={() => { setView('tabs'); setLimit(150); }}>‹ {space.icon} {space.name}に戻る</button>;
  return <div ref={shell} className={`app accent-${space.color}`}>
    <header className="app-header" onContextMenu={openMenu(space.name, () => spaceItems(space))}>
      <h1 className="sr-only">Nook</h1>
      {space.image && <span className="space-badge" aria-hidden="true"><SpaceIcon space={space} /></span>}
      <label className="space-select"><span className="sr-only">現在のSpace</span><select value={space.id} disabled={busy} onChange={e => void switchTo(e.target.value)}>{s.spaces.map(x => <option key={x.id} value={x.id}>{x.image ? x.name : `${x.icon} ${x.name}`}</option>)}</select></label>
      <button className="icon-button" aria-label="Spaceの操作" title="Spaceの操作" onClick={openMenu(space.name, () => spaceItems(space))}><Icon name="more" /></button>
      <button className="icon-button" aria-label="検索" title="すべてのSpaceを検索（/ または ⌘K）" aria-current={view === 'search' ? 'page' : undefined} onClick={focusSearch}><Icon name="search" /></button>
      <button className="icon-button" aria-label="設定を開く" title="設定" onClick={() => setEditor({ kind: 'settings' })}><Icon name="settings" /></button>
      {chromeRuntime && <button className="icon-button" aria-label="パネルを閉じる" title="パネルを閉じる（ツールバーのアイコンか Alt+Shift+S で再表示）" onClick={() => void closePanel()}><Icon name="sidebar" /></button>}
    </header>
    {s.favorites.length > 0 && <section className="favorites" aria-labelledby="favorites-title" {...zone({ accepts: d => d.kind === 'tabs', act: d => ({ type: 'favorite', id: d.id }) })}><h2 id="favorites-title" className="sr-only">お気に入り</h2>
      <ul className="favorite-grid">{s.favorites.map(f => {
        const bound = open.find(t => t.id === f.tabUid);
        const active = bound !== undefined && live.some(x => x.id === bound.tabId && x.active);
        const drift = bound !== undefined && wandered(f.url, bound.url);
        const items = (): MenuEntry[] => [
          { label: bound ? 'タブを表示' : '開く', onSelect: exec({ type: 'open-favorite', id: f.id }) },
          ...(drift ? [{ label: 'お気に入りのURLに戻る', onSelect: exec({ type: 'favorite-reset', id: f.id }) }, { label: '今のページでお気に入りを更新', onSelect: exec({ type: 'favorite-update', id: f.id }) }] : []),
          SEP, ...orderItems('favorites', f.id, ['左へ移動', '右へ移動']), SEP,
          { label: 'URLをコピー', onSelect: () => copy(f.url) },
          { label: 'お気に入りから外す', danger: true, onSelect: exec({ type: 'unfavorite', id: f.id }) },
        ];
        const tileZone = zone({ accepts: d => d.kind === 'favorites' && d.id !== f.id, target: f.id, horizontal: true, act: (d, after) => ({ type: 'position', kind: 'favorites', id: d.id, targetId: f.id, after }) });
        return <li key={f.id}><button className={`favorite ${bound ? 'is-open' : ''} ${active ? 'is-active' : ''}${hintClass(f.id)}`} {...drag('favorites', f.id)} {...tileZone} title={`${f.title}${drift ? '\n別のページに移動中（右クリックで戻す・更新）' : '\n右クリックで操作'}`} aria-label={`${f.title}（お気に入り${drift ? '・別のページに移動中' : ''}）を開く`} disabled={busy} onClick={exec({ type: 'open-favorite', id: f.id })} onContextMenu={openMenu(f.title, items, () => [`お気に入り: ${f.url}`, ...(drift ? [`現在: ${bound.url}`] : [])])}><img src={favicon(f.url)} alt="" width="20" height="20" />{drift && <span className="favorite-drift" aria-hidden="true">↗</span>}</button></li>;
      })}</ul>
    </section>}
    {snapshot.warning && <p className="warning" role="status">{snapshot.warning}</p>}
    {error && <p className="error" role="alert">{error}<button onClick={load}>再読込</button></p>}
    <span className="sr-only" role="status">{announcement} {space.name}</span>
    <main aria-busy={busy} onContextMenu={view === 'tabs' ? openMenu(space.name, backgroundItems) : undefined}>
      {operationNotice && <p className="notice" role="status">{operationNotice}</p>}
      {view !== 'tabs' && back}
      {view === 'candidates' && <Candidates snapshot={snapshot} now={now} pending={busy} run={run} confirm={confirm} />}
      {view === 'tabs' && <>
        {(s.candidates.length > 0 || s.settings.detectionEnabled) && <button className="review-banner" onClick={() => setView('candidates')}>アーカイブ候補を確認 <span className="count">{s.candidates.length}</span></button>}
        <section aria-labelledby="pinned-title" {...intoPinned}><div className="section-heading"><h2 id="pinned-title">固定</h2><button className="icon-button small" aria-label="フォルダを作成" title="フォルダを作成" onClick={() => setEditor({ kind: 'folder' })}><Icon name="plus" /></button></div>
          <ul className="cards rows">{s.pins.filter(p => p.spaceId === space.id && !p.folderId).map(p => pinRow(p))}</ul>
          {s.folders.filter(f => f.spaceId === space.id).map(folderSection)}
          {!s.pins.some(p => p.spaceId === space.id) && !s.folders.some(f => f.spaceId === space.id) && <p className="empty">タブを右クリックして「固定する」。<br />いつも使うページをここに置けます。</p>}
        </section>
        <hr className="today-divider" />
        <section aria-labelledby="tabs-title" {...intoToday}><div className="section-heading"><h2 id="tabs-title">今日 <span className="count">{today.length}</span></h2></div>
          <button className="new-tab-row" disabled={busy} onClick={exec({ type: 'new-tab', spaceId: space.id })}><Icon name="plus" />新しいタブ</button>
          <ul className="cards rows">{today.slice(0, limit).map(t => tabRow(t, true))}{parked.filter(t => t.spaceId === space.id && !t.folderId).map(parkedRow)}</ul>
          {today.length > limit && <button className="more-link" onClick={() => setLimit(limit + 150)}>さらに150件表示</button>}
        </section>
        {missing.length > 0 && <button className="recovery-link" onClick={() => setView('recovery')}>復旧候補 {missing.length}件を確認</button>}
      </>}
      {(view === 'archive' || view === 'recovery') && <div className="segmented" role="group" aria-label="履歴の種類"><button aria-pressed={view === 'archive'} onClick={() => { setView('archive'); setLimit(150); }}>アーカイブ履歴</button><button aria-pressed={view === 'recovery'} onClick={() => { setView('recovery'); setLimit(150); }}>復旧候補 <span className="count">{missing.length}</span></button></div>}
      {(view === 'archive' || view === 'search') && <>
        <h2>{view === 'archive' ? 'アーカイブ' : 'すべてのSpaceを検索'}</h2><label className="search-label">検索<input ref={searchInput} type="search" value={query} onChange={e => setQuery(e.target.value)} onKeyDown={searchKeys} placeholder={view === 'search' ? 'タイトル、URL、Space（Enterで開く）' : 'タイトル、URL、Space、グループ'} /></label>
        {view === 'search' && <><h3>Space・グループ</h3><ul className="search-results">{s.spaces.filter(x => matches(x.name)).map(x => <li key={x.id}><button onClick={() => void switchTo(x.id)}>{x.icon} {x.name}</button></li>)}{s.folders.filter(f => matches(f.name, '', f.spaceId)).map(f => <li key={f.id}><button onClick={() => void switchTo(f.spaceId)}>{f.name} · {s.spaces.find(x => x.id === f.spaceId)?.name}</button></li>)}</ul><h3>開いているタブ</h3><ul className="cards">{open.filter(t => matches(t.title, t.url, t.spaceId, t.folderId)).slice(0, limit).map(t => <li key={t.id}><button className="search-result" onClick={() => { void run({ type: 'switch', spaceId: t.spaceId }).then(() => run({ type: 'activate', id: t.id })); }}><strong>{t.title}</strong><small>{s.spaces.find(x => x.id === t.spaceId)?.name}</small></button></li>)}</ul><h3>固定</h3><ul className="cards">{s.pins.filter(p => matches(p.title, p.url, p.spaceId, p.folderId)).slice(0, limit).map(p => <li key={p.id}><button className="search-result" onClick={() => { void run({ type: 'switch', spaceId: p.spaceId }).then(() => run({ type: 'open-pin', id: p.id })); }}>{p.title} · {s.spaces.find(x => x.id === p.spaceId)?.name}</button></li>)}</ul></>}
        <h3>保存したURL <span className="count">{s.archive.length}</span></h3><p className="hint">復元はURLを開き直します。入力内容や画面の状態は戻りません。</p>
        <div className="row-actions"><button disabled={busy || !selected.length} onClick={() => { void run({ type: 'restore', ids: selected }).then(result => { if (result) setSelected([]); }); }}>選択を復元（{selected.length}）</button><button disabled={busy || !selected.length} onClick={() => confirm('選択履歴を削除', '選択した復元用URLを削除します。', { type: 'archive-delete', ids: selected })}>選択を削除</button><button disabled={!s.archive.length || busy} onClick={() => confirm('全履歴を削除', 'すべてのアーカイブ履歴を削除します。開いているタブは閉じません。', { type: 'archive-delete', ids: s.archive.map(a => a.id) })}>全件削除</button></div>
        {view === 'archive' && <div className="archive-filters"><div className="segmented" role="group" aria-label="表示するSpace"><button aria-pressed={archiveScope === 'space'} onClick={() => setArchiveScope('space')}>{space.name}</button><button aria-pressed={archiveScope === 'all'} onClick={() => setArchiveScope('all')}>すべてのSpace</button></div>
          <label className="inline-select">種類<select value={archiveReason} onChange={e => setArchiveReason(e.target.value as typeof archiveReason)}><option value="all">すべて</option><option value="expired">自動アーカイブ</option><option value="manual">手動</option></select></label></div>}
        {view === 'archive' && archiveGroups.map(g => <section key={g.key} className="archive-day" aria-label={`${g.label}のアーカイブ`}><div className="section-heading"><h3>{g.label} <span className="count">{g.items.length}</span></h3>{g.restorable.length > 0 && <button disabled={busy} onClick={() => void run({ type: 'restore', ids: g.restorable.slice(0, 100).map(a => a.id) })}>まとめて復元（{Math.min(100, g.restorable.length)}）</button>}</div>
          <ul className="cards">{g.items.map(a => <li key={a.id} className="archive-card"><label className="check"><input type="checkbox" checked={selected.includes(a.id)} onChange={e => setSelected(e.target.checked ? [...selected, a.id] : selected.filter(id => id !== a.id))} /><strong>{a.title}</strong></label><p className="url">{a.url}</p><small><span className={`reason reason-${a.reason}`}>{a.reason === 'expired' ? '自動' : '手動'}</span> {archiveScope === 'all' ? `${s.spaces.find(x => x.id === a.spaceId)?.name ?? '削除したSpace'} · ` : ''}{date(a.archivedAt)} · {{ pending: '処理中', closed: '閉鎖済み', uncertain: '結果不明・実際のタブを確認', restoring: '復元中', restored: '復元済み', failed: '閉鎖中止' }[a.status]}</small><div className="row-actions"><button disabled={busy || a.status !== 'closed'} onClick={() => void run({ type: 'restore', ids: [a.id] })}>復元</button><button onClick={() => void switchTo(a.spaceId)}>元のSpace</button>{['pending', 'uncertain', 'restoring'].includes(a.status) && <button onClick={() => confirm('閉鎖結果を確認', '同じ作業のタブが開いていないことを確認しましたか？閉鎖済みとして登録すると、URLの復元が可能になります。', { type: 'archive-resolve', id: a.id, confirmed: true })}>閉鎖済みと確認…</button>}<button onClick={() => confirm('履歴を削除', 'この復元用URLを削除します。', { type: 'archive-delete', ids: [a.id] })}>削除</button></div></li>)}</ul></section>)}
        {view === 'search' && <ul className="cards">{s.archive.filter(a => matches(a.title, a.url, a.spaceId, a.folderId)).slice(0, limit).map(a => <li key={a.id} className="archive-card"><label className="check"><input type="checkbox" checked={selected.includes(a.id)} onChange={e => setSelected(e.target.checked ? [...selected, a.id] : selected.filter(id => id !== a.id))} /><strong>{a.title}</strong></label><p className="url">{a.url}</p><small><span className={`reason reason-${a.reason}`}>{a.reason === 'expired' ? '自動' : '手動'}</span> {archiveScope === 'all' ? `${s.spaces.find(x => x.id === a.spaceId)?.name ?? '削除したSpace'} · ` : ''}{date(a.archivedAt)} · {{ pending: '処理中', closed: '閉鎖済み', uncertain: '結果不明・実際のタブを確認', restoring: '復元中', restored: '復元済み', failed: '閉鎖中止' }[a.status]}</small><div className="row-actions"><button disabled={busy || a.status !== 'closed'} onClick={() => void run({ type: 'restore', ids: [a.id] })}>復元</button><button onClick={() => void switchTo(a.spaceId)}>元のSpace</button>{['pending', 'uncertain', 'restoring'].includes(a.status) && <button onClick={() => confirm('閉鎖結果を確認', '同じ作業のタブが開いていないことを確認しましたか？閉鎖済みとして登録すると、URLの復元が可能になります。', { type: 'archive-resolve', id: a.id, confirmed: true })}>閉鎖済みと確認…</button>}<button onClick={() => confirm('履歴を削除', 'この復元用URLを削除します。', { type: 'archive-delete', ids: [a.id] })}>削除</button></div></li>)}</ul>}{s.archive.length === 0 && <p className="empty">アーカイブはまだありません。</p>}<button onClick={() => setLimit(limit + 150)}>表示件数を増やす</button>
      </>}
      {view === 'recovery' && <><h2>復旧候補</h2><p className="hint">再起動後に関連付けを確定できなかった記録です。再起動のときは、URLと位置が一対一で対応するタブを自動で結び付けます。同じURLのタブの数が合わないなど判断できないものだけがここに残ります。元の作業と対応するタブを選んでください。自分で閉じたタブは含みません。記録は履歴の保存日数を過ぎるか500件を超えると古い順に削除されます。</p><ul className="cards">{missing.slice(0, limit).map(t => <li key={t.id} className="archive-card"><h3>{t.title}</h3><p className="url">{t.url}</p><small>元のSpace: {s.spaces.find(x => x.id === t.spaceId)?.name}</small><form onSubmit={e => { const d = formValues(e); confirm('タブを再関連付け', '選択したタブを元のSpace・フォルダへ移し、この記録に関連付けます。URL一致だけで同一作業とは判断できません。', { type: 'relink', oldId: t.id, liveId: String(d.get('liveId')) }); }}><label>対応する開いたタブ<select name="liveId" required defaultValue=""><option value="" disabled>タブを選択</option>{open.map(x => <option key={x.id} value={x.id}>{x.title}（{windowLabel(live, x.windowId)}）</option>)}</select></label><button type="submit" disabled={busy}>関連付ける</button></form><button onClick={() => confirm('復旧記録を削除', 'この記録だけを削除します。固定URLと開いているタブは残ります。', { type: 'forget', id: t.id })}>記録を削除</button></li>)}</ul>{missing.length > limit && <button onClick={() => setLimit(limit + 150)}>さらに表示</button>}</>}
    </main>
    {view === 'tabs' && pair.length > 0 && <div className="pair-bar" role="region" aria-label="分割ビューの選択"><span>{pair.length === 1 ? 'もう1つを Shift+クリック' : '2つを選択中'}</span>{splitSupported && <button className="primary" disabled={busy || pair.length < 2} onClick={() => { const [a, b] = pair; if (a && b) void run({ type: 'split-items', items: [a, b] }).then(r => { if (r) setPair([]); }); }}>分割ビューで並べる</button>}<button onClick={() => setPair([])}>選択を解除</button></div>}
    <footer className="space-bar">
      <button className="icon-button" aria-label="アーカイブ" title="アーカイブと復旧" aria-current={view === 'archive' || view === 'recovery' ? 'page' : undefined} onClick={() => { setView('archive'); setLimit(150); }}><Icon name="archive" /></button>
      <nav aria-label="Space一覧"><ul>{s.spaces.map(x => <li key={x.id}><button className={`space-dot accent-${x.color}${hintClass(x.id)}`} {...drag('spaces', x.id)} {...zone({ accepts: d => (d.kind === 'spaces' && d.id !== x.id) || isRow(d), target: x.id, horizontal: true, act: (d, after) => d.kind === 'spaces' ? { type: 'position', kind: 'spaces', id: d.id, targetId: x.id, after } : { type: 'move', kind: d.kind as 'tabs' | 'pins', id: d.id, spaceId: x.id } })} aria-label={`${x.name}へ切り替え`} aria-current={x.id === space.id ? 'true' : undefined} title={`${x.name}\n右クリックで操作`} disabled={busy} onClick={() => void switchTo(x.id)} onContextMenu={openMenu(x.name, () => spaceItems(x))}><SpaceIcon space={x} /></button></li>)}</ul></nav>
      <button className="icon-button" aria-label="新しいSpace" title="新しいSpace" onClick={() => setEditor({ kind: 'space' })}><Icon name="plus" /></button>
    </footer>
    {menu && <ContextMenu menu={menu} close={closeMenu} />}
    {editor && <Modal close={close} title={editor.kind === 'space' ? (editor.value ? 'Spaceを編集' : 'Spaceを作成') : editor.kind === 'folder' ? (editor.value ? 'コレクションを編集' : 'コレクションを作成') : editor.kind === 'delete-space' ? 'Spaceを削除' : editor.kind === 'confirm' ? editor.title : editor.kind === 'help' ? 'キーボードショートカット' : '設定'}>
      {error && <p role="alert" className="error">{error}</p>}
      {(editor.kind === 'space' || editor.kind === 'folder') && <form onSubmit={submit}><label>名前<input name="name" required maxLength={80} defaultValue={editor.value?.name ?? ''} /></label><label>色<select name="color" defaultValue={editor.value?.color ?? 'blue'}>{Object.entries(colors).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>{editor.kind === 'space' ? <><label>アイコン（文字・絵文字）<input name="icon" maxLength={8} defaultValue={editor.value?.icon ?? '◈'} /></label><SpaceImageField initial={editor.value?.image} /><label>このSpaceの整理期限<select name="hours" defaultValue={editor.value?.archiveHours ?? 'inherit'}><DurationOptions inherit /></select></label>{editor.value && <>{order('spaces', editor.value.id)}<button type="button" className="danger" disabled={s.spaces.length < 2} onClick={() => setEditor({ kind: 'delete-space', space: editor.value! })}>Spaceを削除…</button></>}</> : <><label>種類<select name="kind" defaultValue={editor.value?.kind ?? 'folder'}><option value="folder">論理フォルダ</option><option value="group">論理グループ</option></select></label><p className="hint">Chrome標準タブグループとは別の整理機能です。</p>{editor.value && <>{order('folders', editor.value.id)}<button type="button" className="danger" onClick={() => confirm('コレクションを削除', '内容はSpace直下へ移します。タブは閉じません。', { type: 'folder-delete', id: editor.value!.id })}>削除…</button></>}</>}<button className="primary" type="submit" disabled={busy}>保存</button></form>}
      {editor.kind === 'delete-space' && <form onSubmit={submit}><p>「{editor.space.name}」のタブ・固定・コレクション・履歴を移動します。タブは閉じません。</p><label>移動先Space<select name="target" required>{s.spaces.filter(x => x.id !== editor.space.id).map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label><button className="danger" disabled={busy}>移動してSpaceを削除</button></form>}
      {editor.kind === 'confirm' && <><p>{editor.text}</p><div className="row-actions"><button onClick={close}>キャンセル</button><button className="danger" disabled={busy} onClick={() => { void run(editor.command).then(result => { if (result) { close(); setSelected([]); } }); }}>確認して実行</button></div></>}
      {editor.kind === 'help' && <><dl className="shortcuts">{SHORTCUTS.map(([keys, what]) => <div key={keys}><dt><kbd>{keys}</kbd></dt><dd>{what}</dd></div>)}</dl><p className="hint">文字を入力中は、Ctrl・Alt・⌘付きのものだけが働きます。Chrome全体のショートカットは chrome://extensions/shortcuts で変更できます。</p></>}
      {editor.kind === 'settings' && <SettingsPanel settings={s.settings} run={run} pending={busy} confirm={confirm} close={close} />}
    </Modal>}
  </div>;
}
function SettingsPanel({ settings, run, pending, confirm, close }: { settings: Settings; run(c: Command): Promise<Snapshot | string | undefined>; pending: boolean; confirm(title: string, text: string, command: Command): void; close(): void }) {
  const [archiveExport, setArchiveExport] = useState(false);
  const [importText, setImportText] = useState('');
  const [fileError, setFileError] = useState('');
  return <>
    <form onSubmit={e => { const d = formValues(e); const value = { detectionEnabled: d.get('enabled') === 'on', archiveHours: Number(d.get('hours')) as Settings['archiveHours'], retentionDays: Number(d.get('retention')), maxArchive: Number(d.get('max')), excludedHosts: String(d.get('excluded')).split(/\s+/).map(x => x.trim()).filter(Boolean), theme: d.get('theme') as Settings['theme'], swipeThreshold: Number(d.get('swipe')), hideOtherSpaces: d.get('hide') === 'on', autoArchive: d.get('auto') === 'on', discardMinutes: Number(d.get('discard')) as Settings['discardMinutes'], keepAwakeHosts: String(d.get('awake')).split(/\s+/).map(x => x.trim()).filter(Boolean) }; void run({ type: 'settings', value }).then(result => { if (result) close(); }); }}>
      <label className="check"><input type="checkbox" name="hide" defaultChecked={settings.hideOtherSpaces} />他のSpaceのタブを隠す（タブグループで折りたたむ）</label><p className="hint">操作中のウィンドウで、Spaceごとにタブグループを作って切り替えます。自分で作ったタブグループ・Chromeのピン留め・お気に入りには触れません。無効にするとグループを解除します。</p>
      <label>他のSpaceのタブをメモリから解放<select name="discard" defaultValue={settings.discardMinutes}><option value={0}>しない</option><option value={1}>1分使わなかったら</option><option value={5}>5分使わなかったら</option><option value={15}>15分使わなかったら</option><option value={30}>30分使わなかったら</option><option value={60}>1時間使わなかったら</option></select></label><p className="hint">タブを開いたまま中身だけをメモリから外し（Chromeの「タブの破棄」）、動作を軽くします。選ぶと読み込み直すため、入力途中のフォームなどは消えることがあります。今のSpace・使用中・Chromeのピン留め・音声再生中・保護中・お気に入り・分割ビューのタブは対象外です。1分ごとに確認します。Spaceを右クリックして「このSpaceのタブを休止」を選ぶと、時間を待たずにすぐ休止できます。</p>
      <label>休止しないサイト（1行1件）<textarea name="awake" defaultValue={settings.keepAwakeHosts.join('\n')} placeholder="mail.google.com" /></label><p className="hint">サブドメインも対象。タブの右クリック「このサイトは休止しない」でも追加できます。タブ単位なら「このタブは休止しない」を使います。</p>
      <label className="check"><input type="checkbox" name="enabled" defaultChecked={settings.detectionEnabled} />自動整理の候補検出を有効にする</label><p className="notice">期限を過ぎたタブを候補一覧に追加します。下の自動アーカイブを有効にしない限り、確認なしでは閉じません。</p>
      <label className="check"><input type="checkbox" name="auto" defaultChecked={settings.autoArchive} />候補を確認なしで自動アーカイブする</label><p className="warning">有効にすると、期限を過ぎたタブを確認なしでURLを保存して閉じます。フォーム入力や編集中の内容は失われ、復元できません。使用中・固定・お気に入り・音声再生中・保護中・読み込み中のタブは閉じません。候補検出が有効なときだけ動作します。</p>
      <label>共通の整理期限<select name="hours" defaultValue={settings.archiveHours}><DurationOptions /></select></label><label>履歴の保存日数<input name="retention" type="number" min={1} max={365} required defaultValue={settings.retentionDays} /></label><label>履歴の上限件数<input name="max" type="number" min={1} max={5000} required defaultValue={settings.maxArchive} /></label>
      <label>保存除外ホスト（1行1件）<textarea name="excluded" defaultValue={settings.excludedHosts.join('\n')} placeholder="private.example.com" /></label><p className="hint">サブドメインも除外。保存時に該当する固定・履歴・保存URLを削除します。URL内の機密情報を完全には自動判定できません。</p>
      <label>配色<select name="theme" defaultValue={settings.theme}><option value="system">システムに合わせる</option><option value="light">ライト</option><option value="dark">ダーク</option></select></label><label>スワイプ閾値（小さいほど敏感）<input name="swipe" type="number" min={60} max={300} required defaultValue={settings.swipeThreshold} /></label><p className="hint">ショートカット: Alt/Option + Shift + ← / →。Chromeの拡張機能ショートカット設定で変更できます。</p><button className="primary" disabled={pending}>設定を保存</button>
    </form><hr /><h3>バックアップと移行</h3><p className="hint">JSONは暗号化されません。固定URLや履歴に機密情報が含まれる場合があります。</p><label className="check"><input type="checkbox" checked={archiveExport} onChange={e => setArchiveExport(e.target.checked)} />アーカイブ履歴も出力する</label><button disabled={pending} onClick={() => { void run({ type: 'export', includeArchive: archiveExport }).then(v => { if (typeof v === 'string') download(v); }); }}>JSONをエクスポート</button>
    <label>JSONを読み込む<input type="file" accept=".json,application/json" onChange={e => { const file = e.target.files?.[0]; setImportText(''); setFileError(''); if (!file) return; if (file.size > 4_000_000) { setFileError('ファイルは4MB以下にしてください'); return; } void file.text().then(setImportText).catch(() => setFileError('ファイルを読み込めません')); }} /></label>{fileError && <p className="error" role="alert">{fileError}</p>}<button disabled={pending || !importText} onClick={() => confirm('JSONをインポート', 'Space・コレクション・固定・お気に入りを新しいIDで追加します。共通設定を読み込み、自動整理と自動アーカイブは無効にします。既存の除外ホストとタブを隠す設定は維持します。', { type: 'import', json: importText })}>内容を追加して設定を読み込む…</button>
    <hr /><ArcImportPanel settings={settings} pending={pending} confirm={confirm} />
    <hr /><h3>データの削除</h3><p className="hint">Chromeのタブは閉じません。保存したSpace・固定・履歴とバックアップを初期化し、開いているタブをホームへ再登録します。完全に保存をやめるには、拡張機能をアンインストールしてください。</p><button className="danger" disabled={pending} onClick={() => confirm('保存データを初期化', '元に戻せません。必要なJSONを先に保存してください。開いているタブはホームへ再登録されます。', { type: 'reset', confirmed: true })}>保存データを初期化…</button><p className="hint">初期値: {defaults.archiveHours}時間 / {defaults.retentionDays}日 / {defaults.maxArchive}件。Nook 0.1.0・開発中。</p>
  </>;
}
