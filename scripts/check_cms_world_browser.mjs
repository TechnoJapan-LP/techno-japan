#!/usr/bin/env node
/* CMS の世界フェス画面をモック API と実ブラウザで操作する。 */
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
const mime = {'.html':'text/html', '.js':'text/javascript', '.css':'text/css', '.json':'application/json'};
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

const profile = mkdtempSync(path.join(os.tmpdir(), 'tj-cms-world-'));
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
  // 一覧の読み込みで画面の高さが変わる間は、測った場所と押す場所がずれて空振りする。
  const listReady = () => until(() => !document.querySelector('#world-list').hidden &&
    !document.querySelector('#world-status').textContent);
  async function click(selector, scroll = false) {
    const locate = () => evaluate(({selector, scroll}) => {
      const button = document.querySelector(selector);
      if (scroll) button.scrollIntoView({block:'center', behavior:'instant'});
      const {top, bottom, left, right} = button.getBoundingClientRect();
      const x = (left + right) / 2;
      const y = (top + bottom) / 2;
      const hit = document.elementFromPoint(x, y);
      return {x, y, top, bottom, hit:hit?.className || hit?.tagName,
        clickable:top >= 0 && bottom <= innerHeight && !button.disabled && button.contains(hit)};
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

  async function checkLinkStyles(width) {
    const links = await evaluate(() => {
      function luminance(color) {
        const [red, green, blue] = color.match(/^rgb\((\d+), (\d+), (\d+)\)$/).slice(1).map(value => {
          const channel = Number(value) / 255;
          return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
      }
      return [...document.querySelectorAll('#world-record a')].map(link => {
        const {color, textDecorationLine} = getComputedStyle(link);
        let background;
        for (let element = link; element; element = element.parentElement) {
          background = getComputedStyle(element).backgroundColor;
          if (background !== 'rgba(0, 0, 0, 0)') break;
        }
        const foregroundLight = luminance(color);
        const backgroundLight = luminance(background);
        const contrast = (Math.max(foregroundLight, backgroundLight) + 0.05) /
          (Math.min(foregroundLight, backgroundLight) + 0.05);
        return {url:link.href, color, background, textDecorationLine, contrast};
      });
    });
    for (const link of links) {
      const context = `${width}px ${link.url}`;
      assert.ok(!['rgb(0, 0, 238)', 'rgb(85, 26, 139)'].includes(link.color), `${context}: ${link.color}`);
      assert.ok(link.textDecorationLine.split(' ').includes('underline'), `${context}: 下線がありません`);
      assert.ok(link.contrast >= 4.5, `${context}: ${link.color} / ${link.background} = ${link.contrast}`);
    }
    return links;
  }

  await page('Network.enable');
  await page('Page.enable');
  await page('Network.setBlockedURLs', {urls:['https://*']});
  await page('Page.addScriptToEvaluateOnNewDocument', {source:`
    if (location.hostname === '127.0.0.1') {
      window.testDocumentId = crypto.randomUUID();
      const token = 'a'.repeat(64);
      const accounts = {
        baseline:{token, name:'Baseline', role:'admin', shared:false},
        shared:{token:'b'.repeat(64), name:'', role:'admin', shared:true},
        a:{token:'c'.repeat(64), name:'Member A', role:'editor', shared:false},
        b:{token:'d'.repeat(64), name:'Member B', role:'admin', shared:false},
        refreshed:{token:'e'.repeat(64), name:'Member B', role:'admin', shared:false},
        failed:{token:'f'.repeat(64), name:'Unavailable', role:'editor', shared:false},
      };
      const keepingSession = sessionStorage.getItem('test-reload');
      if (!keepingSession && !sessionStorage.getItem('test-logout')) {
        sessionStorage.removeItem('tj_cms_world_session');
        localStorage.setItem('cms_token', token);
        localStorage.setItem('cms_token_exp', String(Date.now() + 600000));
        localStorage.setItem('cms_user', JSON.stringify({name:'Baseline', role:'admin', shared:false}));
      }
      const fixtures = Array.from({length:950}, (_, i) => ({
        festival_id:'sample-' + i, name:i === 0 ? 'Synthetic Festival' : 'Festival ' + i,
        aliases:[i === 0 ? 'Special Alias' : 'Common Alias'], country:i === 0 ? 'JP' : 'DE',
        city:i === 0 ? 'Tokyo' : 'Berlin', genres:[i === 0 ? 'TECHNO' : 'HOUSE'],
        coverage_tier:i === 0 ? 'skip' : 'editorial',
        next_edition:i === 0 ? null : {start:'2099-01-01',end:'2099-01-03',precision:'day'},
        last_verified_at:i === 0 ? '2020-01-01' : new Date().toISOString().slice(0, 10),
        has_official_url:i === 0 ? 0 : 1, brand_status:i === 0 ? 'fixture-status' : 'active', version:1,
      }));
      const realFetch = window.fetch.bind(window);
      let cookieToken = keepingSession ? sessionStorage.getItem('test-cookie') : undefined;
      window.sessionTrace = [];
      window.useTestAccount = key => {
        const {token, name, role, shared} = accounts[key];
        AUTH_TOKEN = token;
        localStorage.setItem('cms_token', token);
        localStorage.setItem('cms_user', JSON.stringify({name, role, shared}));
        initCmsEditorName();
        applyCmsRoleUi_();
        window.sessionTrace = [];
      };
      window.sessionCalls = 0;
      window.editMode = false;
      window.editorOnly = false;
      window.conflictOnSave = false;
      window.savedEditions = [];
      window.listCalls = 0;
      const brand = {
        ...fixtures[0], owner:'airtable', skip_reason:'synthetic reason',
        official_url:'http://example.test/festival', last_source_url:'https://example.test/check',
        instagram:'@synthetic',
        notes:JSON.stringify({features:'<img src=x onerror=alert(1)>', tags:['outdoor'], info:{stages:2}}),
      };
      const editions = [
        {edition_id:'new',date_start:'2030-01-01',country:'JP',city:'Tokyo',location:'Test venue',lat:35,lng:140,
          ticket_url:'https://example.test/tickets',source_url:'javascript:alert(1)',notes:'Plain text',version:1},
        {edition_id:'old',date_start:'2029-01-01',version:1},
      ];
      const proposal = {
        entity:'festival', entity_id:'sample-0', festival_name:'Synthetic Festival', action:'update',
        current:{memo:'Current memo',version:2}, observed:{memo:'Original memo'},
        source_url:'https://example.test/source', confidence:'high', warnings:[], conflicts:[],
        set:{memo:'<img src=x onerror=alert(1)>'}, version_changed:false, note:'A proposal',
      };
      let proposals = [
        {...proposal, proposal_id:'normal'},
        {...proposal, proposal_id:'low', confidence:'low'},
        {...proposal, proposal_id:'warn', source_url:'javascript:alert(1)',
          warnings:[{field:'country',code:'missing_country'}]},
        {...proposal, proposal_id:'conflict', conflicts:['memo'], version_changed:true, set:{memo:'Proposed memo'}},
      ];
      window.sentDecisions = [];
      window.decisionRequests = [];
      window.loadBulkProposals = () => {
        proposals = [
          ...Array.from({length:11}, (_, index) => ({...proposal, entity:'edition', action:'create',
            proposal_id:'edition-' + index, current:null, observed:null, set:{event_status:'scheduled'}})),
          {...proposal, action:'create', proposal_id:'parent', current:null, observed:null, set:{name:'New Festival'}},
        ];
        window.decisionRequests = [];
      };
      window.expireTestSession = () => { cookieToken = undefined; };
      window.fetch = async (url, options) => {
        const target = new URL(url, location.href);
        if (target.hostname === 'script.google.com') {
          if (options?.method === 'POST') {
            const body = JSON.parse(options.body);
            if (body.action === 'test_expire') {
              return Response.json(body.cmsAuth === accounts.refreshed.token
                ? {status:'ok'} : {status:'error', message:'Invalid auth token'});
            }
            if (body.action === 'login' && body.userName === 'Member B') {
              const {token, name, role, shared} = accounts.refreshed;
              return Response.json({status:'ok', token, expires:Date.now() + 600000, user:{name, role, shared}});
            }
            throw new Error('Unexpected GAS write');
          }
          return Response.json({status:'ok', rows:[]});
        }
        if (target.pathname === '/api/cms/session') {
          if (options?.method === 'DELETE') {
            sessionStorage.setItem('test-logout', window.failLogout ? 'failed' : 'cleared');
            if (window.failLogout) throw new TypeError('Synthetic network failure');
            cookieToken = undefined;
            sessionStorage.removeItem('test-cookie');
            return Response.json({});
          }
          const requested = JSON.parse(options.body).token;
          const key = Object.keys(accounts).find(key => accounts[key].token === requested);
          if (options?.method !== 'POST' || !key) throw new Error('Missing token');
          window.sessionTrace.push('exchange:' + key);
          window.sessionCalls++;
          if (key === 'failed') return Response.json({}, {status:502});
          cookieToken = requested;
          sessionStorage.setItem('test-cookie', requested);
          return Response.json({});
        }
        if (!target.pathname.startsWith('/api/cms/')) return realFetch(url, options);
        const identity = Object.values(accounts).find(account => account.token === cookieToken);
        window.sessionTrace.push(target.pathname + ':' + (identity?.name || 'shared'));
        if (!identity || new Headers(options?.headers).get('X-CMS-Session-Mark') !==
            (await sha256(cookieToken)).slice(0, 32)) return Response.json({}, {status:401});
        if (target.pathname === '/api/cms/me') {
          return Response.json({source:window.editMode ? 'cms' : 'airtable', name:identity.name,
            shared:identity.shared, can_edit:window.editMode && !identity.shared,
            can_admin:window.editMode && !identity.shared && identity.role === 'admin' && !window.editorOnly});
        }
        if (target.pathname === '/api/cms/proposals') {
          return Response.json({count:proposals.length, batches:proposals.length ? [{
            batch_id:'synthetic', batch_title:'<b>Synthetic batch</b>', created_name:'Researcher',
            created_at:'2030-01-01T00:00:00Z', items:proposals,
          }] : []});
        }
        if (target.pathname === '/api/cms/proposals/decide') {
          const {decisions} = JSON.parse(options.body);
          window.sentDecisions.push(...decisions);
          window.decisionRequests.push(decisions.map(entry => entry.proposal_id));
          proposals = proposals.filter(item => !decisions.some(entry => entry.proposal_id === item.proposal_id));
          return Response.json({results:decisions.map(entry => ({proposal_id:entry.proposal_id,
            status:entry.decision === 'approve' ? 'approved' : 'rejected'}))});
        }
        if (options?.method === 'PATCH') {
          const body = JSON.parse(options.body);
          if (window.conflictOnSave && !target.search) {
            window.conflictOnSave = false;
            Object.assign(brand,{memo:'相手のメモ',version:brand.version + 1});
          }
          if (brand.version !== body.base_version) {
            return Response.json({error:'version_conflict',current:brand}, {status:409});
          }
          if (body.set.official_url?.startsWith('javascript:')) {
            return Response.json({error:'validation_failed',errors:[{field:'official_url',code:'invalid_url'}]}, {status:422});
          }
          const before = Object.fromEntries(Object.keys(body.set).map(field => [field, brand[field] ?? null]));
          if (target.search) return Response.json({row:brand,before,after:body.set,warnings:[{field:'country',code:'missing_country'}]});
          Object.assign(brand,body.set,{version:brand.version+1});
          return Response.json({row:{...brand,aliases:JSON.stringify(brand.aliases),genres:JSON.stringify(brand.genres)}});
        }
        if (options?.method === 'POST' && target.pathname.endsWith('/editions')) {
          const {edition} = JSON.parse(options.body);
          if (target.search) return Response.json({before:null,after:edition,warnings:[]});
          const row = {...edition,version:1};
          editions.push(row);
          window.savedEditions.push(row);
          return Response.json({row});
        }
        if (target.pathname === '/api/cms/festivals') {
          window.listCalls++;
          return Response.json({imported_at:'2026-12-30T12:00:00.123456+00:00', festivals:fixtures});
        }
        const row = fixtures[Number(target.pathname.split('-').at(-1))];
        return Response.json({
          festival: row.festival_id === 'sample-0' ? brand : {...row, owner:'lp', instagram:'https://www.instagram.com/synthetic/'},
          editions,
        });
      };
    }
  `});
  for (const width of [1440, 390]) {
    await page('Emulation.setDeviceMetricsOverride', {
      width, height:900, deviceScaleFactor:width === 390 ? 3 : 1, mobile:width === 390,
    });
    await page('Emulation.setTouchEmulationEnabled', {enabled:width === 390});
    await page('Page.navigate', {url});
    await until(() => document.readyState === 'complete' && typeof window.openCmsWorld === 'function');
    if (width === 390) {
      await click('.cms-menu-toggle');
      await wait(350);
    }
    await click('.sidebar nav button[onclick*="world"]');
    if (width === 390) await until(() => document.querySelector('.sidebar').getBoundingClientRect().right <= 0);
    await until(() => document.querySelector('#world-count').textContent === '950 件');
    assert.equal(await evaluate(() => document.querySelector('#world-imported').textContent),
      '最後に取り込んだ日時 2026-12-30 21:00');
    assert.equal(await evaluate(() => document.querySelector('#world-rows li button span:nth-of-type(2)').textContent),
      '次回未定');
    assert.ok(await evaluate(() => document.querySelector('#world-rows').getBoundingClientRect().top -
      document.querySelector('#world-count').getBoundingClientRect().bottom >= 8));
    assert.equal(await evaluate(() => document.querySelectorAll('#world-rows li').length), 60);
    assert.equal(await evaluate(() => window.sessionCalls), 1);
    assert.ok(await evaluate(() => document.querySelector('#world-rows').textContent.includes('2099-01-01 〜 2099-01-03')));
    await click('#world-more', true);
    assert.equal(await evaluate(() => document.querySelectorAll('#world-rows li').length), 120);

    await click('label:has(#world-no-url)', true);
    assert.equal(await evaluate(() => document.querySelector('#world-count').textContent), '1 件');
    await click('label:has(#world-no-url)', true);
    assert.equal(await evaluate(() => document.querySelector('#world-count').textContent), '950 件');

    await click('#world-query', true);
    const start = performance.now();
    await page('Input.insertText', {text:'special alias'});
    await until(() => document.querySelector('#world-count').textContent === '1 件');
    const responseTime = performance.now() - start;
    assert.ok(responseTime < 500, `Search took ${responseTime.toFixed(1)} ms`);
    await evaluate(() => {
      for (const [id, value] of [['country','JP'], ['genre','TECHNO'], ['tier','skip']]) {
        const select = document.querySelector('#world-' + id);
        select.value = value;
        select.dispatchEvent(new Event('change', {bubbles:true}));
      }
    });
    for (const id of ['no-date','stale','no-url']) {
      await click('label:has(#world-' + id + ')', true);
      assert.ok(await evaluate(id => document.querySelector('#world-' + id).checked, id));
    }
    assert.equal(await evaluate(() => document.querySelector('#world-count').textContent), '1 件');
    await evaluate(() => window.expireTestSession());
    await click('#world-rows button', true);
    await until(() => document.querySelectorAll('#world-record details').length === 2);
    assert.equal(await evaluate(() => window.sessionCalls), 2);
    assert.ok(await evaluate(() => {
      const detail = document.querySelector('#world-record');
      return detail.textContent.includes('<img src=x onerror=alert(1)>') &&
        detail.textContent.includes('synthetic reason') && !detail.querySelector('img,input,select,textarea') &&
        detail.querySelector('summary').textContent === '2030-01-01';
    }));
    await click('#world-record summary', true);
    assert.ok(await evaluate(() => document.querySelector('#world-record details').open));
    const detailFields = await evaluate(() => {
      const record = document.querySelector('#world-record');
      const fields = [...record.querySelectorAll('dd')];
      const headings = record.querySelectorAll('h3');
      const festival = record.querySelector('dl');
      return {
        links:[...record.querySelectorAll('a')].map(link => [link.textContent, link.href, link.target, link.rel]),
        plain:fields.filter(field => ['@synthetic', 'javascript:alert(1)'].includes(field.textContent))
          .map(field => field.textContent),
        notes:fields.filter(field => field.previousElementSibling.textContent === 'Airtable のメモ').map(field => field.textContent),
        gaps:[
          headings[0].getBoundingClientRect().top - document.querySelector('#world-back').getBoundingClientRect().bottom,
          festival.getBoundingClientRect().top - headings[0].getBoundingClientRect().bottom,
          headings[1].getBoundingClientRect().top - festival.getBoundingClientRect().bottom,
        ],
      };
    });
    const links = ['http://example.test/festival', 'https://example.test/check', 'https://example.test/tickets'];
    assert.deepEqual(detailFields.links, links.map(url => [url, url, '_blank', 'noopener noreferrer']));
    const linkStyles = await checkLinkStyles(width);
    assert.deepEqual(detailFields.plain, ['@synthetic', 'javascript:alert(1)']);
    assert.deepEqual(detailFields.notes, [
      'features: <img src=x onerror=alert(1)>\ntags: ["outdoor"]\ninfo: {"stages":2}', 'Plain text',
    ]);
    assert.ok(detailFields.gaps.every(gap => gap >= 8), JSON.stringify(detailFields.gaps));
    await click('#world-back', true);
    await until(() => !document.querySelector('#world-list').hidden);
    assert.equal(await evaluate(() => document.querySelector('#world-query').value), 'special alias');

    await evaluate(() => {
      for (const field of document.querySelectorAll('#world-list input, #world-list select')) {
        if (field.type === 'checkbox') field.checked = false;
        else field.value = '';
        field.dispatchEvent(new Event(field.type === 'search' ? 'input' : 'change', {bubbles:true}));
      }
    });
    await click('#world-rows li:nth-child(2) button', true);
    await until(() => document.querySelector('#world-record').textContent.includes('フェス欄で編集'));
    const lpLinkStyles = await checkLinkStyles(width);
    assert.ok(lpLinkStyles.some(link => link.url === 'https://www.instagram.com/synthetic/'));
    assert.ok(await evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const minContrast = Math.min(...[...linkStyles, ...lpLinkStyles].map(link => link.contrast));
    console.log(`✅ ${url} ${width}×900: 950件・検索と絞り込み・詳細と開催回・LP案内・期限切れから復帰・次回未定・日本時間・リンクの下線と色（最小 ${minContrast.toFixed(2)}:1）・メモ・余白（検索 ${responseTime.toFixed(1)} ms）`);

    assert.ok(await evaluate(() => document.querySelector('#world-access').textContent.includes('Airtable') &&
      document.querySelector('#world-add').hidden && !document.querySelector('#world-edit')));
    await evaluate(() => { window.editMode = true; });
    await click('#world-back', true);
    await until(() => !document.querySelector('#world-add').hidden);
    assert.ok(await evaluate(() => {
      const imported = document.querySelector('#world-imported');
      return imported.hidden && !imported.textContent &&
        document.querySelector('#world-access').textContent === '編集はこの画面で行います。';
    }));
    async function input(selector, value) {
      await evaluate(({selector,value}) => {
        const field = document.querySelector(selector);
        field.value = value;
        field.dispatchEvent(new Event('input', {bubbles:true}));
      }, {selector,value});
    }
    await click('#world-rows li:first-child button', true);
    await until(() => document.querySelector('#world-edit'));
    await click('#world-edit', true);
    assert.equal(await evaluate(() => document.querySelector('#world-record select[name="brand_status"]').value), 'fixture-status');
    assert.ok(await evaluate(() => {
      const remove = document.querySelector('#world-record .world-danger');
      const save = document.querySelector('#world-review');
      return getComputedStyle(remove).color === 'rgb(255, 82, 82)' &&
        getComputedStyle(remove).display === 'block' && save.classList.contains('btn-accent');
    }));
    await input('#world-record [name="genres"]', 'TECHNO、HOUSE/AMBIENT,DISCO');
    await input('#world-record [name="official_url"]', 'javascript:alert(1)');
    await click('#world-review', true);
    await until(() => document.querySelector('.world-dialog').textContent.includes('http または https'));
    await click('.world-dialog button', true);
    await input('#world-record [name="official_url"]', 'http://example.test/festival');
    const memo = '<img src=x onerror=alert(1)>';
    await input('#world-record textarea[name="memo"]', memo);
    await click('#world-back', true);
    await click('#world-keep-editing', true);
    assert.equal(await evaluate(() => document.querySelector('#world-record textarea[name="memo"]').value), memo);
    await evaluate(() => { window.conflictOnSave = true; });
    await click('#world-review', true);
    await until(() => document.querySelector('#world-save'));
    assert.ok(await evaluate(() => {
      const dialog = document.querySelector('.world-dialog');
      const rect = dialog.getBoundingClientRect();
      return Math.abs((rect.left + rect.right) / 2 - innerWidth / 2) < 2 &&
        Math.abs((rect.top + rect.bottom) / 2 - innerHeight / 2) < 2 &&
        dialog.querySelector('.world-warning h4').textContent === '注意';
    }));
    await click('#world-save', true);
    await until(() => document.querySelector('#world-resolve'));
    assert.ok(await evaluate(() => document.querySelector('.world-dialog').textContent.includes('相手のメモ')));
    await input('.world-dialog label:last-of-type select', 'mine');
    await click('#world-resolve', true);
    await until(() => document.querySelector('#world-save'));
    assert.ok(await evaluate(() => document.querySelector('.world-dialog').textContent.includes('<img src=x') &&
      !document.querySelector('.world-dialog img') &&
      document.querySelector('.world-dialog').textContent.includes('TECHNO / HOUSE / AMBIENT / DISCO')));
    await click('#world-save', true);
    await until(() => document.querySelector('#world-edit'));
    assert.ok(await evaluate(() => document.querySelector('#world-record').textContent.includes('<img src=x') &&
      !document.querySelector('#world-record img')));
    await click('#world-edit', true);
    await click('#world-edition-add', true);
    await input('.world-dialog input', '2030');
    await click('#world-edition-create', true);
    assert.equal(await evaluate(() => document.querySelector('.world-edition[open] summary').textContent), 'sample-0-2030-2');
    assert.equal(await evaluate(() => document.querySelector('.world-edition[open] input[name="location"]').value), 'Test venue');
    await click('#world-review', true);
    await until(() => document.querySelector('#world-save'));
    await click('#world-save', true);
    await until(() => window.savedEditions.length === 1 && document.querySelector('#world-edit'));
    assert.ok(await evaluate(() => window.listCalls === 1 &&
      document.querySelector('#world-record').textContent.includes('sample-0-2030-2') &&
      document.documentElement.scrollWidth <= innerWidth));
    await click('#world-back', true);
    await until(() => !document.querySelector('#world-list').hidden);
    await click('#world-add', true);
    await input('#world-record input[name="name"]', 'New Synthetic Fest');
    assert.equal(await evaluate(() => document.querySelector('input[name="festival_id"]').value), 'new-synthetic-fest');
    await click('#world-back', true);
    await click('#world-discard', true);
    await until(() => !document.querySelector('#world-list').hidden);
    console.log(`✅ ${url} ${width}×900: 原本切り替え時の取り込み日時と案内、編集、確認、競合選択、保存、開催回追加、未保存確認、危険な値の無効化`);

    await evaluate(() => { window.editorOnly = true; });
    await click('#world-proposals-tab', true);
    await until(() => document.querySelectorAll('.world-proposal').length === 4);
    assert.ok(await evaluate(() => !document.querySelector('#world-proposals button, #world-proposals input')));
    await click('#world-list-tab', true);
    await listReady();
    await evaluate(() => { window.editorOnly = false; });
    await click('#world-proposals-tab', true);
    await until(() => document.querySelectorAll('.world-proposal input').length === 3);
    assert.deepEqual(await evaluate(() => [...document.querySelectorAll('.world-proposal input')].map(input => input.checked)),
      [true, false, false]);
    assert.ok(await evaluate(() => {
      const panel = document.querySelector('#world-proposals');
      return panel.textContent.includes('<b>Synthetic batch</b>') && panel.textContent.includes('<img src=x') &&
        panel.textContent.includes('javascript:alert(1)') && !panel.querySelector('img, b, a[href^="javascript:"]') &&
        panel.textContent.includes('Current memo') && panel.textContent.includes('Proposed memo') &&
        panel.textContent.includes('Original memo') && document.documentElement.scrollWidth <= innerWidth;
    }));
    await click('.world-proposal-batch > .world-actions .btn-accent', true);
    await until(() => document.querySelectorAll('.world-proposal').length === 3 &&
      document.querySelector('#world-decision-result').textContent.includes('反映 1 件、競合 0 件、失敗 0 件'));
    await click('.world-proposal .world-actions .btn-accent', true);
    await until(() => document.querySelectorAll('.world-proposal').length === 2);
    await click('.world-proposal label', true);
    await click('.world-proposal-batch > .world-actions .world-danger', true);
    await until(() => document.querySelectorAll('.world-proposal').length === 1);
    assert.deepEqual(await evaluate(() => window.sentDecisions), [
      {proposal_id:'normal', decision:'approve'},
      {proposal_id:'conflict', decision:'approve', confirmed_version:2},
      {proposal_id:'low', decision:'reject'},
    ]);
    console.log(`✅ ${url} ${width}×900: 提案の閲覧権限、チェック初期値、選択承認、競合の再確認、却下、HTML と危険な出典の無効化`);
    await click('#world-list-tab', true);
    await listReady();
    await evaluate(() => window.loadBulkProposals());
    await click('#world-proposals-tab', true);
    await until(() => document.querySelectorAll('.world-proposal input:checked').length === 12);
    await click('.world-proposal-batch > .world-actions .btn-accent', true);
    await until(() => !document.querySelector('.world-proposal') &&
      document.querySelector('#world-decision-result').textContent.includes('反映 12 件、競合 0 件、失敗 0 件'));
    assert.deepEqual(await evaluate(() => window.decisionRequests), [
      ['parent', ...Array.from({length:9}, (_, index) => 'edition-' + index)],
      ['edition-9', 'edition-10'],
    ]);
    console.log(`✅ ${url} ${width}×900: 承認12件を10件と2件に分け、親フェスを先に送信`);

    async function switchAccount(key, name, canEdit) {
      await evaluate(key => window.useTestAccount(key), key);
      await click('#world-list-tab', true);
      await until(() => !document.querySelector('#world-list').hidden);
      const trace = await evaluate(() => window.sessionTrace);
      assert.equal(trace[0], 'exchange:' + key);
      assert.equal(trace.filter(entry => entry.startsWith('exchange:')).length, 1);
      assert.ok(trace.slice(1).every(entry => entry.endsWith(':' + name)), JSON.stringify(trace));
      assert.equal(await evaluate(() => !document.querySelector('#world-add').hidden), canEdit);
    }

    await switchAccount('shared', 'shared', false);
    assert.equal(await evaluate(() => document.querySelector('#world-access').textContent),
      '共通パスワードでログイン中のため、見るだけです。ログアウトして、メンバー登録した名前とパスワードで入ると編集できます。');
    assert.ok(await evaluate(() => document.querySelector('#cms-editor-name').textContent.includes('（共通パスワード）') &&
      !document.querySelector('#world-relogin').hidden && document.documentElement.scrollWidth <= innerWidth));
    await switchAccount('a', 'Member A', true);
    await switchAccount('shared', 'shared', false);
    await switchAccount('a', 'Member A', true);
    await switchAccount('b', 'Member B', true);
    assert.ok(await evaluate(() => document.querySelector('#world-relogin').hidden));

    await evaluate(() => window.useTestAccount('failed'));
    await click('#world-list-tab', true);
    await until(() => document.querySelector('#world-status').textContent.includes('ログインし直して'));
    assert.deepEqual(await evaluate(() => window.sessionTrace), ['exchange:failed']);
    assert.equal(await evaluate(() => sessionStorage.getItem('tj_cms_world_session')), null);

    await switchAccount('b', 'Member B', true);
    await evaluate(() => {
      window.sessionTrace = [];
      window.recoveredGas = fetch(GAS_URL, {method:'POST', body:JSON.stringify({action:'test_expire'})})
        .then(response => response.json());
    });
    await until(() => !document.querySelector('#cms-login').hidden);
    await input('#cms-login [name="userName"]', 'Member B');
    await input('#cms-login [name="password"]', 'synthetic-password');
    await click('#cms-login button[type="submit"]', true);
    assert.deepEqual(await evaluate(() => window.recoveredGas), {status:'ok'});
    await click('#world-list-tab', true);
    await until(() => !document.querySelector('#world-list').hidden);
    assert.equal(await evaluate(() => window.sessionTrace[0]), 'exchange:refreshed');
    assert.equal(await evaluate(() => window.sessionTrace.filter(entry => entry.startsWith('exchange:')).length), 1);
    assert.match(await evaluate(() => sessionStorage.getItem('tj_cms_world_session')), /^[a-f0-9]{32}$/);

    await click('#world-add', true);
    await input('#world-record input[name="name"]', 'Unsaved Synthetic Fest');
    await evaluate(() => window.cmsLogout());
    await click('#world-keep-editing', true);
    assert.equal(await evaluate(() => document.querySelector('#world-record input[name="name"]').value), 'Unsaved Synthetic Fest');
    assert.equal(await evaluate(() => sessionStorage.getItem('test-logout')), null);
    await until(() => !document.querySelector('.world-dialog'));
    await click('#world-back', true);
    await click('#world-discard', true);
    await until(() => !document.querySelector('#world-list').hidden);

    const documentId = await evaluate(() => {
      sessionStorage.setItem('test-reload', '1');
      return window.testDocumentId;
    });
    await page('Page.reload');
    await until(id => window.testDocumentId && window.testDocumentId !== id &&
      document.readyState === 'complete' && typeof window.openCmsWorld === 'function', documentId);
    if (width === 390) {
      await click('.cms-menu-toggle');
      await wait(350);
    }
    await click('.sidebar nav button[onclick*="world"]');
    if (width === 390) await until(() => document.querySelector('.sidebar').getBoundingClientRect().right <= 0);
    await until(() => document.querySelector('#world-count').textContent === '950 件');
    assert.equal(await evaluate(() => window.sessionCalls), 0);
    await evaluate(() => {
      sessionStorage.removeItem('test-reload');
      window.editMode = true;
    });

    await switchAccount('shared', 'shared', false);
    await evaluate(fail => { window.failLogout = fail; }, width === 390);
    await click('#world-relogin', true);
    await until(() => document.querySelector('#cms-login')?.hidden === false &&
      ['cleared', 'failed'].includes(sessionStorage.getItem('test-logout')));
    assert.deepEqual(await evaluate(() => [
      sessionStorage.getItem('test-logout'), sessionStorage.getItem('tj_cms_world_session'),
      localStorage.getItem('cms_token'), localStorage.getItem('cms_user'),
    ]), [width === 390 ? 'failed' : 'cleared', null, null, null]);
    assert.equal(await evaluate(() => sessionStorage.getItem('test-cookie') !== null), width === 390);
    await evaluate(() => {
      sessionStorage.removeItem('test-logout');
      sessionStorage.removeItem('test-cookie');
    });
    console.log(`✅ ${url} ${width}×900: 共通・個人の切り替え、交換失敗、GAS再認証、未保存確認、ログアウト（DELETE ${width === 390 ? '通信失敗' : '成功'}）`);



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
