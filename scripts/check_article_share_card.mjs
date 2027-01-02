#!/usr/bin/env node
/* Article story-card helpers, generated markup, and browser smoke test. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { formatStoryDate, formatStoryLabel, joinStoryPhrases, splitStoryTitle } from '../LP/share-card.js';
import { Parser } from '../LP/vendor/budoux/parser.js';
import { model as budouxModel } from '../LP/vendor/budoux/model-ja.js';

const root = process.cwd(), lp = path.join(root, 'LP');
const samplesIndex = process.argv.indexOf('--samples-dir');
const sampleDir = samplesIndex >= 0 ? process.argv[samplesIndex + 1] || '' : '';
assert.deepEqual(splitStoryTitle('Main｜Subtitle'), {main:'Main', sub:'Subtitle'});
assert.deepEqual(splitStoryTitle('Main | Full lineup of 22 acts'), {main:'Main', sub:'Full lineup of 22 acts'});
assert.equal(formatStoryDate('2026-12-04'), '2026.12.04');
assert.equal(formatStoryLabel('artist', ''), 'ARTIST');
assert.equal(formatStoryLabel('festival', '2026.05.03 – 05.05'), 'FESTIVAL · 2026.05.03 – 05.05');
assert.equal(['Carl Craig、', 'Mad Professor', 'ら11組'].reduce((a, p) => joinStoryPhrases(a, p, true), ''), 'Carl Craig、Mad Professorら11組');
assert.equal('Full lineup of 22 acts'.split(/\s+/).reduce((a, p) => joinStoryPhrases(a, p, false), ''), 'Full lineup of 22 acts');
const budoux = new Parser(budouxModel);
assert.equal(budoux.parse('Carl Craig、Mad Professorら11組').reduce((a, p) => joinStoryPhrases(a, p, true), ''), 'Carl Craig、Mad Professorら11組');
console.log('✅ story-card helpers');
if (process.argv.includes('--helpers-only')) process.exit(0);

const articleFiles = [...fs.readdirSync(path.join(lp, 'articles')).filter((name) => name.endsWith('.html')).map((name) => ['', name]), ...fs.readdirSync(path.join(lp, 'en', 'articles')).filter((name) => name.endsWith('.html')).map((name) => ['en/', name])];
for (const [lang, name] of articleFiles) {
  const file = path.join(lp, lang, 'articles', name);
  const html = fs.readFileSync(file, 'utf8');
  if (!html.includes('<header class="article-hero"')) continue;
  const match = html.match(/<button class="share-btn share-image-btn"[^>]*>/);
  assert(match, `${lang || 'ja'} ${name} has no share-image-btn`);
  for (const attr of ['data-share-title','data-share-excerpt','data-share-category','data-share-date','data-share-image','data-share-url']) assert(/="[^"]+"/.test(match[0].match(new RegExp(`${attr}="[^"]*"`))?.[0] || ''), `${file}: empty ${attr}`);
}
const entityKinds = [['festivals', 'festival'], ['artists', 'artist'], ['venues', 'venue']];
const entityCounts = {};
const entitySmokeFiles = {};
for (const [directory, kind] of entityKinds) {
  for (const lang of ['', 'en/']) {
    const dir = path.join(lp, lang, directory);
    let withImage = 0, withButton = 0;
    for (const name of fs.readdirSync(dir).filter((file) => file.endsWith('.html')).sort()) {
      const file = path.join(dir, name), html = fs.readFileSync(file, 'utf8');
      const localImage = /<meta property="og:image" content="https:\/\/techno-japan\.media\/(?!images\/og-default\.png)[^"]+"/.test(html);
      const match = html.match(/<button class="share-btn share-image-btn"[^>]*>/);
      if (localImage) withImage++;
      if (match) {
        withButton++;
        assert(localImage, `${file}: share button has no site-local image`);
        assert.equal(match[0].match(/data-share-kind="([^"]+)"/)?.[1], kind, `${file}: wrong share kind`);
        for (const attr of ['data-share-title','data-share-image','data-share-url','data-share-category']) assert(/="[^"]+"/.test(match[0].match(new RegExp(`${attr}="[^"]*"`))?.[0] || ''), `${file}: empty ${attr}`);
        if (kind === 'festival') {
          const date = match[0].match(/data-share-date="([^"]*)"/)?.[1] || '';
          assert(!/^\d{4}-\d{2}-\d{2}$/.test(date), `${file}: festival share date is still ISO`);
        }
      }
      if (!lang && match && !entitySmokeFiles[kind]) entitySmokeFiles[kind] = name;
      assert.equal(Boolean(match), localImage, `${file}: image/button mismatch`);
    }
    entityCounts[`${kind}-${lang || 'ja'}`] = withButton;
    console.log(`✅ ${lang || 'ja'} ${kind}: ${withButton}/${withImage} share buttons`);
  }
}
console.log('✅ generated article/entity markup', entityCounts);
for (const [, kind] of entityKinds) assert(entitySmokeFiles[kind], `no ${kind} share-image-btn found for browser smoke`);

const mime = {'.html':'text/html;charset=utf-8','.js':'text/javascript;charset=utf-8','.css':'text/css;charset=utf-8','.webp':'image/webp','.png':'image/png','.woff2':'font/woff2'};
let server, chrome, profile, ws, sequence = 0; const pending = new Map();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function chromePath() { for (const candidate of ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','google-chrome','chromium']) if (candidate.includes('/') ? fs.existsSync(candidate) : spawnSync('which',[candidate],{stdio:'ignore'}).status === 0) return candidate; return null; }
function send(method, params = {}) { return new Promise((resolve) => { const id = ++sequence; pending.set(id, resolve); ws.send(JSON.stringify({id, method, params})); }); }
async function evaluate(expression) { const result = await send('Runtime.evaluate', {expression, awaitPromise:true, returnByValue:true}); if (result.result?.exceptionDetails) throw new Error(JSON.stringify(result.result.exceptionDetails)); return result.result?.result?.value; }
async function browserCheck() {
  const cp = chromePath(); if (!cp) throw new Error('headless Chrome が見つかりません');
  server = http.createServer((req, res) => { const url = new URL(req.url, 'http://x'); const file = path.join(lp, decodeURIComponent(url.pathname).replace(/^\//, '') || 'index.html'); if (!file.startsWith(lp) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); } res.writeHead(200, {'Content-Type':mime[path.extname(file)] || 'application/octet-stream'}); res.end(fs.readFileSync(file)); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  profile = fs.mkdtempSync(path.join(os.tmpdir(), 'tj-story-')); const port = 10100 + Math.floor(Math.random() * 300); chrome = spawn(cp, ['--headless=new','--disable-gpu','--no-sandbox',`--remote-debugging-port=${port}`,`--user-data-dir=${profile}`,'about:blank'], {stdio:'ignore'});
  let target; for (let i=0;i< 300 && !target;i++) { try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((item) => item.type === 'page'); } catch {} await sleep(100); }
  if (!target) throw new Error('Chrome DevTools のページを取得できませんでした');
  ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; }); ws.onmessage = (event) => { const msg = JSON.parse(event.data); if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); } };
  await send('Page.enable');
  await send('Network.enable');
  await send('Network.setBlockedURLs', {urls: ['https://*']});
  async function waitFor(expression, label) {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await evaluate(expression)) return;
      await sleep(100);
    }
    throw new Error(label);
  }
  async function smokePage(url, label, expectedKind, sampleName = '', keepOpen = false) {
    await send('Page.navigate', {url});
    await waitFor(`location.href === ${JSON.stringify(url)} && document.readyState !== 'loading' && !!document.querySelector('.share-image-btn')`, `${label}: share button did not load`);
    const initial = await evaluate(`performance.getEntriesByType('resource').map(e=>e.name).filter(n=>n.includes('share-card.js')||n.includes('share-sheet.js'))`); assert.deepEqual(initial, [], `${label} share modules loaded during initial display`);
    await evaluate(`document.querySelector('.share-image-btn').click()`);
    await waitFor(`document.querySelector('.tj-share-sheet[open] .tj-share-primary:enabled') !== null`, `${label}: share image did not load`);
    const state = await evaluate(`({open:document.querySelector('dialog')?.open,width:document.querySelector('.tj-share-preview')?.width,height:document.querySelector('.tj-share-preview')?.height,datasetKind:document.querySelector('.share-image-btn')?.dataset.shareKind,dark:(()=>{const c=document.querySelector('.tj-share-preview'),x=c.getContext('2d').getImageData(540,960,1,1).data;return x[0]+x[1]+x[2]})()})`);
    assert.equal(state.open, true); assert.deepEqual([state.width,state.height],[1080,1920]); assert(state.dark > 0, 'preview center is black'); assert.equal(state.datasetKind, expectedKind);
    if (sampleName && sampleDir) { await evaluate(`document.querySelector('[data-bg="hp"]').click()`); await sleep(1500); const image = await evaluate(`document.querySelector('.tj-share-preview').toDataURL('image/jpeg',.92)`); fs.mkdirSync(sampleDir,{recursive:true}); fs.writeFileSync(path.join(sampleDir, sampleName),Buffer.from(image.split(',')[1],'base64')); }
    if (keepOpen) return;
    assert.equal(await evaluate(`document.querySelector('dialog')?.open`), true); await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27,nativeVirtualKeyCode:27}); await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27,nativeVirtualKeyCode:27}); await sleep(300); assert.equal(await evaluate(`document.querySelector('dialog')?.open || false`), false);
    await evaluate(`Object.defineProperty(navigator, 'clipboard', {configurable: true, value: {writeText: () => Promise.resolve()}}); document.querySelector('.share-copy-btn').click()`); await sleep(100);
    const copyState = await evaluate(`({copied:document.querySelector('.share-copy-btn')?.classList.contains('copied'),label:document.querySelector('.share-copy-status')?.textContent || '',lang:document.documentElement.lang})`);
    assert.equal(copyState.copied, true, `${label} share copy button has no copied state`);
    assert.equal(copyState.label, 'Copied', `${label} share copy label is incorrect`);
  }
  // 共有の窓とページ内のコピー通知は日英とも英語
  for (const lang of ['', 'en/']) {
    await smokePage(`http://127.0.0.1:${server.address().port}/${lang}articles/rural-2027-lineup.html`, `${lang || 'ja'} article`, 'article', '', true);
    await evaluate(`Object.defineProperty(navigator, 'clipboard', {configurable: true, value: {writeText: () => Promise.resolve()}}); Object.defineProperty(navigator, 'canShare', {configurable: true, value: () => true}); Object.defineProperty(navigator, 'share', {configurable: true, value: () => Promise.resolve()}); document.querySelector('.tj-share-primary').click()`); await sleep(100);
    const primaryCopyState = await evaluate(`({copied:document.querySelector('.tj-share-copy')?.classList.contains('is-copied'),label:document.querySelector('.tj-share-copy')?.textContent || ''})`);
    assert.equal(primaryCopyState.copied, true, `${lang || 'ja'} share sheet primary copy has no copied state`);
    assert.equal(primaryCopyState.label, '✓ Link copied', `${lang || 'ja'} share sheet primary copy label is incorrect`);
    await sleep(2500);
    const persistentPrimaryCopyState = await evaluate(`({copied:document.querySelector('.tj-share-copy')?.classList.contains('is-copied'),label:document.querySelector('.tj-share-copy')?.textContent || ''})`);
    assert.equal(persistentPrimaryCopyState.copied, true, `${lang || 'ja'} share sheet primary copy state did not persist`);
    assert.equal(persistentPrimaryCopyState.label, '✓ Link copied', `${lang || 'ja'} share sheet primary copy label did not persist`);
    await evaluate(`document.querySelector('.tj-share-copy').click()`); await sleep(100);
    const sheetCopyState = await evaluate(`({copied:document.querySelector('.tj-share-copy')?.classList.contains('is-copied'),label:document.querySelector('.tj-share-copy')?.textContent || ''})`);
    assert.equal(sheetCopyState.copied, true, `${lang || 'ja'} share sheet copy button has no copied state`);
    assert.equal(sheetCopyState.label, '✓ Copied', `${lang || 'ja'} share sheet copy label is incorrect`);
    assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('.tj-share-bg')).map(button => [button.dataset.bg, button.getAttribute('aria-label')])`), [['hp', lang ? 'Background: Website texture' : '背景: サイトの質感'], ['hpglow', lang ? 'Background: Red glow' : '背景: 赤い光'], ['blur', lang ? 'Background: Photo' : '背景: 写真']]);
    for (const bg of ['hp','hpglow','blur']) { await evaluate(`document.querySelector('[data-bg="${bg}"]').click()`); await sleep(500); if (sampleDir) { const image = await evaluate(`document.querySelector('.tj-share-preview').toDataURL('image/jpeg',.92)`); fs.mkdirSync(sampleDir,{recursive:true}); fs.writeFileSync(path.join(sampleDir,`rural-2027-lineup-${lang ? 'en' : 'ja'}-story-${bg}.jpg`),Buffer.from(image.split(',')[1],'base64')); } }
    await evaluate(`document.querySelector('dialog')?.close()`);
    await sleep(300);
    await evaluate(`Object.defineProperty(navigator, 'clipboard', {configurable: true, value: {writeText: () => Promise.resolve()}}); document.querySelector('.share-copy-btn').click()`); await sleep(100);
    const articleCopyState = await evaluate(`({copied:document.querySelector('.share-copy-btn')?.classList.contains('copied'),label:document.querySelector('.share-copy-status')?.textContent || ''})`);
    assert.equal(articleCopyState.copied, true, `${lang || 'ja'} article share copy button has no copied state`);
    assert.equal(articleCopyState.label, 'Copied', `${lang || 'ja'} article share copy label is incorrect`);
  }
  for (const [, kind] of entityKinds) { const file = entitySmokeFiles[kind]; const id = path.basename(file, '.html'); await smokePage(`http://127.0.0.1:${server.address().port}/${kind === 'festival' ? 'festivals' : `${kind}s`}/${file}`, `${kind} ${file}`, kind, `${kind}-${id}-ja-story-hp.jpg`); }
  console.log('✅ entity story-card browser smoke (festival/artist/venue)');
  console.log('✅ article story-card browser smoke (JA/EN)');
}
try { await browserCheck(); } finally { try { ws?.close(); } catch {} try { chrome?.kill(); } catch {} try { server?.close(); } catch {} try { if (profile) fs.rmSync(profile, {recursive:true, force:true}); } catch {} }
