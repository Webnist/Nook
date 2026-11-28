import { useState } from 'react';
import type { Command } from '../domain/commands';
import type { Settings } from '../domain/model';
import { parseImportFile, type ArcPreview } from '../domain/arc';

/** Arc's sidebar file can hold years of items; parsing stays in the panel and only the summary is sent. */
const MAX_FILE = 64 * 1024 * 1024;
type Props = { settings: Settings; pending: boolean; confirm(title: string, text: string, command: Command): void };
export function ArcImportPanel({ settings, pending, confirm }: Props) {
  const [preview, setPreview] = useState<ArcPreview>();
  const [error, setError] = useState('');
  const read = (file: File | undefined) => {
    setPreview(undefined); setError('');
    if (!file) return;
    if (file.size > MAX_FILE) { setError('ファイルは64MB以下にしてください'); return; }
    void file.text().then(text => setPreview(parseImportFile(JSON.parse(text), settings))).catch(e => setError(e instanceof SyntaxError ? 'JSONとして読み取れません' : e instanceof Error ? e.message : 'ファイルを読み込めません'));
  };
  const pins = preview ? preview.spaces.reduce((n, sp) => n + sp.pins.length + sp.folders.reduce((m, f) => m + f.pins.length, 0), 0) : 0;
  const folders = preview ? preview.spaces.reduce((n, sp) => n + sp.folders.length, 0) : 0;
  return <>
    <h3>Arc・Side Bar for Arc Usersから取り込む</h3>
    <p className="hint">次のどちらかのファイルを選びます（形式は自動で判別）。Space・固定タブ・フォルダ・お気に入りをURLとして追加します。タブは開きません。</p>
    <ul className="arc-preview"><li>Arcの <code>StorableSidebar.json</code>（macOSでは <code>~/Library/Application Support/Arc/</code>。ファイル選択画面で ⌘⇧G を押してパスを入力）</li><li>拡張機能「Side Bar for Arc Users」のバックアップJSON（<code>sidebar-backup-日付.json</code>）。各Spaceのブックマークフォルダの中身を固定、ピン留めサイトをお気に入りとして取り込みます。</li></ul>
    <label>取り込むファイルを選ぶ<input type="file" accept=".json,application/json" onChange={e => read(e.target.files?.[0])} /></label>
    {error && <p className="error" role="alert">{error}</p>}
    {preview && <>
      <div className="notice" role="status"><p>{preview.source === 'arc' ? 'Arc' : 'Side Bar for Arc Users'}の取り込み内容: Space {preview.spaces.length}件 / フォルダ {folders}件 / 固定 {pins}件 / お気に入り {preview.favorites.length}件</p>
        <ul className="arc-preview">{preview.spaces.map((sp, i) => <li key={i}>{sp.icon} {sp.name}（固定 {sp.pins.length + sp.folders.reduce((m, f) => m + f.pins.length, 0)}）</li>)}</ul>
        {preview.skipped > 0 && <p className="hint">保存対象外のURL（http/https以外・除外ホスト・認証情報らしいURL）{preview.skipped}件は取り込みません。</p>}
        {preview.todayTabs > 0 && <p className="hint">{preview.source === 'arc' ? 'Arcの「今日」のタブ' : 'バックアップ時に開いていたタブグループのタブ'} {preview.todayTabs}件は対象外です。</p>}
      </div>
      <button disabled={pending || (!preview.spaces.length && !preview.favorites.length)} onClick={() => confirm(preview.source === 'arc' ? 'Arcから取り込む' : 'Side Bar for Arc Usersから取り込む', `Space ${preview.spaces.length}件・フォルダ ${folders}件・固定 ${pins}件・お気に入り ${preview.favorites.length}件を追加します。既存のSpaceは変更しません。同じ内容をもう一度取り込むとSpaceが重複します（お気に入りは同じURLを重複させません）。`, { type: 'arc-import', data: { spaces: preview.spaces, favorites: preview.favorites } })}>内容を追加…</button>
    </>}
  </>;
}
