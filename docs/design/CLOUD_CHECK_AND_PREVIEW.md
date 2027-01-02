# クラウドでの全検査・確認用URL・前の版に戻す

2027-01-02 の依頼「本番に出すまでが重い」への対応。**手元の push 前の全件検査（AGENTS.md）は変えていない。**
クラウドの結果だけで公開する運用に切り替えるときは、別に編集部の承認を取り、AGENTS.md と `.githooks/pre-push` を一緒に直す。

| 何 | どこ | いつ動く |
|---|---|---|
| 全検査（6台に分割） | `.github/workflows/full-check.yml` | main への PR、手動 |
| 確認用URL | `.github/workflows/preview.yml` / `cloudflare/preview/` | main への PR（同じリポジトリのものだけ） |
| 前の版に戻す | `.github/workflows/rollback.yml` / `scripts/rollback-worker.sh` | 手動（「戻す」と入力） |

## 全検査の分割
- `preflight.sh` の一覧がただ1つの正。クラウド用の別の一覧は作らない。
- `PREFLIGHT_SHARD=i/n` のとき、番号を順に割り当てて担当分だけ流す。詳細ページの生成だけは全台で流す。GitHub Actions の外では使えない。
- 「全検査のまとめ」（`check_preflight_shards.py`）が全台の一覧を突き合わせ、1件でも流れていない・失敗した・途中で止まったなら落とす。
- 見るのは各台ではなく「全検査のまとめ」。

## 確認用URL
- `https://pr-<番号>-techno-japan-preview.technojapan.workers.dev`。PR の「View deployment」からも開ける。
- 本番とは別の Worker。データベース・CMS・秘密の値は持たない。フェス検索だけ、本番の公開データを読む。
- 解析と登録フォームへの送信は止め、`noindex` を付ける。
- **URL を知っていれば誰でも開ける。**リポジトリも公開なので、発表前の内容は PR に入れない。

## 前の版に戻す
- GitHub の Actions →「前の版に戻す」→ Run workflow →「戻す」と入力。
- 作り直しをせず、Cloudflare に残っている1つ前の版へ切り替える。もう一度押すと、戻す前の版に入れ替わる。
- 次の Publish や公開で main の内容に上書きされる。戻したら、原因の変更を main で直す。
- データベース（D1）の中身は戻らない。
