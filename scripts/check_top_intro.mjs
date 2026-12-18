#!/usr/bin/env node
/* TOP の最初の画面（ブラウザで確かめる）。
   2026-12 読みやすさ改修で仕様変更。前は 5秒のロゴの動き（#tj-intro）の再生・Skip・reduce と、
   横に流れる4枚（.top2-lead）のスクロールを見ていた。運営の決定（決定事項.md §2）で演出をやめたので、
   次を確かめる形に書き換えた（名前は preflight の他の行と揃えるため変えない）。
   1. index.html・en/index.html と top-phase2.css・top-phase2.js に、#tj-intro・tj-intro-tpl・.top2-lead・
      .top2-panel・.top2-marquee・tjMagPinnedCarousel の呼び出しが無い。
   2. 幅 1366×768 と 390×844 で、スクロール0の時に h1・件数の1行・主役の記事の題が画面の中に見える。
   3. h1 は1ページに1つ。横スクロールが出ない。console に error が出ない。
   4. featured の記事が1本も無いデータでも、主役の区画が空にならない（一番新しい記事が主役になる）。 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn, spawnSync} from 'node:child_process';
import {createServer} from 'node:net';
import {setTimeout as wait} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const LP = path.join(ROOT, 'LP');
const failures = [];

// 1. 静的な確かめ（CSS・JS はコメントを除いて見る）
const stripComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/<!--[\s\S]*?-->/g, '');
const removed = ['tj-intro', 'tj-intro-tpl', 'top2-lead', 'top2-panel', 'top2-marquee', 'top2-site-title', 'tjMagPinnedCarousel'];
for (const file of ['index.html', 'en/index.html', 'top-phase2.css', 'top-phase2.js']) {
  const text = stripComments(fs.readFileSync(path.join(LP, file), 'utf8'));
  for (const needle of removed) if (text.includes(needle)) failures.push(`${file}: 外したはずの ${needle} が残っている`);
}
for (const file of ['index.html', 'en/index.html']) {
  const html = fs.readFileSync(path.join(LP, file), 'utf8');
  const h1s = html.match(/<h1\b/g) || [];
  if (h1s.length !== 1) failures.push(`${file}: h1 が ${h1s.length} 個（1個必須）`);
  if (/<h1[^>]*>[^<]*—/.test(html)) failures.push(`${file}: h1 にエムダッシュ`);
  if (!/<section class="top2-what tj-dark">/.test(html)) failures.push(`${file}: h1 と件数の黒い帯（.top2-what.tj-dark）が無い`);
  if (!/<section class="top2-feature tj-dark" id="top2-feature">/.test(html)) failures.push(`${file}: 主役の黒い区画（#top2-feature.tj-dark）が無い`);
  if (!/<aside class="[^"]*top2-sponsor[^"]*" id="top2-sponsor" hidden/.test(html)) failures.push(`${file}: 協賛の枠が hidden で置かれていない`);
}
// 協賛の札は「協賛」（決定事項 §7。「広告 PR」にしない）
if (!fs.readFileSync(path.join(LP, 'index.html'), 'utf8').includes('<span class="top2-sponsor-label">協賛</span>')) failures.push('index.html: 協賛の枠の札が「協賛」でない');

// 2〜4. ブラウザ
const chromeCandidates = [process.env.CHROME, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', 'google-chrome', 'chromium', 'chromium-browser'].filter(Boolean);
const chrome = chromeCandidates.find((candidate) => candidate.includes('/') ? fs.existsSync(candidate) : spawnSync('which', [candidate]).status === 0);
if (!chrome) throw new Error('Chrome/Chromium が見つかりません');

let noFeatured = false;
const MIME = {'.html': 'text/html;charset=utf-8', '.js': 'text/javascript;charset=utf-8', '.css': 'text/css;charset=utf-8', '.json': 'application/json', '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.woff2': 'font/woff2'};
const server = http.createServer((request, response) => {
  const pathname = decodeURIComponent(new URL(request.url, 'http://check.local').pathname);
  const relative = pathname === '/' ? 'index.html' : pathname === '/en/' ? 'en/index.html' : pathname.replace(/^\/+/, '');
  const file = path.join(LP, relative);
  if (!file.startsWith(`${LP}${path.sep}`) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { response.writeHead(404); response.end(); return; }
  let body = fs.readFileSync(file);
  if (noFeatured && relative === 'data-hub.js') {
    body = Buffer.from(String(body).split('\n').map((line) => {
      if (!line.startsWith('const ARTICLES = ')) return line;
      const list = JSON.parse(line.slice('const ARTICLES = '.length, -1)).map((article) => { const copy = {...article}; delete copy.featured; return copy; });
      return `const ARTICLES = ${JSON.stringify(list)};`;
    }).join('\n'));
  }
  response.writeHead(200, {'Content-Type': MIME[path.extname(file)] || 'application/octet-stream'});
  response.end(body);
});
function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => { const port = probe.address().port; probe.close(() => resolve(port)); });
  });
}

let browser; let ws; let profileDir; let id = 0;
function cdp(method, params = {}) {
  const request = ++id;
  ws.send(JSON.stringify({id: request, method, params}));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`CDP timeout: ${method}`)), 20000);
    const onMessage = (event) => {
      const message = JSON.parse(event.data);
      if (message.id !== request) return;
      clearTimeout(timer); ws.removeEventListener('message', onMessage);
      message.error ? reject(new Error(JSON.stringify(message.error))) : resolve(message.result);
    };
    ws.addEventListener('message', onMessage);
  });
}
async function evaluate(expression) {
  const result = await cdp('Runtime.evaluate', {expression, returnByValue: true, awaitPromise: true});
  if (result.exceptionDetails) throw new Error(`evaluate failed: ${result.exceptionDetails.exception?.description || result.exceptionDetails.text}`);
  return result.result?.value;
}
async function open(url) {
  await cdp('Page.navigate', {url});
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (await evaluate("document.readyState === 'complete' && !!document.querySelector('#top2-feature-lead')")) return;
    await wait(50);
  }
  throw new Error(`${url} が読み込めません`);
}
const firstViewScript = `(() => {
  const box = (selector) => { const el = document.querySelector(selector); if (!el) return null; const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return {top: r.top, bottom: r.bottom, width: r.width, height: r.height, visible: s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0, text: el.textContent.trim().slice(0, 80)}; };
  const nav = document.querySelector('body > nav').getBoundingClientRect();
  return {scrollY, innerHeight, navBottom: nav.bottom, h1Count: document.querySelectorAll('h1').length,
    h1: box('h1.top2-title'), counts: box('#top2-counts'), leadTitle: box('.top2-feature-title'),
    rows: document.querySelectorAll('#top2-feature-rows .top2-feature-row').length,
    overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth};
})()`;
function inView(item, view) {
  return item && item.visible && item.width > 0 && item.height > 0 && item.top >= view.navBottom - 1 && item.bottom <= view.innerHeight;
}

try {
  const port = await freePort();
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  const debugPort = await freePort();
  profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tj-top-first-'));
  browser = spawn(chrome, ['--headless=new', '--no-sandbox', '--disable-gpu', '--no-first-run', '--disable-extensions', `--user-data-dir=${profileDir}`, `--remote-debugging-port=${debugPort}`, 'about:blank'], {stdio: 'ignore'});
  let target;
  for (let attempt = 0; attempt < 60 && !target; attempt += 1) {
    await wait(100);
    try { target = (await (await fetch(`http://127.0.0.1:${debugPort}/json`)).json()).find((item) => item.type === 'page'); } catch {}
  }
  if (!target) throw new Error('CDP page unavailable');
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve); ws.addEventListener('error', reject); });
  await cdp('Runtime.enable'); await cdp('Page.enable');
  const errors = [];
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (message.method === 'Runtime.consoleAPICalled' && ['error', 'assert'].includes(message.params.type)) errors.push(message.params.args?.map((arg) => arg.value || arg.description).join(' '));
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails?.exception?.description || message.params.exceptionDetails?.text);
  });
  const views = [{name: 'PC 1366×768', width: 1366, height: 768, mobile: false, dpr: 1}, {name: '携帯 390×844', width: 390, height: 844, mobile: true, dpr: 3}];
  let checked = 0;
  for (const view of views) {
    await cdp('Emulation.setDeviceMetricsOverride', {width: view.width, height: view.height, deviceScaleFactor: view.dpr, mobile: view.mobile});
    for (const page of ['/', '/en/index.html']) {
      await open(`http://127.0.0.1:${port}${page}`);
      await wait(300);
      const v = await evaluate(firstViewScript);
      const label = `${view.name} ${page}`;
      if (v.scrollY !== 0) failures.push(`${label}: 開いた時に scrollY=${v.scrollY}`);
      if (v.h1Count !== 1) failures.push(`${label}: h1 が ${v.h1Count} 個`);
      if (!inView(v.h1, v)) failures.push(`${label}: h1 が最初の画面に見えない ${JSON.stringify(v.h1)}`);
      if (!inView(v.counts, v) || !/\d/.test(v.counts?.text || '')) failures.push(`${label}: 件数の1行が最初の画面に見えない ${JSON.stringify(v.counts)}`);
      if (!inView(v.leadTitle, v) || !v.leadTitle.text) failures.push(`${label}: 主役の記事の題が最初の画面に見えない ${JSON.stringify(v.leadTitle)} innerHeight=${v.innerHeight}`);
      if (v.rows !== 4) failures.push(`${label}: 新着の行が ${v.rows} 本（4本必須）`);
      if (v.overflowX > 0) failures.push(`${label}: 横にはみ出し ${v.overflowX}px`);
      checked += 1;
    }
  }
  noFeatured = true;
  await cdp('Network.enable');
  await cdp('Network.setCacheDisabled', {cacheDisabled: true});
  await open(`http://127.0.0.1:${port}/?no-featured=1`);
  const fallback = await evaluate(`(() => {
    const live = ARTICLES.filter((a) => a && a.id && String(a.status || '').toLowerCase() !== 'draft').sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
    const link = document.querySelector('#top2-feature-lead a.top2-feature-main');
    return {featured: live.filter((a) => a.featured === true || String(a.featured).toLowerCase() === 'true').length, newest: live[0] && live[0].id, href: link && link.getAttribute('href')};
  })()`);
  if (fallback.featured !== 0 || !fallback.href || !fallback.href.endsWith(`/articles/${fallback.newest}.html`)) failures.push(`featured 0本の模擬で主役が一番新しい記事にならない: ${JSON.stringify(fallback)}`);
  if (errors.length) failures.push(`console error: ${errors.join(' | ')}`);
  console.log(`check_top_intro: ${failures.length ? 'FAIL' : 'PASS'}`);
  if (failures.length) { failures.forEach((failure) => console.error(`✗ ${failure}`)); process.exitCode = 1; }
  else console.log(`  演出の取り外し・最初の画面（${checked}画面）・h1 1つ・横はみ出し0・featured 0本の模擬（主役=${fallback.newest}）・console を確認`);
} finally {
  if (ws) ws.close();
  if (browser) browser.kill('SIGTERM');
  if (server.listening) await new Promise((resolve) => server.close(resolve));
  await wait(300);
  if (profileDir) fs.rmSync(profileDir, {recursive: true, force: true});
}
