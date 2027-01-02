#!/usr/bin/env node
/* 日本語ページの案内（見出し、説明、項目名、ボタン、通知など）が英語だけか。

   ■ なぜ必要か
   編集部の決定（2026-12-26）で、日本語ページも案内は説明・通知・フォームも含めて英語に統一した（記事本文や紹介文は日本語のまま）。案内の言葉は
   2026-12-27 に掲載申請とライター応募の本文・フォームを日本語に戻した。共通の案内は引き続き英語で検査する。
   台本・手書きのページ・ブラウザで動く JS の3か所から出るので、1つ直し忘れても目では気づきにくい。
   「案内の印」を並べて調べると、新しく足した案内を見落とす。そこで逆に、日本語でよい物（文・名前・地名と日付・
   ツアー）の印を ALLOW に並べ、それ以外に日本語が出たら落とす。知らない要素は落ちる側に倒れる。

   ■ 何を見るか
   1. 全種類の日本語ページ × 幅2（1366・390）をブラウザで描き、隠れている区画（フェスのタブ、携帯のメニュー、
      検索の窓）も含めた全部の文字と、入力欄の薄い字（placeholder）・title・input の value。
   2. 開くと出る物: 検索の窓（空と、語を入れた後）、携帯のメニュー、共有の窓、絞り込みを押した後、ツアーの受付中の形。
   3. 生成した日本語ページ全部の HTML（ブラウザを使わない）: 見出し・表の項目名・ボタン・メニュー・パンくず・札。
   4. この検査が空振りしない事: 見本のページの案内に日本語を差し込むと落ちる事と、ALLOW の印がどれも実際に使われている事。

   読み上げ用の文（aria-label・alt）は画面に出ないので見ない（日本語のままでよい）。
   世界フェス検索の試作ページ（/festival-finder.html。未リンク・noindex）は、HTML が lang="en" で、?lang=ja の時だけブラウザで
   日本語に変わる。案内の言葉は改修前の本番のままにしてあり、この検査では見ていない。公開する時に、言葉を決めて PAGES に足す。

   使い方: node scripts/check_ja_nav_english.mjs
*/
import { spawn, execFileSync } from 'node:child_process';
import { createServer as createNetServer } from 'node:net';
import http from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const LP = path.join(ROOT, 'LP');
const JA = /[\u3040-\u30ff\u3400-\u9fff\uff66-\uff9f]/;
const { SHOW_ABOUT_TEAM, SHOW_TOUR, fillTopTour, normalizeTour, tourPage, TOUR_FORM_FIELDS } = await import(pathToFileURL(path.join(ROOT, 'scripts', 'build-detail-pages.mjs')).href);

/* 日本語でよい物。印（セレクタ）はなるべく文字に一番近い要素で書く。囲みの大きい印を足すと、中の案内を見逃す。 */
const APPLICATION_BUTTONS = '#apply-submit, .writer-form .writer-submit';
const ALLOW = [
  ['.apply-lead, .apply-body, .apply-list-item > span:last-child, .apply-head-actions > .btn', '掲載申請の説明とフォームへのリンク'],
  ['#apply-form label, #apply-form legend, #apply-form option, .apply-field-note, .apply-error, .apply-form-actions > .mono, .apply-fallback, .apply-received', '掲載申請の項目・選択肢・注記・通知'],
  ['.writer-lead, .writer-body, .writer-list-item > span:last-child, .writer-actions > a, .author-list .author-count', 'ライター応募の説明・リンク・記事本数'],
  ['.writer-form label, #sent-notice, #writer-error', 'ライター応募の項目・通知'],
  [APPLICATION_BUTTONS, '掲載申請とライター応募の送信ボタン'],
  // 記事の題・一言・抜粋・本文（CMS の文章）
  ['.top2-feature-item h2, .top2-feature-item h3, .top2-feature-sub, .top2-feature-row-sub, .top2-card h3, .top2-card-sub', 'トップの記事の題と一言'],
  ['.news-title, .news-title-sub, .news-excerpt', '記事の一覧の題・一言・抜粋'],
  ['.article-detail h1, .article-content .article-excerpt, .article-content .article-body', '記事の題・リード・本文'],
  ['.related-story-title, .festival-feature-story-sub, .festival-hero-sub', '関連記事の題と一言'],
  ['.article-story-card strong.article-story-title, .article-story-card span.article-story-subtitle', '関連記事カードの題・副題'],
  ['.article-author-link', '書いた人の名前'],
  // 名前（フェス・会場・アーティスト）
  ['.top2-festival-card h3, .phase3-card-name, .related-card-name, .apply-card-title, .festival-hero-title, .festival-edition-name', 'フェスの名前'],
  ['.top2-venue h3, .venue-grid-title, .venue-featured-copy > h2, #venue-map-featured, .venue-title, .venue-kana, .pin-lbl, .venue-nearby-name', '会場の名前と読み'],
  ['.lineup-item, .artist-appearance-festival', '出演者の名前・出演したフェスの名前'],
  ['.article-festival-name, .article-festival-copy > .disp, .article-related-fest-copy > .disp', '記事の横のフェスの名前'],
  ['#top-ssr-links li > a', 'JS が無い時のリンクの一覧（フェスの名前と会場・記事の題）'],
  // 地名・日付・値（項目名は英語、値は日本語のまま）
  ['.top2-festival-card p, .phase3-card-meta, .phase3-next-copy > .mono, .apply-card-meta, .related-card-loc, .venue-nearby-card > .mono', 'カードの地名と会場の名前'],
  ['.venue-head-meta > .mono, .venue-fact > dd, .festival-facts .fact > b, .festival-access > .mono, .artist-facts .fact > span', '表の値'],
  ['.festival-edition-place, .edition-place, .artist-appearance-location', '開催の記録の会場と地名'],
  ['.article-overview-row > dd, .article-festival-copy > .mono, .article-related-fest-copy > .article-related-fest-place', '記事の横のフェスの日付と会場'],
  ['.article-entity-meta', '記事に出てくる会場の地名（種類の名前は英語）'],
  // 説明の文
  ['.phase3-desc, .artist-bio, .venue-featured-desc', 'フェス・アーティスト・会場の紹介文'],
  ['.lang-body, .detail-body > p', '紹介文'],
  ['.festival-faq-list summary, .festival-faq-answer, .detail-faq summary, .detail-faq p, .venue-faq summary, .venue-faq p', 'よくある質問の質問と答え'],
  ['.festival-program-card > h3, .festival-program-card > p, .festival-program-note', 'プログラムの名前・説明・注意書き'],
  // About
  ['.about-copy > p, .about-statement p', 'About の文'],
  // ニュースレター登録後の2画面は日英を1枚に並べる説明文（2027-01-02 Perkey が見本で承認）。題とボタンは英語のまま検査する
  ['.signup-msg', 'ニュースレター登録後の説明文'],
  ...(SHOW_ABOUT_TEAM ? [['.about-team-row > dd', '運営の表の値']] : []),
  // ツアー
  ['.top2-tour-lead, .top2-tour-facts', 'トップのツアーの枠の文'],
  ['.tour-title-ja, .tour-lead, .tour-fact > dd, .tour-cta-note, .tour-prose, .tour-dates-empty, .tour-steps li, .tour-incl-col li, .tour-rules li, .tour-pending, .tour-operator', 'ツアーの文'],
  ['.tour-guide-name, .tour-guide-role, .tour-guide-bio, .tour-faq-item h3, .tour-faq-item p', '案内役の名前と肩書き・ツアーの質問と答え'],
  ['.tour-date-day, .tour-date-rows dd, .tour-date-note', '日程の札の日付と値'],
  ['.tour-form label, .tour-form legend, .tour-form .tour-field-note, .tour-form p, .tour-form option, .tour-form-done, .tour-form-error', 'ツアーのフォームの項目名・注記・選択肢'],
  ['.author-list a', '書いた人の名前'],
  // 検索の窓の結果（題・説明・地名）
  ['.gs-result-name, .gs-result-desc, .gs-result-meta', '検索の結果'],
];

/* ALLOW の値の中に、英語にした種類の札が混ざる所。日本語でよいのは地名と住所だけで、種類の名前が日本語に戻ったら落とす
   （2026-12-23 検収: 「会場 · 東京」や会場の表の Type「クラブ」に戻しても落ちなかった）。
   ENTITY_OK: 記事に出てくる物の行は「Venue · 地名」の形だけ。PLACE_ROWS: 会場の表は、この項目の値だけ。
   PIN_OK: 会場一覧の地図の右上は「Hover a pin · 会場の名前」の形だけ（注目の会場は開くたびに変わるので、名前が日本語の会場の時だけ日本語が出る）。 */
const ENTITY_OK = /^Venue · /;
// NEXT と関連カードの日付は値。日付と同じ要素に案内の文が入った場合も落とす。
const ARTICLE_FESTIVAL_DATE_OK = /^\d{4}年\d{1,2}月\d{1,2}日(?:〜(?:\d{4}年)?(?:\d{1,2}月)?\d{1,2}日)?$/;
const PIN_OK = /^(?:Hover|Tap) a pin · /;
const PLACE_ROWS = ['Area', 'Address', 'Access'];

/* 全種類のページ。その種類の「無い時・ある時」が両方入るように選ぶ。 */
const articles = fs.readdirSync(path.join(LP, 'articles')).filter((n) => n.endsWith('.html')).map((n) => `/articles/${n}`)
  .filter((p) => !/<meta http-equiv="refresh"/i.test(fs.readFileSync(path.join(LP, p), 'utf8')));
const PAGES = ['/', '/news.html', '/festivals.html', '/artists.html', '/venues.html', '/about.html', '/tour.html', '/submit.html', '/writers.html', '/favorites.html', '/map.html', '/404.html', '/newsletter-check-email.html', '/newsletter-confirmed.html',
  '/festivals/ensou.html', '/festivals/asagiri-jam.html', '/festivals/mutek.html', '/festivals/wonderfruit-kyoto.html', '/festivals/kyotophonie.html', '/festivals/rural.html', '/festivals/labyrinth.html', '/festivals/axiom.html',
  '/artists/foodman.html', '/artists/alabaster-deplume.html', '/artists/dj-nobu.html',
  '/venues/meimei.html', '/venues/www.html', '/venues/womb.html', '/venues/circus-tokyo.html',
  '/writers/masafumi-take.html', ...articles].filter((p) => p === '/' || fs.existsSync(path.join(LP, p)));

const failures = [];
const usedAllow = new Set();
let checkedTexts = 0;

/* ---------- 1. 生成した HTML 全部（見出し・項目名・ボタン・メニュー・札） ---------- */
const NAME_HEADINGS = /festival-hero-title|venue-title|artist-title/;
let staticPages = 0, typeCells = 0;
const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const full = path.join(dir, e.name);
  if (e.isDirectory()) return ['en', 'images', 'vendor', 'assets'].includes(e.name) ? [] : walk(full);
  return e.name.endsWith('.html') && e.name !== 'cms.html' && !/template|preview/.test(e.name) ? [full] : [];
});
const strip = (s) => s.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
for (const file of walk(LP)) {
  const rel = path.relative(LP, file);
  const html = fs.readFileSync(file, 'utf8').replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style|template)\b[\s\S]*?<\/\1>/gi, '');
  if (!/<html[^>]*lang="ja"/.test(html)) continue;
  staticPages += 1;
  // メニュー・フッター・パンくず（中身は全部案内）
  for (const m of html.matchAll(/<nav\b[^>]*>[\s\S]*?<\/nav>|<footer\b[^>]*>[\s\S]*?<\/footer>/g)) {
    if (/^<nav class="tj-/.test(m[0])) continue;   // 記事の本文の部品（開催カレンダー）は文章のうち
    const isCrumb = /breadcrumb/.test(m[0].slice(0, 200));
    // パンくずの最後（今のページの名前）はリンクでないので、リンクの文字だけを見る
    const parts = isCrumb ? [...m[0].matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/g)].map((a) => strip(a[1])) : [strip(m[0]).replace(/日本語/g, '')];
    for (const t of parts) { checkedTexts += 1; if (JA.test(t)) failures.push(`${rel}: メニュー・フッター・パンくずに日本語「${t.slice(0, 60)}」`); }
  }
  for (const m of html.matchAll(/<(h2|button|dt)\b([^>]*)>([\s\S]*?)<\/\1>/g)) {
    const t = strip(m[3]);
    checkedTexts += 1;
    if (!JA.test(t) || NAME_HEADINGS.test(m[2])) continue;
    if ((rel === 'submit.html' && m[2].includes('id="apply-submit"')) ||
        (rel === 'writers.html' && m[2].includes('writer-submit'))) continue;
    // 印の無い h2・dt は記事の本文の中（CMS の文章）だけ。ほかは案内なので落とす
    if (rel.startsWith('articles/') && html.indexOf('class="article-body') >= 0 && m.index > html.indexOf('class="article-body')) {
      const before = html.slice(html.indexOf('class="article-body'), m.index);
      if (!/<(?:section|aside) class="(?:newsletter|article-festival|related|article-overview|artist-related)/.test(before)) continue;
    }
    // 「Upcoming at 会場の名前」のように、英語の案内のうしろに名前が付く見出し
    const title = strip((html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/) || [])[1] || '');
    if (title && !JA.test(t.replace(title, ''))) continue;
    failures.push(`${rel}: ${m[1]} に日本語「${t.slice(0, 60)}」`);
  }
  // 値に混ざる種類の札（記事に出てくる物の行と、会場の表）
  for (const m of html.matchAll(/<div class="article-entity-meta">([\s\S]*?)<\/div>/g)) {
    checkedTexts += 1; typeCells += 1;
    if (JA.test(m[1]) && !ENTITY_OK.test(strip(m[1]))) failures.push(`${rel}: 記事に出てくる物の種類の札に日本語「${strip(m[1]).slice(0, 60)}」`);
  }
  for (const m of html.matchAll(/<div class="fact venue-fact[^"]*"><dt[^>]*>([\s\S]*?)<\/dt><dd>([\s\S]*?)<\/dd>/g)) {
    checkedTexts += 1; typeCells += 1;
    if (JA.test(strip(m[2])) && !PLACE_ROWS.includes(strip(m[1]))) failures.push(`${rel}: 会場の表の ${strip(m[1])} に日本語「${strip(m[2]).slice(0, 60)}」`);
  }
  for (const m of html.matchAll(/<(a|span)\b[^>]*class="(?:[^"]*\s)?(?:pill|cat-pill|chip|tax-chip|tax-label|festival-tab|detail-section-label|btn|text-link)(?:\s[^"]*)?"[^>]*>([\s\S]*?)<\/\1>/g)) {
    checkedTexts += 1;
    if (['submit.html', 'writers.html'].includes(rel) && m[0].includes('href="#form"')) continue;
    if (JA.test(strip(m[2]))) failures.push(`${rel}: 札に日本語「${strip(m[2]).slice(0, 60)}」`);
  }
}

if (typeCells < 300) failures.push(`種類の札が混ざる値を ${typeCells} 個しか見ていない（印が変わった）`);

/* ---------- 2. ブラウザで描いた後 ---------- */
const ACTION = 'https://docs.google.com/forms/d/e/TJCHECKONLY/formResponse';
const ENTRIES = Object.fromEntries(TOUR_FORM_FIELDS.map((f, i) => [f, `entry.${1000 + i}`]));
const tourJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'tour.json'), 'utf8'));
const openTour = (dates) => tourPage('ja', normalizeTour({ ...tourJson, sales_open: true, form_action: ACTION, form_entries: ENTRIES, dates })).html;
const VIRTUAL = {
  '/__jacheck/tour-dates.html': openTour([{ date: '2099-01-23', status: 'open' }, { date: '2099-01-24', status: 'few', spots_left: 2 }, { date: '2099-01-30', status: 'full' }, { date: '2099-01-31', status: 'cancelled' }]),
  '/__jacheck/tour-nodates.html': openTour([]),
  ...(!SHOW_TOUR ? { '/__jacheck/top.html': fillTopTour(fs.readFileSync(path.join(LP, 'index.html'), 'utf8'), normalizeTour(tourJson), 'ja', true) } : {}),
};
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.ico': 'image/x-icon' };
const server = http.createServer((req, res) => {
  let p; try { p = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400); return res.end(); }
  if (VIRTUAL[p]) { res.writeHead(200, { 'Content-Type': MIME['.html'] }); return res.end(VIRTUAL[p]); }
  if (p.endsWith('/')) p += 'index.html';
  const file = path.join(LP, p);
  if (!file.startsWith(LP) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
const freePort = () => new Promise((res, rej) => { const s = createNetServer(); s.once('error', rej); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
function chromePath() { for (const p of [process.env.CHROME, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', 'google-chrome', 'chromium'].filter(Boolean)) { try { execFileSync(p, ['--version'], { stdio: 'ignore' }); return p; } catch {} } throw new Error('Chrome が見つかりません'); }

const COLLECT = `((allow, placeRows) => {
  const JA = /[\\u3040-\\u30ff\\u3400-\\u9fff\\uff66-\\uff9f]/;
  const where = (e) => { const a = []; for (let i = 0; e && e !== document.body && i < 4; i++, e = e.parentElement) a.unshift(e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + [...e.classList].slice(0, 3).map(c => '.' + c).join('')); return a.join(' > '); };
  const bad = [], used = new Set(); let n = 0;
  const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (w.nextNode()) {
    const t = w.currentNode.nodeValue.replace(/\\s+/g, ' ').trim(); const el = w.currentNode.parentElement;
    if (!t || !el || el.closest('script,style,noscript,template')) continue;
    n++;
    if (!JA.test(t)) continue;
    if (el.closest('.nav-lang, .lang-toggle, .nav-ov-lang') && t === '日本語') continue;   // 言語の切り替えの「日本語」
    // Upcoming と同じ正式名を使うため、日本語名のフェス（例：りんご音楽祭）も出る。
    if (el.matches('#top2-artists .top2-artist > p') && / · [0-9]{2}\\.[0-9]{2}(?:–[0-9]{2}\\.[0-9]{2})?$/.test(t)) continue;
    if (el.matches('.gs-empty-query, #festivals-phase3 .next-festival-name')) continue; // 検索語とフェス名はデータ由来
    if (el.matches('.article-overview-next > span:nth-child(2), .article-festival-mobile-next > span:nth-child(2), .article-related-fest-copy > .disp + span:not(.article-related-fest-place)')
        && ${ARTICLE_FESTIVAL_DATE_OK}.test(el.textContent.trim())) continue;
    const entity = el.closest('.article-entity-meta'), pin = el.closest('#venue-map-featured'), row = el.closest('.venue-fact > dd');
    if ((entity && !${ENTITY_OK}.test(entity.textContent.trim())) || (pin && !${PIN_OK}.test(pin.textContent.trim())) || (row && !placeRows.includes(row.parentElement.querySelector('dt')?.textContent.trim()))) { bad.push([where(el), t.slice(0, 50)]); continue; }
    // 本文カードの札は、本文全体の日本語許可より先に検査する。
    if (el.closest('.article-story-kind, #read-next-title, #more-stories-title')) { bad.push([where(el), t.slice(0, 50)]); continue; }
    const i = allow.findIndex(s => el.closest(s));
    if (i >= 0) used.add(i); else bad.push([where(el), t.slice(0, 50)]);
  }
  for (const e of document.querySelectorAll('[placeholder], [title], input[type=submit], input[type=button]')) for (const k of ['placeholder', 'title', 'value']) {
    const t = k === 'value' ? (/submit|button/.test(e.type || '') ? e.value : '') : e.getAttribute(k);
    if (!t) continue; n++;
    if (JA.test(t) && !e.closest('.leaflet-container, .article-body, .tour-form, .writer-form textarea[placeholder], .writer-form input[placeholder]')) bad.push([where(e) + ' [' + k + ']', t.slice(0, 50)]);
  }
  return { bad, used: [...used], n };
})(${JSON.stringify(ALLOW.map(([s]) => s))}, ${JSON.stringify(PLACE_ROWS)})`;

const port = await freePort();
await new Promise((r) => server.listen(port, '127.0.0.1', r));
const debugPort = await freePort();
const profile = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'tj-janav-'));
const chrome = spawn(chromePath(), ['--headless=new', '--no-sandbox', '--disable-gpu', '--no-first-run', '--disable-extensions', '--hide-scrollbars', `--user-data-dir=${profile}`, `--remote-debugging-port=${debugPort}`, 'about:blank'], { stdio: 'ignore' });
try {
  let target;
  for (let i = 0; i < 300 && !target; i++) { await delay(100); try { target = (await (await fetch(`http://127.0.0.1:${debugPort}/json`)).json()).find((t) => t.type === 'page'); } catch {} }
  if (!target) throw new Error('Chrome DevTools に接続できません');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.addEventListener('open', r); ws.addEventListener('error', j); });
  let id = 0;
  const send = (method, params = {}) => new Promise((resolve, reject) => { const i = ++id; const on = (e) => { const m = JSON.parse(e.data); if (m.id !== i) return; ws.removeEventListener('message', on); m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result); }; ws.addEventListener('message', on); ws.send(JSON.stringify({ id: i, method, params })); });
  const evaluate = async (expression) => { const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(`${expression.slice(0, 80)}: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`); return r.result.value; };
  await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
  // 案内の検査はローカルの HTML と JS で行い、外部の画像・フォーム等を待たない。
  await send('Network.setBlockedURLs', { urls: ['https://*'] });
  const open = async (p, width) => {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: width < 700 });
    const loaded = new Promise((resolve) => { const on = (e) => { if (JSON.parse(e.data).method === 'Page.loadEventFired') { ws.removeEventListener('message', on); resolve(); } }; ws.addEventListener('message', on); setTimeout(resolve, 15000); });
    await send('Page.navigate', { url: `http://127.0.0.1:${port}${p}` });
    await loaded; await delay(250);
  };
  const waitFor = async (expression, ms = 6000) => { for (let i = 0; i < ms / 100; i++) { if (await evaluate(`!!(${expression})`)) return true; await delay(100); } return false; };
  const collect = async (tag, minimum = 20) => {
    let r = await evaluate(COLLECT);
    // 混んでいる機械では、読み込み完了から 0.25 秒では描き終わらない事がある。文字が出そろうまで待つ（最大6秒）。
    for (let i = 0; i < 60 && r.n < minimum; i++) { await delay(100); r = await evaluate(COLLECT); }
    checkedTexts += r.n; r.used.forEach((i) => usedAllow.add(i));
    if (r.n < minimum) failures.push(`${tag}: 文字が ${r.n} 個しか無い（描けていない）`);
    for (const [where, text] of r.bad) failures.push(`${tag}: 案内に日本語「${text}」 ${where}`);
    return r;
  };
  for (const p of PAGES) for (const width of [1366, 390]) { await open(p, width); await collect(`${p} @${width}`); }
  for (const p of Object.keys(VIRTUAL)) { await open(p, 1366); await collect(`ツアーの受付中の形 ${p}`); }

  // 開くと出る物
  const states = [
    ['/news.html', 1366, '検索の窓', `document.querySelector('.gs-trigger').click()`, `document.querySelector('#global-search-modal.active .gs-chip')`],
    ['/news.html', 1366, '検索の窓に語を入れた後', `(() => { document.querySelector('.gs-trigger').click(); const i = document.querySelector('#global-search-modal input'); setTimeout(() => { i.value = 'tokyo'; i.dispatchEvent(new Event('input', { bubbles: true })); }, 600); })()`, `document.querySelector('#global-search-modal .gs-tab span')`],
    ['/news.html', 1366, '検索の窓で見つからない時', `(() => { document.querySelector('.gs-trigger').click(); const i = document.querySelector('#global-search-modal input'); setTimeout(() => { i.value = 'zzzqqq'; i.dispatchEvent(new Event('input', { bubbles: true })); }, 600); })()`, `document.querySelector('#global-search-modal .gs-empty')`],
    ['/', 390, '携帯のメニュー', `document.querySelector('.nav-hamburger').click()`, `document.querySelector('.nav-overlay.active')`],
    [articles[0], 1366, '共有の窓', `document.querySelector('.share-image-btn').click()`, `document.querySelector('.tj-share-sheet[open] .tj-share-primary')`],
    ['/news.html', 1366, '種類を押した後', `document.querySelector('#category-nav a[data-category="NEWS"]').click()`, `/category=/.test(location.search)`],
    ['/festivals.html', 1366, '時期のメニュー', `document.querySelector('[aria-controls=festival-seasons]').click()`, `!document.querySelector('#festival-seasons').hidden`],
    ['/festivals.html', 1366, '過去のフェス', `document.querySelector('[aria-controls=festival-seasons]').click(); document.querySelector('#festival-seasons [data-value=archive]').click()`, `new URLSearchParams(location.search).get('season') === 'past'`],
    ['/venues.html?area=TOKYO', 390, '東京の絞り込み', `document.querySelector('[aria-controls=venue-regions]').click()`, `!!document.querySelector('#venue-regions:not([hidden]) .hub-areas')`],
    ['/venues.html?area=TOKYO', 390, '東京の絞り込みを解除した後', `document.querySelector('[aria-controls=venue-regions]').click(); document.querySelector('#venue-regions [data-value=ALL]').click()`, `document.querySelector('#venue-regions').hidden && !location.search`],
    ['/artists.html', 1366, 'アーティストを探した後', `(() => { const i = document.querySelector('main input[type=search], main input'); i.value = 'dj'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`, `document.readyState === 'complete'`],
  ];
  for (const [p, width, name, action, ready] of states) {
    await open(p, width);
    await evaluate(`${action}; true`);
    if (!await waitFor(ready)) { failures.push(`${p} ${name}: 開かない`); continue; }
    await delay(500);
    await collect(`${p} ${name}`);
  }

  // 空振りしない事: 案内に日本語を1つずつ差し込み、落ちるのを確かめる
  const tourTop = SHOW_TOUR ? '/' : '/__jacheck/top.html';
  const tourRoute = SHOW_TOUR ? '/tour.html' : '/__jacheck/tour-nodates.html';
  const probes = [['/', '.nav-links a'], ['/', '.nav-ov-label'], [tourTop, '#top2-tour h2'], [tourTop, '.top2-tour-more'], ['/', 'footer a'], ['/news.html', '#category-nav a'], ['/news.html', 'h1'],
    ['/festivals.html', '[aria-controls=festival-seasons] .hub-label'], ['/venues.html?area=TOKYO', '[aria-controls=venue-regions] .hub-label'], ['/venues.html', '[aria-controls=venue-types] .hub-label'], ...(SHOW_ABOUT_TEAM ? [['/about.html', '.about-team-row dt']] : []), [tourRoute, '.tour-h2'], [tourRoute, '.tour-fact dt'], [tourRoute, '[data-tour-cta]'],
    ['/festivals/mutek.html', '[data-festival-tab]'], ['/festivals/mutek.html', '.festival-panel-heading h2'], ['/venues/womb.html', '.venue-fact dt'], ['/venues.html', '.venue-grid-city'], ['/submit.html', 'footer a'], ['/writers.html', 'footer a'], [articles[0], '.cat-pill, .pill']];
  probes.push(
    ...(fs.readFileSync(path.join(LP, 'articles/transcendence-2025-report.html'), 'utf8').includes('class="article-overview-next"') ? [
      ['/articles/transcendence-2025-report.html', '.article-overview-next > .mono'],
      ['/articles/transcendence-2025-report.html', '.article-overview-next > span:nth-child(2)'],
    ] : []),
    ['/articles/mutek-jp-2026-info.html', '.article-story-inline .article-story-kind'],
    ['/articles/mutek-jp-2026-info.html', '.article-related-stories .article-story-kind'],
    ['/articles/mutek-jp-2026-info.html', '#read-next-title'],
    ['/festivals/ensou.html', '#more-stories-title'],
  );
  let last = '';
  for (const [p, selector] of probes) {
    if (p !== last) { await open(p, 1366); last = p; }
    const inserted = await evaluate(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return false; e.appendChild(document.createTextNode('検査')); return true; })()`);
    if (!inserted) { failures.push(`${p}: 見本の案内 ${selector} が無い（検査の見本を直す）`); continue; }
    const r = await evaluate(COLLECT);
    if (!r.bad.some(([, t]) => t.includes('検査'))) failures.push(`${p}: ${selector} に日本語を差し込んでも落ちない（ALLOW の印が広すぎる）`);
    await evaluate(`(() => { const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); const all = []; while (w.nextNode()) if (w.currentNode.nodeValue === '検査') all.push(w.currentNode); all.forEach(n => n.remove()); return true; })()`);
  }
  // 値に混ざる種類の札を日本語に戻すと落ちる事（地名だけの日本語では落ちない事は、上の PAGES の結果で分かる）
  const typeProbes = [['/articles/resonance-2026-info.html', `[...document.querySelectorAll('.article-entity-meta')].find(e => e.textContent.startsWith('Venue'))`, '会場 · 東京'],
    ['/articles/resonance-2026-info.html', `[...document.querySelectorAll('.article-entity-meta')].find(e => e.textContent.startsWith('Artist'))`, 'アーティスト · TECHNO'],
    ['/venues/womb.html', `[...document.querySelectorAll('.venue-fact')].find(e => e.querySelector('dt').textContent === 'Type')?.querySelector('dd')`, 'クラブ']];
  for (const [p, find, text] of typeProbes) {
    await open(p, 1366);
    if (!await evaluate(`(() => { const e = ${find}; if (!e) return false; e.textContent = ${JSON.stringify(text)}; return true; })()`)) { failures.push(`${p}: 種類の札の見本「${text}」を入れる所が無い（検査の見本を直す）`); continue; }
    if (!(await evaluate(COLLECT)).bad.some(([, t]) => t === text)) failures.push(`${p}: 種類の札を「${text}」に戻しても落ちない`);
  }
  ws.close();
} finally {
  chrome.kill('SIGTERM');
  server.close();
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
}
ALLOW.forEach(([selector, reason], i) => { if (!usedAllow.has(i)) failures.push(`ALLOW の「${reason}」（${selector}）がどのページでも使われていない（いらない印は消す）`); });

const unique = [...new Set(failures)];
if (unique.length) {
  for (const f of unique.slice(0, 80)) console.error(`✗ ${f}`);
  console.error(`❌ 日本語ページの案内: ${unique.length}件 失敗`);
  process.exit(1);
}
console.log(`✅ 日本語ページの案内は英語だけ: 描いたページ ${PAGES.length} × 幅2・開くと出る物 9・ツアーの受付中の形 2、HTML ${staticPages} 枚、文字 ${checkedTexts} 個（日本語でよい印 ${ALLOW.length}・差し込みの見本はどれも落ちる）`);
