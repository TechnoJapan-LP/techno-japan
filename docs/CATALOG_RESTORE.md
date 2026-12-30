# カタログのバックアップと切り戻し

## 配備順

1. PR 68、PR 69 の順に取り込み、D1 の migration `0004`、`0005` を順に適用する。すでに適用済みの migration は履歴で確認する。
2. `0006_catalog_revision.sql` を適用してから、このフェーズのコードと workflow を配備する。0006 はバックアップと切り替えの照合用の revision を追加する。原本は `airtable` のまま使う。
3. 切り替え前に問題が出たら、このフェーズのコードを戻す。0006 は残せる。CMS に切り替えた後に旧版へ戻す場合は、先に下記の Airtable への切り戻しを完了する。旧版の日次同期は Airtable から公開データを作る。

## CMS を原本にする日

1. Perkey の承認を得る。直近のカタログバックアップを非公開の `TechnoJapan-LP/techno-japan-backups` で確認する。Airtable の編集と Inbox への投入を、最終照合から切り替え確認まで止める。
2. Updates Inbox の `pending` / `approved` を担当者が確認し、従来の手順で処理する。未処理の提案を CMS に自動移送する処理はない。
3. 現行の Airtable の値を反映するため、必要に応じて **Airtable catalog import** を `execute` で実行して完了を確認する。
4. **Catalog source switch** を `target=cms`、`mode=dry-run` で実行する。食い違い、欠け、余分な行、Inbox の未処理、入力エラーがすべて 0 件であることを確認する。比較対象は取り込み対象の全列、CMS のメモと削除状態。D1 内で管理する版・更新時刻・更新者には Airtable の対応列がない。
5. 余分な行があれば、Airtable で消えた行も含めて担当者が照合する。既存の取り込みは追加・更新のみなので、余分な行が消えない場合は対象の扱いを決めるまで切り替えを止める。差分が解消したら dry-run をやり直す。
6. 同じ workflow を `target=cms`、`mode=execute` で実行し、`catalog_source_switched` を確認する。実行時にも全項目を照合する。続けて **D1 festival sync** の dry-run を確認し、承認した手順に沿って execute または翌日の日次同期で公開用の写しを更新する。
7. CMS を Cmd+Shift+R で再読み込みし、個人アカウントの「世界のフェス」で「編集はこの画面で行います。」が表示されることを確認する。次の定期 **DB Pipeline (Airtable)** で「CMS が原本のため省略」を確認する。

更新直後の読み直しが通信エラーになった場合は、再実行する前に `catalog_state` の現在値と `changed_by` を確認する。

## Airtable に切り戻す

1. Perkey の承認を得て、CMS の編集と提案の反映を止める。**Catalog source switch** の `target=airtable`、`mode=dry-run` で書き出し件数を確認する。
2. 同じ workflow を `mode=execute` で実行する。非公開リポジトリの `catalog-rollbacks/gha-<run id>-<attempt>/` に全変更履歴と、変更されたフェス・開催回の現在値が CSV と JSON で保存される。Git push の成功後に source を変更する。書き出し中の編集を検出して止まった場合は、編集を止めた状態で再実行する。
3. 成功ログと非公開リポジトリの記録を照合する。Airtable は自動更新されない。CMS の変更のうち残すものは、担当者が JSON と現在の Airtable を比べ、承認後に反映する。CSV では空文字と NULL が同じ空欄になるため、値の復元には JSON を使う。
4. **D1 festival sync** の dry-run で件数を確認する。次の日次同期または承認済みの execute から Airtable が公開用の写しに反映される。切り戻しの workflow 自体は公開用の写しを更新しない。

## 毎日の JSON から空の D1 に戻す

非公開リポジトリの `catalog/latest.json` または JST 日付付きの `catalog/YYYY-MM-DD.json` を使う。5表について、取得前後の revision と件数が一致し、フェスと開催回が各1件以上あるときに保存される。スプレッドシートのバックアップは別ジョブで先に保存する。

作業領域と SQL は非公開にする。以下はテスト用の空のローカル D1 で実施する手順。

```bash
umask 077
restore_dir=$(mktemp -d)
npx wrangler@4.20.0 d1 migrations apply techno-japan-db --local --persist-to "$restore_dir/d1"
python3 -B scripts/db/catalog_storage.py restore-sql \
  --input /path/to/private/catalog/latest.json --out "$restore_dir/restore.sql"
npx wrangler@4.20.0 d1 execute techno-japan-db --local \
  --persist-to "$restore_dir/d1" --file "$restore_dir/restore.sql"
```

復元後は5表の件数と、メモ、履歴の前後値、提案、原本の状態を JSON と照合する。検査は合成データを使い、空の D1 に戻した全行・全項目を照合する。revision は復元先で採番される。JSON の復元対象はカタログの5表なので、公開用の写しは復元した原本に対応する日次同期で再構築する。既存の本番 D1 を置換する場合は、対象・影響・復元時点について別途承認を得る。

## D1 Time Travel から戻す

Time Travel は D1 全体を指定時点に戻す。カタログ以外の表や migration 状態も戻るので、対象 DB と時点を確認し、承認を得てから行う。作業前の bookmark と対象時点の bookmark を `wrangler d1 time-travel info techno-japan-db`（時点を指定する場合は `--timestamp`）で控え、承認後に `wrangler d1 time-travel restore techno-japan-db --bookmark <bookmark>` を実行する。復元後は migration 履歴、`catalog_state.source`、5表と公開用テーブルの件数を確認する。誤った時点を選んだ場合は作業前の bookmark から戻せる。[Cloudflare D1 Time Travel の公式手順](https://developers.cloudflare.com/d1/reference/time-travel/)
