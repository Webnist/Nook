# データモデルと復旧

全データにschemaVersion=1、revision、updatedAt。UUIDをSpace、Folder、PinnedItem、TabAssignment、ArchiveEntryへ割当。Chrome数値IDを永続IDに使わない。

| Entity | 主な値 |
|---|---|
| Space | id, name, icon, color, archiveHours(null=継承、0=無効) |
| Folder | id, spaceId, name, kind(folder/group), color, collapsed |
| PinnedItem | id, spaceId, folderId?, title, url, tabUid? |
| TabAssignment | id(UUID), tabId?, sessionEpoch?, windowId?, spaceId, folderId?, title, url, protected |
| TabActivity | tabUid, lastActiveAt, observedAt, wasActive?, snoozedUntil? |
| ArchiveCandidate | tabUid, dueAt, detectedAt。候補リストはキャッシュであり閉鎖許可ではない |
| ArchiveEntry | id, tabUid, URL, title, spaceId, folderId?, lastActiveAt, archivedAt, reason, status |
| Settings | detectionEnabled=false, archiveHours=12, retentionDays=30, maxArchive=500, excludedHosts, theme, swipeThreshold |

配列の順序を表示順とする。Space削除時はFolder/Pins/Assignments/Archiveを指定先へ移す。Folder削除時は内容を同Spaceの直下へ移す。参照不正のimportは拒否する。

## 同一ブラウザセッション

storage.sessionにsessionEpoch(UUID)を置く。worker再起動時は同じepoch+tabIdのみに再接続。onReplacedはイベントが証明するID置換として移す。ウィンドウ移動は同tabIdのwindowIdを更新。同じセッション中にユーザーが個別に閉じたタブ（`tabs.onRemoved` で `isWindowClosing=false`）は意図した閉鎖なので所属記録・活動記録を削除し、固定はURLを残して関連付けだけ外す。ウィンドウごと閉じたタブ、イベントを取り逃したタブ、再起動で関連付けが切れたタブは `detachedAt` を記録して復旧候補に残す（閉鎖履歴とは区別）。復旧候補は履歴の保存日数を過ぎたもの、および500件を超えた古いものから自動削除する。

## ブラウザ再起動 / 拡張再読み込み

sessionEpochが変わったら古いtabIdを絶対に信用しない。過去所属は残すが未接続とし、新しいtabには新UUIDを発行。復旧画面で旧所属と現タブを選び、確認して関連付ける。元のSpace/フォルダ/固定リンクは保全。Chromeが前回タブを復元しない場合も保存URLをユーザー操作で開ける。

**2026-11-28 変更（ユーザー判断）: 再起動時の自動結び付け。** 直前のセッションで開いていた記録（epochの切り替わりで切れたもの）と、復元されたタブをURLで対応付ける。URLごとに記録とタブの数が等しいときだけ結び付け、同じURLが複数あるときは位置（ウィンドウ順×タブindex、`position`として毎回記録）の順に組にする。数が合わないURLは推測せず復旧候補に残す。Chromeはタブを順に復元するため、切れた記録には `restoreUntil`（5分後）を付け、その間に遅れて現れたタブも同じ条件で結び付ける。誤って組になった場合の影響はSpace・フォルダ・固定リンクの入れ替わりだけで、タブを閉じる操作には使わない（閉鎖は従来どおりURL一致と保護条件の再確認を経る）。

## Migration / corruption

スキーマをZodで検証。version=0の旧形式を1へ移す例をテスト。未知の未来版は読取エラーとして停止し、上書きしない。直前の有効状態をbackupへ保存後、現状態を保存。破損したcurrentはbackupを読み取り、UIに復旧警告を出す。両方破損時は操作停止し、保存データ初期化による明示リセットだけ許可。初期化後は開いているタブをホームへ再登録する。保存失敗ではChromeタブを閉じない。

## JSON転送

設定、Space、Folder、Pinだけを標準出力。tabId/epoch/activityを転送しない。アーカイブは明示チェック時のみ。importはサイズとschema/URL/参照を検証し、新UUIDで追加（既存Spaceやタブを破壊しない）。自動整理を有効化する設定はimportから採用しない。


候補配列は古いv1データに存在しない場合[]として移行する。snoozedUntilは省略時延期なし。候補はtab UUIDを参照するが、復旧候補などlive bindingのないタブは期限候補に含めない。アーカイブ中断のpending/uncertain/restoringは保存期限を超えても自動削除せず、結果確認か明示削除を要求する。


## 2026-11-28 追加

- `favorites[]`（最大100件）: `{id, title, url, tabUid?}`。Spaceに属さない。tabUidは開いているタブとの関連付けで、タブを忘れると外れる。古いデータでは `[]` として読み込む。
- `settings.hideOtherSpaces` / `settings.autoArchive`: どちらも初期値false。古いデータでは既定値で補う。
- `tabs[].detachedAt`: 復旧候補になった時刻。保存日数と500件の上限で整理する。
- タブグループの所有関係（`${windowId}:${spaceId}` → groupId）は groupId がセッション限りのため `storage.session` に置き、永続データには含めない。再起動後はグループ名（`アイコン 名前`）が一致するChromeの復元グループを引き継ぎ、その中のタブを該当Spaceへ所属させる。
- タブバーでの変更（タブを他Spaceのグループへ移す、他Spaceのタブを選ぶ）は同期時に所属・現在Spaceへ反映する。パネルからの操作では所属が正で、グループを組み直す。
