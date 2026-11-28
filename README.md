<p align="center">
  <img src="public/icons/icon-128.png" width="96" height="96" alt="">
</p>

<h1 align="center">Nook</h1>

<p align="center">
  Arc のような Space でタブを整理する、Chrome のサイドパネル拡張機能。<br>
  データはすべてブラウザの中だけに保存し、外部へは送りません。
</p>

<p align="center">
  <img src="docs/images/screenshot-light.png" width="300" alt="Nook のサイドパネル（ライト）">
  &nbsp;
  <img src="docs/images/screenshot-dark.png" width="300" alt="Nook のサイドパネル（ダーク）">
</p>

> [!NOTE]
> 開発中で、Chrome ウェブストアには公開していません。ソースからビルドして読み込んでください。実装状況と検証結果は [検証記録](docs/validation.md) にあります。

## 特徴

- **Space** — 仕事・個人などの作業ごとにタブを分けます。下部のアイコンかスワイプ、ショートカットで切り替えます。
- **固定・フォルダ・今日** — よく使うページは「固定」に、まとまりはフォルダに、その日のタブは「今日」に並びます。
- **お気に入り** — 全 Space 共通のアイコンを上部に並べます。
- **他の Space を隠す（任意）** — Space ごとに Chrome のタブグループを作り、今の Space 以外を折りたたみます。タブは閉じません。
- **右クリックとドラッグ** — タブ・固定・フォルダ・お気に入り・Space は、右クリックかドラッグでほぼ何でも操作できます。
- **固定タブを元の URL に戻す** — 固定したタブが別のページへ移動しても、↩ で戻せます。
- **分割ビュー** — 2 つのタブを Chrome の分割ビューで左右に並べます（Chrome 155 以降）。
- **放置タブの整理** — 期限を過ぎたタブを候補として確認してからアーカイブします。設定すれば自動でアーカイブもできます。URL は保存され、あとから復元できます。
- **取り込み** — Arc の `StorableSidebar.json` と、拡張機能「Side Bar for Arc Users」のバックアップを取り込めます。
- **キーボード操作** — Space の切り替え、検索、新しいタブなどをキーだけで行えます。
- **ライト・ダーク、Space ごとの色と画像** — サイドバーは今の Space の色で淡く色付けされます。

## インストール

必要なもの: Node.js 22.12 以上、Chrome 121 以上（分割ビューは 155 以上）。

```bash
git clone https://github.com/Webnist/Nook.git
cd Nook
npm ci
npm run build
```

1. Chrome で `chrome://extensions` を開き、右上の「デベロッパー モード」をオンにします。
2. 「パッケージ化されていない拡張機能を読み込む」から `dist` フォルダを選びます。
3. パズルのアイコンから Nook をツールバーにピン留めし、アイコンを押すとサイドパネルが開きます。

更新したときは `npm run build` のあと、`chrome://extensions` で Nook の ↻ を押してください。

> [!TIP]
> 普段使いのプロファイルに入れる前に、試し用のプロファイルで動かしてみることをおすすめします。

## 使い方

<img src="docs/images/context-menu.png" width="300" align="right" alt="タブの右クリックメニュー">

### Space

- 下部のアイコンをクリックするか、パネル上で横にスワイプして切り替えます。
- Space を右クリックすると、編集・並べ替え・新しいタブ・削除ができます。名前・色・アイコン（絵文字や画像）を設定できます。
- 設定の「他の Space のタブを隠す」をオンにすると、Space ごとのタブグループで切り替えます。タブバーで別の Space のタブを選ぶと、パネルもその Space に切り替わります。

### タブの整理

- **右クリック**（または行の ⋯、Shift+F10）で、固定・お気に入り・保護・Space やフォルダへの移動・URL のコピー・アーカイブができます。
- **ドラッグ**で並べ替えます。タブを「固定」に落とすと固定、フォルダに落とすとフォルダへ移動、お気に入りの欄に落とすとお気に入り、下部の Space アイコンに落とすとその Space へ移動します。
- 固定したタブが別のページへ移ると ↗ が付きます。↩ で固定した URL に戻るか、右クリックの「今のページで固定し直す」で固定を更新します。
- 「分割ビューで並べる」で、同じ Space のタブと左右に並べます。

### アーカイブと復元

- 行の × で、URL を保存してからタブを閉じます（確認あり）。
- 設定で「自動整理の候補検出」をオンにすると、最後に使ってから期限（初期値 12 時間）を過ぎたタブが「アーカイブ候補」に並びます。まとめて閉じる・今回は閉じない・固定へ移す、を選べます。
- 「候補を確認なしで自動アーカイブする」をオンにした場合だけ、候補を自動で閉じます（初期値はオフ）。
- 使用中・固定・お気に入り・音声再生中・保護中・読み込み中のタブは閉じません。
- 下部のアーカイブボタンで履歴を日付ごとに表示し、Space や種類（自動・手動）で絞り込んで、日付単位でまとめて復元できます。履歴は初期値で 30 日・500 件まで残ります。

### 取り込み

設定の「Arc・Side Bar for Arc Users から取り込む」でファイルを選びます。形式は自動で判別します。Space・固定・フォルダ・お気に入りを URL として追加し、タブは開きません。

| 取り込み元 | ファイル |
|---|---|
| Arc | `~/Library/Application Support/Arc/StorableSidebar.json` |
| Side Bar for Arc Users | 拡張機能で書き出した `sidebar-backup-日付.json` |

Nook 自身のバックアップは、設定の「JSON をエクスポート / 読み込む」で行えます。

<br clear="right">

## キーボードショートカット

| キー | 動作 |
|---|---|
| `Ctrl`/`Alt` + `1`〜`8` | n 番目の Space へ |
| `Ctrl`/`Alt` + `9` | 最後の Space へ |
| `/` または `⌘K`・`Ctrl+K` | 検索（`Enter` で最初の結果を開く、`Esc` で戻る） |
| `Alt` + `N` | 今の Space に新しいタブ |
| `↑` / `↓` | タブの行を移動 |
| `Shift+F10` / メニューキー | 選んでいる行の右クリックメニュー |
| `?` | ショートカット一覧 |
| `Alt` + `Shift` + `←` / `→` | 前後の Space（Chrome 全体） |
| `Alt` + `Shift` + `S` | パネルを開く・閉じる（Chrome 全体） |

上の 7 つはパネル内で使えます。文字の入力中は `Ctrl`・`Alt`・`⌘` 付きのものだけが働きます。Chrome 全体のショートカットは `chrome://extensions/shortcuts` で変更できます。

## プライバシーと権限

Nook は外部サーバー・テレメトリー・コンテンツスクリプトを使いません。データは Chrome プロファイル内（`chrome.storage.local`）にだけ保存し、同期もしません。

| 権限 | 用途 |
|---|---|
| `sidePanel` | サイドパネルを表示する |
| `tabs` | すべてのウィンドウのタブの URL・タイトルを読み、Space に振り分ける |
| `tabGroups` | 「他の Space を隠す」で Space ごとのタブグループを作る |
| `storage` | 設定・Space・アーカイブを保存する |
| `alarms` | 整理の候補を定期的に見直す |
| `favicon` | Chrome 内にあるファビコンを表示する（外部サービスは使わない） |

- ログイン情報を含みそうな URL（`token`・`password`・セッション ID・OAuth のコールバックなど）は保存しません。保存しないホストも設定できます。
- 保存データは暗号化されません。設定から履歴の削除や保存データの初期化ができます。完全に消すには拡張機能を削除してください。
- 詳しくは [セキュリティ](docs/security.md) を参照してください。

## 制約

- 復元できるのは URL だけです。フォームの入力内容・ログイン状態・スクロール位置は戻りません。
- 未保存の入力があるかどうかは完全には判定できません。そのため、自動アーカイブは初期値でオフにしています。
- Chrome の再起動後は、URL と位置が対応する復元タブを元の Space・フォルダ・固定に自動で結び付けます。同じ URL のタブの数が合わないなど判断できないものは「復旧候補」に残り、手動で結び付けます。
- Chrome のサイドパネルは幅を細くできないため、「最小化」はパネルを閉じる操作で代用しています。

## 開発

```bash
npm run check         # 型チェック・lint・ユニットテスト・ビルド
npm run test:e2e      # ビルドしてから、実際の Chrome で E2E テスト
npm run screenshots   # README の画像（docs/images）を撮り直す
python3 scripts/icons.py   # assets/icon.svg からアイコン PNG を書き出す
```

E2E テストを初めて実行するときは、先に `npx playwright install chromium` を実行してください。

| 場所 | 内容 |
|---|---|
| `src/domain` | データモデル・コマンド・取り込み・プライバシー判定（Chrome に依存しない） |
| `src/services` | コントローラー・タブとタブグループの同期・アーカイブ |
| `src/adapters` | Chrome API との接続 |
| `src/ui` | React のサイドパネル |
| `tests` | Vitest のユニットテストと Playwright の E2E テスト |

設計資料: [仕様](docs/spec.md) / [構成](docs/architecture.md) / [データモデル](docs/data-model.md) / [計画](docs/roadmap.md) / [セキュリティ](docs/security.md) / [テスト計画](docs/test-plan.md) / [検証記録](docs/validation.md)

技術: React 19・TypeScript・Zod・Vite・Manifest V3

## ライセンス

[MIT](LICENSE)
