#!/usr/bin/env node
/* Search modal smoke guard for the mobile menu path.
 * This is intentionally kept as a preflight check but is not run in restricted
 * environments that cannot bind a local server or launch Chrome.
 */
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const pages = [
  '/', '/en/index.html',
  '/about.html', '/submit.html', '/writers.html',
  '/en/about.html', '/en/submit.html', '/en/writers.html',
  '/articles/labyrinth-2026-info.html', '/festivals/matricaria.html',
];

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
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

async function cdp(ws, method, params = {}, page) {
  const id = ++cdp.nextId;
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      ws.removeEventListener('message', onMessage);
      reject(new Error(`CDP ${method} timed out after 15s${page ? ` while checking ${page}` : ''}`));
    }, 15000);
    const onMessage = (event) => {
      let message;
      try { message = JSON.parse(event.data); } catch (error) { clearTimeout(timeout); ws.removeEventListener('message', onMessage); reject(error); return; }
      if (message.id !== id) return;
      clearTimeout(timeout);
      ws.removeEventListener('message', onMessage);
      if (message.error) reject(new Error(JSON.stringify(message.error)));
      else resolve(message.result);
    };
    ws.addEventListener('message', onMessage);
    ws.send(JSON.stringify({ id, method, params }));
  });
}
cdp.nextId = 0;
async function waitForHeader(ws, expectedUrl, page) {
  for (let i = 0; i < 100; i++) {
    const ready = await cdp(ws, 'Runtime.evaluate', { expression: `(document.readyState !== 'loading' && location.href === ${JSON.stringify(expectedUrl)} && !!document.querySelector('.nav-hamburger'))`, returnByValue: true }, page);
    if (ready.result?.value) return true;
    await delay(100);
  }
  return false;
}
const skipTopIntro = `try { if (location.pathname === '/' || location.pathname === '/index.html' || location.pathname === '/en/' || location.pathname === '/en/index.html') sessionStorage.setItem('tj-intro', '1'); } catch (e) {}`;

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

  for (const page of pages) {
    console.log(`search_modal: checking ${page}`);
    const url = `http://127.0.0.1:${port}${page}`;
    await cdp(ws, 'Page.navigate', { url }, page);
    let headerReady = await waitForHeader(ws, url, page);
    if (!headerReady) {
      await cdp(ws, 'Page.navigate', { url }, page);
      headerReady = await waitForHeader(ws, url, page);
    }
    if (!headerReady) throw new Error(`${page}: header was not ready within 10s`);
    await delay(600);
    const lazyPage = /^\/(?:articles|festivals|artists|venues)\//.test(page);
    if (lazyPage) {
      const resources = await cdp(ws, 'Runtime.evaluate', { expression: `performance.getEntriesByType('resource').some(e => /data-hub\.js(?:\?|$)/.test(e.name))`, returnByValue: true }, page);
      if (resources.result?.value) throw new Error(`${page}: data-hub.js loaded before search opened`);
    }
    const open = `(() => { const b=document.querySelector('.nav-hamburger'); if(!b) return {ok:false,reason:'hamburger missing'}; b.click(); const o=document.querySelector('.nav-overlay'),s=o&&o.querySelector(':scope > .nav-search-link'); if(!s) return {ok:false,reason:'search entry missing'}; s.click(); return {ok:true}; })()`;
    const opened = await cdp(ws, 'Runtime.evaluate', { expression: open, returnByValue: true }, page);
    if (!opened.result?.value?.ok) throw new Error(`${page}: ${opened.result?.value?.reason || 'menu did not open'}`);
    if (lazyPage) {
      let loaded = false;
      for (let i = 0; i < 50; i++) {
        const globals = await cdp(ws, 'Runtime.evaluate', { expression: `typeof FESTIVALS !== 'undefined'`, returnByValue: true }, page);
        if (globals.result?.value) { loaded = true; break; }
        await delay(100);
      }
      if (!loaded) throw new Error(`${page}: data-hub.js did not load within 5s`);
    } else {
      await delay(350);
    }
    const state = await cdp(ws, 'Runtime.evaluate', { expression: `(() => { const modal=document.querySelector('#global-search-modal'),input=document.querySelector('#gs-input'); if(!modal||!input) return {ok:false,reason:'search modal or input missing'}; const r=input.getBoundingClientRect(); const hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2); const hitOk=hit===input||!!hit?.closest('.gs-input-wrap'); const active=modal.classList.contains('active'); const focused=document.activeElement===input; return {ok:active&&hitOk&&focused,active,hitOk,focused}; })()`, returnByValue: true }, page);
    const value = state.result?.value || {};
    if (!value.ok) throw new Error(`${page}: input hit=${value.hitOk} active=${value.active}`);
    // 2027-01: 日付を見ずに全フェスを Upcoming と出していた。終わったフェスが混ざらない・近い順に並ぶことを見る。
    const upcoming = await cdp(ws, 'Runtime.evaluate', { expression: `(() => { const today=new Date(Date.now()+9*3600000).toISOString().slice(0,10); const dates=f=>String(f.date||'').match(/\\d{4}-\\d{2}-\\d{2}/g)||[]; const want=FESTIVALS.filter(f=>(dates(f).pop()||'')>=today).map(f=>f.date).sort().slice(0,6); const section=[...document.querySelectorAll('.gs-section')].find(s=>s.querySelector('.gs-section-head')?.textContent==='Upcoming'); const got=[...(section?.querySelectorAll('.gs-result-meta')||[])].map(e=>e.textContent.split(' · ')); return {ok:JSON.stringify(got.map(g=>g[1]))===JSON.stringify(want)&&got.every(g=>g[2]==='Upcoming'),want,got}; })()`, returnByValue: true }, page);
    if (!upcoming.result?.value?.ok) throw new Error(`${page}: UPCOMING 欄が今後のフェスと一致しない ${JSON.stringify(upcoming.result?.value || upcoming)}`);
    // 2027-01: LATEST STORIES がデータの並び（古い順）のまま出ていた。全記事の中で一番新しい4件が、新しい順に並ぶことを見る。
    const stories = await cdp(ws, 'Runtime.evaluate', { expression: `(() => { const day=a=>a.publishAt?new Date(Date.parse(a.publishAt)+9*3600000).toISOString().slice(0,10):String(a.date||''); const want=ARTICLES.map(day).sort().reverse().slice(0,4); const section=[...document.querySelectorAll('.gs-section')].find(s=>s.querySelector('.gs-section-head')?.textContent==='Latest stories'); const got=[...(section?.querySelectorAll('.gs-result-meta')||[])].map(e=>e.textContent.split(' · ')[1]); return {ok:got.length===4&&JSON.stringify(got)===JSON.stringify(want),want,got}; })()`, returnByValue: true }, page);
    if (!stories.result?.value?.ok) throw new Error(`${page}: LATEST STORIES が新しい順でない ${JSON.stringify(stories.result?.value || stories)}`);
    await cdp(ws, 'Input.insertText', { text: 'laby' }, page);
    await delay(250);
    const results = await cdp(ws, 'Runtime.evaluate', { expression: `document.querySelectorAll('.gs-result').length`, returnByValue: true }, page);
    if ((results.result?.value || 0) < 1) throw new Error(`${page}: no search results for laby`);
    const statuses = await cdp(ws, 'Runtime.evaluate', { expression: `(() => { const today=new Date(Date.now()+9*3600000).toISOString().slice(0,10); return [...document.querySelectorAll('.gs-result[href*="/festivals/"] .gs-result-meta')].map(e=>e.textContent).filter(t=>{ const end=(t.match(/\\d{4}-\\d{2}-\\d{2}/g)||[]).pop(); return end&&t.endsWith(end>=today?'Archive':'Upcoming'); }); })()`, returnByValue: true }, page);
    if (statuses.result?.value?.length !== 0) throw new Error(`${page}: 検索結果の開催状況が日付と違う ${JSON.stringify(statuses.result?.value || statuses)}`);
    console.log(`search_modal: ${page} ok`);
  }
} finally {
  chrome.kill('SIGTERM');
  http.kill('SIGTERM');
}
