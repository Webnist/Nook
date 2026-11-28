import { useState } from 'react';
import type { Command } from '../domain/commands';
import type { Snapshot } from '../domain/model';
import { windowLabel } from './format';
import { archiveDecision } from '../services/archive';

type Props = {
  snapshot: Snapshot;
  now: number;
  pending: boolean;
  run(c: Command): Promise<unknown>;
  confirm(title: string, text: string, command: Command): void;
};
export function Candidates({ snapshot, now, pending, run, confirm }: Props) {
  const [selected, setSelected] = useState<string[]>([]);
  const { state, live } = snapshot;
  const candidates = state.candidates.flatMap(c => {
    const tab = state.tabs.find(t => t.id === c.tabUid);
    const actual = live.find(t => t.id === tab?.tabId);
    return tab && actual && archiveDecision(state, tab, actual, now).due ? [{ ...c, tab }] : [];
  });
  const chosen = candidates.filter(c => selected.includes(c.tabUid));
  const all = candidates.length > 0 && chosen.length === candidates.length;
  function requestClose(ids: string[]) {
    const items = candidates.filter(c => ids.includes(c.tabUid)).map(c => ({ id: c.tabUid, expectedUrl: c.tab.url }));
    if (!items.length) return;
    confirm(`${items.length}件をアーカイブして閉じる`, `選択した${items.length}件のURLを保存して閉じます。未保存データを完全には検出できません。フォーム入力・編集中の内容・画面の状態は復元できません。必要な作業を保存したことを確認してください。閉鎖直前に保護条件を再確認し、状態が変わったタブは見送ります。`, { type: 'archive-candidates', items, confirmed: true });
  }
  return <section aria-labelledby="candidates-title">
    <h2 id="candidates-title">アーカイブ候補 <span className="count">{candidates.length}</span></h2>
    <p className="notice">{state.settings.autoArchive ? '自動アーカイブが有効です。ここにある候補は次回の確認（5分ごと・タブ操作時）で確認なしに閉じます。残したいタブは「今回は閉じない」か「固定エリアへ移動」を選んでください。' : '未保存データを完全には検出できません。確認して実行するまで、タブは閉じません。'}</p>
    <p className="hint">固定・お気に入り・使用中・音声再生中・保護中のタブは候補から除外します。「今回は閉じない」を選ぶと、そのSpaceの設定時間後に再確認します。</p>
    {!state.settings.detectionEnabled && <p className="notice">候補の自動検出は無効です。設定で有効にすると、最後の利用から設定時間を経過したタブがここに追加されます。初期の整理期限は12時間です。</p>}
    <label className="check"><input type="checkbox" checked={all} disabled={!candidates.length || pending} onChange={e => setSelected(e.target.checked ? candidates.map(c => c.tabUid) : [])} />全選択（{candidates.length}件）</label>
    <div className="row-actions">
      <button disabled={!chosen.length || pending} onClick={() => requestClose(chosen.map(c => c.tabUid))}>選択をアーカイブして閉じる（{chosen.length}）</button>
      <button disabled={!chosen.length || pending} onClick={() => void run({ type: 'snooze-candidates', ids: chosen.map(c => c.tabUid) })}>選択は今回は閉じない</button>
      <button disabled={!chosen.length || pending} onClick={() => void run({ type: 'pin-candidates', ids: chosen.map(c => c.tabUid) })}>選択を固定エリアへ移動</button>
    </div>
    <ul className="cards">{candidates.map(({ tab, detectedAt }) => <li key={tab.id} className="candidate-card archive-card">
      <label className="check"><input type="checkbox" checked={selected.includes(tab.id)} disabled={pending} onChange={e => setSelected(e.target.checked ? [...selected, tab.id] : selected.filter(id => id !== tab.id))} /><strong>{tab.title}</strong></label>
      <p className="url">{tab.url}</p>
      <small>{state.spaces.find(s => s.id === tab.spaceId)?.name} · {windowLabel(live, tab.windowId)}<br />候補追加 {new Date(detectedAt).toLocaleString('ja-JP')}</small>
      <div className="row-actions"><button disabled={pending} onClick={() => requestClose([tab.id])}>アーカイブして閉じる</button><button disabled={pending} onClick={() => void run({ type: 'snooze-candidates', ids: [tab.id] })}>今回は閉じない</button><button disabled={pending} onClick={() => void run({ type: 'pin-candidates', ids: [tab.id] })}>固定エリアへ移動</button></div>
    </li>)}</ul>
    {!candidates.length && <p className="empty">現在、確認が必要な候補はありません。</p>}
    <p className="hint">100件を超える閉鎖は分割して処理します。画面を閉じたり処理が失敗した場合、未処理のタブは開いたまま残ります。</p>
  </section>;
}
