# 検証記録

検証日: 2026-11-18（ユーザーのJST日付）。対象: v1.0候補確認方式、開発ビルド0.1.0。公開・リリースはしていない。

## 最終チェック

| 検証 | 結果 | 範囲 |
|---|---|---|
| TypeScript `npm run typecheck` | PASS | アプリ・Worker・テストを含むstrict型チェック |
| ESLint `npm run lint` | PASS | エラー・警告0 |
| Vitest `npm test` | 64 PASS / 5 files | domain、repository、services、gesture、100件超の分割adapter |
| Vite `npm run build` | PASS | Chrome 121 target、MV3のdist生成 |
| Playwright `npm run test:e2e` | 9 PASS | 下記の実拡張シナリオ |
| axe-core | 対象画面の検出違反0 | ライト/ダーク320px・候補画面、WCAG 2 A/AA・2.1 AA・2.2 AAタグ |
| 本番依存 `npm audit --omit=dev` | 報告0件 | React / React DOM / Zod等 |
| 開発依存を含む `npm audit` | high 12件 | 1つのpicomatch advisoryと依存経路への波及。未修正版。下記参照 |

型・Lint・unit・buildは候補確認方式への変更後に一括で再実行。各Phaseの機能はテストグループで分けて検証した。各Phase完了直後に独立した全チェックを行ったという記録ではない。

## ブラウザ検証の実体

macOS上の **Google Chrome for Testing 147.0.7727.15** をPlaywright 1.65.1からheadlessで起動し、専用の一時永続プロファイルへ実際のdist拡張を読み込んだ。普段使っているChromeプロファイルは変更していない。終了後はテストプロファイルを削除。ページのルーティングはテストHTMLへ限定し、未保存inputを実際に入力した。

1. Space CRUD・select同期・所属移動。Space切り替え前後で実ページの未保存inputが保持される。
2. フォルダCRUD、実DOMのD&D、固定、保護。固定タブの閉鎖要求を拒否。
3. 確認後のアーカイブ、URL復元、復元ボタン二重操作防止、横断検索。
4. 横wheelは1ジェスチャー1切り替え、入力中は無効、selectと前後ボタンが同期。
5. CDPでService Workerを停止し、メッセージで再起動。UUIDとSpace保持。
6. 実Chromeウィンドウを追加してタブを移動。UUID保持、別ウィンドウのactiveタブの閉鎖拒否。
7. 設定・JSON出力/追加import・狭幅・ライト/ダーク・axe検査。
8. ブラウザプロセスを終了して同じテストプロファイルで再起動。Space/旧所属を保持し、新tabIdへ自動結合しない。復元されたタブがある場合は明示再関連付けも検証。
9. アプリ時計を13時間進め、実タブ5件を候補に追加。全選択・個別解除・再全選択、1件を見送り、1件を固定。残り3件の確認画面を開いた後、Chrome側で1件をpin。確認後は**2件閉鎖、1件見送り**。見送りタブの未保存input保持、履歴2件の保存、結果件数の表示を確認。

E2EではサイドパネルのHTMLをextension originのタブとして開いて検証した。**通常版Chromeのネイティブなサイドパネル枠・ツールバーactionをクリックする手動受入とは別**。実マシンのトラックパッド、指本数、VoiceOver、OSショートカット競合、200%拡大、長時間日常利用は未検証。合成wheelと実トラックパッドを同じ実績として扱わない。

## 安全性の回帰テスト

- 初期無効、12時間の直前/ちょうど、Space別期限、未知時刻の安全な初期化。
- Chrome/app pin、全windowのactive、audible、protected、loading、内部/除外URL、確認後のURL変更。
- 候補検出・アラーム相当のsyncはタブを一切閉じない。
- pendingレコードの永続保存・readback成功がremoveより前。保存失敗/容量不足/readback不一致でremoveは0回。
- close直前の保護再評価、同時確認、バッチ途中失敗、中断Worker再起動、未処理タブの保持。
- 205件を100/100/5へ分割。途中失敗時に次チャンクを送信しない。
- 破損backup復旧、未来schema拒否、旧schema移行、権限不足、機密URL除外とbackupからの削除。
- tabId再利用、複数同URL、onReplaced、window移動、1000タブの再照合。

## 再現手順

```sh
npm ci
npm run check
npx playwright install chromium
npm run test:e2e
```

既存のChrome for Testingを使う場合は、その実行ファイルを環境変数 `CHROME_SPACES_BROWSER` へ指定する。通常版Chromeの任意プロファイルを渡さない。

画面確認用の画像は `output/playwright/` に生成する。全画像は合成のテストデータであり、個人の閲覧履歴ではない。

## 2026-11-28 追加修正

通常の閉鎖で復旧候補が無制限に蓄積し、スキーマ上限20000件で保存不能になり得る問題を修正。個別に閉じたタブの記録削除、復旧候補への `detachedAt` 付与、保存日数・500件上限による整理を追加し、`tests/detached.test.ts` を追加した。`npm run check` を再実行し、型チェック・Lint・Vitest **71 PASS / 6 files**・buildすべて成功（Node 26.13.1）。実拡張E2E `npm run test:e2e` も **9 PASS**（Playwright同梱の Chrome for Testing 159.0.8154.6 / chromium v1255、headless）。再起動シナリオ（8）で、終了時のタブが復旧候補として残ることを確認。個別に閉じたタブの記録削除そのものはE2Eでは未検証（unitで検証）。

## 未解消・公開前の確認

- 上述したネイティブサイドパネル、macOS入力機器/VoiceOver/拡大、現行通常版Chromeでの手動受入。
- 実時間の12時間放置、sleep復帰、長期負荷、実際の拡張更新。単体migration/Worker再起動の成功とは区別する。
- URLだけでは再起動前後の同一作業を完全判定できない。手動再関連付けという既知の制約を維持。
- storage保存とtabs.removeは原子的ではない。最後の再確認後にChrome外部状態が変わる競合窓をゼロにはできない。無人閉鎖は設定「候補を確認なしで自動アーカイブする」をオンにした場合のみ行う（既定オフ）。
- picomatchの開発依存advisory対応。配布bundleにはpicomatchを含まない。開発時に未信頼のglob入力を渡さず、dev serverを外部公開しない。修正版公開後にlockfile更新と再検証。
- Chrome Web Storeの画像・説明・プライバシー申告・実機受入を揃えた後に公開判断。今回はアップロード・申請・公開をしていない。

作業場所は親のTools自体がGitリポジトリではなかったため、新規 `chrome-spaces/` のみ作成した。既存の他プロジェクトのコード・Git履歴は変更していない。

## 2026-11-28 Arc風機能

タブグループによるSpace切り替え、お気に入り、固定/今日の表示、自動アーカイブ（オプトイン）、Arc取り込みを追加。unit追加: `tests/groups.test.ts`、`tests/arc.test.ts`、`tests/auto-archive.test.ts`。E2E追加: タブグループの折りたたみ。テスト内の未使用変数によるLintエラー3件を修正後、`npm run check` で型チェック・Lint・Vitest **98 PASS / 9 files**・buildすべて成功（Node 26.13.1）。実拡張E2E `npm run test:e2e` **10 PASS**（Chrome for Testing 159.0.8154.6 / chromium v1255、headless）。ArcのStorableSidebar.jsonは公開ツール（ivnvxd/arc-export）の解析方法と合成データで検証しており、実ファイルでは未確認。

## 2026-11-28 Arc風の見た目と右クリックメニュー

サイドバーのSpace色付け、枠なしの行表示、下部のSpaceアイコン列、右クリック／「⋯」メニュー（`src/ui/ContextMenu.tsx`）を追加し、行ごとの展開式操作欄を廃止。E2Eは新しい操作経路（右クリック・⋯・メニュー項目）に更新し、メニューのキーボード操作（↑↓・Esc・フォーカス復帰）の確認を追加した。`npm run check` 成功（Vitest **98 PASS**）、`npm run test:e2e` **10 PASS**（axeのWCAG 2.2 AA検査を320px幅のライト・ダークで含む）。スクリーンショット（`output/playwright/panel-*-320.png`）で表示崩れがないことを目視確認。その後、Space名の選択欄の幅だけをCSSで調整（未再実行）。通常版Chromeでの右クリック、Shift+F10、実際の使用感は未確認。


## 2026-11-28 Side Bar for Arc Users のバックアップ取り込み

拡張機能「Side Bar for Arc Users」のバックアップJSON（version 1）を、Arcと同じ取り込み画面で自動判別して読み込めるようにした（`parseSidebarBackup` / `parseImportFile`）。形式は利用者の実ファイルの構造（値を伏せたもの）から確認し、テストは合成データで行った。`npm run check` 成功（Vitest **101 PASS**、取り込みテスト3件を含む）。実ファイルでの取り込み結果は未確認。

## 2026-11-28 Space画像・分割ビュー・パネル開閉

Spaceの画像（`src/ui/SpaceImage.tsx`）、Chromeの分割ビュー（右クリックメニュー、`split` / `unsplit` コマンド）、パネルを閉じるボタンと開閉ショートカット（Alt+Shift+S）を追加。独自ショートカット `toggle-panel` は通常版Chromeで効かなかったため、ツールバーアイコンと同じ `_execute_action` に置き換えた（`npm run check` 成功、105 PASS。利用者の通常版Chromeでショートカットによる開閉を確認済み）。unit追加: `tests/split-image.test.ts`。E2E追加: 分割ビューの作成と解除（`tabs.createSplit` がないChromeではskip）。`npm run check` 成功（Vitest **105 PASS / 10 files**）、`npm run test:e2e` **11 PASS**。分割ビューはChrome for Testing 159で実際に作成・解除され（skipではない）、両タブの未保存入力が残ることを確認。パネルを閉じる操作とショートカットはE2Eで扱えず（パネルをタブとして開いているため）、通常版Chromeで手動確認が必要。


上部のSpace選択欄が最長のSpace名まで広がり右のボタンに重なる不具合をCSSで修正（ラベルをgridからblockへ）。利用者の通常版Chromeで解消を確認。

## 2026-11-28 名前を Nook に変更・アイコン追加

拡張機能名・パッケージ名・画面の表記を Nook に変更。バックアップJSONの形式名は `nook` で書き出し、旧名 `chrome-spaces` のファイルも読み込める（unit追加）。アイコン（`assets/icon.svg`、`scripts/icons.py` で16/32/48/128pxを生成）をmanifestに設定し、拡大表示で各サイズの見た目を確認。`npm run check` 成功（Vitest **106 PASS**）。E2Eは未再実行。

## 2026-11-28 ドラッグで並べ替え

`place`（タブ・固定を位置指定で移動、タブを固定へ落とすと固定）と `position`（Space・フォルダ・お気に入りの並べ替え）コマンドを追加し、行・タイル・Spaceアイコンのドラッグに対応。「今日」は作成日時順から保存順の逆順（新しい順）に変更し、上下移動メニューも表示順に合わせた。unit追加（workspace.test.ts）、E2E追加（今日の並べ替えと固定エリアへのドロップ）。初回E2Eでドラッグが一切効かず2件失敗：ドラッグ開始時にお気に入りの受け皿を表示して画面がずれ、Chromeがドラッグを取り消していたため。受け皿の表示をやめ、ドラッグ中の判定をstateではなくMIMEタイプ（`application/x-nook-<種類>`）から行うよう変更。`test:e2e` は古い `dist` で走らないよう先にビルドするようにした。`npm run check` 成功（Vitest **111 PASS**）、`npm run test:e2e` **12 PASS**。

## 2026-11-28 固定タブを元のURLに戻す

`pin-reset`（固定したURLを同じタブで読み込み直す）と `pin-update`（今のページで固定し直す）を追加し、固定から移動中のタブに ↗ と ↩ ボタンを表示（#以降の違いは無視）。unit追加（workspace.test.ts）、E2E追加（同じタブで固定URLに戻ること）。`npm run check` 成功（Vitest **113 PASS**）、`npm run test:e2e` **13 PASS**。

## 2026-11-28 キーボード操作

パネル内のショートカット（`src/ui/keys.ts`）、検索欄のEnter/Esc、ショートカット一覧（`?`）を追加。入力中は修飾キー付きのみ有効。unit追加（keys.test.ts）、E2E追加。初回E2Eで Ctrl+1 直後の Ctrl+9 が無視された：切り替え結果がパネルに届く前に、表示中のSpaceと同じとみなして処理を省いていたため。Space切り替えは毎回workerへ送るよう修正。`npm run check` 成功（Vitest **117 PASS**）、`npm run test:e2e` **14 PASS**。

## 2026-11-28 アーカイブ履歴をSpace・日付ごとに表示

アーカイブ画面に、Space（今のSpace／すべて）と種類（自動／手動）の絞り込み、日付ごとのまとまり、日付単位の「まとめて復元」（100件まで）を追加。E2E追加。`npm run check` 成功（Vitest **117 PASS**）、`npm run test:e2e` **15 PASS**。

## 2026-11-28 認証情報らしいURLの判定を見直し

クエリのキー名の部分一致から単語単位の判定へ変更（詳細は security.md）。unit追加（storage-security.test.ts：対象外にするキー23件、保存するキー13件、URL例5件）。`npm run check` 成功（Vitest **154 PASS**）、`npm run test:e2e` **15 PASS**。

## 2026-11-28 同期処理の重複を解消

タブの切り替え（onActivated）と新規タブ（onCreated）で、即時の同期と100ms後の同期が二重に走っていた。`src/services/scheduler.ts` に同期の予約を一本化し、短時間のイベントは最も早い予定時刻で1回にまとめ、実行中に来た要求は終了後に1回だけ再実行する（同時実行しない）。unit追加（scheduler.test.ts）。`npm run check` 成功（Vitest **158 PASS**）、`npm run test:e2e` **15 PASS**。

## 2026-11-28 再起動後のSpace割り当てを自動で引き継ぐ

再起動前に開いていた記録と復元タブを、URLが一対一で対応する場合（同じURLが複数なら数が等しいときだけ位置順）に自動で結び付けるよう変更。再起動から5分間は遅れて復元されたタブも対象。曖昧なものは従来どおり復旧候補。unit追加（restart.test.ts）、再起動E2Eを自動結び付けの確認に更新。`npm run check` 成功（Vitest **162 PASS**）、`npm run test:e2e` **15 PASS・1 skip**（READMEの撮影）。ただし再起動E2Eは、テスト用Chromeがタブを復元した場合は自動結び付けを、復元しなかった場合は復旧候補を確かめる作りで、今回どちらの経路だったかは出力から判別できない。実際のChromeでの再起動確認が必要。

## 2026-11-28 他のSpaceのタブを省メモリ化

設定「他のSpaceのタブをメモリから解放」（`discardMinutes`、0=しない・5/15/30/60分、初期値0）を追加。同期のたびに、今のSpace以外で指定時間使っていないタブを `chrome.tabs.discard` で休止させる（1回20件まで）。使用中・Chromeのピン留め・音声再生中・読み込み中・分割ビュー・保護・お気に入りは対象外。タブは閉じない。休止中のタブはパネルで薄く表示。unit追加（discard.test.ts）。`npm run check` 成功（unit 167件）、`npm run test:e2e` 15件成功・1件スキップ（スクリーンショット）。実際のChromeでのメモリ削減と読み込み直しは未確認。

## 2026-11-28 休止を早める

選択肢に「1分」を追加（`discardMinutes` に 1）。1分ごとのアラーム `discard-check` で休止対象を確認する（状態は読むだけで書き込まない。設定がオフなら何もしない）。Spaceの右クリックに「このSpaceのタブを休止」（`discard-space`）を追加し、時間・設定・件数上限に関係なくそのSpaceのタブをすぐ休止する（使用中・ピン留め・音声再生中・読み込み中・分割ビュー・保護・お気に入りは対象外のまま）。unit追加。`npm run check` 成功（unit 170件）、`npm run test:e2e` 15件成功・1件スキップ（スクリーンショット）。

## 2026-11-28 休止しないタブ・サイト

タブの右クリックに「このタブは休止しない」（タブ記録の `keepAwake`）と「このサイトは休止しない」（設定 `keepAwakeHosts`、サブドメインも対象、100件まで、設定画面で1行1件で編集可）を追加。自動の休止と「このSpaceのタブを休止」の両方で対象外にする。サイトの判定は実際のタブのURLで行うため、保存除外ホストのタブにも効く。保護と違い、自動アーカイブには影響しない。unit追加。`npm run check` 成功（unit 173件）、`npm run test:e2e` 15件成功・1件スキップ（スクリーンショット）。

## 2026-11-29 固定の右クリックに分割ビューと休止しない

固定の右クリックに「この固定は休止しない」（固定の `keepAwake`。固定に残るので、タブを閉じて開き直しても有効）、「このサイトは休止しない」、開いている固定なら「分割ビューで並べる／解除」を追加。固定の行にも休止中・分割ビューの表示を付けた。unit追加。`npm run check` 成功（unit 174件）、`npm run test:e2e` 15件成功・1件スキップ（スクリーンショット）。

## 2026-11-29 分割ビューの相手を他のSpaceからも選ぶ

「分割ビューで並べる」の候補を、同じSpaceのタブ（最大60件）に加えて、他のSpaceのタブもSpaceごとのサブメニューで選べるようにした。他のSpaceのタブを選ぶと、そのタブは並べる側のSpaceへ移る（既存の処理）。`npm run check` 成功（unit 174件）、`npm run test:e2e` 15件成功・1件スキップ（スクリーンショット）。他のSpaceから選ぶ操作はE2E未対象で、実際のChromeで確認する。

## 2026-11-29 閉じた固定との分割・Shift+クリックで2つ選んで分割

「分割ビューで並べる」の候補に閉じた固定を追加（選ぶと固定を同じウィンドウで開いてから並べる。Chromeでピン留めしたタブとは並べない）。閉じた固定の右クリックからも分割ビューを使える。タブ・固定の行を Shift/⌘/Ctrl+クリックで選択し（2つまで、3つ目は古い方と入れ替え）、下に出るバーの「分割ビューで並べる」で並べる。Escで選択を解除。コマンド `split-items`（行の参照2つ）を追加し、`split` と同じ検証を共通化した。unit追加。`npm run check` 成功（unit 175件）、`npm run test:e2e` 15件成功・1件スキップ（スクリーンショット）。Shift+クリックの選択と閉じた固定を開いて並べる操作はE2E未対象で、実際のChromeで確認する。

## 2026-11-29 Spaceのタブを閉じて、あとで開く

Spaceの右クリックに「このSpaceのタブを閉じる（あとで開く）…」を追加（確認あり、今のSpaceは不可）。タブは閉じるが記録は `parkedAt` 付きで残し（URL・フォルダ・順番）、復旧候補にも整理にも入れない。そのSpaceに切り替えると、記録の順番で裏で開き直して結び付け直す。閉じた記録はパネルに薄く残り、クリックで1件だけ開ける。保護中・お気に入り・Chromeのピン留め・保存対象外のURLのタブは閉じない。固定のタブは固定がURLを持つので普通に閉じる。ウィンドウのタブがすべて閉じる場合は、先に新しいタブを開いてウィンドウを残す。unit追加（park.test.ts）。`npm run check` 成功（unit 177件）、`npm run test:e2e` 15件成功・1件スキップ（スクリーンショット）。Spaceを閉じる・開き直す操作はE2E未対象で、実際のChromeで確認する。

## 2026-11-30 お気に入りを元のURLに戻す・今のページで更新

お気に入りのタブが保存したURLから別のページへ移動したとき、タイルの右上に ↗ を表示し、右クリックに「お気に入りのURLに戻る」（`favorite-reset`）と「今のページでお気に入りを更新」（`favorite-update`）を追加。固定の `pin-reset`・`pin-update` と処理を共通化（`returnHome`・`repoint`）。タブを閉じず、新しいタブも作らない。unit追加（workspace.test.ts）。`npm run check` 179件成功、E2E 15件成功（スクリーンショット1件スキップ）。実際のChromeでお気に入りを戻す・更新する操作を確認済み。

## 2026-11-30 閉じたSpaceのタブも分割ビューの対象に・選択バーの崩れ

閉じたSpaceのタブ（`parkedAt` の記録）を「分割ビューで並べる」の候補と Shift/⌘+クリックの選択に追加。`split-items` で選ぶと、先に同じウィンドウで開き直してから並べ、相手のSpaceへ移す。閉じた行の右クリックにも「分割ビューで並べる」を追加。分割の選択バーは、狭い幅で文言が縦に潰れていたため、文言を1行目・ボタンを2行目に折り返すようにした。unit追加（split-image.test.ts）。`npm run check` 180件成功、E2E 15件成功（スクリーンショット1件スキップ）。実際のChromeでの表示は未確認。
