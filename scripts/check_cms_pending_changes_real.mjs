#!/usr/bin/env node
/* CMSの「公開待ちの変更」をローカル配信・偽GAS・CDPで実ブラウザ検査する。 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import vm from 'node:vm';
import {spawn, spawnSync} from 'node:child_process';

const ROOT=path.join(process.cwd(),'LP');
const MIME={'.html':'text/html;charset=utf-8','.js':'text/javascript;charset=utf-8','.css':'text/css;charset=utf-8','.json':'application/json'};
const chrome=['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','google-chrome','google-chrome-stable','chromium','chromium-browser'].find(x=>x.includes('/')?fs.existsSync(x):spawnSync('which',[x],{stdio:'ignore'}).status===0);
if(!chrome){console.log('⚠️ CMS公開待ちの変更 実ブラウザ検査をスキップ（headless Chromeが見つからない）');process.exit(0);}

const hash=text=>crypto.createHash('sha256').update(text).digest('hex');
const sharedHash=hash('shared-pass'), editorHash=hash('abcdefgh');
const today='2026-12-15T09:00:00.000Z';
const sheets={
  FESTIVALS:[{_row:2,id:'festival-one',name:'Test Festival',date:'2026-12-20',status:'published'}],
  ARTISTS:[{_row:2,id:'artist-one',name:'Test Artist',status:'published'}],
  VENUES:[{_row:2,id:'venue-one',name:'Test Venue',status:'published'}],
  EVENTS:[],
  ARTICLES:[
    {_row:2,id:'article-one',image:'images/articles/one.webp',title:'新しい記事タイトル',category:'REPORT',date:'2026-12-01',excerpt:'概要',body:'<p>本文</p>',status:'published',lastEditedAt:today,lastEditedBy:'山田'},
    {_row:3,id:'article-draft',title:'今日の下書き記事',category:'REPORT',date:'2026-12-02',excerpt:'下書き概要',body:'<p>下書き本文</p>',status:'draft',lastEditedAt:today,lastEditedBy:'山田'},
  ],
  AUTHORS:[],EDITIONS:[],LINEUPS:[]
};
const users={yamada:{id:'yamada',name:'山田',role:'editor',disabled:false,passHash:editorHash,createdAt:'2026-12-01',updatedAt:'2026-12-01'}};
const fakeGas=`
(function(){
  const sheets=${JSON.stringify(sheets)}, users=${JSON.stringify(users)};
  const sessions=new Map(); let tokenNo=0;
  const reply=data=>({ok:true,status:200,json:async()=>data,clone(){return reply(data)}});
  const copy=rows=>JSON.parse(JSON.stringify(rows||[]));
  window.__fakeSheets=sheets; window.__gasLog=[]; window.__publishCount=0;
  const originalFetch=window.fetch;
  window.fetch=async function(url,options){
    if(!String(url).includes('script.google.com')) return originalFetch.apply(this,arguments);
    const method=String(options?.method||'GET').toUpperCase(); let body={};
    try{body=options?.body?JSON.parse(options.body):{};}catch{}
    if(body.action) window.__gasLog.push(body);
    if(method==='GET'){
      const u=new URL(url); const action=u.searchParams.get('action');
      if(action==='get_sheet') return reply({status:'ok',rows:copy(sheets[u.searchParams.get('sheet')])});
      if(action==='get_all_sheets') return reply({status:'ok',sheets:Object.fromEntries(Object.entries(sheets).map(([k,v])=>[k,copy(v)]))});
      return reply({status:'ok',rows:[]});
    }
    if(body.action==='login'){
      let user=null;
      if(!String(body.userName||'').trim()&&body.passHash==='${sharedHash}') user={name:'',role:'admin',shared:true};
      else user=Object.values(users).find(u=>!u.disabled&&u.name.toLowerCase()===String(body.userName||'').trim().toLowerCase()&&u.passHash===body.passHash);
      if(!user)return reply({status:'error',message:'invalid credentials'});
      const token='fake-token-'+(++tokenNo); sessions.set(token,user.id||'shared');
      return reply({status:'ok',token,expires:Date.now()+86400000,user:{id:user.id||'',name:user.name,role:user.role,shared:!!user.shared}});
    }
    const uid=sessions.get(body.cmsAuth), current=uid==='shared'?{role:'admin'}:users[uid];
    if(body.action==='publish_data_js'){if(current?.role!=='admin')return reply({status:'error',reason:'forbidden'});window.__publishCount++;return reply({status:'ok'});}
    if(body.action==='update_row'){
      const section=body.sheet==='ARTICLES'?'ARTICLES':body.sheet; const rows=sheets[section]||[]; const row=rows.find(x=>String(x._row)===String(body.row));
      if(!row)return reply({status:'error',message:'row not found'});
      const expect=body.__expect;
      if(expect && (String(row[expect.idField]??'')!==String(expect.idValue??'')
        || String(row.lastEditedAt??'')!==String(expect.lastEditedAt??''))) {
        return reply({status:'conflict',reason:'changed',current:copy(row)});
      }
      const next={...body};
      ['action','sheet','row','cmsAuth','__expect','__force'].forEach(key=>delete next[key]);
      const today=new Date().toISOString();
      Object.assign(row,next,{lastEditedAt:today,lastEditedBy:current?.name||'管理者'});
      return reply({status:'ok',lastEditedAt:today});
    }
    return reply({status:'ok'});
  };
})();
`;

let server,browser,ws,nextId=0; const pending=new Map(),dialogMessages=[];
const port=12000+Math.floor(Math.random()*1000), cdpPort=port+1;
const profile=fs.mkdtempSync(path.join(os.tmpdir(),'tj-cms-pending-'));
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const cdp=(method,params={})=>new Promise((resolve,reject)=>{const id=++nextId,t=setTimeout(()=>{pending.delete(id);reject(new Error('CDP timeout: '+method));},20000);pending.set(id,{resolve,reject,t});ws.send(JSON.stringify({id,method,params}));});
const evaluate=async expression=>{try{new vm.Script(String(expression));}catch(error){throw new Error('evaluate JS compile failed: '+error.message+'\n'+expression);}const r=await cdp('Runtime.evaluate',{expression:String(expression),awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw new Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text||'Runtime.evaluate failed');return r.result?.value;};
const pageUrl=()=>`http://127.0.0.1:${port}/cms.html?cb=cms-pending-real-${Date.now()}`;
const serve=(req,res)=>{const u=new URL(req.url,'http://localhost');let p=decodeURIComponent(u.pathname);if(p==='/')p='/cms.html';const file=path.resolve(ROOT,'.'+p);if(!file.startsWith(ROOT)||!fs.existsSync(file)){res.writeHead(404);return res.end();}let body=fs.readFileSync(file);if(p==='/cms.js')body=Buffer.from(fakeGas+'\n'+body.toString('utf8'));res.writeHead(200,{'Content-Type':MIME[path.extname(file)]||'application/octet-stream'});res.end(body);};
const failures=[],results=[];
async function step(name,fn){try{const detail=await fn();results.push({name,ok:true,detail:detail||null});}catch(error){failures.push({name,message:error.message});results.push({name,ok:false,detail:{message:error.message}});}}
async function waitReady(){const deadline=Date.now()+15000;while(Date.now()<deadline){try{if(await evaluate("document.readyState==='complete'&&document.querySelector('#cms-login')"))return;}catch{}await wait(100);}throw new Error('CMS page did not become ready within 15s');}
async function waitLoginAfterReload(){const deadline=Date.now()+10000;while(Date.now()<deadline){try{if(await evaluate("document.readyState==='complete'&&(()=>{const x=document.querySelector('#cms-login');return x&&!x.hidden})()"))return;}catch{}await wait(100);}throw new Error('CMS login did not become visible within 10s');}
async function navigate(url){await cdp('Page.navigate',{url});await waitReady();}
async function installConfirmOverride(){await evaluate('window.confirm=()=>true');}
async function submitLogin(name,pw){await evaluate(`(()=>{const n=document.querySelector('#cms-login [name="userName"]'),p=document.querySelector('#cms-login [name="password"]');n.value=${JSON.stringify(name)};p.value=${JSON.stringify(pw)};document.querySelector('#cms-login form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));})()`);await wait(500);await installConfirmOverride();}
const visible=id=>`(()=>{const el=document.querySelector(${JSON.stringify(id)}),r=el?.getBoundingClientRect();return !!el&&getComputedStyle(el).display!=='none'&&r.height>0})()`;
const panelVisible=()=>evaluate(visible('#cms-pending-panel'));
async function openPending(){await evaluate('document.querySelector("#btn-pending-view").click()');const d=Date.now()+6000;while(Date.now()<d){if(await panelVisible())return;await wait(100);}const detail=await evaluate("document.querySelector('#ai-error-modal')?.textContent||''").catch(()=> '');throw new Error('公開待ちパネルが開きません'+(detail?' / '+detail:''));}
async function closeBy(selector){await evaluate(`document.querySelector(${JSON.stringify(selector)})?.click()`);await wait(200);if(await panelVisible())throw new Error('公開待ちパネルが閉じません');const state=await evaluate("(()=>{const b=document.querySelector('#btn-publish-now');return {disabled:!!b?.disabled,text:b?.textContent||''}})()");if(state.disabled||!state.text.includes('サイトに公開'))throw new Error('Publishボタンの状態が不正です: '+JSON.stringify(state));if(await evaluate("window.__publishCount" )!==0)throw new Error('キャンセル時にpublish_data_jsを受信しました');}
async function installLiveStub(){await evaluate("(()=>{const d=JSON.parse(JSON.stringify(window.__fakeSheets));if(d.ARTICLES?.[0])d.ARTICLES[0].title='公開中の旧タイトル';const LIVE=buildFullDataJs(d);window.fetchPublishedDataJs=()=>Promise.resolve(LIVE);})()");}
async function freshLogin(name,pw){await evaluate('localStorage.clear();sessionStorage.clear();window.__publishCount=0;window.__gasLog=[];location.reload()');await waitLoginAfterReload();await installConfirmOverride();await submitLogin(name,pw);await installConfirmOverride();await installLiveStub();}

try{
  server=http.createServer(serve);await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve);});
  browser=spawn(chrome,['--headless=new','--disable-background-networking','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1','--no-proxy-server','--disable-gpu','--no-sandbox','--no-first-run','--disable-extensions','--remote-debugging-port='+cdpPort,'--user-data-dir='+profile,'about:blank'],{stdio:'ignore'});
  let target,lastError;const deadline=Date.now()+15000;while(Date.now()<deadline&&!target){try{const list=await(await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();target=list.find(t=>t.type==='page');}catch(error){lastError=error;}if(!target)await wait(100);}if(!target)throw new Error('CDP page unavailable'+(lastError?': '+lastError.message:''));
  ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((resolve,reject)=>{ws.addEventListener('open',resolve);ws.addEventListener('error',reject);});ws.addEventListener('message',event=>{const msg=JSON.parse(event.data);if(msg.method==='Page.javascriptDialogOpening'){dialogMessages.push(msg.params?.message||'');cdp('Page.handleJavaScriptDialog',{accept:true}).catch(()=>{});return;}const p=pending.get(msg.id);if(!p)return;pending.delete(msg.id);clearTimeout(p.t);if(msg.error)p.reject(new Error(JSON.stringify(msg.error)));else p.resolve(msg.result||{});});
  await cdp('Page.enable');await cdp('Runtime.enable');await cdp('Emulation.setDeviceMetricsOverride',{width:1440,height:1200,deviceScaleFactor:1,mobile:false});await navigate(pageUrl());await installConfirmOverride();
  await installLiveStub();

  await step('1440 管理者の公開待ち表示',async()=>{await submitLogin('','shared-pass');const v=await evaluate(`(()=>({pending:${visible('#btn-pending-view')},publish:${visible('#btn-publish-now')}}))()`);if(!v.pending||!v.publish)throw new Error(JSON.stringify(v));await openPending();const text=await evaluate("document.querySelector('#cms-pending-panel').textContent");if(!text.includes('記事')||!text.includes('山田')||!text.includes('変更')||!text.includes('追加')||!text.includes('下書き（サイトには出ません）')||!text.includes('今日の下書き記事'))throw new Error(text);return v;});
  await step('やめるでキャンセル',async()=>{await evaluate('publishDataJs()');await wait(500);if(!await panelVisible())throw new Error('パネルが開きません');return closeBy('[data-pending-cancel]');});
  await step('×でキャンセル',async()=>{await evaluate('publishDataJs()');await wait(500);if(!await panelVisible())throw new Error('パネルが開きません');return closeBy('#cms-pending-panel .cms-members-close');});
  await step('Escapeでキャンセル',async()=>{await evaluate('publishDataJs()');await wait(500);if(!await panelVisible())throw new Error('パネルが開きません');await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27,nativeVirtualKeyCode:27});await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27,nativeVirtualKeyCode:27});await wait(200);if(await panelVisible())throw new Error('Escapeで閉じません');const state=await evaluate("(()=>{const b=document.querySelector('#btn-publish-now');return {disabled:!!b?.disabled,text:b?.textContent||''}})()");if(state.disabled||!state.text.includes('サイトに公開'))throw new Error('Publishボタンの状態が不正です: '+JSON.stringify(state));if(await evaluate("window.__publishCount")!==0)throw new Error('Escape後にpublish_data_jsを受信しました');return {closed:true,state};});
  await step('メイン画像が空欄なら送信前に止まる',async()=>{
    const original=await evaluate('window.__fakeSheets.ARTICLES[0].image');
    try{
      await evaluate('window.__fakeSheets.ARTICLES[0].image="";document.querySelector("#btn-publish-now").click()');
      await wait(500);
      const message=await evaluate('document.querySelector("#ai-error-modal pre")?.textContent||""');
      if(!message.includes('「新しい記事タイトル」 — メイン画像が空欄です') || await panelVisible() || await evaluate('window.__publishCount')!==0) throw new Error(message||'画像エラーが表示されません');
    }finally{
      await evaluate('document.querySelector("#ai-error-modal button")?.click();window.__fakeSheets.ARTICLES[0].image='+JSON.stringify(original));
    }
  });
  await step('この内容で公開する',async()=>{await evaluate('publishDataJs()');await wait(500);if(!await panelVisible())throw new Error('パネルが開きません');await evaluate('document.querySelector("[data-pending-confirm]").click()');const d=Date.now()+5000;while(Date.now()<d&&await evaluate("window.__publishCount")!==1)await wait(100);if(await evaluate("window.__publishCount")!==1)throw new Error('publish_data_js受信数が1ではありません');return {publishCount:1};});
  await step('編集者は公開できない',async()=>{await freshLogin('山田','abcdefgh');const v=await evaluate(`(()=>({pending:${visible('#btn-pending-view')},publish:${visible('#btn-publish-now')}}))()`);if(!v.pending||v.publish)throw new Error(JSON.stringify(v));await openPending();const text=await evaluate("document.querySelector('#cms-pending-panel').textContent");if(text.includes('この内容で公開する'))throw new Error('編集者に公開ボタンがあります');await closeBy('[data-pending-cancel]');if(await evaluate("window.__publishCount")!==0)throw new Error('編集者のpublish_data_js受信数が0ではありません');return v;});
  await step('公開待ち表示はXSSを実行しない',async()=>{await freshLogin('','shared-pass');await evaluate("window.__fakeSheets.ARTICLES[0].title='<img src=x onerror=window.__xss=1>';window.__xss=undefined");await openPending();const v=await evaluate("({img:document.querySelectorAll('#cms-pending-panel img').length,xss:window.__xss,text:document.querySelector('#cms-pending-panel').textContent})");if(v.img!==0||v.xss!==undefined)throw new Error(JSON.stringify(v));await closeBy('[data-pending-cancel]');return {img:0,xss:null};});
  await step('390px メニューと横幅',async()=>{await cdp('Emulation.setDeviceMetricsOverride',{width:390,height:1200,deviceScaleFactor:2,mobile:true});await evaluate('document.querySelector(".cms-menu-toggle").click()');await wait(250);const v=await evaluate(`(()=>({menuOpen:document.body.classList.contains('cms-menu-open'),pending:${visible('#btn-pending-view')},publish:${visible('#btn-publish-now')},scroll:document.documentElement.scrollWidth,client:document.documentElement.clientWidth}))()`);if(!v.menuOpen||!v.pending||!v.publish||v.scroll>v.client+1)throw new Error(JSON.stringify(v));await evaluate('document.querySelector("#btn-pending-view").click()');await wait(500);const panel=await evaluate("(()=>{const p=document.querySelector('#cms-pending-panel'),c=p.querySelector('.cms-pending-card'),t=p.querySelector('.cms-pending-table');return {visible:getComputedStyle(p).display!=='none'&&p.getBoundingClientRect().height>0,scroll:document.documentElement.scrollWidth,client:document.documentElement.clientWidth,cardOverflow:getComputedStyle(c).overflowX,tableScroll:t?.scrollWidth||0,tableClient:t?.clientWidth||0}})()");if(panel.scroll>panel.client+1||!(panel.cardOverflow==='auto'||panel.tableScroll<=panel.tableClient))throw new Error(JSON.stringify(panel));await evaluate('closePendingChanges()');return {...v,panel};});
  await step('保存後案内',async()=>{await evaluate('document.querySelector(".cms-menu-toggle")?.click()');await evaluate('loadList("article",{force:true})');await wait(500);await evaluate('editRow("article",2);document.querySelector("#ar-status").value="draft";saveEdit("article")');await wait(900);const draft=await evaluate("document.querySelector('#toast')?.textContent||''");if(draft!=='保存しました。下書きなので、サイトには出ません')throw new Error('draft toast: '+draft);await evaluate('loadList("article",{force:true})');await wait(400);await evaluate('editRow("article",2);document.querySelector("#ar-status").value="published";saveEdit("article")');await wait(900);const adminPublished=await evaluate("document.querySelector('#toast')?.textContent||''");if(adminPublished!=='保存しました。サイトに出すには「サイトに公開」を押してください')throw new Error('admin published toast: '+adminPublished);await freshLogin('山田','abcdefgh');await installLiveStub();await evaluate('loadList("article",{force:true})');await wait(500);await evaluate('editRow("article",2);document.querySelector("#ar-status").value="published";saveEdit("article")');await wait(900);const editorPublished=await evaluate("document.querySelector('#toast')?.textContent||''");if(editorPublished!=='保存しました。サイトに出すには管理者が「サイトに公開」を押します')throw new Error('editor published toast: '+editorPublished);return {draft,adminPublished,editorPublished};});
}catch(error){failures.push({name:'setup',message:error.message});}
finally{console.log(JSON.stringify({ok:failures.length===0,results,failures,dialogMessages},null,2));try{ws?.close();}catch{}if(browser){let exited=Promise.resolve();if(browser.exitCode===null){exited=new Promise(resolve=>{const timer=setTimeout(resolve,3000);browser.once('exit',()=>{clearTimeout(timer);resolve();});});browser.kill('SIGTERM');}await exited;}try{server?.close();}catch{}try{fs.rmSync(profile,{recursive:true,force:true,maxRetries:5,retryDelay:200});}catch{}if(failures.length)process.exitCode=1;}
