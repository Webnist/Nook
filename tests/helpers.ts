import type { Store } from '../src/storage/repository';
import type { Browser } from '../src/services/tabs';
import type { BrowserTab } from '../src/domain/model';
export class MemoryStore implements Store {
  values = new Map<string, unknown>();
  writes: string[] = [];
  failWrite = false;
  async get(key: string) { return structuredClone(this.values.get(key)); }
  async set(key: string, value: unknown) { if (this.failWrite) throw new Error('QUOTA_BYTES'); this.writes.push(key); this.values.set(key, structuredClone(value)); }
  async clear() { this.values.clear(); }
}
export const tab = (id = 1, changes: Partial<BrowserTab> = {}): BrowserTab => ({ id, windowId: 1, url: 'https://example.org/article', title: '記事', active: false, pinned: false, audible: false, incognito: false, discarded: false, status: 'complete', ...changes });
export class FakeBrowser implements Browser {
  tabs: BrowserTab[] = [tab()];
  removed: number[] = [];
  activated: number[] = [];
  created: string[] = [];
  beforeGet?: () => void;
  onRemove?: () => void;
  async list() { return structuredClone(this.tabs); }
  async get(id: number) { this.beforeGet?.(); const t = this.tabs.find(t => t.id === id); if (!t) throw new Error('No tab'); return structuredClone(t); }
  async create(url = 'chrome://newtab/', windowId = 1, active = true) { this.created.push(url); const t = tab(Math.max(0, ...this.tabs.map(t => t.id)) + 1, { url, windowId, active }); if (active) this.tabs.forEach(t => { t.active = false; }); this.tabs.push(t); return structuredClone(t); }
  navigated: [number, string][] = [];
  discarded: number[] = [];
  async discard(id: number) { this.discarded.push(id); const t = this.tabs.find(t => t.id === id); if (t) t.discarded = true; }
  async activate(id: number) { this.activated.push(id); }
  async navigate(id: number, url: string) { this.navigated.push([id, url]); const t = this.tabs.find(t => t.id === id); if (t) t.url = url; }
  async remove(id: number) { this.onRemove?.(); this.removed.push(id); this.tabs = this.tabs.filter(t => t.id !== id); }
}
