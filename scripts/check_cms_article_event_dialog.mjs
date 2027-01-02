#!/usr/bin/env node
/* CMSの記事イベントカードを開き、短い画面で場所の補完・必須欄の案内・記事保存を確認する。 */
import { removeProfile } from './lib/remove-profile.mjs';
import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {createReadStream, existsSync, mkdtempSync, readFileSync, statSync} from 'node:fs';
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
    const locate = () => evaluate(({selector, scroll}) => {
      const button = document.querySelector(selector);
      if (scroll) button.scrollIntoView({block:'center', behavior:'instant'});
      const {top, bottom, left, right} = button.getBoundingClientRect();
      const x = (left + right) / 2;
      const y = (top + bottom) / 2;
      return {x, y, top, bottom,
        clickable:top >= 0 && bottom <= innerHeight && !button.disabled &&
          button.contains(document.elementFromPoint(x, y))};
    }, {selector, scroll});
    // 画面を組み替えている途中は、ほかの要素に重なって押せない事がある。押せる形に落ち着くまで待つ（最大5秒）。
    let point = await locate();
    for (let attempt = 0; attempt < 50 && !point.clickable; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      point = await locate();
    }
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
          Object.assign(testArticle, {body:payload.body, festivalId:payload.festivalId, festivalrole:payload.festivalRole});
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

  async function selectFestival(id) {
    await evaluate(id => {
      const search = document.querySelector('#ar-event-festival-search');
      search.value = id;
      search.focus();
      search.dispatchEvent(new Event('input', {bubbles:true}));
    }, id);
    await click('#ar-event-festival-list button[data-id="' + id + '"]', true);
    await until(id => document.querySelector('#ar-event-festivalId').value === id &&
      !document.querySelector('#ar-event-insert').disabled, id);
  }

  const values = () => evaluate(() => Object.fromEntries(
    ['name', 'start', 'end', 'month', 'place', 'url', 'artists', 'note'].map(key =>
      [key, document.querySelector('#ar-event-' + key).value])
  ));
  async function enter(key, value) {
    await click('#ar-event-' + key, true);
    await page('Input.dispatchKeyEvent', {type:'keyDown', key:'a', code:'KeyA', modifiers:2, windowsVirtualKeyCode:65, commands:['selectAll']});
    await page('Input.insertText', {text:value});
  }
  const wonderfruit = {
    name:'Wonderfruit', start:'2026-12-03', end:'2026-12-07', month:'',
    place:'Pattaya, Thailand', url:'https://wonderfruit.co/', artists:'DJ NOBU', note:'検査用メモ',
  };
  const upclose = {
    ...wonderfruit, name:'AWAKENINGS Upclose', start:'2027-05-15', end:'2027-05-16',
    place:'Spaarnwoude, Netherlands', url:'https://www.awakenings.com/en/',
  };
  const rural = {
    ...wonderfruit, name:'rural', start:'2027-07-16', end:'2027-07-19',
    place:'nowhere CAMP, 福島', url:'https://ruraljp.com/',
  };
  const cleared = {...wonderfruit, name:'', start:'', end:'', place:'', url:''};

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
    if (height === 600) {
      await enter('artists', wonderfruit.artists);
      await enter('note', wonderfruit.note);
      for (const [festivalId, expected] of Object.entries({
        wonderfruit, 'awakenings-upclose':upclose, rural,
      })) {
        await selectFestival(festivalId);
        assert.deepEqual(await values(), expected);
      }

      await enter('place', '手入力の会場');
      await selectFestival('wonderfruit');
      assert.deepEqual(await values(), {...wonderfruit, place:'手入力の会場'});
      await click('#ar-event-festival-selected .fp-clear', true);
      assert.deepEqual(await values(), {...cleared, place:'手入力の会場'});

      // A touch keeps the entire date group even when a value equals an autofill.
      await selectFestival('wonderfruit');
      await evaluate(() => {
        const month = document.querySelector('#ar-event-month');
        month.value = '2026-05';
        month.dispatchEvent(new Event('input', {bubbles:true}));
      });
      const manualDates = {start:wonderfruit.start, end:wonderfruit.end, month:'2026-05'};
      await selectFestival('awakenings-upclose');
      assert.deepEqual(await values(), {...upclose, ...manualDates, place:'手入力の会場'});
      await selectFestival('unknown-event-dialog-festival');
      assert.deepEqual(await values(), {...cleared, ...manualDates, place:'手入力の会場'});
      assert.match(await evaluate(() => document.querySelector('#ar-event-festival-warning').textContent), /見つかりません/);
      await evaluate(async delayedId => {
        const originalFetch = window.fetch;
        let finishLookup;
        window.fetch = (url, options) => url === '/api/festivals/' + delayedId
          ? new Promise(resolve => { finishLookup = resolve; })
          : originalFetch(url, options);
        try {
          const previous = eventFestPickerSelect(delayedId);
          await eventFestPickerSelect('rural');
          finishLookup(Response.json({
            festival_id:delayedId, name:'遅れて届くフェス', has_page:false,
            official_url:'https://delayed.example/',
            editions:[{date_start:'2026-05-01', date_precision:'day'}],
          }));
          await previous;
        } finally {
          window.fetch = originalFetch;
        }
      }, 'delayed-festival-' + width);
      assert.deepEqual(await values(), {...rural, ...manualDates, place:'手入力の会場'});
      assert.equal(await evaluate(() => document.querySelector('#ar-event-festivalId').value), 'rural');
      await click('#ar-event-cancel', true);
      await click('#ar-event-toggle', true);
      console.log(`✅ ${url} ${width}×${height}: 3件の選び直し、手入力の保持、解除、未登録ID、応答の逆転`);
    }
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
        }, {key, value});
        assert(await evaluate(() => !document.querySelector('#ar-event-required-error')));
      }
    }
    await selectFestival(id);
    if (manual) assert.equal((await values()).month, '2027-07');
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
    const previewToggle = '#ar-preview-toggle';
    const previewShown = () => document.querySelector('#ar-editor-wrap').classList.contains('preview-mode');
    const cardVisible = ({name, url}) => {
      const preview = document.querySelector('#ar-preview-content');
      const card = preview.querySelector('.tj-event');
      return card?.getBoundingClientRect().width > 0 && preview.textContent.includes('既存の本文') &&
        card.querySelector('.tj-event-name')?.textContent === name &&
        card.querySelector('[itemprop="url"]')?.getAttribute('href') === url;
    };
    await click(previewToggle, true);
    const expectedCard = {wonderfruit, 'awakenings-upclose':upclose, rural}[id];
    await until(cardVisible, expectedCard);
    await click(previewToggle, true);
    assert(!(await evaluate(previewShown)));
    await click(previewToggle, true);
    await until(cardVisible, expectedCard);
    await click(previewToggle, true);
    const expected = await evaluate(() => ({body:document.querySelector('#ar-body-source').value, count:testWrites.length}));
    await click('#article-edit-banner .btn-yellow', true);
    await until(count => testWrites.length > count && document.body.textContent.includes('保存しました。下書き'), expected.count);
    assert.equal(await evaluate(() => testWrites.at(-1).body), expected.body);
    await evaluate(() => editRow('article', 2));
    assert.equal(await evaluate(() => document.querySelector('#ar-body-source').value.trim()), expected.body.trim());
    await evaluate(() => cancelEdit('article'));
    console.log(`✅ ${url} ${width}×${height}: ${id} → ${place}、挿入・キャンセル・プレビュー再表示・保存・記事再表示（挿入ボタンの下端 ${bottom}px）`);
  }
  for (const width of [390, 1440]) {
    await page('Emulation.setDeviceMetricsOverride', {width, height:760, mobile:width === 390, deviceScaleFactor:2});
    await evaluate(() => {
      Object.assign(testArticle, {festivalId:'transcendence', festivalrole:'', status:'published'});
      listCache.article = canonicalizeRows([{...testArticle}]);
      editRow('article', 2);
    });
    assert(await evaluate(() => g('ar-festivalRole') === 'main' && !formDirty && document.querySelector('[name="ar-festival-role"][value="main"]').checked));
    const count = await evaluate(() => testWrites.length);
    await click('#article-edit-banner .btn-yellow', true);
    await until(count => testWrites.length === count + 1, count);
    assert.equal(await evaluate(() => testWrites.at(-1).festivalRole), 'main');
    await evaluate(() => {
      listCache.article = canonicalizeRows([{...testArticle}]);
      editRow('article', 2);
      festPickerSelect('matricaria', 'MATRICARIA');
    });
    for (const status of ['published', 'scheduled']) {
      await evaluate(status => setVal('ar-status', status), status);
      await click('#article-edit-banner .btn-yellow', true);
      assert.equal(await evaluate(() => testWrites.length), count + 1);
      assert(await evaluate(() => document.activeElement.value === 'main'
        && document.querySelector('#ar-festival-role-error').textContent === '主役か関連かを選んでください'));
    }

    await page('Input.dispatchKeyEvent', {type:'keyDown', key:'ArrowRight', code:'ArrowRight', windowsVirtualKeyCode:39});
    await page('Input.dispatchKeyEvent', {type:'keyUp', key:'ArrowRight', code:'ArrowRight', windowsVirtualKeyCode:39});
    assert.equal(await evaluate(() => g('ar-festivalRole')), 'related');
    const layout = await evaluate(() => [...document.querySelectorAll('.article-festival-role-choices label')].map(label => {
      const {top, right} = label.getBoundingClientRect();
      return {top, right, viewport:innerWidth};
    }));
    assert(layout.every(box => box.right <= box.viewport));
    assert.equal(layout[0].top === layout[1].top, width > 600);

    const preview = await evaluate(async () => {
      const doc = new DOMParser().parseFromString('<aside class="article-sidebar"><section class="article-overview"></section><a class="article-sidebar-back"></a></aside>', 'text/html');
      await previewArticleFestivalAside_(doc);
      return {
        name:doc.querySelector('.article-related-fest-copy .disp')?.textContent,
        overview:!!doc.querySelector('.article-overview'),
      };
    });
    assert.deepEqual(preview, {name:'MATRICARIA', overview:false});

    await evaluate(() => {
      setVal('ar-status', 'draft');
      saveArticleDraft();
      festPickerClear();
      window.confirm = () => true;
      tryRecoverArticleDraft();
    });
    assert.deepEqual(await evaluate(() => [g('ar-festivalId'), g('ar-festivalRole')]), ['matricaria', 'related']);
    await click('#article-edit-banner .btn-yellow', true);
    await until(count => testWrites.length === count + 2, count);
    assert.equal(await evaluate(() => testWrites.at(-1).festivalRole), 'related');
    await evaluate(() => {
      listCache.article = canonicalizeRows([{...testArticle}]);
      editRow('article', 2);
    });
    assert.equal(await evaluate(() => g('ar-festivalRole')), 'related');
    const exported = await evaluate(() => {
      const records = canonicalizeRows([{...testArticle, status:'published'}]);
      return [buildFullDataJs({ARTICLES:records}), buildHubDataJs({ARTICLES:records})];
    });
    for (const output of exported) assert.match(output, /festivalRole: "related"/);
    await evaluate(() => {
      festPickerClear();
      submitArticle();
    });
    assert(await evaluate(() => !g('ar-festivalRole') && document.querySelector('#ar-festival-role-options').hidden));
    assert.doesNotMatch(await evaluate(() => document.querySelector('#code-article').textContent), /festivalRole/);
    await evaluate(() => cancelEdit('article'));
    console.log(`✅ ${url} ${width}px: 既存記事・役割のキーボード選択・復元・近接エラー・プレビュー・保存・書き出し`);
  }

} finally {
  if (browser && browser.exitCode === null && browser.signalCode === null) {
    const exited = once(browser, 'exit');
    browser.kill();
    await exited;
  }
  server.close();
  await removeProfile(profile);
}
