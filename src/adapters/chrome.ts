import type { BrowserTab, Snapshot } from '../domain/model';
import type { Command } from '../domain/commands';
import type { Browser } from '../services/tabs';
import type { TabGroupsApi } from '../services/groups';
import type { Store } from '../storage/repository';
/** Split View fields and methods (Chrome 140+/155+) that @types/chrome 0.3.7 does not declare yet. */
type SplitTab = chrome.tabs.Tab & { splitViewId?: number };
type SplitTabs = typeof chrome.tabs & { createSplit?(tabIds: [number, number]): Promise<number>; unsplit?(splitViewId: number): Promise<void> };
const splitApi = () => chrome.tabs as SplitTabs;
export const canSplit = () => typeof globalThis.chrome?.tabs !== 'undefined' && typeof splitApi().createSplit === 'function';
const SPLIT_UNSUPPORTED = 'このChromeは拡張機能からの分割ビューに対応していません（Chrome 155以降が必要です）';
function normalize(t: chrome.tabs.Tab): BrowserTab {
  if (t.id === undefined) throw new Error('タブIDがありません');
  return { id: t.id, windowId: t.windowId, url: t.url ?? '', title: t.title ?? '無題', active: t.active, pinned: t.pinned, audible: Boolean(t.audible), discarded: t.discarded, incognito: t.incognito, status: t.status, pendingUrl: t.pendingUrl, lastAccessed: t.lastAccessed, openerTabId: t.openerTabId, groupId: t.groupId, splitViewId: (t as SplitTab).splitViewId, index: t.index };
}
export const browser: Browser = {
  async list() { return (await chrome.tabs.query({})).filter(t => t.id !== undefined && !t.incognito).map(normalize); },
  async get(id) { return normalize(await chrome.tabs.get(id)); },
  async create(url, windowId, active = true) { return normalize(await chrome.tabs.create({ ...(url ? { url } : {}), ...(windowId !== undefined ? { windowId } : {}), active })); },
  async activate(id) { const tab = await chrome.tabs.get(id); await chrome.windows.update(tab.windowId, { focused: true }); await chrome.tabs.update(id, { active: true }); },
  async navigate(id, url) { await chrome.tabs.update(id, { url }); },
  async discard(id) { await chrome.tabs.discard(id); },
  async remove(id) { await chrome.tabs.remove(id); },
  /** Chrome requires adjacent tabs with the same window, pinned state and group; line them up first. */
  async split(a, b) {
    const api = splitApi(); if (typeof api.createSplit !== 'function') throw new Error(SPLIT_UNSUPPORTED);
    const align = async () => {
      const [first, second] = [await chrome.tabs.get(a), await chrome.tabs.get(b)];
      if (second.windowId !== first.windowId || Math.abs(second.index - first.index) !== 1) {
        const after = second.windowId === first.windowId && second.index < first.index ? first.index : first.index + 1;
        await chrome.tabs.move(b, { windowId: first.windowId, index: after });
      }
      const moved = await chrome.tabs.get(b);
      if (moved.groupId !== first.groupId) {
        if (first.groupId === chrome.tabGroups.TAB_GROUP_ID_NONE) await chrome.tabs.ungroup(b);
        else await chrome.tabs.group({ groupId: first.groupId, tabIds: [b] });
      }
    };
    await align(); await align();
    await api.createSplit([a, b]);
    await this.activate(a);
  },
  async unsplit(splitViewId) { const api = splitApi(); if (typeof api.unsplit !== 'function') throw new Error(SPLIT_UNSUPPORTED); await api.unsplit(splitViewId); },
};
export const tabGroups: TabGroupsApi = {
  async focusedWindow() {
    try { const w = await chrome.windows.getLastFocused({ windowTypes: ['normal'] } as chrome.windows.QueryOptions); return w.incognito ? undefined : w.id; } catch { return undefined; }
  },
  async list(windowId) { return (await chrome.tabGroups.query({ windowId })).map(g => ({ id: g.id, title: g.title ?? '', color: String(g.color), collapsed: g.collapsed })); },
  async group(tabIds, windowId, groupId) {
    const ids = tabIds as [number, ...number[]];
    return chrome.tabs.group(groupId === undefined ? { tabIds: ids, createProperties: { windowId } } : { tabIds: ids, groupId });
  },
  async update(groupId, props) { await chrome.tabGroups.update(groupId, props as chrome.tabGroups.UpdateProperties); },
  async ungroup(tabIds) { if (tabIds.length) await chrome.tabs.ungroup(tabIds as [number, ...number[]]); },
  async owned() {
    const value: unknown = (await chrome.storage.session.get('groups')).groups;
    if (!value || typeof value !== 'object') return {};
    return Object.fromEntries(Object.entries(value).filter((e): e is [string, number] => typeof e[1] === 'number'));
  },
  async setOwned(map) { await chrome.storage.session.set({ groups: map }); },
};
export const localStore: Store = {
  async get(key) { return (await chrome.storage.local.get(key))[key]; },
  async set(key, value) { await chrome.storage.local.set({ [key]: value }); },
  async clear() { await chrome.storage.local.clear(); },
};
export async function prepare(): Promise<string> {
  await chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
  await chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
  const session = await chrome.storage.session.get('epoch');
  let epoch = session.epoch;
  if (typeof epoch !== 'string') { epoch = crypto.randomUUID(); await chrome.storage.session.set({ epoch }); }
  await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  if (!await chrome.alarms.get('archive-review')) await chrome.alarms.create('archive-review', { periodInMinutes: 5 });
  if (!await chrome.alarms.get('discard-check')) await chrome.alarms.create('discard-check', { periodInMinutes: 1 });
  return epoch as string;
}
export function validSender(sender: chrome.runtime.MessageSender): boolean {
  return sender.id === chrome.runtime.id && sender.url === chrome.runtime.getURL('sidepanel.html');
}
export function registerHandlers(handlers: {
  message(input: unknown): Promise<unknown>;
  sync(): void;
  step(delta: -1 | 1): void;
  replaced(added: number, removed: number): void;
  grouped(): void;
  removed(tabId: number, isWindowClosing: boolean): void;
  active(tabId: number): void;
  created(): void;
  discardIdle(): void;
}): void {
  chrome.runtime.onMessage.addListener((input, sender, respond) => {
    if (!validSender(sender)) { respond({ ok: false, error: '送信元を確認できません' }); return false; }
    handlers.message(input).then(data => respond({ ok: true, data })).catch(e => respond({ ok: false, error: e instanceof Error ? e.message : '操作に失敗しました' }));
    return true;
  });
  chrome.runtime.onInstalled.addListener(handlers.sync);
  chrome.runtime.onStartup.addListener(handlers.sync);
  chrome.alarms.onAlarm.addListener(a => { if (a.name === 'archive-review') handlers.sync(); if (a.name === 'discard-check') handlers.discardIdle(); });
  chrome.tabs.onCreated.addListener(handlers.created);
  chrome.tabs.onRemoved.addListener((tabId, info) => handlers.removed(tabId, info.isWindowClosing));
  chrome.tabs.onUpdated.addListener((_id, info) => {
    if (info.url || info.status || info.title || info.pinned !== undefined || info.audible !== undefined || info.discarded !== undefined) handlers.sync();
    else if (info.groupId !== undefined) handlers.grouped();
  });
  chrome.tabs.onActivated.addListener(info => handlers.active(info.tabId));
  chrome.windows.onFocusChanged.addListener(handlers.sync);
  chrome.tabs.onAttached.addListener(handlers.sync);
  chrome.tabs.onDetached.addListener(handlers.sync);
  chrome.tabs.onReplaced.addListener(handlers.replaced);
  chrome.commands.onCommand.addListener(command => { if (command === 'previous-space') handlers.step(-1); if (command === 'next-space') handlers.step(1); });
}
/**
 * Closes (minimises) this side panel. Reopen it with the toolbar icon or its shortcut (_execute_action,
 * Alt+Shift+S): openPanelOnActionClick makes Chrome itself toggle the panel, so no user-gesture handling here.
 */
export async function closePanel(): Promise<void> {
  const api = chrome.sidePanel as typeof chrome.sidePanel & { close?(o: { windowId: number }): Promise<void> };
  try { const w = await chrome.windows.getCurrent(); if (typeof api.close === 'function' && w.id !== undefined) { await api.close({ windowId: w.id }); return; } } catch { /* fall back below */ }
  window.close();
}
export async function send(command: Command): Promise<Snapshot | string> {
  if (!globalThis.chrome?.runtime?.id) throw new Error('Chromeへ拡張機能を読み込んでから開いてください');
  if (command.type === 'archive-candidates' && command.items.length > 100) {
    let closed = 0; let skipped = 0; let last: Snapshot | undefined;
    for (let offset = 0; offset < command.items.length; offset += 100) {
      try {
        const result = await send({ ...command, items: command.items.slice(offset, offset + 100) });
        if (typeof result !== 'string') { last = result; closed += result.batchResult?.closed ?? 0; skipped += result.batchResult?.skipped ?? 0; }
      } catch (e) { throw new Error(`前の処理単位までに${closed}件閉鎖済み、${skipped}件見送り。${e instanceof Error ? e.message : '一括処理を停止しました'}`, { cause: e }); }
    }
    if (!last) throw new Error('処理対象がありません');
    return { ...last, notice: `${closed}件をアーカイブしました。状態が変わった${skipped}件は閉じていません。`, batchResult: { closed, skipped } };
  }
  const reply = await chrome.runtime.sendMessage(command);
  if (!reply?.ok) throw new Error(reply?.error ?? 'バックグラウンドと通信できません。拡張機能を再読み込みしてください。');
  return reply.data;
}
export function watch(callback: () => void): () => void {
  const listener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => { if (area === 'local' && changes.state) callback(); };
  chrome.storage.onChanged.addListener(listener); return () => chrome.storage.onChanged.removeListener(listener);
}
export function favicon(url: string): string {
  return `${chrome.runtime.getURL('_favicon/')}?pageUrl=${encodeURIComponent(url)}&size=32`;
}
export async function recordError(): Promise<void> { await chrome.action.setBadgeText({ text: '!' }); await chrome.action.setTitle({ title: 'Nook — パネルを開いて状態を確認してください' }); }
export async function clearError(): Promise<void> { await chrome.action.setBadgeText({ text: '' }); }
