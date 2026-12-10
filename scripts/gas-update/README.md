# GAS ハンドラ — add_article / add_artist（✅ 対応完了）

## NEWS速報下書き（`ai_news_draft`）

[`ai-news-draft.gs`](ai-news-draft.gs) をApps Scriptプロジェクトへ追加し、既存の `doPost` action dispatch に次の一行を追加する。

```js
if (data.action === 'ai_news_draft') return buildResponse(aiNewsDraft(data));
```

速報下書きには [`news-draft-style.gs`](news-draft-style.gs) も同じGASプロジェクトへ追加する必要がある。文体ガイドを変更したら、`node scripts/build-news-draft-style.mjs` で再生成し、生成された `news-draft-style.gs` をGASへ貼り直してから再デプロイする。

保存後は Deploy → Manage deployments → 対象デプロイの edit → New version → Deploy。再デプロイ後に Apps Script の開発者コンソールで [`snapshot.js`](snapshot.js) を実行し、出力JSONを [`live-snapshot.json`](live-snapshot.json) に保存して `node scripts/check_gas_sync.mjs` を実行する。`doPost` 本体がリポジトリにないため、dispatchの追加先はGAS実物の既存ルーターである。

**2026-07-10 時点で、この更新は完了しています。追加作業は不要です。**

## 確認済みの状態

CMS本体スプレッドシート（「LP」/ ID `1DqBbvxhuDh1f1eZibaBfllaVGiMaqO7IjD3Mm-yIZIA`）に
バインドされた GAS プロジェクト「Techno Japan」を確認した結果：

- **GASコード**: `addArticle` / `addArtist` / `addEvent` はすべて
  `buildRowFromHeaders(sheet, data)`（ヘッダ名マッピング式）を使用済み。
  シートのヘッダ行と CMS ペイロードのキーを大文字小文字無視で突き合わせ、
  一致した列に値を書く。列の並び順に非依存。
- **パスワード**: Script Properties (`CMS_PASSWORD_HASH`) から読む方式で、
  コードに平文ハッシュは残っていない（安全）。

## シート列の状態

| シート | 必要な列 | 状態 |
|--------|---------|------|
| ARTISTS | `imagePosition` | ✅ U列に存在（データも既にあり） |
| ARTISTS | `website` | ✅ K列 WEBSITE に存在 |
| ARTICLES | `date` | ✅ W列に追加済み（2026-07-10、Claude in Chrome 経由） |

ARTISTS は既に name_en / bio_en / ogImage / metaDescription / editorNotes / tags 等
まで拡張済み。ARTICLES も title_en / excerpt_en / publishAt / authorId まで対応。

## 今後、新フィールドを足したくなったら

1. 対象シートの**ヘッダ行の末尾**に列名を1つ追加（大文字小文字は問わない）
2. CMS のペイロードに同名キーを含める
3. 以上。GAS のコード変更・再デプロイは**不要**（buildRowFromHeaders が自動対応）

これがこの設計の利点。列を足すだけで拡張できる。

## VENUES列の手貼り（2026-10-19）

### ⚠️ VENUES列の状態（2026-10-19）

`desc_en` / `subtype` / `hours` / `charge` / `features` は 2026-08-24 に
適用・デプロイ済み（バージョン62）。`name_kana` / `access` / `access_en` /
`hours_en` / `address_en` / `charge_en` / `metaDescription_en` はまだ本番GASとVENUESシートに適用されていない。

以下の6列はオーナーによる手貼り・再デプロイが必要である。

### ⚠️ 列名は小文字。大文字で足さないこと

この節は当初 `'DESC_EN', 'SUBTYPE', ...` と**大文字で書かれていたが、誤りだった**。
実物の `COLUMNS` は既存要素を含めてすべて小文字で、CMS が送るペイロードのキーも
小文字（`cms.js` の venue 保存を参照）。大文字を足すと既存要素と食い違う。
AUDIT §9-69「大文字小文字で値が消える」は、まさにこの取り違えで起きた事故。

### 貼り替え手順

1. Apps Scriptの「Techno Japan」プロジェクトを開く。
2. `コード.gs` 先頭の `const COLUMNS = [...]` を開く。
3. 既存の列を削除せず、VENUES用の並びの末尾へ次の6列を追加する。**小文字**であること。

   ```js
   'name_kana', 'access', 'access_en', 'hours_en', 'address_en', 'charge_en'
   ```

   すでにある列は重複させない。
4. スプレッドシート「LP」の VENUES シート1行目の右端へ同じ4つのヘッダーを追加する。
   **既存ヘッダーは絶対に並べ替えない。**
5. コード.gsを保存する。
6. **Deploy → Manage deployments → 対象デプロイの edit → New version → Deploy**を行う。
   保存だけでは本番のGAS実行環境は変わらない。
7. 認証済みCMSで「Publish Now」を実行する。`publishPayloadSummary` に
   `FEATURES n件` が出て、GitHubの`cms: publish data.js`コミットで
   `LP/data.js`の実差分が1ファイル以上あることを確認する。空コミットは成功扱いにしない。

### snapshot.js の更新

GASを貼り替えて再デプロイした後、Apps Scriptエディタのブラウザ開発者ツール
Consoleで [`snapshot.js`](snapshot.js) 全体を実行する。出力JSONを
[`live-snapshot.json`](live-snapshot.json) に保存し、次を実行する。

```bash
node scripts/check_gas_sync.mjs
```

`live-snapshot.json`はGASの実物を確認した後に更新する。先に更新して「反映済み」と
記録してはいけない。

## CMSからの画像同期トリガー

[`trigger-image-sync.gs`](trigger-image-sync.gs) をGASプロジェクトへ追加し、認証済みのPOSTルーターに
`trigger_image_sync` の分岐を追加する。GitHubトークンはコードへ書かず、Script Propertiesの
`GITHUB_ACTIONS_TOKEN` に保存する。必要権限とデプロイ手順は同ファイルのコメント、および実装時の
引き渡し手順に従う。

## 予約公開の見回り（GASトリガー・2026-11-20）

GitHub Actionsのcronは間引かれることがあるため、予約公開の確認 workflow をGASの時間主導トリガーから1時間ごとに起動する。GASはスプレッドシートを読まず、日付も解釈しない。公開時刻の判定と二重起動防止は、既存の `scripts/scheduled-publish-check.mjs` に任せる。公開は最大でおよそ1時間＋Publish処理6〜7分遅れることがある。

1. Apps Scriptの「Techno Japan」プロジェクトを開く。
2. 左の「ファイル」の「＋」→「スクリプト」を選び、名前を `scheduled-publish-trigger` にする。
3. [`scheduled-publish-trigger.gs`](scheduled-publish-trigger.gs) の中身を全部貼り付けて保存する。
4. 上部の関数選択で `setupScheduledPublishTrigger` を選び、「実行」を押す。
5. 初回だけ承認ダイアログが出る。内容を確認して許可する。「このアプリは確認されていません」と出る場合は「詳細」→「安全ではないページに移動」を選び、続けて許可する。外部URL取得とトリガー管理の権限が必要。
6. 左の時計アイコン「トリガー」を開き、`dispatchScheduledPublishCheck`・時間主導型・1時間おきのトリガーが1本だけあることを確認する。`setupScheduledPublishTrigger`を何度実行しても1本になる。
7. 動作確認として関数 `dispatchScheduledPublishCheck` を1回「実行」し、エラーが出ないことを確認する。GitHubのActionsに「Scheduled publish check」が `workflow_dispatch` で増える。トリガーを止めるときは `removeScheduledPublishTrigger` を実行する。

時間主導トリガーは保存済みの最新コードで動くため、ウェブアプリの再デプロイは不要。GitHubトークンは既存のScript Properties `GITHUB_ACTIONS_TOKEN` を使用し、コードへ貼り付けない。
