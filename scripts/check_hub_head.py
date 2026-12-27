#!/usr/bin/env python3
"""Check the SEO, measurement, and shared font head of the twelve hub pages and the tour pages.

2026-12 読みやすさ改修で仕様変更（ユニット5・SEO A3）。前は about に `@id` の無い Organization 型を
求めていた。今は組織を `#org` の NewsMediaOrganization 1つにまとめたので、index と about（日英）に
「`@id` が #org の NewsMediaOrganization がちょうど1つ」「`@id` の無い Organization が無い」
「WebSite.publisher が #org を指す」を求める。
"""

import json
import re
import sys
from pathlib import Path


ROOT = Path(__file__).resolve().parent.parent
COMMON_CSS = (ROOT / 'LP' / 'common.css').read_text(encoding='utf-8')
COMMON_FONT_FAMILIES = ('Bebas Neue', 'DM Sans', 'Space Mono')
PAGES = [
    'index.html', 'news.html', 'festivals.html', 'artists.html', 'venues.html', 'about.html',
    'en/index.html', 'en/news.html', 'en/festivals.html', 'en/artists.html', 'en/venues.html', 'en/about.html',
    # 2026-12 ユニット6（SEO A10 の7）: ツアーの日英。台本の page() で作るが、一覧と同じ head の決まりを守る
    *(rel for rel in ('tour.html', 'en/tour.html') if (ROOT / 'LP' / rel).is_file()),
]
EXPECTED_TYPES = {
    'index.html': {'NewsMediaOrganization', 'WebSite'},
    'news.html': {'CollectionPage', 'BreadcrumbList'},
    'festivals.html': {'CollectionPage', 'BreadcrumbList'},
    'artists.html': {'CollectionPage', 'BreadcrumbList'},
    'venues.html': {'CollectionPage', 'BreadcrumbList'},
    'about.html': {'NewsMediaOrganization', 'WebSite', 'BreadcrumbList'},
    'tour.html': {'TouristTrip', 'BreadcrumbList'},
}
ORG_ID = 'https://techno-japan.media/#org'
ORG_PAGES = {'index.html', 'about.html'}


def jsonld_nodes(head):
    nodes = []
    for raw in re.findall(r'<script[^>]+type="application/ld\+json"[^>]*>([\s\S]*?)</script>', head, re.I):
        try:
            values = json.loads(raw)
        except json.JSONDecodeError as exc:
            raise ValueError(f'JSON-LD parse error: {exc}') from exc
        nodes.extend(value for value in (values if isinstance(values, list) else [values]) if isinstance(value, dict))
    return nodes


def node_types(node):
    value = node.get('@type')
    return set(value if isinstance(value, list) else [value]) if value else set()


def jsonld_types(head):
    types = set()
    for node in jsonld_nodes(head):
        types.update(node_types(node))
    return types


def organization_errors(head):
    nodes = jsonld_nodes(head)
    errors = []
    orgs = [node for node in nodes if 'NewsMediaOrganization' in node_types(node)]
    if len(orgs) != 1 or orgs[0].get('@id') != ORG_ID:
        errors.append(f'NewsMediaOrganization with @id #org must be exactly one (found {[node.get("@id") for node in orgs]})')
    loose = [node for node in nodes if 'Organization' in node_types(node) and not node.get('@id')]
    if loose:
        errors.append(f'Organization without @id remains ({len(loose)})')
    sites = [node for node in nodes if 'WebSite' in node_types(node)]
    if not sites or any(site.get('publisher') != {'@id': ORG_ID} for site in sites):
        errors.append('WebSite.publisher must be {"@id": "#org"}')
    return errors


def common_css_has_fonts():
    return all(
        re.search(
            rf'@font-face\s*{{[^}}]*font-family\s*:\s*["\']{re.escape(family)}["\']',
            COMMON_CSS,
            re.I,
        )
        for family in COMMON_FONT_FAMILIES
    )


def check_page(relative):
    path = ROOT / 'LP' / relative
    html = path.read_text(encoding='utf-8')
    head_match = re.search(r'<head>([\s\S]*?)</head>', html, re.I)
    if not head_match:
        return ['head is missing']
    head = head_match.group(1)
    required = {
        'GA4': 'G-4MHCNR7D26' in head,
        'canonical': bool(re.search(r'<link[^>]+rel="canonical"', head, re.I)),
        'hreflang': len(re.findall(r'<link[^>]+hreflang="(?:ja|en|x-default)"', head, re.I)) == 3,
        'og:image': bool(re.search(r'<meta[^>]+property="og:image"', head, re.I)),
        'twitter:card': bool(re.search(r'<meta[^>]+name="twitter:card"', head, re.I)),
        'manifest': bool(re.search(r'<link[^>]+rel="manifest"', head, re.I)),
        'X-Content-Type-Options': 'X-Content-Type-Options' in head,
        '@font-face': (
            bool(re.search(r'<style>[\s\S]*@font-face', head, re.I))
            or (
                bool(re.search(r'<link\b[^>]*href="/common\.css\?v=[^"]*"[^>]*>', head, re.I))
                and common_css_has_fonts()
            )
        ),
        'Noto Sans JP': 'fonts.googleapis.com/css2?family=Noto+Sans+JP' in head,
    }
    errors = [name for name, ok in required.items() if not ok]
    expected = EXPECTED_TYPES[Path(relative).name]
    missing_types = expected - jsonld_types(head)
    if missing_types:
        errors.append(f'JSON-LD missing {", ".join(sorted(missing_types))}')
    if Path(relative).name in ORG_PAGES:
        errors.extend(organization_errors(head))
    if "navigator.serviceWorker.register('/sw.js')" not in html:
        errors.append('Service Worker registration is missing')
    return errors


def main():
    failed = False
    for page in PAGES:
        errors = check_page(page)
        if errors:
            failed = True
            print(f'FAIL {page}: {"; ".join(errors)}')
        else:
            print(f'OK   {page}')
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main())
