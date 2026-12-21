# 配信を GitHub Pages から Cloudflare へ移す（計画）

2026-11-28 ユーザー依頼「Cloudflare への移行計画を進めて」。本番を止めずに、並行配信で試してから切り替える。

## 今の状態（2026-11-28 実測）

| 項目 | 値 |
|---|---|
| 配信 | GitHub Pages（`server: GitHub.com`、全ファイル `cache-control: max-age=600`） |
| 配信する中身 | `LP/`（`LP/app` は除外）。4,363 ファイル・約 384MB。25MB を超えるファイルは 0 件 |
| デプロイ経路 | `deploy-pages.yml`（main への push）と `publish-pipeline.yml`（CMS の Publish）の 2 本。どちらも最後に `upload-pages-artifact` → `deploy-pages` |
| ドメイン | `techno-japan.media`（`LP/CNAME`）。`www` は `technojapan-lp.github.io` への CNAME |
| DNS | NS1（`dns1〜4.p06.nsone.net`）。登録事業者の DNS と思われる（要確認） |
| DNS の中身（見えている分） | A ×4（GitHub）、MX `smtp.google.com`（Google Workspace のメール）、TXT（google-site-verification・SPF）、`google._domainkey`（DKIM）、`_dmarc` |
| 404 | `LP/404.html`（GitHub Pages が自動で使う） |
| CSP | 各ページの `<meta http-equiv>` で指定 |
| URL の形 | `.html` 付き。canonical・sitemap（572 件）も `.html` 付き |

## 方式: Cloudflare Workers の静的配信（Pages ではなく）

**Cloudflare Pages は使わない。** Pages は `/festivals/rural.html` を `/festivals/rural` へ自動で転送し、止められない。
canonical・sitemap・Google ニュース・既存の被リンクが全部 `.html` 付きなので、全ページの URL が変わる。

Workers の静的配信（static assets）は `html_handling: "none"` で、今と同じ URL のまま配信できる。
Cloudflare も新規は Workers を推奨している。無料プランの上限（2 万ファイル・1 ファイル 25MB）に収まる。

設定（`wrangler.jsonc` の想定）:

```jsonc
{
  "name": "techno-japan",
  "compatibility_date": "2025-06-01",
  "main": "cloudflare/worker.js",
  "assets": {
    "directory": "./LP",
    "binding": "ASSETS",
    "html_handling": "none",
    "not_found_handling": "none"
  }
}
```

Worker は静的アセットの miss のときだけ動き、`/` や `/en/` には `index.html`、拡張子なしの詳細 URL には `.html` を補完して GitHub Pages と互換にする。
既存の `.html` URL はそのまま配信し、見つからない URL には `LP/404.html` の本文を HTTP 404 で返す。

- `LP/app` は今と同じく配信前に消す（`.assetsignore` でも可）。
- `CNAME` ファイルは Cloudflare では不要（残しても害はない）。

## 移して良くなること

1. **キャッシュをファイルごとに決められる**（`_headers`）。
   - `/vendor/*` と `/fonts/*`、および参照がすべて `?v=` 付きの LP 直下 JS/CSS: 1 年間の immutable
   - `/images/*`: 1 日のキャッシュと 7 日の stale-while-revalidate（同名差し替えに対応）
   - HTML・`data.js`・`data-hub.js`・`sw.js`・`cms.html`・JSON/XML: Workers の既定（`public, max-age=0, must-revalidate`）
   - `?v=` なしの参照が1件でもある LP 直下 JS/CSS は安全側に倒し、Workers の既定のままにする
2. **セキュリティヘッダーを本来の形で出せる**: CSP・`X-Content-Type-Options`・`Referrer-Policy`・
   `frame-ancestors`（CMS の枠埋め込み禁止を meta ではなくヘッダーで）。
3. **公開の一時失敗が減る見込み**: GitHub の「No artifacts named github-pages」系の失敗がなくなる。

## やらないこと

- URL の形を変えない（`.html` のまま）。
- 生成・Publish の仕組み（スプレッドシート → GAS → data.js → 生成）は変えない。変えるのは「最後の配信先」だけ。
- 切り替え前に GitHub Pages を止めない（戻せるように残す）。

## 段階

### 段階0: 準備（ユーザー作業）
1. Cloudflare の無料アカウントを作る。
2. API トークンを作る（テンプレート「Edit Cloudflare Workers」。アカウント ID も控える）。Workers の画面で workers.dev のサブドメインを決めておく。
3. GitHub のリポジトリ Secrets に `CLOUDFLARE_API_TOKEN` と `CLOUDFLARE_ACCOUNT_ID` を登録する。
4. ドメインの登録事業者の管理画面で、**今の DNS レコードの一覧**を控える（画面の写しで可）。
   Buttondown など、外から見えないレコードがあり得るため。

### 段階1: 並行配信（本番は GitHub Pages のまま）
- 2 本のデプロイの最後に「Cloudflare へも配る」手順を足す。Secrets が無ければ何もしない。
  GitHub Pages への配信は今のまま。失敗しても本番の配信は止めない（警告だけ）。
- 配信先は `techno-japan.<アカウント名>.workers.dev`（仮のアドレス）。

### 段階2: 仮のアドレスで確かめる
- 全 HTML の応答コード、`.html` のまま 200 になること、存在しない URL で 404.html が出ること。
- TOP・ハブ・詳細（JA/EN・PC/スマホ）の表示、検索、地図、CMS のログインと読み取り。
  - 地図（CARTO）は本番ドメイン限定のキーなので、仮アドレスでは OSM に切り替わるのが正常。
  - GAS は CMS からの呼び出しで、配信元に依存しない（確認だけ）。
- `_headers` を入れて、キャッシュとヘッダーが意図どおりかを `curl -I` で見る。
- 同じ方法で、今の本番と表示速度を並べて測る（AGENTS.md「実測」）。

### 段階3: DNS を Cloudflare へ移す（切り替え前日まで）
- Cloudflare にドメインを追加し、**全レコードを今と同じ値で**作る（A は GitHub のまま。メール関係は必ず「DNS only」）。
- 登録事業者でネームサーバーを Cloudflare に変える。この時点ではまだ GitHub Pages に向いているので、見た目は変わらない。
- 浸透後、メールの送受信（Google Workspace・Buttondown）、Search Console の所有権確認を確かめる。

### 段階4: 切り替え
1. `wrangler.jsonc` の `routes` をデプロイする。この時点では DNS が DNS only なので、配信には影響しない。
2. ゾーン設定を変更する。SSL/TLS を **Full (strict)**、**Always Use HTTPS** をオン、**Email Address Obfuscation** をオフ（HTML の ETag が消えるため）にする。Redirect Rule で `www` から apex へ 301 リダイレクトする（パス・クエリを保持）。
3. apex の A レコード4件と `www` の CNAME を **Proxied** に切り替える。
4. 段階2の確認を本番ドメインで再実施する。地図（CARTO）が本番キーで出ること、Search Console・GA に異常がないことも確認する。

### 段階5: 片付け（1〜2 週間後）
- GitHub Pages への配信手順を外す。`LP/CNAME` を外すか残すか判断。
- AGENTS.md・監視（production-sync-watchdog 等）の「GitHub Pages」前提の記述を直す。

## 戻し方
段階5以降は、先に GitHub Pages への配信を再開してから DNS を切り替える。手順は[段階5 実施記録（2026-12-18）](#段階5-実施記録2026-12-18)を参照。

## 進み具合（2026-11-30）
- 段階0〜2: 完了。`_headers` 導入済み。再訪時の HTML は「毎回確認」のまま（ユーザー判断 2026-11-30）。
- 段階3: 実施中。
  - 登録事業者は **お名前.com**、移行前の DNS は **Netlify DNS**（NS1 の `dns1〜4.p06.nsone.net`）。DNSSEC は無効（DS なし）。
  - Netlify の全13レコード（外から見えない Buttondown/Postmark 用 `pm-bounces` CNAME・`track` CNAME・`20261021120936pm._domainkey` TXT を含む）を、BIND ファイルで Cloudflare へ取り込み。全件「DNS only」。
  - Cloudflare の割当ネームサーバー（`isaac.ns.cloudflare.com` / `laylah.ns.cloudflare.com`）に直接問い合わせ、9種類すべて Netlify と一致を確認。
  - Bot Preference Sync（robots.txt の自動書き換え）はオフ。AI クローラーの方針は既定の「許可」。
  - 2026-11-30 お名前.com でネームサーバーを Cloudflare の2つへ変更（ユーザー承認のうえ）。
  - 戻し方: お名前.com のネームサーバーを `dns1〜4.p06.nsone.net` に戻す。Netlify の DNS ゾーンは**消さずに残す**（段階5まで）。
- 浸透後に確認すること: メール送受信（Google Workspace）・Buttondown の配信と計測・Search Console・GitHub Pages の証明書。

## 段階4 実施記録（2026-12-01）
- 本番切替済み: apex の A 4件と www の CNAME を Proxied に変更。配信は Cloudflare Worker（`server: cloudflare`）。
- ゾーン設定: Always Use HTTPS オン / Email Address Obfuscation オフ / Redirect Rule「www → apex 301（クエリ保持）」/ Configuration Rule「Disable RUM」（全リクエスト）。
  - **RUM（Web Analytics のビーコン）は Proxied にすると自動で HTML に差し込まれ、CSP 違反のエラーになる**ため Configuration Rule で無効化した。消さないこと。
- SSL/TLS は Automatic（Full）。Universal 証明書は Active（2027-02-28）。オリジン（GitHub）には Worker が届かせないので実質無関係。
- 未解決: HTML に ETag が付かない（JS/CSS・画像には付く）。workers.dev でも同じなので Workers 静的配信側の挙動とみられる。HTML は毎回取り直し（TOP で約27KB）。
- 戻し方: DNS の A 4件と www を DNS only に戻す（数秒）。GitHub Pages は段階5まで並行で更新継続。

## 配信順序の入れ替え（2026-12-06）
- Publish pipeline で `Deploy to GitHub Pages` が一時エラー（Deployment failed, try again later）で失敗し、後ろの Cloudflare 配信が skipped になって本番が更新されなかった（手動再実行で復旧）。
- `publish-pipeline.yml` / `deploy-pages.yml` を「Cloudflare（本番・失敗したらジョブ失敗・トークン未登録もエラー）→ GitHub Pages（continue-on-error、失敗時は警告とサマリー）」の順に変更。`_headers` は Cloudflare 配信後に消し、Pages の成果物には入れない（従来どおり）。
- 段階5で GitHub Pages の手順を外すときは、Pages の3ステップ（Setup / Upload / Deploy）と警告ステップを消す。

## 段階5 実施記録（2026-12-18）
- `deploy-pages.yml` と `publish-pipeline.yml` から GitHub Pages への配信手順（Setup / Upload / Deploy / 警告）を削除し、本番の配信先を Cloudflare Workers に一本化した。`permissions` の `pages` と `id-token`、`environment` の `github-pages` も削除した。
- `generate-meta.yml` やほかのスクリプトが名前やパスで呼び出すため、ワークフロー名「Deploy LP to GitHub Pages」とファイル名 `deploy-pages.yml` は据え置いた。
- リポジトリの Pages 設定は有効のまま。`LP/CNAME` を外すと `github.io` 側で同じ内容が別 URL に出るおそれがあるため、残した。GitHub Pages の公開内容は 2026-12-18 時点で更新が止まる。
- Netlify の DNS ゾーンの削除と、リポジトリ設定での Pages の無効化は、どちらもユーザーの判断に委ねる（未実施）。

### GitHub Pages への切り戻し
1. 段階5のコミットを revert し、`bash scripts/preflight.sh`（約30分）が全件成功してから main に push する。
2. GitHub Pages への配信成功を確認する。Cloudflare の DNS で apex の A レコード4件と `www` の CNAME を **DNS only** に戻す。

配信の再開が必要になったため、段階4のように数秒では切り戻せない。
