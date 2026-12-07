#!/usr/bin/env node
/* CMS Instagram 画像の純粋ヘルパー検査と、canvas/toBlob の実ブラウザ検査。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import vm from 'node:vm';
import { Parser } from '../LP/vendor/budoux/parser.js';
import { model as budouxModel } from '../LP/vendor/budoux/model-ja.js';

const root = process.cwd(), lp = path.join(root, 'LP');
const sampleDirArgIndex = process.argv.indexOf('--samples-dir');
const sampleDir = sampleDirArgIndex >= 0 ? process.argv[sampleDirArgIndex + 1] || '' : '';
const source = fs.readFileSync(path.join(lp, 'cms.js'), 'utf8');
assert(source.includes("renderFeedCard"), 'CMS feed は共通 renderFeedCard を使っていません');
assert(source.includes("background:'hp'"), 'CMS story の既定背景が hp ではありません');
const dataSource = fs.readFileSync(path.join(lp, 'data.js'), 'utf8');
function article(id) {
  const start = dataSource.indexOf(`id: "${id}"`);
  assert(start >= 0, `${id} が LP/data.js にありません`);
  const block = dataSource.slice(start, dataSource.indexOf('\n  },', start) + 5);
  const get = key => (block.match(new RegExp(`${key}:\\s*"((?:\\\\.|[^"\\\\])*)"`)) || [])[1] || '';
  return {id, title:get('title'), title_en:get('title_en'), excerpt:get('excerpt'), excerpt_en:get('excerpt_en'), date:get('date'), category:get('category'), image:get('image'), tags:get('tags')};
}
const articles = [article('rdc-2027-lineup'), article('resonance-2026-info')];

const helperStart = source.indexOf('function instagramSplitTitle_');
const helperEnd = source.indexOf('\nasync function useNewsFlashImage', helperStart);
assert(helperStart >= 0 && helperEnd > helperStart, 'Instagram helper が見つかりません');
const context = {window:{}, console}; vm.createContext(context);
vm.runInContext(source.slice(helperStart, helperEnd), context, {filename:'LP/cms.js:instagram-helpers'});
const api = context.window.TJInstagram;
assert(api, 'TJInstagram が公開されていません');
assert.equal(api.splitTitle('Main｜Sub').main, 'Main'); assert.equal(api.splitTitle('Main｜Sub').sub, 'Sub');
assert.equal(api.splitTitle('Main | Sub').main, 'Main'); assert.equal(api.splitTitle('Main | Sub').sub, 'Sub');
const ja = api.caption(articles[0], 'ja'), en = api.caption(articles[0], 'en');
assert(ja.includes('https://techno-japan.media/articles/rdc-2027-lineup.html') && ja.includes('記事はプロフィールのリンクから。'));
assert(en.includes('https://techno-japan.media/en/articles/rdc-2027-lineup.html') && en.includes('Read the full story via the link in our bio.'));
assert(!ja.includes('——') && !en.includes('——'));
assert(api.tags('Tokyo, CLUB! 2026') .join(' ') === '#tokyo #club2026');
const englishSubtitle = 'Full lineup of 22 acts revealed with Carl Craig and Mad Professor';
assert.equal(englishSubtitle.split(/\s+/).reduce((joined, phrase) => api.joinPhrases(joined, phrase, false), ''), englishSubtitle);
const budouxPhrases = new Parser(budouxModel).parse('Carl Craig、Mad Professorら11組');
assert.equal(budouxPhrases.reduce((joined, phrase) => api.joinPhrases(joined, phrase, true), ''), 'Carl Craig、Mad Professorら11組');
const mixedBudoux = new Parser(budouxModel).parse('2027年のrural');
assert.equal(mixedBudoux.reduce((joined, phrase) => api.joinPhrases(joined, phrase, true), ''), '2027年のrural');
console.log('✅ Instagram caption/title helpers (JA/EN)');
if (process.argv.includes('--helpers-only')) process.exit(0);

const mime = {'.html':'text/html;charset=utf-8','.js':'text/javascript;charset=utf-8','.css':'text/css;charset=utf-8','.webp':'image/webp','.png':'image/png','.woff2':'font/woff2'};
let server, chrome, profile, ws;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const CHECK_TIMEOUT_MS = 180_000;
const EVALUATE_TIMEOUT_MS = 30_000;
function withTimeout(promise, ms, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
function chromePath(){ for (const candidate of ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','google-chrome','google-chrome-stable','chromium','chromium-browser']) if (candidate.includes('/') ? fs.existsSync(candidate) : spawnSync('which',[candidate],{stdio:'ignore'}).status === 0) return candidate; return null; }
async function browserCheck(){
  const cp = chromePath(); if (!cp) throw new Error('headless Chrome が見つかりません');
  server = http.createServer((req,res) => { const u = new URL(req.url,'http://x'); let p = decodeURIComponent(u.pathname); if (p === '/') p = '/cms.html'; const file = path.join(lp,p); if (!file.startsWith(lp) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); } const body = fs.readFileSync(file); res.writeHead(200,{'Content-Type':mime[path.extname(file)] || 'application/octet-stream'}); res.end(body); });
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  profile = fs.mkdtempSync(path.join(os.tmpdir(),'tj-ig-')); const port = 9600 + Math.floor(Math.random()*400); chrome = spawn(cp,['--headless=new','--disable-gpu','--no-sandbox',`--remote-debugging-port=${port}`,`--user-data-dir=${profile}`,'--no-first-run','about:blank'],{stdio:'ignore'});
  let target; for(let i=0;i<60&&!target;i++){ try{target=(await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(x=>x.type==='page')}catch{} await sleep(100); } if(!target) throw new Error('Chrome DevTools のページを取得できませんでした');
  ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((resolve,reject)=>{ws.onopen=resolve;ws.onerror=reject}); let n=0; const pending=new Map(); const send=(method,params={})=>new Promise(resolve=>{const id=++n;pending.set(id,resolve);ws.send(JSON.stringify({id,method,params}))}); ws.onmessage=e=>{const msg=JSON.parse(e.data); if(msg.method === 'Page.javascriptDialogOpening') void send('Page.handleJavaScriptDialog',{accept:true}); const cb=pending.get(msg.id); if(cb){pending.delete(msg.id);cb(msg)}}; const evaluate=expression=>withTimeout((async()=>{const result=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true}); if(result.result?.exceptionDetails) throw new Error(JSON.stringify(result.result.exceptionDetails)); return result.result?.result?.value; })(),EVALUATE_TIMEOUT_MS,`Runtime.evaluate が ${EVALUATE_TIMEOUT_MS / 1000} 秒で応答しませんでした`);
  await send('Page.enable'); await send('Page.addScriptToEvaluateOnNewDocument',{source:`window.alert=()=>{};window.confirm=()=>true;window.prompt=()=>null;localStorage.setItem('cms_token','x');localStorage.setItem('cms_token_exp',String(Date.now()+86400000));const __f=window.fetch.bind(window);window.fetch=(u,o)=>String(u).includes('script.google.com')?Promise.resolve(new Response(JSON.stringify({status:'ok',rows:[],sheets:{}}),{headers:{'Content-Type':'application/json'}})):__f(u,o);`}); await send('Page.navigate',{url:`http://127.0.0.1:${server.address().port}/cms.html?cb=${Date.now()}`}); await sleep(2800);
  const waitStarted = Date.now();
  while (true) {
    if (await evaluate(`typeof generateInstagramImages === 'function'`)) break;
    if (Date.now() - waitStarted >= EVALUATE_TIMEOUT_MS) throw new Error(`generateInstagramImages が ${EVALUATE_TIMEOUT_MS / 1000} 秒以内に定義されませんでした`);
    await sleep(250);
  }
  for (const item of articles) for (const lang of ['ja','en']) {
    const payload = JSON.stringify(item);
    const result = await evaluate(`(async()=>{ const a=${payload}; for(const [id,v] of Object.entries({"ar-id":a.id,"ar-title":a.title,"ar-title_en":a.title_en,"ar-excerpt":a.excerpt,"ar-excerpt_en":a.excerpt_en,"ar-date":a.date,"ar-category":a.category,"ar-image":a.image,"ar-tags":a.tags})) document.getElementById(id).value=v||''; setInstagramLanguage('${lang}'); await generateInstagramImages(); const f=document.getElementById('ig-feed-canvas'),s=document.getElementById('ig-story-canvas'); const blob=async c=>new Promise(r=>c.toBlob(x=>r(x&&x.size),'image/png')); return {feed:[f.width,f.height,await blob(f)],story:[s.width,s.height,await blob(s)],caption:document.getElementById('instagram-caption').value,error:document.getElementById('instagram-image-error').textContent}; })()`);
    assert.deepEqual(result.feed.slice(0,2),[1080,1350]); assert.deepEqual(result.story.slice(0,2),[1080,1920]); assert(result.feed[2] > 0 && result.story[2] > 0, `${item.id}/${lang}: toBlob failed`); assert.equal(result.error,'',`${item.id}/${lang}: ${result.error}`); assert(!result.caption.includes('——'));
    if (sampleDir) { const urls = await evaluate(`(()=>{const f=document.getElementById('ig-feed-canvas'),s=document.getElementById('ig-story-canvas');return {feed:f.toDataURL('image/jpeg',.9),story:s.toDataURL('image/jpeg',.9)}})()`); fs.mkdirSync(sampleDir,{recursive:true}); for(const kind of ['feed','story']) fs.writeFileSync(path.join(sampleDir,`${item.id}-${lang}-ig-${kind}.jpg`),Buffer.from(urls[kind].split(',')[1],'base64')); }
    console.log(`  ✅ ${item.id} ${lang} canvas/toBlob`);
  }
}
try { await withTimeout(browserCheck(),CHECK_TIMEOUT_MS,`CMS Instagram 画像検査が ${CHECK_TIMEOUT_MS / 1000} 秒でタイムアウトしました`); console.log('✅ Instagram images passed in headless Chrome'); } finally { try{ws?.close()}catch{} try{chrome?.kill()}catch{} try{server?.close()}catch{} try{profile&&fs.rmSync(profile,{recursive:true,force:true})}catch{} }
