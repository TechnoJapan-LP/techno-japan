#!/usr/bin/env node
/* ライター応募フォームの静的検査と、fetch差し替えによるブラウザ検査。
   外部へは送信しない。 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

const fixture = JSON.parse(fs.readFileSync('scripts/fixtures/writer-google-form.json', 'utf8'));
const japanese = /[ぁ-ヿ㐀-鿿ｦ-ﾟ]/;
const pages = ['LP/writers.html', 'LP/en/writers.html'];
const fail = message => { throw new Error(message); };
const staticFailures = [];
const attr = (tag, name) => tag.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1] ?? null;
const hasRequired = tag => /\brequired(?:\s|=|>|$)/.test(tag);

for (const page of pages) {
  try {
    const html = fs.readFileSync(page, 'utf8');
    if (!/connect-src[^;]*https:\/\/docs\.google\.com/.test(html)) fail(`${page}: CSP connect-src に docs.google.com がない`);
    if (!/connect-src[^;]*https:\/\/formsubmit\.co/.test(html)) fail(`${page}: CSP connect-src に formsubmit.co がない`);
    if (!/form-action[^;]*https:\/\/docs\.google\.com/.test(html)) fail(`${page}: CSP form-action に docs.google.com がない`);
    if (!/form-action[^;]*https:\/\/formsubmit\.co/.test(html)) fail(`${page}: CSP form-action に formsubmit.co がない`);
    const form = html.match(/<form\b[^>]*class="writer-form"[^>]*>[\s\S]*?<\/form>/)?.[0];
    if (!form) fail(`${page}: writer-form がない`);
    if (attr(form.match(/<form\b[^>]*>/)?.[0] || '', 'action') !== fixture.action) fail(`${page}: action が Google Form ではない`);
    const labels = [...form.matchAll(/<label\b[^>]*>([^<]*)<\/label>/g)].map(match => match[1]);
    const placeholders = [...form.matchAll(/\bplaceholder="([^"]*)"/g)].map(match => match[1]);
    const english = page.includes('/en/');
    const mainText = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/)?.[1].replace(/<[^>]+>/g, '') || '';
    if (!mainText || japanese.test([mainText, ...placeholders].join(' ')) === english ||
        labels.length !== fixture.questions.length || labels.some(label => japanese.test(label) === english)) {
      fail(`${page}: ライター応募の表示言語が違う`);
    }
    for (const question of fixture.questions) {
      const tags = [...form.matchAll(new RegExp(`<(?:input|textarea)\\b[^>]*\\bname="${question.entry}"[^>]*>`, 'g'))].map(match => match[0]);
      if (tags.length !== 1) fail(`${page}: ${question.entry} が1つではない`);
      if (question.type === 'paragraph' && !tags[0].startsWith('<textarea')) fail(`${page}: ${question.entry} は textarea ではない`);
      if (question.type === 'email' && attr(tags[0], 'type') !== 'email') fail(`${page}: ${question.entry} は email input ではない`);
      if (question.type === 'short_text' && !['text', null].includes(attr(tags[0], 'type'))) fail(`${page}: ${question.entry} は text input ではない`);
      if (hasRequired(tags[0]) !== question.required) fail(`${page}: ${question.entry} の required が違う`);
    }
    if (!/name="tj-honeypot"/.test(form)) fail(`${page}: tj-honeypot がない`);
  } catch (error) { staticFailures.push(error.message); }
}

const script = fs.readFileSync('LP/writer-form.js', 'utf8');
for (const required of [fixture.action, 'https://formsubmit.co/ajax/press@techno-japan.media', 'TECHNO JAPAN — Writer application', '_template', 'no-cors']) {
  if (!script.includes(required)) fail(`writer-form.js: ${required} がない`);
}
if (!/JSON\.stringify\(formSubmitPayload\(\)\)/.test(script)) fail('writer-form.js: FormSubmit JSON payload がない');
if (!/name\^=\\?['"]entry\./.test(script)) fail('writer-form.js: entry 項目の抽出がない');

const chromeCandidates = [process.env.CHROME, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', 'google-chrome', 'chromium'].filter(Boolean);
const chrome = chromeCandidates.find(candidate => candidate.includes('/') ? fs.existsSync(candidate) : spawnSync('which', [candidate]).status === 0);
const ROOT = path.join(process.cwd(), 'LP');
const MIME = { '.html': 'text/html;charset=utf-8', '.js': 'text/javascript;charset=utf-8', '.css': 'text/css;charset=utf-8', '.json': 'application/json;charset=utf-8' };
const server = http.createServer((request, response) => {
  let requestPath;
  try { requestPath = decodeURIComponent(new URL(request.url, 'http://check.local').pathname); } catch { response.writeHead(400); response.end(); return; }
  if (requestPath === '/') requestPath = '/writers.html';
  const file = path.join(ROOT, requestPath);
  if (!file.startsWith(`${ROOT}${path.sep}`) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { response.writeHead(404); response.end(); return; }
  response.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  response.end(fs.readFileSync(file));
});

function freePort() { return new Promise((resolve, reject) => { const probe = createServer(); probe.once('error', reject); probe.listen(0, '127.0.0.1', () => { const port = probe.address().port; probe.close(() => resolve(port)); }); }); }
function cdp(ws, method, params = {}) {
  const id = ++cdp.nextId;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => {
    const onMessage = event => { const message = JSON.parse(event.data); if (message.id !== id) return; ws.removeEventListener('message', onMessage); if (message.error) reject(new Error(JSON.stringify(message.error))); else resolve(message.result); };
    ws.addEventListener('message', onMessage);
  });
}
cdp.nextId = 0;
async function evaluate(ws, expression) {
  const result = await cdp(ws, 'Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error((result.exceptionDetails.exception && result.exceptionDetails.exception.description) || result.exceptionDetails.text);
  return result.result?.value;
}
const fetchProbe = `window.__writerFetchCalls=[]; window.fetch=function(url, options){var body=options&&options.body; if(body&&typeof body.entries==='function')body=Array.from(body.entries()); window.__writerFetchCalls.push({url:String(url),method:options&&options.method,mode:options&&options.mode,headers:options&&options.headers,body:body}); return Promise.resolve({ok:true,status:200,type:'opaque'});};`;

async function stop(child) { if (child.exitCode !== null || child.signalCode !== null) return; child.kill('SIGTERM'); await delay(100); if (child.exitCode === null) child.kill('SIGKILL'); }
async function browserCheck() {
  if (!chrome) { console.warn('⚠️ WRITER応募フォームの実ブラウザ検査: Chrome/Chromiumが見つからないため静的検査のみ'); return false; }
  let port;
  try { port = await freePort(); } catch (error) {
    if (['EPERM', 'EACCES'].includes(error.code)) { console.warn('⚠️ WRITER応募フォームの実ブラウザ検査: localhostにbindできないため静的検査のみ'); return false; }
    throw error;
  }
  try {
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  } catch (error) {
    if (['EPERM', 'EACCES'].includes(error.code)) { console.warn('⚠️ WRITER応募フォームの実ブラウザ検査: localhostにbindできないため静的検査のみ'); return false; }
    throw error;
  }
  let debugPort;
  try { debugPort = await freePort(); } catch (error) {
    if (['EPERM', 'EACCES'].includes(error.code)) { console.warn('⚠️ WRITER応募フォームの実ブラウザ検査: デバッグポートを確保できないため静的検査のみ'); if (server.listening) server.close(); return false; }
    throw error;
  }
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tj-writer-form-'));
  const browser = spawn(chrome, ['--headless=new', '--no-sandbox', '--disable-gpu', '--no-first-run', '--disable-extensions', `--user-data-dir=${profileDir}`, `--remote-debugging-port=${debugPort}`, 'about:blank'], { stdio: 'ignore' });
  let ws;
  try {
    let target;
    for (let attempt = 0; attempt < 300 && !target; attempt++) { await delay(100); try { target = (await (await fetch(`http://127.0.0.1:${debugPort}/json`)).json()).find(item => item.type === 'page'); } catch {} }
    if (!target) fail('Chrome DevTools のページに接続できません');
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.addEventListener('open', resolve); ws.addEventListener('error', reject); });
    await cdp(ws, 'Runtime.enable'); await cdp(ws, 'Page.enable');
    await cdp(ws, 'Page.addScriptToEvaluateOnNewDocument', { source: fetchProbe });
    await cdp(ws, 'Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true, screenWidth: 390, screenHeight: 844 });
    for (const page of [...pages, 'LP/submit.html', 'LP/en/submit.html']) {
      const url = `http://127.0.0.1:${port}/${page.replace(/^LP\//, '')}`;
      await cdp(ws, 'Page.navigate', { url });
      let ready = false;
      for (let attempt = 0; attempt < 100; attempt++) {
        ready = await evaluate(ws, `location.href === ${JSON.stringify(url)} && document.readyState === "complete"`);
        if (ready) break;
        await delay(100);
      }
      if (!ready) fail(`${page}: ページの読み込みが完了しない`);
      const layout = await evaluate(ws, `(() => {
        const nav = document.querySelector('body > nav');
        const intro = document.querySelector('.writer-head > .mono, .apply-head > .mono');
        return { width: innerWidth, gap: intro.getBoundingClientRect().top - nav.getBoundingClientRect().bottom };
      })()`);
      if (layout.width !== 390 || layout.gap < 30) fail(`${page}: 幅 ${layout.width}px、メニューと先頭の文字の間隔 ${layout.gap}px`);
      if (pages.includes(page)) {
        const rows = await evaluate(ws, `[...document.querySelectorAll('#author-list > li')].map(row => ({
          name: row.firstElementChild?.textContent.trim(),
          text: row.textContent.trim()
        }))`);
        if (!rows.length) fail(`${page}: ライター一覧が空`);
        for (const { name, text } of rows) {
          const suffix = text.slice(name?.length ?? 0);
          if (page === 'LP/writers.html') {
            if (!name || !text.startsWith(name) || !/^ [1-9][0-9]*本$/.test(suffix)) {
              fail(`${page}: ライター名と記事本数の表記が違う（${text}）`);
            }
            continue;
          }
          const match = suffix.match(/^ ([1-9][0-9]*) (articles?)$/);
          if (!name || !text.startsWith(name) || !match || (match[1] === '1' ? 'article' : 'articles') !== match[2]) {
            fail(`${page}: ライター名と記事本数の表記が違う（${text}）`);
          }
        }
      }
    }
    await cdp(ws, 'Emulation.clearDeviceMetricsOverride');
    console.log('WRITER / APPLY layout OK: 日英4ページを幅390pxで確認');
    for (const page of pages.filter(page => !staticFailures.some(message => message.startsWith(`${page}:`)))) {
      await cdp(ws, 'Page.navigate', { url: `http://127.0.0.1:${port}/${page.replace(/^LP\//, '')}` });
      for (let attempt = 0; attempt < 100; attempt++) { if (await evaluate(ws, 'document.readyState === "complete" && !!document.querySelector(".writer-form")')) break; await delay(100); }
      const result = await evaluate(ws, `(() => { const form=document.querySelector('.writer-form'); const controls=[...form.querySelectorAll('[name^="entry."]')]; controls[0].value='Fixture Writer'; controls[1].value='writer@example.com'; form.requestSubmit(); return true; })()`);
      if (!result) fail(`${page}: 送信操作に失敗`);
      const calls = await evaluate(ws, `(async()=>{for(let i=0;i<50;i++){if((window.__writerFetchCalls||[]).length>=2)return window.__writerFetchCalls;await new Promise(r=>setTimeout(r,100));}return window.__writerFetchCalls||[];})()`);
      const google = calls.find(call => call.url === fixture.action); const mail = calls.find(call => call.url === 'https://formsubmit.co/ajax/press@techno-japan.media');
      if (!google || google.method !== 'POST' || google.mode !== 'no-cors') fail(`${page}: Google Form の POST/no-cors がない`);
      const entries = new Map(google.body || []);
      for (const question of fixture.questions) if (!entries.has(question.entry)) fail(`${page}: Google Form の ${question.entry} がない`);
      if (entries.get('entry.532442708') !== 'Fixture Writer' || entries.get('entry.843186385') !== 'writer@example.com') fail(`${page}: Google Form の値が違う`);
      if (!entries.has('entry.697421613') || !entries.has('entry.795798546')) fail(`${page}: 任意項目の空文字送信がない`);
      if (!mail) fail(`${page}: FormSubmit AJAX がない`);
      const payload = JSON.parse(mail.body); if (payload._subject !== 'TECHNO JAPAN — Writer application' || payload._template !== 'table') fail(`${page}: FormSubmit の件名またはテンプレートが違う`);
      const english = page.includes('/en/');
      const mailLabels = english ? ['NAME', 'EMAIL', 'Previous articles (links)', 'Social accounts']
        : ['NAME', 'EMAIL', '過去の執筆記事', 'SNS アカウント'];
      for (const label of mailLabels) if (!(label in payload)) fail(`${page}: FormSubmit に「${label}」がない`);
      const notice = await evaluate(ws, `({ visible: !document.querySelector("#sent-notice").hidden, text: document.querySelector("#sent-notice").textContent, values: [...document.querySelectorAll("[name^='entry.']")].map(control => control.value) })`);
      if (!notice.visible || japanese.test(notice.text) === english || notice.values.some(Boolean)) fail(`${page}: 送信後の通知表示またはフォームリセットが違う`);

      await cdp(ws, 'Page.navigate', { url: `http://127.0.0.1:${port}/${page.replace(/^LP\//, '')}` }); await delay(400);
      await evaluate(ws, `(() => { const form=document.querySelector('.writer-form'); form.querySelector('[name="entry.532442708"]').value='Fixture Writer'; form.querySelector('[name="entry.843186385"]').value='writer@example.com'; form.querySelector('[name="tj-honeypot"]').value='bot'; form.requestSubmit(); })()`);
      await delay(300); const honey = await evaluate(ws, 'window.__writerFetchCalls || []'); if (honey.length) fail(`${page}: ハニーポット入力時に送信された`);
    }
  } finally { if (ws) ws.close(); await stop(browser); if (server.listening) server.close(); try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch {} }
  return true;
}

const checked = await browserCheck();
for (const message of staticFailures) console.warn(`⚠️ ${message}（EN はビルド後に再検査）`);
if (staticFailures.length) process.exitCode = 1;
console.log(checked ? `WRITER form OK: ${fixture.questions.length}項目 × ${pages.length}ページ、Google/FormSubmitを差し替えて確認（実送信なし）` : `WRITER form OK: ${fixture.questions.length}項目、静的検査済み（ブラウザ送信検査は未実行・実送信なし）`);
