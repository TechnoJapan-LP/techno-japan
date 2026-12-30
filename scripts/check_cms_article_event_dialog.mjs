#!/usr/bin/env node
/* CMSの記事イベントカードを開き、短い画面でフェス選択・挿入・キャンセルを確認する。 */
import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {createReadStream, existsSync, mkdtempSync, rmSync, statSync} from 'node:fs';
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
const mime = {'.html':'text/html', '.js':'text/javascript', '.css':'text/css', '.json':'application/json'};
const server = http.createServer((req, res) => {
  const file = path.resolve(root, '.' + new URL(req.url, 'http://localhost').pathname);
  if (!file.startsWith(root + path.sep) || !statSync(file, {throwIfNoEntry:false})?.isFile()) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, {'Content-Type':(mime[path.extname(file)] || 'application/octet-stream') + '; charset=utf-8'});
  createReadStream(file).pipe(res);
});

const profile = mkdtempSync(path.join(os.tmpdir(), 'tj-cms-event-dialog-'));
let browser;
try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}/cms.html`;
  browser = spawn(chrome, ['--headless=new', '--disable-gpu', '--no-sandbox', '--no-first-run',
    '--remote-debugging-pipe', '--user-data-dir=' + profile, 'about:blank'],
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
  const page = (method, params) => cdp(method, params, sessionId);
  async function evaluate(fn, arg) {
    const {result, exceptionDetails} = await page('Runtime.evaluate', {
      expression:`(${fn})(${JSON.stringify(arg) ?? ''})`, awaitPromise:true, returnByValue:true,
    });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
    return result.value;
  }
  async function until(fn, arg) {
    const deadline = Date.now() + 10000;
    do {
      if (await evaluate(fn, arg)) return;
      await wait(100);
    } while (Date.now() < deadline);
    throw new Error('画面の更新を確認できません: ' + fn);
  }
  async function click(selector, scroll = false) {
    const point = await evaluate(({selector, scroll}) => {
      const button = document.querySelector(selector);
      if (scroll) button.scrollIntoView({block:'nearest'});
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

  // 外部接続を切り、フェス候補にはローカルの公開データを利用する。
  await page('Network.enable');
  await page('Network.setBlockedURLs', {urls:['https://*']});
  await page('Page.addScriptToEvaluateOnNewDocument', {source:`
    if (location.hostname === '127.0.0.1') {
      localStorage.setItem('cms_token', 'local-layout-test');
      localStorage.setItem('cms_token_exp', String(Date.now() + 60000));
    }
  `});
  await page('Page.navigate', {url});
  await until(() => document.readyState === 'complete' && typeof openArticleEventForm === 'function');
  await evaluate(async () => {
    document.querySelector('#sec-article').classList.add('active');
    document.querySelector('#ar-editor-wrap').classList.add('source-mode');
    await loadArticleFestivalData();
    if (!articleFestivalRows().some(row => row.id === 'rural')) throw new Error('rural のフェスデータがありません');
  });

  for (const {width, height, mobile} of [
    {width:1440, height:600}, {width:1440, height:700}, {width:1440, height:800},
    {width:390, height:600, mobile:true},
  ]) {
    await page('Emulation.setDeviceMetricsOverride', {width, height, mobile:!!mobile, deviceScaleFactor:mobile ? 2 : 1});
    await evaluate(({width, height}) => {
      if (innerWidth !== width || innerHeight !== height) throw new Error('ビューポートの寸法が一致しません');
      document.querySelector('#ar-body-source').value = '既存の本文\n';
      openArticleEventForm();
      const search = document.querySelector('#ar-event-festival-search');
      search.value = 'rural';
      search.focus();
      search.dispatchEvent(new Event('input', {bubbles:true}));
    }, {width, height});
    await click('#ar-event-festival-list button[data-id="rural"]');
    await until(() => document.querySelector('#ar-event-festivalId').value === 'rural');
    await evaluate(() => {
      const dialog = document.querySelector('#ar-event-dialog .dialog-box');
      const {top, bottom} = dialog.getBoundingClientRect();
      if (top < 0 || bottom > innerHeight) throw new Error('ダイアログが画面外にはみ出しています');
      document.querySelector('#ar-event-festival-search').focus();
      document.querySelector('#ar-event-note').value = '検査用メモ';
    });
    assert(await evaluate(() => !document.querySelector('#ar-event-festival-list').hidden));
    const bottom = await click('#ar-event-insert', true);
    assert(await evaluate(() => {
      const source = document.querySelector('#ar-body-source').value;
      return !document.querySelector('#ar-event-dialog') && source.includes('既存の本文')
        && source.includes('[[event|') && source.includes('|検査用メモ|rural]]');
    }), '既存の本文を保ったままイベントカードを挿入できません');
    await evaluate(() => {
      openArticleEventForm();
      document.querySelector('#ar-event-festival-search').focus();
    });
    await click('#ar-event-cancel', true);
    assert(await evaluate(() => !document.querySelector('#ar-event-dialog')), 'キャンセルできません');
    console.log(`✅ ${url} ${width}×${height}: フェス一覧を開いた状態で挿入・キャンセル（挿入ボタンの下端 ${bottom}px）`);
  }
} finally {
  if (browser && browser.exitCode === null) {
    const exited = once(browser, 'exit');
    browser.kill();
    await exited;
  }
  server.close();
  rmSync(profile, {recursive:true, force:true, maxRetries:5, retryDelay:100});
}
