# セキュリティ・プライバシー

対象脅威: ページ由来タイトル/URL、悪意あるimport JSON、不正メッセージ、ストレージ破損、非同期競合、機密URLの履歴保存。

Reactの文字列描画を使いraw HTML/eval/remote codeを禁止。URLをHTTP(S)に限定しuserinfoを拒否。credential系queryキーや認証callback風URLは保存対象外。検出は完全ではないためホスト除外と削除機能も提供。Chrome内部ページは表示・選択できるが固定・アーカイブ不可。incognitoはmanifestでnot_allowed。

CSPはscript/style/imgをselfに制限し、connect/object/frameを禁止。faviconはChromeの同一extension origin endpointだけ。タイトルをHTMLとして扱わない。UUID生成はcrypto.randomUUID。外部からのメッセージを受け付けず、sender.idと送信元extension page URLを検証する。

storage.local/sessionはTRUSTED_CONTEXTSに制限。設定・データは暗号化しない。exportは平文であり、選択した履歴や固定URLの機密性をUIに表示する。除外ホストは完全一致とサブドメイン一致（境界付き）で適用。除外設定更新時は既存の該当履歴・pin・保存URLも除去し、バックアップにも残さない。保存データ初期化は確認必須、Chromeタブを閉じない。初期化後に現在の開いているタブを再登録する。完全な保存停止・削除はアンインストールで行う。

権限の比較はREADME参照。依存はReact、Zod、およびビルド/テスト開発依存。lockfileで固定しnpm auditを記録。Web Storeへ送信・公開しない。

## 安全性レビュー項目

一般タブの未保存状態を「フォームが見つからない」「discarded」「autoDiscardable」だけで安全認定しない。v1.0では候補確認方式を正式採用し、無人自動閉鎖を完成条件から除外。手動閉鎖も全ウィンドウのactive、Chrome/app pin、audible、protected、URL変化、保存失敗を拒否。復旧候補へ自動でtabIdを推定割当しない。

参照: [CSP](https://developer.chrome.com/docs/extensions/reference/manifest/content-security-policy), [favicon](https://developer.chrome.com/docs/extensions/how-to/ui/favicons)。

## 依存監査（2026-11-18）

本番依存のnpm audit報告は0件。開発依存を含む監査ではpicomatch <=4.0.7のReDoSがhigh 12件（直接問題と依存経路への波及）として報告された。[GHSA-fc5q-39xc-vjpf](https://github.com/advisories/GHSA-fc5q-39xc-vjpf) は確認時に修正版なし。単にaudit件数を減らすための古いVite等への強制ダウングレードは行わない。

picomatchは開発用glob処理の依存であり、配布distのコードには含まれない。未信頼のglobを入力しない、Vite dev serverを外部へ公開しない。修正版が公開された時点でlockfile更新と回帰検証を行う。監査報告0件が将来の脆弱性不存在を保証するものではない。


## 2026-11-28 追加

- tabGroups権限を追加。グループの作成・折りたたみ・解除だけに使い、ユーザーが作ったグループは変更しない。
- ArcのStorableSidebar.jsonはユーザーが選んだファイルだけをパネル内で解析する（最大64MB、JSONとして解析しコードとして評価しない）。抽出したURLは保存対象判定（HTTP(S)のみ・除外ホスト・認証情報らしいURLを除外）をパネルとworkerの両方で行う。
- 自動アーカイブは手動確認と同じ保存先行の経路を使う。保存失敗時はそれ以降を中止し閉じない。

## 2026-11-28 Space画像・分割ビュー・パネル開閉

- CSPの `img-src` に `data:` を追加した。Spaceの画像はパネル内でcanvasに描き直した64pxのPNG/WebP（data URL、24000文字以下、`data:image/(png|webp|jpeg);base64,` のみ）としてschemaで検証して保存する。SVGは受け付けず、スクリプトや外部参照を含まない。外部URLの画像は読み込まない。
- 分割ビュー（`tabs.createSplit` / `tabs.unsplit`）とパネルを閉じる操作（`sidePanel.close`、未対応時は `window.close`）は追加の権限を必要としない。開閉ショートカットはChrome標準の `_execute_action`（ツールバーアイコンのクリックと同じ）を使い、独自の通信経路は追加していない。

## 2026-11-28 認証情報らしいURLの判定を見直し

従来はクエリのキー名に token・code・auth・key などが部分一致するだけで保存対象外にしており、Googleの `?authuser=0` や `keyword`・`zipcode`・`author` を含む普通のページまで固定・保存できなかった。キー名を単語（snake・kebab・camelCase）に分けて判定する方式に変更した。

- 単語として含むと対象外: token、secret、password、passwd、pwd、credential(s)、signature、sig、session、sessionid、sid、apikey、jwt、otp、saml、bearer など。`PHPSESSID` のような `…sess(ion)id` も対象外。
- キー名そのものが一致すると対象外: code、auth、key、pass、ticket、nonce。
- code は auth・oauth・verification・otp・login・reset と、key は api・access・secret・private・auth・license と組み合わさると対象外（`auth_code`、`api_key` など）。`promo_code`・`sort_key` は保存する。
- `#/page?code=…` のようなSPAのフラグメント内のクエリも判定する。
- パス（oauth・authorize・callback・reset-password）と除外ホストの判定は従来どおり。

## 2026-11-28 タブの休止（省メモリ）

`tabs.discard` は既存の `tabs` 権限で使え、権限は増えない。休止したタブは選ぶと読み込み直すため、フォームの入力内容が失われ得る。初期値はオフとし、使用中・ピン留め・音声再生中・読み込み中・分割ビュー・保護・お気に入りを除外する。URL・タブ自体は残り、閉鎖や履歴の変更は行わない。

