#!/usr/bin/env node
/* CMS「最近の変更」を実ブラウザ（headless Chrome）で確かめる。
   偽の GAS を cms.js の前に差し込み、本番の GAS には一切送らない。 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import {spawn, spawnSync} from 'node:child_process';

const ROOT = path.join(process.cwd(), 'LP');
const chrome = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','google-chrome','google-chrome-stable','chromium','chromium-browser']
  .find(x => x.includes('/') ? fs.existsSync(x) : spawnSync('which',[x],{stdio:'ignore'}).status === 0);
if (!chrome) { console.log('⚠️ CMS最近の変更の実ブラウザ検査をスキップ（headless Chromeが見つからない）'); process.exit(0); }

const hash = s => crypto.createHash('sha256').update(s).digest('hex');
const now = Date.now(), min = 60000, day = 86400000;
const iso = ms => new Date(ms).toISOString();
const XSS = '<img src=x onerror=window.__xss=1>危険な名前';
const data = {
  ARTICLES: [
    {_row:2,id:'a1',title:'記事いち',category:'REPORT',date:'2026-12-01',excerpt:'E',body:'<p>B</p>',status:'published',lastEditedBy:'山田',lastEditedAt:iso(now-5*min)},
    {_row:3,id:'a-old',title:'古い記事',category:'REPORT',date:'2026-10-01',excerpt:'E',body:'<p>B</p>',status:'published',lastEditedBy:'山田',lastEditedAt:iso(now-40*day)},
  ],
  FESTIVALS: [{_row:2,id:'f1',name:'フェスいち',status:'draft',lastEditedBy:'佐藤',lastEditedAt:iso(now-3*day)}],
  ARTISTS: [{_row:2,id:'ar1',name:XSS,status:'published',lastEditedBy:'',lastEditedAt:iso(now-2*60*min)}],
  VENUES: [{_row:2,id:'v1',name:'会場いち',status:'published',lastEditedBy:'佐藤',lastEditedAt:iso(now-20*day)}],
  EVENTS: [{_row:2,ID:'e1',NAME:'イベントいち',STATUS:'scheduled',LASTEDITEDBY:'山田',LASTEDITEDAT:iso(now-6*day)}],
};
// 「今日」は日本時間の0時から。テストを0時過ぎに流しても期待値がずれないよう、現在時刻から数える。
const jstMidnight = (() => { const p = Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone:'Asia/Tokyo',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date(now)).map(x=>[x.type,x.value])); return Date.UTC(+p.year,+p.month-1,+p.day) - 9*3600000; })();
const expectedToday = [now-5*min, now-30*min, now-2*60*min].filter(t => t >= jstMidnight).length;
const trash = [{id:'t1',section:'artist',name:'消したアーティスト',deletedAt:iso(now-30*min),deletedBy:'管理者',item:{row:{id:'gone'}}}];
const fake = `(function(){
  const data=${JSON.stringify(data)}, trash=${JSON.stringify(trash)};
  const users={'':{name:'',role:'admin',shared:true},'管理者':{id:'adm',name:'管理者',role:'admin'},'編集者':{id:'ed',name:'編集者',role:'editor'}};
  const pass=${JSON.stringify(hash('pass'))}; const sessions=new Map(); let n=0;
  const reply=d=>({ok:true,status:200,json:async()=>d,clone(){return reply(d)}});
  window.__gasLog=[]; window.__rec=null;
  const orig=window.fetch;
  window.fetch=async function(url,opt){
    if(!String(url).includes('script.google.com')) return orig.apply(this,arguments);
    let b={}; try{b=opt&&opt.body?JSON.parse(opt.body):{}}catch(e){}
    if(!b.action){
      const u=new URL(url), sheet=u.searchParams.get('sheet');
      window.__gasLog.push({action:u.searchParams.get('action'),sheet});
      const rec={sheet,start:performance.now()}; if(window.__rec) window.__rec.push(rec);
      await new Promise(r=>setTimeout(r,30)); rec.end=performance.now();
      return reply({status:'ok',rows:JSON.parse(JSON.stringify(data[sheet]||[]))});
    }
    window.__gasLog.push(b);
    if(b.action==='login'){ const u=users[String(b.userName||'')]; if(!u||b.passHash!==pass) return reply({status:'error',message:'invalid credentials'}); const t='tok'+(++n); sessions.set(t,u); return reply({status:'ok',token:t,expires:Date.now()+${day},user:{id:u.id||'',name:u.name,role:u.role,shared:!!u.shared}}); }
    const u=sessions.get(b.cmsAuth)||{role:'admin'};
    if(b.action&&b.action.indexOf('cms_trash_')===0){ if(u.role!=='admin') return reply({status:'error',reason:'forbidden',message:'この操作は管理者だけができます'}); if(b.action==='cms_trash_list') return reply({status:'ok',items:trash}); }
    return reply({status:'ok'});
  };
})();`;

const MIME = {'.html':'text/html;charset=utf-8','.js':'text/javascript;charset=utf-8','.css':'text/css;charset=utf-8','.json':'application/json'};
const serve = (req,res) => {
  let p = decodeURIComponent(new URL(req.url,'http://x').pathname); if (p === '/') p = '/cms.html';
  const f = path.resolve(ROOT, '.'+p);
  if (!f.startsWith(ROOT) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
  let body = fs.readFileSync(f); if (p === '/cms.js') body = Buffer.from(fake+'\n'+body);
  res.writeHead(200, {'Content-Type': MIME[path.extname(f)] || 'application/octet-stream'}); res.end(body);
};

let server, browser, ws, next = 0; const pending = new Map();
const port = 13000+Math.floor(Math.random()*500), cdpPort = port+1;
const profile = fs.mkdtempSync(path.join(os.tmpdir(),'tj-recent-'));
const wait = ms => new Promise(r => setTimeout(r, ms));
const cdp = (method, params={}) => new Promise((resolve,reject) => { const id=++next, t=setTimeout(()=>{pending.delete(id);reject(new Error('CDP timeout '+method));},20000); pending.set(id,{resolve,reject,t}); ws.send(JSON.stringify({id,method,params})); });
const ev = async x => { const r = await cdp('Runtime.evaluate',{expression:x,awaitPromise:true,returnByValue:true}); if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception?.description||r.exceptionDetails.text||'evaluate').slice(0,400)); return r.result?.value; };
const until = async (expr, ms=10000) => { const d=Date.now()+ms; while(Date.now()<d){ try{ if(await ev(expr)) return true; }catch{} await wait(100);} throw new Error('待ち切れません: '+expr.slice(0,120)); };
const failures = [], results = [];
async function step(name, fn){ try{ results.push({name,ok:true,detail:await fn()||null}); }catch(e){ failures.push({name,message:e.message}); results.push({name,ok:false,detail:{message:e.message}}); } }
async function login(name){
  await until("(()=>{const l=document.querySelector('#cms-login');return document.readyState==='complete'&&!!l&&!l.hidden&&!!document.querySelector('#cms-login [name=\"password\"]')})()",15000);
  await ev(`(()=>{document.querySelector('#cms-login [name="userName"]').value=${JSON.stringify(name)};document.querySelector('#cms-login [name="password"]').value='pass';document.querySelector('#cms-login form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));})()`);
  await until("document.querySelector('#cms-login').hidden");
  await wait(1500); // 起動時の先読みが終わるのを待つ
}
async function freshLogin(name){ await ev("localStorage.clear();sessionStorage.clear()"); await cdp('Page.navigate',{url:`http://127.0.0.1:${port}/cms.html?cb=recent-${Date.now()}`}); await login(name); }
async function openPanel(){
  await ev("window.__gasLog=[];window.__rec=[];viewRecentChanges()");
  await until("!!document.querySelector('#cms-recent-results')");
  await ev("window.__recDone=window.__rec;window.__rec=null");
}
const rowsText = "[...document.querySelectorAll('#cms-recent-results tbody tr')].map(tr=>tr.innerText.replace(/\\s+/g,' '))";
const visible = sel => `(()=>{const e=document.querySelector(${JSON.stringify(sel)});if(!e)return false;const r=e.getBoundingClientRect();return getComputedStyle(e).display!=='none'&&r.height>0})()`;

try {
  server = http.createServer(serve); await new Promise((r,j)=>server.listen(port,'127.0.0.1',e=>e?j(e):r()));
  browser = spawn(chrome,['--headless=new','--disable-gpu','--no-sandbox','--no-first-run','--disable-extensions','--remote-debugging-port='+cdpPort,'--user-data-dir='+profile,'about:blank'],{stdio:'ignore'});
  let target; const d = Date.now()+15000;
  while (Date.now()<d && !target) { try{ target=(await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json()).find(t=>t.type==='page'); }catch{} if(!target) await wait(100); }
  if (!target) throw new Error('CDP page unavailable');
  ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((r,j)=>{ws.addEventListener('open',r);ws.addEventListener('error',j);});
  ws.addEventListener('message', e => { const m=JSON.parse(e.data), p=pending.get(m.id); if(!p) return; pending.delete(m.id); clearTimeout(p.t); m.error?p.reject(new Error(JSON.stringify(m.error))):p.resolve(m.result||{}); });
  await cdp('Page.enable');
  await cdp('Page.addScriptToEvaluateOnNewDocument',{source:'window.confirm=()=>true;'});
  await cdp('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
  await cdp('Page.navigate',{url:`http://127.0.0.1:${port}/cms.html?cb=recent`});
  await login('管理者');

  await step('管理者: 新しい順・30日より前は出ない・削除も出る・名前は文字のまま', async()=>{
    await ev("window.__xss=undefined"); await openPanel();
    await ev("document.querySelector('#cms-recent-period').value='30';document.querySelector('#cms-recent-period').dispatchEvent(new Event('change'))");
    const v = await ev(`({rows:${rowsText},xss:window.__xss,img:document.querySelectorAll('#cms-recent-panel img').length,button:${visible('#btn-recent-changes')}})`);
    const order = ['記事いち','消したアーティスト','危険な名前','フェスいち','イベントいち','会場いち'];
    const pos = order.map(t => v.rows.findIndex(r => r.includes(t)));
    if (!v.button || v.rows.length!==6 || pos.some((p,i)=>p!==i) || v.rows.some(r=>r.includes('古い記事')) || !v.rows[1].includes('削除') || v.xss!==undefined || v.img!==0 || !v.rows[2].includes(XSS.slice(0,10)) || !v.rows[0].includes('山田') || !v.rows[5].includes('公開')) throw new Error(JSON.stringify(v));
    return v;
  });
  await step('GAS へは1本ずつ・ごみ箱の読込は1回', async()=>{
    const v = await ev("({rec:window.__recDone,trash:window.__gasLog.filter(x=>x.action==='cms_trash_list').length,sheets:window.__gasLog.filter(x=>x.action==='get_sheet').map(x=>x.sheet)})");
    // 画面の他の処理（先読み）が同時に取ることがあるので、この画面が取る5枚（各シートの最初の1回）だけを見る
    const want = ['ARTICLES','FESTIVALS','ARTISTS','VENUES','EVENTS'];
    const mine = want.map(s => v.rec.find(x => x.sheet === s)).filter(Boolean);
    const seq = mine.length === 5 && mine.every((x,i)=>!i||x.start>=mine[i-1].end);
    if (!seq || v.trash!==1) throw new Error(JSON.stringify(v));
    return {count:v.rec.length,seq,trash:v.trash};
  });
  await step('絞り込み: 期間・人・区分・削除の表示', async()=>{
    const set = (id,val) => `document.querySelector('#${id}').value=${JSON.stringify(val)};document.querySelector('#${id}').dispatchEvent(new Event('change'));`;
    const count = `document.querySelectorAll('#cms-recent-results tbody tr').length`;
    const v = await ev(`(()=>{const o={};
      ${set('cms-recent-period','30')} o.all=${count};
      ${set('cms-recent-period','7')} o.week=${count};
      ${set('cms-recent-period','today')} o.today=${count};
      ${set('cms-recent-period','30')}
      ${set('cms-recent-person','佐藤')} o.sato=${count};
      ${set('cms-recent-person','__none')} o.none=${count};
      ${set('cms-recent-person','')}
      ${set('cms-recent-section','event')} o.event=${count};
      ${set('cms-recent-section','')}
      document.querySelector('#cms-recent-trash').click(); o.noTrash=${count};
      document.querySelector('#cms-recent-trash').click();
      o.sent=window.__gasLog.length; return o;})()`);
    if (v.all!==6 || v.week!==5 || v.today!==expectedToday || v.sato!==2 || v.none!==1 || v.event!==1 || v.noTrash!==5) throw new Error(JSON.stringify(v));
    return v;
  });
  await step('「開く」でその記事の編集画面が開き、パネルは閉じる', async()=>{
    await ev("[...document.querySelectorAll('#cms-recent-results tbody tr')].find(tr=>tr.innerText.includes('記事いち')).querySelector('button').click()");
    await until("document.querySelector('#ar-title')&&document.querySelector('#ar-title').value==='記事いち'");
    const v = await ev("({hidden:document.querySelector('#cms-recent-panel').hidden,active:document.querySelector('.section.active')?.id})");
    if (!v.hidden || v.active!=='sec-article') throw new Error(JSON.stringify(v));
    return v;
  });
  await step('「ごみ箱で見る」でごみ箱が開く', async()=>{
    await openPanel();
    await ev("document.querySelector('#cms-recent-period').value='30';document.querySelector('#cms-recent-period').dispatchEvent(new Event('change'));[...document.querySelectorAll('#cms-recent-results tbody tr')].find(tr=>tr.innerText.includes('消したアーティスト')).querySelector('button').click()");
    await until("!!document.querySelector('.cms-trash-overlay')");
    const v = await ev("({hidden:document.querySelector('#cms-recent-panel').hidden})");
    await ev("document.querySelector('.cms-trash-overlay [data-trash-close]')?.click()");
    if (!v.hidden) throw new Error(JSON.stringify(v));
    return v;
  });
  await step('× と Esc で閉じる', async()=>{
    await openPanel(); await ev("document.querySelector('#cms-recent-panel .cms-members-close').click()");
    const x = await ev("document.querySelector('#cms-recent-panel').hidden");
    await openPanel(); await ev("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
    const esc = await ev("document.querySelector('#cms-recent-panel').hidden");
    if (!x || !esc) throw new Error(JSON.stringify({x,esc}));
    return {x,esc};
  });
  await step('編集者: ボタンは見える・ごみ箱へは送らない・削除は出ない', async()=>{
    await freshLogin('編集者'); await openPanel();
    await ev("document.querySelector('#cms-recent-period').value='30';document.querySelector('#cms-recent-period').dispatchEvent(new Event('change'))");
    const v = await ev(`({button:${visible('#btn-recent-changes')},trashCalls:window.__gasLog.filter(x=>String(x.action||'').indexOf('cms_trash_')===0).length,rows:${rowsText}.length,removeRows:${rowsText}.filter(r=>r.includes('削除')).length,checkbox:!!document.querySelector('#cms-recent-trash')})`);
    if (!v.button || v.trashCalls!==0 || v.rows!==5 || v.removeRows!==0 || v.checkbox) throw new Error(JSON.stringify(v));
    return v;
  });
  await step('390px（スマホ）でも横にはみ出さない', async()=>{
    await cdp('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:2,mobile:true});
    await wait(300); await openPanel();
    const v = await ev("(()=>{const c=document.querySelector('#cms-recent-panel .cms-members-card').getBoundingClientRect();return {scroll:document.documentElement.scrollWidth,client:document.documentElement.clientWidth,right:c.right,left:c.left}})()");
    if (v.scroll>v.client+1 || v.right>391 || v.left<-1) throw new Error(JSON.stringify(v));
    return v;
  });
} catch (e) { failures.push({name:'setup',message:e.message}); }
finally {
  console.log(JSON.stringify({ok:!failures.length,results,failures},null,2));
  try{ws?.close();}catch{}
  if (browser && browser.exitCode===null) { const exited=new Promise(r=>{const t=setTimeout(r,3000);browser.once('exit',()=>{clearTimeout(t);r();});}); browser.kill('SIGTERM'); await exited; }
  try{server?.close();}catch{}
  try{fs.rmSync(profile,{recursive:true,force:true,maxRetries:5,retryDelay:200});}catch{}
  if (failures.length) process.exitCode = 1;
}
