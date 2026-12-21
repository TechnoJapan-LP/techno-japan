#!/usr/bin/env node
/**
 * Publish を押す前の関門（publishSanityCheck）が、必ず失敗する状態を
 * ちゃんと止めるかを検証する。
 *
 * ■ 何を守るか（AUDIT §9-66）
 *
 *   EDITIONS に同じ EDITION_ID の行が2つあると、fetch-data.mjs が
 *   「エラー」で書き出しを止めるため **Publish は必ず失敗する。**
 *
 *   ところが CMS は EDITIONS を取得しておらず、押した時点では成功したように
 *   見えていた。失敗が分かるのは20分後、CI が赤くなってから。
 *
 *   2026-08-09、synapse-festival-2026 の重複1行が消し漏れており、
 *   **丸1日 Publish が同じ理由で失敗し続けていた。**
 *   8/8 02:47 の時点では16件の重複があり、消したときに1件だけ残った。
 *
 *   押す前に、行番号まで出して止める。
 *
 * ■ 通してはいけないもの / 止めてはいけないもの
 *
 *   止める : EDITION_ID の重複
 *   通す   : LINEUPS の EDITION_ID 重複（出演者ごとに1行なので正しい）
 *   通す   : EDITIONS を取得できなかった場合（この検査のために Publish 自体を
 *            止めない。取得失敗は別の問題）
 *   通す   : EDITION_ID が空の行（別の検査の担当）
 *
 * 使い方:
 *   node scripts/check_cms_publish_guard.mjs
 */

import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const CMS_PATH = path.join(ROOT, 'LP', 'cms.js');

const BRIDGE = `;globalThis.__T = {
  publishSanityCheck,
  publishContentDiff_,
  publishPayloadSummary,
  buildVenuesJs,
  fetchPublishedDataJs,
  validateEditionSyncBeforeSave,
  setEditionSheetState: (loaded, rows) => {
    editionSheetLoaded = loaded;
    editionSheetLoadError = '';
    editionRowById = new Map(rows || []);
  },
  syncLineupRowsForEdition,
  runGasWrites,
  canonicalizeRows,
  setLineupSheetState: (rows, max) => { lineupSheetRows = rows; lineupSheetMaxRow = max; },
  getLineupSheetState: () => ({ rows: lineupSheetRows, max: lineupSheetMaxRow })
};`;
const src = fs.readFileSync(CMS_PATH, 'utf8') + BRIDGE;

function makeCtx() {
  const el = () => ({ value: '', addEventListener(){}, querySelectorAll:()=>[], style:{},
    classList:{add(){},remove(){},toggle(){}} });
  const ctx = {
    console,
    document: {
      documentElement: { lang: 'ja' }, getElementById: el,
      querySelector: () => null, querySelectorAll: () => [], addEventListener() {},
      createElement: () => ({ style:{}, classList:{add(){},remove(){}}, appendChild(){}, setAttribute(){}, addEventListener(){} }),
      body: { appendChild(){}, classList:{add(){},remove(){},toggle(){}} },
      head: { appendChild(){} }, cookie: '',
    },
    localStorage: { getItem: () => null, setItem(){}, removeItem(){} },
    sessionStorage: { getItem: () => null, setItem(){}, removeItem(){} },
    location: { href: 'http://localhost/cms.html', search: '', hash: '', origin: 'http://localhost' },
    navigator: { userAgent: 'node', onLine: true },
    setTimeout, clearTimeout, setInterval, clearInterval,
    fetch: async () => ({ json: async () => ({ status: 'ok' }) }),
    prompt: () => 'x', confirm: () => true, alert: () => {},
    addEventListener() {}, removeEventListener() {},
    matchMedia: () => ({ matches:false, addEventListener(){}, addListener(){} }),
    requestAnimationFrame: (f) => setTimeout(f, 0), scrollTo(){}, getComputedStyle: () => ({}),
    history: { replaceState(){}, pushState(){} },
    IntersectionObserver: class { observe(){} unobserve(){} disconnect(){} },
    URL, URLSearchParams, TextEncoder, TextDecoder,
    crypto: { subtle: { digest: async () => new ArrayBuffer(32) }, getRandomValues: (a) => a },
    Promise, Date, Math, JSON, Object, Array, String, Number, Boolean, RegExp, Error, Map, Set,
  };
  ctx.window = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  try { vm.runInContext(src, ctx, { filename: 'cms.js' }); }
  catch (e) { console.log('  (読み込み時エラー: ' + e.message + ')'); }
  return ctx;
}

/** 重複以外では引っかからない、最低限まともなデータ。 */
const BASE = {
  FESTIVALS: [{ ID: 'f1', DATE: '2026-10-02', LOCATION: 'X', LOCATION_JA: '' }],
  ARTISTS: [{ ID: 'a1' }],
  VENUES: [{ ID: 'v1' }],
  ARTICLES: [{ id: 'ar1', image: 'images/articles/ar1.webp' }],
  EVENTS: [],
};

let failed = 0, total = 0;
const check = (name, pass, detail = '') => {
  total++;
  if (pass) console.log(`  ✅ ${name}`);
  else { console.log(`  ❌ ${name}${detail ? ' — ' + detail : ''}`); failed++; }
};

const c = makeCtx();

{
  console.log('記事のメイン画像');
  const ctx=makeCtx();
  let confirms=0;
  ctx.confirm=()=>{ confirms++; return true; };
  const guard=ARTICLES=>ctx.__T.publishSanityCheck({...BASE, ARTICLES});
  const article={id:'test', title:'記事タイトル', status:'published'};
  for(const image of ['images/festivals/a.webp','images/artists/a.webp','images/venues/a.webp',
    'images/articles/a.webp','/images/articles/a.webp','images/articles/a.jpg','images/articles/a.jpeg','images/articles/a.png']){
    check(image+' は通す', guard([{...article,image}]).ok===true);
  }
  for(const [reason,images] of [
    ['メイン画像が空欄です',[undefined,'',' 　']],
    ['外部サイトの画像URLです',['https://example.org/a.webp','http://example.org/a.jpg','//example.org/a.webp','https://lh3.googleusercontent.com/d/abc']],
    ['サイトで使えない画像の場所または形式です',['images/other/a.webp','images/articles/sub/a.webp','images/articles/a.gif',
      'images/articles/a.heic','images/articles/a.webp?v=1','images/articles/a b.webp','images/articles/a"b.webp',"images/articles/a'b.webp"]],
  ]){
    for(const image of images){
      const result=guard([{...article,image}]);
      check(JSON.stringify(image)+' を止めてタイトルと理由を表示', result.ok===false &&
        result.message.includes('「記事タイトル」 — '+reason) && (!reason.startsWith('サイト') || result.message.includes('（'+image+'）')),result.message);
    }
  }
  check('予約記事も止める',guard([{...article,status:'scheduled',publishAt:'2099-01-01T09:00'}]).ok===false);
  check('ステータス空欄も止める',guard([{...article,status:''}]).ok===false);
  for(const status of ['draft','review','archived','scheduled']){
    check(status+'（予約日時なし）は無視',guard([{...article,status}]).ok===true);
  }
  check('IDなしは無視',guard([{title:'未入力'},{id:' '}]).ok===true);
  const many=guard(Array.from({length:11},(_,i)=>({id:'id-'+i})));
  check('タイトルなしはIDで10件まで表示し残数を示す',many.ok===false &&
    many.message.split('  ・').length===11 && many.message.includes('「id-9」') && !many.message.includes('「id-10」') && many.message.includes('…他 1 件'));
  const long='あ'.repeat(80);
  check('不正な値は80字まで',guard([{...article,image:long+'末尾'}]).message.includes('（'+long+'）'));
  check('画像検査でconfirmを呼ばない',confirms===0);
  const rows=vm.runInNewContext(fs.readFileSync(path.join(ROOT,'LP','data.js'),'utf8')+'\nARTICLES');
  // 保存済みの全行を、ステータスによる検査のスキップなしで確認。
  const current=guard(rows.map(({id,title,image})=>({id,title,image,status:'published'})));
  check('LP/data.js の ARTICLES 全'+rows.length+'件の画像が通る',
    rows.length>0 && rows.every(r=>String(r.id||'').trim()) && current.ok===true,current.message);
}

/* --- -1. 空コミットを成功扱いしない経路 ------------------------------- */
{
  console.log('空コミット防止の経路');
  check('公開内容の比較に失敗したら送信を止める',
    /fetchPublishedDataJs/.test(src)
      && !/\.catch\(\(\) => null\)/.test(src)
      && /空コミット防止のため公開を停止しました/.test(src));
  const summary = c.__T.publishPayloadSummary([
    'const VENUES = [', '  {', '    id: "v",',
    '    features: ["after-hours"],', '  },', '];',
  ].join('\n'));
  check('Publish要約にFEATURES件数を表示する', /FEATURES 1/.test(summary), summary);
}

/* --- -2. LINEUPS の upsert（重複追記事故の再発防止・2026-08-27） --------- */
{
  console.log('LINEUPSのupsert同期');
  // fetch を差し替えて送信内容を記録する
  const sent = [];
  c.fetch = async (url, opts) => {
    if (opts && opts.body) sent.push(JSON.parse(opts.body));
    return { json: async () => ({ status: 'ok' }) };
  };
  const row = (n, label, extra = {}) => ({ _row: n, EDITION_ID: 'test-2026', ACT_LABEL: label, ARTIST_ID: '', SET_TYPE: 'dj', SORT: '1', ...extra });
  const flush = async (requests) => c.__T.runGasWrites(requests);

  // (1) 事故の再現形: 同じラインナップが2重に積まれたシートを1回保存すると掃除される
  c.__T.setLineupSheetState([row(2,'A'), row(3,'B'), row(4,'A'), row(5,'B')], 5);
  const reqs1 = [];
  c.__T.syncLineupRowsForEdition('test-2026', ['A','B'], c.__T.getLineupSheetState().rows, reqs1);
  await flush(reqs1);
  const blanks1 = sent.filter(b => b.sheet==='LINEUPS' && b.EDITION_ID==='' && b.ACT_LABEL==='');
  const appends1 = sent.filter(b => b.sheet==='LINEUPS' && b.row > 5);
  check('重複が積まれたシートは保存1回で掃除される（余り2行を空白化）', blanks1.length === 2, `blank=${blanks1.length}`);
  check('掃除の際に末尾へ追記しない', appends1.length === 0, `append=${appends1.length}`);

  // (2) 増殖の再現形: 同じ内容でもう一度保存しても行が増えない（台帳が更新されている）
  sent.length = 0;
  const reqs2 = [];
  c.__T.syncLineupRowsForEdition('test-2026', ['A','B'], c.__T.getLineupSheetState().rows, reqs2);
  await flush(reqs2);
  const appends2 = sent.filter(b => b.sheet==='LINEUPS' && b.row > 5);
  const blanks2 = sent.filter(b => b.EDITION_ID==='');
  check('同じ内容の再保存で行が増えない（旧: 保存のたび全行追記）', appends2.length === 0 && blanks2.length === 0, `append=${appends2.length} blank=${blanks2.length}`);

  // (3) アーティスト追加は末尾追記、位置は台帳の続きから
  sent.length = 0;
  const reqs3 = [];
  c.__T.syncLineupRowsForEdition('test-2026', ['A','B','C'], c.__T.getLineupSheetState().rows, reqs3);
  await flush(reqs3);
  const appends3 = sent.filter(b => b.row > 5);
  check('追加した1名だけが末尾に追記される', appends3.length === 1 && appends3[0].ACT_LABEL === 'C', JSON.stringify(appends3));

  // (4) アーティスト削除は行の空白化（行削除で行番号をずらさない）
  sent.length = 0;
  const reqs4 = [];
  c.__T.syncLineupRowsForEdition('test-2026', ['A'], c.__T.getLineupSheetState().rows, reqs4);
  await flush(reqs4);
  const blanks4 = sent.filter(b => b.EDITION_ID==='');
  check('削除ぶんは空白化される', blanks4.length >= 1, `blank=${blanks4.length}`);

  // (5) ARTIST_ID はラベルが変わった行に引き継がない（別人のIDが付く事故防止）
  sent.length = 0;
  c.__T.setLineupSheetState([row(2,'A',{ARTIST_ID:'artist-a'})], 2);
  const reqs5 = [];
  c.__T.syncLineupRowsForEdition('test-2026', ['B'], c.__T.getLineupSheetState().rows, reqs5);
  await flush(reqs5);
  const relabeled = sent.find(b => b.ACT_LABEL === 'B');
  check('ラベルが変わった行はARTIST_IDを引き継がない', relabeled && relabeled.ARTIST_ID === '', JSON.stringify(relabeled));

  /* --- 根本原因の固定: get_sheet は列名を小文字で返す（§9-97） ---------
     EDITION_ID を大文字で読む照合が全滅し、全開催回が毎回「新規」扱いで
     追記されていた。実物と同じ小文字キーの行で、正規化→同期が通ることを見る。 */
  const snake = c.__T.canonicalizeRows([
    { _row: 2, edition_id: 'snake-2026', artist_id: 'dj-a', set_type: 'dj', sort: '1' },
    { _row: 3, edition_id: 'snake-2026', artist_id: 'dj-b', set_type: 'dj', sort: '2' },
  ]);
  check('get_sheetの小文字キーからEDITION_IDを読める（正規化）',
    snake[0].EDITION_ID === 'snake-2026' && snake[0].ARTIST_ID === 'dj-a' && snake[0].SORT === '1',
    JSON.stringify(snake[0]));
  sent.length = 0;
  c.__T.setLineupSheetState(snake, 3);
  const snakeRequests = [];
  c.__T.syncLineupRowsForEdition('snake-2026', ['dj-a','dj-b'], c.__T.getLineupSheetState().rows, snakeRequests);
  await flush(snakeRequests);
  const snakeAppends = sent.filter(b => b.row > 3);
  check('実物のキー形状（小文字）でも再保存で行が増えない', snakeAppends.length === 0, `append=${snakeAppends.length}`);

  // publish側のEDITIONS重複ガードも、小文字キーの実データで発火すること（§9-66の空振り防止）
  const dupEditions = c.__T.canonicalizeRows([
    { _row: 2, edition_id: 'dup-fes-2026' },
    { _row: 9, edition_id: 'dup-fes-2026' },
  ]);
  const sane = c.__T.publishSanityCheck({ ...BASE, EDITIONS: dupEditions });
  check('EDITIONS重複ガードが小文字キーの実データで発火する',
    !sane.ok && /dup-fes-2026/.test(sane.message || ''), JSON.stringify(sane).slice(0,120));
}

/* --- 0. 保存開始前のEDITION同期チェック ------------------------------- */
{
  console.log('保存開始前のEDITION同期チェック');
  c.__T.setEditionSheetState(true, [['festival-2026', 12]]);
  const ok = c.__T.validateEditionSyncBeforeSave('festival', [
    { year: '2026', _editionId: 'festival-2026', _row: 12 },
  ]);
  check('正常な既存開催回を通す', ok.length === 0);

  const duplicate = c.__T.validateEditionSyncBeforeSave('festival', [
    { year: '2026', _editionId: 'festival-2026', _row: 12 },
    { year: '2026' },
  ]);
  check('同じ開催年の保存を開始前に止める', duplicate.some(x => x.includes('festival-2026')));

  const mismatch = c.__T.validateEditionSyncBeforeSave('festival', [
    { year: '2026', _editionId: 'festival-2025', _row: 12 },
  ]);
  check('開催回IDと年の不一致を止める', mismatch.some(x => x.includes('IDと年が一致しません')));

  c.__T.setEditionSheetState(false);
  const loadError = c.__T.validateEditionSyncBeforeSave('festival', [{ year: '2026' }]);
  check('シート未読込時に保存を止める', loadError.length === 1);
}

/* --- 1. 実際に起きた事故（2026-08-09）をそのまま再現する ------------------ */
{
  console.log('実際に起きた事故（synapse-festival-2026 の重複）');
  const r = c.__T.publishSanityCheck({
    ...BASE,
    EDITIONS: [
      { EDITION_ID: 'synapse-festival-2026', FESTIVAL_ID: 'synapse-festival', _row: 92 },
      { EDITION_ID: 'synapse-festival-2026', FESTIVAL_ID: 'synapse-festival', _row: 107 },
      { EDITION_ID: 'other-2026', FESTIVAL_ID: 'other', _row: 5 },
    ],
  });
  check('重複があれば止める', r.ok === false);
  check('どの ID か伝える', String(r.message).includes('synapse-festival-2026'));
  check('どの行かまで伝える',
    String(r.message).includes('92行目') && String(r.message).includes('107行目'),
    r.message);
}

/* --- 2. 止めてはいけないもの -------------------------------------------- */
{
  console.log('\n止めてはいけないもの');

  check('重複が無ければ通す',
    c.__T.publishSanityCheck({ ...BASE, EDITIONS: [
      { EDITION_ID: 'a-2026', FESTIVAL_ID: 'f1', _row: 2 }, { EDITION_ID: 'b-2026', FESTIVAL_ID: 'f1', _row: 3 },
    ] }).ok === true);

  check('EDITIONS を取れなかった場合は通す（Publish 自体は止めない）',
    c.__T.publishSanityCheck({ ...BASE }).ok === true);

  check('EDITION_ID が空の行は重複扱いしない',
    c.__T.publishSanityCheck({ ...BASE, EDITIONS: [
      { EDITION_ID: '', FESTIVAL_ID: 'f1', _row: 2 }, { EDITION_ID: '', FESTIVAL_ID: 'f1', _row: 3 }, { EDITION_ID: 'a-2026', FESTIVAL_ID: 'f1', _row: 4 },
    ] }).ok === true);

  check('LINEUPS で同じ EDITION_ID が並んでいても通す（出演者ごとに1行）',
    c.__T.publishSanityCheck({ ...BASE, EDITIONS: [{ EDITION_ID: 'a-2026', FESTIVAL_ID: 'f1', _row: 2 }],
      LINEUPS: [
        { EDITION_ID: 'a-2026', ACT_LABEL: 'DJ 1', _row: 2 },
        { EDITION_ID: 'a-2026', ACT_LABEL: 'DJ 2', _row: 3 },
      ] }).ok === true);
}

/* --- 2a. EDITIONS の FESTIVAL_ID 参照ガード ------------------------------ */
{
  console.log('\nEDITIONS の FESTIVAL_ID 参照ガード');

  const broken = c.__T.publishSanityCheck({ ...BASE, EDITIONS: [
    { EDITION_ID: 'broken-2026', FESTIVAL_ID: 'no-such-festival', _row: 42 },
  ] });
  check('存在しない FESTIVAL_ID は止める',
    broken.ok === false && /no-such-festival/.test(broken.message || '') && /参照切れ/.test(broken.message || ''),
    JSON.stringify(broken));

  const draftFestival = c.__T.publishSanityCheck({ ...BASE,
    FESTIVALS: [{ ID: 'draft-festival', STATUS: 'draft' }],
    EDITIONS: [{ EDITION_ID: 'draft-2026', FESTIVAL_ID: 'draft-festival', STATUS: 'published', _row: 43 }],
  });
  check('公開扱いの開催回が下書きのフェスを参照したら止める', draftFestival.ok === false);

  const valid = c.__T.publishSanityCheck({ ...BASE,
    FESTIVALS: [{ ID: 'published-festival', STATUS: 'published' }],
    EDITIONS: [{ EDITION_ID: 'valid-2026', FESTIVAL_ID: 'published-festival', STATUS: 'published', _row: 44 }],
  });
  check('存在して公開済みの FESTIVAL_ID は参照理由で止めない',
    valid.ok === true || !/参照切れ|下書きのフェスを参照/.test(valid.message || ''), JSON.stringify(valid));

  // STATUS 空欄のフェスは公開扱い（fetch-data.mjs の PUBLISH_EMPTY_STATUS=true）。
  // 2026-09-25 実測で FESTIVALS 34 件が空欄。空欄を下書きと誤認すると、それを指す
  // 開催回（finished / announced / published）が全部止まり Publish できなくなる。
  const emptyStatus = c.__T.publishSanityCheck({ ...BASE,
    FESTIVALS: [{ ID: 'empty-status-festival', STATUS: '' }],
    EDITIONS: [
      { EDITION_ID: 'empty-2025', FESTIVAL_ID: 'empty-status-festival', STATUS: 'finished', _row: 45 },
      { EDITION_ID: 'empty-2026', FESTIVAL_ID: 'empty-status-festival', STATUS: 'published', _row: 46 },
    ],
  });
  check('STATUS 空欄のフェスは公開扱いとして参照を通す', !(emptyStatus.ok === false && /参照/.test(emptyStatus.message)),
    String(emptyStatus.message || 'ok'));

  check('EDITIONS 未定義なら参照検査を飛ばす',
    c.__T.publishSanityCheck({ ...BASE }).ok === true);

  const lower = c.__T.canonicalizeRows([
    { _row: 45, edition_id: 'lower-2026', festival_id: 'no-such-festival' },
  ]);
  const lowerResult = c.__T.publishSanityCheck({ ...BASE, EDITIONS: lower });
  check('小文字キーの実データでも参照切れを止める',
    lowerResult.ok === false && /no-such-festival/.test(lowerResult.message || '') && /参照切れ/.test(lowerResult.message || ''),
    JSON.stringify(lowerResult));
}

/* --- 3. 複数の重複 ------------------------------------------------------- */
{
  console.log('\n複数ある場合');
  const r = c.__T.publishSanityCheck({ ...BASE, EDITIONS: [
    { EDITION_ID: 'a-2026', _row: 2 }, { EDITION_ID: 'a-2026', _row: 9 },
    { EDITION_ID: 'b-2025', _row: 3 }, { EDITION_ID: 'b-2025', _row: 10 },
  ] });
  check('2件とも挙げる',
    r.ok === false && String(r.message).includes('a-2026') && String(r.message).includes('b-2025'));

  const many = Array.from({ length: 24 }, (_, i) => [
    { EDITION_ID: `x${i}-2026`, _row: i * 2 + 2 },
    { EDITION_ID: `x${i}-2026`, _row: i * 2 + 3 },
  ]).flat();
  const r2 = c.__T.publishSanityCheck({ ...BASE, EDITIONS: many });
  check('多すぎるときは省略して件数を出す',
    r2.ok === false && String(r2.message).includes('他 14 件'), r2.message);
}

/* --- 4. 列名の綴り違い（シートにあるのに読めていない列） ------------------ */
{
  console.log('\n列名の綴り違い');

  const withCol = (col) => c.__T.publishSanityCheck({
    ...BASE,
    ARTICLES: [{ id: 'a1', title: 'T', status: 'published', image: 'images/articles/a1.webp', [col]: 'loa-lost-paradise', _row: 2 }],
  });

  // confirm は true を返すので ok:true のまま。message ではなく
  // 「警告が出たか」を confirm の呼び出しで見る。
  const asked = [];
  c.confirm = (msg) => { asked.push(msg); return true; };

  asked.length = 0; withCol('FestivalId');
  check('大文字違い FestivalId を指摘する',
    asked.some(m => m.includes('FestivalId') && m.includes('festivalId')), asked.join(' / '));

  asked.length = 0; withCol('FESTIVAL_ID');
  check('区切り違い FESTIVAL_ID を指摘する',
    asked.some(m => m.includes('FESTIVAL_ID') && m.includes('festivalId')));

  asked.length = 0; withCol('VIEWS');
  check('VIEWS → views を指摘する',
    asked.some(m => m.includes('VIEWS') && m.includes('views')));

  asked.length = 0; withCol('festivalId');
  check('正しい綴りなら何も言わない', asked.length === 0, asked.join(' / '));

  asked.length = 0; withCol('編集メモ');
  check('関係ない列では鳴らない（メモ用の列などで毎回鳴らせない）',
    asked.length === 0, asked.join(' / '));

  asked.length = 0;
  c.__T.publishSanityCheck({ ...BASE, ARTICLES: [{ id:'a1', title:'T', status:'published', image:'images/articles/a1.webp', _row:2 }] });
  check('列が無いだけなら鳴らない', asked.length === 0);

  c.confirm = () => true;
}

/* --- 5. 名寄せ済みなら「綴りが違う」と言わないこと ------------------------ */
{
  console.log('\n名寄せ後の誤警告');
  const asked = [];
  c.confirm = (msg) => { asked.push(msg); return true; };

  // canonicalizeRows を通した後の行（小文字キーと正しい綴りが両方ある）。
  asked.length = 0;
  c.__T.publishSanityCheck({ ...BASE, ARTICLES: [
    { id:'a1', title:'T', status:'published', image:'images/articles/a1.webp', _row:2,
      festivalid:'loa', festivalId:'loa', readtime:3, readTime:3 },
  ]});
  check('取得経路の都合で小文字キーが残っていても黙る（2026-08-09 の誤報告）',
    asked.length === 0, asked.join(' / '));

  // 名寄せできなかった場合だけ言う。
  asked.length = 0;
  c.__T.publishSanityCheck({ ...BASE, ARTICLES: [
    { id:'a1', title:'T', status:'published', image:'images/articles/a1.webp', _row:2, 'festival id':'loa' },
  ]});
  check('正しい綴りが無ければ従来どおり指摘する',
    asked.some(m => m.includes('festivalId')), asked.join(' / '));

  c.confirm = () => true;
}

/* --- 2. 共通LINEUP列と開催回LINEUPの入力先違い ---------------------------- */
{
  console.log('\n共通LINEUP列への誤入力');
  const festival = {
    ID: 'f2', DATE: '2026-10-02', LOCATION: 'X', LOCATION_JA: '', LINEUP: 'A, B',
    EDITIONS: JSON.stringify([{ year: 2025, lineup: ['old'] }, { year: 2026, lineup: [] }]),
  };
  const asked = [];
  c.confirm = (msg) => { asked.push(msg); return false; };
  const cancelled = c.__T.publishSanityCheck({ ...BASE, FESTIVALS: [...BASE.FESTIVALS, festival] });
  check('共通LINEUP列だけに入力されたフェスを警告して止める',
    cancelled.ok === false && asked[0].includes('f2') && asked[0].includes('最新2026回'), asked.join(' / '));

  c.confirm = () => true;
  const continued = c.__T.publishSanityCheck({ ...BASE, FESTIVALS: [...BASE.FESTIVALS, festival] });
  check('警告のconfirmで続行できる', continued.ok === true);

  asked.length = 0;
  c.confirm = (msg) => { asked.push(msg); return true; };
  const hasLineup = { ...festival,
    EDITIONS: JSON.stringify([{ year: 2025, lineup: ['old'] }, { year: 2026, lineup: ['A'] }]) };
  c.__T.publishSanityCheck({ ...BASE, FESTIVALS: [...BASE.FESTIVALS, hasLineup] });
  check('最新開催回にLINEUPがあれば警告しない',
    !asked.some(m => m.includes('フェス共通のLINEUP列')), asked.join(' / '));

  asked.length = 0;
  const broken = { ...festival, EDITIONS: '{broken' };
  const malformed = c.__T.publishSanityCheck({ ...BASE, FESTIVALS: [...BASE.FESTIVALS, broken] });
  check('EDITIONSのJSON不正はこの警告では止めない',
    malformed.ok === true && !asked.some(m => m.includes('フェス共通のLINEUP列')),
    asked.join(' / '));
  c.confirm = () => true;
}

/* --- 6. 送る中身を数で見せる / 無変更を成功と呼ばない（§9-81） --------------
   Publish の事故は症状がいつも「静か」だった。列が落ちても件数が減るだけ、
   中身が同じなら空コミット、失敗しても3秒で消える。
   検査はモックで通っていたが、モックは GAS の実挙動を再現できない。
   最後の砦を「実際に送る中身そのもの」に置く。 */
{
  console.log('\n送信前の要約');

  console.log('公開中 data.js と今回の data.js の内容差分');
  const diffBase = [
    'const FESTIVALS = [];', 'const ARTISTS = [',
    '  {', '    id: "a",', '    name: "A",', '    genre: ["house"],', '  },',
    '  {', '    id: "b",', '    name: "B",', '    genre: ["techno"],', '  },',
    '];', 'const VENUES = [];',
    'const ARTICLES = [', '  {', '    id: "article",', '    body: `本文', '    foo: これは本文です', '`,', '    title: "記事",', '  },', '];',
    'const EVENTS = [];',
  ].join('\n');
  const diffChanged = diffBase.replace('genre: ["house"]', 'genre: ["disco"]')
    .replace('genre: ["techno"]', 'genre: ["ambient"]');
  const contentDiff = c.__T.publishContentDiff_(diffBase, diffChanged);
  check('GENREだけの変更を ARTISTS の変更として表示する',
    /ARTISTS: 追加 0 \/ 削除 0 \/ 変更 2/.test(contentDiff) && /変更された項目: genre 2/.test(contentDiff), contentDiff);
  const diffAddedRemoved = diffBase.replace('  {\n    id: "b",\n    name: "B",\n    genre: ["techno"],\n  },\n', '')
    + '\nconst ignored = 1;';
  const removedDiff = c.__T.publishContentDiff_(diffBase, diffAddedRemoved);
  check('要素の削除を表示する', /ARTISTS: 追加 0 \/ 削除 1 \/ 変更 0/.test(removedDiff), removedDiff);
  const diffBody = diffBase.replace('    body: `本文', '    body: `変更本文').replace('title: "記事"', 'title: "変更記事"');
  const bodyDiff = c.__T.publishContentDiff_(diffBase, diffBody);
  check('テンプレート本文内のインデント行を項目と誤認しない',
    /ARTICLES: 追加 0 \/ 削除 0 \/ 変更 1/.test(bodyDiff)
      && /変更された項目: body 1/.test(bodyDiff)
      && !/foo/.test(bodyDiff), bodyDiff);

  const DATA = [
    'const FESTIVALS = [',
    '  {', '    id: "a",', '  },', '  {', '    id: "b",', '  },', '];',
    '',
    'const ARTISTS = [',
    '  {', '    id: "x",', '    bio: "…",', '    image: "i.webp",', '    links: {},', '  },',
    '  {', '    id: "y",', '  },', '];',
    '',
    'const VENUES = [', '  {', '    id: "v",',
    '    subtype: "dj-bar",', '    hours: "20:00–03:00",', '    hours_en: "8:00 PM–3:00 AM",',
    '    access: "渋谷駅から徒歩8分",', '    access_en: "8 min from Shibuya",',
    '    address_en: "2-16 Maruyama-cho",', '    charge: "no-cover",', '    charge_en: "¥2,000–4,000",', '    features: ["after-hours", "vinyl"],',
    '  },', '];',
    '',
    'const ARTICLES = [',
    '  {', '    id: "ar",', '    body_en: "…",', '    festivalId: "a",', '  },', '];',
    '',
    'const EVENTS = [', '];',
  ].join('\n');

  const sum = c.__T.publishPayloadSummary(DATA);
  check('フェスの件数を出す', /FESTIVALS\s+2件/.test(sum), sum);
  check('アーティストの件数と内訳を出す',
    /ARTISTS\s+2件（紹介文 1 \/ 画像 1 \/ リンク 1(?: \/ ブッキング 0)?）/.test(sum), sum);
  check('記事の英語本文と関連フェス・アーティスト・会場の数を出す',
    /ARTICLES\s+1件（英語本文 1 \/ 関連フェス 1 \/ 関連アーティスト 0 \/ 関連会場 0）/.test(sum), sum);
  check('VENUESの追加列の件数を出す',
    /VENUES\s+1件（SUBTYPE 1 \/ HOURS 1 \/ HOURS_EN 1 \/ ACCESS 1 \/ ADDRESS_EN 1 \/ CHARGE_EN 1 \/ FEATURES 1）/.test(sum), sum);
  const venueJs = c.__T.buildVenuesJs([{
    id: 'v1', name: 'Test Bar', subtype: 'dj-bar', hours: '20:00–03:00', hours_en: '8:00 PM–3:00 AM',
    name_kana: 'テストバー', access: '渋谷駅から徒歩8分', access_en: '8 min from Shibuya', address_en: '2-16 Maruyama-cho',
    charge: 'no-cover', charge_en: '¥2,000–4,000', features: 'after-hours;vinyl, no-cover',
  }]);
  check('VENUESの編集列はdata.jsへ出さず、公開列は出力する',
    /subtype: "dj-bar"/.test(venueJs)
      && !/hours(?:_en)?:/.test(venueJs)
      && /name_kana: "テストバー"/.test(venueJs)
      && /access: "渋谷駅から徒歩8分"/.test(venueJs)
      && /access_en: "8 min from Shibuya"/.test(venueJs)
      && /address_en: "2-16 Maruyama-cho"/.test(venueJs)
      && !/charge(?:_en)?:/.test(venueJs)
      && /features: \["after-hours", "vinyl", "no-cover"\]/.test(venueJs), venueJs);
  check('ファイルの大きさを出す', /ファイルの大きさ \d+KB/.test(sum), sum);

  // §9-67 / §9-69 の再現: 列が落ちると数字が減って目に入る
  const dropped = DATA
    .replace('    bio: "…",\n', '')
    .replace('    image: "i.webp",\n', '')
    .replace('    subtype: "dj-bar",\n', '')
    .replace('    hours: "20:00–03:00",\n', '')
    .replace('    hours_en: "8:00 PM–3:00 AM",\n', '')
    .replace('    access: "渋谷駅から徒歩8分",\n', '')
    .replace('    access_en: "8 min from Shibuya",\n', '')
    .replace('    address_en: "2-16 Maruyama-cho",\n', '')
    .replace('    charge: "no-cover",\n', '')
    .replace('    charge_en: "¥2,000–4,000",\n', '')
    .replace('    features: ["after-hours", "vinyl"],\n', '');
  const sum2 = c.__T.publishPayloadSummary(dropped);
  check('列が落ちると件数が減って見える（§9-67 の再現）',
    /紹介文 0 \/ 画像 0/.test(sum2), sum2);
  check('VENUESの追加列が落ちると0件になる',
    /VENUES\s+1件（SUBTYPE 0 \/ HOURS 0 \/ HOURS_EN 0 \/ ACCESS 0 \/ ADDRESS_EN 0 \/ CHARGE_EN 0 \/ FEATURES 0）/.test(sum2), sum2);
}

console.log();
if (failed) { console.log(`❌ ${failed}件の判定が誤っています`); process.exit(1); }
console.log(`✅ Publish 前の検査${total}件はすべて正しい`);
