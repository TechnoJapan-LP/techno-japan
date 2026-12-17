#!/usr/bin/env node
/* CMS「▶ 動画・音源」の実ブラウザ検査。GAS は模擬し、プレーヤーの通信成功・再生は判定しない。 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawn, spawnSync} from 'node:child_process';

const ROOT = path.join(process.cwd(), 'LP');
const chrome = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', 'google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']
  .find(candidate => candidate.includes('/') ? fs.existsSync(candidate) : spawnSync('which', [candidate], {stdio: 'ignore'}).status === 0);
if (!chrome) { console.log('⚠️ CMS動画・音源の埋め込み検査をスキップ（headless Chromeが見つからない）'); process.exit(0); }

function mockGas(passHash) {
  const original = window.fetch;
  const reply = data => new Response(JSON.stringify(data), {headers: {'Content-Type': 'application/json'}});
  window.fetch = async function(url, opt) {
    const host = new URL(url.url ?? url, location.href).hostname;
    if (host !== 'script.google.com' && host !== 'script.googleusercontent.com') return original.apply(this, arguments);
    const body = opt?.body ? JSON.parse(opt.body) : {};
    if (body.action === 'login') {
      if (body.passHash !== passHash || (body.userName || '') !== '') return reply({status:'error', message:'invalid credentials'});
      return reply({status:'ok', token:'embed-token', expires:Date.now()+86400000, user:{id:'', name:'', role:'admin', shared:true}});
    }
    return reply({status:'ok', rows:[], sheets:{}});
  };
}
const passHash = crypto.createHash('sha256').update('pass').digest('hex');
const fake = '(' + mockGas + ')(' + JSON.stringify(passHash) + ');\n';
const MIME = {'.html':'text/html;charset=utf-8', '.js':'text/javascript;charset=utf-8', '.css':'text/css;charset=utf-8', '.json':'application/json', '.xml':'application/xml'};
function serve(req, res) {
  const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  const file = path.resolve(ROOT, '.' + pathname);
  if (!file.startsWith(ROOT + path.sep) || !fs.statSync(file, {throwIfNoEntry:false})?.isFile()) {
    res.writeHead(404);
    return res.end();
  }
  const body = fs.readFileSync(file);
  res.writeHead(200, {'Content-Type':MIME[path.extname(file)] || 'application/octet-stream'});
  if (pathname === '/cms.js') res.write(fake);
  res.end(body);
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const pending = new Map();
let browser, ws, sequence = 0;
function cdp(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('CDP timeout: ' + method)); }, 20000);
    pending.set(id, {resolve, reject, timer});
    ws.send(JSON.stringify({id, method, params}));
  });
}
// ブラウザ側の処理も関数として書き、node --check の対象にする。
async function evaluate(fn, userGesture = false) {
  const result = await cdp('Runtime.evaluate', {expression:'(' + fn + ')()', awaitPromise:true, returnByValue:true, userGesture});
  const error = result.exceptionDetails;
  if (error) throw new Error(error.exception?.description || error.text);
  return result.result.value;
}
async function until(condition) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      if (await evaluate(condition)) return;
    } catch (error) {
      // Page.navigate の直後は about:blank の実行コンテキストが入れ替わる。
      if (!/execution context|Cannot find context/i.test(error.message)) throw error;
    }
    await wait(100);
  }
  throw new Error('待ち切れません: ' + condition);
}
async function openArticleForm() {
  await until(() => document.readyState === 'complete' && !!document.querySelector('#cms-login:not([hidden]) [name=password]'));
  await evaluate(() => {
    const form = document.querySelector('#cms-login form');
    form.elements.userName.value = '';
    form.elements.password.value = 'pass';
    form.dispatchEvent(new Event('submit', {bubbles:true, cancelable:true}));
  });
  await until(() => document.querySelector('#cms-login').hidden);
  await wait(600);
  await evaluate(() => {
    switchSection('article', document.querySelector('.sidebar nav button[onclick*="switchSection(\'article\'"]'));
    switchTab('article', 'form');
  });
  await until(() => document.querySelector('#sec-article').classList.contains('active') &&
    typeof articleQuill !== 'undefined' && !!articleQuill && document.querySelector('#ar-body-editor').getBoundingClientRect().height > 0);
}

function watchCsp() {
  window.__csp = [];
  document.addEventListener('securitypolicyviolation', e => window.__csp.push(e.violatedDirective + ' ' + e.blockedURI));
}

async function checkDesktop() {
  const errors = [], inputs = [];
  const $ = selector => document.querySelector(selector);
  const afterPaint = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const visible = el => !!el?.getClientRects().length && getComputedStyle(el).visibility === 'visible';
  const paragraphs = () => [...articleQuill.root.querySelectorAll(':scope > p')].map(p => p.textContent);
  const youtube = 'https://www.youtube.com/watch?v=M7lc1UVf-VE';
  const bandcamp = '<iframe style="border: 0; width: 100%; height: 120px;" src="https://bandcamp.com/EmbeddedPlayer/album=3345549482/size=large/bgcol=ffffff/linkcol=0687f5/tracklist=false/artwork=small/transparent=true/" seamless><a href="https://x.bandcamp.com/album/y">Y</a></iframe>';
  const soundcloud = 'https://soundcloud.com/forss/flickermood';
  const mixcloud = 'https://www.mixcloud.com/spartacus/party-time/';
  const prefixes = ['https://www.youtube-nocookie.com/embed/', 'https://bandcamp.com/EmbeddedPlayer/',
    'https://w.soundcloud.com/', 'https://player-widget.mixcloud.com/'];

  async function openDialog() {
    $('#ar-embed-toggle').click();
    await afterPaint();
    if (!visible($('#ar-embed-dialog [role=dialog]'))) throw new Error('動画・音源ダイアログが表示されません');
  }
  function input(name, value, disabled, expected) {
    const field = $('#ar-embed-url');
    field.value = value;
    field.dispatchEvent(new Event('input', {bubbles:true}));
    const status = $('#ar-embed-status');
    const message = status.textContent.trim();
    const button = $('#ar-embed-insert');
    inputs.push({name, message, disabled:button.disabled});
    if (!visible(status) || !expected.test(message)) errors.push(name + ' の判定表示が不正です「' + message + '」');
    if (button.disabled !== disabled) errors.push(name + ' の「本文に挿入」disabled=' + button.disabled);
  }
  function insert(name) {
    $('#ar-embed-insert').click();
    if (visible($('#ar-embed-dialog'))) {
      errors.push(name + ' を挿入できません');
      $('#ar-embed-cancel').click();
    }
    return paragraphs();
  }

  articleQuill.clipboard.dangerouslyPasteHTML('<p>前の段落</p><p>後の段落</p>', 'user');
  articleQuill.setSelection('前の段落'.length, 0, 'silent');
  await openDialog();
  const emptyHint = $('#ar-embed-status').textContent.trim();
  input('非対応URL', 'https://example.com/x', true, /\S/);
  if (inputs[0].message === emptyHint) errors.push('非対応URLの理由が空欄時の案内のままです');
  input('Bandcamp ページ', 'https://artist.bandcamp.com/album/foo', true, /Embed/);
  input('SoundCloud 短縮URL', 'https://on.soundcloud.com/abc', true, /短縮\s*URL/i);
  input('YouTube', youtube, false, /YouTube/);
  const first = insert('YouTube');
  const youtubeCode = '[[embed|' + youtube + ']]';
  const position = first.indexOf(youtubeCode);
  if (position < 1 || first[position - 1] !== '前の段落' || first[position + 1] !== '後の段落') {
    errors.push('YouTube の挿入位置または前後の段落が不正です ' + articleQuill.root.innerHTML);
  }

  await openDialog();
  input('Bandcamp', bandcamp, false, /Bandcamp/);
  const album = insert('Bandcamp').find(p => p.startsWith('[[embed|https://bandcamp.com/EmbeddedPlayer/album=3345549482/') && p.endsWith(']]'));
  if (!album) errors.push('Bandcamp のアルバムが本文にありません ' + articleQuill.root.innerHTML);
  for (const [name, url] of [['SoundCloud', soundcloud], ['Mixcloud', mixcloud]]) {
    await openDialog();
    input(name, url, false, new RegExp(name));
    if (!insert(name).includes('[[embed|' + url + ']]')) errors.push(name + ' のショートコードが本文にありません');
  }

  function inspectPreview(root, label) {
    const figures = [...root.querySelectorAll('figure.tj-embed')];
    const frames = [...root.querySelectorAll('iframe')];
    const sources = frames.map(frame => frame.getAttribute('src') || '');
    if (figures.length !== 4 || frames.length !== 4 || figures.some(fig => fig.querySelectorAll('iframe').length !== 1)) {
      errors.push(label + ' の figure=' + figures.length + '、iframe=' + frames.length + ' ' + root.textContent.trim().slice(0, 180));
    }
    if (figures.some(fig => fig.closest('p'))) errors.push(label + ' の figure が p の中にあります');
    for (const prefix of prefixes) {
      if (!sources.some(src => src.startsWith(prefix))) errors.push(label + ' に ' + prefix + ' がありません ' + JSON.stringify(sources));
    }
    // 画面外の lazy iframe にも CSP 判定を走らせる。load イベントや通信結果は待たない。
    for (const frame of frames) frame.loading = 'eager';
    return {figures:figures.length, sources};
  }

  // 集中モード用の複製を数えない。閉じた後も DOM が残るので表示状態も確認する。
  const toggle = $('#ar-preview-toggle');
  const preview = $('#ar-preview-content.ar-prev-body');
  toggle.click();
  await afterPaint();
  if (!visible(preview)) errors.push('通常プレビューが表示されません');
  const initial = inspectPreview(preview, '通常プレビュー');
  toggle.click();
  await afterPaint();
  if (visible(preview)) errors.push('通常プレビューが閉じません');
  toggle.click();
  await afterPaint();
  if (!visible(preview)) errors.push('通常プレビューが再表示されません');
  const reopened = inspectPreview(preview, '再表示');
  const retained = paragraphs();
  const expected = ['前の段落', '後の段落', youtubeCode, album, '[[embed|' + soundcloud + ']]', '[[embed|' + mixcloud + ']]'];
  if (expected.some(p => !retained.includes(p)) || retained.filter(p => p.startsWith('[[embed|')).length !== 4) {
    errors.push('再表示後に前後の段落または4つのショートコードが保持されていません ' + articleQuill.root.innerHTML);
  }

  // 本物の window.open に委譲し、CMS が document.write した別窓だけを参照する。
  let popup;
  if (typeof openArticleGeneratedPreview !== 'function') {
    popup = {skipped:'別窓プレビュー関数がありません'};
  } else {
    const originalOpen = window.open;
    let win;
    window.open = function(...args) { return win = originalOpen.apply(this, args); };
    try { await openArticleGeneratedPreview(); }
    finally { window.open = originalOpen; }
    if (!win) {
      popup = {skipped:'別窓を開けませんでした（ポップアップ制限など）'};
    } else if (win.closed) {
      errors.push('別窓が本文を表示する前に閉じました');
    } else {
      window.__embedPreview = win;
      win.document.addEventListener('securitypolicyviolation', e => window.__csp.push(e.violatedDirective + ' ' + e.blockedURI));
      const deadline = Date.now() + 5000;
      while (win.document.readyState === 'loading' && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      const body = win.document.querySelector('.article-body');
      if (body) popup = inspectPreview(body, '別窓プレビュー');
      else errors.push('別窓プレビューに .article-body がありません');
    }
  }
  return {errors, inputs, initial, reopened, retained, popup};
}

async function checkMobile() {
  document.querySelector('#ar-embed-toggle').click();
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const dialog = document.querySelector('#ar-embed-dialog [role=dialog]');
  const button = dialog?.querySelector('#ar-embed-insert');
  if (!button || getComputedStyle(button).visibility !== 'visible') throw new Error('モバイルで「本文に挿入」が表示されません');
  const widths = el => ({scrollWidth:el.scrollWidth, clientWidth:el.clientWidth});
  const {left, right, top, bottom, width, height} = button.getBoundingClientRect();
  const viewport = window.visualViewport;
  return {
    page:widths(document.documentElement), dialog:widths(dialog),
    button:{left, right, top, bottom}, viewport:{width:viewport.width, height:viewport.height, dpr:devicePixelRatio},
    inside:width > 0 && height > 0 && left >= viewport.offsetLeft && right <= viewport.offsetLeft + viewport.width &&
      top >= viewport.offsetTop && bottom <= viewport.offsetTop + viewport.height
  };
}

const server = http.createServer(serve);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'tj-cms-embed-'));
const errors = [];
try {
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  // 別窓も含めて外部の名前解決を止め、GAS や外部フォント、プレーヤーの応答に依存させない。
  browser = spawn(chrome, ['--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run', '--disable-extensions',
    '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], {stdio:'ignore'});
  await new Promise((resolve, reject) => { browser.once('spawn', resolve); browser.once('error', reject); });
  let target;
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline && !target) {
    try {
      const port = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0];
      const pages = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
      target = pages.find(item => item.type === 'page');
    } catch {}
    if (!target) await wait(100);
  }
  if (!target) throw new Error('CDP page unavailable');
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve); ws.addEventListener('error', reject); });
  ws.addEventListener('message', event => {
    const message = JSON.parse(event.data), item = pending.get(message.id);
    if (!item) return;
    pending.delete(message.id);
    clearTimeout(item.timer);
    if (message.error) item.reject(new Error(JSON.stringify(message.error)));
    else item.resolve(message.result);
  });
  await cdp('Page.enable');
  await cdp('Page.addScriptToEvaluateOnNewDocument', {source:'(' + watchCsp + ')()'});
  await cdp('Emulation.setDeviceMetricsOverride', {width:1440, height:1200, deviceScaleFactor:1, mobile:false});
  const url = 'http://127.0.0.1:' + server.address().port + '/cms.html?cb=embed-' + Date.now();
  await cdp('Page.navigate', {url});
  await openArticleForm();
  const {errors:desktopErrors, ...desktop} = await evaluate(checkDesktop, true);
  errors.push(...desktopErrors);
  await wait(3000);
  const violations = await evaluate(() => {
    window.__embedPreview?.close();
    if (document.querySelector('#ar-editor-wrap').classList.contains('preview-mode')) document.querySelector('#ar-preview-toggle').click();
    return window.__csp.filter(entry => entry.startsWith('frame-src '));
  });
  for (const violation of new Set(violations)) errors.push('CSP 違反 ' + violation);

  await cdp('Page.bringToFront');
  await cdp('Emulation.setDeviceMetricsOverride', {width:390, height:844, deviceScaleFactor:2, mobile:true});
  await cdp('Emulation.setTouchEmulationEnabled', {enabled:true});
  await wait(300);
  const mobile = await evaluate(checkMobile);
  for (const [name, el] of [['ページ', mobile.page], ['ダイアログ', mobile.dialog]]) {
    if (el.scrollWidth > el.clientWidth + 1) errors.push('モバイルの' + name + 'が横にはみ出しています ' + JSON.stringify(el));
  }
  if (!mobile.inside) errors.push('モバイルの「本文に挿入」が画面内に収まりません ' + JSON.stringify(mobile));
  if (!errors.length) console.log(JSON.stringify({ok:true, url, desktop, violations, mobile}, null, 2));
  else if (desktop.popup?.skipped) console.error('別窓プレビューをスキップ ' + desktop.popup.skipped);
} catch (error) {
  errors.push(error.message || String(error));
} finally {
  try { ws?.close(); } catch {}
  if (browser && browser.exitCode === null) { browser.kill('SIGTERM'); await wait(300); }
  server.close();
  try { fs.rmSync(profile, {recursive:true, force:true, maxRetries:5, retryDelay:100}); } catch {}
}
if (errors.length) {
  for (const error of errors) console.error('✗ ' + error);
  process.exitCode = 1;
}
