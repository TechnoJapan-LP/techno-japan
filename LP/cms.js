/* ==============================================================
   CONFIG
   ============================================================== */
/* 公開前提のキー。CARTO の管理画面で techno-japan.media に制限済み。無料枠は月 500 万回（非商用）。出典表示は必須（AUDIT §9-104）。 */
const CARTO_KEY = 'cb1_4gpv_1_06398582bb637e335325cc2f';
/* ==============================================================
   AUTHENTICATION
   ============================================================== */
// 認証はサーバー発行のセッショントークン方式（GAS: Auth.gs）。
// パスワードの SHA-256 を GAS の login に送り、24時間有効なトークンを受け取る。
// 公開ファイルである cms.js には秘密（パスワードハッシュ）を一切置かない。
let AUTH_TOKEN = null; // ログイン後のセッショントークン。GAS へ cmsAuth として送る。

async function sha256(text){
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf)).map(b=>b.toString(16).padStart(2,'0')).join('');
}

// パスワード変更: コンソールで setupPassword('新パス') を実行し、表示されたハッシュを
// GAS の スクリプトプロパティ CMS_PASSWORD_HASH に設定する（cms.js の変更は不要）。
window.setupPassword = async (pw) => {
  const h = await sha256(pw);
  console.log('CMS_PASSWORD_HASH = ' + h);
  console.log('この値を GAS の スクリプトプロパティ CMS_PASSWORD_HASH に設定してください。');
  return h;
};

// パスワードハッシュを GAS の login に送り、成功なら {token, expires} を得る
async function requestToken_(pw, userName=''){
  try {
    const hash = await sha256(pw);
    const res = await fetch(GAS_URL, { method:'POST', body: JSON.stringify({ action:'login', passHash: hash, userName: String(userName||'').trim() }) }).then(r=>r.json());
    return (res && res.status === 'ok' && res.token) ? res : null;
  } catch(e){ return null; }
}

async function checkAuth(){
  const token = localStorage.getItem('cms_token');
  const exp = +(localStorage.getItem('cms_token_exp') || 0);
  if(token && exp > Date.now()){ AUTH_TOKEN = token; initCmsEditorName(); return true; }  // 期限内トークンあり
  localStorage.removeItem('cms_token'); localStorage.removeItem('cms_token_exp');
  const panel=document.getElementById('cms-login');
  /* VM回帰検査や古い埋め込みページにはパネルがないため、そこだけ旧式入力へ
     フォールバックする。通常の cms.html では必ず上のフォームを使う。 */
  if(!panel || typeof panel.querySelector!=='function'){
    const r=await requestToken_('','');
    if(r){ localStorage.setItem('cms_token',r.token); localStorage.setItem('cms_token_exp',String(r.expires||0)); localStorage.setItem('cms_user',JSON.stringify(r.user||null)); AUTH_TOKEN=r.token; applyCmsRoleUi_(); return true; }
    throw new Error('auth-failed');
  }
  panel.hidden=false;
  const nameInput=panel.querySelector('[name="userName"]'), pwInput=panel.querySelector('[name="password"]'), form=panel.querySelector('form'), error=panel.querySelector('.cms-login-error');
  try { nameInput.value=localStorage.getItem('tj_cms_login_name')||''; } catch(e) {}
  let attempts=0;
  const result=await new Promise(resolve=>{
    const submit=async()=>{
      const pw=pwInput.value, name=String(nameInput.value||'').trim();
      if(!pw){ error.textContent='パスワードを入力してください'; return; }
      form.querySelector('button[type="submit"]').disabled=true; error.textContent='';
      const r=await requestToken_(pw,name); form.querySelector('button[type="submit"]').disabled=false;
      if(r){
        try { if(name) localStorage.setItem('tj_cms_login_name',name); else localStorage.removeItem('tj_cms_login_name'); localStorage.setItem('cms_user',JSON.stringify(r.user||null)); } catch(e) {}
        resolve(r); return;
      }
      attempts++; error.textContent=attempts>=3?'🔒 Access denied':'ログインできませんでした。もう一度お試しください';
      if(attempts>=3){ form.querySelector('button[type="submit"]').disabled=true; resolve(null); }
    };
    form.onsubmit=e=>{e.preventDefault();submit();};
  });
  panel.hidden=true;
  if(result){ localStorage.setItem('cms_token',result.token); localStorage.setItem('cms_token_exp',String(result.expires||0)); AUTH_TOKEN=result.token; initCmsEditorName(); applyCmsRoleUi_(); return true; }
  document.body.innerHTML = '<div style="padding:40px;color:#fff;font-family:monospace;background:#0a0a0a;height:100vh;display:flex;align-items:center;justify-content:center"><div><h1 style="margin:0 0 16px">🔒 Access denied</h1><p style="opacity:.6">Refresh the page to try again.</p></div></div>';
  document.body.style.background = '#0a0a0a';
  throw new Error('auth-failed');
}

const CMS_WORLD_SESSION_MARK = 'tj_cms_world_session';
let cmsLoggingOut = false;

async function finishCmsLogout_(){
  if(cmsLoggingOut) return;
  cmsLoggingOut = true;
  AUTH_TOKEN = null;
  for(const key of ['cms_token', 'cms_token_exp', 'cms_auth', 'cms_user']) localStorage.removeItem(key);
  sessionStorage.removeItem(CMS_WORLD_SESSION_MARK);
  try {
    await window.waitForCmsWorldSession?.();
    await fetch('/api/cms/session', {method:'DELETE', signal:AbortSignal.timeout(3000)});
  } catch(e) {
    // A failed cookie deletion cannot prevent local logout.
  } finally {
    location.reload();
  }
}
window.cmsLogout = () => {
  if(!window.guardCmsWorldLeave?.(finishCmsLogout_)) finishCmsLogout_();
};

/* GAS への通信にセッショントークンを差し込み、期限切れなら1回だけ回復する。

   ■ なぜ入口でやるか

     GAS のセッションは時間で失効する。失効後に投げると
     「Invalid auth token」が返るが、HTTP は 200 なので
     呼び出し側が個別に見ないと気づけない。
     見ていない機能は**その機能だけが静かに使えなくなる**。
     画面はログイン済みに見えるので、利用者には「壊れた」としか映らない。

     2026-08-07 に ARTICLE の翻訳が止まった。当時、回復処理は
     gasPostJson_ を通る画像アップロードにしか入っておらず、
     翻訳・AI生成・保存・削除・開催回の同期は素の fetch のままだった。
     呼び出し箇所は16あり、1つずつ直しても**次に足したものが漏れる**。
     入口で1回だけ回復させれば、以後どこから呼んでも同じように直る。
     AUDIT §9-53。

   ■ 実装上の注意

     ・本文を読むと stream が消費されるので clone() を検査に使う
     ・JSON でない応答（HTML エラーページ等）は素通しする
     ・再試行は1回だけ。失敗しても呼び出し側にそのまま返し、
       握りつぶさない（黙って成功したように見せない）
     ・login 自体は AUTH_TOKEN が無い状態で呼ばれるので対象外 */
const _origFetch = window.fetch;

function withAuthToken_(url, options){
  if(typeof url !== 'string' || url.indexOf('script.google.com') === -1 || !AUTH_TOKEN){
    return { url, options };
  }
  options = options || {};
  if(options.method === 'POST' && options.body){
    try {
      const body = JSON.parse(options.body);
      body.cmsAuth = AUTH_TOKEN;
      options = Object.assign({}, options, { body: JSON.stringify(body) });
    } catch(e) { /* JSON でない body はそのまま */ }
  } else {
    // GET request — append cmsAuth as query param (avoid reserved 'auth')
    url = url + (url.indexOf('?') !== -1 ? '&' : '?') + 'cmsAuth=' + encodeURIComponent(AUTH_TOKEN);
  }
  return { url, options };
}

window.fetch = async function(url, options){
  const first = withAuthToken_(url, options);
  const response = await _origFetch.call(this, first.url, first.options);

  const isGas = typeof url === 'string' && url.indexOf('script.google.com') !== -1;
  if(!isGas || !AUTH_TOKEN || !response.ok) return response;

  let data = null;
  try { data = await response.clone().json(); } catch(e) { return response; }
  if(!data || !isAuthError_(data)) return response;

  // 失効していた。1回だけ入り直して同じ要求を投げ直す。
  localStorage.removeItem('cms_token');
  localStorage.removeItem('cms_token_exp');
  AUTH_TOKEN = null;
  try { await checkAuth(); } catch(e) { return response; }
  if(!AUTH_TOKEN) return response;

  const retry = withAuthToken_(url, options);
  return _origFetch.call(this, retry.url, retry.options);
};

// GAS側でセッションを失効させられた場合、localStorageの期限だけでは検知できない。
// アップロードなどの書き込みでInvalid auth tokenが返ったら、古いトークンを捨てて
// 1回だけ再ログインし、同じ処理を再試行する。
function isAuthError_(d){
  const text = String(d?.message || d?.error || '');
  return /invalid\s+auth\s+token|auth(?:entication)?\s+error|unauthorized/i.test(text);
}
/* GAS への POST は必ずこれを通すこと。

   セッショントークンは GAS 側で失効する。素の fetch で投げると
   「Invalid auth token」がそのままエラーとして返り、**その機能だけが
   静かに使えなくなる**。ログインし直すまで直らないが、画面はログイン
   済みに見えるので、利用者には「壊れた」としか映らない。

   2026-08-07 に ARTICLE の翻訳が止まった。当時この自動再ログインは
   画像アップロードにしか入っておらず、翻訳・AI生成・保存・削除は
   素の fetch のままだった。AUDIT §9-53。 */
async function gasPostJson_(body, retry = true){
  const response = await fetch(GAS_URL, {method:'POST', body:JSON.stringify(body)});
  const data = await response.json();
  if (retry && isAuthError_(data)) {
    localStorage.removeItem('cms_token');
    localStorage.removeItem('cms_token_exp');
    AUTH_TOKEN = null;
    await checkAuth();
    return gasPostJson_(body, false);
  }
  return data;
}

const GAS_URL = 'https://script.google.com/macros/s/AKfycbxhJ6rtGoAirNyV5TtBvzWHNOT8RuB0nfDjwglmdu8ClhpWZ-OXSbMM4UyFE_7ZsV-Lpg/exec';
const GMAPS_KEY = 'AIzaSyDBCrbSFx5rnKZIl3cEP8AO87QdeRDZr1Q';
const GENRES = ['TECHNO','HOUSE','MINIMAL','AMBIENT','BASS','LIVE','OTHERS','DRUM & BASS','DUBSTEP','HIPHOP'];

function normalizeArtistGenre_(value){
  const seen = new Set();
  return String(value || '').split(/[\/·,、・]+/)
    .map(part => part.trim().toUpperCase())
    .filter(part => part && !seen.has(part) && seen.add(part))
    .join(' · ');
}
/* Artist DB — will be enriched from GAS on first load */
let ARTIST_DB = [
  {id:'dj-nobu',name:'DJ NOBU'},{id:'wata-igarashi',name:'WATA IGARASHI'},
  {id:'kotsu',name:'KOTSU'},{id:'mayurashka',name:'MAYURASHKA'},
  {id:'ken-ishii',name:'KEN ISHII'},{id:'cabanne',name:'CABANNE'},
  {id:'gonno',name:'GONNO'},{id:'yoshinori-hayashi',name:'YOSHINORI HAYASHI'},
  {id:'fumiya-tanaka',name:'FUMIYA TANAKA'},{id:'cyk',name:'CYK'},
  {id:'haruka',name:'HARUKA'},{id:'mama-snake',name:'MAMA SNAKE'},
  {id:'takaaki-itoh',name:'TAKAAKI ITOH'},{id:'dj-sodeyama',name:'DJ SODEYAMA'},
  {id:'keihin',name:'KEIHIN'},{id:'go-hiyama',name:'GO HIYAMA'},
  {id:'satoshi-tomiie',name:'SATOSHI TOMIIE'},{id:'sunju-hargun',name:'SUNJU HARGUN'},
  {id:'dj-masda',name:'DJ MASDA'},{id:'dj-shufflemaster',name:'DJ SHUFFLEMASTER'},
  {id:'so-inagawa',name:'SO INAGAWA'},{id:'akiram3n',name:'AKIRAM3N'},
  {id:'casual-treatment',name:'CASUAL TREATMENT'},{id:'olive-oil',name:'OLIVE OIL'},
  {id:'budamunk',name:'BUDAMUNK'},{id:'sauce81',name:'SAUCE81'},
  {id:'k-lone',name:'K-LONE'},{id:'marcel-dettmann',name:'MARCEL DETTMANN'},
  {id:'surgeon',name:'SURGEON'},{id:'donato-dozzy',name:'DONATO DOZZY'},
  {id:'objekt',name:'OBJEKT'},{id:'aurora-halal',name:'AURORA HALAL'},
  {id:'risa-taniguchi',name:'RISA TANIGUCHI'},{id:'cio',name:'CIO'},
  {id:'powder',name:'POWDER'},{id:'sapphire-slows',name:'SAPPHIRE SLOWS'},
  {id:'mars89',name:'MARS89'},
];
/* 通信前のフォールバックDBは、公開サイトに元から埋め込んだ公開名簿。 */
ARTIST_DB.forEach(a=>{a.status='published'});
const ARTIST_LIST = ARTIST_DB.map(a => a.id);
let artistDbLoaded = false;
let artistDbLoadPromise = null;
const GRADIENT_PRESETS = [
  {label:'Forest',  val:'linear-gradient(135deg, #0a1a0a 0%, #1a3a2a 40%, #0d2818 70%, #050f08 100%)'},
  {label:'Night',   val:'linear-gradient(135deg, #0a0a14 0%, #12102a 40%, #1a0e28 70%, #080810 100%)'},
  {label:'Amber',   val:'linear-gradient(135deg, #14100a 0%, #2a1e0e 40%, #1e1408 70%, #0a0806 100%)'},
  {label:'Crimson', val:'linear-gradient(135deg, #140a0a 0%, #2a0e0e 40%, #1e0808 70%, #0a0606 100%)'},
  {label:'Ocean',   val:'linear-gradient(135deg, #0a0a14 0%, #0e1a2a 40%, #08141e 70%, #06080a 100%)'},
  {label:'Ash',     val:'linear-gradient(135deg, #0e0e0e 0%, #1a1a1a 40%, #121212 70%, #080808 100%)'},
];
const SHEET_MAP = { venue:'VENUES', festival:'FESTIVALS', artist:'ARTISTS', event:'EVENTS', article:'ARTICLES', author:'AUTHORS' };
const PREFIX_MAP = { venue:'v', festival:'f', artist:'a', event:'e', article:'ar' };

/* Article visibility is intentionally duplicated in scripts/article-visibility.mjs,
   scripts/article_visibility.py, and this browser runtime. They own separate
   publish-path stages; keep the rule identical or pages, feeds, and hubs diverge. */
function normalizePublishAt(value){
  if(value instanceof Date){ if(isNaN(value.getTime())) return ''; }
  else if(value == null || !String(value).trim()) return '';
  let date;
  if(value instanceof Date) date = new Date(value.getTime());
  else {
    const raw=String(value).trim();
    const local=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/.test(raw);
    const day=/^\d{4}-\d{2}-\d{2}$/.test(raw);
    const iso=/^\d{4}-\d{2}-\d{2}T/.test(raw) && (/Z$|[+-]\d{2}:?\d{2}$/.test(raw));
    if(day) date=new Date(raw+'T00:00:00+09:00');
    else if(local) date=new Date(raw+(raw.length===16?':00':'')+'+09:00');
    else if(iso || /GMT[+-]\d{4}/.test(raw)) date=new Date(raw);
    else return '';
  }
  if(isNaN(date.getTime())) return '';
  const p=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Tokyo',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).formatToParts(date);
  const v=Object.fromEntries(p.filter(x=>x.type!=='literal').map(x=>[x.type,x.value]));
  return `${v.year}-${v.month}-${v.day}T${v.hour}:${v.minute}:${v.second}+09:00`;
}
function parsePublishAtCms(value){ const normalized=normalizePublishAt(value); return normalized ? new Date(normalized) : null; }
function buildNowCms(){ return new Date(); }
function isArticleLiveCms(article, now=buildNowCms()){
  const status=String(article?.status||'').trim().toLowerCase();
  if(status==='draft') return false;
  if(status!=='scheduled') return true;
  const at=parsePublishAtCms(article?.publishAt);
  return !!(at && at.getTime()<=now.getTime());
}

/* ==============================================================
   STATE
   ============================================================== */
const lineups = { f:[], e:[] };
const editions = [];
let programSheetRows = [];
let programSheetAvailable = false;
let programSheetMaxRow = 0;
// シート読込前の暫定開催回。読込中にユーザーが変更した値だけを判定するために使う。
let editionsProvisionalSnapshot = new Map();
let selectedEditionIndex = 0;
let editionSheetRows = [];       // 編集中フェスの EDITIONS 行だけ（_row の対応付け用）
let lineupSheetRows = [];
/* 新規行の追記位置は「シート全体の末尾」でなければならない。
   editionSheetRows は編集中フェスで絞り込んだ配列なので、そこから
   Math.max(_row)+1 を出すと**別のフェスの行を上書きする**。
   2026-08-07 の調査で発見（AUDIT §9-47）。全体の末尾を別に持つ。 */
let editionSheetMaxRow = 0;
let lineupSheetMaxRow = 0;
let editionSheetLoaded = false;
/* シート全体の EDITION_ID → 行番号。**EDITIONごとの上書き（upsert）に使う。**
   EDITION_ID は {festivalId}-{EDITION} なので、同じEDITIONを保存し直すときは
   新しい行を足すのではなく、その行を書き換えるのが正しい。
   これを持たずに「_row が無い＝新規」で判定していたため、
   読み込みに失敗した回だけ末尾に重複が積み上がった（AUDIT §9-58）。 */
let editionRowById = new Map();
/* 直近の読み込みが失敗したか。失敗したまま保存させない。 */
let editionSheetLoadError = '';
let editionsLoadingPromise = null;
let acHighlight = -1;
const editState = { venue:null, festival:null, artist:null, event:null, article:null, author:null };
const listCache = { venue:[], festival:[], artist:[], event:[], article:[], author:[] };
let editLoadSequence = 0;

function cmsEditorName(){
  try { return String(localStorage.getItem('tj_cms_editor_name') || '').trim().slice(0,30); }
  catch(e) { return ''; }
}
function initCmsEditorName(){
  const host=document.getElementById('cms-editor-name');
  if(!host) return;
  const render=()=>{
    const member=cmsCurrentUser_(), name=member&&!member.shared?member.name:cmsEditorName();
    host.replaceChildren();
    const label=document.createElement('span');
    const role=member?.shared?'共通パスワード':member?.role==='editor'?'編集者':'管理者';
    label.textContent='編集者: '+(name||'未設定')+'（'+role+'）';
    if(member&&!member.shared){ host.append(label); return; }
    const button=document.createElement('button');
    button.type='button'; button.className='cms-editor-name-edit'; button.textContent=name?'変更':'編集者名を設定';
    button.onclick=()=>{
      host.replaceChildren();
      const input=document.createElement('input');
      input.type='text'; input.maxLength=30; input.value=name; input.className='cms-editor-name-input';
      const save=document.createElement('button'); save.type='button'; save.className='btn btn-sm'; save.textContent='保存';
      const cancel=document.createElement('button'); cancel.type='button'; cancel.className='btn btn-sm'; cancel.textContent='取消';
      const finish=(value)=>{ try { if(value) localStorage.setItem('tj_cms_editor_name',value); else localStorage.removeItem('tj_cms_editor_name'); } catch(e){} render(); };
      save.onclick=()=>finish(input.value.trim().slice(0,30));
      cancel.onclick=render;
      input.onkeydown=e=>{if(e.key==='Enter')save.click(); if(e.key==='Escape')cancel.click();};
      host.append('編集者名: ',input,save,cancel); input.focus();
    };
    host.append(label,button);
  };
  render();
}

function cmsCurrentUser_(){ try { return JSON.parse(localStorage.getItem('cms_user')||'null'); } catch(e) { return null; } }
function cmsIsAdmin_(){ const u=cmsCurrentUser_(); return !u || u.role==='admin'; }
async function cmsUsersRequest_(action, extra={}){ return gasPostJson_({action,...extra}); }
function applyCmsRoleUi_(){
  const admin=cmsIsAdmin_();
  ['btn-publish-now','btn-bulk-assist','btn-bulk-import','btn-find-replace','btn-export-data','btn-open-trash'].forEach(id=>{
    const el=document.getElementById(id); if(!el) return;
    el.hidden=!admin;
    const parent=el.parentElement;
    if(parent?.parentElement?.classList.contains('sidebar') && parent.children.length===1 && parent.children[0]===el) parent.hidden=!admin;
  });
  return admin;
}
function initCmsMembers_(){
  const user=cmsCurrentUser_(), button=document.getElementById('btn-cms-members');
  const admin=applyCmsRoleUi_();
  if(!button) return;
  button.hidden=!admin;
  if(admin) button.onclick=()=>openCmsMembers_();
}
function openCmsMembers_(){
  const panel=document.getElementById('cms-members-panel'); if(!panel) return;
  panel.hidden=false; const list=panel.querySelector('.cms-members-list'), message=panel.querySelector('.cms-members-message');
  const showMessage=t=>{message.textContent=t||'';};
  const render=users=>{
    list.replaceChildren();
    (users||[]).forEach(u=>{
      const row=document.createElement('div'); row.className='cms-member-row';
      const info=document.createElement('div'); const name=document.createElement('strong'); name.textContent=u.name; const meta=document.createElement('small'); meta.textContent=(u.role==='admin'?'管理者':'編集者')+' / '+(u.disabled?'無効':'有効')+' / '+(u.updatedAt||'更新日時なし'); info.append(name,meta);
      const actions=document.createElement('div');
      const password=document.createElement('button'); password.className='btn btn-sm'; password.textContent='パスワード再設定'; password.onclick=()=>cmsMemberPassword_(u,render,showMessage);
      const toggle=document.createElement('button'); toggle.className='btn btn-sm'; toggle.textContent=u.disabled?'有効に戻す':'無効にする'; toggle.onclick=async()=>{const r=await cmsUsersRequest_('cms_users_disable',{id:u.id,disabled:!u.disabled}); if(r.status==='ok') render(r.users); else showMessage(r.message||'サーバー側の更新がまだです（GAS の貼り替えと再デプロイが必要）');};
      const role=document.createElement('button'); role.className='btn btn-sm'; role.textContent='権限変更'; role.onclick=async()=>{const r=await cmsUsersRequest_('cms_users_save',{id:u.id,name:u.name,role:u.role==='admin'?'editor':'admin'}); if(r.status==='ok') render(r.users); else showMessage(r.message||'サーバー側の更新がまだです（GAS の貼り替えと再デプロイが必要）');};
      actions.append(password,toggle,role); row.append(info,actions); list.append(row);
    });
  };
  panel.querySelector('.cms-members-close').onclick=()=>{panel.hidden=true;};
  panel.querySelector('form').onsubmit=async e=>{e.preventDefault(); const f=e.currentTarget, name=f.elements.name.value.trim(), pw=f.elements.password.value, pw2=f.elements.password2.value; if(pw.length<8||pw!==pw2){showMessage('パスワードは8文字以上で、2回とも同じにしてください');return;} const r=await cmsUsersRequest_('cms_users_save',{name,role:f.elements.role.value,passHash:await sha256(pw)}); if(r.status==='ok'){f.reset();render(r.users);showMessage('保存しました');}else showMessage(r.message||'サーバー側の更新がまだです（GAS の貼り替えと再デプロイが必要）');};
  const load=async()=>{const r=await cmsUsersRequest_('cms_users_list'); if(r.status==='ok') render(r.users); else showMessage(r.message||'サーバー側の更新がまだです（GAS の貼り替えと再デプロイが必要）');};
  load();
}
async function cmsMemberPassword_(user,render,showMessage){
  const pw=window.prompt(user.name+' さんの新しいパスワード（8文字以上）'); if(pw===null)return; const pw2=window.prompt('もう一度入力してください'); if(pw.length<8||pw!==pw2){showMessage('パスワードは8文字以上で、2回とも同じにしてください');return;} const r=await cmsUsersRequest_('cms_users_save',{id:user.id,name:user.name,role:user.role,passHash:await sha256(pw)}); if(r.status==='ok') render(r.users); else showMessage(r.message||'サーバー側の更新がまだです（GAS の貼り替えと再デプロイが必要）');
}

function cmsButtonLabel_(ja, en){
  return '<span class="lbl-ja">'+ja+'</span><span class="lbl-en">'+en+'</span>';
}
function cmsFieldLabel_(en){
  const ja={Name:'名前',Date:'日付',City:'都市',Type:'種類',Genre:'ジャンル',Title:'タイトル',Category:'カテゴリ',Venue:'会場',Status:'公開状態','Read Time':'読了時間',ID:'ID',Website:'ウェブサイト'}[en]||en;
  return cmsButtonLabel_(ja,en);
}

/* Static CMS controls share the same bilingual treatment as generated rows. */
function cmsLabelizeStatic_(){
  const labels={
    'List':['一覧','List'],'New':['新規作成','New'],'⚡ Quick':['クイック追加','Quick'],
    'Refresh':['再読み込み','Refresh'],'Name':['名前','Name'],'Date':['日付','Date'],
    'City':['都市','City'],'Type':['種類','Type'],'Genre':['ジャンル','Genre'],
    'Title':['タイトル','Title'],'Category':['カテゴリ','Category'],'Venue':['会場','Venue'],
    'Save Changes':['変更を保存','Save'],'Cancel':['閉じる','Cancel'],
    'Save to Spreadsheet':['保存','Save'],'Save':['保存','Save'],'Reset':['入力を消す','Reset'],
    'Copy':['コピー','Copy'],'Delete':['削除','Delete'],'Edit':['編集','Edit'],
    'UPLOAD':['アップロード','Upload'],'Upload Image':['画像をアップロード','Upload'],
    'Geocode':['住所から座標','Geocode'],'Bulk Text Input':['まとめて入力','Bulk input'],
    'Add Artists':['追加','Add'],'AI Generate':['AI で下書き','AI draft'],
    'EN→JP':['日本語へ翻訳','EN → JP'],'JP→EN':['英語へ翻訳','JP → EN'],
    'Fetch Lineup (AI)':['ラインナップを取得','Fetch lineup (AI)'],
    'AI Excerpt 生成':['AIで要約を作る','AI excerpt'],'AI Meta 生成':['AIでメタ説明を作る','AI meta'],
    '✨ AI Excerpt 生成':['✨ AIで要約を作る','AI excerpt'],'✨ AI Meta 生成':['✨ AIでメタ説明を作る','AI meta'],
    '✨ Descriptionから生成':['✨ 紹介文から生成','Generate from description'],'✨ Bioから生成':['✨ 紹介文から生成','Generate from bio'],
    '👁 Preview':['👁 プレビュー','Preview'],'✕ Remove':['✕ 削除','Remove'],'Dismiss':['閉じる','Dismiss'],
    'Close':['閉じる','Close'],'Find':['検索','Find'],'Replace All':['すべて置換','Replace all'],
    'Restore':['復元','Restore'],'✕ Close':['✕ 閉じる','Close'],
    'Upload Flyer':['フライヤーをアップロード','Upload flyer'],'UPLOAD URL':['URLからアップロード','Upload URL']
  };
  document.querySelectorAll('button').forEach(button=>{
    const key=button.textContent.trim();
    const pair=labels[key];
    if(pair && !button.querySelector('.lbl-ja')){
      button.innerHTML=cmsButtonLabel_(pair[0],pair[1]);
    }
    if(key==='Cancel') button.classList.add('btn-edit-cancel');
  });
  document.querySelectorAll('.edit-banner button').forEach(button=>{
    if(button.textContent.trim()==='Cancel') button.classList.add('btn-edit-cancel');
  });
  const placeholders={
    'venue-search':'名前・都市・エリア・種類で検索','festival-search':'名前・都市・場所で検索',
    'artist-search':'名前・IDで検索','event-search':'名前・会場・都市で検索',
    'article-search':'タイトル・カテゴリで検索','author-search':'名前・IDで検索'
  };
  Object.entries(placeholders).forEach(([id,value])=>{const el=document.getElementById(id);if(el)el.placeholder=value;});
  if(window.MutationObserver && !window.__cmsLabelObserver){
    window.__cmsLabelObserver=new MutationObserver(()=>{
      document.querySelectorAll('button').forEach(button=>{
        const key=button.textContent.trim(), pair=labels[key];
        if(pair && !button.querySelector('.lbl-ja')) button.innerHTML=cmsButtonLabel_(pair[0],pair[1]);
        if(key==='Cancel' || button.getAttribute('onclick')?.includes('cancelEdit(')) button.classList.add('btn-edit-cancel');
      });
    });
    window.__cmsLabelObserver.observe(document.body,{childList:true,subtree:true});
  }
}

/* ==============================================================
   INIT
   ============================================================== */
document.addEventListener('DOMContentLoaded', async () => {
  initCmsMobileMenu_();
  cmsLabelizeStatic_();
  await checkAuth();
  initCmsEditorName();
  initCmsMembers_();
  initGenreChips('v-genre');
  initFeatureChips('v-features');
  initGenreChips('f-genre');
  document.getElementById('v-type')?.addEventListener('change', updateVenueSubtypeVisibility);
  updateVenueSubtypeVisibility();
  initGradientPresets();
  injectPublishingSections();
  organizeForm('venue', VENUE_FORM_SPEC);
  organizeForm('festival', FESTIVAL_FORM_SPEC);
  organizeForm('artist', ARTIST_FORM_SPEC);
  organizeForm('event', EVENT_FORM_SPEC);
  organizeForm('article', ARTICLE_FORM_SPEC);
  organizeForm('author', AUTHOR_FORM_SPEC);
  renderRecentItems();
  renderTrashCount();
  if(cmsIsAdmin_() && AUTH_TOKEN) scheduleTrashSync_();
  refreshImageSyncButton();
  initKeyboardShortcuts();
  loadAuthorsForDropdown();
  initArticleEditor();
  injectFormSectionLabels();
  markRequiredFields();
  setSoundGalleryAvailability('festival', false);
  setSoundGalleryAvailability('venue', false);
  // フォーム入力の dirty 追跡（保存忘れ防止）
  document.querySelectorAll('.form-grid input, .form-grid textarea, .form-grid select').forEach(el => {
    el.addEventListener('input', markFormDirty);
    el.addEventListener('change', markFormDirty);
    if (el.id.startsWith('a-')) {
      el.addEventListener('input', updateArtistPreviewIfOpen_);
      el.addEventListener('change', updateArtistPreviewIfOpen_);
    }
    if (el.id.startsWith('f-') || el.id.startsWith('v-')) {
      el.addEventListener('input', updateDetailPreviewIfOpen_);
      el.addEventListener('change', updateDetailPreviewIfOpen_);
    }
  });
  document.querySelectorAll('[data-preview-size]').forEach(button => button.addEventListener('click', () => {
    document.querySelectorAll('[data-preview-size]').forEach(b => b.classList.toggle('active', b === button));
    const frame = document.querySelector('.artist-preview-frame');
    if (frame) frame.style.width = button.dataset.previewSize === 'mobile' ? '390px' : '100%';
  }));
  // バックグラウンドで全セクションを先読み（キャッシュ未存在のものだけ）
  scheduleBackgroundPreload();
});

/* ==============================================================
   FORM UX — セクション見出し・必須マークの自動挿入
   フィールドIDを起点に .form-group の直前へ見出しを差し込む。
   HTMLを書き換えないので既存の保存ロジックに影響しない。
   ============================================================== */
function injectFormSectionLabels(){
  const SECTIONS = {
    'v-id':       '基本情報',
    'v-url':      'リンク・所在地',
    'v-imageUrl': '画像',
    'v-desc':     '説明',
    'f-id':       '基本情報',
    'f-url':      'リンク・所在地',
    'f-imageUrl': '画像・ビジュアル',
    'f-desc':     '説明・ラインナップ',
    'a-id':       '基本情報',
    'a-imageUrl': '画像',
    'a-instagram':'リンク',
    'a-bio':      'バイオ',
    'ar-id':      '基本情報',
    'ar-imageUrl':'ヒーロー画像',
    'ar-excerpt': '本文・要約',
  };
  Object.entries(SECTIONS).forEach(([fieldId, label]) => {
    const el = document.getElementById(fieldId);
    const group = el && el.closest('.form-group');
    if (!group) return;
    if (group.closest('.venue-form-section, .cms-form-section')) return;
    const h = document.createElement('div');
    h.className = 'form-section-label';
    h.textContent = label;
    group.parentNode.insertBefore(h, group);
  });
}

function markRequiredFields(){
  ['v-id','v-name','f-id','f-name','a-id','a-name','e-name','ar-id','ar-title'].forEach(id => {
    const el = document.getElementById(id);
    const label = el && el.closest('.form-group')?.querySelector('label');
    if (label && !label.querySelector('.req-star') && !label.querySelector('.required-mark')) {
      const star = document.createElement('span');
      star.className = 'req-star';
      star.textContent = '*';
      label.appendChild(star);
    }
  });
}

function scheduleBackgroundPreload(){
  const sections = ['festival','venue','artist','event','article','author'];
  // requestIdleCallback または setTimeout でブラウザがアイドルな時に実行
  const idle = window.requestIdleCallback || (cb => setTimeout(cb, 1500));
  sections.forEach((s, i) => {
    idle(() => {
      // キャッシュにあればスキップ
      if(readSheetCache(s)){ listCache[s] = readSheetCache(s); return; }
      // 800ms ずつ間を空けて GAS 負荷を分散
      setTimeout(() => loadList(s, {silent:true}), i * 800);
    }, {timeout: 5000});
  });
}

function injectPublishingSections(){
  ['venue','festival','artist','event','article'].forEach(section => {
    const btnRow = document.getElementById(section+'-btn-new');
    if(btnRow){
      btnRow.insertAdjacentHTML('beforebegin', buildPublishingSection(section));
      const ig = document.getElementById('instagram-tools');
      if(section === 'article' && ig) btnRow.before(ig);
    }
  });
}

/* 会場フォームは、保存用の field id / name / handler を変えずに、
   表示時だけ「意味の近い項目をまとめる」構造へ移す。動的な公開設定欄も
   ここで DESCRIPTION / SEO の区切りへ分配する。 */
const VENUE_FORM_SPEC={
  formId:'form-venue', prefix:'v', descField:'desc', sectionClass:'venue-form-section', bodyClass:'venue-section-grid',
  statusField:'v-status', statusSummaryId:'venue-status-summary',
  labelMap:{
    'v-id':['ID','ID','required'], 'v-name':['会場名','Name','required'],
    'v-name_kana':['読み（カタカナ）','Kana'], 'v-genre':['ジャンル','Genre'], 'v-features':['特徴','Features'], 'v-type':['種別','Type','required'],
    'v-subtype':['バーの種類','Bar subtype'], 'v-capacity':['キャパ','Capacity'],
    'v-city':['都市','City','required'], 'v-area':['エリア','Area'],
    'v-address':['住所','Address'], 'v-address_en':['住所（英語）','Address (EN)'],
    'v-access':['アクセス','Access'], 'v-access_en':['アクセス（英語）','Access (EN)'],
    'v-lat':['緯度','Lat'], 'v-lng':['経度','Lng'], 'v-image':['画像パス（自動）','Image path (auto)'],
    'v-imageUrl':['URL から取り込み','Import from URL'], 'v-imagePosition':['表示位置','Position'],
    'v-desc':['紹介文','Description'], 'v-url':['公式サイト URL','Official website URL'],
    'v-instagram':['Instagram','Instagram'], 'v-hours':['営業時間','Hours'],
    'v-hours_en':['営業時間（英語）','Hours (EN)'], 'v-charge':['料金','Charge'],
    'v-charge_en':['料金（英語）','Charge (EN)']
  },
  sections:[
    {id:'venue-basics',title:'基本情報',en:'BASICS',open:true,ids:['v-id','v-name','v-name_kana','v-type','v-subtype','v-capacity','v-genre','v-features']},
    {id:'venue-location',title:'場所・アクセス',en:'LOCATION',open:true,ids:['v-city','v-area','v-address','v-address_en','v-access','v-access_en','v-lat','v-lng','v-map']},
    {id:'venue-photos',title:'写真',en:'PHOTOS',open:true,ids:['v-image','v-imageUrl','v-imagePosition','v-gallery','v-gallery-2-path','v-gallery-2-url','v-gallery-2-position','v-gallery-3-path','v-gallery-3-url','v-gallery-3-position']},
    {id:'venue-description',title:'紹介文',en:'DESCRIPTION',open:true,ids:['v-desc']},
    {id:'venue-links',title:'リンク・SNS',en:'LINKS',open:true,ids:['v-url','v-instagram']},
    {id:'venue-hours',title:'営業時間・料金',en:'HOURS & CHARGE',open:false,note:'サイトには表示されません（内部の記録用）',ids:['v-hours','v-hours_en','v-charge','v-charge_en']},
    {id:'venue-seo',title:'公開設定・SEO',en:'PUBLISHING & SEO',open:false,ids:[]}
  ],
  displayOrder:{
    'venue-basics':['v-name','v-nameEn','v-id','v-name_kana','v-type','v-subtype','v-capacity','v-genre','v-features'],
    'venue-location':['v-city','v-area','v-address','v-address_en','v-access','v-access_en','v-lat','v-lng','v-map'],
    'venue-photos':['v-image','v-imageUrl','v-imagePosition','v-gallery','v-gallery-2-path','v-gallery-2-url','v-gallery-2-position','v-gallery-3-path','v-gallery-3-url','v-gallery-3-position'],
    'venue-description':['v-desc','v-descEn'], 'venue-links':['v-url','v-instagram'],
    'venue-hours':['v-hours','v-hours_en','v-charge','v-charge_en']
  },
  fullIds:['v-descEn'],
  movePlainTo:'venue-photos', movePlainClass:'upload-fallback',
  removeFullFor:['v-address','v-address_en','v-access','v-access_en']
};

const FESTIVAL_FORM_SPEC={
  formId:'form-festival', prefix:'f', descField:'desc', sectionClass:'cms-form-section', bodyClass:'cms-section-grid',
  statusField:'f-status', statusSummaryId:'festival-status-summary',
  labelMap:{
    'f-id':['ID','ID','required'], 'f-name':['名前','Name','required'], 'f-name_ja':['読み（カタカナ）','Kana'],
    'f-type':['種別','Type'], 'f-sound':['音響','Sound'], 'f-genre':['ジャンル','Genre'],
    'f-dateStart':['開始日','Date start'], 'f-dateEnd':['終了日','Date end'], 'f-city':['都市','City'],
    'f-country':['国','Country'], 'f-location':['会場名','Location'], 'f-location_ja':['会場名（日本語）','Location (JA)'],
    'f-address':['住所','Address'], 'f-lat':['緯度','Lat'], 'f-lng':['経度','Lng'],
    'f-image':['画像パス（自動）','Image path'], 'f-flyer':['フライヤーパス（自動）','Flyer path'],
    'f-imageUrl':['URL から取り込み（画像）','Import image from URL'], 'f-flyerUrl':['URL から取り込み（フライヤー）','Import flyer from URL'],
    'f-imagePosition':['表示位置','Position'], 'f-heroGradient':['背景のグラデーション','Hero gradient'],
    'f-desc':['紹介文','Description'], 'f-lineupInput':['ラインナップ','Lineup'], 'f-editions':['開催回','Editions'],
    'f-url':['公式サイト URL','Official website URL'],
    'f-ticketUrl':['チケット URL','Ticket'], 'f-instagram':['Instagram','Instagram']
  },
  sections:[
    {id:'festival-basics',title:'基本情報',en:'BASICS',open:true,ids:['f-id','f-name','f-nameEn','f-name_ja','f-type','f-sound','f-genre']},
    {id:'festival-dates-place',title:'開催日・場所',en:'DATES & PLACE',open:true,note:'最新の開催回に反映されます',ids:['f-dateStart','f-dateEnd','festival-date-edit-note','f-city','f-country','f-location','f-location_ja','f-address','f-lat','f-lng','f-map']},
    {id:'festival-editions',title:'開催回',en:'EDITIONS',open:true,note:'年ごとの日程・会場・フライヤー・ラインナップ',ids:['f-editions','f-add-edition-btn']},
    {id:'festival-lineup',title:'ラインナップ',en:'LINEUP',open:true,ids:['f-lineupInput','f-autocomplete','btn-fetch-lineup','bulk-lineup-wrap','bulk-lineup-text','lineup-fetch-status','f-lineupTags']},
    {id:'festival-photos',title:'写真・フライヤー',en:'PHOTOS & FLYER',open:true,ids:['f-image','f-flyer','f-imageUrl','f-flyerUrl','f-imagePosition','f-heroGradient']},
    {id:'festival-description',title:'紹介文',en:'DESCRIPTION',open:true,ids:['f-desc']},
    {id:'festival-links',title:'リンク・SNS',en:'LINKS',open:true,ids:['f-url','f-ticketUrl','f-instagram']},
    {id:'festival-seo',title:'公開設定・SEO',en:'PUBLISHING & SEO',open:false,ids:[]}
  ],
  displayOrder:{
    'festival-basics':['f-name','f-nameEn','f-id','f-name_ja','f-type','f-sound','f-genre'],
    'festival-dates-place':['f-dateStart','f-dateEnd','festival-date-edit-note','f-city','f-country','f-location','f-location_ja','f-address','f-lat','f-lng','f-map'],
    'festival-editions':['f-editions','f-add-edition-btn'],
    'festival-lineup':['f-lineupInput','f-autocomplete','btn-fetch-lineup','bulk-lineup-wrap','bulk-lineup-text','lineup-fetch-status','f-lineupTags'],
    'festival-photos':['f-image','f-flyer','f-imageUrl','f-flyerUrl','f-imagePosition','f-heroGradient'],
    'festival-description':['f-desc','f-descEn'], 'festival-links':['f-url','f-ticketUrl','f-instagram']
  },
  fullIds:['f-desc','f-descEn','f-address','f-imageUrl','f-flyerUrl','f-imagePosition','f-heroGradient'],
  movePlainTo:'festival-photos', movePlainClass:'upload-fallback',
  preserveChildIds:['f-add-edition-btn']
};

const ARTIST_FORM_SPEC={
  formId:'form-artist', prefix:'a', descField:'bio', sectionClass:'cms-form-section', bodyClass:'cms-section-grid',
  statusField:'a-status', statusSummaryId:'artist-status-summary',
  labelMap:{
    'a-id':['ID','ID','required'], 'a-name':['名前','Name','required'],
    'a-city':['都市','City'], 'a-country':['国','Country'], 'a-genre':['ジャンル','Genre','','例: TECHNO · HOUSE'],
    'a-venueIds-picker':['ホームの会場','Home venues','','クラブのレジデントのみ'], 'a-image':['画像パス（自動）','Image path'],
    'a-imageUrl':['URL から取り込み','Import from URL'], 'a-imagePosition':['表示位置','Position'],
    'a-instagram':['Instagram','Instagram'], 'a-soundcloud':['SoundCloud','SoundCloud'],
    'a-bandcamp':['Bandcamp','Bandcamp'], 'a-website':['公式サイト','Website'],
    'a-bookingAgency':['ブッキング窓口','Booking agency'], 'a-bookingUrl':['窓口の公式URL','Agency website URL'],
    'a-bookingTerritory':['担当地域','Territory','','英語。例: Worldwide'],
    'a-bookingAsiaAgency':['日本・アジア窓口','Japan / Asia booking agency'],
    'a-bookingAsiaUrl':['日本・アジア窓口のURL','Japan / Asia agency URL'],
    'a-bookingAsiaTerritory':['日本・アジアの担当地域','Japan / Asia territory','','Japan / Asia'],
    'a-bookingChecked':['最終確認月','Last checked','','YYYY-MM。6か月を過ぎるとサイトに出ません'],
    'a-bio':['プロフィール','Bio']
  },
  sections:[
    {id:'artist-basics',title:'基本情報',en:'BASICS',open:true,ids:['a-name','a-nameEn','a-id','a-genre']},
    {id:'artist-base',title:'拠点',en:'BASE',open:true,ids:['a-city','a-country','a-venueIds-picker']},
    {id:'artist-photo',title:'写真',en:'PHOTO',open:true,ids:['a-image','a-imageUrl','a-imagePosition']},
    {id:'artist-bio',title:'プロフィール',en:'BIO',open:true,ids:['a-bio','a-bioEn']},
    {id:'artist-links',title:'リンク・SNS',en:'LINKS',open:true,ids:['a-instagram','a-soundcloud','a-bandcamp','a-website']},
    {id:'artist-booking',title:'ブッキング窓口',en:'BOOKING',open:false,ids:['a-bookingAgency','a-bookingUrl','a-bookingTerritory','a-bookingAsiaAgency','a-bookingAsiaUrl','a-bookingAsiaTerritory','a-bookingChecked']},
    {id:'artist-seo',title:'公開設定・SEO',en:'PUBLISHING & SEO',open:false,ids:[]}
  ],
  displayOrder:{
    'artist-basics':['a-name','a-nameEn','a-id','a-genre'],
    'artist-base':['a-city','a-country','a-venueIds-picker'],
    'artist-photo':['a-image','a-imageUrl','a-imagePosition'],
    'artist-bio':['a-bio','a-bioEn'],
    'artist-links':['a-instagram','a-soundcloud','a-bandcamp','a-website'],
    'artist-booking':['a-bookingAgency','a-bookingUrl','a-bookingTerritory','a-bookingAsiaAgency','a-bookingAsiaUrl','a-bookingAsiaTerritory','a-bookingChecked']
  },
  fullIds:['a-venueIds-picker','a-imageUrl','a-imagePosition','a-bio','a-bioEn'],
  movePlainTo:'artist-photo', movePlainClass:'upload-fallback', movePlainFirst:true
};

const EVENT_FORM_SPEC={
  formId:'form-event', prefix:'e', descField:'desc', sectionClass:'cms-form-section', bodyClass:'cms-section-grid',
  statusField:'e-status', statusSummaryId:'event-status-summary',
  labelMap:{
    'e-name':['イベント名','Name','required'], 'e-nameEn':['英語名','Name (EN)'],
    'e-date':['日付','Date'], 'e-time':['時間','Time','','例: 23:00 - 05:00'],
    'e-venue':['会場','Venue'], 'e-city':['都市','City'], 'e-lineupInput':['出演者','Lineup'],
    'e-desc':['紹介文','Description'], 'e-link':['リンク','Link']
  },
  sections:[
    {id:'event-basics',title:'基本情報',en:'BASICS',open:true,ids:['e-name','e-nameEn','e-date','e-time']},
    {id:'event-venue',title:'会場',en:'VENUE',open:true,ids:['e-venue','e-city']},
    {id:'event-lineup',title:'出演者',en:'LINEUP',open:true,ids:['e-lineupInput','e-autocomplete','e-lineupTags']},
    {id:'event-description',title:'紹介文',en:'DESCRIPTION',open:true,ids:['e-desc','e-descEn']},
    {id:'event-links',title:'リンク',en:'LINKS',open:true,ids:['e-link']},
    {id:'event-seo',title:'公開設定・SEO',en:'PUBLISHING & SEO',open:false,ids:[]}
  ],
  displayOrder:{
    'event-basics':['e-name','e-nameEn','e-date','e-time'], 'event-venue':['e-venue','e-city'],
    'event-lineup':['e-lineupInput','e-autocomplete','e-lineupTags'], 'event-description':['e-desc','e-descEn'],
    'event-links':['e-link']
  },
  fullIds:['e-lineupInput','e-desc','e-descEn']
};

const AUTHOR_FORM_SPEC={
  formId:'form-author', prefix:'au', descField:'bio', sectionClass:'cms-form-section', bodyClass:'cms-section-grid',
  labelMap:{
    'au-name':['名前','Name','required'], 'au-id':['ID','ID','required'], 'au-image':['画像','Image (URL)'],
    'au-bio':['プロフィール','Bio'], 'au-instagram':['Instagram','Instagram'],
    'au-twitter':['X (Twitter)','X (Twitter)'], 'au-website':['公式サイト','Website']
  },
  sections:[
    {id:'author-basics',title:'基本情報',en:'BASICS',open:true,ids:['au-name','au-id']},
    {id:'author-photo',title:'写真',en:'PHOTO',open:true,ids:['au-image']},
    {id:'author-bio',title:'プロフィール',en:'BIO',open:true,ids:['au-bio']},
    {id:'author-links',title:'リンク・SNS',en:'LINKS',open:true,ids:['au-instagram','au-twitter','au-website']}
  ],
  displayOrder:{
    'author-basics':['au-name','au-id'], 'author-photo':['au-image'], 'author-bio':['au-bio'],
    'author-links':['au-instagram','au-twitter','au-website']
  },
  fullIds:['au-image','au-bio']
};

const ARTICLE_FORM_SPEC={
  formId:'form-article', prefix:'ar', descField:'excerpt', sectionClass:'cms-form-section', bodyClass:'cms-section-grid',
  statusField:'ar-status', statusSummaryId:'article-status-summary', statusSummarySectionId:'article-publishing',
  labelMap:{
    'ar-id':['ID（URL slug）','URL slug','required'], 'ar-title':['タイトル','Title','required'],
    'ar-category':['カテゴリ','Category'], 'ar-date':['公開日','Date'], 'ar-updatedAt':['更新日','Updated'],
    'ar-author':['書き手','Author'], 'ar-image':['画像パス（自動）','Image path (auto)'],
    'ar-imageUrl':['URL から取り込み','Import from URL'], 'ar-cardRatio':['TOP画像の比率','Card ratio'],
    'ar-heroRatio':['詳細ページ画像の比率','Hero ratio'], 'ar-excerpt':['要約','Excerpt'],
    'ar-body-editor':['本文','Body'], 'ar-featured':['おすすめ','Featured'], 'ar-status':['公開状態','Status'],
    'ar-publishAt':['予約公開','Publish at'], 'ar-readTime':['読了時間','Read time'], 'ar-views':['閲覧数','Views'],
    'ar-tags':['タグ','Tags'], 'ar-festivalId-picker':['関連フェス','Related festivals'],
    'ar-artistIds-picker':['関連アーティスト','Related artists'], 'ar-venueIds-picker':['関連会場','Related venues']
  },
  sections:[
    {id:'article-quick-news',title:'速報を作る',en:'QUICK NEWS',open:false,ids:['news-flash-panel-wrap']},
    {id:'article-basics',title:'基本情報',en:'BASICS',open:true,ids:['ar-title','ar-id','ar-category','ar-date','ar-author','ar-authorId','ar-updatedAt']},
    {id:'article-content',title:'要約・本文',en:'CONTENT',open:true,ids:['ar-excerpt','ar-editor-wrap','ar-body-editor','ar-body-source','ar-body']},
    {id:'article-english',title:'英語版',en:'ENGLISH',open:false, note:'/en/ ページ用。空欄なら日本語を表示',ids:['ar-title_en','ar-excerpt_en','ar-body_en']},
    {id:'article-photo',title:'写真',en:'PHOTO',open:true,ids:['ar-image','ar-imageUrl','ar-cardRatio','ar-heroRatio']},
    {id:'article-related',title:'関連付け',en:'RELATED',open:true,ids:['ar-festivalId-picker','ar-artistIds-picker','ar-venueIds-picker','ar-tags']},
    {id:'article-publishing',title:'公開設定',en:'PUBLISHING',open:true,ids:['ar-status','ar-featured','ar-publishAt','ar-readTime','ar-views']},
    {id:'article-seo',title:'SEO',en:'SEO',open:false,ids:[]},
    {id:'article-instagram',title:'Instagram 投稿',en:'INSTAGRAM',open:false,ids:['instagram-tools']}
  ],
  displayOrder:{
    'article-basics':['ar-title','ar-id','ar-category','ar-date','ar-author','ar-authorId','ar-updatedAt'],
    'article-content':['ar-excerpt','ar-editor-wrap','ar-body-editor','ar-body-source','ar-body'],
    'article-english':['ar-title_en','ar-excerpt_en','ar-body_en'],
    'article-photo':['ar-image','ar-imageUrl','ar-cardRatio','ar-heroRatio'],
    'article-related':['ar-festivalId-picker','ar-artistIds-picker','ar-venueIds-picker','ar-tags'],
    'article-publishing':['ar-status','ar-featured','ar-publishAt','ar-readTime','ar-views']
  },
  fullIds:['ar-excerpt','ar-editor-wrap','ar-imageUrl','ar-festivalId-picker','ar-artistIds-picker','ar-venueIds-picker','ar-tags'],
  movePlainTo:'article-photo', movePlainClass:'upload-fallback', movePlainFirst:true
};

function organizeForm(section,spec){
  const form=document.getElementById(spec.formId);
  if(!form || form.dataset.organized==='1') return;
  const originalChildren=[...form.children];
  const sectionNodes=new Map();
  spec.sections.forEach(s=>{
    const d=document.createElement('details'); d.id=s.id; d.className=spec.sectionClass; d.open=s.open;
    const summary=document.createElement('summary');
    const enClass=spec.sectionClass==='venue-form-section'?'venue-section-en':'cms-section-en';
    const noteClass=spec.sectionClass==='venue-form-section'?'venue-section-note':'cms-section-note';
    const statusClass=spec.sectionClass==='venue-form-section'?'venue-status-summary':'cms-status-summary';
    const hasStatusSummary = !!spec.statusSummaryId && (spec.statusSummarySectionId ? s.id===spec.statusSummarySectionId : s.id===spec.sections.at(-1).id);
    summary.innerHTML=`<span>${s.title}</span><span class="${enClass}">${s.en}</span>${s.note?`<span class="${noteClass}">${s.note}</span>`:''}${hasStatusSummary?`<span class="${statusClass}" id="${spec.statusSummaryId}"></span>`:''}`;
    const body=document.createElement('div'); body.className=spec.bodyClass;
    d.append(summary,body); form.appendChild(d); sectionNodes.set(s.id,{node:d,body});
  });
  const sectionForId=new Map();
  spec.sections.forEach(s=>s.ids.forEach(id=>sectionForId.set(id,s.id)));
  const setLabel=(group,id,labelOverride)=>{
    const text=labelOverride || spec.labelMap[id], label=group?.querySelector(':scope > label');
    if(text && label) label.innerHTML=`${text[0]} <span class="label-hint">${text[1]}</span>${text[2]?'<span class="required-mark">必須</span>':''}${text[3]?` <span class="label-hint">${text[3]}</span>`:''}`;
  };
  // 元の直下要素を一度だけ割り当てる。idの無い upload-fallback も明示的に扱う。
  originalChildren.forEach(child=>{
    if(child.id===section+'-btn-new' || child.classList.contains('cms-publishing-block')) return;
    let targetId='';
    if(child.classList.contains(spec.movePlainClass)) targetId=spec.movePlainTo;
    else if(child.classList.contains('form-group')){
      const childIds=[child.id,...[...child.querySelectorAll('[id]')].map(el=>el.id)].filter(Boolean);
      const controlId=childIds.find(id=>sectionForId.has(id));
      targetId=sectionForId.get(controlId) || '';
      if(targetId) setLabel(child,controlId);
    }
    if(!targetId){
      console.warn(`[CMS ${section} layout] 未割当の直下要素`,child);
      return;
    }
    sectionNodes.get(targetId).body.appendChild(child);
    const controlId=[child.id,...[...child.querySelectorAll('[id]')].map(el=>el.id)].filter(Boolean).find(id=>sectionForId.has(id));
    if((spec.removeFullFor||[]).includes(controlId)) child.classList.remove('full');
    if((spec.fullIds||[]).includes(controlId)) child.classList.add('full');
  });
  // 動的ブロックは外枠を捨て、項目単位で所定の区切りへ移す。
  const dynamic=originalChildren.find(child=>child.classList.contains('cms-publishing-block'));
  if(dynamic){
    const descriptionWrap=dynamic.querySelector('.venue-dynamic-description');
    const englishSection=section==='venue'
      ? descriptionWrap?.querySelector('.pub-section')
      : dynamic.querySelector('.pub-section');
    const prefix=spec.prefix;
    const descField=spec.descField;
    const nameEn=englishSection?.querySelector(`#${prefix}-nameEn`)?.closest('.form-group');
    const descEn=englishSection?.querySelector(`#${prefix}-${descField}En`)?.closest('.form-group');
    const metaEn=englishSection?.querySelector(`#${prefix}-metaDescription_en`)?.closest('.form-group');
    setLabel(nameEn,`${prefix}-nameEn`,['英語名','Name (EN)']);
    setLabel(descEn,`${prefix}-${descField}En`,[descField==='bio'?'プロフィール（英語）':'紹介文（英語）',descField==='bio'?'Bio (EN)':'Description (EN)']);
    if(section!=='festival') setLabel(metaEn,`${prefix}-metaDescription_en`,['検索結果の説明文（英語）','Meta description (EN)']);
    const nameGroup=document.getElementById(prefix+'-name')?.closest('.form-group');
    if(nameEn) nameGroup?.after(nameEn);
    const descGroup=descField==='desc'
      ? document.getElementById(prefix+'-desc')?.closest('.form-group')
      : document.getElementById(prefix+'-'+descField)?.closest('.form-group');
    if(descEn) descGroup?.after(descEn);
    const publishSection=dynamic.querySelectorAll('.pub-section')[section==='article' ? 0 : 1];
    const seo=sectionNodes.get(`${section}-seo`)?.body;
    const seoGroups=publishSection ? [...publishSection.querySelectorAll('.form-group')] : [];
    if(section==='article'){
      const basics=sectionNodes.get('article-basics')?.body;
      const publishing=sectionNodes.get('article-publishing')?.body;
      const authorId=dynamic.querySelector('#ar-authorId')?.closest('.form-group');
      const publishAt=dynamic.querySelector('#ar-publishAt')?.closest('.form-group');
      if(authorId) basics?.appendChild(authorId);
      if(publishAt) publishing?.appendChild(publishAt);
      seoGroups.filter(group=>group!==authorId && group!==publishAt).forEach(group=>seo?.appendChild(group));
    } else {
      seoGroups.forEach(group=>seo?.appendChild(group));
    }
    const metaJa=seo?.querySelector(`#${prefix}-metaDescription`)?.closest('.form-group');
    if(metaEn) metaJa?.after(metaEn);
    if(descEn) descEn.classList.add('full');
    dynamic.remove();
  }
  Object.entries(spec.displayOrder).forEach(([sectionId,ids])=>{
    const body=sectionNodes.get(sectionId)?.body;
    if(!body) return;
    ids.forEach(id=>{
      const group=document.getElementById(id)?.closest('.form-group');
      if(group && group.parentElement===body) body.appendChild(group);
    });
  });
  if(spec.movePlainFirst){
    const photo=sectionNodes.get(spec.movePlainTo)?.body;
    const upload=photo?.querySelector('.'+spec.movePlainClass);
    if(upload) photo.prepend(upload);
  }
  const status=document.getElementById(spec.statusField);
  status?.addEventListener('change',()=>updateFormStatusSummary(spec));
  updateFormStatusSummary(spec);
  const btnRow=document.getElementById(section+'-btn-new');
  if(btnRow) form.appendChild(btnRow);
  form.dataset.organized='1';
}

function updateFormStatusSummary(spec){
  const status=document.getElementById(spec.statusField);
  const summary=document.getElementById(spec.statusSummaryId);
  if(summary) summary.textContent=status ? (status.selectedOptions?.[0]?.textContent || status.value || '') : '';
}

function openFormSectionForField(fieldId){
  const field=document.getElementById(fieldId);
  const section=field?.closest('.cms-form-section, .venue-form-section');
  if(section) section.open=true;
}

function organizeVenueForm(){ organizeForm('venue',VENUE_FORM_SPEC); }
function organizeFestivalForm(){ organizeForm('festival',FESTIVAL_FORM_SPEC); }
function organizeArtistForm(){ organizeForm('artist',ARTIST_FORM_SPEC); }
function organizeEventForm(){ organizeForm('event',EVENT_FORM_SPEC); }
function organizeArticleForm(){ organizeForm('article',ARTICLE_FORM_SPEC); }
function organizeAuthorForm(){ organizeForm('author',AUTHOR_FORM_SPEC); }
function updateVenueStatusSummary(){ updateFormStatusSummary(VENUE_FORM_SPEC); }
function openVenueFormSectionForField(fieldId){ openFormSectionForField(fieldId); }

function loadAuthorsForDropdown(){
  fetch(GAS_URL+'?action=get_sheet&sheet=AUTHORS')
    .then(r=>r.json()).then(d=>{
      if(d.status==='ok' && d.rows){
        AUTHOR_DB = d.rows.filter(a=>a && (a.name||a.id));
        const sel = document.getElementById('ar-authorId');
        if(sel){
          sel.innerHTML = '<option value="">— None —</option>' +
            d.rows.map(a => `<option value="${esc(a.id)}">${esc(a.name||a.id)}</option>`).join('');
        }
      }
    }).catch(()=>{});
}

/* ==============================================================
   AUTHOR オートコンプリート

   Author は自由入力なので、同じ人が「TECHNO JAPAN」「Techno Japan」と
   表記ゆれしたまま溜まっていく。記事一覧やアーティクル詳細では
   そのまま表示されるので、ゆれると別人に見える。

   候補の出どころは2つ:
     1. AUTHORS シートに登録された執筆者（正式）
     2. これまでの記事で実際に使われた author 名（既存の表記に揃えるため）

   入力値は候補に強制しない。クリックしたときだけ置き換える
   （アーティストの候補と同じ方針。AUDIT §9-52）。
   ============================================================== */
let AUTHOR_DB = [];

function authorDisplayName(name){
  const raw = String(name||'').trim();
  return !raw || /TECHNO JAPAN/i.test(raw) ? 'TECHNO JAPAN 編集部' : raw;
}

function authorCandidates(query){
  const seen = new Map();
  const add = (name, id, reason) => {
    const key = authorDisplayName(name);
    if(!key || seen.has(key.toLowerCase())) return;
    seen.set(key.toLowerCase(), {name:key, id:id||'', reason});
  };
  AUTHOR_DB.forEach(a => add(a.name||a.id, a.id, 'AUTHORS 登録'));
  // 既存記事で使われている表記。listCache は loadList が貯めた行データ。
  const rows = (typeof listCache!=='undefined' && listCache.article) || [];
  rows.forEach(r => add(r.author, '', '過去の記事'));

  const q = String(query||'').trim().toLowerCase();
  const all = [...seen.values()];
  if(!q) return all.slice(0, 8);
  const starts = all.filter(a => a.name.toLowerCase().startsWith(q));
  const includes = all.filter(a => !a.name.toLowerCase().startsWith(q) && a.name.toLowerCase().includes(q));
  return starts.concat(includes).slice(0, 8);
}

function filterAuthors(inputId, listId, showAll){
  const input = document.getElementById(inputId);
  const list = document.getElementById(listId);
  if(!input || !list) return;
  acHighlight = -1;
  const val = input.value.trim();
  // 入力済みの値とぴったり同じ候補しか無いなら出す意味がない。
  const matches = authorCandidates(showAll ? '' : val)
    .filter(a => !val || a.name.toLowerCase() !== authorDisplayName(val).toLowerCase());
  // 閉じるときは中身も消す。残しておくと、次に開いた瞬間に
  // 古い候補が一瞬見える（描画前に show が付くため）。
  if(!matches.length){ list.innerHTML = ''; list.classList.remove('show'); return; }
  list.innerHTML = matches.map(a =>
    '<div class="autocomplete-item" role="button" tabindex="0" onclick="adoptAuthor(\''+inputId+'\',\''+listId+'\',this.dataset.name)" data-name="'+esc(a.name)+'">'
    + '<strong>'+esc(a.name)+'</strong> <span style="opacity:.5;font-size:.8em">'+esc(a.reason)+(a.id?' · '+esc(a.id):'')+'</span></div>'
  ).join('');
  list.classList.add('show');
}

function adoptAuthor(inputId, listId, name){
  const input = document.getElementById(inputId);
  if(input){ input.value = name; markFormDirty(); }
  const list = document.getElementById(listId);
  if(list) list.classList.remove('show');
}

function authorAcKeydown(e, listId){
  const list = document.getElementById(listId);
  if(!list) return;
  const items = list.querySelectorAll('.autocomplete-item');
  if(e.key === 'Escape'){ list.classList.remove('show'); return; }
  if(!items.length) return;
  if(e.key === 'ArrowDown'){ e.preventDefault(); acHighlight = Math.min(acHighlight+1, items.length-1); }
  else if(e.key === 'ArrowUp'){ e.preventDefault(); acHighlight = Math.max(acHighlight-1, 0); }
  else if(e.key === 'Enter' && acHighlight >= 0){ e.preventDefault(); items[acHighlight].click(); return; }
  else return;
  items.forEach((it,i) => it.classList.toggle('highlight', i === acHighlight));
}

/* ==============================================================
   NAVIGATION
   ============================================================== */
function switchSection(name, btn) {
  if (name !== 'world' && window.guardCmsWorldLeave?.(() => switchSection(name, btn))) return;
  document.querySelectorAll('.section').forEach(s => s.classList.remove('active'));
  document.getElementById('sec-' + name).classList.add('active');
  document.querySelectorAll('.sidebar nav button').forEach(b => b.classList.remove('active'));
  if (btn) btn.classList.add('active');
  if (name === 'world') window.openCmsWorld?.();
  setCmsMobileTitle_(btn || document.querySelector('.sidebar nav button.active'));
}

function setCmsMobileTitle_(btn) {
  const title = document.getElementById('cms-mobile-title');
  const label = btn?.querySelector('.lbl-ja');
  if (title && label) title.textContent = label.textContent.trim();
}

function setCmsMenuOpen_(open, {restoreFocus = false} = {}) {
  const body = document.body;
  const toggle = document.querySelector('.cms-menu-toggle');
  const backdrop = document.querySelector('.cms-menu-backdrop');
  const wasOpen = body.classList.contains('cms-menu-open');
  body.classList.toggle('cms-menu-open', open);
  if (toggle) toggle.setAttribute('aria-expanded', String(open));
  if (backdrop) backdrop.hidden = !open;
  if (open) {
    document.querySelector('.sidebar nav button.active')?.focus({preventScroll:true});
  } else if (wasOpen && restoreFocus) {
    toggle?.focus();
  }
}

function initCmsMobileMenu_() {
  const toggle = document.querySelector('.cms-menu-toggle');
  const sidebar = document.getElementById('cms-sidebar');
  const backdrop = document.querySelector('.cms-menu-backdrop');
  const media = window.matchMedia('(max-width:768px)');
  if (!toggle || !sidebar || !backdrop) return;
  toggle.addEventListener('click', () => setCmsMenuOpen_(!document.body.classList.contains('cms-menu-open')));
  backdrop.addEventListener('click', () => setCmsMenuOpen_(false));
  sidebar.addEventListener('click', e => {
    if (media.matches && e.target.closest('button,a')) setCmsMenuOpen_(false);
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && document.body.classList.contains('cms-menu-open')) setCmsMenuOpen_(false, {restoreFocus:true});
  });
  media.addEventListener?.('change', e => { if (!e.matches) setCmsMenuOpen_(false); });
  setCmsMobileTitle_(sidebar.querySelector('nav button.active'));
}
function switchTab(section, tab, opts) {
  const parent = document.getElementById('sec-' + section);
  // NEWタブクリック時、編集モード中ならキャンセルしてフォームリセット
  // （editRow経由のプログラム遷移では opts.fromEdit=true でスキップ）
  if (tab === 'form' && !(opts && opts.fromEdit) && editState && editState[section]) {
    cancelEdit(section);
  }
  // 新規記事フォームを開いた時に下書きがあれば復元提案
  if (tab === 'form' && section === 'article' && !(opts && opts.fromEdit) && !(editState && editState.article)) {
    setTimeout(tryRecoverArticleDraft, 100);
    // DATE 未入力のまま公開すると記事詳細が開けないため、今日の日付をプリフィル
    const dEl = document.getElementById('ar-date');
    if (dEl && !dEl.value) dEl.value = fmtDate(new Date());

  }
  parent.querySelectorAll('.tab-bar button').forEach((b, i) => {
    b.classList.toggle('active', (tab === 'list' && i === 0) || (tab === 'form' && i === 1));
  });
  parent.querySelectorAll('.tab-content').forEach(t => t.classList.remove('active'));
  document.getElementById(section + '-tab-' + tab).classList.add('active');
}

/* ==============================================================
   GENRE CHIPS
   ============================================================== */
function initGenreChips(id) {
  const c = document.getElementById(id);
  GENRES.forEach(g => {
    const chip = document.createElement('div');
    chip.className = 'chip'; chip.textContent = g; chip.dataset.genre = g;
    chip.onclick = () => { chip.classList.toggle('selected'); setTimeout(refreshDetailPreviewSafely_,0); };
    c.appendChild(chip);
  });
}
function getSelectedGenres(id) { return [...document.querySelectorAll('#'+id+' .chip.selected')].map(c => c.dataset.genre); }
function parseGenreValues(value) {
  return String(value || '').split(/[,·、]/).map(s => s.trim()).filter(Boolean);
}
function setSelectedGenres(id, genres) {
  const values = new Set((genres || []).map(s => String(s).trim().toUpperCase()).filter(Boolean));
  document.querySelectorAll('#'+id+' .chip').forEach(c => c.classList.toggle('selected', values.has(String(c.dataset.genre).trim().toUpperCase())));
}
const VENUE_FEATURES = ['after-hours','daytime','vinyl','outdoor','rooftop','listening','no-cover','cash-only','cashless-only','id-required','no-photo','smoking','no-reentry'];
function initFeatureChips(id) {
  const c = document.getElementById(id);
  if (!c) return;
  VENUE_FEATURES.forEach(feature => {
    const chip = document.createElement('div');
    chip.className = 'chip'; chip.textContent = feature; chip.dataset.feature = feature;
    chip.setAttribute('role','checkbox'); chip.setAttribute('aria-checked','false'); chip.tabIndex = 0;
    chip.onclick = () => { chip.classList.toggle('selected'); chip.setAttribute('aria-checked', chip.classList.contains('selected') ? 'true' : 'false'); setTimeout(refreshDetailPreviewSafely_,0); };
    c.appendChild(chip);
  });
}
function getSelectedFeatures(id) { return [...document.querySelectorAll('#'+id+' .chip.selected')].map(c => c.dataset.feature); }
function setSelectedFeatures(id, features) {
  const values = new Set((features || []).map(s => String(s).trim()).filter(Boolean));
  document.querySelectorAll('#'+id+' .chip').forEach(c => {
    const selected = values.has(c.dataset.feature);
    c.classList.toggle('selected', selected); c.setAttribute('aria-checked', selected ? 'true' : 'false');
  });
}
function updateVenueSubtypeVisibility() {
  const wrap = document.getElementById('v-subtype-wrap');
  const select = document.getElementById('v-subtype');
  const isBar = document.getElementById('v-type')?.value === 'bar';
  if (wrap) wrap.hidden = !isBar;
  if (select && !isBar) select.value = '';
}

/* ==============================================================
   GRADIENT PRESETS
   ============================================================== */
function initGradientPresets() {
  const c = document.getElementById('f-gradientPresets');
  GRADIENT_PRESETS.forEach(p => {
    const s = document.createElement('div');
    s.className = 'gradient-swatch'; s.style.background = p.val; s.title = p.label;
    s.onclick = () => {
      c.querySelectorAll('.gradient-swatch').forEach(x => x.classList.remove('selected'));
      s.classList.add('selected');
      document.getElementById('f-heroGradient').value = p.val;
      updateGradientPreview(p.val);
    };
    c.appendChild(s);
  });
}

function updateGradientPreview(val){
  const el=document.getElementById('gradient-preview');
  if(val&&val.includes('gradient')){el.style.display='block';el.style.background=val;}
  else{el.style.display='none';}
}

/* ==============================================================
   LIVE PREVIEW
   ============================================================== */
function openPreview(section){
  if(section==='festival') {
    document.getElementById('preview-overlay').classList.add('show');
    document.body.style.overflow='hidden';
    openDetailTemplatePreview_('festival');
    return;
  }
  if(section==='venue') {
    document.getElementById('preview-overlay').classList.add('show');
    document.body.style.overflow='hidden';
    openDetailTemplatePreview_('venue');
    return;
  }
  else if(section==='artist') {
    document.getElementById('preview-overlay').classList.add('show');
    document.body.style.overflow='hidden';
    openArtistTemplatePreview();
    return;
  }
  document.getElementById('preview-overlay').classList.add('show');
  document.body.style.overflow='hidden';
}

function renderVenuePreview(){
  const g=id=>(document.getElementById(id)?.value||'').trim();
  const name=g('v-name')||'VENUE NAME';
  const city=g('v-city');
  const area=g('v-area');
  const type=g('v-type');
  const subtype=g('v-subtype');
  const hours=g('v-hours');
  const charge=g('v-charge');
  const desc=g('v-desc');
  const url=g('v-url');
  const instagram=g('v-instagram');
  const address=g('v-address');
  const capacity=g('v-capacity');
  const imagePath=g('v-image');
  const imageUrl=g('v-imageUrl');
  const pvImg=document.querySelector('#preview-v-image img');
  const imgSrc=resolveImgSrc(imagePath,imageUrl,pvImg);
  const genres=Array.from(document.querySelectorAll('#v-genre .chip.selected')).map(c=>c.textContent.trim());
  const features=getSelectedFeatures('v-features');
  const gallery=getGalleryPaths();
  const tagsHtml=genres.map(g=>`<span class="pv-tag">${esc(g)}</span>`).join('');
  const featuresHtml=features.map(f=>`<span class="pv-tag">${esc(f)}</span>`).join('');
  const safeWebsite=cmsSafeUrl(url);
  const safeInstagram=cmsSafeUrl(instagram);
  const linksHtml=[
    safeWebsite?`<a href="${esc(safeWebsite)}" class="pv-link" target="_blank" rel="noopener noreferrer">OFFICIAL SITE →</a>`:'',
    safeInstagram?`<a href="${esc(safeInstagram)}" class="pv-link" target="_blank" rel="noopener noreferrer">INSTAGRAM →</a>`:''
  ].join('');
  document.getElementById('preview-content').innerHTML=`
    <div class="pv-hero">
      <div class="pv-hero-image" style="background:linear-gradient(135deg,#1a1a1a 0%,#2a2a2a 100%);${pvHeroStyle('v')}">${imgSrc?`<img src="${esc(imgSrc)}" onerror="this.style.display='none'">`:''}</div>
      <div class="pv-hero-info">
        <div class="pv-date">${esc([city,area].filter(Boolean).join(' · '))}</div>
        <div class="pv-name">${esc(name)}</div>
        <div class="pv-location">${esc(type||'')}${subtype?' · '+esc(subtype):''}${capacity?' · CAPACITY '+esc(capacity):''}</div>
        ${(hours||charge)?`<div class="pv-location">${esc([hours,charge].filter(Boolean).join(' · '))}</div>`:''}
        ${tagsHtml?'<div class="pv-tags">'+tagsHtml+'</div>':''}
        ${featuresHtml?'<div class="pv-tags">'+featuresHtml+'</div>':''}
        ${desc?'<div class="pv-desc">'+esc(desc)+'</div>':'<div class="pv-empty" style="margin-bottom:28px">No description</div>'}
        ${address?'<div class="pv-location" style="margin-bottom:16px">📍 '+esc(address)+'</div>':''}
        ${gallery.length?'<div class="pv-tags">'+gallery.map((p,i)=>'<span class="pv-tag">PHOTO '+(i+2)+'</span>').join('')+'</div>':''}
        <div class="pv-links">${linksHtml}</div>
      </div>
    </div>
  `;
}

function renderArtistPreview(){
  detailPreviewKindLabel_('artist');
  const g=id=>(document.getElementById(id)?.value||'').trim();
  const name=g('a-name')||'ARTIST NAME';
  const city=g('a-city');
  const country=g('a-country');
  const genre=g('a-genre');
  const bio=g('a-bio');
  const instagram=g('a-instagram');
  const soundcloud=g('a-soundcloud');
  const bandcamp=g('a-bandcamp');
  const website=g('a-website');
  const imagePath=g('a-image');
  const imageUrl=g('a-imageUrl');
  const pvImg=document.querySelector('#preview-a-image img');
  const imgSrc=resolveImgSrc(imagePath,imageUrl,pvImg);
  const safeWebsite=cmsSafeUrl(website);
  const safeInstagram=cmsSafeUrl(instagram);
  const safeSoundcloud=cmsSafeUrl(soundcloud);
  const safeBandcamp=cmsSafeUrl(bandcamp);
  const linksHtml=[
    safeWebsite?`<a href="${esc(safeWebsite)}" class="pv-link" target="_blank" rel="noopener noreferrer">WEBSITE →</a>`:'',
    safeInstagram?`<a href="${esc(safeInstagram)}" class="pv-link" target="_blank" rel="noopener noreferrer">INSTAGRAM →</a>`:'',
    safeSoundcloud?`<a href="${esc(safeSoundcloud)}" class="pv-link" target="_blank" rel="noopener noreferrer">SOUNDCLOUD →</a>`:'',
    safeBandcamp?`<a href="${esc(safeBandcamp)}" class="pv-link" target="_blank" rel="noopener noreferrer">BANDCAMP →</a>`:''
  ].filter(Boolean).join('');
  document.getElementById('preview-content').innerHTML=`
    <div class="artist-preview-template-note">本番テンプレートを読めなかったため簡易表示</div>
    <div class="pv-hero">
      <div class="pv-hero-image" style="background:linear-gradient(135deg,#1a1a1a 0%,#2a2a2a 100%);${pvHeroStyle('a')}">${imgSrc?`<img src="${esc(imgSrc)}" onerror="this.style.display='none'">`:''}</div>
      <div class="pv-hero-info">
        <div class="pv-date">${esc([city,country].filter(Boolean).join(' · '))}</div>
        <div class="pv-name">${esc(name)}</div>
        ${genre?'<div class="pv-tags">'+genre.split(/[\/·,、・]+/).map(value=>String(value).trim()).filter(Boolean).map(value=>'<span class="pv-tag">'+esc(value)+'</span>').join('')+'</div>':''}
        ${bio?'<div class="pv-desc">'+esc(bio)+'</div>':'<div class="pv-empty" style="margin-bottom:28px">No bio</div>'}
        <div class="pv-links">${linksHtml}</div>
      </div>
    </div>
  `;
}

let detailPreviewTemplateDoc = null;
let detailPreviewTemplateKind = '';
let detailPreviewTemplateId = '';
let detailPreviewTemplateSameItem = false;

function detailPreviewValue_(id){ return (document.getElementById(id)?.value || '').trim(); }
function detailPreviewImage_(pathId, urlId, previewId){
  return resolveImgSrc(detailPreviewValue_(pathId), detailPreviewValue_(urlId), document.querySelector(`#${previewId} img`));
}
function detailPreviewBilingualBody_(ja, en, extraClass, chips=false){
  const jaT=String(ja||'').trim(), enT=String(en||'').trim();
  if(!jaT && !enT) return '';
  if(jaT && enT) return `<div class="detail-body bilingual ${esc(extraClass)}"><div class="lang-toggle" role="group" aria-label="説明文の言語"><button type="button" class="lang-btn${chips?' chip':''} is-active" data-lang="ja" lang="ja" aria-label="日本語" aria-pressed="true">JA</button><button type="button" class="lang-btn${chips?' chip':''}" data-lang="en" lang="en" aria-label="English" aria-pressed="false">EN</button></div><div class="lang-body" data-lang="ja" lang="ja"><p>${esc(jaT)}</p></div><div class="lang-body" data-lang="en" lang="en" hidden><p>${esc(enT)}</p></div></div>`;
  return `<div class="detail-body ${esc(extraClass)}"><p lang="${jaT?'ja':'en'}">${esc(jaT||enT)}</p></div>`;
}
function detailPreviewGenreValues_(id){ return [...document.querySelectorAll(`#${id} .chip.selected`)].map(c=>String(c.textContent||'').trim()).filter(Boolean); }
function detailPreviewDate_(start,end){
  if(!start) return '';
  const a=start.split('-').map(Number), b=(end||start).split('-').map(Number);
  if(!a[0] || !a[1] || !a[2]) return '';
  if(!end || start===end) return `${a[1]}.${a[2]}`;
  return a[1]===b[1] ? `${a[1]}.${a[2]}–${b[2]}` : `${a[1]}.${a[2]}–${b[1]}.${b[2]}`;
}
function detailPreviewSafeLink_(url,label,className='btn2',aria=''){
  const safe=cmsSafeUrl(url); return safe ? `<a class="${className}" href="${esc(safe)}" target="_blank" rel="noopener"${aria?` aria-label="${esc(aria)}"`:''}>${esc(label)} ↗</a>` : '';
}
function cmsFestivalEditionDate_(edition){ const p=String(edition?.date||'').split('/').map(s=>s.trim()).filter(Boolean); return {start:p[0]||'',end:p[1]||p[0]||''}; }
function cmsFestivalEditionStart_(edition){ return cmsFestivalEditionDate_(edition).start; }
function cmsFestivalEditionEnd_(edition){ return cmsFestivalEditionDate_(edition).end; }
function cmsFestivalTodayJst_(){ return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Tokyo'}).format(new Date()); }
function cmsFestivalEditionsSorted_(){ return [...editions].sort((a,b)=>{ const ap=editionKeyParts(a?.year),bp=editionKeyParts(b?.year); return bp.year-ap.year||bp.seq-ap.seq||cmsFestivalEditionStart_(b).localeCompare(cmsFestivalEditionStart_(a)); }); }
function cmsFestivalCurrentEdition_(){ const today=cmsFestivalTodayJst_(); return cmsFestivalEditionsSorted_().find(ed=>/^\d{4}-\d{2}-\d{2}$/.test(cmsFestivalEditionEnd_(ed))&&cmsFestivalEditionEnd_(ed)>=today)||cmsFestivalEditionsSorted_()[0]||null; }
function cmsFestivalEnded_(){ const rows=[...editions],today=cmsFestivalTodayJst_(),latest=rows.slice().sort((a,b)=>cmsFestivalEditionStart_(b).localeCompare(cmsFestivalEditionStart_(a)))[0]; if(!latest||!/^\d{4}-\d{2}-\d{2}$/.test(cmsFestivalEditionEnd_(latest))) return false; return cmsFestivalEditionEnd_(latest)<today&&!rows.some(ed=>/^\d{4}-\d{2}-\d{2}$/.test(cmsFestivalEditionStart_(ed))&&cmsFestivalEditionStart_(ed)>=today); }
function cmsFestivalFlyer_(edition){
  const commonRaw=detailPreviewValue_('f-flyer'), common=detailPreviewImage_('f-flyer','f-flyerUrl','preview-f-flyer'), own=String(edition?.flyer||'').trim();
  if(own) return {src:own,edition:edition?.year||''};
  if(!common) return {src:'',edition:''};
  const sameFile=(left,right)=>{ const normalize=value=>String(value||'').trim().replace(/^https?:\/\/[^/]+/i,'').replace(/^\/+/,''); const a=normalize(left),b=normalize(right),stem=value=>value.replace(/\.[^/.]+$/,'').toLowerCase(); return !!a&&!!b&&(a===b||stem(a)===stem(b)); };
  const ownedByOther=commonRaw&&cmsFestivalEditionsSorted_().some(other=>other!==edition&&String(other?.flyer||'').trim()&&sameFile(commonRaw,other.flyer));
  return ownedByOther?{src:'',edition:''}:{src:common,edition:''};
}
function cmsFestivalGenreValues_(){
  const selected=detailPreviewGenreValues_('f-genre'), original=detailPreviewTemplateSameItem&&String(editState?.festival?.id||'')===detailPreviewValue_('f-id')?(Array.isArray(editState.festival.genre)?editState.festival.genre:parseGenreValues(editState.festival.genre)):[], key=v=>String(v||'').trim().toUpperCase(), out=[],seen=new Set();
  [...original,...selected].forEach(v=>{ const k=key(v); if(k&&selected.some(s=>key(s)===k)&&!seen.has(k)){seen.add(k);out.push(String(v).trim());} }); return out;
}
/* build-detail-pages.mjs の PLACE_JA と同一に保つ。会場プレビューも本番と
   同じ日本語の地名を表示するため、表を複製している。 */
const CMS_PLACE_JA={
  hokkaido:'北海道',aomori:'青森',iwate:'岩手',miyagi:'宮城',akita:'秋田',yamagata:'山形',fukushima:'福島',
  ibaraki:'茨城',tochigi:'栃木',gunma:'群馬',saitama:'埼玉',chiba:'千葉',tokyo:'東京',kanagawa:'神奈川',
  niigata:'新潟',toyama:'富山',ishikawa:'石川',fukui:'福井',yamanashi:'山梨',nagano:'長野',gifu:'岐阜',
  shizuoka:'静岡',aichi:'愛知',mie:'三重',shiga:'滋賀',kyoto:'京都',osaka:'大阪',hyogo:'兵庫',nara:'奈良',
  wakayama:'和歌山',tottori:'鳥取',shimane:'島根',okayama:'岡山',hiroshima:'広島',yamaguchi:'山口',
  tokushima:'徳島',kagawa:'香川',ehime:'愛媛',kochi:'高知',fukuoka:'福岡',saga:'佐賀',nagasaki:'長崎',
  kumamoto:'熊本',oita:'大分',miyazaki:'宮崎',kagoshima:'鹿児島',okinawa:'沖縄',
  kanto:'関東',hakuba:'白馬',kawasaki:'川崎',sapporo:'札幌',nagoya:'名古屋',kobe:'神戸',yokohama:'横浜',
  shibuya:'渋谷',ebisu:'恵比寿',daikanyama:'代官山',nakameguro:'中目黒',omotesando:'表参道',jingumae:'神宮前',
  hatagaya:'幡ヶ谷',shinsaibashi:'心斎橋',umeda:'梅田',kitahama:'北浜','jingu-marutamachi':'神宮丸太町'
};
const CMS_VENUE_PRACTICAL_FEATURES={
  'cash-only':['現金のみ','CASH ONLY'],'cashless-only':['キャッシュレスのみ','CASHLESS ONLY'],
  'id-required':['要ID','ID REQUIRED'],'no-photo':['撮影禁止','NO PHOTOS'],
  smoking:['喫煙可','SMOKING'],'no-reentry':['再入場不可','NO RE-ENTRY']
};
const CMS_VENUE_FEATURE_LABELS={'after-hours':'After-hours',daytime:'Daytime',vinyl:'Vinyl',outdoor:'Outdoor',rooftop:'Rooftop',listening:'Listening','no-cover':'No cover'};
const DETAIL_SPEC_LABELS_JA={heading:'基本スペック',venueArea:'エリア',venueAddress:'住所',venueAccess:'アクセス',venueHours:'営業時間',venueCharge:'料金',venueType:'タイプ',festivalDate:'開催日',festivalVenue:'会場',festivalLocation:'所在地',festivalTickets:'チケット',festivalOfficial:'公式サイト'};
const VENUE_TYPE_LABELS_JA={bar:'バー',livehouse:'ライブハウス',club:'クラブ'};
function cmsVenueTypeLabel_(type){ return VENUE_TYPE_LABELS_JA[String(type||'').trim().toLowerCase()]||VENUE_TYPE_LABELS_JA.club; }
function cmsPlaceJa_(value){ const raw=String(value||'').trim(); return CMS_PLACE_JA[raw.toLowerCase()]||raw; }
function cmsVenueFeatures_(value){ return (Array.isArray(value)?value:String(value||'').split(/[;,]/)).map(v=>String(v).trim()).filter(Boolean); }
function cmsVenueFeatureLabel_(feature){ const key=String(feature||'').trim(); return CMS_VENUE_PRACTICAL_FEATURES[key]?.[0]||CMS_VENUE_FEATURE_LABELS[key]||key; }
function cmsVenueTitleClass_(name){ const longest=Math.max(0,...String(name||'').trim().split(/\s+/).filter(Boolean).map(word=>[...word].length)); return longest>16?' venue-title-longest':longest>8?' venue-title-long':''; }
function cmsVenueMapUrl_(){
  const lat=detailPreviewValue_('v-lat'), lng=detailPreviewValue_('v-lng'), address=detailPreviewValue_('v-address');
  const query=lat&&lng?`${lat},${lng}`:address;
  return query?`https://maps.google.com/?q=${encodeURIComponent(query)}`:'';
}
function cmsVenueInstagramHandle_(url){ const m=String(url||'').match(/instagram\.com\/([^/?#]+)/i); return m&&m[1]?'@'+m[1]:String(url||''); }
function cmsVenuePreviewNode_(doc,html){ const holder=doc.createElement('div'); holder.innerHTML=html.trim(); return holder.firstElementChild; }
function renderFestivalTemplatePreview_(){
  const doc=detailPreviewTemplateDoc;
  if(doc?.head && !doc.head.querySelector('link[data-festival-programs-css]')){ const link=doc.createElement('link'); link.rel='stylesheet'; link.href='/festival-programs.css?v=5'; link.dataset.festivalProgramsCss=''; doc.head.appendChild(link); }
  const page=doc?.querySelector('.festival-detail-page.festival-design-v2');
  const hero=page?.querySelector('.festival-detail-hero');
  if(!page || !hero) throw new Error('フェスティバルテンプレートが不正です');
  const name=detailPreviewValue_('f-name')||'FESTIVAL NAME';
  const current=cmsFestivalCurrentEdition_(), edDate=cmsFestivalEditionDate_(current);
  const start=current?edDate.start:detailPreviewValue_('f-dateStart'), end=current?edDate.end:detailPreviewValue_('f-dateEnd');
  const date=detailPreviewDate_(start,end), year=(start.match(/^\d{4}/)||['—'])[0];
  const location=current?String(current.location_ja||current.location||'').trim():detailPreviewValue_('f-location_ja')||detailPreviewValue_('f-location');
  const prefecture=cmsPlaceJa_(current?.pref||detailPreviewValue_('f-city'));
  const genres=cmsFestivalGenreValues_().join(' / ');
  const image=detailPreviewImage_('f-image','f-imageUrl','preview-f-image')||detailPreviewImage_('f-flyer','f-flyerUrl','preview-f-flyer');
  const flyerPick=cmsFestivalFlyer_(current), flyer=flyerPick.src;
  const hasGeo=!!String(current?.lat||'').trim()&&!!String(current?.lng||'').trim()&&Number.isFinite(Number(current.lat))&&Number.isFinite(Number(current.lng));
  const mapQuery=hasGeo?`${Number(current.lat)},${Number(current.lng)}`:[location,prefecture].filter(Boolean).join(' ');
  const mapUrl=mapQuery?`https://maps.google.com/?q=${encodeURIComponent(mapQuery)}`:'';
  const ended=cmsFestivalEnded_(), editionId=current?.year||'';
  const img=hero.querySelector('.detail-hero-image');
  if(img){ img.className=image?'detail-hero-image':'detail-hero-image detail-hero-gradient'; img.innerHTML=image ? `<img src="${esc(image)}" alt="${esc(name)}" fetchpriority="high" style="object-position:${esc(detailPreviewValue_('f-imagePosition')||'center')}">` : ''; img.setAttribute('aria-hidden',image?'false':'true'); }
  const title=hero.querySelector('.festival-hero-title'); if(title) title.textContent=name;
  const meta=hero.querySelector('.festival-hero-meta');
  if(meta){
    const when=window.TJFestivalPrograms.renderHeroWhen({start,end,edition:editionLabel(editionId),ended},esc);
    meta.querySelector(':scope > :nth-child(2)')?.remove();
    meta.insertAdjacentHTML('beforeend',when);
  }
  const breadcrumb=doc.querySelector('.festival-breadcrumb'); if(breadcrumb) breadcrumb.lastElementChild.textContent=name;
  page.querySelectorAll('.festival-facts').forEach(section=>{ if(section.classList.contains(['festival','specs'].join('-'))) section.remove(); });
  const factValues=[date,location,prefecture,genres];
  page.querySelectorAll('.festival-facts .fact').forEach((fact,i)=>{
    const spans=fact.querySelectorAll(':scope > span, :scope > b, :scope > a');
    if(i===0){ if(spans[1]) spans[1].textContent=factValues[i]||'—'; if(spans[2]) spans[2].textContent=year; }
    else if(spans[1]) spans[1].textContent=factValues[i]||'—';
    if(i===1){ const map=spans[2]; if(map?.tagName==='A'){ map.href=cmsSafeUrl(mapUrl); map.hidden=!mapUrl; } }
  });
  const actions=page.querySelector('.festival-actions .festival-action-buttons'); if(actions) actions.innerHTML=[detailPreviewSafeLink_(detailPreviewValue_('f-url'),'Official site','btn festival-official-link'),detailPreviewSafeLink_(current?current.ticketUrl:detailPreviewValue_('f-ticketUrl'),'Tickets','btn2 festival-ticket-link').replace(' ↗</a>','</a>'),`<button class="btn2 festival-save" type="button" data-festival-save="${esc(detailPreviewValue_('f-id'))}" aria-pressed="false">保存</button>`,detailPreviewSafeLink_(detailPreviewValue_('f-instagram'),'Instagram','btn2 festival-social-link','Instagram').replace(' ↗</a>','</a>')].filter(Boolean).join('');
  const overview=page.querySelector('.festival-overview-copy');
  if(overview){ overview.innerHTML=detailPreviewBilingualBody_(detailPreviewValue_('f-desc'),detailPreviewValue_('f-descEn'),'festival-description-inline')+(flyer?`<div class="festival-flyer-wrap"><div class="detail-flyer-col"><div class="mono red festival-overview-label">Flyer</div><div class="detail-flyer-image"><img src="${esc(flyer)}" alt="${esc(name)}${flyerPick.edition?` ${esc(editionLabel(flyerPick.edition))}`:''} Flyer" loading="lazy"></div></div></div>`:''); }
  doc.querySelectorAll('.festival-preview-template-note').forEach(el=>el.remove());
  if(!detailPreviewTemplateSameItem){
    page.querySelectorAll('.festival-facts .fact').forEach(fact=>{
      const label=fact.querySelector(':scope > .mono')?.textContent?.trim();
      if(label==='Lineup' || label==='Editions') fact.remove();
    });
    page.querySelectorAll('.festival-tab-panel:not(.festival-overview-panel),.festival-tabs,.festival-access,.festival-faq,.festival-more-festivals,.festival-related-stories-v2,.related-festivals').forEach(el=>el.remove());
    const note=doc.createElement('p'); note.className='festival-preview-template-note'; note.style.cssText='font:10px/1.5 monospace;color:#999;text-align:center;margin:32px 0 8px'; note.textContent='LINEUP・開催回・FAQ は公開時に自動で表示されます';
    (page.querySelector('.festival-content')||page).appendChild(note);
  }
  try {
    doc.querySelectorAll('[data-cms-program-preview]').forEach(el=>el.remove());
    const fp=window.TJFestivalPrograms, programs=(current?.programs||[]).map(p=>({...p,EDITION_ID:current._editionId||p.EDITION_ID}));
    const counts={}, lineups=(current?.lineup||[]).map((name,index)=>{const key=lineupArtistKey(name),occ=counts[key]||0;counts[key]=occ+1;const meta=getLineupMeta_(current,name,occ);const artist=lineupArtistByLabel(name);return {ACT_LABEL:artist?.name||name,ARTIST_ID:artist?.id||'',PROGRAM_ID:meta.PROGRAM_ID||'',STAGE:meta.STAGE||'',DAY:meta.DAY||'',START:meta.START||'',END:meta.END||'',SORT:String(index+1),STATUS:'published'};});
    if(fp){ const edition={EDITION_ID:current?._editionId||'',PROGRAM_LAYOUT:current?.programLayout||'',DATE_START:start}; const resolved=fp.resolveLayout({edition,programs,lineups});
      if(resolved.layout){ const model=fp.buildModel({layout:resolved.layout,edition,programs,lineups,lang:'ja'}); const helper={esc,lang:'ja',thumbHtml:()=>'',slotHtml:(row)=>{const a=lineupArtistByLabel(row.ACT_LABEL);return a?.id?`<a class="lineup-item" href="/artists/${esc(a.id)}.html">${esc(row.ACT_LABEL)}</a>`:`<span class="lineup-item">${esc(row.ACT_LABEL)}</span>`;},gridSlotHtml:(row)=>{const a=lineupArtistByLabel(row.ACT_LABEL);return a?.id?`<a href="/artists/${esc(a.id)}.html">${esc(row.ACT_LABEL)}</a>`:esc(row.ACT_LABEL)}};
        const content=fp.renderProgramsPanel(model,helper), lineup=fp.renderLineupGroups(model,helper), panelId=resolved.layout==='timetable'?'timetable':'programs';
        const wrap=doc.createElement('section'); wrap.dataset.cmsProgramPreview='1'; wrap.className='festival-tab-panel festival-program-section'; wrap.id=panelId; wrap.setAttribute('data-festival-panel',panelId); wrap.innerHTML=`<div class="festival-panel-heading"><h2 class="disp">${resolved.layout==='timetable'?'Timetable':'Programs'}</h2></div>${content}`;
        const overviewPanel=page.querySelector('.festival-overview-panel'); (overviewPanel||page.querySelector('.festival-content')||page).appendChild(wrap);
        const lineupPanel=page.querySelector('#lineup,[data-festival-panel="lineup"]'); if(lineupPanel){lineupPanel.querySelector('.festival-lineup-groups,.festival-lineup-filters,.festival-empty')?.remove(); const holder=doc.createElement('div'); holder.dataset.cmsProgramPreview='1'; holder.innerHTML=lineup; lineupPanel.appendChild(holder);}
        const tabs=page.querySelector('.festival-tabs'); if(tabs&&!tabs.querySelector(`[data-festival-tab="${panelId}"]`)){const b=doc.createElement('button');b.type='button';b.className='festival-tab';b.dataset.festivalTab=panelId;b.textContent=panelId==='timetable'?'Timetable':'Programs';tabs.appendChild(b);}
        const facts=page.querySelector('.festival-facts'); if(facts&&!facts.querySelector('.has-program-fact')){const fact=doc.createElement('div');fact.className='fact festival-program-fact has-program-fact';fact.innerHTML=fp.renderFactCell(model,helper);facts.querySelector('dl')?.appendChild(fact);}
      }
    }
  } catch(error) {
    const message=doc.createElement('p'); message.dataset.cmsProgramPreview='1'; message.className='festival-program-preview-error'; message.textContent='プログラムのプレビューを作れませんでした'; (page.querySelector('.festival-content')||page).appendChild(message); console.warn('[CMS program preview]',error);
  }
  const iframe=document.querySelector('.artist-preview-frame'); if(iframe) iframe.srcdoc='<!doctype html>'+doc.documentElement.outerHTML;
}
function renderVenueTemplatePreview_(){
  const doc=detailPreviewTemplateDoc, page=doc?.querySelector('.detail-page.venue-detail.venue-detail-v2');
  if(!page) throw new Error('会場テンプレートが不正です');
  const name=detailPreviewValue_('v-name')||'VENUE NAME', image=detailPreviewImage_('v-image','v-imageUrl','preview-v-image');
  const cityRaw=detailPreviewValue_('v-city'), areaRaw=detailPreviewValue_('v-area');
  const city=cmsPlaceJa_(cityRaw), areaLabel=areaRaw&&areaRaw.toLowerCase()!==cityRaw.toLowerCase()?cmsPlaceJa_(areaRaw):'';
  const areaCity=[areaLabel,city].filter(Boolean).join(' · ')||'—';
  const type=cmsVenueTypeLabel_(detailPreviewValue_('v-type')), genres=detailPreviewGenreValues_('v-genre').join(' / ');
  const galleryPaths=getGalleryPaths(), galleryPositions=getGalleryPositions();
  const position=cmsSafeObjectPosition(detailPreviewValue_('v-imagePosition'))||'center';
  const galleryImages=[2,3].map((slot,index)=>({src:resolveImgSrc(galleryPaths[index]||'',detailPreviewValue_(`v-gallery-${slot}-url`),document.querySelector(`#preview-v-gallery-${slot} img`)),position:cmsSafeObjectPosition(galleryPositions[index])||position})).filter(entry=>entry.src);
  const img=(src,loading='lazy',priority=false,imgPosition=position)=>src?`<img src="${esc(src)}" alt="${esc(name)}"${priority?' fetchpriority="high"':''}${loading==='lazy'?' loading="lazy"':''} decoding="async" style="object-position:${esc(imgPosition)}">`:'';
  const slides=[{src:image,position},...galleryImages].filter(entry=>entry.src);
  const galleryHtml=slides.length>=2
    ? `<div class="venue-gallery venue-gallery-spread${slides.length===2?' venue-gallery-pair':''}" aria-label="${esc(name)} の写真" tabindex="0"><div class="venue-gallery-main img">${img(slides[0].src,'high',true,slides[0].position)}</div>${slides.slice(1).map(entry=>`<div class="venue-gallery-small img">${img(entry.src,'lazy',false,entry.position)}</div>`).join('')}</div>`
    : `<div class="venue-gallery venue-gallery-single img">${slides[0]?img(slides[0].src,'high',true,slides[0].position):''}</div>`;
  const dotsHtml=`<div class="venue-gallery-dots" aria-hidden="true">${slides.map((_,i)=>`<span${i===0?' class="on"':''}></span>`).join('')}</div>`;
  page.querySelectorAll('.venue-gallery-dots').forEach(el=>el.remove());
  const gallery=page.querySelector('.venue-gallery');
  if(gallery){
    const galleryNode=cmsVenuePreviewNode_(doc,galleryHtml);
    gallery.replaceWith(galleryNode);
    if(slides.length>=2){ const dotsNode=cmsVenuePreviewNode_(doc,dotsHtml); galleryNode.after(dotsNode); }
  }
  const crumb=page.querySelector('.venue-breadcrumb'); if(crumb){
    const links=crumb.querySelectorAll(':scope > a');
    const cityLink=links[1];
    if(cityLink && city){ cityLink.textContent=city; cityLink.href=`/venues.html?area=${encodeURIComponent(cityRaw)}`; }
    else if(cityLink){ const separator=cityLink.nextElementSibling; cityLink.remove(); if(separator?.tagName==='SPAN') separator.remove(); }
    const nameNode=crumb.querySelector(':scope > span:last-child'); if(nameNode) nameNode.textContent=name;
  }
  const meta=page.querySelector('.venue-head-meta'); if(meta){ const spans=meta.querySelectorAll('span'); if(spans[0]) spans[0].textContent=type; if(spans[1]) spans[1].textContent=areaCity; }
  const title=page.querySelector('.venue-title'); if(title){ title.className='disp venue-title'+cmsVenueTitleClass_(name); title.textContent=name; }
  const copy=page.querySelector('.venue-head-copy'); if(copy){
    copy.querySelectorAll('.venue-kana,.venue-description,.venue-links').forEach(el=>el.remove());
    const titleNode=copy.querySelector('.venue-title'); const kana=detailPreviewValue_('v-name_kana');
    let anchor=titleNode;
    if(kana){ const kanaNode=cmsVenuePreviewNode_(doc,`<span class="mono venue-kana">${esc(kana)}</span>`); titleNode?.after(kanaNode); anchor=kanaNode; }
    const description=detailPreviewBilingualBody_(detailPreviewValue_('v-desc'),detailPreviewValue_('v-descEn'),'venue-description',true);
    const mapUrl=cmsVenueMapUrl_(), instagram=detailPreviewValue_('v-instagram');
    const instagramLink=detailPreviewSafeLink_(instagram,'Instagram','btn2',`Instagram ${cmsVenueInstagramHandle_(instagram)}`).replace('>Instagram ↗</a>','>Instagram</a>');
    const links=[detailPreviewSafeLink_(detailPreviewValue_('v-url'),'Website'),instagramLink,detailPreviewSafeLink_(mapUrl,'Google Maps')].filter(Boolean).join('');
    const nodes=[description,links?`<div class="venue-links">${links}</div>`:''];
    nodes.filter(Boolean).forEach(html=>{ const node=cmsVenuePreviewNode_(doc,html); (anchor||titleNode)?.after(node); anchor=node; });
  }
  const address=detailPreviewValue_('v-address'), access=detailPreviewValue_('v-access'), mapUrl=cmsVenueMapUrl_();
  const features=cmsVenueFeatures_(getSelectedFeatures('v-features')), practical=features.filter(f=>Object.prototype.hasOwnProperty.call(CMS_VENUE_PRACTICAL_FEATURES,f));
  const featureChips=features.map(f=>`<span class="pill">${esc(cmsVenueFeatureLabel_(f))}</span>`).join('');
  const goodToKnow=practical.map(cmsVenueFeatureLabel_);
  const goodToKnowHtml=goodToKnow.length?`<div class="venue-good-to-know"><span class="mono red">GOOD TO KNOW</span><div class="venue-good-to-know-items">${goodToKnow.map(v=>`<span>${esc(v)}</span>`).join(' · ')}</div><p>最新の情報は公式サイトでご確認ください。</p></div>`:'';
  const addressValue=address?`${esc(address)}${mapUrl?` <a class="mono venue-fact-link" href="${esc(cmsSafeUrl(mapUrl))}" target="_blank" rel="noopener">Google Maps ↗</a>`:''}`:'—';
  const venueRows=[[DETAIL_SPEC_LABELS_JA.venueArea,areaCity],[DETAIL_SPEC_LABELS_JA.venueAddress,addressValue,true],[DETAIL_SPEC_LABELS_JA.venueAccess,access],[DETAIL_SPEC_LABELS_JA.venueType,type],["ジャンル",genres],...(features.length?[["特徴",`<span class="venue-feature-list">${featureChips}</span>`,true]]:[])].filter(([,value])=>String(value||'').trim());
  const factsHtml=`<section class="venue-facts basic-specs" aria-label="${DETAIL_SPEC_LABELS_JA.heading}"><h2 class="mono red venue-facts-heading">${DETAIL_SPEC_LABELS_JA.heading}</h2><dl>${venueRows.map(([label,value,isHtml],i)=>`<div class="fact venue-fact${i===0?' venue-fact-first':''}"><dt class="mono">${label}</dt><dd>${isHtml?value:esc(value)}</dd></div>`).join('')}</dl>${goodToKnowHtml}</section>`;
  page.querySelector('.venue-facts')?.replaceWith(cmsVenuePreviewNode_(doc,factsHtml));
  doc.querySelectorAll('.venue-preview-template-note').forEach(el=>el.remove());
  if(!detailPreviewTemplateSameItem){ page.querySelectorAll('.venue-events,.venue-nearby,.venue-artists,.venue-stories,.venue-faq,.detail-last-updated').forEach(el=>el.remove()); const note=doc.createElement('p'); note.className='venue-preview-template-note'; note.style.cssText='font:10px/1.5 monospace;color:#999;text-align:center;margin:32px 0 8px'; note.textContent='イベント・周辺の会場・レジデント・関連記事・FAQ は公開時に自動で表示されます'; (page.querySelector('.venue-detail-wrap')||page).appendChild(note); }
  const iframe=document.querySelector('.artist-preview-frame'); if(iframe) iframe.srcdoc='<!doctype html>'+doc.documentElement.outerHTML;
}
function renderDetailTemplateFrame_(){ document.getElementById('preview-content').innerHTML='<iframe class="artist-preview-frame" title="Detail preview"></iframe>'; if(detailPreviewTemplateKind==='festival') renderFestivalTemplatePreview_(); else renderVenueTemplatePreview_(); }
function prepareDetailPreviewDocument_(doc){ const base=doc.createElement('base'); base.href='/'; doc.head.prepend(base); doc.querySelectorAll('script').forEach(s=>{ if(!/\/lang-toggle\.js(?:\?|$)/.test(s.getAttribute('src')||'')) s.remove(); }); doc.querySelectorAll('link[rel="canonical"],link[rel="alternate"],link[rel="manifest"],meta[name="robots"],meta[property^="og:"],script[type="application/ld+json"]').forEach(el=>el.remove()); doc.title='Detail Preview — TECHNO JAPAN'; return doc; }
async function openDetailTemplatePreview_(kind){
  document.getElementById('artist-preview-toolbar').hidden=false;
  detailPreviewKindLabel_(kind);
  if(detailPreviewTemplateDoc && detailPreviewTemplateKind===kind){ detailPreviewTemplateSameItem=detailPreviewTemplateId===detailPreviewValue_(kind==='festival'?'f-id':'v-id'); renderDetailTemplateFrame_(); return; }
  detailPreviewTemplateDoc=null; detailPreviewTemplateKind=kind; detailPreviewTemplateId='';
  const prefix=kind==='festival'?'festivals':'venues', idField=kind==='festival'?'f-id':'v-id';
  const valid=kind==='festival'?'.festival-detail-page.festival-design-v2 .festival-detail-hero':'.detail-page.venue-detail.venue-detail-v2';
  const fetchTemplate=async id=>{ const response=await fetch(`/${prefix}/${encodeURIComponent(id)}.html`,{cache:'no-store'}); if(!response.ok) throw new Error('HTTP '+response.status); const doc=prepareDetailPreviewDocument_(new DOMParser().parseFromString(await response.text(),'text/html')); if(!doc.querySelector(valid)) throw new Error('テンプレートが不正です'); return doc; };
  const editingId=detailPreviewValue_(idField);
  try{ if(editingId){ detailPreviewTemplateDoc=await fetchTemplate(editingId); detailPreviewTemplateId=editingId; } }catch(_){ }
  if(!detailPreviewTemplateDoc){ const rows=readSheetCache(kind)||[]; for(const row of rows){ if(!row?.id) continue; try{ detailPreviewTemplateDoc=await fetchTemplate(row.id); detailPreviewTemplateId=String(row.id); break; }catch(_){ } } }
  if(!detailPreviewTemplateDoc){ kind==='festival'?renderFestivalPreview():renderVenuePreview(); return; }
  detailPreviewTemplateSameItem=detailPreviewTemplateId===editingId; renderDetailTemplateFrame_();
}
function detailPreviewKindLabel_(kind){ const el=document.querySelector('#artist-preview-toolbar > span'); if(el) el.textContent=kind==='festival'?'FESTIVAL PREVIEW':kind==='artist'?'ARTIST PREVIEW':'VENUE PREVIEW'; }
function refreshDetailPreviewSafely_(){ try{ updateDetailPreviewIfOpen_(); }catch(error){ console.warn('詳細プレビューの更新に失敗しました',error); } }
function updateDetailPreviewIfOpen_(){ if(document.getElementById('preview-overlay')?.classList.contains('show') && !document.getElementById('artist-preview-toolbar')?.hidden && detailPreviewTemplateKind){ if(detailPreviewTemplateDoc){ detailPreviewTemplateSameItem=detailPreviewTemplateId===detailPreviewValue_(detailPreviewTemplateKind==='festival'?'f-id':'v-id'); detailPreviewTemplateKind==='festival'?renderFestivalTemplatePreview_():renderVenueTemplatePreview_(); } else detailPreviewTemplateKind==='festival'?renderFestivalPreview():renderVenuePreview(); } }

let artistPreviewTemplateDoc = null;
let artistPreviewTemplateId = '';
let artistPreviewTemplateSameArtist = false;

function artistPreviewValue_(id){ return (document.getElementById(id)?.value || '').trim(); }
function artistPreviewBilingualBody_(ja, en, extraClass=''){
  const jaT=String(ja||'').trim(), enT=String(en||'').trim();
  if(jaT && enT) return `<div class="detail-body bilingual${extraClass ? ` ${esc(extraClass)}` : ''}">
      <div class="lang-toggle" role="group" aria-label="説明文の言語">
        <button type="button" class="lang-btn chip is-active" data-lang="ja" lang="ja" aria-label="日本語" aria-pressed="true">JA</button>
        <button type="button" class="lang-btn chip" data-lang="en" lang="en" aria-label="English" aria-pressed="false">EN</button>
      </div>
      <div class="lang-body" data-lang="ja" lang="ja"><p>${esc(jaT)}</p></div>
      <div class="lang-body" data-lang="en" lang="en" hidden><p>${esc(enT)}</p></div>
    </div>`;
  const only=jaT||enT;
  return only ? `<div class="detail-body ${esc(extraClass)}"><p lang="${jaT?'ja':'en'}">${esc(only)}</p></div>` : '';
}
function artistPreviewGenreValues_(value){
  return (Array.isArray(value) ? value : String(value||'').split(/[\/·,、・]+/))
    .map(g=>String(g).trim()).filter(Boolean);
}
function artistPreviewGenreHtml_(value){
  return artistPreviewGenreValues_(value).map(g=>`<span class="detail-chip">${esc(g)}</span>`).join('');
}
function artistPreviewNameClass_(name){
  const words=String(name||'').trim().split(/\s+/).filter(Boolean);
  const longest=Math.max(0,...words.map(word=>[...word].length));
  if(longest>16) return ' artist-title-longest';
  if(longest>10) return ' artist-title-long';
  return '';
}
function artistPreviewImageSrc_(){
  const pvImg=document.querySelector('#preview-a-image img');
  return resolveImgSrc(artistPreviewValue_('a-image'),artistPreviewValue_('a-imageUrl'),pvImg);
}
function artistPreviewLinkHtml_(){
  return [
    ['instagram','a-instagram'],['soundcloud','a-soundcloud'],['bandcamp','a-bandcamp'],['website','a-website']
  ].map(([label,id])=>{ const value=cmsSafeUrl(artistPreviewValue_(id)); const labels={instagram:'Instagram',soundcloud:'SoundCloud',bandcamp:'Bandcamp',website:'Website'}; return value ? `<a class="btn2" href="${esc(value)}" target="_blank" rel="noopener">${esc(labels[label])} ↗</a>` : ''; }).join('');
}
function prepareArtistPreviewDocument_(doc){
  const base=doc.createElement('base'); base.href='/'; doc.head.prepend(base);
  doc.querySelectorAll('script').forEach(script=>{
    const src=script.getAttribute('src')||'';
    if(!/\/lang-toggle\.js(?:\?|$)/.test(src)) script.remove();
  });
  doc.querySelectorAll('link[rel="canonical"],link[rel="alternate"],link[rel="manifest"],meta[name="robots"],meta[property^="og:"],script[type="application/ld+json"]').forEach(el=>el.remove());
  doc.querySelector('title')?.replaceChildren(doc.createTextNode('Artist Preview — TECHNO JAPAN'));
  return doc;
}
function renderArtistTemplatePreview_(){
  const head=artistPreviewTemplateDoc?.querySelector('.detail-page.artist-detail .artist-head');
  if(!head) throw new Error('アーティストテンプレートに artist-head がありません');
  const name=artistPreviewValue_('a-name')||'ARTIST NAME';
  const image=artistPreviewImageSrc_();
  const pos=artistPreviewValue_('a-imagePosition')||'center';
  const links=artistPreviewLinkHtml_();
  const basedIn=[artistPreviewValue_('a-city'),artistPreviewValue_('a-country')].filter(Boolean).join(' · ');
  const genreLine=artistPreviewGenreValues_(artistPreviewValue_('a-genre')).join(' / ');
  const photo=head.querySelector('.artist-head-photo');
  const copy=head.querySelector('.artist-head-copy');
  if(!photo || !copy) throw new Error('アーティストテンプレートの artist-head が不正です');
  photo.innerHTML=image ? `<img src="${esc(image)}" alt="${esc(name)}" fetchpriority="high" style="object-position:${esc(pos)}">` : '';
  copy.innerHTML=`<h1 class="disp artist-title${artistPreviewNameClass_(name)}">${esc(name)}</h1>
    ${artistPreviewBilingualBody_(artistPreviewValue_('a-bio'),artistPreviewValue_('a-bioEn'),'artist-bio')}
    ${links ? `<div class="artist-links">${links}</div>` : ''}
    <div class="artist-facts facts">
      <div class="fact"><span class="mono">Based in</span><span>${esc(basedIn||'—')}</span></div>
      <div class="fact"><span class="mono">Genre</span><span>${esc(genreLine||'—')}</span></div>
    </div>`;
  const breadcrumb=artistPreviewTemplateDoc.querySelector('.artist-breadcrumb');
  const breadcrumbSpans=breadcrumb?.querySelectorAll('span');
  if(breadcrumbSpans?.length) breadcrumbSpans[breadcrumbSpans.length-1].textContent=name;
  artistPreviewTemplateDoc.querySelectorAll('.artist-preview-template-note').forEach(el=>el.remove());
  if(!artistPreviewTemplateSameArtist){
    artistPreviewTemplateDoc.querySelectorAll('.artist-appearances,.artist-related-artists,.artist-stories,.festival-faq').forEach(el=>el.remove());
    const note=artistPreviewTemplateDoc.createElement('p'); note.className='artist-preview-template-note'; note.style.cssText='font:10px/1.5 monospace;color:#999;text-align:center;margin:32px 0 8px'; note.textContent='出演情報は公開時に自動で表示されます';
    const wrap=head.closest('.artist-detail-wrap')||head.parentElement;
    wrap.insertBefore(note,wrap.querySelector('.detail-last-updated,.article-footer')||null);
  }
  const iframe=document.querySelector('.artist-preview-frame');
  if(iframe) iframe.srcdoc='<!doctype html>'+artistPreviewTemplateDoc.documentElement.outerHTML;
}
function renderArtistTemplateFrame_(){
  const host=document.getElementById('preview-content');
  host.innerHTML='<iframe class="artist-preview-frame" title="Artist preview"></iframe>';
  renderArtistTemplatePreview_();
}
async function openArtistTemplatePreview(){
  document.getElementById('artist-preview-toolbar').hidden=false;
  detailPreviewKindLabel_('artist');
  if(artistPreviewTemplateDoc){ renderArtistTemplateFrame_(); return; }
  const fetchTemplate=async id=>{
    const response=await fetch('/artists/'+encodeURIComponent(id)+'.html',{cache:'no-store'});
    if(!response.ok) throw new Error('HTTP '+response.status);
    const doc=new DOMParser().parseFromString(await response.text(),'text/html');
    if(!doc.querySelector('.detail-page.artist-detail .artist-head')) throw new Error('テンプレートが不正です');
    return prepareArtistPreviewDocument_(doc);
  };
  const editingId=artistPreviewValue_('a-id');
  try { if(editingId) { artistPreviewTemplateDoc=await fetchTemplate(editingId); artistPreviewTemplateId=editingId; artistPreviewTemplateSameArtist=true; } } catch(_) {}
  if(!artistPreviewTemplateDoc){
    const rows=(readSheetCache('artist')||ARTIST_DB||[]).filter(row=>row?.id && (row.bio||row.bio_en));
    for(const row of rows){ try { artistPreviewTemplateDoc=await fetchTemplate(row.id); artistPreviewTemplateId=String(row.id); break; } catch(_) {} }
  }
  if(!artistPreviewTemplateDoc){ renderArtistPreview(); return; }
  artistPreviewTemplateSameArtist=artistPreviewTemplateId===editingId;
  renderArtistTemplateFrame_();
}
function updateArtistPreviewIfOpen_(){
  if(document.getElementById('preview-overlay')?.classList.contains('show') && document.getElementById('artist-preview-toolbar')?.hidden===false){
    if(artistPreviewTemplateDoc){ artistPreviewTemplateSameArtist=artistPreviewTemplateId===artistPreviewValue_('a-id'); renderArtistTemplatePreview_(); } else renderArtistPreview();
  }
}
function closePreview(){
  document.getElementById('preview-overlay').classList.remove('show');
  document.getElementById('artist-preview-toolbar').hidden=true;
  artistPreviewTemplateDoc=null;
  artistPreviewTemplateId='';
  artistPreviewTemplateSameArtist=false;
  detailPreviewTemplateDoc=null;
  detailPreviewTemplateKind='';
  detailPreviewTemplateId='';
  detailPreviewTemplateSameItem=false;
  document.body.style.overflow='';
}
function formatPreviewDate(d){
  if(!d)return '';
  const parts=d.split('/');
  const fmt=s=>{const p=s.split('-');if(p.length===3)return p[1]+'.'+p[2];return s;};
  if(parts.length===2)return fmt(parts[0])+' — '+fmt(parts[1])+' . '+parts[0].split('-')[0];
  return fmt(parts[0])+' . '+(parts[0].split('-')[0]||'');
}
function renderFestivalPreview(){
  const g=id=>(document.getElementById(id)?.value||'').trim();
  const name=g('f-name')||'FESTIVAL NAME';
  const location=g('f-location');
  const locationJa=g('f-location_ja');
  const city=g('f-city');
  const sound=g('f-sound');
  const ds=g('f-dateStart'),de=g('f-dateEnd');
  const dateStr=ds&&de?ds+'/'+de:ds;
  const url=g('f-url');
  const ticketUrl=g('f-ticketUrl');
  const desc=g('f-desc');
  const heroGrad=g('f-heroGradient')||'linear-gradient(135deg,#0a0a0a 0%,#1a1a2a 40%,#0d0d18 70%,#050508 100%)';
  const imagePath=g('f-image');
  const flyerPath=g('f-flyer');
  const imageUrl=g('f-imageUrl');
  const flyerUrl=g('f-flyerUrl');
  // Try multiple image sources: uploaded preview > Drive URL > URL input > local path
  const pvImg=document.querySelector('#preview-f-image img');
  const pvFlyer=document.querySelector('#preview-f-flyer img');
  const imgSrc=resolveImgSrc(imagePath,imageUrl,pvImg);
  const flyerSrc=resolveImgSrc(flyerPath,flyerUrl,pvFlyer);

  // Genre
  const genreEls=document.querySelectorAll('#f-genre .chip.selected');
  const genres=Array.from(genreEls).map(c=>c.textContent.trim());

  // Lineup
  const lineupTags=document.querySelectorAll('#f-lineupTags .lineup-tag');
  const lineup=Array.from(lineupTags).map(t=>t.textContent.replace('×','').trim());

  // Editions
  const editionsHtml=editions.map(ed=>{
    const edLineup=(ed.lineup||[]).map(a=>`<span class="pv-edition-artist">${esc(a)}</span>`).join('');
    return `<div class="pv-edition-row">
      <div class="pv-edition-year">${esc(editionLabel(ed.editionKey || ed.year || ed.EDITION))}</div>
      <div class="pv-edition-date">${esc(ed.date)}</div>
      <div class="pv-edition-lineup">${edLineup||'<span class="pv-empty">No lineup</span>'}</div>
    </div>`;
  }).join('');

  const imgHtml=imgSrc?`<img src="${esc(imgSrc)}" onerror="this.style.display='none'">`:'';
  const flyerHtml=flyerSrc?`<img src="${esc(flyerSrc)}" onerror="this.style.display='none'">`:
    '<div class="pv-flyer-placeholder">FLYER IMAGE</div>';
  const safeUrl=cmsSafeUrl(url);
  const safeTicketUrl=cmsSafeUrl(ticketUrl);
  const urlHtml=safeUrl?`<a href="${esc(safeUrl)}" class="pv-link" target="_blank" rel="noopener noreferrer">OFFICIAL SITE →</a>`:'';
  const ticketHtml=safeTicketUrl?`<a href="${esc(safeTicketUrl)}" class="pv-link" target="_blank" rel="noopener noreferrer">TICKETS →</a>`:'';
  const tagsHtml=genres.map(g=>`<span class="pv-tag">${esc(g)}</span>`).join('');
  const lineupHtml=lineup.map(a=>`<span class="pv-lineup-item">${esc(a)}</span>`).join('');
  const locStr=[locationJa||location,city].filter(Boolean).join(' — ');

  document.getElementById('preview-content').innerHTML=`
    <div class="pv-hero">
      <div class="pv-hero-image" style="background:${heroGrad};${pvHeroStyle('f')}">${imgHtml}</div>
      <div class="pv-hero-info">
        <div class="pv-date">${esc(formatPreviewDate(dateStr))}</div>
        <div class="pv-name">${esc(name)}</div>
        <div class="pv-location">${esc(locStr)}</div>
        ${sound?'<div class="pv-location">SOUND · '+esc(sound)+'</div>':''}
        ${tagsHtml?'<div class="pv-tags">'+tagsHtml+'</div>':''}
        ${desc?'<div class="pv-desc">'+esc(desc)+'</div>':'<div class="pv-empty" style="margin-bottom:28px">No description yet</div>'}
        <div class="pv-links">${urlHtml}${ticketHtml}</div>
      </div>
    </div>
    <div class="pv-flyer-lineup">
      <div>
        <div class="pv-section-label">FLYER</div>
        <div class="pv-flyer-image">${flyerHtml}</div>
      </div>
      ${lineupHtml?'<div><div class="pv-section-label">LINEUP</div><div class="pv-lineup-grid">'+lineupHtml+'</div></div>':''}
    </div>
    ${editionsHtml?'<div class="pv-section"><div class="pv-section-label">PAST EDITIONS</div><div>'+editionsHtml+'</div></div>':''}
  `;
}

/* ==============================================================
   AUTO-FILL
   ============================================================== */
function autoFillVenueImage() {
  const id = document.getElementById('v-id').value.trim();
  document.getElementById('v-image').value = id ? 'images/venues/'+id+'.jpg' : '';
}

/* SOUND / GALLERY は新規追加のGAS契約が未確認なので、既存行の編集だけ許可する。
   列の有無は get_sheet が空セルを省くため判定できない。GAS updateRow は
   見出しに無いキーを無視するので、既存行の保存では常に送る。 */
const GALLERY_SLOTS = [2, 3];
function setSoundGalleryAvailability(section, available){
  const enabled = !!available;
  if(section === 'festival'){
    const input = document.getElementById('f-sound');
    if(input) input.disabled = !enabled;
    const note = document.getElementById('f-sound-note');
    if(note) note.textContent = enabled
      ? '入力できます。空欄で保存すると SOUND 列も空になります。'
      : '新規作成では入力できません。保存したあと、編集画面で入力できます。';
  }
  if(section === 'venue'){
    document.querySelectorAll('#form-venue [data-gallery-control]').forEach(el=>{
      if('disabled' in el) el.disabled = !enabled;
      el.setAttribute('aria-disabled', enabled ? 'false' : 'true');
      el.style.pointerEvents = enabled ? '' : 'none';
      el.style.opacity = enabled ? '' : '.5';
    });
    ['v-gallery-2-path','v-gallery-3-path'].forEach(id=>{
      const el=document.getElementById(id); if(el) el.disabled=!enabled;
    });
    ['v-gallery-2-url','v-gallery-3-url'].forEach(id=>{
      const el=document.getElementById(id); if(el) el.disabled=!enabled;
    });
    const note=document.getElementById('v-gallery-note');
    if(note) note.textContent = enabled
      ? 'ファイル名はメイン写真と分け、<id>-2 / <id>-3 で保存します。空欄で保存すると GALLERY 列も空になります。'
      : '新規作成では入力できません。保存したあと、編集画面で入力できます。';
  }
}
function parseGalleryValue(value){
  if(Array.isArray(value)) return value.map(v=>String(v||'').trim()).filter(Boolean).slice(0,2);
  return String(value||'').split(',').map(v=>v.trim()).filter(Boolean).slice(0,2);
}
function cmsSafeObjectPosition(value){
  const tokens=String(value||'').trim().toLowerCase().split(/\s+/).filter(Boolean);
  if(!tokens.length || tokens.length>2) return '';
  const keywords=new Set(['left','center','right','top','bottom']);
  return tokens.every(token=>keywords.has(token)||(/^\d+(?:\.\d+)?%$/.test(token)&&Number.parseFloat(token)<=100))?tokens.join(' '):'';
}
function parseGalleryPositionValue(value){ return (Array.isArray(value)?value:String(value||'').split('|')).map(v=>cmsSafeObjectPosition(v)); }
function getGalleryEntries(){
  return GALLERY_SLOTS.map(slot=>({path:String(document.getElementById('v-gallery-'+slot+'-path')?.value||'').trim(),position:cmsSafeObjectPosition(document.getElementById('v-gallery-'+slot+'-position')?.value||'')})).filter(entry=>entry.path).slice(0,2);
}
function getGalleryPaths(){
  return getGalleryEntries().map(entry=>entry.path);
}
function getGalleryPositions(){ return getGalleryEntries().map(entry=>entry.position); }
function syncGalleryPosition(slot){
  const input=document.getElementById('v-gallery-'+slot+'-position'), value=cmsSafeObjectPosition(input?.value||'');
  syncGalleryPositionPreview_(slot,document.getElementById('v-imagePosition')?.value||'center');
  syncGalleryValue(); refreshDetailPreviewSafely_();
}
function setGalleryPosition(slot,value){ const input=document.getElementById('v-gallery-'+slot+'-position'); if(input) input.value=cmsSafeObjectPosition(value); markFormDirty(); syncGalleryPosition(slot); }
function syncGalleryValue(){
  const hidden=document.getElementById('v-gallery');
  if(hidden) hidden.value=getGalleryPaths().join(', ');
  const positionHidden=document.getElementById('v-gallery-position');
  const positions=getGalleryPositions();
  if(positionHidden) positionHidden.value=positions.length && positions.some(Boolean) ? positions.join(' | ') : '';
}
function setGalleryValue(value,positionValue=''){
  const paths=parseGalleryValue(value);
  const positions=parseGalleryPositionValue(positionValue);
  GALLERY_SLOTS.forEach((slot,index)=>{
    const path=paths[index]||'';
    const pathEl=document.getElementById('v-gallery-'+slot+'-path');
    if(pathEl) pathEl.value=path;
    const urlEl=document.getElementById('v-gallery-'+slot+'-url');
    if(urlEl) urlEl.value='';
    const positionEl=document.getElementById('v-gallery-'+slot+'-position');
    if(positionEl) positionEl.value=paths[index]?positions[index]||'':'';
    const previewId='preview-v-gallery-'+slot;
    const preview=document.getElementById(previewId);
    if(preview){preview.style.display='none';preview.innerHTML='';}
    if(path) showCurrentImage(previewId,path,'clearGallerySlot('+slot+')');
  });
  GALLERY_SLOTS.forEach(slot=>syncGalleryPosition(slot));
  syncGalleryValue();
}
function clearGallerySlot(slot){
  const pathEl=document.getElementById('v-gallery-'+slot+'-path');
  const oldPath=String(pathEl?.value||'').trim();
  if(oldPath) releasePendingImagePreview(oldPath);
  if(pathEl) pathEl.value='';
  const urlEl=document.getElementById('v-gallery-'+slot+'-url');
  if(urlEl) urlEl.value='';
  const positionEl=document.getElementById('v-gallery-'+slot+'-position');
  if(positionEl) positionEl.value='';
  const preview=document.getElementById('preview-v-gallery-'+slot);
  if(preview){preview.style.display='none';preview.innerHTML='';}
  const files=document.querySelectorAll('#form-venue .gallery-slot input[type=file]');
  const file=files[slot-2];
  if(file) file.value='';
  syncGalleryValue();
  syncGalleryPosition(slot);
  toast('追加写真をクリアしました（保存で反映）','info');
}
/* 画面上の venue-gallery-2/3 と、GASへ送る契約を分離する。
   GALLERYはGAS既知の type=venue を使い、idにも枠番号を含める。 */
function imageUploadTarget(type,id,ext){
  const uiType=String(type||'');
  const baseId=String(id||'').trim();
  const match=uiType.match(/^venue-gallery-(2|3)$/);
  const uploadId=match ? baseId+'-'+match[1] : baseId;
  const filename=type === 'festival-flyer' ? uploadId+'-flyer.'+ext : uploadId+'.'+ext;
  return {
    type: match ? 'venue' : uiType,
    id: uploadId,
    filename
  };
}
/* CORSフォールバックはGAS側で原寸を保存するため、filenameを送らない。
   GALLERYだけは画面用のtype/idをGASの契約へ変換する。 */
function uploadFromUrlBody(url,type,id){
  const target=imageUploadTarget(type,id,'webp');
  return {
    action:'upload_from_url',
    imageUrl:url,
    type:target.type,
    id:target.id
  };
}
function assertImageUploadPath(type,id,imagePath){
  const path=String(imagePath||'').trim();
  const target=imageUploadTarget(type,id,'webp');
  if(/^venue-gallery-(2|3)$/.test(String(type||'')) && (!path || !path.includes(target.id))){
    const error=new Error('GALLERYの保存先名が不正です（'+target.id+' を含まないパス）');
    error.code='UNEXPECTED_GALLERY_PATH';
    throw error;
  }
  return path;
}
function autoFillFestivalImage() {
  const id = document.getElementById('f-id').value.trim();
  document.getElementById('f-image').value = id ? 'images/festivals/'+id+'.jpg' : '';
  document.getElementById('f-flyer').value = id ? 'images/festivals/'+id+'-flyer.jpg' : '';
}
function autoFillArtistImage() {
  const id = document.getElementById('a-id').value.trim();
  document.getElementById('a-image').value = id ? 'images/artists/'+id+'.jpg' : '';
}

/* ==============================================================
   ARTICLE — SLUGIFY (Title → ID)
   ============================================================== */
function slugify(s){
  return (s || '').toString().toLowerCase().trim()
    // CJKは英数slugにできないので削除（残った英数で生成）
    .replace(/[　-〿぀-ゟ゠-ヿ一-鿿＀-￯]/g,' ')
    .replace(/[^a-z0-9\s-]/g,' ')
    .replace(/\s+/g,'-')
    .replace(/-+/g,'-')
    .replace(/^-+|-+$/g,'')
    .slice(0,60);
}
// 日本語のみタイトルなど slug が空になる場合の安全なフォールバック
function fallbackSlug(){
  const ymd = fmtDate(new Date()).replace(/-/g,'');
  return 'post-' + ymd;
}
function onArticleTitleInput(){
  const idEl = document.getElementById('ar-id');
  if (!idEl) return;
  // ユーザーが手動でID編集していたら自動上書きしない
  if (idEl.dataset.userEdited === '1') return;
  // 編集モード中（既存ID）も触らない
  if (editState.article && editState.article._row) return;
  const slug = slugify(document.getElementById('ar-title').value) || fallbackSlug();
  idEl.value = slug;
  markFormDirty();
}
// ID欄: 手入力を許容しつつ、離れた時に必ず URL 安全な形へ正規化する。
// これで Transcendence / "My Article" のような値も transcendence / my-article になる。
document.addEventListener('DOMContentLoaded', () => {
  const idEl = document.getElementById('ar-id');
  if (!idEl) return;
  idEl.addEventListener('input', () => { idEl.dataset.userEdited = '1'; });
  idEl.addEventListener('blur', () => {
    const raw = idEl.value.trim();
    if (!raw) return;
    const clean = slugify(raw) || fallbackSlug();
    if (clean !== raw) idEl.value = clean;
  });
});

/* ==============================================================
   ARTICLE — 読了時間自動計算
   ============================================================== */
function calcReadTime(html){
  if (!html) return 0;
  const text = String(html).replace(/<[^>]+>/g,' ').replace(/&nbsp;/g,' ').replace(/&[a-z]+;/g,' ');
  const cjk = (text.match(/[一-鿿぀-ゟ゠-ヿ]/g) || []).length;
  const ascii = (text.replace(/[一-鿿぀-ゟ゠-ヿ]/g,'').match(/\b\w+\b/g) || []).length;
  // 日本語: 600字/分、英語: 220語/分（少しゆっくり）
  return Math.max(1, Math.round(cjk/600 + ascii/220));
}
function maybeAutoFillReadTime(){
  const el = document.getElementById('ar-readTime');
  if (!el) return;
  // 文字カウント常時表示
  const html = document.getElementById('ar-body').value || '';
  const text = html.replace(/<[^>]+>/g,' ').replace(/&nbsp;/g,' ').replace(/&[a-z]+;/g,' ').replace(/\s+/g,' ').trim();
  const charCount = text.length;
  const min = calcReadTime(html);
  const wc = document.getElementById('ar-word-count');
  if (wc) wc.innerHTML = `— <strong>${charCount}</strong> chars · <strong>${min}</strong> min read`;
  // ユーザーが手で値を入れていたら readTime 自動上書きしない
  if (el.dataset.userEdited === '1') return;
  if (min > 0) el.value = min;
}
document.addEventListener('DOMContentLoaded', () => {
  const el = document.getElementById('ar-readTime');
  if (el) el.addEventListener('input', () => { el.dataset.userEdited = '1'; });
});

/* ==============================================================
   FORM DIRTY TRACKING (未保存変更で離脱警告)
   ============================================================== */
let formDirty = false;
const dirtyFormScopes = new Set();
function markFormDirty(scope){
  if (typeof scope === 'string') dirtyFormScopes.add(scope);
  else formDirty = true;
}
function clearFormDirty(scope){
  if (typeof scope === 'string') dirtyFormScopes.delete(scope);
  else formDirty = false;
}
window.addEventListener('beforeunload', (e) => {
  if (formDirty || dirtyFormScopes.size) { e.preventDefault(); e.returnValue = ''; }
});

/* ==============================================================
   ARTICLE — オートセーブ (localStorage)
   ============================================================== */
const ARTICLE_DRAFT_KEY = 'tj-cms-article-draft-v1';
let articleDraftTimer = null;
function scheduleArticleDraftSave(){
  clearTimeout(articleDraftTimer);
  articleDraftTimer = setTimeout(saveArticleDraft, 1500);
}
function saveArticleDraft(){
  try {
    const title = (document.getElementById('ar-title')?.value || '').trim();
    const body  = (document.getElementById('ar-body')?.value || '').trim();
    if (!title && !body) { localStorage.removeItem(ARTICLE_DRAFT_KEY); return; }
    const draft = {
      id: g('ar-id'), title: g('ar-title'), category: g('ar-category'),
      date: g('ar-date'), updatedAt: g('ar-updatedAt'), updated_at: g('ar-updatedAt'), author: g('ar-author'), image: g('ar-image'),
      cardRatio: g('ar-cardRatio'), heroRatio: g('ar-heroRatio'), festivalId: g('ar-festivalId'), festivalRole: g('ar-festivalRole'),
      artistIds: g('ar-artistIds'), venueIds: g('ar-venueIds'),
      readTime: g('ar-readTime'), views: g('ar-views'),
      featured: document.getElementById('ar-featured')?.value || 'false',
      status: g('ar-status'), excerpt: g('ar-excerpt'),
      publishAt: g('ar-publishAt'),
      body: getArticleBodyForSave(), tags: g('ar-tags'),
      editingRow: editState.article ? editState.article._row : null,
      savedAt: Date.now()
    };
    localStorage.setItem(ARTICLE_DRAFT_KEY, JSON.stringify(draft));
  } catch(e){}
}
function clearArticleDraft(){ clearTimeout(articleDraftTimer); localStorage.removeItem(ARTICLE_DRAFT_KEY); }
function loadArticleDraft(){
  try { const raw = localStorage.getItem(ARTICLE_DRAFT_KEY); return raw ? JSON.parse(raw) : null; }
  catch(e){ return null; }
}
function tryRecoverArticleDraft(){
  const draft = loadArticleDraft();
  if (!draft) return;
  const minsAgo = Math.max(1, Math.round((Date.now() - (draft.savedAt||Date.now())) / 60000));
  const label = draft.title || draft.id || '無題';
  if (confirm(`未保存の下書きが見つかりました：\n「${label}」(${minsAgo}分前)\n\n復元しますか？`)) {
    setVal('ar-id', draft.id); setVal('ar-title', draft.title);
    setVal('ar-category', draft.category||'REPORT'); setVal('ar-date', fmtDate(draft.date)); setVal('ar-updatedAt', fmtDate(draft.updated_at || draft.updatedAt));
    setVal('ar-cardRatio', draft.cardRatio||''); setVal('ar-heroRatio', draft.heroRatio||'');
    festPickerSetValue(draft.festivalId || '', draft.festivalRole ?? 'main');
    entityPickerSetValue('artist', draft.artistIds || '');
    entityPickerSetValue('venue', draft.venueIds || '');
    setVal('ar-author', draft.author||'TECHNO JAPAN 編集部'); setVal('ar-image', draft.image);
    setVal('ar-readTime', draft.readTime); setVal('ar-views', draft.views);
    setVal('ar-featured', draft.featured); setVal('ar-status', draft.status||'published');
    setVal('ar-excerpt', draft.excerpt);
    setArticleBody(draft.body || '');
    setVal('ar-tags', draft.tags);
  renderEnglishBodyAltEditor();
  if (draft.id) document.getElementById('ar-id').dataset.userEdited = '1';
    if (draft.readTime) document.getElementById('ar-readTime').dataset.userEdited = '1';
    toast('下書きを復元しました', 'success');
    markFormDirty();
  } else {
    clearArticleDraft();
  }
}

/* ==============================================================
   ARTICLE BODY — RICH TEXT EDITOR (Quill)
   ============================================================== */
let articleQuill = null;
let articleSelectedImage = null;
let articleLastLoadedBody = '';
let articleQuillUserEdited = false;
let articleRawBodyHtml = '';

/* 英語本文の画像alt編集。body_enはHTML textareaで管理されるため、
   画像タグだけを安全に置換し、本文全体をDOMParserで再シリアライズしない。 */
function replaceEnglishBodyImageAlt(html, targetIndex, value) {
  let index = 0;
  const safe = String(value || '').trim()
    .replace(/&/g, '&amp;').replace(/"/g, '&quot;')
    .replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return String(html || '').replace(/<img\b[^>]*>/gi, (tag) => {
    if (index++ !== targetIndex) return tag;
    if (/\salt\s*=\s*(["'])[^]*?\1/i.test(tag)) {
      return tag.replace(/\salt\s*=\s*(["'])[^]*?\1/i, ` alt="${safe}"`);
    }
    return tag.replace(/^<img\b/i, `<img alt="${safe}"`);
  });
}

function renderEnglishBodyAltEditor() {
  const host = document.getElementById('ar-body-en-alt-editor');
  const source = document.getElementById('ar-body_en');
  if (!host || !source) return;
  const tags = String(source.value || '').match(/<img\b[^>]*>/gi) || [];
  if (!tags.length) {
    host.textContent = '英語本文に画像が入ると、ここでEnglish altを編集できます。';
    return;
  }
  host.innerHTML = `<div style="margin-bottom:6px;color:var(--yellow)">画像の説明（EN）</div>` + tags.map((tag, index) => {
    const src = (tag.match(/\bsrc\s*=\s*(["'])([^"']*)\1/i) || [,'',''])[2];
    const alt = (tag.match(/\balt\s*=\s*(["'])([^]*?)\1/i) || [,'',''])[2];
    return `<label style="display:flex;gap:8px;align-items:center;margin:5px 0">
      <span style="width:28px;flex:none">#${index + 1}</span>
      <span title="${esc(src)}" style="width:180px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(src.split('/').pop() || 'image')}</span>
      <input type="text" data-en-alt-index="${index}" value="${esc(alt)}" placeholder="English image description" style="flex:1;min-width:0">
    </label>`;
  }).join('');
  host.querySelectorAll('[data-en-alt-index]').forEach((input) => {
    input.addEventListener('input', () => {
      source.value = replaceEnglishBodyImageAlt(source.value, Number(input.dataset.enAltIndex), input.value);
      markFormDirty();
    });
  });
}

/* 英語本文内の日本語altだけを一括翻訳する。
   空altは画像の内容を確認できないため推測で埋めず、すでに英語のaltも上書きしない。 */
async function generateEnglishBodyAlts() {
  const source = document.getElementById('ar-body_en');
  const button = document.getElementById('ar-body-en-alt-generate');
  if (!source) return;
  const tags = String(source.value || '').match(/<img\b[^>]*>/gi) || [];
  const candidates = tags.map((tag, index) => ({
    index,
    alt: (tag.match(/\balt\s*=\s*(["'])([^]*?)\1/i) || [,'',''])[2].trim()
  })).filter(item => item.alt && /[ぁ-んァ-ン一-龥]/.test(item.alt));
  if (!candidates.length) {
    return toast('一括生成の対象になる日本語altはありません', 'info');
  }
  if (!confirm(`日本語alt ${candidates.length}件を英語に変換します。既存の英語altは変更しません。続行しますか？`)) return;

  if (button) {
    button.disabled = true;
    button.textContent = '✨ 英語altを生成中…';
  }
  let completed = 0;
  let failed = 0;
  try {
    for (const item of candidates) {
      toast(`✨ 英語altを生成中… ${completed + 1}/${candidates.length}`, 'info');
      try {
        const result = await aiTranslate_(item.alt, 'en', false);
        const translated = String(result?.text || '').trim().replace(/^['"“”「」]+|['"“”「」]+$/g, '');
        if (result?.status !== 'ok' || !translated) throw new Error(result?.message || '翻訳結果が空です');
        source.value = replaceEnglishBodyImageAlt(source.value, item.index, translated);
        completed++;
      } catch (error) {
        failed++;
        console.warn('English alt generation failed', item.index, error);
      }
    }
    if (completed) {
      renderEnglishBodyAltEditor();
      markFormDirty();
    }
    toast(`英語altを${completed}件生成しました${failed ? `（${failed}件は失敗。再実行できます）` : ''}。内容を確認して保存してください`, failed ? 'error' : 'success');
  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = '✨ 英語altを一括生成';
    }
  }
}

function setArticleImageToolsEnabled(enabled){
  const wrap = document.getElementById('ar-editor-wrap');
  if (wrap) wrap.classList.toggle('image-selected', !!enabled);
  ['ar-image-layout','ar-image-crop','ar-image-zoom','ar-image-x','ar-image-y','ar-image-pair','ar-image-trio','ar-image-layout-apply','ar-image-alt'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.disabled = !enabled;
  });
  const hint = document.getElementById('ar-image-layout-hint');
  if (hint) {
    const layout = enabled ? (document.getElementById('ar-image-layout')?.value ?? articleSelectedImage?.dataset.layout ?? '') : '';
    hint.textContent = enabled && (layout === 'left' || layout === 'right')
      ? '画像の横に書く文字は、画像のすぐ後ろに改行せずに入力。Enterで画像の下へ'
      : (enabled ? '選択中の画像' : '本文中の画像をクリックしてレイアウトを設定');
  }
  const pair = document.getElementById('ar-image-pair');
  const pairId = articleSelectedImage?.dataset.pairId;
  const pairSize = articleSelectedImage?.dataset.pairSize;
  if (pair) pair.textContent = pairId ? 'セットを解除' : '2枚セット';
  const trio = document.getElementById('ar-image-trio');
  if (trio) trio.textContent = pairId ? 'セットを解除' : '3枚セット';
}

function articleImageBlock(img, root = articleQuill?.root){
  let block = img;
  while (block?.parentNode && block.parentNode !== root) block = block.parentNode;
  return block?.parentNode === root ? block : null;
}
function articleImagesContinuous(prev, cur){
  if (!prev || !cur || prev === cur) return false;
  const range = document.createRange();
  range.setStartAfter(prev);
  range.setEndBefore(cur);
  const fragment = range.cloneContents();
  const walker = document.createTreeWalker(fragment, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.nodeValue.trim()) return false;
  for (const element of fragment.querySelectorAll('*')) {
    if (element.matches('img, figure, iframe, video, audio, canvas, svg, object, embed')) return false;
    if (!/^(P|DIV|H[1-6])$/.test(element.tagName) || element.textContent.trim() || element.querySelector('img, figure, iframe, video, audio, canvas, svg, object, embed')) return false;
  }
  return true;
}
function refreshArticleImageSetClasses(root = articleQuill?.root){
  if (!root || typeof root.querySelectorAll !== 'function') return;
  root.querySelectorAll('.ar-img-set').forEach(block => block.classList.remove('ar-img-set','ar-img-set-2','ar-img-set-3','ar-img-set-first','ar-img-set-last'));
  const byId = new Map();
  root.querySelectorAll('img[data-pair-id]').forEach(img => {
    const block = articleImageBlock(img, root);
    if (!block) return;
    const id = img.dataset.pairId;
    if (!byId.has(id)) byId.set(id, []);
    byId.get(id).push({img, block});
  });
  byId.forEach((members) => {
    const size = members[0].img.dataset.pairSize === '3' ? 3 : 2;
    if (members.length !== size) return;
    const continuous = members.every((member, i) => i === 0 || articleImagesContinuous(members[i - 1].img, member.img));
    if (!continuous) return;
    const blocks = members.map(member => member.block);
    blocks.forEach((block, i) => {
      block.classList.add('ar-img-set', `ar-img-set-${size}`);
      if (i === 0) block.classList.add('ar-img-set-first');
      if (i === size - 1) block.classList.add('ar-img-set-last');
    });
  });
}
function articleImagePairIssues(root = articleQuill?.root){
  if (!root || typeof root.querySelectorAll !== 'function') return [];
  const byId = new Map();
  root.querySelectorAll('img[data-pair-id]').forEach(img => {
    const id = img.dataset.pairId;
    if (!byId.has(id)) byId.set(id, []);
    byId.get(id).push(img);
  });
  const issues = [];
  byId.forEach((imgs, id) => {
    const expected = imgs[0].dataset.pairSize === '3' ? 3 : 2;
    const blocks = imgs.map(img => articleImageBlock(img, root));
    const continuous = imgs.length === expected && blocks.every(Boolean) && imgs.every((img, i) => i === 0 || articleImagesContinuous(imgs[i - 1], img));
    if (imgs.length !== expected || !continuous) issues.push({id, near: imgs[0]});
  });
  return issues;
}
function renderArticleImagePairWarning(){
  const wrap = document.getElementById('ar-editor-wrap');
  if (!wrap) return;
  const issues = articleImagePairIssues();
  let warning = document.getElementById('article-image-pair-warning');
  if (!issues.length) { warning?.remove(); return; }
  if (!warning) {
    warning = document.createElement('div');
    warning.id = 'article-image-pair-warning';
    warning.style.cssText = 'margin:8px 0;padding:10px 12px;border:1px solid var(--yellow);color:var(--yellow);background:rgba(180,140,0,.12);font-size:.8rem;line-height:1.5';
    wrap.prepend(warning);
  }
  warning.textContent = `画像セットが崩れています: ${issues[0].near?.alt ? `「${issues[0].near.alt}」` : '画像'}付近。画像を選んで「セットを解除」してから作り直してください`;
}
function clearArticleImagePair(pairId){
  if (!pairId || !articleQuill) return;
  articleQuill.root.querySelectorAll(`img[data-pair-id="${CSS.escape(pairId)}"]`).forEach(item => {
    delete item.dataset.pairId;
    delete item.dataset.pairSize;
    formatArticleImageBlot(item, {'data-pair-id': false, 'data-pair-size': false});
    const host = articleImageBlock(item);
    host?.classList.remove('ar-img-set','ar-img-set-2','ar-img-set-3','ar-img-set-first','ar-img-set-last');
    if (host) ['width','display','vertical-align','margin-left','margin-right'].forEach(name => host.style.removeProperty(name));
  });
}

function setArticleImagePair(size){
  const img = articleSelectedImage;
  if (!img || !articleQuill) return;
  const images = Array.from(articleQuill.root.querySelectorAll('img'));
  const members = images.slice(images.indexOf(img), images.indexOf(img) + size);
  if (img.dataset.pairId) {
    const pairId = img.dataset.pairId;
    clearArticleImagePair(pairId);
    images.filter(item => item.dataset.pairId === pairId).forEach(item => {
      const host = articleImageBlock(item);
      if (host) {
        host.style.removeProperty('width');
        host.style.removeProperty('display');
        host.style.removeProperty('vertical-align');
        host.style.removeProperty('margin-left');
        host.style.removeProperty('margin-right');
      }
    });
    markFormDirty();
    scheduleArticleEditorSync('quill');
    updateArticlePreview(articleQuill.root.innerHTML, true);
    refreshArticleImageSetClasses();
    renderArticleImagePairWarning();
    setArticleImageToolsEnabled(true);
    toast('画像セットを解除しました', 'success');
    return;
  }
  if (members.length !== size || members.some((member, i) => i > 0 && !articleImagesContinuous(members[i - 1], member))) {
    toast(`すぐ後ろに続けて画像が${size - 1}枚必要です（間に文章があるとセットにできません）`, 'warning'); return;
  }
  new Set(members.map(item => item.dataset.pairId).filter(Boolean)).forEach(clearArticleImagePair);
  const pairId = `pair-${Date.now()}`;
  members.forEach(item => {
    item.dataset.pairId = pairId;
    if (size === 3) item.dataset.pairSize = '3'; else delete item.dataset.pairSize;
    formatArticleImageBlot(item, {'data-pair-id': pairId, 'data-pair-size': size === 3 ? '3' : false});
    const host = articleImageBlock(item);
    if (host) {
      host.style.removeProperty('display');
      host.style.removeProperty('vertical-align');
      host.style.removeProperty('width');
      host.style.removeProperty('margin-right');
    }
  });
  setArticleImageToolsEnabled(true);
  markFormDirty();
  scheduleArticleEditorSync('quill');
  updateArticlePreview(articleQuill?.root?.innerHTML || '', true);
  refreshArticleImageSetClasses();
  renderArticleImagePairWarning();
  toast(size === 3 ? '3枚セットにしました' : '隣の画像と2枚セットにしました', 'success');
}
function pairSelectedArticleImage(){ setArticleImagePair(2); }
function trioSelectedArticleImage(){ setArticleImagePair(3); }

function selectArticleImage(img){
  if (articleSelectedImage) articleSelectedImage.classList.remove('tj-image-selected');
  articleSelectedImage = img;
  setArticleImageToolsEnabled(!!img);
  if (!img) return;
  img.classList.add('tj-image-selected');
  const layout = document.getElementById('ar-image-layout');
  const crop = document.getElementById('ar-image-crop');
  const zoom = document.getElementById('ar-image-zoom');
  const x = document.getElementById('ar-image-x');
  const y = document.getElementById('ar-image-y');
  if (layout) layout.value = img.dataset.layout || '';
  setArticleImageToolsEnabled(true);
  if (crop) crop.value = img.dataset.crop || 'none';
  if (zoom) zoom.value = img.dataset.zoom || '1';
  if (x) x.value = img.dataset.x || '50';
  if (y) y.value = img.dataset.y || '50';
  /* いま入っている説明文を読み込む。空欄でも上書きせずそのまま見せる
     （「まだ書いていない」と「意図的に空」を、画面上で区別できるように）。 */
  const alt = document.getElementById('ar-image-alt');
  if (alt) alt.value = img.getAttribute('alt') || '';
}

function formatArticleImageBlot(img, formats){
  if (!articleQuill || !img) return;
  const blot = Quill.find(img);
  if (!blot) return;
  const index = articleQuill.getIndex(blot);
  articleQuill.formatText(index, 1, formats, 'user');
}

function applyArticleImageLayout(){
  if (!articleSelectedImage) return;
  const layout = document.getElementById('ar-image-layout')?.value || '';
  const crop = document.getElementById('ar-image-crop')?.value || 'none';
  const zoom = document.getElementById('ar-image-zoom')?.value || '1';
  const x = document.getElementById('ar-image-x')?.value || '50';
  const y = document.getElementById('ar-image-y')?.value || '50';
  if (layout) articleSelectedImage.dataset.layout = layout; else delete articleSelectedImage.dataset.layout;
  if (crop === 'none') delete articleSelectedImage.dataset.crop;
  else articleSelectedImage.dataset.crop = crop;
  articleSelectedImage.dataset.zoom = zoom;
  articleSelectedImage.dataset.x = x;
  articleSelectedImage.dataset.y = y;
  articleSelectedImage.style.setProperty('--crop-zoom', zoom);
  articleSelectedImage.style.setProperty('--crop-x', `${x}%`);
  articleSelectedImage.style.setProperty('--crop-y', `${y}%`);
  /* 説明文（alt）。空にしたら属性ごと消さず alt="" を残す。
     属性が無いと読み上げソフトが URL を読もうとするため、
     「意図的に空」を明示する必要がある（AUDIT §9-92）。 */
  const altInput = document.getElementById('ar-image-alt');
  if (altInput) articleSelectedImage.setAttribute('alt', altInput.value.trim());
  formatArticleImageBlot(articleSelectedImage, {
    'data-layout': layout || false,
    'data-crop': crop === 'none' ? false : crop,
    'data-zoom': zoom, 'data-x': x, 'data-y': y,
    alt: altInput ? altInput.value.trim() : (articleSelectedImage.getAttribute('alt') || '')
  });
  markFormDirty();
  scheduleArticleEditorSync('quill');
  updateArticlePreview(articleQuill?.root?.innerHTML || '', true);
  toast('画像レイアウトを適用しました', 'success');
}

// 設定を選んだ瞬間に本文内へプレビューする（保存は「画像に適用」で確定）
function previewArticleImageLayout(){
  if (!articleSelectedImage) return;
  const layout = document.getElementById('ar-image-layout')?.value || '';
  const crop = document.getElementById('ar-image-crop')?.value || 'none';
  const zoom = document.getElementById('ar-image-zoom')?.value || '1';
  const x = document.getElementById('ar-image-x')?.value || '50';
  const y = document.getElementById('ar-image-y')?.value || '50';
  if (layout) articleSelectedImage.dataset.layout = layout; else delete articleSelectedImage.dataset.layout;
  const host = articleSelectedImage.closest('p');
  if (host) {
    host.style.removeProperty('width');
    host.style.removeProperty('margin-left');
    host.style.removeProperty('margin-right');
  }
  if (crop === 'none') delete articleSelectedImage.dataset.crop;
  else articleSelectedImage.dataset.crop = crop;
  articleSelectedImage.dataset.zoom = zoom;
  articleSelectedImage.dataset.x = x;
  articleSelectedImage.dataset.y = y;
  articleSelectedImage.style.setProperty('--crop-zoom', zoom);
  articleSelectedImage.style.setProperty('--crop-x', `${x}%`);
  articleSelectedImage.style.setProperty('--crop-y', `${y}%`);
  formatArticleImageBlot(articleSelectedImage, {
    'data-layout': layout || false,
    'data-crop': crop === 'none' ? false : crop,
    'data-zoom': zoom, 'data-x': x, 'data-y': y
  });
  updateArticlePreview(articleQuill?.root?.innerHTML || '', true);
}

// 画像挿入: URL貼付 か ファイルアップロード を選んでもらう
function articleImageHandler(){
  const choice = prompt(
    '画像挿入方法を選んでください:\n\n' +
    '  1: URLを貼り付け\n' +
    '  2: ファイルをアップロード（Google Driveに保存）\n\n' +
    '番号を入力してEnter:',
    '1'
  );
  if (choice === '1') {
    const url = prompt('画像URLを入力（https://...）:');
    if (url && /^https?:\/\//.test(url)) insertImageAtCursor(url);
    else if (url) toast('有効なURLを入力してください', 'error');
  } else if (choice === '2') {
    triggerArticleImageUpload();
  }
}

function insertImageAtCursor(url){
  if (!articleQuill) return;
  const range = articleQuill.getSelection(true) || { index: articleQuill.getLength() - 1 };
  const index = Math.max(0, Math.min(range.index, articleQuill.getLength() - 1));
  const beforeImages = new Set(articleQuill.root.querySelectorAll('img'));
  const [line, offset] = articleQuill.getLine(index) || [null, 0];
  const lineLength = line ? line.length() : 1;
  const lineHasImage = !!line?.domNode.querySelector('img');
  const lineHasText = !!line?.domNode.textContent.trim();
  const lineHasContent = lineHasImage || lineHasText;
  let insertIndex = index;

  if (!lineHasContent) {
    // <p><br></p> はそのまま画像行へ置き換える。既存の改行は残す。
    insertIndex = index;
  } else if (offset === 0) {
    // 行頭は、既存行の前に画像行を作る。
    articleQuill.insertEmbed(insertIndex, 'image', url, 'user');
    articleQuill.insertText(insertIndex + 1, '\n', 'user');
  } else if (offset >= lineLength - 1) {
    // 行末は、既存行を閉じてから画像行を追加する。
    articleQuill.insertText(insertIndex, '\n', 'user');
    insertIndex += 1;
    articleQuill.insertEmbed(insertIndex, 'image', url, 'user');
  } else {
    // 行の途中は「前の文章 / 画像 / 後ろの文章」に3分割する。
    articleQuill.insertText(insertIndex, '\n', 'user');
    insertIndex += 1;
    articleQuill.insertEmbed(insertIndex, 'image', url, 'user');
    articleQuill.insertText(insertIndex + 1, '\n', 'user');
  }
  if (!lineHasContent) articleQuill.insertEmbed(insertIndex, 'image', url, 'user');

  // 同じsrcの既存画像があっても、挿入前後のDOMノード差分で新画像を特定する。
  const inserted = Array.from(articleQuill.root.querySelectorAll('img'))
    .find(img => !beforeImages.has(img) && img.getAttribute('src') === url);
  if (!inserted) return;
  formatArticleImageBlot(inserted, {'data-layout': 'contained'});
  const insertedBlot = Quill.find(inserted);
  const nextIndex = insertedBlot ? articleQuill.getIndex(insertedBlot) + 1 : insertIndex + 1;
  articleQuill.setSelection(nextIndex, 0, 'silent');
}

window.articleImageUploading = false;
function triggerArticleImageUpload(){
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'image/*';
  input.onchange = () => {
    const file = input.files[0];
    if (file) uploadArticleImageFile(file);
  };
  input.click();
}

function initArticleEditor(){
  if (articleQuill) return articleQuill;
  if (typeof Quill === 'undefined') {
    console.warn('Quill not loaded');
    return null;
  }
  // サイトの3書体だけを許可（デフォルトは DM Sans）。無制限のフォント選択は
  // デザインの一貫性を壊すので、ホワイトリスト方式にしている。
  const TjFont = Quill.import('formats/font');
  TjFont.whitelist = ['bebas', 'mono', 'serif', 'condensed'];
  Quill.register(TjFont, true);

  // Quill標準のimage blotはdata-*をDeltaに含めないため、記事画像の設定を
  // undo/redo・コピー＆ペースト・再読み込みで保持できるblotに置き換える。
  if (!Quill.__tjArticleImage) {
    const BaseImage = Quill.import('formats/image');
    const imageAttrs = ['data-layout','data-crop','data-pair-id','data-pair-size','data-zoom','data-x','data-y','alt','width','height'];
    class TjArticleImage extends BaseImage {
      static formats(node) {
        return imageAttrs.reduce((out, attr) => {
          if (node.hasAttribute(attr)) out[attr] = node.getAttribute(attr) || '';
          return out;
        }, {});
      }
      format(name, value) {
        if (imageAttrs.includes(name)) {
          if (value === false || value == null || value === '') this.domNode.removeAttribute(name);
          else this.domNode.setAttribute(name, value);
          return;
        }
        super.format(name, value);
      }
    }
    TjArticleImage.blotName = 'image';
    TjArticleImage.tagName = 'IMG';
    Quill.register(TjArticleImage, true);
    Quill.__tjArticleImage = true;
  }

  // ソフト改行(<br>)を Shift+Enter で入れられるようにする。通常の Enter は段落(<p>)のまま。
  // Quill 1.x の Break blot は既定では insertEmbed で挿入できないため、挿入可能な
  // SmartBreak に差し替える（コミュニティ定番のレシピ）。二重登録を避けるためガード。
  if (!Quill.__tjSmartBreak) {
    const Embed = Quill.import('blots/embed');
    const QBreak = Quill.import('blots/break');
    class SmartBreak extends QBreak {
      length(){ return 1; }
      value(){ return '\n'; }
      insertInto(parent, ref){ Embed.prototype.insertInto.call(this, parent, ref); }
    }
    SmartBreak.blotName = 'break';
    SmartBreak.tagName = 'BR';
    Quill.register(SmartBreak, true);
    Quill.__tjSmartBreak = true;
  }

  articleQuill = new Quill('#ar-body-editor', {
    theme: 'snow',
    placeholder: '本文を書く…（📄テンプレで雛形挿入 / 画像はドラッグ&ドロップやペーストでOK / ⌘S 保存・⌘⇧F 集中モード）',
    modules: {
      toolbar: {
        container: [
          [{ 'header': [2, 3, 4, false] }],
          [{ 'font': ['', 'bebas', 'mono', 'serif', 'condensed'] }],
          [{ 'size': ['small', false, 'large', 'huge'] }],
          ['bold', 'italic', 'underline'],
          ['blockquote'],
          [{ 'align': ['', 'center', 'right'] }],
          [{ 'list': 'ordered' }, { 'list': 'bullet' }],
          ['link', 'image'],
          ['clean']
        ],
        handlers: {
          image: articleImageHandler
        }
      }
    }
  });
  articleQuill.root.addEventListener('click', (event) => {
    const img = event.target.closest('img');
    selectArticleImage(img && articleQuill.root.contains(img) ? img : null);
  });
  document.getElementById('ar-image-layout-apply')?.addEventListener('click', applyArticleImageLayout);
  document.getElementById('ar-image-layout')?.addEventListener('change', previewArticleImageLayout);
  document.getElementById('ar-image-crop')?.addEventListener('change', previewArticleImageLayout);
  document.getElementById('ar-image-zoom')?.addEventListener('input', previewArticleImageLayout);
  document.getElementById('ar-image-x')?.addEventListener('input', previewArticleImageLayout);
  document.getElementById('ar-image-y')?.addEventListener('input', previewArticleImageLayout);
  document.getElementById('ar-image-pair')?.addEventListener('click', pairSelectedArticleImage);
  document.getElementById('ar-image-trio')?.addEventListener('click', trioSelectedArticleImage);
  // Shift+Enter = ソフト改行(<br>)。既定の Enter(段落)より先に評価させるため unshift。
  const enterBindings = articleQuill.keyboard.bindings[13] || (articleQuill.keyboard.bindings[13] = []);
  enterBindings.unshift({
    key: 13, shiftKey: true,
    handler: function(range){
      const q = articleQuill;
      q.insertEmbed(range.index, 'break', true, Quill.sources.USER);
      q.setSelection(range.index + 1, Quill.sources.SILENT);
      return false;
    }
  });
  // 既存記事の <br> を読み込む(dangerouslyPasteHTML)際、既定のクリップボードは
  // <br> を段落分割(\n)に変換してしまう。break 埋め込みとして取り込み、ソフト改行を保つ。
  const QDelta = Quill.import('delta');
  articleQuill.clipboard.addMatcher('BR', () => new QDelta().insert({ break: '' }));

  // Visual で編集 → 同期処理は debounce（毎キーストロークでの
  // innerHTML シリアライズ + プレビュー再描画が入力ラグの原因だった）
  articleQuill.on('text-change', (delta, oldDelta, source) => {
    if (articleSelectedImage && !articleQuill.root.contains(articleSelectedImage)) selectArticleImage(null);
    if (source === 'user') articleQuillUserEdited = true;
    markFormDirty();                 // 軽いフラグだけ即時
    scheduleArticleEditorSync('quill');
    // 「@」または「＠」を打つと、その場でIDリンク挿入メニューを開く（ツールバーまで
    // スクロールで戻らなくてもリンクを挿せる）
    if (source === 'user'){
      const sel = articleQuill.getSelection();
      if (sel && sel.length === 0 && sel.index > 0){
        const prev = articleQuill.getText(sel.index - 1, 1);
        if (prev === '@' || prev === '＠') toggleEntityLinkMenu(sel.index - 1);
      }
    }
    updateInterviewEditButton();
  });
  articleQuill.on('selection-change', () => updateInterviewEditButton());
  // HTML source で編集 → 同様に debounce
  document.getElementById('ar-body-source').addEventListener('input', () => {
    markFormDirty();
    scheduleArticleEditorSync('source');
  });
  document.getElementById('ar-body_en')?.addEventListener('input', renderEnglishBodyAltEditor);
  // ドラッグ&ドロップ + ペースト
  setupArticleEditorDropPaste();
  setupArticleScrollGuard();
  return articleQuill;
}

/* エディタ同期の debounce（300ms）。
   シリアライズ・プレビュー・文字数計算・下書き保存を1回にまとめる */
let articleSyncTimer = null;
function scheduleArticleEditorSync(from){
  clearTimeout(articleSyncTimer);
  articleSyncTimer = setTimeout(() => runArticleEditorSync(from), 300);
}
function runArticleEditorSync(from){
  let html;
  if (from === 'source') {
    html = document.getElementById('ar-body-source').value;
    articleRawBodyHtml = html;
  } else {
    if (!articleQuill) return;
    html = normalizeArticleHtml(articleQuill.root.innerHTML);
    // Quillの再描画途中で空になることがある。ユーザーが実際に削除していない
    // 既存本文を空で上書きしない（プレビュー開閉・集中モード切替の安全策）。
    if (!html.trim() && articleLastLoadedBody.trim() && !articleQuillUserEdited) return;
    document.getElementById('ar-body-source').value = html;
  }
  refreshArticleImageSetClasses();
  renderArticleImagePairWarning();
  document.getElementById('ar-body').value = html;
  updateArticlePreview(html);
  maybeAutoFillReadTime();
  scheduleArticleDraftSave();
}
// 保存直前に未反映の同期を確定させる
/* エディタの内容を ar-body へ確定させる。

   【予約が無いときも同期すること】
   以前は `if (articleSyncTimer)` の中だけで同期していた。debounce の予約が
   無い状態（既存記事を読み込んだ直後など）では**何もせず**、
   ar-body が空のままになりうる。その状態で AI 機能を押すと
   「先に本文を書いてください」と出て、書いてあるのに動かないように見える。
   AUDIT §9-62。 */
function flushArticleEditorSync(){
  if (articleSyncTimer) {
    clearTimeout(articleSyncTimer);
    articleSyncTimer = null;
  }
  const wrap = document.getElementById('ar-editor-wrap');
  const from = wrap && wrap.classList.contains('source-mode') ? 'source' : 'quill';
  // エディタが未初期化なら何もしない（runArticleEditorSync が early return する）
  runArticleEditorSync(from);
}

// 記事本文の唯一の読み出し口。表示切替やプレビューからは呼ばず、
// 保存・コード生成の直前だけ呼ぶ。Visualが一時的に空なら既存本文を守る。
function getArticleBodyForSave(){
  const wrap = document.getElementById('ar-editor-wrap');
  if (wrap?.classList.contains('source-mode')) {
    const source = normalizeArticleHtml(document.getElementById('ar-body-source')?.value || '');
    document.getElementById('ar-body').value = source;
    return source;
  }
  const visual = normalizeArticleHtml(articleQuill?.root?.innerHTML || '');
  if (!visual.trim() && articleLastLoadedBody.trim() && !articleQuillUserEdited) {
    document.getElementById('ar-body').value = articleLastLoadedBody;
    return articleLastLoadedBody;
  }
  document.getElementById('ar-body').value = visual;
  return visual;
}

function setupArticleEditorDropPaste(){
  const editor = document.querySelector('#ar-body-editor .ql-editor');
  if (!editor) return;
  // クリップボードペースト（スクショ等）
  editor.addEventListener('paste', (e) => {
    const items = e.clipboardData && e.clipboardData.items;
    if (!items) return;
    for (let i = 0; i < items.length; i++) {
      if (items[i].type && items[i].type.indexOf('image/') === 0) {
        e.preventDefault();
        const f = items[i].getAsFile();
        if (f) uploadArticleImageFile(f);
        return;
      }
    }
  });
  // ドラッグ&ドロップ
  editor.addEventListener('dragover', (e) => {
    if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) {
      e.preventDefault();
      editor.classList.add('drag-hover');
    }
  });
  editor.addEventListener('dragleave', () => editor.classList.remove('drag-hover'));
  editor.addEventListener('drop', (e) => {
    editor.classList.remove('drag-hover');
    if (!e.dataTransfer || !e.dataTransfer.files || !e.dataTransfer.files.length) return;
    e.preventDefault();
    for (let i = 0; i < e.dataTransfer.files.length; i++) {
      const f = e.dataTransfer.files[i];
      if (f.type && f.type.indexOf('image/') === 0) {
        uploadArticleImageFile(f);
      }
    }
  });
}

// 画像アップロード共通処理（ボタン/D&D/ペーストから呼ばれる）
function uploadArticleImageFile(file){
  const id = (document.getElementById('ar-id')?.value || '').trim();
  if (!id) { toast('先に記事のIDを入力してください', 'error'); return; }
  const origMB = (file.size/1024/1024).toFixed(1);
  window.articleImageUploading = true;
  window.articleImageUploadStartedAt = Date.now();
  toast('圧縮中… ('+origMB+'MB)', 'info');
  compressImage(file).then(({ dataUrl, blob, width, height, mimeType, ext }) => {
    const compMB = (blob.size/1024/1024).toFixed(2);
    const fmtLabel = mimeType === 'image/webp' ? 'WebP' : 'JPEG';
    toast('アップロード中… '+compMB+'MB ('+fmtLabel+')', 'info');
    const filename = id + '-' + Date.now() + '.' + ext;
    const body = {
      action: 'upload_image', type: 'article-body',
      id: id, filename: filename, imageData: dataUrl, mimeType: mimeType
    };
    return fetch(GAS_URL, { method: 'POST', body: JSON.stringify(body) })
      .then(r => r.json())
      .then(d => {
        if (d.status === 'ok' || d.success) {
          toast('挿入しました ('+width+'×'+height+'). 忘れずに「変更を保存」を', 'success');
          const url = d.driveUrl || d.imagePath || ('images/articles/' + filename);
          insertImageAtCursor(url);
        } else {
          toast(d.message || 'アップロードに失敗しました', 'error');
        }
      });
  }).catch(e => {
    console.error('Image upload error:', e);
    toast('画像の処理に失敗しました：' + e.message, 'error');
  }).finally(() => { window.articleImageUploading = false; });
}

let _lastPreviewHtml = null;
function bindArticlePreviewInteractions(root){
  if (!root || root.dataset.previewInteractions === '1') return;
  root.dataset.previewInteractions = '1';
  root.addEventListener('click', event => {
    const link = event.target.closest('a[href^="#ev-"]');
    if (!link || !root.contains(link)) return;
    const target = root.querySelector(link.getAttribute('href'));
    if (!target) return;
    event.preventDefault();
    const scroller = root.closest('.ar-preview');
    let scrollTarget = target.previousElementSibling;
    while (scrollTarget && !/^H[234]$/.test(scrollTarget.tagName)) {
      scrollTarget = scrollTarget.previousElementSibling;
    }
    scrollTarget = scrollTarget || target;
    if (scroller) scroller.scrollTop = Math.max(0, scrollTarget.offsetTop - 24);
    target.setAttribute('data-preview-target', '1');
    setTimeout(() => target.removeAttribute('data-preview-target'), 900);
  });
}

let articlePreviewSync = { pairs: [], left: null, right: null, raf: 0, bound: false };
function articlePreviewMarkerPosition(el, scroller){
  const er = el.getBoundingClientRect();
  const sr = scroller.getBoundingClientRect();
  return er.top - sr.top + scroller.scrollTop;
}
function articlePreviewLeftScroller(){
  const wrap = document.getElementById('ar-editor-wrap');
  const editor = wrap?.querySelector('#ar-body-editor .ql-editor');
  if (editor && editor.scrollHeight > editor.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(editor).overflowY)) return editor;
  return wrap;
}
function articlePreviewImageKey(img){
  const raw = String(img.getAttribute('src') || '').split(/[?#]/, 1)[0];
  try { return decodeURIComponent(raw).split('/').pop().toLowerCase(); }
  catch (_) { return raw.split('/').pop().toLowerCase(); }
}
function articlePreviewBuildSyncPairs(){
  const wrap = document.getElementById('ar-editor-wrap');
  const right = document.querySelector('.ar-preview');
  const left = articlePreviewLeftScroller();
  const editor = wrap?.querySelector('#ar-body-editor .ql-editor');
  const preview = document.getElementById('ar-preview-content');
  if (!left || !right || !editor || !preview) { articlePreviewSync.pairs = []; return; }
  const leftHeadings = [...editor.querySelectorAll('h2,h3,h4')];
  const rightHeadings = [...preview.querySelectorAll('h2,h3,h4')];
  const leftImages = [...editor.querySelectorAll('img')];
  const rightImages = [...preview.querySelectorAll('img')];
  const pairs = [];
  const usedHeadings = new Set();
  leftHeadings.forEach((node, index) => {
    const text = node.textContent.trim();
    const match = rightHeadings.find((candidate, candidateIndex) => !usedHeadings.has(candidateIndex) && candidate.textContent.trim() === text)
      || rightHeadings.find((candidate, candidateIndex) => !usedHeadings.has(candidateIndex) && candidateIndex === index);
    if (match) { usedHeadings.add(rightHeadings.indexOf(match)); pairs.push([node, match]); }
  });
  const usedImages = new Set();
  leftImages.forEach((node, index) => {
    const key = articlePreviewImageKey(node);
    const match = rightImages.find((candidate, candidateIndex) => !usedImages.has(candidateIndex) && key && articlePreviewImageKey(candidate) === key)
      || rightImages.find((candidate, candidateIndex) => !usedImages.has(candidateIndex) && candidateIndex === index);
    if (match) { usedImages.add(rightImages.indexOf(match)); pairs.push([node, match]); }
  });
  const measured = pairs.map(([a, b]) => ({
    left: articlePreviewMarkerPosition(a, left), right: articlePreviewMarkerPosition(b, right)
  })).sort((a, b) => a.left - b.left);
  const maxLeft = Math.max(0, left.scrollHeight - left.clientHeight);
  const maxRight = Math.max(0, right.scrollHeight - right.clientHeight);
  const all = [{left:0, right:0}, ...measured, {left:maxLeft, right:maxRight}];
  const monotonic = [];
  all.forEach(pair => {
    const prev = monotonic[monotonic.length - 1];
    if (!prev || (pair.left > prev.left && pair.right > prev.right) || (pair.left === 0 && pair.right === 0)) monotonic.push(pair);
  });
  articlePreviewSync = {...articlePreviewSync, pairs: monotonic, left, right};
}
function articlePreviewSyncAt(leftScrollTop){
  const {pairs, right} = articlePreviewSync;
  if (!right || pairs.length < 2) return;
  const left = articlePreviewSync.left;
  const baseline = leftScrollTop + left.clientHeight / 3;
  let a = pairs[0], b = pairs[pairs.length - 1];
  for (let i = 1; i < pairs.length; i++) {
    if (baseline <= pairs[i].left) { a = pairs[i - 1]; b = pairs[i]; break; }
  }
  const span = b.left - a.left;
  const mapped = span > 0 ? a.right + (baseline - a.left) * (b.right - a.right) / span : a.right;
  right.scrollTop = Math.max(0, Math.min(right.scrollHeight - right.clientHeight, mapped - right.clientHeight / 3));
}
function articlePreviewScheduleSync(rebuild = false){
  if (rebuild) articlePreviewBuildSyncPairs();
  if (!articlePreviewSync.left || !articlePreviewSync.right) return;
  if (articlePreviewSync.raf) return;
  articlePreviewSync.raf = requestAnimationFrame(() => {
    articlePreviewSync.raf = 0;
    articlePreviewSyncAt(articlePreviewSync.left.scrollTop);
  });
}
function setupArticlePreviewScrollSync(){
  if (articlePreviewSync.bound) return;
  articlePreviewSync.bound = true;
  const wrap = document.getElementById('ar-editor-wrap');
  const editor = wrap?.querySelector('#ar-body-editor .ql-editor');
  wrap?.addEventListener('scroll', () => articlePreviewScheduleSync(), {passive:true});
  editor?.addEventListener('scroll', () => articlePreviewScheduleSync(), {passive:true});
  window.addEventListener('resize', () => articlePreviewScheduleSync(true));
}
function refreshArticlePreviewScrollSync(){
  setupArticlePreviewScrollSync();
  articlePreviewBuildSyncPairs();
  const preview = document.getElementById('ar-preview-content');
  preview?.querySelectorAll('img').forEach(img => img.addEventListener('load', () => articlePreviewScheduleSync(true), {once:true}));
  articlePreviewScheduleSync();
}
let articleFestivalSnapshot = {};
let articleFestivalEditions = null;
let articleFestivalSiteRows = [];
let articleFestivalDataRequest;
const articleFestivalSelections = Object.create(null);
const articleFestivalMissing = new Set();
const articleFestivalLookups = new Map();
const ARTICLE_FESTIVAL_MISSING_NOTICE = 'このフェスIDは見つかりません。手入力の内容で表示します';

async function lookupArticleFestival(id){
  if (articleFestivalMissing.has(id)) return null;
  if (Object.hasOwn(articleFestivalSelections, id)) return articleFestivalSelections[id];
  if (!articleFestivalLookups.has(id)) {
    const lookup = (async () => {
      const response = await fetch('/api/festivals/' + encodeURIComponent(id));
      if (response.status === 404) {
        articleFestivalMissing.add(id);
        return null;
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const record = await response.json();
      if (record.festival_id !== id || typeof record.has_page !== 'boolean' || !Array.isArray(record.editions)) {
        throw new Error('フェス情報を確認できません');
      }
      const data = globalThis.TJArticleShortcodes.publicEventFestival(record);
      articleFestivalSelections[id] = data;
      return data;
    })().finally(() => articleFestivalLookups.delete(id));
    articleFestivalLookups.set(id, lookup);
  }
  return articleFestivalLookups.get(id);
}

async function loadArticlePreviewFestivals(source){
  const events = globalThis.TJArticleShortcodes.parseEvents(source);
  const ids = new Set(events.map(event => event.festivalId).filter(Boolean));
  if (!ids.size) return;
  await loadArticleFestivalData();
  const local = new Set(articleFestivalRows().map(row => row.id));
  await Promise.allSettled([...ids].filter(id => !local.has(id) && !Object.hasOwn(articleFestivalSnapshot, id))
    .map(lookupArticleFestival));
}


function loadArticleFestivalData(){
  if (!articleFestivalDataRequest) {
    const read = async path => {
      const response = await fetch(path);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.json();
    };
    articleFestivalDataRequest = Promise.allSettled([
      read('/data/article-festivals.json').then(data => { articleFestivalSnapshot = data; }),
      read('/data/festivals.json').then(({ items }) => {
        articleFestivalSiteRows = items.map(row => ({
          id: row.ID, name: row.NAME, url: row.URL, status: row.STATUS, country: row.COUNTRY,
          image: row.IMAGE, flyer: row.FLYER, editions: row.EDITIONS, location: row.LOCATION, city: row.CITY,
          genre: row.GENRE, sound: row.SOUND,
        }));
      }),
      read('/data/editions.json').then(({ items }) => {
        articleFestivalEditions = new Map();
        items.forEach(edition => {
          const id = edition.FESTIVAL_ID;
          if (!articleFestivalEditions.has(id)) articleFestivalEditions.set(id, []);
          articleFestivalEditions.get(id).push(edition);
        });
      }),
    ]).then(results => {
      if (results.some(result => result.status === 'rejected')) articleFestivalDataRequest = undefined;
    });
  }
  return articleFestivalDataRequest;
}

function articleFestivalRows(){
  const cached = readSheetCache('festival') || [];
  return [...new Map([...articleFestivalSiteRows, ...cached].filter(row => row.id).map(row => [row.id, row])).values()];
}

function buildArticleFestivalData(festivalRows){
  const artists = (readSheetCache('artist') || ARTIST_DB || []);
  const names = new Map(artists.map(a => [String(a.id), a.name || a.id]));
  const api = globalThis.TJArticleShortcodes;
  const out = { ...articleFestivalSnapshot, ...articleFestivalSelections };
  articleFestivalMissing.forEach(id => delete out[id]);
  (festivalRows || []).forEach(row => {
    if (!row.id) return;
    let editions = row.editions;
    if (typeof editions === 'string') { try { editions = JSON.parse(editions); } catch (_) { editions = []; } }
    if (!Array.isArray(editions)) editions = [];
    const latest = editions.slice().sort((a, b) => {
      const ap = editionKeyParts(a.editionKey || a.year || a.EDITION), bp = editionKeyParts(b.editionKey || b.year || b.EDITION);
      return bp.year - ap.year || bp.seq - ap.seq;
    })[0];
    const lineup = Array.isArray(latest?.lineup) ? latest.lineup.map(id => names.get(String(id)) || String(id)).filter(Boolean) : [];
    const data = api?.siteEventFestival
      ? api.siteEventFestival(row, articleFestivalEditions?.get(row.id) ?? editions, String(row.status || '').toLowerCase() !== 'draft')
      : {};
    // シートの IMAGE は .jpg の旧表記が残っている（実ファイルは webp のみ）。
    // Publish と同じ webp() 正規化を通さないとプレビューだけ404になる（2026-09-11 実測）。
    if (row.image) data.imageHtml = '<img src="/' + esc(webp(String(row.image).replace(/^\/+/, ''))) + '" alt="" loading="lazy" decoding="async">';
    if (lineup.length) data.lineup = lineup;
    out[String(row.id)] = data;
  });
  return out;
}
function buildArticleArtistData(){
  const out = {};
  (readSheetCache('artist') || ARTIST_DB || []).forEach(row => {
    if (!row.id) return;
    const image = row.image ? webp(String(row.image).replace(/^\/+/, '')) : '';
    out[String(row.id)] = {
      name: row.name || row.id,
      genre: row.genre || '',
      place: [row.city || row.pref, row.country].filter(Boolean).join(', '),
      bio: row.bio_ja || row.bio || '',
      bioEn: row.bio_en || '',
      links: { instagram: row.instagram, soundcloud: row.soundcloud, bandcamp: row.bandcamp, website: row.website },
      ...(image ? { imageHtml: '<img src="/' + esc(image) + '" alt="" loading="lazy" decoding="async">' } : {})
    };
  });
  return out;
}

function updateArticlePreview(html, force, festivalsChecked = false, articlesChecked = false){
  const el = document.getElementById('ar-preview-content');
  if (!el) return;
  // プレビューが閉じている間は再描画しない（開いた時に反映）
  const wrap = document.getElementById('ar-editor-wrap');
  if (!force && wrap && !wrap.classList.contains('preview-mode')) return;
  // Visual editorが保持している本文を最優先にする。
  // 同期用 hidden textarea が古い/空でも、右側プレビューを空にしない。
  const visualHtml = articleQuill?.root?.innerHTML || '';
  const fallbackHtml = document.getElementById('ar-body-source')?.value || '';
  const candidates = [visualHtml, html || '', fallbackHtml].filter(Boolean);
  // Quillが画像だけの段落を省略する場合があるため、画像を最も多く含むHTMLを採用。
  // 同数ならVisual側（現在の編集内容）を優先する。
  const countImages = value => (String(value).match(/<img\b/gi) || []).length;
  // HTML タブでは Quill は切り替え前の内容。挿入直後も編集中のソースを表示する。
  const trimmed = wrap?.classList.contains('source-mode')
    ? fallbackHtml.trim()
    : String(candidates.sort((a, b) => countImages(b) - countImages(a))[0] || '').trim();
  if (!force && trimmed === _lastPreviewHtml) return;  // 強制更新時はレイアウトも再描画
  _lastPreviewHtml = trimmed;
  if (!trimmed || trimmed === '<p><br></p>') {
    el.innerHTML = '<div class="ar-prev-empty">本文を書くとここにプレビューが表示されます</div>';
  } else {
    if (!articlesChecked && /\[\[article(?:-card|-list)?:/.test(trimmed) && !readSheetCache('article')) {
      ensureSheetCache('article').then(() => {
        if (_lastPreviewHtml === trimmed) {
          _lastPreviewHtml = null;
          updateArticlePreview(undefined, false, festivalsChecked, true);
        }
      });
      return;
    }
    const articleRows = readSheetCache('article') || [];
    const entityHtml = resolveEntityLinksPreview(trimmed, articleRows);
    const shortcodeApi = globalThis.TJArticleShortcodes;
    if (shortcodeApi?.renderArticleShortcodes) {
      try {
        if (!festivalsChecked && entityHtml.includes('[[event|')) {
          loadArticlePreviewFestivals(entityHtml).then(() => {
            if (_lastPreviewHtml === trimmed) updateArticlePreview(undefined, true, true, articlesChecked);
          }).catch(error => console.warn('記事プレビューのフェス情報を確認できません', error));
        }
        const festivalRows = articleFestivalRows();
        const festivalIds = festivalRows.map(r => r.id).filter(Boolean);
        el.innerHTML = shortcodeApi.renderArticleShortcodes(entityHtml, {
          lang: document.documentElement.lang === 'en' ? 'en' : 'ja',
          festivalData: buildArticleFestivalData(festivalRows),
          artistData: buildArticleArtistData(),
          articles: articleRows, articleId: previewArticleValue_('ar-id'),
          missing: articleFestivalMissing,
          ...(festivalIds.length ? { festivalIds } : {})
        }).html;
      } catch (error) {
        el.innerHTML = '<div class="ar-prev-empty">ショートコードエラー: ' + esc(error.message) + '</div>';
      }
    } else {
      el.innerHTML = entityHtml;
    }
  }
  renderArticleFxPreview(el);
  bindArticlePreviewInteractions(el);
  const focusContent = document.getElementById('ar-focus-preview-content');
  if (focusContent) {
    focusContent.innerHTML = el.innerHTML;
    bindArticlePreviewInteractions(focusContent);
  }
  refreshArticlePreviewScrollSync();
}

// 本番記事ページと同じ画像レイアウトをCMSプレビューへ反映する
function renderArticleFxPreview(root){
  const images = Array.from(root.querySelectorAll('img'));
  let figIndex = 0;
  images.forEach((img) => {
    if (img.closest('.preview-fx-img')) return;
    if (img.closest('.tj-event, .tj-artist-card, .tj-article-card, .tj-article-row')) return;
    figIndex++;
    const originalSrc = img.getAttribute('src');
    const originalAlt = img.getAttribute('alt') || '';
    // スクロール領域内のプレビューでも既存画像を確実に表示する
    img.loading = 'eager';
    const p = img.closest('p');
    const requested = img.dataset.layout;
    const rhythm = ['contained','left','right','full','compact'].includes(requested)
      ? (requested === 'contained' ? 'preview-fx-contained' : `preview-fx-${requested}`)
      : (figIndex % 3 === 1 ? 'preview-fx-full preview-fx-bleed' : figIndex % 3 === 2 ? 'preview-fx-right' : 'preview-fx-left');
    const autoCompact = !requested && figIndex % 4 === 0 ? ' preview-fx-compact' : '';
    const fig = document.createElement('figure');
    fig.className = `preview-fx-img ${rhythm}${autoCompact}`;
    if (requested) fig.dataset.layout = requested;
    if (img.dataset.crop && img.dataset.crop !== 'none') fig.dataset.crop = img.dataset.crop;
    if (img.dataset.pairId) fig.dataset.pairId = img.dataset.pairId;
    if (img.dataset.pairSize) fig.dataset.pairSize = img.dataset.pairSize;
    fig.style.setProperty('--crop-x', (img.dataset.x || '50') + '%');
    fig.style.setProperty('--crop-y', (img.dataset.y || '50') + '%');
    if (img.dataset.zoom) {
      fig.dataset.zoom = img.dataset.zoom;
      fig.style.setProperty('--crop-zoom', img.dataset.zoom);
    }
    img.style.objectPosition = `var(--crop-x) var(--crop-y)`;
    if (img.dataset.crop && img.dataset.crop !== 'none') img.style.objectFit = 'cover';
    if (p && p.textContent.trim() === '' && p.querySelectorAll('img').length === 1) p.parentNode.replaceChild(fig, p);
    else img.parentNode.insertBefore(fig, img);
    fig.appendChild(img);
    // DOM再構成後も元画像を確実に保持する（Quill/preview変換でsrcが消えないようにする）
    if (originalSrc) img.setAttribute('src', originalSrc);
    img.setAttribute('alt', originalAlt);
    img.loading = 'eager';
    img.style.display = 'block';
    img.style.visibility = 'visible';
    const caption = document.createElement('figcaption');
    caption.className = 'preview-fx-fig';
    caption.textContent = originalAlt || `FIG.${String(figIndex).padStart(2, '0')}`;
    fig.appendChild(caption);
    const classify = () => {
      if (requested || img.dataset.crop || !img.naturalWidth || !img.naturalHeight) return;
      if (img.naturalWidth >= img.naturalHeight * 1.9) fig.classList.add('preview-fx-bleed');
      else if (img.naturalHeight > img.naturalWidth * 1.15) {
        fig.style.setProperty('--portrait-ratio', img.naturalWidth / img.naturalHeight);
        fig.classList.add('preview-fx-portrait');
      }
    };
    if (img.complete) classify(); else img.addEventListener('load', classify, {once:true});
  });
  const pairs = {};
  root.querySelectorAll('.preview-fx-img[data-pair-id]').forEach(fig => (pairs[fig.dataset.pairId] || (pairs[fig.dataset.pairId] = [])).push(fig));
  Object.values(pairs).forEach(figs => {
    const size = figs[0].dataset.pairSize === '3' ? 3 : 2;
    const continuous = figs.length === size && figs.every((fig, i) => i === 0 || articleImagesContinuous(figs[i - 1], fig));
    if (!continuous) return;
    const pair = document.createElement('div');
    pair.className = `preview-image-pair${size === 3 ? ' preview-image-trio' : ''}`;
    const firstParent = figs[0].parentNode;
    const firstAnchor = /^H[1-6]$/.test(firstParent?.tagName || '') ? firstParent : figs[0];
    firstAnchor.parentNode.insertBefore(pair, firstAnchor);
    figs.forEach(fig => pair.appendChild(fig));
  });
}

function toggleArticlePreview(){
  const wrap = document.getElementById('ar-editor-wrap');
  const btn = document.getElementById('ar-preview-toggle');
  if (!wrap) return;
  if (wrap.classList.contains('focus-mode')) {
    const prev = document.querySelector('.ar-preview');
    if (!prev) return;
    const hidden = prev.dataset.focusPreviewHidden === '1';
    if (hidden) {
      delete prev.dataset.focusPreviewHidden;
      wrap.classList.add('preview-mode');
      prev.style.display = 'block';
      prev.dataset.focusPreview = '1';
      document.getElementById('ar-focus-preview')?.classList.remove('is-hidden');
      if (btn) { btn.classList.add('active'); btn.textContent = 'プレビューを表示中'; }
      updateArticlePreview(articleQuill?.root?.innerHTML || document.getElementById('ar-body').value, true);
    } else {
      prev.dataset.focusPreviewHidden = '1';
      wrap.classList.remove('preview-mode');
      prev.style.display = 'none';
      delete prev.dataset.focusPreview;
      document.getElementById('ar-focus-preview')?.classList.add('is-hidden');
      if (btn) { btn.classList.remove('active'); btn.textContent = 'プレビュー'; }
    }
    return;
  }
  const on = wrap.classList.toggle('preview-mode');
  if (btn) { btn.classList.toggle('active', on); btn.textContent = on ? '✕ プレビューを閉じる' : 'プレビュー'; }
  if (on) {
    // 開いた瞬間に最新HTMLで更新し、画面外で気付かれないようスクロールして見せる
    updateArticlePreview(articleQuill?.root?.innerHTML || document.getElementById('ar-body').value, true);
    const prev = document.querySelector('.ar-preview');
    if (prev) requestAnimationFrame(() => { refreshArticlePreviewScrollSync(); prev.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); });
  }
}

// 本番と同じCSS/FXを使う独立プレビュー。編集画面のDOMを一切変更しない。
function previewArticleValue_(id){ return String(document.getElementById(id)?.value || '').trim(); }
function previewStripTitleMarkdown_(text){
  let value = String(text == null ? '' : text).trim();
  value = value.replace(/^```[a-z]*\n?/, '').replace(/\n?```$/, '').trim();
  value = value.replace(/^#{1,6}\s+/, '');
  for (const [re, delim] of [[/^\*\*([\s\S]+)\*\*$/, '**'], [/^\*([\s\S]+)\*$/, '*'], [/^__([\s\S]+)__$/, '__'], [/^_([\s\S]+)_$/, '_']]) {
    const match = value.match(re);
    if (match && !match[1].includes(delim)) { value = match[1].trim(); break; }
  }
  return value;
}
function previewSplitArticleTitle_(title){
  const value = String(title || '');
  const delimiter = value.search(/[｜|]/);
  return delimiter < 0 ? { short: value, sub: '' } : { short: value.slice(0, delimiter).trim(), sub: value.slice(delimiter + 1).trim() };
}
function previewFmtBuildDate_(value){
  const match = String(value || '').split('/')[0].match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return '';
  const months = ['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'];
  return `${months[Number(match[2]) - 1]} ${Number(match[3])}, ${match[1]}`;
}
function previewFmtDateDots_(value){
  const match = String(value || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  return match ? `${match[1]}.${match[2]}.${match[3]}` : '';
}
function previewImageSrc_(value){
  const source = String(value || '').trim();
  return /^(?:https?:|data:|blob:)/i.test(source) ? source : '/' + source.replace(/^\/+/, '');
}
function previewTitleHtml_(doc, title){
  const parts = previewSplitArticleTitle_(previewStripTitleMarkdown_(title));
  const h1 = doc.createElement('h1');
  const short = doc.createElement('span'); short.className = 'article-title-short'; short.textContent = parts.short; h1.appendChild(short);
  if (parts.sub) { const sub = doc.createElement('span'); sub.className = 'article-title-sub'; sub.textContent = parts.sub; h1.appendChild(sub); }
  return h1;
}
function previewHero_(doc, title){
  const image = previewArticleValue_('ar-image');
  const category = previewArticleValue_('ar-category') || 'NEWS';
  const ratio = previewArticleValue_('ar-heroRatio');
  if (!image) {
    const meta = doc.createElement('div'); meta.className = 'article-meta-top';
    const pill = doc.createElement('span'); pill.className = 'cat-pill'; pill.textContent = category; meta.appendChild(pill);
    return [meta, previewTitleHtml_(doc, title)];
  }
  const hero = doc.createElement('header'); hero.className = 'article-hero';
  if (ratio === 'auto') hero.dataset.ratio = 'auto';
  else if (/^\d+:\d+$/.test(ratio)) { hero.dataset.ratio = ratio; hero.style.aspectRatio = ratio.replace(':', '/'); }
  const img = doc.createElement('img'); img.src = previewImageSrc_(image); img.alt = previewStripTitleMarkdown_(title); img.setAttribute('fetchpriority', 'high'); img.setAttribute('decoding', 'async'); hero.appendChild(img);
  const overlay = doc.createElement('div'); overlay.className = 'article-hero-overlay';
  const chips = doc.createElement('div'); chips.className = 'article-chips';
  const pill = doc.createElement('span'); pill.className = 'cat-pill'; pill.textContent = category; chips.appendChild(pill); overlay.appendChild(chips); overlay.appendChild(previewTitleHtml_(doc, title)); hero.appendChild(overlay);
  return [hero];
}
async function previewRenderBody_(body){
  const shortcodeApi = globalThis.TJArticleShortcodes;
  const cachedArtists = readSheetCache('artist');
  const artists = Array.isArray(cachedArtists) && cachedArtists.length ? cachedArtists : (ARTIST_DB || []);
  const linkedArtists = shortcodeApi?.autolinkArtists ? shortcodeApi.autolinkArtists(String(body || ''), artists) : String(body || '');
  const articleRows = /\[\[article(?:-card|-list)?:/.test(linkedArtists) ? await ensureSheetCache('article') : [];
  const entityHtml = resolveEntityLinksPreview(linkedArtists, articleRows || []);
  if (!shortcodeApi?.renderArticleShortcodes) return entityHtml;
  await loadArticlePreviewFestivals(entityHtml);
  const festivalRows = articleFestivalRows();
  const festivalIds = festivalRows.map(r => r.id).filter(Boolean);
  return shortcodeApi.renderArticleShortcodes(entityHtml, {
    lang: 'ja', festivalData: buildArticleFestivalData(festivalRows), artistData: buildArticleArtistData(),
    articles: articleRows || [], articleId: previewArticleValue_('ar-id'),
    missing: articleFestivalMissing,
    ...(festivalIds.length ? { festivalIds } : {})
  }).html;
}
async function previewArticleFestivalAside_(inner){
  const sidebar = inner.querySelector('.article-sidebar');
  if (!sidebar) return;
  const previousOverview = sidebar.querySelector('.article-overview');
  sidebar.querySelectorAll('.article-festival, .article-related-fest, .article-overview').forEach(section => section.remove());
  const id = previewArticleValue_('ar-festivalId');
  const related = previewArticleValue_('ar-festivalRole') === 'related';
  const festival = articleFestivalRows().find(row => row.id === id && String(row.status || '').toLowerCase() !== 'draft');
  if (!festival) return;

  const [{ articleEditionFor, nextEditionFor, articleNextEdition }, { articleFestivalAsideHtml, articleFestivalNextHtml, articleFestivalOverviewHtml, fmtMetaDateJa }] = await Promise.all([
    import('/article-edition.js?v=1'), import('/article-festival-aside.js?v=1')
  ]);
  const editions = articleFestivalEditions?.get(id) || [];
  const today = newsFlashTodayJst_();
  const date = previewArticleValue_('ar-date');
  const article = { id: previewArticleValue_('ar-id'), title: previewArticleValue_('ar-title'), date, publishAt: previewArticleValue_('ar-publishAt') };
  const next = nextEditionFor(editions, today);
  const edition = related ? next : articleEditionFor(article, id, editions);
  const dateLabel = row => row ? fmtMetaDateJa(row.DATE_START, row.DATE_END) : '';
  const nextDate = related ? '' : dateLabel(articleNextEdition(edition, next, today));
  const venue = edition?.LOCATION_JA || edition?.LOCATION || edition?.LOCATION_EN || '';
  const place = edition ? [venue, related ? (edition.PREF || festival.city) : festival.city].filter(Boolean).join(related ? ', ' : ' · ') : '';
  const href = '/festivals/' + encodeURIComponent(id) + '.html';
  const image = festival.image || festival.flyer;
  const name = festival.name || id;
  const imageHtml = image ? '<img src="' + esc(previewImageSrc_(webp(image))) + '" alt="' + (related ? '' : esc(name)) + '">' : '';
  const end = edition?.DATE_END || edition?.DATE_START || '';
  const back = sidebar.querySelector('.article-sidebar-back');
  back?.insertAdjacentHTML('beforebegin', articleFestivalAsideHtml({
    related, name, href, imageHtml, date: dateLabel(edition), place, status: end >= today ? 'Upcoming' : 'Archive', nextDate
  }));
  if (related || !edition || !back) return;

  const nextHtml = nextDate ? articleFestivalNextHtml(href, nextDate) : '';
  const editionId = edition.EDITION_ID || edition.EDITION;
  if (previousOverview?.querySelector('.article-overview-source')?.textContent === 'From festivals DB · ' + editionId) {
    previousOverview.querySelector('.article-overview-next')?.remove();
    previousOverview.querySelector('.article-overview-source').insertAdjacentHTML('beforebegin', nextHtml);
    back.before(previousOverview);
    return;
  }
  const response = await fetch('/data/lineups.json');
  const { items = [] } = response.ok ? await response.json() : {};
  const lineup = items.filter(row => row.EDITION_ID === editionId && row.ACT_LABEL && String(row.STATUS || '').toLowerCase() !== 'draft')
    .map(row => '<span>' + esc(row.ACT_LABEL) + '</span>').join('<span class="article-overview-sep">, </span>');
  back.insertAdjacentHTML('beforebegin', articleFestivalOverviewHtml({
    date: dateLabel(edition), venue: [venue, festival.city].filter(Boolean).join(', '), lineup,
    genre: Array.isArray(festival.genre) ? festival.genre.join(' / ') : festival.genre,
    sound: festival.sound, status: String(edition.STATUS || '').trim(), editionId, nextHtml
  }));
}
function writeArticleSimplePreview_(win, title, body){
  const safeBody = String(body || '').replace(/<script/gi, '&lt;script');
  win.document.open();
      win.document.write(`<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><link rel="stylesheet" href="/common.css?v=72"><link rel="stylesheet" href="/detail.css?v=136"><link rel="stylesheet" href="/article-fx.css?v=30"><link rel="stylesheet" href="/article-integrated-links.css?v=2"><style>/* フォールバックでは common.js を読まないためネイティブカーソルに戻す */*{cursor:auto !important}a,button,[role="button"],summary{cursor:pointer !important}</style></head><body><main class="article-detail"><div class="article-detail-inner"><div class="article-meta-top"><span class="cat-pill">ARTICLE PREVIEW</span></div><h1>${esc(title)}</h1><div class="article-body">${safeBody}</div></div></main><script src="/article-fx.js?v=23"><\/script></body></html>`);
  win.document.close();
}
async function openArticleGeneratedPreview(){
  const win = window.open('', '_blank');
  if (!win) return toast('ポップアップがブロックされています', 'warning');
  win.document.write('<!doctype html><html><head><meta charset="utf-8"><title>読み込み中</title></head><body>読み込み中</body></html>');
  const editingId = previewArticleValue_('ar-id');
  const body = getArticleBodyForSave();
  const rawTitle = previewArticleValue_('ar-title') || 'ARTICLE PREVIEW';
  const title = previewStripTitleMarkdown_(rawTitle) || 'ARTICLE PREVIEW';
  let renderedBody;
  try {
    const artistLoad = typeof loadArtistDB === 'function' ? Promise.resolve().then(() => loadArtistDB()) : Promise.resolve();
    await Promise.race([
      artistLoad,
      new Promise(resolve => setTimeout(resolve, 5000))
    ]);
    await loadArticleFestivalData();
    renderedBody = await previewRenderBody_(body);
  } catch (error) {
    console.error('Article preview body rendering failed:', error);
    toast('ショートコードエラー: ' + (error && error.message || error), 'error');
    try { win.close(); } catch (_) {}
    return;
  }
  let templateDoc = null;
  let templateId = '';
  let templateFromRss = false;
  let templateError = '';
  const fetchTemplate = async (id) => {
    const response = await fetch('/articles/' + encodeURIComponent(id) + '.html', { cache: 'no-store' });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const html = await response.text();
    const doc = new DOMParser().parseFromString(html, 'text/html');
    if (!doc.querySelector('.article-detail-inner')) throw new Error('記事テンプレートが不正です');
    return doc;
  };
  try {
    if (editingId) {
      try { templateDoc = await fetchTemplate(editingId); templateId = editingId; } catch (error) { templateError = error.message; }
    }
    if (!templateDoc) {
      const rows = (readSheetCache('article') || []).filter(row => String(row.status || '').toLowerCase() === 'published' && row.id)
        .sort((a, b) => String(b.publishedAt || b.date || '').localeCompare(String(a.publishedAt || a.date || '')));
      for (const row of rows) {
        try { templateDoc = await fetchTemplate(row.id); templateId = String(row.id); break; } catch (error) { templateError = error.message; }
      }
    }
    if (!templateDoc) {
      try {
        const response = await fetch('/rss.xml', { cache: 'no-store' });
        if (response.ok) {
          const rssDoc = new DOMParser().parseFromString(await response.text(), 'text/xml');
          const ids = [];
          const seen = new Set();
          rssDoc.querySelectorAll('link').forEach(link => {
            const value = link.getAttribute('href') || link.textContent || '';
            const match = String(value).match(/(?:^|\/)articles\/([a-z0-9-]+)\.html(?:[?#]|$)/);
            if (match && !seen.has(match[1])) { seen.add(match[1]); ids.push(match[1]); }
          });
          for (const id of ids) {
            try { templateDoc = await fetchTemplate(id); templateId = id; templateFromRss = true; break; } catch (error) { templateError = error.message; }
          }
        }
      } catch (error) {
        templateError = error && error.message || String(error);
      }
    }
    if (!templateDoc) throw new Error(templateError || '公開済みの記事テンプレートが見つかりません');
    const doc = templateDoc;
    if (renderedBody.includes('class="tj-article-') && !doc.querySelector('link[href^="/article-integrated-links.css"]')) {
      const styles = doc.createElement('link');
      styles.rel = 'stylesheet';
      styles.href = '/article-integrated-links.css?v=2';
      doc.head.appendChild(styles);
    }
    const articleFx = doc.querySelector('script[src^="/article-fx.js"]');
    if (articleFx) articleFx.src = '/article-fx.js?v=23';
    const inner = doc.querySelector('.article-detail-inner');
    const detailStyles = doc.querySelector('link[href^="/detail.css"]');
    if (detailStyles) detailStyles.href = '/detail.css?v=136';
    await previewArticleFestivalAside_(inner);
    const oldVisual = inner.querySelector('.article-hero, .article-meta-top');
    const oldH1 = Array.from(inner.children).find(el => el.tagName === 'H1');
    if (oldH1) oldH1.remove();
    if (oldVisual) oldVisual.replaceWith(...previewHero_(doc, title));
    else inner.insertBefore(previewHero_(doc, title)[0], inner.firstChild);
    const specs = inner.querySelector('.article-specs');
    if (specs) {
      const values = [previewArticleValue_('ar-author') || 'TECHNO JAPAN 編集部', previewFmtBuildDate_(previewArticleValue_('ar-date')) || '—', (previewArticleValue_('ar-readTime') || '5') + ' MIN'];
      const updated = previewArticleValue_('ar-updatedAt');
      const date = previewArticleValue_('ar-date');
      specs.querySelectorAll('dd').forEach((dd, index) => { dd.textContent = values[index] || ''; if (index === 1 && updated && updated !== date) { const span = doc.createElement('span'); span.className = 'article-updated'; span.textContent = '更新: ' + previewFmtDateDots_(updated); dd.appendChild(span); } });
    }
    const excerpt = inner.querySelector('.article-excerpt');
    const excerptValue = previewArticleValue_('ar-excerpt');
    if (excerptValue) { if (excerpt) excerpt.textContent = excerptValue; else { const el = doc.createElement('div'); el.className = 'article-excerpt'; el.textContent = excerptValue; inner.insertBefore(el, inner.querySelector('.article-body')); } }
    else if (excerpt) excerpt.remove();
    const articleBody = inner.querySelector('.article-body');
    if (articleBody) articleBody.innerHTML = String(renderedBody).replace(/<script/gi, '&lt;script');
    const tags = previewArticleValue_('ar-tags').split(',').map(tag => tag.trim()).filter(Boolean);
    const oldTags = inner.querySelector('.article-tags');
    if (oldTags) oldTags.remove();
    if (tags.length) { const footer = inner.querySelector('.article-footer'); if (footer) { const tagWrap = doc.createElement('div'); tagWrap.className = 'article-tags'; tags.forEach(tag => { const el = doc.createElement('span'); el.className = 'article-tag'; el.textContent = '#' + tag; tagWrap.appendChild(el); }); footer.insertBefore(tagWrap, footer.firstChild); } }
    doc.title = title + ' — TECHNO JAPAN';
    doc.querySelectorAll('script[type="application/ld+json"]').forEach(script => script.remove());
    if (!doc.querySelector('meta[name="robots"]')) { const robots = doc.createElement('meta'); robots.name = 'robots'; robots.content = 'noindex'; doc.head.appendChild(robots); }
    doc.documentElement.dataset.previewId = editingId || 'article-preview';
    const label = doc.createElement('div'); label.className = 'tj-preview-label';
    label.textContent = !templateFromRss && templateId === editingId ? 'PREVIEW' : 'PREVIEW · 関連記事・関連フェスは公開時に決まります';
    label.style.cssText = 'position:fixed;left:12px;bottom:12px;pointer-events:none;z-index:2147483647;padding:6px 9px;background:rgba(8,8,8,.85);color:#fff;font:10px/1.2 monospace;letter-spacing:.08em'; doc.body.appendChild(label);
    for (const src of ['/vendor/modern-screenshot-4.7.0/index.js?v=1', '/article-preview-export.js?v=1']) {
      const script = doc.createElement('script'); script.src = src; script.defer = true; doc.head.appendChild(script);
    }
    win.document.open(); win.document.write('<!doctype html>' + doc.documentElement.outerHTML); win.document.close();
  } catch (error) {
    console.error('Article generated preview failed:', error);
    toast('本番表示テンプレートを取得できません: ' + error.message, 'warning');
    try {
      writeArticleSimplePreview_(win, title, renderedBody);
    } catch (fallbackError) { toast('簡易プレビューにも失敗しました: ' + fallbackError.message, 'error'); }
  }
}

/* ---------- 記事テンプレート ---------- */
const ARTICLE_TEMPLATES = {
  report: { label: '📍 イベントレポート', category: 'REPORT', html:
    '<p>[導入 — いつ・どこで・何が行われたか。現場の第一印象を2〜3文で]</p><p><br></p>' +
    '<h2>会場とサウンド</h2><p>[会場の様子、サウンドシステム、空間演出について]</p><p><br></p>' +
    '<h2>ハイライト</h2><p>[印象に残ったDJ/ライブセット。時間帯ごとの流れ]</p><p><br></p>' +
    '<h2>クラウドとカルチャー</h2><p>[客層、雰囲気、コミュニティとしての空気感]</p><p><br></p>' +
    '<h2>総括</h2><p>[このイベントがシーンにとって持つ意味。次回への期待]</p>' },
  interview: { label: '🎤 インタビュー', category: 'INTERVIEW', html:
    '<p>[リード — 経歴・活動・今回話を聞く理由を2〜3文で]</p>' +
    '<p>[[profile|名前|拠点;都市|レーベル;名前]]</p><p><br></p>' +
    '<h2>[章タイトル]</h2><p>[[sub|副題をここに]]</p><p>[[q|質問]]</p><p>[回答]</p><p>[[quote|印象に残った発言|名前]]</p><p><br></p>' +
    '<h2>[次の章]</h2><p>[[sub|副題をここに]]</p><p>[[q|質問]]</p><p>[回答]</p><p>[[timeline|年;出来事|年;出来事]]</p><p><br></p>' +
    '<h2>INFORMATION</h2><p>[ライブ情報やリリース情報]</p>' },
  news: { label: '⚡ ニュース', category: 'NEWS', html:
    '<p>[リード文 — 何が・いつ・どこで。1〜2文で核心を]</p><p><br></p>' +
    '<p>[詳細 — 背景、ラインナップ、注目ポイント]</p><p><br></p>' +
    '<h4>開催情報</h4><ul><li>日程: [日付]</li><li>会場: [会場名]</li><li>チケット: [価格/リンク]</li></ul>' },
  weekly: { label: '📅 週間まとめ', category: 'GUIDE', html:
    '<p>[今週の見どころを2〜3文で]</p><p><br></p>' +
    '<h2>[曜日] — [イベント名]</h2><p>[会場・出演者・ひとこと]</p><p><br></p>' +
    '<h2>[曜日] — [イベント名]</h2><p>[会場・出演者・ひとこと]</p><p><br></p>' +
    '<h2>[曜日] — [イベント名]</h2><p>[会場・出演者・ひとこと]</p>' },
  roundup: { label: '🗺 フェスまとめ', category: 'GUIDE', html:
    '<p>[リード — 地域・シーズン・このまとめの視点を2〜3文]</p><p><br></p>' +
    '[[calendar]]<p><br></p>' +
    '<h2>[国・地域名]</h2>' +
    '[[event|イベント名|2026-12-28〜2027-01-08|都市, 国|https://公式URL|出演者A;出演者B|Techno;House]]' +
    '<p>[なぜ行く価値があるかを2〜4文]</p><p><br></p>' },
  column: { label: '💭 コラム', category: 'COLUMN', html:
    '<p>[問題提起・きっかけ — なぜ今これを書くのか]</p><p><br></p>' +
    '<h2>[論点1]</h2><p>[本文]</p><p><br></p>' +
    '<h2>[論点2]</h2><p>[本文]</p><p><br></p>' +
    '<h2>これからのこと</h2><p>[結論・読者への問いかけ]</p>' },
};

function toggleTemplateMenu(){
  let menu = document.getElementById('ar-template-menu');
  if (menu){ menu.remove(); return; }
  const btn = document.getElementById('ar-template-toggle');
  if (!btn) return;
  menu = document.createElement('div');
  menu.id = 'ar-template-menu';
  menu.className = 'ar-template-menu';
  menu.innerHTML = Object.entries(ARTICLE_TEMPLATES).map(([key, t]) =>
    '<button type="button" onclick="applyArticleTemplate(\'' + key + '\')">' + t.label + '</button>'
  ).join('');
  btn.parentElement.style.position = 'relative';
  btn.insertAdjacentElement('afterend', menu);
  const close = (e) => { if (!menu.contains(e.target) && e.target !== btn){ menu.remove(); document.removeEventListener('click', close, true); } };
  setTimeout(() => document.addEventListener('click', close, true), 0);
}

function toggleInterviewBlockMenu(){
  let menu = document.getElementById('ar-interview-menu');
  if (menu){ menu.remove(); return; }
  const btn = document.getElementById('ar-interview-toggle');
  if (!btn) return;
  menu = document.createElement('div');
  menu.id = 'ar-interview-menu';
  menu.className = 'ar-template-menu ar-interview-menu';
  menu.innerHTML = [
    ['見出しの副題', 'openSubheadForm()'],
    ['プロフィール', 'openInterviewProfileForm()'],
    ['年表', 'openInterviewTimelineForm()'],
    ['発言（選んだ段落を発言に）', 'openInterviewQuoteForm()'],
    ['質問', 'openInterviewQuestionForm()']
  ].map(([label, action]) => `<button type="button" onclick="${action};document.getElementById('ar-interview-menu')?.remove()">${label}</button>`).join('');
  btn.parentElement.style.position = 'relative';
  btn.insertAdjacentElement('afterend', menu);
  const close = event => {
    if (!menu.contains(event.target) && event.target !== btn){
      menu.remove(); document.removeEventListener('click', close, true);
    }
  };
  setTimeout(() => document.addEventListener('click', close, true), 0);
}

function applyArticleTemplate(key){
  const t = ARTICLE_TEMPLATES[key];
  if (!t) return;
  const current = (document.getElementById('ar-body')?.value || '').replace(/<p><br><\/p>/g, '').trim();
  if (current && !confirm('本文にすでに内容があります。テンプレートで置き換えますか？')) return;
  setArticleBody(t.html);
  const cat = document.getElementById('ar-category');
  if (cat) cat.value = t.category;
  document.getElementById('ar-template-menu')?.remove();
  toast(t.label + ' の雛形を挿入しました', 'success');
}

/* シートデータをキャッシュから返す。無ければ get_sheet で取得してキャッシュ。
   （各セクションのタブを開いていなくても関連フェス選択や本文リンクができるように） */
function ensureSheetCache(section){
  const cached = readSheetCache(section);
  if (cached) return Promise.resolve(cached);
  return fetch(GAS_URL+'?action=get_sheet&sheet='+SHEET_MAP[section])
    .then(r=>r.json()).then(d=>{
      if (d.status==='ok' && d.rows){ writeSheetCache(section, d.rows); return d.rows; }
      return null;
    }).catch(()=>null);
}

/* ---------- 関連フェスの検索ピッカー ---------- */
function festPickerFilter(){
  const input = document.getElementById('ar-festivalId-search');
  const list  = document.getElementById('ar-festivalId-list');
  if (!input || !list) return;
  let rows = (readSheetCache('festival') || []).filter(r => r.id);
  if (rows.length === 0){
    // 未読込なら自動取得して読み込み後に再描画（手動 Refresh 不要）
    list.innerHTML = '<div class="fp-empty">フェス一覧を読み込み中…</div>';
    list.hidden = false;
    ensureSheetCache('festival').then(()=>{
      const l = document.getElementById('ar-festivalId-list');
      if (l && !l.hidden) festPickerFilter();
    });
    return;
  }
  const q = input.value.toLowerCase().trim();
  const hits = rows.filter(r => !q || String(r.name||'').toLowerCase().includes(q) || String(r.id).includes(q))
                   .slice(0, 40);
  list.innerHTML = rows.length === 0
    ? '<div class="fp-empty">フェス一覧が未読込です。FESTIVAL セクションで一度 Refresh してください。</div>'
    : (hits.length
        ? hits.map(r => '<button type="button" data-id="'+esc(r.id)+'" data-name="'+esc(r.name||r.id)+'">'+esc(r.name||r.id)+'<span class="fp-id">'+esc(r.id)+'</span></button>').join('')
        : '<div class="fp-empty">該当なし</div>');
  list.hidden = false;
}
function renderArticleFestivalRole(id, role){
  const options = document.getElementById('ar-festival-role-options');
  const value = id && /^(main|related)$/.test(role) ? role : '';
  setVal('ar-festivalRole', value);
  options.hidden = !id;
  options.querySelectorAll('input[type="radio"]').forEach(input => { input.checked = input.value === value; });
  document.getElementById('ar-festival-role-error').textContent = '';
}
function selectArticleFestivalRole(role){
  renderArticleFestivalRole(g('ar-festivalId'), role);
  markFormDirty();
  scheduleArticleDraftSave();
}
function requireArticleFestivalRole(payload){
  const needsRole = payload.festivalId && /^(published|scheduled)$/i.test(payload.status)
    && !/^(main|related)$/.test(payload.festivalRole);
  document.getElementById('ar-festival-role-error').textContent = needsRole ? '主役か関連かを選んでください' : '';
  if (needsRole) {
    openFormSectionForField('ar-festivalId-picker');
    document.querySelector('#ar-festival-role-options input[type="radio"]').focus();
  }
  return !needsRole;
}
function renderFestPickerSelection(id, name){
  const sel = document.getElementById('ar-festivalId-selected');
  sel.innerHTML = '◆ ' + esc(name || id) + ' <span style="opacity:.45;font-family:var(--font-mono);font-size:.75em">' + esc(id) + '</span>'
                + '<button type="button" class="fp-clear" onclick="festPickerClear()" title="解除">×</button>';
  sel.hidden = false;
  document.getElementById('ar-festivalId-search').value = '';
  document.getElementById('ar-festivalId-list').hidden = true;
}
function festPickerSelect(id, name){
  const role = g('ar-festivalId') === id ? g('ar-festivalRole') : '';
  setVal('ar-festivalId', id);
  renderFestPickerSelection(id, name);
  renderArticleFestivalRole(id, role);
  markFormDirty();
  scheduleArticleDraftSave();
  if (typeof newsFlashShowFestival_ === 'function') newsFlashShowFestival_();
}
function festPickerClear(userAction = true){
  setVal('ar-festivalId', '');
  document.getElementById('ar-festivalId-selected').hidden = true;
  renderArticleFestivalRole('', '');
  if (userAction) {
    markFormDirty();
    scheduleArticleDraftSave();
  }
  if (typeof newsFlashShowFestival_ === 'function') newsFlashShowFestival_();
}

/* ---------- 記事イベントカード用フェス検索ピッカー ---------- */
function eventFestPickerFilter(){
  const input = document.getElementById('ar-event-festival-search');
  const list = document.getElementById('ar-event-festival-list');
  if (!input || !list) return;
  const query = input.value.toLowerCase().trim();
  const local = articleFestivalRows();
  const byId = new Map(Object.entries({ ...articleFestivalSnapshot, ...articleFestivalSelections }));
  local.filter(row => row.id).forEach(row => byId.set(row.id, row));
  const hits = [...byId].filter(([id, row]) =>
    id.includes(query) || String(row.name || '').toLowerCase().includes(query)
  ).slice(0, 40);
  if (/^[a-z0-9-]+$/.test(query) && !byId.has(query)) hits.push([query, { name: '公開 API で確認' }]);
  list.innerHTML = hits.length
    ? hits.map(([id, row]) => '<button type="button" data-id="'+esc(id)+'">'+esc(row.name || id)+'<span class="fp-id">'+esc(id)+'</span></button>').join('')
    : '<div class="fp-empty">該当なし</div>';
  list.hidden = false;
}

const EVENT_FEST_DATE_FIELDS = ['start', 'end', 'month'];
const EVENT_FEST_AUTO_FIELDS = ['name', ...EVENT_FEST_DATE_FIELDS, 'place', 'url'];

function clearEventFestAutoFields(picker, field){
  for (const key of picker.autoFields) field(key).value = '';
  picker.autoFields.clear();
}

async function eventFestPickerSelect(id){
  const picker = document.getElementById('ar-event-festival-picker');
  const dialog = picker.closest('.dialog-box');
  const insert = dialog.querySelector('#ar-event-insert');
  const api = globalThis.TJArticleShortcodes;
  const request = Symbol();
  picker.eventSelection = request;
  insert.disabled = true;
  dialog.querySelector('#ar-event-festival-warning').textContent = '';
  try {
    await loadArticleFestivalData();
    const rows = articleFestivalRows();
    const row = rows.find(festival => String(festival.id) === id);
    const data = row ? buildArticleFestivalData([row])[id] : await lookupArticleFestival(id);
    if (!picker.isConnected || picker.eventSelection !== request) return;
    const field = key => dialog.querySelector('#ar-event-' + key);
    clearEventFestAutoFields(picker, field);
    const fill = (key, value) => {
      if (!value || picker.manualFields.has(key) || field(key).value.trim()) return;
      field(key).value = value;
      picker.autoFields.add(key);
    };
    const latest = data?.editions.filter(edition => api.editionDate(edition))
      .sort((a, b) => b.start.localeCompare(a.start))[0];
    const earliestInput = field('month').value || field('start').value;
    const date = earliestInput ? api.editionDate({ start: earliestInput, end: field('end').value })
      : latest && api.editionDate(latest);
    const lang = document.documentElement.lang === 'en' ? 'en' : 'ja';
    const name = row?.name || data?.name || id;
    if (data) fill('name', name);
    if (data && date) {
      const event = api.resolveEvent({ festivalId: id, date, place: '', url: '' }, data, lang);
      fill('start', event.date.start);
      fill('month', event.date.tba);
      fill('end', event.date.end !== event.date.start ? event.date.end : '');
      if (!picker.manualFields.has('place') && !field('place').value.trim()) {
        const edition = api.selectEventEdition(date, data.editions);
        const country = String(edition?.country || '').trim().toUpperCase();
        let place = event.place.trim();
        if (!place && edition && country !== 'JP') {
          const countryName = /^[A-Z]{2}$/.test(country)
            ? new Intl.DisplayNames(['en'], {type:'region', fallback:'none'}).of(country)
            : '';
          const venue = lang === 'ja' ? edition.locationJa || edition.location : edition.location || edition.locationJa;
          const parts = [venue, edition.city || row?.city, countryName]
            .map(value => String(value || '').replace(/[|\s]+/g, ' ').trim()).filter(Boolean);
          const seen = new Set();
          place = parts.filter(part => {
            const key = part.toLowerCase();
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
          }).join(', ');
        }
        fill('place', place.replace(/\|/g, ' '));
      }
      fill('url', event.url);
    } else if (data) {
      fill('url', api.safeUrl(data.url));
    }
    dialog.dispatchEvent(new Event('input', {bubbles:true}));
    field('festivalId').value = id;
    const selected = field('festival-selected');
    selected.innerHTML = '◆ ' + esc(name) + ' <span class="fp-id">' + esc(id) + '</span>'
      + '<button type="button" class="fp-clear" onclick="eventFestPickerClear()" title="解除">×</button>';
    selected.hidden = false;
    field('festival-warning').textContent = data ? '' : ARTICLE_FESTIVAL_MISSING_NOTICE;
    field('festival-search').value = '';
    field('festival-list').hidden = true;
  } catch (error) {
    if (picker.isConnected && picker.eventSelection === request) toast('フェス情報を取得できません: ' + error.message, 'error');
  } finally {
    if (picker.eventSelection === request) insert.disabled = false;
  }
}
function eventFestPickerClear(){
  const picker = document.getElementById('ar-event-festival-picker');
  picker.eventSelection = null;
  clearEventFestAutoFields(picker, key => document.getElementById('ar-event-' + key));
  picker.closest('.dialog-box').querySelector('#ar-event-insert').disabled = false;
  document.getElementById('ar-event-festivalId').value = '';
  document.getElementById('ar-event-festival-selected').hidden = true;
  document.getElementById('ar-event-festival-warning').textContent = '';
}
/* 編集を開いた時などに、保存済みIDから選択表示を復元する */
function festPickerSetValue(id, role = ''){
  if (!id){ festPickerClear(false); return; }
  setVal('ar-festivalId', id);
  renderArticleFestivalRole(id, role);
  const cached = readSheetCache('festival');
  const r = (cached || []).find(x => x.id === id);
  renderFestPickerSelection(id, r && r.name);
  if (typeof newsFlashShowFestival_ === 'function') newsFlashShowFestival_();
  if (!cached){
    // 名前がキャッシュに無ければ取得して選択表示を更新
    ensureSheetCache('festival').then(rows=>{
      const rr = (rows||[]).find(x => x.id === id);
      if (rr && rr.name && document.getElementById('ar-festivalId').value === id) renderFestPickerSelection(id, rr.name);
    });
  }
}
function entityPickerConfig(entity) {
  return entity === 'artistVenue'
    ? { source: 'venue', field: 'a-venueIds' }
    : { source: entity, field: 'ar-' + entity + 'Ids' };
}
function entityPickerRows(entity) { return readSheetCache(entityPickerConfig(entity).source) || []; }

// 関連アーティストの一括入力は、表示用の表記と保存用のIDを分離する。
function artistBulkKey(s){
  return String(s ?? '').normalize('NFKC').toLocaleLowerCase().replace(/\s+/g,' ').trim();
}
function artistBulkCompactKey(s){ return artistBulkKey(s).replace(/[\s._-]/g,''); }
function artistBulkSplit(text){
  const seen = new Set();
  return String(text ?? '').split(/[,，、;；\r\n]+/).map(s=>s.trim()).filter(Boolean).filter(token=>{
    const key=artistBulkKey(token); if(seen.has(key)) return false; seen.add(key); return true;
  });
}
function artistBulkRowName(row){ return String(row?.name || row?.NAME || row?.name_en || row?.NAME_EN || row?.id || ''); }
function artistBulkMatch(tokens, rows, selectedIds){
  const selected=new Set(Array.from(selectedIds || [], id=>String(id)));
  const matched=[], already=[], ambiguous=[], unmatched=[];
  const hitFor=(token, compact)=>{
    const key=compact ? artistBulkCompactKey(token) : artistBulkKey(token);
    return rows.filter(row=>[row?.id,row?.name,row?.name_en,row?.NAME,row?.NAME_EN].some(v=>v!=null && (compact ? artistBulkCompactKey(v) : artistBulkKey(v))===key));
  };
  const matchedIds=new Set();
  for(const token of tokens || []){
    let hits=hitFor(token,false);
    if(!hits.length) hits=hitFor(token,true);
    const byId=new Map(hits.map(row=>[String(row.id),row]));
    if(!byId.size){ unmatched.push(token); continue; }
    if(byId.size>1){ ambiguous.push({token,ids:[...byId.keys()]}); continue; }
    const [id,row]=byId.entries().next().value;
    const item={token,id,name:artistBulkRowName(row)};
    if(selected.has(id)) already.push(item);
    else if(!matchedIds.has(id)){ matched.push(item); matchedIds.add(id); }
  }
  return {matched,already,ambiguous,unmatched};
}
function artistBulkDecodeHtml(value){
  return String(value ?? '').replace(/&(amp|lt|gt|quot|#39|nbsp);/gi,(m,n)=>({amp:'&',lt:'<',gt:'>',quot:'"','#39':"'",nbsp:' '}[n.toLowerCase()] ?? m));
}
function artistBulkPlainText(bodyHtml){
  return artistBulkDecodeHtml(String(bodyHtml ?? '').replace(/<(?:br|\/p|\/div|\/li|\/h[1-6]|\/blockquote|\/article|\/aside)\b[^>]*>/gi,' ').replace(/<[^>]*>/g,''));
}
function artistBodyScan(bodyHtml, rows, selectedIds){
  const source=String(bodyHtml ?? ''), byId=new Map((rows||[]).filter(r=>r?.id).map(r=>[String(r.id),r]));
  const occurrences=[];
  const add=(id,index)=>{ id=String(id); if(byId.has(id) && !occurrences.some(o=>o.id===id)) occurrences.push({id,index}); };
  const explicit=/\[\[artist(?:-card)?:([^\]|\s]+)(?:\|[^\]]*)?\]\]|(?:https?:\/\/techno-japan\.media)?\/artists\/([^"'<>\s/]+)\.html/gi;
  let m; while((m=explicit.exec(source))) add(m[1]||m[2],m.index);
  const api=globalThis.TJArticleShortcodes;
  if(api?.autolinkArtists){
    const plain=artistBulkPlainText(source);
    const linked=api.autolinkArtists(plain.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])),rows||[]);
    const re=/href=["']\/artists\/([^"']+)\.html["']/gi;
    while((m=re.exec(linked))){
      const id=decodeURIComponent(m[1]);
      const row=byId.get(id), name=artistBulkRowName(row);
      const at=name ? plain.toLocaleLowerCase().indexOf(name.toLocaleLowerCase()) : plain.length;
      add(id,at<0 ? plain.length : at);
    }
  }
  occurrences.sort((a,b)=>a.index-b.index);
  const selected=new Set(Array.from(selectedIds||[],id=>String(id))), found=[], already=[];
  occurrences.forEach(({id})=>{ const row=byId.get(id), item={id,name:artistBulkRowName(row)}; (selected.has(id)?already:found).push(item); });
  return {found,already};
}
function artistBulkClear(){
  const input=document.getElementById('ar-artistIds-bulk-input'), result=document.getElementById('ar-artistIds-bulk-result');
  if(input) input.value=''; if(result){result.innerHTML='';result.hidden=true;}
}
function artistBulkResult(html){ const el=document.getElementById('ar-artistIds-bulk-result'); if(el){el.innerHTML=html;el.hidden=false;} }
function artistBulkAdd(){
  const input=document.getElementById('ar-artistIds-bulk-input');
  const tokens=artistBulkSplit(input?.value||''), rows=entityPickerRows('artist');
  const result=artistBulkMatch(tokens,rows,g('ar-artistIds').split(',').filter(Boolean));
  result.matched.forEach(x=>entityPickerSelect('artist',x.id,x.name));
  const failed=new Set([...result.unmatched,...result.ambiguous.map(x=>x.token)]);
  if(input) input.value=tokens.filter(x=>failed.has(x)).join(', ');
  const lines=[]; if(result.matched.length) lines.push('追加 '+result.matched.length+'件'); if(result.already.length) lines.push('既に選択済み '+result.already.length+'件');
  if(result.unmatched.length) lines.push('<span class="bulk-warn">未登録：'+result.unmatched.map(esc).join('、')+'</span>');
  if(result.ambiguous.length) lines.push('<span class="bulk-warn">候補が複数：'+result.ambiguous.map(x=>esc(x.token)+'（'+x.ids.map(esc).join(' / ')+'）').join('、')+'</span>');
  artistBulkResult(lines.join('<br>')||'追加する候補がありません');
}
function artistBulkScan(){
  const rows=entityPickerRows('artist'), body=getArticleBodyForSave(), result=artistBodyScan(body,rows,g('ar-artistIds').split(',').filter(Boolean));
  if(!result.found.length){ artistBulkResult((result.already.length?'既に選択済み '+result.already.length+'件<br>':'')+'本文に登録済みアーティストは見つかりませんでした'); return; }
  artistBulkResult((result.already.length?'既に選択済み '+result.already.length+'件<br>':'')+result.found.map(x=>'<label><input type="checkbox" data-artist-bulk-id="'+esc(x.id)+'" checked> '+esc(x.name)+' <span class="fp-id">'+esc(x.id)+'</span></label>').join('')+'<button type="button" class="btn btn-sm bulk-scan-add" data-artist-bulk="add-selected">選んだものを追加</button>');
}
function artistBulkAddSelected(){
  document.querySelectorAll('#ar-artistIds-bulk-result input[data-artist-bulk-id]:checked').forEach(box=>{
    const row=entityPickerRows('artist').find(r=>String(r.id)===box.dataset.artistBulkId); if(row) entityPickerSelect('artist',String(row.id),artistBulkRowName(row));
  });
  artistBulkResult('選択したアーティストを追加しました');
}
function entityPickerFilter(entity) {
  const cfg = entityPickerConfig(entity);
  const input = document.getElementById(cfg.field + '-search');
  const list = document.getElementById(cfg.field + '-list');
  if (!input || !list) return;
  const rows = entityPickerRows(entity).filter((row) => row.id);
  if (!rows.length) {
    list.innerHTML = '<div class="fp-empty">一覧を読み込み中…</div>';
    list.hidden = false;
    ensureSheetCache(cfg.source).then(() => { if (!list.hidden) entityPickerFilter(entity); });
    return;
  }
  const q = input.value.toLocaleLowerCase().trim();
  const selected = new Set(g(cfg.field).split(',').filter(Boolean));
  const hits = rows.filter((row) => {
    const names = [row.name, row.name_en, row.NAME, row.NAME_EN, row.id].filter(Boolean).map(String).join(' ').toLocaleLowerCase();
    return (!q || names.includes(q)) && !selected.has(String(row.id));
  }).slice(0, 40);
  list.innerHTML = hits.length
    ? hits.map((row) => '<button type="button" data-picker-entity="'+entity+'" data-id="'+esc(row.id)+'" data-name="'+esc(row.name || row.name_en || row.id)+'">'+esc(row.name || row.name_en || row.id)+'<span class="fp-id">'+esc(row.id)+'</span></button>').join('')
    : '<div class="fp-empty">該当なし</div>';
  list.hidden = false;
}
function entityPickerSelect(entity, id, name) {
  const cfg = entityPickerConfig(entity);
  const input = document.getElementById(cfg.field);
  const ids = input.value.split(',').map((value) => value.trim()).filter(Boolean);
  if (!ids.includes(id)) ids.push(id);
  input.value = ids.join(',');
  const selected = document.getElementById(cfg.field + '-selected');
  selected.innerHTML = ids.map((value) => '<span class="entity-chip">'+esc((value === id ? name : (entityPickerRows(entity).find((row) => String(row.id) === value)?.name || value)))+' <button type="button" class="fp-clear" data-picker-remove="'+esc(value)+'" data-picker-entity="'+entity+'" title="解除">×</button></span>').join('');
  selected.hidden = false;
  document.getElementById(cfg.field + '-search').value = '';
  document.getElementById(cfg.field + '-list').hidden = true;
  markFormDirty();
}
function entityPickerRemove(entity, id) {
  const cfg = entityPickerConfig(entity);
  const ids = g(cfg.field).split(',').filter((value) => value && value !== id);
  document.getElementById(cfg.field).value = ids.join(',');
  entityPickerRender(entity);
  markFormDirty();
}
function entityPickerRender(entity) {
  const cfg = entityPickerConfig(entity);
  const input = document.getElementById(cfg.field);
  const selected = document.getElementById(cfg.field + '-selected');
  if (!input || !selected || !input.value) { if (selected) selected.hidden = true; return; }
  selected.innerHTML = input.value.split(',').filter(Boolean).map((id) => {
    const row = entityPickerRows(entity).find((item) => String(item.id) === id);
    return '<span class="entity-chip">'+esc(row?.name || id)+' <button type="button" class="fp-clear" data-picker-remove="'+esc(id)+'" data-picker-entity="'+entity+'" title="解除">×</button></span>';
  }).join('');
  selected.hidden = false;
}
function entityPickerSetValue(entity, value) {
  const cfg = entityPickerConfig(entity);
  const ids = (Array.isArray(value) ? value : String(value || '').split(',')).map((id) => String(id).trim()).filter(Boolean);
  const input = document.getElementById(cfg.field);
  if (!input) return;
  input.value = [...new Set(ids)].join(',');
  if(entity==='artist') artistBulkClear();
  entityPickerRender(entity);
  if (!entityPickerRows(entity).length) ensureSheetCache(cfg.source).then(() => entityPickerRender(entity));
}
document.addEventListener('click', (event) => {
  const bulk=event.target.closest('[data-artist-bulk]');
  if(bulk){ const action=bulk.dataset.artistBulk; if(action==='add') ensureSheetCache('artist').then(()=>artistBulkAdd()); else if(action==='scan') ensureSheetCache('artist').then(()=>artistBulkScan()); else if(action==='add-selected') artistBulkAddSelected(); return; }
  const button = event.target.closest('[data-picker-entity][data-id]');
  if (button) entityPickerSelect(button.dataset.pickerEntity, button.dataset.id, button.dataset.name);
  const remove = event.target.closest('[data-picker-remove]');
  if (remove) entityPickerRemove(remove.dataset.pickerEntity, remove.dataset.pickerRemove);
});
document.addEventListener('click', e => {
  const wrap = document.getElementById('ar-festivalId-picker');
  const list = document.getElementById('ar-festivalId-list');
  if (!wrap || !list) return;
  if (wrap.contains(e.target)){
    const b = e.target.closest('#ar-festivalId-list button[data-id]');
    if (b) festPickerSelect(b.dataset.id, b.dataset.name);
  } else {
    list.hidden = true;
  }
});

/* ---------- 記事内の ID リンク挿入 ----------
   本文にショートコード [[festival:rural]] / [[artist:dj-nobu]] / [[venue:womb]] を
   挿入する。表示時に各詳細ページへのリンクに変換される（news.html と
   build-detail-pages.mjs 側で解決）。 */
function toggleEntityLinkMenu(caretIndex){
  const atCaret = typeof caretIndex === 'number';   // @/＠ トリガーならキャレット位置に出す
  let menu = document.getElementById('ar-entity-menu');
  if (menu){ menu.remove(); if (!atCaret) return; }  // ボタンはトグル、@は開き直し
  const btn = document.getElementById('ar-entity-toggle');
  if (!btn && !atCaret) return;

  // 候補リスト: フェス/ヴェニューはシートキャッシュ、アーティストは ARTIST_DB
  const opts = [];
  (readSheetCache('festival') || []).forEach(r => r.id && opts.push({type:'festival', id:r.id, name:r.name||r.id}));
  (ARTIST_DB || []).forEach(a => a.id && opts.push({type:'artist', id:a.id, name:a.name||a.id}));
  (readSheetCache('venue') || []).forEach(r => r.id && opts.push({type:'venue', id:r.id, name:r.name||r.id}));

  menu = document.createElement('div');
  menu.id = 'ar-entity-menu';
  menu.className = 'ar-template-menu';
  menu.style.minWidth = '300px';
  menu.innerHTML =
    '<div style="padding:10px 14px 6px;font-family:var(--font-mono);font-size:.6rem;letter-spacing:.1em;color:var(--text3)">本文にリンクやカードを挿入（名前で検索）</div>' +
    '<input id="ar-entity-search" type="text" placeholder="例: rural / DJ NOBU / womb" style="margin:0 10px 8px;padding:8px 10px;background:var(--bg3);border:1px solid var(--border);border-radius:4px;color:var(--text);font-size:.85rem">' +
    '<div id="ar-entity-results" style="max-height:260px;overflow-y:auto"></div>';
  if (atCaret){
    // キャレットのビューポート座標に固定配置（スクロール位置に依存しない）
    const selc = window.getSelection();
    let r = selc && selc.rangeCount ? selc.getRangeAt(0).getBoundingClientRect() : null;
    if (!r || (!r.width && !r.height && !r.top)){
      const q = initArticleEditor(); const b = q.getBounds(caretIndex); const cr = q.container.getBoundingClientRect();
      r = { left: cr.left + b.left, bottom: cr.top + b.top + b.height };
    }
    menu.style.position = 'fixed';
    menu.style.left = Math.max(8, Math.min(r.left, window.innerWidth - 340)) + 'px';
    menu.style.top = (r.bottom + 6) + 'px';
    menu.style.zIndex = '1000';
    document.body.appendChild(menu);
  } else {
    btn.parentElement.style.position = 'relative';
    btn.insertAdjacentElement('afterend', menu);
  }

  const results = menu.querySelector('#ar-entity-results');
  const icon = {festival:'◆', artist:'△', venue:'○'};
  function render(q){
    q = (q||'').toLowerCase().trim();
    const hits = opts.filter(o => !q || o.name.toLowerCase().includes(q) || o.id.includes(q)).slice(0, 30);
    results.innerHTML = hits.length
      ? hits.map(o => o.type === 'artist'
        ? '<span style="display:flex;align-items:center;gap:4px"><button type="button" data-type="artist" data-id="'+o.id+'" data-name="'+esc(o.name)+'" style="flex:1">'+icon[o.type]+' '+esc(o.name)+' <span style="opacity:.4;font-size:.7em">artist</span></button><button type="button" data-type="artist-card" data-id="'+o.id+'" data-name="'+esc(o.name)+'" title="カードを挿入" style="font-size:.7em;padding:4px 6px">▣ カード</button></span>'
        : '<button type="button" data-type="'+o.type+'" data-id="'+o.id+'" data-name="'+esc(o.name)+'">'+icon[o.type]+' '+esc(o.name)+' <span style="opacity:.4;font-size:.7em">'+o.type+'</span></button>').join('')
      : '<div style="padding:10px 14px;color:var(--text3);font-size:.8rem">'+(opts.length ? '該当なし' : 'データ未読込 — 各セクションで一度 Refresh してください')+'</div>';
  }
  render('');
  const searchEl = menu.querySelector('#ar-entity-search');
  searchEl.addEventListener('input', e => render(e.target.value));

  // フェス/ヴェニューがキャッシュに無ければ取得して候補に追加（各タブを開いていなくても
  // リンクできるように）。アーティストは ARTIST_DB を都度ロードする。
  ['festival','venue'].forEach(sec => {
    if (readSheetCache(sec)) return;
    fetch(GAS_URL+'?action=get_sheet&sheet='+SHEET_MAP[sec])
      .then(r=>r.json()).then(d=>{
        if (d.status==='ok' && d.rows){
          writeSheetCache(sec, d.rows);
          d.rows.forEach(r => r.id && opts.push({type:sec, id:r.id, name:r.name||r.id}));
          if (document.getElementById('ar-entity-menu')) render(searchEl.value);
        }
      }).catch(()=>{});
  });
  if (!(ARTIST_DB && ARTIST_DB.length) && typeof loadArtistDB === 'function'){
    loadArtistDB().then(() => {
      (ARTIST_DB||[]).forEach(a => a.id && !opts.some(o=>o.type==='artist'&&o.id===a.id) && opts.push({type:'artist', id:a.id, name:a.name||a.id}));
      if (document.getElementById('ar-entity-menu')) render(searchEl.value);
    });
  }
  results.addEventListener('click', e => {
    const b = e.target.closest('button[data-id]');
    if (!b) return;
    if (atCaret){
      // トリガーの @/＠ を消してからリンクを挿入
      const q = initArticleEditor();
      q.deleteText(caretIndex, 1, 'user');
      q.setSelection(caretIndex, 0, 'silent');
    }
    if (b.dataset.type === 'artist-card') {
      insertArticleShortcode('[[artist-card:' + b.dataset.id + ']]');
      toast(b.dataset.name + ' のカードを挿入しました', 'success');
    } else {
      insertEntityShortcode(b.dataset.type, b.dataset.id, b.dataset.name);
    }
    menu.remove();
    document.removeEventListener('keydown', onEsc, true);
  });
  setTimeout(() => menu.querySelector('#ar-entity-search').focus(), 0);
  const close = (e) => { if (!menu.contains(e.target) && e.target !== btn){ menu.remove(); document.removeEventListener('click', close, true); document.removeEventListener('keydown', onEsc, true); } };
  const onEsc = (e) => { if (e.key === 'Escape'){ menu.remove(); document.removeEventListener('click', close, true); document.removeEventListener('keydown', onEsc, true); if (atCaret) initArticleEditor().focus(); } };
  setTimeout(() => { document.addEventListener('click', close, true); document.addEventListener('keydown', onEsc, true); }, 0);
}

/* 本文には実際の <a> を挿し込む。エディタ上でも「Rural」のように
   名前で読めるので、[[festival:rural]] という生の記号より分かりやすい。
   （旧記事のショートコードも表示側で解決し続けるので互換は保たれる） */
/* 貼り付け・リンク挿入で本文の表示位置が動かないようにする。

   Quill は挿入のあと「入力位置を見せる」ためにスクロールする
   （setSelection → scrollIntoView）。加えて貼り付け時には画面外の隠し要素
   （.ql-clipboard）へ一瞬フォーカスを移すため、スクロールできる親要素も動く。
   実測では 1回の貼り付け／挿入で 70px ずれた（2026-08-08 / AUDIT §9-56）。

   打つ手として「Quill に正しいスクロール要素を教える」も試したが、
   .ql-editor は Quill 標準CSSで overflow-y:auto を持ち、既定（エディタ自身）が
   そもそも正しかった。**設定の問題ではなく、動かすこと自体が仕様**なので、
   動いた分を戻す。

   元々見えていた位置を保つだけなので、入力位置が画面外へ消えることはない
   （貼り付け前に見えていた＝貼り付け後も見えている）。

   スクロールしうる要素は状況で変わる:
     通常      .main（body は overflow:hidden）
     集中モード .ar-editor-wrap（position:fixed + overflow-y:auto）
     どちらでも .ql-editor（内容が高さを超えたとき）
   全部まとめて保存・復元する。

   復元を3回に分けているのは、Quill が同期・非同期の両方で動かすため。
   1回だけだと、あとから来る分を取りこぼす。 */
function preserveArticleScroll(run){
  const targets = [
    document.querySelector('#ar-body-editor .ql-editor'),
    document.getElementById('ar-editor-wrap'),
    document.querySelector('.main'),
  ].filter(Boolean);
  const saved = targets.map((el) => [el, el.scrollTop]);
  const restore = () => saved.forEach(([el, top]) => { if (el.scrollTop !== top) el.scrollTop = top; });
  try {
    return run();
  } finally {
    restore();
    requestAnimationFrame(restore);
    setTimeout(restore, 80);
  }
}

/* 貼り付け（文字・画像とも）。Quill 自身の paste 処理より先に位置を控える。 */
function setupArticleScrollGuard(){
  const editor = document.querySelector('#ar-body-editor .ql-editor');
  if (!editor || editor.dataset.scrollGuard) return;
  editor.dataset.scrollGuard = '1';
  editor.addEventListener('paste', () => {
    // ここで戻すと Quill の処理前になるので、処理が終わる頃に戻す
    preserveArticleScroll(() => {});
  }, true);
  editor.addEventListener('drop', () => { preserveArticleScroll(() => {}); }, true);
}

function insertEntityShortcode(type, id, name){
  const dir = type === 'article' ? 'articles' : type + 's';
  const href = '/' + dir + '/' + id + '.html';
  const label = name || id;
  const q = initArticleEditor();
  if (q) preserveArticleScroll(() => {
    const range = q.getSelection(true) || { index: q.getLength() };
    // 選択中のテキストがあればそれをリンク化、なければ名前を挿入してリンク化
    if (range.length > 0){
      q.formatText(range.index, range.length, 'link', href, 'user');
      q.setSelection(range.index + range.length);
    } else {
      q.insertText(range.index, label, 'user');
      q.formatText(range.index, label.length, 'link', href, 'user');
      // 直後のスペースはリンクに含めない（含めると下線が伸びて不格好）
      q.insertText(range.index + label.length, ' ', { link: false }, 'user');
      q.setSelection(range.index + label.length + 1);
    }
    scheduleArticleEditorSync('quill');
  });
  toast(label + ' へのリンクを挿入しました', 'success');
}

function insertArticleShortcode(text, options = {}){
  const value = String(text || '').trim();
  if (!value) return;
  const insertion = value + '\n';
  const wrap = document.getElementById('ar-editor-wrap');
  if (wrap?.classList.contains('source-mode')) {
    const source = document.getElementById('ar-body-source');
    if (!source) return;
    const start = source.selectionStart ?? source.value.length;
    const end = source.selectionEnd ?? start;
    if (options.embed) {
      // 編集中の段落だけを分割する。HTML 全体を再シリアライズしない。
      const paragraph = Array.from(source.value.matchAll(/<p(?:\s[^>]*)?>[\s\S]*?<\/p>/gi))
        .find(m => m.index < start && end < m.index + m[0].length);
      const from = paragraph?.index ?? start;
      const to = paragraph ? from + paragraph[0].length : end;
      const fragment = source.value.slice(from, start) + esc(value) + source.value.slice(end, to);
      const block = globalThis.TJArticleShortcodes.replaceEmbedBlocks(fragment, raw => '<p>[[embed|' + raw + ']]</p>');
      source.setRangeText(block, from, to, 'end');
    } else if (options.articleBlock) {
      const paragraph = Array.from(source.value.matchAll(/<p(?:\s[^>]*)?>[\s\S]*?<\/p>/gi))
        .find(match => match.index < start && start < match.index + match[0].length);
      const offset = paragraph ? paragraph.index + paragraph[0].length : start;
      source.setRangeText('<p>' + esc(value) + '</p>\n', offset, paragraph ? offset : end, 'end');
    } else {
      source.setRangeText(insertion, start, end, 'end');
    }
    source.dispatchEvent(new Event('input', { bubbles: true }));
    updateArticlePreview(source.value, true);
    return;
  }
  const q = initArticleEditor();
  if (!q) return;
  preserveArticleScroll(() => {
    let range = options.range || q.getSelection(true) || { index: q.getLength(), length: 0 };
    if (range.length) {
      q.deleteText(range.index, range.length, 'user');
      range = { index: range.index, length: 0 };
    }
    let index = range.index;
    const [line, offset] = q.getLine(index) || [null, 0];
    const lineStart = line ? index - offset : index;
    const lineLength = line?.length?.() || 1;
    const lineText = line?.domNode?.textContent || '';
    const lineHasEmbed = !!line?.domNode?.querySelector?.('img,video,iframe,object,embed,[data-embed]');
    const lineIsEmpty = !!line && !lineText.trim() && !lineHasEmbed;
    const lineIsStart = line && offset === 0;
    const trailingPlaceholder = line?.domNode?.lastElementChild?.tagName === 'BR' && offset >= lineLength - 2;
    const lineIsEnd = line && (offset === lineLength - 1 || trailingPlaceholder);
    let valueStart = index;
    let valueInsertion = insertion;
    let cursorIndex = index + insertion.length;
    if (lineIsEmpty) {
      // deleteText で既存行が空になった更新時も、改行を追加しない。
      q.deleteText(lineStart, Math.max(0, lineLength - 1), 'user');
      index = lineStart;
      valueStart = lineStart;
      valueInsertion = value;
      cursorIndex = valueStart + value.length + 1;
    } else if (lineIsStart) {
      valueInsertion = value + '\n';
      cursorIndex = index + valueInsertion.length;
    } else if (lineIsEnd) {
      valueInsertion = '\n' + value;
      valueStart = index + 1;
      cursorIndex = valueStart + value.length + 1;
    } else {
      valueInsertion = '\n' + value + '\n';
      valueStart = index + 1;
      cursorIndex = valueStart + value.length + 1;
    }
    q.insertText(index, valueInsertion, {}, 'user');
    // SmartBreak が残っている場合、value の後ろから行末の改行までを掃除する。
    // details のような複数行 value では、最後の value 行を対象にする。
    const finalValueIndex = valueStart + Math.max(0, value.length - 1);
    const [finalLine, finalOffset] = q.getLine(finalValueIndex) || [null, 0];
    if (finalLine) {
      const finalLineStart = finalValueIndex - finalOffset;
      const lastBreak = value.lastIndexOf('\n');
      const finalSegmentLength = value.length - lastBreak - 1;
      const extra = finalLine.length() - finalSegmentLength - 1;
      if (extra > 0) q.deleteText(finalLineStart + finalSegmentLength, extra, 'user');
    }
    q.removeFormat(valueStart, value.length, 'user');
    q.formatLine(valueStart, Math.max(value.length, 1), { header: false, list: false, blockquote: false, align: false }, 'user');
    q.setSelection(Math.min(cursorIndex, q.getLength()), 0, 'silent');
    scheduleArticleEditorSync('quill');
  });
  if (!options.silent) toast('本文にショートコードを挿入しました', 'success');
}

function insertArticleCalendar(){
  insertArticleShortcode('[[calendar]]');
}

// この内容は docs/writing/ARTICLE_BODY_FEATURES.md と同じにする。片方だけ直さない。
const ARTICLE_BODY_HELP = [
  { title: '1. 文字の装飾', items: [
    { name: '見出し', how: 'H2 / H3 / H4', note: 'H2 は大見出し（下に赤い線の演出）、H3 は小見出し、H4 は英字の小さなラベル。日本語の折り返しは文節単位（文字の途中で折れない）', action: null },
    { name: '書体', how: '標準 / Bebas（英字の見出し風・大文字化）/ Mono / Serif / Condensed', note: '文字単位で変えられる。日本語は Bebas にならない（英字専用の書体）', action: null },
    { name: '大きさ', how: '小 / 標準 / 大 / 特大', note: '', action: null },
    { name: '太字・斜体・下線', how: 'B / I / U', note: '', action: null },
    { name: '引用', how: '「引用」ボタン', note: '中央寄せ・細字・上下に赤い線。他人の言葉を引くときに使う。段落ごとに線が付くので、長い引用は1段落にまとめる', action: null },
    { name: '揃え', how: '左 / 中央 / 右', note: '', action: null },
    { name: '箇条書き', how: '番号付き / 点', note: '', action: null },
    { name: 'リンク', how: '🔗', note: '外部サイトへ。サイト内のフェス・アーティスト・会場へは下の「＠ ID」の方が楽', action: null },
    { name: '装飾を外す', how: '消しゴム', note: '', action: null },
    { name: '行内で改行', how: 'Shift + Enter', note: '段落を分けずに改行する（住所や歌詞など）', action: null }
  ]},
  { title: '2. 画像', items: [
    { name: '画像を入れる', how: 'ツールバーの画像ボタン、またはドラッグ＆ドロップ／ペースト', note: '入れた瞬間に端末側で webp に変換・縮小される（原寸のまま上がることはない）', action: null },
    { name: '幅を選ぶ', how: '画像をクリック → 「レイアウト」: 中央・標準 / 左寄せ（2/3）/ 右寄せ（2/3）/ 全幅 / 小さめ', note: '「全幅」は画面の左端からサイドメニューの手前まで広がる（スマホは画面いっぱい）。横長の写真向け。縦長の写真は画面を埋めるほど大きくなる', action: null },
    { name: '切り抜く', how: '「トリミング」: なし / 16:10 / 4:3 / 1:1 ＋ 拡大率・位置（横・縦）', note: '人物の顔が切れるときは位置を動かす', action: null },
    { name: '2枚並べる', how: '画像を選んで「2枚セット」', note: '隣の画像と横並びになる', action: null },
    { name: 'alt（説明文）', how: '英語版は「✨ 英語altを一括生成」', note: '日本語の alt は画像ごとに入力', action: null },
    { name: '公開時に自動で', how: '画面幅ごとの派生画像（srcset）、幅・高さの属性（表示のガタつき防止）、遅延読み込み、スクロールで現れる演出、FIG.01 のような図版番号', note: '', action: null }
  ]},
  { title: '3. ブロック（本文に1行書くと、公開時にまとまった部品になる）', items: [
    { name: '記事カード・記事一覧', how: '「記事カード」→ カード（1本）または一覧（複数）→ 公開済みの記事を選ぶ', note: '一覧は1〜8件。選択順に並び、見出しを指定できます', action: 'openArticleCardPicker' },
    { name: 'イベントカード', how: '「📦 イベントカード」→ フォーム入力 → [[event|名前|日程|場所|URL|出演者|補足|フェスID]]', note: '日程・名前・場所・LINEUP・公式リンク。フェスIDを選ぶと写真と最新 LINEUP が自動で入り、フェス詳細へリンク', action: 'openArticleEventForm' },
    { name: '開催カレンダー', how: '「📅 カレンダーを挿入」→ [[calendar]]（[[calendar|2026-12〜2027-02]] で月を絞れる）', note: 'その記事のイベントカードを月ごとに自動で一覧化。カードが0件だとエラー', action: 'insertArticleCalendar' },
    { name: 'アーティストカード', how: '「＠ ID」→ アーティストを検索 → 行の右の「▣ カード」→ [[artist-card:dj-nobu]]（|一言 を足せる）', note: '写真・名前・ジャンル・拠点・経歴の冒頭・SNS。中身はスプレッドシート ARTISTS から。一言を書くと経歴の代わりに出る', action: 'toggleEntityLinkMenu' },
    { name: 'プルクオート', how: '文を選択して「❝ プルクオート」→ [[pullquote|本文|出典]]', note: '本文の一文を中央・大きめ・上下赤線で見せる。出典は任意。自分の本文を抜き出すときに使う（他人の言葉は「引用」）', action: 'openArticlePullquoteForm' },
    { name: '動画・音源', how: '「▶ 動画・音源」に URL か埋め込みコードを貼る → [[embed|URL]]', note: 'YouTube・SoundCloud・Mixcloud は公開ページの URL、Bandcamp は Share / Embed でコピーしたコードを使う。本文に直接書くときは1段落に1つ。', action: 'openArticleEmbedForm' },
    { name: '見出しの副題', how: '🎤 インタビュー → 見出しの副題 → [[sub|副題]]', note: 'H2 の直後に置く。見出しではないので目次に入らない。1つの H2 に1つまで', action: 'openSubheadForm' },
    { name: 'インタビュー発言', how: '🎤 インタビュー → 発言（選んだ段落を発言に）', note: 'インタビューの発言を、細い左線付きの軽い見た目で見せる。本数の制限なし。「引用」ボタン（blockquote）は使わない。挿入済みの行をクリックすると ✎ フォームで編集', action: 'openInterviewQuoteForm' },
    { name: 'インタビュー質問', how: '🎤 インタビュー → 質問', note: '先頭に赤い「Q」が付く。回答は直後の通常の段落か [[quote|…]] で書く。見出しではないので、目次や見出しの装飾には入らない。挿入済みの行をクリックすると ✎ フォームで編集', action: 'openInterviewQuestionForm' },
    { name: 'インタビュー年表', how: '🎤 インタビュー → 年表', note: '「年;出来事」を | で並べる。最初の ; で年と出来事に分かれる。年は 2021.07 や 2020〜2021 も書ける。挿入済みの行をクリックすると ✎ フォームで編集', action: 'openInterviewTimelineForm' },
    { name: 'プロフィール', how: '🎤 インタビュー → プロフィール', note: 'インタビューの冒頭（リードの直後）に1記事1個。「項目;値」は0〜8個が目安。挿入済みの行をクリックすると ✎ フォームで編集', action: 'openInterviewProfileForm' },
    { name: 'インタビュー記事の組み立て', how: 'リード → [[profile|…]] → 各章（H2 → [[sub|…]] → [[q|…]] → 回答の段落 / [[quote|…]]）→ 必要な章に [[timeline|…]] → H2「INFORMATION」', note: '「📄 テンプレ」のインタビューがこの形になっている', action: null },
    { name: '折りたたみ', how: '「▾ 折りたたみ」→ [[details|見出し]] … [[/details]]', note: '見出しを押すと開く補足。中に段落・リスト・画像・他のブロックを入れられる。入れ子は不可。閉じ忘れは公開が止まる', action: 'openArticleDetailsForm' },
    { name: 'ブロックの注意', how: '', note: 'ブロックは JS 不要の静的 HTML になる。存在しない ID を書くと公開（ビルド）が止まるので、下書きのうちにプレビューで確かめる。インタビュー用の5つ（sub / quote / q / timeline / profile）は単独の段落に1つずつ書く。挿入済みの行をクリックすると ✎ フォームで編集。文の途中に混ぜる・値が空・; が無い・半角 | が混ざる と公開が止まる。値に半角 | と ] は書けない（全角 ｜ は書ける）', action: null }
  ]},
  { title: '4. サイト内リンク・関連付け', items: [
    { name: 'フェス・アーティスト・会場・記事へリンク', how: '「＠ ID」または本文で @ を打つ → 名前で検索', note: '文中に名前入りのリンクが入る', action: 'toggleEntityLinkMenu' },
    { name: 'アーティスト名の自動リンク', how: '何もしない', note: '公開時に、本文中のアーティスト名（ARTISTS に登録済み、3文字以上）が自動にアーティストページへリンクされる。誤爆しやすい一般語は除外リストあり', action: null },
    { name: '関連フェス', how: '記事編集の「関連フェスティバル」でフェスを1つ選ぶ', note: 'そのフェスの詳細ページの Stories に記事が出る。記事ページにもフェスの情報欄が出る。反映は Publish 後', action: null },
    { name: '関連アーティスト・関連会場', how: '記事編集の「関連アーティスト（複数可）」「関連会場（複数可）」で名前を検索して選ぶ（× で外す）', note: '選んだアーティスト・会場の詳細ページの Stories の先頭に記事が出る。記事ページには本文の後に「この記事に登場する」としてカードが出る。インタビュー記事では、話を聞いた人を必ず選ぶ。反映は Publish 後', action: null }
  ]},
  { title: '5. 書くのを助ける機能', items: [
    { name: '雛形', how: '「📄 テンプレ」: イベントレポート / インタビュー / ニュース / 週間まとめ / フェスまとめ / コラム', note: '', action: 'toggleTemplateMenu' },
    { name: '集中モード', how: '「⛶ 集中モード」または ⌘⇧F。全画面で執筆、プレビューは右に固定できる', note: '', action: 'toggleFocusMode' },
    { name: 'プレビュー', how: '「プレビュー」（横に並べて即時反映）', note: '', action: null },
    { name: '本番表示', how: '「↗ 本番表示」（本番と同じ CSS/JS で別画面）', note: '別画面の右下から PDF・画像で保存できます。', action: 'openArticleGeneratedPreview' },
    { name: 'HTML を直接編集', how: '「HTML」タブ', note: '', action: null },
    { name: '編集履歴', how: '「📜 履歴」', note: '', action: null },
    { name: '保存', how: '⌘S。入力中の値は閉じて開き直しても保持される', note: '', action: null },
    { name: '読了時間', how: '本文の長さから自動計算（手で入れた値があれば上書きしない）', note: '', action: null },
    { name: '見出し候補・翻訳', how: 'AI でタイトル案、各欄の翻訳、本文全体の英訳', note: '', action: null }
  ]},
  { title: '6. 英語版', items: [
    { name: '英語本文・タイトル・要約', how: '「🌐 ENGLISH VERSION」に英語の本文・タイトル・要約を入れると /en/articles/... に英語ページが出る', note: 'ブロック（[[event]] [[artist-card]] [[pullquote]] [[embed]] [[sub]] [[quote]] [[q]] [[timeline]] [[profile]]）は英語本文でも同じ書き方で、見出し語（LINEUP / ARTIST PAGE 等）とアーティストの経歴が英語になる。英語本文が無い記事は、英語ページも日本語本文のまま。', action: null }
  ]},
  { title: '7. 公開時に自動で起きること（本文から作られるもの）', items: [
    { name: '要約', how: 'EXCERPT が空なら本文の冒頭 160 字が検索結果用の説明文になる', note: '', action: null },
    { name: '構造化データ', how: '文字数から読了時間、本文のイベントカードから検索エンジン向けの Event 構造化データ', note: '', action: null },
    { name: '回遊・切り替え', how: '関連記事、シェアボタン、ニュース一覧へ戻るリンク、JA/EN の切り替え', note: '', action: null },
    { name: 'スクロール演出', how: '読み進めた量のバー、見出し・画像・ブロックがスクロールで現れる演出（動きを減らす設定の端末では止まる）', note: '', action: null }
  ]},
  { title: '8. まだ無いもの', items: [
    { name: '表', how: '未実装。設計済み（[[table|…]]）。使う記事が出てから', note: '', action: null },
    { name: '脚注・目次', how: '無し', note: '', action: null }
  ]}
];

function formatArticleBodyHelpText(text){
  return esc(String(text || '')).replace(/(\[\[[^\]]+\]\]|⌘[^\s。]+)/g, '<code>$1</code>');
}

function openArticleBodyHelp(){
  const existing = document.getElementById('ar-help-dialog');
  if (existing?._close) existing._close();
  const overlay = document.createElement('div');
  overlay.id = 'ar-help-dialog';
  overlay.className = 'dialog-overlay show';
  overlay.style.zIndex = '2100';
  overlay.innerHTML = `<div class="dialog-box" style="max-width:820px;max-height:86vh;display:flex;flex-direction:column">
    <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:14px"><h3>？ 本文で使える機能</h3><button type="button" class="btn btn-sm" id="ar-help-close">✕</button></div>
    <input id="ar-help-search" type="search" placeholder="例: カード、画像、Esc" style="width:100%;box-sizing:border-box;margin-bottom:12px">
    <div id="ar-help-body" style="overflow:auto"></div>
  </div>`;
  document.body.appendChild(overlay);
  const body = overlay.querySelector('#ar-help-body');
  body.innerHTML = ARTICLE_BODY_HELP.map((section, sectionIndex) => `<details class="ar-help-sec"${sectionIndex === 0 ? ' open' : ''}>
    <summary>${esc(section.title)}</summary>
    <div class="ar-help-items">${section.items.map(item => `<div class="ar-help-item" data-search="${esc([item.name, item.how, item.note].join(' ').toLowerCase())}">
      <div class="ar-help-name">${esc(item.name)}</div><div class="ar-help-how">${formatArticleBodyHelpText(item.how)}</div>${item.note ? `<div class="ar-help-note">${formatArticleBodyHelpText(item.note)}</div>` : ''}${item.action ? `<button type="button" class="btn btn-sm ar-help-go" data-action="${esc(item.action)}">この機能を使う</button>` : ''}
    </div>`).join('')}</div>
  </details>`).join('');
  const close = () => {
    overlay.remove();
    document.removeEventListener('keydown', onEsc, true);
  };
  const onEsc = event => { if (event.key === 'Escape') close(); };
  overlay._close = close;
  overlay.querySelector('#ar-help-close').addEventListener('click', close);
  overlay.addEventListener('click', event => { if (event.target === overlay) close(); });
  document.addEventListener('keydown', onEsc, true);
  overlay.querySelector('#ar-help-search').addEventListener('input', event => {
    const query = event.target.value.trim().toLowerCase();
    body.querySelectorAll('.ar-help-sec').forEach(section => {
      let hits = 0;
      section.querySelectorAll('.ar-help-item').forEach(item => {
        const match = !query || item.dataset.search.includes(query);
        item.hidden = !match;
        if (match) hits++;
      });
      section.hidden = hits === 0;
      if (query && hits) section.open = true;
    });
  });
  body.addEventListener('click', event => {
    const button = event.target.closest('.ar-help-go');
    if (!button) return;
    const action = button.dataset.action;
    close();
    if (typeof window[action] === 'function') window[action]();
    else toast('この機能は開けませんでした', 'warning');
  });
}

async function articleReferenceSaveError(payload){
  const api = globalThis.TJArticleShortcodes;
  const rows = await ensureSheetCache('article');
  if (!api || !rows) return '記事の参照先を確認できません。記事一覧を読み込んでから保存してください。';
  try {
    api.validateArticleReferences(payload.body, rows, payload.id);
    api.validateArticleReferences(payload.body_en, rows, payload.id);
    return '';
  } catch (error) {
    return error.message;
  }
}

async function openArticleCardPicker(){
  if (document.getElementById('ar-article-card-picker')) return;
  const trigger = document.getElementById('ar-article-card-toggle');
  const range = articleQuill?.getSelection() || undefined;
  const self = previewArticleValue_('ar-id');
  const dialog = document.createElement('dialog');
  dialog.id = 'ar-article-card-picker';
  dialog.className = 'dialog-box';
  dialog.setAttribute('aria-labelledby', 'ar-article-card-picker-title');
  dialog.innerHTML = `<h3 id="ar-article-card-picker-title">記事カード</h3>
    <div class="form-group">
      <label for="ar-article-card-format">表示形式</label>
      <select id="ar-article-card-format"><option value="card">カード（1本）</option><option value="list">一覧（複数）</option></select>
    </div>
    <div class="form-group" id="ar-article-heading-field" hidden>
      <label for="ar-article-heading">見出し（任意）</label>
      <input id="ar-article-heading" type="text" placeholder="RELATED ARTICLES">
    </div>
    <div class="form-group">
      <label for="ar-article-card-search">公開済みの記事を検索</label>
      <input id="ar-article-card-search" type="search" autofocus>
    </div>
    <div class="ar-article-card-results" id="ar-article-card-results"></div>
    <div class="label-hint" id="ar-article-card-selected" role="status">記事一覧を読み込み中…</div>
    <div class="btn-row"><button type="button" class="btn" id="ar-article-card-cancel">キャンセル</button>
      <button type="button" class="btn btn-accent" id="ar-article-card-insert" disabled>本文に挿入</button></div>`;
  document.body.appendChild(dialog);
  const field = id => dialog.querySelector('#ar-article-' + id);
  const mode = field('card-format');
  const search = field('card-search');
  const results = field('card-results');
  const status = field('card-selected');
  const insert = field('card-insert');
  const selected = new Map();
  let rows = [];
  const render = () => {
    const query = search.value.trim().toLowerCase();
    results.replaceChildren();
    for (const row of rows) {
      if (!`${row.id} ${row.title || ''} ${row.title_en || ''}`.toLowerCase().includes(query)) continue;
      const label = document.createElement('label');
      const choice = document.createElement('input');
      choice.type = mode.value === 'list' ? 'checkbox' : 'radio';
      choice.name = 'ar-article-choice';
      choice.checked = selected.has(row.id);
      choice.disabled = mode.value === 'list' && selected.size >= 8 && !choice.checked;
      choice.addEventListener('change', () => {
        if (mode.value === 'card') selected.clear();
        if (choice.checked) selected.set(row.id, row.title || row.id);
        else selected.delete(row.id);
        updateSelection();
        for (const input of results.querySelectorAll('input[type="checkbox"]')) {
          input.disabled = selected.size >= 8 && !input.checked;
        }
      });
      label.append(choice, document.createTextNode(row.title || row.id));
      results.appendChild(label);
    }
    if (!results.children.length && rows.length) results.textContent = '該当する記事がありません';
  };
  const updateSelection = () => {
    status.textContent = selected.size ? [...selected.values()].join(' → ') : '記事を選んでください';
    insert.disabled = selected.size === 0;
  };
  mode.addEventListener('change', () => {
    field('heading-field').hidden = mode.value !== 'list';
    if (mode.value === 'card' && selected.size > 1) selected.clear();
    render();
    updateSelection();
  });
  search.addEventListener('input', render);
  dialog.addEventListener('close', () => {
    dialog.remove();
    if (dialog.returnValue !== 'insert') trigger?.focus();
  });
  field('card-cancel').addEventListener('click', () => dialog.close());
  insert.addEventListener('click', () => {
    const heading = mode.value === 'list' ? normalizeShortcodeValue(field('heading').value) : '';
    dialog.close('insert');
    insertArticleShortcode(`[[article-${mode.value}:${[...selected.keys()].join(',')}${heading ? '|' + heading : ''}]]`, { range, articleBlock: true });
  });
  dialog.showModal();
  const articles = await ensureSheetCache('article');
  if (!dialog.open) return;
  const api = globalThis.TJArticleShortcodes;
  if (!articles || !api) {
    status.textContent = '記事一覧を読み込めませんでした。';
    return;
  }
  rows = articles.filter(row => /^[a-z0-9-]+$/.test(row.id) && row.id !== self && api.isArticleReferencePublished(row));
  render();
  updateSelection();
  if (!rows.length) status.textContent = '選べる公開済みの記事がありません。';
}

function openArticleEventForm(){
  document.getElementById('ar-event-dialog')?.remove();
  const overlay = document.createElement('div');
  overlay.id = 'ar-event-dialog';
  overlay.className = 'dialog-overlay show';
  // 集中モード（z-index: 2000）の上に表示する。通常モードでも同じ値で問題ない。
  overlay.style.zIndex = '2100';
  overlay.innerHTML = `<div class="dialog-box" style="max-width:620px">
    <h3>📦 イベントカード</h3>
    <p class="label-hint">入力内容から記事本文に <code>[[event|…]]</code> を挿入します。</p>
    <div class="form-grid" style="grid-template-columns:1fr 1fr;gap:10px">
      <div class="form-group" style="grid-column:1 / -1"><label>フェス（任意） <span class="label-hint">名前かIDで検索できます。選ぶと開催情報が入ります</span></label>
        <div class="fest-picker" id="ar-event-festival-picker">
          <input type="text" id="ar-event-festival-search" placeholder="フェス名で検索（例: rural / CIRCUS）" autocomplete="off" oninput="eventFestPickerFilter()" onfocus="eventFestPickerFilter()">
          <input type="hidden" id="ar-event-festivalId">
          <div class="label-hint" id="ar-event-festival-warning" role="status"></div>
          <div class="fest-picker-selected" id="ar-event-festival-selected" hidden></div>
          <div class="fest-picker-list" id="ar-event-festival-list" hidden></div>
        </div></div>
      <div class="form-group" style="grid-column:1 / -1"><label for="ar-event-name">名前 *</label><input id="ar-event-name" type="text" placeholder="Epizode"></div>
      <div class="form-group"><label for="ar-event-start">開始日</label><input id="ar-event-start" type="date"></div>
      <div class="form-group"><label>終了日（任意）</label><input id="ar-event-end" type="date"></div>
      <div class="form-group"><label for="ar-event-month">開催月（日程未定の場合）</label><input id="ar-event-month" type="month"></div>
      <div class="form-group" style="grid-column:1 / -1"><label for="ar-event-place">場所 *</label><input id="ar-event-place" type="text" placeholder="Phu Quoc, Vietnam"></div>
      <div class="form-group" style="grid-column:1 / -1"><label>公式URL（任意）</label><input id="ar-event-url" type="url" placeholder="https://example.com"></div>
      <div class="form-group" style="grid-column:1 / -1"><label>出演者（任意 / ; 区切り）<span class="label-hint">空ならフェスのLINEUPを自動表示</span></label><input id="ar-event-artists" type="text" placeholder="DJ NOBU;WATA IGARASHI;KEN ISHII"></div>
      <div class="form-group" style="grid-column:1 / -1"><label>補足（任意 / ; 区切り）</label><input id="ar-event-note" type="text" placeholder="Techno;House;11日間"></div>
    </div>
    <div class="btn-row" style="justify-content:flex-end;margin-top:14px">
      <button type="button" class="btn" id="ar-event-cancel">キャンセル</button>
      <button type="button" class="btn btn-accent" id="ar-event-insert">本文に挿入</button>
    </div>
  </div>`;
  document.body.appendChild(overlay);
  Promise.allSettled([loadArticleFestivalData(), ensureSheetCache('festival')]).then(() => {
    if (overlay.isConnected && !overlay.querySelector('#ar-event-festival-list').hidden) eventFestPickerFilter();
  });
  overlay.querySelector('#ar-event-festival-list').addEventListener('click', event => {
    const button = event.target.closest('button[data-id]');
    if (button) eventFestPickerSelect(button.dataset.id);
  });
  const field = key => overlay.querySelector('#ar-event-' + key);
  const picker = field('festival-picker');
  picker.autoFields = new Set();
  picker.manualFields = new Set();
  for (const key of EVENT_FEST_AUTO_FIELDS) {
    field(key).addEventListener('input', () => {
      const keys = EVENT_FEST_DATE_FIELDS.includes(key) ? EVENT_FEST_DATE_FIELDS : [key];
      for (const edited of keys) {
        picker.manualFields.add(edited);
        picker.autoFields.delete(edited);
      }
    });
  }
  let invalidField;
  const requiredNotice = document.createElement('div');
  requiredNotice.id = 'ar-event-required-error';
  requiredNotice.className = 'label-hint';
  requiredNotice.setAttribute('role', 'alert');
  function clearRequiredNotice(){
    if (!invalidField) return;
    invalidField.removeAttribute('aria-invalid');
    invalidField.removeAttribute('aria-describedby');
    requiredNotice.remove();
    invalidField = null;
  }
  overlay.addEventListener('input', () => {
    if (invalidField && (invalidField.value.trim() || (invalidField === field('start') && field('month').value))) {
      clearRequiredNotice();
    }
  });
  const close = () => overlay.remove();
  overlay.querySelector('#ar-event-cancel').addEventListener('click', close);
  overlay.addEventListener('click', (event) => { if (event.target === overlay) close(); });
  overlay.querySelector('#ar-event-insert').addEventListener('click', () => {
    const fields = ['name', 'start', 'end', 'month', 'place', 'url', 'artists', 'note'].reduce((out, key) => {
      out[key] = overlay.querySelector('#ar-event-' + key).value.trim(); return out;
    }, {});
    fields.festivalId = overlay.querySelector('#ar-event-festivalId').value.trim();
    const required = [['name', '名前'], ['place', '場所']].filter(([key]) => !fields[key]);
    if (!fields.start && !fields.month) required.push(['start', '開始日または開催月']);
    clearRequiredNotice();
    if (required.length) {
      const [key, label] = required[0];
      invalidField = field(key);
      invalidField.after(requiredNotice);
      requiredNotice.textContent = label + 'を入力してください';
      invalidField.setAttribute('aria-invalid', 'true');
      invalidField.setAttribute('aria-describedby', requiredNotice.id);
      invalidField.focus();
      return;
    }
    if (fields.start && fields.month || fields.end && !fields.start) return toast('開始日と終了日、または開催月を入力してください', 'error');
    if (fields.name.includes('|') || fields.place.includes('|') || fields.artists.includes('|') || fields.note.includes('|')) return toast('| は入力できません', 'error');
    if (fields.end && fields.end < fields.start) return toast('終了日は開始日以降にしてください', 'error');
    if (fields.url && !/^https?:\/\//i.test(fields.url)) return toast('公式URLはhttps://から入力してください', 'error');
    const date = fields.month || (fields.end && fields.end !== fields.start ? fields.start + '〜' + fields.end : fields.start);
    // 項目の並びは article-shortcodes.js の parseEventFields と揃える（フェスIDが8番目）
    const shortcode = `[[event|${fields.name}|${date}|${fields.place}|${fields.url}|${fields.artists}|${fields.note}|${fields.festivalId}]]`;
    insertArticleShortcode(shortcode);
    if (articleFestivalMissing.has(fields.festivalId)) toast(ARTICLE_FESTIVAL_MISSING_NOTICE, 'warning');
    close();
  });
  overlay.querySelector('#ar-event-name').focus();
}

function openArticlePullquoteForm(){
  document.getElementById('ar-pullquote-dialog')?.remove();
  const q = initArticleEditor();
  const r = q?.getSelection();
  const initialText = r && r.length ? q.getText(r.index, r.length).trim() : '';
  const overlay = document.createElement('div');
  overlay.id = 'ar-pullquote-dialog';
  overlay.className = 'dialog-overlay show';
  overlay.style.zIndex = '2100';
  overlay.innerHTML = `<div class="dialog-box" style="max-width:620px">
    <h3>❝ プルクオート</h3>
    <p class="label-hint">本文の一文をそのまま抜き出して大きく見せます。1記事に1〜2本まで。</p>
    <div class="form-grid" style="grid-template-columns:1fr;gap:10px">
      <div class="form-group"><label>本文 *</label><textarea id="ar-pullquote-text" rows="4" placeholder="ふたつの顔、初のクロージング、そして10年ぶりの帰還。">${esc(initialText)}</textarea></div>
      <div class="form-group"><label>出典（任意）</label><input id="ar-pullquote-source" type="text" placeholder="DJ Nobu"></div>
    </div>
    <div class="btn-row" style="justify-content:flex-end;margin-top:14px">
      <button type="button" class="btn" id="ar-pullquote-cancel">キャンセル</button>
      <button type="button" class="btn btn-accent" id="ar-pullquote-insert">本文に挿入</button>
    </div>
  </div>`;
  document.body.appendChild(overlay);
  const close = () => {
    overlay.remove();
    document.removeEventListener('keydown', onEsc, true);
  };
  const onEsc = (event) => { if (event.key === 'Escape') close(); };
  overlay.querySelector('#ar-pullquote-cancel').addEventListener('click', close);
  overlay.addEventListener('click', (event) => { if (event.target === overlay) close(); });
  document.addEventListener('keydown', onEsc, true);
  overlay.querySelector('#ar-pullquote-insert').addEventListener('click', () => {
    const text = normalizeShortcodeValue(overlay.querySelector('#ar-pullquote-text').value);
    const source = normalizeShortcodeValue(overlay.querySelector('#ar-pullquote-source').value);
    if (!text) return toast('本文を入力してください', 'warning');
    insertArticleShortcode('[[pullquote|' + text + (source ? '|' + source : '') + ']]');
    toast('プルクオートを挿入しました', 'success');
    close();
  });
  overlay.querySelector('#ar-pullquote-text').focus();
}

function articleEmbedInput(value){
  let url = value.trim();
  if (!url) return { message: 'URL または埋め込みコードを貼ってください。' };
  if (/<iframe\b/i.test(url)) {
    // template 内の iframe は読み込まれない。src だけを取り出し、属性や子要素は捨てる。
    const template = document.createElement('template');
    template.innerHTML = url;
    url = template.content.querySelector('iframe[src]')?.getAttribute('src')?.trim();
    if (!url) return { message: '埋め込みコードに iframe の src がありません。' };
  }
  const api = globalThis.TJArticleShortcodes;
  if (!api?.parseEmbedUrl) return { message: '埋め込み機能を読み込めません。画面を再読み込みしてください。' };
  const player = api.parseEmbedUrl(url);
  if (player) {
    const labels = { video: '動画', vertical: '縦動画', audio: '音源', 'audio-list': 'プレイリスト', 'audio-mix': 'ミックス', 'audio-bandcamp': '音源' };
    const normalized = player.provider === 'bandcamp' ? player.src : player.url;
    return {
      url: normalized.replace(/\[/g, '%5B').replace(/\]/g, '%5D'),
      message: `${player.title}（${labels[player.kind]}）として埋め込みます`
    };
  }
  let page;
  try { page = new URL(url); } catch { return { message: 'https:// から始まる URL か埋め込みコードを貼ってください。' }; }
  if (page.hostname === 'on.soundcloud.com') return { message: '短縮 URL は使えません。soundcloud.com/… の URL を貼ってください。' };
  if (page.protocol !== 'https:') return { message: 'https:// から始まる URL を貼ってください。' };
  if (page.hostname === 'bandcamp.com' && page.pathname.startsWith('/EmbeddedPlayer/')) {
    return { message: 'Bandcamp の埋め込み URL が不正です。album または track の番号を含むコードをコピーし直してください。' };
  }
  if (/(^|\.)bandcamp\.com$/.test(page.hostname)) {
    return { message: 'Bandcamp はページの URL では埋め込めません。Bandcamp の Share / Embed → Embed this album（or track）でコードをコピーして貼ってください。' };
  }
  return { message: 'この URL には対応していません。YouTube の動画・再生リスト、SoundCloud の曲・セット、Mixcloud の番組の URL を確認してください。' };
}

function openArticleEmbedForm(){
  document.getElementById('ar-embed-dialog')?._close();
  const sourceMode = document.getElementById('ar-editor-wrap')?.classList.contains('source-mode');
  const range = sourceMode ? null : initArticleEditor()?.getSelection(true);
  const overlay = document.createElement('div');
  overlay.id = 'ar-embed-dialog';
  overlay.className = 'dialog-overlay show';
  overlay.style.zIndex = '2100';
  overlay.innerHTML = `<div class="dialog-box ar-interview-dialog-box" role="dialog" aria-modal="true" aria-labelledby="ar-embed-heading">
    <h3 id="ar-embed-heading">▶ 動画・音源</h3>
    <div class="form-group">
      <label for="ar-embed-url">URL（YouTube / SoundCloud / Mixcloud）、または Bandcamp の埋め込みコード</label>
      <textarea id="ar-embed-url" rows="3" placeholder="https://…" aria-describedby="ar-embed-status" spellcheck="false"></textarea>
    </div>
    <p id="ar-embed-status" role="status"></p>
    <div class="btn-row">
      <button type="button" class="btn" id="ar-embed-cancel">キャンセル</button>
      <button type="button" class="btn btn-accent" id="ar-embed-insert" disabled>本文に挿入</button>
    </div>
  </div>`;
  document.body.appendChild(overlay);
  const input = overlay.querySelector('#ar-embed-url');
  const status = overlay.querySelector('#ar-embed-status');
  const insert = overlay.querySelector('#ar-embed-insert');
  const validate = () => {
    const result = articleEmbedInput(input.value);
    status.textContent = result.message;
    status.dataset.valid = input.value.trim() ? String(!!result.url) : '';
    insert.disabled = !result.url;
    return result.url;
  };
  const close = () => {
    overlay.remove();
    document.removeEventListener('keydown', onEsc, true);
  };
  const onEsc = event => {
    if (event.key !== 'Escape') return;
    event.stopImmediatePropagation();
    close();
  };
  overlay._close = close;
  overlay.querySelector('#ar-embed-cancel').addEventListener('click', close);
  overlay.addEventListener('click', event => { if (event.target === overlay) close(); });
  document.addEventListener('keydown', onEsc, true);
  input.addEventListener('input', validate);
  insert.addEventListener('click', () => {
    const url = validate();
    if (!url) return;
    insertArticleShortcode('[[embed|' + url + ']]', { range, embed: true });
    close();
  });
  validate();
  input.focus();
}

function normalizeShortcodeValue(value){
  return String(value || '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').replace(/\|/g, '｜').replace(/\]/g, '］').trim();
}

function interviewFormSelection(){
  const wrap = document.getElementById('ar-editor-wrap');
  if (wrap?.classList.contains('source-mode')) return { q: null, range: null, selected: '' };
  const q = initArticleEditor();
  const range = q?.getSelection() || null;
  return { q, range: range ? { index: range.index, length: range.length } : null, selected: range?.length ? q.getText(range.index, range.length).trim() : '' };
}

function openInterviewBlockForm(kind, existing){
  const selection = interviewFormSelection();
  const api = globalThis.TJArticleShortcodes;
  const isEdit = !!existing;
  let rows = [];
  let name = '';
  let text = '';
  let speaker = '';
  if (kind === 'profile' && existing) {
    try { const parsed = api?.parseProfileFields(existing.fields); name = parsed.name; rows = parsed.items.map(item => [item.label, item.value]); }
    catch (_) { const parts = String(existing.fields || '').split('|'); name = parts.shift() || ''; rows = parts.map(item => item.split(';')); }
  } else if (kind === 'timeline' && existing) {
    try { rows = api?.parseTimelineFields(existing.fields).map(item => [item.year, item.event]) || []; }
    catch (_) { rows = String(existing.fields || '').split('|').filter(Boolean).map(item => item.split(';')); }
  } else if (kind === 'quote' && existing) {
    const fields = String(existing.fields || '').split('|'); text = fields.shift() || ''; speaker = fields.join('|');
  } else if ((kind === 'question' || kind === 'sub') && existing) {
    text = String(existing.fields || '');
  }
  if ((kind === 'profile' || kind === 'timeline') && !rows.length) rows = [['', ''], ['', ''], ['', '']];
  if (!isEdit && (kind === 'quote' || kind === 'question' || kind === 'sub') && selection.selected) text = selection.selected;
  const id = `ar-interview-${kind}-dialog`;
  document.getElementById(id)?.remove();
  const labels = { profile: 'プロフィール', timeline: '年表', quote: '発言', question: '質問', sub: '見出しの副題' };
  const overlay = document.createElement('div');
  overlay.id = id; overlay.className = 'dialog-overlay show'; overlay.style.zIndex = '2100';
  const rowMarkup = kind === 'profile'
    ? `<div class="ar-interview-row-head" aria-hidden="true"><span>項目</span><span>値</span><span></span></div><div class="ar-interview-rows" id="ar-interview-rows"></div><button type="button" class="btn btn-sm ar-interview-add" id="ar-interview-add">＋ 行を足す</button>`
    : kind === 'timeline'
      ? `<div class="ar-interview-row-head" aria-hidden="true"><span>年</span><span>出来事</span><span></span></div><div class="ar-interview-rows" id="ar-interview-rows"></div><button type="button" class="btn btn-sm ar-interview-add" id="ar-interview-add">＋ 行を足す</button>`
      : kind === 'sub'
        ? `<div class="form-group"><label>副題 *</label><input id="ar-interview-text" type="text" placeholder="トランスからテクノへ。" value="${esc(text)}"></div>`
        : `<div class="form-group"><label>${kind === 'quote' ? '本文' : '質問文'} *</label><textarea id="ar-interview-text" rows="${kind === 'quote' ? 4 : 2}" placeholder="${kind === 'quote' ? '発言本文' : '質問文'}">${esc(text)}</textarea></div>${kind === 'quote' ? '<div class="form-group"><label>話者（任意）</label><input id="ar-interview-speaker" type="text" placeholder="YUTA" value="'+esc(speaker)+'"></div>' : ''}`;
  overlay.innerHTML = `<div class="dialog-box ar-interview-dialog-box"><h3>🎤 ${labels[kind]}</h3><p class="label-hint">${isEdit ? '本文のこの行をフォームで編集します。' : '入力内容を本文に挿入します。'}</p><div class="form-grid ar-interview-form-grid">${kind === 'profile' ? '<div class="form-group"><label>名前 *</label><input id="ar-interview-name" type="text" placeholder="アーティスト名" value="'+esc(name)+'"></div>' : ''}${kind === 'timeline' ? '' : ''}${rowMarkup}</div><div class="ar-block-preview ar-prev-body article-body" id="ar-interview-preview"></div><div class="btn-row" style="justify-content:flex-end;margin-top:14px"><button type="button" class="btn" id="ar-interview-cancel">キャンセル</button><button type="button" class="btn btn-accent" id="ar-interview-submit">${isEdit ? '更新' : '本文に挿入'}</button></div></div>`;
  document.body.appendChild(overlay);

  const rowsEl = overlay.querySelector('#ar-interview-rows');
  const renderRows = () => {
    if (!rowsEl) return;
    rowsEl.innerHTML = rows.map((row, index) => `<div class="ar-interview-row" data-index="${index}"><input data-field="first" type="text" placeholder="${kind === 'timeline' ? '2004 / 2021.07' : '項目'}" value="${esc(row[0] || '')}"><input data-field="second" type="text" placeholder="${kind === 'timeline' ? '出来事' : '値'}" value="${esc(row[1] || '')}"><button type="button" class="btn btn-sm ar-interview-remove" title="行を削除">✕</button>${kind === 'timeline' ? '<button type="button" class="btn btn-sm ar-interview-up" title="上へ">↑</button><button type="button" class="btn btn-sm ar-interview-down" title="下へ">↓</button>' : ''}</div>`).join('');
    rowsEl.querySelectorAll('.ar-interview-row').forEach(rowEl => rowEl.querySelectorAll('input').forEach(input => input.addEventListener('input', () => { const i = Number(rowEl.dataset.index); rows[i][input.dataset.field === 'first' ? 0 : 1] = input.value; updatePreview(); })));
    rowsEl.querySelectorAll('.ar-interview-remove').forEach(button => button.addEventListener('click', () => { rows.splice(Number(button.closest('.ar-interview-row').dataset.index), 1); renderRows(); updatePreview(); }));
    rowsEl.querySelectorAll('.ar-interview-up').forEach(button => button.addEventListener('click', () => { const i = Number(button.closest('.ar-interview-row').dataset.index); if (i) [rows[i - 1], rows[i]] = [rows[i], rows[i - 1]]; renderRows(); updatePreview(); }));
    rowsEl.querySelectorAll('.ar-interview-down').forEach(button => button.addEventListener('click', () => { const i = Number(button.closest('.ar-interview-row').dataset.index); if (i < rows.length - 1) [rows[i], rows[i + 1]] = [rows[i + 1], rows[i]]; renderRows(); updatePreview(); }));
  };
  const close = () => { overlay.remove(); document.removeEventListener('keydown', onEsc, true); };
  const onEsc = event => { if (event.key === 'Escape') close(); };
  const preview = overlay.querySelector('#ar-interview-preview');
  const updatePreview = () => {
    if (!api) { preview.innerHTML = '<p class="ar-preview-loading">プレビューは読み込み中</p>'; return; }
    try {
      let fields;
      if (kind === 'profile') fields = [normalizeShortcodeValue(overlay.querySelector('#ar-interview-name').value), ...rows.filter(row => row[0] || row[1]).map(row => `${normalizeShortcodeValue(row[0]).replace(/;/g, '；')};${normalizeShortcodeValue(row[1])}`)].join('|');
      else if (kind === 'timeline') fields = rows.filter(row => row[0] || row[1]).map(row => `${normalizeShortcodeValue(row[0]).replace(/;/g, '；')};${normalizeShortcodeValue(row[1])}`).join('|');
      else if (kind === 'quote') fields = normalizeShortcodeValue(overlay.querySelector('#ar-interview-text').value) + (normalizeShortcodeValue(overlay.querySelector('#ar-interview-speaker').value) ? '|' + normalizeShortcodeValue(overlay.querySelector('#ar-interview-speaker').value) : '');
      else fields = normalizeShortcodeValue(overlay.querySelector('#ar-interview-text').value);
      const renderer = { profile: 'renderProfile', timeline: 'renderTimeline', quote: 'renderQuote', question: 'renderQuestion', sub: 'renderSubhead' }[kind];
      preview.innerHTML = api[renderer](fields);
      preview.classList.remove('ar-preview-error');
    } catch (error) { preview.textContent = error.message || String(error); preview.classList.add('ar-preview-error'); }
  };
  if (rowsEl) renderRows();
  overlay.querySelector('#ar-interview-add')?.addEventListener('click', () => { rows.push(['', '']); renderRows(); updatePreview(); });
  overlay.querySelectorAll('textarea, input').forEach(input => input.addEventListener('input', updatePreview));
  overlay.querySelector('#ar-interview-cancel').addEventListener('click', close);
  overlay.addEventListener('click', event => { if (event.target === overlay) close(); });
  document.addEventListener('keydown', onEsc, true);
  overlay.querySelector('#ar-interview-submit').addEventListener('click', () => {
    try {
      let shortcode;
      if (kind === 'profile') {
        const cleanName = normalizeShortcodeValue(overlay.querySelector('#ar-interview-name').value);
        if (!cleanName) throw new Error('名前を入力してください');
        const valid = rows.filter(row => row[0] || row[1]);
        valid.forEach((row, i) => { row[0] = normalizeShortcodeValue(row[0]).replace(/;/g, '；'); row[1] = normalizeShortcodeValue(row[1]); if (!row[0]) throw new Error(`${i + 1}行目の項目が空です`); if (!row[1]) throw new Error(`${i + 1}行目の値が空です`); });
        shortcode = `[[profile|${cleanName}|${valid.map(row => `${row[0]};${row[1]}`).join('|')}]]`.replace('|]]', ']]');
      } else if (kind === 'timeline') {
        const valid = rows.filter(row => row[0] || row[1]);
        if (!valid.length) throw new Error('年表は1行以上入力してください');
        valid.forEach((row, i) => { row[0] = normalizeShortcodeValue(row[0]).replace(/;/g, '；'); row[1] = normalizeShortcodeValue(row[1]); if (!row[0]) throw new Error(`${i + 1}行目の年が空です`); if (!row[1]) throw new Error(`${i + 1}行目の出来事が空です`); });
        shortcode = `[[timeline|${valid.map(row => `${row[0]};${row[1]}`).join('|')}]]`;
      } else {
        const cleanText = normalizeShortcodeValue(overlay.querySelector('#ar-interview-text').value);
        if (!cleanText) throw new Error(kind === 'quote' ? '本文を入力してください' : kind === 'sub' ? '副題を入力してください' : '質問文を入力してください');
        shortcode = kind === 'quote' ? `[[quote|${cleanText}${normalizeShortcodeValue(overlay.querySelector('#ar-interview-speaker').value) ? '|' + normalizeShortcodeValue(overlay.querySelector('#ar-interview-speaker').value) : ''}]]` : kind === 'sub' ? `[[sub|${cleanText}]]` : `[[q|${cleanText}]]`;
      }
      if (isEdit) {
        const q = initArticleEditor();
        const current = q?.getText(existing.lineIndex, existing.original.length).trim();
        if (current !== existing.expected) return toast('本文が変わったので、もう一度開いてください', 'warning');
        insertArticleShortcode(shortcode, { range: { index: existing.lineIndex, length: existing.original.length }, silent: true });
      } else insertArticleShortcode(shortcode, { range: selection.range || undefined });
      toast(isEdit ? 'ブロックを更新しました' : '本文にショートコードを挿入しました', 'success'); close();
    } catch (error) { toast(error.message || String(error), 'error'); }
  });
  updatePreview();
  (overlay.querySelector('textarea, input'))?.focus();
}

function openInterviewProfileForm(existing){ openInterviewBlockForm('profile', existing); }
function openInterviewTimelineForm(existing){ openInterviewBlockForm('timeline', existing); }
function openInterviewQuoteForm(existing){ openInterviewBlockForm('quote', existing); }
function openInterviewQuestionForm(existing){ openInterviewBlockForm('question', existing); }
function openSubheadForm(existing){ openInterviewBlockForm('sub', existing); }

function updateInterviewEditButton(){
  const wrap = document.getElementById('ar-editor-wrap');
  const q = articleQuill;
  if (!wrap || !q) return;
  let button = document.getElementById('ar-interview-edit-button');
  if (wrap.classList.contains('source-mode')) { if (button) button.hidden = true; return; }
  const range = q.getSelection();
  const lineInfo = range ? q.getLine(range.index) : null;
  const line = lineInfo?.[0];
  const offset = lineInfo?.[1] || 0;
  const lineStart = line ? range.index - offset : 0;
  const lineText = line ? q.getText(lineStart, line.length()).replace(/\n$/, '') : '';
  const raw = lineText.trim();
  const match = /^\[\[(profile|timeline|quote|q|sub)\|([^\]]*)\]\]$/.exec(raw);
  if (!match) { if (button) button.hidden = true; return; }
  if (!button) {
    button = document.createElement('button'); button.type = 'button'; button.id = 'ar-interview-edit-button'; button.className = 'ar-interview-edit-button';
    button.textContent = '✎ フォームで編集'; wrap.appendChild(button);
  }
  const bounds = q.getBounds(lineStart);
  const editorRect = q.container.getBoundingClientRect();
  const wrapRect = wrap.getBoundingClientRect();
  button.hidden = false;
  const visibleRight = Math.min(editorRect.right, window.innerWidth);
  const buttonLeft = visibleRight - wrapRect.left - button.offsetWidth - 8;
  button.style.left = `${Math.max(8, buttonLeft)}px`;
  button.style.top = `${Math.max(8, editorRect.top - wrapRect.top + bounds.top - 4)}px`;
  button.onclick = () => {
    const existing = { fields: match[2], lineIndex: lineStart, original: lineText, expected: raw };
    if (match[1] === 'profile') openInterviewProfileForm(existing);
    else if (match[1] === 'timeline') openInterviewTimelineForm(existing);
    else if (match[1] === 'quote') openInterviewQuoteForm(existing);
    else if (match[1] === 'sub') openSubheadForm(existing);
    else openInterviewQuestionForm(existing);
  };
}

function openArticleDetailsForm(){
  document.getElementById('ar-details-dialog')?.remove();
  const wrap = document.getElementById('ar-editor-wrap');
  const sourceMode = wrap?.classList.contains('source-mode');
  const source = sourceMode ? document.getElementById('ar-body-source') : null;
  const q = sourceMode ? null : initArticleEditor();
  const range = sourceMode
    ? { index: source?.selectionStart ?? 0, length: Math.max(0, (source?.selectionEnd ?? 0) - (source?.selectionStart ?? 0)) }
    : q?.getSelection();
  const initialText = sourceMode
    ? String(source?.value || '').slice(range.index, range.index + range.length).trim()
    : (range && range.length ? q.getText(range.index, range.length).trim() : '');
  const overlay = document.createElement('div');
  overlay.id = 'ar-details-dialog';
  overlay.className = 'dialog-overlay show';
  overlay.style.zIndex = '2100';
  overlay.innerHTML = `<div class="dialog-box" style="max-width:620px">
    <h3>▾ 折りたたみ</h3>
    <p class="label-hint">見出しを押すと開く補足。セットリスト・注意事項・長い補足に。入れ子にはできません。</p>
    <div class="form-grid" style="grid-template-columns:1fr;gap:10px">
      <div class="form-group"><label>見出し *</label><input id="ar-details-summary" type="text" placeholder="セットリスト全曲"></div>
    </div>
    <div class="btn-row" style="justify-content:flex-end;margin-top:14px">
      <button type="button" class="btn" id="ar-details-cancel">キャンセル</button>
      <button type="button" class="btn btn-accent" id="ar-details-insert">本文に挿入</button>
    </div>
  </div>`;
  document.body.appendChild(overlay);
  const close = () => { overlay.remove(); document.removeEventListener('keydown', onEsc, true); };
  const onEsc = (event) => { if (event.key === 'Escape') close(); };
  overlay.querySelector('#ar-details-cancel').addEventListener('click', close);
  overlay.addEventListener('click', (event) => { if (event.target === overlay) close(); });
  document.addEventListener('keydown', onEsc, true);
  overlay.querySelector('#ar-details-insert').addEventListener('click', () => {
    const summary = normalizeShortcodeValue(overlay.querySelector('#ar-details-summary').value);
    if (!summary) return toast('見出しを入力してください', 'warning');
    const shortcode = initialText ? `[[details|${summary}]]\n${initialText}\n[[/details]]` : `[[details|${summary}]]\n（ここに中身を書く）\n[[/details]]`;
    if (!sourceMode && q && range?.length) {
      q.deleteText(range.index, range.length, 'user');
      q.setSelection(range.index, 0, 'silent');
    } else if (sourceMode && source && range?.length) {
      source.setSelectionRange(range.index, range.index);
    }
    insertArticleShortcode(shortcode);
    toast('折りたたみを挿入しました', 'success');
    close();
  });
  overlay.querySelector('#ar-details-summary').focus();
}

/* プレビュー用: ショートコードをリンク表示に変換 */
function resolveEntityLinksPreview(html, articleRows = []){
  return String(html || '').replace(/\[\[(festival|artist|venue|article):([a-z0-9-]+)(?:\|([^\]]+))?\]\]/g, (m, type, id, label) => {
    const renderArticleLink = globalThis.TJArticleShortcodes?.renderArticleInlineLink;
    if (type === 'article' && renderArticleLink) {
      return renderArticleLink(id, label, articleRows.find(row => row.id === id), 'ja');
    }
    let name = label;
    if (!name){
      if (type === 'artist'){ const a = (ARTIST_DB||[]).find(x => x.id === id); name = a && a.name; }
      else { const r = (readSheetCache(type) || []).find(x => x.id === id); name = r && (r.name || r.title); }
    }
    const dir = type === 'article' ? 'articles' : type + 's';
    return '<a class="entity-link" href="/' + dir + '/' + id + '.html">' + esc(name || id) + '</a>';
  });
}

/* ---------- 集中執筆モード（フルスクリーン） ---------- */
function toggleFocusMode(){
  const wrap = document.getElementById('ar-editor-wrap');
  if (!wrap) return;
  // 集中モード開始時にプレビューを勝手に開かない。
  // 開始前の表示状態を保存し、ユーザーが明示的に開いていた場合だけ維持する。
  const previewWasOn = wrap.classList.contains('preview-mode');
  const on = wrap.classList.toggle('focus-mode');
  // 集中モードと左右分割プレビューは同時に有効にしない。
  // 同時適用すると、編集欄が幅計算の対象外になり本文が見えなくなる。
  if (on && wrap.classList.contains('preview-mode')) {
    // preview-mode は維持する。集中モードでは右側固定表示に切り替える。
  }
  document.body.classList.toggle('ar-focus-open', on);
  const btn = document.getElementById('ar-focus-toggle');
  if (btn){ btn.textContent = on ? '✕ 閉じる (Esc)' : '⛶ 集中モード'; btn.classList.toggle('active', on); }
  if (on){
    wrap.dataset.focusPreviewWasOn = previewWasOn ? '1' : '0';
    const focusPreview = document.querySelector('.ar-preview');
    if (focusPreview && previewWasOn) {
      delete focusPreview.dataset.focusPreviewHidden;
      focusPreview.style.display = 'block';
      focusPreview.style.position = 'fixed';
      focusPreview.style.top = '16px';
      focusPreview.style.right = '16px';
      focusPreview.style.width = '50vw';
      focusPreview.style.height = 'calc(100vh - 32px)';
      focusPreview.style.maxHeight = 'none';
      focusPreview.style.zIndex = '2001';
      focusPreview.dataset.focusPreview = '1';
    } else if (focusPreview) {
      // 集中モード開始時にプレビューが閉じていた場合も、集中モード内の
      // 「プレビュー」ボタンで開けるよう、初期状態を明示する。
      focusPreview.dataset.focusPreviewHidden = '1';
      focusPreview.style.display = 'none';
    }
    const previewBtn = document.getElementById('ar-preview-toggle');
    if (previewBtn) {
      previewBtn.classList.toggle('active', previewWasOn);
      previewBtn.textContent = previewWasOn ? 'プレビューを表示中' : 'プレビュー';
    }
    document.getElementById('ar-focus-preview')?.classList.toggle('is-hidden', !previewWasOn);
    const ed = document.querySelector('#ar-body-editor .ql-editor');
    // 表示だけが空になった場合は、最後に同期した本文から安全に復元する。
    const stored = document.getElementById('ar-body')?.value || document.getElementById('ar-body-source')?.value || '';
    if (ed && !ed.innerHTML.trim() && stored.trim()) setArticleBody(stored);
    if (previewWasOn) updateArticlePreview(articleQuill?.root?.innerHTML || document.getElementById('ar-body').value, true);
    if (ed && !wrap.classList.contains('source-mode')) ed.focus();
  }
  else {
    // 集中モード開始前に表示していた状態へ戻す。
    // 集中モード中のプレビュー操作は次回の集中モードには持ち越さない。
    const restorePreview = wrap.dataset.focusPreviewWasOn === '1';
    delete wrap.dataset.focusPreviewWasOn;
    wrap.classList.toggle('preview-mode', restorePreview);
    const focusPreview = document.querySelector('.ar-preview');
    if (focusPreview) {
      focusPreview.removeAttribute('style');
      delete focusPreview.dataset.focusPreview;
      delete focusPreview.dataset.focusPreviewHidden;
    }
    document.getElementById('ar-focus-preview')?.classList.add('is-hidden');
    const previewBtn = document.getElementById('ar-preview-toggle');
    if (previewBtn) { previewBtn.classList.remove('active'); previewBtn.textContent = 'プレビュー'; }
  }
}
document.addEventListener('keydown', e => {
  if (e.key === 'Escape'){
    if (articleSelectedImage) {
      selectArticleImage(null);
      return;
    }
    const w = document.getElementById('ar-editor-wrap');
    if (w && w.classList.contains('focus-mode')){
      toggleFocusMode();
      // 後段の「編集キャンセル確認」まで発火させない
      e.stopImmediatePropagation();
    }
  }
  // Cmd+Shift+F: 集中モード切替（記事セクション表示中のみ）
  if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'f'){
    if (document.querySelector('.section.active')?.id === 'sec-article'){
      e.preventDefault();
      toggleFocusMode();
    }
  }
});

/* Quill は全リンクに target=_blank rel=... を付けるが、サイト内リンクを
   別タブで開くのは不自然なので保存前に外す。 */
function normalizeArticleHtml(html){
  if (!html) return html;
  const d = document.createElement('div');
  d.innerHTML = html;
  d.querySelectorAll('.ar-img-set, .ar-img-set-2, .ar-img-set-3, .ar-img-set-first, .ar-img-set-last').forEach(el => {
    el.classList.remove('ar-img-set','ar-img-set-2','ar-img-set-3','ar-img-set-first','ar-img-set-last');
  });
  d.querySelectorAll('a[href^="/"]').forEach(a => { a.removeAttribute('target'); a.removeAttribute('rel'); });
  return d.innerHTML;
}

/* QuillはHTMLを再読み込みするとき、data-*属性を落とすことがある。
   本文画像のレイアウト設定は画像URLだけでは復元できないため、
   読み込み元HTMLの同じ順番の画像から属性を戻す。 */
function restoreArticleImageAttributes(root, sourceHtml){
  if (!root || !sourceHtml) return;
  const source = document.createElement('div');
  source.innerHTML = sourceHtml;
  const sourceImages = Array.from(source.querySelectorAll('img'));
  const targetImages = Array.from(root.querySelectorAll('img'));
  const attrs = ['data-layout','data-crop','data-pair-id','data-pair-size','data-zoom','data-x','data-y','alt'];
  const seen = new Map();
  targetImages.forEach((img) => {
    const src = img.getAttribute('src') || '';
    const occurrence = seen.get(src) || 0;
    seen.set(src, occurrence + 1);
    const sourceImage = sourceImages.filter(item => (item.getAttribute('src') || '') === src)[occurrence];
    if (!sourceImage) return;
    attrs.forEach(attr => {
      if (!img.hasAttribute(attr) && sourceImage.hasAttribute(attr)) img.setAttribute(attr, sourceImage.getAttribute(attr) || '');
    });
  });
}

function setArticleBody(html){
  const v = html || '';
  articleLastLoadedBody = v;
  articleRawBodyHtml = v;
  articleQuillUserEdited = false;
  document.getElementById('ar-body').value = v;
  const src = document.getElementById('ar-body-source');
  if (src) src.value = v;
  const q = initArticleEditor();
  if (q) {
    // Quill v1.x の正しい HTML 読み込み API（直接 innerHTML 代入は不可）
    // setText で内部 Delta をリセット → dangerouslyPasteHTML で HTML 全体をペースト
    q.setText('');
    if (v) {
      try {
        q.clipboard.dangerouslyPasteHTML(0, v, 'silent');
      } catch (e) {
        console.warn('Quill paste failed, fallback to convert:', e);
        const delta = q.clipboard.convert(v);
        q.setContents(delta, 'silent');
      }
    }
    restoreArticleImageAttributes(q.root, v);
    q.history.clear();
    // ar-body を Quill が解釈した正規化後 HTML で再同期
    document.getElementById('ar-body').value = q.root.innerHTML;
    refreshArticleImageSetClasses();
    renderArticleImagePairWarning();
  }
  updateArticlePreview(v);
}

function switchArticleEditor(mode){
  const wrap = document.getElementById('ar-editor-wrap');
  if (!wrap) return;
  const visualTab = wrap.querySelector('[data-mode="visual"]');
  const sourceTab = wrap.querySelector('[data-mode="source"]');
  if (mode === 'source') {
    // Visual → Source: push current Quill HTML to textarea
    const current = articleQuill?.root?.innerHTML || articleRawBodyHtml || document.getElementById('ar-body').value || '';
    document.getElementById('ar-body-source').value = current;
    articleRawBodyHtml = current;
    selectArticleImage(null);
    wrap.classList.add('source-mode');
    sourceTab.classList.add('active');
    visualTab.classList.remove('active');
  } else {
    // Source → Visual: push textarea HTML to Quill (proper API)
    const src = document.getElementById('ar-body-source').value;
    articleRawBodyHtml = src;
    if (articleQuill) {
      articleQuill.setText('');
      if (src) {
        try { articleQuill.clipboard.dangerouslyPasteHTML(0, src, 'silent'); }
        catch(e){ articleQuill.setContents(articleQuill.clipboard.convert(src), 'silent'); }
      }
      restoreArticleImageAttributes(articleQuill.root, src);
      articleQuill.history.clear();
    }
    updateArticlePreview(src, true);
    document.getElementById('ar-body').value = src;
    wrap.classList.remove('source-mode');
    visualTab.classList.add('active');
    sourceTab.classList.remove('active');
  }
}

/* ==============================================================
   IMAGE POSITION CONTROL (generic — artist / venue / festival)
   ============================================================== */
const FORM_BY_PREFIX = {a:'artist', v:'venue', f:'festival'};
function setImagePos(prefix, val){
  document.getElementById(prefix+'-imagePosition').value = val;
  syncImagePos(prefix);
}
function syncImagePos(prefix){
  const val = (document.getElementById(prefix+'-imagePosition').value || 'center').trim();
  const formId = '#form-' + (FORM_BY_PREFIX[prefix] || prefix);
  const btns = document.querySelectorAll(formId+' .img-pos-btn');
  btns.forEach(b => b.classList.toggle('active', b.dataset.pos === val));
  const prev = document.getElementById(prefix+'-imagePosPreview');
  // 配信は webp のみ。生値のままだと 404 で位置調整のプレビューが空になる。
  const img = webp((document.getElementById(prefix+'-image')?.value || '').trim());
  if (img && prev) {
    prev.style.display = 'block';
    prev.style.backgroundImage = `url('${img}')`;
    prev.style.backgroundPosition = val;
  } else if (prev) {
    prev.style.display = 'none';
  }
  if(prefix==='v') GALLERY_SLOTS.forEach(slot=>syncGalleryPositionPreview_(slot,val));
  refreshDetailPreviewSafely_();
}
function syncGalleryPositionPreview_(slot, coverPosition){
  const input=document.getElementById('v-gallery-'+slot+'-position');
  const value=cmsSafeObjectPosition(input?.value||'');
  input?.parentElement?.querySelectorAll('.img-pos-btn').forEach(button=>button.classList.toggle('active',button.dataset.pos===value));
  const preview=document.querySelector(`#preview-v-gallery-${slot} img`);
  if(preview) preview.style.objectPosition=value||cmsSafeObjectPosition(coverPosition)||'center';
}
/* 「👁 Preview」の hero に Image Position を効かせる。

   ⚠️ 2026-08-14 まで、Preview overlay は object-position を一切出しておらず、
   Image Position を top にしても**常に中央で表示していた**。
   位置調整のための機能なのに、確認画面がその調整を見せていなかった。

   枠の比率も詳細ページと揃える（AUDIT §9-84）:
     アーティスト 3/2（detail.css .detail-hero-portrait）
     会場        16/9（.detail-hero）
     フェス       16/10（.detail-hero-image）
   ここがずれるとプレビューが嘘をつく。 */
const PV_HERO_RATIO = {a:'3/2', v:'16/9', f:'16/10'};
function pvHeroStyle(prefix){
  const pos = (document.getElementById(prefix+'-imagePosition')?.value || 'center').trim() || 'center';
  return `aspect-ratio:${PV_HERO_RATIO[prefix]};--pv-pos:${pos.replace(/[";]/g,'')}`;
}

// Aliases for backward compatibility
function setArtistImagePos(val){ setImagePos('a', val); }
function syncArtistImagePos(){ syncImagePos('a'); }

/* ==============================================================
   GEOCODING
   ============================================================== */
function geocode(prefix) {
  const addr = document.getElementById(prefix+'-address').value.trim();
  if (!addr) return toast('住所を入力してください','error');
  toast('位置情報を検索中…','info');
  // OpenStreetMap Nominatim（APIキー不要・無料）。1秒1リクエストのポリシーに注意。
  fetch('https://nominatim.openstreetmap.org/search?format=json&limit=1&q='+encodeURIComponent(addr))
    .then(r=>r.json()).then(d=>{
      if (Array.isArray(d) && d[0] && d[0].lat && d[0].lon) {
        document.getElementById(prefix+'-lat').value=parseFloat(d[0].lat).toFixed(4);
        document.getElementById(prefix+'-lng').value=parseFloat(d[0].lon).toFixed(4);
        updateLocationMap(prefix);
        toast('座標を設定しました','success');
      } else toast('位置情報の検索に失敗しました：該当なし','error');
    }).catch(()=>toast('位置情報の検索に失敗しました','error'));
}

/* LOCATION（施設名）から住所 + 緯度経度をまとめて取得する。
   施設名だけだと曖昧なので City を添えて精度を上げ、日本語の住所で返す。
   ADDRESS は上書きせず「空のときだけ」自動入力し、既存の手入力を尊重する。 */
function geocodeFromLocation(prefix) {
  /* 施設名から住所と座標を引く。

     【会場（v）は Location 欄を持たない】
     フェスは開催地が回ごとに変わるので LOCATION 列があるが、
     会場は名前そのものが施設名。そこで v のときは NAME を使う。

     住所からの検索（geocode）は日本語住所だとほぼ当たらない。
     実測（2026-08-09）:
       「東京都渋谷区円山町2-16」 → 取得できず
       「WOMB 渋谷」              → 35.6584, 139.6950
     会場登録では住所も座標も手入力になっていたので、こちらを使えるようにする。
     AUDIT §9-59。 */
  const primaryLoc = prefix === 'v'
    ? (document.getElementById('v-name')?.value || '').trim()
    : (document.getElementById(prefix+'-location')?.value || '').trim();
  const jaLoc = prefix === 'f'
    ? (document.getElementById('f-location_ja')?.value || '').trim()
    : '';
  // 日本の施設は日本語名の方が地図サービスで照合しやすい。
  // location_ja が未入力の既存行は、従来どおり LOCATION を使う。
  const loc = jaLoc || primaryLoc;
  if (!loc) return toast(prefix === 'v'
    ? '会場名（Name）を入力してください'
    : 'Location / Location (JA)（施設名）を入力してください','error');
  const city = (document.getElementById(prefix+'-city')?.value || '').trim();
  // 施設名 + 市 + 国。まず絞り込みで検索し、ダメなら施設名単体で再試行する。
  const queries = [ [loc, city, 'Japan'].filter(Boolean).join(', '), loc + ', Japan' ];
  const addrEl = document.getElementById(prefix+'-address');
  const latEl = document.getElementById(prefix+'-lat');
  const lngEl = document.getElementById(prefix+'-lng');
  toast('📍 施設名から検索中...','info');

  const nominatim = (q) =>
    fetch('https://nominatim.openstreetmap.org/search?format=json&addressdetails=1&limit=1&accept-language=ja&q='+encodeURIComponent(q))
      .then(r=>r.json()).catch(()=>null);
  /* 日本国内の座標か確かめてから入れる。

     施設名検索は「それらしい別の場所」を返すことがある。実測（2026-08-09）:
       「UNIT, 代官山」→ 37.4527, 116.2691  ← 中国内陸部
     正しくは 35.6471, 139.7023（東京・代官山）。
     確認せずに入れると、当たったように見えて**まったく違う場所**が入る。
     地図リンクも詳細ページの座標も狂うが、数字なので目視では気づけない。

     日本の範囲（およそ 北緯20〜46 / 東経122〜154）に入らない結果は捨てる。
     捨てたことは黙らず伝える。AUDIT §9-59。 */
  const inJapan = (lat, lon) =>
    lat >= 20 && lat <= 46 && lon >= 122 && lon <= 154;

  const applyHit = (hit) => {
    const lat = parseFloat(hit.lat), lon = parseFloat(hit.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || !inJapan(lat, lon)) {
      return false;
    }
    latEl.value = lat.toFixed(4);
    lngEl.value = lon.toFixed(4);
    if (!addrEl.value.trim() && hit.display_name) addrEl.value = hit.display_name;
    updateLocationMap(prefix);
    return true;
  };

  (async () => {
    // 1) まず Nominatim を直接。有名施設（英/日）はこれで当たる。
    // ポリシー(1req/秒)を守るため、2回目以降のクエリは間隔を空ける。
    let first = true;
    const politeNominatim = async (q) => {
      if (!first) await new Promise(r => setTimeout(r, 1100));
      first = false;
      return nominatim(q);
    };
    for (const q of queries) {
      const d = await politeNominatim(q);
      if (Array.isArray(d) && d[0] && d[0].lat && d[0].lon) {
        if (applyHit(d[0])) {
          toast('住所と座標を取得しました — 内容を確認してください','success');
          return;
        }
        // 日本国外だった。採用せず次の候補へ。
      }
    }

    // 2) 見つからなければ Claude に日本語の正式名称＋住所を推定させ、それで再検索。
    //    （英語表記の施設名は OSM に載っていないことが多いため）
    toast('🤖 AIで施設名を照合中...','info');
    let resolved;
    try {
      resolved = await fetch(GAS_URL, {
        method: 'POST',
        body: JSON.stringify({ action: 'resolve_place', location: loc, city: city })
      }).then(r=>r.json());
    } catch (_) {}

    if (resolved && resolved.status === 'ok') {
      const tryQueries = [resolved.name_ja, resolved.address].filter(Boolean);
      for (const q of tryQueries) {
        const d = await politeNominatim(q);
        if (Array.isArray(d) && d[0] && d[0].lat && d[0].lon) {
          if (applyHit(d[0])) {
            // AI が返した住所の方が読みやすければ、それで上書き（空のときだけ）
            if (!addrEl.value.trim() && resolved.address) addrEl.value = resolved.address;
            toast('AIで照合して座標を取得しました — 内容を確認してください','success');
            return;
          }
        }
      }
      // Nominatim では最終的に当たらなかったが、AI住所は入れておく（座標は手動 Geocode 可）
      if (!addrEl.value.trim() && resolved.address) {
        addrEl.value = resolved.address;
    toast('住所を推定しました。ADDRESS横の「住所から座標」で座標を取得してください','info');
        return;
      }
    }
    toast('施設名から見つかりませんでした。ADDRESSに住所を入れて「住所から座標」を試してください','error');
  })();
}

/* ==============================================================
   LINEUP AUTOCOMPLETE
   ============================================================== */
const artistSuggestionStore = new Map();
let artistSuggestionSeq = 0;

function artistSearchKey(value){
  return String(value||'').normalize('NFKC').toLowerCase().trim().replace(/\s+/g,' ');
}
function artistSlugKey(value){
  return artistSearchKey(value).replace(/[\s_]+/g,'-').replace(/[^a-z0-9-]/g,'').replace(/-+/g,'-').replace(/^-+|-+$/g,'');
}
function artistCompactKey(value){
  return artistSearchKey(value).replace(/[^a-z0-9]/g,'');
}
function artistEditDistance(a,b){
  const prev=Array.from({length:b.length+1},(_,i)=>i);
  for(let i=1;i<=a.length;i++){
    const cur=[i];
    for(let j=1;j<=b.length;j++) cur[j]=Math.min(cur[j-1]+1,prev[j]+1,prev[j-1]+(a[i-1]===b[j-1]?0:1));
    for(let j=0;j<cur.length;j++) prev[j]=cur[j];
  }
  return prev[b.length];
}

/* matchArtist() は厳密な照合のままにし、候補提示だけを担当する。 */
function suggestArtistCandidates(input){
  const raw=String(input||'').trim();
  const q=artistSearchKey(raw);
  if(q.length<2) return [];
  const qSlug=artistSlugKey(q), qCompact=artistCompactKey(q);
  const out=[];
  ARTIST_DB.forEach(a=>{
    const id=String(a.id||''), name=String(a.name||'');
    const idKey=artistSearchKey(id), nameKey=artistSearchKey(name);
    const idSlug=artistSlugKey(id), nameSlug=artistSlugKey(name);
    let score=0, reason='';
    if(idKey===q || nameKey===q){ score=100; reason='完全一致'; }
    else if(qSlug && (idSlug===qSlug || nameSlug===qSlug) && !(qCompact.length<=3 && qCompact===artistCompactKey(name))){ score=95; reason='表記ゆれ'; }
    else if(q.length>=3 && (idKey.startsWith(q) || nameKey.startsWith(q))){ score=82; reason='前方一致'; }
    else if(q.length>=4 && (
      idKey.includes(q) || nameKey.includes(q) ||
      (q.startsWith(idKey) && !/[a-z0-9]/.test(q[idKey.length]||'')) ||
      (q.startsWith(nameKey) && !/[a-z0-9]/.test(q[nameKey.length]||''))
    )){ score=76; reason='部分一致'; }
    else {
      const qWords=q.split(/[^a-z0-9]+/).filter(Boolean);
      const nWords=nameKey.split(/[^a-z0-9]+/).filter(Boolean);
      const isSubject=qWords.length && nWords.length && qWords[0]===nWords[0] && qWords[0].length>=4;
      if(isSubject){ score=72; reason='主体名一致'; }
      else if(qCompact.length>=4 && Math.min(artistEditDistance(qCompact,artistCompactKey(id)),artistEditDistance(qCompact,artistCompactKey(name)))<=2){
        const d=Math.min(artistEditDistance(qCompact,artistCompactKey(id)),artistEditDistance(qCompact,artistCompactKey(name)));
        if(d/Math.max(qCompact.length,artistCompactKey(name).length)<=.25){ score=60-d; reason='編集距離'; }
      }
    }
    if(score) out.push({id,name,score,reason,confidence:score>=80?'high':score>=70?'medium':'low'});
  });
  return out.sort((a,b)=>b.score-a.score||a.name.localeCompare(b.name)).slice(0,3);
}

function suggestionButton(prefix, source, candidate){
  const key=String(++artistSuggestionSeq);
  artistSuggestionStore.set(key,{prefix,source,id:candidate.id});
  return '<button type="button" class="lineup-suggestion" onclick="adoptArtistSuggestion(\''+key+'\')">採用: '+esc(candidate.name)+' <small>'+esc(candidate.id)+' · '+esc(candidate.reason)+'</small></button>';
}

function adoptArtistSuggestion(key){
  const item=artistSuggestionStore.get(String(key));
  if(!item) return;
  const arr=lineups[item.prefix]||[];
  const idx=arr.indexOf('?'+item.source);
  if(idx<0) return;
  arr[idx]=item.id;
  artistSuggestionStore.delete(String(key));
  renderLineupTags(item.prefix);
}

function filterArtists(inputId, listId, prefix) {
  const val = document.getElementById(inputId).value.trim();
  const list = document.getElementById(listId);
  acHighlight = -1;
  if (!val) { list.classList.remove('show'); return; }
  const matches = suggestArtistCandidates(val).filter(a=>!lineups[prefix].includes(a.id));
  if (!matches.length) { list.classList.remove('show'); return; }
  // 候補は表示するだけにし、クリックしたときだけ明示的に採用する。
  // 入力値 (例: YAMA) を候補 (例: YAMARCHY) に暗黙変換しない。
  list.innerHTML = matches.map(a => '<div class="autocomplete-item" role="button" tabindex="0" onclick="addLineup(\''+prefix+'\',\''+a.id+'\')"><strong>候補を採用: '+esc(a.name)+'</strong> <span style="opacity:.5;font-size:.8em">'+esc(a.id)+' · '+esc(a.reason)+'</span></div>').join('');
  list.classList.add('show');
}
function acKeydown(e, listId, prefix) {
  /* 日本語入力の「変換確定」Enter を拾わない。

     IME で変換中の Enter は「変換を確定する」操作であって、入力を終える
     操作ではない。ここで拾うと変換途中の文字（例:「やま」）がそのまま
     LINEUP に入り、続きが打てなくなる（2026-08-08 報告 / AUDIT §9-57）。
     isComposing は変換中に true。keyCode 229 は古いブラウザの同等表現。 */
  if(e.isComposing || e.keyCode === 229) return;
  const list=document.getElementById(listId), items=list.querySelectorAll('.autocomplete-item');
  if(e.key==='Enter'&&acHighlight<0){
    const input=document.getElementById(prefix+'-lineupInput');
    const raw=input&&input.value.trim();
    if(raw){
      e.preventDefault();
      const tag='?'+raw;
      if(!lineups[prefix].includes(tag)) lineups[prefix].push(tag);
      renderLineupTags(prefix);
      input.value='';
      list.classList.remove('show');
    }
    return;
  }
  if (!items.length) return;
  if (e.key==='ArrowDown'){e.preventDefault();acHighlight=Math.min(acHighlight+1,items.length-1)}
  else if(e.key==='ArrowUp'){e.preventDefault();acHighlight=Math.max(acHighlight-1,0)}
  else if(e.key==='Enter'&&acHighlight>=0){e.preventDefault();items[acHighlight].click();return}
  else return;
  items.forEach((it,i)=>it.classList.toggle('highlight',i===acHighlight));
}
function addLineup(prefix,id){
  if(lineups[prefix].includes(id))return;
  lineups[prefix].push(id);renderLineupTags(prefix);
  document.getElementById(prefix+'-lineupInput').value='';
  document.getElementById(prefix+'-autocomplete').classList.remove('show');
}
/* 未照合タグを、打った表記のまま ARTISTS へ登録して照合済みにする。

   ID は名前から生成するが、**表記（NAME）は打ったものをそのまま使う。**
   §9-25 では ID から名前を機械復元して TKO→Tko / Ben UFO→Ben Ufo のように
   30件を壊した。同じことを繰り返さない。 */
async function registerLineupArtist(prefix, tag){
  const name = String(tag).startsWith('?') ? String(tag).slice(1) : String(tag);
  const id = artistIdFromName(name);
  if(!id){
    return toast('「'+name+'」から ID を作れません。アーティスト一覧から手動で追加してください','error');
  }
  if((ARTIST_DB||[]).some(a=>String(a.id)===id)){
    return toast('ID「'+id+'」は既にあります。候補から選ぶか、別の表記にしてください','error');
  }
  if(!confirm('ARTISTS に登録します。\n\n  表示名: '+name+'\n  ID: '+id+'\n\nよろしいですか？')) return;
  toast('登録中...','info');
  const r = await gasPostJson_({action:'add_artist', id, name});
  if(!(r && (r.status==='ok' || r.success))){
    return toast('登録に失敗しました：'+((r&&r.message)||'不明'),'error');
  }
  ARTIST_DB.push({id,name});
  if(typeof ARTIST_LIST!=='undefined') ARTIST_LIST.push(id);
  const arr = lineups[prefix]||[];
  const i = arr.indexOf(tag);
  if(i>=0) arr[i]=id;
  markFormDirty();
  renderLineupTags(prefix);
  toast('「'+name+'」を登録しました（ID: '+id+'）','success');
}

function removeLineup(prefix,id){lineups[prefix]=lineups[prefix].filter(a=>a!==id);renderLineupTags(prefix)}
/* LINEUP を一括クリアする。前回の出演者を1組ずつ消す手間をなくす（2026-09-13 要望）。
   ここではフォーム上の配列を空にするだけで、シートは「保存」を押すまで変わらない。
   誤操作を防ぐため件数を見せて確認する。 */
function clearLineup(prefix){
  const arr = lineups[prefix] || [];
  if (!arr.length) return toast('LINEUP は既に空です', 'info');
  if (!confirm(arr.length + '組の出演者をすべて削除します。\n（保存を押すまでシートは変わりません）\n\n続けますか？')) return;
  lineups[prefix] = [];
  renderLineupTags(prefix);
  markFormDirty();
  toast(arr.length + '組を削除しました。保存を押すと反映されます', 'success');
}

/* 開催回（Editions）の LINEUP を一括クリアする。textarea も再描画で空になる。 */
function clearEditionLineup(i){
  const ed = editions[i];
  if (!ed) return;
  const n = (ed.lineup || []).length;
  if (!n) return toast('この開催回の LINEUP は既に空です', 'info');
  if (!confirm(editionLabel(ed.year) + ' の出演者 ' + n + '組をすべて削除します。\n（保存を押すまでシートは変わりません）\n\n続けますか？')) return;
  updateEditionField(i, 'lineup', []);
  renderEditions();
  toast(n + '組を削除しました。保存を押すと反映されます', 'success');
}
function renderLineupTags(prefix){
  document.getElementById(prefix+'-lineupTags').innerHTML=lineups[prefix].map(a=>{
    const isUnmatched=a.startsWith('?');
    const display=isUnmatched?a.substring(1):a;
    const cls='lineup-tag'+(isUnmatched?' unmatched':'');
    const escaped=a.replace(/'/g,"\\'");
    if(!isUnmatched) return '<div class="'+cls+'">'+esc(display)+'<span class="remove" onclick="removeLineup(\''+prefix+'\',\''+escaped+'\')">&times;</span></div>';
    const candidates=suggestArtistCandidates(display);
    const buttons=candidates.map(c=>suggestionButton(prefix,display,c)).join('');
    /* 候補が違うとき（例: YAMA と打ったのに候補は Yamarchy）に、打った表記の
       まま ARTISTS へ登録する導線。これが無いと「未登録のまま保存 →
       Artists 画面へ移動 → 手入力」と往復が要る。
       一括自動登録は復活させない（§9-25 で公式表記を30件壊した）。 */
    const reg='<button type="button" class="lineup-suggestion lineup-register" '
      + 'onclick="registerLineupArtist(\''+prefix+'\',\''+escaped+'\')">'
      + '＋「'+esc(display)+'」を新規登録</button>';
    return '<div class="lineup-unmatched-wrap"><div class="'+cls+'">'+esc(display)+'<span class="remove" onclick="removeLineup(\''+prefix+'\',\''+escaped+'\')">&times;</span></div><div class="lineup-suggestions">'+buttons+reg+'</div></div>';
  }).join('');
}

/* ==============================================================
   EDITIONS
   ============================================================== */
/* 開催回の識別子は "YYYY" または "YYYY-N"（同年複数回・2026-09-13 対応）。
   EDITION_ID={festivalId}-{この値} なので、同年でも一意になる。
   表示は "2026 #2"。ビルド側 scripts/build-detail-pages.mjs の
   editionKeyParts()/editionLabel() と同じ規則。片方だけ直さないこと。 */
function editionKeyParts(value){
  const m = String(value || '').trim().match(/^(\d{4})(?:-(\d+))?$/);
  return m ? { year: Number(m[1]), seq: m[2] ? Number(m[2]) : 1 } : { year: 0, seq: 0 };
}
function editionLabel(value){
  const p = editionKeyParts(value);
  return p.year ? (p.seq > 1 ? `${p.year} #${p.seq}` : String(p.year)) : String(value || '');
}
function editionDraft(year, fields={}){
  return {year,edition:'',date:'',location:'',location_ja:'',pref:'',venueId:'',address:'',lat:'',lng:'',ticketUrl:'',flyer:'',status:'announced',lineup:[],...fields};
}
/* 「＋ 開催回を追加」の初期値。既存の最新年+1、開催回が無ければ今年。 */
function nextEditionYear(){
  const years = editions.map(e => editionKeyParts(e.year).year)
    .filter(y => Number.isInteger(y) && y > 0);
  return String(years.length ? Math.max(...years) + 1 : Number(fmtDate(new Date()).slice(0,4)));
}
function latestEditionForAdd_(){
  return editions.reduce((best, e) => {
    const p = editionKeyParts(e.year), bp = editionKeyParts(best?.year);
    return !best || p.year > bp.year || (p.year === bp.year && p.seq > bp.seq) ? e : best;
  }, null);
}
function showEditionAddInput(){
  const input = document.getElementById('edition-add-year');
  const wrap = document.getElementById('edition-add-input');
  if (!input || !wrap) return;
  wrap.hidden = false;
  input.value = nextEditionYear();
  input.focus();
  input.select();
}
function hideEditionAddInput(){
  const wrap = document.getElementById('edition-add-input');
  if (wrap) wrap.hidden = true;
}
function handleEditionAddKeydown(event){
  if(event.key === 'Enter'){ event.preventDefault(); addEdition(); }
  if(event.key === 'Escape'){ event.preventDefault(); hideEditionAddInput(); }
}
function addEdition(){
  const input = document.getElementById('edition-add-year');
  const raw = String(input?.value || '').trim();
  const currentYear = Number(fmtDate(new Date()).slice(0,4));
  if(!/^\d{4}$/.test(raw)) return toast('開催回の年は4桁で入力してください','error');
  const year = Number(raw);
  if(year < 1980 || year > currentYear + 5) return toast('開催回の年は1980年から'+(currentYear+5)+'年の範囲で入力してください','error');
  if(editions.some(e => editionKeyParts(e.year).year === year)){
    return toast(year+'年の回は既にあります。同じ年の2回目なら「＋ 同じ年にもう1回」を使ってください','error');
  }
  const latest = latestEditionForAdd_();
  const latestYear = editionKeyParts(latest?.year).year;
  const isNext = !latest || year > latestYear;
  const fields = {status: year < currentYear ? 'finished' : 'announced'};
  if(isNext && latest){
    Object.assign(fields, {location:latest.location||'',location_ja:latest.location_ja||'',pref:latest.pref||'',venueId:latest.venueId||'',address:latest.address||'',lat:latest.lat||'',lng:latest.lng||''});
    if(year - latestYear === 1 && /^\d+$/.test(String(latest.edition||''))) fields.edition = String(Number(latest.edition)+1);
  }
  editions.push(editionDraft(raw, fields));
  selectedEditionIndex = editions.length - 1;
  markFormDirty();
  renderEditions();
  hideEditionAddInput();
  refreshDetailPreviewSafely_();
  toast(year+'年の'+(isNext?'次の':'過去の')+'回を作成しました。'+(isNext?'日程・チケット・フライヤー・LINEUP ':'日程・会場・LINEUP ')+'を入力して保存してください','info');
}
/* 同じ年に2回目以降の開催回を作る。連番は既存の最大+1（2026 → 2026-2 → 2026-3）。
   会場・住所・座標は引き継ぎ、日程・チケット・フライヤー・LINEUPは空にする
   （年入力で次の回を作る場合と同じ方針）。 */
function addSameYearEdition(){
  const base = editions[selectedEditionIndex];
  if (!base) return toast('先に既存の開催回を選択してください', 'error');
  const year = editionKeyParts(base.year).year;
  if (!year) return toast('選択中の開催回の年が不正です（例: 2026）', 'error');
  const maxSeq = editions.reduce((m, e) => {
    const p = editionKeyParts(e.year);
    return p.year === year ? Math.max(m, p.seq) : m;
  }, 0);
  const key = `${year}-${maxSeq + 1}`;
  if (editions.some(e => String(e.year || '').trim() === key)) return toast('開催回 ' + editionLabel(key) + ' は既にあります', 'error');
  if (!confirm(editionLabel(key) + ' の開催回を作成します。\n日程・チケット・フライヤー・LINEUPは空欄で作成されます。')) return;
  editions.push({ year: key, edition: '', date: '', location: base.location || '', location_ja: base.location_ja || '', pref: base.pref || '', venueId: base.venueId || '', address: base.address || '', lat: base.lat || '', lng: base.lng || '', ticketUrl: '', flyer: '', status: 'announced', lineup: [] });
  selectedEditionIndex = editions.length - 1;
  markFormDirty();
  renderEditions();
  refreshDetailPreviewSafely_();
  toast(editionLabel(key) + ' を作成しました。日程・LINEUPを入力してください', 'info');
}
function removeEdition(i){
  editions.splice(i,1);
  selectedEditionIndex = Math.max(0, Math.min(selectedEditionIndex, editions.length - 1));
  renderEditions();
  refreshDetailPreviewSafely_();
}
function selectEdition(i){
  selectedEditionIndex = Math.max(0, Math.min(Number(i) || 0, editions.length - 1));
  renderEditions();
  refreshDetailPreviewSafely_();
}
function updateEditionField(i, key, value){
  if(!editions[i]) return;
  if(key==='year'){
    const oldId=editions[i]._editionId, oldYear=String(editions[i].year||'').trim(), newYear=String(value).trim();
    const newId=oldId ? (oldYear && String(oldId).endsWith('-'+oldYear) ? String(oldId).slice(0,-oldYear.length)+newYear : String(oldId).replace(/-[^-]+$/, '-'+newYear)) : '';
    if(newId && oldId && newId!==oldId) (editions[i].programs||[]).forEach(p=>{p.EDITION_ID=newId;});
    if(newId) editions[i]._editionId=newId;
  }
  editions[i][key] = value;
  if(key==='lineup') updateLineupMetaFromRows_(editions[i]);
  markFormDirty();
  refreshDetailPreviewSafely_();
}
function updateLineupMetaFromRows_(ed){
  const previous=ed.lineupMeta||{}, next={}, counts={};
  (ed.lineup||[]).forEach((name)=>{const key=lineupArtistKey(name), index=counts[key]||0;counts[key]=index+1;const old=Array.isArray(previous[key])?previous[key][index]:(index===0?previous[key]:null);next[key]=next[key]||[];next[key][index]={...(old||{})};});
  ed.lineupMeta=next;
}
function parseEditionLineupText(value){
  return String(value||'').split(/[\n,]+/).map(s=>s.trim()).filter(Boolean);
}
/* サイトの scripts/lineup-label-resolution.mjs と同じ規則で、入力中の
   ACT_LABEL がどこへリンクされるかを表示する。ここでは保存前の文字列を
   見せるだけで、ed.lineup や保存処理は変更しない。 */
function lineupPreviewNorm_(value){
  return String(value||'').toLowerCase().replace(/\s+/g,' ').trim();
}
function lineupPreviewLoose_(value){
  return String(value||'').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
}
function lineupPreviewIsPublished_(status){
  const s=String(status==null?'':status).trim().toLowerCase();
  return s!=='draft'&&s!=='archived';
}
function lineupPreviewMaps_(artistDB){
  const all=new Map(), published=new Map(), publishedLoose=new Map(), publishedIds=new Set();
  const addLoose=(value,id)=>{
    const key=lineupPreviewLoose_(value);
    if(!key) return;
    const previous=publishedLoose.get(key);
    if(previous===undefined) publishedLoose.set(key,id);
    else if(previous!==id) publishedLoose.set(key,'');
  };
  (Array.isArray(artistDB)?artistDB:[]).forEach(a=>{
    const id=String(a&&a.id||'').trim(), name=String(a&&a.name||'').trim();
    if(!id) return;
    const item={id,name,status:String(a&&a.status||'').trim().toLowerCase()};
    [name,id].forEach(value=>{
      const key=lineupPreviewNorm_(value);
      if(key&&!all.has(key)) all.set(key,item);
      if(lineupPreviewIsPublished_(item.status)&&key&&!published.has(key)) published.set(key,id);
      if(lineupPreviewIsPublished_(item.status)) addLoose(value,id);
    });
    if(lineupPreviewIsPublished_(item.status)) publishedIds.add(id);
  });
  return {all,published,publishedLoose,publishedIds};
}
function lineupPreviewPublishedId_(value,maps){
  const exact=maps.published.get(lineupPreviewNorm_(value))||'';
  if(exact) return exact;
  const loose=lineupPreviewLoose_(value);
  return loose ? (maps.publishedLoose.get(loose)||'') : '';
}
function lineupPreviewSplit_(actLabel,nameToArtist,publishedArtistIds){
  const label=String(actLabel||'').trim();
  const maps={published:nameToArtist,publishedLoose:new Map(),publishedIds:publishedArtistIds};
  for(const [name,id] of nameToArtist){
    const key=lineupPreviewLoose_(name);
    if(!key||!id) continue;
    const previous=maps.publishedLoose.get(key);
    if(previous===undefined) maps.publishedLoose.set(key,id);
    else if(previous!==id) maps.publishedLoose.set(key,'');
  }
  if(!label||/[()（）]/.test(label)||lineupPreviewPublishedId_(label,maps)) return null;
  const separator=/(\s+b2b\s+|×|\s+x\s+|\s+&\s+)/ig;
  const parts=[],joins=[]; let last=0,match;
  while((match=separator.exec(label))!==null){
    parts.push(label.slice(last,match.index).trim()); joins.push(match[0].trim()); last=match.index+match[0].length;
  }
  if(!joins.length) return null;
  parts.push(label.slice(last).trim());
  if(parts.some(part=>!part)) return null;
  const resolved=parts.map(name=>{
    const byName=lineupPreviewPublishedId_(name,maps);
    const byId=/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)&&publishedArtistIds.has(name)?name:'';
    const id=byName||byId;
    return {name,id:id&&publishedArtistIds.has(id)?id:''};
  });
  return resolved.some(part=>part.id)?{parts:resolved,joins}:null;
}
function lineupPreviewResolve_(name,maps){
  const key=lineupPreviewNorm_(name);
  if(!key) return {kind:'unmatched',name:String(name||'').trim(),artist:null};
  const publishedId=lineupPreviewPublishedId_(name,maps);
  if(publishedId){
    const artist=maps.all.get(lineupPreviewNorm_(publishedId))||maps.all.get(key);
    return {kind:'linked',name:artist&&artist.name||String(name).trim(),id:publishedId,artist};
  }
  const artist=maps.all.get(key);
  if(artist) return {kind:'unpublished',name:artist.name||String(name).trim(),id:artist.id,artist};
  return {kind:'unmatched',name:String(name||'').trim(),artist:null};
}
function lineupPreviewStatusHtml_(result){
  if(result.kind==='linked') return '<span class="lineup-preview-status lineup-preview-linked">✓ リンク '+esc(result.name)+' <small>('+esc(result.id)+')</small></span>';
  if(result.kind==='unpublished') return '<span class="lineup-preview-status lineup-preview-unpublished">非公開のためリンクなし <small>'+esc(result.name)+'</small></span>';
  return '<span class="lineup-preview-status lineup-preview-unmatched">未登録（'+esc(result.name)+'）</span>';
}
function lineupPreviewPanelContentHtml_(value,artistDB,loading=false){
  const rows=parseEditionLineupText(value), maps=lineupPreviewMaps_(artistDB);
  let linkedGroups=0, compositeGroups=0, linkedPeople=0, unmatchedGroups=0;
  const html=rows.map(label=>{
    const whole=lineupPreviewResolve_(label,maps);
    const composite=lineupPreviewSplit_(label,maps.published,maps.publishedIds);
    if(composite){
      compositeGroups++;
      const results=composite.parts.map(part=>lineupPreviewResolve_(part.name,maps));
      linkedPeople+=results.filter(x=>x.kind==='linked').length;
      return '<div class="lineup-preview-row lineup-preview-composite">'+results.map((result,n)=>
        (n?'<span class="lineup-preview-join"> '+esc(composite.joins[n-1])+' </span>':'')+lineupPreviewStatusHtml_(result)
      ).join('')+'</div>';
    }
    if(whole.kind==='linked') linkedGroups++;
    if(whole.kind==='unmatched') unmatchedGroups++;
    const hasSeparator=/(\s+b2b\s+|×|\s+x\s+|\s+&\s+)/i.test(label);
    let reason='';
    if(hasSeparator&&whole.kind==='unmatched'){
      reason=/[()（）]/.test(label)
        ? '括弧付きのため分けません（名前だけ表示）'
        : '登録済みの人がいないため分けません（名前だけ表示）';
    }
    return '<div class="lineup-preview-row">'+lineupPreviewStatusHtml_(whole)
      +(reason?'<span class="lineup-preview-reason">'+reason+'</span>':'')+'</div>';
  }).join('');
  const summary='リンク付き '+linkedGroups+'組 / 共演 '+compositeGroups+'組（リンク '+linkedPeople+'人）/ 未登録 '+unmatchedGroups+'組';
  return (loading?'<div class="lineup-preview-loading">アーティスト名簿を読み込み中…</div>':'')
    +'<div class="lineup-link-preview-summary">'+summary+'</div>'
    +(html||'<div class="lineup-preview-empty">入力するとリンク判定を表示します</div>');
}
function lineupPreviewPanelHtml_(value,artistDB,loading=false){
  return '<div class="lineup-link-preview">'+lineupPreviewPanelContentHtml_(value,artistDB,loading)+'</div>';
}
function lineupPreviewPanelWithIdHtml_(index,value,artistDB,loading=false){
  return '<div id="edition-lineup-preview-'+index+'" class="lineup-link-preview">'
    +lineupPreviewPanelContentHtml_(value,artistDB,loading)+'</div>';
}
function updateEditionLineupPreview_(textarea,index){
  const panel=document.getElementById('edition-lineup-preview-'+index);
  if(panel) panel.innerHTML=lineupPreviewPanelContentHtml_(textarea.value,ARTIST_DB);
  const ed=editions[index]; if(ed){ ed.lineup=parseEditionLineupText(textarea.value); updateLineupMetaFromRows_(ed); const host=textarea.closest('.edition-lineup-label')?.querySelector('.edition-lineup-meta'); if(host){ const holder=document.createElement('div'); holder.innerHTML=renderEditionLineupMetaHtml_(index,ed); host.replaceWith(holder.firstElementChild); } markFormDirty(); refreshDetailPreviewSafely_(); }
}
function refreshEditionLineupPreviews_(){
  editions.forEach((_,index)=>{
    const panel=document.getElementById('edition-lineup-preview-'+index);
    const textarea=document.getElementById('edition-lineup-input-'+index);
    if(panel&&textarea) panel.innerHTML=lineupPreviewPanelContentHtml_(textarea.value,ARTIST_DB);
  });
}
function editionUploadId(ed){
  return String(ed._editionId || ((document.getElementById('f-id')?.value||'').trim()+'-'+String(ed.year||'').trim())).replace(/[^a-z0-9-]+/gi,'-').replace(/^-+|-+$/g,'').toLowerCase();
}
function editionFlyerPreview(i, ed){
  const path=ed.flyer||'';
  if(!path) return '<div class="edition-flyer-preview" id="edition-flyer-preview-'+i+'"></div>';
  const pending=pendingImagePreviews.get(path)||'';
  return '<div class="edition-flyer-preview img-preview" id="edition-flyer-preview-'+i+'" style="display:block"><img src="'+esc(pending||webp(path))+'" alt="flyer preview" style="max-height:140px" onerror="this.style.display=\'none\'"><div class="preview-info">'+esc(path)+'</div></div>';
}
function uploadEditionFlyer(input,i){
  const file=input.files[0], ed=editions[i]; if(!file||!ed) return;
  const id=editionUploadId(ed); if(!id) return toast('開催年またはフェスIDを入力してください','error');
  const previewId='edition-flyer-preview-'+i, previewEl=document.getElementById(previewId);
  toast('フライヤーを圧縮中…','info');
  compressImage(file).then(({dataUrl,blob,width,height,mimeType,ext})=>{
    if(previewEl){previewEl.style.display='block';previewEl.innerHTML='<img src="'+dataUrl+'" alt="preview"><div class="preview-info">uploading...</div>';}
    return gasPostJson_({action:'upload_festival_image',imageData:dataUrl,mimeType,id,type:'festival-flyer',filename:id+'-flyer.'+ext}).then(d=>{
      if(d.status!=='ok'&&!d.success) throw new Error(d.message||'Upload failed');
      const path=d.imagePath||d.path||('images/festivals/'+id+'-flyer.'+ext);
      ed.flyer=path; rememberPendingImagePreview(path,blob); markFormDirty(); renderEditions();
      toast('フライヤーをアップロードしました — 「変更を保存」で保存してください','success');
    });
  }).catch(e=>{toast('フライヤーのアップロードに失敗しました：'+e.message,'error');}).finally(()=>{try{input.value='';}catch(_){} });
}
function uploadEditionFlyerFromUrl(i,button){
  const ed=editions[i], url=(document.getElementById('edition-flyer-url-'+i)?.value||'').trim();
  if(!ed||!url) return;
  const id=editionUploadId(ed); if(!id) return toast('開催年またはフェスIDを入力してください','error');
  if(button) button.disabled=true;
  compressUrlAndUpload(url,'festival-flyer',id).then(r=>{
    if(r){ed.flyer=r.path||('images/festivals/'+id+'-flyer.'+r.comp.ext);rememberPendingImagePreview(ed.flyer,r.comp.blob);markFormDirty();renderEditions();toast('フライヤーをアップロードしました — 「変更を保存」で保存してください','success');return;}
    return gasPostJson_({action:'upload_from_url',imageUrl:url,type:'festival-flyer',id}).then(d=>{
      if(!d.success) throw new Error(d.error||'Upload failed');
      ed.flyer=d.path||('images/festivals/'+id+'-flyer.jpg');markFormDirty();renderEditions();toast('フライヤーをアップロードしました — 「変更を保存」で保存してください','success');
    });
  }).catch(e=>toast('フライヤーのアップロードに失敗しました：'+e.message,'error')).finally(()=>{if(button)button.disabled=false;});
}
function renderEditions(){
  const host=document.getElementById('f-editions');
  if(!host) return;
  const addButton = '<button type="button" class="btn btn-sm btn-accent" id="f-add-edition-btn" onclick="showEditionAddInput()">＋ 開催回を追加</button>';
  const addInput = '<div id="edition-add-input" class="edition-add-input" hidden><label>年<input id="edition-add-year" type="number" min="1980" max="'+(Number(fmtDate(new Date()).slice(0,4))+5)+'" step="1" onkeydown="handleEditionAddKeydown(event)"></label><button type="button" class="btn btn-sm btn-accent" onclick="addEdition()">作成</button><button type="button" class="btn btn-sm" onclick="hideEditionAddInput()">キャンセル</button></div>';
  if(!editions.length){host.innerHTML='<div class="edition-empty">開催回がありません。</div><div class="edition-add-actions">'+addButton+addInput+'</div>';return;}
  selectedEditionIndex=Math.max(0,Math.min(selectedEditionIndex,editions.length-1));
  const ed=editions[selectedEditionIndex], i=selectedEditionIndex;
  const displayOrder = editions.map((x,n)=>({x,n})).sort((a,b)=>{
    const ap=editionKeyParts(a.x.year), bp=editionKeyParts(b.x.year);
    return ap.year-bp.year || ap.seq-bp.seq || a.n-b.n;
  });
  const val=(key)=>esc(ed[key]||'');
  host.innerHTML=`
    <div class="edition-selector-row">
      <label>開催回</label>
      <select onchange="selectEdition(this.value)">${displayOrder.map(({x,n})=>`<option value="${n}" ${n===i?'selected':''}>${esc(x.year ? editionLabel(x.year) : '年未設定')}${x.edition?`（第${esc(x.edition)}回）`:''}</option>`).join('')}</select>
      ${addButton}
      <button type="button" class="btn btn-sm" onclick="addSameYearEdition()">＋ 同じ年にもう1回</button>
      <button type="button" class="btn btn-sm" onclick="removeEdition(${i})">この回を削除</button>
    </div>
    ${addInput}
    <div class="edition-block">
      <div class="edition-fields">
        <label>開催回 <span class="label-hint">年 または 年-連番（例: 2026 / 2026-2）</span><input type="text" placeholder="2026" value="${val('year')}" onchange="updateEditionField(${i},'year',this.value)"></label>
        <label>回数<input type="text" placeholder="例: 3" value="${val('edition')}" onchange="updateEditionField(${i},'edition',this.value)"></label>
        <label>Date range<input type="text" placeholder="YYYY-MM-DD/YYYY-MM-DD" value="${val('date')}" onchange="updateEditionField(${i},'date',this.value)"></label>
        <label>Status<select onchange="updateEditionField(${i},'status',this.value)">${['announced','on-sale','soldout','finished','cancelled'].map(s=>`<option ${ed.status===s?'selected':''}>${s}</option>`).join('')}</select></label>
        <label>表示タイプ<select onchange="updateEditionField(${i},'programLayout',this.value)">${[['','自動'],['timetable','タイムテーブル'],['programs','プログラム'],['journey','場所を巡る'],['off','使わない']].map(([v,l])=>`<option value="${v}" ${ed.programLayout===v?'selected':''}>${l}</option>`).join('')}</select></label>
      </div>
      <div class="edition-fields">
        <label>Location<input type="text" value="${val('location')}" onchange="updateEditionField(${i},'location',this.value)"></label>
        <label>Location (JA)<input type="text" value="${val('location_ja')}" onchange="updateEditionField(${i},'location_ja',this.value)"></label>
        <label>Address<input type="text" value="${val('address')}" onchange="updateEditionField(${i},'address',this.value)"></label>
        <label>Pref<input type="text" placeholder="例: Ibaraki" value="${val('pref')}" onchange="updateEditionField(${i},'pref',this.value)"></label>
      </div>
      <div class="edition-fields">
        <label>Lat<input type="text" value="${val('lat')}" onchange="updateEditionField(${i},'lat',this.value)"></label>
        <label>Lng<input type="text" value="${val('lng')}" onchange="updateEditionField(${i},'lng',this.value)"></label>
        <label>Ticket URL<input type="text" value="${val('ticketUrl')}" onchange="updateEditionField(${i},'ticketUrl',this.value)"></label>
        <label>Flyer path<input type="text" value="${val('flyer')}" readonly></label>
      </div>
      <div class="edition-flyer-tools"><input type="url" id="edition-flyer-url-${i}" placeholder="Flyer image URL"><button type="button" class="btn btn-sm btn-accent" onclick="uploadEditionFlyerFromUrl(${i},this)">UPLOAD URL</button><label class="btn btn-sm">Upload Flyer<input type="file" accept="image/*" style="display:none" onchange="uploadEditionFlyer(this,${i})"></label></div>
      ${editionFlyerPreview(i,ed)}
      ${renderEditionProgramsHtml_(i,ed)}
      <label class="edition-lineup-label">Lineup (1組1行 / comma-separated)
        <textarea id="edition-lineup-input-${i}" rows="5" placeholder="1組1行、またはカンマ区切りで貼り付け" oninput="updateEditionLineupPreview_(this,${i})" onchange="updateEditionField(${i},'lineup',parseEditionLineupText(this.value))">${esc((ed.lineup||[]).join('\n'))}</textarea>
        ${lineupPreviewPanelWithIdHtml_(i,(ed.lineup||[]).join('\n'),ARTIST_DB,!artistDbLoaded)}
        ${renderEditionLineupMetaHtml_(i,ed)}
        <button type="button" class="btn btn-sm" onclick="clearEditionLineup(${i})" style="margin-top:6px">🗑 この回のLINEUPを全部クリア</button>
      </label>
    </div>`;
  if(!artistDbLoaded&&typeof loadArtistDB==='function'){
    loadArtistDB().then(refreshEditionLineupPreviews_);
  }
}

const PROGRAM_COLUMNS=['PROGRAM_ID','EDITION_ID','NAME','NAME_JA','SERIES','TYPE','DATE','DATE_END','START','END','ROOM','PLACE','VENUE_ID','LAT','LNG','TICKET','DESC','DESC_EN','URL','HIGHLIGHT','SORT','STATUS'];
const PROGRAM_TYPES=['show','conference','exhibition','ceremony','other'];
const PROGRAM_STATUSES=['published','draft'];
function editionProgramId_(ed){ return String(ed?._editionId||ed?.__editionId||'').trim() || (ed?.year ? String(detailPreviewValue_('f-id')||'').trim()+'-'+String(ed.year).trim() : ''); }
function programSlugSuggestion_(name, eid, index){ const slug=slugify(name).slice(0,24).replace(/-+$/,''); return eid+'-'+(slug||('p'+(index+1))); }
function programValue_(p,k){ return String(p?.[k]??'').trim(); }
function renderEditionProgramsHtml_(i,ed){
  if(!programSheetAvailable){
    return '<div class="edition-program-unavailable">PROGRAMS シートがまだありません。シートを作るまで入力できません</div>';
  }
  const rows=Array.isArray(ed.programs)?ed.programs:[];
  const editors=rows.map((p,n)=>renderProgramEditorHtml_(i,n,p)).join('');
  return '<div class="edition-programs">'
    + '<h3 class="mono red">プログラム（PROGRAMS）</h3>'
    + editors
    + `<button type="button" class="btn btn-sm" onclick="addEditionProgram(${i})">＋ プログラムを追加</button>`
    + '</div>';
}
function renderProgramEditorHtml_(ei,pi,p){
  const eid=editionProgramId_(editions[ei]);
  const field=(key,label,extra='')=>'<label>'+label
    + `<input data-program-field="1" data-program-index="${pi}" value="${esc(programValue_(p,key))}" ${extra}`
    + ` oninput="updateProgramField(${ei},${pi},'${key}',this.value)"></label>`;
  const select=(key,label,values)=>'<label>'+label
    + `<select onchange="updateProgramField(${ei},${pi},'${key}',this.value)">`
    + values.map(v=>`<option value="${esc(v)}" ${programValue_(p,key)===v?'selected':''}>${esc(v||'—')}</option>`).join('')
    + '</select></label>';
  const title=`${pi+1} · ${programValue_(p,'NAME')||'NAME未入力'}`;
  const mainFields=[
    field('NAME','NAME'), field('SERIES','SERIES'), select('TYPE','TYPE',PROGRAM_TYPES),
    field('DATE','DATE'), field('START','START'), field('END','END'),
    field('ROOM','ROOM'), field('PLACE','PLACE'),
  ].join('');
  const detailFields=[
    field('NAME_JA','NAME_JA'), field('DATE_END','DATE_END'), field('LAT','LAT'),
    field('LNG','LNG'), field('TICKET','TICKET'), field('URL','URL'),
    field('DESC','DESC'), field('DESC_EN','DESC_EN'),
    `<label>HIGHLIGHT<input type="checkbox" ${programValue_(p,'HIGHLIGHT')==='1'?'checked':''}`
      + ` onchange="updateProgramField(${ei},${pi},'HIGHLIGHT',this.checked?'1':'')"></label>`,
    field('PROGRAM_ID','PROGRAM_ID',p._row?'readonly':''),
    select('STATUS','STATUS',PROGRAM_STATUSES),
  ].join('');
  const actions='<div class="edition-program-actions"><b>'+esc(title)+'</b><span>'
    + `<button type="button" class="btn btn-sm" onclick="moveEditionProgram(${ei},${pi},-1)">↑</button>`
    + `<button type="button" class="btn btn-sm" onclick="moveEditionProgram(${ei},${pi},1)">↓</button>`
    + `<button type="button" class="btn btn-sm" onclick="removeEditionProgram(${ei},${pi})">削除</button>`
    + '</span></div>';
  return `<div class="edition-program-row" data-program-row="${pi}">`
    + actions
    + `<div class="edition-fields edition-program-fields">${mainFields}</div>`
    + `<details><summary>詳しく</summary><div class="edition-fields">${detailFields}</div></details>`
    + '</div>';
}
function getLineupMeta_(ed,label,index){
  const key=lineupArtistKey(label);
  const bucket=ed.lineupMeta?.[key];
  return Array.isArray(bucket) ? (bucket[index]||{}) : ((index===0&&bucket)||{});
}
function renderEditionLineupMetaHtml_(ei,ed){
  const labels=parseEditionLineupText((ed.lineup||[]).join('\n'));
  if(!labels.length) return '';
  const counts={};
  const rows=labels.map((name,index)=>{
    const key=lineupArtistKey(name);
    const occurrence=counts[key]||0;
    counts[key]=occurrence+1;
    const meta=getLineupMeta_(ed,name,occurrence);
    const opts=[['','—'],...(ed.programs||[]).map(p=>[
      programValue_(p,'PROGRAM_ID'),
      programValue_(p,'NAME')||programValue_(p,'PROGRAM_ID'),
    ])];
    const options=opts.map(([v,l])=>{
      const selected=String(meta.PROGRAM_ID||'')===v?'selected':'';
      return `<option value="${esc(v)}" ${selected}>${esc(l)}</option>`;
    }).join('');
    return `<tr><td>${esc(name)}</td>`
      + `<td><select onchange="updateLineupMetaField(${ei},${index},'PROGRAM_ID',this.value)">${options}</select></td>`
      + `<td><input value="${esc(meta.STAGE||'')}" onchange="updateLineupMetaField(${ei},${index},'STAGE',this.value)"></td>`
      + `<td><input value="${esc(meta.DAY||'')}" onchange="updateLineupMetaField(${ei},${index},'DAY',this.value)"></td>`
      + `<td><input value="${esc(meta.START||'')}" onchange="updateLineupMetaField(${ei},${index},'START',this.value)"></td>`
      + `<td><input value="${esc(meta.END||'')}" onchange="updateLineupMetaField(${ei},${index},'END',this.value)"></td></tr>`;
  }).join('');
  const open=labels.length?' open':'';
  return `<details class="edition-lineup-meta"${open}>`
    + '<summary>出演者ごとの詳細（プログラム・ステージ・時間）</summary>'
    + '<table><thead><tr><th>名前</th><th>PROGRAM</th><th>STAGE</th>'
    + '<th>DAY</th><th>START</th><th>END</th></tr></thead>'
    + `<tbody>${rows}</tbody></table></details>`;
}
// 編集中の入力や形式不正の値を消さず、保存前検査で確認できるようにする。
function scheduleFieldValue_(key,value){
  if(key!=='START' && key!=='END') return value;
  return window.TJFestivalPrograms.normalizeTime(value) || value;
}
function scheduleSheetRows_(rows){
  return canonicalizeRows(rows).map(row=>{
    const out={...row};
    for(const key of ['START','END']){
      if(row[key]) out[key]=scheduleFieldValue_(key,row[key]);
    }
    return out;
  });
}
function updateProgramField(ei,pi,key,value){
  const ed=editions[ei];
  const p=ed?.programs?.[pi];
  if(!p) return;
  p[key]=scheduleFieldValue_(key,value);
  if(key==='NAME'&&!p._row){
    const id=programSlugSuggestion_(value,editionProgramId_(ed),pi);
    if(!p.PROGRAM_ID||/^.+-p\d+$/.test(p.PROGRAM_ID)){
      p.PROGRAM_ID=id;
      const row=document.querySelector(`[data-program-row="${pi}"]`);
      const input=row?.querySelector('input[oninput*="PROGRAM_ID"]');
      if(input) input.value=id;
    }
  }
  markFormDirty();
  refreshDetailPreviewSafely_();
}
function addEditionProgram(ei){
  const ed=editions[ei];
  if(!ed) return;
  ed.programs=ed.programs||[];
  const p={
    _row:null, EDITION_ID:editionProgramId_(ed), NAME:'', NAME_JA:'', SERIES:'',
    TYPE:'show', DATE:'', DATE_END:'', START:'', END:'', ROOM:'', PLACE:'',
    VENUE_ID:'', LAT:'', LNG:'', TICKET:'', DESC:'', DESC_EN:'', URL:'',
    HIGHLIGHT:'', SORT:'', STATUS:'published',
  };
  p.PROGRAM_ID=programSlugSuggestion_('',editionProgramId_(ed),ed.programs.length);
  ed.programs.push(p);
  markFormDirty();
  renderEditions();
  toast('プログラムを追加しました','info');
}
function moveEditionProgram(ei,pi,delta){
  const list=editions[ei]?.programs||[];
  const to=pi+delta;
  if(to<0||to>=list.length) return;
  [list[pi],list[to]]=[list[to],list[pi]];
  markFormDirty();
  renderEditions();
}
function removeEditionProgram(ei,pi){
  const ed=editions[ei];
  if(!ed?.programs) return;
  const removedId=programValue_(ed.programs[pi],'PROGRAM_ID');
  let cleared=0;
  Object.values(ed.lineupMeta||{}).forEach(bucket=>{
    const rows=Array.isArray(bucket)?bucket:[bucket];
    rows.forEach(meta=>{
      if(removedId&&meta&&String(meta.PROGRAM_ID||'').trim()===removedId){
        meta.PROGRAM_ID='';
        cleared++;
      }
    });
  });
  ed.programs.splice(pi,1);
  markFormDirty();
  renderEditions();
  toast(cleared ? `${cleared}組のプログラム指定を外しました` : '削除しました。保存で反映されます', cleared ? 'warning' : 'info');
}
function updateLineupMetaField(ei,rowIndex,key,value){
  const ed=editions[ei];
  if(!ed) return;
  const labels=ed.lineup||[];
  const counts={};
  let target;
  labels.forEach((name,index)=>{
    const k=lineupArtistKey(name);
    const occurrence=counts[k]||0;
    counts[k]=occurrence+1;
    if(index===rowIndex) target={k,occurrence};
  });
  if(!target) return;
  ed.lineupMeta=ed.lineupMeta||{};
  const current=ed.lineupMeta[target.k];
  const bucket=Array.isArray(current)?current:(current?[current]:[]);
  bucket[target.occurrence]={...(bucket[target.occurrence]||{}),[key]:scheduleFieldValue_(key,value)};
  ed.lineupMeta[target.k]=bucket;
  markFormDirty();
  refreshDetailPreviewSafely_();
}

// EDITIONS / LINEUPS シートを優先して開催回を読み込む。GASが未接続の場合は
// editRow() が読み込んだ既存のFESTIVALS Editions JSONをそのまま使う。
function duplicateEditionRows(rows){
  const byId=new Map();
  (Array.isArray(rows)?rows:[]).forEach(row=>{
    const id=String(row?.EDITION_ID||'').trim();
    if(!id) return;
    if(!byId.has(id)) byId.set(id,[]);
    byId.get(id).push(Number(row._row)||0);
  });
  return [...byId.entries()]
    .filter(([,rowNums])=>rowNums.length>1)
    .map(([id,rowNums])=>({id,rowNums}));
}

async function loadEditionsFromSheet(festivalId){
  if(!festivalId) return;
  try{
    const results=await Promise.all([
      fetch(GAS_URL+'?action=get_sheet&sheet=EDITIONS').then(r=>r.json()),
      fetch(GAS_URL+'?action=get_sheet&sheet=LINEUPS').then(r=>r.json()),
      fetch(GAS_URL+'?action=get_sheet&sheet=PROGRAMS').then(r=>r.json()).catch(()=>({status:'error'}))
    ]);
    const er=results[0], lr=results[1], pr=results[2];
    /* get_sheet は列名を小文字で返す（EDITION_ID→edition_id）。
       正規化しないと以降の照合が全滅する（§9-97 の根本原因）。 */
    if(er&&Array.isArray(er.rows)) er.rows=canonicalizeRows(er.rows);
    if(lr&&Array.isArray(lr.rows)) lr.rows=scheduleSheetRows_(lr.rows);
    if(pr&&Array.isArray(pr.rows)) pr.rows=scheduleSheetRows_(pr.rows);
    programSheetAvailable=pr?.status==='ok'&&Array.isArray(pr.rows);
    programSheetRows=programSheetAvailable?pr.rows:[];
    programSheetMaxRow=Math.max(1,...programSheetRows.map(r=>Number(r._row)||0));
    if(er.status!=='ok'||!Array.isArray(er.rows)){
      /* 黙って抜けると、開催回が「シートのどの行か」を失ったまま残る。
         その状態で保存すると全部が新規扱いになり、末尾に重複が積まれる。
         実際に EDITIONS へ26行の重複ができた（AUDIT §9-58）。
         失敗は記録して、保存側で止める。 */
      editionSheetLoadError = 'EDITIONS シートを読めませんでした'
        + (er && er.message ? '（' + er.message + '）' : '');
      editionSheetLoaded = false;
      toast(editionSheetLoadError + ' — 開催回は保存できません。再読み込みしてください', 'error');
      return;
    }
    editionSheetLoadError = '';
    const duplicateIds=duplicateEditionRows(er.rows);
    if(duplicateIds.length){
      const detail=duplicateIds.slice(0,10).map(x=>
        '・'+x.id+'（'+x.rowNums.filter(Boolean).map(n=>n+'行目').join(' / ')+'）').join('\n');
      editionSheetLoadError='EDITIONSに重複した開催回があります。\n'+detail
        +'\n重複を整理してから再読み込みしてください';
      editionSheetLoaded=false;
      toast(editionSheetLoadError+' — 保存を停止しました','error');
      return;
    }
    editionRowById = new Map(er.rows
      .map(r => [String(r.EDITION_ID||'').trim(), Number(r._row)||0])
      .filter(([id,row]) => id && row));
    editionSheetRows=er.rows.filter(r=>String(r.FESTIVAL_ID||'').trim()===String(festivalId).trim());
    lineupSheetRows=lr.status==='ok'&&Array.isArray(lr.rows)?lr.rows:[];
    // 追記位置はシート全体から取る（絞り込み後の配列から取ってはいけない）。
    editionSheetMaxRow=Math.max(1,...er.rows.map(r=>Number(r._row)||0));
    lineupSheetMaxRow=Math.max(1,...lineupSheetRows.map(r=>Number(r._row)||0));
    editionSheetLoaded=true;
    /* まだ開催回が1つも無いフェスでも、ここまで来ていれば追記できる。
       以前は早期 return の前にフラグが立たず、
       「新規EDITIONSの追加に失敗しました（EDITIONSシートの読込が必要）」が
       毎回出て**開催回を1つも作れなかった**（AUDIT §9-47）。 */
    if(!editionSheetRows.length){ renderEditions(); return; }
    // シート取得中にユーザーがアップロード・編集した値を失わない。
    const pendingByYear=new Map(editions.map(e=>[String(e.year||''),e]));
    editions.length=0;
    editionSheetRows.forEach(row=>{
      const eid=String(row.EDITION_ID||'').trim();
      const lrRows=lineupSheetRows.filter(x=>String(x.EDITION_ID||'').trim()===eid)
        .sort((a,b)=>(Number(a.SORT)||0)-(Number(b.SORT)||0))
        .map(x=>lineupDisplayLabel(x)).filter(Boolean);
      const lrRaw=lineupSheetRows.filter(x=>String(x.EDITION_ID||'').trim()===eid).sort((a,b)=>(Number(a.SORT)||0)-(Number(b.SORT)||0));
      const programs=programSheetRows.filter(x=>String(x.EDITION_ID||'').trim()===eid).sort((a,b)=>(Number(a.SORT)||0)-(Number(b.SORT)||0)).map(x=>({_row:x._row,...x}));
      const lineupMeta={}; const metaCounts={}; lrRaw.forEach(x=>{const name=lineupDisplayLabel(x),key=lineupArtistKey(name),idx=metaCounts[key]||0;metaCounts[key]=idx+1;lineupMeta[key]=lineupMeta[key]||[];lineupMeta[key][idx]={PROGRAM_ID:x.PROGRAM_ID||'',STAGE:x.STAGE||'',DAY:x.DAY||'',START:x.START||'',END:x.END||''};});
      const loaded={_row:row._row,_editionId:eid,_sheetRow:{...row},_lineupRows:lrRaw,programs,lineupMeta,year:row.EDITION||'',edition:'',date:[row.DATE_START,row.DATE_END].filter(Boolean).map(fmtDate).filter(Boolean).join('/'),location:row.LOCATION||'',location_ja:row.LOCATION_JA||'',pref:row.PREF||'',venueId:row.VENUE_ID||'',address:row.ADDRESS||'',lat:row.LAT||'',lng:row.LNG||'',ticketUrl:row.TICKETURL||'',flyer:row.FLYER||'',status:row.STATUS||'announced',programLayout:row.PROGRAM_LAYOUT||'',lineup:lrRows};
      const pending=pendingByYear.get(String(loaded.year));
      if(pending){
        const snapshot=editionsProvisionalSnapshot.get(String(loaded.year));
        ['date','location','location_ja','address','lat','lng','ticketUrl','flyer','status','lineup'].forEach(key=>{
          const pendingChanged = !snapshot || JSON.stringify(pending[key]) !== JSON.stringify(snapshot[key]);
          if(pendingChanged && pending[key] && (!loaded[key] || key==='flyer' || key==='lineup')) loaded[key]=pending[key];
        });
      }
      editions.push(loaded);
    });
    selectedEditionIndex=0;
    renderEditions();
  }catch(err){
    /* 通信エラー。ここも黙って抜けない（上と同じ理由）。 */
    editionSheetLoadError = 'EDITIONS シートの取得に失敗しました（' + (err && err.message || 'unknown') + '）';
    editionSheetLoaded = false;
    toast(editionSheetLoadError + ' — 開催回は保存できません。再読み込みしてください', 'error');
  }
}

/* ==============================================================
   LINEUP — ARTIST DB FROM GAS
   ============================================================== */
function loadArtistDB(){
  if(artistDbLoaded) return Promise.resolve();
  if(artistDbLoadPromise) return artistDbLoadPromise;
  artistDbLoadPromise=fetch(GAS_URL+'?action=get_sheet&sheet=ARTISTS')
    .then(r=>r.json()).then(d=>{
      if(d.status==='ok'&&d.rows&&d.rows.length){
        ARTIST_DB=d.rows.map(r=>({id:r.id||'',name:r.name||'',status:r.status||'',image:r.image||'',bio:r.bio_ja||r.bio||'',bio_en:r.bio_en||'',genre:r.genre||'',city:r.city||r.pref||'',country:r.country||'',instagram:r.instagram||'',soundcloud:r.soundcloud||'',bandcamp:r.bandcamp||'',website:r.website||''})).filter(a=>a.id);
        ARTIST_LIST.length=0; ARTIST_DB.forEach(a=>ARTIST_LIST.push(a.id));
        artistDbLoaded=true;
      }
    }).catch(()=>{/* fallback to hardcoded */})
    .finally(()=>{artistDbLoadPromise=null;});
  return artistDbLoadPromise;
}

/* ==============================================================
   LINEUP — MATCH ARTIST NAME → ID
   ============================================================== */
function matchArtist(name){
  const n=String(name||'').trim();
  if(!n) return null;
  const lower=n.toLowerCase();
  const aName=a=>String(a.name||'').toLowerCase();
  const aId=a=>String(a.id||'').toLowerCase();
  // exact name match (case-insensitive)
  const byName=ARTIST_DB.find(a=>aName(a)===lower);
  if(byName) return byName.id;
  // exact id match
  const byId=ARTIST_DB.find(a=>aId(a)===lower);
  if(byId) return byId.id;
  // slug-style match: "DJ Nobu" → "dj-nobu"
  const slug=lower.replace(/[\s_]+/g,'-').replace(/[^a-z0-9-]/g,'');
  const bySlug=ARTIST_DB.find(a=>aId(a)===slug);
  if(bySlug) return bySlug.id;
  // 部分一致での自動変換はしない。
  // 「Shohei Takata」→「sho」/「YAMA」→「Yamarchy」の誤変換が実際に起きた
  // （2026-09-13 報告）。曖昧なものは null を返し、未一致タグ（?名前）として
  // 候補ボタンから明示採用させる（§9-25 の教訓と同じ方針）。
  return null;
}

/* ==============================================================
   NEWS FLASH — AI draft verification and TOP image
   ============================================================== */
function newsFlashNormalize_(value){
  return String(value == null ? '' : value).normalize('NFKC').toLocaleLowerCase();
}
function newsFlashFormatDate_(value){
  const original = String(value == null ? '' : value).trim();
  if (!original) return '';
  const rawDates = original.split(/\s*\/\s*/);
  const dates = rawDates.map(date => fmtDate(date));
  if (dates.length > 2 || dates.some((date, index) => !rawDates[index] || !/^\d{4}-\d{2}-\d{2}$/.test(date))) return original;
  const [start, end = dates[0]] = dates;
  const format = date => date.replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$1.$2.$3');
  if (start === end) return format(start);
  if (start.slice(0, 4) === end.slice(0, 4)) return format(start) + ' – ' + end.slice(5).replace('-', '.');
  return format(start) + ' – ' + format(end);
}
function newsFlashContains_(haystack, needle){
  const n = String(needle || '');
  return !!n && newsFlashNormalize_(haystack).includes(newsFlashNormalize_(n));
}
function newsFlashVerifyDraft_(draft, sourceText){
  const source = String(sourceText || '');
  const artists = Array.isArray(draft?.artists) ? draft.artists.map(String).filter(Boolean) : [];
  const facts = Array.isArray(draft?.facts) ? draft.facts : [];
  const artistResults = artists.map(name => ({name, ok:newsFlashContains_(source, name)}));
  const factResults = facts.map(fact => ({
    field:String(fact?.field || ''), value:String(fact?.value || ''), quote:String(fact?.quote || ''),
    ok:newsFlashContains_(source, fact?.quote || '')
  }));
  return {
    artists: artistResults.filter(x => x.ok).map(x => x.name),
    rejectedArtists: artistResults.filter(x => !x.ok).map(x => x.name),
    artistResults, facts: factResults,
    rejectedFacts: factResults.filter(x => !x.ok)
  };
}
function newsFlashSlug_(festivalId, kind, date){
  const clean = value => String(value || '').toLowerCase().normalize('NFKC').replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'');
  const day = String(date || '').replace(/[^0-9]/g,'').slice(0,8);
  return [clean(festivalId), clean(kind), day].filter(Boolean).join('-');
}
function newsFlashEditionImage_(festival, editionRows){
  const id = String(festival?.id || '').trim();
  const rows = (Array.isArray(editionRows) ? editionRows : []).filter(row => {
    const fid = row?.FESTIVAL_ID ?? row?.festival_id ?? row?.festivalId;
    return !id || !fid || String(fid).trim() === id;
  });
  const latest = rows.sort((a,b) => {
    const av = String(a?.DATE_START || a?.dateStart || a?.DATE || a?.date || a?.EDITION || a?.edition || '');
    const bv = String(b?.DATE_START || b?.dateStart || b?.DATE || b?.date || b?.EDITION || b?.edition || '');
    return bv.localeCompare(av);
  }).find(row => String(row?.FLYER || row?.flyer || '').trim());
  return String(latest?.FLYER || latest?.flyer || festival?.image || festival?.flyer || '').trim();
}
function newsFlashFestival_(){
  const id = String(document.getElementById('ar-festivalId')?.value || '').trim();
  const rows = readSheetCache('festival') || [];
  const row = rows.find(x => String(x.id) === id) || (typeof FESTIVALS !== 'undefined' ? (FESTIVALS || []).find(x => String(x.id) === id) : null) || {};
  let rowEditions = row.editions;
  if (typeof rowEditions === 'string') { try { rowEditions = JSON.parse(rowEditions); } catch (_) { rowEditions = []; } }
  const editionsForImage = (editionSheetRows || []).concat(Array.isArray(rowEditions) ? rowEditions : []);
  const image = newsFlashEditionImage_(row, editionsForImage);
  return {
    id, name:row.name || row.name_ja || id, name_ja:row.name_ja || row.name || '',
    date:row.date || '', location:row.location || '', location_ja:row.location_ja || '', city:row.city || '',
    image:row.image || '', flyer:row.flyer || '', background:image, editions:editionsForImage
  };
}
function newsFlashShowFestival_(){
  const box = document.getElementById('news-flash-festival');
  const festival = newsFlashFestival_();
  if (box) box.textContent = festival.id ? '選択中: ' + festival.name + '（' + festival.id + '）' : 'フェスを選択すると、ここに選択中のフェスが表示されます。';
  return festival;
}
function newsFlashBodyWithArtistLinks_(html, artistNames){
  let body = String(html || '');
  const names = [...new Set((artistNames || []).map(String).filter(Boolean))];
  names.forEach(name => {
    const id = matchArtist(name);
    if (!id) return;
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(escaped, 'g');
    const parts = body.split(/(<[^>]+>)/g);
    body = parts.map(part => {
      if (part[0] === '<') return part;
      return part.split(/(\[\[(?:artist|artist-card):[^\]]+\]\])/g)
        .map(piece => /^\[\[(?:artist|artist-card):/.test(piece) ? piece : piece.replace(re, '[[artist:' + id + '|' + name + ']]'))
        .join('');
    }).join('');
  });
  return body;
}
function newsFlashSanitizeLineup_(body, rejectedArtists){
  const bad = (rejectedArtists || []).map(newsFlashNormalize_).filter(Boolean);
  if (!bad.length) return String(body || '');
  return String(body || '').replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (whole, content) => {
    const plain = newsFlashNormalize_(content.replace(/<[^>]+>/g,' '));
    return bad.some(name => plain.includes(name)) ? '' : whole;
  });
}
function newsFlashKindLabel_(kind){ return ({lineup:'LINEUP ANNOUNCED', dates:'DATES ANNOUNCED', tickets:'TICKETS ON SALE', other:'NEWS'})[kind] || 'NEWS'; }
function newsFlashTodayJst_(){
  const parts = new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Tokyo',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());
  const out = Object.fromEntries(parts.filter(x=>x.type !== 'literal').map(x=>[x.type,x.value]));
  return out.year + '-' + out.month + '-' + out.day;
}
function newsFlashReport_(verification, warnings){
  const el = document.getElementById('news-flash-report'); if (!el) return;
  const lines = ['検証結果: ' + verification.artists.length + '組の出演者名、' + (verification.facts.length - verification.rejectedFacts.length) + '/' + verification.facts.length + '件の事実引用が出典本文に一致'];
  if (verification.rejectedArtists.length) lines.push('⚠ 出典にない出演者名（本文の出演者一覧から除外）: ' + verification.rejectedArtists.join(', '));
  if (verification.rejectedFacts.length) lines.push('⚠ 出典にない引用（要確認）: ' + verification.rejectedFacts.map(x => x.field || x.quote).join(', '));
  if (warnings?.length) lines.push('AIの注意: ' + warnings.join(' / '));
  el.textContent = lines.join('\n');
  el.style.color = verification.rejectedArtists.length || verification.rejectedFacts.length ? 'var(--accent)' : 'var(--text2)';
}
async function createNewsFlashDraft(){
  const festival = newsFlashShowFestival_();
  const kind = document.getElementById('news-flash-kind')?.value || 'other';
  const text = document.getElementById('news-flash-source')?.value || '';
  if (!festival.id) return toast('先に関連フェスを選択してください','error');
  if (!text.trim()) return toast('出典の本文を貼り付けてください','error');
  const urls = (document.getElementById('news-flash-urls')?.value || '').split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
  const sources = [{url:urls[0] || '', text}].concat(urls.slice(1).map(url => ({url,text:''})));
  const report = document.getElementById('news-flash-report'); if (report) report.textContent = '下書きを作成中…';
  try {
    const response = await gasPostJson_({action:'ai_news_draft', festival, kind, sources});
    if (response.status !== 'ok' || !response.draft) return aiFail('速報下書きの生成', response.message || '下書きが返りませんでした');
    const draft = response.draft;
    const verification = newsFlashVerifyDraft_(draft, text);
    newsFlashReport_(verification, draft.warnings);
    const date = newsFlashTodayJst_();
    const body = newsFlashBodyWithArtistLinks_(newsFlashSanitizeLineup_(draft.body, verification.rejectedArtists), verification.artists);
    const bodyEn = newsFlashSanitizeLineup_(draft.body_en, verification.rejectedArtists);
    setVal('ar-category','NEWS');
    setVal('ar-title',draft.title); setVal('ar-title_en',draft.title_en); setVal('ar-excerpt',draft.excerpt); setVal('ar-excerpt_en',draft.excerpt_en);
    setVal('ar-date',date); setArticleBody(body); setVal('ar-body_en',bodyEn);
    setVal('ar-status','draft');
    if (!g('ar-id')) setVal('ar-id',newsFlashSlug_(festival.id,kind,date));
    markFormDirty(); flushArticleEditorSync(); renderEnglishBodyAltEditor();
    toast('速報の下書きをフォームへ入れました（ステータスは下書き）。確認してから手動で保存してください','success');
  } catch (error) { aiFail('速報下書きの生成', error.message || error); }
}
function newsFlashImagePath_(path){
  const value = String(path || '').trim();
  if (!value) return '';
  return /^https?:\/\//i.test(value) ? value : '/' + webp(value).replace(/^\/+/,'');
}
function newsFlashDrawImage_(festival, label){
  const canvas=document.getElementById('news-flash-canvas'), error=document.getElementById('news-flash-image-error');
  if (!canvas) return Promise.reject(new Error('画像プレビューが見つかりません'));
  const ctx=canvas.getContext('2d'), image=new Image(), path=newsFlashImagePath_(festival.background || festival.image || festival.flyer);
  if (!path) { if(error) error.textContent='背景画像がありません。フェスの最新回FLYER、image、flyerのいずれかを登録してください。'; return Promise.reject(new Error('背景画像がありません')); }
  if(error) error.textContent='';
  return new Promise((resolve,reject)=>{
    image.onload=async()=>{
    try {
      const scale=Math.max(canvas.width/image.naturalWidth,canvas.height/image.naturalHeight), w=image.naturalWidth*scale, h=image.naturalHeight*scale;
      ctx.drawImage(image,(canvas.width-w)/2,(canvas.height-h)/2,w,h);
      const gradient=ctx.createLinearGradient(0,canvas.height*.38,0,canvas.height); gradient.addColorStop(0,'rgba(0,0,0,0)'); gradient.addColorStop(1,'rgba(0,0,0,.88)'); ctx.fillStyle=gradient; ctx.fillRect(0,0,canvas.width,canvas.height);
      await (document.fonts?.ready || Promise.resolve());
      ctx.fillStyle='#f04b45'; ctx.font='700 25px "Space Mono",monospace'; ctx.fillText(label,90,680);
      ctx.fillStyle='#fff'; ctx.font='115px "Bebas Neue",sans-serif'; ctx.fillText(String(festival.name||festival.id).toUpperCase().slice(0,22),90,790);
      ctx.fillStyle='rgba(255,255,255,.78)'; ctx.font='25px "DM Sans",sans-serif'; ctx.fillText([newsFlashFormatDate_(festival.date),festival.location || festival.city].filter(Boolean).join('  ·  ').slice(0,90),90,842);
      resolve();
    } catch(e) { if(error) error.textContent='画像の描画に失敗しました: '+e.message; reject(e); }
    };
    image.onerror=()=>{ if(error) error.textContent='背景画像を読み込めませんでした: '+path; reject(new Error('背景画像を読み込めませんでした')); };
    image.src=path;
  });
}
async function generateNewsFlashImage(){
  const festival=newsFlashShowFestival_(); if(!festival.id) return toast('先に関連フェスを選択してください','error');
  const kind=document.getElementById('news-flash-kind')?.value || 'other';
  const labelSelect=document.getElementById('news-flash-image-label');
  const label=labelSelect?.value === 'auto' ? newsFlashKindLabel_(kind) : labelSelect.value;
  document.getElementById('news-flash-image-tools').hidden=false;
  labelSelect?.addEventListener('change',()=>newsFlashDrawImage_(festival,labelSelect.value === 'auto' ? newsFlashKindLabel_(kind) : labelSelect.value),{once:false});
  try { await newsFlashDrawImage_(festival,label); } catch (_) {}
}

/* ==============================================================
   INSTAGRAM IMAGE MAKER
   画面内だけで完結する記事シェア画像。速報画像とは DOM/状態/API を共有しない。
   ==============================================================
*/
let instagramLanguage_ = 'ja';
let instagramBudouxParser_ = null;

function instagramSplitTitle_(value){
  const parts = String(value || '').split(/[|｜]/);
  return {main:parts[0].trim(), sub:(parts[1] || '').trim()};
}
function instagramTags_(value){
  const values = Array.isArray(value) ? value : String(value || '').split(/[,、\n]/);
  return values.map(tag => String(tag).trim().replace(/^#+/, '').replace(/[^\p{L}\p{N}_]+/gu, '').toLowerCase()).filter(Boolean).map(tag => `#${tag}`);
}
function instagramCaption_(article, lang='ja'){
  const en = lang === 'en';
  const title = (en ? article.title_en : article.title) || article.title || article.title_en || '';
  const excerpt = (en ? article.excerpt_en : article.excerpt) || article.excerpt || article.excerpt_en || '';
  const id = String(article.id || '').trim();
  const intro = en ? 'Read the full story via the link in our bio.' : '記事はプロフィールのリンクから。';
  const tags = instagramTags_(article.tags);
  return [title.trim(), excerpt.trim(), intro, `https://techno-japan.media/${en ? 'en/' : ''}articles/${id}.html`, `#technojapan${tags.length ? ` ${tags.join(' ')}` : ''}`].join('\n\n');
}
function instagramArticleFromForm_(){
  return {id:g('ar-id'),title:g('ar-title'),title_en:g('ar-title_en'),excerpt:g('ar-excerpt'),excerpt_en:g('ar-excerpt_en'),date:g('ar-date'),category:g('ar-category'),image:g('ar-image'),tags:g('ar-tags')};
}
function instagramImagePath_(value){
  const path = String(value || '').trim();
  if (!path) return '';
  return /^https?:\/\//i.test(path) ? path : '/' + path.replace(/^\/+/, '');
}
async function instagramPhrases_(text){
  if (!instagramBudouxParser_) {
    const module = await import('/vendor/budoux/parser.js');
    const model = await import('/vendor/budoux/model-ja.js');
    instagramBudouxParser_ = new module.Parser(model.model);
  }
  return instagramBudouxParser_.parse(String(text || ''));
}
function instagramJoinPhrases_(current, phrase, budoux){
  const value = String(phrase || '');
  if (!current) return value.trimStart();
  return budoux ? `${current}${value}` : `${current} ${value}`;
}
async function instagramDraw_(kind, article, lang){
  const canvas = document.getElementById(`ig-${kind}-canvas`), error = document.getElementById('instagram-image-error');
  if (!canvas) throw new Error(`${kind} canvas が見つかりません`);
  const renderer = await import('/share-card.js?v=4');
  const payload = {title:(lang === 'en' ? article.title_en : article.title) || article.title || article.title_en, excerpt:(lang === 'en' ? article.excerpt_en : article.excerpt) || article.excerpt || article.excerpt_en || '', category:article.category || 'NEWS', date:article.date, image:instagramImagePath_(article.image), lang};
  try {
    if (kind === 'feed') await renderer.renderFeedCard(canvas, payload, {lang});
    else await renderer.renderStoryCard(canvas, payload, {background:'hp'});
    await instagramBlob_(canvas);
  } catch (e) { if (error) error.textContent = `画像を作れませんでした: ${e.message}`; throw e; }
  return canvas;
}
function setInstagramLanguage(lang){ instagramLanguage_ = lang === 'en' ? 'en' : 'ja'; document.querySelectorAll('.ig-lang').forEach(button => button.classList.toggle('active', button.dataset.igLang === instagramLanguage_)); }
async function generateInstagramImages(){
  const error = document.getElementById('instagram-image-error'), article = instagramArticleFromForm_();
  if (!article.id) { if (error) error.textContent = '先に記事IDを入力してください。'; return; }
  try { await instagramDraw_('feed', article, instagramLanguage_); await instagramDraw_('story', article, instagramLanguage_); document.getElementById('instagram-caption').value = instagramCaption_(article, instagramLanguage_); await updateInstagramShareButtons_(); }
  catch (e) { if (error) error.textContent = `画像を作れませんでした: ${e.message}`; }
}
async function updateInstagramShareButtons_(){
  const canCheck = typeof navigator.canShare === 'function' && typeof File !== 'undefined';
  for (const button of document.querySelectorAll('.ig-share')) {
    let available = false;
    if (canCheck) { try { const blob = await instagramBlob_(document.getElementById(`ig-${button.dataset.igShare}-canvas`)); available = navigator.canShare({files:[new File([blob], 'instagram.jpg', {type:'image/jpeg'})]}); } catch (_) {} }
    button.hidden = !available;
  }
}
function instagramBlob_(canvas){ return new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('JPEG 変換に失敗しました')), 'image/jpeg', .92)); }
async function saveInstagramImage(kind){ try { const blob = await instagramBlob_(document.getElementById(`ig-${kind}-canvas`)); const url = URL.createObjectURL(blob), a = document.createElement('a'); a.href = url; a.download = `${g('ar-id')}-ig-${kind}.jpg`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); } catch (e) { document.getElementById('instagram-image-error').textContent = `保存できませんでした: ${e.message}`; } }
async function shareInstagramImage(kind){ try { const blob = await instagramBlob_(document.getElementById(`ig-${kind}-canvas`)), file = new File([blob], `${g('ar-id')}-ig-${kind}.jpg`, {type:'image/jpeg'}); if (navigator.canShare?.({files:[file]})) await navigator.share({files:[file], title:instagramCaption_(instagramArticleFromForm_(), instagramLanguage_)}); } catch (e) { if (e.name !== 'AbortError') document.getElementById('instagram-image-error').textContent = `共有できませんでした: ${e.message}`; } }
async function copyInstagramCaption(){ const field = document.getElementById('instagram-caption'); if (!field?.value) return; try { await navigator.clipboard.writeText(field.value); toast('キャプションをコピーしました','success'); } catch (_) { field.focus(); field.select(); document.getElementById('instagram-image-error').textContent = '自動コピーできませんでした。選択された文字を手動でコピーしてください。'; } }
if (typeof window !== 'undefined') window.TJInstagram = {splitTitle:instagramSplitTitle_, caption:instagramCaption_, tags:instagramTags_, phrases:instagramPhrases_, joinPhrases:instagramJoinPhrases_};
async function useNewsFlashImage(){
  const canvas=document.getElementById('news-flash-canvas'), error=document.getElementById('news-flash-image-error');
  if (!canvas) return;
  const id=(document.getElementById('ar-id')?.value || '').trim();
  if (!id) {
    if(error) error.textContent='先に記事のID（URL slug）を入れてください。下書きを作ると自動で入ります';
    return;
  }
  try {
    const blob=await new Promise((resolve,reject)=>canvas.toBlob(x=>x?resolve(x):reject(new Error('WebP変換に失敗しました')),'image/webp',.9));
    const file=new File([blob],'news-flash-'+Date.now()+'.webp',{type:'image/webp'});
    if(error) error.textContent='TOP画像（Image Path）に設定しています。完了したら「変更を保存」→「画像を今すぐ同期」を押してください';
    uploadImage({files:[file],value:''},'article','ar');
    document.getElementById('preview-ar-image')?.scrollIntoView({block:'center'});
  } catch(e) { if(error) error.textContent='画像を使えませんでした: '+e.message; }
}
if (typeof window !== 'undefined') {
  window.TJNewsFlash = {normalize:newsFlashNormalize_, contains:newsFlashContains_, verifyDraft:newsFlashVerifyDraft_, buildSlug:newsFlashSlug_, selectBackground:newsFlashEditionImage_, formatDate:newsFlashFormatDate_};
  if (typeof document !== 'undefined') document.addEventListener('input', event => { if (event.target?.id === 'ar-festivalId') newsFlashShowFestival_(); });
}

/* LINEUPS の人物照合は表記ではなく、ID・名前を同じ人物キーへ集約する。
   ACT_LABEL が空の既存行でも ARTIST_ID から表示名と照合対象を復元できる。 */
function lineupArtistKey(value){
  return String(value||'').toLowerCase().replace(/\s+/g,' ').trim();
}
function lineupArtistLooseKey(value){
  return String(value||'').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');
}
function lineupArtistById(id){
  const key=lineupArtistKey(id);
  return key ? (ARTIST_DB||[]).find(a=>lineupArtistKey(a.id)===key) || null : null;
}
function lineupArtistByLabel(label){
  const key=lineupArtistKey(label);
  if(!key) return null;
  const artists=ARTIST_DB||[];
  const exact=artists.find(a=>lineupArtistKey(a.id)===key || lineupArtistKey(a.name)===key);
  if(exact) return exact;
  const loose=lineupArtistLooseKey(label);
  if(!loose) return null;
  const matches=artists.filter(a=>lineupPreviewIsPublished_(a.status)
    && (lineupArtistLooseKey(a.id)===loose || lineupArtistLooseKey(a.name)===loose));
  return matches.length===1 ? matches[0] : null;
}
function lineupDisplayLabel(row){
  const raw=String(row?.ACT_LABEL||'').trim();
  const artist=lineupArtistById(row?.ARTIST_ID);
  return raw || (artist ? artist.name || artist.id : String(row?.ARTIST_ID||'').trim());
}
function lineupRowKeys(row){
  const keys=new Set();
  const add=value=>{const key=lineupArtistKey(value);if(key)keys.add(key);};
  add(row?.ACT_LABEL); add(row?.ARTIST_ID);
  const artist=lineupArtistById(row?.ARTIST_ID);
  if(artist) add(artist.name);
  return keys;
}
function lineupIsCompositeLabel(label){
  return /&|\bb2b\b|\s+x\s|×|\/|\+|,/.test(String(label||''));
}
function lineupResolvedLabel(label){
  const raw=String(label||'').trim();
  const artist=lineupArtistByLabel(raw);
  return {raw,artist,display:artist && lineupArtistKey(artist.id)===lineupArtistKey(raw)
    ? (artist.name||artist.id) : raw};
}
function lineupKeepArtistId(matched, label, artist){
  const existingId=String(matched?.ARTIST_ID||'').trim();
  if(existingId) return existingId;
  return !lineupIsCompositeLabel(label) && artist ? String(artist.id||'').trim() : '';
}

/* ==============================================================
   LINEUP — AI FETCH
   ============================================================== */
function fetchLineup(){
  const name=g('f-name'), url=g('f-url');
  if(!name) return toast('先にフェス名を入れてください','error');
  const btn=document.getElementById('btn-fetch-lineup');
  btn.disabled=true; btn.innerHTML='Fetching<span class="spinner"></span>';
  const statusEl=document.getElementById('lineup-fetch-status');
  statusEl.style.display='none';

  loadArtistDB().then(()=>{
    return fetch(GAS_URL+'?action=get_lineup&name='+encodeURIComponent(name)+'&url='+encodeURIComponent(url));
  })
    .then(r=>r.json())
    .then(d=>{
      btn.disabled=false; btn.innerHTML=cmsButtonLabel_('ラインナップを取得','Fetch lineup (AI)');
      if(d.status==='ok'&&d.artists&&d.artists.length){
        let matched=0, unmatched=0;
        d.artists.forEach(name=>{
          const id=matchArtist(name);
          if(id){
            if(!lineups.f.includes(id)){lineups.f.push(id);matched++}
          }else{
            const tag='?'+name.trim();
            if(!lineups.f.includes(tag)){lineups.f.push(tag);unmatched++}
          }
        });
        renderLineupTags('f');
        statusEl.style.display='block';
        statusEl.style.background='rgba(45,255,110,.1)';statusEl.style.borderLeft='3px solid var(--green)';statusEl.style.color='var(--green)';
        statusEl.textContent=d.artists.length+' artists fetched — '+matched+' matched, '+unmatched+' unregistered';
        toast('出演者を取得しました','success');
      }else{
        statusEl.style.display='block';
        statusEl.style.background='rgba(255,45,45,.1)';statusEl.style.borderLeft='3px solid var(--accent)';statusEl.style.color='var(--accent)';
        statusEl.textContent='見つかりませんでした'+(d.message?' — '+d.message:'');
        toast('出演者が見つかりませんでした','error');
      }
    })
    .catch(err=>{
      btn.disabled=false; btn.innerHTML=cmsButtonLabel_('ラインナップを取得','Fetch lineup (AI)');
      toast('取得に失敗しました：'+err.message,'error');
    });
}

/* ==============================================================
   LINEUP — BULK TEXT INPUT
   ============================================================== */
function toggleBulkLineup(){
  const w=document.getElementById('bulk-lineup-wrap');
  w.style.display=w.style.display==='none'?'block':'none';
}

function processBulkLineup(){
  const text=document.getElementById('bulk-lineup-text').value;
  if(!text.trim()) return toast('出演者名を入力してください','error');
  const names=text.split(/[,\n]+/).map(s=>s.trim()).filter(Boolean);
  toast(names.length+'組の出演者を処理中…','info');
  loadArtistDB().then(()=>{
    let matched=0, unmatched=0;
    names.forEach(name=>{
      try{
        const id=matchArtist(name);
        if(id){
          if(!lineups.f.includes(id)){lineups.f.push(id);matched++}
        }else{
          const tag='?'+name.trim();
          if(!lineups.f.includes(tag)){lineups.f.push(tag);unmatched++}
        }
      }catch(e){
        console.error('matchArtist error for "'+name+'":',e);
        const tag='?'+name.trim();
        if(!lineups.f.includes(tag)){lineups.f.push(tag);unmatched++}
      }
    });
    renderLineupTags('f');
    const statusEl=document.getElementById('lineup-fetch-status');
    if(statusEl){
      statusEl.style.display='block';
      statusEl.style.background='rgba(45,143,255,.1)';statusEl.style.borderLeft='3px solid var(--blue)';statusEl.style.color='var(--blue)';
      statusEl.textContent=names.length+' processed — '+matched+' matched, '+unmatched+' unregistered';
    }
    document.getElementById('bulk-lineup-text').value='';
    toast((matched+unmatched)+'組の出演者を追加しました','success');
  }).catch(err=>{
    console.error('processBulkLineup error:',err);
    toast('処理に失敗しました：'+(err.message||err),'error');
  });
}

/* ==============================================================
   IMAGE UPLOAD
   ============================================================== */
/* ==============================================================
   PUBLISHING SECTION (Status, OG, Meta, Tags, Notes)
   各フォームに動的に挿入
   ============================================================== */
const PUB_PREFIXES = {venue:'v', festival:'f', artist:'a', event:'e', article:'ar'};
function buildPublishingSection(section){
  const p = PUB_PREFIXES[section];
  const isArticle = section === 'article';
  const nameField = section === 'article' ? 'title' : 'name';
  const descField = section === 'artist' ? 'bio' : section === 'article' ? 'excerpt' : 'desc';
  const descLabel = section === 'artist' ? 'Bio' : section === 'article' ? 'Excerpt' : 'Description';
  // 記事は本文フォーム内の「🌐 英語版」セクション（title_en/excerpt_en/body_en）に一本化
  const enSection = isArticle ? '' : `
      <div class="pub-section">
        <h3>🌐 ENGLISH VERSION <span class="label-hint">(/en/ ページ用。空欄なら日本語にフォールバック。<strong>✨翻訳は下書きです。必ず目視で確認してから公開してください</strong>)</span></h3>
        <div class="form-group">
          <label>${nameField === 'title' ? 'Title' : 'Name'} (EN)</label>
          <input type="text" id="${p}-${nameField}En" placeholder="English ${nameField}..." style="width:100%">
          <button class="btn btn-green btn-sm" style="margin-top:4px" onclick="autoTranslateField('${p}-${nameField}','${p}-${nameField}En','jp-to-en')">✨ 日本語から翻訳</button>
        </div>
        <div class="form-group">
          <label>${descLabel} (EN)</label>
          <textarea id="${p}-${descField}En" rows="8" placeholder="English ${descLabel.toLowerCase()}..." style="width:100%"></textarea>
          <button class="btn btn-green btn-sm" style="margin-top:4px" onclick="autoTranslateField('${p}-${descField}','${p}-${descField}En','jp-to-en')">✨ 日本語から翻訳</button>
        </div>
        ${section === 'venue' ? `<div class="form-group">
          <label>Meta Description (EN)</label>
          <textarea id="v-metaDescription_en" rows="2" placeholder="English meta description..." style="width:100%" oninput="updateCharCount('v-metaDescription_en',160)"></textarea>
          <div class="char-count" id="v-metaDescription_en-count">0 / 160</div>
        </div>` : ''}
      </div>`;
  return `
    <div class="form-group full cms-publishing-block${section === 'venue' ? ' venue-publishing-block' : ''}" data-cms-publishing="${section}">${section === 'venue' ? '<div class="venue-dynamic-description">' : ''}${enSection}${section === 'venue' ? '</div>' : ''}
      <div class="pub-section">
        <h3>📤 PUBLISHING & SEO</h3>
        ${isArticle ? '' : ''}
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
          ${isArticle ? `<div class="form-group"><label>書き手（登録者） <span class="label-hint">Author profile</span></label><select id="${p}-authorId" style="width:100%"><option value="">— None —</option></select></div>` : `<div class="form-group">
            <label>Status</label>
            <select id="${p}-status" style="width:100%">
              <option value="draft">📝 Draft</option>
              <option value="review">👀 In Review</option>
              <option value="published" selected>✅ Published</option>
              <option value="scheduled">⏰ Scheduled</option>
            </select>
          </div>`}
          ${isArticle ? '' : `<div class="form-group"><label>Featured</label><select id="${p}-featuredFlag" style="width:100%"><option value="false">No</option><option value="true">⭐ Yes</option></select></div>`}
        </div>
        ${isArticle ? `<div class="form-group full"><label>予約公開 <span class="label-hint">Publish at</span></label><input type="datetime-local" id="${p}-publishAt" style="width:100%"><div class="label-hint">Scheduled: 下の日時（日本時間）を過ぎると自動で公開（最大でおよそ1時間＋Publish処理6〜7分遅れることがあります）。公開されると、およそ1時間以内に Status が自動で Published に変わります。Publish Now は今まで通り押してください</div></div>` : ''}
        <div class="form-group">
          <label>OG Image URL <span class="label-hint">(SNSシェア用画像)</span></label>
          <input type="url" id="${p}-ogImage" placeholder="https://... (空ならメイン画像を使用)" style="width:100%">
        </div>
        <div class="form-group">
          <label>Meta Description <span class="label-hint">(SEO用 / 160文字以内推奨)</span></label>
          <textarea id="${p}-metaDescription" rows="2" placeholder="検索結果に表示される説明文..." style="width:100%" oninput="updateCharCount('${p}-metaDescription',160)"></textarea>
          <div class="char-count" id="${p}-metaDescription-count">0 / 160</div>
          ${isArticle ? `<button class="btn btn-green btn-sm" style="margin-top:6px" onclick="aiSummarize('meta')">${cmsButtonLabel_('✨ AIでメタ説明を作る','AI meta')}</button>` : `<button class="btn btn-green btn-sm" style="margin-top:6px" onclick="aiMetaGenerate('${p}','${section}')">${cmsButtonLabel_('✨ 紹介文から生成','Generate from description')}</button>`}
        </div>
        ${isArticle ? '' : `<div class="form-group">
          <label>Tags <span class="label-hint">(Enter または , で追加)</span>
            <button class="btn btn-sm" style="margin-left:8px;padding:2px 8px;font-size:.6rem" onclick="suggestTags('${p}','${section}')">＋ ジャンル/都市から候補追加</button>
          </label>
          <div class="tag-input-wrap" id="${p}-tags-wrap" onclick="document.getElementById('${p}-tags-input').focus()">
            <input type="text" id="${p}-tags-input" placeholder="Add tag..." onkeydown="handleTagKey(event,'${p}')">
          </div>
          <input type="hidden" id="${p}-tags" value="">
        </div>`}
        <div class="form-group">
          <label>Editor Notes <span class="label-hint">(チーム内メモ・公開されません)</span></label>
          <textarea id="${p}-editorNotes" rows="2" placeholder="例: 画像差し替え予定 / 〇〇さんに確認" style="width:100%"></textarea>
        </div>
        <div id="${p}-edit-history" style="font-size:.65rem;color:var(--text3);font-family:var(--font-mono);margin-top:8px"></div>
      </div>
    </div>`;
}

function updateCharCount(id, max){
  const v = document.getElementById(id)?.value || '';
  const el = document.getElementById(id+'-count');
  if(!el) return;
  el.textContent = v.length + ' / ' + max;
  el.classList.toggle('over', v.length > max);
}

/* TAG INPUT */
const tagState = {};
function handleTagKey(e, prefix){
  if(e.key === 'Enter' || e.key === ','){
    e.preventDefault();
    const input = e.target;
    const val = input.value.trim().replace(/,/g,'');
    if(val){
      addTag(prefix, val);
      input.value = '';
    }
  } else if(e.key === 'Backspace' && !e.target.value){
    const tags = (tagState[prefix] || []);
    if(tags.length){
      tags.pop();
      renderTags(prefix);
    }
  }
}
function addTag(prefix, tag){
  if(!tagState[prefix]) tagState[prefix] = [];
  if(!tagState[prefix].includes(tag)) tagState[prefix].push(tag);
  renderTags(prefix);
}
function removeTag(prefix, tag){
  if(!tagState[prefix]) return;
  tagState[prefix] = tagState[prefix].filter(t => t !== tag);
  renderTags(prefix);
}
function renderTags(prefix){
  const wrap = document.getElementById(prefix+'-tags-wrap');
  const hidden = document.getElementById(prefix+'-tags');
  if(!wrap) return;
  const tags = tagState[prefix] || [];
  hidden.value = tags.join(',');
  wrap.innerHTML = tags.map(t => `<span class="tag-chip">${esc(t)} <span class="x" onclick="removeTag('${prefix}','${esc(t).replace(/'/g,"\\'")}')">×</span></span>`).join('') +
    `<input type="text" id="${prefix}-tags-input" placeholder="${tags.length?'':'Add tag...'}" onkeydown="handleTagKey(event,'${prefix}')">`;
}
function setTagsValue(prefix, value){
  tagState[prefix] = String(value||'').split(',').map(s=>s.trim()).filter(Boolean);
  renderTags(prefix);
}

/* ==============================================================
   PUBLISHING FIELDS — payload helpers
   ============================================================== */
function getPubFields(section){
  const p = PUB_PREFIXES[section];
  if(!p) return {};
  const fields = {
    ogImage: g(p+'-ogImage'),
    metaDescription: g(p+'-metaDescription'),
    editorNotes: g(p+'-editorNotes'),
    lastEditedAt: new Date().toISOString(),
    lastEditedBy: cmsEditorName() || 'editor'
  };
  if(section === 'venue') fields.metaDescription_en = g('v-metaDescription_en');
  if(section !== 'article'){
    fields.status = g(p+'-status') || 'draft';
    fields.tags = g(p+'-tags');
  }
  if(section === 'article'){
    fields.publishAt = g(p+'-publishAt');
    fields.authorId = g(p+'-authorId');
  }
  // Multi-language（記事は本文フォーム内の ar-title_en / ar-excerpt_en を使うためスキップ）
  if(section !== 'article'){
    const descField = section === 'artist' ? 'bio' : 'desc';
    fields[descField+'_en'] = g(p+'-'+descField+'En');
    fields['name_en'] = g(p+'-nameEn');
  }
  return fields;
}
function setPubFields(section, row){
  const p = PUB_PREFIXES[section];
  if(!p) return;
  setVal(p+'-ogImage', row.ogImage || '');
  setVal(p+'-metaDescription', row.metaDescription || '');
  if(section === 'venue') setVal('v-metaDescription_en', row.metaDescription_en || row.meta_description_en || '');
  setVal(p+'-editorNotes', row.editorNotes || '');
  if(section !== 'article'){
    setVal(p+'-status', row.status || 'published');
    setTagsValue(p, row.tags || '');
  }
  // Multi-language fields（記事は本文フォーム内の ar-title_en / ar-excerpt_en を使うためスキップ）
  if(section !== 'article'){
    const descField = section === 'artist' ? 'bio' : 'desc';
    setVal(p+'-'+descField+'En', row[descField+'_en'] || '');
    setVal(p+'-nameEn', row.name_en || '');
  }
  if(section === 'article'){
    setVal(p+'-publishAt', normalizePublishAt(row.publishAt).slice(0,16));
    setVal(p+'-authorId', row.authorId || '');
  }
  updateCharCount(p+'-metaDescription', 160);
  if(section === 'venue') updateCharCount('v-metaDescription_en', 160);
  // 編集履歴表示
  const hist = document.getElementById(p+'-edit-history');
  if(hist){
    if(row.lastEditedAt){
      const d = new Date(row.lastEditedAt);
      hist.textContent = '⏱ Last edited: ' + d.toLocaleString('ja-JP') + (row.lastEditedBy ? ' by '+row.lastEditedBy : '');
    } else hist.textContent = '';
  }
  if(section === 'venue') updateVenueStatusSummary();
}
function clearPubFields(section){
  const p = PUB_PREFIXES[section];
  if(!p) return;
  // 新規フォームの初期値は draft（DATA_SCHEMA §1.4）。
  // 登録しただけでは公開せず、内容を確認してから明示的に published へ変える運用。
  // 編集時は setPubFields() が既存の値を読むので、既存行の STATUS は変わらない。
  setVal(p+'-ogImage', '');
  setVal(p+'-metaDescription', '');
  if(section === 'venue') setVal('v-metaDescription_en', '');
  setVal(p+'-editorNotes', '');
  if(section !== 'article'){
    setVal(p+'-status', 'draft');
    tagState[p] = [];
    renderTags(p);
  }
  if(section === 'article'){
    setVal(p+'-publishAt', '');
    setVal(p+'-authorId', '');
  }
  // English Version 欄もクリア（記事はインライン ar-*_en が resetForm でクリアされる）
  if(section !== 'article'){
    const descField = section === 'artist' ? 'bio' : 'desc';
    setVal(p+'-'+descField+'En', '');
    setVal(p+'-nameEn', '');
  }
  const hist = document.getElementById(p+'-edit-history');
  if(hist) hist.textContent = '';
  if(section === 'venue') updateVenueStatusSummary();
}

/* ==============================================================
   COMPLETENESS SCORE
   ============================================================== */
const REQUIRED_FIELDS = {
  venue: ['name','city','image','desc','genre'],
  festival: ['name','city','date','image','desc','genre'],
  artist: ['name','city','image','bio','genre'],
  event: ['name','date','venue'],
  article: ['title','date','image','excerpt']
};
const OPTIONAL_FIELDS = {
  venue: ['url','instagram','address','lat','capacity','metaDescription','tags'],
  festival: ['url','ticketUrl','instagram','address','lat','flyer','heroGradient','metaDescription','tags','lineup'],
  artist: ['country','instagram','soundcloud','website','metaDescription','tags'],
  event: ['city','time','desc','lineup','link'],
  article: ['category','readTime','featured','metaDescription','tags','ogImage']
};
function computeCompleteness(section, row){
  const required = REQUIRED_FIELDS[section] || [];
  const optional = OPTIONAL_FIELDS[section] || [];
  const all = [...required, ...optional];
  let filled = 0;
  let requiredMissing = [];
  all.forEach(f => {
    const v = row[f];
    const has = v !== undefined && v !== null && String(v).trim() !== '';
    if(has) filled++;
    else if(required.includes(f)) requiredMissing.push(f);
  });
  const score = all.length ? Math.round((filled/all.length)*100) : 100;
  return { score, requiredMissing, total: all.length, filled };
}
function completenessBarHtml(score){
  const cls = score < 50 ? 'completeness-low' : score < 80 ? 'completeness-mid' : 'completeness-high';
  return `<span class="completeness-bar" title="${score}% complete"><div class="${cls}" style="width:${score}%"></div></span><span style="font-family:var(--font-mono);font-size:.7rem;color:var(--text2)">${score}%</span>`;
}

/* ==============================================================
   TRANSLATE — JP/EN
   ============================================================== */
function autoTranslateField(srcId, destId, direction){
  // 旧 'translate' アクションは壊れているため ai_translate ベースの aiTranslateField に委譲
  aiTranslateField(srcId, destId, direction === 'en-to-jp' ? 'ja' : 'en');
}
function translateField(fieldId, direction){
  // 同一フィールドを上書き翻訳（EN→JP: 英語で書いた説明文を日本語正に変換する用途）
  const el = document.getElementById(fieldId);
  if(!el) return;
  const text = el.value.trim();
  if(!text) return toast('翻訳する文章を入力してください','error');
  const target = direction === 'en-to-jp' ? 'ja' : 'en';
  const btn = event && event.target;
  if(btn){btn.disabled=true;btn.dataset.orig=btn.textContent;btn.innerHTML='Translating<span class="spinner"></span>';}
  toast('✨ 翻訳中…','info');
  aiTranslate_(text, target, false)
    .then(d=>{
      if(btn){btn.disabled=false;btn.textContent=btn.dataset.orig||'Translate';}
      if(d.status==='ok'&&d.text){
        el.value=d.text.trim();
        markFormDirty();
        toast('翻訳しました — 内容を確認してください','success');
      } else toast(d.message||'翻訳に失敗しました','error');
    }).catch(e=>{
      if(btn){btn.disabled=false;btn.textContent=btn.dataset.orig||'Translate';}
      toast('翻訳に失敗しました','error');
    });
}

/* ==============================================================
   KEYBOARD SHORTCUTS
   ============================================================== */
function initKeyboardShortcuts(){
  document.addEventListener('keydown', e => {
    const cmd = e.metaKey || e.ctrlKey;
    // Cmd+S: 保存
    if(cmd && e.key === 's'){
      e.preventDefault();
      const activeSection = document.querySelector('.section.active')?.id?.replace('sec-','');
      if(!activeSection) return;
      // 編集モード中ならsaveEdit、フォームタブなら新規保存
      if(editState && editState[activeSection]) saveEdit(activeSection);
      else if(document.getElementById(activeSection+'-tab-form')?.classList.contains('active')) submitToSheet(activeSection);
      else toast('先にフォームを開いてください','info');
    }
    // Cmd+K: 検索フォーカス
    else if(cmd && e.key === 'k'){
      e.preventDefault();
      const activeSection = document.querySelector('.section.active')?.id?.replace('sec-','');
      const searchInput = document.getElementById(activeSection+'-search');
      if(searchInput){ searchInput.focus(); searchInput.select(); }
    }
    // Esc: プレビューを閉じる、編集キャンセル
    else if(e.key === 'Escape'){
      const overlay = document.getElementById('preview-overlay');
      if(overlay && overlay.classList.contains('show')){
        closePreview();
        return;
      }
      const activeSection = document.querySelector('.section.active')?.id?.replace('sec-','');
      if(activeSection && editState && editState[activeSection]){
        if(confirm('編集中の内容をキャンセルしますか？')) cancelEdit(activeSection);
      }
    }
  });
}

/* ==============================================================
   RECENT ITEMS
   ============================================================== */
const RECENT_KEY = 'cms_recent_v1';
const RECENT_MAX = 8;
function getRecentItems(){
  try { return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]'); }
  catch(e) { return []; }
}
function recordRecentItem(section, row, rowNum){
  let items = getRecentItems();
  const label = row.name || row.title || row.id || '(unnamed)';
  // 重複削除
  items = items.filter(i => !(i.section === section && i.rowNum === rowNum));
  items.unshift({ section, rowNum, label, ts: Date.now() });
  items = items.slice(0, RECENT_MAX);
  localStorage.setItem(RECENT_KEY, JSON.stringify(items));
  renderRecentItems();
}
function renderRecentItems(){
  const c = document.getElementById('recent-items');
  if(!c) return;
  const items = getRecentItems();
  if(!items.length){c.innerHTML = '';return;}
  const icons = {festival:'◆', venue:'○', artist:'△', event:'◼', article:'✎'};
  c.innerHTML = '<div style="font-family:var(--font-mono);font-size:.6rem;letter-spacing:1px;color:var(--text3);padding:8px 12px 4px">RECENT</div>' +
    items.map((item,i) => `<button class="recent-item" onclick="openRecent(${i})" title="${esc(item.section)}">${icons[item.section]||''} ${esc(item.label.substring(0,18))}${item.label.length>18?'…':''}</button>`).join('');
}
function openRecent(idx){
  const items = getRecentItems();
  const it = items[idx];
  if(!it) return;
  // セクション切り替え
  const navBtns = document.querySelectorAll('.sidebar nav button');
  let targetBtn = null;
  navBtns.forEach(b => { if(b.textContent.toLowerCase().includes(it.section)) targetBtn = b; });
  if(targetBtn) targetBtn.click();
  // List をロードして該当行を編集モードへ
  loadList(it.section);
  setTimeout(() => {
    const row = listCache[it.section]?.find(r => r._row === it.rowNum);
    if(row) editRow(it.section, it.rowNum);
    else toast('項目が見つかりません（削除された可能性があります）', 'error');
  }, 1500);
}

/* ==============================================================
   CALENDAR VIEW
   ============================================================== */
let festivalView='list', eventView='list';
function setFestivalView(v){
  festivalView=v;
  document.querySelectorAll('#festival-view-toggle button').forEach(b=>b.classList.toggle('active', b.dataset.view===v));
  filterFestivalList();
}
function setEventView(v){
  eventView=v;
  document.querySelectorAll('#event-view-toggle button').forEach(b=>b.classList.toggle('active', b.dataset.view===v));
  filterEventList();
}
function renderCalendar(section, rows){
  const c=document.getElementById(section+'-list');
  // 月別にグループ化
  const months={};
  rows.forEach(r=>{
    const date=String(r.date||'').substring(0,7); // YYYY-MM
    if(!date.match(/^\d{4}-\d{2}$/)) return;
    if(!months[date]) months[date]=[];
    months[date].push(r);
  });
  const sorted=Object.keys(months).sort().reverse();
  if(!sorted.length){c.innerHTML='<div class="data-list-empty">No dated entries</div>';return}
  const html=sorted.map(ym=>{
    const [y,m]=ym.split('-');
    const items=months[ym].slice(0,4).map(r=>'<div title="'+esc(r.name||'')+'">'+esc((r.name||r.title||'').substring(0,18))+(r.name && r.name.length>18?'…':'')+'</div>').join('');
    const more=months[ym].length>4?'<div style="opacity:.5">+'+(months[ym].length-4)+' more</div>':'';
    return `<div class="cal-month" onclick="document.getElementById('${section}-search').value='${ym}';filter${section.charAt(0).toUpperCase()+section.slice(1)}List()">
      <div class="cal-month-label">${y} / ${m}</div>
      <div class="cal-month-count">${months[ym].length}</div>
      <div class="cal-month-items">${items}${more}</div>
    </div>`;
  }).join('');
  c.innerHTML='<div class="cal-grid">'+html+'</div>';
}

/* ==============================================================
   LOCATION MAP — Lat/Lng visual confirmation
   ============================================================== */
const locMaps = {};
const _locMapTimers = {};
function addLocationTiles(map, container){
  let layer;
  let loadedTiles = 0;
  let tileErrors = 0;
  let usingOsm = false;
  const installLayer = (osm) => {
    usingOsm = osm;
    layer = osm
      ? L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors'})
      : L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png?key=' + CARTO_KEY,{subdomains:'abcd',maxZoom:19,attribution:'&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors, &copy; <a href="https://carto.com/attributions" target="_blank" rel="noopener">CARTO</a>'});
    layer.on('tileload', () => { loadedTiles += 1; });
    layer.on('tileerror', () => {
      tileErrors += 1;
      if (!usingOsm && loadedTiles === 0 && tileErrors >= 3) {
        container.classList.add('tj-map-osm');
        map.removeLayer(layer);
        loadedTiles = 0;
        tileErrors = 0;
        installLayer(true);
      }
    });
    return layer.addTo(map);
  };
  installLayer(false);
}
function updateLocationMap(prefix){
  // 手入力中の連続呼び出しを 250ms debounce（Leaflet の setView/invalidateSize は重い）
  clearTimeout(_locMapTimers[prefix]);
  _locMapTimers[prefix] = setTimeout(() => _updateLocationMapNow(prefix), 250);
}
function _updateLocationMapNow(prefix){
  const lat = parseFloat(document.getElementById(prefix+'-lat')?.value);
  const lng = parseFloat(document.getElementById(prefix+'-lng')?.value);
  const container = document.getElementById(prefix+'-map');
  if(!container || !window.L) return;
  if(isNaN(lat) || isNaN(lng)){
    container.classList.remove('show');
    return;
  }
  container.classList.add('show');
  if(!locMaps[prefix]){
    setTimeout(() => {
      locMaps[prefix] = L.map(prefix+'-map', {
        center:[lat,lng], zoom:14, zoomControl:true, attributionControl:true
      });
      addLocationTiles(locMaps[prefix], container);
      const icon = L.divIcon({className:'',html:'<div style="width:14px;height:14px;background:#ff2d2d;border:2px solid #fff;border-radius:50%;box-shadow:0 0 8px rgba(255,45,45,.6)"></div>',iconSize:[14,14],iconAnchor:[7,7]});
      locMaps[prefix].marker = L.marker([lat,lng],{icon}).addTo(locMaps[prefix]);
      setTimeout(()=>locMaps[prefix].invalidateSize(), 100);
    }, 100);
  } else {
    locMaps[prefix].setView([lat,lng], locMaps[prefix].getZoom());
    locMaps[prefix].marker.setLatLng([lat,lng]);
    setTimeout(()=>locMaps[prefix].invalidateSize(), 100);
  }
}

/* ==============================================================
   VALIDATION HELPERS
   ============================================================== */
function isValidUrl(s){
  if(!s) return true; // 空はOK（オプション）
  try { const u = new URL(s); return u.protocol === 'http:' || u.protocol === 'https:'; }
  catch(e) { return false; }
}
function checkDuplicateId(section, id){
  if(!id || !listCache[section]) return null;
  const exists = listCache[section].find(r => String(r.id||'').toLowerCase() === id.toLowerCase());
  return exists ? exists : null;
}
function findSimilarIds(section, id){
  if(!id || !listCache[section]) return [];
  const lower = id.toLowerCase();
  return listCache[section].filter(r => {
    const rid = String(r.id||'').toLowerCase();
    if(rid === lower) return false;
    // ハイフン違いや短縮形を検出
    return rid.includes(lower) || lower.includes(rid);
  }).slice(0, 3);
}
function validateBeforeSave(section, payload){
  const errors = [];
  const fieldPrefix = {venue:'v', festival:'f', artist:'a', event:'e', article:'ar', author:'au'}[section];
  if(section === 'article' && payload.__articleVisibilityError) errors.push(payload.__articleVisibilityError);
  // URL系フィールドをチェック
  const urlFields = ['url','ticketUrl','instagram','soundcloud','bandcamp','website','link','image','flyer'];
  urlFields.forEach(f => {
    if(payload[f] && !payload[f].startsWith('images/') && !isValidUrl(payload[f])){
      if(fieldPrefix) openFormSectionForField(fieldPrefix+'-'+f);
      errors.push(f + ': 有効なURLではありません ('+payload[f]+')');
    }
  });
  // ID の slug 規約チェック（DATA_SCHEMA §1.1）。
  // クイック追加は slugify() で生成するので安全だが、フル追加はID手入力のため
  // NAME をそのまま貼ると大文字・スペース入りのIDが通ってしまう。実際にこの経路で
  // 7件（"Acid Pauli" 等）が混入し、URL に %20 が出る状態になった。
  // 発行後のIDは変更できない（URLになる）ので、入口で止める。
  // 自動整形はしない。IDはURLとして恒久的に残るため、人が意図を確認して決めるべき。
  if(payload.id && ['venue','festival','artist','article'].includes(section)){
    const ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;   // fetch-data.mjs と同一
    if(!ID_RE.test(payload.id)){
      const suggest = slugify(payload.name || '');
      errors.push('ID "'+payload.id+'" は形式違反です（小文字英数字とハイフンのみ／'
        + 'スペース・大文字・連続ハイフン・前後ハイフン禁止）'
        + (suggest ? '\n  → 例: ' + suggest : ''));
    }
  }
  // 日本語のみの名前は slugify() が空を返し、ID を自動生成できない。
  // スキーマ §1.1 は「自動変換できない場合はスタブを作らず要手動対応」としているので、
  // 勝手に日付ベースの ID を振らず、ローマ字での手入力を促す。
  // 既に妥当なIDが手入力されていれば何も言わない（ao / NAME=青 のような正常ケース）。
  if(payload.action && payload.action.startsWith('add_') && payload.name
     && !slugify(payload.name) && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(payload.id || '')
     && ['venue','festival','artist'].includes(section)){
    errors.push('名前 "'+payload.name+'" からIDを自動生成できません'
      + '（日本語のみ等）。ローマ字で手入力してください（例: 青 → ao）');
  }
  // ID重複チェック（新規登録のみ）
  if(payload.action && payload.action.startsWith('add_') && payload.id){
    const dup = checkDuplicateId(section, payload.id);
    if(dup) errors.push('ID "'+payload.id+'" は既に存在します ('+(dup.name||dup.title)+')');
    const similar = findSimilarIds(section, payload.id);
    if(similar.length){
      const names = similar.map(s => s.id).join(', ');
      if(!confirm('似たIDがあります: '+names+'\n\nこのまま登録しますか？')) {
        errors.push('登録キャンセル');
      }
    }
  }
  if(section === 'festival') {
    const dateParts = String(payload.date || '').split('/').map(s => s.trim()).filter(Boolean);
    if (!dateParts.length || dateParts.length > 2 || dateParts.some(d => !/^\d{4}-\d{2}-\d{2}$/.test(d))) {
      errors.push('DATE は YYYY-MM-DD または YYYY-MM-DD/YYYY-MM-DD で入力してください');
    } else if (dateParts.length === 2 && dateParts[0] > dateParts[1]) {
      errors.push('DATE_START が DATE_END より後になっています');
    }
    const lat = String(payload.lat || '').trim(), lng = String(payload.lng || '').trim();
    if ((lat && !/^[-+]?\d+(?:\.\d+)?$/.test(lat)) || (lng && !/^[-+]?\d+(?:\.\d+)?$/.test(lng))) {
      errors.push('LAT / LNG は数値で入力してください');
    } else if (lat && (Number(lat) < -90 || Number(lat) > 90)) {
      errors.push('LAT は -90〜90 の範囲で入力してください');
    } else if (lng && (Number(lng) < -180 || Number(lng) > 180)) {
      errors.push('LNG は -180〜180 の範囲で入力してください');
    }
    const eds = Array.isArray(payload.editions) ? payload.editions.filter(e => e && e.year) : [];
    const years = new Set();
    eds.forEach(ed => {
      const year = String(ed.year).trim();
      if (!/^\d{4}(-\d+)?$/.test(year)) errors.push('EDITIONSの開催回が不正です（年 または 年-連番）: ' + year);
      if (years.has(year)) errors.push('EDITIONSの開催回が重複しています: ' + year);
      years.add(year);
      const parts = String(ed.date || '').split('/').map(s => s.trim()).filter(Boolean);
      if (parts.length && (parts.length > 2 || parts.some(d => !/^\d{4}-\d{2}-\d{2}$/.test(d)))) {
        errors.push('EDITIONS ' + year + ' の日付形式が不正です');
      } else if (parts.length === 2 && parts[0] > parts[1]) {
        errors.push('EDITIONS ' + year + ' の開始日が終了日より後です');
      } else if (parts.length && parts[0].slice(0, 4) !== String(editionKeyParts(year).year)) {
        /* EDITION_ID は {festivalId}-{EDITION} なので、開催年と日程がずれた行は
           「2025回なのに日程は2026」という状態で保存され、過去回の記録が
           壊れる。翌年へ更新するときは新しい開催回を作ること（AUDIT §9-47）。 */
        errors.push('EDITIONS ' + year + ' の日程が' + parts[0].slice(0, 4)
          + '年になっています。翌年の開催なら「＋ 開催回を追加」で別の回にしてください');
      }
      const elat = String(ed.lat || '').trim(), elng = String(ed.lng || '').trim();
      if (elat && (!/^[-+]?\d+(?:\.\d+)?$/.test(elat) || Number(elat) < -90 || Number(elat) > 90)) errors.push('EDITIONS ' + year + ' のLATが不正です');
      if (elng && (!/^[-+]?\d+(?:\.\d+)?$/.test(elng) || Number(elng) < -180 || Number(elng) > 180)) errors.push('EDITIONS ' + year + ' のLNGが不正です');
    });
  }
  return errors;
}

function prepareArticlePayload_(payload, previous){
  const status=String(payload.status||'').trim().toLowerCase();
  const now=buildNowCms();
  const existing=normalizePublishAt(previous?.publishAt);
  const wasLive=previous && isArticleLiveCms(previous, now);
  const input=String(payload.publishAt||'').trim();
  let normalized=normalizePublishAt(payload.publishAt);
  // datetime-local は分まで表示する。再保存で記録済みの秒を落とさない。
  if(existing && (!input || existing.slice(0,16)===normalized.slice(0,16))) normalized=existing;
  if(status==='published' && !wasLive && !input && !normalized){
    normalized=normalizePublishAt(now);
  }
  payload.publishAt=normalized;
  if(status==='scheduled' && !normalized){
    payload.__articleVisibilityError='予約公開には Publish At（日本時間）が必要です';
    return;
  }
  if(status==='scheduled' && !String(payload.date||'').trim()) payload.date=normalized.slice(0,10);
}

// LOCATION は英語・ローマ字、location_ja は日本語という入力規約の明らかな逆転。
// 両方ASCIIの会場名（WOMB等）や location_ja 空欄は正常系なので警告しない。
function locationLanguageWarning(row){
  const location=String(row?.LOCATION ?? row?.location ?? '').trim();
  const locationJa=String(row?.LOCATION_JA ?? row?.location_ja ?? '').trim();
  const hasJa=/[\u3040-\u30ff\u3400-\u9fff]/.test(location);
  const jaIsAscii=locationJa !== '' && /^[\x00-\x7F]*$/.test(locationJa);
  return hasJa && jaIsAscii
    ? 'LOCATION に日本語が入り、Location (JA) が英字のみです。入力欄が逆になっていないか確認してください。\n\nLOCATION = 英語・ローマ字表記\nLocation (JA) = 日本語表記\n\nこのまま保存しますか?'
    : '';
}

/* 画像を圧縮: 最大幅 maxW、品質 quality
   WebP対応ブラウザでは WebP（〜35%軽量）、非対応なら JPEG にフォールバック */
function compressImage(file, maxW=1920, quality=0.85){
  return new Promise((resolve, reject)=>{
    const img = new Image();
    const reader = new FileReader();
    reader.onload = e => { img.src = e.target.result; };
    reader.onerror = reject;
    img.onload = () => {
      const ratio = Math.min(1, maxW/img.width);
      const w = Math.round(img.width * ratio);
      const h = Math.round(img.height * ratio);
      const canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, w, h);
      // WebP サポート判定
      const supportsWebp = canvas.toDataURL('image/webp').startsWith('data:image/webp');
      const mimeType = supportsWebp ? 'image/webp' : 'image/jpeg';
      const ext = supportsWebp ? 'webp' : 'jpg';
      canvas.toBlob(blob => {
        if(!blob) return reject(new Error('compression failed'));
        const fr = new FileReader();
        fr.onload = () => resolve({dataUrl: fr.result, blob, width: w, height: h, mimeType, ext});
        fr.onerror = reject;
        fr.readAsDataURL(blob);
      }, mimeType, quality);
    };
    img.onerror = reject;
    reader.readAsDataURL(file);
  });
}

/* URL画像をブラウザ側でfetch → compressImage(webp/1920px上限) し、
   ファイルアップロードと同じ upload_image / upload_festival_image 経路へ送る。
   CORS やネットワークで fetch できない、または画像でない場合は null を返し、
   呼び出し側は従来の GAS upload_from_url（サーバfetch・原寸）にフォールバックする。 */
async function compressUrlAndUpload(url, type, id){
  let blob;
  try {
    const res = await fetch(url, {mode:'cors'});
    if(!res.ok) return null;
    blob = await res.blob();
  } catch(_) { return null; }            // CORS / ネットワーク → フォールバック
  let comp;
  try { comp = await compressImage(blob); } // 画像でなければ img.onerror で reject
  catch(_) { return null; }
  const action = type.startsWith('festival') ? 'upload_festival_image' : 'upload_image';
  const target=imageUploadTarget(type,id,comp.ext);
  try {
    const d = await gasPostJson_({
      action, imageData:comp.dataUrl, mimeType:comp.mimeType, ...target
    });
    if(d.status==='ok' || d.success){
      const path=assertImageUploadPath(type,id,d.imagePath||d.path||'');
      return { path, comp };
    }
  } catch(error) {
    if(error && error.code==='UNEXPECTED_GALLERY_PATH') throw error;
  }
  return null;
}

/* ==============================================================
   IMAGE PREVIEW HELPERS
   既存画像のプレビュー表示 / 削除（編集モード用）
   ============================================================== */
// Drive→サイト同期前でも、同じタブ内ではアップロード済みBlobを確認できるようにする。
// 保存先パスをキーにするため、Save Changes後に編集フォームを開き直しても再利用できる。
const pendingImagePreviews = new Map();
function rememberPendingImagePreview(imagePath, blob){
  if(!imagePath || !blob) return '';
  const oldUrl = pendingImagePreviews.get(imagePath);
  if(oldUrl) URL.revokeObjectURL(oldUrl);
  const objectUrl = URL.createObjectURL(blob);
  pendingImagePreviews.set(imagePath, objectUrl);
  return objectUrl;
}
function releasePendingImagePreview(imagePath){
  const objectUrl = pendingImagePreviews.get(imagePath);
  if(!objectUrl) return;
  URL.revokeObjectURL(objectUrl);
  pendingImagePreviews.delete(imagePath);
}
function uploadCompleteInfo(imagePath, details){
  return '<div class="preview-info" style="color:var(--yellow)">'
    +'<strong>✓ Driveへのアップロード完了</strong>'+(details||'')
    +(imagePath ? '<br>'+esc(imagePath) : '')
    +'<br>「変更を保存」で画像パスを保存してください。'
    +'<br>左メニューの「画像を今すぐ同期」を押すと、通常1〜3分で反映されます。</div>';
}
window.addEventListener('beforeunload',()=>{
  pendingImagePreviews.forEach(url=>URL.revokeObjectURL(url));
  pendingImagePreviews.clear();
});

/* アップロード直後の画像はまだ Drive→サイトへ同期されていないため、サイト上のパスでは
   404 になる（同期は定期実行）。その場合は Drive 上の実物を直接表示して「アップロードは
   成功している」ことが分かるようにする。Drive にも無ければ本当に見つからない扱い。 */
function fallbackToDriveImage(img){
  const path = img.getAttribute('data-path') || '';
  const m = path.match(/^images\/([^/]+)\/(.+)$/);
  const showMissing = () => {
    img.style.display='none';
    const ph = img.parentNode && img.parentNode.querySelector('.img-missing-placeholder');
    if (ph) ph.style.display='flex';
  };
  if(!m) return showMissing();
  fetch(GAS_URL+'?action=get_images&type='+encodeURIComponent(m[1]))
    .then(r=>r.json()).then(d=>{
      // Drive 側のファイル名は原本のまま（.jpeg）のことも webp 変換後のこともある。
      // data-path は生値なので、両方の名前で探す。
      const want = [m[2], webp(m[2])];
      const hit = ((d && d.status==='ok' && d.images) || []).find(i => want.includes(i.name));
      if(hit && hit.url){
        img.onerror = showMissing;      // Drive URL でも失敗したら諦める
        img.src = driveThumb(hit.url, 400);
        const info = img.parentNode && img.parentNode.querySelector('.preview-info');
        if(info) info.insertAdjacentHTML('beforeend',
          ' <span style="color:var(--yellow);font-size:.9em">（Drive にアップ済み — サイトへは同期後に反映）</span>');
      } else showMissing();
    }).catch(showMissing);
}
function showCurrentImage(previewId, imagePath, clearCallExpr){
  if(!imagePath) return;
  const el=document.getElementById(previewId);
  if(!el) return;
  el.style.display='block';
  const pendingUrl = pendingImagePreviews.get(imagePath) || '';
  // サイト上に無ければ Drive の実物へフォールバック（同期待ちを「消えた」と誤解させない）
  const errHandler = "fallbackToDriveImage(this)";
  // 配信されるのは webp のみなので表示は webp() を通す。
  // data-path は Drive 原本を名前で引くためのキーなので生値のまま渡す
  // （Drive 側は .jpeg のままのことがある。fallbackToDriveImage が両方の名前を試す）。
  el.innerHTML =
    '<img src="'+esc(pendingUrl||webp(imagePath))+'" data-path="'+esc(imagePath)+'" alt="current" onerror="'+errHandler+'" style="max-height:140px">' +
    '<div class="img-missing-placeholder" style="display:none;width:200px;height:120px;background:#1a1a1a;border:1px dashed #444;border-radius:4px;align-items:center;justify-content:center;color:#888;font-family:var(--font-mono);font-size:.7rem;text-align:center;padding:8px;line-height:1.4">📁 画像ファイルが<br>見つかりません<br><span style="opacity:.6">(Drive 同期待ち or 手動で再 upload)</span></div>' +
    (pendingUrl
      ? uploadCompleteInfo(imagePath, '')
      : '<div class="preview-info">現在の画像 — '+esc(webp(imagePath))+'</div>') +
    '<div class="preview-info"><button type="button" class="btn btn-sm btn-accent" style="padding:2px 8px;font-size:.65rem" onclick="'+clearCallExpr+'">✕ Remove</button></div>';
}
function clearImageField(prefix, opts){
  opts=opts||{};
  const pathId=opts.pathId||(prefix+'-image');
  const urlId=opts.urlId||(prefix+'-imageUrl');
  const previewId=opts.previewId||('preview-'+prefix+'-image');
  const pathEl=document.getElementById(pathId);
  const oldPath=(pathEl?.value||'').trim();
  if(oldPath) releasePendingImagePreview(oldPath);
  if(pathEl){pathEl.removeAttribute('readonly');pathEl.value='';pathEl.setAttribute('readonly','');}
  const urlEl=document.getElementById(urlId);
  if(urlEl) urlEl.value='';
  const previewEl=document.getElementById(previewId);
  if(previewEl){previewEl.style.display='none';previewEl.innerHTML='';}
  // Reset hidden file input under upload-area
  const fileInputs=document.querySelectorAll('#sec-'+(opts.section||'')+' .upload-area input[type=file]');
  fileInputs.forEach(i=>{i.value='';});
  // Position preview refresh (artist/venue/festival)
  if(typeof syncImagePos==='function' && document.getElementById(prefix+'-imagePosition')) syncImagePos(prefix);
  toast('画像をクリアしました（保存で反映）','info');
}

function uploadImage(input,type,prefix){
  const file=input.files[0]; if(!file)return;
  const id=document.getElementById(prefix+'-id')?.value?.trim();
  if(!id)return toast('先にIDを入力してください','error');
  const origMB=(file.size/1024/1024).toFixed(1);
  const galleryMatch=String(type||'').match(/^venue-gallery-(2|3)$/);
  const previewId=galleryMatch ? 'preview-'+prefix+'-gallery-'+galleryMatch[1]
    : 'preview-'+prefix+'-'+(type==='festival-flyer'?'flyer':'image');
  const previewEl=document.getElementById(previewId);

  toast('圧縮中… ('+origMB+'MB)','info');
  compressImage(file).then(({dataUrl, blob, width, height, mimeType, ext})=>{
    const compMB=(blob.size/1024/1024).toFixed(2);
    const fmtLabel = mimeType === 'image/webp' ? 'WebP' : 'JPEG';
    toast('アップロード中… '+origMB+'MB → '+compMB+'MB ('+fmtLabel+')','info');
    if(previewEl){
      previewEl.style.display='block';
      previewEl.innerHTML='<img src="'+dataUrl+'" alt="preview"><div class="preview-info">'+esc(file.name)+' — '+width+'×'+height+' ('+origMB+'MB → '+compMB+'MB '+fmtLabel+') uploading...</div>';
    }
    // festival系は upload_festival_image、それ以外は upload_image
    const action=type.startsWith('festival')?'upload_festival_image':'upload_image';
    const target=imageUploadTarget(type,id,ext);
    const body={action,imageData:dataUrl,mimeType,...target};
    return gasPostJson_(body).then(d=>{
      if(d.status==='ok'||d.success){
        const imagePath=d.imagePath||d.path||'';
        try { assertImageUploadPath(type,id,imagePath); }
        catch(error){
          toast(error.message,'error');
          renderUploadFailed(previewEl,'✗ '+error.message,prefix,type);
          return;
        }
        toast('Driveへのアップロード完了 — 「変更を保存」の後に画像同期ボタンを押してください','success');
        if(imagePath&&prefix){
          const target=galleryMatch ? prefix+'-gallery-'+galleryMatch[1]+'-path'
            : type==='festival-flyer'?prefix+'-flyer':prefix+'-image';
          const el=document.getElementById(target);
          if(el)el.value=imagePath;
          if(galleryMatch) syncGalleryValue();
        }
        if(previewEl){
          const localUrl=rememberPendingImagePreview(imagePath,blob);
          const img=previewEl.querySelector('img');
          if(img&&localUrl)img.src=localUrl;
          const info=previewEl.querySelector('.preview-info');
          if(info)info.outerHTML=uploadCompleteInfo(imagePath,' — '+width+'×'+height+' ('+compMB+'MB '+fmtLabel+')');
        }
      } else {
        toast(d.message||'アップロードに失敗しました','error');
        renderUploadFailed(previewEl,'✗ Upload failed: '+(d.message||''),prefix,type);
      }
    });
  }).catch(e=>{
    console.error('Compress/upload error:',e);
    toast('画像の処理に失敗しました：'+e.message,'error');
    renderUploadFailed(previewEl,'✗ '+(e.message||'error'),prefix,type);
  }).finally(()=>{
    // Always clear file input so re-selecting the same file fires onchange
    try{input.value='';}catch(_){}
  });
}

// Render an "upload failed" state with a Retry hint + Dismiss button.
// Clears the path field so the failed file path doesn't get saved.
function renderUploadFailed(previewEl,message,prefix,type){
  if(!previewEl) return;
  // Clear the path field that uploadImage may have set partially
  const galleryMatch=String(type||'').match(/^venue-gallery-(2|3)$/);
  const pathFieldId=galleryMatch ? prefix+'-gallery-'+galleryMatch[1]+'-path'
    : prefix+'-'+(type==='festival-flyer'?'flyer':'image');
  const pathEl=document.getElementById(pathFieldId);
  const oldPath=(pathEl?.value||'').trim();
  if(oldPath) releasePendingImagePreview(oldPath);
  if(pathEl){pathEl.removeAttribute('readonly');pathEl.value='';pathEl.setAttribute('readonly','');}
  if(galleryMatch) syncGalleryValue();
  previewEl.style.display='block';
  previewEl.innerHTML='<div class="preview-info" style="color:#ff6b6b">'+esc(message)+' <button type="button" class="btn btn-sm" style="margin-left:8px;padding:2px 8px;font-size:.65rem" onclick="this.closest(\'.img-preview\').style.display=\'none\';this.closest(\'.img-preview\').innerHTML=\'\'">Dismiss</button></div>';
}

/* ==============================================================
   IMAGE / FLYER FROM URL
   画像URLを直接指定 → GAS経由でDriveにアップロード
   汎用関数: 全セクション共通で使用
   ============================================================== */
function uploadFromUrl(prefix,type,pathFieldId,urlFieldId,previewId){
  const url=document.getElementById(urlFieldId).value.trim();
  if(!url)return toast('画像URLを入力してください','error');
  if(!url.startsWith('http'))return toast('有効なURLを入力してください','error');
  // Instagram投稿URLの検知
  if(url.match(/instagram\.com\/(p|reel)\//)){
    const pEl=document.getElementById(previewId);
    if(pEl){pEl.style.display='block';pEl.innerHTML='<div class="insta-help">'
      +'<p><strong>Instagram投稿URLは直接使えません</strong></p>'
      +'<p>投稿画像を保存して「手動アップロード」を使うか、画像を右クリック→「画像アドレスをコピー」で画像URLを取得してください。</p></div>';}
    return toast('Instagram投稿URLではなく画像URLを貼り付けてください','error');
  }
  const id=document.getElementById(prefix+'-id')?.value?.trim();
  if(!id)return toast('先にIDを入力してください','error');
  const btn=event.target;
  btn.disabled=true;btn.innerHTML='UPLOADING...<span class="spinner"></span>';
  const previewEl=document.getElementById(previewId);
  if(previewEl)previewEl.style.display='none';
  const done=()=>{btn.disabled=false;btn.textContent='UPLOAD';};
  const showOk=(path,extra,blob)=>{
    try { assertImageUploadPath(type,id,path); }
    catch(error){
      toast(error.message,'error');
      renderUploadFailed(previewEl,'✗ '+error.message,prefix,type);
      return false;
    }
    toast('Driveへのアップロード完了 — 「変更を保存」の後に画像同期ボタンを押してください','success');
    document.getElementById(pathFieldId).value=path||'';
    if(/^venue-gallery-(2|3)$/.test(type)) syncGalleryValue();
    if(previewEl){
      const localUrl=rememberPendingImagePreview(path,blob);
      previewEl.style.display='block';
      previewEl.innerHTML='<img src="'+esc(localUrl||url)+'" alt="preview" onerror="this.style.display=\'none\'">'
        +uploadCompleteInfo(path,extra||'');
    }
  };
  // ブラウザ側で webp 化できず、原寸のまま Drive に入った場合の表示。
  // 「完了」だけ出して黙っていると、サイトに出ないことに気づけない（webp 化は
  // Sync Drive Images 側で行うため即時反映されない）。
  const showFallback=(path)=>{
    try { assertImageUploadPath(type,id,path); }
    catch(error){
      toast(error.message,'error');
      renderUploadFailed(previewEl,'✗ '+error.message,prefix,type);
      return false;
    }
    toast('Driveへのアップロード完了 — 「変更を保存」の後に画像同期ボタンを押してください','warning');
    document.getElementById(pathFieldId).value=path||'';
    if(/^venue-gallery-(2|3)$/.test(type)) syncGalleryValue();
    if(previewEl){
      previewEl.style.display='block';
      previewEl.innerHTML='<img src="'+esc(url)+'" alt="preview" onerror="this.style.display=\'none\'">'
        +'<div class="preview-info" style="color:var(--yellow)">⚠ 原寸のままDriveに保存しました — '+esc(path||'')
        +'<br>配信元がCORSを許可していないため、ブラウザ側でwebp化できませんでした。'
        +'<br>webp変換は画像同期時に行われるため、<strong>サイトへの反映は即時ではありません</strong>。'
        +'<br><strong>「変更を保存」で画像パスを保存してください。</strong>'
        +'<br>左メニューの「画像を今すぐ同期」を押すと、通常1〜3分で反映されます。</div>';
    }
  };
  // まずブラウザ側で圧縮を試す（1920px/webp）。CORS等で不可なら従来の原寸経路へ。
  compressUrlAndUpload(url,type,id).then(r=>{
    if(r){ done(); showOk(r.path, ' — '+(r.comp.blob.size/1024/1024).toFixed(2)+'MB WebP', r.comp.blob); return; }
    return gasPostJson_(uploadFromUrlBody(url,type,id))
      .then(d=>{
        done();
        if(d.success){ showFallback(d.path||d.imagePath||''); }
        else { toast(d.error||'アップロード失敗','error'); renderUploadFailed(previewEl,'✗ '+(d.error||'アップロード失敗'),prefix,type); }
      });
  }).catch(e=>{
    done();
    toast('通信エラー: '+e.message,'error');
    renderUploadFailed(previewEl,'✗ 通信エラー: '+e.message,prefix,type);
  });
}

/* ==============================================================
   AI GENERATE
   ============================================================== */
function aiGenerate(section){
  let name,city,extraContext='',url='',instagram='';
  if(section==='venue'){
    name=g('v-name');city=g('v-city');url=g('v-url');instagram=g('v-instagram');
    extraContext='capacity: '+g('v-capacity')+', type: '+g('v-type');
  } else if(section==='festival'){
    name=g('f-name');city=g('f-city');url=g('f-url');instagram=g('f-instagram');
    extraContext='location: '+g('f-location')+', type: '+g('f-type');
  } else if(section==='artist'){
    name=g('a-name');city=g('a-city');instagram=g('a-instagram');
    url=g('a-website');
    extraContext='genre: '+g('a-genre')+', country: '+g('a-country');
  }
  if(!name)return toast('先に名前を入力してください','error');
  toast('生成中…','info');
  gasPostJson_({action:'aiGenerate',section,name,city,context:extraContext,url,instagram})
    .then(d=>{
      if(d.success){
        if(section==='venue'){if(d.desc)document.getElementById('v-desc').value=d.desc;if(d.capacity)document.getElementById('v-capacity').value=d.capacity}
        else if(section==='festival'){if(d.desc)document.getElementById('f-desc').value=d.desc}
        else if(section==='artist'){if(d.bio)document.getElementById('a-bio').value=d.bio}
        toast('生成しました','success');
      }else toast(d.error||'生成に失敗しました','error');
    }).catch(()=>toast('生成に失敗しました','error'));
}

/* ==============================================================
   LIST — LOAD
   ============================================================== */
let festivalYearFilter = 'ALL';
let festivalMonthFilter = 'ALL';

/* ==============================================================
   PERFORMANCE — debounce helper
   ============================================================== */
function debounce(fn, wait){
  let t;
  return function(){
    const args = arguments, ctx = this;
    clearTimeout(t);
    t = setTimeout(() => fn.apply(ctx, args), wait);
  };
}
// デバウンス版 filter（200ms 待ってから実行）
const debouncedFilterArtist = debounce(()=>filterArtistList(), 200);
const debouncedFilterFestival = debounce(()=>filterFestivalList(), 200);
const debouncedFilterVenue = debounce(()=>filterVenueList(), 200);
const debouncedFilterEvent = debounce(()=>filterEventList(), 200);
const debouncedFilterArticle = debounce(()=>filterArticleList(), 200);
const debouncedFilterAuthor = debounce(()=>filterAuthorList(), 200);

/* ==============================================================
   シートの列名ゆれを吸収する
   ==============================================================

   GAS から返る行のキーは、**取得経路によって大文字小文字が変わる。**

     get_all_sheets（まとめて）… readTime  （シートの見出しのまま）
     get_sheet（1枚ずつ）      … readtime  （すべて小文字）

   CMS のコードは `r.readTime` `r.festivalId` のように完全一致で読むので、
   経路が変わるだけで**値が黙って消える。**エラーも警告も出ない。

   2026-08-09、記事の festivalId がこの形で行方不明になった。
   §9-67 で公開を「1枚ずつ」に変えたところ、今度は readTime と
   metaDescription が読めなくなった。**片方を直すと片方が壊れる。**

   読む側を直すのが正しい。取り込んだ時点で正しい綴りの別名を足しておけば、
   以降のコードは1文字も変えずに済む。元のキーは残す（消すと、
   まだ知らない列を扱う箇所が壊れる）。AUDIT §9-69。 */
const SHEET_FIELD_NAMES = [
  // ARTICLES
  'title_en','excerpt_en','body_en','cardRatio','heroRatio','festivalId','festivalRole','artistIds','venueIds','readTime','updatedAt',
  'metaDescription','publishAt','ogImage','editorNotes','authorId',
  // FESTIVALS / VENUES / ARTISTS
  'name_en','desc_en','bio_en','location_ja','name_ja','ticketUrl','venueId','venueIds','instagramUrl',
  'subtype','hours','hours_en','charge','charge_en','features','name_kana','access','access_en','address_en','sound','gallery','metaDescription_en','galleryPosition','GALLERY_POSITION',
  // EDITIONS / LINEUPS（camelCase 消費箇所向け）
  'editionId','festivalId','artistId','actLabel','setType',
  /* EDITIONS / LINEUPS の**大文字名**。ここに無かったことが LINEUPS 増殖
     （§9-97）の根本原因。get_sheet は列名を小文字で返すが、
     loadEditionsFromSheet・sync 系・publish の EDITIONS 重複検査は
     r.EDITION_ID のように大文字で読む。別名が足されないため照合が全員分
     常に失敗し、全開催回が毎回「新規」扱い＝毎回末尾追記になっていた。
     §9-66 の EDITIONS 重複ガードも同じ理由で空振りしていた（8/17・8/23 再発）。 */
  'EDITION_ID','FESTIVAL_ID','EDITION','DATE_START','DATE_END','LOCATION','LOCATION_JA',
  'PREF','VENUE_ID','ADDRESS','LAT','LNG','TICKETURL','FLYER','STATUS',
  'ARTIST_ID','ACT_LABEL','SET_TYPE','STAGE','DAY','START','END','SORT','PROGRAM_ID','PROGRAM_LAYOUT','NAME','NAME_JA','SERIES','TYPE','DATE','DATE_END','ROOM','PLACE','TICKET','DESC','DESC_EN','URL','HIGHLIGHT',
  'BOOKING_AGENCY','BOOKING_URL','BOOKING_TERRITORY','BOOKING_ASIA_AGENCY','BOOKING_ASIA_URL','BOOKING_ASIA_TERRITORY','BOOKING_CHECKED',
];
/* 同じ列に複数の正しい綴り（editionId と EDITION_ID）があるため、配列で持つ。 */
const SHEET_FIELD_BY_NORM = (() => {
  const m = new Map();
  SHEET_FIELD_NAMES.forEach(f => {
    const k = f.toLowerCase().replace(/[^a-z0-9]/g,'');
    if(!m.has(k)) m.set(k, []);
    if(!m.get(k).includes(f)) m.get(k).push(f);
  });
  return m;
})();
/** 行に「正しい綴り」の別名を足す。元のキーはそのまま残す。 */
function canonicalizeRows(rows){
  if(!Array.isArray(rows)) return rows;
  return rows.map(r => {
    if(!r || typeof r !== 'object') return r;
    let out = r;
    for(const key of Object.keys(r)){
      const canons = SHEET_FIELD_BY_NORM.get(String(key).toLowerCase().replace(/[^a-z0-9]/g,'')) || [];
      for(const canon of canons){
        // 既に正しい綴りのキーがあるなら触らない（空文字で上書きしない）。
        if(canon !== key && r[canon] === undefined && (out === r || out[canon] === undefined)){
          if(out === r) out = {...r};
          out[canon] = r[key];
        }
      }
    }
    return out;
  });
}

/* ==============================================================
   PERFORMANCE — localStorage cache layer
   ============================================================== */
const SHEET_CACHE_TTL = 5 * 60 * 1000; // 5分
function readSheetCache(section){
  try {
    const raw = localStorage.getItem('sheet_cache_'+section);
    if(!raw) return null;
    const {ts, rows} = JSON.parse(raw);
    if(Date.now() - ts > SHEET_CACHE_TTL) return null;
    return rows;
  } catch(e) { return null; }
}
function writeSheetCache(section, rows){
  try { localStorage.setItem('sheet_cache_'+section, JSON.stringify({ts:Date.now(), rows})); }
  catch(e) { /* localStorage full */ }
}
function invalidateSheetCache(section){
  if(section) localStorage.removeItem('sheet_cache_'+section);
  else ['venue','festival','artist','event','article','author'].forEach(s=>localStorage.removeItem('sheet_cache_'+s));
}

function applyLoadedRows(section, rows, container){
  listCache[section] = rows;
  if(section==='festival') buildYearFilter(rows);
  if(section==='artist'){filterArtistList();return}
  if(section==='festival'){filterFestivalList();return}
  if(section==='venue'){filterVenueList();return}
  if(section==='event'){filterEventList();return}
  if(section==='article'){filterArticleList();return}
  if(section==='author'){filterAuthorList();return}
  renderList(section, rows);
}

function loadList(section, opts){
  opts = opts || {};
  const force = !!opts.force;
  const silent = !!opts.silent; // バックグラウンド先読み用
  const container = document.getElementById(section+'-list');

  // キャッシュチェック
  if(!force){
    const cached = readSheetCache(section);
    if(cached){
      if(container && !silent) applyLoadedRows(section, cached, container);
      else if(silent){ listCache[section] = cached; }
      // バックグラウンドで再取得（stale-while-revalidate）
      fetch(GAS_URL+'?action=get_sheet&sheet='+SHEET_MAP[section])
        .then(r=>r.json()).then(d=>{
          if(d.status==='ok'&&d.rows){
            d.rows = canonicalizeRows(d.rows);
            writeSheetCache(section, d.rows);
            // データに変更があれば再描画
            if(JSON.stringify(d.rows)!==JSON.stringify(cached) && container && container.offsetParent !== null){
              applyLoadedRows(section, d.rows, container);
            } else {
              listCache[section] = d.rows;
            }
          }
        }).catch(()=>{});
      return;
    }
  }

  if(container && !silent) container.innerHTML='<div class="data-list-loading">Loading<span class="spinner"></span></div>';
  fetch(GAS_URL+'?action=get_sheet&sheet='+SHEET_MAP[section])
    .then(r=>r.json()).then(d=>{
      if(d.status==='ok'&&d.rows){
        d.rows = canonicalizeRows(d.rows);
        writeSheetCache(section, d.rows);
        if(silent){ listCache[section] = d.rows; return; }
        applyLoadedRows(section, d.rows, container);
      }
      else if(container){container.innerHTML='<div class="data-list-empty">読み込みに失敗しました</div>';toast('読み込みに失敗しました','error')}
    }).catch(err=>{if(container && !silent){container.innerHTML='<div class="data-list-empty">エラー: '+err.message+'</div>';toast('読み込みに失敗しました','error')}});
}

/* 日付セルは ISO ("2026-07-24" / "2026-07-24/2026-07-26") と
   JS Date.toString() ("Sun Jul 26 2026 ...") が混在する。YYYY-MM に正規化する。 */
const MONTH_LABELS=['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'];
function ymOf(dateVal){
  const s=String(dateVal||'').trim();
  if(!s) return '';
  const head=s.split('/')[0].trim();
  const iso=head.match(/(\d{4})-(\d{2})/);
  if(iso) return iso[1]+'-'+iso[2];
  const normalized=fmtDate(head);
  if(/^\d{4}-\d{2}-\d{2}$/.test(normalized)) return normalized.slice(0,7);
  return '';
}

function buildYearFilter(rows){
  const yms=[...new Set(rows.map(r=>ymOf(r.date)).filter(Boolean))];
  const years=[...new Set(yms.map(v=>v.slice(0,4)))].sort().reverse();
  const c=document.getElementById('festival-year-filter');
  const label=t=>'<span style="font-family:var(--font-mono);font-size:.65rem;letter-spacing:1px;color:var(--text3);text-transform:uppercase">'+t+'</span>';
  c.innerHTML='';
  c.style.flexWrap='wrap';

  const yearRow=document.createElement('div');
  yearRow.style.cssText='display:flex;gap:6px;align-items:center;flex-wrap:wrap;width:100%';
  yearRow.innerHTML=label('Year:');
  const mkYear=(val,text)=>{
    const b=document.createElement('button');
    b.className='btn btn-sm'+(festivalYearFilter===val?' btn-accent':'');
    b.textContent=text; b.dataset.year=val;
    b.onclick=()=>{festivalYearFilter=val;filterFestivalList();highlightYearBtn()};
    yearRow.appendChild(b);
  };
  mkYear('ALL','ALL');
  years.forEach(y=>mkYear(y,y));
  c.appendChild(yearRow);

  // 月フィルタ。年が ALL のときは全年の同じ月を対象にする。
  const monthRow=document.createElement('div');
  monthRow.style.cssText='display:flex;gap:6px;align-items:center;flex-wrap:wrap;width:100%;margin-top:6px';
  monthRow.innerHTML=label('Month:');
  const available=new Set(yms.filter(v=>festivalYearFilter==='ALL'||v.startsWith(festivalYearFilter)).map(v=>v.slice(5,7)));
  const mkMonth=(val,text,enabled)=>{
    const b=document.createElement('button');
    b.className='btn btn-sm'+(festivalMonthFilter===val?' btn-accent':'');
    b.textContent=text; b.dataset.month=val;
    if(!enabled){ b.disabled=true; b.style.opacity='.3'; b.title='該当データなし'; }
    else b.onclick=()=>{festivalMonthFilter=val;filterFestivalList();highlightYearBtn()};
    monthRow.appendChild(b);
  };
  mkMonth('ALL','ALL',true);
  MONTH_LABELS.forEach((lbl,i)=>{
    const mm=String(i+1).padStart(2,'0');
    mkMonth(mm,lbl,available.has(mm));
  });
  c.appendChild(monthRow);
}

function highlightYearBtn(){
  document.querySelectorAll('#festival-year-filter .btn').forEach(b=>{
    const isActive=(b.dataset.year!==undefined&&b.dataset.year===festivalYearFilter)||
                   (b.dataset.month!==undefined&&b.dataset.month===festivalMonthFilter);
    b.classList.toggle('btn-accent',isActive);
  });
  // 年を切り替えると選択可能な月が変わるので、フィルタUIを組み直す。
  const rows=listCache.festival||[];
  if(rows.length) buildYearFilter(rows);
}

function filterByYear(rows){
  return rows.filter(r=>{
    const ym=ymOf(r.date);
    if(festivalYearFilter!=='ALL' && ym.slice(0,4)!==festivalYearFilter) return false;
    if(festivalMonthFilter!=='ALL' && ym.slice(5,7)!==festivalMonthFilter) return false;
    return true;
  });
}

function renderList(section, rows){
  const c=document.getElementById(section+'-list');
  if(!rows.length){c.innerHTML='<div class="data-list-empty">No data</div>';return}
  const cols = {
    venue:   [{k:'name',l:'Name'},{k:'city',l:'City'},{k:'type',l:'Type'},{k:'genre',l:'Genre'}],
    festival:[{k:'name',l:'Name'},{k:'date',l:'Date'},{k:'city',l:'City'},{k:'type',l:'Type'}],
    artist:  [{k:'name',l:'Name'},{k:'city',l:'City'},{k:'genre',l:'Genre'}],
    event:   [{k:'name',l:'Name'},{k:'date',l:'Date'},{k:'venue',l:'Venue'},{k:'city',l:'City'}],
    article: [{k:'title',l:'Title'},{k:'category',l:'Category'},{k:'date',l:'Date'},{k:'readTime',l:'Read Time'}],
    author:  [{k:'name',l:'Name'},{k:'id',l:'ID'},{k:'website',l:'Website'}],
  }[section];
  const showStatus = section !== 'author';
  const showThumb = ['article','artist','venue','festival'].includes(section);
  const ths=(showThumb?'<th style="width:64px"></th>':'')+(showStatus?'<th style="width:40px">📊</th><th style="width:90px">'+cmsFieldLabel_('Status')+'</th>':'')+cols.map(c=>'<th>'+cmsFieldLabel_(c.l)+'</th>').join('')+'<th></th>';
  const trs=rows.map(r=>{
    let prefix='';
    if(showThumb){
      // シートの生値は Drive 原本の拡張子（.jpeg/.jpg）のままのことがあるが、
      // 配信されるのは webp のみ。生値で <img src> にすると 404 になり ✕ が出る。
      // Publish 時と同じ webp() を通す（date 列に fmtDate() を通すのと同じ理由）。
      const img=webp(String(r.image||'').trim());
      prefix+= img
        ? '<td class="thumb-cell"><img class="list-thumb" src="'+esc(img)+'" loading="lazy" onerror="this.outerHTML=\'<span class=list-thumb-none>✕</span>\'"></td>'
        : '<td class="thumb-cell"><span class="list-thumb-none">—</span></td>';
    }
    if(showStatus){
      const status=String(r.status||'published').toLowerCase();
      const scheduledAt=status==='scheduled' ? normalizePublishAt(r.publishAt) : '';
      const scheduledLabel=scheduledAt ? ' 予約 '+scheduledAt.slice(5,16).replace('T',' ') : '';
      const statusBadge='<span class="status-pill status-'+esc(status)+'">'+esc(status)+esc(scheduledLabel)+'</span>';
      const comp=computeCompleteness(section, r);
      const compHtml=completenessBarHtml(comp.score);
      const noteIcon=r.editorNotes?' 📝':'';
      prefix+='<td>'+compHtml+'</td><td>'+statusBadge+noteIcon+'</td>';
    }
    // date 列は fmtDate() を通す。Sheets が日付と解釈できたセル（単日 "2025-09-07" 等）は
    // GAS の getValues() が Date オブジェクトを返すため、生値だと
    // "Sun Sep 07 2025 00:00:00 GMT+0900" と表示される。複数日 "A/B" は Sheets が
    // 日付と解釈できず文字列のまま来るので、一覧に2形式が混在していた。
    // 書き出し(buildFullDataJs)と編集フォームは既に fmtDate() 済みで、ここだけ漏れていた。
    const tds=cols.map(c=>'<td>'+esc(c.k==='date'?fmtDate(r[c.k]):r[c.k])+'</td>').join('');
    const nameVal=esc(r.name||r.title||r.id||'');
    // 楽観的挿入直後（GAS応答待ち）は行番号未確定なので操作ボタンを出さない
    const actions = r.__syncing
      ? '<td class="actions"><span style="font-family:var(--font-mono);font-size:.7rem;color:var(--text3)">⏳ 同期中…</span></td>'
      : '<td class="actions"><button class="btn btn-sm btn-blue" onclick="editRow(\''+section+'\','+r._row+')">'+cmsButtonLabel_('編集','Edit')+'</button>'+(cmsIsAdmin_()?'<button class="btn btn-sm btn-accent" onclick="confirmDelete(\''+section+'\','+r._row+',\''+nameVal.replace(/'/g,"\\'")+'\')">'+cmsButtonLabel_('削除','Delete')+'</button>':'')+'</td>';
    return '<tr'+(r.__syncing?' style="opacity:.55"':'')+'>'+prefix+tds+actions+'</tr>';
  }).join('');
  c.innerHTML='<table class="data-table"><thead><tr>'+ths+'</tr></thead><tbody>'+trs+'</tbody></table>';
}

/* ==============================================================
   AUTHOR LIST — SEARCH
   ============================================================== */
function filterAuthorList(){
  if(!listCache.author)return;
  const q=(document.getElementById('author-search')?.value||'').toLowerCase();
  let rows=listCache.author;
  if(q) rows=rows.filter(r=>String(r.name||'').toLowerCase().includes(q)||String(r.id||'').toLowerCase().includes(q));
  renderList('author', rows);
}

/* ==============================================================
   ARTIST LIST — SEARCH & SORT
   ============================================================== */
let artistSortKey='name', artistSortAsc=true;
function filterArtistList(){
  if(!listCache.artist)return;
  const q=(document.getElementById('artist-search')?.value||'').toLowerCase();
  let rows=listCache.artist;
  if(q) rows=rows.filter(r=>String(r.name||'').toLowerCase().includes(q)||String(r.id||'').toLowerCase().includes(q)||String(r.city||'').toLowerCase().includes(q)||String(r.genre||'').toLowerCase().includes(q));
  rows=sortRows(rows, artistSortKey, artistSortAsc, 'artist');
  renderList('artist', rows);
}
function sortArtistList(key){
  if(artistSortKey===key) artistSortAsc=!artistSortAsc;
  else { artistSortKey=key; artistSortAsc=true; }
  highlightSortBtn('artist', key, ['name','city','genre']);
  filterArtistList();
}
function sortRows(rows, key, asc, section){
  // 完成度ソート: スコアの低い（情報が欠けている）エントリを上に
  if(key==='__comp' && section){
    const scored = rows.map(r => ({r, s: computeCompleteness(section, r).score}));
    scored.sort((a,b) => asc ? a.s - b.s : b.s - a.s);
    return scored.map(x => x.r);
  }
  return [...rows].sort((a,b)=>{
    const va=String(a[key]||'').toLowerCase();
    const vb=String(b[key]||'').toLowerCase();
    return asc?va.localeCompare(vb):vb.localeCompare(va);
  });
}

/* ==============================================================
   GENERIC LIST FILTER & SORT helpers
   ============================================================== */
function applyListFilter(section, searchKeys, sortKey, sortAsc, sortGroup, preFilterFn){
  if(!listCache[section]) return;
  const q=(document.getElementById(section+'-search')?.value||'').toLowerCase();
  let rows=listCache[section];
  if(preFilterFn) rows=preFilterFn(rows);
  if(q) rows=rows.filter(r=>searchKeys.some(k=>String(r[k]||'').toLowerCase().includes(q)));
  rows=sortRows(rows, sortKey, sortAsc, section);
  renderList(section, rows);
}
function highlightSortBtn(section, key, group){
  document.querySelectorAll('#'+section+'-tab-list .btn-sm').forEach(b=>{
    const t=b.textContent.toLowerCase();
    const isComp=t.includes('未完成');
    if(t===key || (key==='__comp' && isComp)) b.className='btn btn-sm btn-accent';
    else if(group.includes(t) || isComp) b.className='btn btn-sm';
  });
}

/* ==============================================================
   VENUE LIST — SEARCH & SORT
   ============================================================== */
let venueSortKey='name', venueSortAsc=true;
function filterVenueList(){
  applyListFilter('venue', ['name','id','city','area','type','genre'], venueSortKey, venueSortAsc);
}
function sortVenueList(key){
  if(venueSortKey===key) venueSortAsc=!venueSortAsc;
  else { venueSortKey=key; venueSortAsc=true; }
  highlightSortBtn('venue', key, ['name','city','type']);
  filterVenueList();
}

/* ==============================================================
   EVENT LIST — SEARCH & SORT
   ============================================================== */
let eventSortKey='date', eventSortAsc=false;
function filterEventList(){
  if(!listCache.event)return;
  const q=(document.getElementById('event-search')?.value||'').toLowerCase();
  let rows=listCache.event;
  if(q) rows=rows.filter(r=>
    String(r.name||'').toLowerCase().includes(q) ||
    String(r.venue||'').toLowerCase().includes(q) ||
    String(r.city||'').toLowerCase().includes(q) ||
    String(r.lineup||'').toLowerCase().includes(q) ||
    String(r.date||'').includes(q)
  );
  if(eventView==='calendar'){ renderCalendar('event', rows); return; }
  rows=sortRows(rows, eventSortKey, eventSortAsc, 'event');
  renderList('event', rows);
}
function sortEventList(key){
  if(eventSortKey===key) eventSortAsc=!eventSortAsc;
  else { eventSortKey=key; eventSortAsc=(key!=='date'); }
  highlightSortBtn('event', key, ['name','date','venue']);
  filterEventList();
}

/* ==============================================================
   ARTICLE LIST — SEARCH & SORT
   ============================================================== */
let articleSortKey='date', articleSortAsc=false;
function filterArticleList(){
  applyListFilter('article', ['title','id','category','excerpt'], articleSortKey, articleSortAsc);
}
function sortArticleList(key){
  if(articleSortKey===key) articleSortAsc=!articleSortAsc;
  else { articleSortKey=key; articleSortAsc=(key!=='date'); }
  highlightSortBtn('article', key, ['title','date','category']);
  filterArticleList();
}

/* ==============================================================
   FESTIVAL LIST — SEARCH & SORT
   ============================================================== */
let festivalSortKey='date', festivalSortAsc=false;
function filterFestivalList(){
  if(!listCache.festival)return;
  const q=(document.getElementById('festival-search')?.value||'').toLowerCase();
  let rows=filterByYear(listCache.festival);
  if(q) rows=rows.filter(r=>
    String(r.name||'').toLowerCase().includes(q) ||
    String(r.id||'').toLowerCase().includes(q) ||
    String(r.city||'').toLowerCase().includes(q) ||
    String(r.location||'').toLowerCase().includes(q) ||
    String(r.location_ja||'').toLowerCase().includes(q) ||
    String(r.genre||'').toLowerCase().includes(q) ||
    String(r.lineup||'').toLowerCase().includes(q) ||
    String(r.date||'').includes(q)
  );
  if(festivalView==='calendar'){ renderCalendar('festival', rows); return; }
  rows=sortRows(rows, festivalSortKey, festivalSortAsc, 'festival');
  renderList('festival', rows);
}
function sortFestivalList(key){
  if(festivalSortKey===key) festivalSortAsc=!festivalSortAsc;
  else { festivalSortKey=key; festivalSortAsc=(key!=='date'); }
  document.querySelectorAll('#festival-tab-list .btn-sm').forEach(b=>{
    const t=b.textContent.toLowerCase();
    if(t===key) b.className='btn btn-sm btn-accent';
    else if(['name','city','date'].includes(t)) b.className='btn btn-sm';
  });
  filterFestivalList();
}

/* ==============================================================
   EDIT ROW
   ============================================================== */
function editRow(section, rowNum){
  const row=listCache[section].find(r=>r._row===rowNum);
  if(!row)return toast('行が見つかりません','error');
  const loadSequence=++editLoadSequence;
  editState[section]={...row};
  clearFormDirty();
  recordRecentItem(section, row, rowNum);

  if(section==='venue'){
    document.querySelectorAll('#preview-v-image,#preview-v-gallery-2,#preview-v-gallery-3').forEach(p=>{p.style.display='none';p.innerHTML='';});
    setVal('v-id',row.id); setVal('v-name',row.name); setVal('v-city',row.city);
    setVal('v-area',row.area); setVal('v-type',row.type||'club'); setVal('v-subtype',row.subtype);
    setVal('v-hours',row.hours); setVal('v-charge',row.charge); setVal('v-charge_en',row.charge_en);
    setVal('v-name_kana',row.name_kana); setVal('v-access',row.access);
    setVal('v-access_en',row.access_en); setVal('v-hours_en',row.hours_en);
    setVal('v-image',row.image); setVal('v-capacity',row.capacity);
    setVal('v-url',row.url); setVal('v-address',row.address); setVal('v-address_en',row.address_en);
    setVal('v-lat',row.lat); setVal('v-lng',row.lng); setVal('v-metaDescription_en',row.metaDescription_en);
    setVal('v-instagram',row.instagram); setVal('v-desc',row.desc);
    setGalleryValue(row.gallery ?? row.GALLERY ?? '', row.galleryPosition ?? row.GALLERY_POSITION ?? '');
    setSoundGalleryAvailability('venue', true);
    setVal('v-imagePosition',row.imagePosition || '');
    setSelectedGenres('v-genre',parseGenreValues(row.genre));
    setSelectedFeatures('v-features',String(row.features||'').split(/[;,]/));
    updateVenueSubtypeVisibility();
    updateLocationMap('v');
    syncImagePos('v');
    GALLERY_SLOTS.forEach(slot=>syncGalleryPosition(slot));
    if(row.image) showCurrentImage('preview-v-image',row.image,"clearImageField('v',{section:'venue'})");
  }
  else if(section==='festival'){
    document.querySelectorAll('#preview-f-image,#preview-f-flyer').forEach(p=>{p.style.display='none';p.innerHTML='';});
    setVal('f-id',row.id); setVal('f-type',row.type||'festival');
    setVal('f-name',row.name); setVal('f-city',row.city);
    setVal('f-name_ja',row.name_ja);
    setVal('f-country',row.country || row.COUNTRY || '');
    setVal('f-location',row.location); setVal('f-url',row.url);
    setVal('f-location_ja',row.location_ja);
    setVal('f-sound',row.sound ?? row.SOUND ?? '');
    setSoundGalleryAvailability('festival', true);
    setVal('f-ticketUrl',row.ticketUrl); setVal('f-instagram',row.instagram); setVal('f-address',row.address);
    setVal('f-lat',row.lat); setVal('f-lng',row.lng);
    setVal('f-image',row.image); setVal('f-flyer',row.flyer);
    setVal('f-heroGradient',row.heroGradient); setVal('f-desc',row.desc);
    setVal('f-imagePosition',row.imagePosition || '');
    const dates=fmtDate(row.date||'').split('/');  // date型/Date.toString混在を YYYY-MM-DD に正規化（input[type=date]が空になるのを防ぐ）
    setVal('f-dateStart',dates[0]); setVal('f-dateEnd',dates[1]);
    setSelectedGenres('f-genre',parseGenreValues(row.genre));
    lineups.f=(row.lineup||'').split(',').map(s=>s.trim()).filter(Boolean);
    renderLineupTags('f');
    // EDITIONS（シートにはJSON文字列で保存されている）
    editions.length=0;
    editionsProvisionalSnapshot = new Map();
    selectedEditionIndex=0;
    if(row.editions){
      try{
        const eds=typeof row.editions==='string'?JSON.parse(row.editions):row.editions;
        if(Array.isArray(eds)) eds.forEach(ed=>editions.push({
          year:ed.editionKey||ed.year||ed.EDITION||'', edition:ed.edition||'', date:fmtDate(ed.date||''),
          location:ed.location||ed.LOCATION||'', location_ja:ed.location_ja||ed.LOCATION_JA||'',
          address:ed.address||ed.ADDRESS||'', lat:ed.lat||ed.LAT||'', lng:ed.lng||ed.LNG||'',
          ticketUrl:ed.ticketUrl||ed.TICKETURL||'', flyer:ed.flyer||ed.FLYER||'',
          status:ed.status||ed.STATUS||'announced', lineup:Array.isArray(ed.lineup)?ed.lineup:[]
        }));
      }catch(e){console.warn('editions parse failed',e);}
    }
    if(!editions.length){
      const currentYear=(String(row.date||'').match(/(20\d{2})/)||[])[1]||fmtDate(new Date()).slice(0,4);
      editions.push({year:currentYear,edition:'',date:fmtDate(row.date||''),location:row.location||'',location_ja:row.location_ja||'',address:row.address||'',lat:row.lat||'',lng:row.lng||'',ticketUrl:row.ticketUrl||'',flyer:row.flyer||'',status:row.status||'announced',lineup:(row.lineup||'').split(',').map(s=>s.trim()).filter(Boolean)});
    }
    editionsProvisionalSnapshot = new Map(editions.map(ed => [
      String(ed.year || ''), JSON.parse(JSON.stringify(ed))
    ]));
    renderEditions();
    editionsLoadingPromise=loadEditionsFromSheet(row.id).finally(()=>{editionsLoadingPromise=null;});
    document.getElementById('lineup-fetch-status').style.display='none';
    document.getElementById('bulk-lineup-wrap').style.display='none';
    document.getElementById('gradient-preview').style.display='none';
    if(row.heroGradient) updateGradientPreview(row.heroGradient);
    updateLocationMap('f');
    syncImagePos('f');
    if(row.image) showCurrentImage('preview-f-image',row.image,"clearImageField('f',{section:'festival',pathId:'f-image',previewId:'preview-f-image'})");
    if(row.flyer) showCurrentImage('preview-f-flyer',row.flyer,"clearImageField('f',{section:'festival',pathId:'f-flyer',previewId:'preview-f-flyer'})");
    setFestivalDateEditingMode(true);
  }
  else if(section==='artist'){
    document.querySelectorAll('#preview-a-image').forEach(p=>{p.style.display='none';p.innerHTML='';});
    setVal('a-id',row.id); setVal('a-name',row.name); setVal('a-city',row.city);
    setVal('a-country',row.country); setVal('a-genre',row.genre);
    setVal('a-image',row.image); setVal('a-bio',row.bio);
    setVal('a-imagePosition',row.imagePosition || '');
    setVal('a-instagram',row.instagram); setVal('a-soundcloud',row.soundcloud);
    setVal('a-bandcamp',row.bandcamp); setVal('a-website',row.website);
    setVal('a-bookingAgency',row.BOOKING_AGENCY ?? row.booking_agency ?? '');
    setVal('a-bookingUrl',row.BOOKING_URL ?? row.booking_url ?? '');
    setVal('a-bookingTerritory',row.BOOKING_TERRITORY ?? row.booking_territory ?? '');
    setVal('a-bookingAsiaAgency',row.BOOKING_ASIA_AGENCY ?? row.booking_asia_agency ?? '');
    setVal('a-bookingAsiaUrl',row.BOOKING_ASIA_URL ?? row.booking_asia_url ?? '');
    setVal('a-bookingAsiaTerritory',row.BOOKING_ASIA_TERRITORY ?? row.booking_asia_territory ?? '');
    setVal('a-bookingChecked',bookingCheckedMonth(row.BOOKING_CHECKED ?? row.booking_checked ?? ''));
    entityPickerSetValue('artistVenue', row.venueIds || row.venueids || '');
    if(typeof syncArtistImagePos==='function') syncArtistImagePos();
    if(row.image) showCurrentImage('preview-a-image',row.image,"clearImageField('a',{section:'artist'})");
  }
  else if(section==='event'){
    setVal('e-name',row.name); setVal('e-date',fmtDate(row.date));
    setVal('e-venue',row.venue); setVal('e-city',row.city);
    setVal('e-time',row.time); setVal('e-desc',row.desc);
    setVal('e-link',row.link);
    lineups.e=(row.lineup||'').split(',').map(s=>s.trim()).filter(Boolean);
    renderLineupTags('e');
  }
  else if(section==='article'){
    document.querySelectorAll('#preview-ar-image').forEach(p=>{p.style.display='none';p.innerHTML='';});
    setVal('ar-id',row.id); setVal('ar-title',row.title);
    /* シートの列は UPDATED_AT。GAS は小文字化した updated_at で返し、
       camelCase 版（updatedAt）は作らない（2026-09-14 実測）。
       data.js の中では updatedAt に統一する。 */
    setVal('ar-category',row.category||'REPORT'); setVal('ar-date',fmtDate(row.date)); setVal('ar-updatedAt',fmtDate(row.updated_at || row.updatedAt));
    setVal('ar-cardRatio',row.cardRatio||''); setVal('ar-heroRatio',row.heroRatio||'');
    festPickerSetValue(row.festivalId || '', row.festivalRole === 'related' ? 'related' : 'main');
    entityPickerSetValue('artist', row.artistIds || row.artistids || '');
    entityPickerSetValue('venue', row.venueIds || row.venueids || '');
    setVal('ar-title_en',row.title_en||''); setVal('ar-excerpt_en',row.excerpt_en||''); setVal('ar-body_en',row.body_en||''); renderEnglishBodyAltEditor();
    setVal('ar-author',row.author||'TECHNO JAPAN 編集部');
    setVal('ar-image',row.image); setVal('ar-readTime',row.readTime);
    setVal('ar-views',row.views); setVal('ar-featured',String(row.featured==='true'||row.featured===true));
    setVal('ar-status',row.status||'published');
    setVal('ar-excerpt',row.excerpt);
    setArticleBody(row.body || '');
    setVal('ar-tags',Array.isArray(row.tags)?row.tags.join(', '):(row.tags||''));
    // 既存編集時は ID/readTime の自動上書きを抑制
    document.getElementById('ar-id').dataset.userEdited = '1';
    document.getElementById('ar-readTime').dataset.userEdited = row.readTime ? '1' : '';
    if(row.image) showCurrentImage('preview-ar-image',row.image,"clearImageField('ar',{section:'article'})");
  }
  else if(section==='author'){
    setVal('au-id',row.id); setVal('au-name',row.name); setVal('au-bio',row.bio);
    setVal('au-image',row.image); setVal('au-instagram',row.instagram);
    setVal('au-twitter',row.twitter); setVal('au-website',row.website);
  }

  // Publishing fields をセット（author以外）
  if(section !== 'author') setPubFields(section, row);

  document.getElementById(section+'-edit-name').textContent=row.name||row.title||row.id||'';
  document.getElementById(section+'-edit-banner').classList.add('show');
  try { showEditConflictBackup_(section, row); }
  catch(e) { console.warn('[CMS edit backup notice]', e); }
  setEditSaveChecking_(section,false);
  document.getElementById(section+'-btn-new').style.display='none';
  switchTab(section,'form',{fromEdit:true});
  document.querySelector('.main').scrollTo(0,0);
  checkEditFreshness_(section,{...row},loadSequence);
}

async function checkEditFreshness_(section,openedRow,loadSequence){
  let latest;
  try { latest=await editLatestRow_(section,openedRow._row); } catch(e) { return; }
  if(loadSequence!==editLoadSequence || !editState[section] || String(editState[section]._row)!==String(openedRow._row)) return;
  const identityField=bulkRowIdentityField(openedRow,latest||{});
  if(!latest || !identityField || editValue_(openedRow[identityField])!==editValue_(latest[identityField])) return;
  if(isOwnRecentEditSave_(section,openedRow,latest)) return;
  const changed=diffEditRows(openedRow,latest);
  const old=document.getElementById(section+'-edit-stale-banner'); if(old) old.remove();
  if(!changed.length) return;
  const banner=document.getElementById(section+'-edit-banner'); if(!banner) return;
  const by=String(latest.lastEditedBy||'').trim(); const date=latest.lastEditedAt?new Date(latest.lastEditedAt):null;
  const time=date&&!Number.isNaN(date.getTime())?date.toLocaleTimeString('ja-JP',{timeZone:'Asia/Tokyo',hour:'2-digit',minute:'2-digit',hour12:false}):'日時不明';
  const note=document.createElement('span'); note.id=section+'-edit-stale-banner'; note.className='edit-stale-note';
  note.append('この項目は '+(by&&by!=='editor'?by:'不明')+' が '+time+' に更新しています。表示が古い可能性があります。');
  const button=document.createElement('button'); button.type='button'; button.className='btn btn-sm'; button.textContent='最新を読み込む';
  button.onclick=()=>{
    if(formDirty){ const editBackup={form:captureEditFormBackup_(section),rich:captureRichEditBackup_(section)}; saveEditConflictBackup_(section,openedRow,{...openedRow,...editBackup.form},editBackup); }
    listCache[section]=(listCache[section]||[]).map(row=>String(row._row)===String(latest._row)?latest:row);
    writeSheetCache(section,listCache[section]);
    note.remove(); toast(formDirty?'入力内容を控えました':'最新の状態を読み込みました','info'); editRow(section,latest._row);
  };
  note.append(button); banner.insertBefore(note,banner.firstChild);
}

/* ==============================================================
   SAVE EDIT
   ============================================================== */
function editDiffKey_(key){
  const k=String(key||'');
  return !!k && !k.startsWith('_') && !/^(action|sheet|row|lasteditedat|lasteditedby)$/i.test(k);
}
const recentCmsSaves = new Map();
function editSaveMarkerKey_(section,row,record){
  const source=record&&typeof record==='object'?record:{};
  const identityField=bulkRowIdentityField(source,source)||'id';
  const identity=source[identityField] ?? '';
  return String(source.sheet||SHEET_MAP[section]||section)+':'+String(row??source.row??'')+':'+String(identity);
}
function rememberEditSave_(section,payload){
  if(!payload || payload.lastEditedAt===undefined) return;
  recentCmsSaves.set(editSaveMarkerKey_(section,payload.row,payload),String(payload.lastEditedAt));
}
function isOwnRecentEditSave_(section,state,latest){
  if(!latest || latest.lastEditedAt===undefined) return false;
  const key=editSaveMarkerKey_(section,latest._row,state);
  return recentCmsSaves.get(key)===String(latest.lastEditedAt);
}
function editValue_(value){ return String(value ?? '').trim(); }
function diffEditRows(base, latest){
  const a=base&&typeof base==='object'?base:{};
  const b=latest&&typeof latest==='object'?latest:{};
  const keys=new Map();
  [...Object.keys(a),...Object.keys(b)].forEach(key=>{
    if(!editDiffKey_(key)) return;
    const norm=String(key).toLowerCase();
    if(!keys.has(norm)) keys.set(norm,key);
  });
  const changed=[];
  for(const [norm,key] of keys){
    const ak=Object.keys(a).find(k=>String(k).toLowerCase()===norm);
    const bk=Object.keys(b).find(k=>String(k).toLowerCase()===norm);
    if(editValue_(ak===undefined?'':a[ak])!==editValue_(bk===undefined?'':b[bk])) changed.push(bk||ak||key);
  }
  return changed;
}
function editDiffSet_(keys){ return new Set((keys||[]).map(k=>String(k).toLowerCase())); }
function editConflictValue_(value){
  const plain=String(value ?? '').replace(/<[^>]*>/g,'').replace(/\s+/g,' ').trim();
  if(!plain) return '（空欄）';
  return plain.length>40 ? plain.slice(0,40)+'…' : plain;
}
function editFieldLabel_(section,key){
  const known={id:'ID',name:'名前',title:'タイトル',excerpt:'概要',body:'本文',desc:'紹介文',bio:'プロフィール',genre:'ジャンル',date:'日付',status:'公開状態',image:'画像',editions:'開催回',lineup:'出演者',author:'著者',city:'市区町村',location:'会場',url:'URL',editorNotes:'編集メモ'};
  const id=section==='venue'?'v-':section==='festival'?'f-':section==='artist'?'a-':section==='event'?'e-':section==='article'?'ar-':'au-';
  const norm=String(key).toLowerCase();
  if(known[norm]) return known[norm];
  const candidates=[...document.querySelectorAll('#form-'+section+' label')];
  for(const label of candidates){
    const control=label.querySelector('input,textarea,select');
    if(control && control.id.toLowerCase().startsWith(id) && control.id.toLowerCase().slice(id.length)===norm) return label.textContent.trim();
  }
  const aliases={updated_at:'更新日時',updatedAt:'更新日時',publishAt:'公開日時',editorNotes:'編集メモ',desc_en:'説明（英語）',bio_en:'プロフィール（英語）'};
  return aliases[key] || aliases[norm] || known[norm] || String(key);
}
function editConflictBackupKey_(section,state){
  const identity=bulkRowIdentityField(state,state)||'row';
  const value=state?.[identity] ?? state?._row ?? '';
  return 'tj_cms_conflict_backup:'+section+':'+String(value);
}
function captureRichEditBackup_(section){
  const out={};
  document.querySelectorAll('#form-'+section+' .ql-editor').forEach(editor=>{
    const host=editor.closest('[id]');
    if(host?.id) out[host.id]=editor.innerHTML;
  });
  return out;
}
function saveEditConflictBackup_(section,state,payload,snapshot){
  try {
    const form=snapshot?.form || captureEditFormBackup_(section);
    const rich=snapshot?.rich || captureRichEditBackup_(section);
    localStorage.setItem(editConflictBackupKey_(section,state),JSON.stringify({
      v:2, savedAt:new Date().toISOString(), section,
      form:{...form}, rich:{...rich}, payload
    }));
  } catch(e) {}
}
function clearEditConflictBackup_(section,state){
  try { localStorage.removeItem(editConflictBackupKey_(section,state)); } catch(e) {}
}
function readEditConflictBackup_(section,state){
  const key=editConflictBackupKey_(section,state);
  let backup;
  try { backup=JSON.parse(localStorage.getItem(key)||'null'); } catch(e) { backup=null; }
  if(!backup) return null;
  if(backup.v===2){
    const age=Date.now()-Date.parse(backup.savedAt||'');
    if(!Number.isFinite(age) || age>7*24*60*60*1000){ try{localStorage.removeItem(key);}catch(e){}; return null; }
    return backup;
  }
  // 旧形式はフォーム要素IDと一致する値だけを復元対象にする。
  const form={};
  const formRoot=document.querySelector('#form-'+section);
  Object.keys(backup).forEach(id=>{
    const el=formRoot?.querySelector('#'+CSS.escape(id));
    if(el) form[id]=backup[id];
  });
  return Object.keys(form).length ? {v:1,form,rich:{}} : null;
}
function removeEditConflictNotice_(section){
  const n=document.getElementById(section+'-edit-backup-note');
  if(n && typeof n.remove==='function') n.remove();
  else if(n && n.parentNode && typeof n.parentNode.removeChild==='function') n.parentNode.removeChild(n);
}
function restoreEditConflictBackup_(section,state,backup){
  const form=backup?.form||{};
  const formRoot=document.querySelector('#form-'+section);
  const excludedIds = new Set([
    'ar-body-source', 'ar-body', 'ar-body-editor', 'instagram-caption'
  ]);
  const pickerIds = section === 'article'
    ? new Set(['ar-festivalId', 'ar-festivalRole', 'ar-artistIds', 'ar-venueIds'])
    : section === 'artist'
      ? new Set(['a-venueIds'])
      : new Set();
  Object.keys(form).forEach(id=>{
    const el=formRoot?.querySelector('#'+CSS.escape(id));
    if(!el) return;
    if (excludedIds.has(id) || pickerIds.has(id)
      || /-search$/.test(id) || /-bulk-input$/.test(id)
      || id.startsWith('news-flash-') || el.type === 'file' || el.disabled) return;
    if(el.type==='checkbox') el.checked=!!form[id];
    else setVal(id, form[id]);
  });
  if (section === 'article') {
    festPickerSetValue(form['ar-festivalId'] || '', form['ar-festivalRole'] || '');
    entityPickerSetValue('artist', form['ar-artistIds'] || '');
    entityPickerSetValue('venue', form['ar-venueIds'] || '');
    const rich=backup?.rich||{};
    const body=Object.prototype.hasOwnProperty.call(rich,'ar-body-editor')
      ? rich['ar-body-editor'] : form['ar-body'];
    setArticleBody(body || '');
  } else if (section === 'artist') {
    entityPickerSetValue('artistVenue', form['a-venueIds'] || '');
  }
  markFormDirty();
  if (section === 'article') renderEnglishBodyAltEditor();
  const note=document.getElementById(section+'-edit-backup-note');
  if(note){ note.textContent='控えを戻しました。内容を確かめてから「変更を保存」を押してください'; }
}
function showEditConflictBackup_(section,state){
  removeEditConflictNotice_(section);
  const backup=readEditConflictBackup_(section,state);
  if(!backup) return;
  const banner=document.getElementById(section+'-edit-banner');
  if(!banner) return;
  const note=document.createElement('span'); note.id=section+'-edit-backup-note'; note.className='edit-backup-note';
  const time=backup.savedAt ? new Date(backup.savedAt).toLocaleTimeString('ja-JP',{timeZone:'Asia/Tokyo',hour:'2-digit',minute:'2-digit',hour12:false}) : '時刻不明';
  note.append('保存されなかった入力の控えがあります（'+time+'）');
  const restore=document.createElement('button'); restore.type='button'; restore.className='btn btn-sm btn-yellow'; restore.textContent='控えを戻す';
  restore.onclick=()=>restoreEditConflictBackup_(section,state,backup);
  const discard=document.createElement('button'); discard.type='button'; discard.className='btn btn-sm'; discard.textContent='控えを捨てる';
  discard.onclick=()=>{clearEditConflictBackup_(section,state); removeEditConflictNotice_(section);};
  note.append(restore,discard); banner.insertBefore(note,banner.firstChild);
}
function captureEditFormBackup_(section){
  const out={};
  document.querySelectorAll('#form-'+section+' input, #form-'+section+' textarea, #form-'+section+' select').forEach(el=>{
    if(!el.id || el.disabled) return;
    out[el.id]=el.type==='checkbox'?el.checked:el.value;
  });
  return out;
}
function setEditSaveChecking_(section,checking){
  const banner=document.getElementById(section+'-edit-banner');
  if(!banner) return;
  const buttons=typeof banner.querySelectorAll==='function' ? banner.querySelectorAll('button') : [];
  buttons.forEach(button=>{
    if(!button.matches('.btn-preview') && !button.matches('.btn-edit-cancel') && !String(button.getAttribute?.('onclick')||'').includes('cancelEdit(')) button.disabled=checking;
  });
  let status=typeof banner.querySelector==='function' ? banner.querySelector('.edit-checking-status') : null;
  if(checking){
    if(!status && typeof document.createElement==='function' && typeof banner.appendChild==='function'){status=document.createElement('span');status.className='edit-checking-status';banner.appendChild(status);}
    if(status) status.textContent='最新の状態を確認中…';
  } else if(status) status.remove();
}
function editLatestRow_(section, rowNum){
  return fetch(GAS_URL+'?action=get_sheet&sheet='+SHEET_MAP[section])
    .then(r=>r.json()).then(d=>{
      if(d.status!=='ok'||!Array.isArray(d.rows)) throw new Error('latest rows unavailable');
      const rows=canonicalizeRows(d.rows);
      return rows.find(row=>String(row._row)===String(rowNum)) || null;
    });
}
function renderEditConflict_(section,state,payload,latest,theirs,mine,overlap,ctx){
  const old=document.getElementById('cms-edit-conflict-panel'); if(old) old.remove();
  const panel=document.createElement('div'); panel.id='cms-edit-conflict-panel'; panel.className='cms-edit-conflict-panel';
  const by=String(latest.lastEditedBy||'').trim();
  const at=latest.lastEditedAt ? new Date(latest.lastEditedAt) : null;
  const when=at&&!Number.isNaN(at.getTime()) ? at.toLocaleString('ja-JP',{timeZone:'Asia/Tokyo',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).replace(/-/g,'/') : '日時不明';
  const overlapSet=editDiffSet_(overlap);
  panel.innerHTML='<h3>ほかの人がこの項目を先に保存しています</h3>'+
    '<p>編集者: '+esc(by&&by!=='editor'?by:'不明')+' / '+esc(when)+'</p>'+
    '<div class="cms-edit-conflict-fields"></div><div class="cms-edit-conflict-actions"></div><div class="cms-edit-conflict-confirm"></div>';
  const fields=panel.querySelector('.cms-edit-conflict-fields');
  const list=document.createElement('ul');
  theirs.forEach(key=>{
    const actual=Object.keys(latest).find(k=>k.toLowerCase()===String(key).toLowerCase());
    const item=document.createElement('li');
    const label=document.createElement('span'); label.textContent=editFieldLabel_(section,key);
    const value=document.createElement('span'); value.className='cms-edit-conflict-value'; value.textContent=' → '+editConflictValue_(actual===undefined?'':latest[actual]);
    item.append(label,value);
    if(overlapSet.has(String(key).toLowerCase())){ const mark=document.createElement('strong'); mark.textContent=' あなたも変更'; item.append(mark); }
    list.appendChild(item);
  });
  fields.appendChild(list);
  const actions=panel.querySelector('.cms-edit-conflict-actions');
  const confirmBox=panel.querySelector('.cms-edit-conflict-confirm');
  const close=()=>panel.remove();
  const commit=(nextPayload)=>{panel.remove(); setEditSaveChecking_(section,false); commitEdit(section,nextPayload,ctx);};
  if(!overlap.length){
    const keep=document.createElement('button'); keep.className='btn btn-sm btn-accent'; keep.textContent='相手の変更を残して保存';
    keep.onclick=()=>{const merged={...payload}; const patch={}; theirs.forEach(key=>{const actual=Object.keys(latest).find(k=>k.toLowerCase()===String(key).toLowerCase()); if(actual) patch[actual]=latest[actual];}); bulkPatchPayload(merged,patch); merged.lastEditedAt=payload.lastEditedAt; merged.lastEditedBy=payload.lastEditedBy; commit(merged);};
    actions.appendChild(keep);
  }
  const overwrite=document.createElement('button'); overwrite.className='btn btn-sm btn-yellow'; overwrite.textContent='自分の内容で上書き保存';
  overwrite.onclick=()=>{
    if(!confirmBox.textContent){confirmBox.textContent='次の項目は相手の変更が消えます: '+overlap.concat(theirs.filter(k=>!overlapSet.has(String(k).toLowerCase()))).map(k=>editFieldLabel_(section,k)).join('、');}
    else { payload.__force=true; commit(payload); }
  };
  const reload=document.createElement('button'); reload.className='btn btn-sm'; reload.textContent='保存をやめて最新を読み込む';
  reload.onclick=()=>{saveEditConflictBackup_(section,state,payload,ctx?.editBackup); listCache[section]=(listCache[section]||[]).map(row=>String(row._row)===String(latest._row)?latest:row); writeSheetCache(section,listCache[section]); close(); toast('入力内容を控えました','info'); editRow(section,latest._row);};
  const cancel=document.createElement('button'); cancel.className='btn btn-sm'; cancel.textContent='閉じる'; cancel.onclick=close;
  actions.append(overwrite,reload,cancel); document.body.appendChild(panel);
}
async function checkEditConflict(section,state,payload,ctx){
  let latest;
  try { latest=await editLatestRow_(section,state._row); }
  catch(e){ setEditSaveChecking_(section,false); toast('最新の状態を確認できませんでした。通信を確かめてもう一度保存してください','error'); return false; }
  const identityField=bulkRowIdentityField(state,latest||{});
  if(!latest || !identityField || editValue_(state[identityField])!==editValue_(latest[identityField])){
    setEditSaveChecking_(section,false);
    saveEditConflictBackup_(section,state,payload,ctx?.editBackup);
    aiFail('保存を停止しました','この項目の行の位置が変わりました（ほかの人が行を追加・削除した可能性があります）。入力内容は控えてあります。一覧を再読み込みして同じ項目を開くと「控えを戻す」で戻せます。');
    return false;
  }
  payload.__expect={idField:identityField,idValue:latest[identityField],lastEditedAt:latest.lastEditedAt??''};
  ctx.latest=latest;
  if(isOwnRecentEditSave_(section,state,latest)){ commitEdit(section,payload,ctx); return true; }
  const theirs=diffEditRows(state,latest);
  if(!theirs.length){ commitEdit(section,payload,ctx); return true; }
  const mine=diffEditRows(state,payload);
  const overlap=theirs.filter(key=>editDiffSet_(mine).has(String(key).toLowerCase()));
  if(section==='festival' && theirs.some(key=>String(key).toLowerCase()==='editions') && !overlap.some(key=>String(key).toLowerCase()==='editions')) overlap.push(theirs.find(key=>String(key).toLowerCase()==='editions'));
  renderEditConflict_(section,state,payload,latest,theirs,mine,overlap,ctx);
  setEditSaveChecking_(section,false);
  return false;
}
function gasWriteSucceeded(result){
  return !!result && (result.status==='ok' || result.status==='success' || result.success===true);
}
function queueGasWrite(requests, payload, label, kind='lineup'){
  requests.push({payload, label, kind});
}
async function runGasWrites(requests){
  const failed=[];
  for(const request of requests){
    let result=null;
    for(let attempt=0;attempt<2;attempt++){
      try{
        const response=await fetch(GAS_URL,{method:'POST',body:JSON.stringify(request.payload)});
        result=await response.json();
      }catch(_){ result=null; }
      if(gasWriteSucceeded(result)) break;
    }
    if(!gasWriteSucceeded(result)) failed.push(request);
  }
  if(failed.length){
    const lineupFailed=failed.filter(request=>request.kind==='lineup');
    const editionFailed=failed.length-lineupFailed.length;
    const names=lineupFailed.map(request=>request.label).filter(Boolean).join('、');
    const message=lineupFailed.length
      ? lineupFailed.length+'件の出演者を保存できませんでした'+(names?': '+names:'')
      : editionFailed+'件の開催回を保存できませんでした';
    aiFail('開催回の保存', message);
    throw new Error(message);
  }
}
/* FESTIVALS.EDITIONS は控えなので、画面内のシート作業台帳を保存しない。
   _row / _editionId は同じ editions 配列を使う EDITIONS同期の照合に必要なため
   残すが、_sheetRow / _lineupRows は正データではなくサイズも大きいので除外する。
   元の配列は画面と後続のEDITIONS/LINEUPS同期で使うため変更しない。 */
function festivalEditionsForSave(sourceEditions=editions){
  return (sourceEditions||[]).filter(e=>e&&e.year).map(e=>{
    const copy={...e};
    copy.lineup=cleanLineup(e.lineup||[]);
    delete copy._sheetRow;
    delete copy._lineupRows;
    return copy;
  });
}
/* 開催回1つぶんの LINEUPS を「既存行の上書き＋余り行の空白化＋不足分の追記」で同期する。

   ■ なぜこの形か（LINEUPS 重複事故・2026-08-27）

   以前は「新規扱いの開催回はラインナップ全行を末尾へ追記」だった。
   EDITIONS は §9-58 で ID upsert になったのに LINEUPS は追記のままで、
   さらに保存成功後も e._row が付かず**同じ画面での再保存が毎回「新規」扱い**
   だったため、保存のたびに全ラインナップが末尾へ積み上がった
   （mutek-2025 は同一アーティストが5行 = 5回保存。余分192行）。

   ・行の削除はしない。delete_row は以降の行番号を全てずらし、
     画面が覚えている _row を無効にする（別の事故になる）。余りは空白化する
   ・ARTIST_ID は ACT_LABEL が変わっていない行だけ引き継ぐ。
     並び替えで別人の ID が付く事故を防ぐ
   ・書いた行はセッション内の台帳（lineupSheetRows）へ反映する。
     同じ画面でもう一度保存しても増殖しない
   ・既存行に重複が積まれていた場合も、この同期が余り行を空白化するので
     **保存するだけで自然に掃除される** */
function syncLineupRowsForEdition(eid, labels, existingRows, requests, metaFor){
  const rows=[...(existingRows||[])]
    .filter(lr=>Number.isInteger(Number(lr._row))&&Number(lr._row)>=2)
    .sort((a,b)=>Number(a._row)-Number(b._row));
  const clean=cleanLineup((labels||[]).map(s=>String(s||'').trim()).filter(Boolean));
  const used=new Set();
  const written=[];
  const count=Math.max(rows.length, clean.length);
  const occurrences={};
  for(let i=0;i<count;i++){
    const inputLabel=clean[i]||'';
    const inputKey=lineupArtistKey(inputLabel);
    const occurrence=occurrences[inputKey]||0;
    occurrences[inputKey]=occurrence+1;
    const meta=metaFor ? (metaFor(inputLabel,occurrence)||{}) : {};
    if(i<rows.length){
      const rowNumber=Number(rows[i]._row);
      if(inputLabel){
        const resolved=lineupResolvedLabel(inputLabel);
        const matchIndex=rows.findIndex((candidate,index)=>!used.has(index)
          && lineupRowKeys(candidate).has(inputKey));
        const matched=matchIndex>=0 ? rows[matchIndex] : null;
        if(matched) used.add(matchIndex);
        const artist=resolved.artist;
        const keepId=matched ? lineupKeepArtistId(matched,inputLabel,artist)
          : lineupKeepArtistId(null,inputLabel,artist);
        const actLabel=artist && lineupArtistKey(artist.id)===inputKey
          ? (artist.name||artist.id) : inputLabel;
        const source=matched||{};
        /* 送るのは正規の列名だけ。行オブジェクトを丸ごとスプレッドすると、
           get_sheet 由来の小文字キー（edition_id）と大文字キーが二重に載る。 */
        const value=(key,fallback)=>Object.prototype.hasOwnProperty.call(meta,key)
          ? String(meta[key]??'') : String(fallback??'');
        const payload={
          action:'update_row', sheet:'LINEUPS', row:rowNumber, EDITION_ID:eid,
          ACT_LABEL:actLabel, ARTIST_ID:keepId, SET_TYPE:source.SET_TYPE||'dj',
          STAGE:value('STAGE',source.STAGE), DAY:value('DAY',source.DAY),
          START:value('START',source.START), END:value('END',source.END),
          PROGRAM_ID:value('PROGRAM_ID',source.PROGRAM_ID), SORT:String(i+1),
        };
        queueGasWrite(requests, payload, actLabel);
        written.push({...payload,_row:rowNumber});
      } else {
        queueGasWrite(requests, {
          action:'update_row', sheet:'LINEUPS', row:rowNumber, EDITION_ID:'',
          ARTIST_ID:'', ACT_LABEL:'', SET_TYPE:'', STAGE:'', DAY:'', START:'',
          END:'', PROGRAM_ID:'', SORT:'',
        }, '行'+rowNumber);
      }
    } else {
      const rowNumber=++lineupSheetMaxRow;
      const resolved=lineupResolvedLabel(inputLabel);
      const artist=resolved.artist;
      const inputKey=lineupArtistKey(inputLabel);
      const matchIndex=rows.findIndex((candidate,index)=>!used.has(index)
        && lineupRowKeys(candidate).has(inputKey));
      const matched=matchIndex>=0 ? rows[matchIndex] : null;
      if(matched) used.add(matchIndex);
      const keepId=lineupKeepArtistId(matched,inputLabel,artist);
      const source=matched||{};
      const actLabel=artist && lineupArtistKey(artist.id)===lineupArtistKey(inputLabel)
        ? (artist.name||artist.id) : inputLabel;
      const value=(key,fallback)=>Object.prototype.hasOwnProperty.call(meta,key)
        ? String(meta[key]??'') : String(fallback??'');
      const payload={
        action:'update_row', sheet:'LINEUPS', row:rowNumber, EDITION_ID:eid,
        ARTIST_ID:keepId, ACT_LABEL:actLabel, SET_TYPE:source.SET_TYPE||'dj',
        STAGE:value('STAGE',source.STAGE), DAY:value('DAY',source.DAY),
        START:value('START',source.START), END:value('END',source.END),
        PROGRAM_ID:value('PROGRAM_ID',source.PROGRAM_ID), SORT:String(i+1),
      };
      queueGasWrite(requests, payload, actLabel);
      written.push({...payload,_row:rowNumber});
    }
  }
  lineupSheetRows=lineupSheetRows.filter(x=>String(x.EDITION_ID||'').trim()!==String(eid).trim()).concat(written);
  return written;
}

function programValidationErrors_(eid, programs){
  const errors=[];
  const idRe=/^[a-z0-9]+(?:-[a-z0-9]+)*$/;
  const dateRe=/^\d{4}-\d{2}-\d{2}$/;
  const timeRe=/^\d{2}:\d{2}$/;
  const seen=new Set();
  const existing=new Map();
  programSheetRows.forEach(r=>{
    const id=String(r.PROGRAM_ID||'').trim();
    if(id) existing.set(id,(existing.get(id)||0)+1);
  });
  (programs||[]).forEach((p,i)=>{
    const label='PROGRAMS '+(i+1)+'行目';
    const id=programValue_(p,'PROGRAM_ID');
    const date=programValue_(p,'DATE');
    const end=programValue_(p,'DATE_END');
    const start=programValue_(p,'START');
    const finish=programValue_(p,'END');
    const lat=programValue_(p,'LAT');
    const lng=programValue_(p,'LNG');
    if(!id) errors.push(label+'のPROGRAM_IDが空です');
    else if(!idRe.test(id)) errors.push(label+'のPROGRAM_IDが形式違反です: '+id);
    else if(seen.has(id)||existing.get(id)>1
      ||(existing.has(id)&&!(p._row&&(programs||[]).some(item=>Number(item._row)===Number(p._row))))){
      errors.push(label+'のPROGRAM_IDがシート全体で重複しています: '+id);
    } else seen.add(id);
    if(!programValue_(p,'NAME')) errors.push(label+'のNAMEが空です');
    if(date&&!dateRe.test(date)) errors.push(label+'のDATEが不正です: '+date);
    if(end&&!dateRe.test(end)) errors.push(label+'のDATE_ENDが不正です: '+end);
    if(start&&!timeRe.test(start)) errors.push(label+'のSTARTが不正です: '+start);
    if(finish&&!timeRe.test(finish)) errors.push(label+'のENDが不正です: '+finish);
    if(lat&&!/^[-+]?\d+(?:\.\d+)?$/.test(lat)) errors.push(label+'のLATが不正です: '+lat);
    if(lng&&!/^[-+]?\d+(?:\.\d+)?$/.test(lng)) errors.push(label+'のLNGが不正です: '+lng);
  });
  return errors;
}
function lineupProgramValidationErrors_(eid, labels, programs, metaFor){
  const valid=new Set((programs||[]).map(p=>programValue_(p,'PROGRAM_ID')).filter(Boolean));
  const errors=[];
  const occurrences={};
  (labels||[]).forEach(label=>{
    const name=String(label||'').trim();
    if(!name) return;
    const key=lineupArtistKey(name);
    const occurrence=occurrences[key]||0;
    occurrences[key]=occurrence+1;
    const meta=metaFor ? (metaFor(name,occurrence)||{}) : {};
    const programId=String(meta.PROGRAM_ID||'').trim();
    if(programId&&!valid.has(programId)){
      errors.push(`出演者「${name}」のプログラム（${programId}）は削除されています。選び直してください`);
    }
  });
  return errors;
}
function syncProgramRowsForEdition(eid, programs, existingRows, requests){
  const errors=programValidationErrors_(eid,programs);
  if(errors.length) throw new Error(errors.join('\n'));
  const rows=[...(existingRows||[])].filter(r=>Number.isInteger(Number(r._row))&&Number(r._row)>=2)
    .sort((a,b)=>Number(a._row)-Number(b._row));
  const items=programs||[];
  const count=Math.max(rows.length,items.length);
  const written=[];
  for(let i=0;i<count;i++){
    const p=items[i];
    const rowNumber=i<rows.length?Number(rows[i]._row):++programSheetMaxRow;
    const payload={action:'update_row',sheet:'PROGRAMS',row:rowNumber};
    PROGRAM_COLUMNS.forEach(key=>{
      payload[key]=p?String(key==='SORT'?i+1:(p[key]??'')):'';
    });
    const label=p?'PROGRAM '+(p.NAME||p.PROGRAM_ID):'行'+rowNumber;
    queueGasWrite(requests,payload,label,'program');
    if(p){
      p._row=rowNumber;
      p.EDITION_ID=eid;
      written.push({_row:rowNumber,...PROGRAM_COLUMNS.reduce((out,key)=>{
        out[key]=payload[key];
        return out;
      },{})});
    }
  }
  programSheetRows=programSheetRows.filter(r=>String(r.EDITION_ID||'').trim()!==String(eid).trim())
    .concat(written);
  return written;
}
function syncExistingEditionRows(festivalId, sourceEditions=editions){
  const rows=sourceEditions.filter(e=>e._row&&e._editionId);
  if(!rows.length) return Promise.resolve();
  const requests=[];
  rows.forEach(e=>{
    const parts=String(e.date||'').split('/').map(s=>s.trim());
    const base={...(e._sheetRow||{})};
    delete base._row;
    const rowNumber=Number(e._row);
    if(!Number.isInteger(rowNumber)||rowNumber<2) throw new Error('EDITIONSの行番号が不正です: '+e._row);
    queueGasWrite(requests, {action:'update_row',sheet:'EDITIONS',row:rowNumber,...base,
      EDITION_ID:e._editionId,FESTIVAL_ID:festivalId,EDITION:e.year||'',DATE_START:parts[0]||'',DATE_END:parts[1]||parts[0]||'',
      LOCATION:e.location||'',LOCATION_JA:e.location_ja||'',PREF:e.pref||(e._sheetRow||{}).PREF||'',ADDRESS:e.address||'',LAT:e.lat||'',LNG:e.lng||'',
        TICKETURL:e.ticketUrl||'',FLYER:e.flyer||'',STATUS:e.status||'',PROGRAM_LAYOUT:e.programLayout||''}, 'EDITION '+e._editionId, 'edition');
    (e._lineupRows||[]).forEach(lr=>{
      const lineupRowNumber=Number(lr._row);
      if(!Number.isInteger(lineupRowNumber)||lineupRowNumber<2) throw new Error('LINEUPSの行番号が不正です: '+lr._row);
    });
    /* 以前は「行数が同じ」前提の1:1上書きだった。アーティストを追加すると
       黙って消え、削除すると古い行が残った。増減両対応の同期に置き換える。 */
    if(programSheetAvailable) e.programs=syncProgramRowsForEdition(e._editionId,e.programs||[],e.programs||[],requests);
    const metaFor=(label,occurrence)=>getLineupMeta_(e,label,occurrence);
    e._lineupRows=syncLineupRowsForEdition(e._editionId, e.lineup, e._lineupRows||[], requests, metaFor);
  });
  return runGasWrites(requests);
}

function syncNewEditionRows(festivalId, sourceEditions=editions){
  const rows=sourceEditions.filter(e=>!e._row&&e.year);
  if(!rows.length) return Promise.resolve();
  // 見るのは「シートを読めたか」であって「このフェスに開催回があるか」ではない。
  if(!editionSheetLoaded) return Promise.reject(new Error(editionSheetLoadError || 'EDITIONSシートが未読込'));
  const requests=[];
  let nextEditionRow=editionSheetMaxRow+1;
  const usedRows=new Set();
  const pendingIds=rows.map(e=>festivalId+'-'+String(e.year).trim());
  const duplicateId=pendingIds.find((id,i)=>pendingIds.indexOf(id)!==i);
  if(duplicateId){
    return Promise.reject(new Error('同じEDITION値のEDITIONSが複数あります: '+duplicateId+'。保存前に片方を削除してください'));
  }
  rows.forEach(e=>{
    const parts=String(e.date||'').split('/').map(s=>s.trim());
    const eid=festivalId+'-'+String(e.year).trim();
    /* 年度ごとの上書き（upsert）。

       EDITION_ID は {festivalId}-{EDITION} なので、同じEDITION値は**シート上で必ず1行**。
       既にその ID の行があるなら、末尾に足すのではなくその行を書き換える。

       これが無かったため、シートの読み込みに失敗した回だけ
       「行番号を知らない＝新規」と判定され、保存のたびに末尾へ重複が
       積み上がった（circus-2025 が5行など。AUDIT §9-58）。
       行番号を知っているかどうかではなく、**IDが既にあるか**で決める。 */
    const existingRow=editionRowById.get(eid);
    const targetRow=existingRow || nextEditionRow++;
    if(!existingRow) usedRows.add(targetRow);
    // GASの既存 update_row は指定行が末尾の次でも追記できるため、
    // 新規専用ハンドラを要求せず同じ認証・ヘッダー写像を使う。
    queueGasWrite(requests, {action:'update_row',sheet:'EDITIONS',row:targetRow,EDITION_ID:eid,FESTIVAL_ID:festivalId,EDITION:e.year,DATE_START:parts[0]||'',DATE_END:parts[1]||parts[0]||'',LOCATION:e.location||'',LOCATION_JA:e.location_ja||'',VENUE_ID:e.venueId||'',PREF:e.pref||festivalPrefFallback(),ADDRESS:e.address||'',LAT:e.lat||'',LNG:e.lng||'',TICKETURL:e.ticketUrl||'',FLYER:e.flyer||'',STATUS:e.status||'',PROGRAM_LAYOUT:e.programLayout||''}, 'EDITION '+eid, 'edition');
    /* LINEUPS も EDITIONS と同じく upsert。以前はここが無条件の末尾追記で、
       保存のたびに全ラインナップが積み上がった（重複事故の本体）。
       この開催回の既存行はセッション台帳（lineupSheetRows）から引く。
       真に新規なら空配列 = 全行追記になる。 */
    if(programSheetAvailable) e.programs=syncProgramRowsForEdition(eid,e.programs||[],programSheetRows.filter(x=>String(x.EDITION_ID||'').trim()===eid),requests);
    const metaFor=(label,occurrence)=>getLineupMeta_(e,label,occurrence);
    e._lineupRows=syncLineupRowsForEdition(eid, e.lineup,
      lineupSheetRows.filter(x=>String(x.EDITION_ID||'').trim()===eid), requests, metaFor);
    /* 保存後は「既存の開催回」として扱う。これが無かったため、同じ画面での
       再保存が毎回「新規」扱いになり、追記が繰り返された。 */
    e._row=targetRow;
    e._editionId=eid;
  });
  /* 追記した分だけ末尾を進める。進めないと、同じ画面でもう一度保存したときに
     同じ行番号を再利用して直前に足した開催回を上書きする。
     （LINEUPS 側は syncLineupRowsForEdition が lineupSheetMaxRow を直接進める） */
  editionSheetMaxRow=Math.max(editionSheetMaxRow, nextEditionRow-1);
  // 今回書いた行を対応表へ入れる。同じ画面で2回保存しても重複しない。
  rows.forEach(e=>{
    const eid=festivalId+'-'+String(e.year).trim();
    if(!editionRowById.has(eid)){
      const r=[...usedRows][0];
      if(r){ editionRowById.set(eid, r); usedRows.delete(r); }
    }
  });
  return runGasWrites(requests);
}
function syncNewFestivalAfterAdd(festivalId, sourceEditions=editions){
  if(!editionSheetLoaded) return Promise.reject(new Error(editionSheetLoadError || 'EDITIONS シートを読み込めていません'));
  return syncNewEditionRows(festivalId, sourceEditions);
}

/* FESTIVALS本体を保存する前のEDITION同期チェック。
   EDITIONSの同期はFESTIVALS本体とは別リクエストなので、後段だけで検査すると
   「フェス本体は保存済み・開催回だけ失敗」という中途半端な状態が残る。
   保存開始前に、今回送る開催回のIDとシート上の対応を確認しておく。 */
function validateEditionSyncBeforeSave(festivalId, sourceEditions=editions){
  if(!festivalId) return ['FESTIVAL_IDがありません。先にフェスIDを確認してください'];
  const rows=sourceEditions.filter(e=>e && e.year);
  if(!rows.length) return [];
  if(!editionSheetLoaded){
    return [editionSheetLoadError || 'EDITIONSシートを読み込めていません。ページを再読み込みしてください'];
  }
  const seen=new Map();
  const errors=[];
  rows.forEach(e=>{
    const year=String(e.year).trim();
    const eid=festivalId+'-'+year;
    if(seen.has(eid)){
      errors.push('同じEDITION値のEDITIONSが複数あります: '+eid+'。保存前に片方を削除してください');
    } else {
      seen.set(eid,e);
    }
    if(e._editionId && e._editionId!==eid){
      errors.push('開催回のIDと年が一致しません: '+e._editionId+' / '+eid+'。再読み込みして確認してください');
    }
    const existingRow=editionRowById.get(eid);
    if(e._row && existingRow && Number(e._row)!==Number(existingRow)){
      errors.push('EDITIONSの行番号が変わっています: '+eid+'（再読み込みしてから保存してください）');
    }
    if(programSheetAvailable){
      errors.push(...programValidationErrors_(eid,e.programs||[]));
      const metaFor=(label,occurrence)=>getLineupMeta_(e,label,occurrence);
      errors.push(...lineupProgramValidationErrors_(eid,e.lineup||[],e.programs||[],metaFor));
    }
  });
  return [...new Set(errors)];
}

// EDITIONS.PREF が空だと詳細ページの地域表示が FESTIVALS.CITY 頼みになる。
// 新規開催回でも取り違えないよう、フォームの CITY を既定値にする。
function festivalPrefFallback(){
  return String(document.getElementById('f-city')?.value || '').trim();
}

/* 新規フェスを「開催回を追加」なしで保存した場合の救済。日程があるとき
   だけフォーム値を引き継いだ回を作り、通常の同期経路へ渡す。 */
function ensureFestivalEditionForSave(dateStart, dateEnd){
  if(editions.length || !dateStart) return '';
  const year=String(dateStart).slice(0,4);
  if(editionKeyParts(year).year < 1) return '';
  if(!year) return '';
  editions.push(editionDraft(year, {
    date: dateEnd ? dateStart+'/'+dateEnd : dateStart,
    location:g('f-location'), location_ja:g('f-location_ja'), pref:g('f-city'),
    address:g('f-address'), lat:g('f-lat'), lng:g('f-lng'),
    ticketUrl:g('f-ticketUrl'), flyer:g('f-flyer'), status:g('f-status') || 'announced',
    lineup:[...(lineups.f||[])],
  }));
  selectedEditionIndex=editions.length-1;
  markFormDirty();
  renderEditions();
  return year;
}

function savedNextStepMessage_(section, payload){
  const p = String(section || '').toLowerCase();
  const prefix = p === 'article' ? 'ar' : ({festival:'f',artist:'a',venue:'v',event:'e'}[p] || '');
  let status = payload && payload.status;
  if (!String(status || '').trim() && prefix) status = document.getElementById(prefix+'-status')?.value;
  status = String(status || '').trim().toLowerCase();
  if (status === 'draft') return '保存しました。下書きなので、サイトには出ません';
  if (status === 'scheduled') return '保存しました。予約した日時に公開されます';
  return cmsIsAdmin_()
    ? '保存しました。サイトに出すには「サイトに公開」を押してください'
    : '保存しました。サイトに出すには管理者が「サイトに公開」を押します';
}

async function saveEdit(section){
  const state=editState[section];
  let autoEditionYear='';
  if(!state)return;
  if(section==='festival' && editionsLoadingPromise){
    toast('開催回データを読み込み中です。完了後に保存します','info');
    return editionsLoadingPromise.then(()=>saveEdit(section));
  }
  /* シートを読めていない状態では開催回を保存させない。

     読めていない＝各開催回が「シートのどの行か」を知らない。
     そのまま保存すると全部が新規扱いになり、末尾に重複が積まれる。
     実際に EDITIONS へ26行（circus-2025 は5行）できた。AUDIT §9-58。

     「保存できたのにデータが壊れる」より「保存できないと分かる」を選ぶ。
     フェス本体だけ保存して開催回が壊れる、という中途半端も避けたい。 */
  if(section==='festival' && editions.some(e=>e.year) && !editionSheetLoaded){
    return toast((editionSheetLoadError || 'EDITIONS シートを読み込めていません')
      + ' — このまま保存すると開催回が重複します。ページを再読み込みしてからやり直してください', 'error');
  }
  if (section === 'article' && window.articleImageUploading) {
    // アップロードが本当に進行中の時だけブロック。fetch がハングして
    // フラグが固まると保存が永久に不能になるため、45秒超は stale とみなして解除。
    if (Date.now() - (window.articleImageUploadStartedAt || 0) < 45000) {
      return toast('画像アップロード中...完了してから保存してください', 'error');
    }
    window.articleImageUploading = false;
  }
  if (section === 'article') flushArticleEditorSync();
  if (section === 'venue') syncGalleryValue();
  if (['venue','festival','artist'].includes(section)
      && String(state.genre || '').trim()
      && !(section === 'artist' ? String(g('a-genre') || '').trim() : getSelectedGenres(section === 'venue' ? 'v-genre' : 'f-genre').length)) {
    return toast('ジャンルが空になります。ジャンルを選び直してから保存してください。', 'error');
  }
  const payload={action:'update_row',sheet:SHEET_MAP[section],row:state._row};

  if(section==='venue'){
    Object.assign(payload,{id:g('v-id'),name:g('v-name'),city:g('v-city'),area:g('v-area'),
      type:g('v-type'),subtype:g('v-subtype'),hours:g('v-hours'),hours_en:g('v-hours_en'),name_kana:g('v-name_kana'),access:g('v-access'),access_en:g('v-access_en'),charge:g('v-charge'),charge_en:g('v-charge_en'),features:getSelectedFeatures('v-features').join('; '),image:g('v-image'),imagePosition:cmsSafeObjectPosition(g('v-imagePosition')),genre:getSelectedGenres('v-genre').join(', '),
      capacity:g('v-capacity'),address:g('v-address'),address_en:g('v-address_en'),lat:g('v-lat'),lng:g('v-lng'),
      url:g('v-url'),instagram:g('v-instagram'),desc:g('v-desc'),metaDescription:g('v-metaDescription'),metaDescription_en:g('v-metaDescription_en')});
    payload.gallery=g('v-gallery');
    payload.GALLERY_POSITION=g('v-gallery-position');
  }
  else if(section==='festival'){
    const ds=g('f-dateStart'),de=g('f-dateEnd');
    autoEditionYear=ensureFestivalEditionForSave(ds,de);
    syncFestivalDateToLatestEdition(ds&&de?ds+'/'+de:ds);
    Object.assign(payload,{id:g('f-id'),type:g('f-type'),name:g('f-name'),city:g('f-city'),
      country:g('f-country'),COUNTRY:g('f-country'),
      location:g('f-location'),location_ja:g('f-location_ja'),name_ja:g('f-name_ja'),url:g('f-url'),ticketUrl:g('f-ticketUrl'),instagram:g('f-instagram'),
      address:g('f-address'),lat:g('f-lat'),lng:g('f-lng'),
      date:ds&&de?ds+'/'+de:ds,genre:getSelectedGenres('f-genre').join(', '),
      image:g('f-image'),imagePosition:g('f-imagePosition'),flyer:g('f-flyer'),heroGradient:g('f-heroGradient'),
      desc:g('f-desc'),lineup:cleanLineup(lineups.f).join(', '),
      editions:festivalEditionsForSave()});
    payload.sound=g('f-sound');
  }
  else if(section==='artist'){
    Object.assign(payload,{id:g('a-id'),name:g('a-name'),city:g('a-city'),country:g('a-country'),
      genre:normalizeArtistGenre_(g('a-genre')),image:g('a-image'),imagePosition:g('a-imagePosition'),bio:g('a-bio'),venueIds:g('a-venueIds'),
      instagram:g('a-instagram'),soundcloud:g('a-soundcloud'),
      bandcamp:g('a-bandcamp'),website:g('a-website'),
      BOOKING_AGENCY:g('a-bookingAgency'),BOOKING_URL:g('a-bookingUrl'),BOOKING_TERRITORY:g('a-bookingTerritory'),
      BOOKING_ASIA_AGENCY:g('a-bookingAsiaAgency'),BOOKING_ASIA_URL:g('a-bookingAsiaUrl'),BOOKING_ASIA_TERRITORY:g('a-bookingAsiaTerritory'),BOOKING_CHECKED:g('a-bookingChecked')});
  }
  else if(section==='event'){
    Object.assign(payload,{name:g('e-name'),date:g('e-date'),venue:g('e-venue'),
      city:g('e-city'),time:g('e-time'),desc:g('e-desc'),
      lineup:lineups.e.join(', '),link:g('e-link')});
  }
  else if(section==='article'){
    Object.assign(payload,{id:g('ar-id'),title:g('ar-title'),category:g('ar-category'),
      date:g('ar-date'),updatedAt:g('ar-updatedAt'),updated_at:g('ar-updatedAt'),author:g('ar-author'),image:g('ar-image'),readTime:g('ar-readTime'),
      cardRatio:g('ar-cardRatio'),heroRatio:g('ar-heroRatio'),festivalId:g('ar-festivalId'),festivalRole:g('ar-festivalRole'),artistIds:g('ar-artistIds'),venueIds:g('ar-venueIds'),
      title_en:g('ar-title_en'),excerpt_en:g('ar-excerpt_en'),body_en:g('ar-body_en'),
      views:g('ar-views'),featured:g('ar-featured'),excerpt:g('ar-excerpt'),
      body:getArticleBodyForSave(),tags:g('ar-tags'),status:g('ar-status')});
    if(!payload.date) payload.date = fmtDate(new Date()); // DATE空のまま保存すると記事詳細が壊れるため
  }
  else if(section==='author'){
    Object.assign(payload,{id:g('au-id'),name:g('au-name'),bio:g('au-bio'),
      image:g('au-image'),instagram:g('au-instagram'),twitter:g('au-twitter'),website:g('au-website')});
  }
  // Publishing fields をマージ（author以外）
  if(section !== 'author') Object.assign(payload, getPubFields(section));
  else Object.assign(payload,{lastEditedAt:new Date().toISOString(),lastEditedBy:cmsEditorName()||'editor'});
  if(section === 'article'){
    if (!requireArticleFestivalRole(payload)) return;
    prepareArticlePayload_(payload, state);
    if (/\[\[article-(?:card|list):/.test(payload.body + '\n' + payload.body_en)) {
      const error = await articleReferenceSaveError(payload);
      if (error) return aiFail('記事保存', error);
    }
  }

  // 新規登録だけでなく既存Festivalの編集も同じ入口検査を通す。
  // 保存後にEDITIONSや座標の不正が発覚すると、Publish時まで気づけないため。
  const saveErrors = validateBeforeSave(section, payload);
  if (saveErrors.length) return section === 'article' ? aiFail('記事保存', saveErrors[0]) : toast(saveErrors[0], 'error');
  delete payload.__articleVisibilityError;

  if(section === 'festival'){
    const warning=locationLanguageWarning(payload);
    if(warning && !confirm('⚠️ '+warning)) return;
  }

  const unregisteredArtists=(section==='festival')
    ? lineups.f.filter(a=>a.startsWith('?')).map(a=>a.substring(1))
    : [];
  if (unregisteredArtists.length && !confirmUnresolvedArtists(unregisteredArtists)) return;

  // cancelEdit() はフォームを初期化するため、非同期同期処理用に開催回を退避する。
  const editionsForSync=section==='festival'
    ? editions.filter(e=>e.year).map(e=>({...e,lineup:[...(e.lineup||[])]}))
    : null;

  if(section==='festival'){
    const editionErrors=validateEditionSyncBeforeSave(payload.id, editionsForSync||[]);
    if(editionErrors.length) return toast(editionErrors[0], 'error');
  }

  const ctx={autoEditionYear,unregisteredArtists,editionsForSync,rowNum:state._row,state,
    editBackup:{form:captureEditFormBackup_(section),rich:captureRichEditBackup_(section)}};
  setEditSaveChecking_(section,true);
  return checkEditConflict(section,state,payload,ctx).catch(error=>{
    setEditSaveChecking_(section,false);
    toast('最新の状態を確認できませんでした。通信を確かめてもう一度保存してください','error');
    console.error('[CMS edit conflict check]',error);
  });
}

function commitEdit(section,payload,ctx){
  setEditSaveChecking_(section,false);
  const {autoEditionYear,unregisteredArtists,editionsForSync,rowNum}=ctx;
  // ---- 楽観的UI: GAS応答を待たずにリストへ即反映 ----
  applyOptimisticUpdate(section, rowNum, payload);
  clearFormDirty();
  if (section === 'article') { clearArticleDraft(); if (typeof festPickerClear === 'function') festPickerClear(false); }
  cancelEdit(section);
  switchTab(section,'list');
  rerenderListFromCache(section);
  toast('保存中...','info');

  gasPostJson_(payload)
    .then(d=>{
      if(d && d.status==='conflict'){
        saveEditConflictBackup_(section,ctx.state||{},payload,ctx.editBackup);
        aiFail('保存されませんでした', d.reason==='row_moved'
          ? '行の位置が変わりました。入力内容は控えてあります。一覧を再読み込みして同じ項目を開くと「控えを戻す」で戻せます'
          : '数秒前に '+String(d.current?.lastEditedBy||'別の編集者')+' さんが保存していました。入力内容は控えてあります。一覧を再読み込みして同じ項目を開くと「控えを戻す」で戻せます');
        invalidateSheetCache(section); loadList(section,{force:true});
        return;
      }
      if(d.status==='ok'||d.success){
        try {
          const savedPayload = d.lastEditedAt===undefined ? payload : {...payload,lastEditedAt:d.lastEditedAt};
          rememberEditSave_(section,savedPayload);
          clearEditConflictBackup_(section,ctx.state||{});
          try { removeEditConflictNotice_(section); }
          catch(e) { console.warn('[CMS edit backup notice]', e); }
          toast(savedNextStepMessage_(section, payload), 'success', 6000);
          if(autoEditionYear) toast(autoEditionYear+'年の開催回を自動で作成しました','success');
          if(section==='festival'){
            syncExistingEditionRows(payload.id,editionsForSync||[])
            .then(()=>syncNewEditionRows(payload.id,editionsForSync||[]))
            .catch(()=>{
              toast('開催回の同期に失敗しました。公開せず、フェスを再読み込みして確認してください','error');
              invalidateSheetCache('festival');
            });
          }
          if(unregisteredArtists.length) notifyUnregisteredArtists(unregisteredArtists);
          // 裏で正データに置き換え（画面はすでに更新済みなので silent）
          loadList(section, {force:true, silent:true});
        } catch(e) {
          console.error('[CMS save post-processing]', e);
          aiFail('保存後処理', '保存は完了しましたが、後処理でエラーが発生しました: '+(e?.message || e));
        }
      } else {
        toast('保存失敗: '+(d.message||'')+' — リストを再読込します','error');
        invalidateSheetCache(section);
        loadList(section, {force:true});
      }
    }).catch(()=>{
      toast('通信エラー — リストを再読込します','error');
      invalidateSheetCache(section);
      loadList(section, {force:true});
    });
}

/* 楽観的更新: listCache の該当行にフォーム値をマージして即描画 */
function applyOptimisticUpdate(section, rowNum, payload){
  const rows = listCache[section];
  if(!rows) return;
  const idx = rows.findIndex(r => r._row === rowNum);
  if(idx < 0) return;
  const {action, sheet, row, ...fields} = payload;
  Object.keys(fields).forEach(key=>{ if(String(key).startsWith('__')) delete fields[key]; });
  rows[idx] = {...rows[idx], ...fields};
  writeSheetCache(section, rows);
}

const LIST_FILTER_FNS = {
  venue: () => filterVenueList(),
  festival: () => filterFestivalList(),
  artist: () => filterArtistList(),
  event: () => filterEventList(),
  article: () => filterArticleList(),
  author: () => filterAuthorList(),
};
function rerenderListFromCache(section){
  const fn = LIST_FILTER_FNS[section];
  if(fn && listCache[section]) fn();
}

/* ==============================================================
   CANCEL EDIT
   ============================================================== */
function cancelEdit(section){
  editLoadSequence++;
  const conflict=document.getElementById('cms-edit-conflict-panel'); if(conflict) conflict.remove();
  try { removeEditConflictNotice_(section); }
  catch(e) { console.warn('[CMS edit backup notice]', e); }
  editState[section]=null;
  const banner=document.getElementById(section+'-edit-banner');
  banner?.classList?.remove('show');
  if(typeof banner?.querySelector==='function'){
    banner.querySelector('#'+section+'-edit-stale-banner')?.remove();
    banner.querySelector('.edit-checking-status')?.remove();
  }
  const newButton=document.getElementById(section+'-btn-new');
  if(newButton?.style) newButton.style.display='';
  resetForm(section);
}

// FESTIVALS.DATE はブランドの現在値として残し、年次の履歴は EDITIONS で管理する。
// 既存フェスの編集時だけ読み取り専用にして、誤って過去回を上書きする操作を防ぐ。
function setFestivalDateEditingMode(isEditing){
  ['f-dateStart','f-dateEnd'].forEach(id=>{
    const el=document.getElementById(id); if(!el) return;
    el.readOnly=false;
    el.title=isEditing?'保存時に最新の開催回（EDITIONS）にも反映されます':'新規フェスの現在日程';
  });
  const note=document.getElementById('festival-date-edit-note');
  if(note) note.style.display=isEditing?'block':'none';
}

/* FESTIVALS の DATE を最新の開催回にも反映する。

   【年が違うときは書かない】

   以前は「最新の開催回」に無条件で書いていた。2025回しか無いフェスの
   DATE を2026に更新すると、**2025回の DATE_START が2026に化けた**。
   EDITION は "2025" のままなので、EDITION_ID が xxx-2025 なのに
   日程は2026という行ができ、過去回の記録が失われる。
   AGENTS.md が禁じている「FESTIVALS の DATE を翌年へ上書きして
   過去回を消す」を、CMS が自動でやっていた（AUDIT §9-47）。

   同じ年の開催回がある場合だけ同期する。無ければ触らず、
   「＋ 開催回を追加」を促す。ここで勝手に新しい回を作らないのは、
   会場・チケット・フライヤーが未確認のまま公開されうるため。 */
function syncFestivalDateToLatestEdition(date){
  if(!date || !editions.length) return;
  const targetYear=String(date).slice(0,4);
  if(!targetYear) return;
  const sameYear=editions.find(e=>editionKeyParts(e.year).year===Number(targetYear));
  if(sameYear){
    if(sameYear.date!==date){ sameYear.date=date; markFormDirty(); }
    return;
  }
  const years=editions.map(e=>editionKeyParts(e.year).year).filter(y=>y > 0).map(String);
  if(years.length){
    toast(targetYear+'年の開催回がありません。「＋ 開催回を追加」で'+targetYear+'年を追加してください（既存の'
      +years.sort().slice(-1)[0]+'年回は書き換えません）','error');
  }
}
function promoteLatestEditionDateToFestivalForm(){
  if(!editions.length) return;
  const latest=editions.reduce((best,e)=>{
    const p=editionKeyParts(e.editionKey || e.year || e.EDITION), bp=editionKeyParts(best?.editionKey || best?.year || best?.EDITION);
    return !best || p.year>bp.year || (p.year===bp.year && p.seq>bp.seq) ? e : best;
  },null);
  if(!latest?.date) return;
  const parts=String(latest.date).split('/').map(s=>s.trim()).filter(Boolean);
  if(!parts[0]) return;
  const currentYear=Number(String(document.getElementById('f-dateStart')?.value||'').slice(0,4)||0);
  const latestYear=editionKeyParts(latest.year).year;
  if(latestYear>currentYear){
    setVal('f-dateStart',parts[0]);
    setVal('f-dateEnd',parts[1]||parts[0]);
  }
}

/* ==============================================================
   DELETE
   ============================================================== */
let pendingDelete=null;
/* フェスを消すと EDITIONS / LINEUPS に参照切れが残り、次の Publish が
   「FESTIVAL_ID参照切れ」で止まる（2026-09-15 実際に発生）。
   削除前に関連行を集め、件数を見せたうえで一緒に消す。 */
function collectFestivalChildren_(festivalId){
  const fid=String(festivalId||'').trim();
  if(!fid) return {editions:[],lineups:[],editionIds:[]};
  const value=(row,...keys)=>{
    for(const key of keys){
      if(row && row[key]!==undefined && row[key]!==null && String(row[key]).trim()) return String(row[key]).trim();
    }
    return '';
  };
  const editions=(editionSheetRows||[]).filter(r=>value(r,'festival_id','FESTIVAL_ID')===fid);
  const editionIds=editions.map(r=>value(r,'edition_id','EDITION_ID')).filter(Boolean);
  const lineups=(lineupSheetRows||[]).filter(r=>editionIds.includes(value(r,'edition_id','EDITION_ID')));
  return {editions,lineups,editionIds};
}
function confirmDelete(section,rowNum,name){
  if(!cmsIsAdmin_()) return toast('この操作は管理者だけができます','error');
  if(section==='festival' && !editionSheetLoaded){
    return toast('開催回データを読み込めていません。少し待ってからもう一度お試しください','error');
  }
  pendingDelete={section,rowNum};
  document.getElementById('confirmTitle').textContent='削除確認';
  if(section==='festival'){
    const row=listCache.festival?.find(r=>String(r._row)===String(rowNum));
    const children=collectFestivalChildren_(row?.id||row?.ID||'');
    document.getElementById('confirmMsg').textContent=children.editions.length||children.lineups.length
      ? '「'+name+'」を削除します。\n開催回 '+children.editions.length+'件 と 出演者 '+children.lineups.length+'件 も一緒に削除されます。\nごみ箱から戻せるのはフェス本体だけで、開催回・出演者は戻せません。'
      : '「'+name+'」を削除します。30日間は左メニューの「ごみ箱」から戻せます。';
  } else document.getElementById('confirmMsg').textContent='「'+name+'」を削除します。30日間は左メニューの「ごみ箱」から戻せます。';
  document.getElementById('confirmOk').onclick=executeDelete;
  document.getElementById('confirmDialog').classList.add('show');
}
function closeConfirm(){document.getElementById('confirmDialog').classList.remove('show');pendingDelete=null}
function executeDelete(){
  if(!cmsIsAdmin_()) return toast('この操作は管理者だけができます','error');
  if(!pendingDelete)return;
  const{section,rowNum}=pendingDelete;
  // 削除前に行データを保存（Undoで復元できるように）
  const row = listCache[section]?.find(r => String(r._row) === String(rowNum));
  const children=section==='festival' ? collectFestivalChildren_(row?.id||row?.ID||'') : null;
  closeConfirm();
  toast('削除中…','info');
  const targets=section==='festival'
    ? [
        ...children.lineups.map(r=>({sheet:'LINEUPS',row:Number(r._row),label:'LINEUPS'})),
        ...children.editions.map(r=>({sheet:'EDITIONS',row:Number(r._row),label:'EDITIONS'})),
        {sheet:SHEET_MAP[section],row:Number(rowNum),label:'FESTIVALS'},
      ]
    : [{sheet:SHEET_MAP[section],row:Number(rowNum),label:SHEET_MAP[section]}];
  // 同一シートでは行番号の大きい方から消す（行ずれ防止）。
  const ordered=[];
  for(const sheet of ['LINEUPS','EDITIONS']){
    ordered.push(...targets.filter(x=>x.sheet===sheet).sort((a,b)=>b.row-a.row));
  }
  ordered.push(...targets.filter(x=>!['LINEUPS','EDITIONS'].includes(x.sheet)));
  return (async()=>{
    const deleted=[];
    try{
      for(const target of ordered){
        const d=await gasPostJson_({action:'delete_row',sheet:target.sheet,row:target.row});
        if(d && d.reason==='forbidden'){ aiFail('削除', 'この操作は管理者だけができます'); throw new Error('__forbidden__'); }
        if(!(d.status==='ok'||d.success)) throw new Error(target.label+' '+(d.message||'削除に失敗しました'));
        deleted.push(target.label+' '+target.row+'行');
      }
      if(row) await saveDeletedItem(section,row,children&&{editions:children.editions,lineups:children.lineups});
      toast(section==='festival'&&children&&(children.editions.length||children.lineups.length)
        ? '削除しました（開催回・出演者も削除）。ごみ箱から戻せるのはフェス本体だけです'
        : '削除しました。左メニューの「ごみ箱」から戻せます','success');
      invalidateSheetCache(section);
      loadList(section, {force:true});
    }catch(e){
      toast('削除を中断しました（'+(deleted.length?deleted.join('、')+'まで削除済み':'まだ削除されていません')+'）：'+e.message,'error');
    }
  })();
}

/* ==============================================================
   FIND & REPLACE / BULK EDIT
   ============================================================== */
function openFindReplace(){
  if(!cmsIsAdmin_()) return toast('この操作は管理者だけができます','error');
  const overlay=document.createElement('div');
  overlay.className='dialog-overlay show';
  overlay.style.zIndex=700;
  overlay.innerHTML=`<div class="dialog-box" style="max-width:560px">
    <h3>🔍 Find & Replace</h3>
    <p style="color:var(--text2);font-size:.85rem;margin-bottom:14px">全シートを横断して文字列を検索・置換します。</p>
    <div class="form-group">
      <label style="display:block;font-size:.7rem;color:var(--text3);margin-bottom:4px">Find</label>
      <input type="text" id="fr-find" placeholder="検索する文字列" style="width:100%;padding:8px;background:var(--bg3);border:1px solid var(--border);border-radius:var(--radius);color:var(--text)">
    </div>
    <div class="form-group" style="margin-top:8px">
      <label style="display:block;font-size:.7rem;color:var(--text3);margin-bottom:4px">Replace with (空なら検索のみ)</label>
      <input type="text" id="fr-replace" placeholder="置換後の文字列" style="width:100%;padding:8px;background:var(--bg3);border:1px solid var(--border);border-radius:var(--radius);color:var(--text)">
    </div>
    <div class="form-group" style="margin-top:8px">
      <label style="display:block;font-size:.7rem;color:var(--text3);margin-bottom:4px">Section</label>
      <select id="fr-section" style="width:100%;padding:8px;background:var(--bg3);border:1px solid var(--border);border-radius:var(--radius);color:var(--text)">
        <option value="all">All Sections</option>
        <option value="venue">Venues</option>
        <option value="festival">Festivals</option>
        <option value="artist">Artists</option>
        <option value="event">Events</option>
        <option value="article">Articles</option>
      </select>
    </div>
    <div class="form-group" style="margin-top:8px">
      <label><input type="checkbox" id="fr-case"> Case sensitive</label>
    </div>
    <div id="fr-results" style="margin-top:12px;max-height:240px;overflow-y:auto;font-size:.8rem"></div>
    <div class="btn-row" style="margin-top:16px;justify-content:flex-end">
      <button class="btn btn-sm" onclick="this.closest('.dialog-overlay').remove()">閉じる</button>
      <button class="btn btn-sm btn-blue" onclick="findReplaceSearch()">Find</button>
      <button class="btn btn-sm btn-yellow" onclick="findReplaceExecute()">Replace All</button>
    </div>
  </div>`;
  document.body.appendChild(overlay);
}
async function findReplaceSearch(){
  const find=document.getElementById('fr-find').value;
  if(!find) return toast('検索文字列を入力してください','error');
  const sectionSel=document.getElementById('fr-section').value;
  const caseSensitive=document.getElementById('fr-case').checked;
  const sections=sectionSel==='all'?['venue','festival','artist','event','article']:[sectionSel];
  document.getElementById('fr-results').innerHTML='<div style="color:var(--text3)">Searching...</div>';
  // load all needed lists
  await Promise.all(sections.map(s=>!listCache[s] && new Promise(res=>{
    fetch(GAS_URL+'?action=get_sheet&sheet='+SHEET_MAP[s]).then(r=>r.json()).then(d=>{
      if(d.status==='ok')listCache[s]=d.rows||[];
      res();
    }).catch(()=>res());
  })));
  const results=[];
  sections.forEach(sec=>{
    (listCache[sec]||[]).forEach(row=>{
      Object.entries(row).forEach(([k,v])=>{
        if(k.startsWith('_'))return;
        const str=String(v||'');
        const target=caseSensitive?str:str.toLowerCase();
        const needle=caseSensitive?find:find.toLowerCase();
        if(target.includes(needle)){
          results.push({section:sec,row,field:k,value:str});
        }
      });
    });
  });
  const c=document.getElementById('fr-results');
  if(!results.length){c.innerHTML='<div style="color:var(--text3)">No matches</div>';return;}
  c.innerHTML='<div style="margin-bottom:8px;color:var(--text2)">'+results.length+' matches found in '+(new Set(results.map(r=>r.section+r.row.id))).size+' items</div>'+
    results.slice(0,30).map(r=>{
      const label=r.row.name||r.row.title||r.row.id;
      const snippet=r.value.length>80?r.value.substring(0,80)+'…':r.value;
      return '<div style="padding:6px;border-bottom:1px solid var(--border);font-size:.75rem"><strong>'+esc(r.section)+'</strong> · <em style="color:var(--text2)">'+esc(label)+'</em> · '+esc(r.field)+': <span style="color:var(--text3)">'+esc(snippet)+'</span></div>';
    }).join('') + (results.length>30?'<div style="padding:8px;color:var(--text3)">...and '+(results.length-30)+' more</div>':'');
  window._frResults=results;
}
async function findReplaceExecute(){
  if(!window._frResults){toast('先に検索してください','error');return findReplaceSearch();}
  const find=document.getElementById('fr-find').value;
  const replace=document.getElementById('fr-replace').value;
  const caseSensitive=document.getElementById('fr-case').checked;
  if(!find) return toast('検索文字列を入力してください','error');
  if(!confirm(`置換を実行しますか?\n${window._frResults.length}件 を "${find}" → "${replace}" に置換します。`)) return;
  // 行ごとにグループ化して update_row 呼び出し
  const byRow={};
  window._frResults.forEach(r=>{
    const key=r.section+'_'+r.row._row;
    if(!byRow[key]){
      byRow[key]={section:r.section,row:r.row,workingRow:{...r.row},patch:{}};
    }
    const val=String(byRow[key].workingRow[r.field]||'');
    const re=caseSensitive?new RegExp(escRegExp(find),'g'):new RegExp(escRegExp(find),'gi');
    byRow[key].workingRow[r.field]=val.replace(re, replace);
    byRow[key].patch[r.field]=byRow[key].workingRow[r.field];
  });
  toast(Object.keys(byRow).length+'件を更新中…','info');
  let done=0,errors=0;
  for(const k of Object.keys(byRow)){
    const {section,row}=byRow[k];
    try {
      const r=await bulkSaveRow(section,row,byRow[k].patch);
      if(r.status==='ok'||r.success)done++; else errors++;
    } catch(e){errors++}
  }
  toast(`${done}件を置換しました（成功）。${errors}件は失敗しました`,errors?'error':'success');
  window._frResults=null;
  // 全シートのキャッシュクリア
  ['venue','festival','artist','event','article'].forEach(s=>{listCache[s]=null});
}
function escRegExp(s){return s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}

/* ==============================================================
   BULK ASSIST — 一括補助（空欄のみ・確認/進捗/中断）
   既存の aiGenerate(GAS) / geocode(Google) / update_row を再利用。
   既存値は絶対に上書きしない（空欄のみ対象）。
   ============================================================== */
let bulkCancel = false;
let bulkData = null; // { artist:[], festival:[], venue:[] } (rows with _row)

function openBulkAssist(){
  if(!cmsIsAdmin_()) return toast('この操作は管理者だけができます','error');
  bulkCancel = false;
  const overlay = document.createElement('div');
  overlay.className = 'dialog-overlay show';
  overlay.id = 'bulk-overlay';
  overlay.style.zIndex = 700;
  overlay.innerHTML = `<div class="dialog-box" style="max-width:600px">
    <h3>⚡ 一括補助 — BULK ASSIST</h3>
    <p style="color:var(--text2);font-size:.85rem;margin-bottom:12px">空欄だけを AI 生成・ジオコーディングで埋めます（<strong>既存値は上書きしません</strong>）。まず「スキャン」で不足件数を確認してください。</p>
    <button class="btn btn-sm btn-blue" onclick="bulkScan()">🔍 スキャン</button>
    <div id="bulk-report" style="margin-top:14px;font-size:.82rem"></div>
    <div id="bulk-progress" style="margin-top:12px;font-family:var(--font-mono);font-size:.78rem;color:var(--text2);white-space:pre-line"></div>
    <div style="margin-top:16px;display:flex;gap:8px;justify-content:flex-end">
      <button class="btn btn-sm" id="bulk-cancel-btn" onclick="bulkCancel=true" style="display:none">中断</button>
      <button class="btn btn-sm" onclick="document.getElementById('bulk-overlay').remove()">閉じる</button>
    </div>
  </div>`;
  overlay.addEventListener('click', e=>{ if(e.target===overlay) overlay.remove(); });
  document.body.appendChild(overlay);
}

function bulkScan(){
  const rep = document.getElementById('bulk-report');
  rep.textContent = 'スキャン中...';
  fetchAllSheets(['ARTISTS','FESTIVALS','VENUES']).then(d=>{
    bulkData = {
      artist:   (d.ARTISTS||[]).map(r=>({...r})),
      festival: (d.FESTIVALS||[]).map(r=>({...r})),
      venue:    (d.VENUES||[]).map(r=>({...r})),
    };
    const missBio  = bulkData.artist.filter(r=>r.name && !r.bio).length;
    const missFD   = bulkData.festival.filter(r=>r.name && !r.desc).length;
    const missVD   = bulkData.venue.filter(r=>r.name && !r.desc).length;
    const geoF     = bulkData.festival.filter(r=>r.address && (!r.lat || !r.lng)).length;
    const geoV     = bulkData.venue.filter(r=>r.address && (!r.lat || !r.lng)).length;
    const line = (label, n, fn) => n
      ? `<div style="display:flex;justify-content:space-between;align-items:center;padding:8px 0;border-bottom:1px solid var(--border)"><span>${label}: <strong>${n}</strong>件</span><button class="btn btn-sm btn-accent" onclick="${fn}">実行</button></div>`
      : `<div style="padding:8px 0;border-bottom:1px solid var(--border);opacity:.45">${label}: 0件 ✓</div>`;
    const gap = (label, rows, section, id) => rows.length
      ? `<div style="padding:6px 0;border-bottom:1px solid var(--border)">
          <div style="display:flex;justify-content:space-between;align-items:center;cursor:pointer" onclick="var l=document.getElementById('${id}');l.style.display=l.style.display==='none'?'block':'none'">
            <span>${label}: <strong>${rows.length}</strong>件</span><span style="opacity:.5;font-size:.7rem">▸ 一覧</span></div>
          <div id="${id}" style="display:none;margin-top:6px;max-height:200px;overflow-y:auto">${
            rows.map(r=>`<div style="display:flex;justify-content:space-between;padding:3px 0 3px 10px;font-size:.78rem"><span>${esc(r.name||r.id)}</span><a style="cursor:pointer;color:var(--text2);text-decoration:underline" onclick="bulkJumpEdit('${section}',${r._row})">編集</a></div>`).join('')
          }</div></div>`
      : `<div style="padding:6px 0;border-bottom:1px solid var(--border);opacity:.45">${label}: 0件 ✓</div>`;

    rep.innerHTML =
      `<div style="font-size:.7rem;letter-spacing:.1em;opacity:.5;margin-bottom:4px">AI 生成（空欄のみ・自動）</div>` +
      line('アーティスト BIO', missBio, "bulkAiRun('artist','bio')") +
      line('フェス 説明', missFD, "bulkAiRun('festival','desc')") +
      line('ヴェニュー 説明', missVD, "bulkAiRun('venue','desc')") +
      `<div style="font-size:.7rem;letter-spacing:.1em;opacity:.5;margin:14px 0 4px">ジオコーディング（住所あり・座標なし・自動）</div>` +
      line('フェス 座標', geoF, "bulkGeoRun('festival')") +
      line('ヴェニュー 座標', geoV, "bulkGeoRun('venue')") +
      `<div style="font-size:.7rem;letter-spacing:.1em;opacity:.5;margin:14px 0 4px">手動入力が必要（一覧→編集へジャンプ）</div>` +
      gap('アーティスト 画像なし', bulkData.artist.filter(r=>r.name && !r.image), 'artist', 'gap-a-img') +
      gap('フェス 画像なし', bulkData.festival.filter(r=>r.name && !r.image), 'festival', 'gap-f-img') +
      gap('フェス フライヤーなし', bulkData.festival.filter(r=>r.name && !r.flyer), 'festival', 'gap-f-fly') +
      gap('フェス ラインナップなし', bulkData.festival.filter(r=>r.name && !r.lineup), 'festival', 'gap-f-lu') +
      gap('フェス 公式URLなし', bulkData.festival.filter(r=>r.name && !r.url), 'festival', 'gap-f-url');
  }).catch(e=>{ rep.innerHTML = '<span style="color:var(--accent)">取得失敗: '+esc(e.message)+'（ログイン状態を確認）</span>'; });
}

// Bulk Assist から特定アイテムの編集画面へジャンプ（既存 editRow を再利用）
function bulkJumpEdit(section, rowNum){
  document.getElementById('bulk-overlay')?.remove();
  document.querySelectorAll('.sidebar nav button').forEach(b=>{ if(b.textContent.toLowerCase().includes(section)) b.click(); });
  setTimeout(()=>{ try { editRow(section, rowNum); } catch(e){ toast('編集画面を開けませんでした','error'); } }, 300);
}

/* ==============================================================
   BULK IMPORT — 一括登録/インポート
   ① CSV/一覧で一括追加（draft）  ② 開催回の複製  ③ 画像URL一括アップロード
   既存の add_*（QUICK_ADD_DEFS）/ upload_from_url / update_row を再利用。
   すべて確認・進捗・中断つき。追加は draft、重複IDはスキップ。
   ============================================================== */
let biCancel = false;
const biProg = msg => { const el=document.getElementById('bi-progress'); if(el) el.textContent = msg; };
const biField = 'font-family:var(--font-mono);font-size:.8rem;width:100%;padding:8px;background:var(--bg3);border:1px solid var(--border);border-radius:var(--radius);color:var(--text)';

function openBulkImport(){
  if(!cmsIsAdmin_()) return toast('この操作は管理者だけができます','error');
  biCancel = false;
  const ov = document.createElement('div');
  ov.className = 'dialog-overlay show'; ov.id = 'bi-overlay'; ov.style.zIndex = 700;
  ov.innerHTML = `<div class="dialog-box" style="max-width:640px;max-height:88vh;overflow-y:auto">
    <h3>⬆ 一括登録 / インポート</h3>

    <div style="margin-top:14px;padding:12px;background:var(--bg3);border-radius:var(--radius)">
      <div style="font-size:.8rem;font-weight:700;margin-bottom:6px">① CSV / 一覧で一括追加（draft）</div>
      <select id="bi-csv-sec" style="${biField};margin-bottom:6px">
        <option value="artist">Artists — name, city, genre</option>
        <option value="festival">Festivals — name, city, dateStart, dateEnd</option>
        <option value="venue">Venues — name, city, area</option>
      </select>
      <textarea id="bi-csv" rows="4" placeholder="1行1件。カンマ区切り。例:&#10;DJ Nobu, CHIBA, TECHNO&#10;Wata Igarashi, TOKYO, TECHNO" style="${biField};resize:vertical"></textarea>
      <div style="margin-top:6px;display:flex;gap:8px"><button class="btn btn-sm btn-blue" onclick="biCsvPreview()">プレビュー</button></div>
      <div id="bi-csv-report" style="margin-top:8px;font-size:.78rem"></div>
    </div>

    <div style="margin-top:12px;padding:12px;background:var(--bg3);border-radius:var(--radius)">
      <div style="font-size:.8rem;font-weight:700;margin-bottom:6px">② 開催回の複製（フェス → 翌年の下書き）</div>
      <select id="bi-dup-fest" style="${biField};margin-bottom:6px"><option value="">読み込み中...</option></select>
      <div style="display:flex;gap:6px;margin-bottom:6px">
        <input id="bi-dup-id" placeholder="新ID (例: rural-2027)" style="${biField}">
        <input id="bi-dup-ds" type="date" style="${biField}">
        <input id="bi-dup-de" type="date" style="${biField}">
      </div>
      <button class="btn btn-sm btn-accent" onclick="biDuplicate()">複製して下書き作成</button>
    </div>

    <div style="margin-top:12px;padding:12px;background:var(--bg3);border-radius:var(--radius)">
      <div style="font-size:.8rem;font-weight:700;margin-bottom:6px">③ 画像URL 一括アップロード（→ Drive）</div>
      <select id="bi-img-target" style="${biField};margin-bottom:6px">
        <option value="artist-image">アーティスト画像</option>
        <option value="festival-image">フェス画像</option>
        <option value="festival-flyer">フェス フライヤー</option>
      </select>
      <textarea id="bi-img" rows="4" placeholder="1行1件「id, 画像URL」。例:&#10;dj-nobu, https://.../nobu.jpg&#10;wata-igarashi, https://.../wata.jpg" style="${biField};resize:vertical"></textarea>
      <div style="margin-top:6px"><button class="btn btn-sm btn-accent" onclick="biImgRun()">アップロード実行</button></div>
    </div>

    <div id="bi-progress" style="margin-top:12px;font-family:var(--font-mono);font-size:.78rem;color:var(--text2);white-space:pre-line"></div>
    <div style="margin-top:14px;display:flex;gap:8px;justify-content:flex-end">
      <button class="btn btn-sm" id="bi-cancel-btn" onclick="biCancel=true" style="display:none">中断</button>
      <button class="btn btn-sm" onclick="document.getElementById('bi-overlay').remove()">閉じる</button>
    </div>
  </div>`;
  ov.addEventListener('click', e=>{ if(e.target===ov) ov.remove(); });
  document.body.appendChild(ov);
  // フェス複製の候補を読み込み
  fetchAllSheets(['FESTIVALS']).then(d=>{
    const sel = document.getElementById('bi-dup-fest'); if(!sel) return;
    biFestRows = (d.FESTIVALS||[]).map(r=>({...r}));
    sel.innerHTML = '<option value="">フェスを選択...</option>' +
      biFestRows.filter(r=>r.id).map(r=>`<option value="${esc(r.id)}">${esc(r.name||r.id)} (${esc(r.date||'')})</option>`).join('');
  }).catch(()=>{ const sel=document.getElementById('bi-dup-fest'); if(sel) sel.innerHTML='<option value="">取得失敗（ログイン確認）</option>'; });
}
let biFestRows = [];

// ---- ① CSV 一括追加 ----
function biParseCsv(section, text){
  const defFields = { artist:['name','city','genre'], festival:['name','city','dateStart','dateEnd'], venue:['name','city','area'] }[section];
  return text.split(/\r?\n/).map(l=>l.trim()).filter(Boolean).map(line=>{
    const parts = line.split(',').map(s=>s.trim());
    const o = {}; defFields.forEach((f,i)=>{ if(parts[i]) o[f]=parts[i]; });
    o.id = slugify(o.name||'');
    if(section==='festival'){ o.date = o.dateStart && o.dateEnd ? o.dateStart+'/'+o.dateEnd : (o.dateStart||''); }
    return o;
  }).filter(o=>o.name && o.id);
}
function biCsvPreview(){
  const section = document.getElementById('bi-csv-sec').value;
  const rows = biParseCsv(section, document.getElementById('bi-csv').value);
  const rep = document.getElementById('bi-csv-report');
  if(!rows.length){ rep.innerHTML = '<span style="opacity:.5">有効な行がありません</span>'; return; }
  rep.innerHTML = 'ID重複チェック中...';
  const sheetName = section.toUpperCase()+'S';
  fetchAllSheets([sheetName]).catch(()=>({})).then(d=>{
    const existing = new Set(((d&&d[sheetName])||[]).map(r=>r.id));
    let dup=0;
    const list = rows.map(r=>{ const isDup=existing.has(r.id); if(isDup)dup++; return `<div style="display:flex;justify-content:space-between;padding:2px 0;${isDup?'opacity:.4':''}"><span>${esc(r.name)} → <code>${esc(r.id)}</code></span>${isDup?'<span style="color:var(--accent);font-size:.7rem">既存・スキップ</span>':''}</div>`; }).join('');
    const addN = rows.length - dup;
    rep.innerHTML = `<div style="max-height:160px;overflow-y:auto;border:1px solid var(--border);border-radius:4px;padding:8px">${list}</div>
      <div style="margin-top:8px;display:flex;justify-content:space-between;align-items:center"><span>${addN}件を追加（draft）／${dup}件スキップ</span>${addN?`<button class="btn btn-sm btn-accent" onclick='biCsvRun(${JSON.stringify(section)})'>${addN}件を追加</button>`:''}</div>`;
    window._biCsvRows = rows; window._biCsvExisting = existing;
  });
}
async function biCsvRun(section){
  const rows = (window._biCsvRows||[]).filter(r=>!window._biCsvExisting.has(r.id));
  if(!rows.length) return;
  if(!confirm(`${rows.length}件を draft として追加します。続行しますか?`)) return;
  biCancel=false; document.getElementById('bi-cancel-btn').style.display='';
  const action = QUICK_ADD_DEFS[section].action;
  let done=0, fail=0;
  for(const r of rows){
    if(biCancel) break;
    biProg(`追加中... ${done+fail+1}/${rows.length}\n${r.name}`);
    try {
      const {dateStart, dateEnd, ...vals} = r;
      const res = await fetch(GAS_URL,{method:'POST',body:JSON.stringify({action, ...vals, status:'draft', __bulk:true})}).then(x=>x.json());
      if(res && res.reason==='forbidden'){ aiFail('まとめて取り込み', 'この操作は管理者だけができます'); throw new Error('__forbidden__'); }
      (res.success||res.status==='ok') ? done++ : fail++;
    } catch(e){ fail++; }
    await new Promise(r=>setTimeout(r,600));
  }
  document.getElementById('bi-cancel-btn').style.display='none';
  biProg(`${biCancel?'中断':'完了'}: ${done}件追加 / ${fail}件失敗`);
  invalidateSheetCache(section);
}

// ---- ② 開催回の複製 ----
async function biDuplicate(){
  const fid = document.getElementById('bi-dup-fest').value;
  const newId = document.getElementById('bi-dup-id').value.trim();
  const ds = document.getElementById('bi-dup-ds').value, de = document.getElementById('bi-dup-de').value;
  if(!fid) return toast('複製元フェスを選択してください','error');
  if(!newId || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(newId)) return toast('新IDを正しい形式で入力（例: rural-2027）','error');
  if((listCache.festival||[]).some(r=>r.id===newId) || biFestRows.some(r=>r.id===newId)) return toast('そのIDは既に存在します','error');
  const src = biFestRows.find(r=>r.id===fid);
  if(!src) return toast('複製元が見つかりません','error');
  if(!confirm(`「${src.name}」を複製して下書き（${newId}）を作成します。ラインナップ等もコピーされます。続行?`)) return;
  const {_row, ...fields} = src;
  const payload = { action: QUICK_ADD_DEFS.festival.action, ...fields, id:newId, status:'draft', __bulk:true,
    date: (ds && de) ? ds+'/'+de : (ds || fields.date || '') };
  biProg('複製中...');
  try {
    const res = await fetch(GAS_URL,{method:'POST',body:JSON.stringify(payload)}).then(x=>x.json());
    if(res && res.reason==='forbidden') aiFail('まとめて取り込み', 'この操作は管理者だけができます');
    else if(res.success||res.status==='ok'){ biProg('✓ 下書きを作成しました: '+newId); invalidateSheetCache('festival'); toast('複製しました（下書き）','success'); }
    else biProg('失敗: '+(res.message||res.error||''));
  } catch(e){ biProg('通信エラー: '+e.message); }
}

// ---- ③ 画像URL 一括アップロード ----
async function biImgRun(){
  const target = document.getElementById('bi-img-target').value; // artist-image / festival-image / festival-flyer
  const section = target.startsWith('artist') ? 'artist' : 'festival';
  const field = target.endsWith('flyer') ? 'flyer' : 'image';
  const pairs = document.getElementById('bi-img').value.split(/\r?\n/).map(l=>l.trim()).filter(Boolean)
    .map(l=>{ const i=l.indexOf(','); return i<0?null:{ id:l.slice(0,i).trim(), url:l.slice(i+1).trim() }; })
    .filter(p=>p && p.id && /^https?:/.test(p.url));
  if(!pairs.length) return toast('「id, 画像URL」を1行ずつ入力してください','error');
  const d = await fetchAllSheets([section.toUpperCase()+'S']).catch(()=>({}));
  const rows = (d[section.toUpperCase()+'S'] || listCache[section] || []);
  const byId = new Map(rows.map(r=>[r.id, r]));
  const valid = pairs.filter(p=>byId.has(p.id));
  const missing = pairs.filter(p=>!byId.has(p.id)).map(p=>p.id);
  if(!valid.length) return toast('該当IDが見つかりません: '+missing.join(', '),'error');
  if(!confirm(`${valid.length}件の画像を Drive にアップロードし、${field} を設定します。${missing.length?'\n（ID不明でスキップ: '+missing.join(', ')+'）':''}\n続行しますか?`)) return;
  biCancel=false; document.getElementById('bi-cancel-btn').style.display='';
  let done=0, fail=0, fellBack=[];
  for(const p of valid){
    if(biCancel) break;
    biProg(`アップロード中... ${done+fail+1}/${valid.length}\n${p.id}`);
    try {
      // まずブラウザ側で圧縮（1920px/webp）。CORS等で不可なら原寸の upload_from_url へ。
      let path=null;
      const c = await compressUrlAndUpload(p.url, target, p.id);
      if(c){ path=c.path; }
      else {
        const up = await gasPostJson_({action:'upload_from_url', imageUrl:p.url, type:target, id:p.id, __bulk:true});
        if(up && up.reason==='forbidden'){ aiFail('まとめて取り込み', 'この操作は管理者だけができます'); throw new Error('__forbidden__'); }
        // webp 化されず原寸で入った分は、同期時に変換されるまでサイトに出ない。
        // 黙って done に混ぜると気づけないので ID を控えて最後に出す。
        if(up.success && up.path){ path=up.path; fellBack.push(p.id); }
      }
      if(path){
        const row = {...byId.get(p.id)}; row[field] = path;
        await bulkSaveRow(section, row, {[field]:path}); done++;
      } else fail++;
    } catch(e){ fail++; }
    await new Promise(r=>setTimeout(r,800));
  }
  document.getElementById('bi-cancel-btn').style.display='none';
  biProg(`${biCancel?'中断':'完了'}: ${done}件設定 / ${fail}件失敗`
    + (fellBack.length ? `\n⚠ ${fellBack.length}件は原寸のままです。画像同期ボタンを押すとwebpへ変換されます: ${fellBack.join(', ')}` : ''));
  if(fellBack.length) toast(`${fellBack.length}件は原寸のままアップロード — 反映は同期後`,'warning');
  invalidateSheetCache(section);
}

function bulkPatchPayload(payload, patch){
  Object.entries(patch).forEach(([key,value])=>{
    const lowerKey=String(key).toLowerCase();
    const matchingKeys=Object.keys(payload).filter(existingKey=>
      String(existingKey).toLowerCase()===lowerKey);
    if(matchingKeys.length){
      matchingKeys.forEach(existingKey=>{ payload[existingKey]=value; });
    } else {
      payload[key]=value;
    }
  });
}

function bulkRowIdentityField(row, latest){
  const hasField=(value, field)=>value && Object.prototype.hasOwnProperty.call(value,field);
  if(hasField(row,'id') && hasField(latest,'id')) return 'id';
  if(hasField(row,'name') && hasField(latest,'name')) return 'name';
  if(hasField(row,'title') && hasField(latest,'title')) return 'title';
  return '';
}

async function bulkSaveRow(section, row, changes){
  /* get_all_sheets は新しい列を落とすため、保存直前に get_sheet で行全体を読む。
     row は検索・AI・画像処理のための古いスナップショットであり、そのまま送らない。 */
  const sheet=SHEET_MAP[section];
  const latestResponse=await fetch(GAS_URL+'?action=get_sheet&sheet='+sheet).then(r=>r.json());
  if(latestResponse.status!=='ok' || !Array.isArray(latestResponse.rows)) throw new Error('最新の行を取得できません');
  const latestRows=canonicalizeRows(latestResponse.rows);
  const latest=latestRows.find(candidate=>String(candidate._row)===String(row._row));
  if(!latest) throw new Error('保存対象の行が見つかりません: '+row._row);
  const identityField=bulkRowIdentityField(row,latest);
  if(!identityField || String(row[identityField]??'').trim() !== String(latest[identityField]??'').trim()){
    throw new Error('行の位置が変わっています。ページを再読み込みしてからやり直してください');
  }
  const patch=changes && typeof changes==='object' ? {...changes} : {};
  if(!Object.keys(patch).length){
    Object.keys(row).forEach(key=>{
      const latestKey=Object.keys(latest).find(latestKey=>
        String(latestKey).toLowerCase()===String(key).toLowerCase());
      if(key.startsWith('_') || !latestKey) return;
      if(JSON.stringify(row[key]) !== JSON.stringify(latest[latestKey])) patch[key]=row[key];
    });
  }
  const payload = { action:'update_row', sheet, row:latest._row, ...latest, __bulk:true };
  delete payload._row;

  /* get_sheet は日付型セルを Date.toString() 形式で返すことがある。
     ARTICLES の日付列は YYYY-MM-DD、公開日時は秒とタイムゾーンを含む正規形に戻す。
     それ以外の列は、列名を把握しないまま日付型セルを書き戻すと
     データを壊すため、変更点を重ねる前に保存を止める。 */
  Object.keys(payload).forEach(key=>{
    if(!/GMT[+-]\d{4}/.test(String(payload[key]))) return;
    const isArticleDate = sheet === 'ARTICLES'
      && /^(date|updatedAt|updated_at|publishAt)$/i.test(key);
    if(!isArticleDate){
      throw new Error('日付型の列 '+key+' があるため一括保存を中止しました');
    }
    payload[key] = sheet === 'ARTICLES' && key.toLowerCase() === 'publishat'
      ? normalizePublishAt(payload[key])
      : fmtDate(payload[key]);
  });

  // 明示的な変更値は、日付型セルの正規化後に重ねてそのまま使う。
  bulkPatchPayload(payload,patch);
  const r = await fetch(GAS_URL,{method:'POST',body:JSON.stringify(payload)}).then(r=>r.json());
  if(r && r.reason==='forbidden'){ aiFail('まとめて処理', 'この操作は管理者だけができます'); throw new Error('__forbidden__'); }
  if(!(r.status==='ok'||r.success)) throw new Error(r.message||'save failed');
  return r;
}
const bulkProg = msg => { const el=document.getElementById('bulk-progress'); if(el) el.textContent = msg; };

async function bulkAiRun(section, field){
  if(!bulkData) return;
  const rows = bulkData[section].filter(r=>r.name && !r[field]);
  if(!rows.length) return;
  if(!confirm(`${rows.length}件に AI 生成を実行し、スプレッドシートに保存します。\nAI を ${rows.length} 回呼び出します（時間・コストがかかります）。\n空欄のみ対象・既存値は変更しません。続行しますか?`)) return;
  bulkCancel = false;
  document.getElementById('bulk-cancel-btn').style.display='';
  let done=0, fail=0;
  for(const row of rows){
    if(bulkCancel){ break; }
    bulkProg(`AI生成中... ${done+fail+1}/${rows.length}\n${row.name}`);
    try {
      const body = { action:'aiGenerate', section, name:row.name, city:row.city||'',
        context: section==='artist'   ? ('genre: '+(row.genre||'')+', country: '+(row.country||''))
               : section==='festival' ? ('location: '+(row.location||'')+', type: '+(row.type||''))
               :                        ('capacity: '+(row.capacity||'')+', type: '+(row.type||'')),
        url: row.url || row.website || '', instagram: row.instagram || '' };
      const d = await fetch(GAS_URL,{method:'POST',body:JSON.stringify(body)}).then(r=>r.json());
      const val = d && (d.bio || d.desc);
      if(d && d.success && val){ row[field]=val; await bulkSaveRow(section,row,{[field]:val}); done++; }
      else fail++;
    } catch(e){ fail++; }
    await new Promise(r=>setTimeout(r,1200)); // レート制限対策
  }
  document.getElementById('bulk-cancel-btn').style.display='none';
  bulkProg(`${bulkCancel?'中断':'完了'}: ${done}件生成 / ${fail}件失敗`);
  ['venue','festival','artist','event','article'].forEach(s=>{listCache[s]=null;});
}

async function bulkGeoRun(section){
  if(!bulkData) return;
  const rows = bulkData[section].filter(r=>r.address && (!r.lat || !r.lng));
  if(!rows.length) return;
  if(!confirm(`${rows.length}件をジオコーディングし、スプレッドシートに保存します。\n住所から座標を取得し、座標が空の行のみ埋めます。続行しますか?`)) return;
  bulkCancel = false;
  document.getElementById('bulk-cancel-btn').style.display='';
  let done=0, fail=0;
  for(const row of rows){
    if(bulkCancel){ break; }
    bulkProg(`ジオコーディング中... ${done+fail+1}/${rows.length}\n${row.name}`);
    try {
      const d = await fetch('https://nominatim.openstreetmap.org/search?format=json&limit=1&q='+encodeURIComponent(row.address)).then(r=>r.json());
      if(Array.isArray(d) && d[0] && d[0].lat && d[0].lon){
        row.lat = parseFloat(d[0].lat).toFixed(4); row.lng = parseFloat(d[0].lon).toFixed(4);
        await bulkSaveRow(section,row,{lat:row.lat,lng:row.lng}); done++;
      } else fail++;
    } catch(e){ fail++; }
    await new Promise(r=>setTimeout(r,1100)); // Nominatim: 1リクエスト/秒 ポリシー順守
  }
  document.getElementById('bulk-cancel-btn').style.display='none';
  bulkProg(`${bulkCancel?'中断':'完了'}: ${done}件座標設定 / ${fail}件失敗`);
  ['venue','festival'].forEach(s=>{listCache[s]=null;});
}

/* ==============================================================
   HOME DASHBOARD
   ============================================================== */
function openHomeDashboard(){
  toast('ダッシュボードを読み込み中…','info');
  fetchAllSheets(['VENUES','FESTIVALS','ARTISTS','EVENTS','ARTICLES']).then(d=>{
    const data={
      artist:d.ARTISTS||[],event:d.EVENTS||[],festival:d.FESTIVALS||[],
      venue:d.VENUES||[],article:d.ARTICLES||[]
    };
    Object.assign(listCache, data);
    renderHomeDashboard(data);
  }).catch(err=>toast('ダッシュボードの読み込みに失敗しました：'+err.message,'error'));
}

/* キャッシュ＋batch 経由で複数シートを取得
   opts.fresh: キャッシュを使わず必ずシートから取り直す（Publish/Export用。
   2026-07-23 のフェス全ページ消失事故の再発防止: 欠落・失敗を握りつぶさない） */
function fetchAllSheets(sheetNames, opts){
  opts = opts || {};
  const SECTION_BY_SHEET = {VENUES:'venue',FESTIVALS:'festival',ARTISTS:'artist',EVENTS:'event',ARTICLES:'article',AUTHORS:'author',EDITIONS:null,LINEUPS:null,PROGRAMS:null};
  const result = {};
  const missing = [];
  sheetNames.forEach(s => {
    const sec = SECTION_BY_SHEET[s];
    const cached = !opts.fresh && sec && readSheetCache(sec);
    if(cached) result[s] = cached;
    else missing.push(s);
  });
  if(!missing.length) return Promise.resolve(result);

  /* opts.perSheet: batch エンドポイントを使わず、1枚ずつ取る。

     Publish 用。batch（get_all_sheets）と単体（get_sheet）で
     **返ってくる列が違っていた。**2026-08-09、記事に追加した
     festivalId / cardRatio / heroRatio / views の4列が、
     編集画面（単体で取得）には出るのに data.js（batch で取得）には
     入らなかった。以前からある title_en などは両方に出ていた。

     公開は頻度が低く、5回に増えても実用上の差は無い。
     **確実に取れる経路を使う。**AUDIT §9-67。 */
  if(opts.perSheet){
    /* **1枚ずつ順番に取る。同時に投げない。**

       Promise.all で5本同時に投げていたが、GAS は同一デプロイへの同時実行に
       制限があり、一部が失敗すると Publish 全体が止まる。
       2026-08-13、シートに紹介文を入れたのに Publish が2回続けて
       コミットまで届かなかった。公開は頻度が低いので、
       速さより確実さを取る。AUDIT §9-80。 */
    return missing.reduce((chain, s) => chain.then(() =>
      fetch(GAS_URL+'?action=get_sheet&sheet='+s).then(r=>r.json()).then(d=>{
        if(d.status!=='ok' || !Array.isArray(d.rows)) throw new Error('シート取得に失敗: '+s+' — '+(d.message||'unknown'));
        result[s] = canonicalizeRows(d.rows);
        const sec = SECTION_BY_SHEET[s];
        if(sec && result[s].length) writeSheetCache(sec, result[s]);
      })
    ), Promise.resolve()).then(()=>result);
  }

  // 不足分は batch エンドポイントで一括取得
  return fetch(GAS_URL+'?action=get_all_sheets&sheets='+missing.join(','))
    .then(r=>r.json()).then(d=>{
      if(d.status==='ok' && d.sheets){
        Object.entries(d.sheets).forEach(([sheet,rows])=>{
          if(!Array.isArray(rows)) return;      // 欠落・不正はresultに入れない（下の検査で検知）
          rows = canonicalizeRows(rows);
          result[sheet] = rows;
          const sec = SECTION_BY_SHEET[sheet];
          if(sec && rows.length) writeSheetCache(sec, rows); // 空をキャッシュに書かない
        });
        // バッチ応答に要求シートが欠けていたら失敗として扱う（黙って空にしない）
        const lost = missing.filter(s => !Array.isArray(result[s]));
        if(lost.length) throw new Error('シート取得に失敗: ' + lost.join(', '));
      } else {
        // batch エンドポイント未対応の GAS にフォールバック
        return Promise.all(missing.map(s=>
          fetch(GAS_URL+'?action=get_sheet&sheet='+s).then(r=>r.json()).then(d=>{
            if(d.status!=='ok' || !Array.isArray(d.rows)) throw new Error('シート取得に失敗: '+s+' — '+(d.message||'unknown'));
            result[s] = canonicalizeRows(d.rows);
            const sec = SECTION_BY_SHEET[s];
            if(sec && result[s].length) writeSheetCache(sec, result[s]);
          })
        )).then(()=>result);
      }
      return result;
    });
}

/* 公開経路で使う任意シート。未作成・一時的な取得失敗では処理を止めず、
   配列として取得できたときだけ data に載せる。呼び出し側から順番に呼ぶことで
   GAS への GET を同時実行しない。 */
function fetchOptionalSheetInto(data, sheet, opts){
  opts = opts || {};
  return fetch(GAS_URL+'?action=get_sheet&sheet='+sheet).then(r=>r.json()).then(x=>{
    if(x.status==='ok' && Array.isArray(x.rows)) data[sheet] = ['LINEUPS','PROGRAMS'].includes(sheet)
      ? scheduleSheetRows_(x.rows) : canonicalizeRows(x.rows);
    else if(opts.warn) console.warn('PROGRAMS を取得できませんでした（シート未作成なら正常）');
    else if(opts.fallback) data[sheet] = opts.fallback;
    return data;
  }).catch(()=>{
    if(opts.warn) console.warn('PROGRAMS を取得できませんでした（シート未作成なら正常）');
    else if(opts.fallback) data[sheet] = opts.fallback;
    return data;
  });
}

function fetchOptionalSheetsInto(data, sheets){
  return sheets.reduce((chain, item) => chain.then(() =>
    fetchOptionalSheetInto(data, item.sheet, item.opts)), Promise.resolve(data));
}
function renderHomeDashboard(data){
  const overlay=document.createElement('div');
  overlay.className='dialog-overlay show';
  overlay.style.zIndex=700;
  // 各セクションのドラフト・低完成度・最近編集集計
  const drafts={};
  const lowQuality={};
  const recent={};
  Object.entries(data).forEach(([section,rows])=>{
    drafts[section]=rows.filter(r=>String(r.status||'').toLowerCase()==='draft');
    lowQuality[section]=rows.map(r=>({r,c:computeCompleteness(section,r)})).filter(x=>x.c.score<70).slice(0,5);
    recent[section]=rows.filter(r=>r.lastEditedAt).sort((a,b)=>String(b.lastEditedAt).localeCompare(String(a.lastEditedAt))).slice(0,3);
  });
  const totalDrafts=Object.values(drafts).reduce((s,a)=>s+a.length,0);
  const totalLow=Object.values(lowQuality).reduce((s,a)=>s+a.length,0);
  const draftHtml=Object.entries(drafts).filter(([_,d])=>d.length).map(([sec,d])=>
    '<div style="margin-bottom:8px"><strong style="font-size:.7rem;font-family:var(--font-mono);letter-spacing:1px;color:var(--text2)">'+sec.toUpperCase()+' ('+d.length+')</strong>'+
    d.slice(0,3).map(r=>'<div style="padding:4px 0 4px 12px;font-size:.8rem"><a style="color:var(--text);cursor:pointer;text-decoration:underline" onclick="closeHomeAndEdit(\''+sec+'\','+r._row+')">'+esc(r.name||r.title||r.id)+'</a></div>').join('')+
    '</div>'
  ).join('') || '<div style="color:var(--text3);font-size:.8rem">No drafts</div>';
  const lowHtml=Object.entries(lowQuality).filter(([_,d])=>d.length).map(([sec,items])=>
    '<div style="margin-bottom:8px"><strong style="font-size:.7rem;font-family:var(--font-mono);letter-spacing:1px;color:var(--text2)">'+sec.toUpperCase()+'</strong>'+
    items.map(({r,c})=>'<div style="padding:4px 0 4px 12px;font-size:.8rem;display:flex;justify-content:space-between"><a style="color:var(--text);cursor:pointer;text-decoration:underline" onclick="closeHomeAndEdit(\''+sec+'\','+r._row+')">'+esc(r.name||r.title||r.id)+'</a><span style="color:var(--accent);font-size:.7rem">'+c.score+'%</span></div>').join('')+
    '</div>'
  ).join('') || '<div style="color:var(--text3);font-size:.8rem">All entries are 70%+ complete 🎉</div>';
  overlay.innerHTML=`<div class="dialog-box" style="max-width:760px;max-height:85vh;overflow-y:auto" id="home-dashboard">
    <h3>🏠 Welcome back, editor</h3>
    <p style="color:var(--text2);margin-bottom:20px">Today's editorial overview</p>
    <div style="display:grid;grid-template-columns:repeat(5,1fr);gap:10px;margin-bottom:20px">
      ${Object.entries(data).map(([sec,rows])=>`<div style="text-align:center;background:var(--bg3);padding:12px;border-radius:var(--radius)"><div style="font-family:var(--font-display);font-size:1.6rem">${rows.length}</div><div style="font-family:var(--font-mono);font-size:.55rem;color:var(--text3);letter-spacing:1px;text-transform:uppercase">${sec}</div></div>`).join('')}
    </div>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:16px">
      <div style="background:var(--bg3);padding:14px;border-radius:var(--radius);border-left:3px solid #999">
        <h4 style="margin-bottom:10px;font-size:.85rem">📝 Drafts (${totalDrafts})</h4>
        ${draftHtml}
      </div>
      <div style="background:var(--bg3);padding:14px;border-radius:var(--radius);border-left:3px solid var(--yellow)">
        <h4 style="margin-bottom:10px;font-size:.85rem">⚠️ Needs Improvement (${totalLow})</h4>
        ${lowHtml}
      </div>
    </div>
    <div class="btn-row" style="margin-top:20px"><button class="btn" onclick="this.closest('.dialog-overlay').remove()">閉じる</button></div>
  </div>`;
  document.body.appendChild(overlay);
}
function closeHomeAndEdit(section, rowNum){
  document.getElementById('home-dashboard')?.closest('.dialog-overlay')?.remove();
  const navBtns = document.querySelectorAll('.sidebar nav button');
  navBtns.forEach(b => { if(b.textContent.toLowerCase().includes(section)) b.click(); });
  setTimeout(() => { editRow(section, rowNum); }, 300);
}

/* ==============================================================
   IMAGE LIBRARY
   ============================================================== */
const IMAGE_SYNC_COOLDOWN_KEY = 'cms_image_sync_cooldown_until';
const IMAGE_SYNC_COOLDOWN_MS = 3 * 60 * 1000;
let imageSyncCooldownTimer = null;

function setImageSyncStatus(message, isError){
  const el=document.getElementById('image-sync-status');
  if(!el)return;
  el.textContent=message||'';
  el.style.display=message?'block':'none';
  el.style.color=isError?'#ff6b6b':'var(--yellow)';
}

function refreshImageSyncButton(){
  const btn=document.getElementById('btn-sync-images');
  if(!btn)return;
  if(imageSyncCooldownTimer){clearTimeout(imageSyncCooldownTimer);imageSyncCooldownTimer=null;}
  const until=Number(localStorage.getItem(IMAGE_SYNC_COOLDOWN_KEY)||0);
  const remaining=Math.max(0,until-Date.now());
  if(remaining>0){
    btn.disabled=true;
    btn.textContent='↻ 同期処理中 ('+Math.ceil(remaining/1000)+'秒)';
    imageSyncCooldownTimer=setTimeout(refreshImageSyncButton,1000);
  }else{
    localStorage.removeItem(IMAGE_SYNC_COOLDOWN_KEY);
    btn.disabled=false;
    btn.textContent='↻ 画像を今すぐ同期';
  }
}

async function triggerImageSync(){
  const btn=document.getElementById('btn-sync-images');
  const until=Number(localStorage.getItem(IMAGE_SYNC_COOLDOWN_KEY)||0);
  if(until>Date.now()){
    refreshImageSyncButton();
    return toast('画像同期はすでに開始されています','info');
  }
  if(btn){btn.disabled=true;btn.textContent='↻ 同期を開始中...';}
  setImageSyncStatus('GitHub Actionsへ同期を依頼しています...',false);
  try{
    const d=await fetch(GAS_URL,{method:'POST',body:JSON.stringify({action:'trigger_image_sync'})}).then(r=>r.json());
    if(d && (d.status==='ok'||d.success)){
      localStorage.setItem(IMAGE_SYNC_COOLDOWN_KEY,String(Date.now()+IMAGE_SYNC_COOLDOWN_MS));
      setImageSyncStatus('同期を開始しました。通常1〜3分で反映されます。',false);
      toast('同期を開始しました。通常1〜3分で反映されます。','success');
      refreshImageSyncButton();
      return;
    }
    throw new Error((d&&d.message)||'同期を開始できませんでした');
  }catch(e){
    setImageSyncStatus('同期開始エラー: '+e.message,true);
    toast('画像同期を開始できませんでした','error');
    if(btn){btn.disabled=false;btn.textContent='↻ 画像を今すぐ同期';}
  }
}

function openImageLibrary(){
    toast('画像を読み込み中…','info');
  Promise.all([
    fetch(GAS_URL+'?action=get_images&type=venues').then(r=>r.json()),
    fetch(GAS_URL+'?action=get_images&type=festivals').then(r=>r.json()),
    fetch(GAS_URL+'?action=get_images&type=artists').then(r=>r.json())
  ]).then(([v,f,a])=>{
    const all=[
      ...((v.images||[]).map(i=>({...i,type:'venues'}))),
      ...((f.images||[]).map(i=>({...i,type:'festivals'}))),
      ...((a.images||[]).map(i=>({...i,type:'artists'})))
    ];
    renderImageLibrary(all);
  }).catch(e=>toast('画像一覧の読み込みに失敗しました：'+e.message,'error'));
}
function renderImageLibrary(images){
  const overlay=document.createElement('div');
  overlay.className='dialog-overlay show';
  overlay.style.zIndex=700;
  overlay.id='img-lib-overlay';
  overlay.innerHTML=`<div class="dialog-box" style="max-width:900px;max-height:85vh;overflow:hidden;display:flex;flex-direction:column">
    <h3>🖼 Image Library (${images.length})</h3>
    <div style="display:flex;gap:8px;margin:12px 0;flex-wrap:wrap">
      <input type="text" id="img-lib-search" placeholder="Filter by name..." oninput="filterImageLibrary()" style="flex:1;min-width:140px;padding:8px;background:var(--bg3);border:1px solid var(--border);border-radius:var(--radius);color:var(--text)">
      <select id="img-lib-type" onchange="filterImageLibrary()" style="padding:8px;background:var(--bg3);border:1px solid var(--border);border-radius:var(--radius);color:var(--text)">
        <option value="all">All Types</option>
        <option value="venues">Venues</option>
        <option value="festivals">Festivals</option>
        <option value="artists">Artists</option>
      </select>
    </div>
    <div id="img-lib-grid" style="overflow-y:auto;flex:1;display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:10px;padding:8px"></div>
    <div class="btn-row" style="margin-top:12px"><button class="btn btn-sm" onclick="this.closest('.dialog-overlay').remove()">閉じる</button></div>
  </div>`;
  document.body.appendChild(overlay);
  window._imgLibAll = images;
  filterImageLibrary();
}
function filterImageLibrary(){
  const all=window._imgLibAll||[];
  const q=(document.getElementById('img-lib-search')?.value||'').toLowerCase();
  const type=document.getElementById('img-lib-type')?.value||'all';
  let filtered=all;
  if(type!=='all') filtered=filtered.filter(i=>i.type===type);
  if(q) filtered=filtered.filter(i=>String(i.name||'').toLowerCase().includes(q));
  const grid=document.getElementById('img-lib-grid');
  if(!grid) return;
  if(!filtered.length){grid.innerHTML='<div style="grid-column:1/-1;text-align:center;padding:40px;color:var(--text3)">No images</div>';return;}
  grid.innerHTML=filtered.map(img=>{
    const path='images/'+img.type+'/'+img.name;
    return `<div style="background:var(--bg3);border:1px solid var(--border);border-radius:var(--radius);overflow:hidden;cursor:pointer" onclick="copyImagePath('${esc(path)}')" title="${esc(path)}">
      <div style="aspect-ratio:1;background:#0a0a0a;display:flex;align-items:center;justify-content:center;overflow:hidden"><img src="${esc(driveThumb(img.url,240))}" loading="lazy" style="width:100%;height:100%;object-fit:cover" onerror="this.style.display='none';this.parentElement.innerHTML='🖼'"></div>
      <div style="padding:6px;font-size:.65rem;font-family:var(--font-mono);color:var(--text2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(img.name)}</div>
      <div style="padding:0 6px 6px;font-size:.6rem;color:var(--text3)">${esc(img.type)}</div>
    </div>`;
  }).join('');
}
function copyImagePath(path){
  navigator.clipboard.writeText(path).then(()=>{
    toast('📋 コピーしました：'+path,'success');
  }).catch(()=>toast('コピーに失敗しました','error'));
}

/* ==============================================================
   STATS DASHBOARD
   ============================================================== */
function openStats(){
  toast('統計を読み込み中…','info');
  fetchAllSheets(['VENUES','FESTIVALS','ARTISTS','EVENTS']).then(d=>{
    const stats = computeStats({
      artists: d.ARTISTS||[], events: d.EVENTS||[], festivals: d.FESTIVALS||[], venues: d.VENUES||[]
    });
    renderStatsDialog(stats);
  }).catch(err => toast('統計の読み込みに失敗しました：'+err.message,'error'));
}
function computeStats(data){
  const byCity = {};
  const byGenre = {};
  const byYear = {};
  const byCountry = {};
  const byMonth = {};
  // 都市別 (Venues + Festivals)
  [...data.venues, ...data.festivals].forEach(r=>{
    const c=String(r.city||'').toUpperCase().trim();
    if(c) byCity[c]=(byCity[c]||0)+1;
  });
  // ジャンル別 (全部)
  [...data.venues, ...data.festivals, ...data.artists].forEach(r=>{
    String(r.genre||'').split(/[·,]/).forEach(g=>{
      const t=g.trim().toUpperCase();
      if(t) byGenre[t]=(byGenre[t]||0)+1;
    });
  });
  // 年別 (Festivals + Events)
  [...data.festivals, ...data.events].forEach(r=>{
    const y=String(r.date||'').substring(0,4);
    if(y.match(/^\d{4}$/)) byYear[y]=(byYear[y]||0)+1;
  });
  // 月別 (Festivals)
  data.festivals.forEach(r=>{
    const m=String(r.date||'').substring(5,7);
    if(m.match(/^\d{2}$/)) byMonth[m]=(byMonth[m]||0)+1;
  });
  // 国別 (Artists)
  data.artists.forEach(r=>{
    const c=String(r.country||'').toUpperCase().trim();
    if(c) byCountry[c]=(byCountry[c]||0)+1;
  });
  return {
    totals: {
      venues: data.venues.length,
      festivals: data.festivals.length,
      artists: data.artists.length,
      events: data.events.length
    },
    byCity, byGenre, byYear, byCountry, byMonth
  };
}
function topN(obj, n){
  return Object.entries(obj).sort((a,b)=>b[1]-a[1]).slice(0,n);
}
function renderStatsDialog(stats){
  const overlay = document.createElement('div');
  overlay.className='dialog-overlay show';
  overlay.style.zIndex=700;
  const bar = (label, count, max) => {
    const w = Math.max(2, (count/max)*100);
    return `<div style="display:flex;align-items:center;gap:8px;padding:4px 0;font-size:.75rem">
      <div style="width:120px;color:var(--text2);font-family:var(--font-mono);font-size:.7rem">${esc(label)}</div>
      <div style="flex:1;background:var(--bg3);border-radius:2px;height:14px;position:relative">
        <div style="width:${w}%;background:var(--accent);height:100%;border-radius:2px"></div>
      </div>
      <div style="width:32px;text-align:right;color:var(--text);font-family:var(--font-mono);font-size:.75rem">${count}</div>
    </div>`;
  };
  const section = (title, entries) => {
    if(!entries.length) return '';
    const max = entries[0][1];
    return `<div style="margin-top:20px"><h4 style="margin-bottom:8px;color:var(--text2);font-family:var(--font-mono);font-size:.7rem;letter-spacing:1px">${title}</h4>${entries.map(([k,v])=>bar(k,v,max)).join('')}</div>`;
  };
  overlay.innerHTML = `<div class="dialog-box" style="max-width:680px;max-height:85vh;overflow-y:auto">
    <h3>📊 Stats Dashboard</h3>
    <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin:20px 0">
      <div style="text-align:center;background:var(--bg3);padding:14px;border-radius:var(--radius)">
        <div style="font-family:var(--font-display);font-size:2rem;color:var(--text)">${stats.totals.festivals}</div>
        <div style="font-family:var(--font-mono);font-size:.6rem;color:var(--text3);letter-spacing:1px">FESTIVALS</div>
      </div>
      <div style="text-align:center;background:var(--bg3);padding:14px;border-radius:var(--radius)">
        <div style="font-family:var(--font-display);font-size:2rem;color:var(--text)">${stats.totals.venues}</div>
        <div style="font-family:var(--font-mono);font-size:.6rem;color:var(--text3);letter-spacing:1px">VENUES</div>
      </div>
      <div style="text-align:center;background:var(--bg3);padding:14px;border-radius:var(--radius)">
        <div style="font-family:var(--font-display);font-size:2rem;color:var(--text)">${stats.totals.artists}</div>
        <div style="font-family:var(--font-mono);font-size:.6rem;color:var(--text3);letter-spacing:1px">ARTISTS</div>
      </div>
      <div style="text-align:center;background:var(--bg3);padding:14px;border-radius:var(--radius)">
        <div style="font-family:var(--font-display);font-size:2rem;color:var(--text)">${stats.totals.events}</div>
        <div style="font-family:var(--font-mono);font-size:.6rem;color:var(--text3);letter-spacing:1px">EVENTS</div>
      </div>
    </div>
    ${section('TOP CITIES', topN(stats.byCity, 8))}
    ${section('TOP GENRES', topN(stats.byGenre, 8))}
    ${section('FESTIVALS BY MONTH', Object.entries(stats.byMonth).sort())}
    ${section('BY YEAR', Object.entries(stats.byYear).sort().reverse().slice(0,5))}
    ${section('ARTISTS BY COUNTRY', topN(stats.byCountry, 5))}
    <div class="btn-row" style="margin-top:24px"><button class="btn" onclick="this.closest('.dialog-overlay').remove()">閉じる</button></div>
  </div>`;
  document.body.appendChild(overlay);
}

/* ==============================================================
   TRASH / UNDO DELETE
   共有ごみ箱はGAS、localStorageは旧版からの移行用だけに使う。
   ============================================================== */
const TRASH_KEY = 'cms_trash_v1';
let trashCache = null;
let trashStartupSyncStarted = false;
const TRASH_SECTION_LABELS = {venue:'会場',festival:'フェス',artist:'アーティスト',event:'イベント',article:'記事',author:'書き手'};
function trashItemLabel_(row){ return row && (row.name || row.title || row.id) || '(名前なし)'; }
function getTrash(){
  try {
    const items=JSON.parse(localStorage.getItem(TRASH_KEY)||'[]'), now=Date.now();
    return items.filter(i=>now-Date.parse(i.deletedAt||'')<30*24*60*60*1000 || now-Number(i.deletedAt||0)<30*24*60*60*1000);
  } catch(e){ return []; }
}
function normalizeTrashItem_(it){
  // 旧ごみ箱では削除日時だけが残り、シートの日時と担当者は移行時の記録。
  const raw=it?.item?.deletedAt;
  const original=typeof raw==='string'?Number(raw):raw;
  if(Number.isFinite(original)&&original>0&&original<Date.parse(it.deletedAt)){
    return {...it,movedAt:it.deletedAt,movedBy:it.deletedBy,migrated:true,
      deletedAt:new Date(original).toISOString(),deletedBy:''};
  }
  return it;
}
async function loadTrash_(){
  const r=await gasPostJson_({action:'cms_trash_list'});
  if(r&&r.status==='ok'){trashCache=(r.items||[]).map(normalizeTrashItem_);renderTrashCount();return trashCache;}
  throw new Error(r&&r.message||'ごみ箱を読み込めませんでした');
}
function scheduleTrashSync_(){
  if(trashStartupSyncStarted)return;
  trashStartupSyncStarted=true;
  migrateLocalTrash_().then(loadTrash_).catch(()=>{});
}
async function migrateLocalTrash_(){
  if(!cmsIsAdmin_())return;
  const queue=getTrash().slice();
  let remaining=queue.slice();
  for(const it of queue){
    const r=await gasPostJson_({action:'cms_trash_add',section:it.section,name:trashItemLabel_(it.row),item:{row:it.row,children:it.children||null,deletedAt:it.deletedAt}});
    if(r&&r.status==='ok'){
      remaining=remaining.filter(x=>x!==it);
      if(remaining.length)localStorage.setItem(TRASH_KEY,JSON.stringify(remaining));else localStorage.removeItem(TRASH_KEY);
    }
  }
}
async function saveDeletedItem(section,row,children){
  const item={row:{...row},children:children?{editions:children.editions.map(r=>({...r})),lineups:children.lineups.map(r=>({...r}))}:null};
  try{
    const r=await gasPostJson_({action:'cms_trash_add',section,name:trashItemLabel_(row),item});
    if(!r||r.status!=='ok')throw new Error(r&&r.message||'保存に失敗しました');
    try{await loadTrash_();}catch(e){}
  }catch(e){
    const items=getTrash();items.unshift({section,row:{...row},children:item.children,deletedAt:Date.now()});
    localStorage.setItem(TRASH_KEY,JSON.stringify(items.slice(0,50)));renderTrashCount();
    toast('ごみ箱への保存に失敗したため、このパソコンだけに控えを残しました','error',6000);
  }
}
function renderTrashCount(){
  const el=document.getElementById('trash-count');if(!el)return;
  const n=trashCache===null?0:trashCache.length;el.textContent=n?'('+n+')':'';
}
function trashAgo_(value){
  const minutes=Math.max(0,Math.floor((Date.now()-Date.parse(value))/60000));
  return minutes<60?minutes+'分前':minutes<1440?Math.floor(minutes/60)+'時間前':Math.floor(minutes/1440)+'日前';
}
async function openTrash(){
  if(!cmsIsAdmin_())return toast('この操作は管理者だけができます','error');
  toast('ごみ箱を読み込み中…','info');
  try{await migrateLocalTrash_();await loadTrash_();}catch(e){aiFail('ごみ箱',e.message);return;}
  if(!trashCache.length)return toast('ごみ箱は空です','info');
  const overlay=document.createElement('div');overlay.className='dialog-overlay show cms-trash-overlay';overlay.style.zIndex=700;
  overlay.innerHTML=`<div class="dialog-box" style="max-width:min(600px,calc(100vw - 24px));max-height:80vh;overflow-y:auto;box-sizing:border-box">
    <h3>${esc('🗑 ごみ箱（'+trashCache.length+'件）')}</h3><p>${esc('削除したデータを30日間保管します。どのパソコン・スマホから開いても同じ中身です。')}</p>
    <div id="trash-list">${trashCache.map(it=>`<div data-trash-entry="${esc(it.id)}" style="padding:10px;border-bottom:1px solid var(--border);display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
      <div style="min-width:0"><strong>${esc(it.name)}</strong><br><span style="color:var(--text3);font-size:.7rem">${esc(TRASH_SECTION_LABELS[it.section]||it.section)} · ${esc(trashAgo_(it.deletedAt))}${it.migrated?' · このパソコンの控えから移したもの（削除した人の記録なし）':it.deletedBy?' · '+esc('削除: '+it.deletedBy):''}</span></div>
      <div style="display:flex;gap:6px;flex-wrap:wrap"><button class="btn btn-sm btn-green" data-trash-id="${esc(it.id)}" data-trash-action="restore">${esc('元に戻す')}</button><button class="btn btn-sm btn-accent" data-trash-id="${esc(it.id)}" data-trash-action="remove">${esc('完全に消す')}</button></div>
    </div>`).join('')}</div><div class="btn-row" style="margin-top:16px"><button class="btn btn-sm" data-trash-close="1">${esc('閉じる')}</button></div></div>`;
  document.body.appendChild(overlay);
  overlay.querySelector('[data-trash-close]').addEventListener('click',()=>overlay.remove());
  overlay.querySelectorAll('[data-trash-action="restore"]').forEach(b=>b.addEventListener('click',()=>restoreTrash(b.dataset.trashId)));
  overlay.querySelectorAll('[data-trash-action="remove"]').forEach(b=>b.addEventListener('click',()=>removeTrashPermanent(b.dataset.trashId)));
}
async function restoreTrash(id){
  const it=(trashCache||[]).find(x=>String(x.id)===String(id));if(!it)return;
  const entry=[...document.querySelectorAll('[data-trash-entry]')].find(el=>el.getAttribute('data-trash-entry')===String(id));
  entry?.querySelectorAll('button').forEach(b=>b.disabled=true);
  const payload={action:'add_'+it.section,...(it.item&&it.item.row||{})};delete payload._row;
  try{
    const added=await gasPostJson_(payload);if(!(added&&(added.status==='ok'||added.success)))throw new Error(added&&added.message||'復元に失敗しました');
    const removed=await gasPostJson_({action:'cms_trash_remove',id});
    if(!removed||removed.status!=='ok')toast('データは戻しましたが、ごみ箱から消せませんでした。ごみ箱を開き直して確認してください','error');
    document.querySelector('.cms-trash-overlay')?.remove();invalidateSheetCache(it.section);
    const active=document.querySelector('.section.active')?.id?.replace('sec-','');if(typeof loadList==='function'&&active===it.section)loadList(it.section,{force:true});
    await loadTrash_();toast('元に戻しました','success');
  }catch(e){aiFail('元に戻す',e.message);entry?.querySelectorAll('button').forEach(b=>b.disabled=false);}
}
async function removeTrashPermanent(id){
  if(!confirm('完全に消しますか？元に戻せなくなります'))return;
  const r=await gasPostJson_({action:'cms_trash_remove',id});
  if(!r||r.status!=='ok')return aiFail('ごみ箱',r&&r.message||'完全に消せませんでした');
  await loadTrash_();document.querySelector('.cms-trash-overlay')?.remove();if(trashCache.length)openTrash();
}

/* ==============================================================
   SUBMIT TO SHEET (new row)
   ============================================================== */
async function submitToSheet(section){
  if (section === 'article') flushArticleEditorSync();
  let payload, autoCreatedEditionYear='';
  if(section==='venue'){
    payload={action:'addVenue',id:g('v-id'),name:g('v-name'),city:g('v-city'),area:g('v-area'),
      type:g('v-type'),subtype:g('v-subtype'),hours:g('v-hours'),hours_en:g('v-hours_en'),name_kana:g('v-name_kana'),access:g('v-access'),access_en:g('v-access_en'),charge:g('v-charge'),charge_en:g('v-charge_en'),features:getSelectedFeatures('v-features').join('; '),image:g('v-image'),imagePosition:g('v-imagePosition'),genre:getSelectedGenres('v-genre').join(', '),
      capacity:g('v-capacity'),address:g('v-address'),address_en:g('v-address_en'),lat:g('v-lat'),lng:g('v-lng'),
      url:g('v-url'),instagram:g('v-instagram'),desc:g('v-desc'),metaDescription:g('v-metaDescription'),metaDescription_en:g('v-metaDescription_en')};
    if(!payload.id||!payload.name){ openVenueFormSectionForField(!payload.id?'v-id':'v-name'); return toast('IDと名前を入れてください','error'); }
  }
  else if(section==='festival'){
    promoteLatestEditionDateToFestivalForm();
    const ds=g('f-dateStart'),de=g('f-dateEnd');
    autoCreatedEditionYear=ensureFestivalEditionForSave(ds,de);
    payload={action:'add_festival',id:g('f-id'),type:g('f-type'),name:g('f-name'),city:g('f-city'),
      country:g('f-country'),COUNTRY:g('f-country'),
      location:g('f-location'),location_ja:g('f-location_ja'),name_ja:g('f-name_ja'),url:g('f-url'),ticketUrl:g('f-ticketUrl'),instagram:g('f-instagram'),
      address:g('f-address'),lat:g('f-lat'),lng:g('f-lng'),date:ds&&de?ds+'/'+de:ds,
      genre:getSelectedGenres('f-genre').join(', '),image:g('f-image'),imagePosition:g('f-imagePosition'),flyer:g('f-flyer'),
      heroGradient:g('f-heroGradient'),desc:g('f-desc'),lineup:cleanLineup(lineups.f).join(', '),
      editions:festivalEditionsForSave()};
    if(!payload.id||!payload.name){ openFormSectionForField(!payload.id?'f-id':'f-name'); return toast('IDと名前を入れてください','error'); }
  }
  else if(section==='artist'){
    payload={action:'add_artist',id:g('a-id'),name:g('a-name'),city:g('a-city'),country:g('a-country'),
      genre:normalizeArtistGenre_(g('a-genre')),image:g('a-image'),imagePosition:g('a-imagePosition'),bio:g('a-bio'),venueIds:g('a-venueIds'),
      instagram:g('a-instagram'),soundcloud:g('a-soundcloud'),bandcamp:g('a-bandcamp'),website:g('a-website'),
      BOOKING_AGENCY:g('a-bookingAgency'),BOOKING_URL:g('a-bookingUrl'),BOOKING_TERRITORY:g('a-bookingTerritory'),
      BOOKING_ASIA_AGENCY:g('a-bookingAsiaAgency'),BOOKING_ASIA_URL:g('a-bookingAsiaUrl'),BOOKING_ASIA_TERRITORY:g('a-bookingAsiaTerritory'),BOOKING_CHECKED:g('a-bookingChecked')};
    if(!payload.id||!payload.name){ openFormSectionForField(!payload.id?'a-id':'a-name'); return toast('IDと名前を入れてください','error'); }
  }
  else if(section==='event'){
    payload={action:'add_event',name:g('e-name'),date:g('e-date'),venue:g('e-venue'),
      city:g('e-city'),time:g('e-time'),desc:g('e-desc'),lineup:lineups.e.join(', '),link:g('e-link')};
    if(!payload.name){ openFormSectionForField('e-name'); return toast('名前を入れてください','error'); }
  }
  else if(section==='article'){
    payload={action:'add_article',id:g('ar-id'),title:g('ar-title'),category:g('ar-category'),
      date:g('ar-date'),updatedAt:g('ar-updatedAt'),updated_at:g('ar-updatedAt'),author:g('ar-author'),image:g('ar-image'),readTime:g('ar-readTime'),
      cardRatio:g('ar-cardRatio'),heroRatio:g('ar-heroRatio'),festivalId:g('ar-festivalId'),festivalRole:g('ar-festivalRole'),artistIds:g('ar-artistIds'),venueIds:g('ar-venueIds'),
      title_en:g('ar-title_en'),excerpt_en:g('ar-excerpt_en'),body_en:g('ar-body_en'),
      views:g('ar-views'),featured:g('ar-featured'),excerpt:g('ar-excerpt'),
      body:getArticleBodyForSave(),tags:g('ar-tags'),status:g('ar-status')};
    const missing = [];
    if(!payload.id) missing.push('ID');
    if(!payload.title) missing.push('Title');
    if(missing.length) return toast(missing.join(' / ')+' が未入力です。入力欄を確認してください', 'error');
    if(!payload.date) payload.date = fmtDate(new Date()); // DATE空のまま公開すると記事詳細が壊れるため
  }
  else if(section==='author'){
    payload={action:'add_author',id:g('au-id'),name:g('au-name'),bio:g('au-bio'),
      image:g('au-image'),instagram:g('au-instagram'),twitter:g('au-twitter'),website:g('au-website')};
    if(!payload.id||!payload.name){ openFormSectionForField(!payload.id?'au-id':'au-name'); return toast('IDと名前を入れてください','error'); }
  }
  // Publishing fields をマージ（author以外）
  if(section !== 'author') Object.assign(payload, getPubFields(section));
  if(section === 'article'){
    if (!requireArticleFestivalRole(payload)) return;
    prepareArticlePayload_(payload);
    if (/\[\[article-(?:card|list):/.test(payload.body + '\n' + payload.body_en)) {
      const error = await articleReferenceSaveError(payload);
      if (error) return aiFail('記事保存', error);
    }
  }
  // バリデーション
  const errors = validateBeforeSave(section, payload);
  if(errors.length){
    return section === 'article' ? aiFail('記事保存', errors[0]) : toast(errors[0], 'error');
  }
  delete payload.__articleVisibilityError;
  if(section === 'festival'){
    const warning=locationLanguageWarning(payload);
    if(warning && !confirm('⚠️ '+warning)) return;
  }
  // Festivalの場合、未登録アーティストを自動でARTISTSに追加
  const unregisteredArtists=(section==='festival')
    ? lineups.f.filter(a=>a.startsWith('?')).map(a=>a.substring(1))
    : [];
  if (unregisteredArtists.length && !confirmUnresolvedArtists(unregisteredArtists)) return;

  // ---- 楽観的UI: 「⏳ syncing」行として即リストに出し、GAS応答は裏で待つ ----
  applyOptimisticInsert(section, payload);
  clearFormDirty();
  if (section === 'article') clearArticleDraft();
  resetForm(section);
  switchTab(section,'list');
  rerenderListFromCache(section);
  toast('保存中...','info');

  fetch(GAS_URL,{method:'POST',body:JSON.stringify(payload)})
    .then(r=>r.json()).then(r=>{
      console.log('Save response:',r);
      if(r.success||r.status==='ok'){
        try {
          toast(savedNextStepMessage_(section, payload), 'success', 6000);
          if(section==='festival' && payload.editions?.length){
            if(autoCreatedEditionYear) toast(autoCreatedEditionYear+'年の開催回を自動で作成しました','success');
            loadEditionsFromSheet(payload.id)
              .then(()=>syncNewFestivalAfterAdd(payload.id, payload.editions))
              .catch(()=>toast('フェスは保存しました。開催回の保存に失敗したので、フェスを開き直して保存してください','error'));
          }
          if(unregisteredArtists.length) notifyUnregisteredArtists(unregisteredArtists);
          // 正式な行番号を取り込むため裏で再読込（syncing 行が実データに置き換わる）
          loadList(section, {force:true});
        } catch(e) {
          console.error('[CMS new-save post-processing]', e);
          aiFail('保存後処理', '保存は完了しましたが、後処理でエラーが発生しました: '+(e?.message || e));
        }
      } else {
        const msg=r.message||r.error||'Save failed';
        console.error('Save failed:',r);
        toast('保存失敗: '+msg+' — リストを再読込します','error');
        invalidateSheetCache(section);
        loadList(section, {force:true});
      }
    })
    .catch(e=>{
      console.error('Save error:',e);
      toast('通信エラー: '+e.message+' — リストを再読込します','error');
      invalidateSheetCache(section);
      loadList(section, {force:true});
    });
}

/* 楽観的挿入: 行番号が確定するまで __syncing フラグ付きでキャッシュ先頭に追加 */
function applyOptimisticInsert(section, payload){
  if(!listCache[section]) listCache[section] = [];
  const {action, ...fields} = payload;
  listCache[section].unshift({...fields, _row: -1, __syncing: true});
}

/* ==============================================================
   QUICK ADD — 最小フィールドで即保存 → あとから詳細を追記
   大量登録時期のための2段階フロー。保存は draft ステータス。
   ============================================================== */
const QUICK_ADD_DEFS = {
  venue: { title: 'Venue クイック追加', action: 'addVenue', fields: [
    { key: 'name', label: 'Name', ph: 'e.g. CLUB METRO', required: true, slugSource: true },
    { key: 'id',   label: 'ID (URL slug)', ph: 'nameから自動生成', required: true },
    { key: 'city', label: 'City', ph: 'e.g. KYOTO' },
    { key: 'area', label: 'Area', ph: 'e.g. SHIMOGYO' },
    { key: 'type', label: 'Type', kind: 'select', options: [['club','Club'],['bar','Bar'],['livehouse','Livehouse']], value: 'club' },
  ]},
  festival: { title: 'Festival クイック追加', action: 'add_festival', fields: [
    { key: 'name', label: 'Name', ph: 'e.g. RURAL', required: true, slugSource: true },
    { key: 'id',   label: 'ID (URL slug)', ph: 'nameから自動生成', required: true },
    { key: 'dateStart', label: 'Date Start', type: 'date' },
    { key: 'dateEnd',   label: 'Date End', type: 'date' },
    { key: 'city', label: 'City / Pref', ph: 'e.g. NIIGATA' },
  ]},
  artist: { title: 'Artist クイック追加', action: 'add_artist', fields: [
    { key: 'name', label: 'Name', ph: 'e.g. DJ NOBU', required: true, slugSource: true },
    { key: 'id',   label: 'ID (URL slug)', ph: 'nameから自動生成', required: true },
    { key: 'city', label: 'City', ph: 'e.g. TOKYO' },
    { key: 'genre', label: 'Genre', ph: 'e.g. TECHNO' },
  ]},
  event: { title: 'Event クイック追加', action: 'add_event', fields: [
    { key: 'name', label: 'Name', ph: 'e.g. FUTURE TERROR', required: true },
    { key: 'date', label: 'Date', type: 'date' },
    { key: 'venue', label: 'Venue', ph: 'e.g. WOMB' },
    { key: 'city', label: 'City', ph: 'e.g. TOKYO' },
  ]},
};

function openQuickAdd(section){
  const def = QUICK_ADD_DEFS[section];
  if (!def) return;
  closeQuickAdd();
  const overlay = document.createElement('div');
  overlay.id = 'quick-add-modal';
  overlay.className = 'dialog-overlay show';
  const fieldsHtml = def.fields.map(f => `
    <div style="margin-bottom:12px">
      <label style="display:block;font-family:var(--font-mono);font-size:.65rem;letter-spacing:.15em;text-transform:uppercase;color:var(--text3);margin-bottom:5px">${f.label}${f.required ? '<span class="req-star">*</span>' : ''}</label>
      ${f.kind === 'select' ? `<select id="qa-${f.key}" style="width:100%;padding:9px 12px;background:var(--bg3);border:1px solid var(--border);border-radius:var(--radius);color:var(--text);font-size:.9rem">${f.options.map(([value,label])=>`<option value="${value}"${value===(f.value||'')?' selected':''}>${label}</option>`).join('')}</select>` : `<input type="${f.type||'text'}" id="qa-${f.key}" placeholder="${f.ph||''}" style="width:100%;padding:9px 12px;background:var(--bg3);border:1px solid var(--border);border-radius:var(--radius);color:var(--text);font-size:.9rem">`}
    </div>`).join('');
  overlay.innerHTML = `
    <div class="dialog-box" style="max-width:440px">
      <h3>⚡ ${def.title}</h3>
      <p style="margin-bottom:16px">最小情報で draft 保存。詳細はあとから追記できます。</p>
      ${fieldsHtml}
      <div class="btn-row" style="margin-top:16px">
        <button class="btn btn-sm" onclick="closeQuickAdd()">キャンセル</button>
        <button class="btn btn-sm btn-yellow" onclick="submitQuickAdd('${section}', true)">保存して次を追加</button>
        <button class="btn btn-sm btn-accent" onclick="submitQuickAdd('${section}', false)">保存して閉じる</button>
      </div>
    </div>`;
  overlay.addEventListener('click', e => { if (e.target === overlay) closeQuickAdd(); });
  document.body.appendChild(overlay);
  // name → id 自動生成（手動編集したら追従を止める）
  const nameEl = document.getElementById('qa-name');
  const idEl = document.getElementById('qa-id');
  if (nameEl && idEl) {
    idEl.addEventListener('input', () => { idEl.dataset.userEdited = '1'; });
    nameEl.addEventListener('input', () => {
      if (idEl.dataset.userEdited !== '1') idEl.value = slugify(nameEl.value);
    });
  }
  // Enter で「保存して次を追加」/ Esc で閉じる
  overlay.addEventListener('keydown', e => {
    if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); submitQuickAdd(section, true); }
    if (e.key === 'Escape') closeQuickAdd();
  });
  if (nameEl) nameEl.focus();
}

function closeQuickAdd(){
  const el = document.getElementById('quick-add-modal');
  if (el) el.remove();
}

function submitQuickAdd(section, keepOpen){
  const def = QUICK_ADD_DEFS[section];
  if (!def) return;
  const values = {};
  for (const f of def.fields) {
    const v = (document.getElementById('qa-'+f.key)?.value || '').trim();
    if (f.required && !v) return toast(f.label + ' は必須です', 'error');
    values[f.key] = v;
  }
  // festival: dateStart/dateEnd → date に統合
  if (section === 'festival') {
    const ds = values.dateStart, de = values.dateEnd;
    values.date = ds && de ? ds + '/' + de : (ds || '');
    delete values.dateStart; delete values.dateEnd;
  }
  const payload = { action: def.action, ...values, status: 'draft' };

  // 楽観的挿入 → リストに即表示、GAS応答は裏で
  applyOptimisticInsert(section, payload);
  rerenderListFromCache(section);
  toast('保存中…（下書き）', 'info');

  fetch(GAS_URL, { method: 'POST', body: JSON.stringify(payload) })
    .then(r => r.json()).then(r => {
      if (r.success || r.status === 'ok') {
        toast('⚡ 追加しました（下書き）', 'success');
        loadList(section, { force: true });
      } else {
        toast('追加失敗: ' + (r.message || r.error || '') + ' — リストを再読込します', 'error');
        invalidateSheetCache(section);
        loadList(section, { force: true });
      }
    })
    .catch(e => {
      toast('通信エラー: ' + e.message, 'error');
      invalidateSheetCache(section);
      loadList(section, { force: true });
    });

  if (keepOpen) {
    // フィールドをクリアして連続入力
    def.fields.forEach(f => {
      const el = document.getElementById('qa-'+f.key);
    if (el) { el.value = ''; delete el.dataset.userEdited; }
      if (el && f.value) el.value = f.value;
    });
    document.getElementById('qa-name')?.focus();
  } else {
    closeQuickAdd();
    switchTab(section, 'list');
  }
}

/**
 * 名前から ID を作る。matchArtist の slug 化と同じ規則。
 * 非 ASCII が落ちる場合は null を返し、自動登録の対象から外す。
 * ID 化で消えると原形に戻せないため、人にローマ字表記を決めてもらう
 * （research_festival.mjs の slugify と同じ判断）。
 */
function artistIdFromName(name){
  const n = String(name||'').trim();
  if(!n) return null;
  if(/[^\x00-\x7f]/.test(n)) return null;
  const id = n.toLowerCase().replace(/[\s_]+/g,'-').replace(/[^a-z0-9-]/g,'')
              .replace(/-+/g,'-').replace(/^-+|-+$/g,'');
  return /^[a-z0-9]+(-[a-z0-9]+)*$/.test(id) ? id : null;
}

/**
 * 未登録のまま保存されたアーティストを知らせるだけ。登録はしない。
 *
 * 以前は autoRegisterArtists() で自動登録していたが、LINEUP に名前を書くだけで
 * ARTISTS が際限なく増え、「Techno Japan として扱いたいアーティストのみ登録する」
 * 方針と衝突した。実際にローカル出演者38件を後から削除している。
 *
 * 未解決アクトはリンクなしで名前が表示されるだけで、サイトは壊れない。
 * 登録するかどうかは編集判断なので、人が選ぶ。
 */
function notifyUnregisteredArtists(names){
  const list = names.map(n => String(n).trim()).filter(Boolean);
  if(!list.length) return;
  toast('未登録のまま保存: ' + list.join(' / ')
    + '（掲載したいアーティストは Artists から登録してください）', 'info');
}

function confirmUnresolvedArtists(names){
  const lines=names.map(name=>{
    const c=suggestArtistCandidates(name);
    return '・'+name+(c.length?'\n  候補: '+c.map(x=>x.name+' ['+x.id+']').join(' / '):'\n  候補なし');
  }).join('\n');
  return confirm('⚠️ LINEUP に未照合の表記があります。原文のまま保存しますか？\n\n'+lines+'\n\n候補は入力欄のタグから明示的に採用できます。');
}

/**
 * LINEUP に書かれた未登録アーティストを一括登録する。
 *
 * ⚠ 現在どこからも呼ばれていない。自動登録は方針として無効化した（上記）。
 *   オプトインで復活させる場合に備えて実装は残す。表記は保持される。
 *
 *
 * 引数は「?タグから ? を外した元の表記」。以前はこれを ID とみなし、
 * ID から名前を機械的に復元していた:
 *     id.replace(/-/g,' ').replace(/\b\w/g, c => c.toUpperCase())
 * このため公式表記が失われた（TKO→Tko / HAAi→Haai / Ben UFO→Ben Ufo /
 * of→Of / Adhémar→Adh Mar）。ARTISTS 100件中30件がこの被害を受けている。
 * 詳細は AUDIT_TECHNO_JAPAN.md §9-25。
 *
 * 元の表記をそのまま NAME に使い、ID は名前から生成する。
 */
function autoRegisterArtists(names){
  const targets=[], skipped=[];
  names.forEach(n=>{
    const id=artistIdFromName(n);
    if(id) targets.push({id, name:String(n).trim()}); else skipped.push(n);
  });
  if(skipped.length){
    toast('ID を自動生成できないため未登録: '+skipped.join(' / ')
      +'（ローマ字表記を決めて手動で追加してください）','error');
  }
  if(!targets.length) return;
  let done=0;
  targets.forEach(({id,name})=>{
    fetch(GAS_URL,{method:'POST',body:JSON.stringify({action:'add_artist',id:id,name:name})})
      .then(r=>r.json()).then(r=>{
        done++;
        if(r.status==='ok') {
          ARTIST_DB.push({id:id,name:name});
          ARTIST_LIST.push(id);
        }
        if(done===targets.length){
          toast(done+'組の出演者を自動登録しました','success');
          // ?プレフィックスを除去してタグを更新
          lineups.f=lineups.f.map(a=>a.startsWith('?')?a.substring(1):a);
          renderLineupTags('f');
        }
      }).catch(()=>{done++});
  });
}

/* ==============================================================
   EXPORT DATA.JS
   ============================================================== */
/* ==============================================================
   ARTICLE EDIT HISTORY — body のバージョン履歴
   ============================================================== */
function showArticleHistory(){
  const articleId = (document.getElementById('ar-id')?.value || '').trim();
  if (!articleId) return toast('IDが必要です（保存済み記事のみ履歴表示可能）', 'error');
  toast('履歴を取得中…', 'info');
  fetch(GAS_URL, {
    method: 'POST',
    body: JSON.stringify({ action: 'get_article_history', articleId: articleId })
  }).then(r=>r.json()).then(d=>{
    if (d.status !== 'ok') return toast('履歴取得失敗: '+(d.message||''), 'error');
    if (!d.versions || !d.versions.length) return toast('この記事の履歴はまだありません', 'info');
    renderArticleHistoryModal(d.versions);
  }).catch(e=>toast('履歴の取得に失敗しました：'+e.message, 'error'));
}

function renderArticleHistoryModal(versions){
  const existing = document.getElementById('history-modal');
  if (existing) existing.remove();
  const modal = document.createElement('div');
  modal.id = 'history-modal';
  modal.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.7);z-index:9999;display:flex;align-items:center;justify-content:center;padding:24px';
  const inner = document.createElement('div');
  inner.style.cssText = 'background:var(--bg2);border:1px solid var(--border);border-radius:8px;padding:24px;max-width:760px;width:100%;max-height:80vh;overflow-y:auto;box-shadow:0 12px 40px rgba(0,0,0,.6)';
  inner.innerHTML = '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:20px"><div style="font-family:var(--font-mono);font-size:.7rem;letter-spacing:.15em;text-transform:uppercase;color:var(--text3)">📜 編集履歴 ('+versions.length+'件)</div><button class="btn btn-sm" onclick="document.getElementById(\'history-modal\').remove()">✕ Close</button></div>';
  versions.forEach((v, i) => {
    const card = document.createElement('div');
    card.style.cssText = 'border:1px solid var(--border);border-radius:6px;padding:14px;margin-bottom:10px;background:var(--bg3)';
    const ts = formatHistoryTimestamp(v.savedAt);
    const preview = (v.body||'').replace(/<[^>]+>/g,' ').replace(/\s+/g,' ').trim().slice(0, 200);
    card.innerHTML =
      '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">' +
        '<div style="font-family:var(--font-mono);font-size:.7rem;color:var(--text2)">' +
          '<strong style="color:var(--text)">' + esc(ts) + '</strong>' +
          (v.title ? ' · ' + esc(v.title) : '') +
        '</div>' +
        '<button class="btn btn-sm btn-yellow" data-idx="'+i+'">↩ Restore</button>' +
      '</div>' +
      '<div style="font-size:.85rem;color:var(--text2);line-height:1.5">' + esc(preview) + (preview.length >= 200 ? '...' : '') + '</div>';
    card.querySelector('button').onclick = () => {
      if (!confirm('この履歴で本文を上書きします（現在の本文は次回保存時に履歴に残ります）。続行しますか?')) return;
      setArticleBody(v.body || '');
      markFormDirty();
      modal.remove();
      toast('履歴から復元しました（「変更を保存」でスプレッドシートに保存）', 'success');
    };
    inner.appendChild(card);
  });
  modal.appendChild(inner);
  modal.addEventListener('click', e => { if (e.target === modal) modal.remove(); });
  document.body.appendChild(modal);
}

function formatHistoryTimestamp(iso){
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  const Y=d.getFullYear(), M=String(d.getMonth()+1).padStart(2,'0'), D=String(d.getDate()).padStart(2,'0');
  const h=String(d.getHours()).padStart(2,'0'), m=String(d.getMinutes()).padStart(2,'0');
  return Y+'-'+M+'-'+D+' '+h+':'+m;
}

/* ==============================================================
   AI TITLE SUGGEST — 本文からタイトル候補を3案生成
   ============================================================== */
/* AI 機能の失敗は、3秒で消えるトーストにしか出ていなかった。

   AI が動かないときに知りたいのは「動かない」ではなく**理由**で、
   それは GAS が返す message にしか入っていない。
     ・ANTHROPIC_API_KEY not set   … GAS のキー未設定
     ・Claude API 400: ...          … モデル名・上限などの指定ミス
     ・Claude API 401: ...          … キーが無効
     ・長すぎて途中で切れました        … 本文が長すぎる
   どれも対処がまったく違うのに、読む前に消えていた。

   2026-08-10、「AI タイトル生成と翻訳が動かない」の原因を追う際、
   コード・結線・認証・GAS の単体検査はすべて正常で、
   **実行時の message だけが分からず前に進めなかった。**
   消えない・選んでコピーできる形で出す。AUDIT §9-70。 */
function aiFail(where, message){
  const msg = String(message || 'unknown');
  console.error('[AI] ' + where + ': ' + msg);
  toast(where + 'に失敗しました', 'error');
  const old = document.getElementById('ai-error-modal');
  if (old) old.remove();
  const modal = document.createElement('div');
  modal.id = 'ai-error-modal';
  modal.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.7);z-index:9999;display:flex;align-items:center;justify-content:center;padding:24px';
  const inner = document.createElement('div');
  inner.style.cssText = 'background:var(--bg2);border:1px solid var(--border);border-radius:8px;padding:24px;max-width:640px;width:100%';
  const head = document.createElement('div');
  head.style.cssText = 'font-family:var(--font-mono);font-size:.7rem;letter-spacing:.15em;text-transform:uppercase;color:var(--text3);margin-bottom:12px';
  head.textContent = '⚠️ ' + where + 'に失敗しました';
  const pre = document.createElement('pre');
  pre.style.cssText = 'white-space:pre-wrap;word-break:break-all;user-select:text;background:var(--bg3);border:1px solid var(--border);padding:12px;font-size:.78rem;margin:0 0 16px';
  pre.textContent = msg;
  const hint = document.createElement('div');
  hint.style.cssText = 'font-size:.75rem;color:var(--text3);margin-bottom:16px;line-height:1.7';
  /* 代表的な原因には対処を添える。AI 以外（Publish 等）からも呼ぶ。 */
  hint.textContent = /not set/i.test(msg)
    ? 'GAS のスクリプト プロパティに ANTHROPIC_API_KEY が設定されていません。'
    : /Claude API 40[13]/.test(msg)
      ? 'API キーが無効か、権限がありません。GAS のキーを確認してください。'
      : /Claude API 400/.test(msg)
        ? 'モデル名か上限トークン数の指定が通っていません。GAS の CLAUDE_MODEL / MAX_TOKENS を確認してください。'
        : /シート取得に失敗/.test(msg)
          ? 'スプレッドシートを読めませんでした。もう一度試すと通ることがあります。'
            + '続く場合は、この文言をそのまま共有してください。'
          : /認証|auth/i.test(msg)
            ? 'ログインが切れている可能性があります。ページを再読み込みして入り直してください。'
            : 'この文言をそのまま共有してください。原因の切り分けに必要です。';
  const btn = document.createElement('button');
  btn.className = 'btn btn-sm';
  btn.textContent = '閉じる';
  btn.onclick = () => modal.remove();
  inner.append(head, pre, hint, btn);
  modal.appendChild(inner);
  modal.addEventListener('click', (e) => { if (e.target === modal) modal.remove(); });
  document.body.appendChild(modal);
}

function aiTitleSuggest(){
  /* 先に本文を確定させる。

     エディタの内容が ar-body に入るのは 300ms の debounce 後
     （scheduleArticleEditorSync）。本文を書いてすぐ押すと ar-body がまだ空で、
     「先に本文を書いてください」で止まる。**書いてあるのに動かない**ように見える。
     翻訳（aiTranslateBody）は flush していたが、こちらと要約が漏れていた。
     2026-08-09 報告 / AUDIT §9-62。 */
  flushArticleEditorSync();
  const bodyHtml = (document.getElementById('ar-body')?.value || '').trim();
  if (!bodyHtml || bodyHtml === '<p><br></p>') return toast('先に本文を書いてください', 'error');
  const text = bodyHtml.replace(/<[^>]+>/g,' ').replace(/&nbsp;/g,' ').replace(/&[a-z]+;/g,' ').replace(/\s+/g,' ').trim();
  toast('✨ タイトル候補を生成中...', 'info');
  fetch(GAS_URL, {
    method: 'POST',
    body: JSON.stringify({ action: 'ai_summarize', mode: 'titles', text: text.slice(0,8000) })
  }).then(r=>r.json()).then(d=>{
    if (d.status === 'ok' && d.text) {
      const candidates = d.text.split(/\n+/).map(s=>s.replace(/^[\d.\-\)・*]\s*/,'').replace(/^[「『"']/,'').replace(/[」』"']$/,'').trim()).filter(Boolean).slice(0,3);
      if (!candidates.length) return toast('候補が空でした', 'error');
      showTitleCandidates(candidates);
    } else {
      aiFail('タイトル候補の生成', d.message);
    }
  }).catch(e=>{ aiFail('タイトル候補の生成', e.message); });
}

function showTitleCandidates(candidates){
  // シンプルなオーバーレイ表示
  const existing = document.getElementById('title-candidate-modal');
  if (existing) existing.remove();
  const modal = document.createElement('div');
  modal.id = 'title-candidate-modal';
  modal.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.7);z-index:9999;display:flex;align-items:center;justify-content:center;padding:24px';
  const inner = document.createElement('div');
  inner.style.cssText = 'background:var(--bg2);border:1px solid var(--border);border-radius:8px;padding:24px;max-width:600px;width:100%;box-shadow:0 12px 40px rgba(0,0,0,.6)';
  inner.innerHTML = '<div style="font-family:var(--font-mono);font-size:.7rem;letter-spacing:.15em;text-transform:uppercase;color:var(--text3);margin-bottom:16px">✨ タイトル候補（クリックで採用）</div>';
  candidates.forEach(c => {
    const b = document.createElement('button');
    b.className = 'btn';
    b.style.cssText = 'display:block;width:100%;text-align:left;margin-bottom:8px;padding:12px 16px;font-size:.9rem;line-height:1.4';
    b.textContent = c;
    b.onclick = () => {
      document.getElementById('ar-title').value = c;
      onArticleTitleInput();
      modal.remove();
      toast('タイトルを設定しました', 'success');
    };
    inner.appendChild(b);
  });
  const close = document.createElement('button');
  close.className = 'btn btn-sm';
  close.innerHTML = cmsButtonLabel_('閉じる','Cancel');
  close.style.cssText = 'margin-top:8px';
  close.onclick = () => modal.remove();
  inner.appendChild(close);
  modal.appendChild(inner);
  modal.addEventListener('click', e => { if (e.target === modal) modal.remove(); });
  document.body.appendChild(modal);
}

/* ==============================================================
   AI SUMMARIZE — 本文から excerpt / meta description を AI 生成
   mode: 'excerpt' | 'excerpt-en' | 'meta'
   ============================================================== */
/* ---------- AI 翻訳（GAS 側の ai_translate を呼ぶ） ---------- */
/* AI翻訳がプレーンテキスト欄にMarkdown装飾を付けて返すことがある
   （2026-09-10 に TITLE_EN へ「**タイトル**」が混入して公開された）。
   文中の記号は残し、全体を包む装飾だけを剥がす。 */
function stripMarkdownDecorations_(text){
  let t = String(text).trim();
  t = t.replace(/^```[a-z]*\n?/, '').replace(/\n?```$/, '').trim(); // コードフェンス
  t = t.replace(/^#{1,6}\s+/, '');                                   // 見出し記号
  // 文中にも同じ記号がある場合は包み記号ではないので触らない
  for (const [re, delim] of [[/^\*\*([\s\S]+)\*\*$/, '**'], [/^\*([\s\S]+)\*$/, '*'], [/^__([\s\S]+)__$/, '__'], [/^_([\s\S]+)_$/, '_']]) {
    const m = t.match(re);
    if (m && !m[1].includes(delim)) { t = m[1].trim(); break; }
  }
  return t;
}

function aiTranslate_(text, target, isHtml){
  return gasPostJson_({ action: 'ai_translate', text: String(text).slice(0, 12000), target: target, html: !!isHtml })
    .then(d => {
      if (d && d.status === 'ok' && d.text && !isHtml) d.text = stripMarkdownDecorations_(d.text);
      return d;
    });
}

/* 記事の空欄になっている英語フィールドを一括生成する。
   既存の英語訳は上書きせず、本文はHTML構造を保ったまま翻訳する。 */
async function generateEnglishArticleFields() {
  flushArticleEditorSync();
  const button = document.getElementById('ar-english-all-generate');
  const fields = [
    { source: 'ar-title', target: 'ar-title_en', label: 'Title (EN)', html: false },
    { source: 'ar-excerpt', target: 'ar-excerpt_en', label: 'Excerpt (EN)', html: false },
    { source: 'ar-body', target: 'ar-body_en', label: 'Body (EN)', html: true }
  ];
  const candidates = fields.filter(field => {
    const source = (document.getElementById(field.source)?.value || '').trim();
    const target = (document.getElementById(field.target)?.value || '').trim();
    return source && target === '' && (!field.html || source !== '<p><br></p>');
  });
  if (!candidates.length) return toast('一括生成できる空欄の英語フィールドはありません', 'info');
  if (!confirm(`英語版 ${candidates.length}項目を生成します。入力済みの英語欄は変更しません。続行しますか？`)) return;

  if (button) {
    button.disabled = true;
    button.textContent = '✨ 英語版を生成中…';
  }
  let completed = 0;
  let failed = 0;
  try {
    for (const field of candidates) {
      const source = (document.getElementById(field.source)?.value || '').trim();
      toast(`✨ ${field.label}を生成中… ${completed + 1}/${candidates.length}`, 'info');
      try {
        const result = await aiTranslate_(source, 'en', field.html);
        if (result?.status !== 'ok' || !result.text?.trim()) throw new Error(result?.message || '翻訳結果が空です');
        const target = document.getElementById(field.target);
        if (target) target.value = result.text.trim();
        if (field.target === 'ar-body_en') renderEnglishBodyAltEditor();
        completed++;
      } catch (error) {
        failed++;
        console.warn('English article field generation failed', field.target, error);
      }
    }
    if (completed) markFormDirty();
    toast(`英語版を${completed}項目生成しました${failed ? `（${failed}項目は失敗。再実行できます）` : ''}。内容を確認して保存してください`, failed ? 'error' : 'success');
  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = '✨ 英語版を一括生成';
    }
  }
}

function aiTranslateField(srcId, dstId, target){
  const src = (document.getElementById(srcId)?.value || '').trim();
  if (!src) return toast('先に元のテキストを入力してください', 'error');
  toast('✨ 翻訳中...', 'info');
  aiTranslate_(src, target, false).then(d => {
    if (d.status === 'ok' && d.text){
      document.getElementById(dstId).value = d.text.trim();
      markFormDirty();
      toast('翻訳しました — 内容を確認してください', 'success');
    } else aiFail('翻訳', d.message);
  }).catch(e => aiFail('翻訳', e.message));
}

function aiTranslateBody(){
  flushArticleEditorSync();
  const src = (document.getElementById('ar-body')?.value || '').trim();
  if (!src || src === '<p><br></p>') return toast('先に本文を書いてください', 'error');
  toast('✨ 本文を英訳中...（長い記事は少し時間がかかります）', 'info');
  aiTranslate_(src, 'en', true).then(d => {
    if (d.status === 'ok' && d.text){
      document.getElementById('ar-body_en').value = d.text.trim(); renderEnglishBodyAltEditor();
      markFormDirty();
      toast('英訳完了 — 内容を確認して保存してください', 'success');
    } else aiFail('翻訳', d.message);
  }).catch(e => aiFail('翻訳', e.message));
}

function aiSummarize(mode){
  // タイトル候補と同じ理由で、読む前に確定させる（AUDIT §9-62）。
  flushArticleEditorSync();
  const bodyHtml = (document.getElementById('ar-body')?.value || '').trim();
  const title = (document.getElementById('ar-title')?.value || '').trim();
  if (!bodyHtml || bodyHtml === '<p><br></p>') return toast('先に本文を書いてください', 'error');

  const text = bodyHtml.replace(/<[^>]+>/g,' ').replace(/&nbsp;/g,' ').replace(/&[a-z]+;/g,' ').replace(/\s+/g,' ').trim();
  const targetId = mode === 'meta' ? 'ar-metaDescription' : 'ar-excerpt';
  const targetEl = document.getElementById(targetId);
  if (!targetEl) return toast('入力欄が見つかりません：'+targetId, 'error');

  const btnLabel = mode === 'meta' ? 'AI Meta' : (mode === 'excerpt-en' ? 'AI Excerpt EN' : 'AI Excerpt');
  toast('✨ '+btnLabel+' 生成中...', 'info');

  gasPostJson_({
    action: 'ai_summarize',
    mode: mode,
    title: title,
    text: text.slice(0, 8000)  // 安全のため上限
  }).then(d=>{
    if (d.status === 'ok' && d.text) {
      targetEl.value = d.text.trim();
      // char count 更新（meta description）
      if (mode === 'meta' && typeof updateCharCount === 'function') updateCharCount('ar-metaDescription', 160);
      markFormDirty();
      toast('✨ 生成完了', 'success');
    } else {
      aiFail('タイトル候補の生成', d.message);
    }
  }).catch(e=>{
    console.error('AI summarize error:', e);
    aiFail('要約の生成', e.message);
  });
}

/* ---------- SEO入力の効率化 ---------- */
// 非記事セクション: Description/Bio から Meta Description をAI生成
function aiMetaGenerate(p, section){
  const descField = section === 'artist' ? 'bio' : 'desc';
  const text = (g(p+'-'+descField) || '').replace(/\s+/g,' ').trim();
  if(!text) return toast('先に' + (section==='artist'?'プロフィール':'説明') + 'を入力してください','error');
  toast('✨ AIメタ情報を生成中…','info');
  fetch(GAS_URL,{method:'POST',body:JSON.stringify({
    action:'ai_summarize', mode:'meta',
    title: g(p+'-name') || '',
    text: text.slice(0, 8000)
  })}).then(r=>r.json()).then(d=>{
    if(d.status==='ok' && d.text){
      setVal(p+'-metaDescription', d.text.trim());
      updateCharCount(p+'-metaDescription', 160);
      markFormDirty();
      toast('✨ 生成完了 — 内容を確認してください','success');
    } else aiFail('AI 生成', d.message);
  }).catch(e=>aiFail('AI 生成', e.message));
}

// フォーム内のジャンル/都市/タイプ等からタグ候補をワンクリック追加
function suggestTags(p, section){
  let cands = [];
  if(section === 'venue' || section === 'festival'){
    cands = getSelectedGenres(p+'-genre').concat([g(p+'-city'), g(p+'-type')]);
  } else if(section === 'artist'){
    cands = (g('a-genre')||'').split(/[\/·,、・]+/).concat([g('a-city'), g('a-country')]);
  } else if(section === 'event'){
    cands = [g('e-city'), g('e-venue')];
  } else if(section === 'article'){
    cands = [g('ar-category')];
  }
  cands = cands.map(s=>String(s||'').trim()).filter(Boolean);
  if(!cands.length) return toast('候補が見つかりません（ジャンル/都市を先に入力）','error');
  const before = (tagState[p]||[]).length;
  cands.forEach(t=>addTag(p, t));
  const added = (tagState[p]||[]).length - before;
  if(added > 0){ markFormDirty(); toast(added+'件のタグを追加しました','success'); }
  else toast('すべて追加済みです','info');
}

/* ---------- ID入力の自動slug化（§1.1: 小文字英数字とハイフンのみ） ---------- */
document.addEventListener('input', e=>{
  const t = e.target;
  if(!t.id || !/^(v|f|a|ar|au)-id$/.test(t.id)) return;
  const cleaned = t.value.toLowerCase().replace(/\s+/g,'-').replace(/[^a-z0-9-]/g,'').replace(/-{2,}/g,'-');
  if(cleaned !== t.value){
    const pos = t.selectionStart;
    const diff = t.value.length - cleaned.length;
    t.value = cleaned;
    try{ t.setSelectionRange(Math.max(0,pos-diff), Math.max(0,pos-diff)); }catch(_){}
  }
});
// フォーカスが外れたら前後ハイフンを除去（入力中は "dj-" のような途中状態を許す）
document.addEventListener('change', e=>{
  const t = e.target;
  if(!t.id || !/^(v|f|a|ar|au)-id$/.test(t.id)) return;
  const trimmed = t.value.replace(/^-+|-+$/g,'');
  if(trimmed !== t.value) t.value = trimmed;
});

function buildFullDataJs(d){
  const lines=[];
  lines.push(dataJsHeader());
  lines.push(buildArtistsJs(d.ARTISTS||[]));
  lines.push(buildEventsJs(d.EVENTS||[]));
  lines.push(buildFestivalsJs(d.FESTIVALS||[]));
  lines.push(buildVenuesJs(d.VENUES||[]));
  lines.push(buildArticlesJs(d.ARTICLES||[]));
  if(Array.isArray(d.PROGRAMS)) lines.push(buildProgramsJs(d.PROGRAMS));
  return lines.join('\n\n');
}

/* ハブは詳細ページで使う本文・開催履歴を読まない。
   まず既存の buildFullDataJs で data.js と同じ正規化を行い、そこから
   ハブで不要な11項目だけを落とす。buildFullDataJs 自体は変更しない。 */
function buildHubDataJs(d){
  /* ⚠ new Function / eval は使わないこと。CMS の CSP は
     script-src 'self' 'unsafe-inline' で unsafe-eval を許していないため、
     ブラウザ上で実行すると Publish が「CSP違反」で失敗する（2026-09-15 実際に発生）。
     入力行のキー名は buildFullDataJs の出力キーと同じなので、
     **入力側で不要項目を落としてから** buildFullDataJs を通す。 */
  const omit = (rows, keys) => (rows || []).map((row) => {
    const copy = Object.assign({}, row);
    keys.forEach((key) => { delete copy[key]; });
    return copy;
  });
  const lite = Object.assign({}, d, {
    ARTISTS: omit(d.ARTISTS, ['BOOKING_AGENCY','booking_agency','BOOKING_URL','booking_url','BOOKING_TERRITORY','booking_territory','BOOKING_ASIA_AGENCY','booking_asia_agency','BOOKING_ASIA_URL','booking_asia_url','BOOKING_ASIA_TERRITORY','booking_asia_territory','BOOKING_CHECKED','booking_checked']),
    FESTIVALS: omit(d.FESTIVALS, ['desc', 'desc_en', 'editions', 'sound']),
    VENUES: omit(d.VENUES, ['gallery','hours','hours_en','charge','charge_en','galleryPosition']),
    ARTICLES: omit((d.ARTICLES || []).filter((article) => isArticleLiveCms(article)), ['body', 'body_en']),
  });
  const hubHeader = `/* ==========================================================
   TECHNO JAPAN — HUB DATA

   Lightweight shared data for hub pages. Detail-only content stays in data.js.
   ========================================================== */`;
  return buildFullDataJs(lite).replace(dataJsHeader(), hubHeader);
}

/* Publish前サニティチェック（2026-07-23 フェス全消失事故の再発防止）。
   主要シートが 0件、または前回Publish時から半分以下に減っていたら中断する。
   前回件数は localStorage に保存（初回は 0件チェックのみ）。 */
function publishSanityCheck(d){
  const CORE = ['FESTIVALS','ARTISTS','VENUES','ARTICLES']; // EVENTSは意図的に空があり得る
  const counts = {};
  CORE.concat(['EVENTS']).forEach(k => counts[k] = (d[k]||[]).length);
  const zero = CORE.filter(k => counts[k] === 0);
  if(zero.length) return {ok:false, message:'⛔ '+zero.join(', ')+' が0件です。シート取得に失敗している可能性が高いためPublishを中断しました。リロード後に再試行してください。'};
  // build-image-derivatives.py の ARTICLE_HERO_IMAGE 対象外だと、3比率の
  // 切り抜きが揃わず check_jsonld が失敗する。画像の同期待ちは pipeline に任せる。
  const imageIssues=[];
  for(const r of articlesForDataJs(d.ARTICLES)){
    const id=String(r.id||'').trim();
    if(!id) continue;
    const image=articleImagePath(r.image);
    if(/^\/?images\/(?:festivals|artists|venues|articles)\/[^/"'\s?\\]+\.webp$/.test(image)) continue;
    const reason=!image.trim() ? 'メイン画像が空欄です'
      : isExternalArticleImage(image) ? '外部サイトの画像URLです'
      : 'サイトで使えない画像の場所または形式です（'+Array.from(String(r.image)).slice(0,80).join('')+'）';
    imageIssues.push('  ・「'+(String(r.title||'').trim()||id)+'」 — '+reason);
  }
  if(imageIssues.length){
    const detail=imageIssues.slice(0,10).join('\n')
      +(imageIssues.length>10?'\n  …他 '+(imageIssues.length-10)+' 件':'');
    return {ok:false, message:'⛔ メイン画像を直す必要がある記事があります。このまま公開すると、サイト全体の更新が止まります。\n'
      +detail+'\n\nCMS の記事編集で、メイン画像をアップロードし直すか、画像一覧から選んで保存してから、もう一度公開してください。'};
  }
  let prev = null;
  try { prev = JSON.parse(localStorage.getItem('tj_publish_counts')||'null'); } catch(_){}
  if(prev){
    const dropped = CORE.filter(k => typeof prev[k]==='number' && prev[k] > 0 && counts[k] < prev[k] * 0.5);
    if(dropped.length){
      const detail = dropped.map(k => k+': '+prev[k]+'→'+counts[k]).join(' / ');
      if(!confirm('⚠️ 前回Publishから件数が大幅に減っています。\n'+detail+'\n\n意図した削除でなければキャンセルしてください。続行しますか?')) return {ok:false, message:'Publishをキャンセルしました'};
    }
  }
  // FESTIVALS の DATE 検証。
  // 2026-07-22 の Publish で1件の DATE が失われ、festivals.html の
  // getYearFromDate が undefined.split() で落ちて一覧が10日間表示されなかった。
  // JS 側は防御済みなのでもう落ちないが、DATE が無いフェスは月グループを
  // 作れず一覧から消える（＝サイトから見えなくなる）ため、公開前に知らせる。
  const dateIssues = (d.FESTIVALS||[]).map(f => {
    const id = (f.ID || f.id || '').trim();
    const raw = (f.DATE != null ? f.DATE : f.date);
    // Date型セルの検出。DATA_SCHEMA は DATE を YYYY-MM-DD の「文字列」と定めているが、
    // Sheets が日付と解釈できた値（単日入力）はセルが日付書式になり、GAS の
    // getValues() が Date オブジェクトを返す。複数日 "A/B" は解釈できず文字列のまま。
    //
    // ここが唯一の関門である理由: 公開CSV は Date型セルを表示書式に従って
    // "2025-09-07" と文字列化して出すため、CSV 経由の fetch-data.mjs では
    // セルの型を原理的に判別できない（gviz も列単位の型しか返さない）。
    // 型のまま値を受け取れるのは GAS 経由の CMS だけなので、検出はここでしかできない。
    // 書き出しは fmtDate() が正規化するので data.js やサイトは壊れないが、
    // 放置すると生値を読む箇所が増えたときに再発する。
    if (raw instanceof Date) {
      return isNaN(raw.getTime())
        ? { id, reason: 'DATE が不正な日付型セル' }
        : { id, reason: 'DATE が日付型セル（要「書式なしテキスト」化）→ ' + fmtDate(raw) };
    }
    const v = String(raw == null ? '' : raw).trim();
    if(!v) return { id, reason: 'DATE 未入力' };
    // "YYYY-MM-DD" または "YYYY-MM-DD/YYYY-MM-DD"（スキーマ §2.3）
    const ok = v.split('/').every(p => /^\d{4}-\d{2}-\d{2}$/.test(p.trim()));
    return ok ? null : { id, reason: 'DATE 形式不正 "'+v+'"' };
  }).filter(Boolean);
  if(dateIssues.length){
    const detail = dateIssues.slice(0,10).map(x => '  ・'+x.id+' — '+x.reason).join('\n')
      + (dateIssues.length>10 ? '\n  …他 '+(dateIssues.length-10)+' 件' : '');
    if(!confirm('⚠️ DATE に問題があるフェスが '+dateIssues.length+' 件あります。\n'
      +detail
      +'\n\n未入力・形式不正のものはフェス一覧に表示されません（詳細ページは残ります）。'
      +'\n形式は YYYY-MM-DD または YYYY-MM-DD/YYYY-MM-DD の「文字列」です。'
      +'\n日付型セルは公開時に自動で正規化されるためサイトは壊れませんが、'
      +'\nD列を「書式なしテキスト」にして入力し直すのが正しい状態です。'
      +'\n\nこのまま公開しますか?')) return {ok:false, message:'Publishをキャンセルしました（DATEを修正してください）'};
  }
  // 出演者が「フェス共通の LINEUP 列」にだけ入っていて、最新開催回の lineup が
  // 空のフェスを検出する。詳細ページの開催回ラインナップは EDITIONS 側しか
  // 見ないため、この状態だと最新回の出演者がサイトに表示されない。
  // 2026-09-11 に11フェスで発生（AUDIT参照）。入力先の間違いに公開前に気づかせる。
  const lineupPlacementIssues = (d.FESTIVALS||[]).map(f => {
    const id = (f.ID || f.id || '').trim();
    const brand = String(f.LINEUP ?? f.lineup ?? '').split(',').map(s => s.trim()).filter(Boolean);
    if (!brand.length) return null;
    let eds = [];
    try {
      const raw = f.EDITIONS ?? f.editions;
      eds = typeof raw === 'string' ? JSON.parse(raw || '[]') : (raw || []);
    } catch (_) { return null; }  // JSON不正は別の検査の担当
    if (!Array.isArray(eds) || !eds.length) return null;
    const latest = [...eds].sort((a, b) => {
      const ap = editionKeyParts(a.editionKey || a.year || a.EDITION), bp = editionKeyParts(b.editionKey || b.year || b.EDITION);
      return bp.year - ap.year || bp.seq - ap.seq;
    })[0];
    if (!latest || (latest.lineup || []).length) return null;
    return { id, year: latest.year, brand: brand.length };
  }).filter(Boolean);
  if (lineupPlacementIssues.length) {
    const detail = lineupPlacementIssues.slice(0, 10).map(x =>
      '  ・' + x.id + ' — 最新' + x.year + '回のLINEUPが空（共通LINEUP列には' + x.brand + '組）').join('\n');
    if (!confirm('⚠️ 出演者が「フェス共通のLINEUP列」にだけ入っているフェスが '
      + lineupPlacementIssues.length + ' 件あります。\n' + detail
      + '\n\nこの状態だと詳細ページの最新開催回にラインナップが表示されません。'
      + '\nFESTIVAL編集のEditionsで該当の開催回を選び、そのLINEUP欄へ入力するのが正しい場所です。'
      + '\n\nこのまま公開しますか?')) {
      return { ok: false, message: 'Publishをキャンセルしました（開催回のLINEUPを確認してください）' };
    }
  }
  const locationIssues=(d.FESTIVALS||[]).map(f=>({
    id:(f.ID||f.id||'').trim(),
    location:String(f.LOCATION??f.location??'').trim(),
    locationJa:String(f.location_ja??f.LOCATION_JA??f.locationJa??'').trim()
  })).filter(f=>f.location && f.locationJa
    && /[\u3040-\u30ff\u3400-\u9fff]/.test(f.location)
    && /^[\x00-\x7F]*$/.test(f.locationJa));
  if(locationIssues.length){
    const detail=locationIssues.slice(0,10).map(x=>'  ・'+x.id+' — LOCATION='+x.location+' / location_ja='+x.locationJa).join('\n')
      +(locationIssues.length>10?'\n  …他 '+(locationIssues.length-10)+' 件':'');
    if(!confirm('⚠️ LOCATION / location_ja の文字種逆転が '+locationIssues.length+' 件あります。\n'
      +detail+'\n\nLOCATION = 英語・ローマ字表記\nLocation (JA) = 日本語表記\n\nこのまま公開しますか?'))
      return {ok:false, message:'Publishをキャンセルしました（LOCATION / location_ja を確認してください）'};
  }
  /* EDITIONS / LINEUPS の ID 重複。

     重複があると fetch-data.mjs が「エラー」で書き出しを止めるため、
     **Publish は必ず失敗する。**ところが CMS 側は今まで EDITIONS を
     見ていなかったので、押した時点では成功したように見え、
     20分後に CI が赤くなって初めて分かった。

     2026-08-09 は synapse-festival-2026 の1行が消し漏れており、
     **丸1日、Publish が同じ理由で失敗し続けていた**（§9-66）。
     押す前に、行番号まで出して止める。

     EDITIONS を取れなかったときは黙って通す（この検査のために
     Publish 自体を止めない）。 */
  const dupIssues=[];
  if(Array.isArray(d.EDITIONS)){
    // LINEUPS は同じ EDITION_ID が何行あっても正しい（出演者ごとに1行）ので見ない。
    const seen=new Map();
    d.EDITIONS.forEach(r=>{
      const id=String(r.EDITION_ID||'').trim();
      if(!id) return;
      if(!seen.has(id)) seen.set(id,[]);
      seen.get(id).push(Number(r._row)||0);
    });
    seen.forEach((rows,id)=>{ if(rows.length>1) dupIssues.push({id,rows}); });
  }
  if(dupIssues.length){
    const detail=dupIssues.slice(0,10).map(x=>
      '  ・EDITIONS "'+x.id+'" — '+(x.rows.filter(Boolean).map(r=>r+'行目').join(' と ') || x.rows.length+'行')).join('\n')
      +(dupIssues.length>10?'\n  …他 '+(dupIssues.length-10)+' 件':'');
    return {ok:false, message:'⛔ 同じ ID の行が重複しています。このまま公開すると必ず失敗します。\n'
      +detail+'\n\nスプレッドシートで、どちらか一方の行を削除してから再実行してください。'};
  }
  if(Array.isArray(d.PROGRAMS)){
    const seenPrograms=new Map(), dupPrograms=[];
    d.PROGRAMS.forEach(r=>{ const id=String(r.PROGRAM_ID||'').trim(); if(!id || String(r.STATUS||'').toLowerCase()==='draft' || String(r.STATUS||'').toLowerCase()==='archived') return; if(!seenPrograms.has(id)) seenPrograms.set(id,[]); seenPrograms.get(id).push(Number(r._row)||0); });
    seenPrograms.forEach((rows,id)=>{ if(rows.length>1) dupPrograms.push({id,rows}); });
    if(dupPrograms.length){ const detail=dupPrograms.slice(0,10).map(x=>'  ・PROGRAMS "'+x.id+'" — '+x.rows.filter(Boolean).map(r=>r+'行目').join(' と ')).join('\n'); return {ok:false,message:'⛔ PROGRAM_ID が重複しています。\n'+detail}; }
  }

  /* EDITIONS の FESTIVAL_ID 参照。

     2026-09-14 / 09-15 に4回、この参照切れで Publish が CI で落ちた。
     CMS は EDITIONS を取っているのに参照を見ていなかったため、押した後
     20分してから失敗が分かっていた。押す前に止める（docs/design/PUBLISH_RELIABILITY_2026-09-25.md M3）。

     EDITIONS を取れなかったときは黙って通す（この検査のために
     Publish 自体を止めない）。 */
  const refIssues=[];
  if(Array.isArray(d.EDITIONS)){
    // 公開扱いの判定は fetch-data.mjs の isPublished と同じ規則にする:
    // published → 公開 / draft・archived → 非公開 / 空欄 → 公開（PUBLISH_EMPTY_STATUS=true）。
    // FESTIVALS は 34 件が STATUS 空欄で公開中（2026-09-25 実測）。空欄を非公開と
    // 扱うと、それを指す開催回がすべて「下書き参照」で止まり、Publish できなくなる。
    const pubOf = v => { const s=String(v==null?'':v).trim().toLowerCase(); return s==='published' ? true : (s==='draft'||s==='archived') ? false : true; };
    const festivals = new Map((d.FESTIVALS||[]).map(f => {
      const id=String(f.ID||f.id||'').trim();
      return [id, pubOf(f.STATUS!=null?f.STATUS:f.status)];
    }).filter(([id]) => id));
    d.EDITIONS.forEach(r=>{
      const id=String(r.EDITION_ID||'').trim();
      const fid=String(r.FESTIVAL_ID||'').trim();
      if(!festivals.has(fid)) refIssues.push({id,fid,row:Number(r._row)||0,reason:'FESTIVAL_ID参照切れ'});
      else if(pubOf(r.STATUS!=null?r.STATUS:r.status) && !festivals.get(fid))
        refIssues.push({id,fid,row:Number(r._row)||0,reason:'下書きのフェスを参照'});
    });
  }
  if(refIssues.length){
    const detail=refIssues.slice(0,10).map(x=>
      '  ・EDITIONS "'+x.id+'" — FESTIVAL_ID "'+x.fid+'" '+x.reason+'（'+x.row+'行目）').join('\n')
      +(refIssues.length>10?'\n  …他 '+(refIssues.length-10)+' 件':'');
    return {ok:false, message:'⛔ 開催回（EDITIONS）の参照が切れています。このまま公開すると必ず失敗します。\n'
      +detail+'\n\nスプレッドシートの EDITIONS で FESTIVAL_ID を FESTIVALS の ID に合わせるか、行を削除してから再実行してください。'};
  }

  /* 列名の綴り違いで、値が黙って捨てられていないか。

     CMS はシートの列名を**完全一致**で読む。1文字でも違うと、
     エラーも警告も出さずにその列を無視する。
     シートには値が入っているのに、サイトには出ない——という形になり、
     入力した側からは原因がまったく見えない。

     2026-08-09、記事の festivalId がこの形で行方不明になった。
     `VIEWS`（シート）と `views`（CMS）も同じ状態で放置されている。

     全ての未知の列を警告すると、メモ用の列などで毎回鳴ってうるさい。
     **「惜しい」列だけを指す。**大小文字・記号・空白を取り除いた形が
     既知の項目と一致するものだけ挙げる。AUDIT §9-68。 */
  const ARTICLE_FIELDS = ['id','title','title_en','excerpt','excerpt_en','body','body_en',
    'category','date','updatedAt','author','authorId','image','cardRatio','heroRatio','festivalId','festivalRole','artistIds','venueIds',
    'featured','views','readTime','tags','status','metaDescription','publishAt','ogImage','editorNotes'];
  const norm = s => String(s).toLowerCase().replace(/[^a-z0-9]/g,'');
  const known = new Map(ARTICLE_FIELDS.map(f => [norm(f), f]));
  const nameIssues = [];
  if(Array.isArray(d.ARTICLES) && d.ARTICLES.length){
    const columns = new Set();
    d.ARTICLES.forEach(r => Object.keys(r||{}).forEach(k => columns.add(k)));
    columns.forEach(col => {
      if(col === '_row' || ARTICLE_FIELDS.includes(col)) return;
      const hit = known.get(norm(col));
      if(!hit) return;
      /* canonicalizeRows が正しい綴りの別名を足しているなら、値は読めている。
         大文字小文字の違いは取得経路の都合（§9-69）であって、
         シートの誤りではない。**ここで「直してください」と言ってはいけない。**
         実際 2026-08-09 に readtime / metadescription / festivalid を
         誤って「綴りが違う」と報告し、シートを直させるところだった。 */
      if(d.ARTICLES.some(r => r && r[hit] !== undefined)) return;
      nameIssues.push({sheet:col, expected:hit});
    });
  }
  if(nameIssues.length){
    const detail = nameIssues.map(x => '  ・"'+x.sheet+'" → "'+x.expected+'" が正しい綴りです').join('\n');
    if(!confirm('⚠️ 列名が違うため、CMS が読めていない列があります。\n'
      +detail+'\n\nこの列に入力した値は、シートにあってもサイトには出ません。\n'
      +'ARTICLES シートの1行目（見出し）を、上の綴りに直してください。\n\n'
      +'このまま公開しますか?')) return {ok:false, message:'Publishをキャンセルしました（列名を直してください）'};
  }

  return {ok:true, counts};
}

function parsePublishSections_(text){
  const sections = ['FESTIVALS','ARTISTS','VENUES','ARTICLES','EVENTS'];
  const maskStrings = (value) => {
    let out='', quote='', escaped=false, lineComment=false, blockComment=false;
    for(let i=0;i<String(value).length;i++){
      const c=value[i], n=value[i+1];
      if(lineComment){out+=c==='\n'?'\n':' ';if(c==='\n')lineComment=false;continue;}
      if(blockComment){out+=c==='\n'?'\n':' ';if(c==='*'&&n==='/'){out+=' ';i++;blockComment=false;}continue;}
      if(quote){out+=c==='\n'?'\n':' ';if(escaped)escaped=false;else if(c==='\\')escaped=true;else if(c===quote)quote='';continue;}
      if(c==='/'&&n==='/'){out+='  ';i++;lineComment=true;continue;}
      if(c==='/'&&n==='*'){out+='  ';i++;blockComment=true;continue;}
      if(c==='"'||c==="'"||c==='`'){out+=' ';quote=c;continue;} out+=c;
    } return out;
  };
  const arrayBody=(value,name)=>{const start=value.indexOf('const '+name+' = [');if(start<0)throw new Error('const '+name+' = [ がありません');const open=value.indexOf('[',start),masked=maskStrings(value);let depth=0;for(let i=open;i<masked.length;i++){if(masked[i]==='[')depth++;else if(masked[i]===']'&&--depth===0)return value.slice(open+1,i);}throw new Error('配列の終端 ] がありません');};
  const objects=(body)=>{const masked=maskStrings(body),result=[];let brace=0,begin=-1;for(let i=0;i<masked.length;i++){if(masked[i]==='{'){if(brace===0)begin=i;brace++;}else if(masked[i]==='}'){brace--;if(brace<0)throw new Error('オブジェクトの括弧が不正です');if(brace===0)result.push(body.slice(begin,i+1));}}if(brace!==0)throw new Error('オブジェクトの括弧が閉じていません');return result;};
  const parse=(value,name)=>objects(arrayBody(String(value||''),name)).map((item,index)=>{const masked=maskStrings(item),fields=new Map(),starts=[];let m;const re=/^    ([A-Za-z_$][\w$]*):[ \t]*/gm;while((m=re.exec(masked)))starts.push({key:m[1],start:m.index});starts.forEach((field,i)=>{const colon=item.indexOf(':',field.start);let v=item.slice(colon+1,i+1<starts.length?starts[i+1].start:item.length).trim().replace(/,\s*$/,'').trim();fields.set(field.key,v);});const raw=fields.get('id');return {id:raw?raw.replace(/^"|"$/g,''):'#'+(index+1),fields};});
  return Object.fromEntries(sections.map(name=>[name,parse(text,name)]));
}

function pendingRowValue_(row, key){
  if(!row) return '';
  const actual=Object.keys(row).find(k=>k.toLowerCase()===String(key).toLowerCase());
  return actual==null?'':row[actual];
}
function pendingDate_(value){
  const d=new Date(value); if(!value||isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('ja-JP',{timeZone:'Asia/Tokyo',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(d);
}
function buildPendingChanges_(liveText,newText,sheets){
  const names={FESTIVALS:'フェス',ARTISTS:'アーティスト',VENUES:'会場',ARTICLES:'記事',EVENTS:'イベント'};
  let live,next; try{live=parsePublishSections_(liveText);next=parsePublishSections_(newText);}catch(e){return {changes:[],drafts:[],error:e.message};}
  const rowsBySection=Object.fromEntries(Object.entries(sheets||{}).map(([k,v])=>[k,Array.isArray(v)?v:[]]));
  const rowFor=(section,id)=>rowsBySection[section]?.find(row=>String(pendingRowValue_(row,'id')||pendingRowValue_(row,'ID')).trim()===String(id).trim());
  const make=(section,kind,id)=>{const row=rowFor(section,id)||{};return {section,kind,id,label:String(pendingRowValue_(row,section==='ARTICLES'?'title':'name')||id),by:String(pendingRowValue_(row,'lastEditedBy')||''),at:String(pendingRowValue_(row,'lastEditedAt')||'')};};
  const changes=[];
  Object.keys(names).forEach(section=>{const before=new Map((live[section]||[]).map(x=>[x.id,x])),after=new Map((next[section]||[]).map(x=>[x.id,x]));after.forEach((_,id)=>{if(!before.has(id))changes.push(make(section,'add',id));else{const a=before.get(id).fields,b=after.get(id).fields;const keys=new Set([...a.keys(),...b.keys()]);if([...keys].some(k=>a.get(k)!==b.get(k)))changes.push(make(section,'change',id));}});before.forEach((_,id)=>{if(!after.has(id))changes.push(make(section,'remove',id));});});
  const cutoff=Date.now()-7*24*60*60*1000; const drafts=[];
  ['ARTICLES','FESTIVALS','ARTISTS','VENUES'].forEach(section=>(rowsBySection[section]||[]).forEach(row=>{const status=String(pendingRowValue_(row,'status')).toLowerCase(),at=new Date(pendingRowValue_(row,'lastEditedAt')).getTime();if(status==='draft'&&at>=cutoff)drafts.push({...make(section,'change',pendingRowValue_(row,'id')),at:String(pendingRowValue_(row,'lastEditedAt')||'')});}));
  drafts.sort((a,b)=>new Date(b.at)-new Date(a.at));
  return {changes,drafts:drafts.slice(0,10),names};
}

function buildRecentChanges_(sheets, trashItems, nowMs){
  const map={ARTICLES:'article',FESTIVALS:'festival',ARTISTS:'artist',VENUES:'venue',EVENTS:'event'};
  const cutoff=Number(nowMs)-30*24*60*60*1000, out=[];
  Object.entries(map).forEach(([sheet,section])=>(Array.isArray(sheets?.[sheet])?sheets[sheet]:[]).forEach(row=>{
    const rawAt=pendingRowValue_(row,'lastEditedAt'), atMs=new Date(rawAt).getTime();
    if(!rawAt||!Number.isFinite(atMs)||atMs<cutoff||atMs>Number(nowMs))return;
    const id=String(pendingRowValue_(row,'id')||'').trim();
    const title=section==='article'?pendingRowValue_(row,'title'):pendingRowValue_(row,'name');
    out.push({section,sheet,id,label:String(title||id),status:String(pendingRowValue_(row,'status')||''),by:String(pendingRowValue_(row,'lastEditedBy')||'').trim(),at:String(rawAt),atMs,kind:'change',row});
  }));
  (Array.isArray(trashItems)?trashItems:[]).forEach(item=>{
    const rawAt=item?.deletedAt, atMs=new Date(rawAt).getTime();
    if(!rawAt||!Number.isFinite(atMs)||atMs<cutoff||atMs>Number(nowMs))return;
    const section=map[String(item?.sheet||'').toUpperCase()]||String(item?.section||''); if(!map[item?.section?.toUpperCase()]&&!['article','festival','artist','venue','event'].includes(section))return;
    const row=item?.item?.row||item?.row||null, id=String(pendingRowValue_(row,'id')||item?.id||'').trim();
    const label=item?.name||item?.title||pendingRowValue_(row,'title')||pendingRowValue_(row,'name')||id;
    const by=item.migrated?'':String(item.deletedBy||item.by||'').trim();
    out.push({section,sheet:String(section).toUpperCase()+'S',id,label:String(label||id),status:'',by,migrated:!!item.migrated,at:String(rawAt),atMs,kind:'remove',row:null});
  });
  return out.sort((a,b)=>b.atMs-a.atMs).filter((x,i,a)=>a.findIndex(y=>y.kind===x.kind&&y.section===x.section&&y.id===x.id)===i).slice(0,200);
}

const RECENT_SECTION_LABELS_={article:'記事',festival:'フェス',artist:'アーティスト',venue:'会場',event:'イベント'};
function recentRelative_(atMs,nowMs){const n=Math.max(0,Math.floor((nowMs-atMs)/60000));return n<60?n+'分前':n<1440?Math.floor(n/60)+'時間前':Math.floor(n/1440)+'日前';}
function recentJstMidnight_(nowMs){const p=new Intl.DateTimeFormat('en-US',{timeZone:'Asia/Tokyo',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date(nowMs));const v=Object.fromEntries(p.map(x=>[x.type,x.value]));return Date.UTC(+v.year,+v.month-1,+v.day)-9*60*60*1000;}
function recentStatusLabel_(status,kind){if(kind==='remove')return '削除';return {published:'公開',draft:'下書き',scheduled:'予約'}[String(status||'').toLowerCase()]||String(status||'');}
function renderRecentChanges_(items,admin,trashError){
  const host=document.getElementById('cms-recent-content');if(!host)return;
  const names=[...new Set(items.map(x=>x.by).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'ja'));
  host.innerHTML='<p class="cms-recent-note">各項目の最後の保存だけを表示します（同じ項目を何度か保存した場合は最新の1回）。書き手は記録がないため出ません。</p>'
    +(trashError?'<p class="cms-recent-note">削除の記録は読み込めませんでした</p>':'')
    +'<div class="cms-recent-filters"><label>期間 <select id="cms-recent-period"><option value="today">今日</option><option value="7" selected>7日</option><option value="30">30日</option></select></label><label>人 <select id="cms-recent-person"><option value="">すべて</option>'+names.map(n=>'<option value="'+esc(n)+'">'+esc(n)+'</option>').join('')+(items.some(x=>!x.by)?'<option value="__none">名前なし</option>':'')+'</select></label><label>区分 <select id="cms-recent-section"><option value="">すべて</option>'+Object.entries(RECENT_SECTION_LABELS_).map(([k,v])=>'<option value="'+k+'">'+esc(v)+'</option>').join('')+'</select></label>'
    +(admin?'<label><input id="cms-recent-trash" type="checkbox" checked> 削除も表示</label>':'')+'</div><div id="cms-recent-results"></div>';
  const render=()=>{const now=Date.now(),period=document.getElementById('cms-recent-period').value, since=period==='today'?recentJstMidnight_(now):now-(Number(period)||7)*86400000,person=document.getElementById('cms-recent-person').value,section=document.getElementById('cms-recent-section').value,showTrash=!admin||document.getElementById('cms-recent-trash').checked;const filtered=items.filter(x=>x.atMs>=since&&(!person||(person==='__none'?!x.by:x.by===person))&&(!section||x.section===section)&&(showTrash||x.kind!=='remove'));const result=document.getElementById('cms-recent-results');const count='<p class="cms-recent-count">'+filtered.length+'件（期間・条件に合うもの）</p>';if(!filtered.length){result.innerHTML=count+'<p class="cms-pending-empty">この条件の変更はありません</p>';return;}result.innerHTML=count+'<div class="cms-recent-table-wrap"><table class="cms-pending-table cms-recent-table"><thead><tr><th>日時</th><th>人</th><th>区分</th><th>名前</th><th>状態</th><th></th></tr></thead><tbody>'+filtered.map(x=>'<tr><td>'+esc(pendingDate_(x.at)||'—')+'<br><span class="cms-recent-count">'+esc(recentRelative_(x.atMs,now))+'</span></td><td>'+esc(x.by||(x.migrated?'名前なし':'—'))+'</td><td>'+esc(RECENT_SECTION_LABELS_[x.section]||x.section)+'</td><td>'+esc(x.label)+'</td><td class="'+(x.kind==='remove'?'cms-pending-kind-remove':'')+'">'+esc(recentStatusLabel_(x.status,x.kind))+'</td><td>'+(x.kind==='remove'?'<button class="btn btn-sm" data-recent-trash>ごみ箱で見る</button>':'<button class="btn btn-sm btn-blue" data-recent-open="'+esc(x.section)+'" data-recent-id="'+esc(x.id)+'">開く</button>')+'</td></tr>').join('')+'</tbody></table></div>';result.querySelectorAll('[data-recent-trash]').forEach(b=>b.addEventListener('click',()=>{closeRecentChanges();openTrash();}));result.querySelectorAll('[data-recent-open]').forEach(b=>b.addEventListener('click',()=>openRecentRow_(b.dataset.recentOpen,b.dataset.recentId)));};
  ['cms-recent-period','cms-recent-person','cms-recent-section','cms-recent-trash'].forEach(id=>document.getElementById(id)?.addEventListener('change',render));render();
}
function openRecentRow_(section,id){closeRecentChanges();const btn=[...document.querySelectorAll('.sidebar nav button')].find(b=>String(b.getAttribute('onclick')||'').includes("switchSection('"+section+"'"));if(btn)btn.click();loadList(section,{force:true,silent:true});const end=Date.now()+10000;(function poll(){const row=(listCache[section]||[]).find(r=>String(pendingRowValue_(r,'id')).trim().toLowerCase()===String(id).trim().toLowerCase());if(row){editRow(section,row._row);return;}if(Date.now()<end){setTimeout(poll,100);}else toast('見つかりませんでした（削除された可能性があります）','error');})();}
let recentChangesCleanup_=null;
function closeRecentChanges(){if(recentChangesCleanup_){recentChangesCleanup_();recentChangesCleanup_=null;}const p=document.getElementById('cms-recent-panel');if(p)p.hidden=true;}
function viewRecentChanges(){const panel=document.getElementById('cms-recent-panel'),host=document.getElementById('cms-recent-content');if(!panel||!host)return;panel.hidden=false;host.innerHTML='<p class="cms-recent-note">読み込み中…</p>';const onKey=e=>{if(e.key==='Escape')closeRecentChanges();};document.addEventListener('keydown',onKey);recentChangesCleanup_=()=>document.removeEventListener('keydown',onKey);(async()=>{try{const sheets=await fetchAllSheets(['ARTICLES','FESTIVALS','ARTISTS','VENUES','EVENTS'],{fresh:true,perSheet:true});let trash=[],trashError=false;if(cmsIsAdmin_()){try{trash=await loadTrash_();}catch(e){trashError=true;}}renderRecentChanges_(buildRecentChanges_(sheets,trash,Date.now()),cmsIsAdmin_(),trashError);}catch(e){host.innerHTML='<p class="cms-recent-error">'+esc(e.message||'最近の変更を読み込めませんでした')+'</p>';}})();}

function pendingKindLabel_(kind){return {add:'追加',change:'変更',remove:'削除'}[kind]||kind;}
function renderPendingChanges_(pending,content,canPublish,live){
  const host=document.getElementById('cms-pending-content'),actions=document.getElementById('cms-pending-actions'); if(!host||!actions)return;
  const names=pending.names||{};
  const table=(rows,title)=>rows.length?'<h3 class="cms-pending-heading">'+esc(title)+'</h3><table class="cms-pending-table"><thead><tr><th>区分</th><th>名前</th><th>種類</th><th>保存した人</th><th>保存した日時</th></tr></thead><tbody>'+rows.map(x=>'<tr><td>'+esc(names[x.section]||x.section)+'</td><td>'+esc(x.label)+'</td><td class="'+(x.kind==='remove'?'cms-pending-kind-remove':'')+'">'+esc(pendingKindLabel_(x.kind))+'</td><td>'+esc(x.by||'—')+'</td><td>'+esc(pendingDate_(x.at)||'—')+'</td></tr>').join('')+'</tbody></table>':'';
  host.innerHTML=(pending.changes.length?table(pending.changes,'変更'):'<p class="cms-pending-empty">公開中の内容と同じです。公開するものはありません</p>')+(pending.drafts.length?table(pending.drafts,'下書き（サイトには出ません）'):'')+'<details class="cms-pending-details"><summary>件数の確認（詳しい人向け）</summary><pre>'+esc(publishPayloadSummary(content))+'</pre><pre>'+esc(publishContentDiff_(live,content))+'</pre></details>';
  actions.innerHTML=canPublish?'<button class="btn btn-accent" data-pending-confirm>この内容で公開する</button><button class="btn" data-pending-cancel>やめる</button>':'<button class="btn" data-pending-cancel>閉じる</button>';
}
let pendingChangesResolve_=null;
let pendingChangesCleanup_=null;
function finishPendingChanges_(ok){
  const resolve=pendingChangesResolve_;
  pendingChangesResolve_=null;
  if(pendingChangesCleanup_){pendingChangesCleanup_();pendingChangesCleanup_=null;}
  const panel=document.getElementById('cms-pending-panel');if(panel)panel.hidden=true;
  if(resolve)resolve(ok);
}
function closePendingChanges(){finishPendingChanges_(false);}
function showPendingChanges_(pending,content,canPublish,live){return new Promise(resolve=>{
  const panel=document.getElementById('cms-pending-panel');
  pendingChangesResolve_=resolve;
  renderPendingChanges_(pending,content,canPublish,live);panel.hidden=false;
  const onKeydown=e=>{if(e.key==='Escape')closePendingChanges();};
  document.addEventListener('keydown',onKeydown);
  pendingChangesCleanup_=()=>document.removeEventListener('keydown',onKeydown);
  document.querySelector('[data-pending-confirm]')?.addEventListener('click',()=>finishPendingChanges_(true),{once:true});
  document.querySelector('[data-pending-cancel]')?.addEventListener('click',()=>closePendingChanges(),{once:true});
});}

/* 公開中の data.js と今回生成する data.js の内容を比較する。
   正規表現だけで配列を切ると、記事本文のテンプレート文字列内にある
   `    foo: ` を項目と誤認するため、文字列と括弧の深度を追跡する。 */
function publishContentDiff_(liveText, newText){
  const sections = ['FESTIVALS','ARTISTS','VENUES','ARTICLES','EVENTS'];
  const maskStrings = (text) => {
    let out = '', quote = '', escaped = false, lineComment = false, blockComment = false;
    for(let i=0;i<text.length;i++){
      const c=text[i], n=text[i+1];
      if(lineComment){ out += c === '\n' ? '\n' : ' '; if(c === '\n') lineComment=false; continue; }
      if(blockComment){ out += c === '\n' ? '\n' : ' '; if(c==='*'&&n==='/'){ out+=' '; i++; blockComment=false; } continue; }
      if(quote){
        out += c === '\n' ? '\n' : ' ';
        if(escaped) escaped=false; else if(c==='\\') escaped=true; else if(c===quote) quote='';
        continue;
      }
      if(c==='/'&&n==='/'){ out+='  '; i++; lineComment=true; continue; }
      if(c==='/'&&n==='*'){ out+='  '; i++; blockComment=true; continue; }
      if(c==='"'||c==="'"||c==='`'){ out+=' '; quote=c; continue; }
      out += c;
    }
    return out;
  };
  const arrayBody = (text, name) => {
    const start = text.indexOf('const '+name+' = [');
    if(start < 0) throw new Error('const '+name+' = [ がありません');
    const open = text.indexOf('[', start), masked = maskStrings(text);
    let depth=0;
    for(let i=open;i<masked.length;i++){
      if(masked[i]==='[') depth++;
      else if(masked[i]===']' && --depth===0) return text.slice(open+1,i);
    }
    throw new Error('配列の終端 ] がありません');
  };
  const objects = (body) => {
    const masked=maskStrings(body), result=[]; let brace=0, begin=-1;
    for(let i=0;i<masked.length;i++){
      if(masked[i]==='{'){ if(brace===0) begin=i; brace++; }
      else if(masked[i]==='}'){
        brace--;
        if(brace<0) throw new Error('オブジェクトの括弧が不正です');
        if(brace===0) result.push(body.slice(begin,i+1));
      }
    }
    if(brace!==0) throw new Error('オブジェクトの括弧が閉じていません');
    return result;
  };
  const parseSection = (text, name) => {
    const body=arrayBody(text,name), items=objects(body), parsed=[];
    items.forEach((item,index)=>{
      const masked=maskStrings(item), fields=new Map();
      const starts=[]; let m;
      const re=/^    ([A-Za-z_$][\w$]*):[ \t]*/gm;
      while((m=re.exec(masked))) starts.push({key:m[1], start:m.index});
      starts.forEach((field,i)=>{
        const colon=item.indexOf(':', field.start);
        let value=item.slice(colon+1, i+1<starts.length?starts[i+1].start:item.length).trim();
        value=value.replace(/,\s*$/,'').trim();
        fields.set(field.key,value);
      });
      const id=fields.get('id');
      parsed.push({ id: id ? id.replace(/^"|"$/g,'') : '#'+(index+1), fields });
    });
    return parsed;
  };
  const parseAll = (text) => Object.fromEntries(sections.map(name=>[name,parseSection(text,name)]));
  let live, next;
  try { live=parseAll(String(liveText||'')); } catch(e) { return '公開中の data.js の差分を確認できませんでした: '+e.message; }
  try { next=parseAll(String(newText||'')); } catch(e) { return '今回の data.js の差分を確認できませんでした: '+e.message; }
  const lines=[];
  sections.forEach(name=>{
    const before=new Map(live[name].map(x=>[x.id,x])), after=new Map(next[name].map(x=>[x.id,x]));
    const added=[...after.keys()].filter(id=>!before.has(id));
    const removed=[...before.keys()].filter(id=>!after.has(id));
    const changed=[]; const fieldCounts=new Map();
    [...after.keys()].forEach(id=>{
      if(!before.has(id)) return;
      const a=before.get(id).fields, b=after.get(id).fields;
      const keys=new Set([...a.keys(),...b.keys()]);
      const fields=[...keys].filter(key=>a.get(key)!==b.get(key));
      if(fields.length){ changed.push(id); fields.forEach(key=>fieldCounts.set(key,(fieldCounts.get(key)||0)+1)); }
    });
    if(!added.length&&!removed.length&&!changed.length) return;
    lines.push(name+': 追加 '+added.length+' / 削除 '+removed.length+' / 変更 '+changed.length);
    added.slice(0,6).forEach(id=>lines.push('  + '+id));
    removed.slice(0,6).forEach(id=>lines.push('  - '+id));
    changed.slice(0,6).forEach(id=>lines.push('  ↻ '+id));
    const rest=changed.length-6; if(rest>0) lines.push('  …ほか '+rest+' 件');
    const fields=[...fieldCounts.entries()].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0]));
    if(fields.length) lines.push('  変更された項目: '+fields.map(([key,count])=>key+' '+count).join(' / '));
  });
  return lines.length ? lines.join('\n') : '公開中からデータ上の変更はありません。';
}

function exportDataJs(){
  if(!cmsIsAdmin_()) return toast('この操作は管理者だけができます','error');
  toast('書き出し中…','info');
  fetchAllSheets(['VENUES','FESTIVALS','ARTISTS','EVENTS','ARTICLES'],{fresh:true,perSheet:true})
  .then(d=>fetchOptionalSheetsInto(d,[
    {sheet:'EDITIONS',opts:{fallback:[]}},
    {sheet:'LINEUPS',opts:{fallback:[]}},
    {sheet:'PROGRAMS',opts:{warn:true}},
  ])).then(d=>{
    const sane = publishSanityCheck(d);
    if(!sane.ok) return toast(sane.message,'error');
    const content=buildFullDataJs(d);
    const hubContent=buildHubDataJs(d);
    downloadFile('data.js',content);
    downloadFile('data-hub.js',hubContent);
    toast('data.jsを書き出しました','success');
  }).catch(e=>toast('書き出しに失敗しました：'+e.message,'error'));
}

/* ==============================================================
   PUBLISH NOW — data.js を直接 GitHub にコミット
   ============================================================== */
/* 未保存の編集があるまま公開すると、その変更が本番に出ずに「反映されない」と
   見えてしまう。公開前に必ず気付けるようにする。 */
function unsavedEditWarning(){
  if (!formDirty) return null;
  const section = document.querySelector('.section.active')?.id?.replace('sec-','') || '';
  const editing = section && editState && editState[section];
  const label = editing
    ? (document.getElementById(section+'-edit-name')?.textContent || '').trim()
    : '';
  return '⚠️ 保存していない編集があります'
    + (section ? '\n対象: ' + section.toUpperCase() + (label ? ' / ' + label : '') : '')
    + '\n\nこのまま公開すると、この変更は本番に反映されません。'
    + '\n先に「変更を保存」を押すことをおすすめします。'
    + '\n\nそれでも公開しますか?';
}

/* これから送る data.js の中身を、数で見せる。

   ■ なぜ必要か（AUDIT §9-81）

   Publish の事故は繰り返し起きているが、**症状はいつも「静か」**だった。
   ・列が落ちても件数が減るだけで、画面には何も出ない（§9-67 / §9-69）
   ・中身が同じなら空コミットになり、成功したように見える（§9-67）
   ・失敗しても3秒で消える（§9-80）

   検査はモックで通っていた。**モックは GAS の実挙動を再現できない。**
   だから最後の砦を、実際に送る中身そのものに置く。
   押す前に数を見せれば、列落ちは「11件 → 4件」という形で目に入る。 */
function publishPayloadSummary(content) {
  const count = (re) => (content.match(re) || []).length;
  const block = (name) => {
    const m = content.match(new RegExp('const ' + name + '\\s*=\\s*\\[([\\s\\S]*?)\\n\\];'));
    return m ? m[1] : '';
  };
  const items = (name) => (block(name).match(/\n    id: "/g) || []).length;
  const field = (name, key) => (block(name).match(new RegExp('\\n    ' + key + ':', 'g')) || []).length;
  const articleEntityRefWarnings = (articlesBlock, entityBlock, fieldName) => {
    const refs = [...articlesBlock.matchAll(new RegExp(`${fieldName}: \\[([^\\]]*)\\]`, 'g'))]
      .flatMap((match) => [...match[1].matchAll(/"([a-z0-9-]+)"/g)].map((match) => match[1]));
    const known = new Set([...entityBlock.matchAll(/\n    id: "([a-z0-9-]+)"/g)]
      .map((match) => match[1]));
    return [...new Set(refs.filter((id) => !known.has(id)))];
  };
  const artistWarnings = articleEntityRefWarnings(block('ARTICLES'), block('ARTISTS'), 'artistIds');
  const venueWarnings = articleEntityRefWarnings(block('ARTICLES'), block('VENUES'), 'venueIds');
  const warningLines = (label, missing) => missing.length
    ? [`  ⚠ ${label}参照警告: 未登録または非公開 ${missing.length}件 (${missing.join(', ')})`]
    : [];
  return [
    'これから公開する内容',
    '',
    `  FESTIVALS  ${items('FESTIVALS')}件`,
    `  ARTISTS    ${items('ARTISTS')}件（紹介文 ${field('ARTISTS','bio')} / 画像 ${field('ARTISTS','image')} / リンク ${field('ARTISTS','links')} / ブッキング ${field('ARTISTS','bookingChecked')}）`,
    `  VENUES     ${items('VENUES')}件（SUBTYPE ${field('VENUES','subtype')} / HOURS ${field('VENUES','hours')} / HOURS_EN ${field('VENUES','hours_en')} / ACCESS ${field('VENUES','access')} / ADDRESS_EN ${field('VENUES','address_en')} / CHARGE_EN ${field('VENUES','charge_en')} / FEATURES ${field('VENUES','features')}）`,
    `  ARTICLES   ${items('ARTICLES')}件（英語本文 ${field('ARTICLES','body_en')} / 関連フェス ${field('ARTICLES','festivalId')} / 関連アーティスト ${field('ARTICLES','artistIds')} / 関連会場 ${field('ARTICLES','venueIds')}）`,
    ...warningLines('アーティスト', artistWarnings),
    ...warningLines('会場', venueWarnings),
    `  EVENTS     ${items('EVENTS')}件`,
    '',
    `  ファイルの大きさ ${Math.round(content.length / 1024)}KB`,
  ].join('\n');
}

/* いま公開されている data.js と同じなら、送っても何も起きない。
   §9-67 では空コミットが「成功」に見え、原因の特定に半日かかった。
   **同じであることを、成功と呼ばない。比較できない場合も送らない。**

   ■ ローカル（127.0.0.1 等）からは、この関数は必ず失敗する。**それが仕様**（§9-95）

   cms.html の CSP connect-src に techno-japan.media を**意図的に入れていない**。
   そのためローカルでは fetch がブラウザに止められ、Publish はここで停止する。
   「ローカルからは本番へ出せない」を、覚えておく約束ではなくブラウザに強制させている。
   通したくなったら、CSP を触る前に §9-95 を読むこと。 */
const PROD_CMS_HOST = 'techno-japan.media';

function fetchPublishedDataJs() {
  return fetch('https://' + PROD_CMS_HOST + '/data.js?ts=' + Date.now(), { cache: 'no-store' })
    .then((r) => {
      if (!r.ok) throw new Error('公開中のdata.jsを確認できませんでした（HTTP ' + r.status + '）。空コミット防止のため公開を停止しました。');
      return r.text();
    })
    .catch((e) => {
      if (e instanceof Error && e.message.includes('公開中のdata.js')) throw e;
      /* 「通信できませんでした」とだけ出すと、次に見た人が CSP に辿り着くまで時間を溶かす。
         2026-08-24 に実際にそうなった。ローカルなら、仕様であることをその場で言い切る。 */
      if (location.hostname !== PROD_CMS_HOST) {
        throw new Error(
          'ローカル（' + location.hostname + '）からは Publish できません。これは仕様です。\n\n'
          + 'cms.html の CSP connect-src に ' + PROD_CMS_HOST + ' を入れていないため、'
          + '公開中の data.js を読めず、空コミット防止のガードが働きました。\n\n'
          + 'Publish は本番CMS（https://' + PROD_CMS_HOST + '/cms.html）から行ってください。'
        );
      }
      throw new Error('公開中のdata.jsを確認できませんでした。空コミット防止のため公開を停止しました。');
    });
}

function viewPendingChanges(){
  const btn=document.getElementById('btn-pending-view');
  if(btn){btn.disabled=true;btn.dataset.originalText=btn.innerHTML;btn.innerHTML='確認中…';}
  fetchAllSheets(['VENUES','FESTIVALS','ARTISTS','EVENTS','ARTICLES'],{fresh:true,perSheet:true})
    .then(d=>fetchOptionalSheetInto(d,'PROGRAMS',{warn:true}))
    .then(d=>{const sane=publishSanityCheck(d);if(!sane.ok)throw new Error(sane.message);const content=buildFullDataJs(d);return fetchPublishedDataJs().then(live=>({d,content,live}));})
    .then(({d,content,live})=>showPendingChanges_(buildPendingChanges_(live,content,d),content,false,live))
    .catch(e=>{console.error('Pending changes error:',e);aiFail('公開待ちの確認',e.message);})
  .finally(()=>{if(btn){btn.disabled=false;btn.innerHTML=btn.dataset.originalText||'📋 公開待ち';}});
}

function publishDataJs(opts){
  if(!cmsIsAdmin_()) return toast('この操作は管理者だけができます','error');
  opts = opts || {};
  const warn = unsavedEditWarning();
  if (warn && !confirm(warn)) return;
  if (!confirm('サイトに公開の準備をします。数十秒かかります。続けますか？')) return;
  const btn = document.getElementById('btn-publish-now');
  if (btn) { btn.disabled = true; btn.dataset.originalText = btn.innerHTML; btn.innerHTML = '<span class="lbl-ja">作成中…</span><span class="lbl-en">Building</span>'; }
  toast('data.js を作成中…','info');
  /* EDITIONS も取る。data.js には入らないが、**ID が重複していると
     公開処理が必ず失敗する**ため、押す前に見る必要がある（§9-66）。
     取れなかった場合は d.EDITIONS が未定義になり、重複検査は黙って飛ばす。 */
  fetchAllSheets(['VENUES','FESTIVALS','ARTISTS','EVENTS','ARTICLES'],{fresh:true,perSheet:true})
    .then(d => fetchOptionalSheetsInto(d,[
      {sheet:'EDITIONS'},
      {sheet:'PROGRAMS',opts:{warn:true}},
    ]))
    .then(d=>{
    const sane = publishSanityCheck(d);
    if(!sane.ok) throw new Error(sane.message);
    const content = buildFullDataJs(d);
    const hubContent = buildHubDataJs(d);
    if (btn) btn.innerHTML = '<span class="lbl-ja">確認中…</span><span class="lbl-en">Checking</span>';
    return fetchPublishedDataJs().then((live) => {
      /* 中身が同じなら送らない。送っても空コミットになるだけで、
         「成功したのに何も変わらない」という最も分かりにくい結果になる。 */
      if (live !== null && live.trim() === content.trim()) {
        throw new Error('公開中の内容と同じでした。変更が無いため、何も公開していません。'
          + '\n\nシートの編集が保存されているか、CMS を再読み込みしてから'
          + 'もう一度お試しください。');
      }
      const pending = buildPendingChanges_(live, content, d);
      return showPendingChanges_(pending, content, true, live).then(ok=>{
        if (!ok) throw new Error('Publishをキャンセルしました');
        try { localStorage.setItem('tj_publish_counts', JSON.stringify(sane.counts)); } catch(_){}
        if (btn) btn.innerHTML = '<span class="lbl-ja">公開中…</span><span class="lbl-en">Pushing</span>';
        toast('GitHubへ公開中…','info');
        return gasPostJson_({
          action: 'publish_data_js',
          content: content,
          files: [
            { path: 'LP/data.js', content },
            { path: 'LP/data-hub.js', content: hubContent },
          ],
          message: opts.message || 'cms: publish data.js'
        });
      });
    });
  }).then(r=>{
    if (r.status === 'ok' || r.success) {
      const sha = (r.sha || '').slice(0,7);
      toast('🚀 公開しました（'+sha+'）— 数分後に本番反映', 'success');
      if (r.commitUrl) {
        // 通知トーストから commit を開けるようコンソールに出力
        console.log('Commit URL:', r.commitUrl);
      }
    } else {
      aiFail('公開（Publish）', r.message);
    }
  }).catch(e=>{
    console.error('Publish error:', e);
    aiFail('公開（Publish）', e.message);
  }).finally(()=>{
    if (btn) { btn.disabled = false; btn.innerHTML = btn.dataset.originalText || '🚀 Publish Now'; }
  });
}
function dataJsHeader(){
  return `/* ==========================================================
   TECHNO JAPAN — SHARED DATA

   Edit this file to update artists, events, and venues across all pages.
   events.html, artists.html, venues.html, news.html, and map.html
   all read from here.
   ========================================================== */`;
}
function q(s){return String(s||'').replace(/\\/g,'\\\\').replace(/"/g,'\\"').replace(/\n/g,'\\n')}
// 画像は配信フォーマットの .webp に正規化（サイトは最適化済み .webp を配信）。
// .webp が無い画像は元々 .jpg/.png も欠落しているため、変換で悪化しない。
function webp(p){return String(p||'').replace(/\.(jpe?g|png)$/i,'.webp')}
// プレビューに出す画像 URL を決める（venue / artist / festival の3プレビュー共通）。
// path はシートの生値で、拡張子が Drive 原本のまま（.jpeg/.jpg）のことがあるが、
// サイトへ配信されるのは webp のみ。サイト内の相対パスのときだけ webp() を通す。
// アップロード直後の DOM 上の src と、http(s) の外部URLはそのまま使う（変換対象外）。
function resolveImgSrc(path,urlField,pvEl){
  if(pvEl&&pvEl.src)return pvEl.src;
  if(path&&path.startsWith('http'))return path;
  if(urlField)return urlField;
  if(path)return webp(path);
  return '';
}
// Google Drive の lh3 URL は末尾に =wN を付けると N px のサムネイルを配信する。
// 画像ライブラリのグリッド等、原寸不要な場面で帯域を節約する。lh3 以外は無変換。
function driveThumb(url, w){
  const s = String(url||'');
  if(/lh3\.googleusercontent\.com\/d\//.test(s)) return s.replace(/=[sw]\d+(-[a-z0-9]+)*$/i,'') + '=w' + w;
  if(/drive\.google\.com\/thumbnail/.test(s)) return s.replace(/([?&])sz=[^&]*/,'$1sz=w'+w);
  return s;
}
// Normalize a date to "YYYY-MM-DD" (LP-compatible). Handles:
//   - Date objects
//   - JS Date.toString() like "Sun May 17 2026 00:00:00 GMT+0900 (日本標準時)"
//   - ISO 8601 like "2026-05-16T15:00:00.000Z"
//   - Already YYYY-MM-DD
//   - Range "YYYY-MM-DD/YYYY-MM-DD" (each side normalized)
function fmtDate(d){
  if(!d) return '';
  if(d instanceof Date){
    if(isNaN(d.getTime())) return '';
    const p=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Tokyo',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(d);
    const v=Object.fromEntries(p.filter(x=>x.type!=='literal').map(x=>[x.type,x.value]));
    return v.year+'-'+v.month+'-'+v.day;
  }
  const s=String(d).trim();
  if(!s) return '';
  // Range: "YYYY-MM-DD/YYYY-MM-DD" or other date / date
  if(s.indexOf('/')>-1){
    return s.split('/').map(p=>fmtDate(p.trim())).filter(Boolean).join('/');
  }
  // Already YYYY-MM-DD (or longer ISO datetime starting with date)
  const m=s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if(m) return m[1]+'-'+m[2]+'-'+m[3];
  const dateString=s.match(/^[A-Z][a-z]{2} ([A-Z][a-z]{2}) (\d{1,2}) (\d{4}) \d{2}:\d{2}:\d{2} GMT[+-]\d{4}/);
  if(dateString){
    const month={Jan:'01',Feb:'02',Mar:'03',Apr:'04',May:'05',Jun:'06',Jul:'07',Aug:'08',Sep:'09',Oct:'10',Nov:'11',Dec:'12'}[dateString[1]];
    if(month) return dateString[3]+'-'+month+'-'+String(dateString[2]).padStart(2,'0');
  }
  // Try parsing as Date (handles toString format and ISO)
  const parsed=new Date(s);
  if(!isNaN(parsed.getTime())){
    const p=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Tokyo',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(parsed);
    const v=Object.fromEntries(p.filter(x=>x.type!=='literal').map(x=>[x.type,x.value]));
    return v.year+'-'+v.month+'-'+v.day;
  }
  return s;
}
function bookingCheckedMonth(value){
  if(value instanceof Date){
    if(isNaN(value.getTime())) return '';
    const p=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Tokyo',year:'numeric',month:'2-digit'}).formatToParts(value);
    const v=Object.fromEntries(p.filter(x=>x.type!=='literal').map(x=>[x.type,x.value]));
    return v.year+'-'+v.month;
  }
  const s=String(value??'').trim();
  if(!s) return '';
  const monthOnly=!/[Tt]|\sGMT[+-]\d{4}/.test(s) && s.match(/^(\d{4})[-\/]([0-9]{1,2})(?:$|[-\/])/);
  if(monthOnly){
    const month=Number(monthOnly[2]);
    return month>=1&&month<=12 ? monthOnly[1]+'-'+String(month).padStart(2,'0') : '';
  }
  const parsed=new Date(s);
  if(isNaN(parsed.getTime())) return '';
  const p=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Tokyo',year:'numeric',month:'2-digit'}).formatToParts(parsed);
  const v=Object.fromEntries(p.filter(x=>x.type!=='literal').map(x=>[x.type,x.value]));
  return v.year+'-'+v.month;
}
function buildArtistsJs(rows){
  // draft と id 無し行は公開しない（ARTICLES と同じルール）
  rows = rows.filter(r => String(r.id||'').trim() && (!r.status || String(r.status).toLowerCase() === 'published'));
  const items=rows.map(r=>{
    const l=[];
    l.push('  {');
    l.push('    id: "'+q(r.id)+'",');
    l.push('    name: "'+q(r.name)+'",');
    if(r.city) l.push('    city: "'+q(r.city)+'",');
    if(r.country) l.push('    country: "'+q(r.country)+'",');
    if(r.genre) l.push('    genre: "'+q(r.genre)+'",');
    if(r.image) l.push('    image: "'+q(webp(r.image))+'",');
    if(cmsSafeObjectPosition(r.imagePosition)) l.push('    imagePosition: "'+q(cmsSafeObjectPosition(r.imagePosition))+'",');
    if(r.bio) l.push('    bio: "'+q(r.bio)+'",');
    if(r.bio_en) l.push('    bio_en: "'+q(r.bio_en)+'",');
    if(r.name_en) l.push('    name_en: "'+q(r.name_en)+'",');
    const bookingAgency=String(r.BOOKING_AGENCY ?? r.booking_agency ?? '').trim();
    const bookingUrl=String(r.BOOKING_URL ?? r.booking_url ?? '').trim();
    const bookingTerritory=String(r.BOOKING_TERRITORY ?? r.booking_territory ?? '').trim();
    const bookingAsiaAgency=String(r.BOOKING_ASIA_AGENCY ?? r.booking_asia_agency ?? '').trim();
    const bookingAsiaUrl=String(r.BOOKING_ASIA_URL ?? r.booking_asia_url ?? '').trim();
    const bookingAsiaTerritory=String(r.BOOKING_ASIA_TERRITORY ?? r.booking_asia_territory ?? '').trim();
    const bookingChecked=bookingCheckedMonth(r.BOOKING_CHECKED ?? r.booking_checked ?? '');
    if(bookingAgency) l.push('    bookingAgency: "'+q(bookingAgency)+'",');
    if(/^https?:\/\//i.test(bookingUrl)) l.push('    bookingUrl: "'+q(bookingUrl)+'",');
    if(bookingTerritory) l.push('    bookingTerritory: "'+q(bookingTerritory)+'",');
    if(bookingAsiaAgency) l.push('    bookingAsiaAgency: "'+q(bookingAsiaAgency)+'",');
    if(/^https?:\/\//i.test(bookingAsiaUrl)) l.push('    bookingAsiaUrl: "'+q(bookingAsiaUrl)+'",');
    if(bookingAsiaTerritory) l.push('    bookingAsiaTerritory: "'+q(bookingAsiaTerritory)+'",');
    if(bookingChecked) l.push('    bookingChecked: "'+q(bookingChecked)+'",');
    const venueIds = [...new Set((Array.isArray(r.venueIds) ? r.venueIds : String(r.venueIds || r.venueids || '').split(','))
      .map(v => String(v).trim().toLowerCase()).filter(v => /^[a-z0-9-]+$/.test(v)))];
    if(venueIds.length) l.push('    venueIds: '+JSON.stringify(venueIds)+',');
    const links=[];
    if(r.instagram) links.push('      instagram: "'+q(r.instagram)+'"');
    if(r.soundcloud) links.push('      soundcloud: "'+q(r.soundcloud)+'"');
    if(r.bandcamp) links.push('      bandcamp: "'+q(r.bandcamp)+'"');
    if(r.website) links.push('      website: "'+q(r.website)+'"');
    if(links.length){
      l.push('    links: {');
      l.push(links.join(',\n')+',');
      l.push('    }');
    }
    l.push('  },');
    return l.join('\n');
  });
  return 'const ARTISTS = [\n'+items.join('\n')+'\n];';
}
function buildEventsJs(rows){
  // draft と id 無し行は公開しない（ARTICLES と同じルール）
  rows = rows.filter(r => String(r.id||'').trim() && (!r.status || String(r.status).toLowerCase() === 'published'));
  const items=rows.map(r=>{
    const l=[];
    l.push('  {');
    l.push('    name: "'+q(r.name)+'",');
    if(r.date) l.push('    date: "'+q(fmtDate(r.date))+'",');
    if(r.venue) l.push('    venue: "'+q(r.venue)+'",');
    if(r.city) l.push('    city: "'+q(r.city)+'",');
    if(r.time) l.push('    time: "'+q(r.time)+'",');
    if(r.desc) l.push('    desc: "'+q(r.desc)+'",');
    if(r.lineup){
      const arr=String(r.lineup).split(',').map(s=>'"'+q(s.trim())+'"').filter(s=>s!=='""');
      if(arr.length) l.push('    lineup: ['+arr.join(', ')+'],');
    }
    if(r.link) l.push('    link: "'+q(r.link)+'",');
    l.push('  },');
    return l.join('\n');
  });
  return 'const EVENTS = [\n'+items.join('\n')+'\n];';
}
function buildFestivalsJs(rows){
  // draft と id 無し行は公開しない（ARTICLES と同じルール）
  rows = rows.filter(r => String(r.id||'').trim() && (!r.status || String(r.status).toLowerCase() === 'published'));
  const items=rows.map(r=>{
    const l=[];
    l.push('  {');
    l.push('    id: "'+q(r.id)+'",');
    if(r.type) l.push('    type: "'+q(r.type)+'",');
    l.push('    name: "'+q(r.name)+'",');
    if(r.date) l.push('    date: "'+q(fmtDate(r.date))+'",');
    if(r.location) l.push('    location: "'+q(r.location)+'",');
    if(r.location_ja) l.push('    location_ja: "'+q(r.location_ja)+'",');
    if(r.name_ja) l.push('    name_ja: "'+q(r.name_ja)+'",');
    if(r.sound) l.push('    sound: "'+q(r.sound)+'",');
    if(r.city) l.push('    city: "'+q(r.city)+'",');
    const c = r.country || r.COUNTRY;
    if(c) l.push('    country: "'+q(c)+'",');
    if(r.address) l.push('    address: "'+q(r.address)+'",');
    const lat=parseFloat(r.lat); if(!isNaN(lat)) l.push('    lat: '+lat+',');
    const lng=parseFloat(r.lng); if(!isNaN(lng)) l.push('    lng: '+lng+',');
    if(r.image) l.push('    image: "'+q(webp(r.image))+'",');
    if(cmsSafeObjectPosition(r.imagePosition)) l.push('    imagePosition: "'+q(cmsSafeObjectPosition(r.imagePosition))+'",');
    if(r.flyer) l.push('    flyer: "'+q(webp(r.flyer))+'",');
    if(r.heroGradient) l.push('    heroGradient: "'+q(r.heroGradient)+'",');
    if(r.genre){
      const arr=String(r.genre).split(/[,·]/).map(s=>'"'+q(s.trim())+'"').filter(s=>s!=='""');
      if(arr.length) l.push('    genre: ['+arr.join(', ')+'],');
    }
    if(r.desc) l.push('    desc: "'+q(r.desc)+'",');
    if(r.desc_en) l.push('    desc_en: "'+q(r.desc_en)+'",');
    if(r.name_en) l.push('    name_en: "'+q(r.name_en)+'",');
    if(r.url) l.push('    url: "'+q(r.url)+'",');
    if(r.ticketUrl) l.push('    ticketUrl: "'+q(r.ticketUrl)+'",');
    if(r.instagram) l.push('    instagram: "'+q(r.instagram)+'",');
    if(r.lineup){
      const arr=String(r.lineup).split(',').map(s=>'"'+q(s.trim())+'"').filter(s=>s!=='""');
      if(arr.length) l.push('    lineup: ['+arr.join(', ')+'],');
    }
    if(r.editions){
      try{
        const eds=typeof r.editions==='string'?JSON.parse(r.editions):r.editions;
        if(Array.isArray(eds)&&eds.length){
          l.push('    editions: [');
          eds.forEach(ed=>{
            const eLineup=(ed.lineup||[]).map(a=>'"'+q(a)+'"').join(', ');
            l.push('      { year: '+(editionKeyParts(ed.editionKey || ed.year || ed.EDITION).year || 0)+', editionKey: "'+q(String(ed.editionKey || ed.year || ed.EDITION || ''))+'", date: "'+q(fmtDate(ed.date))+'", lineup: ['+eLineup+'] },');
          });
          l.push('    ],');
        }
      }catch(e){}
    }
    l.push('  },');
    return l.join('\n');
  });
  return 'const FESTIVALS = [\n'+items.join('\n')+'\n];';
}
function buildProgramsJs(rows){
  const fields=['PROGRAM_ID','EDITION_ID','NAME','NAME_JA','SERIES','TYPE','DATE','DATE_END','START','END','ROOM','PLACE','VENUE_ID','LAT','LNG','TICKET','DESC','DESC_EN','URL','HIGHLIGHT','SORT','STATUS'];
  const items=(rows||[]).filter(r=>{const s=String(r.STATUS||'').toLowerCase();return String(r.PROGRAM_ID||'').trim()&&s!=='draft'&&s!=='archived';}).map(row=>{
    const r=window.TJFestivalPrograms.normalizeTimes(row);
    const out={};
    fields.forEach(k=>{if(r[k]!==undefined&&r[k]!=='')out[k]=r[k];});
    return JSON.stringify(out);
  });
  return 'const PROGRAMS = ['+items.join(',')+'];';
}
function buildVenuesJs(rows){
  // draft と id 無し行は公開しない（ARTICLES と同じルール）
  rows = rows.filter(r => String(r.id||'').trim() && (!r.status || String(r.status).toLowerCase() === 'published'));
  const items=rows.map(r=>{
    const l=[];
    l.push('  {');
    l.push('    id: "'+q(r.id)+'",');
    l.push('    name: "'+q(r.name)+'",');
    if(r.city) l.push('    city: "'+q(r.city)+'",');
    if(r.area) l.push('    area: "'+q(r.area)+'",');
    if(r.type) l.push('    type: "'+q(r.type)+'",');
    if(r.subtype) l.push('    subtype: "'+q(r.subtype)+'",');
    if(r.name_kana) l.push('    name_kana: "'+q(r.name_kana)+'",');
    if(r.access) l.push('    access: "'+q(r.access)+'",');
    if(r.access_en) l.push('    access_en: "'+q(r.access_en)+'",');
    if(r.image) l.push('    image: "'+q(webp(r.image))+'",');
    if(cmsSafeObjectPosition(r.imagePosition)) l.push('    imagePosition: "'+q(cmsSafeObjectPosition(r.imagePosition))+'",');
    const gallery = parseGalleryValue(r.gallery ?? r.GALLERY).map(webp).slice(0,2);
    if(gallery.length) l.push('    gallery: ['+gallery.map(path=>`"${q(path)}"`).join(', ')+'],');
    const galleryPosition = gallery.map((_,index)=>cmsSafeObjectPosition(parseGalleryPositionValue(r.galleryPosition ?? r.GALLERY_POSITION)[index]||''));
    if(galleryPosition.some(Boolean)) l.push('    galleryPosition: '+JSON.stringify(galleryPosition)+',');
    if(r.genre){
      const arr=String(r.genre).split(/[,·]/).map(s=>'"'+q(s.trim())+'"').filter(s=>s!=='""');
      if(arr.length) l.push('    genre: ['+arr.join(', ')+'],');
    }
    if(r.features){
      const arr=String(r.features).split(/[;,]/).map(s=>'"'+q(s.trim())+'"').filter(s=>s!=='""');
      if(arr.length) l.push('    features: ['+arr.join(', ')+'],');
    }
    if(r.address) l.push('    address: "'+q(r.address)+'",');
    if(r.address_en) l.push('    address_en: "'+q(r.address_en)+'",');
    const lat=parseFloat(r.lat); if(!isNaN(lat)) l.push('    lat: '+lat+',');
    const lng=parseFloat(r.lng); if(!isNaN(lng)) l.push('    lng: '+lng+',');
    if(r.url) l.push('    url: "'+q(r.url)+'",');
    if(r.instagram) l.push('    instagram: "'+q(r.instagram)+'",');
    if(r.metaDescription) l.push('    metaDescription: "'+q(r.metaDescription)+'",');
    if(r.metaDescription_en) l.push('    metaDescription_en: "'+q(r.metaDescription_en)+'",');
    if(r.desc_en) l.push('    desc_en: "'+q(r.desc_en)+'",');
    if(r.name_en) l.push('    name_en: "'+q(r.name_en)+'",');
    if(r.desc) l.push('    desc: "'+q(r.desc)+'"');
    l.push('  },');
    return l.join('\n');
  });
  return 'const VENUES = [\n'+items.join('\n')+'\n];';
}
// 記事のメイン画像はサイト内のパスだけ WebP にする。スキーム付き URL と // で始まる URL は原文を保つ。
function isExternalArticleImage(path){
  return /^\s*(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(path);
}
function articleImagePath(path){
  return isExternalArticleImage(path) ? path : webp(path);
}
function articlesForDataJs(rows){
  // data.js retains empty/published rows and valid scheduled rows. Other
  // workflow states (review, archived, etc.) are not public data.js rows.
  return rows.filter(r => {
    const status=String(r.status||'').trim().toLowerCase();
    if(status==='' || status==='published') return true;
    if(status==='scheduled'){
      const normalized=normalizePublishAt(r.publishAt);
      if(!normalized) console.warn('scheduled記事のpublishAtが不正: '+(r.id||''));
      return !!normalized;
    }
    return false;
  });
}
function buildArticlesJs(rows){
  const items = articlesForDataJs(rows).map(r => {
    const l = [];
    l.push('  {');
    l.push('    id: "'+q(r.id)+'",');
    l.push('    title: "'+q(r.title)+'",');
    if(r.title_en) l.push('    title_en: "'+q(r.title_en)+'",');
    if(r.excerpt) l.push('    excerpt: "'+q(r.excerpt)+'",');
    if(r.excerpt_en) l.push('    excerpt_en: "'+q(r.excerpt_en)+'",');
    if(r.body) {
      // Use template literal for multi-line body content; escape backticks
      const safeBody = String(r.body).replace(/\\/g,'\\\\').replace(/`/g,'\\`').replace(/\$\{/g,'\\${');
      l.push('    body: `'+safeBody+'`,');
    }
    if(r.body_en) {
      const safeBodyEn = String(r.body_en).replace(/\\/g,'\\\\').replace(/`/g,'\\`').replace(/\$\{/g,'\\${');
      l.push('    body_en: `'+safeBodyEn+'`,');
    }
    if(r.category) l.push('    category: "'+q(r.category)+'",');
    if(r.date) l.push('    date: "'+q(fmtDate(r.date))+'",');
    const normalizedPublishAt=normalizePublishAt(r.publishAt);
    if(normalizedPublishAt) l.push('    publishAt: "'+q(normalizedPublishAt)+'",');
    /* シートの列は UPDATED_AT。GAS は小文字化した updated_at で返し、
       camelCase 版（updatedAt）は作らない（2026-09-14 実測）。
       data.js の中では updatedAt に統一する。 */
    const updatedAtValue = r.updated_at || r.updatedAt;
    if(updatedAtValue) l.push('    updatedAt: "'+q(fmtDate(updatedAtValue))+'",');
    if(r.author) l.push('    author: "'+q(r.author)+'",');
    if(r.image) l.push('    image: "'+q(articleImagePath(r.image))+'",');
    if(r.cardRatio) l.push('    cardRatio: "'+q(r.cardRatio)+'",');
    if(r.festivalId) l.push('    festivalId: "'+q(r.festivalId)+'",');
    const festivalRole = r.festivalRole ?? r.festivalrole;
    if(r.festivalId && /^(main|related)$/.test(festivalRole)) l.push('    festivalRole: "'+festivalRole+'",');
    const articleRefIds = (value) => [...new Set((Array.isArray(value) ? value : String(value || '').split(',')).map(v => String(v).trim().toLowerCase()).filter(v => /^[a-z0-9-]+$/.test(v)))];
    const artistIds = articleRefIds(r.artistIds || r.artistids);
    const venueIds = articleRefIds(r.venueIds || r.venueids);
    if(artistIds.length) l.push('    artistIds: '+JSON.stringify(artistIds)+',');
    if(venueIds.length) l.push('    venueIds: '+JSON.stringify(venueIds)+',');
    if(r.heroRatio) l.push('    heroRatio: "'+q(r.heroRatio)+'",');
    if(r.featured === true || r.featured === 'true' || r.featured === 'TRUE') l.push('    featured: true,');
    if(r.views) l.push('    views: '+(parseInt(r.views,10)||0)+',');
    if(r.readTime) l.push('    readTime: '+(parseInt(r.readTime,10)||5)+',');
    if(r.tags) {
      const tagsArr = Array.isArray(r.tags)
        ? r.tags
        : String(r.tags).split(',').map(t=>t.trim()).filter(Boolean);
      l.push('    tags: '+JSON.stringify(tagsArr)+',');
    }
    l.push('    status: "'+(r.status||'published')+'",');
    l.push('  },');
    return l.join('\n');
  });
  const header = `/* ==========================================================
   ARTICLES — Editorial content for DISCOVER page
   ========================================================== */
`;
  return header + 'const ARTICLES = [\n'+items.join('\n')+'\n];';
}
function downloadFile(filename,content){
  const blob=new Blob([content],{type:'text/javascript'});
  const a=document.createElement('a');
  a.href=URL.createObjectURL(blob);
  a.download=filename;
  a.click();
  URL.revokeObjectURL(a.href);
}

/* ==============================================================
   GENERATE CODE — VENUE
   ============================================================== */
function submitVenue(){
  const d={id:g('v-id'),name:g('v-name'),city:g('v-city'),area:g('v-area'),type:g('v-type'),subtype:g('v-subtype'),name_kana:g('v-name_kana'),access:g('v-access'),access_en:g('v-access_en'),hours:g('v-hours'),hours_en:g('v-hours_en'),charge:g('v-charge'),charge_en:g('v-charge_en'),features:getSelectedFeatures('v-features'),image:g('v-image'),imagePosition:g('v-imagePosition'),gallery:getGalleryPaths(),galleryPosition:getGalleryPositions(),genre:getSelectedGenres('v-genre'),capacity:g('v-capacity'),address:g('v-address'),address_en:g('v-address_en'),lat:g('v-lat'),lng:g('v-lng'),url:g('v-url'),instagram:g('v-instagram'),desc:g('v-desc'),metaDescription:g('v-metaDescription'),metaDescription_en:g('v-metaDescription_en')};
  if(!d.id||!d.name)return toast('IDと名前を入れてください','error');
  const genreStr=d.genre.map(g=>`"${g}"`).join(', ');
  const lines=[`  {`,`    id: "${d.id}",`,`    name: "${d.name}",`,`    city: "${d.city}",`,`    area: "${d.area}",`,`    type: "${d.type}",`,`    image: "${d.image}",`];
  if(d.imagePosition)lines.push(`    imagePosition: "${d.imagePosition}",`);
  lines.push(`    genre: [${genreStr}],`);
  if(d.subtype)lines.push(`    subtype: "${d.subtype}",`);
  if(d.name_kana)lines.push(`    name_kana: "${d.name_kana}",`);
  if(d.access)lines.push(`    access: "${d.access}",`);
  if(d.access_en)lines.push(`    access_en: "${d.access_en}",`);
  if(d.hours)lines.push(`    hours: "${d.hours}",`);
  if(d.hours_en)lines.push(`    hours_en: "${d.hours_en}",`);
  if(d.charge)lines.push(`    charge: "${d.charge}",`);
  if(d.charge_en)lines.push(`    charge_en: "${d.charge_en}",`);
  if(d.features.length)lines.push(`    features: ${JSON.stringify(d.features)},`);
  if(d.gallery.length)lines.push(`    gallery: ${JSON.stringify(d.gallery.map(webp))},`);
  if(d.galleryPosition.some(Boolean))lines.push(`    galleryPosition: ${JSON.stringify(d.galleryPosition.map(cmsSafeObjectPosition))},`);
  if(d.address)lines.push(`    address: "${d.address}",`);
  if(d.address_en)lines.push(`    address_en: "${d.address_en}",`);
  if(d.lat)lines.push(`    lat: ${d.lat},`);if(d.lng)lines.push(`    lng: ${d.lng},`);
  if(d.url)lines.push(`    url: "${d.url}",`);if(d.instagram)lines.push(`    instagram: "${d.instagram}",`);
  if(d.metaDescription)lines.push(`    metaDescription: "${d.metaDescription}",`);
  if(d.metaDescription_en)lines.push(`    metaDescription_en: "${d.metaDescription_en}",`);
  lines.push(`    desc: "${escDesc(d.desc)}"`);lines.push(`  },`);
  showOutput('venue',lines.join('\n'));toast('コードを生成しました','success');
}

/* ==============================================================
   GENERATE CODE — FESTIVAL
   ============================================================== */
function submitFestival(){
  const d={id:g('f-id'),type:g('f-type'),name:g('f-name'),name_ja:g('f-name_ja'),city:g('f-city'),location:g('f-location'),location_ja:g('f-location_ja'),sound:g('f-sound'),url:g('f-url'),ticketUrl:g('f-ticketUrl'),instagram:g('f-instagram'),lat:g('f-lat'),lng:g('f-lng'),dateStart:g('f-dateStart'),dateEnd:g('f-dateEnd'),genre:getSelectedGenres('f-genre'),image:g('f-image'),imagePosition:g('f-imagePosition'),flyer:g('f-flyer'),heroGradient:g('f-heroGradient'),desc:g('f-desc'),lineup:cleanLineup(lineups.f),editions:editions.map(e=>({...e}))};
  if(!d.id||!d.name)return toast('IDと名前を入れてください','error');
  const genreStr=d.genre.map(g=>`"${g}"`).join(', ');
  const lineupStr=d.lineup.map(a=>`"${a}"`).join(', ');
  const dateStr=d.dateStart&&d.dateEnd?d.dateStart+'/'+d.dateEnd:d.dateStart||'';
  const lines=[`  {`,`    id: "${d.id}",`,`    type: "${d.type}",`,`    name: "${d.name}",`,`    date: "${dateStr}",`,`    location: "${d.location}",`,`    city: "${d.city}",`];
  if(d.location_ja)lines.push(`    location_ja: "${d.location_ja}",`);
  if(d.name_ja)lines.push(`    name_ja: "${d.name_ja}",`);
  if(d.lat)lines.push(`    lat: ${d.lat},`);if(d.lng)lines.push(`    lng: ${d.lng},`);
  lines.push(`    image: "${d.image}",`,`    flyer: "${d.flyer}",`);
  if(d.imagePosition)lines.push(`    imagePosition: "${d.imagePosition}",`);
  if(d.heroGradient)lines.push(`    heroGradient: "${d.heroGradient}",`);
  if(d.sound)lines.push(`    sound: "${d.sound}",`);
  lines.push(`    genre: [${genreStr}],`,`    desc: "${escDesc(d.desc)}",`);
  if(d.url)lines.push(`    url: "${d.url}",`);
  if(d.instagram)lines.push(`    instagram: "${d.instagram}",`);
  lines.push(`    ticketUrl: "${d.ticketUrl||''}",`,`    lineup: [${lineupStr}],`);
  if(d.editions.length){lines.push(`    editions: [`);d.editions.forEach(ed=>{const edL=ed.lineup.map(l=>`"${l}"`).join(', ');lines.push(`      { year: ${editionKeyParts(ed.editionKey || ed.year || ed.EDITION).year || 0}, editionKey: ${JSON.stringify(String(ed.editionKey || ed.year || ed.EDITION || ''))}, date: "${ed.date}", lineup: [${edL}] },`)});lines.push(`    ]`)}
  lines.push(`  },`);
  showOutput('festival',lines.join('\n'));toast('コードを生成しました','success');
}

/* ==============================================================
   GENERATE CODE — ARTIST
   ============================================================== */
function submitArtist(){
  const d={id:g('a-id'),name:g('a-name'),city:g('a-city'),country:g('a-country'),genre:g('a-genre'),image:g('a-image'),imagePosition:g('a-imagePosition'),bio:g('a-bio'),venueIds:g('a-venueIds'),instagram:g('a-instagram'),soundcloud:g('a-soundcloud'),bandcamp:g('a-bandcamp'),website:g('a-website')};
  if(!d.id||!d.name)return toast('IDと名前を入れてください','error');
  const lines=[`  {`,`    id: "${d.id}",`,`    name: "${d.name}",`,`    city: "${d.city}",`,`    country: "${d.country}",`,`    genre: "${d.genre}",`,`    image: "${d.image}",`];
  if(d.imagePosition) lines.push(`    imagePosition: "${d.imagePosition}",`);
  lines.push(`    bio: "${escDesc(d.bio)}",`);
  if(d.venueIds) lines.push(`    venueIds: ${JSON.stringify(d.venueIds.split(',').map(v=>v.trim().toLowerCase()).filter(Boolean))},`);
  const links=[];
  if(d.instagram)links.push(`      instagram: "${d.instagram}",`);
  if(d.soundcloud)links.push(`      soundcloud: "${d.soundcloud}",`);
  if(d.bandcamp)links.push(`      bandcamp: "${d.bandcamp}",`);
  if(d.website)links.push(`      website: "${d.website}",`);
  if(links.length){lines.push(`    links: {`);lines.push(...links);lines.push(`    }`)}
  lines.push(`  },`);
  showOutput('artist',lines.join('\n'));toast('コードを生成しました','success');
}

/* ==============================================================
   GENERATE CODE — EVENT
   ============================================================== */
function submitEvent(){
  const d={name:g('e-name'),date:g('e-date'),venue:g('e-venue'),city:g('e-city'),time:g('e-time'),desc:g('e-desc'),lineup:[...lineups.e],link:g('e-link')};
  if(!d.name)return toast('名前を入れてください','error');
  const lineupStr=d.lineup.map(a=>`"${a}"`).join(', ');
  const lines=[`  {`,`    name: "${d.name}",`,`    date: "${d.date}",`,`    venue: "${d.venue}",`,`    city: "${d.city}",`];
  if(d.time)lines.push(`    time: "${d.time}",`);
  if(d.desc)lines.push(`    desc: "${escDesc(d.desc)}",`);
  if(d.lineup.length)lines.push(`    lineup: [${lineupStr}],`);
  if(d.link)lines.push(`    link: "${d.link}",`);
  lines.push(`  },`);
  showOutput('event',lines.join('\n'));toast('コードを生成しました','success');
}

/* ==============================================================
   GENERATE CODE — ARTICLE
   ============================================================== */
function submitArticle(){
  const d={
    id:g('ar-id'),title:g('ar-title'),excerpt:g('ar-excerpt'),body:getArticleBodyForSave(),
    category:g('ar-category'),date:g('ar-date'),author:g('ar-author'),image:g('ar-image'),
    featured:g('ar-featured'),views:g('ar-views'),readTime:g('ar-readTime'),
    status:g('ar-status'),tags:g('ar-tags'),
    festivalId: g('ar-festivalId'), festivalRole:g('ar-festivalRole'),
    cardRatio:g('ar-cardRatio'),heroRatio:g('ar-heroRatio')
  };
  if(!d.id||!d.title){ openFormSectionForField(!d.id?'ar-id':'ar-title'); return toast('IDとタイトルを入れてください','error'); }
  if (!requireArticleFestivalRole(d)) return;
  const normalizedPublishAt=normalizePublishAt(g('ar-publishAt'));
  if(String(d.status||'').trim().toLowerCase()==='scheduled' && !normalizedPublishAt){
    openFormSectionForField('ar-publishAt');
    return aiFail('記事保存','予約公開には Publish At（日本時間）が必要です');
  }
  const escSingle = s => (s||'').replace(/\\/g,'\\\\').replace(/'/g,"\\'");
  const tagsArr = (d.tags||'').split(',').map(t=>t.trim()).filter(Boolean);
  const lines=[
    `  {`,
    `    id: '${d.id}',`,
    `    title: '${escSingle(d.title)}',`,
    `    excerpt: '${escSingle(d.excerpt)}',`,
    `    body: \`${(d.body||'').replace(/`/g,'\\`')}\`,`,
    `    category: '${d.category}',`,
    `    date: '${d.date}',`,
    `    author: '${escSingle(d.author||'TECHNO JAPAN 編集部')}',`,
    ...(d.image ? [`    image: '${escSingle(articleImagePath(d.image))}',`] : []),
    ...(d.cardRatio ? [`    cardRatio: '${escSingle(d.cardRatio)}',`] : []),
    ...(d.heroRatio ? [`    heroRatio: '${escSingle(d.heroRatio)}',`] : []),
    ...(d.festivalId ? [`    festivalId: '${escSingle(d.festivalId)}',`] : []),
    ...(d.festivalId && d.festivalRole ? [`    festivalRole: '${escSingle(d.festivalRole)}',`] : []),
  ];
  if(d.featured==='true')lines.push(`    featured: true,`);
  lines.push(
    `    views: ${d.views||0},`,
    `    readTime: ${d.readTime||5},`,
    `    tags: ${JSON.stringify(tagsArr)},`,
    ...(normalizedPublishAt ? [`    publishAt: '${normalizedPublishAt}',`] : []),
    `    status: '${d.status||'published'}',`,
    `  },`
  );
  showOutput('article',lines.join('\n'));toast('コードを生成しました','success');
}

/* ==============================================================
   OUTPUT
   ============================================================== */
function showOutput(section,code){
  const panel=document.getElementById('output-'+section),codeEl=document.getElementById('code-'+section);
  codeEl.textContent=code;panel.classList.add('show');
  panel.scrollIntoView({behavior:'smooth',block:'nearest'});
}
function copyOutput(section){navigator.clipboard.writeText(document.getElementById('code-'+section).textContent).then(()=>toast('コピーしました','success'))}

/* ==============================================================
   RESET
   ============================================================== */
function resetForm(section){
  const fields={
    venue:['v-id','v-name','v-city','v-area','v-subtype','v-name_kana','v-access','v-access_en','v-hours','v-hours_en','v-charge','v-charge_en','v-image','v-imagePosition','v-gallery','v-gallery-position','v-gallery-2-path','v-gallery-3-path','v-gallery-2-position','v-gallery-3-position','v-capacity','v-address','v-address_en','v-lat','v-lng','v-url','v-instagram','v-desc','v-imageUrl','v-gallery-2-url','v-gallery-3-url'],
    festival:['f-id','f-name','f-name_ja','f-city','f-sound','f-location','f-location_ja','f-url','f-ticketUrl','f-instagram','f-address','f-lat','f-lng','f-dateStart','f-dateEnd','f-image','f-imagePosition','f-flyer','f-heroGradient','f-desc','f-imageUrl','f-flyerUrl'],
    artist:['a-id','a-name','a-city','a-country','a-genre','a-image','a-imagePosition','a-bio','a-venueIds','a-instagram','a-soundcloud','a-bandcamp','a-website','a-bookingAgency','a-bookingUrl','a-bookingTerritory','a-bookingAsiaAgency','a-bookingAsiaUrl','a-bookingAsiaTerritory','a-bookingChecked','a-imageUrl'],
    event:['e-name','e-date','e-venue','e-city','e-time','e-desc','e-link'],
    article:['ar-id','ar-title','ar-category','ar-date','ar-updatedAt','ar-author','ar-image','ar-imageUrl','ar-readTime','ar-views','ar-excerpt','ar-body','ar-tags','ar-cardRatio','ar-heroRatio','ar-festivalId','ar-festivalRole','ar-artistIds','ar-venueIds','ar-title_en','ar-excerpt_en','ar-body_en'],
    author:['au-id','au-name','au-bio','au-image','au-instagram','au-twitter','au-website'],
  }[section];
  fields.forEach(id=>{const el=document.getElementById(id);if(el)el.value='';});
  // プレビューをクリア
  document.querySelectorAll('.img-preview').forEach(p=>{p.style.display='none';p.innerHTML='';});
  if(section==='venue'){document.getElementById('v-type').value='club';document.querySelectorAll('#v-genre .chip').forEach(c=>c.classList.remove('selected'));setSelectedFeatures('v-features',[]);setGalleryValue([]);setSoundGalleryAvailability('venue',false);updateVenueSubtypeVisibility()}
  if(section==='festival'){document.getElementById('f-type').value='festival';document.querySelectorAll('#f-genre .chip').forEach(c=>c.classList.remove('selected'));document.querySelectorAll('#f-gradientPresets .gradient-swatch').forEach(s=>s.classList.remove('selected'));lineups.f=[];renderLineupTags('f');editions.length=0;editionsProvisionalSnapshot=new Map();renderEditions();document.getElementById('lineup-fetch-status').style.display='none';document.getElementById('gradient-preview').style.display='none';document.getElementById('bulk-lineup-wrap').style.display='none'}
  if(section==='festival') { setFestivalDateEditingMode(false); setSoundGalleryAvailability('festival',false); }
  if(section==='event'){lineups.e=[];renderLineupTags('e')}
  if(section==='article'){festPickerClear(false);document.getElementById('ar-category').value='REPORT';document.getElementById('ar-featured').value='false';document.getElementById('ar-status').value='draft';document.getElementById('ar-author').value='TECHNO JAPAN 編集部';entityPickerRender('artist');entityPickerRender('venue');artistBulkClear();setArticleBody('')}
  if(section==='artist') entityPickerRender('artistVenue');
  // Publishing fields をクリア（author以外）
  if(section !== 'author') clearPubFields(section);
  // author には出力ボックスが無い（無い場合に落ちると保存フローが途中で死ぬ）
  document.getElementById('output-'+section)?.classList.remove('show');
}

/* ==============================================================
   UTILS
   ============================================================== */
function g(id){return document.getElementById(id).value.trim()}
function setVal(id,v){document.getElementById(id).value=v||''}
function esc(s){return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;')}
/* プレビューリンクの URL 規則は scripts/build-detail-pages.mjs の safeUrl() と
   LP/app/app.js の safeUrl() と同じ。3か所（build-detail-pages.mjs / app/app.js / cms.js）で
   同じ規則。片方だけ直さないこと。http(s) と相対パス
   だけを許可し、javascript: / data: / vbscript: などは空文字にしてリンクを出さない。 */
function cmsSafeUrl(value){
  const v=String(value??'').trim();
  if(!v) return '';
  let protocol;
  try { protocol = new URL(v, 'https://techno-japan.media/').protocol; }
  catch(e) { return ''; }
  return new Set(['http:', 'https:']).has(protocol) ? v : '';
}
function escDesc(s){return(s||'').replace(/"/g,'\\"').replace(/\n/g,' ')}
function stripLeadingLineupMarkers(value){return String(value??'').replace(/^\?+/, '')}
function cleanLineup(arr){return (arr||[]).map(stripLeadingLineupMarkers)}
function toast(msg,type,duration){const t=document.getElementById('toast');t.textContent=msg;t.className='toast '+type+' show';clearTimeout(t._timer);t._timer=setTimeout(()=>t.classList.remove('show'),duration||3000)}
document.addEventListener('click',e=>{if(!e.target.closest('.lineup-input-wrap'))document.querySelectorAll('.autocomplete-list').forEach(l=>l.classList.remove('show'))});
