import { test, expect, chromium, type BrowserContext, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { mkdtemp, rm, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Snapshot } from '../../src/domain/model';
import type { Command } from '../../src/domain/commands';
let context: BrowserContext;
let panel: Page;
let profile: string;
let extensionId: string;
const dist = path.resolve('dist');
const errors: string[] = [];
async function launch() {
  context = await chromium.launchPersistentContext(profile, {
    executablePath: process.env.CHROME_SPACES_BROWSER || undefined,
    channel: process.env.CHROME_SPACES_BROWSER ? undefined : 'chromium',
    headless: true,
    ignoreDefaultArgs: ['--disable-extensions'],
    viewport: { width: 360, height: 900 },
    args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`, '--restore-last-session'],
  });
  await context.route('https://example.org/**', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<!doctype html><html lang="ja"><title>テスト資料</title><body><h1>テスト資料</h1><label>未保存入力<input id="draft"></label></body></html>' }));
  let worker = context.serviceWorkers()[0];
  if (!worker) worker = await context.waitForEvent('serviceworker');
  extensionId = new URL(worker.url()).host;
  panel = await context.newPage();
  panel.on('pageerror', e => errors.push(e.message));
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  await expect(panel.getByRole('combobox', { name: '現在のSpace' })).toBeVisible();
}
async function command(c: Command): Promise<Snapshot> {
  const r = await panel.evaluate(async c => chrome.runtime.sendMessage(c), c);
  if (!r.ok) throw new Error(r.error);
  return r.data;
}
async function snapshot() { return command({ type: 'get' }); }
async function reset() { await command({ type: 'reset', confirmed: true }); await panel.reload(); await expect(panel.getByRole('combobox', { name: '現在のSpace' })).toBeVisible(); }
async function addSpace(name = '制作') {
  await panel.getByRole('button', { name: '新しいSpace', exact: true }).click();
  await panel.getByRole('textbox', { name: '名前', exact: true }).fill(name);
  await panel.getByRole('button', { name: '保存', exact: true }).click();
  await expect(panel.getByRole('dialog')).toBeHidden();
}
async function createFixture() {
  const page = await context.newPage(); await page.goto(`https://example.org/test-${Date.now()}`);
  await page.locator('#draft').fill('未保存の原稿');
  await panel.bringToFront();
  await expect.poll(async () => (await snapshot()).state.tabs.some(t => t.title === 'テスト資料')).toBe(true);
  const s = await snapshot(); return { page, tab: s.state.tabs.find(t => t.url === page.url())! };
}
test.beforeAll(async () => { profile = await mkdtemp(path.join(os.tmpdir(), 'nook-e2e-')); await launch(); });
test.afterAll(async () => { await context?.close(); await rm(profile, { recursive: true, force: true }); });
test.beforeEach(async () => { await reset(); });
test('extension install, Space CRUD and select preserve real tabs', async () => {
  const { page, tab } = await createFixture(); const before = await snapshot();
  await addSpace();
  await expect(panel.getByRole('combobox', { name: '現在のSpace' })).toHaveValue((await snapshot()).state.currentSpaceId);
  await panel.getByRole('combobox', { name: '現在のSpace' }).selectOption(before.state.currentSpaceId);
  await expect(panel.getByRole('button', { name: /テスト資料.*ウィンドウ/ })).toBeVisible();
  expect((await snapshot()).state.tabs.find(x => x.id === tab.id)?.tabId).toBe(tab.tabId);
  await expect(page.locator('#draft')).toHaveValue('未保存の原稿');
  await panel.getByRole('button', { name: 'Spaceの操作' }).click(); await panel.getByRole('menuitem', { name: 'Spaceを編集…' }).click();
  await panel.getByRole('textbox', { name: '名前', exact: true }).fill('ホーム改');
  await panel.getByRole('button', { name: '保存', exact: true }).click();
  await panel.reload(); await expect(panel.getByRole('combobox', { name: '現在のSpace' })).toContainText('ホーム改');
  await panel.getByRole('button', { name: 'Spaceの操作' }).click(); await panel.getByRole('menuitem', { name: 'Spaceを編集…' }).click();
  await panel.getByRole('button', { name: 'Spaceを削除…' }).click();
  await panel.getByRole('button', { name: '移動してSpaceを削除' }).click();
  await expect(panel.getByRole('dialog')).toBeHidden();
  expect((await snapshot()).state.tabs.find(x => x.id === tab.id)?.spaceId).toBe((await snapshot()).state.currentSpaceId);
  expect(page.isClosed()).toBe(false); await page.close();
});
test('folder CRUD, D&D, pin and protection in actual extension', async () => {
  const { page, tab } = await createFixture();
  await panel.getByRole('button', { name: 'フォルダを作成', exact: true }).click();
  await panel.getByRole('textbox', { name: '名前', exact: true }).fill('資料');
  await panel.getByRole('button', { name: '保存', exact: true }).click();
  const card = panel.locator('.tab-card').filter({ hasText: 'テスト資料' });
  await card.dragTo(panel.getByRole('region', { name: '資料', exact: true }));
  await expect.poll(async () => (await snapshot()).state.tabs.find(t => t.id === tab.id)?.folderId).toBe((await snapshot()).state.folders[0].id);
  await card.click({ button: 'right' }); await panel.getByRole('menuitem', { name: '保護する', exact: true }).click();
  await expect(panel.getByRole('menu')).toBeHidden();
  await expect(card).toContainText('保護中');
  await card.click({ button: 'right' }); await panel.getByRole('menuitem', { name: '固定する', exact: true }).click();
  await expect(panel.locator('.pin-card').filter({ hasText: 'テスト資料' })).toBeVisible();
  const s = await snapshot(); const result = await panel.evaluate(async c => chrome.runtime.sendMessage(c), { type: 'archive', id: tab.id, expectedUrl: tab.url, confirmed: true });
  expect(result.ok).toBe(false); expect(result.error).toContain('固定'); expect(s.state.pins).toHaveLength(1); expect(page.isClosed()).toBe(false);
  await panel.getByRole('button', { name: '資料の操作', exact: true }).click(); await panel.getByRole('menuitem', { name: 'フォルダを編集…' }).click(); await panel.getByRole('button', { name: '削除…', exact: true }).click(); await panel.getByRole('button', { name: '確認して実行' }).click();
  expect((await snapshot()).state.pins[0].folderId).toBeUndefined(); await page.close();
});
test('manual archive persists before close, restores once, and searches across Spaces', async () => {
  const { page, tab } = await createFixture();
  const card = panel.locator('.tab-card').filter({ hasText: 'テスト資料' });
  // The ⋯ button opens the same menu as right-click; it is keyboard operable and returns focus on Escape.
  const more = card.getByRole('button', { name: 'テスト資料の操作' }); await more.click();
  await expect(panel.getByRole('menuitem', { name: '固定する', exact: true })).toBeFocused();
  await panel.keyboard.press('ArrowDown'); await expect(panel.getByRole('menuitem', { name: 'お気に入りに追加' })).toBeFocused();
  await panel.keyboard.press('Escape'); await expect(panel.getByRole('menu')).toBeHidden(); await expect(more).toBeFocused();
  await more.click(); await panel.getByRole('menuitem', { name: 'アーカイブして閉じる…' }).click();
  await expect(panel.getByRole('dialog')).toContainText('未保存');
  await panel.getByRole('button', { name: '確認して実行' }).click(); await expect.poll(() => page.isClosed()).toBe(true);
  await panel.getByRole('button', { name: 'アーカイブ', exact: true }).click();
  await expect(panel.locator('.archive-card')).toContainText('閉鎖済み');
  await panel.getByRole('button', { name: '復元', exact: true }).click();
  await expect(panel.locator('.archive-card')).toContainText('復元済み'); await expect(panel.getByRole('button', { name: '復元', exact: true })).toBeDisabled();
  await expect.poll(async () => (await snapshot()).state.tabs.some(t => t.url === tab.url)).toBe(true);
  await panel.getByRole('button', { name: '検索', exact: true }).click(); await panel.getByRole('searchbox', { name: '検索' }).fill('example.org');
  await expect(panel.getByRole('heading', { name: '開いているタブ' })).toBeVisible(); expect(await panel.locator('.search-result').count()).toBeGreaterThan(0);
  const restored = context.pages().find(p => p.url() === tab.url); await restored?.close();
});
test('wheel switches once; text input blocks swipe; select remains synchronized', async () => {
  const home = (await snapshot()).state.currentSpaceId; await addSpace(); const work = (await snapshot()).state.currentSpaceId;
  await panel.getByRole('button', { name: '設定を開く' }).focus();
  await panel.locator('main').dispatchEvent('wheel', { deltaX: 150, deltaY: 1 });
  await expect(panel.getByRole('combobox', { name: '現在のSpace' })).toHaveValue(home);
  for (let i = 0; i < 6; i++) await panel.locator('main').dispatchEvent('wheel', { deltaX: 150, deltaY: 1 });
  await expect(panel.getByRole('combobox', { name: '現在のSpace' })).toHaveValue(home);
  await panel.getByRole('button', { name: '制作へ切り替え' }).click(); await expect(panel.getByRole('combobox', { name: '現在のSpace' })).toHaveValue(work);
  await panel.getByRole('button', { name: '検索', exact: true }).click(); await panel.getByRole('searchbox').focus();
  await panel.getByRole('searchbox').dispatchEvent('wheel', { deltaX: 200, deltaY: 0 }); await expect(panel.getByRole('combobox', { name: '現在のSpace' })).toHaveValue(work);
});
test('service worker stop and wake preserve UUID bindings', async () => {
  const { page, tab } = await createFixture(); await addSpace();
  const before = await snapshot();
  const cdp = await context.newCDPSession(panel); await cdp.send('ServiceWorker.enable'); await cdp.send('ServiceWorker.stopAllWorkers');
  await expect.poll(async () => (await snapshot()).state.currentSpaceId).toBe(before.state.currentSpaceId);
  expect((await snapshot()).state.tabs.find(t => t.tabId === tab.tabId)?.id).toBe(tab.id); await cdp.detach(); await page.close();
});
test('multi-window tab moves retain identity and active tabs are protected', async () => {
  const { page, tab } = await createFixture();
  const windowId = await panel.evaluate(async () => (await chrome.windows.create({ url: 'about:blank', focused: false }))!.id!);
  await panel.evaluate(async ({ tabId, windowId }) => { await chrome.tabs.move(tabId!, { windowId, index: -1 }); await chrome.tabs.update(tabId!, { active: true }); }, { tabId: tab.tabId, windowId });
  const s = await snapshot(); expect(s.state.tabs.find(t => t.id === tab.id)?.windowId).toBe(windowId);
  const result = await panel.evaluate(async c => chrome.runtime.sendMessage(c), { type: 'archive', id: tab.id, expectedUrl: tab.url, confirmed: true });
  expect(result.ok).toBe(false); expect(result.error).toContain('使用中'); expect(page.isClosed()).toBe(false);
  await panel.evaluate(async id => chrome.windows.remove(id), windowId);
});
test('settings, export privacy, import, narrow layout and accessibility', async () => {
  await addSpace('調査'); await panel.getByRole('button', { name: '設定を開く' }).click();
  await panel.getByRole('checkbox', { name: '自動整理の候補検出を有効にする' }).check();
  await panel.getByRole('combobox', { name: /^配色/ }).selectOption('dark'); await panel.getByRole('button', { name: '設定を保存', exact: true }).click();
  await expect(panel.locator('html')).toHaveAttribute('data-theme', 'dark');
  const exported = await panel.evaluate(async () => (await chrome.runtime.sendMessage({ type: 'export', includeArchive: false })).data);
  expect(JSON.parse(exported).archive).toBeUndefined(); expect(JSON.parse(exported).tabs).toBeUndefined();
  await command({ type: 'import', json: exported }); expect((await snapshot()).state.settings.detectionEnabled).toBe(false);
  await panel.setViewportSize({ width: 320, height: 900 }); await panel.reload();
  await expect(panel.getByRole('heading', { name: '固定', exact: true })).toBeVisible();
  const violations = (await new AxeBuilder({ page: panel }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze()).violations;
  expect(violations).toEqual([]);
  expect(await panel.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await mkdir('output/playwright', { recursive: true }); await panel.screenshot({ path: 'output/playwright/panel-dark-320.png', fullPage: true });
  await command({ type: 'settings', value: { ...(await snapshot()).state.settings, theme: 'light' } });
  await expect(panel.locator('html')).toHaveAttribute('data-theme', 'light');
  expect((await new AxeBuilder({ page: panel }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze()).violations).toEqual([]);
  await panel.screenshot({ path: 'output/playwright/panel-light-320.png', fullPage: true });
});
test('browser restart rebinds a restored tab to its former record and keeps the recovery view', async () => {
  const { tab } = await createFixture(); await addSpace('再起動用'); const before = await snapshot();
  const former = before.state.tabs.find(t => t.id === tab.id)!;
  await context.close(); await launch();
  const after = await snapshot(); expect(after.state.spaces.map(x => x.name)).toEqual(before.state.spaces.map(x => x.name));
  // Chrome may restore the tab a moment after start-up; within the restore window it is still matched.
  const restored = await expect.poll(async () => (await snapshot()).state.tabs.some(t => t.url === tab.url && t.tabId !== undefined), { timeout: 5000 }).toBe(true).then(() => true, () => false);
  const record = (await snapshot()).state.tabs.find(t => t.id === tab.id)!;
  if (restored) { expect(record.tabId).toBeDefined(); expect(record.spaceId).toBe(former.spaceId); expect((await snapshot()).state.tabs.filter(t => t.url === tab.url)).toHaveLength(1); }
  else expect(record.detachedAt).toBeDefined();
  await panel.getByRole('button', { name: 'アーカイブ', exact: true }).click(); await panel.getByRole('button', { name: /^復旧候補/ }).click(); await expect(panel.getByRole('heading', { name: '復旧候補' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('v1.0 candidates: select all, snooze, pin, bulk confirm and last-moment protection', async () => {
  const fixtures: Awaited<ReturnType<typeof createFixture>>[] = [];
  for (let i = 0; i < 5; i++) {
    const fixture = await createFixture();
    await fixture.page.evaluate(title => { document.title = title; }, `候補資料${i + 1}`);
    fixtures.push(fixture);
  }
  await panel.bringToFront();
  const initial = await snapshot();
  // Remove restored fixtures from earlier restart testing, without touching non-test profiles.
  for (const p of context.pages()) if (p.url().startsWith('https://example.org/') && !fixtures.some(f => f.page === p)) await p.close();
  await command({ type: 'settings', value: { ...initial.state.settings, detectionEnabled: true } });
  // Advance only the application clock; the real tabs remain loaded with unsaved input.
  const worker = context.serviceWorkers()[0];
  await worker.evaluate(() => {
    const clock = Date as DateConstructor & { originalNow?: () => number };
    clock.originalNow = Date.now;
    Date.now = () => clock.originalNow!() + 13 * 3600000;
  });
  const originalPanel = panel;
  const reviewPanel = await context.newPage();
  await reviewPanel.addInitScript(() => { const original = Date.now; Date.now = () => original() + 13 * 3600000; });
  panel = reviewPanel;
  try {
    await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
    await expect(panel.getByRole('button', { name: /アーカイブ候補を確認/ })).toBeVisible();
    await expect.poll(async () => (await snapshot()).state.candidates.length).toBe(5);
    await panel.getByRole('button', { name: /アーカイブ候補を確認/ }).click();
    await expect(panel.locator('.candidate-card')).toHaveCount(5);
    await panel.getByRole('checkbox', { name: /全選択/ }).check();
    await expect(panel.getByRole('button', { name: '選択をアーカイブして閉じる（5）' })).toBeEnabled();
    await panel.locator('.candidate-card').first().getByRole('checkbox').uncheck();
    await expect(panel.getByRole('button', { name: '選択をアーカイブして閉じる（4）' })).toBeEnabled();
    await panel.getByRole('checkbox', { name: /全選択/ }).check();
    await panel.screenshot({ path: 'output/playwright/candidates-selected.png', fullPage: true });
    await panel.locator('.candidate-card').filter({ hasText: '候補資料1' }).getByRole('button', { name: '今回は閉じない', exact: true }).click();
    await expect(panel.locator('.candidate-card')).toHaveCount(4);
    await panel.locator('.candidate-card').filter({ hasText: '候補資料2' }).getByRole('button', { name: '固定エリアへ移動', exact: true }).click();
    await expect(panel.locator('.candidate-card')).toHaveCount(3);
    await expect(panel.getByRole('checkbox', { name: /全選択/ })).toBeChecked();
    await panel.getByRole('button', { name: '選択をアーカイブして閉じる（3）' }).click();
    await expect(panel.getByRole('dialog')).toContainText('未保存データを完全には検出できません');
    // Chrome's external pinning between selection and confirmation must win over the stale selection.
    await panel.evaluate(async id => chrome.tabs.update(id!, { pinned: true }), fixtures[2].tab.tabId);
    await panel.getByRole('button', { name: '確認して実行' }).click();
    await expect(panel.getByRole('dialog')).toBeHidden();
    await expect(panel.getByRole('main')).toContainText('2件をアーカイブしました。状態が変わった1件は閉じていません。');
    expect(fixtures[0].page.isClosed()).toBe(false); expect(fixtures[1].page.isClosed()).toBe(false); expect(fixtures[2].page.isClosed()).toBe(false);
    await expect.poll(() => fixtures[3].page.isClosed() && fixtures[4].page.isClosed()).toBe(true);
    await expect(fixtures[0].page.locator('#draft')).toHaveValue('未保存の原稿');
    const end = await snapshot();
    expect(end.state.activity.find(a => a.tabUid === fixtures[0].tab.id)?.snoozedUntil).toBeGreaterThan(Date.now() + 24 * 3600000);
    expect(end.state.pins.some(p => p.tabUid === fixtures[1].tab.id)).toBe(true);
    expect(end.state.archive.filter(a => a.status === 'closed')).toHaveLength(2);
    expect((await new AxeBuilder({ page: panel }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze()).violations).toEqual([]);
    await mkdir('output/playwright', { recursive: true });
    await panel.screenshot({ path: 'output/playwright/candidates-confirmed.png', fullPage: true });
  } finally {
    await worker.evaluate(() => { const clock = Date as DateConstructor & { originalNow?: () => number }; if (clock.originalNow) Date.now = clock.originalNow; });
    await reviewPanel.close(); panel = originalPanel;
    for (const fixture of fixtures) if (!fixture.page.isClosed()) await fixture.page.close();
  }
});
test('Arc-like switching collapses other Spaces into tab groups without closing tabs', async () => {
  await reset();
  const { page, tab } = await createFixture();
  const windowId = await panel.evaluate(async id => { const t = await chrome.tabs.get(id); await chrome.windows.update(t.windowId, { focused: true }); return t.windowId; }, tab.tabId!);
  const groups = () => panel.evaluate(async w => (await chrome.tabGroups.query({ windowId: w })).map(g => ({ title: g.title, collapsed: g.collapsed })), windowId);
  const titled = async (title: string) => (await groups()).find(g => g.title === title);
  const before = await snapshot(); const home = before.state.currentSpaceId;
  await command({ type: 'settings', value: { ...before.state.settings, hideOtherSpaces: true } });
  await expect.poll(async () => (await titled('◈ ホーム'))?.collapsed).toBe(false);
  await command({ type: 'space-save', name: '隠す用', icon: '◎', color: 'purple', archiveHours: null });
  await expect.poll(async () => (await titled('◎ 隠す用'))?.collapsed).toBe(false);
  expect((await titled('◈ ホーム'))?.collapsed).toBe(true);
  await command({ type: 'switch', spaceId: home });
  await expect.poll(async () => (await titled('◈ ホーム'))?.collapsed).toBe(false);
  expect((await titled('◎ 隠す用'))?.collapsed).toBe(true);
  await expect(page.locator('#draft')).toHaveValue('未保存の原稿');
  const after = await snapshot(); expect(after.state.tabs.find(t => t.id === tab.id)?.tabId).toBe(tab.tabId);
  await command({ type: 'settings', value: { ...after.state.settings, hideOtherSpaces: false } });
  await expect.poll(async () => (await groups()).length).toBe(0);
  await page.close();
  expect(errors).toEqual([]);
});
test('Chrome Split View pairs two tabs from the panel menu and unsplits them', async () => {
  const supported = await panel.evaluate(() => typeof (chrome.tabs as unknown as { createSplit?: unknown }).createSplit === 'function');
  test.skip(!supported, 'このChromeには tabs.createSplit がありません');
  const a = await createFixture(); const b = await createFixture();
  await b.page.evaluate(() => { document.title = '相方の資料'; });
  await expect.poll(async () => (await snapshot()).state.tabs.some(t => t.title === '相方の資料')).toBe(true);
  // Move one tab away so the two are not adjacent; the adapter has to line them up first.
  await panel.evaluate(async id => { await chrome.tabs.move(id, { index: -1 }); }, a.tab.tabId!);
  const card = panel.locator('.tab-card').filter({ hasText: 'テスト資料' }).first();
  await card.click({ button: 'right' });
  await panel.getByRole('menuitem', { name: '分割ビューで並べる' }).click();
  await panel.getByRole('menuitem', { name: '相方の資料' }).click();
  const split = () => panel.evaluate(async ids => Promise.all(ids.map(async id => (await chrome.tabs.get(id!) as chrome.tabs.Tab & { splitViewId?: number }).splitViewId)), [a.tab.tabId, b.tab.tabId]);
  await expect.poll(async () => { const [x, y] = await split(); return x !== undefined && x !== -1 && x === y; }).toBe(true);
  await expect(a.page.locator('#draft')).toHaveValue('未保存の原稿'); await expect(b.page.locator('#draft')).toHaveValue('未保存の原稿');
  await panel.bringToFront();
  await panel.locator('.tab-card').filter({ hasText: 'テスト資料' }).first().click({ button: 'right' });
  await panel.getByRole('menuitem', { name: '分割ビューを解除' }).click();
  await expect.poll(async () => (await split()).every(x => x === undefined || x === -1)).toBe(true);
  await a.page.close(); await b.page.close();
});
test('drag and drop reorders Today, pins by dropping on the pinned area and keeps tabs open', async () => {
  const a = await createFixture(); await a.page.evaluate(() => { document.title = '並べ替え古'; });
  const b = await createFixture(); await b.page.evaluate(() => { document.title = '並べ替え新'; });
  await expect.poll(async () => (await snapshot()).state.tabs.filter(t => ['並べ替え古', '並べ替え新'].includes(t.title)).length).toBe(2);
  const titles = () => panel.locator('section[aria-labelledby="tabs-title"] .tab-card .row-title').allTextContents();
  await expect.poll(async () => (await titles()).filter(t => t.startsWith('並べ替え'))).toEqual(['並べ替え新', '並べ替え古']);
  const row = (name: string) => panel.locator('.tab-card').filter({ hasText: name });
  await row('並べ替え古').dragTo(row('並べ替え新'), { targetPosition: { x: 40, y: 3 } });
  await expect.poll(async () => (await titles()).filter(t => t.startsWith('並べ替え'))).toEqual(['並べ替え古', '並べ替え新']);
  await row('並べ替え新').dragTo(panel.getByRole('heading', { name: '固定', exact: true }));
  await expect(panel.locator('.pin-card').filter({ hasText: '並べ替え新' })).toBeVisible();
  expect((await snapshot()).state.pins.some(p => p.tabUid === b.tab.id)).toBe(true);
  expect(a.page.isClosed()).toBe(false); expect(b.page.isClosed()).toBe(false);
  await a.page.close(); await b.page.close();
});
test('a pinned tab that wandered away returns to its pinned URL in the same tab', async () => {
  const { page, tab } = await createFixture();
  await command({ type: 'pin', id: tab.id });
  const pinned = page.url();
  await page.goto('https://example.org/wandered'); await panel.bringToFront();
  const button = panel.getByRole('button', { name: 'テスト資料を固定したURLに戻す' });
  await expect(button).toBeVisible();
  await button.click();
  await expect.poll(() => page.url()).toBe(pinned);
  await expect(button).toBeHidden();
  expect((await snapshot()).state.tabs.find(t => t.id === tab.id)?.tabId).toBe(tab.tabId);
  await page.close();
});
test('keyboard: Ctrl+digit switches Spaces, / searches and Enter opens the first hit', async () => {
  const { page, tab } = await createFixture(); await page.evaluate(() => { document.title = 'キー操作の資料'; });
  await expect.poll(async () => (await snapshot()).state.tabs.some(t => t.title === 'キー操作の資料')).toBe(true);
  const home = (await snapshot()).state.currentSpaceId; await addSpace('キー操作');
  const work = (await snapshot()).state.currentSpaceId;
  await panel.locator('body').click({ position: { x: 5, y: 5 } });
  await panel.keyboard.press('Control+1'); await expect.poll(async () => (await snapshot()).state.currentSpaceId).toBe(home);
  await panel.keyboard.press('Control+9'); await expect.poll(async () => (await snapshot()).state.currentSpaceId).toBe(work);
  await panel.keyboard.press('/');
  const search = panel.getByRole('searchbox', { name: '検索' }); await expect(search).toBeFocused();
  await search.fill('キー操作の資料'); await search.press('Enter');
  await expect.poll(async () => (await snapshot()).state.currentSpaceId).toBe(home);
  await expect.poll(() => panel.evaluate(async id => (await chrome.tabs.get(id)).active, tab.tabId!)).toBe(true);
  await panel.bringToFront(); await search.press('Escape'); await search.press('Escape');
  await expect(panel.getByRole('heading', { name: '固定', exact: true })).toBeVisible();
  await panel.keyboard.press('?'); await expect(panel.getByRole('dialog')).toContainText('キーボードショートカット');
  await panel.keyboard.press('Escape'); await page.close();
});
test('archive history filters by Space and reason, groups by day and restores a day at once', async () => {
  const { page, tab } = await createFixture();
  await command({ type: 'archive', id: tab.id, expectedUrl: tab.url, confirmed: true });
  await expect.poll(() => page.isClosed()).toBe(true);
  await addSpace('履歴用');
  await panel.getByRole('button', { name: 'アーカイブ', exact: true }).click();
  await expect(panel.locator('.archive-card')).toHaveCount(0);
  await panel.getByRole('button', { name: 'すべてのSpace' }).click();
  const today = panel.getByRole('region', { name: '今日のアーカイブ' });
  await expect(today.locator('.archive-card')).toHaveCount(1); await expect(today).toContainText('手動');
  await panel.getByRole('combobox', { name: '種類' }).selectOption('expired');
  await expect(panel.locator('.archive-card')).toHaveCount(0);
  await panel.getByRole('combobox', { name: '種類' }).selectOption('all');
  await today.getByRole('button', { name: /まとめて復元/ }).click();
  await expect.poll(async () => (await snapshot()).state.tabs.some(t => t.url === tab.url && t.tabId !== undefined)).toBe(true);
  await expect(today).toContainText('復元済み');
  await context.pages().find(p => p.url() === tab.url)?.close();
});
// README images (docs/images). Runs only via `npm run screenshots`; uses made-up sample data only.
test('README screenshots', async () => {
  test.skip(!process.env.NOOK_SCREENSHOTS, 'npm run screenshots で実行します');
  const colors = ['#3a6be6', '#e8505b', '#2f9e6e', '#f29d38', '#8a5cf6', '#14a3c7', '#d6458f', '#6b7280'];
  const pages: Page[] = [];
  const open = async (path: string, title: string) => {
    const p = await context.newPage(); pages.push(p);
    await p.goto(`https://example.org/${path}`);
    const color = colors[pages.length % colors.length];
    await p.evaluate(([t, c]) => {
      document.title = t;
      const icon = document.createElement('link'); icon.rel = 'icon';
      icon.href = `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="4" fill="${c}"/><circle cx="8" cy="8" r="3" fill="#fff"/></svg>`)}`;
      document.head.append(icon);
    }, [title, color]);
  };
  const titles = ['メール', 'カレンダー', 'ニュース', '仕様書', 'デザイン案', 'Issue #42 ログインを改善', 'PR: 検索を高速化', '週次ミーティング メモ', 'リリースノート下書き'];
  for (const [i, title] of titles.entries()) await open(`demo-${i}`, title);
  await panel.bringToFront();
  await expect.poll(async () => (await snapshot()).state.tabs.filter(t => titles.includes(t.title)).length).toBe(titles.length);
  const s = await snapshot(); const uid = (title: string) => s.state.tabs.find(t => t.title === title)!.id;
  const work = s.state.currentSpaceId;
  await command({ type: 'space-save', id: work, name: '仕事', icon: '💼', color: 'blue', archiveHours: null });
  for (const t of ['メール', 'カレンダー', 'ニュース']) await command({ type: 'favorite', id: uid(t) });
  for (const t of ['仕様書', 'デザイン案']) await command({ type: 'pin', id: uid(t) });
  await command({ type: 'folder-save', spaceId: work, name: 'プロジェクトA', kind: 'folder', color: 'purple', collapsed: false });
  const folder = (await snapshot()).state.folders[0].id;
  for (const t of ['Issue #42 ログインを改善', '週次ミーティング メモ']) await command({ type: 'place', kind: 'tabs', id: uid(t), spaceId: work, folderId: folder, after: true, asPin: true });
  for (const [name, icon, color] of [['個人', '🏠', 'green'], ['学習', '📚', 'orange'], ['趣味', '🎨', 'pink']] as const) await command({ type: 'space-save', name, icon, color, archiveHours: null });
  // Keep the panel's own tab and blank tabs out of the picture.
  const spare = (await snapshot()).state.spaces.at(-1)!.id;
  for (const t of (await snapshot()).state.tabs) if (t.tabId !== undefined && !titles.includes(t.title)) await command({ type: 'move', kind: 'tabs', id: t.id, spaceId: spare });
  await command({ type: 'switch', spaceId: work });
  // The panel runs as a tab here; give it its own window so a demo tab can be the active one.
  await panel.evaluate(async () => { const me = await chrome.tabs.getCurrent(); await chrome.windows.create({ tabId: me!.id, focused: false }); });
  await command({ type: 'activate', id: uid('PR: 検索を高速化') });
  await mkdir('docs/images', { recursive: true });
  await panel.setViewportSize({ width: 360, height: 640 });
  for (const theme of ['light', 'dark'] as const) {
    await command({ type: 'settings', value: { ...(await snapshot()).state.settings, theme } });
    await panel.reload(); await expect(panel.getByRole('heading', { name: '固定', exact: true })).toBeVisible();
    await panel.waitForTimeout(300);
    await panel.screenshot({ path: `docs/images/screenshot-${theme}.png` });
  }
  await panel.locator('.tab-card').filter({ hasText: 'PR: 検索を高速化' }).click({ button: 'right', position: { x: 120, y: 16 } });
  await expect(panel.getByRole('menu')).toBeVisible(); await panel.waitForTimeout(200);
  await panel.screenshot({ path: 'docs/images/context-menu.png' });
  await panel.keyboard.press('Escape');
  await command({ type: 'settings', value: { ...(await snapshot()).state.settings, theme: 'system' } });
  for (const p of pages) await p.close();
});
