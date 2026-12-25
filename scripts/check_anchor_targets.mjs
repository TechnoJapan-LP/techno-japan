#!/usr/bin/env node
/**
 * ページの中の位置へ飛ぶリンク（href="#x"・href="/about.html#x"）の行き先が、本当にあるか。
 *
 * ■ 何を守るか
 *
 *   check_internal_links.py はページがあるかだけを見て、`#` から後ろは見ない。
 *   そのため、行き先の id が無いリンクが13か所、気づかれないまま残っていた
 *   （2026-12-23 に別の点検で見つかった）。
 *     ・「本文へ移動」（#main-content）が9ページで空振り。キーボードで使う人が本文へ行けない
 *     ・掲載申請から About の STATEMENT へのリンク4本が、ページの頭に着く
 *   押してもエラーは出ないので、目で見る確認では見つけにくい。
 *
 * ■ 何を見るか（LP の全 HTML。手書きと生成、日英）
 *
 *   1. 同じページの中の href="#x"（<a>・<area>・SVG の <use>）と、サイトの中の別ページへの href="ページ#x" の
 *      行き先のページに id="x"（または <a name="x">）がある
 *   2. JavaScript（LP 直下の .js と、ページの中の <script>）に書かれた「ページ.html#x」の行き先も同じように見る
 *   3. 英語のページから、英語の版があるページへ飛ぶ「ページ#x」は、/en/ の側へ行く
 *      （言語の切り替えのリンクは、日本語へ戻すのが仕事なので除く）
 *   4. 同じ id が1ページに2つ無い（リンクで指している id だけ。2つあると、先にある方へ飛ぶ）
 *
 *   コメントの中と、HTML の <script> の中の書きかけのタグは、リンクにも行き先にも数えない。
 *   id でなく JavaScript が読む印（#tag/events など）や、画面を描いた後に JavaScript が作る id は、
 *   下の BY_SCRIPT に理由つきで1つずつ書く。受ける側の書き方がファイルから消えた時も、
 *   使われなくなった行が残っている時も落ちる（まとめて外す抜け道にしない）。
 *
 * ■ 空振りしない事の確かめ
 *
 *   毎回、直した13か所と同じ形の壊れたページを作って、どれも見つけられる事を先に確かめる。
 *
 * 使い方:
 *   node scripts/check_anchor_targets.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const LP = path.join(ROOT, 'LP');
const ORIGIN = 'https://techno-japan.media';

/* HTML の id でなく JavaScript が受ける行き先。1つずつ書く。
   { page: '行き先のページ', id: '# から後ろ', why: '理由', file: '受ける .js（LP から）', has: 'そのファイルにあるはずの書き方' } */
const BY_SCRIPT = [
  { page: 'news.html', id: 'tag/events', why: '記事の一覧を「events」の印で絞る。前の /events.html から移った人の行き先', file: 'news-phase3.js', has: "location.hash.startsWith('#tag/')" },
  { page: 'app/index.html', id: '/', why: 'アプリの最初の画面。アプリは # から後ろで画面を切り替える', file: 'app/app.js', has: 'location.hash' },
];

const decode = (s) => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0*39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const unescapeHash = (s) => { try { return decodeURIComponent(s); } catch { return s; } };

/** コメント・script・style を外した、タグだけの HTML。 */
const markupOf = (html) => html
  .replace(/<!--[\s\S]*?-->/g, '')
  .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
  .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');
/** ページの中の JavaScript（JSON-LD は含めない）。 */
const scriptsOf = (html) => [...html.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
  .filter((m) => !/type="application\/ld\+json"/i.test(m[1])).map((m) => m[2]).join('\n');

const attr = (tag, name) => {
  const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i'));
  return m ? decode(m[1] ?? m[2]) : null;
};

function readPage(rel, html) {
  const markup = markupOf(html);
  const ids = new Map();
  const links = [];
  for (const m of markup.matchAll(/<([a-z][a-z0-9-]*)\b((?:"[^"]*"|'[^']*'|[^"'>])*)>/gi)) {
    const tag = ` ${m[2]}`;
    const id = attr(tag, 'id');
    if (id) ids.set(id, (ids.get(id) || 0) + 1);
    const name = /^a$/i.test(m[1]) ? attr(tag, 'name') : null;
    if (name && name !== id) ids.set(name, (ids.get(name) || 0) + 1);
    const href = attr(tag, 'href') ?? attr(tag, 'xlink:href');
    if (href && href.includes('#')) links.push({ from: rel, href, lang: /class="[^"]*nav-(?:ov-)?lang/.test(m[0]) });
  }
  return { ids, links, script: scriptsOf(html) };
}

/** 行き先のページ（LP からの相対パス）。サイトの外なら null。 */
function resolvePage(from, target) {
  const base = `${ORIGIN}/${from}`;
  let url;
  try { url = new URL(target, base); } catch { return null; }
  if (url.origin !== ORIGIN) return null;
  let p = decodeURIComponent(url.pathname).replace(/^\//, '');
  if (p === '' || p.endsWith('/')) p += 'index.html';
  return p;
}

/** pages: Map(相対パス → html)、scripts: Map(ファイル名 → 中身)。見つけた不具合を返す。 */
function inspect(pages, scripts, byScript) {
  const parsed = new Map([...pages].map(([rel, html]) => [rel, readPage(rel, html)]));
  const problems = [];
  const usedRows = new Set();
  let same = 0; let cross = 0; let fromJs = 0;
  const look = (link, where) => {
    const at = link.href.indexOf('#');
    const hash = unescapeHash(link.href.slice(at + 1));
    if (!hash) return;                        // href="#" は行き先を持たない（ボタンの代わり）
    const page = at === 0 ? link.from : resolvePage(link.from, link.href);
    if (!page) return;                        // サイトの外
    if (where === 'js') fromJs++; else if (page === link.from) same++; else cross++;
    const say = (kind) => problems.push({ from: link.from, href: link.href, kind });
    const dest = parsed.get(page);
    if (!dest) { say(`行き先のページ ${page} が無い`); return; }
    if (link.from.startsWith('en/') && !page.startsWith('en/') && !link.lang && pages.has(`en/${page}`)) say(`英語の版（/en/${page}）があるのに日本語へ飛ぶ`);
    if (hash === 'top') return;               // id が無くてもブラウザがページの頭へ飛ばす、決まった名前
    const n = dest.ids.get(hash) || 0;
    if (n > 1) say(`${page} に id="${hash}" が${n}個ある`);
    if (n) return;
    const allow = byScript.find((r) => r.page === page && r.id === hash);
    if (allow) { usedRows.add(allow); return; }
    say(`${page} に id="${hash}" が無い`);
  };
  const literal = /["'`(=]((?:https:\/\/techno-japan\.media)?\/?(?:en\/)?[a-z0-9-]+\.html(?:\?[^"'`#\s<>]*)?#[^"'`\s<>)&$]+)(?=["'`\s<>)&])(?!["'`]\s*\+)/g;
  for (const [rel, page] of parsed) {
    for (const link of page.links) look(link, 'html');
    for (const m of page.script.matchAll(literal)) look({ from: rel, href: m[1], lang: true }, 'js');
  }
  for (const [name, src] of scripts) {
    // 共通の .js はどのページからも読まれるので、サイトの一番上から見た書き方として読む
    for (const m of src.matchAll(literal)) look({ from: name, href: m[1].replace(/^(?!https:|\/)/, '/'), lang: true }, 'js');
  }
  for (const r of byScript) if (!usedRows.has(r)) problems.push({ from: 'BY_SCRIPT', href: `${r.page}#${r.id}`, kind: '使われていない例外の行' });
  return { problems, same, cross, fromJs };
}

let failed = 0;
const check = (name, ok, detail = '') => {
  if (ok) console.log(`  ✅ ${name}`);
  else { console.log(`  ❌ ${name}${detail ? ` — ${detail}` : ''}`); failed++; }
};

/* ── 空振りしない事の確かめ（作り物のページ） ── */
console.log('検査そのものの確かめ');
{
  const ok = new Map([
    ['about.html', '<main id="main-content"><section id="statement"></section></main>'],
    ['en/about.html', '<main id="main-content"><section id="statement"></section></main>'],
    ['tour.html', '<h2 id="faq"></h2>'],
    ['en/tour.html', '<h2 id="faq"></h2>'],
    ['submit.html', '<a href="#main-content">Skip</a><main id="main-content"><a href="/about.html#statement">S</a></main>'],
    ['en/submit.html', '<span class="nav-lang"><a class="nav-ov-lang" href="/tour.html#faq">JA</a></span><a href="/en/about.html#statement">S</a><i id="main-content"></i>'],
  ]);
  const run = (change, scripts = new Map(), runtime = []) => inspect(new Map([...ok, ...change]), scripts, runtime).problems;
  check('壊れていない作り物は 0件', run([]).length === 0, JSON.stringify(run([])));
  check('「本文へ移動」の行き先が無い', run([['submit.html', '<a href="#main-content">Skip</a><main></main>']]).length === 1);
  check('別ページの行き先の id が無い（日英）', run([['about.html', '<main id="main-content"></main>'], ['en/about.html', '<main id="main-content"></main>']]).length === 2);
  check('id がコメントや script の中にしか無い', run([['about.html', '<!-- <i id="statement"> --><script>"<i id=\\"statement\\">"</script><a data-id="statement"></a>']]).length === 1);
  check('英語のページから日本語の側へ飛ぶ', run([['en/submit.html', '<a href="/about.html#statement">S</a>']]).length === 1);
  check('同じ id が2つある', run([['about.html', '<i id="statement"></i><b id="statement"></b>']]).length === 1);
  check('JavaScript に書いた行き先が無い', run([], new Map([['x.js', "a.href = '/about.html#nowhere';"]])).length === 1);
  check('使われていない例外の行', run([], new Map(), [{ page: 'about.html', id: 'statement', why: '' }]).length === 1);
}

/* ── 本物のページ ── */
for (const r of BY_SCRIPT) {
  const file = path.join(LP, r.file);
  check(`例外 ${r.page}#${r.id} を受ける所が ${r.file} にある`, fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes(r.has), r.why);
}
const pages = new Map();
const walk = (dir) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'vendor' && e.name !== 'images') walk(f); } else if (e.name.endsWith('.html')) pages.set(path.relative(LP, f).split(path.sep).join('/'), fs.readFileSync(f, 'utf8'));
  }
};
walk(LP);
const scripts = new Map(fs.readdirSync(LP).filter((f) => f.endsWith('.js') && f !== 'data.js' && f !== 'data-hub.js').map((f) => [f, fs.readFileSync(path.join(LP, f), 'utf8')]));
const { problems, same, cross, fromJs } = inspect(pages, scripts, BY_SCRIPT);

console.log(`\nLP の HTML ${pages.size}枚・.js ${scripts.size}本`);
console.log(`  位置へ飛ぶリンク: 同じページの中 ${same}本・別のページへ ${cross}本・JavaScript の中 ${fromJs}本（うち例外の行き先 ${BY_SCRIPT.length}種類）`);
check('HTML を全部読めている', pages.size >= 700, `${pages.size}枚`);
check('位置へ飛ぶリンクを拾えている', same >= 50 && cross >= 4, `${same}・${cross}`);
const missing = problems.filter((p) => / が無い$/.test(p.kind)).length;
check('行き先の無いリンク 0本', missing === 0, `${missing}本`);
check('英語のページから日本語の側へ飛ぶ物・id の重なりが無い', problems.length === missing, `${problems.length - missing}件`);
for (const p of problems) console.log(`     ${p.from}: href="${p.href}" → ${p.kind}`);

if (failed) { console.log(`\n✗ ${failed}件 失敗`); process.exit(1); }
console.log('\n✅ 全部通った');
