#!/usr/bin/env node
/* TOP の「これからのフェス・レイヴ」が開催期間の重なりを使い、JA/EN と各幅で同じ結果になることを確認する。
   2026-12 読みやすさ改修で仕様変更。前はボタン「All / This week（今日から7日）/ Festival / Rave」と
   件数の表示「N events · this week」を見ていた。運営が決めた分け方のとおり、ボタンは
   「すべて／今週末／今月／来月」（範囲は日本時間）になり、件数0のボタンは出さない。
   次の開催を案内する行はどの時期にも出さない。ボタンと件数の言葉は日英とも英語。 */
import { removeProfile } from './lib/remove-profile.mjs';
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
for (const file of ['index.html', 'en/index.html', 'top-phase2.js', 'top-phase2.css']) {
  const source = fs.readFileSync(path.join(LP, file), 'utf8');
  if (/top2-next|next-festival-name|Next up:/.test(source)) throw new Error(`${file}: 次の開催の行が残っている`);
}
const hub = fs.readFileSync(path.join(LP, 'data-hub.js'), 'utf8');
const festivalMatch = hub.match(/const FESTIVALS\s*=\s*(\[[\s\S]*?\]);/);
if (!festivalMatch) throw new Error('data-hub.js の FESTIVALS が読めません');
const festivals = JSON.parse(festivalMatch[1]);
const range = (value) => {
  const [start, end = start] = String(value || '').split('/');
  return /^\d{4}-\d{2}-\d{2}$/.test(start) && /^\d{4}-\d{2}-\d{2}$/.test(end) ? { start, end } : null;
};
const addDays = (date, days) => {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
};
const lastDay = (year, month) => new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10); // month は 1〜12
// 範囲は検査側で別に書く（magazine.js の tjMagPeriodRange を写さない）。
function period(key, date) {
  const [y, m] = date.split('-').map(Number);
  const dow = new Date(`${date}T00:00:00Z`).getUTCDay(); // 0=日
  if (key === 'weekend') {
    if (dow === 5 || dow === 6 || dow === 0) return { start: date, end: addDays(date, dow === 0 ? 0 : 7 - dow) };
    return { start: addDays(date, 5 - dow), end: addDays(date, 7 - dow) };
  }
  if (key === 'month') return { start: date, end: lastDay(y, m) };
  if (key === 'next-month') { const ny = m === 12 ? y + 1 : y; const nm = m === 12 ? 1 : m + 1; return { start: `${ny}-${String(nm).padStart(2, '0')}-01`, end: lastDay(ny, nm) }; }
  return null;
}
const fixedRange = festivals.map((festival) => ({ ...festival, range: range(festival.date) })).filter((festival) => festival.range);
const KEYS = ['weekend', 'month', 'next-month'];
const expectedFor = (date, key) => {
  const upcoming = fixedRange.filter((festival) => festival.range.end >= date).sort((a, b) => a.range.start.localeCompare(b.range.start));
  if (key === 'all') return upcoming;
  const r = period(key, date);
  return upcoming.filter((festival) => festival.range.start <= r.end && festival.range.end >= r.start);
};
// 範囲の作りの自己確認（曜日ごと・月末・年末）
const periodCases = [
  ['2026-12-14', 'weekend', '2026-12-18', '2026-12-20'], // 月
  ['2026-12-17', 'weekend', '2026-12-18', '2026-12-20'], // 木
  ['2026-12-18', 'weekend', '2026-12-18', '2026-12-20'], // 金
  ['2026-12-20', 'weekend', '2026-12-20', '2026-12-20'], // 日
  ['2026-02-10', 'month', '2026-02-10', '2026-02-28'],
  ['2026-12-18', 'next-month', '2027-01-01', '2027-01-31'],
];
for (const [date, key, start, end] of periodCases) {
  const r = period(key, date);
  if (r.start !== start || r.end !== end) throw new Error(`検査側の範囲の作りが誤り: ${date} ${key} ${JSON.stringify(r)}`);
}
// 少なくとも時期のボタンが2つ出る日（固定日）と、全部0件の日（emptyDate）を探す。
const searchDays = Array.from({ length: 730 }, (_, offset) => addDays('2026-01-01', offset));
// 固定日は月の1日を選ぶ。前日（前の月の末日）と「今月・来月」の中身が変わるので、日本時間で数えているかを確かめられる。
const nonEmptyKeys = (date) => KEYS.filter((key) => expectedFor(date, key).length).length;
const firstDays = searchDays.filter((date) => date.endsWith('-01'));
const fixedDate = firstDays.find((date) => nonEmptyKeys(date) === 3) || firstDays.find((date) => nonEmptyKeys(date) >= 2);
const emptyDate = searchDays.find((date) => KEYS.every((key) => expectedFor(date, key).length === 0) && expectedFor(date, 'all').length > 0);
if (!fixedDate) throw new Error('時期のボタンが2つ以上出る日を見つけられません');
if (!emptyDate) throw new Error('今週末・今月・来月が全部0件で、これからの開催がある日を見つけられません');
const fixedIso = `${fixedDate}T03:00:00.000Z`;
// 日本時間の確かめ: UTC では前日の 16:00（日本時間では fixedDate の 01:00、ロサンゼルスでは前日の 08:00）
const jstEdgeIso = `${addDays(fixedDate, -1)}T16:00:00.000Z`;
const LABELS = { all: ['All', 'upcoming'], weekend: ['This weekend', 'this weekend'], month: ['This month', 'this month'], 'next-month': ['Next month', 'next month'] };
const MAX = 6;

const chromeCandidates = [
  process.env.CHROME,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  'google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser',
].filter(Boolean);
const chrome = chromeCandidates.find((candidate) => candidate.includes('/')
  ? fs.existsSync(candidate) : spawnSync('which', [candidate]).status === 0);
if (!chrome) throw new Error('Chrome/Chromium が見つかりません');

const MIME = { '.html': 'text/html;charset=utf-8', '.js': 'text/javascript;charset=utf-8', '.css': 'text/css;charset=utf-8', '.json': 'application/json' };
const server = http.createServer((request, response) => {
  const pathname = decodeURIComponent(new URL(request.url, 'http://check.local').pathname);
  const relative = pathname === '/' ? 'index.html' : pathname === '/en/' ? 'en/index.html' : pathname.replace(/^\/+/, '');
  const file = path.join(LP, relative);
  if (!file.startsWith(`${LP}${path.sep}`) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    response.writeHead(404); response.end(); return;
  }
  response.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  response.end(fs.readFileSync(file));
});

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => { const port = probe.address().port; probe.close(() => resolve(port)); });
  });
}

let browser;
let ws;
let profileDir;
let cdpId = 0;
const skipTopIntro = `try { if (location.pathname === '/' || location.pathname === '/index.html' || location.pathname === '/en/' || location.pathname === '/en/index.html') sessionStorage.setItem('tj-intro', '1'); } catch (e) {}`;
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
async function waitFor(expression) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (await evaluate(expression)) return true;
    await delay(100);
  }
  return false;
}
async function stopProcess(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  child.kill('SIGTERM');
  await delay(300);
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
async function openPage(base, pathname, width) {
  await cdp('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: width === 390 ? 3 : 1, mobile: width === 390 });
  await cdp('Page.navigate', { url: `${base}${pathname}` });
  if (!await waitFor('document.readyState === "complete" && !!document.querySelector("#top-phase2")')) throw new Error(`${pathname} が読み込めません`);
}
async function inspectFilter(filter) {
  return evaluate(`(() => {
    const button = document.querySelector('#top2-chips .chip[data-filter=${JSON.stringify(filter)}]');
    if (button) button.click();
    const grid = document.querySelector('.top2-festival-grid');
    return {
      links: [...grid.querySelectorAll('a.top2-festival-card')].map((link) => new URL(link.href).pathname),
      count: document.querySelector('.top2-upcoming-count')?.textContent || '',
    };
  })()`);
}
async function inspectPeople() {
  return evaluate(`(() => {
    const hrefs = (selector) => [...document.querySelectorAll(selector)].map((a) => a.getAttribute('href'));
    const columns = (selector) => getComputedStyle(document.querySelector(selector)).gridTemplateColumns.split(' ').length;
    const button = document.getElementById('top2-shuffle');
    const before = hrefs('#top2-artists a');
    button.focus();
    button.click();
    return {
      before, after: hrefs('#top2-artists a'), venues: hrefs('#top2-venues a'),
      peopleColumns: columns('#top2-people'), artistColumns: columns('#top2-artists'),
      featureColumns: columns('#top2-featured-grid'),
      all: hrefs('#top2-people .top2-head a'),
      lazy: [...document.querySelectorAll('#top2-people img, #top2-featured img')].every((img) => img.loading === 'lazy'),
      venuePhotos: document.querySelectorAll('#top2-venues img').length,
      button: button.tagName === 'BUTTON' && button.getAttribute('aria-label') === 'Shuffle artists'
        && button.getBoundingClientRect().height >= 44 && document.activeElement === button,
      status: document.querySelector('#top2-shuffle-status[role="status"]')?.textContent,
    };
  })()`);
}
async function chipState() {
  return evaluate(`(() => {
    const chips = document.getElementById('top2-chips');
    const next = !!document.querySelector('#top2-next, .top2-next') || document.body.textContent.includes('Next up:');
    return { hidden: chips.hidden, keys: [...chips.querySelectorAll('.chip')].map((b) => b.dataset.filter), labels: [...chips.querySelectorAll('.chip')].map((b) => b.textContent.trim()), next };
  })()`);
}
const countText = (lang, n, key) => n > MAX ? `${MAX} of ${n} events` : `${n} ${n === 1 ? 'event' : 'events'} · ${LABELS[key][1]}`;

try {
  const port = await freePort();
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  const debugPort = await freePort();
  profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tj-top-week-'));
  browser = spawn(chrome, ['--headless=new', '--no-sandbox', '--no-first-run', '--disable-extensions', `--user-data-dir=${profileDir}`, `--remote-debugging-port=${debugPort}`, 'about:blank'], { stdio: 'ignore' });
  let target;
  for (let attempt = 0; attempt < 300 && !target; attempt += 1) {
    await delay(100);
    try { target = (await (await fetch(`http://127.0.0.1:${debugPort}/json`)).json()).find((item) => item.type === 'page'); } catch { /* 起動待ち */ }
  }
  if (!target) throw new Error('Chrome DevTools のページに接続できません');
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve); ws.addEventListener('error', reject); });
  await cdp('Page.enable'); await cdp('Runtime.enable');
  await cdp('Page.addScriptToEvaluateOnNewDocument', { source: skipTopIntro });
  await setFixedDate(fixedIso);
  const failures = [];
  const shownKeys = ['all', ...KEYS.filter((key) => expectedFor(fixedDate, key).length)];
  async function checkDate(iso, views) {
    await setFixedDate(iso);
    for (const [pathname, lang] of [['/', 'ja'], ['/en/', 'en']]) {
      for (const width of views) {
        await openPage(`http://127.0.0.1:${port}`, pathname, width);
        const label = `${iso} ${pathname} ${width}px`;
        const chips = await chipState();
        if (JSON.stringify(chips.keys) !== JSON.stringify(shownKeys)) failures.push(`${label}: ボタン ${JSON.stringify(chips.keys)} / 期待 ${JSON.stringify(shownKeys)}（0件のボタンは出さない）`);
        const expectedLabels = shownKeys.map((key) => LABELS[key][0]);
        if (JSON.stringify(chips.labels) !== JSON.stringify(expectedLabels)) failures.push(`${label}: ボタンの名前 ${JSON.stringify(chips.labels)}`);
        if (chips.hidden || chips.next) failures.push(`${label}: ボタンが非表示か、次の開催の行が残っている ${JSON.stringify(chips)}`);
        for (const key of [...shownKeys.slice(1), 'all']) {
          const actual = await inspectFilter(key);
          const expected = expectedFor(fixedDate, key);
          const expectedPaths = expected.slice(0, MAX).map((festival) => `${lang === 'en' ? '/en' : ''}/festivals/${festival.id}.html`);
          if (JSON.stringify(actual.links) !== JSON.stringify(expectedPaths)) failures.push(`${label} ${key}: links ${JSON.stringify(actual.links)} / expected ${JSON.stringify(expectedPaths)}`);
          if (actual.count !== countText(lang, expected.length, key)) failures.push(`${label} ${key}: count ${actual.count} / expected ${countText(lang, expected.length, key)}`);
        }
      }
    }
  }
  await checkDate(fixedIso, [390, 1440]);
  // 現行データで、日英のPCとスマホの配置、リンク、操作を確認する。
  await setFixedDate('2026-12-27T03:00:00Z');
  for (const prefix of ['', '/en']) {
    for (const width of [390, 860, 1440]) {
      await openPage(`http://127.0.0.1:${port}`, `${prefix}/`, width);
      const storiesOnSameRow = await evaluate(`document.fonts.ready.then(() => {
        const head = document.querySelector('#top2-stories .top2-head');
        const title = head.querySelector('h2').getBoundingClientRect();
        const link = head.querySelector('a').getBoundingClientRect();
        return link.width > 0 && link.left >= title.right &&
          link.top < title.bottom && link.bottom > title.top &&
          Math.abs(link.right - head.getBoundingClientRect().right) < 1;
      })`);
      if (!storiesOnSameRow) failures.push(`${prefix}/ ${width}px: Stories と All stories が同じ行にない`);
      const people = await inspectPeople();
      const label = `${prefix}/ ${width}px`;
      for (const [type, links] of [['artists', people.before], ['artists', people.after], ['venues', people.venues]]) {
        const base = `${prefix}/${type}/`;
        if (links.length !== 6 || new Set(links).size !== 6 || !links.every((link) => link.startsWith(base) && link.endsWith('.html'))) {
          failures.push(`${label}: ${type} の件数かリンクが不正 ${JSON.stringify(links)}`);
        }
      }
      if (!people.button || !people.status || JSON.stringify(people.after) === JSON.stringify(people.before)) failures.push(`${label}: Shuffle が動かない`);
      if (!people.lazy || people.venuePhotos !== 6) failures.push(`${label}: 写真または遅延読み込みが不足`);
      const columns = width <= 860 ? 1 : 2;
      if (people.artistColumns !== 3 || people.peopleColumns !== columns || people.featureColumns !== 2) failures.push(`${label}: 列数が不正 ${JSON.stringify(people)}`);
      if (JSON.stringify(people.all) !== JSON.stringify([`${prefix}/artists.html`, `${prefix}/venues.html`])) failures.push(`${label}: 一覧リンクが不正`);
    }
  }
  // 日本時間の境目: 端末の時計をロサンゼルスにすると、端末の日付は前日（前の月の末日）になる。
  // 日本時間で数えていれば、結果は固定日と同じになる。
  const previousDiffers = ['all', ...KEYS].some((key) => JSON.stringify(expectedFor(addDays(fixedDate, -1), key).map((f) => f.id)) !== JSON.stringify(expectedFor(fixedDate, key).map((f) => f.id)));
  if (!previousDiffers) failures.push(`固定日 ${fixedDate} と前日で結果が同じなので、日本時間の確かめにならない（固定日の選び方を見直す）`);
  await cdp('Emulation.setTimezoneOverride', { timezoneId: 'America/Los_Angeles' });
  await checkDate(jstEdgeIso, [1440]);
  await cdp('Emulation.setTimezoneOverride', { timezoneId: '' });
  // 全部0件の日: ボタンと次の開催の行を出さず、「すべて」の一覧を出す
  await setFixedDate(`${emptyDate}T03:00:00.000Z`);
  for (const [pathname, lang] of [['/', 'ja'], ['/en/', 'en']]) {
    await openPage(`http://127.0.0.1:${port}`, pathname, 390);
    const chips = await chipState();
    if (!chips.hidden || chips.keys.length) failures.push(`${pathname} empty ${emptyDate}: ボタンが出ている ${JSON.stringify(chips)}`);
    if (chips.next) failures.push(`${pathname} empty ${emptyDate}: 次の開催の行が残っている`);
    const all = await inspectFilter('all');
    const allExpected = expectedFor(emptyDate, 'all');
    if (all.links.length !== Math.min(MAX, allExpected.length) || all.count !== countText(lang, allExpected.length, 'all')) failures.push(`${pathname} empty ${emptyDate}: すべて ${JSON.stringify(all)}`);
  }
  if (failures.length) throw new Error(failures.join('\n'));
  console.log(`  ✅ TOP これからのフェス・レイヴ: JA/EN × 390/1440, 固定日 ${fixedDate}（ボタン ${shownKeys.join('/')}、日本時間の境目も同じ結果）/ 全部0件の日 ${emptyDate}（ボタンなし）`);
} finally {
  if (ws) ws.close();
  await stopProcess(browser);
  if (server.listening) await new Promise((resolve) => server.close(resolve));
  if (profileDir) await removeProfile(profileDir);
}
