#!/usr/bin/env node
/* CMSの本番表示からJPEG保存と印刷表示をChromeで検査する。 */
import { removeProfile } from './lib/remove-profile.mjs';
import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {createReadStream, existsSync, mkdtempSync, statSync} from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {once} from 'node:events';
import {setTimeout as wait} from 'node:timers/promises';

const chrome = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  'google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']
  .find(candidate => candidate.includes('/') ? existsSync(candidate) :
    spawnSync('which', [candidate], {stdio:'ignore'}).status === 0);
assert(chrome, 'headless Chrome が見つかりません');

const root = path.resolve('LP');
const mime = {'.html':'text/html', '.js':'text/javascript', '.css':'text/css', '.xml':'application/xml',
  '.webp':'image/webp', '.jpg':'image/jpeg', '.png':'image/png'};
const server = http.createServer((req, res) => {
  const pathname = new URL(req.url, 'http://localhost').pathname;
  const file = path.resolve(root, '.' + pathname);
  if (!file.startsWith(root + path.sep) || !statSync(file, {throwIfNoEntry:false})?.isFile()) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, {'Content-Type':(mime[path.extname(file)] || 'application/octet-stream') + '; charset=utf-8'});
  createReadStream(file).pipe(res);
});

const profile = mkdtempSync(path.join(os.tmpdir(), 'tj-cms-preview-export-'));
let browser;
try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}/cms.html`;
  browser = spawn(chrome, ['--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run',
    '--remote-debugging-pipe', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--user-data-dir=' + profile, 'about:blank'],
  {stdio:['ignore','ignore','ignore','pipe','pipe']});
  const pending = new Map();
  let sequence = 0;
  let buffer = '';
  browser.stdio[4].setEncoding('utf8').on('data', chunk => {
    const frames = (buffer + chunk).split('\0');
    buffer = frames.pop();
    for (const frame of frames) {
      const {id, result, error} = JSON.parse(frame);
      const reply = pending.get(id);
      if (!reply) continue;
      pending.delete(id);
      clearTimeout(reply.timer);
      if (error) reply.reject(new Error(error.message));
      else reply.resolve(result);
    }
  });
  function cdp(method, params = {}, sessionId) {
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('Chrome の応答がありません: ' + method));
      }, 15000);
      pending.set(id, {resolve, reject, timer});
      browser.stdio[3].write(JSON.stringify({id, method, params, sessionId}) + '\0');
    });
  }
  const {targetInfos} = await cdp('Target.getTargets');
  const {sessionId} = await cdp('Target.attachToTarget', {
    targetId:targetInfos.find(target => target.type === 'page').targetId, flatten:true,
  });
  let activeSession = sessionId;
  const page = (method, params) => cdp(method, params, activeSession);
  async function evaluate(fn, arg) {
    const {result, exceptionDetails} = await page('Runtime.evaluate', {
      expression:`(${fn})(${JSON.stringify(arg) ?? ''})`, awaitPromise:true, returnByValue:true, userGesture:true,
    });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
    return result.value;
  }
  async function until(fn, arg) {
    const deadline = Date.now() + 45000;
    do {
      if (await evaluate(fn, arg)) return;
      await wait(100);
    } while (Date.now() < deadline);
    throw new Error('画面の更新を確認できません: ' + fn);
  }
  async function click(selector, scroll = false) {
    const point = await evaluate(({selector, scroll}) => {
      const button = document.querySelector(selector);
      if (scroll) button.scrollIntoView({block:'center', behavior:'instant'});
      const {top, bottom, left, right} = button.getBoundingClientRect();
      const x = (left + right) / 2;
      const y = (top + bottom) / 2;
      return {x, y, top, bottom,
        clickable:top >= 0 && bottom <= innerHeight && !button.disabled &&
          button.contains(document.elementFromPoint(x, y))};
    }, {selector, scroll});
    assert(point.clickable, `${selector} が押せません: ${JSON.stringify(point)}`);
    for (const type of ['mousePressed', 'mouseReleased']) {
      await page('Input.dispatchMouseEvent', {type, x:point.x, y:point.y, button:'left', clickCount:1});
    }
    return Math.round(point.bottom);
  }

  await page('Page.navigate', {url: url + '?cb=preview-export'});
  await until(() => typeof openArticleGeneratedPreview === 'function');
  const body = '<p><a href="#last-paragraph">共有用の本文</a></p>'
    + '<img src="/missing-photo.jpg" alt="未読込の写真">'
    + Array.from({length: 62}, (_, i) =>
      `<p id="p-${i}">段落 ${i}。共有する原稿の確認用です。`
      + '文字の見え方とページの分割を確認します。'.repeat(7) + '</p>').join('')
    + '<p id="last-paragraph">最終段落</p>';
  await evaluate(body => {
    loadArtistDB = async () => {};
    loadArticleFestivalData = async () => {};
    const originalCache = readSheetCache;
    readSheetCache = section => section === 'article' ? [{id:'feature-yuta', status:'published'}] : originalCache(section);
    document.querySelector('#ar-id').value = 'preview-export-draft';
    document.querySelector('#ar-title').value = '保存前の記事タイトル';
    document.querySelector('#ar-editor-wrap').classList.add('source-mode');
    document.querySelector('#ar-body-source').value = body;
    document.querySelector('[onclick="openArticleGeneratedPreview()"]').click();
  }, body);
  let popup;
  for (let attempt = 0; attempt < 50 && !popup; attempt++) {
    const {targetInfos: targets} = await cdp('Target.getTargets');
    popup = targets.find(target => target.type === 'page' && target.openerId);
    if (!popup) await wait(100);
  }
  assert(popup, '本番表示の別画面が開きません');
  activeSession = (await cdp('Target.attachToTarget', {targetId:popup.targetId, flatten:true})).sessionId;
  await until(() => document.readyState === 'complete' && document.querySelector('.tj-export button'));
  // ナビの非表示には共通CSSの遅延があるため、切り替えが終わってから押せる位置を測る。
  await until(() => getComputedStyle(document.querySelector('.nav-overlay')).visibility === 'hidden');
  assert.equal(await evaluate(() => document.documentElement.dataset.previewId), 'preview-export-draft');
  assert.match(await evaluate(() => document.querySelector('.article-detail h1').textContent), /保存前の記事タイトル/);
  await evaluate(() => {
    // ダウンロードされる実物のBlobを記録し、端末に検査用ファイルを保存しない。
    window.captures = [];
    const create = URL.createObjectURL;
    const blobs = new Map();
    URL.createObjectURL = blob => {
      const url = create.call(URL, blob);
      blobs.set(url, blob);
      return url;
    };
    const anchorClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (this.download && blobs.has(this.href)) {
        captures.push({filename:this.download, blob:blobs.get(this.href)});
      } else anchorClick.call(this);
    };
    window.print = () => { window.printCalled = true; };
  });

  for (const width of [1440, 390]) {
    await page('Emulation.setDeviceMetricsOverride', {
      width, height:844, screenWidth:width, screenHeight:844, deviceScaleFactor:width === 390 ? 3 : 1,
      mobile:width === 390,
    });
    await page('Emulation.setTouchEmulationEnabled', {enabled:width === 390});
    await until(width => Math.abs(innerWidth - width) < 20, width);
    const layout = await evaluate(async () => {
      const bar = document.querySelector('.tj-export').getBoundingClientRect();
      const label = document.querySelector('.tj-preview-label').getBoundingClientRect();
      const link = document.querySelector('.article-body a');
      link.scrollIntoView({block:'center', behavior:'instant'});
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const {x, y, width, height} = link.getClientRects()[0];
      const hit = document.elementFromPoint(x + width / 2, y + height / 2);
      return {
        metrics:[bar.left,bar.top,bar.right,bar.bottom,innerWidth,innerHeight],
        barInViewport:bar.left >= 0 && bar.right <= innerWidth && bar.bottom <= innerHeight,
        separated:bar.left >= label.right || bar.top >= label.bottom,
        linkAccessible:link.contains(hit),
        hit:hit?.tagName,
        link:[x,y,width,height],
      };
    });
    assert(layout.barInViewport && layout.separated && layout.linkAccessible, `${width}px: ${JSON.stringify(layout)}`);
  }
  await click('.tj-export button:nth-of-type(2)');
  await until(() => document.querySelector('.tj-export [role=status]').textContent.includes('枚を保存しました'));
  const jpgs = await evaluate(async () => Promise.all(captures.map(async ({filename,blob}) => {
    const bitmap = await createImageBitmap(blob);
    const canvas = document.createElement('canvas');
    canvas.width = 90;
    canvas.height = Math.ceil(bitmap.height / 12);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let lightPixels = 0;
    for (let i = 0; i < pixels.length; i += 4) if (pixels[i] > 80) lightPixels++;
    const result = {filename, type:blob.type, width:bitmap.width, lightPixels};
    bitmap.close();
    return result;
  })));
  assert(jpgs.length >= 2, '長い本文が複数の画像に分かれません');
  jpgs.forEach((jpg, index) => {
    assert.equal(jpg.filename, `preview-export-draft-${String(index + 1).padStart(2, '0')}.jpg`);
    assert.equal(jpg.type, 'image/jpeg');
    assert.equal(jpg.width, 1080);
    assert(jpg.lightPixels > 20, `${jpg.filename} の本文が描画されません`);
  });
  assert.match(await evaluate(() => document.querySelector('.tj-export [role=status]').textContent), /写真1枚/);
  await click('.tj-export button:nth-of-type(1)');
  await until(() => window.printCalled);
  await page('Emulation.setEmulatedMedia', {media:'print'});
  assert.deepEqual(await evaluate(() => {
    const body = document.querySelector('.article-body');
    const tail = [...document.querySelectorAll('.tj-export-skip')];
    return {
      articleVisible:getComputedStyle(body).display !== 'none',
      tailHidden:tail.length > 0 && tail.every(section => getComputedStyle(section).display === 'none'),
      toolsHidden:['.tj-export', '.tj-preview-label'].every(selector =>
        getComputedStyle(document.querySelector(selector)).display === 'none'),
      background:getComputedStyle(document.body).backgroundColor,
    };
  }), {articleVisible:true, tailHidden:true, toolsHidden:true, background:'rgb(8, 8, 8)'});
  const {data} = await page('Page.printToPDF', {preferCSSPageSize:true, printBackground:true});
  assert.equal(Buffer.from(data, 'base64').subarray(0, 5).toString(), '%PDF-');
  await page('Page.close');
  activeSession = sessionId;
  assert.equal(await evaluate(() => document.querySelector('#ar-body-source').value), body);
  assert.equal(await evaluate(() => document.querySelector('#ar-title').value), '保存前の記事タイトル');
  console.log(`✅ CMS本番表示で1440px・390pxの操作、JPEG ${jpgs.length}枚、読込失敗の表示、PDF、未保存原稿の保持を確認`);
} finally {
  if (browser) {
    browser.kill();
    await once(browser, 'exit').catch(() => {});
  }
  server.close();
  await removeProfile(profile);
}
