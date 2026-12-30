# 世界のフェスに調査結果を提案する

調査結果は `POST /api/cms/proposals` で登録する。登録時点ではフェスや開催回は変わらない。個人アカウントの編集者と管理者、および調査用の鍵で登録できる。管理者は CMS の「世界のフェス」→「提案」で内容と出典を確認して承認または却下する。原本が Airtable の間は提案の登録と閲覧が可能で、承認と却下は停止する。

## 調査用の鍵

Worker のシークレット `CMS_AGENT_TOKEN` に設定された値を使う。送信側は承認されたシークレット保管先から実行時に読み込み、`Authorization: Bearer <鍵>` ヘッダーで送信する。リポジトリ、提案本文、コマンド履歴、ログには鍵を置かない。鍵で使えるのは CMS カタログの読み取りと提案の登録。CMS のブラウザ操作では同一オリジンのセッション Cookie を使う。

## 送信例

本文は JSON、`Content-Type: application/json` を指定する。本文の上限は 64 KiB、1回に最大50件。以下のフェス・開催回・URLは作り物。

```json
{
  "batch_title": "架空フェスの開催情報",
  "items": [
    {
      "entity": "festival",
      "entity_id": "example-fictional-fest",
      "action": "create",
      "set": {"name": "Example Fictional Fest", "country": "JP", "city": "Tokyo"},
      "source_url": "https://example.test/festival",
      "confidence": "high",
      "note": "公式サイトを確認"
    },
    {
      "entity": "edition",
      "entity_id": "example-fictional-fest-2030",
      "action": "create",
      "set": {
        "date_start": "2030-10-12",
        "date_precision": "day",
        "event_status": "scheduled",
        "country": "JP",
        "city": "Tokyo"
      },
      "source_url": "https://example.test/festival/2030",
      "confidence": "medium"
    }
  ]
}
```

- `entity` は `festival` または `edition`。新規は `create`、変更は `update`、論理削除は `delete` を使う。削除の `set` は空のオブジェクトにする。復元は CMS の履歴から行う。
- `update` の `set` には変更する項目だけを入れる。値を消すには `null` を使う。入力規則は直接編集と共通。開催回の ID はフェス ID と年から作り、同年の2回目以降は末尾に `-2` などを付ける。フェスと開催回を同時に承認すると、サーバーはフェスを先に反映する。
- `source_url` は各件必須で、HTTP または HTTPS を使う。確度は `low`、`medium`、`high` のいずれか。確度、メモ、`base_version` は省略できる。版を省略したときは、登録時の版を記録する。
- 1件にでもエラーがあれば、そのまとまりを登録しない。同じ対象・操作・正規化済みの変更内容が確認待ちなら既存の提案を残す。応答の `created` は新規提案 ID の配列、`duplicates` は既存と重複した件数。

## 閲覧と承認

`GET /api/cms/proposals?status=pending` は提案をまとまりごとに返す。項目の値を登録時と現在の両方で確認できる。現行の版が変わっても対象項目の値が同じなら承認できる。

`POST /api/cms/proposals/decide` は個人アカウントの管理者専用。1回に最大50件を指定する。CMS 画面では親フェスの新規追加を先に並べて10件ずつ送る。各件の結果は `results` に入力順で返る。

```json
{"decisions":[{"proposal_id":"00000000-0000-4000-8000-000000000001","decision":"approve"}]}
```

競合した提案は確認待ちに残り、画面に現在・提案・提案時の値が出る。「提案の値にする」は画面に表示した現在の版を `confirmed_version` として送る。その間に版が変われば再度競合になる。「今のままにする」は提案を却下する。新規 ID が既に存在する場合や対象が削除済みの場合は、既存の値を保持できる。

## 主なエラー

| 応答 | 意味 |
| --- | --- |
| `400 invalid_batch` / `invalid_decisions` | 配列の形、件数、件名などを確認する |
| `401 unauthorized` | セッションまたは調査用の鍵を確認する |
| `403 invalid_origin` / `personal_account_required` / `admin_required` | CMS のオリジン、個人アカウント、操作権限を確認する |
| `409 editing_disabled` | 現在の原本が CMS ではない |
| `409` 相当の個別結果 `conflict` / `already_decided` | 値が競合したか、その提案はすでに処理済み |
| `413 body_too_large` / `415 invalid_content_type` | 64 KiB 以下の JSON として送る |
| `422 invalid_items` | `items` に失敗した件の0始まりの `index` と理由が入る。版を明示して古かった場合は `version_conflict` |
| `not_found` / `lp_owned` / `already_exists` | 対象や親フェスが見つからない、サイト掲載分が管理している、または ID が存在する |
| `503 catalog_unavailable` | 提案一覧と処理結果を確認してから再試行する |

## 配信順と切り戻し

先に D1 へ `0005_catalog_proposal_snapshots.sql` を適用してから Worker と CMS を配信する。0005 は提案の記録用の列と索引を追加する。配信時の原本は `airtable` のままとする。切り戻す場合は以前の Worker と CMS アセットを再配信し、0005 の列と提案データは保存する。
