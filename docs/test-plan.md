# テスト計画

各Phaseの変更後にtypecheck / lint / unit / buildを実行。Phase 5で実拡張Chromium E2E、可能ならChromeの手動サイドパネル受入を行う。未実施はPASSとしない。

| 対象 | 自動検証 | 実機受入 |
|---|---|---|
| Space | CRUD、移動先必須、最後の削除拒否、FIFO切替 | select・複数パネル同期 |
| グループ/固定 | CRUD、順序、所属、pin同URLの別UUID | D&D、キーボード代替 |
| アーカイブ | 12h境界、除外、保存失敗でremoveなし、再確認、復元 | URL復元と状態損失の表示 |
| 保護 | active各window、audible、pin、explicit、unknownすべて拒否 | 音声/入力ページで閉鎖しない |
| 活動 | activated、unknownはnow、時計逆行 | sleep復帰、長時間利用 |
| 復旧 | worker再生成、epoch変更、ID再利用、同URL重複 | Chrome終了→再起動、更新 |
| ストレージ | migration、破損backup、未来schema拒否、quota失敗 | データ削除と再import |
| UX | swipe誤発火/方向/入力、検索横断、JSON検証 | Mac慣性、VoiceOver、200% zoom |
| 複数window | 同tabIdの移動、onReplaced | window閉鎖・移動 |
| セキュリティ | URL/sender/schema拒否、CSP、host除外 | ネットワークと権限表示 |
| 負荷 | 1000タブを計測、更新頻度抑制 | 長時間日常利用 |

実拡張E2Eは専用の一時プロファイルを用い、既存Chromeプロファイルへ変更しない。Playwrightは公式推奨の同梱Chromiumを利用（通常Chromeでコマンドラインのload-extensionは廃止）。[公式手順](https://playwright.dev/docs/chrome-extensions)。

## 公開ゲート

候補確認方式の安全性ゲートと主要自動テストを満たし、macOSサイドパネル/VoiceOver/トラックパッドの実機受入を行うまで「公開可能」としない。無人自動クローズは2026-11-18の正式承認によりv1.0の完成条件から除外した。再起動時は保存所属の維持と、曖昧な関連付けの手動復旧を検証する。


## v1.0 候補確認方式の追加品質ゲート

- 12時間境界で候補へ自動追加し、明示確認なしのremove呼び出しは0回。
- 候補の追加時刻保持、保存、Worker再起動、Space別期限、初期無効、不明な活動時刻。
- 固定/Chrome pin/active（全window）/audible/protected/読み込み/URL変更で候補除外。
- 全選択/個別選択/選択解除、個別/一括クローズ、今回は閉じない、固定へ移動。
- 「今回は閉じない」はlastActiveAtを変えず、期限前は非表示、延期満了で再候補化。
- 確認画面の後にChrome外部操作でpin/active/audible/URLが変われば閉じない。
- 各対象でpendingの保存とreadbackを確認した後だけremove。quota/権限/通信不全では停止。
- 同時に2回確認しても閉鎖は1回。バッチ途中失敗では残りを保持し、再起動で再実行しない。
- 一括結果に閉鎖/見送り件数を表示。結果不明は確認後だけ閉鎖済み扱いへ移行できる。
- UIとREADMEに未保存状態完全検出不可の説明がある。

実Chromeテストの期限境界はアプリ側時計を進めて検証する。実時間で12時間放置した検証とは区別する。
