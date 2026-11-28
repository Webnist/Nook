import type { BrowserTab } from '../domain/model';
/** Present window positions instead of Chrome's opaque numeric IDs. */
export function windowLabel(live: BrowserTab[], id?: number): string {
  const windows = [...new Set(live.map(t => t.windowId))].sort((a, b) => a - b);
  const index = id === undefined ? -1 : windows.indexOf(id);
  return index < 0 ? '終了したウィンドウ' : `ウィンドウ ${index + 1}`;
}
