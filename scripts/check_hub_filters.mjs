#!/usr/bin/env node
/* 一覧の分け方（記事の種類・地域・時期）を実ブラウザで確かめる。2026-12 読みやすさ改修 ユニット4 で新しく作った。
   分け方（種類・地域・時期）は運営の決定と SEO の改修項目 A9。

   見る事:
   - ニュース: 種類のボタンが決まった順（ニュース → フェス・レイヴ → インタビュー → レポート → ガイド）で、
     件数はデータから数えた数、0件の種類は出ない。& は %26。押すと一言の説明が出て URL に ?category=。
     ?region=tokyo で開くと東京の記事だけ（記事の地域は festivalId のフェス → 無ければタグの地名）。
   - フェス: 地域のボタンの件数（「これから」の中で数える。0件の地域は出ない）。日付を固定して、
     時期のボタンが0件の物を出さない事、全部0件の日はボタンの代わりに「次の開催は …」の1行、
     ?when= で来て0件の時は「この期間の掲載はまだありません」とこれから全部を並べる事。
   - 会場: 地域の2段（東京 41・大阪・関西 16・その他の日本 14 の形。数はデータから数える）、
     古い ?area=TOKYO が「地域 東京」として開きエリアの段が出る事、?region=kansai で都市の段（大阪・京都）。
   - 絞り込みは <a href> で出ている（JS なしでも辿れる）。英語ページのボタンに日本語が出ない。
   - 記事ページの種類の札が、その種類の一覧へのリンク（静的に確かめる）。
   地域と範囲の作りは検査側で別に書いた（magazine.js を写さない）。 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
const JA_RE = /[぀-ヿ一-鿿]/;

// ---- 検査側の地域の作り（運営の決定: 東京は東京都だけ） ----
const TOKYO = ['tokyo', 'shibuya', 'ebisu', 'daikanyama', 'nakameguro', 'omotesando', 'jingumae', 'hatagaya'];
const KANSAI = ['osaka', 'kyoto', 'hyogo', 'nara', 'shiga', 'wakayama', 'kobe', 'shinsaibashi', 'umeda', 'kitahama', 'jingu-marutamachi'];
const ASIA_TAGS = ['asia', 'taiwan', 'thailand', 'korea', 'china', 'hongkong', 'vietnam', 'indonesia', 'philippines', 'singapore', 'malaysia', 'bali'];
const JP_PREF = ['hokkaido', 'aomori', 'iwate', 'miyagi', 'akita', 'yamagata', 'fukushima', 'ibaraki', 'tochigi', 'gunma', 'saitama', 'chiba', 'kanagawa', 'niigata', 'toyama', 'ishikawa', 'fukui', 'yamanashi', 'nagano', 'gifu', 'shizuoka', 'aichi', 'mie', 'tottori', 'shimane', 'okayama', 'hiroshima', 'yamaguchi', 'tokushima', 'kagawa', 'ehime', 'kochi', 'fukuoka', 'saga', 'nagasaki', 'kumamoto', 'oita', 'miyazaki', 'kagoshima', 'okinawa', 'kanto', 'hakuba', 'kawasaki', 'sapporo', 'nagoya', 'yokohama'];
const placeRegion = (place, country) => {
  const code = String(country || '').toUpperCase();
  if (code && code !== 'JP') return ['TW', 'TH', 'KR', 'CN', 'HK', 'VN', 'ID', 'PH', 'SG', 'MY'].includes(code) ? 'asia' : '';
  const key = String(place || '').trim().toLowerCase();
  if (!key) return '';
  if (TOKYO.includes(key)) return 'tokyo';
  if (KANSAI.includes(key)) return 'kansai';
  return 'japan';
};
const festivalsById = new Map(FESTIVALS.map((f) => [String(f.id), f]));
const articleRegions = (a) => {
  const f = a.festivalId ? festivalsById.get(String(a.festivalId)) : null;
  const fromF = f ? placeRegion(f.city, f.country) : '';
  if (fromF) return [fromF];
  const out = new Set();
  for (const tag of a.tags || []) {
    const key = String(tag).toLowerCase();
    if (TOKYO.includes(key)) out.add('tokyo');
    else if (KANSAI.includes(key)) out.add('kansai');
    else if (ASIA_TAGS.includes(key)) out.add('asia');
    else if (JP_PREF.includes(key)) out.add('japan');
  }
  return [...out];
};
const CATEGORY_ORDER = ['NEWS', 'FESTIVAL&RAVE', 'INTERVIEW', 'REPORT', 'GUIDE'];
// 仕様変更: 編集部の決定（2026-12-23）で、日本語ページも札と件数は英語だけ（説明の文は日本語のまま）。日英で同じ言葉を確かめる。
const CATEGORY_LABEL = { ALL: 'All', NEWS: 'News', 'FESTIVAL&RAVE': 'Festivals & Raves', INTERVIEW: 'Interviews', REPORT: 'Reports', GUIDE: 'Guides' };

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
async function open(pathname, width, ready) {
  await cdp('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: width < 600 ? 3 : 1, mobile: width < 600 });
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
  browser = spawn(chrome, ['--headless=new', '--no-sandbox', '--no-first-run', '--disable-extensions', `--user-data-dir=${profileDir}`, `--remote-debugging-port=${debugPort}`, 'about:blank'], { stdio: 'ignore' });
  let target;
  for (let attempt = 0; attempt < 150 && !target; attempt += 1) {
    await delay(100);
    try { target = (await (await fetch(`http://127.0.0.1:${debugPort}/json`)).json()).find((item) => item.type === 'page'); } catch { /* 起動待ち */ }
  }
  if (!target) throw new Error('Chrome DevTools のページに接続できません');
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve); ws.addEventListener('error', reject); });
  await cdp('Page.enable'); await cdp('Runtime.enable');

  // ---------- ニュース ----------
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
    const regionBefore = await evaluate(chipsIn('#region-nav a[data-region]'));
    if (regionBefore.length < 3 || regionBefore.some((c) => JA_RE.test(c.text))) failures.push(`${pathname}: 地域のボタンに日本語、または数が足りない ${JSON.stringify(regionBefore.map((c) => c.text))}`);
    const clicked = await evaluate(`(() => { document.querySelector('#category-nav a[data-category="GUIDE"]').click(); const d = document.getElementById('news-category-desc'); return { url: location.search, desc: d.hidden ? '' : d.textContent, count: document.getElementById('news-count').textContent }; })()`);
    if (!/category=GUIDE/.test(clicked.url) || !clicked.desc || !clicked.count.startsWith(String(catCount('GUIDE')))) failures.push(`${pathname}: ガイドを押した後 ${JSON.stringify(clicked)}`);
    if (JA_RE.test(clicked.desc) !== (lang === 'ja')) failures.push(`${pathname}: 種類の説明の言語が違う ${clicked.desc}`);
    if (JA_RE.test(clicked.count)) failures.push(`${pathname}: 件数に日本語 ${clicked.count}`);
    const regionChips = await evaluate(chipsIn('#region-nav a[data-region]'));
    if (regionChips.some((c) => JA_RE.test(c.text))) failures.push(`${pathname}: 種類を選んだ後の地域のボタンに日本語 ${JSON.stringify(regionChips.map((c) => c.text))}`);
  }
  for (const region of ['tokyo', 'kansai', 'asia']) {
    await open(`/news.html?region=${region}`, 1366, '!!document.querySelector("#region-nav a[data-region]")');
    const expected = ARTICLES.filter((a) => articleRegions(a).includes(region)).length;
    const got = await evaluate(`({ count: document.getElementById('news-count').textContent, active: document.querySelector('#region-nav a.is-active')?.dataset.region })`);
    if (got.active !== region || !got.count.startsWith(`${expected} `)) failures.push(`/news.html?region=${region}: ${JSON.stringify(got)} / 期待 ${expected}本`);
  }

  // ---------- フェス（日付を固定） ----------
  const festRegionCount = (date, region, filter = () => true) => upcomingOn(date).filter(filter).filter((f) => placeRegion(f.city, f.country) === region).length;
  await setFixedDate(`${emptyDate}T03:00:00.000Z`);
  for (const [pathname, lang] of [['/festivals.html', 'ja'], ['/en/festivals.html', 'en']]) {
    await open(pathname, 1366, '!!document.querySelector("#festival-phase3-tax [data-tax=region] a")');
    const state = await evaluate(`({ when: ${chipsIn('#festival-phase3-tax [data-tax=when] a')}, next: document.getElementById('festival-phase3-when-next')?.textContent || '', region: ${chipsIn('#festival-phase3-tax [data-tax=region] a')} })`);
    const first = upcomingOn(emptyDate)[0];
    const [, fm, fd] = first.range.start.split('-').map(Number);
    const expectedNext = lang === 'en' ? `Next up: ${first.name_en || first.name}, from ${fd} ${MONTHS_EN[fm - 1]}` : `次の開催は ${fm}月${fd}日、${first.name}`;
    if (state.when.length) failures.push(`${pathname} ${emptyDate}: 全部0件なのに時期のボタン ${JSON.stringify(state.when)}`);
    if (state.next !== expectedNext) failures.push(`${pathname} ${emptyDate}: 次の開催 ${JSON.stringify(state.next)} / 期待 ${JSON.stringify(expectedNext)}`);
    const expectedRegions = ['all', ...['tokyo', 'kansai', 'japan', 'asia'].filter((r) => festRegionCount(emptyDate, r))];
    if (JSON.stringify(state.region.map((c) => c.value)) !== JSON.stringify(expectedRegions)) failures.push(`${pathname}: 地域のボタン ${JSON.stringify(state.region.map((c) => c.value))} / 期待 ${JSON.stringify(expectedRegions)}（0件は出さない）`);
    for (const chip of state.region) {
      const n = chip.value === 'all' ? upcomingOn(emptyDate).length : festRegionCount(emptyDate, chip.value);
      if (!chip.text.endsWith(` ${n}`)) failures.push(`${pathname} 地域 ${chip.value}: ${chip.text} / 期待 ${n}`);
      if (chip.tag !== 'A' || !chip.href.includes(chip.value === 'all' ? 'festivals.html' : `region=${chip.value}`)) failures.push(`${pathname} 地域 ${chip.value}: <a href> でない ${JSON.stringify(chip)}`);
      if (JA_RE.test(chip.text)) failures.push(`${pathname}: 地域のボタンに日本語 ${chip.text}`);
    }
    // ?when=weekend で来て0件: 「この期間の掲載はまだありません」とこれから全部
    await open(`${pathname}?when=weekend`, 390, '!!document.querySelector("#festival-phase3-tax [data-tax=region] a")');
    const empty = await evaluate(`({ note: document.getElementById('festival-phase3-when-note').hidden ? '' : document.getElementById('festival-phase3-when-note').textContent, count: document.getElementById('festival-phase3-count').textContent, regionAll: document.querySelector('#festival-phase3-tax [data-tax=region] a[data-region=all]')?.textContent.replace(/\\s+/g, ' ').trim() || '' })`);
    // 地域の「すべて」の件数も、並べている数（時期を外した数）と同じ
    if (!empty.regionAll.endsWith(` ${upcomingOn(emptyDate).length}`)) failures.push(`${pathname}?when=weekend ${emptyDate}: 地域の「すべて」が並べている数と違う ${empty.regionAll}`);
    const expectedCount = `${upcomingOn(emptyDate).length} results`;
    if (!empty.note.includes(lang === 'en' ? 'Nothing listed for this period yet' : 'この期間の掲載はまだありません') || empty.count !== expectedCount) failures.push(`${pathname}?when=weekend ${emptyDate}: ${JSON.stringify(empty)} / 期待 ${expectedCount}`);
  }
  await setFixedDate(`${fixedDate}T03:00:00.000Z`);
  for (const [pathname, lang] of [['/festivals.html', 'ja'], ['/en/festivals.html', 'en']]) {
    await open(pathname, 1366, '!!document.querySelector("#festival-phase3-tax [data-tax=region] a")');
    const when = await evaluate(chipsIn('#festival-phase3-tax [data-tax=when] a'));
    const expectedKeys = ['all', ...KEYS.filter((k) => upcomingOn(fixedDate).some((f) => inPeriod(f, k, fixedDate)))];
    if (JSON.stringify(when.map((c) => c.value)) !== JSON.stringify(expectedKeys)) failures.push(`${pathname} ${fixedDate}: 時期のボタン ${JSON.stringify(when.map((c) => c.value))} / 期待 ${JSON.stringify(expectedKeys)}`);
    for (const chip of when) {
      const n = chip.value === 'all' ? upcomingOn(fixedDate).length : upcomingOn(fixedDate).filter((f) => inPeriod(f, chip.value, fixedDate)).length;
      if (!chip.text.endsWith(` ${n}`)) failures.push(`${pathname} 時期 ${chip.value}: ${chip.text} / 期待 ${n}`);
      if (JA_RE.test(chip.text)) failures.push(`${pathname}: 時期のボタンに日本語 ${chip.text}`);
    }
    const key = expectedKeys[1];
    const after = await evaluate(`(() => { document.querySelector('#festival-phase3-tax a[data-when=${JSON.stringify(key)}]').click(); return { url: location.search, count: document.getElementById('festival-phase3-count').textContent, links: [...document.querySelectorAll('#festival-phase3-next a[data-festival-detail-link], #festival-phase3-results a[data-festival-detail-link]')].map((a) => new URL(a.href).pathname) }; })()`);
    const expected = upcomingOn(fixedDate).filter((f) => inPeriod(f, key, fixedDate));
    const expectedPaths = expected.map((f) => `${lang === 'en' ? '/en' : ''}/festivals/${f.id}.html`);
    if (!after.url.includes(`when=${key}`) || JSON.stringify(after.links) !== JSON.stringify(expectedPaths)) failures.push(`${pathname} ${fixedDate} 時期 ${key}: ${JSON.stringify(after)} / 期待 ${JSON.stringify(expectedPaths)}`);
  }
  await open('/festivals.html?region=tokyo', 1366, '!!document.querySelector("#festival-phase3-tax [data-tax=region] a")');
  const tokyoFest = await evaluate(`document.getElementById('festival-phase3-count').textContent`);
  const tokyoWant = `${festRegionCount(fixedDate, 'tokyo')} ${festRegionCount(fixedDate, 'tokyo') === 1 ? 'result' : 'results'}`;
  if (tokyoFest !== tokyoWant) failures.push(`/festivals.html?region=tokyo: ${tokyoFest} / 期待 ${tokyoWant}`);

  // ---------- 会場 ----------
  const venueCount = (region) => VENUES.filter((v) => placeRegion(v.city, v.country) === region).length;
  for (const [pathname, lang, width] of [['/venues.html', 'ja', 1366], ['/en/venues.html', 'en', 390]]) {
    await open(pathname, width, '!!document.querySelector("#venues-region-chips a[data-value]")');
    const chips = await evaluate(chipsIn('#venues-region-chips a[data-value]'));
    const expectedValues = ['ALL', ...['tokyo', 'kansai', 'japan', 'asia'].filter((r) => venueCount(r))];
    if (JSON.stringify(chips.map((c) => c.value)) !== JSON.stringify(expectedValues)) failures.push(`${pathname}: 地域のボタン ${JSON.stringify(chips.map((c) => c.value))} / 期待 ${JSON.stringify(expectedValues)}`);
    for (const chip of chips) {
      const n = chip.value === 'ALL' ? VENUES.length : venueCount(chip.value);
      if (!chip.text.endsWith(` ${n}`)) failures.push(`${pathname} ${chip.value}: ${chip.text} / 期待 ${n}`);
      if (JA_RE.test(chip.text)) failures.push(`${pathname}: 地域のボタンに日本語 ${chip.text}`);
    }
  }
  await open('/venues.html?area=TOKYO', 1366, '!!document.querySelector("#venues-region-chips a[data-value]")');
  const legacy = await evaluate(`({ active: document.querySelector('#venues-region-chips a.is-active')?.dataset.value, subarea: !document.getElementById('venues-subarea-chips').hidden, grid: document.getElementById('venues-grid-count').textContent })`);
  if (legacy.active !== 'tokyo' || !legacy.subarea || legacy.grid !== `${venueCount('tokyo') - 1} / ${VENUES.length}`) failures.push(`/venues.html?area=TOKYO（会場ページのパンくず）: ${JSON.stringify(legacy)} / 期待 東京 ${venueCount('tokyo')}`);
  await open('/venues.html?region=kansai', 1366, '!!document.querySelector("#venues-region-chips a[data-value]")');
  const kansai = await evaluate(`({ cities: ${chipsIn('#venues-city-chips a[data-value]')}, hidden: document.getElementById('venues-city-chips').hidden, grid: document.getElementById('venues-grid-count').textContent })`);
  if (kansai.cities.some((c) => JA_RE.test(c.text))) failures.push(`/venues.html?region=kansai: 都市のボタンに日本語 ${JSON.stringify(kansai.cities.map((c) => c.text))}`);
  const kansaiCities = [...new Set(VENUES.filter((v) => placeRegion(v.city) === 'kansai').map((v) => v.city))];
  if (kansai.hidden || kansai.cities.length !== kansaiCities.length + 1 || kansai.grid !== `${venueCount('kansai') - 1} / ${VENUES.length}`) failures.push(`/venues.html?region=kansai: ${JSON.stringify(kansai)} / 期待 都市 ${kansaiCities.join('・')}`);
  // 都市の段（2段目）のボタンを実際に押し、一覧がその都市だけに絞られ、アドレスに ?area= が付く事。
  // そのあと「戻る」で ?region=kansai（都市を選ぶ前）に戻る事（段B の直し: 絞り込みは履歴に積む）。
  const cityCounts = kansaiCities.map((city) => [city, VENUES.filter((v) => v.city === city).length]).sort((a, b) => b[1] - a[1]);
  const [pickCity, pickCount] = cityCounts[0] || [];
  if (!pickCity) failures.push('/venues.html?region=kansai: 押す都市が無い');
  else {
    const clicked = await evaluate(`(() => { const a = document.querySelector('#venues-city-chips a[data-value=${JSON.stringify(pickCity)}]'); if (!a) return false; a.click(); return true; })()`);
    if (!clicked) failures.push(`/venues.html?region=kansai: 都市のボタン ${pickCity} が無い`);
    else {
      const narrowed = await waitFor(`document.getElementById('venues-grid-count').textContent === ${JSON.stringify(`${pickCount - 1} / ${VENUES.length}`)}`, 5000);
      const afterCity = await evaluate(`({ url: location.search, grid: document.getElementById('venues-grid-count').textContent, active: document.querySelector('#venues-city-chips a.is-active')?.dataset.value || '' })`);
      if (!narrowed || afterCity.active !== pickCity || !afterCity.url.includes(`area=${encodeURIComponent(pickCity)}`)) failures.push(`/venues.html?region=kansai で都市 ${pickCity} を押した: ${JSON.stringify(afterCity)} / 期待 ${pickCount - 1} / ${VENUES.length}`);
      await evaluate('history.back()');
      const backOk = await waitFor(`location.search === '?region=kansai' && document.getElementById('venues-grid-count').textContent === ${JSON.stringify(`${venueCount('kansai') - 1} / ${VENUES.length}`)}`, 5000);
      if (!backOk) failures.push(`/venues.html: 都市を押した後の「戻る」で ?region=kansai に戻らない ${JSON.stringify(await evaluate('({ url: location.search, grid: document.getElementById("venues-grid-count").textContent })'))}`);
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
  // 掲載が無い地域を ?region= で開いても、件数0のボタンを出さない（運営の決定。段B の直し）。
  for (const region of ['tokyo', 'kansai', 'japan', 'asia'].filter((r) => !FESTIVALS.some((f) => placeRegion(f.city, f.country) === r))) {
    for (const pathname of ['/festivals.html', '/en/festivals.html']) {
      await open(`${pathname}?region=${region}`, 1366, '!!document.querySelector("#festival-phase3-tax [data-tax=region] a")');
      const got = await evaluate(`({ chips: ${chipsIn('#festival-phase3-tax [data-tax=region] a')}, url: location.search })`);
      if (got.chips.some((c) => c.value === region) || got.chips.find((c) => c.active)?.value !== 'all') failures.push(`${pathname}?region=${region}: 掲載0の地域のボタンが出る ${JSON.stringify(got)}`);
    }
  }
  // JS が無い時も、絞り込みのリンク（<noscript> の中の <a href>）が画面に出る事（SEO A9）。
  await cdp('Emulation.setScriptExecutionDisabled', { value: true });
  for (const [pathname, re] of [['/news.html', /[?&](category|region)=/], ['/festivals.html', /[?&]region=/], ['/venues.html', /[?&]region=/], ['/', /[?&]category=/], ['/en/news.html', /[?&](category|region)=/], ['/en/festivals.html', /[?&]region=/], ['/en/venues.html', /[?&]region=/], ['/en/index.html', /[?&]category=/]]) {
    await cdp('Page.navigate', { url: `${base}${pathname}` });
    if (!await waitFor('document.readyState === "complete"')) { failures.push(`${pathname}（JS なし）が読み込めません`); continue; }
    const links = await evaluate(`[...document.querySelectorAll('a.tax-chip')].filter((a) => a.getBoundingClientRect().width > 0).map((a) => a.getAttribute('href'))`);
    const filterLinks = links.filter((href) => re.test(href));
    if (filterLinks.length < 2) failures.push(`${pathname}（JS なし）: 見える絞り込みのリンクが ${filterLinks.length} 本 ${JSON.stringify(links)}`);
    if (pathname.startsWith('/en/') && filterLinks.some((href) => !href.startsWith('/en/'))) failures.push(`${pathname}（JS なし）: 日本語ページへのリンク ${JSON.stringify(filterLinks)}`);
  }
  await cdp('Emulation.setScriptExecutionDisabled', { value: false });

  if (failures.length) throw new Error(failures.join('\n'));
  console.log(`  ✅ 一覧の分け方: ニュースの種類 ${CATEGORY_ORDER.filter((v) => catCount(v)).length}・地域3つ / フェスの地域と時期（固定日 ${fixedDate}・全部0件の日 ${emptyDate}）/ 会場の2段（東京 ${venueCount('tokyo')}・大阪・関西 ${venueCount('kansai')}・その他の日本 ${venueCount('japan')}、?area=TOKYO も東京、都市を押して絞れる）/ 戻るで前の絞り込み / JS なしでも絞り込みのリンク / 記事の種類の札はリンク`);
} finally {
  if (ws) ws.close();
  await stopProcess(browser);
  if (server.listening) await new Promise((resolve) => server.close(resolve));
  if (profileDir) fs.rmSync(profileDir, { recursive: true, force: true });
}
