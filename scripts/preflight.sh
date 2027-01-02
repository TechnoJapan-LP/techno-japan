#!/usr/bin/env bash
#
# 本番へ出す前に、必ずこれを通す。
# ==================================================================
#
# ■ なぜ必要か（AUDIT §9-77）
#
#   このリポジトリは main へ push した時点で本番へ出る。
#   **push が「保存」ではなく「公開」である。**にもかかわらず、
#   検査は CI 側にしか無く、押した後に落ちる作りだった。
#
#   2026-08-07〜12 の2週間で、本番が壊れた／止まった事故が続いた。
#   ・デプロイ失敗6件（うち3件は ?v の上げ忘れ。§9-58）
#   ・EDITIONS の重複1行で Publish が丸1日失敗（§9-66）
#   ・翻訳が古い版のまま3日間動いていた（§9-72）
#   ・地図が東京しか出していなかった（§9-76）
#
#   検査そのものは23本あった。**まとめて回す手段が無かっただけ。**
#   「テストしてから本番へ出す」を、覚えておく約束ではなく
#   **1つのコマンド**にする。
#
# ■ 使い方
#
#     bash scripts/preflight.sh          # 全部（ブラウザ検査を含む / 数分）
#     bash scripts/preflight.sh --fast   # ブラウザ検査を飛ばす（下書き確認用）
#
#   **--fast で通っても本番へ出してはいけない。**
#   実際に描画しないと分からない不具合が繰り返し起きている
#   （入力欄の重なり §9-63 / 地図の初期化 §9-76）。
#
# ■ ここを通っても、まだ足りないもの
#
#   ・CMS の画面を実際に操作する確認（認証が要るため自動化していない）
#   ・GAS を貼り替えたときの再デプロイ
#   これらは reports/handoff.md に「未確認」と明記すること。
# ==================================================================

set -uo pipefail
cd "$(dirname "$0")/.."

source scripts/lib/preflight-lock.sh || exit 1
trap preflight_lock_release EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
preflight_lock_acquire || exit 1

CHECK_TIMEOUT="${PREFLIGHT_CHECK_TIMEOUT:-240}"
source scripts/lib/preflight_runner.sh

cleanup() {
  kill_headless_children
  bash scripts/clean_headless_profiles.sh || true
  preflight_lock_release
}
trap cleanup EXIT

FAST=0
[ "${1:-}" = "--fast" ] && FAST=1

pass=0; fail=0; skipped=0
failed_names=()
timeout_retry_names=()

shard_setup_ || exit 1
if [ "$shard_count" -gt 0 ] && [ "$FAST" -eq 1 ]; then
  echo "分割と --fast は一緒に使えません" >&2; exit 1
fi

skip() {
  printf '  %-46s' "$1"; echo "− 省略（--fast）"; skipped=$((skipped+1))
}

echo "════════════════════════════════════════════════════════════════"
echo " 本番へ出す前の確認"
echo "════════════════════════════════════════════════════════════════"

echo
echo "▸ 生成物とデータ"
run "参照画像の実在"                    node scripts/check_missing_images.mjs
run "フェスの国コード"                  node scripts/check_country.mjs
run "詳細ページを生成できる"            node scripts/build-detail-pages.mjs
run "ビルドの冪等性"                    node scripts/check_build_idempotent.mjs
run "記事見出しのphrase breaks"          node scripts/test_phrase_breaks.mjs
run "記事見出しレベル正規化"              node scripts/test_article_heading_levels.mjs
run "記事見出しの順序"                    python3 scripts/check_article_heading_order.py
run "回帰のしきい値"                    python3 scripts/check_regressions.py
run "詳細ページの内容がSPA廃止前から減っていない" python3 scripts/audit_spa_vs_static.py --after
run "LINEUPの表示数がソースと一致"      node scripts/check_festival_lineup_render.mjs
run "LINEUP先頭 ? の除去"               node scripts/check_lineup_question_marks.mjs
run "記事データの整合性"                node scripts/check_article_data_integrity.mjs
run "記事公開条件（Node/Python/CMS）"      node scripts/test_article_visibility.mjs
run "予約公開起動判定"                    node scripts/test_scheduled_publish.mjs
run "記事本文画像の対応表と置換"        node scripts/check_article_body_images.mjs
run "記事イベントショートコード"        node scripts/check_article_shortcodes.mjs
run "記事の自動リンクと更新日"            node scripts/check_article_links.mjs
run "記事・フェスの回遊"                  node scripts/check_story_links.mjs
run "記事の開催回と出演者の自動紐づけ"    node scripts/test_article_edition.mjs
run "記事の主役・関連フェス欄"            node scripts/check_article_festival_roles.mjs
run "記事シェア画像"                    node scripts/check_article_share_card.mjs
run "記事とアーティスト・会場の明示リンク" node scripts/check_article_entity_links.mjs
run "内部リンクが生きている"            python3 scripts/check_internal_links.py
run "404 の元になるリンクが無い"           node scripts/check_404_sources.mjs
run "位置へ飛ぶリンクの行き先がある"      node scripts/check_anchor_targets.mjs   # 2026-12: href="#x"・"ページ#x" の id があるか（上の検査は # から後ろを見ない）
run "日本語・英語トップURL"              python3 scripts/check_top_links.py
run "構造化データと AI 向けファイル"       node scripts/check_jsonld.mjs
run "タイトル長と終了年"                  node scripts/check_titles.mjs
run "アーティスト詳細ページ"              node scripts/check_artist_pages.mjs
run "アーティスト⇄会場リンク"              node scripts/check_artist_venue_links.mjs
run "CMS の Image Position が届く"      node scripts/check_image_position.mjs
run "ヘッダー・フッターのロゴ"      node scripts/check_header_logo.mjs
run "共通ヘッダー・メニュー・フッター" python3 scripts/check_shared_chrome.py
run "Google 優先ソース導線"           node scripts/check_preferred_source.mjs
run "ハブのSEO・計測ヘッダー"          python3 scripts/check_hub_head.py
run "分け方の表と絞り込みの URL"        node scripts/check_taxonomy_mirror.mjs   # 2026-12 ユニット4: magazine.js と台本の表が同じ・sitemap に ? 無し
run "About の運営の区画"              node scripts/check_about_team.mjs        # 2026-12 ユニット5: 運営の中身・h1・題・エムダッシュ無し
run "SNS シェア画像"                    node scripts/check_og_image.mjs
run "大きい画像の配信"                  node scripts/check_image_delivery.mjs
run "画像の軽量版"                      python3 scripts/check_image_derivatives.py
run "記事メイン画像の切り抜き"           python3 scripts/check_article_hero_derivatives.py
run "記事フィードと関連記事"              node scripts/check_feeds.mjs
run "NEWS速報の表示回帰"                  node scripts/check_news_flash.mjs
run "ハブ用データの整合"                  node scripts/check_data_hub.mjs
run "LINEUP ACT_LABELの解決"             node scripts/check_lineup_label_resolution.mjs
run "LINEUP 非公開アーティストの参照判定" node scripts/check_lineup_draft_refs.mjs
run "フェス PROGRAMS 共有レンダラー"       node scripts/check_festival_programs.mjs
run "EDITIONS欠落フェスの公開補完"        node scripts/check_fetch_data_editions.mjs
run "次回開催の提案と反映（模擬GAS）"       node scripts/test_edition_proposals.mjs
run "Airtable 提案反映と開催回の変換"      python3 -B scripts/test_airtable_pipeline.py
run "D1 読み取りコピー SQL"                 python3 -B scripts/test_d1_sync.py
run "世界のフェスの取り込み照合"         python3 -B scripts/test_catalog_import.py
run "カタログの日次同期・切り替え・バックアップ復元" python3 -B scripts/test_catalog_switch.py
run "世界のフェス CMS API・編集・復元・提案"               node scripts/check_cms_catalog.mjs
run "開催回フライヤー選択"                  node scripts/test_pick_flyer.mjs
run "preflight runner 自己テスト"             bash scripts/test_preflight_runner.sh
run "全検査の分割（クラウド用）"             bash scripts/test_preflight_shards.sh
run "長い検査の分割"                     node scripts/test_check_parts.mjs
run "確認用URLが本番に触れない"             node scripts/check_preview_worker.mjs
run "preflight の同時実行ロック" bash scripts/check_preflight_lock.sh

echo
echo "▸ キャッシュと配信"
run "?v の上げ忘れが無い"               python3 scripts/check_asset_versions.py
run "生成側に ?v のべた書きが無い"      python3 scripts/check_no_hardcoded_versions.py
run "Service Worker の経路"             node scripts/check_sw_routing.mjs
run "Cloudflare Worker の経路"          node scripts/check_cloudflare_worker.mjs
run "世界フェス検索 API"                node scripts/check_festivals_api.mjs
run "世界フェス検索 日次チェック"         node scripts/check_festival_health.mjs
run "世界フェス検索 画像"               node scripts/check_festival_images.mjs
run "Cloudflare のヘッダー"             node scripts/check_cloudflare_headers.mjs
run "CSS / JS の参照先が実在する"       python3 scripts/check_asset_paths.py
run "APPLY Google Form 対応"            node scripts/check_apply_form.mjs
run "WRITER応募フォーム"                node scripts/check_writer_form.mjs

echo
echo "▸ CMS"
run "CMSボタン・一覧ラベルとレスポンシブ表示" node scripts/check_cms_labels.mjs
run "CMSモバイル引き出しメニュー"       node scripts/check_cms_mobile_menu.mjs
run "開催回（EDITIONS）"                node scripts/check_cms_editions.mjs
run "FESTIVALS name_ja の保持と生成"     node scripts/check_cms_name_ja.mjs
run "VENUES追加8列の保持と生成"          node scripts/check_cms_venue_access.mjs
run "CMS会場フォームの順序と区切り"       node scripts/check_cms_venue_form_layout.mjs
run "CMSフェスフォームの順序と区切り"       node scripts/check_cms_festival_form_layout.mjs
run "CMS過去回追加の実ブラウザ操作"          node scripts/check_cms_past_edition_browser.mjs
run "CMSアーティストフォームの順序と区切り"   node scripts/check_cms_artist_form_layout.mjs
run "CMSイベントフォームの順序と区切り"       node scripts/check_cms_event_form_layout.mjs
run "CMS記事フォームの順序と区切り"       node scripts/check_cms_article_form_layout.mjs
run "CMS書き手フォームの順序と区切り"       node scripts/check_cms_author_form_layout.mjs
run "VENUES meta description容量ガード"    node scripts/check_venue_meta_description.mjs
run "CMS SOUND / GALLERY"                node scripts/check_cms_sound_gallery.mjs
run "CMS の日付が時間帯でずれない"          node scripts/check_cms_date_timezone.mjs
run "CMSの削除の連鎖"                    node scripts/check_cms_delete.mjs
run "CMS ジャンルの往復"                 node scripts/check_cms_genre_roundtrip.mjs
run "著者の候補表示"                    node scripts/check_cms_authors.mjs
run "CMS 関連アーティストの一括入力"     node scripts/check_cms_artist_bulk.mjs
run "認証切れの自動復帰"                node scripts/check_cms_auth_retry.mjs
run "LINEUP の入力"                     node scripts/check_cms_lineup.mjs
run "PROGRAMS の入力・同期"              node scripts/check_cms_programs.mjs
run "座標の取得"                        node scripts/check_cms_geocode.mjs
run "AI が本文を読む前に確定させる"     node scripts/check_cms_ai_body.mjs
run "Publish 前の関門"                  node scripts/check_cms_publish_guard.mjs
run "GAS VENUES列パッチ"                 node scripts/check_gas_venue_columns.mjs
run "予約記事の自動 published 切替"        node scripts/check_gas_scheduled_status.mjs
run "データの取得経路"                  node scripts/check_cms_fetch_path.mjs
run "プレビューが実ページと同じ枠"    node scripts/check_cms_preview_frame.mjs
run "CMSアーティスト本番表示プレビュー" node scripts/check_cms_artist_preview.mjs
run "CMSフェス・会場本番表示プレビュー" node scripts/check_cms_detail_preview.mjs
run "記事フォームの状態保持"            python3 scripts/check_cms_article_state.py
run "CMS同時編集の上書き防止"            node scripts/check_cms_edit_conflict.mjs
run "CMS同時編集の実ブラウザprobe"        node scripts/check_cms_edit_conflict_browser.mjs
run "CMSメンバーの実ブラウザ操作"          node scripts/check_cms_members_real.mjs
run "CMSの案内文が日本語"                   node scripts/check_cms_ja_messages.mjs
run "CMS共有ごみ箱の実ブラウザ操作"        node scripts/check_cms_trash_real.mjs
run "GAS認証・メンバー・上書き防止"        node scripts/check_gas_auth_users.mjs
run "GAS共有ごみ箱"                        node scripts/check_gas_trash.mjs
run "GAS Publishの自動やり直し"           node scripts/check_gas_publish_retry.mjs
run "CMSメンバーUI・ログインprobe"         node scripts/check_cms_members_browser.mjs
run "CMS公開待ちの変更"                    node scripts/check_cms_pending_changes.mjs
run "CMS公開待ちの変更（実ブラウザ）"         node scripts/check_cms_pending_changes_real.mjs
run "CMS最近の変更"                          node scripts/check_cms_recent_changes.mjs
run "CMS最近の変更の実ブラウザ操作"           node scripts/check_cms_recent_changes_real.mjs

echo
echo "▸ GAS"
run "AI ハンドラ"                       node scripts/check_gas_ai.mjs
run "速報下書きの文体ガイド"             node scripts/check_news_draft_style.mjs
run "リポジトリと GAS 実物の一致"       node scripts/check_gas_sync.mjs

echo
echo "▸ CI 自身"
run "詰まり外しの判断"                  node scripts/check_unstick_queue.mjs
run "画像同期の再試行"                  python3 scripts/check_sync_retry.py
run "本番同期監視の自己テスト"            node scripts/check_production_sync.mjs --self-test

echo
echo "▸ 実際に描画して見るもの"
if [ "$FAST" = "1" ]; then
  skip "ハブページが JS 込みで描ける"
  skip "世界フェス検索の実ブラウザ操作"
  skip "世界のフェス CMS の認証・閲覧・編集・提案を実ブラウザで操作"
  skip "CMS フォームの重なり"
  skip "CMS動画・音源の埋め込み"
  skip "地図が全国の会場を出す"
  skip "会場一覧の地図が全都市を出す"
  skip "モバイルの言語切替"
else
  # 実測で単独でも209秒、preflight全体では240秒を超えたため。検査の中身は変えない。
  wait_for_low_load_
  run_timeout 480 "ハブページが JS 込みで描ける"    python3 scripts/check_hub_pages.py --budget 15000
  run "全ページのスクロール"            node scripts/check_page_scroll.mjs
  run "世界フェス検索の実ブラウザ操作"    node scripts/check_festival_finder.mjs
  run "世界のフェス CMS の認証・閲覧・編集・提案を実ブラウザで操作" node scripts/check_cms_world_browser.mjs
  for part in 1 2 3 4; do
    run_timeout 600 "読み込み中のずれ（CLS ${part}/4）" node scripts/check_hub_cls.mjs --part="${part}/4"
  done
  run_timeout 600 "EN画面の可視日本語"       node scripts/check_en_visible_japanese.mjs
  run "CMS フォームの重なり"            node scripts/check_cms_layout.mjs
  run "CMS 集中モード"                  node scripts/check_cms_focus_mode.mjs
  run "CMS 記事画像レイアウト"           node scripts/check_cms_image_layouts.mjs
  run "CMS本文画像の設定パネル（簡潔表示）" node scripts/check_cms_image_tools_compact.mjs
  run "CMS記事イベントカードの場所・必須欄・保存"      node scripts/check_cms_article_event_dialog.mjs
  run "CMS動画・音源の埋め込み"  node scripts/check_cms_embed_real.mjs
  run "VENUES 種別フィルタ"              node scripts/check_venue_type_filters.mjs
run "VENUES 詳細ページ"                 node scripts/check_venue_details.mjs
run "アーティストのBOOKING欄"             node scripts/check_artist_booking.mjs
run "VENUES 公開出力の営業時間・料金除外" node scripts/check_venue_public_hours_charge.mjs
run "NEWS速報の検証ヘルパー"            node scripts/check_news_flash_helpers.mjs
run "CMS Instagram画像"                 node scripts/check_cms_instagram_image.mjs
run "CMS Lineupリンク確認"              node scripts/check_cms_lineup_link_preview.mjs
run "VENUES CMSエクスポート"             python3 scripts/check_venue_export_cms.py
run "ARTICLE本番表示プレビュー"          node scripts/check_cms_article_generated_preview.mjs
  run "ARTICLEプレビュー書き出し"           node scripts/check_cms_article_preview_export.mjs
  run "記事シェアボタンの描画サイズ"          node scripts/check_article_share.mjs
  run_timeout 120 "記事見出しの折り返し"        node scripts/check_article_heading_breaks.mjs
  run_timeout 120 "TOP THIS WEEK"             node scripts/check_top_this_week.mjs
run "TOP の件数表示が無いこと"                    node scripts/check_top_artists.mjs
  run "TOP 最初の画面"                    node scripts/check_top_intro.mjs   # 2026-12 演出をやめたので名前を変えた（前は「TOP オープニング」）
  run "フェス詳細の行動計測"                node scripts/check_festival_tracking.mjs
  run "記事詳細の行動計測"                  node scripts/check_article_tracking.mjs
  run "地図が全国の会場を出す"          node scripts/check_map_nationwide.mjs
  run "会場一覧の地図が全都市を出す"    node scripts/check_venue_maps.mjs
  # 2026-12 ユニット4: 一覧の分け方（記事の種類・地域・時期）。日付を固定して、0件のボタンを出さない・全部0件の時の1行も見る
  run_timeout 180 "一覧の分け方（種類・地域・時期）" node scripts/check_hub_filters.mjs
  run "フェス詳細ACCESS地図"            node scripts/check_festival_access_map.mjs
  [ -f scripts/check_mobile_language_toggles.mjs ] \
    && run "モバイルの言語切替"         node scripts/check_mobile_language_toggles.mjs
  [ -f scripts/check_article_image_fit.mjs ] \
    && run "記事本文の画像が本文の列に収まる" node scripts/check_article_image_fit.mjs
  [ -f scripts/check_search_modal.mjs ] \
    && run "モバイル検索モーダル"         node scripts/check_search_modal.mjs
  [ -f scripts/check_safe_area_header.mjs ] \
    && run "safe-area ヘッダー"            node scripts/check_safe_area_header.mjs
  # 上のメニュー（日英とも英語だけの1段。2026-12-23 に2段から変えた）がロゴと重ならず1行に収まるか、マウスの印が白の引き算か
  run_timeout 300 "上のメニューの収まり"       node scripts/check_nav_fit.mjs
  # 編集部の決定（2026-12-23）: 日本語ページの案内（メニュー・見出し・札・絞り込み・ボタン）が英語だけか。全種類のページ × 幅2。実測 約2分
  run_timeout 420 "日本語ページの案内は英語だけ"  node scripts/check_ja_nav_english.mjs
  # 2026-12 ユニット6: ツアーのページ。受付の栓（準備中）・日程の出し分け（日付を固定）・禁止語・フォーム（送らずに確かめる）
  run_timeout 300 "ツアーのページ"             node scripts/check_tour_page.mjs
  # 2026-12 読みやすさ改修: 全種類のページ × 幅2（1366・390）で、黒い地の文字の比（4.5 / 大きい字 3）、明るい面の残り、線の背景（.tj-bg）と
  # 12px 未満の文字を数える。ボタンなどを乗せた時・押した時・選んだ時の色と、赤い面も見る。1回 約4分（実測 241秒）。重いので FAST では省き、時間切れは 600 秒にした。
  for part in 1 2 3; do
    run_timeout 600 "文字と地の色の比（全ページ ${part}/3）" node scripts/check_contrast_theme.mjs --part="${part}/3"
  done
fi

echo
echo "════════════════════════════════════════════════════════════════"
if [ "$fail" -gt 0 ]; then
  echo " ❌ ${fail}件 失敗（成功 ${pass} / 省略 ${skipped}）"
  echo
  echo " 落ちたもの:"
  for n in "${failed_names[@]}"; do echo "   ・$n"; done
  if [ "${#timeout_retry_names[@]}" -gt 0 ]; then
    echo
    echo " ⚠️ 時間切れ後の再試行で通ったもの:"
    for n in "${timeout_retry_names[@]}"; do echo "   ・$n"; done
  fi
  echo
  echo " **本番へ出さないこと。**直してから、もう一度これを通す。"
  echo "════════════════════════════════════════════════════════════════"
  exit 1
fi

if [ "${#timeout_retry_names[@]}" -gt 0 ]; then
  echo " ⚠️ 時間切れ後の再試行で通ったもの:"
  for n in "${timeout_retry_names[@]}"; do echo "   ・$n"; done
  echo
fi

if [ "$shard_count" -gt 0 ]; then
  echo " 分割 ${shard_index}/${shard_count}: 担当の ${pass}件 成功（ほかの台の担当 ${other_shards}件）"
  echo " **これだけでは全件ではない。**全台の突き合わせは「全検査のまとめ」で見る。"
  echo "════════════════════════════════════════════════════════════════"
  exit 0
fi

if [ "$skipped" -gt 0 ]; then
  echo " ⚠️  ${pass}件 成功・${skipped}件 省略"
  echo
  echo " **--fast は下書き確認用。このまま本番へ出してはいけない。**"
  echo " 出す前に、省略なしで通すこと:  bash scripts/preflight.sh"
  echo "════════════════════════════════════════════════════════════════"
  exit 0
fi

echo " ✅ 全${pass}件 成功"
echo
echo " 残っている確認（自動化できないもの）:"
echo "   ・CMS を実際に操作したか（入力→保存→再表示）"
echo "   ・GAS を触ったなら再デプロイしたか"
echo "   → 未確認なら reports/handoff.md に「未確認」と明記する"
echo
# Publish 経路は7回壊れ、うち3回は直前の修正が引き金だった（§9-81）。
# モックの検査が全部緑でも壊れていたので、変更を検出したら実機確認を促す。
if git diff --name-only origin/main 2>/dev/null | grep -qE "LP/cms\.js|scripts/gas-update/"; then
  echo "════════════════════════════════════════════════════════════════"
  echo " ⚠️  Publish の経路（cms.js / GAS）に変更があります"
  echo
  echo " **モックの検査が全部緑でも、実機では壊れていたことが3回あります。**"
  echo " （§9-67 → §9-69 / §9-80 と、修正が次の失敗を呼んだ）"
  echo
  echo " 完了と呼ぶ前に:"
  echo "   1. CMS で実際に Publish Now を1回押す"
  echo "   2. 'cms: publish data.js' のコミットが増えたことを確認する"
  echo "   3. 未確認なら handoff に「実機未確認」と明記する"
fi
echo "════════════════════════════════════════════════════════════════"
