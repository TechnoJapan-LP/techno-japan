#!/usr/bin/env node
/* Mobile language-toggle smoke guard.
 * Opens the hamburger menu at phone widths and checks the rendered toggle,
 * rather than merely looking for its markup in the source.
 *
 * 2026-12 読みやすさ改修で仕様を足した。前は「見えて押せるか」だけを見ていた。
 * 2026-12-18 に全種類のページで切替を試したら、英語の一覧（news / festivals / artists /
 * venues / about / submit / writers / favorites）の携帯のメニューの「JA」が英語の自分自身を
 * 指していた。見えて押せても行き先が違えば切替にならないので、行き先も見る:
 *   - 相手の言語の同じページ（/x.html ⇔ /en/x.html、トップは / ⇔ /en/index.html）を指す
 *   - 絞り込み付きのアドレス（?category= 等）で開いた時は、その ?… を引き継ぐ（common.js）
 */
import { SHOW_TOUR } from './build-detail-pages.mjs';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const widths = [375, 390];
const pages = [
  '/', '/news.html', '/festivals.html', '/artists.html', '/venues.html',
  '/about.html', '/submit.html', '/writers.html', '/en/about.html', '/en/submit.html', '/en/writers.html',
  '/festivals/matricaria.html',
  '/en/index.html', '/en/news.html', '/en/festivals.html', '/en/artists.html',
  '/en/venues.html', '/en/festivals/matricaria.html',
  '/news.html?category=festival', '/en/festivals.html?season=summer',
  // 2026-12 ユニット6: ツアーのページ（台本の page() で日英を作る）
  ...(SHOW_TOUR ? ['/tour.html', '/en/tour.html'] : []),
];
const pathOnly = (p) => p.split(/[?#]/)[0];
const queryOf = (p) => { const i = p.indexOf('?'); return i < 0 ? '' : p.slice(i); };
/* 相手の言語の同じページのパス */
function otherLangPath(p) {
  const bare = pathOnly(p);
  if (bare === '/' || bare === '/index.html') return '/en/index.html';
  if (bare === '/en/index.html' || bare === '/en/') return '/';
  if (bare.startsWith('/en/')) return bare.slice(3);
  return '/en' + bare;
}

function chromePath() {
  for (const p of [
    process.env.CHROME,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    'google-chrome', 'chromium', 'chromium-browser',
  ].filter(Boolean)) {
    try { execFileSync(p, ['--version'], { stdio: 'ignore' }); return p; } catch {}
  }
  throw new Error('Chrome/Chromium が見つかりません');
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}

async function cdp(ws, method, params = {}) {
  const id = ++cdp.nextId;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => {
    const onMessage = (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id !== id) return;
      ws.removeEventListener('message', onMessage);
      if (msg.error) reject(new Error(JSON.stringify(msg.error))); else resolve(msg.result);
    };
    ws.addEventListener('message', onMessage);
  });
}
cdp.nextId = 0;
const skipTopIntro = `try { if (location.pathname === '/' || location.pathname === '/index.html' || location.pathname === '/en/' || location.pathname === '/en/index.html') sessionStorage.setItem('tj-intro', '1'); } catch (e) {}`;

async function waitForPageReady(ws, expectedPath, timeout = 15000) {
  const end = Date.now() + timeout;
  let last = { pathname: '(unavailable)', readyState: '(unavailable)', hamburger: false };
  while (Date.now() < end) {
    try {
      const out = await cdp(ws, 'Runtime.evaluate', {
        expression: `(() => ({
          pathname: location.pathname,
          readyState: document.readyState,
          hamburger: Boolean(document.querySelector('.nav-hamburger')),
        }))()`,
        returnByValue: true,
      });
      const value = out.result?.value;
      if (value) {
        last = value;
        if (value.pathname === expectedPath && value.readyState !== 'loading' && value.hamburger) {
          return { ok: true };
        }
      }
    } catch {}
    await delay(100);
  }
  return { ok: false, last };
}

const port = await freePort();
const http = spawn(process.execPath, ['-e', `require('http').createServer((q,r)=>{const u=(q.url||'/').split('?')[0].replace(/^\\/+/, '')||'index.html'; require('fs').createReadStream(require('path').join(${JSON.stringify(root + '/LP')},u)).on('error',()=>{r.statusCode=404;r.end()}).pipe(r)}).listen(${port},'127.0.0.1')`], { stdio: 'ignore' });
const chrome = spawn(chromePath(), [
  '--headless=new', '--no-sandbox', '--disable-gpu', '--no-first-run', '--disable-extensions',
  `--remote-debugging-port=${port + 1}`, 'about:blank',
], { stdio: 'ignore' });

try {
  let target;
  for (let i = 0; i < 300 && !target; i++) {
    await delay(100);
    try { target = (await (await fetch(`http://127.0.0.1:${port + 1}/json`)).json()).find(t => t.type === 'page'); } catch {}
  }
  if (!target) throw new Error('Chrome DevTools のページに接続できません');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve); ws.addEventListener('error', reject); });
  await cdp(ws, 'Page.enable');
  await cdp(ws, 'Runtime.enable');
  await cdp(ws, 'Page.addScriptToEvaluateOnNewDocument', { source: skipTopIntro });
  let passed = 0;
  const failures = [];
  for (const width of widths) {
    await cdp(ws, 'Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: true });
    for (const page of pages) {
      await cdp(ws, 'Page.navigate', { url: `http://127.0.0.1:${port}${page}` });
      const loaded = await waitForPageReady(ws, pathOnly(page));
      if (!loaded.ok) {
        const { pathname, readyState, hamburger } = loaded.last;
        failures.push(`${width}px ${page}: page not loaded (pathname=${pathname}, readyState=${readyState}, hamburger=${hamburger})`);
        continue;
      }
      const expr = `(async () => {
        const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
        const waitUntil = async (predicate, timeout) => {
          const end = Date.now() + timeout;
          while (Date.now() < end) {
            if (predicate()) return true;
            await wait(100);
          }
          return predicate();
        };
        if (!await waitUntil(() => document.readyState !== 'loading' && document.querySelector('.nav-hamburger'), 10000)) {
          return {ok:false,reason:'hamburger missing'};
        }
        const b = document.querySelector('.nav-hamburger');
        if (!await waitUntil(() => document.readyState === 'complete', 5000)) {
          return {ok:false,reason:'document not ready'};
        }
        const menuOpened = () => {
          const overlay = document.querySelector('.nav-overlay');
          const e = document.querySelector('.nav-overlay .nav-lang');
          return overlay?.classList.contains('active') || (e && getComputedStyle(e).visibility !== 'hidden');
        };
        b.click();
        let opened = await waitUntil(menuOpened, 3000);
        if (!opened) {
          b.click();
          opened = await waitUntil(menuOpened, 3000);
        }
        if (!opened) return {ok:false,reason:'menu not open'};
        const e = document.querySelector('.nav-overlay .nav-lang');
        if (!e) return {ok:false,reason:'overlay toggle missing'};
        const s=getComputedStyle(e),r=e.getBoundingClientRect(),a=e.querySelector('a'),ar=a&&a.getBoundingClientRect();
        const ok=s.display!=='none'&&s.visibility!=='hidden'&&Number(s.opacity)>0&&r.width>=44&&r.height>=44&&!!a&&ar.width>=44&&ar.height>=44;
        return {ok,reason:ok?'':('style='+s.display+'/'+s.visibility+'/'+s.opacity+' rect='+r.width+'x'+r.height+' link='+(ar&&ar.width)+'x'+(ar&&ar.height)),rect:[r.width,r.height],href:a&&a.getAttribute('href')};
      })()`;
      let out;
      try {
        out = await cdp(ws, 'Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
      } catch (error) {
        failures.push(`${width}px ${page}: Runtime.evaluate failed: ${error.message}`);
        continue;
      }
      const value = out.result?.value || { ok: false, reason: 'no result' };
      if (value.ok) {
        const want = otherLangPath(page) + queryOf(page);
        const got = String(value.href || '').replace(/^https?:\/\/[^/]+/, '');
        const norm = (h) => h.replace(/^\/index\.html(?=$|[?#])/, '/');
        if (norm(got) !== norm(want)) { value.ok = false; value.reason = `toggle points to ${got || '(none)'} (want ${want})`; }
      }
      if (value.ok) passed++; else failures.push(`${width}px ${page}: ${value.reason}`);
    }
  }
  console.log(`mobile_language_toggles: ${passed}/${widths.length * pages.length}`);
  if (failures.length) { for (const f of failures) console.error(`✗ ${f}`); process.exitCode = 1; }
} finally {
  chrome.kill('SIGTERM');
  http.kill('SIGTERM');
}
