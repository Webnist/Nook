import type { BrowserTab, Space, State } from '../domain/model';
import { mutate } from '../domain/workspace';
import { reconcile, type Browser } from './tabs';

/**
 * Arc-like Space switching on top of Chrome tab groups (only when settings.hideOtherSpaces is on).
 * In the focused window each Space owns one tab group; the current Space's group is expanded and
 * every other owned group is collapsed. Tabs are never closed or reloaded.
 * Tabs left alone ("neutral"): Chrome-pinned tabs, favorites, and tabs in groups the user made.
 * Group ids live only for a browser session, so ownership is kept in storage.session.
 */
export interface GroupInfo { id: number; title: string; color: string; collapsed: boolean }
export interface TabGroupsApi {
  focusedWindow(): Promise<number | undefined>;
  list(windowId: number): Promise<GroupInfo[]>;
  group(tabIds: number[], windowId: number, groupId?: number): Promise<number>;
  update(groupId: number, props: { title?: string; color?: Space['color']; collapsed?: boolean }): Promise<void>;
  ungroup(tabIds: number[]): Promise<void>;
  /** Keys are `${windowId}:${spaceId}`. */
  owned(): Promise<Record<string, number>>;
  setOwned(map: Record<string, number>): Promise<void>;
}
export const groupTitle = (space: Pick<Space, 'icon' | 'name'>) => `${space.icon} ${space.name}`.trim();
const NONE = -1;
const grouped = (t: BrowserTab) => t.groupId !== undefined && t.groupId !== NONE;

type Owned = { map: Record<string, number>; bySpace: Map<string, GroupInfo>; bySpaceGroup: Map<number, string> };
async function ownedGroups(s: State, api: TabGroupsApi, windowId: number): Promise<Owned> {
  const map = await api.owned();
  const groups = await api.list(windowId);
  const existing = new Map(groups.map(g => [g.id, g]));
  const bySpace = new Map<string, GroupInfo>(); const bySpaceGroup = new Map<number, string>();
  for (const space of s.spaces) {
    const g = existing.get(map[`${windowId}:${space.id}`]);
    if (g && !bySpaceGroup.has(g.id)) { bySpace.set(space.id, g); bySpaceGroup.set(g.id, space.id); }
  }
  // After a browser restart Chrome restores the groups with new ids; adopt them by their exact title.
  for (const g of groups) {
    if (bySpaceGroup.has(g.id)) continue;
    const space = s.spaces.find(x => !bySpace.has(x.id) && groupTitle(x) === g.title);
    if (space) { bySpace.set(space.id, g); bySpaceGroup.set(g.id, space.id); }
  }
  for (const key of Object.keys(map)) if (key.startsWith(`${windowId}:`)) delete map[key];
  for (const [spaceId, g] of bySpace) map[`${windowId}:${spaceId}`] = g.id;
  return { map, bySpace, bySpaceGroup };
}
function isNeutral(s: State, t: BrowserTab, owned: Owned): boolean {
  const a = s.tabs.find(x => x.tabId === t.id);
  return t.pinned || (a !== undefined && s.favorites.some(f => f.tabUid === a.id)) || (grouped(t) && !owned.bySpaceGroup.has(t.groupId!));
}
const assignment = (s: State, t: BrowserTab | undefined) => t ? s.tabs.find(x => x.tabId === t.id) : undefined;

/**
 * For browser-originated changes (sync): the tab strip is the truth.
 * A tab the user dragged into another Space's group moves to that Space, and activating a tab
 * of another Space makes that Space current. `known` holds the groupId last arranged per tab so
 * that only changes made in the tab strip are taken over.
 */
export async function followTabStrip(s: State, live: BrowserTab[], api: TabGroupsApi, windowId: number, known: Map<number, number>): Promise<void> {
  const owned = await ownedGroups(s, api, windowId);
  const tabs = live.filter(t => t.windowId === windowId);
  for (const t of tabs) {
    const a = assignment(s, t);
    const spaceId = t.groupId === undefined ? undefined : owned.bySpaceGroup.get(t.groupId);
    if (!a || !spaceId || a.spaceId === spaceId || known.get(t.id) === t.groupId || isNeutral(s, t, owned)) continue;
    mutate(s, { type: 'move', kind: 'tabs', id: a.id, spaceId });
  }
  const active = tabs.find(t => t.active);
  const a = assignment(s, active);
  if (active && a && !isNeutral(s, active, owned) && a.spaceId !== s.currentSpaceId) s.currentSpaceId = a.spaceId;
}

/**
 * Makes the focused window show the current Space: its tabs grouped and expanded, others collapsed.
 * The active tab must belong to the current Space (or be neutral), since Chrome keeps the active
 * tab visible. `focus` also moves away from a neutral active tab (explicit Space switch).
 */
export async function arrange(s: State, browser: Browser, api: TabGroupsApi, epoch: string, windowId: number, focus: boolean, known: Map<number, number>): Promise<void> {
  const current = s.currentSpaceId;
  let live = await browser.list();
  let owned = await ownedGroups(s, api, windowId);
  const inWindow = () => live.filter(t => t.windowId === windowId);
  const active = inWindow().find(t => t.active);
  const activeSpace = assignment(s, active)?.spaceId;
  const activeNeutral = active !== undefined && isNeutral(s, active, owned);
  if (!active || (!activeNeutral && activeSpace !== current) || (focus && activeNeutral)) {
    const lastActive = (t: BrowserTab) => s.activity.find(a => a.tabUid === assignment(s, t)?.id)?.lastActiveAt ?? 0;
    const choices = inWindow().filter(t => !isNeutral(s, t, owned) && assignment(s, t)?.spaceId === current).sort((a, b) => lastActive(b) - lastActive(a));
    if (choices[0]) await browser.activate(choices[0].id);
    else if (!activeNeutral || !active) {
      const tab = await browser.create(undefined, windowId);
      reconcile(s, [...live, tab], epoch, Date.now());
      const t = s.tabs.find(x => x.tabId === tab.id);
      if (t) { t.spaceId = current; delete t.folderId; }
    }
    live = await browser.list(); owned = await ownedGroups(s, api, windowId);
  }
  const pending = new Map<string, number[]>(); const release: number[] = [];
  for (const t of inWindow()) {
    const a = assignment(s, t);
    if (!a || t.pinned || t.incognito) continue;
    if (s.favorites.some(f => f.tabUid === a.id)) { if (grouped(t) && owned.bySpaceGroup.has(t.groupId!)) release.push(t.id); continue; }
    if (grouped(t) && !owned.bySpaceGroup.has(t.groupId!)) continue;
    const target = owned.bySpace.get(a.spaceId)?.id;
    if (target === undefined || t.groupId !== target) pending.set(a.spaceId, [...(pending.get(a.spaceId) ?? []), t.id]);
  }
  if (release.length) await api.ungroup(release);
  for (const [spaceId, ids] of pending) {
    const existing = owned.bySpace.get(spaceId);
    const id = await api.group(ids, windowId, existing?.id);
    if (!existing) { const g = { id, title: '', color: '', collapsed: false }; owned.bySpace.set(spaceId, g); owned.bySpaceGroup.set(id, spaceId); owned.map[`${windowId}:${spaceId}`] = id; }
  }
  if (pending.size || release.length) live = await browser.list();
  const activeGroup = inWindow().find(t => t.active)?.groupId;
  for (const [spaceId, g] of owned.bySpace) {
    const space = s.spaces.find(x => x.id === spaceId); if (!space) continue;
    const props: { title?: string; color?: Space['color']; collapsed?: boolean } = {};
    if (g.title !== groupTitle(space)) props.title = groupTitle(space);
    if (g.color !== space.color) props.color = space.color;
    const collapsed = spaceId !== current && activeGroup !== g.id;
    if (g.collapsed !== collapsed) props.collapsed = collapsed;
    if (Object.keys(props).length) await api.update(g.id, props);
  }
  await api.setOwned(owned.map);
  for (const t of inWindow()) known.set(t.id, t.groupId ?? NONE);
}

/** Turning the feature off: dissolve our groups so the tab strip returns to plain tabs. */
export async function releaseAll(live: BrowserTab[], api: TabGroupsApi): Promise<void> {
  const ours = new Set(Object.values(await api.owned()));
  const ids = live.filter(t => t.groupId !== undefined && ours.has(t.groupId)).map(t => t.id);
  if (ids.length) await api.ungroup(ids);
  await api.setOwned({});
}
