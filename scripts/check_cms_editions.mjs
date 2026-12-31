#!/usr/bin/env node
/**
 * CMS の開催回（EDITIONS）まわりを、ブラウザを立てずに検証する。
 *
 * ■ なぜブラウザで見ないのか
 *
 *   cms.html は読み込み時に prompt('CMS Password:') を出すので、headless では
 *   モーダルで固まって CDP が 45 秒でタイムアウトする（2026-08-06 に実測）。
 *   検査できないまま放置すると、ここは「壊れても誰も気づかない場所」になる。
 *   cms.js だけを VM に読み込み、DOM と fetch を差し替えて関数を直接叩く。
 *
 * ■ 何を守るか（すべて 2026-08-07 に実在したバグ。AUDIT §9-47）
 *
 *   1. FESTIVALS の DATE を翌年にしたとき、過去回の日程を書き換えないこと
 *      「2025回しか無いフェスの DATE を2026に更新」で、2025回の DATE_START が
 *      2026 に化けていた。EDITION は "2025" のままなので、EDITION_ID が
 *      xxx-2025 なのに日程は2026という行が残る。AGENTS.md が禁じている
 *      「DATE を翌年へ上書きして過去回を消す」を CMS が自動でやっていた。
 *
 *   2. 新規開催回をシート全体の末尾に追記すること
 *      追記位置を「編集中フェスの行だけ」に絞った配列から計算していたため、
 *      別のフェスの行を上書きしていた（54行目の隣 = 55行目に書いていた）。
 *
 *   3. 開催回が1つも無いフェスでも追加できること
 *      「このフェスに行があるか」を「シートを読めたか」と取り違えており、
 *      開催回ゼロのフェスは永久に1つも作れなかった。
 *
 *   4. 同じ画面で2回保存しても行が衝突しないこと
 *
 *   5. 新規開催回に PREF が入ること（空固定だった）
 *
 * 使い方:
 *   node scripts/check_cms_editions.mjs
 */

import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const CMS_PATH = path.join(ROOT, 'LP', 'cms.js');

const BRIDGE = `
;globalThis.__T = {
  editions,
  get editionSheetRows(){return editionSheetRows}, set editionSheetRows(v){editionSheetRows=v},
  get lineupSheetRows(){return lineupSheetRows}, set lineupSheetRows(v){lineupSheetRows=v},
  get editionSheetMaxRow(){return editionSheetMaxRow}, set editionSheetMaxRow(v){editionSheetMaxRow=v},
  get lineupSheetMaxRow(){return lineupSheetMaxRow}, set lineupSheetMaxRow(v){lineupSheetMaxRow=v},
  get editionSheetLoaded(){return editionSheetLoaded}, set editionSheetLoaded(v){editionSheetLoaded=v},
  get editionRowById(){return editionRowById}, set editionRowById(v){editionRowById=v},
  get editionSheetLoadError(){return editionSheetLoadError}, set editionSheetLoadError(v){editionSheetLoadError=v},
  get listCache(){return listCache},
  get editionsLoadingPromise(){return editionsLoadingPromise},
  duplicateEditionRows,
  editionKeyParts,
  editionLabel,
  festivalEditionsForSave,
  editionDraft,
  get lineups(){return lineups},
  nextEditionYear,
  showEditionAddInput,
  hideEditionAddInput,
  addEdition,
  renderEditions,
  promoteLatestEditionDateToFestivalForm,
  get editions(){return editions},
  addEdition,
  addSameYearEdition,
  ensureFestivalEditionForSave,
  validateBeforeSave,
  buildFullDataJs,
  syncExistingEditionRows,
  syncNewFestivalAfterAdd,
  saveEdit,
  festivalEditionsForSave,
  editRow,
  loadEditionsFromSheet,
  get editState(){return editState},
};`;
const src = fs.readFileSync(CMS_PATH, 'utf8') + BRIDGE;

function makeCtx({ cityValue = 'Ibaraki' } = {}) {
  const calls = [];
  const el = (id) => ({ value: id === 'f-city' ? cityValue : '', addEventListener(){}, querySelectorAll:()=>[], style:{}, classList:{add(){},remove(){},toggle(){}} });
  const ctx = {
    console,
    document: {
      documentElement: { lang: 'ja' },
      getElementById: el,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
      createElement: () => ({ style:{}, classList:{add(){},remove(){}}, appendChild(){}, setAttribute(){}, addEventListener(){} }),
      body: { appendChild(){}, classList:{add(){},remove(){},toggle(){}} },
      head: { appendChild(){} },
      cookie: '',
    },
    localStorage: { getItem: () => null, setItem(){}, removeItem(){} },
    sessionStorage: { getItem: () => null, setItem(){}, removeItem(){} },
    location: { href: 'http://localhost/cms.html', search: '', hash: '', origin: 'http://localhost' },
    navigator: { userAgent: 'node', onLine: true },
    setTimeout, clearTimeout, setInterval, clearInterval,
    fetch: async (url, opts) => {
      calls.push(JSON.parse(opts?.body || '{}'));
      return { json: async () => ({ status: 'ok' }) };
    },
    __calls: calls,
    prompt: () => 'x', confirm: () => true, alert: () => {},
    addEventListener() {}, removeEventListener() {}, matchMedia: () => ({ matches:false, addEventListener(){}, addListener(){} }),
    requestAnimationFrame: (f) => setTimeout(f, 0), scrollTo(){}, getComputedStyle: () => ({}),
    history: { replaceState(){}, pushState(){} }, IntersectionObserver: class { observe(){} unobserve(){} disconnect(){} },
    URL, URLSearchParams, TextEncoder, TextDecoder,
    crypto: { subtle: { digest: async () => new ArrayBuffer(32) }, getRandomValues: (a) => a },
    Promise, Date, Math, JSON, Object, Array, String, Number, Boolean, RegExp, Error, Map, Set,
};
  ctx.window = ctx;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  try { vm.runInContext(src, ctx, { filename: 'cms.js' }); }
  catch (e) { console.log('  (読み込み時エラー: ' + e.message + ')'); }
  return ctx;
}

function makePastEditionDom(c) {
  const nodes = {};
  const original = c.document.getElementById;
  c.document.getElementById = id => {
    if (nodes[id]) return nodes[id];
    if (id === 'f-editions') return nodes[id] = { innerHTML: '' };
    if (id === 'f-add-edition-btn') return nodes[id] = { textContent: '' };
    if (id === 'edition-add-input') return nodes[id] = { hidden: true };
    if (id === 'edition-add-year') return nodes[id] = { value: '', focus(){}, select(){} };
    return original(id);
  };
  return nodes;
}

// CMS は年を日本時間で判定する。年を固定で書くと年が変わった日に、実行環境の時刻で書くと UTC のサーバーで元日の朝9時まで落ちる。
const THIS_YEAR = Number(new Intl.DateTimeFormat('en-CA', { timeZone:'Asia/Tokyo', year:'numeric' }).format(new Date()));
const results = [];
const check = (name, pass, detail) => { results.push([name, pass, detail]); };
check('開催回追加UIは単一ボタンで次回作成ボタンを持たない',
  !src.includes('createNextEdition') && (src.match(/id="f-add-edition-btn"/g)||[]).length === 1,
  `createNext=${src.includes('createNextEdition')} / addButton=${(src.match(/id="f-add-edition-btn"/g)||[]).length}`);

// ---- 年入力による次回／過去回追加・年順表示 -------------------------------
{
  const c = makeCtx();
  c.__T.editions.length = 0;
  c.__T.editions.push({ year:String(THIS_YEAR - 1), edition:'2', location:'latest venue', location_ja:'最新会場', pref:'Tokyo', venueId:'v1', address:'Address', lat:'35', lng:'139', lineup:['DJ'] }, { year:'2020-2' }, { year:'1998' });
  const nodes = makePastEditionDom(c);
  c.toast = (message, kind) => { c.__pastToast = {message, kind}; };
  c.markFormDirty = () => { c.__pastDirty = true; };
  c.renderEditions = () => {};
  c.refreshDetailPreviewSafely_ = () => {};
  c.__T.showEditionAddInput();
  check('追加年の初期値は既存の最新年＋1', nodes['edition-add-year'].value === String(THIS_YEAR), nodes['edition-add-year'].value);
  nodes['edition-add-year'].value = String(THIS_YEAR);
  c.__T.addEdition();
  const next = c.__T.editions.at(-1);
  check('次の回は会場類を引き継ぎ回数を+1', next?.year === String(THIS_YEAR) && next.edition === '3' && next.location === 'latest venue' && next.pref === 'Tokyo' && next.status === 'announced', JSON.stringify(next));
  check('次の回の日程・LINEUPは空', next?.date === '' && next?.ticketUrl === '' && next?.flyer === '' && next?.lineup?.length === 0, JSON.stringify(next));
  check('作成成功後は年入力行を閉じる', nodes['edition-add-input'].hidden === true, String(nodes['edition-add-input'].hidden));
  c.__T.showEditionAddInput();
  nodes['edition-add-year'].value = '1997';
  c.__T.addEdition();
  const created = c.__T.editions.at(-1);
  check('1997年の過去回は会場空・finishedで作成', created?.year === '1997' && created.status === 'finished' && created.location === '' && created.lineup?.length === 0 && created.edition === '', JSON.stringify(created));
  check('追加後に選択状態・dirtyになる', c.__T.editions[c.__T.editions.length - 1] === created && c.__pastDirty === true, String(c.__pastDirty));
  c.__T.renderEditions();
  const options = [...nodes['f-editions'].innerHTML.matchAll(/<option value="(\d+)"/g)].map(m => Number(m[1]));
  check('開催回の選択欄は年順で元のindexをvalueにする', JSON.stringify(options) === JSON.stringify([4, 2, 1, 0, 3]), JSON.stringify(options));

  c.__T.showEditionAddInput();
  nodes['edition-add-year'].value = '1997';
  c.__T.addEdition();
  check('同じ年はエラーで追加しない', c.__pastToast?.kind === 'error' && c.__T.editions.length === 5, c.__pastToast?.message || 'toastなし');
  check('同じ年のエラー時は入力行と値を保持する', nodes['edition-add-input'].hidden === false && nodes['edition-add-year'].value === '1997', `${nodes['edition-add-input'].hidden} / ${nodes['edition-add-year'].value}`);
  nodes['edition-add-year'].value = String(THIS_YEAR + 6);
  c.__T.addEdition();
  check('今年+6年以上は範囲外エラー', c.__pastToast?.kind === 'error' && c.__pastToast.message.includes('範囲'), c.__pastToast?.message || 'toastなし');
}

{
  const c = makeCtx();
  const nodes = makePastEditionDom(c);
  c.__T.editions.push({ year:'2026', date:'2026-08-15' }, { year:'1997', date:'1997-08-15' });
  nodes['f-dateStart'] = { value:'2025-01-01' };
  nodes['f-dateEnd'] = { value:'2025-01-02' };
  const before = c.__T.editions.map(e => e.date).join('|');
  c.__T.promoteLatestEditionDateToFestivalForm();
  check('過去回を足しても最新の開催回の判定は最大年のまま', nodes['f-dateStart'].value === '2026-08-15' && c.__T.editions.map(e => e.date).join('|') === before, `${nodes['f-dateStart'].value} / ${c.__T.editions.map(e => e.date).join('|')}`);
}

// editRow() からシート読込完了までを通し、暫定値とユーザー編集を区別できるか確認する。
async function loadFestivalForEditionMerge({ editions = '[]', sheetRows, lineupRows, editDuringLoad = null }) {
  const c = makeCtx();
  c.renderEditions = () => {};
  c.toast = () => {};
  c.updateLocationMap = () => {};
  c.syncImagePos = () => {};
  c.setFestivalDateEditingMode = () => {};
  c.showCurrentImage = () => {};
  c.document.querySelector = selector => selector === '.main' ? { scrollTo() {} } : null;
  c.__T.listCache.festival = [{
    _row: 1, id: 'x', name: 'X', date: '2027-04-16/2027-04-18',
    flyer: 'images/festivals/x-flyer.jpg', lineup: 'a, b', editions
  }];
  let resolveFetch;
  const fetchReady = new Promise(resolve => { resolveFetch = resolve; });
  c.fetch = async url => {
    const sheet = new URL(url).searchParams.get('sheet');
    return fetchReady.then(() => ({json: async () => ({
      status: 'ok', rows: sheet === 'EDITIONS' ? sheetRows : lineupRows
    })}));
  };
  c.editRow('festival', 1);
  if (editDuringLoad) editDuringLoad(c.__T.editions);
  resolveFetch();
  await c.__T.editionsLoadingPromise;
  return c;
}

const editionRowsForMerge = [
  { _row: 10, EDITION_ID: 'x-2026', FESTIVAL_ID: 'x', EDITION: '2026', DATE_START: '2026-04-16', DATE_END: '2026-04-18', FLYER: 'images/x-2026.jpg' },
  { _row: 11, EDITION_ID: 'x-2027', FESTIVAL_ID: 'x', EDITION: '2027', DATE_START: '', DATE_END: '', FLYER: '' },
];

// ---- 0g) 暫定のFESTIVALS値で空のEDITIONS/LINEUPSを上書きしない ----------------
{
  const c = await loadFestivalForEditionMerge({
    sheetRows: editionRowsForMerge,
    lineupRows: [
      { _row: 20, EDITION_ID: 'x-2026', SORT: 1, ACT_LABEL: 'Sheet Artist 1' },
      { _row: 21, EDITION_ID: 'x-2026', SORT: 2, ACT_LABEL: 'Sheet Artist 2' },
    ]
  });
  const y2026 = c.__T.editions.find(e => e.year === '2026');
  const y2027 = c.__T.editions.find(e => e.year === '2027');
  check('空の2027回へ暫定フライヤー・LINEUPを引き継がない', y2027?.flyer === '' && y2027?.lineup?.length === 0, JSON.stringify(y2027));
  check('既存の2026回はシート値を保つ', y2026?.flyer === 'images/x-2026.jpg' && JSON.stringify(y2026?.lineup) === JSON.stringify(['Sheet Artist 1', 'Sheet Artist 2']), JSON.stringify(y2026));
}

// ---- 0h) JSONの古いLINEUPでシートのLINEUPを上書きしない -------------------
{
  const c = await loadFestivalForEditionMerge({
    editions: JSON.stringify([{ year: '2026', date: '2026-04-16/2026-04-18', flyer: 'images/old.jpg', lineup: ['JSON Artist'] }]),
    sheetRows: editionRowsForMerge,
    lineupRows: [{ _row: 20, EDITION_ID: 'x-2026', SORT: 1, ACT_LABEL: 'Sheet Artist' }]
  });
  const y2026 = c.__T.editions.find(e => e.year === '2026');
  check('古いJSONの2026回LINEUPよりシートを優先する', JSON.stringify(y2026?.lineup) === JSON.stringify(['Sheet Artist']), JSON.stringify(y2026?.lineup));
}

// ---- 0i) シート読込中に変更した値は暫定値と違うため保持する ---------------
{
  const c = await loadFestivalForEditionMerge({
    sheetRows: editionRowsForMerge,
    lineupRows: [],
    editDuringLoad: editions => { editions.find(e => e.year === '2027').flyer = 'images/new.jpg'; }
  });
  const y2027 = c.__T.editions.find(e => e.year === '2027');
  check('読込中に変更した2027回フライヤーを保持する', y2027?.flyer === 'images/new.jpg', JSON.stringify(y2027));
}

// ---- 0f) 保存成功後の処理は全セクションで例外にならず、フェス同期も実行する ----
for (const section of ['venue', 'artist', 'article', 'festival']) {
  const c = makeCtx();
  const values = {
    'v-id': 'venue-id', 'v-name': 'Venue',
    'a-id': 'artist-id', 'a-name': 'Artist',
    'ar-id': 'article-id', 'ar-title': 'Article',
    'f-id': 'festival-id', 'f-name': 'Festival',
  };
  const originalGet = c.document.getElementById;
  c.document.getElementById = (id) => ({...originalGet(id), value: values[id] || ''});
  c.__T.editState[section] = {_row: 12, ...(section === 'venue' ? {id:'venue-id',name:'Venue'} : section === 'artist' ? {id:'artist-id',name:'Artist'} : section === 'article' ? {id:'article-id',title:'Article'} : {id:'festival-id',name:'Festival',editions:''})};
  c.__T.editions.length = 0;
  c.__T.editionSheetLoaded = true;
  c.__T.lineups.f = [];
  c.gasPostJson_ = async () => ({status: 'ok'});
  c.validateBeforeSave = () => [];
  c.getPubFields = () => ({});
  c.applyOptimisticUpdate = () => {};
  c.clearFormDirty = () => {};
  c.cancelEdit = () => {};
  c.switchTab = () => {};
  c.rerenderListFromCache = () => {};
  c.loadList = () => {};
  c.toast = () => {};
  c.flushArticleEditorSync = () => {};
  c.getArticleBodyForSave = () => 'body';
  c.syncFestivalDateToLatestEdition = () => {};
  const syncCalls = [];
  c.syncExistingEditionRows = async () => { syncCalls.push('existing'); };
  c.syncNewEditionRows = async () => { syncCalls.push('new'); };
  const latestBySection = {
    venue: {_row:12,id:'venue-id',name:'Venue'},
    artist: {_row:12,id:'artist-id',name:'Artist'},
    article: {_row:12,id:'article-id',title:'Article'},
    festival: {_row:12,id:'festival-id',name:'Festival',editions:''},
  };
  c.fetch = async (url, opts) => {
    if (opts?.method === 'POST') return { json: async () => ({status:'ok'}) };
    return { json: async () => ({status:'ok', rows:[latestBySection[section]]}) };
  };
  let postProcessError = null;
  c.aiFail = (_where, message) => { postProcessError = message; };
  await c.saveEdit(section);
  await new Promise(resolve => setTimeout(resolve, 10));
  check(`saveEdit(${section}) の成功応答で後処理例外が起きない`, postProcessError === null, postProcessError || '例外なし');
  if (section === 'festival') {
    check('フェス保存成功後に既存回・新規回の同期を呼ぶ', syncCalls.join(',') === 'existing,new', syncCalls.join(',') || '呼び出しなし');
  }
}

// 成功応答後の例外は通信エラーではなく、保存完了後処理として表示する。
{
  const c = makeCtx();
  c.__T.editState.venue = {_row: 12,id:'venue-id',name:'Venue'};
  c.gasPostJson_ = async () => ({status: 'ok'});
  c.validateBeforeSave = () => [];
  c.getPubFields = () => ({});
  c.applyOptimisticUpdate = () => {};
  c.clearFormDirty = () => {};
  c.cancelEdit = () => {};
  c.switchTab = () => {};
  c.rerenderListFromCache = () => {};
  c.toast = () => {};
  c.loadList = () => { throw new Error('reload failed'); };
  c.fetch = async (url, opts) => {
    if (opts?.method === 'POST') return { json: async () => ({status:'ok'}) };
    return { json: async () => ({status:'ok', rows:[{_row:12,id:'venue-id',name:'Venue'}]}) };
  };
  let message = '';
  c.aiFail = (_where, text) => { message = text; };
  await c.saveEdit('venue');
  await new Promise(resolve => setTimeout(resolve, 10));
  check('保存成功後の例外を通信エラーと区別して表示する', message.includes('保存は完了しましたが、後処理でエラーが発生しました: reload failed'), message || '表示なし');
}

// ---- 0e) 開催回ゼロ＋日程ありの保存救済 -------------------------------
{
  const c = makeCtx();
  c.__T.editions.length = 0;
  c.__T.lineups.f = ['artist-id', 'Artist label'];
  c.toast = () => {}; c.markFormDirty = () => {}; c.renderEditions = () => {};
  const originalGet = c.document.getElementById;
  c.document.getElementById = (id) => {
    const values = {'f-location':'Venue','f-location_ja':'会場','f-city':'TOKYO','f-address':'Address','f-lat':'35','f-lng':'139','f-ticketUrl':'https://tickets.example','f-flyer':'flyer.webp','f-status':'published'};
    return {...originalGet(id), value: values[id] || ''};
  };
  c.__T.ensureFestivalEditionForSave('2026-08-15', '2026-08-16');
  const created = c.__T.editions[0];
  check('開催回0件＋日程ありで同年の開催回を1件作る', c.__T.editions.length === 1 && created.year === '2026' && created.date === '2026-08-15/2026-08-16', JSON.stringify(created));
  check('自動作成回へフォーム値を引き継ぐ', created.location === 'Venue' && created.location_ja === '会場' && created.pref === 'TOKYO' && created.address === 'Address' && created.lat === '35' && created.lng === '139' && created.ticketUrl === 'https://tickets.example' && created.flyer === 'flyer.webp' && created.status === 'published', JSON.stringify(created));
  check('自動作成回へフェスLINEUPを引き継ぐ', JSON.stringify(created.lineup) === JSON.stringify(['artist-id', 'Artist label']), JSON.stringify(created.lineup));
  c.__T.editions.length = 0;
  check('日程が無い場合は開催回を作らない', c.__T.ensureFestivalEditionForSave('', '') === '' && c.__T.editions.length === 0, JSON.stringify(c.__T.editions));
  c.__T.editions.push({year:'2025'});
  check('既存の開催回がある場合は動作を変えない', c.__T.ensureFestivalEditionForSave('2026-08-15', '') === '' && c.__T.editions.length === 1, JSON.stringify(c.__T.editions));
}

// ---- 0e) FESTIVALS.EDITIONS の保存payloadから作業用台帳を除く ----------------
{
  const c = makeCtx();
  const source = [
    {year:'2026', _row:109, _editionId:'same-fest-2026',
      _sheetRow:{EDITION_ID:'same-fest-2026', DATE_START:'2026-08-15'},
      _lineupRows:[{_row:401, ACT_LABEL:'DJ'}], lineup:['DJ']}
  ];
  const payloadEditions = c.__T.festivalEditionsForSave(source);
  const serialized = JSON.stringify({editions:payloadEditions});
  check('保存payloadのEDITIONS JSONに作業用台帳を含めない',
    !serialized.includes('_sheetRow') && !serialized.includes('_lineupRows')
      && serialized.includes('"_row":109') && serialized.includes('"_editionId":"same-fest-2026"'),
    serialized);
  check('EDITIONS保存用コピーが画面のeditions配列を変更しない',
    source[0]._sheetRow?.EDITION_ID === 'same-fest-2026'
      && source[0]._lineupRows?.[0]?._row === 401,
    JSON.stringify(source));
  const marked = [{year:'2026', lineup:['?Maywa Denki', 'Maywa Denki']}];
  const cleaned = c.__T.festivalEditionsForSave(marked);
  check('開催回JSON保存では先頭 ? だけを除去する',
    JSON.stringify(cleaned[0].lineup) === JSON.stringify(['Maywa Denki', 'Maywa Denki'])
      && JSON.stringify(marked[0].lineup) === JSON.stringify(['?Maywa Denki', 'Maywa Denki']),
    JSON.stringify({cleaned, marked}));
}

// ---- 0b) 同年複数開催の識別子・表示規則 ------------------------------
{
  const c = makeCtx();
  check('EDITION識別子を年と連番に分解する',
    JSON.stringify(c.__T.editionKeyParts('2026')) === JSON.stringify({year:2026,seq:1})
      && JSON.stringify(c.__T.editionKeyParts('2026-2')) === JSON.stringify({year:2026,seq:2})
      && c.__T.editionKeyParts('').year === 0 && c.__T.editionKeyParts('26').seq === 0,
    JSON.stringify([c.__T.editionKeyParts('2026'), c.__T.editionKeyParts('2026-2'), c.__T.editionKeyParts(''), c.__T.editionKeyParts('26')]));
  check('EDITION表示を連番形式に整形する',
    c.__T.editionLabel('2026') === '2026' && c.__T.editionLabel('2026-2') === '2026 #2',
    `${c.__T.editionLabel('2026')} / ${c.__T.editionLabel('2026-2')}`);
}

// ---- 0c) 同年2件は検証を通し、同一EDITION値は弾く ----------------------
{
  const c = makeCtx();
  const base = { id:'same-fest', date:'2026-08-15', editions:[
    {year:'2026', date:'2026-08-15'}, {year:'2026-2', date:'2026-08-20'}
  ]};
  const valid = c.__T.validateBeforeSave('festival', base);
  const duplicate = c.__T.validateBeforeSave('festival', {...base, editions:[...base.editions, {year:'2026-2', date:'2026-08-21'}]});
  check('同年2件（2026 / 2026-2）の検証を通す', valid.length === 0, valid.join(' / '));
  check('同じEDITION値の重複は検出する', duplicate.some(x => x.includes('EDITIONSの開催回が重複しています: 2026-2')), duplicate.join(' / '));
}

// ---- 0d) 同年追加・data.js出力 ----------------------------------------
{
  const c = makeCtx();
  c.__T.editions.length = 0;
  c.__T.editions.push({year:'2026', location:'Venue', address:'Address', lat:'1', lng:'2'});
  c.toast = () => {}; c.markFormDirty = () => {}; c.renderEditions = () => {};
  c.__T.addSameYearEdition();
  const created = c.__T.editions.at(-1);
  const source = c.__T.buildFullDataJs({FESTIVALS:[{id:'same-fest',name:'Same Fest',status:'published',editions:[{year:'2026-2',date:'2026-08-20',lineup:[]}]}]});
  let evaluated = true;
  try { new Function(source + '\nreturn FESTIVALS;'); } catch (_) { evaluated = false; }
  check('同じ年の開催回を2026-2で追加する', created?.year === '2026-2' && created.location === 'Venue' && !created.date && !created.ticketUrl && !created.flyer && created.lineup.length === 0, JSON.stringify(created));
  check('data.js出力は数値yearとeditionKey文字列を持ち構文評価できる', source.includes('year: 2026, editionKey: "2026-2"') && !source.includes('edition: "2026-2"') && evaluated, source.match(/year: 2026[^\n]*/)?.[0] || '該当なし');
  const s = makeCtx();
  s.__T.editionSheetRows = []; s.__T.lineupSheetRows = [];
  s.__T.editionSheetMaxRow = 98; s.__T.lineupSheetMaxRow = 400; s.__T.editionSheetLoaded = true;
  s.gasWriteSucceeded = () => true;
  await s.syncNewEditionRows('same-fest', [{year:'2026-2', date:'2026-08-20', lineup:[]}]);
  check('同年連番のEDITION_IDを生成する', s.__calls.find(x => x.sheet === 'EDITIONS')?.EDITION_ID === 'same-fest-2026-2', s.__calls.find(x => x.sheet === 'EDITIONS')?.EDITION_ID || 'なし');
}

// ---- 0a) 既存シートの重複を読み込み時点で止めること ------------------------
{
  const c = makeCtx();
  const dup = c.__T.duplicateEditionRows([
    { EDITION_ID: 'mutek-2026', _row: 108 },
    { EDITION_ID: 'mutek-2026', _row: 114 },
    { EDITION_ID: 'mutek-2025', _row: 107 },
  ]);
  check('既存EDITIONSの重複を行番号付きで検出する',
    dup.length === 1 && dup[0].id === 'mutek-2026'
      && dup[0].rowNums.join(',') === '108,114', JSON.stringify(dup));
}

// ---- 0) 開催回追加の初期年とページ内入力 ----------------------------------
{
  const c = makeCtx();
  c.__T.editions.length = 0;
  check('開催回1件の次年を求める',
    (c.__T.editions.push({ year: '2025' }), c.__T.nextEditionYear() === '2026'), c.__T.nextEditionYear());
  c.__T.editions.push({ year: '2026' });
  check('開催回2件の最大年の次年を求める', c.__T.nextEditionYear() === '2027', c.__T.nextEditionYear());
  c.__T.editions.length = 0;
  c.__T.editions.push({ year: '2026' }, { year: '2026-2' });
  check('同年連番を同じ年として次年を求める', c.__T.nextEditionYear() === '2027', c.__T.nextEditionYear());
  c.__T.editions.length = 0;
  check('開催回が空なら今年を求める', c.__T.nextEditionYear() === String(THIS_YEAR), c.__T.nextEditionYear());

  c.__T.editions.push({ year: '2026', date: '2026-08-15' });
  const nodes = makePastEditionDom(c);
  c.toast = () => {};
  c.markFormDirty = () => {};
  c.renderEditions = () => {};
  c.__T.showEditionAddInput();
  check('ページ内入力の初期値は最新年+1', nodes['edition-add-year'].value === '2027', nodes['edition-add-year'].value);
  const proposedYear = c.__T.nextEditionYear();
  nodes['edition-add-year'].value = proposedYear;
  c.__T.addEdition();
  check('入力年で開催回を作る',
    c.__T.editions.length === 2 && c.__T.editions.at(-1)?.year === proposedYear,
    `件数=${c.__T.editions.length} / 追加年=${c.__T.editions.at(-1)?.year}`);
}

// ---- 1) FESTIVALS の DATE を翌年にしても、過去回を書き換えないこと ----
{
  const c = makeCtx();
  c.__T.editions.length = 0;
  c.__T.editions.push({ year: '2025', date: '2025-08-16/2025-08-17', _row: 54 });
  c.toast = () => {};
  c.markFormDirty = () => {};
  c.syncFestivalDateToLatestEdition('2026-08-15/2026-08-16');
  check('DATEを2026にしても2025回の日程を書き換えない',
    c.__T.editions[0].date === '2025-08-16/2025-08-17',
    `2025回の date = ${c.__T.editions[0].date}`);
}

// ---- 2) 同じ年の開催回があれば同期すること ----
{
  const c = makeCtx();
  c.__T.editions.length = 0;
  c.__T.editions.push({ year: '2025', date: '2025-08-16/2025-08-17', _row: 54 });
  c.__T.editions.push({ year: '2026', date: '', _row: 96 });
  c.toast = () => {}; c.markFormDirty = () => {};
  c.syncFestivalDateToLatestEdition('2026-08-15/2026-08-16');
  check('同じ年の開催回には同期する',
    c.__T.editions[1].date === '2026-08-15/2026-08-16' && c.__T.editions[0].date === '2025-08-16/2025-08-17',
    `2026回=${c.__T.editions[1].date} / 2025回=${c.__T.editions[0].date}`);
}

// ---- 2e) 新規フェス保存後もEDITIONS / LINEUPSへ同期する ----------------
{
  const c = makeCtx();
  c.__T.editionSheetLoaded = true;
  c.__T.editionSheetMaxRow = 98; c.__T.lineupSheetMaxRow = 400;
  c.__T.editionSheetRows = []; c.__T.lineupSheetRows = [];
  await c.__T.syncNewFestivalAfterAdd('new-festival', [{year:'2026',date:'2026-08-15',location:'Venue',lineup:['Noripan']}]);
  const edition = c.__calls.find(x => x.sheet === 'EDITIONS');
  const lineup = c.__calls.find(x => x.sheet === 'LINEUPS');
  check('新規フェス保存後にEDITIONSとLINEUPSへ書き込む',
    edition?.EDITION_ID === 'new-festival-2026' && lineup?.EDITION_ID === 'new-festival-2026' && lineup?.ACT_LABEL === 'Noripan',
    JSON.stringify({edition,lineup}));
  const blocked = makeCtx();
  blocked.__T.editionSheetLoaded = false;
  let blockedError = null;
  await blocked.__T.syncNewFestivalAfterAdd('new-festival', [{year:'2026',lineup:['Noripan']}]).catch(e => blockedError = e);
  check('EDITIONSを読めていない新規フェスは書き込まない',
    blockedError && blocked.__calls.length === 0, blockedError?.message || '書き込みが発生');
}

// ---- 3) 新規開催回はシート全体の末尾に追記されること ----
// ---- 2b) 既存行の行番号を数値化して更新すること -----------------------
{
  const c = makeCtx();
  c.gasWriteSucceeded = () => true;
  await c.syncExistingEditionRows('grow-the-culture-open-air', [{
    _row: '109', _editionId: 'grow-the-culture-open-air-2026',
    _sheetRow: { EDITION_ID: 'grow-the-culture-open-air-2026', FESTIVAL_ID: 'grow-the-culture-open-air' },
    year: '2026', flyer: 'images/festivals/grow-the-culture-open-air-2026-flyer.webp', lineup: [], _lineupRows: []
  }]);
  const call = c.__calls.find(x => x.sheet === 'EDITIONS');
  check('既存EDITIONの文字列行番号を数値化して更新する',
    call?.row === 109 && call?.FLYER.includes('grow-the-culture-open-air-2026-flyer.webp'),
    `row=${call?.row} / FLYER=${call?.FLYER}`);
}

// ---- 3) 新規開催回はシート全体の末尾に追記されること ----
{
  const c = makeCtx();
  // シート全体は 97 行（末尾 _row=98）。編集中フェスの行は 54 だけ。
  c.__T.editionSheetRows = [{ _row: 54, FESTIVAL_ID: 'loa-lost-paradise' }];
  c.__T.lineupSheetRows = [{ _row: 200 }];
  c.__T.editionSheetMaxRow = 98;
  c.__T.lineupSheetMaxRow = 400;
  c.__T.editionSheetLoaded = true;
  c.gasWriteSucceeded = () => true;
  const eds = [{ year: '2026', date: '2026-08-15/2026-08-16', location: 'Nalu Beach', lineup: ['GIZMO'] }];
  await c.syncNewEditionRows('loa-lost-paradise', eds).catch(()=>{});
  const edCall = c.__calls.find(x => x.sheet === 'EDITIONS');
  const luCall = c.__calls.find(x => x.sheet === 'LINEUPS');
  check('新規開催回はシート全体の末尾(99)に書く（54の隣を潰さない）',
    edCall?.row === 99, `書き込み先 row=${edCall?.row}`);
  check('新規LINEUPも全体の末尾(401)に書く', luCall?.row === 401, `row=${luCall?.row}`);
  check('新規開催回に PREF が入る（CITY を既定値に）',
    edCall?.PREF === 'Ibaraki', `PREF=${JSON.stringify(edCall?.PREF)}`);
  check('EDITION_ID は {festivalId}-{EDITION}',
    edCall?.EDITION_ID === 'loa-lost-paradise-2026', `EDITION_ID=${edCall?.EDITION_ID}`);
}

// ---- 3b) 同じ画面で同じ年を2件追加しないこと ------------------------------
{
  const c = makeCtx();
  c.__T.editionSheetRows = [];
  c.__T.lineupSheetRows = [];
  c.__T.editionSheetMaxRow = 98;
  c.__T.lineupSheetMaxRow = 400;
  c.__T.editionSheetLoaded = true;
  c.gasWriteSucceeded = () => true;
  let err = null;
  await c.syncNewEditionRows('same-fest', [
    { year: '2027', date: '2027-05-01', lineup: [] },
    { year: '2027', date: '2027-06-01', lineup: [] },
  ]).catch(e => err = e);
  check('同じ年の新規開催回を保存前に止める',
    err && String(err.message).includes('same-fest-2027'),
    err ? err.message : 'エラーなし');
  check('重複検知時はシートへ書き込まない',
    c.__calls.length === 0, `書き込み=${c.__calls.length}件`);
}

// ---- 4) 開催回が1つも無いフェスでも追加できること ----
{
  const c = makeCtx();
  c.__T.editionSheetRows = [];          // このフェスには開催回が無い
  c.__T.lineupSheetRows = [];
  c.__T.editionSheetMaxRow = 98;        // シート自体は読めている
  c.__T.lineupSheetMaxRow = 400;
  c.__T.editionSheetLoaded = true;
  c.gasWriteSucceeded = () => true;
  let err = null;
  await c.syncNewEditionRows('new-fest', [{ year: '2026', date: '2026-05-01', lineup: [] }]).catch(e => err = e);
  check('開催回ゼロのフェスでも新規追加できる', err === null,
    err ? `エラー: ${err.message}` : '成功');
}

// ---- 5) 同じ画面で2回保存しても、直前の行を上書きしないこと ----
{
  const c = makeCtx();
  c.__T.editionSheetRows = [];
  c.__T.lineupSheetRows = [];
  c.__T.editionSheetMaxRow = 98; c.__T.lineupSheetMaxRow = 400;
  c.__T.editionSheetLoaded = true;
  c.gasWriteSucceeded = () => true;
  await c.syncNewEditionRows('a', [{ year: '2026', date: '2026-05-01', lineup: [] }]).catch(()=>{});
  await c.syncNewEditionRows('b', [{ year: '2026', date: '2026-06-01', lineup: [] }]).catch(()=>{});
  const rows = c.__calls.filter(x => x.sheet === 'EDITIONS').map(x => x.row);
  check('2回続けて保存しても行が衝突しない', rows.length === 2 && rows[0] !== rows[1], `rows=${rows.join(', ') || '(書き込みなし)'}`);
}


// ---- 9) 同じ年をもう一度保存しても、行が増えず上書きされること ----
{
  const c = makeCtx();
  c.__T.editionSheetRows = [{ _row: 54, FESTIVAL_ID: 'loa' }];
  c.__T.lineupSheetRows = [];
  c.__T.editionSheetMaxRow = 98; c.__T.lineupSheetMaxRow = 400;
  c.__T.editionSheetLoaded = true;
  c.__T.editionRowById = new Map([['loa-2026', 54]]);   // 既に 2026 がある
  c.gasWriteSucceeded = () => true;
  await c.syncNewEditionRows('loa', [{ year:'2026', date:'2026-08-15/2026-08-16', lineup:[] }]);
  const call = c.__calls.find(x => x.sheet === 'EDITIONS');
  check('同じ年は既存の行を上書きする（末尾に足さない）',
    call?.row === 54, `書き込み先 row=${call?.row}（54なら上書き / 99なら重複）`);
}

// ---- 10) 新しい年は末尾に追加されること ----
{
  const c = makeCtx();
  c.__T.editionSheetRows = []; c.__T.lineupSheetRows = [];
  c.__T.editionSheetMaxRow = 98; c.__T.lineupSheetMaxRow = 400;
  c.__T.editionSheetLoaded = true;
  c.__T.editionRowById = new Map([['loa-2025', 54]]);
  c.gasWriteSucceeded = () => true;
  await c.syncNewEditionRows('loa', [{ year:'2027', date:'2027-08-15', lineup:[] }]);
  const call = c.__calls.find(x => x.sheet === 'EDITIONS');
  check('新しい年は末尾に足す', call?.row === 99, `row=${call?.row}`);
}

// ---- 11) 読み込み失敗のまま保存しようとしたら止まること ----
{
  const c = makeCtx();
  c.__T.editionSheetLoaded = false;
  c.__T.editionSheetLoadError = 'EDITIONS シートを読めませんでした';
  c.__T.editions.length = 0;
  c.__T.editions.push({ year:'2026', date:'2026-08-15' });
  let msg = '';
  c.toast = (m) => { msg = m; };
  c.__T.editState.festival = { _row: 5 };
  c.saveEdit('festival');
  check('読み込み失敗のまま保存させない',
    /読み込め|重複します/.test(msg), msg.slice(0, 40) || '(止まらなかった)');
}

console.log('\n検証項目'.padEnd(52) + '判定  実測');
console.log('-'.repeat(96));
let fail = 0;
for (const [name, pass, detail] of results) {
  if (!pass) fail++;
  console.log(name.padEnd(50) + '  ' + (pass ? '✅' : '❌') + '   ' + detail);
}
console.log('-'.repeat(96));
console.log(fail ? `❌ ${fail}件 失敗` : `✅ 全${results.length}件 通過`);
process.exit(fail ? 1 : 0);
