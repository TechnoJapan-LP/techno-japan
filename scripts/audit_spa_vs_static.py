#!/usr/bin/env python3
"""
SPA 詳細ビューと静的詳細ページの出力差分を全エンティティで実測する。

なぜ必要か:
  カードのリンクは href に静的ページを持つが onclick で preventDefault() し、
  location.hash を書き換えて SPA の詳細ビューへ遷移する（festivals.html:1016 他）。
  そのため JS が有効な通常のユーザーは静的詳細ページに到達しない。
  静的ページにだけ実装された内容（FAQ・開催ヒストリー・performer・Instagram 等）は
  クローラーには届くが、人間のユーザーには見えていない。

  2026-08-01 に「SPA と静的の差分は対応不要」と判断したが、その前提は
  「静的ページが正規 URL でクローラーに届く」ことだけを見ており、
  「ユーザーがどちらを見るか」を確認していなかった。詳細は AUDIT §9-20。

何を測るか:
  エンティティごとに、SPA 詳細ビュー（headless Chrome で実描画）と
  静的詳細ページ（生成物をそのまま読む）から同じ特徴量を取り、差分を出す。
  SPA 廃止の前後で同じコマンドを流せば、解消したかを機械的に確認できる。

使い方:
  python3 scripts/audit_spa_vs_static.py                  # 全件
  python3 scripts/audit_spa_vs_static.py --limit 5        # 動作確認
  python3 scripts/audit_spa_vs_static.py --section festival
  → reports/spa-vs-static.md と reports/spa-vs-static.csv を出力
"""

import argparse
import csv
import glob
import http.server
import json
import re
import subprocess
import sys
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from article_visibility import build_now, is_article_live

ROOT = Path(__file__).resolve().parent.parent
LP = ROOT / "LP"
REPORTS = ROOT / "reports"

CHROME_CANDIDATES = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "google-chrome", "chromium", "chromium-browser",
]


def find_chrome():
    for c in CHROME_CANDIDATES:
        if Path(c).exists():
            return c
        w = subprocess.run(["which", c], capture_output=True, text=True)
        if w.returncode == 0:
            return w.stdout.strip()
    return None


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


class _Quiet:
    """Chrome は描画完了後に接続を切るので BrokenPipe が大量に出る。実害は無いので黙らせる。"""
    def handle_error(self, request, client_address):
        pass


class Server(_Quiet, threading.Thread):
    """LP/ を配信する。ThreadingHTTPServer でないと Chrome の並行取得で詰まる
    （scripts/check_hub_pages.py と同じ理由）。"""

    def __init__(self, root, port=0):
        super().__init__(daemon=True)
        handler = lambda *a, **k: QuietHandler(*a, directory=str(root), **k)
        http.server.ThreadingHTTPServer.allow_reuse_address = True
        self.httpd = http.server.ThreadingHTTPServer(("127.0.0.1", port), handler)
        self.httpd.daemon_threads = True
        self.port = self.httpd.server_address[1]

    def run(self):
        self.httpd.serve_forever()

    def stop(self):
        self.httpd.shutdown()
        self.httpd.server_close()


def render(chrome, url, budget_ms=6000):
    """--user-data-dir は渡さない（空プロファイルだと macOS で戻ってこない）。

    このため全インスタンスが既定プロファイルを共有する。並列度を上げると
    プロファイルの奪い合いで描画に失敗する個体が出る（--workers 6 で 87件中
    5〜87件が空になった）。既定は逐次(--workers 1)。速度より再現性を取る。
    分離プロファイル（--user-data-dir に First Run を置く / --headless=new）も
    試したが、いずれも 45 秒で戻らずタイムアウトした。
    """
    try:
        p = subprocess.run(
            [chrome, "--headless", "--disable-gpu", "--no-sandbox",
             "--no-first-run", "--disable-extensions", "--disable-dev-shm-usage",
             f"--virtual-time-budget={budget_ms}", "--dump-dom", url],
            capture_output=True, text=True, timeout=120,
        )
    except subprocess.TimeoutExpired:
        return ""
    return p.stdout


# ---------------------------------------------------------------- HTML 抽出

def extract_element(html, element_id):
    """id で指定した要素の中身を返す。

    閉じタグの並びを境界にしない（AGENTS.md / AUDIT §9-16）。開始タグから
    タグ名を取り、同名タグの入れ子を数えて対応する閉じタグを探す。
    `</div>` を最初に見つけた位置で切ると入れ子で途中終了する（実際に踏んだ）。
    """
    m = re.search(r'<(\w+)([^>]*\bid="' + re.escape(element_id) + r'")[^>]*>', html)
    if not m:
        return ""
    tag = m.group(1)
    i = m.end()
    depth = 1
    pat = re.compile(rf'</?{tag}\b', re.I)
    while depth:
        n = pat.search(html, i)
        if not n:
            return html[m.end():]
        depth += -1 if html[n.start():n.start() + 2 + len(tag)].startswith('</') else 1
        i = n.end()
    return html[m.end():i - len(tag) - 3]


SCRIPT_RE = re.compile(r"<script\b.*?</script>", re.S)


def strip_scripts(html):
    return SCRIPT_RE.sub("", html)


def heading_chunk(html, label):
    """<h2>…label… から次の <h2 までを返す。見出しが無ければ空。
    2026-12 読みやすさ改修で仕様変更。前は <h2> の直後の文字だけを見ていた。日本語ページの区画の見出しは
    <h2><span class="sec-ja">出演</span> <span class="sec-en">LINEUP</span></h2> の形になったので、
    頭の <span class="sec-ja"> を1つ読み飛ばす。数える物と基準の数は変えていない。"""
    m = re.search(r'<h2[^>]*>\s*(?:<span class="sec-ja">)?' + re.escape(label), html)
    if not m:
        return ""
    nxt = re.search(r'<h2\b', html[m.end():])
    return html[m.end(): m.end() + nxt.start()] if nxt else html[m.end():]


def heading_chunk_contains(html, substr):
    """見出しテキストに substr を含む <h2> の章を返す。「Tokyoの他のフェス」の
    ように都市名が前置される見出し用。"""
    for m in re.finditer(r'<h2\b[^>]*>(.{0,60}?)</h2>', html, re.S):
        if substr in re.sub(r'<[^>]+>', '', m.group(1)):
            nxt = re.search(r'<h2\b', html[m.end():])
            return html[m.end(): m.end() + nxt.start()] if nxt else html[m.end():]
    return ""


def heading_exists(html, label, contains=False):
    """h2 の表示テキストで見出しの存在を調べる。"""
    for m in re.finditer(r'<h2\b[^>]*>([\s\S]*?)</h2>', html, re.I):
        text = re.sub(r'<[^>]+>', '', m.group(1)).strip()
        if (label in text) if contains else text.startswith(label):
            return True
    return False


def count_class(html, cls):
    return len(re.findall(r'class="(?:[^"]*\s)?' + re.escape(cls) + r'(?=[\s"])', html))


# ---------------------------------------------------------------- 特徴量

def festival_features(spa, static):
    """SPA 側と静的側それぞれから同じ意味の特徴量を取る。マークアップは
    別実装なので、側ごとに別のセレクタを使う（同じ数字の意味は揃える）。"""
    # 2026-10-27 の v2 で見出しが変わり、0件と誤集計していた（2026-11-19 修正）。
    st_lineup = heading_chunk(static, "Lineup") or heading_chunk(static, "LINE UP") or heading_chunk(static, "出演")
    # V2 は単一開催回を冗長な表にせず、ヒーローの <time> で表示する。
    # 複数開催回は従来どおりタイムライン表の行を数える。
    st_ed = heading_chunk(static, "Editions") or heading_chunk(static, "開催の記録") or heading_chunk(static, "開催ヒストリー")
    return {
        "lineup": (count_class(spa, "detail-lineup-item"), count_class(st_lineup, "lineup-item")),
        "editions": (
            count_class(spa, "edition-row"),
            count_class(st_ed, "festival-edition-row")
            or count_class(st_ed, "edition-date")
            or count_class(static, "detail-date"),
        ),
        # 開催ヒストリー内の過去ラインナップ。静的にしか無い（festival-lineups）。
        "past_lineup": (count_class(spa, "edition-artist"),
                        count_class(st_ed, "lineup-item")),
        # FAQ は静的が <dl><dt>、SPA は未実装。
        "faq_qa": (count_class(spa, "faq-item"),
                   len(re.findall(r'<(?:dt|summary)\b', heading_chunk(static, "よくある質問")))),
        # V2 pages use the editorial DESC in the hero and retain the generated
        # summary only as a fallback when DESC is empty. Both fulfil the same
        # visible lead-text role that this metric protects.
        "summary": (
            count_class(spa, "festival-summary"),
            count_class(static, "festival-summary")
            + count_class(static, "festival-description-inline"),
        ),
        "instagram": (spa.count("instagram.com"), static.count("instagram.com")),
        "official_link": (len(re.findall(r'class="[^"]*detail-official', spa)),
                          count_class(static, "festival-official-link")
                          or len(re.findall(r'OFFICIAL SITE|OFFICIAL', static))),
        "artist_links": (len(re.findall(r'href="artists\.html#artist/', spa)),
                         len(re.findall(r'href="/?artists/[^"]+\.html"', static))),
        # 旧SPAは buildRelatedFestivals() が実行時に related-card を生成する。
        # ここを0固定にして「SPAには回遊が無い」と誤判定していたため、描画DOMを実測する。
        "related": (count_class(spa, "related-card"),
                    count_class(heading_chunk(static, "More festivals"), "related-card")
                    or count_class(heading_chunk(static, "ほかのフェス"), "related-card")
                    or count_class(heading_chunk_contains(static, "他のフェス"), "lineup-item")
                    or count_class(heading_chunk(static, "RELATED FESTIVALS"), "related-card")),
    }


def artist_features(spa, static):
    st_appearances = heading_chunk(static, "Appearances") or heading_chunk(static, "出演の記録") or heading_chunk(static, "出演フェス")
    return {
        "appearances": (len(re.findall(r'href="festivals\.html#festival/', spa)),
                        len(re.findall(r'href="/?festivals/[^"]+\.html"',
                                       st_appearances))),
        # 本文の有無は専用マーカーで見る。コンテナ全体の文字数で判定すると
        # 名前・リンク等の定型テキストを本文と誤認する（SPA が全件 bio あり扱いになった）。
        "bio": (1 if re.search(r'class="[^"]*artist-detail-bio[^"]*"[^>]*>\s*\S', spa) else 0,
                1 if count_class(static, "lang-body") else 0),
        "instagram": (spa.count("instagram.com"), static.count("instagram.com")),
        "soundcloud": (spa.count("soundcloud.com"), static.count("soundcloud.com")),
        "bandcamp": (spa.count("bandcamp.com"), static.count("bandcamp.com")),
    }


def venue_features(spa, static):
    st_nearby = heading_chunk(static, "Nearby") or heading_chunk(static, "近くの会場") or heading_chunk_contains(static, "他のヴェニュー")
    return {
        "instagram": (spa.count("instagram.com"), static.count("instagram.com")),
        "desc": (1 if re.search(r'class="[^"]*venue-detail-bio[^"]*"[^>]*>\s*\S', spa) else 0,
                 1 if count_class(static, "lang-body") else 0),
        "festival_links": (len(re.findall(r'href="festivals\.html#festival/', spa)),
                           len(re.findall(r'href="/?festivals/[^"]+\.html"', static))),
        # 「〇〇の他のヴェニュー」回遊ブロック。
        "related": (0, count_class(st_nearby, "venue-nearby-card")
                    or len(re.findall(r'href="/?venues/[^\"]+\.html"', st_nearby))
                    or count_class(st_nearby, "lineup-item")),
    }


def article_features(spa, static):
    return {
        "body_chars": (len(re.sub(r'<[^>]+>', '', spa).strip()),
                       len(re.sub(r'<[^>]+>', '', heading_chunk(static, "") or static).strip())),
        "tags": (count_class(spa, "detail-tag"), count_class(static, "article-tag")),
    }


SECTIONS = {
    "festival": dict(hub="festivals.html", hash="festival/", container="festival-detail",
                     dir="festivals", key="FESTIVALS", feat=festival_features,
                     required_headings=[("Lineup", False, "lineup"),
                                        ("LINE UP", False, "lineup"),
                                        ("出演", False, "lineup"),
                                        ("Editions", False, "editions"),
                                        ("開催の記録", False, "editions"),
                                        ("開催ヒストリー", False, "editions"),
                                        ("More festivals", False, "related"),
                                        ("ほかのフェス", False, "related"),
                                        ("RELATED FESTIVALS", False, "related")]),
    "artist":   dict(hub="artists.html", hash="artist/", container="artist-detail",
                     dir="artists", key="ARTISTS", feat=artist_features,
                     required_headings=[("Appearances", False, "appearances"),
                                        ("出演の記録", False, "appearances"),
                                        ("出演フェス", False, "appearances")]),
    "venue":    dict(hub="venues.html", hash="venue/", container="venue-detail",
                     dir="venues", key="VENUES", feat=venue_features,
                     required_headings=[("Nearby", False, "related"),
                                        ("近くの会場", False, "related"),
                                        ("他のヴェニュー", True, "related")]),
    "article":  dict(hub="news.html", hash="article/", container="article-detail",
                     dir="articles", key="ARTICLES", feat=article_features),
}


def visible_items(section, items):
    return [item for item in items if section != "article" or is_article_live(item, build_now())]


def load_data():
    """data.js を node で読んで各配列を JSON で受け取る。const 宣言は
    globalThis に載らないので、明示的に集めて出力させる。"""
    js = ('const fs=require("fs"),vm=require("vm");const c={};vm.createContext(c);'
          'vm.runInContext(fs.readFileSync("LP/data.js","utf8")+'
          '";this.__d={FESTIVALS:typeof FESTIVALS!==\'undefined\'?FESTIVALS:[],'
          'ARTISTS:typeof ARTISTS!==\'undefined\'?ARTISTS:[],'
          'VENUES:typeof VENUES!==\'undefined\'?VENUES:[],'
          'ARTICLES:typeof ARTICLES!==\'undefined\'?ARTICLES:[]}",c);'
          'process.stdout.write(JSON.stringify(c.__d));')
    out = subprocess.run(["node", "-e", js], capture_output=True, text=True, cwd=ROOT)
    if out.returncode:
        sys.exit("data.js の読み込みに失敗: " + out.stderr[:400])
    return json.loads(out.stdout)


def is_redirect_stub(html):
    return "<title>Redirecting…</title>" in html and 'http-equiv="refresh"' in html


def measure(section, item, chrome, port, cfg):
    eid = item.get("id")
    url = f"http://127.0.0.1:{port}/{cfg['hub']}#{cfg['hash']}{eid}"
    # 空振りは 1 度だけ直列で取り直す。プロファイル競合による取りこぼしと、
    # 本当に描画されない（JS エラー等）ケースを区別するため。
    spa = ""
    for attempt in range(2):
        dom = render(chrome, url, 6000 if attempt == 0 else 9000)
        spa = extract_element(dom, cfg["container"]) if dom else ""
        if spa:
            break

    sp = LP / cfg["dir"] / f"{eid}.html"
    static_raw = sp.read_text(encoding="utf-8", errors="replace") if sp.exists() else ""
    if static_raw and is_redirect_stub(static_raw):
        static_raw = ""
    static = strip_scripts(static_raw)

    feats = cfg["feat"](spa, static)
    # 差分スコア: 静的にあって SPA に無い分の合計（SPA が多い場合は 0 扱いにせず符号を残す）
    missing = sum(max(0, st - sa) for sa, st in feats.values())
    extra = sum(max(0, sa - st) for sa, st in feats.values())
    return {
        "section": section, "id": eid, "name": item.get("name") or item.get("title") or eid,
        "spa_rendered": bool(spa), "static_exists": bool(static),
        "missing_in_spa": missing, "extra_in_spa": extra,
        **{f"{k}_spa": v[0] for k, v in feats.items()},
        **{f"{k}_static": v[1] for k, v in feats.items()},
    }


# ---------------------------------------------------------------- 廃止後の検査

BASELINE = REPORTS / "spa-vs-static.before.csv"


def static_only_features(section, item, cfg):
    """Chrome を使わず静的側だけの特徴量を取る。廃止後は SPA 側が存在しないので
    比較対象が無く、見るべきは「静的側が廃止前と同じ内容を保っているか」になる。"""
    sp = LP / cfg["dir"] / f"{item.get('id')}.html"
    raw = sp.read_text(encoding="utf-8", errors="replace") if sp.exists() else ""
    if raw and is_redirect_stub(raw):
        raw = ""
    feats = cfg["feat"]("", strip_scripts(raw))
    return {k: v[1] for k, v in feats.items()}, bool(raw)


def check_after(sections, data):
    """SPA 詳細ビューが消えたことと、静的側が痩せていないことを検査する。

    missing_in_spa が 0 になることを期待してはいけない。あれは「SPA と静的の差」で、
    SPA が消えた世界では分母が無くなる。SPA 側が全項目 0 になるだけで、
    差は縮まらない（むしろ広がって見える）。確かめるべきは別の2つ:
      1. SPA 詳細ビューへ入る経路が本当に消えたか
      2. 廃止のついでに静的側の内容が壊れていないか
    """
    if not BASELINE.exists():
        sys.exit(f"廃止前の基準がありません: {BASELINE.relative_to(ROOT)}\n"
                 "  廃止前に `python3 scripts/audit_spa_vs_static.py` を流し、"
                 "その結果を spa-vs-static.before.csv として残しておく必要があります。")
    base = {}
    for r in csv.DictReader(BASELINE.open(encoding="utf-8")):
        base.setdefault(r["section"], []).append(r)

    failures, report = [], []
    for section in sections:
        cfg = SECTIONS[section]
        hub = (LP / cfg["hub"]).read_text(encoding="utf-8", errors="replace")
        items = visible_items(section, data.get(cfg["key"], []))
        lines = [f"## {section}", ""]

        # 1) SPA 詳細ビューの残骸
        container = f'id="{cfg["container"]}"'
        hash_nav = f"location.hash='{cfg['hash']}"
        checks = [
            (f'{container} が無い', hub.count(container) == 0, hub.count(container)),
            (f"{hash_nav}… が無い", hub.count(hash_nav) == 0, hub.count(hash_nav)),
        ]

        # 2) カードリンクが横取りされていない
        #    href が静的ページを指す <a> に preventDefault が付いていないこと。
        #    タグ内だけを見る（閉じタグの並びを境界にしない — §9-16）。
        intercepted = 0
        for m in re.finditer(r'<a\b[^>]*href="/' + cfg["dir"] + r'/[^"]*"[^>]*>', hub):
            if "preventDefault" in m.group(0):
                intercepted += 1
        checks.append(("カードリンクが preventDefault されていない", intercepted == 0, intercepted))

        # 3) 静的詳細ページの到達性
        missing_pages = []
        stat_sum, stat_presence, seen = {}, {}, 0
        heading_seen = {name: False for _, _, name in cfg.get("required_headings", [])}
        for it in items:
            feats, ok = static_only_features(section, it, cfg)
            if not ok:
                missing_pages.append(it.get("id"))
                continue
            seen += 1
            static_path = LP / cfg["dir"] / f'{it.get("id")}.html'
            page_html = strip_scripts(static_path.read_text(encoding="utf-8", errors="replace"))
            for label, contains, name in cfg.get("required_headings", []):
                if heading_exists(page_html, label, contains):
                    heading_seen[name] = True
            for k, v in feats.items():
                stat_sum[k] = stat_sum.get(k, 0) + v
                stat_presence[k] = stat_presence.get(k, 0) + (1 if v else 0)
        checks.append((f"静的詳細ページが全件ある（{len(items)}件）", not missing_pages, len(missing_pages)))
        for name, found in heading_seen.items():
            checks.append((f"必須の探し先見出しが存在する: {name}",
                           found, 1 if found else 0))

        for label, ok, got in checks:
            lines.append(f"- {'✅' if ok else '❌'} {label}" + ("" if ok else f" → {got}"))
            if not ok:
                if label.startswith("必須の探し先見出しが存在する: "):
                    name = label.split(": ", 1)[1]
                    failures.append(f"{section}: 探し先が見つからない（見出し名の変更を疑う）: {name}")
                else:
                    failures.append(f"{section}: {label}（実測 {got}）")
        if missing_pages:
            lines.append(f"  - 欠けているページ: {', '.join(missing_pages[:10])}")

        # 4) 静的側が痩せていないか（廃止前の基準と比較）
        lines += ["", "| 静的側の項目 | 廃止前 | 廃止後 | 判定 |", "|---|---|---|---|"]
        for k in sorted(stat_sum):
            before = sum(int(r[f"{k}_static"] or 0) for r in base.get(section, [])
                         if f"{k}_static" in r)
            after = stat_sum[k]
            label = k
            # 関連カードの件数はデザイン（4枚カード / 6件チップ）で変わる。
            # 守るべきなのは回遊ブロック自体が消えないことなので、ページ数で比較する。
            if k == "related":
                before = sum(1 for r in base.get(section, [])
                             if int(r.get(f"{k}_static") or 0) > 0)
                after = stat_presence.get(k, 0)
                label = "related_pages"
            ok = after >= before
            lines.append(f"| {label} | {before} | {after} | {'✅' if ok else '❌ 減少'} |")
            if not ok:
                failures.append(f"{section}: 静的側の {label} が {before} → {after} に減少")
        lines.append("")
        report.append("\n".join(lines))

    print("\n".join(report))
    if failures:
        print("=" * 60)
        print("廃止後の検査に失敗しました:")
        for f in failures:
            print(f"  ✗ {f}")
        return 1
    print("✅ SPA 詳細ビューは残っておらず、静的側の内容も維持されています")
    return 0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--section", choices=list(SECTIONS))
    ap.add_argument("--limit", type=int)
    ap.add_argument("--workers", type=int, default=1)  # 既定は逐次（render() の注記参照）
    ap.add_argument("--after", action="store_true",
                    help="SPA 廃止後の検査。Chrome を使わず、詳細ビューの消滅と"
                         "静的側の維持を spa-vs-static.before.csv と突き合わせる")
    args = ap.parse_args()

    if args.after:
        secs = [args.section] if args.section else list(SECTIONS)
        return check_after(secs, load_data())

    chrome = find_chrome()
    if not chrome:
        sys.exit("headless Chrome が見つかりません")

    data = load_data()
    srv = Server(LP)
    srv.start()
    rows = []
    try:
        for section, cfg in SECTIONS.items():
            if args.section and section != args.section:
                continue
            items = visible_items(section, data.get(cfg["key"], []))
            if args.limit:
                items = items[:args.limit]
            print(f"  {section}: {len(items)}件 を計測中…", flush=True)
            with ThreadPoolExecutor(max_workers=args.workers) as ex:
                rows += list(ex.map(
                    lambda it: measure(section, it, chrome, srv.port, cfg), items))
    finally:
        srv.stop()

    REPORTS.mkdir(exist_ok=True)
    cols = sorted({k for r in rows for k in r})
    head = ["section", "id", "name", "missing_in_spa", "extra_in_spa",
            "spa_rendered", "static_exists"]
    cols = head + [c for c in cols if c not in head]
    with open(REPORTS / "spa-vs-static.csv", "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=cols)
        w.writeheader()
        w.writerows(rows)

    write_markdown(rows)
    total = sum(r["missing_in_spa"] for r in rows)
    print(f"\n  計測 {len(rows)}件 / SPA に欠けている要素の総数 {total}")
    print(f"  → {(REPORTS/'spa-vs-static.md').relative_to(ROOT)}")
    print(f"  → {(REPORTS/'spa-vs-static.csv').relative_to(ROOT)}")


def write_markdown(rows):
    by_sec = {}
    for r in rows:
        by_sec.setdefault(r["section"], []).append(r)

    L = ["# SPA 詳細ビュー vs 静的詳細ページ 差分実測", "",
         "`scripts/audit_spa_vs_static.py` の出力。SPA 廃止の前後で再実行すると比較できる。", "",
         "カードのリンクは `preventDefault()` で SPA へ遷移するため、**JS 有効の通常ユーザーが",
         "見ているのは SPA 側**。静的側にしか無い項目はユーザーに届いていない。", ""]

    L += ["## サマリ", "", "| セクション | 件数 | SPA に欠けがある | 欠け要素の合計 |", "|---|---|---|---|"]
    for sec, rs in by_sec.items():
        bad = [r for r in rs if r["missing_in_spa"] > 0]
        L.append(f"| {sec} | {len(rs)} | {len(bad)} | {sum(r['missing_in_spa'] for r in rs)} |")

    for sec, rs in by_sec.items():
        # 集計用の簿記列（missing_in_spa / extra_in_spa）は特徴量ではないので除く。
        # 値が空文字の列は他セクションの特徴量が CSV 上で埋まっただけなので無視する。
        BOOK = {"missing_in", "extra_in"}
        feat_keys = sorted({
            k[:-4] for k in rs[0]
            if k.endswith("_spa") and k[:-4] not in BOOK
            and f"{k[:-4]}_static" in rs[0] and rs[0][k] != ""
        })
        L += ["", f"## {sec}", "", "### 項目別の合計（SPA / 静的）", "",
              "| 項目 | SPA 合計 | 静的 合計 | 差 |", "|---|---|---|---|"]
        num = lambda v: v if isinstance(v, int) else 0
        for k in feat_keys:
            a = sum(num(r.get(f"{k}_spa", 0)) for r in rs)
            b = sum(num(r.get(f"{k}_static", 0)) for r in rs)
            L.append(f"| {k} | {a} | {b} | **{b - a:+}** |")

        bad = sorted([r for r in rs if r["missing_in_spa"] > 0],
                     key=lambda r: -r["missing_in_spa"])
        L += ["", f"### 差分が大きい順（上位30 / 該当 {len(bad)}件）", "",
              "| # | id | name | 欠け | 内訳（SPA→静的） |", "|---|---|---|---|---|"]
        for i, r in enumerate(bad[:30], 1):
            det = ", ".join(f"{k} {r[f'{k}_spa']}→{r[f'{k}_static']}"
                            for k in feat_keys
                            if num(r.get(f"{k}_static", 0)) > num(r.get(f"{k}_spa", 0)))
            L.append(f"| {i} | `{r['id']}` | {r['name'][:34]} | {r['missing_in_spa']} | {det} |")

        nr = [r for r in rs if not r["spa_rendered"]]
        if nr:
            L += ["", f"⚠ SPA 詳細ビューが描画されなかった {len(nr)}件: " +
                  ", ".join(f"`{r['id']}`" for r in nr[:20])]

    (REPORTS / "spa-vs-static.md").write_text("\n".join(L) + "\n", encoding="utf-8")


if __name__ == "__main__":
    # 戻り値を捨てると --after が失敗しても exit 0 になり CI で使えない。
    sys.exit(main() or 0)
