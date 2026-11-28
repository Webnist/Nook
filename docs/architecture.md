# アーキテクチャ

React UI → 型付きメッセージ → Service Worker（単一writer・FIFO）→ domain / archive / repository → Chrome adapter。

UIはChrome APIをadapter経由で使用。workerの全変更はキューで直列化し、前操作失敗でもキューを継続。保存に成功してからUIへ新revisionを通知する。メモリが消えてもrepositoryから読む。UIの多重クリックはpending状態で抑制し、複数パネルの更新はstorageイベントで同期する。

## 責務

- domain/model: スキーマ、参照整合性、Space/フォルダ/固定の不変条件。
- domain/workspace: 純粋な変更処理。削除時も生きたChromeタブへ副作用なし。
- services/controller: tab所属、切替、activity、復旧、コマンドのオーケストレーション。
- services/archive: 判定、保存→readback→再確認→close→結果。候補判定と手動確認による閉鎖を分離。一般ページは安全不明として自動閉鎖拒否。
- storage/repository: schema migration、世代バックアップ、破損検知、容量エラー、revision。
- adapters/chrome: tabs/storage/alarms/runtime/faviconを集約。
- background: 同期登録するイベントハンドラ。アラーム再作成、イベントのdebounce、エラーをUIに伝える。
- ui: 日本語UI、検索、ジェスチャー、インポート確認、危険操作確認。

## 非原子的なAPI間の扱い

storageとtabs.removeは単一トランザクションにできない。閉鎖前にpendingレコードを確定し、閉鎖結果を別保存する。クラッシュ時はpendingを自動再実行せず「結果不明」にする。復元は復元前にrestoring状態を保存、作成成功後に結果保存。途中停止は重複を勝手に生成せず、ユーザーが結果を確認する。

Chromeの外部操作とtabs.removeの間には最終確認でもTOCTOUが残る。v1.0では無人自動閉鎖を採用しない。手動確認による閉鎖も直前のURL・active・pin・audible等を再検証する。


## 候補と実行の分離

Archive ServiceのreviewCandidatesが期限と保護条件を評価し、候補を永続化する。これは副作用のない閉鎖候補リストであり、閉鎖権限を与えるものではない。候補のcloseコマンドはUI確認のconfirmed=trueと確認時URLを必須とする。閉鎖は既存のarchiveManuallyサービスを共有し、各タブごとの保存readbackと直前チェックを省略できない。

将来の自動化は別の信頼できるSafetyProof providerと実行ポリシーを追加する設計余地を残す。現在のarchiveDecision.canAutoCloseは常にfalse。アラームは確認コマンドを合成しない。
