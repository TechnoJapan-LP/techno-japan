#!/usr/bin/env node
/* CMSの記事イベントカードを開き、短い画面で場所の補完・必須欄の案内・記事保存を確認する。 */
import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {createReadStream, existsSync, mkdtempSync, readFileSync, rmSync, statSync} from 'node:fs';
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
// 本番の公開 API 応答を記録したフィクスチャ。検査中は外部へ通信しない。
const apiRecords = Object.fromEntries(['wonderfruit', 'awakenings-upclose', 'rural'].map(id =>
  [id, readFileSync(new URL('./fixtures/article-event-festivals/' + id + '.json', import.meta.url))]));
const mime = {'.html':'text/html', '.js':'text/javascript', '.css':'text/css', '.json':'application/json'};
const server = http.createServer((req, res) => {
  const pathname = new URL(req.url, 'http://localhost').pathname;
  const record = pathname.startsWith('/api/festivals/') && apiRecords[pathname.split('/').at(-1)];
  if (record) {
    res.writeHead(200, {'Content-Type':'application/json'}).end(record);
    return;
  }
  const file = path.resolve(root, '.' + pathname);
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

  // GAS の読み書きはメモリ内の下書き記事だけを対象とする。
  await page('Network.enable');
  await page('Page.enable');
  await page('Network.setBlockedURLs', {urls:['https://*']});
  await page('Page.addScriptToEvaluateOnNewDocument', {source:`
    if (location.hostname === '127.0.0.1') {
      window.testArticle = {_row:2, id:'event-dialog-test', title:'検査記事', body:'既存の本文', status:'draft'};
      window.testWrites = [];
      const originalFetch = window.fetch.bind(window);
      window.fetch = async (url, options) => {
        const target = new URL(url, location.href);
        if (target.hostname !== 'script.google.com') return originalFetch(url, options);
        const sheet = target.searchParams.get('sheet');
        if (options?.method === 'POST') {
          const payload = JSON.parse(options.body);
          if (payload.action !== 'update_row' || payload.sheet !== 'ARTICLES') throw new Error('Unexpected GAS write');
          testWrites.push(payload);
          Object.assign(testArticle, {body:payload.body});
          return Response.json({status:'ok'});
        }
        return Response.json({status:'ok', rows:sheet === 'ARTICLES' ? [testArticle] : []});
      };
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

  for (const {width, height, mobile, id, place, manual} of [
    {width:1440, height:600, id:'wonderfruit', place:'Pattaya, Thailand'},
    {width:1440, height:760, id:'awakenings-upclose', place:'Spaarnwoude, Netherlands'},
    {width:390, height:600, mobile:true, id:'rural', place:'nowhere CAMP, 福島'},
    {width:390, height:760, mobile:true, id:'rural', place:'手入力の会場', manual:true},
  ]) {
    await page('Emulation.setDeviceMetricsOverride', {width, height, mobile:!!mobile, deviceScaleFactor:mobile ? 2 : 1});
    await evaluate(({width, height}) => {
      if (innerWidth !== width || innerHeight !== height) throw new Error('ビューポートの寸法が一致しません');
      testArticle.body = '既存の本文';
      listCache.article = [{...testArticle}];
      editRow('article', 2);
      document.querySelector('#ar-editor-wrap').classList.add('source-mode');
    }, {width, height});
    await click('#ar-event-toggle', true);
    if (manual) {
      for (const [key, value, message] of [
        ['name', 'rural', '名前'], ['place', place, '場所'], ['start', '2027-07', '開始日または開催月'],
      ]) {
        await click('#ar-event-insert', true);
        assert(await evaluate(({key, message}) => {
          const input = document.activeElement;
          const alert = input.nextElementSibling;
          return input.id === 'ar-event-' + key && input.getAttribute('aria-invalid') === 'true'
            && alert?.getAttribute('role') === 'alert' && alert.textContent === message + 'を入力してください';
        }, {key, message}));
        await evaluate(({key, value}) => {
          const input = document.querySelector('#ar-event-' + (key === 'start' ? 'month' : key));
          input.value = value;
          input.dispatchEvent(new Event('input', {bubbles:true}));
          if (key === 'start') input.value = '';
        }, {key, value});
        assert(await evaluate(() => !document.querySelector('#ar-event-required-error')));
      }
    }
    await evaluate(id => {
      const search = document.querySelector('#ar-event-festival-search');
      search.value = id;
      search.focus();
      search.dispatchEvent(new Event('input', {bubbles:true}));
    }, id);
    await click('#ar-event-festival-list button[data-id="' + id + '"]');
    await until(id => document.querySelector('#ar-event-festivalId').value === id, id);
    assert.equal(await evaluate(() => document.querySelector('#ar-event-place').value), place, id);
    await evaluate(() => {
      const dialog = document.querySelector('#ar-event-dialog .dialog-box');
      const {top, bottom} = dialog.getBoundingClientRect();
      if (top < 0 || bottom > innerHeight) throw new Error('ダイアログが画面外にはみ出しています');
      document.querySelector('#ar-event-festival-search').focus();
      document.querySelector('#ar-event-note').value = '検査用メモ';
    });
    assert(await evaluate(() => !document.querySelector('#ar-event-festival-list').hidden));
    const bottom = await click('#ar-event-insert', true);
    assert(await evaluate(({id, place}) => {
      const source = document.querySelector('#ar-body-source').value;
      return !document.querySelector('#ar-event-dialog') && source.includes('既存の本文')
        && source.includes('[[event|') && source.includes('|' + place + '|')
        && source.includes('|検査用メモ|' + id + ']]');
    }, {id, place}), '既存の本文を保ったままイベントカードを挿入できません');
    await evaluate(() => {
      openArticleEventForm();
      document.querySelector('#ar-event-festival-search').focus();
    });
    await click('#ar-event-cancel', true);
    assert(await evaluate(() => !document.querySelector('#ar-event-dialog')), 'キャンセルできません');
    const expected = await evaluate(() => ({body:document.querySelector('#ar-body-source').value, count:testWrites.length}));
    await click('#article-edit-banner .btn-yellow', true);
    await until(count => testWrites.length > count && document.body.textContent.includes('保存しました。下書き'), expected.count);
    assert.equal(await evaluate(() => testWrites.at(-1).body), expected.body);
    await evaluate(() => editRow('article', 2));
    assert.equal(await evaluate(() => document.querySelector('#ar-body-source').value.trim()), expected.body.trim());
    await evaluate(() => cancelEdit('article'));
    console.log(`✅ ${url} ${width}×${height}: ${id} → ${place}、挿入・キャンセル・保存・再表示（挿入ボタンの下端 ${bottom}px）`);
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
