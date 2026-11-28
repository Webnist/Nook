import type { BrowserTab, State } from '../domain/model';
import { isSplit } from './tabs';

/** Upper bound per automatic run, so one alarm run stays short. */
export const DISCARD_BATCH = 20;

/**
 * Tabs of other Spaces to free from memory (settings.discardMinutes, off by default).
 * Discarding keeps the tab in the strip and reloads it when selected, but a reload can drop unsaved
 * form input, so anything in use or marked as important is left alone: the current Space, active,
 * Chrome-pinned, audible, loading, split-view, protected and favorite tabs, tabs, pins and sites marked
 * "keep awake", and tabs used recently.
 */
export function discardTargets(s: State, live: BrowserTab[], now: number): number[] {
  const minutes = s.settings.discardMinutes;
  if (!minutes) return [];
  return pick(s, live, t => t.spaceId !== s.currentSpaceId && now - (s.activity.find(a => a.tabUid === t.id)?.lastActiveAt ?? now) >= minutes * 60_000, DISCARD_BATCH);
}

/** "Sleep this Space now" from the menu: every tab of the Space at once, regardless of the setting or idle time. */
export function spaceDiscardTargets(s: State, live: BrowserTab[], spaceId: string): number[] {
  return pick(s, live, t => t.spaceId === spaceId, Infinity);
}

function pick(s: State, live: BrowserTab[], wanted: (t: State['tabs'][number]) => boolean, limit: number): number[] {
  const out: number[] = [];
  for (const tab of live) {
    if (tab.active || tab.discarded || tab.pinned || tab.audible || tab.incognito || tab.status !== 'complete' || isSplit(tab)) continue;
    const t = s.tabs.find(x => x.tabId === tab.id);
    if (!t || t.protected || t.keepAwake || s.pins.some(p => p.keepAwake && p.tabUid === t.id) || keptAwake(tab.url, s.settings.keepAwakeHosts) || s.favorites.some(f => f.tabUid === t.id) || !wanted(t)) continue;
    out.push(tab.id);
    if (out.length >= limit) break;
  }
  return out;
}

/** The live URL is used, so sites excluded from saving can still be kept awake. */
export function keptAwake(url: string, hosts: readonly string[]): boolean {
  if (!hosts.length) return false;
  let host: string;
  try { host = new URL(url).hostname; } catch { return false; }
  return hosts.some(h => host === h || host.endsWith(`.${h}`));
}
