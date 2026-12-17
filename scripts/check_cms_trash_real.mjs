#!/usr/bin/env node
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {spawn,spawnSync} from 'node:child_process';
const ROOT=path.join(process.cwd(),'LP');

// Chrome がない環境でも、移行日時と削除日時の判定は検査する。
const source=fs.readFileSync(path.join(ROOT,'cms.js'),'utf8');
const helper=source.match(/^function normalizeTrashItem_\(it\)\s*\{[\s\S]*?^\}/m);
assert.ok(helper,'normalizeTrashItem_ が見つかりません');
const normalizeTrashItem_=vm.runInNewContext('('+helper[0]+')');
const sheetDate='2026-12-16T12:00:00.000Z', sheetMs=Date.parse(sheetDate);
const oldMs=sheetMs-19*86400000;
const input=Object.freeze({deletedAt:sheetDate,deletedBy:'admin',item:{deletedAt:String(oldMs)}});
assert.deepEqual({...normalizeTrashItem_(input)},{
  ...input,deletedAt:new Date(oldMs).toISOString(),deletedBy:'',migrated:true,movedAt:sheetDate,movedBy:'admin'
});
for(const item of [{row:{}},{deletedAt:sheetMs+1},{deletedAt:sheetMs},{deletedAt:0},{deletedAt:-1},{deletedAt:'bad'},{deletedAt:true}]){
  const entry={...input,item};
  assert.equal(normalizeTrashItem_(entry),entry);
}
console.log('✅ 旧ごみ箱の削除日時・移行記録と通常の削除を検査しました');

const chrome=['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','google-chrome','google-chrome-stable','chromium','chromium-browser'].find(x=>x.includes('/')?fs.existsSync(x):spawnSync('which',[x],{stdio:'ignore'}).status===0);
if(!chrome){console.log('⚠️ CMS共有ごみ箱実ブラウザ検査をスキップ（headless Chromeが見つからない）');process.exit(0);}
const hash=x=>crypto.createHash('sha256').update(x).digest('hex'), sharedHash=hash('shared-pass'), memberHash=hash('member-pass');
const row={_row:2,id:'a1',title:'共有記事',category:'REPORT',date:'2026-12-01',excerpt:'E',body:'Body',status:'published'};
const fake=`(function(){const shared=${JSON.stringify(sharedHash)},member=${JSON.stringify(memberHash)};const users={admin:{id:'admin',name:'管理者',role:'admin',passHash:member},editor:{id:'editor',name:'編集者',role:'editor',passHash:member}};const sessions=new Map();const trash=JSON.parse(sessionStorage.getItem('__fakeTrash')||'[]');const saveTrash=()=>sessionStorage.setItem('__fakeTrash',JSON.stringify(trash));let n=0,seq=0;const reply=d=>({ok:true,status:200,json:async()=>d,clone(){return reply(d)}});window.__gasLog=[];window.__gasTimings=[];window.__failTrashAdd=0;window.__trash=trash;const original=window.fetch;window.fetch=async function(url,opt){if(!String(url).includes('script.google.com'))return original.apply(this,arguments);const b=opt?.body?JSON.parse(opt.body):{};if(b.action){window.__gasLog.push(b);if(b.action==='cms_trash_add'){window.__trashTimings=window.__trashTimings||[];window.__trashTimings.push({start:performance.now()});} }if(!b.action){const u=new URL(url);if(u.searchParams.get('action')==='get_sheet'&&u.searchParams.get('sheet')==='ARTICLES')return reply({status:'ok',rows:[${JSON.stringify(row)},${JSON.stringify({...row,_row:3,id:'a2',title:'他の記事'})}]});return reply({status:'ok',rows:[]});}if(b.action==='login'){let u=!b.userName&&b.passHash===shared?{name:'',role:'admin',shared:true}:Object.values(users).find(x=>x.name===b.userName&&x.passHash===b.passHash);if(!u)return reply({status:'error',message:'invalid credentials'});const t='t'+(++n);sessions.set(t,u.id||'shared');return reply({status:'ok',token:t,expires:Date.now()+86400000,user:{id:u.id||'',name:u.name,role:u.role,shared:!!u.shared}});}const u=users[sessions.get(b.cmsAuth)]||{role:'admin'};if(String(u.role)==='editor'&&String(b.action).startsWith('cms_trash_'))return reply({status:'error',reason:'forbidden',message:'この操作は管理者だけができます'});if(b.action==='cms_trash_list')return reply({status:'ok',items:trash.slice().reverse()});if(b.action==='cms_trash_add'){const count=window.__gasLog.filter(x=>x.action==='cms_trash_add').length;if(window.__failTrashAdd===1||window.__failTrashAdd===count){window.__failTrashAdd=0;return reply({status:'error',message:'失敗'});}const id='trash-'+Date.now()+'-'+(++seq);trash.push({id,section:b.section,name:b.name,deletedAt:new Date().toISOString(),deletedBy:u.name||'',item:b.item});saveTrash();const t=window.__trashTimings;setTimeout(()=>{if(t?.length)t[t.length-1].end=performance.now();},20);return reply({status:'ok',id});}if(b.action==='cms_trash_remove'){const i=trash.findIndex(x=>x.id===b.id);if(i<0)return reply({status:'error',message:'ごみ箱に見つかりません'});trash.splice(i,1);saveTrash();return reply({status:'ok'});}if(b.action==='add_article')return reply({status:'ok'});if(b.action==='delete_row')return reply({status:'ok'});return reply({status:'ok'});};})();`;
const timingWrap=`(function(){const inner=window.fetch;window.fetch=async function(url,opt){let b={};try{b=JSON.parse(opt&&opt.body||'{}')}catch(e){}if(b.action!=='cms_trash_add')return inner.apply(this,arguments);const rec={start:performance.now()};(window.__addTimings=window.__addTimings||[]).push(rec);await new Promise(r=>setTimeout(r,50));const res=await inner.apply(this,arguments);rec.end=performance.now();return res;};})();`;
const MIME={'.html':'text/html;charset=utf-8','.js':'text/javascript;charset=utf-8','.css':'text/css;charset=utf-8'};let server,browser,ws,next=0;const pending=new Map(),port=12500+Math.floor(Math.random()*500),cdpPort=port+1,profile=fs.mkdtempSync(path.join(os.tmpdir(),'tj-trash-'));
const wait=ms=>new Promise(r=>setTimeout(r,ms));const cdp=(method,params={})=>new Promise((resolve,reject)=>{const id=++next,t=setTimeout(()=>{pending.delete(id);reject(new Error('CDP timeout '+method));},20000);pending.set(id,{resolve,reject,t});ws.send(JSON.stringify({id,method,params}));});const ev=async x=>{const r=await cdp('Runtime.evaluate',{expression:x,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw new Error((r.exceptionDetails.exception?.description||r.exceptionDetails.text||'evaluate').slice(0,500)+' @ '+x.slice(0,200));return r.result?.value;};
const serve=(req,res)=>{let p=decodeURIComponent(new URL(req.url,'http://x').pathname);if(p==='/')p='/cms.html';const f=path.resolve(ROOT,'.'+p);if(!f.startsWith(ROOT)||!fs.existsSync(f)){res.writeHead(404);return res.end();}let b=fs.readFileSync(f);if(p==='/cms.js')b=Buffer.from(fake+'\n'+timingWrap+'\n'+b);res.writeHead(200,{'Content-Type':MIME[path.extname(f)]||'application/octet-stream'});res.end(b);};
const failures=[],results=[];async function step(name,fn){try{const d=await fn();results.push({name,ok:true,detail:d||null});}catch(e){failures.push({name,message:e.message});results.push({name,ok:false,detail:{message:e.message}});}}async function ready(){const d=Date.now()+15000;while(Date.now()<d){try{if(await ev("document.readyState==='complete'"))return;}catch{}await wait(100);}throw Error('ready timeout');}async function login(name,pw){const dl=Date.now()+10000;while(Date.now()<dl){try{if(await ev("(()=>{const l=document.querySelector('#cms-login');return document.readyState==='complete'&&!!l&&!l.hidden&&!!document.querySelector('#cms-login [name=\"password\"]')})()"))break;}catch{}await wait(100);}await ev(`(()=>{const n=document.querySelector('#cms-login [name="userName"]'),p=document.querySelector('#cms-login [name="password"]');n.value=${JSON.stringify(name)};p.value=${JSON.stringify(pw)};document.querySelector('#cms-login form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}))})()`);await wait(500);}
try{server=http.createServer(serve);await new Promise((r,j)=>server.listen(port,'127.0.0.1',e=>e?j(e):r()));browser=spawn(chrome,['--headless=new','--disable-gpu','--no-sandbox','--no-first-run','--disable-extensions','--remote-debugging-port='+cdpPort,'--user-data-dir='+profile,'about:blank'],{stdio:'ignore'});let target;for(let i=0;i<150&&!target;i++){try{target=(await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json()).find(t=>t.type==='page');}catch{}if(!target)await wait(100);}if(!target)throw Error('CDP unavailable');ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j});ws.onmessage=e=>{const m=JSON.parse(e.data),p=pending.get(m.id);if(!p)return;pending.delete(m.id);clearTimeout(p.t);m.error?p.reject(Error(JSON.stringify(m.error))):p.resolve(m.result||{})};await cdp('Page.enable');await cdp('Emulation.setDeviceMetricsOverride',{width:1440,height:1200,deviceScaleFactor:1,mobile:false});await cdp('Page.navigate',{url:`http://127.0.0.1:${port}/cms.html?cb=trash-real`});await ready();await login('管理者','member-pass');await ev("loadList('article',{force:true})");await wait(400);await step('記事削除は行データ付きで共有保存',async()=>{await ev("window.__gasLog=[];confirmDelete('article',2,'共有記事');document.querySelector('#confirmOk').click()");await wait(700);const v=await ev("({delete:window.__gasLog.find(x=>x.action==='delete_row'),add:window.__gasLog.find(x=>x.action==='cms_trash_add'),count:document.querySelector('#trash-count').textContent})");if(!v.delete||!v.add||v.add.item.row.title!=='共有記事'||v.count!=='(1)')throw Error(JSON.stringify(v));return v;});
await step('別端末でも同じごみ箱を表示',async()=>{await ev("localStorage.clear();location.reload()");await ready();await login('管理者','member-pass');await ev("openTrash()");await wait(500);const v=await ev("({text:document.body.textContent.includes('共有記事'),deleted:document.querySelector('.cms-trash-overlay')?.textContent.includes('削除: 管理者'),count:document.querySelector('#trash-count').textContent})");if(!v.text||!v.deleted||v.count!=='(1)')throw Error(JSON.stringify(v));return v;});
await step('復元はadd_article後にごみ箱を消す',async()=>{await ev("window.__gasLog=[];document.querySelector('[data-trash-action=restore]').click()");await wait(700);const v=await ev("({add:window.__gasLog.find(x=>x.action==='add_article'),remove:window.__gasLog.find(x=>x.action==='cms_trash_remove'),underscore:window.__gasLog.find(x=>x.action==='add_article')?('_row' in window.__gasLog.find(x=>x.action==='add_article')):true,count:document.querySelector('#trash-count').textContent})");if(!v.add||!v.remove||v.underscore||v.count!=='')throw Error(JSON.stringify(v));return v;});
await step('旧ごみ箱は元の削除日を表示し、移行した管理者を削除者にしない',async()=>{
  const now=Date.now(), day=86400000;
  const items=[
    {id:'migrated',section:'article',name:'移行した記事',deletedAt:new Date(now-day).toISOString(),deletedBy:'admin',item:{row:{id:'legacy'},deletedAt:now-20*day}},
    {id:'normal',section:'article',name:'通常の記事',deletedAt:new Date(now-day).toISOString(),deletedBy:'山田',item:{row:{id:'normal'}}}
  ];
  await ev(`window.__trash.push(...${JSON.stringify(items)})`);
  try{
    await ev('openTrash()');
    const dialog=await ev(`({
      migrated:document.querySelector('.cms-trash-overlay [data-trash-entry="migrated"] span').innerText,
      normal:document.querySelector('.cms-trash-overlay [data-trash-entry="normal"] span').innerText
    })`);
    assert.match(dialog.migrated,/20日前/);
    assert.match(dialog.migrated,/このパソコンの控えから移したもの（削除した人の記録なし）/);
    assert.doesNotMatch(dialog.migrated,/1日前|削除:|admin/);
    assert.match(dialog.normal,/1日前 · 削除: 山田/);
    await ev("document.querySelector('.cms-trash-overlay [data-trash-close]').click();document.querySelector('#btn-recent-changes').click()");
    const deadline=Date.now()+5000;
    while(!await ev("!!document.querySelector('#cms-recent-results')")){
      if(Date.now()>deadline)throw Error('最近の変更の読み込みがタイムアウトしました');
      await wait(50);
    }
    const recent=await ev(`(()=>{
      const rows=()=>[...document.querySelectorAll('#cms-recent-results tbody tr')].map(tr=>[...tr.cells].map(td=>td.innerText));
      const select=(id,value)=>{const el=document.getElementById(id);el.value=value;el.dispatchEvent(new Event('change'));};
      const week=rows().map(r=>r[3]);
      select('cms-recent-period','30');
      select('cms-recent-person','__none');
      return {week,unnamed:rows()};
    })()`);
    assert.deepEqual(recent.week,['通常の記事']);
    assert.equal(recent.unnamed.length,1);
    assert.match(recent.unnamed[0][0],/20日前/);
    assert.equal(recent.unnamed[0][1],'名前なし');
    assert.equal(recent.unnamed[0][3],'移行した記事');
    return {dialog,recent};
  }finally{
    await ev("closeRecentChanges();document.querySelector('.cms-trash-overlay [data-trash-close]')?.click();window.__trash.splice(-2);loadTrash_()");
  }
});
await step('完全削除の確認を守る',async()=>{await ev("window.__trash.push({id:'permanent',section:'article',name:'完全削除',deletedAt:new Date().toISOString(),deletedBy:'',item:{row:{id:'x'}}});loadTrash_().then(openTrash);window.confirm=()=>false");await wait(400);const before=await ev("window.__gasLog.length");await ev("document.querySelector('[data-trash-id=permanent][data-trash-action=remove]').click()");await wait(200);const after=await ev("window.__gasLog.length");if(before!==after)throw Error('cancel sent request');await ev("window.confirm=()=>true;document.querySelector('[data-trash-id=permanent][data-trash-action=remove]').click()");await wait(400);return {sent:await ev("window.__gasLog.filter(x=>x.action==='cms_trash_remove').length")};});
await step('旧ごみ箱移行は順次で成功分だけ削除',async()=>{await ev("window.__failTrashAdd=1;localStorage.setItem('cms_trash_v1',JSON.stringify([{section:'article',row:{id:'m1',name:'移行1'},deletedAt:Date.now()},{section:'article',row:{id:'m2',name:'移行2'},deletedAt:Date.now()}]));window.__gasLog=[];window.__addTimings=[];(async()=>{await migrateLocalTrash_()})()");const v=await ev("({adds:window.__gasLog.filter(x=>x.action==='cms_trash_add').length,key:localStorage.getItem('cms_trash_v1'),timings:window.__addTimings})");if(v.adds!==2||!v.key||JSON.parse(v.key).length!==1||!(v.timings?.[0]?.end<=v.timings?.[1]?.start))throw Error(JSON.stringify(v));return v;});
await step('旧ごみ箱移行は5件すべて順次で成功',async()=>{const v=await ev("(async()=>{window.__failTrashAdd=0;localStorage.setItem('cms_trash_v1',JSON.stringify(Array.from({length:5},(_,i)=>({section:'article',row:{id:'m'+(i+3),name:'移行'+(i+3)},deletedAt:Date.now()}))));window.__gasLog=[];window.__addTimings=[];await migrateLocalTrash_();const adds=window.__gasLog.filter(x=>x.action==='cms_trash_add'),ids=adds.map(x=>x.item.row.id),timings=window.__addTimings;return {adds:adds.length,ids,key:localStorage.getItem('cms_trash_v1'),sequential:timings.length===5&&timings.every((t,i)=>i===0||t.start>=timings[i-1].end)}})()");if(v.adds!==5||new Set(v.ids).size!==5||v.key!==null||!v.sequential)throw Error(JSON.stringify(v));return v;});
await step('保存失敗は端末控えと通知',async()=>{await ev("window.__failTrashAdd=1;window.__gasLog=[];(async()=>{await saveDeletedItem('article',{id:'fallback',name:'控え'},null)})()");const v=await ev("({saved:JSON.parse(localStorage.getItem('cms_trash_v1')||'[]').some(x=>x.row.id==='fallback'),toast:[...document.querySelectorAll('.toast,.toast-message')].some(x=>x.textContent.includes('このパソコンだけに控え'))})");if(!v.saved||!v.toast)throw Error(JSON.stringify(v));return v;});
await step('XSSはテキスト表示',async()=>{await ev("window.__trash.push({id:'xss',section:'article',name:'<img src=x onerror=window.__xss=1>',deletedAt:new Date().toISOString(),deletedBy:'',item:{row:{id:'x'}}});loadTrash_().then(openTrash)");await wait(400);const v=await ev("({xss:window.__xss,imgs:document.querySelectorAll('.cms-trash-overlay img').length,text:document.querySelector('.cms-trash-overlay')?.textContent.includes('<img src=x onerror=window.__xss=1>')})");if(v.xss!==undefined||v.imgs!==0||!v.text)throw Error(JSON.stringify(v));return v;});
await step('編集者はごみ箱通信なし',async()=>{await ev("cmsLogout()");await wait(500);await login('編集者','member-pass');const v=await ev("(()=>{window.__gasLog=[];openTrash();return {dialog:!!document.querySelector('.cms-trash-overlay'),calls:window.__gasLog.filter(x=>String(x.action).startsWith('cms_trash_')).length}})()");if(v.dialog||v.calls)throw Error(JSON.stringify(v));return v;});
await step('390px dpr2でも横幅内',async()=>{await cdp('Emulation.setDeviceMetricsOverride',{width:390,height:1200,deviceScaleFactor:2,mobile:true});await ev("cmsLogout()");await wait(500);await login('','shared-pass');await ev("openTrash()");await wait(400);const v=await ev("(()=>{const d=document.querySelector('.cms-trash-overlay .dialog-box'),r=d?.getBoundingClientRect();return {scroll:document.documentElement.scrollWidth,client:document.documentElement.clientWidth,right:r?.right||0}})()");if(v.scroll>v.client+1||v.right>391)throw Error(JSON.stringify(v));return v;});
}catch(e){failures.push({name:'setup',message:e.message});}finally{console.log(JSON.stringify({ok:!failures.length,results,failures},null,2));try{ws?.close()}catch{}if(browser){browser.kill('SIGTERM');await wait(300)}try{server?.close()}catch{}try{fs.rmSync(profile,{recursive:true,force:true})}catch{}if(failures.length)process.exitCode=1;}
