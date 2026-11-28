import { describe, expect, it } from 'vitest';
import { initialState, validateState } from '../src/domain/model';
import { migrate, Repository } from '../src/storage/repository';
import { exportData, importData } from '../src/domain/transfer';
import { storableUrl, safeUrl, redact, sensitiveParam } from '../src/domain/privacy';
import { reconcile } from '../src/services/tabs';
import { mutate } from '../src/domain/workspace';
import { MemoryStore, tab } from './helpers';
import { SwipeGesture } from '../src/ui/gesture';
describe('Storage, migrations and privacy', () => {
  it('migrates version 0 and rejects unknown future schemas without overwriting', async () => {
    const state = initialState(); expect(migrate({ ...state, schemaVersion: 0 }).schemaVersion).toBe(1);
    const store = new MemoryStore(); store.values.set('state', { ...state, schemaVersion: 999 }); store.values.set('backup', state);
    await expect(new Repository(store).read()).rejects.toThrow('新しい版'); expect(store.writes).toEqual([]);
  });
  it('recovers corrupt current from valid backup and fails closed if both corrupt', async () => {
    const store = new MemoryStore(); const s = initialState(); store.values.set('state', 'broken'); store.values.set('backup', s);
    const repo = new Repository(store); expect((await repo.read()).currentSpaceId).toBe(s.currentSpaceId); expect(repo.warning).toContain('破損');
    store.values.set('backup', {}); await expect(repo.read()).rejects.toThrow('読み込めません');
  });
  it.each(['javascript:alert(1)', 'data:text/html,hello', 'file:///etc/passwd', 'https://name:pass@example.org/', 'chrome://settings', ''])('rejects unsafe URL %s', url => { expect(safeUrl(url)).toBe(false); });
  it('excludes sensitive queries, callbacks and domain-boundary matches', () => {
    const settings = { excludedHosts: ['example.org'] };
    expect(storableUrl('https://sub.example.org/path', settings)).toBe(false);
    expect(storableUrl('https://notexample.org/path', settings)).toBe(true);
    expect(storableUrl('https://other.org/?access_token=secret', settings)).toBe(false);
    expect(storableUrl('https://other.org/#token=secret', settings)).toBe(false);
    expect(storableUrl('https://other.org/oauth/callback', settings)).toBe(false);
  });
  it.each(['access_token', 'id_token', 'refreshToken', 'client_secret', 'password', 'X-Amz-Signature', 'sig', 'sessionId', 'PHPSESSID', 'JSESSIONID', 'sid', 'api_key', 'apiKey', 'apikey', 'key', 'code', 'auth', 'auth_code', 'verificationCode', 'SAMLResponse', 'jwt', 'otp', 'ticket'])('treats %s as a credential parameter', key => {
    expect(sensitiveParam(key)).toBe(true);
  });
  it.each(['authuser', 'author', 'keyword', 'keywords', 'zipcode', 'country_code', 'lang_code', 'promo_code', 'hotkey', 'monkey', 'q', 'page', 'sort_key'])('allows the ordinary parameter %s', key => {
    expect(sensitiveParam(key)).toBe(false);
  });
  it('stores everyday URLs that the old substring check rejected, and still checks SPA fragments', () => {
    const settings = { excludedHosts: [] };
    expect(storableUrl('https://docs.google.com/document/d/abc/edit?authuser=0', settings)).toBe(true);
    expect(storableUrl('https://shop.example.com/search?keyword=靴&zipcode=1000001', settings)).toBe(true);
    expect(storableUrl('https://blog.example.com/?author=me#comments', settings)).toBe(true);
    expect(storableUrl('https://app.example.com/#/settings?code=abc', settings)).toBe(false);
    expect(storableUrl('https://app.example.com/?state=x&code=abc', settings)).toBe(false);
  });
  it('purges excluded URLs from current and backup', async () => {
    const s = initialState(); reconcile(s, [tab()], crypto.randomUUID(), 1000); mutate(s, { type: 'pin', id: s.tabs[0].id });
    const store = new MemoryStore(); const repo = new Repository(store); await repo.save(s);
    s.settings.excludedHosts = ['example.org']; redact(s); await repo.save(s, true);
    expect(JSON.stringify([...store.values.values()])).not.toContain('https://example.org'); expect(s.pins).toHaveLength(0);
  });
  it('exports no runtime bindings and requires opt-in for history', () => {
    const s = initialState(); reconcile(s, [tab()], crypto.randomUUID(), 1000); mutate(s, { type: 'pin', id: s.tabs[0].id });
    const d = JSON.parse(exportData(s, false)); expect(d.tabs).toBeUndefined(); expect(d.pins[0].tabUid).toBeUndefined(); expect(d.archive).toBeUndefined();
    expect(JSON.parse(exportData(s, true)).archive).toEqual([]);
  });
  it('imports append-only with new IDs and no automatic enabling', () => {
    const s = initialState(); reconcile(s, [tab()], crypto.randomUUID(), 1000); mutate(s, { type: 'pin', id: s.tabs[0].id });
    const originalId = s.spaces[0].id; const d = JSON.parse(exportData(s, false)); d.settings.detectionEnabled = true;
    importData(s, JSON.stringify(d)); expect(s.spaces).toHaveLength(2); expect(s.spaces[0].id).toBe(originalId); expect(s.spaces[1].id).not.toBe(originalId); expect(s.settings.detectionEnabled).toBe(false); validateState(s);
  });
  it('rejects oversized, malicious and broken-reference imports', () => {
    const s = initialState(); const d = JSON.parse(exportData(s, false));
    d.pins.push({ id: crypto.randomUUID(), spaceId: s.currentSpaceId, title: '<img onerror=alert(1)>', url: 'javascript:alert(1)' });
    expect(() => importData(s, JSON.stringify(d))).toThrow('保存禁止');
    d.pins[0].url = 'https://example.org'; d.pins[0].spaceId = crypto.randomUUID(); expect(() => importData(s, JSON.stringify(d))).toThrow('所属Space');
    expect(() => importData(s, 'x'.repeat(4_000_001))).toThrow('4MB');
  });
});
describe('Phase 4 swipe protection', () => {
  it('accumulates horizontal intent and fires once for long inertia', () => {
    const g = new SwipeGesture(); expect(g.feed(60, 0, 0, 120)).toBe(0); expect(g.feed(61, 0, 40, 120)).toBe(1);
    for (let t = 60; t < 3000; t += 20) expect(g.feed(100, 0, t, 120)).toBe(0);
    expect(g.feed(-150, 0, 3500, 120)).toBe(-1);
  });
  it('ignores vertical, diagonal and editing gestures; blocked gesture stays blocked until quiet', () => {
    const g = new SwipeGesture(); expect(g.feed(200, 200, 0, 120)).toBe(0); expect(g.feed(200, 0, 50, 120)).toBe(0);
    expect(g.feed(200, 0, 400, 120, true)).toBe(0); expect(g.feed(200, 0, 450, 120)).toBe(0); expect(g.feed(200, 0, 800, 120)).toBe(1);
  });
  it('direction reversal cancels accumulation and obeys sensitivity', () => {
    const g = new SwipeGesture(); expect(g.feed(90, 0, 0, 200)).toBe(0); expect(g.feed(-120, 0, 40, 200)).toBe(0); expect(g.feed(-85, 0, 60, 200)).toBe(-1);
  });
});
