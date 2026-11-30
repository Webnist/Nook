import { commandSchema, type Command, type ItemRef } from '../domain/commands';
import { initialState, type Assignment, type BrowserTab, type Snapshot, type State } from '../domain/model';
import { forgetTab, mutate, requireItem } from '../domain/workspace';
import { exportData, importData } from '../domain/transfer';
import { redact, storableUrl } from '../domain/privacy';
import { Repository } from '../storage/repository';
import { binding, forgetClosed, isSplit, pruneDetached, reconcile, relink, type Browser } from './tabs';
import { archiveManually, prune, reviewCandidates, snoozeCandidates, ArchiveProtectionError } from './archive';
import { arrange, followTabStrip, releaseAll, type TabGroupsApi } from './groups';
import { applyArcImport } from '../domain/arc';
import { discardTargets, spaceDiscardTargets } from './discard';
/** Commands after which the focused window should land on a tab of the current Space. */
const FOCUS = new Set<Command['type']>(['switch', 'step', 'space-save', 'space-delete']);
/** Upper bound of unattended closes per sync, keeping one alarm run short. */
const AUTO_ARCHIVE_BATCH = 50;
export class Controller {
  private queue: Promise<unknown> = Promise.resolve();
  private initialized = false;
  /** tabIds reported by tabs.onRemoved (not window/browser shutdown), applied on the next execute. */
  private closed = new Set<number>();
  /** groupId per tabId as last arranged; tells tab-strip changes apart from our own. */
  private known = new Map<number, number>();
  constructor(readonly repo: Repository, readonly browser: Browser, readonly epoch: string, readonly groups?: TabGroupsApi) {}
  serialize<T>(run: () => Promise<T>): Promise<T> {
    const next = this.queue.then(run); this.queue = next.catch(() => undefined); return next;
  }
  execute(input: unknown): Promise<Snapshot | string> {
    return this.serialize(async () => {
      const parsed = commandSchema.safeParse(input);
      if (!parsed.success) throw new Error('操作内容の形式が不正です');
      const c: Command = parsed.data;
      let notice: string | undefined;
      let batchResult: { closed: number; skipped: number } | undefined;
      if (c.type === 'reset') {
        await this.repo.store.clear(); this.repo.warning = undefined; this.initialized = false;
        await this.repo.save(initialState(), true);
      }
      const s = await this.repo.read();
      const previous = JSON.stringify(s);
      const closing = [...this.closed];
      forgetClosed(s, new Set(closing), this.epoch);
      const live = await this.browser.list();
      reconcile(s, live, this.epoch, Date.now());
      pruneDetached(s, Date.now());
      if (!this.initialized) {
        for (const a of s.archive) if (a.status === 'pending' || a.status === 'restoring') a.status = 'uncertain';
        this.initialized = true;
      }
      const pruned = prune(s, Date.now());
      const hiding = this.groups !== undefined && s.settings.hideOtherSpaces;
      const windowId = hiding ? await this.groups!.focusedWindow() : undefined;
      if (c.type === 'get' && windowId !== undefined) await followTabStrip(s, live, this.groups!, windowId, this.known);
      reviewCandidates(s, live, Date.now());
      if (c.type === 'export') return exportData(s, c.includeArchive);
      if (!mutate(s, c)) switch (c.type) {
        case 'activate': await this.browser.activate(binding(s, c.id, this.epoch).tabId); break;
        case 'close-space': {
          requireItem(s.spaces, c.spaceId);
          if (c.spaceId === s.currentSpaceId) throw new Error('今のSpaceは閉じられません。別のSpaceに切り替えてから閉じてください');
          const r = await this.closeSpace(s, live, c.spaceId);
          notice = `${r.closed}件のタブを閉じました。Spaceに戻ると開き直します。${r.skipped ? `${r.skipped}件（保護中・お気に入り・Chromeのピン留め・保存対象外）は閉じていません。` : ''}`;
          break;
        }
        case 'open-parked': {
          const t = requireItem(s.tabs, c.id);
          if (t.parkedAt === undefined) throw new Error('このタブは閉じた記録ではありません');
          const [opened] = await this.reopenParked(s, [t], undefined, true);
          if (opened !== undefined) await this.browser.activate(opened);
          break;
        }
        case 'split': notice = await this.splitPair(s, binding(s, c.id, this.epoch), binding(s, c.withId, this.epoch)); break;
        case 'split-items': {
          if (!this.browser.split) throw new Error('この環境は分割ビューに対応していません');
          const a = await this.pairTab(s, c.items[0]);
          notice = await this.splitPair(s, a, await this.pairTab(s, c.items[1], a.windowId));
          break;
        }
        case 'unsplit': {
          if (!this.browser.unsplit) throw new Error('この環境は分割ビューに対応していません');
          const tab = await this.browser.get(binding(s, c.id, this.epoch).tabId);
          if (!isSplit(tab)) throw new Error('このタブは分割ビューではありません');
          await this.browser.unsplit(tab.splitViewId!);
          break;
        }
        case 'new-tab': {
          requireItem(s.spaces, c.spaceId);
          const tab = await this.browser.create();
          reconcile(s, [...live, tab], this.epoch, Date.now());
          const t = s.tabs.find(t => t.tabId === tab.id)!; t.spaceId = c.spaceId;
          break;
        }
        case 'open-favorite': {
          const fav = requireItem(s.favorites, c.id);
          if (!storableUrl(fav.url, s.settings)) throw new Error('このURLは保存対象外です');
          const connected = s.tabs.find(t => t.id === fav.tabUid && t.tabId !== undefined);
          if (connected?.tabId !== undefined) await this.browser.activate(connected.tabId);
          else {
            const tab = await this.browser.create(fav.url);
            reconcile(s, [...live, tab], this.epoch, Date.now());
            const t = s.tabs.find(t => t.tabId === tab.id)!; fav.tabUid = t.id;
          }
          break;
        }
        case 'arc-import': {
          const r = applyArcImport(s, c.data);
          notice = `${r.spaces}件のSpace、${r.folders}件のフォルダ、${r.pins}件の固定、${r.favorites}件のお気に入りを追加しました。`;
          break;
        }
        case 'pin-reset': await this.returnHome(s, requireItem(s.pins, c.id), '固定'); break;
        case 'pin-update': notice = this.repoint(s, requireItem(s.pins, c.id), '固定'); break;
        case 'favorite-reset': await this.returnHome(s, requireItem(s.favorites, c.id), 'お気に入り'); break;
        case 'favorite-update': notice = this.repoint(s, requireItem(s.favorites, c.id), 'お気に入り'); break;
        case 'open-pin': {
          const pin = requireItem(s.pins, c.id);
          if (!storableUrl(pin.url, s.settings)) throw new Error('このURLは保存対象外です');
          const connected = s.tabs.find(t => t.id === pin.tabUid && t.tabId !== undefined);
          // Binding, not URL equality, determines reuse. A pinned tab may have navigated away; focus without reloading.
          if (connected?.tabId !== undefined) await this.browser.activate(connected.tabId);
          else {
            const tab = await this.browser.create(pin.url);
            reconcile(s, [...live, tab], this.epoch, Date.now());
            const t = s.tabs.find(t => t.tabId === tab.id)!;
            Object.assign(t, { spaceId: pin.spaceId, folderId: pin.folderId }); pin.tabUid = t.id;
          }
          break;
        }
        case 'archive': await archiveManually(s, binding(s, c.id, this.epoch), c.expectedUrl, this.browser, this.repo); break;
        case 'snooze-candidates': notice = `${snoozeCandidates(s, c.ids, Date.now())}件を見送りました。設定時間後に再確認します。`; break;
        case 'pin-candidates': {
          const eligible = new Set(s.candidates.map(x => x.tabUid)); let count = 0;
          for (const id of new Set(c.ids)) if (eligible.has(id)) { mutate(s, { type: 'pin', id }); count++; }
          notice = `${count}件を固定エリアへ移動しました。`; break;
        }
        case 'archive-candidates': {
          const eligible = new Set(s.candidates.map(x => x.tabUid)); let closed = 0; let skipped = 0;
          for (const item of new Map(c.items.map(x => [x.id, x])).values()) {
            if (!eligible.has(item.id) || !s.tabs.some(t => t.id === item.id && t.tabId !== undefined)) { skipped++; continue; }
            try { await archiveManually(s, binding(s, item.id, this.epoch), item.expectedUrl, this.browser, this.repo); closed++; }
            catch (e) {
              if (e instanceof ArchiveProtectionError) { skipped++; continue; }
              throw new Error(`一括処理を停止しました（${closed}件閉鎖済み、${skipped}件見送り）。${e instanceof Error ? e.message : '保存・閉鎖結果を確認してください'}`, { cause: e });
            }
          }
          batchResult = { closed, skipped };
          notice = `${closed}件をアーカイブしました。状態が変わった${skipped}件は閉じていません。`; break;
        }
        case 'restore': {
          for (const id of c.ids) {
            const a = requireItem(s.archive, id);
            if (a.status !== 'closed') throw new Error('閉鎖済み履歴だけを復元できます。結果不明の項目は実際のタブを確認してください');
            if (!storableUrl(a.url, s.settings)) throw new Error('復元できないURLです');
          }
          for (const id of c.ids) {
            const a = requireItem(s.archive, id); a.status = 'restoring'; await this.repo.save(s);
            let tab;
            try { tab = await this.browser.create(a.url); }
            catch { a.status = 'uncertain'; await this.repo.save(s); throw new Error('復元結果を確認できません。実際のタブを確認してください'); }
            reconcile(s, await this.browser.list(), this.epoch, Date.now());
            const t = s.tabs.find(t => t.tabId === tab.id);
            if (!t) throw new Error('作成したタブが見つかりません');
            Object.assign(t, { spaceId: a.spaceId, folderId: a.folderId }); a.status = 'restored';
            await this.repo.save(s);
          }
          break;
        }
        case 'import': importData(s, c.json); redact(s); break;
        case 'relink': relink(s, c.oldId, c.liveId); break;
        case 'discard-space': {
          if (!this.browser.discard) throw new Error('この環境はタブの休止に対応していません');
          if (!s.spaces.some(x => x.id === c.spaceId)) throw new Error('Spaceが見つかりません');
          for (const id of spaceDiscardTargets(s, await this.browser.list(), c.spaceId)) await this.browser.discard(id).catch(() => undefined);
          break;
        }
      }
      // Coming back to a closed Space reopens its tabs, in their stored order, without taking focus.
      if (c.type === 'switch' || c.type === 'step') await this.reopenParked(s, s.tabs.filter(t => t.parkedAt !== undefined && t.spaceId === s.currentSpaceId), windowId, false);
      if (c.type === 'get') await this.autoArchive(s);
      if (c.type === 'get' && this.browser.discard) for (const id of discardTargets(s, await this.browser.list(), Date.now())) await this.browser.discard(id).catch(() => undefined);
      if (c.type === 'settings' && this.groups && JSON.parse(previous).settings.hideOtherSpaces && !s.settings.hideOtherSpaces) {
        await releaseAll(await this.browser.list(), this.groups); this.known.clear();
      }
      const target = hiding && s.settings.hideOtherSpaces ? windowId : c.type === 'settings' && this.groups && s.settings.hideOtherSpaces ? await this.groups.focusedWindow() : undefined;
      if (target !== undefined) await arrange(s, this.browser, this.groups!, this.epoch, target, FOCUS.has(c.type) || c.type === 'settings', this.known);
      reviewCandidates(s, await this.browser.list(), Date.now());
      if (JSON.stringify(s) !== previous || s.revision === 0) await this.repo.save(s, pruned || ['settings', 'archive-delete', 'forget', 'unpin', 'import'].includes(c.type));
      // Never send sensitive raw titles/URLs to the UI. Browser identity and protection flags are enough.
      for (const id of closing) this.closed.delete(id);
      const finalLive = (await this.browser.list()).map(t => storableUrl(t.url, s.settings) ? t : { ...t, title: '保存対象外のタブ', url: '', pendingUrl: t.pendingUrl ? '(移動中)' : undefined });
      return { state: s, live: finalLive, warning: this.repo.warning, notice, batchResult };
    });
  }
  /**
   * Opt-in unattended archive (settings.autoArchive). Uses the same path as a confirmed close:
   * the record is saved and read back before tabs.remove, and protection is re-checked just before.
   * Active, pinned, favorite, audible, protected, loading and excluded tabs are never candidates.
   */
  private async autoArchive(s: State): Promise<void> {
    if (!s.settings.detectionEnabled || !s.settings.autoArchive) return;
    reviewCandidates(s, await this.browser.list(), Date.now());
    for (const candidate of s.candidates.slice(0, AUTO_ARCHIVE_BATCH)) {
      const t = s.tabs.find(x => x.id === candidate.tabUid);
      if (!t || t.tabId === undefined || t.sessionEpoch !== this.epoch) continue;
      if (s.archive.some(a => a.tabUid === t.id && ['pending', 'uncertain', 'restoring'].includes(a.status))) continue;
      try { await archiveManually(s, binding(s, t.id, this.epoch), t.url, this.browser, this.repo, 'expired'); }
      catch (e) { if (e instanceof ArchiveProtectionError) continue; throw e; }
    }
  }
  /**
   * "Close this Space, keep it": closes its tabs but keeps each record (URL, folder, order) as parked, to
   * reopen when the Space is shown again. A pin's tab just closes, since the pin already remembers it.
   * Protected, favorite, Chrome-pinned tabs and URLs that are not stored stay open. A window that would
   * lose all its tabs gets a new tab first so Chrome does not close the window.
   */
  private async closeSpace(s: State, live: BrowserTab[], spaceId: string): Promise<{ closed: number; skipped: number }> {
    const bound = s.tabs.filter(t => t.spaceId === spaceId && t.tabId !== undefined && t.sessionEpoch === this.epoch);
    const tabOf = (t: Assignment) => live.find(x => x.id === t.tabId);
    const targets = bound.filter(t => { const tab = tabOf(t); return tab && !tab.pinned && !t.protected && !s.favorites.some(f => f.tabUid === t.id) && storableUrl(t.url, s.settings); });
    const closing = new Set(targets.map(t => t.tabId));
    for (const windowId of new Set(targets.map(t => tabOf(t)!.windowId))) {
      if (live.every(x => x.windowId !== windowId || closing.has(x.id))) await this.browser.create(undefined, windowId, true);
    }
    let closed = 0; const now = Date.now();
    for (const t of targets) {
      try { await this.browser.remove(t.tabId!); } catch { continue; }
      closed++;
      if (s.pins.some(p => p.tabUid === t.id)) { forgetTab(s, t.id); continue; }
      delete t.tabId; delete t.sessionEpoch; delete t.windowId; delete t.detachedAt; delete t.restoreUntil;
      t.parkedAt = now; s.candidates = s.candidates.filter(x => x.tabUid !== t.id);
    }
    return { closed, skipped: bound.length - targets.length };
  }
  /** Opens parked records again and binds them; returns the new tab ids. A tab that fails to open stays parked. */
  private async reopenParked(s: State, records: Assignment[], windowId: number | undefined, active: boolean): Promise<number[]> {
    const ids: number[] = []; const now = Date.now();
    for (const t of records) {
      const tab = await this.browser.create(t.url, windowId, active).catch(() => undefined);
      if (!tab) continue;
      Object.assign(t, { tabId: tab.id, sessionEpoch: this.epoch, windowId: tab.windowId }); delete t.parkedAt;
      const a = s.activity.find(x => x.tabUid === t.id);
      if (a) Object.assign(a, { lastActiveAt: now, observedAt: now, wasActive: false }); else s.activity.push({ tabUid: t.id, lastActiveAt: now, observedAt: now });
      ids.push(tab.id);
    }
    return ids;
  }
  /** Chrome Split View for two open tab records; the second joins the first one's Space. */
  /** Send a pin's or favorite's tab back to the URL it was saved with. */
  private async returnHome(s: State, item: { url: string; tabUid?: string }, what: string) {
    if (!storableUrl(item.url, s.settings)) throw new Error('このURLは保存対象外です');
    const connected = s.tabs.find(t => t.id === item.tabUid && t.tabId !== undefined);
    if (connected?.tabId === undefined) throw new Error(`${what}のタブは開いていません。クリックで開いてください`);
    await this.browser.navigate(connected.tabId, item.url);
    await this.browser.activate(connected.tabId);
    connected.url = item.url;
  }

  /** Save the page a pin's or favorite's tab has moved to as its new URL. */
  private repoint(s: State, item: { url: string; title: string; tabUid?: string }, what: string) {
    const connected = s.tabs.find(t => t.id === item.tabUid && t.tabId !== undefined);
    if (!connected) throw new Error(`${what}のタブは開いていません`);
    if (!storableUrl(connected.url, s.settings)) throw new Error('今のページのURLは保存対象外です');
    Object.assign(item, { url: connected.url, title: connected.title });
    return `${what}を「${connected.title}」に更新しました。`;
  }

  private async splitPair(s: State, a: Assignment & { tabId: number }, b: Assignment & { tabId: number }): Promise<string> {
    if (!this.browser.split) throw new Error('この環境は分割ビューに対応していません');
    if (a.id === b.id) throw new Error('別のタブを選んでください');
    if (s.favorites.some(f => f.tabUid === a.id || f.tabUid === b.id)) throw new Error('お気に入りのタブは分割ビューにできません');
    const [first, second] = [await this.browser.get(a.tabId), await this.browser.get(b.tabId)];
    if (isSplit(first) || isSplit(second)) throw new Error('すでに分割ビューのタブがあります。先に分割を解除してください');
    if (first.pinned !== second.pinned) throw new Error('Chromeでピン留めしたタブと、していないタブは並べられません');
    // Same Space, so with hidden Spaces both tabs end up in the same tab group as Chrome requires.
    b.spaceId = a.spaceId; delete b.folderId;
    await this.browser.split(first.id, second.id);
    return `「${a.title}」と「${b.title}」を分割ビューにしました。`;
  }
  /** The open tab of a panel row. A closed pin or a parked tab is opened first (in `windowId` when given). */
  private async pairTab(s: State, ref: ItemRef, windowId?: number): Promise<Assignment & { tabId: number }> {
    if (ref.kind === 'tabs') {
      const t = requireItem(s.tabs, ref.id);
      if (t.parkedAt !== undefined) {
        if (!storableUrl(t.url, s.settings)) throw new Error('このURLは保存対象外です');
        if (!(await this.reopenParked(s, [t], windowId, false)).length) throw new Error('閉じたタブを開けませんでした');
      }
      return binding(s, ref.id, this.epoch);
    }
    const pin = requireItem(s.pins, ref.id);
    const connected = s.tabs.find(t => t.id === pin.tabUid && t.tabId !== undefined && t.sessionEpoch === this.epoch);
    if (connected) return binding(s, connected.id, this.epoch);
    if (!storableUrl(pin.url, s.settings)) throw new Error('このURLは保存対象外です');
    const tab = await this.browser.create(pin.url, windowId);
    reconcile(s, [...(await this.browser.list()).filter(x => x.id !== tab.id), tab], this.epoch, Date.now());
    const t = s.tabs.find(t => t.tabId === tab.id)!;
    Object.assign(t, { spaceId: pin.spaceId, folderId: pin.folderId }); pin.tabUid = t.id;
    return binding(s, t.id, this.epoch);
  }
  sync(): Promise<Snapshot | string> { return this.execute({ type: 'get' }); }
  /** Minute alarm for short discard delays: reads state but never writes, so it stays cheap when the setting is off. */
  discardIdle(): Promise<void> {
    return this.serialize(async () => {
      const s = await this.repo.read();
      if (!s.settings.discardMinutes || !this.browser.discard) return;
      for (const id of discardTargets(s, await this.browser.list(), Date.now())) await this.browser.discard(id).catch(() => undefined);
    });
  }
  /** Synchronous so the id is recorded before any later queued sync lists tabs. */
  removed(tabId: number, isWindowClosing: boolean): void {
    if (!isWindowClosing) this.closed.add(tabId);
  }
  replaced(added: number, removed: number): Promise<void> {
    return this.serialize(async () => {
      const s = await this.repo.read();
      const t = s.tabs.find(t => t.tabId === removed && t.sessionEpoch === this.epoch);
      if (t) { t.tabId = added; await this.repo.save(s); }
    });
  }
}
