#!/usr/bin/env node
/* 分け方の表（TJ_TAXONOMY）が2か所で同じか、と「絞り込みで新しいページを作らない」を確かめる。
   2026-12 読みやすさ改修 ユニット4 で新しく作った（運営が決めた分け方、SEO の改修項目 A9）。

   1. LP/magazine.js（一覧とトップがブラウザで使う）と scripts/build-detail-pages.mjs（ビルド）の
      /* TJ_TAXONOMY:START *\/ 〜 /* TJ_TAXONOMY:END *\/ の表を読み、中身が1字も違わない事。
      片方だけ直すと、一覧の名前と記事ページの札・地域の数え方が食い違う。
   2. 表の中身の決まり: 記事の種類は決定の5つを決定の順で、地域は tokyo・kansai・japan・asia、
      時期は weekend・month・next-month。「東京」は東京都だけ（運営の決定。神奈川・千葉・埼玉を入れない）。
   3. sitemap.xml に ? 入りの URL が0件（絞り込みの画面は一覧と同じ1枚。canonical も一覧のまま）。
   4. 一覧4枚（日英）の canonical に ? が無い。 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const LP = path.join(ROOT, 'LP');

function readTable(file) {
  const source = fs.readFileSync(file, 'utf8');
  const start = source.indexOf('/* TJ_TAXONOMY:START */');
  const end = source.indexOf('/* TJ_TAXONOMY:END */');
  assert.ok(start >= 0 && end > start, `${path.relative(ROOT, file)}: TJ_TAXONOMY の印が見つからない`);
  const block = source.slice(start, end);
  const eq = block.indexOf('=');
  const body = block.slice(eq + 1).trim().replace(/;\s*$/, '');
  assert.ok(eq > 0 && body.startsWith('{'), `${path.relative(ROOT, file)}: TJ_TAXONOMY の表を読めない`);
  // vm の中で作った配列は別の世界の物なので、JSON を通してこちらの物にする（deepEqual が型で落ちないように）
  return JSON.parse(JSON.stringify(vm.runInNewContext(`(${body})`, {})));
}

const browser = readTable(path.join(LP, 'magazine.js'));
const build = readTable(path.join(ROOT, 'scripts', 'build-detail-pages.mjs'));
assert.equal(JSON.stringify(build), JSON.stringify(browser),
  'LP/magazine.js と scripts/build-detail-pages.mjs の TJ_TAXONOMY が違う（片方だけ直さない）');

const t = browser;
assert.deepEqual(t.categories.map((c) => c.value), ['NEWS', 'FESTIVAL&RAVE', 'INTERVIEW', 'REPORT', 'GUIDE', 'COLUMN'], '記事の種類の並び');
assert.deepEqual(t.regions.map((r) => r.value), ['tokyo', 'kansai', 'japan', 'asia'], '地域の値');
assert.deepEqual(t.periods.map((p) => p.value), ['weekend', 'month', 'next-month'], '時期の値');
const tokyo = t.regions.find((r) => r.value === 'tokyo');
for (const outside of ['kanagawa', 'chiba', 'saitama', 'kanto', 'yokohama', 'kawasaki']) {
  assert.ok(!tokyo.places.includes(outside), `「東京」は東京都だけ（${outside} を入れない。運営の決定）`);
}
for (const item of [...t.categories, ...t.regions, ...t.periods, ...t.tags]) {
  // 仕様変更: 編集部の決定（2026-12-23）で日英とも英語の名前だけ。日本語の名前（ja）と小さい英字（sub）の欄は持たない
  assert.ok(String(item.en || '').trim(), `${item.value} の en が空`);
  for (const key of ['ja', 'sub']) assert.ok(!(key in item), `${item.value} に使わない ${key} の欄が残っている`);
  assert.ok(!/[぀-ヿ一-鿿]/.test(item.en), `${item.value} の英語の名前に日本語: ${item.en}`);
  assert.ok(!/—/.test(JSON.stringify(item)), `${item.value} にエムダッシュ`);
}
for (const c of t.categories) {
  assert.ok(c.enDesc && !('jaDesc' in c), `${c.value} の説明は英語だけが必要`);
  assert.ok(!/[぀-ヿ一-鿿]/.test(c.enDesc + c.enLabel), `${c.value} の英語に日本語`);
}

const sitemap = fs.readFileSync(path.join(LP, 'sitemap.xml'), 'utf8');
const withQuery = [...sitemap.matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1]).filter((url) => url.includes('?'));
assert.deepEqual(withQuery, [], `sitemap.xml に ? 入りの URL がある: ${withQuery.slice(0, 5).join(', ')}`);

for (const page of ['news.html', 'festivals.html', 'venues.html', 'artists.html']) {
  for (const rel of [page, `en/${page}`]) {
    const html = fs.readFileSync(path.join(LP, rel), 'utf8');
    const canonical = (html.match(/<link rel="canonical" href="([^"]*)"/) || [])[1] || '';
    assert.ok(canonical && !canonical.includes('?'), `${rel}: canonical が一覧そのものでない: ${canonical}`);
    assert.ok(canonical.endsWith(`/${rel}`), `${rel}: canonical が別のページ: ${canonical}`);
  }
}

// JS が無い時の絞り込みのリンク（SEO A9・2026-12 段B の直し）。生成した <noscript> の中に <a href> の絞り込みがある事。
// トップとニュースの日英。名前に日本語を入れない。
const NOSCRIPT_FILTERS = {
  'news.html': [['FILTER_NEWS_CATEGORY', /\/news\.html\?category=/]],
  'index.html': [['FILTER_TOP_CATEGORIES', /\/news\.html\?category=/]],
};
let noscriptLinks = 0;
for (const [page, blocks] of Object.entries(NOSCRIPT_FILTERS)) {
  for (const rel of [page, `en/${page}`]) {
    const html = fs.readFileSync(path.join(LP, rel), 'utf8');
    for (const [marker, hrefRe] of blocks) {
      const m = html.match(new RegExp(`<!-- STATIC_LINKS:${marker}:START -->([\\s\\S]*?)<!-- STATIC_LINKS:${marker}:END -->`));
      assert.ok(m, `${rel}: ${marker} の印が無い`);
      const block = m[1];
      assert.ok(/^\s*<noscript>[\s\S]*<\/noscript>\s*$/.test(block), `${rel}: ${marker} が <noscript> で囲まれていない`);
      const hrefs = [...block.matchAll(/<a class="chip tax-chip" href="([^"]*)"/g)].map((x) => x[1]);
      const filters = hrefs.filter((href) => hrefRe.test(href));
      assert.ok(filters.length >= 2, `${rel}: ${marker} の絞り込みのリンクが ${filters.length} 本（2本以上のはず）`);
      // 時期（?when=）は今日の日付で出し分けが変わるので、生成ページに書かない（ビルドの時刻で中身が変わらない作り。2026-12 段D の検収）。
      assert.ok(!/[?&](?:amp;)?when=/.test(block), `${rel}: ${marker} に日付で変わる時期のリンク（?when=）がある`);
      const expectPrefix = rel.startsWith('en/') ? '/en/' : '/';
      for (const href of hrefs) assert.ok(href.startsWith(expectPrefix) && !(rel.startsWith('en/') ? false : href.startsWith('/en/')), `${rel}: ${marker} のリンク先の言語が違う ${href}`);
      assert.ok(!/[぀-ヿ一-鿿]/.test(block.replace(/<[^>]*>/g, '')), `${rel}: ${marker} の絞り込みのリンクに日本語（日英とも英語だけ。2026-12-23）`);
      noscriptLinks += filters.length;
    }
  }
}

for (const rel of ['festivals.html', 'en/festivals.html']) {
  const html = fs.readFileSync(path.join(LP, rel), 'utf8');
  assert.match(html, /<div[^>]*id="festival-seasons"[^>]*><\/div>/, `${rel}: 時期の欄に静的な内容が残っている`);
  assert.doesNotMatch(html, /href="[^"]*[?&](?:amp;)?region=/, `${rel}: 地域リンクが残っている`);
}

for (const prefix of ['', 'en/']) {
  for (const page of ['news.html', 'venues.html', ...fs.readdirSync(path.join(LP, prefix, 'venues')).filter((name) => name.endsWith('.html')).map((name) => 'venues/' + name)]) {
    const rel = prefix + page;
    const html = fs.readFileSync(path.join(LP, rel), 'utf8');
    assert.doesNotMatch(html, /FILTER_(?:NEWS|VENUES)_REGION|href="[^"]*\/(?:news|venues)\.html[^"]*[?&](?:amp;)?(?:region|subarea)=/, `${rel}: 廃止した地域のリンクが残っている`);
  }
}

console.log(`✅ 分け方の表は2か所で同じ（種類 ${t.categories.length}・地域 ${t.regions.length}・時期 ${t.periods.length}・タグ ${t.tags.length}）。sitemap の ? 入り 0件、一覧8枚の canonical は一覧そのもの、JS なしの絞り込みのリンク ${noscriptLinks} 本（トップとニュースの日英、廃止した地域リンク0本）`);
