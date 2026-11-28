import { afterEach, describe, expect, it, vi } from 'vitest';
import { send } from '../src/adapters/chrome';
import { initialState, type Snapshot } from '../src/domain/model';
const items = Array.from({ length: 205 }, (_, i) => ({ id: crypto.randomUUID(), expectedUrl: `https://example.org/${i}` }));
afterEach(() => vi.unstubAllGlobals());
describe('large confirmed batches', () => {
  it('splits into bounded commands and aggregates closed/skipped counts', async () => {
    const sendMessage = vi.fn(async (c: { items: unknown[] }) => ({ ok: true, data: { state: initialState(), live: [], batchResult: { closed: c.items.length - 1, skipped: 1 } } }));
    vi.stubGlobal('chrome', { runtime: { id: 'test-extension', sendMessage } });
    const result = await send({ type: 'archive-candidates', items, confirmed: true }) as Snapshot;
    expect(sendMessage.mock.calls.map(([c]) => c.items.length)).toEqual([100, 100, 5]);
    expect(result.batchResult).toEqual({ closed: 202, skipped: 3 });
  });
  it('does not submit the remainder when an intermediate operation fails', async () => {
    const sendMessage = vi.fn().mockResolvedValueOnce({ ok: true, data: { state: initialState(), live: [], batchResult: { closed: 100, skipped: 0 } } }).mockResolvedValueOnce({ ok: false, error: '保存失敗' });
    vi.stubGlobal('chrome', { runtime: { id: 'test-extension', sendMessage } });
    await expect(send({ type: 'archive-candidates', items, confirmed: true })).rejects.toThrow('100件閉鎖済み');
    expect(sendMessage).toHaveBeenCalledTimes(2);
  });
});
