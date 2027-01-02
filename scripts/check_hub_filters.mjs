#!/usr/bin/env node
/* ニュースの種類と履歴、フェスの時期、会場の都市リンク、携帯の並び方を日英の実ブラウザで確かめる。 */
import { removeProfile } from './lib/remove-profile.mjs';
import { swipeX } from './lib/touch-swipe.mjs';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const LP = path.join(ROOT, 'LP');
const hub = fs.readFileSync(path.join(LP, 'data-hub.js'), 'utf8');
const readConst = (name) => {
  const match = hub.match(new RegExp(`const ${name}\\s*=\\s*(\\[[\\s\\S]*?\\]);`));
  if (!match) throw new Error(`data-hub.js の ${name} が読めません`);
  return JSON.parse(match[1]);
};
const FESTIVALS = readConst('FESTIVALS');
const VENUES = readConst('VENUES');
const ARTICLES = readConst('ARTICLES').filter((a) => String(a?.status || '').toLowerCase() !== 'draft');
const popularData = JSON.parse(fs.readFileSync(path.join(LP, 'data/popular.json'), 'utf8'));
const mostViewed = [...popularData.items].sort((a, b) => b.views - a.views)
  .find((item) => ARTICLES.some((article) => article.id === item.id));
const regionGroups = new Function('return ' + fs.readFileSync(path.join(LP, 'venues-phase3.js'), 'utf8').match(/var regionGroups = (\{[\s\S]*?\n  \});/)[1])();
const prefectureOf = (v) => v.city === 'HAKUBA' ? 'NAGANO' : v.city;
const regionOf = (v) => Object.keys(regionGroups).find((region) => regionGroups[region].includes(prefectureOf(v)));
const JA_RE = /[぀-ヿ一-鿿]/;

const CATEGORY_ORDER = ['NEWS', 'FESTIVAL&RAVE', 'INTERVIEW', 'REPORT', 'GUIDE', 'COLUMN'];
// 仕様変更: 編集部の決定（2026-12-23）で、日本語ページも札・件数・説明は英語。日英で同じ言葉を確かめる。
const CATEGORY_LABEL = { ALL: 'All', NEWS: 'News', 'FESTIVAL&RAVE': 'Festivals & Raves', INTERVIEW: 'Interviews', REPORT: 'Reports', GUIDE: 'Guides', COLUMN: 'Columns' };

// ---- 時期の範囲（日本時間の日付で数える） ----
const range = (value) => {
  const [start, end = start] = String(value || '').split('/');
  return /^\d{4}-\d{2}-\d{2}$/.test(start) && /^\d{4}-\d{2}-\d{2}$/.test(end) ? { start, end } : null;
};
const addDays = (date, days) => { const v = new Date(`${date}T00:00:00Z`); v.setUTCDate(v.getUTCDate() + days); return v.toISOString().slice(0, 10); };
const lastDay = (y, m) => new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
function period(key, date) {
  const [y, m] = date.split('-').map(Number);
  const dow = new Date(`${date}T00:00:00Z`).getUTCDay();
  if (key === 'weekend') return dow === 5 || dow === 6 || dow === 0 ? { start: date, end: addDays(date, dow === 0 ? 0 : 7 - dow) } : { start: addDays(date, 5 - dow), end: addDays(date, 7 - dow) };
  if (key === 'month') return { start: date, end: lastDay(y, m) };
  const ny = m === 12 ? y + 1 : y; const nm = m === 12 ? 1 : m + 1;
  return { start: `${ny}-${String(nm).padStart(2, '0')}-01`, end: lastDay(ny, nm) };
}
const ranged = FESTIVALS.map((f) => ({ ...f, range: range(f.date) })).filter((f) => f.range);
const upcomingOn = (date) => ranged.filter((f) => f.range.end >= date).sort((a, b) => a.range.start.localeCompare(b.range.start));
const inPeriod = (f, key, date) => { const r = period(key, date); return f.range.start <= r.end && f.range.end >= r.start; };
const KEYS = ['weekend', 'month', 'next-month'];
const searchDays = Array.from({ length: 730 }, (_, i) => addDays('2026-01-01', i));
const fixedDate = searchDays.find((d) => KEYS.filter((k) => upcomingOn(d).some((f) => inPeriod(f, k, d))).length >= 2 && !upcomingOn(d).some((f) => inPeriod(f, 'weekend', d)))
  || searchDays.find((d) => KEYS.filter((k) => upcomingOn(d).some((f) => inPeriod(f, k, d))).length >= 2);
const emptyDate = searchDays.find((d) => upcomingOn(d).length && KEYS.every((k) => !upcomingOn(d).some((f) => inPeriod(f, k, d))));
if (!fixedDate || !emptyDate) throw new Error(`固定日を見つけられません fixed=${fixedDate} empty=${emptyDate}`);
const MONTHS_EN = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

// ---- 静的: 記事ページの種類の札がリンク ----
const failures = [];
for (const [rel, prefix] of [['articles', ''], ['en/articles', '/en']]) {
  const dir = path.join(LP, rel);
  for (const file of fs.readdirSync(dir).filter((name) => name.endsWith('.html'))) {
    const html = fs.readFileSync(path.join(dir, file), 'utf8');
    const pill = html.match(/<(a|span) class="(?:cat-pill|pill)"( href="([^"]*)")?>/);
    // 札が無くてよいのは、別の記事へ送るだけのページ（meta refresh）だけ。札を出し忘れたら落とす（段B の直し）。
    if (!pill) {
      if (!/<meta http-equiv="refresh"/i.test(html)) failures.push(`${rel}/${file}: 記事の種類の札が無い`);
      continue;
    }
    if (pill[1] !== 'a' || !pill[3]?.startsWith(`${prefix}/news.html?category=`)) failures.push(`${rel}/${file}: 種類の札が一覧へのリンクでない ${pill[0]}`);
    if (pill[3]?.includes('&') && !pill[3].includes('%26')) failures.push(`${rel}/${file}: & を %26 にしていない ${pill[3]}`);
  }
}

// ---- 静的: 日英すべてのフェスのヒーローと日付の書式 ----
const festivalHeroes = new Map();
for (const prefix of ['', '/en']) {
  const dir = path.join(LP, prefix, 'festivals');
  const heroes = new Map();
  for (const file of fs.readdirSync(dir).filter(name => name.endsWith('.html'))) {
    const html = fs.readFileSync(path.join(dir, file), 'utf8');
    const hero = html.match(/<div class="festival-hero-overlay">[\s\S]+?(?=<\/header>)/)?.[0];
    if (!hero && /<meta http-equiv="refresh"/i.test(html)) continue;
    const row = hero?.match(/<div class="festival-hero-meta">([^\n]+)<\/div>/)?.[1];
    if (!row || !/^<span class="pill">(?:FESTIVAL|RAVE)<\/span>(?:<(time|span) class="festival-hero-when"(?: datetime="[^"]+")?>[^<]+<\/\1>)?$/.test(row) ||
        /(?:UPCOMING|ARCHIVE) ·/.test(row)) failures.push(`${prefix}/festivals/${file}: 開催日のマークアップ ${row}`);
    if (prefix && row !== festivalHeroes.get('').get(file)?.row) failures.push(`${file}: 開催日の表示が日英で異なる`);
    heroes.set(file, { hero, row });
  }
  if (prefix && heroes.size !== festivalHeroes.get('').size) failures.push('日英でフェス詳細の件数が異なる');
  festivalHeroes.set(prefix, heroes);
}

const renderer = { module: { exports: {} } };
vm.runInNewContext(fs.readFileSync(path.join(LP, 'festival-programs.js'), 'utf8'), renderer);
const FestivalPrograms = renderer.module.exports;
const buildSource = fs.readFileSync(path.join(ROOT, 'scripts/build-detail-pages.mjs'), 'utf8');
const cmsSource = fs.readFileSync(path.join(LP, 'cms.js'), 'utf8');
const buildWhen = buildSource.match(/const when = FestivalPrograms\.renderHeroWhen\(\{[\s\S]+?\}, esc\);/)[0];
const cmsWhen = cmsSource.match(/const meta=hero\.querySelector\('\.festival-hero-meta'\);[\s\S]+?\n  \}/)[0];
const whenCases = [
  ['2027-04-16', '2027-04-18', '2027', false, 'April 16–18, 2027', '2027-04-16'],
  ['2027-04-16', '2027-04-16', '2027', false, 'April 16, 2027', '2027-04-16'],
  ['2027-04-30', '2027-05-02', '2027', false, 'April 30–May 2, 2027', '2027-04-30'],
  ['2026-12-31', '2027-01-01', '2027', false, 'December 31, 2026–January 1, 2027', '2026-12-31'],
  ['2027-04', '', '2027', false, 'April 2027', '2027-04'],
  ['2027-04-31', '', '2027', false, 'April 2027', '2027-04'],
  ['2027-04-16', '2027-02-29', '2027', false, 'April 16, 2027', '2027-04-16'],
  ['2027-13-01', '', '2027', false, '2027'],
  ['', '', '2027-2', false, '2027'],
  ['不明', '', '', false, ''],
  ['2026-04-16', '', '2026', true, 'Archive · 2026'],
  ['2026-04-16', '', '2026-2', true, 'Archive · 2026 #2'],
];
const editionHelpers = (source, names) => names.map(name =>
  source.match(new RegExp(`function ${name}\\([\\s\\S]*?\\n\\}`))[0]).join('\n');
for (const [start, end, editionId, ended, label, datetime] of whenCases) {
  const expected = datetime ? `<time class="festival-hero-when" datetime="${datetime}">${label}</time>`
    : label ? `<span class="festival-hero-when">${label}</span>` : '';
  const currentEdition = { DATE_START: start, DATE_END: end, EDITION: editionId };
  const esc = value => value;
  const actual = vm.runInNewContext(`${editionHelpers(buildSource, ['editionKeyParts', 'editionLabel', 'editionIdentifier'])}
    ${buildWhen} when;`, { FestivalPrograms, currentEdition, ended, esc });
  let preview = '旧表示';
  const meta = {
    querySelector: () => ({ remove: () => { preview = ''; } }),
    insertAdjacentHTML: (_, markup) => { preview += markup; },
  };
  vm.runInNewContext(`${editionHelpers(cmsSource, ['editionKeyParts', 'editionLabel'])} ${cmsWhen}`, {
    window: { TJFestivalPrograms: FestivalPrograms }, hero: { querySelector: () => meta },
    start, end, editionId, ended, esc,
  });
  if (actual !== expected || preview !== expected) failures.push(`開催日 ${start} / ${editionId}: 公開 ${actual} / 下見 ${preview} / 期待 ${expected}`);
}

if (failures.length) throw new Error(failures.join('\n'));

// ---- ブラウザ ----
const chromeCandidates = [process.env.CHROME, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', 'google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'].filter(Boolean);
const chrome = chromeCandidates.find((c) => c.includes('/') ? fs.existsSync(c) : spawnSync('which', [c]).status === 0);
if (!chrome) throw new Error('Chrome/Chromium が見つかりません');
const MIME = { '.html': 'text/html;charset=utf-8', '.js': 'text/javascript;charset=utf-8', '.css': 'text/css;charset=utf-8', '.json': 'application/json', '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const server = http.createServer((request, response) => {
  const pathname = decodeURIComponent(new URL(request.url, 'http://check.local').pathname);
  const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const file = path.join(LP, relative);
  if (!file.startsWith(`${LP}${path.sep}`) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { response.writeHead(404); response.end(); return; }
  response.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  response.end(fs.readFileSync(file));
});
const freePort = () => new Promise((resolve, reject) => { const p = createServer(); p.once('error', reject); p.listen(0, '127.0.0.1', () => { const port = p.address().port; p.close(() => resolve(port)); }); });
let browser; let ws; let profileDir; let cdpId = 0;
function cdp(method, params = {}) {
  const id = ++cdpId;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`CDP timeout: ${method}`)), 20000);
    const onMessage = (event) => {
      const message = JSON.parse(event.data);
      if (message.id !== id) return;
      clearTimeout(timer); ws.removeEventListener('message', onMessage);
      if (message.error) reject(new Error(JSON.stringify(message.error))); else resolve(message.result);
    };
    ws.addEventListener('message', onMessage);
  });
}
async function evaluate(expression) {
  const result = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || 'ブラウザ評価に失敗');
  return result.result?.value;
}
async function waitFor(expression, timeout = 20000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { if (await evaluate(expression)) return true; await delay(100); }
  return false;
}
async function stopProcess(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  child.kill('SIGTERM'); await delay(300);
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
}
async function setFixedDate(iso) {
  await cdp('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    const NativeDate = window.__tjNativeDate || Date;
    window.__tjNativeDate = NativeDate;
    const fixed = NativeDate.parse(${JSON.stringify(iso)});
    class FixedDate extends NativeDate {
      constructor(...args) { super(...(args.length ? args : [fixed])); }
      static now() { return fixed; }
    }
    FixedDate.parse = NativeDate.parse;
    FixedDate.UTC = NativeDate.UTC;
    window.Date = FixedDate;
  })();` });
}
let base = '';
async function swipeFilter(selector) {
  const { x, y, scroll } = await evaluate(`(() => {
    const row = document.querySelector(${JSON.stringify(selector)});
    row.scrollIntoView({block: 'center', behavior: 'instant'});
    row.scrollLeft = 0;
    const bounds = row.getBoundingClientRect();
    return {x: Math.floor(bounds.right - 24), y: Math.floor(bounds.top + bounds.height / 2), scroll: scrollY};
  })()`);
  await swipeX(cdp, { x, y, distance: -180 });
  return await evaluate(`document.querySelector(${JSON.stringify(selector)}).scrollLeft > 0 && scrollY === ${scroll}`);
}
async function open(pathname, width, ready, height = 900) {
  await cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: width < 600 ? 3 : 1, mobile: width < 600 });
  await cdp('Emulation.setTouchEmulationEnabled', { enabled: width < 600 });
  await cdp('Page.navigate', { url: `${base}${pathname}` });
  if (!await waitFor(`document.readyState === "complete" && (${ready})`)) throw new Error(`${pathname} が読み込めません`);
}
const chipsIn = (selector) => `[...document.querySelectorAll(${JSON.stringify(selector)})].map((el) => ({ tag: el.tagName, value: el.dataset.category || el.dataset.region || el.dataset.when || el.dataset.value || '', text: el.textContent.replace(/\\s+/g, ' ').trim(), href: el.getAttribute('href') || '', active: el.classList.contains('is-active') }))`;

try {
  const port = await freePort();
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${port}`;
  const debugPort = await freePort();
  profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tj-hub-filters-'));
  // Linux の Chrome は 15px のスクロールバーが幅を取り、撮影の時だけ消える。測った時と撮った時で折り返しが変わり、
  // 別の場所の色を測ってしまうため、Mac と同じく幅を取らせない。
  browser = spawn(chrome, ['--headless=new', '--hide-scrollbars', '--no-sandbox', '--no-first-run', '--disable-extensions', `--user-data-dir=${profileDir}`, `--remote-debugging-port=${debugPort}`, 'about:blank'], { stdio: 'ignore' });
  let target;
  for (let attempt = 0; attempt < 300 && !target; attempt += 1) {
    await delay(100);
    try { target = (await (await fetch(`http://127.0.0.1:${debugPort}/json`)).json()).find((item) => item.type === 'page'); } catch { /* 起動待ち */ }
  }
  if (!target) throw new Error('Chrome DevTools のページに接続できません');
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve); ws.addEventListener('error', reject); });
  await cdp('Page.enable'); await cdp('Runtime.enable');

  // ---------- ニュース ----------
  for (const pathname of ['/news.html', '/en/news.html']) {
    for (const width of [360, 390, 430]) {
      await open(pathname, width, '!!document.querySelector(".news-lead .news-title")');
      const { bottom, ratio } = await evaluate(`document.fonts.ready.then(() => {
        const title = document.querySelector('.news-lead .news-title').getBoundingClientRect();
        const image = document.querySelector('.news-image-lead').getBoundingClientRect();
        return { bottom: title.bottom + scrollY, ratio: image.width / image.height };
      })`);
      if (!(Math.abs(ratio - 16 / 9) < 0.01)) failures.push(`${pathname} @${width}px: 最初の写真の比率 ${ratio}（16:9）`);
      console.log(`  ${pathname} @${width}px 最初の題名の下端 ${bottom}px`);
      if (!(bottom > 0 && bottom <= 640)) failures.push(`${pathname} @${width}px: 題名の下端 ${bottom}px（640px以下）`);
    }
  }

  const catCount = (value, pool = ARTICLES) => pool.filter((a) => String(a.category || '').toUpperCase() === value).length;
  for (const [pathname, lang, width] of [['/news.html', 'ja', 1366], ['/en/news.html', 'en', 390]]) {
    await open(pathname, width, '!!document.querySelector("#category-nav a[data-category]")');
    const chips = await evaluate(chipsIn('#category-nav a[data-category]'));
    const expectedValues = ['ALL', ...CATEGORY_ORDER.filter((v) => catCount(v))];
    if (JSON.stringify(chips.map((c) => c.value)) !== JSON.stringify(expectedValues)) failures.push(`${pathname}: 種類の並び ${JSON.stringify(chips.map((c) => c.value))} / 期待 ${JSON.stringify(expectedValues)}`);
    for (const chip of chips) {
      const n = chip.value === 'ALL' ? ARTICLES.length : catCount(chip.value);
      if (!chip.text.endsWith(` ${n}`)) failures.push(`${pathname} ${chip.value}: 件数 ${chip.text} / 期待 ${n}`);
      if (chip.text !== `${CATEGORY_LABEL[chip.value]} ${n}`) failures.push(`${pathname} ${chip.value}: 札の言葉 ${chip.text} / 期待 ${CATEGORY_LABEL[chip.value]} ${n}`);
      if (JA_RE.test(chip.text)) failures.push(`${pathname}: 種類のボタンに日本語 ${chip.text}`);
      if (chip.value !== 'ALL' && !chip.href.startsWith(`${lang === 'en' ? '/en' : ''}/news.html?category=${encodeURIComponent(chip.value)}`)) failures.push(`${pathname} ${chip.value}: href ${chip.href}`);
    }
    for (const value of expectedValues.filter((value) => value !== 'ALL')) {
      const clicked = await evaluate(`(() => {
        document.querySelector('#category-nav a[data-category=${JSON.stringify(value)}]').click();
        return {
          category: new URLSearchParams(location.search).get('category'),
          desc: !!document.querySelector('#news-category-desc, .news-category-desc'),
          count: document.getElementById('news-count').textContent
        };
      })()`);
      if (clicked.category !== value || clicked.desc || Number.parseInt(clicked.count, 10) !== catCount(value)) failures.push(`${pathname}: 種類 ${value} を押した後 ${JSON.stringify(clicked)}`);
      if (JA_RE.test(clicked.count)) failures.push(`${pathname}: 件数に日本語 ${clicked.count}`);
    }
    for (const region of ['tokyo', 'kansai', 'asia']) {
      await open(`${pathname}?region=${region}`, width, 'document.documentElement.classList.contains("tj-news-rendered")');
      const got = await evaluate(`({
        count: parseInt(document.getElementById('news-count').textContent, 10),
        region: !!document.querySelector('#region-nav, [data-region]') || new URLSearchParams(location.search).has('region')
      })`);
      if (got.region || got.count !== ARTICLES.length) failures.push(`${pathname}?region=${region}: ${JSON.stringify(got)}`);
    }

    const lastCategory = expectedValues.at(-1);
    await open(`${pathname}?category=${encodeURIComponent(lastCategory)}`, 390, 'document.documentElement.classList.contains("tj-news-rendered")');
    const mobile = await evaluate(`document.fonts.ready.then(() => {
      const nav = document.getElementById('category-nav');
      const sort = document.getElementById('news-sort');
      const selected = nav.querySelector('a.is-active');
      const bounds = nav.getBoundingClientRect();
      const active = selected.getBoundingClientRect();
      const tabStyle = getComputedStyle(selected);
      return {
        height: document.querySelector('.news-filter').getBoundingClientRect().height,
        tabHeight: active.height, sortHeight: sort.firstElementChild.getBoundingClientRect().height,
        wrap: getComputedStyle(nav).flexWrap, scrollbar: getComputedStyle(nav).scrollbarWidth,
        overflow: nav.scrollWidth > nav.clientWidth, left: nav.scrollLeft,
        visible: active.left >= bounds.left - 1 && active.right <= bounds.right + 1,
        pageFits: document.documentElement.scrollWidth === innerWidth && Math.abs(bounds.right - innerWidth) <= 1,
        below: sort.getBoundingClientRect().top >= bounds.bottom && sort.getBoundingClientRect().left === bounds.left,
        y: scrollY, font: tabStyle.fontSize, uppercase: tabStyle.textTransform,
        accented: tabStyle.color === tabStyle.borderBottomColor,
        sortBorder: getComputedStyle(sort).borderTopWidth,
      };
    })`);
    if (mobile.height > 100 || mobile.tabHeight < 44 || mobile.sortHeight < 44 || mobile.wrap !== 'nowrap' ||
        mobile.scrollbar !== 'none' || !mobile.overflow || !mobile.left || !mobile.visible || !mobile.pageFits ||
        !mobile.below || mobile.y !== 0 || mobile.font !== '12px' || mobile.uppercase !== 'uppercase' ||
        !mobile.accented || mobile.sortBorder !== '0px') failures.push(`${pathname} 390px: 種類・並べ替え ${JSON.stringify(mobile)}`);
    const moved = await evaluate(`(() => {
      const nav = document.getElementById('category-nav');
      nav.scrollLeft = 0;
      scrollTo({top: 20, behavior: 'instant'});
      const before = scrollY;
      nav.querySelector('a:last-child').click();
      const y = scrollY;
      return { before, y, left: nav.scrollLeft };
    })()`);
    if (!moved.left || moved.before !== 20 || moved.before !== moved.y) failures.push(`${pathname}: 選択時はタブの行だけ横に送る ${JSON.stringify(moved)}`);
    await open(pathname, 390, 'document.documentElement.classList.contains("tj-news-rendered")');
    if (!await swipeFilter('#category-nav')) failures.push(`${pathname}: 指で種類のタブを横に送れない`);
    await evaluate("document.querySelector('button[data-sort=popular]').click()");
    const popularHref = `${pathname.replace(/news\.html$/, '')}articles/${mostViewed?.id}.html`;
    if (!await waitFor(`document.querySelector('#news-featured a')?.getAttribute('href') === ${JSON.stringify(popularHref)} &&
      new URLSearchParams(location.search).get('sort') === 'popular' &&
      document.querySelector('button[data-sort=popular]').getAttribute('aria-pressed') === 'true'`, 5000)) failures.push(`${pathname}: Popular の並べ替え`);
    await evaluate("document.querySelector('button[data-sort=latest]').click(); document.getElementById('load-more-btn').click()");
    const more = await evaluate(`({
      limit: new URLSearchParams(location.search).get('limit'),
      sort: new URLSearchParams(location.search).get('sort'),
      cards: document.querySelectorAll('[data-article-detail-link]').length,
    })`);
    if (more.limit !== '18' || more.sort || more.cards !== Math.min(18, ARTICLES.length)) failures.push(`${pathname}: LATEST ともっと見る ${JSON.stringify(more)}`);
    const tag = 'rave';
    const tagCount = ARTICLES.filter((article) => (article.tags || []).some((value) => value.toLowerCase() === tag)).length;
    if (!tagCount) throw new Error('タグ検査用の Rave 記事がありません');
    await open(`${pathname}?region=tokyo&tag=${encodeURIComponent(tag)}`, 390, '!!document.querySelector("[data-clear-tag]")');
    if (!await evaluate(`parseInt(document.getElementById('news-count').textContent, 10) === ${tagCount} &&
      !new URLSearchParams(location.search).has('region')`)) failures.push(`${pathname}: 旧地域付きのタグ絞り込み`);
    await evaluate("document.querySelector('[data-clear-tag]').click()");
    if (!await evaluate(`parseInt(document.getElementById('news-count').textContent, 10) === ${ARTICLES.length}`)) failures.push(`${pathname}: タグ解除`);
    await open(pathname, 1366, 'document.documentElement.classList.contains("tj-news-rendered")');
    if (!await evaluate(`getComputedStyle(document.getElementById('news-sort')).borderTopWidth === '1px'`)) failures.push(`${pathname}: PC の並べ替えの枠`);
    console.log(`  ${pathname} @390px 種類・並べ替え ${mobile.height}px`);
  }

  // ---------- フェス（日付を固定） ----------
  const festivalReady = 'document.documentElement.classList.contains("tj-festivals-phase3-ready")';
  const festivalPages = [['/festivals.html', 'ja', 1366], ['/en/festivals.html', 'en', 390]];
  const festivalPath = (f, lang) => `${lang === 'en' ? '/en' : ''}/festivals/${f.id}.html`;
  const festivalLinks = `[...document.querySelectorAll('#festival-phase3-next a[data-festival-detail-link], #festival-phase3-results a[data-festival-detail-link]')].map((a) => new URL(a.href).pathname)`;
  const removedFestivalFilters = `!!document.querySelector('#festivals-phase3 [data-tax=region], #festivals-phase3 a[data-region], #festival-phase3-when-next, .phase3-when-next') || document.getElementById('festival-seasons').textContent.includes('Next up:')`;
  await setFixedDate(`${emptyDate}T03:00:00.000Z`);
  for (const [pathname, lang, width] of festivalPages) {
    await open(pathname, width, festivalReady);
    const state = await evaluate(`({ when: !!document.querySelector('#festival-seasons .hub-periods'), removedFilters: ${removedFestivalFilters}, height: document.getElementById('festival-seasons').getBoundingClientRect().height })`);
    const first = upcomingOn(emptyDate)[0];
    const [, fm, fd] = first.range.start.split('-').map(Number);
    const expectedNext = `Next up: ${lang === 'en' ? first.name_en || first.name : first.name}, from ${fd} ${MONTHS_EN[fm - 1]}`;
    if (state.when || state.removedFilters || state.height !== 0) failures.push(`${pathname} ${emptyDate}: 時期が全部0件でも欄が残る ${JSON.stringify(state)}`);
    // ?when=weekend で来て0件: 英語の案内とこれから全部
    await open(`${pathname}?when=weekend`, 390, festivalReady);
    const empty = await evaluate(`({ note: document.getElementById('festival-phase3-when-note').hidden ? '' : document.getElementById('festival-phase3-when-note').textContent, count: document.getElementById('festival-phase3-count').textContent, links: ${festivalLinks} })`);
    const expectedCount = `${upcomingOn(emptyDate).length} results`;
    if (empty.note !== `Nothing listed for this period yet. ${expectedNext}. Showing all upcoming below.` || empty.count !== expectedCount || JSON.stringify(empty.links) !== JSON.stringify(upcomingOn(emptyDate).map((f) => festivalPath(f, lang)))) failures.push(`${pathname}?when=weekend ${emptyDate}: ${JSON.stringify(empty)} / 期待 ${expectedCount}`);
  }
  await setFixedDate(`${fixedDate}T03:00:00.000Z`);
  for (const [pathname, lang, width] of festivalPages) {
    await open(pathname, width, festivalReady);
    if (await evaluate(removedFestivalFilters)) failures.push(`${pathname}: 時期のボタンと一緒に削除した欄が出ている`);
    await open(pathname, 320, festivalReady);
    await evaluate("document.querySelector('[aria-controls=festival-seasons]').click()");
    const whenLayout = await evaluate(`(() => {
      const panel = document.getElementById('festival-seasons');
      return { overflow: getComputedStyle(panel).overflowY, open: !panel.hidden,
        fits: panel.getBoundingClientRect().right <= innerWidth && document.documentElement.scrollWidth === innerWidth };
    })()`);
    if (whenLayout.overflow !== 'auto' || !whenLayout.open || !whenLayout.fits) failures.push(`${pathname} 320px: When ${JSON.stringify(whenLayout)}`);
    await open(pathname, 320, festivalReady, 290);
    await evaluate("document.querySelector('[aria-controls=festival-seasons]').click()");
    const scrolled = await evaluate(`(() => {
      const panel = document.getElementById('festival-seasons');
      const pageY = scrollY;
      panel.scrollTop = panel.scrollHeight;
      return panel.scrollTop > 0 && scrollY === pageY
        && panel.lastElementChild.getBoundingClientRect().bottom <= panel.getBoundingClientRect().bottom + 1;
    })()`);
    if (!scrolled) failures.push(`${pathname}: 時期のメニュー内を縦に送れない`);
    const when = await evaluate(chipsIn('#festival-seasons a[data-when]'));
    const expectedKeys = ['all', ...KEYS.filter((k) => upcomingOn(fixedDate).some((f) => inPeriod(f, k, fixedDate)))];
    if (JSON.stringify(when.map((c) => c.value)) !== JSON.stringify(expectedKeys)) failures.push(`${pathname} ${fixedDate}: 時期のボタン ${JSON.stringify(when.map((c) => c.value))} / 期待 ${JSON.stringify(expectedKeys)}`);
    for (const chip of when) {
      const n = chip.value === 'all' ? upcomingOn(fixedDate).length : upcomingOn(fixedDate).filter((f) => inPeriod(f, chip.value, fixedDate)).length;
      if (!chip.text.endsWith(` ${n}`)) failures.push(`${pathname} 時期 ${chip.value}: ${chip.text} / 期待 ${n}`);
      if (JA_RE.test(chip.text)) failures.push(`${pathname}: 時期のボタンに日本語 ${chip.text}`);
      const href = new URL(chip.href, base);
      if (chip.tag !== 'A' || href.pathname !== pathname || href.searchParams.get('when') !== (chip.value === 'all' ? null : chip.value)) failures.push(`${pathname} 時期 ${chip.value}: リンク先が違う ${chip.href}`);
    }
    for (const key of [...expectedKeys.slice(1), 'all']) {
      const after = await evaluate(`(() => {
        const trigger = document.querySelector('[aria-controls=festival-seasons]');
        if (trigger.getAttribute('aria-expanded') === 'false') trigger.click();
        document.querySelector('#festival-seasons a[data-when=${JSON.stringify(key)}]').click();
        return { when: new URLSearchParams(location.search).get('when'), links: ${festivalLinks} };
      })()`);
      const expected = upcomingOn(fixedDate).filter((f) => key === 'all' || inPeriod(f, key, fixedDate));
      const expectedPaths = expected.map((f) => festivalPath(f, lang));
      if (after.when !== (key === 'all' ? null : key) || JSON.stringify(after.links) !== JSON.stringify(expectedPaths)) failures.push(`${pathname} ${fixedDate} 時期 ${key}: ${JSON.stringify(after)} / 期待 ${JSON.stringify(expectedPaths)}`);
    }
    await open(`${pathname}?region=tokyo`, width, festivalReady);
    const legacyRegion = await evaluate(`({ region: new URLSearchParams(location.search).has('region'), links: ${festivalLinks} })`);
    const allUpcoming = upcomingOn(fixedDate).map((f) => festivalPath(f, lang));
    if (legacyRegion.region || JSON.stringify(legacyRegion.links) !== JSON.stringify(allUpcoming)) failures.push(`${pathname}?region=tokyo: 地域が解除されていない ${JSON.stringify(legacyRegion)}`);
  }

  // パンくずの都市リンク、廃止した地域・エリアのURL、解除と履歴。
  const venueReady = 'document.documentElement.classList.contains("tj-venues-rendered")';
  const venueState = `(() => {
    const trigger = document.querySelector('[aria-controls=venue-regions]');
    const params = new URLSearchParams(location.search);
    const options = (selector) => [...document.querySelectorAll(selector)].map(b => [b.dataset.value, Number(b.lastElementChild.textContent)]);
    return {
      area: params.get('area'), subarea: params.get('subarea'), region: params.has('region'),
      oldRows: !!document.querySelector('#venues-region-chips, #venues-city-chips, #venues-subarea-chips, #venues-type-chips, #venues-clear-city'),
      label: trigger.getAttribute('aria-label'),
      grid: document.getElementById('venues-grid-count').textContent,
      types: [...document.querySelectorAll('#venue-types button')].map(b => b.dataset.value),
      cities: options('#venue-regions > div:first-child button'),
      areas: options('.hub-areas button'),
      height: document.querySelector('.venues-filters').getBoundingClientRect().height,
      fits: document.documentElement.scrollWidth === innerWidth,
      map: !document.querySelector('[data-venues-map-toggle]').hidden
    };
  })()`;
  const tokyoCount = VENUES.filter((v) => v.city === 'TOKYO').length;
  const shibuyaCount = VENUES.filter((v) => v.city === 'TOKYO' && v.area === 'SHIBUYA').length;
  for (const prefix of ['', '/en']) {
    const pathname = prefix + '/venues.html';
    const allGrid = `${VENUES.length - 1} / ${VENUES.length}`;
    for (const width of [1366, 390, 320]) {
      await open(`${pathname}?region=kansai&subarea=SHIBUYA`, width, venueReady);
      const all = await evaluate(venueState);
      // 地方の下に県。どちらも登録数の多い順（同じ数なら名前順）。北海道と沖縄は地方と県が同じなので1段。
      const byCount = (list, nameOf) => [...new Set(list.map(nameOf))].map((name) => [name, list.filter((v) => nameOf(v) === name)])
        .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
      const expectedCounts = [['ALL', VENUES.length], ...byCount(VENUES, regionOf).flatMap(([region, list]) => [[region, list.length],
        ...byCount(list, prefectureOf).filter(([name]) => name !== region).map(([name, venues]) => [name, venues.length])])];
      if (all.area || all.subarea || all.region || all.oldRows || all.label !== `ALL JAPAN ${VENUES.length}` || all.grid !== allGrid ||
          all.types.join(',') !== 'ALL,club,bar,livehouse' || !all.fits ||
          JSON.stringify(all.cities) !== JSON.stringify(expectedCounts) ||
          (width <= 900 && (!all.map || all.height > 100))) failures.push(`${pathname} ${width}px: ${JSON.stringify(all)}`);
    }
    await open(prefix + '/venues/womb.html', 390, '!!document.querySelector(".venue-breadcrumb a[href*=area]")');
    const crumb = await evaluate(`document.querySelector('.venue-breadcrumb a[href*=area]').getAttribute('href')`);
    if (crumb !== pathname + '?area=TOKYO') failures.push(`${prefix}/venues/womb.html: パンくず ${crumb}`);
    await open(`${crumb}&region=kansai&subarea=SHIBUYA`, 390, venueReady);
    const city = await evaluate(venueState);
    if (city.area !== 'TOKYO' || city.region || city.subarea || city.oldRows || city.label !== `TOKYO ${tokyoCount}` ||
        city.grid !== `${tokyoCount - 1} / ${VENUES.length}` || city.areas.slice(1).reduce((sum, [, n]) => sum + n, 0) !== tokyoCount ||
        city.height > 100 || !city.fits) failures.push(`${pathname}?area=TOKYO: ${JSON.stringify(city)}`);
    await open(`${crumb}&subarea=shibuya`, 390, venueReady);
    const subarea = await evaluate(venueState);
    if (subarea.subarea !== 'shibuya' || subarea.label !== `SHIBUYA ${shibuyaCount}` ||
        subarea.grid !== `${shibuyaCount - 1} / ${VENUES.length}`) failures.push(`${pathname}: SHIBUYA の直接表示 ${JSON.stringify(subarea)}`);
    await evaluate(`document.querySelector('[aria-controls=venue-regions]').click(); document.querySelector('#venue-regions [data-value=ALL]').click()`);
    const cleared = await evaluate(venueState);
    if (cleared.area || cleared.subarea || cleared.grid !== allGrid) failures.push(`${pathname}: 都市を解除した後 ${JSON.stringify(cleared)}`);
    await evaluate('history.back()');
    if (!await waitFor(`(${venueState}).subarea === "shibuya"`, 5000)) failures.push(`${pathname}: 戻るでエリアの絞り込みに復帰しない`);
    for (const [param, label] of [['KANSAI', 'KANSAI'], ['CHUGOKU-SHIKOKU', 'CHUGOKU / SHIKOKU'], ['HAKUBA', 'NAGANO']]) {
      await open(`${pathname}?area=${param}`, 390, venueReady);
      const state = await evaluate(venueState);
      const n = VENUES.filter((v) => Object.hasOwn(regionGroups, param)
        ? regionOf(v) === param
        : prefectureOf(v) === label).length;
      if (state.label !== `${label} ${n}` || state.grid !== `${n - 1} / ${VENUES.length}` || state.areas.length || !state.fits) failures.push(`${pathname}?area=${param}: ${JSON.stringify(state)}`);
    }
    for (const [area, groups] of [['AICHI', ['nagoya', 'toyohashi']], ['HOKKAIDO', ['sapporo', 'niseko']]]) {
      const total = VENUES.filter((v) => v.city === area).length;
      for (const slug of groups) {
        await open(`${pathname}?area=${area}&subarea=${slug}`, 390, venueReady);
        const state = await evaluate(venueState);
        const n = new Map(state.areas).get(slug);
        // 未登録の街は OTHER AREAS に落ちる。会場を足した時に気付けるよう、ここでは許さない。
        if (state.subarea !== slug || !n || state.label !== `${slug.toUpperCase()} ${n}` || !state.fits ||
            state.areas.slice(1).map(([k]) => k).sort().join() !== [...groups].sort().join() ||
            state.areas.slice(1).reduce((sum, [, count]) => sum + count, 0) !== total) failures.push(`${pathname}?area=${area}&subarea=${slug}: ${JSON.stringify(state)}`);
      }
    }

    for (const width of [1440, 1366, 1101, 901, 900, 390, 360, 320]) {
      for (const [hub, ready, query] of [['venues', venueReady, '?area=TOKYO&subarea=daikanyama-ebisu&type=livehouse'], ['festivals', festivalReady, '']]) {
        await open(prefix + '/' + hub + '.html' + query, width, ready);
        const layout = await evaluate(`document.fonts.ready.then(() => {
          const triggers = [...document.querySelectorAll('.hub-trigger')];
          const toolbar = triggers[0].closest('.hub-toolbar').getBoundingClientRect();
          const total = document.querySelector('.hub-total');
          const cardDate = document.querySelector('.phase3-card-date');
          const cardStatus = document.querySelector('.phase3-card-status');
          const first = triggers[0].getBoundingClientRect();
          const second = triggers[1].getBoundingClientRect();
          triggers[0].click();
          triggers[1].click();
          const exclusive = triggers[0].getAttribute('aria-expanded') === 'false' && triggers[1].getAttribute('aria-expanded') === 'true';
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
          const escape = document.activeElement === triggers[1] && triggers[1].getAttribute('aria-expanded') === 'false';
          triggers[0].click();
          const panelElement = document.getElementById(triggers[0].getAttribute('aria-controls'));
          const panel = panelElement.getBoundingClientRect();
          const heading = document.createRange();
          heading.selectNodeContents(document.querySelector('h1'));
          const title = heading.getBoundingClientRect();
          const inside = panelElement.scrollWidth <= panelElement.clientWidth && (innerWidth <= 900 || title.right <= first.left)
            && [...document.querySelectorAll('.phase3-card-top')].every(row => row.scrollWidth <= row.clientWidth);
          document.querySelector('h1').click();
          return {
            layout: first.top === second.top && first.right <= second.left && second.right <= toolbar.right
              && panel.left >= 0 && panel.right <= innerWidth && document.documentElement.scrollWidth === innerWidth,
            total: total.offsetHeight > 0 && !!total.textContent,
            labels: triggers.map(t => t.getAttribute('aria-label')),
            inside, exclusive, escape, outside: triggers[0].getAttribute('aria-expanded') === 'false',
            date: !cardDate || (innerWidth <= 340 && !cardStatus.offsetHeight) || (cardStatus.textContent === 'UPCOMING' &&
              cardStatus.getBoundingClientRect().left >= cardDate.getBoundingClientRect().right &&
              cardStatus.getBoundingClientRect().top < cardDate.getBoundingClientRect().bottom)
          };
        })`);
        if (!layout.layout || !layout.inside || layout.total !== (width >= 901) || !layout.exclusive || !layout.escape || !layout.outside ||
            (hub === 'venues' && (!layout.labels[0].startsWith('DAIKANYAMA / EBISU ') || layout.labels[1] !== 'LIVEHOUSE')) ||
            (hub === 'festivals' && width <= 900 && !layout.date)) {
          failures.push(`${prefix}/${hub}.html ${width}px: ${JSON.stringify(layout)}`);
        }
      }
    }
  }
  const articlePill = '.article-hero .article-chips .cat-pill';
  const pillColors = `(el) => {
    const css = getComputedStyle(el);
    return [css.backgroundColor, css.color, css.borderTopColor, css.borderRightColor,
      css.borderBottomColor, css.borderLeftColor];
  }`;
  const readHeroWhen = `(() => {
    const row = document.querySelector('.festival-hero-meta');
    const pill = row.firstElementChild;
    const when = row.querySelector('.festival-hero-when');
    if (!when) return { colors: (${pillColors})(pill), missing: true };
    const css = getComputedStyle(when);
    const bounds = when.getBoundingClientRect();
    const pillBounds = pill.getBoundingClientRect();
    const title = document.querySelector('.festival-hero-title');
    const sameLine = Math.abs(bounds.top + bounds.bottom - pillBounds.top - pillBounds.bottom) < 1;
    return {
      colors: (${pillColors})(pill), color: css.color, y: bounds.top, x: bounds.left,
      bottom: bounds.bottom,
      nameLength: [...title.textContent.trim()].length,
      lines: Math.round(title.getBoundingClientRect().height / parseFloat(getComputedStyle(title).lineHeight)),
      plain: css.backgroundColor === 'rgba(0, 0, 0, 0)' && css.backgroundImage === 'none' &&
        ['Top', 'Right', 'Bottom', 'Left'].every(side => css['border' + side + 'Width'] === '0px') &&
        getComputedStyle(when, '::before').content === 'none' && getComputedStyle(when, '::after').content === 'none' &&
        css.fontSize === '16px' && css.fontWeight === '500' && css.color === getComputedStyle(pill).color &&
        css.fontFamily.replace(/['"]/g, '') === getComputedStyle(row).getPropertyValue('--font-body').trim().replace(/['"]/g, '') &&
        ['0px', 'normal'].includes(css.letterSpacing) && css.textTransform === 'none',
      fits: bounds.left >= 0 && bounds.right <= document.documentElement.clientWidth &&
        (sameLine ? Math.abs(bounds.left - pillBounds.right - 10) < 1 : bounds.top >= pillBounds.bottom + 9),
    };
  })()`;
  const minimumByViewport = new Map();
  for (const prefix of ['', '/en']) {
    for (const [width, height] of [[360, 800], [390, 844], [1366, 768], [1366, 900], [1920, 1080]]) {
      const viewport = `${width}×${height}`;
      const articlePath = `${prefix}/articles/rdc-2027-lineup.html`;
      const articleElement = `document.querySelector(${JSON.stringify(articlePill)})`;
      await open(articlePath, width, `!!${articleElement}`, height);
      const articleColors = await evaluate(`(${pillColors})(${articleElement})`);
      await open(`${prefix}/festivals/rainbow-disco-club.html`, width, '!!document.querySelector(".festival-hero-meta")', height);
      // 全件を同じ実ページのヘッダーに入れ、文字が写真の最も高い位置に来るケースを探す。
      const cases = [...festivalHeroes.get(prefix)].filter(([, { hero }]) => hero).map(([file, { hero }]) => [file, hero]);
      cases.push(['年またぎ', cases.find(([file]) => file === 'rainbow-disco-club.html')[1]
        .replace(/(<time class="festival-hero-when"[^>]*>)[^<]+/, '$1December 31, 2026–January 1, 2027')]);
      const states = await evaluate(`document.fonts.ready.then(() => {
        window.scrollTo(0, 0);
        const header = document.querySelector('.festival-detail-hero');
        return ${JSON.stringify(cases)}.map(([file, html]) => {
          header.querySelector('.festival-hero-overlay').remove();
          header.insertAdjacentHTML('beforeend', html);
          return { file, ...${readHeroWhen} };
        });
      })`);
      for (const state of states) {
        const { file, plain, fits, colors, missing } = state;
        const expected = festivalHeroes.get(prefix).get(file)?.row?.includes('festival-hero-when') || file === '年またぎ';
        if ((expected && (missing || !plain || !fits)) || colors.some((color, i) => color !== articleColors[i])) {
          failures.push(`${prefix}/festivals/${file} @${width}px: 写真上の表示 ${JSON.stringify(state)}`);
        }
      }
      const visible = states.filter(state => !state.missing).sort((a, b) => a.y - b.y);
      const longest = visible.reduce((a, b) => a.nameLength >= b.nameLength ? a : b);
      const samples = new Set([longest, visible[0], visible.find(state => state.file === 'rainbow-disco-club.html'), visible.find(state => state.lines >= 3),
        visible.find(state => state.file === 'arch.html'), visible.find(state => state.file === '年またぎ')].filter(Boolean));
      for (const state of samples) {
        const markup = cases.find(([file]) => file === state.file)[1];
        await evaluate(`(() => {
          const header = document.querySelector('.festival-detail-hero');
          header.querySelector('.festival-hero-overlay').remove();
          header.insertAdjacentHTML('beforeend', ${JSON.stringify(markup)});
          // 写真に重なる固定ナビも測定から外す。
          document.body.style.visibility = 'hidden';
          header.style.visibility = 'visible';
          header.querySelector('.wrap').style.visibility = 'hidden';
          const background = header.querySelector('.detail-hero-image');
          background.classList.remove('detail-hero-gradient');
          background.style.background = 'white';
          // 白い写真に通常どおり brightness(.78) を適用する。
          background.innerHTML = '<img alt="" style="background:white">';
          header.querySelector('.festival-hero-fav').style.visibility = 'hidden';
        })()`);
        const hero = await evaluate(`(() => {
          const { top, bottom } = document.querySelector('.festival-detail-hero').getBoundingClientRect();
          // 写真の境界で隣の要素と合成された画素を避ける。
          return { top: Math.ceil(top + scrollY) + 1, bottom: Math.floor(bottom + scrollY) - 1, scroll: scrollY };
        })()`);
        // 文字を隠した列を写真の上端から下端まで撮り、同じ列で日付の背景も測る。
        const x = Math.ceil(state.x + 2);
        const { data } = await cdp('Page.captureScreenshot', {
          format: 'png', captureBeyondViewport: true,
          clip: { x, y: hero.top, width: 1, height: hero.bottom - hero.top, scale: 1 },
        });
        const { ratio, maxStep, maxIncrease } = await evaluate(`(async () => {
          const img = new Image();
          img.src = 'data:image/png;base64,${data}';
          await img.decode();
          const canvas = document.createElement('canvas');
          canvas.width = img.width;
          canvas.height = img.height;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0);
          const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
          const luminance = (r, g, b) => [r,g,b].reduce((sum, channel, i) => {
            const s = channel / 255;
            return sum + (s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4) * [.2126,.7152,.0722][i];
          }, 0);
          const [r, g, b] = ${JSON.stringify(state.color)}.match(/\\d+/g).map(Number);
          const fg = luminance(r,g,b);
          const dpr = devicePixelRatio;
          const dateStart = Math.max(0, Math.floor((${state.y + hero.scroll - hero.top}) * dpr));
          const dateEnd = Math.min(img.height, Math.ceil((${state.bottom + hero.scroll - hero.top}) * dpr));
          let max = 0;
          let maxStep = 0;
          let maxIncrease = 0;
          let darkest = 255;
          for (let y = 0; y < img.height; y++) {
            const i = y * img.width * 4;
            const gray = pixels[i]; // 白い写真と無彩色のグラデーションなので各RGB成分は同じ。
            if (y >= dateStart && y < dateEnd) max = Math.max(max, luminance(gray, pixels[i+1], pixels[i+2]));
            if (y >= 8 * dpr) {
              maxStep = Math.max(maxStep, Math.abs(gray - pixels[i - 8 * dpr * img.width * 4]));
            }
            maxIncrease = Math.max(maxIncrease, gray - darkest);
            darkest = Math.min(darkest, gray);
          }
          return { ratio: dateEnd > dateStart ? (fg + .05) / (max + .05) : 0, maxStep, maxIncrease };
        })()`);
        minimumByViewport.set(viewport, Math.min(minimumByViewport.get(viewport) ?? Infinity, ratio));
        const label = `${prefix}/festivals/${state.file} @${viewport}（名前${state.lines}行）`;
        console.log(`  ${label} 白い写真 ${ratio.toFixed(2)}:1、8px差 ${maxStep}、明るさの戻り ${maxIncrease}`);
        if (!(ratio >= 4.5)) failures.push(`${label}: 白い写真のコントラスト ${ratio.toFixed(2)}:1 < 4.5:1`);
        // RGB 8-bit。8 CSS pxでの変化を16階調に抑え、丸めによる1階調の揺れを許す。
        if (maxStep > 16 || maxIncrease > 1) failures.push(`${label}: 写真の明るさ 8px差=${maxStep}、戻り=${maxIncrease}`);
      }
    }
  }
  for (const [viewport, minimum] of minimumByViewport) {
    console.log(`  ${viewport} 白い写真での最小コントラスト ${minimum.toFixed(2)}:1`);
  }
  for (const prefix of ['', '/en']) {
    for (const id of ['rainbow-disco-club', 'kyotophonie']) {
      const pathname = `${prefix}/festivals/${id}.html`;
      for (const width of [360, 390, 1366]) {
        const mobile = width <= 900;
        await open(pathname, width, '!!document.querySelector(".festival-facts .fact")');
        const info = await evaluate(`document.fonts.ready.then(() => {
          const facts = document.querySelector('.festival-facts');
          const cells = [...facts.querySelectorAll('.fact')];
          const date = facts.querySelector('.fact-date');
          const label = cells[0].firstElementChild;
          const style = getComputedStyle(facts);
          const map = facts.querySelector('.fact > a');
          map?.scrollIntoView({ block: 'center', behavior: 'instant' });
          const link = map?.getBoundingClientRect();
          const venue = cells[1].querySelector('b');
          const valueBounds = venue.getBoundingClientRect();
          const locationLabel = cells[1].firstElementChild.getBoundingClientRect();
          const range = document.createRange();
          let mapText;
          if (map) {
            range.selectNodeContents(map);
            mapText = range.getBoundingClientRect();
          }
          const mapHit = link && link.width >= 44 && link.height >= 44 &&
            link.bottom <= valueBounds.top && link.left >= locationLabel.right &&
            [link.left + 1, link.right - 1].every(x =>
              [link.top + 1, link.bottom - 1].every(y =>
                document.elementFromPoint(x, y)?.closest('a') === map));
          const walker = document.createTreeWalker(venue, NodeFilter.SHOW_TEXT);
          const words = [];
          while (walker.nextNode()) {
            const node = walker.currentNode;
            for (const word of node.textContent.matchAll(/\\S+/g)) {
              range.setStart(node, word.index);
              range.setEnd(node, word.index + word[0].length);
              words.push([...range.getClientRects()]);
            }
          }
          const wholeWords = words.length > 0 && words.every(rects => rects.length === 1);
          const inside = cells.every(cell => [...cell.children].every(child => {
            const c = cell.getBoundingClientRect(), e = child.getBoundingClientRect();
            return e.left >= c.left - 1 && e.right <= c.right + 1 && e.bottom <= c.bottom + 1;
          }));
          const sameRow = (value, sub) => sub.getBoundingClientRect().top < value.getBoundingClientRect().bottom;
          return {
            height: facts.getBoundingClientRect().height, columns: style.gridTemplateColumns.split(' ').length,
            label: getComputedStyle(label).fontSize, date: getComputedStyle(date).fontSize,
            value: getComputedStyle(cells[1].querySelector('b')).fontSize,
            number: getComputedStyle(facts.querySelector('.fact-big:not(.fact-date)')).fontSize,
            padding: getComputedStyle(cells[1]).paddingTop, inside,
            program: facts.classList.contains('has-program-fact') && !!facts.querySelector('.festival-program-fact'),
            inline: [0, 2, 4, cells.length - 1].every(i => sameRow(cells[i].children[1], cells[i].children[2])),
            mapHeight: link?.height, mapWidth: link?.width, mapHit, wholeWords,
            mapOnLabelRow: mapText && mapText.top < locationLabel.bottom &&
              mapText.bottom > locationLabel.top && Math.abs(link.right - valueBounds.right) < 1,
          };
        })`);
        const program = id === 'kyotophonie';
        if (info.program !== program || info.columns !== (mobile ? 2 : program ? 7 : 6)) {
          failures.push(`${pathname} ${width}px: 情報欄の列 ${JSON.stringify(info)}`);
        }
        if (mobile && (info.label !== '12px' || info.date !== '26px' || info.number !== '26px' ||
            info.value !== '15px' || info.padding !== '10px' || !info.inside ||
            (info.mapWidth !== undefined && (!info.mapHit || !info.mapOnLabelRow)) ||
            (!program && (!info.inline || info.height > 200 || !info.mapHit || !info.wholeWords)))) {
          failures.push(`${pathname} ${width}px: 情報欄の寸法 ${JSON.stringify(info)}`);
        }
        if (mobile) console.log(`  ${pathname} @${width}px 情報欄 ${info.height.toFixed(2)}px`);
      }
    }
  }
  // 記事の一覧: 種類を2回押してから「戻る」で、1つ前の種類に戻る事。
  {
    const cats = CATEGORY_ORDER.filter((v) => catCount(v));
    await open('/news.html', 1366, '!!document.querySelector("#category-nav a[data-category]")');
    for (const value of cats.slice(0, 2)) await evaluate(`document.querySelector('#category-nav a[data-category=${JSON.stringify(value)}]').click()`);
    await evaluate('history.back()');
    const backOk = await waitFor(`new URLSearchParams(location.search).get('category') === ${JSON.stringify(cats[0])} && document.querySelector('#category-nav a.is-active')?.dataset.category === ${JSON.stringify(cats[0])}`, 5000);
    if (!backOk) failures.push(`/news.html: 種類を2回押した後の「戻る」で ${cats[0]} に戻らない ${JSON.stringify(await evaluate('location.search'))}`);
  }
  // JS が無い時も、絞り込みのリンク（<noscript> の中の <a href>）が画面に出る事（SEO A9）。
  await cdp('Emulation.setScriptExecutionDisabled', { value: true });
  for (const [pathname, re] of [['/news.html', /[?&]category=/], ['/', /[?&]category=/], ['/en/news.html', /[?&]category=/], ['/en/index.html', /[?&]category=/]]) {
    await cdp('Page.navigate', { url: `${base}${pathname}` });
    if (!await waitFor('document.readyState === "complete"')) { failures.push(`${pathname}（JS なし）が読み込めません`); continue; }
    const links = await evaluate(`[...document.querySelectorAll('a.tax-chip')].filter((a) => a.getBoundingClientRect().width > 0).map((a) => a.getAttribute('href'))`);
    const filterLinks = links.filter((href) => re.test(href));
    if (filterLinks.length < 2) failures.push(`${pathname}（JS なし）: 見える絞り込みのリンクが ${filterLinks.length} 本 ${JSON.stringify(links)}`);
    if (pathname.startsWith('/en/') && filterLinks.some((href) => !href.startsWith('/en/'))) failures.push(`${pathname}（JS なし）: 日本語ページへのリンク ${JSON.stringify(filterLinks)}`);
  }
  for (const pathname of ['/venues.html', '/en/venues.html']) {
    await open(pathname, 390, '!!document.querySelector(".ssr-link-list")');
    if (!await evaluate(`document.querySelector('.venues-filters').offsetHeight === 0 &&
      !!document.querySelector('.ssr-link-list a[href*="/venues/"]')`)) failures.push(`${pathname}（JSなし）: 空のフィルター欄または会場リンクが消えた`);
  }
  for (const [pathname, , width] of festivalPages) {
    await open(pathname, width, '!document.documentElement.classList.contains("tj-festivals-phase3-ready")');
    const noScript = await evaluate(`({
      region: [...document.querySelectorAll('a[href]')].some((a) => new URL(a.href, location.href).searchParams.has('region')),
      height: document.querySelector('.hub-toolbar').getBoundingClientRect().height,
      links: !!document.querySelector('.ssr-link-list a[href*="/festivals/"]')
    })`);
    if (noScript.region || noScript.height !== 0 || !noScript.links) failures.push(`${pathname}（JS なし）: 地域リンクまたは空の欄が残る ${JSON.stringify(noScript)}`);
  }
  await cdp('Emulation.setScriptExecutionDisabled', { value: false });

  if (failures.length) throw new Error(failures.join('\n'));
  console.log(`  ✅ ニュースの種類・履歴・携帯タブ、フェスの時期（固定日 ${fixedDate}・空の日 ${emptyDate}）とメニュー内スクロール、会場の都市・エリア・解除・履歴、旧URLの解除、JSなしのリンク`);
} finally {
  if (ws) ws.close();
  await stopProcess(browser);
  if (server.listening) await new Promise((resolve) => server.close(resolve));
  // Chrome の子プロセスが終了直後まで一時ファイルを書き込む場合がある。
  if (profileDir) await removeProfile(profileDir);
}
