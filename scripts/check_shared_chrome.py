#!/usr/bin/env python3
"""全公開ページの共通ヘッダー／メニュー／検索／フッターを検査する。"""
from pathlib import Path
import re
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1] / "LP"
EXCLUDED = {"app", "cms.html", "map.html"}

def public_pages():
    for file in ROOT.rglob("*.html"):
        rel = file.relative_to(ROOT).as_posix()
        if rel == "app/index.html" or rel in EXCLUDED:
            continue
        text = file.read_text(encoding="utf-8")
        if re.search(r'<meta[^>]+http-equiv=["\']refresh', text, re.I):
            continue
        yield file, rel, text

def href_exists(href):
    path = urlsplit(href).path
    if not path.startswith("/") or path.startswith("//"):
        return True
    path = path.lstrip("/")
    if not path:
        path = "index.html"
    return (ROOT / path).is_file()

TOUR_EXISTS = (ROOT / "tour.html").is_file()
# メニューにツアーが無くてもよいページと、その理由。ほかの確かめ（メニュー・検索・フッター）は外さない。
# 許すのは noindex の間だけ。noindex を外した時と、ツアーが入った時は落ちるので、その時にここから消す。
TOUR_MENU_ALLOW = {
    "festival-finder.html": "世界フェス検索の試作ページ（どこからもリンクしていない・noindex）。改修前の本番のメニューのまま",
}
errors = []
tour_allowed = []
pages = list(public_pages())
for file, rel, text in pages:
    if text.count('class="nav-overlay"') != 1:
        errors.append(f"{rel}: nav-overlay が1個ではありません")
    if text.count('class="nav-search-link"') != 1:
        errors.append(f"{rel}: nav-search-link がありません")
    if text.count("<!-- tj:footer:start -->") != 1 or text.count("<!-- tj:footer:end -->") != 1:
        errors.append(f"{rel}: 共通フッターの目印がありません")
    footer = text.split("<!-- tj:footer:start -->", 1)[-1].split("<!-- tj:footer:end -->", 1)[0]
    if "footer-watermark" in footer or "<svg" in footer or "ALL RIGHTS RESERVED" in footer or "2024" in footer:
        errors.append(f"{rel}: 旧フッターが残っています")
    # 2027-01-01 編集部の決定: 上のメニューとフッターの先頭に TOP、フッターのロゴもトップへのリンク。
    top = "/en/index.html" if re.search(r'<html\b[^>]*\blang="en"', text) else "/"
    for name, source, css in (("上のメニュー", text, "nav-links"), ("フッター", footer, "footer-links")):
        first = re.search(rf'<div class="{css}">\s*<a href="([^"]+)"[^>]*>([^<]+)</a>', source)
        if not first or first.group(1) != top or first.group(2).lower() != "top":
            errors.append(f"{rel}: {name}の先頭に TOP（{top}）がありません")
    if f'<div class="footer-logo"><a href="{top}"><img' not in footer:
        errors.append(f"{rel}: フッターのロゴがトップ（{top}）へのリンクではありません")
    numbers = re.findall(r'<span class="nav-ov-num">(\d+)</span>', text)
    if numbers != [f"{n:02d}" for n in range(1, len(numbers) + 1)]:
        errors.append(f"{rel}: 携帯メニューの番号に欠番があります")
    if not TOUR_EXISTS and re.search(r"\btour\.html\b", text, re.I):
        errors.append(f"{rel}: 非公開のツアー URL が残っています")
    # ツアー公開中は上のメニューと携帯のメニューに同じ言語のリンクを出す。
    if TOUR_EXISTS:
        bar = re.search(r'<div class="nav-links">([\s\S]*?)</div>', text)
        overlay = re.search(r'<nav class="nav-ov-main"[^>]*>([\s\S]*?)</nav>', text)
        prefix = '/en' if re.search(r'<html\b[^>]*\blang="en"', text) else ''
        tour_href = re.compile(rf'href="{prefix}/tour\.html"')
        in_bar = bool(bar and tour_href.search(bar.group(1)))
        in_overlay = bool(overlay and tour_href.search(overlay.group(1)))
        in_footer = bool(tour_href.search(footer))
        noindex = re.search(r'<meta\s+name="robots"\s+content="noindex', text)
        if rel in TOUR_MENU_ALLOW and noindex and not in_bar and not in_overlay and not in_footer:
            tour_allowed.append(rel)
        else:
            if rel in TOUR_MENU_ALLOW and in_bar and in_overlay and in_footer:
                errors.append(f"{rel}: ツアーが入ったので TOUR_MENU_ALLOW から消してください")
            if not in_bar:
                errors.append(f"{rel}: 上のメニューにツアーがありません")
            if not in_overlay:
                errors.append(f"{rel}: 携帯のメニューにツアーがありません")
            if not in_footer:
                errors.append(f"{rel}: フッターにツアーがありません")
    lang_links = re.findall(r'<(?:a|span)\b[^>]*class="[^"]*(?:nav-lang|nav-ov-lang)[^"]*"[^>]*href="([^"]+)"', text)
    for href in lang_links:
        if not href_exists(href):
            errors.append(f"{rel}: 言語切替先がありません: {href}")

for rel in TOUR_MENU_ALLOW:
    if TOUR_EXISTS and rel not in {page[1] for page in pages}:
        errors.append(f"{rel}: ページが無いので TOUR_MENU_ALLOW から消してください")

if errors:
    print("\n".join(errors))
    raise SystemExit(1)

print(f"shared_chrome: {len(pages)} pages checked; footer kinds=1; pages without new menu=0; tour in menu={len(pages) - len(tour_allowed) if TOUR_EXISTS else 'n/a'}")
for rel in tour_allowed:
    print(f"  ツアーがメニューに無くてよいページ: {rel}（{TOUR_MENU_ALLOW[rel]}）")
