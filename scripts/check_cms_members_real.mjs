#!/usr/bin/env node
/* CMSのログイン・メンバー管理・同時編集ガードを実ブラウザで確認する。 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import {spawn, spawnSync} from 'node:child_process';

const ROOT=path.join(process.cwd(),'LP');
const MIME={'.html':'text/html;charset=utf-8','.js':'text/javascript;charset=utf-8','.css':'text/css;charset=utf-8','.json':'application/json'};
const chrome=['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','google-chrome','google-chrome-stable','chromium','chromium-browser'].find(x=>x.includes('/')?fs.existsSync(x):spawnSync('which',[x],{stdio:'ignore'}).status===0);
if(!chrome){console.log('⚠️ CMSメンバー実ブラウザ検査をスキップ（headless Chromeが見つからない）');process.exit(0);}

const hash=text=>crypto.createHash('sha256').update(text).digest('hex');
const sharedHash=hash('shared-pass'), memberHash=hash('abcdefgh');
const article={_row:2,id:'a1',title:'T',category:'REPORT',date:'2026-12-01',excerpt:'E',body:'<p>Body</p>',status:'published',lastEditedAt:'2026-12-13T06:46:34.126Z',lastEditedBy:'X'};
const users={
  yamada:{id:'yamada',name:'山田',role:'editor',disabled:false,passHash:memberHash,createdAt:'2026-12-01',updatedAt:'2026-12-01'},
};
const sessions=new Map();
let lastUpdate=null, serverConflict=false, tokenNo=0;
const publicUsers=()=>Object.values(users).map(({id,name,role,disabled,createdAt,updatedAt})=>({id,name,role,disabled,createdAt,updatedAt}));
const response=data=>({ok:true,status:200,json:async()=>data,clone(){return response(data)}});
const fakeGas=`
(function(){
  const users=${JSON.stringify(users)};
  const article=${JSON.stringify(article)};
  const otherArticle={_row:3,id:'a2',title:'Other',category:'REPORT',date:'2026-12-02',excerpt:'Other excerpt',body:'<p>Other body</p>',status:'published',lastEditedAt:'2026-12-13T06:46:34.126Z',lastEditedBy:'X'};
  const sessions=new Map(); let tokenNo=0;
  const publicUsers=()=>Object.values(users).map(({id,name,role,disabled,passHash,createdAt,updatedAt})=>({id,name,role,disabled,createdAt,updatedAt}));
  const reply=data=>({ok:true,status:200,json:async()=>data,clone(){return reply(data)}});
  const originalFetch=window.fetch;
  window.__lastUpdate=null; window.__serverConflict=false; window.__forceForbidden=false; window.__gasLog=[]; window.__fakeUsers=users;
  window.fetch=async function(url,options){
    if(!String(url).includes('script.google.com')) return originalFetch.apply(this,arguments);
    const method=String(options?.method||'GET').toUpperCase();
    let body={}; try{body=options?.body?JSON.parse(options.body):{};}catch{}
    if(body.action) window.__gasLog.push(body);
    if(method==='GET'){
      const u=new URL(url); if(u.searchParams.get('action')==='get_sheet'&&u.searchParams.get('sheet')==='ARTICLES') return reply({status:'ok',rows:[article,otherArticle]});
      return reply({status:'ok',rows:[]});
    }
    if(body.action==='login'){
      let user=null;
      if(!String(body.userName||'').trim()&&body.passHash==='${sharedHash}') user={name:'',role:'admin',shared:true};
      else user=Object.values(users).find(u=>!u.disabled&&u.name.toLowerCase()===String(body.userName||'').trim().toLowerCase()&&u.passHash===body.passHash);
      if(!user) return reply({status:'error',message:'invalid credentials'});
      const token='fake-token-'+(++tokenNo); sessions.set(token,user.id||'shared'); return reply({status:'ok',token,expires:Date.now()+86400000,user:{id:user.id||'',name:user.name,role:user.role,shared:!!user.shared}});
    }
    const uid=sessions.get(body.cmsAuth), current=uid==='shared'?{role:'admin'}:users[uid];
    if(window.__forceForbidden && (body.action==='publish_data_js'||body.action==='delete_row')) return reply({status:'error',reason:'forbidden',message:'この操作は管理者だけができます'});
    if(current?.role==='editor' && (body.action==='publish_data_js'||body.action==='delete_row'||body.__bulk)) return reply({status:'error',reason:'forbidden',message:'この操作は管理者だけができます'});
    if(body.action==='cms_users_list') return current?.role==='admin'?reply({status:'ok',users:publicUsers()}):reply({status:'error',message:'権限がありません'});
    if(body.action==='cms_users_save'){
      if(current?.role!=='admin') return reply({status:'error',message:'権限がありません'});
      if(body.id){ if(!users[body.id]) return reply({status:'error',message:'メンバーが見つかりません'}); users[body.id].name=body.name; users[body.id].role=body.role; if(body.passHash) users[body.id].passHash=body.passHash; }
      else { const id='member-'+Object.keys(users).length; users[id]={id,name:body.name,role:body.role,disabled:false,passHash:body.passHash,createdAt:'2026-12-15',updatedAt:'2026-12-15'}; }
      return reply({status:'ok',users:publicUsers()});
    }
    if(body.action==='cms_users_disable'){
      if(current?.role!=='admin'||!users[body.id]) return reply({status:'error',message:'権限がありません'});
      users[body.id].disabled=!!body.disabled; return reply({status:'ok',users:publicUsers()});
    }
    if(body.action==='update_row'){
      window.__lastUpdate=JSON.parse(JSON.stringify(body));
      if(window.__serverConflict) return reply({status:'conflict',reason:'changed',current:{lastEditedBy:'山田'}});
      return reply({status:'ok',lastEditedAt:'2026-12-15T12:34:56.789Z'});
    }
    return reply({status:'ok'});
  };
})();
`;

let server,browser,ws,nextId=0; const pending=new Map();
const port=12000+Math.floor(Math.random()*1000), cdpPort=port+1;
const profile=fs.mkdtempSync(path.join(os.tmpdir(),'tj-cms-members-'));
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const cdp=(method,params={})=>new Promise((resolve,reject)=>{const id=++nextId,t=setTimeout(()=>{pending.delete(id);reject(new Error('CDP timeout: '+method));},20000);pending.set(id,{resolve,reject,t});ws.send(JSON.stringify({id,method,params}));});
const evaluate=async expression=>{const r=await cdp('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw new Error(r.exceptionDetails.text||'Runtime.evaluate failed');return r.result?.value;};
const pageUrl=()=>`http://127.0.0.1:${port}/cms.html?cb=cms-members-real-${Date.now()}`;
const serve=(req,res)=>{const u=new URL(req.url,'http://localhost');let p=decodeURIComponent(u.pathname);if(p==='/')p='/cms.html';const file=path.resolve(ROOT,'.'+p);if(!file.startsWith(ROOT)||!fs.existsSync(file)){res.writeHead(404);return res.end();}let body=fs.readFileSync(file);if(p==='/cms.js')body=Buffer.from(fakeGas+'\n'+body.toString('utf8'));res.writeHead(200,{'Content-Type':MIME[path.extname(file)]||'application/octet-stream'});res.end(body);};

const failures=[]; const results=[];
async function step(name,fn){try{const detail=await fn();results.push({name,ok:true,detail:detail||null});}catch(error){const detail={message:error.message};failures.push({name,...detail});results.push({name,ok:false,detail});}}
async function waitReady(){const deadline=Date.now()+15000;while(Date.now()<deadline){try{if(await evaluate("document.readyState==='complete'&&document.querySelector('#cms-login')"))return;}catch{}await wait(100);}throw new Error('CMS page did not become ready within 15s');}
async function waitLoginAfterReload(){const deadline=Date.now()+10000;while(Date.now()<deadline){try{if(await evaluate("document.readyState==='complete'&&(()=>{const login=document.querySelector('#cms-login');return login&&!login.hidden})()"))return;}catch{}await wait(100);}throw new Error('CMS login did not become visible within 10s');}
async function navigate(url){await cdp('Page.navigate',{url});await waitReady();}
async function submitLogin(name,pw){await evaluate(`(()=>{const n=document.querySelector('#cms-login [name="userName"]'),p=document.querySelector('#cms-login [name="password"]');n.value=${JSON.stringify(name)};p.value=${JSON.stringify(pw)};document.querySelector('#cms-login form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));})()`);}
async function clearAndNavigate(){await evaluate("localStorage.clear();sessionStorage.clear()");await navigate(pageUrl());}

try{
  server=http.createServer(serve);
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve);});
  browser=spawn(chrome,['--headless=new','--disable-gpu','--no-sandbox','--no-first-run','--disable-extensions','--remote-debugging-port='+cdpPort,'--user-data-dir='+profile,'about:blank'],{stdio:'ignore'});
  let target,lastError;const deadline=Date.now()+15000;
  while(Date.now()<deadline&&!target){try{const list=await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();target=list.find(t=>t.type==='page');}catch(error){lastError=error;}if(!target)await wait(100);}
  if(!target)throw new Error('CDP page unavailable'+(lastError?': '+lastError.message:''));
  ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((resolve,reject)=>{ws.addEventListener('open',resolve);ws.addEventListener('error',reject);});
  ws.addEventListener('message',event=>{const msg=JSON.parse(event.data),p=pending.get(msg.id);if(!p)return;pending.delete(msg.id);clearTimeout(p.t);if(msg.error)p.reject(new Error(JSON.stringify(msg.error)));else p.resolve(msg.result||{});});
  await cdp('Page.enable');
  await cdp('Emulation.setDeviceMetricsOverride',{width:1440,height:1200,deviceScaleFactor:1,mobile:false});
  await cdp('Page.navigate',{url:pageUrl()});await waitReady();

  await step('1440 shared login',async()=>{const visible=await evaluate("getComputedStyle(document.querySelector('#cms-login')).display!=='none'&&!document.querySelector('#cms-login').hidden");if(!visible)throw new Error('ログインパネルが表示されていません');await submitLogin('','shared-pass');const ok=await (async()=>{const d=Date.now()+5000;while(Date.now()<d){const v=await evaluate("(()=>{const el=document.querySelector('#btn-cms-members'),r=el?.getBoundingClientRect();return {hidden:document.querySelector('#cms-login').hidden,shared:JSON.parse(localStorage.getItem('cms_user')||'null')?.shared,members:!!el&&getComputedStyle(el).display!=='none'&&(r?.height||0)>0}})()");if(v.hidden&&v.shared===true&&v.members)return v;await wait(100);}return null;})();if(!ok)throw new Error('shared login後の状態が不正です');return ok;});
  await step('1440 three failed logins',async()=>{await clearAndNavigate();for(let i=0;i<3;i++)await submitLogin('','wrong-pass');const v=await evaluate("(()=>{const login=document.querySelector('#cms-login');return {text:document.body.textContent||'',loginHidden:!login||login.hidden}})()");if(!v.text.includes('Access denied')||!v.loginHidden)throw new Error(JSON.stringify(v));return v;});
  await clearAndNavigate();await submitLogin('','shared-pass');await wait(300);
  await step('member add is text-only and hashes password',async()=>{await evaluate("document.querySelector('#btn-cms-members').click()");await wait(300);await evaluate(`(()=>{const f=document.querySelector('#cms-members-panel .cms-member-add');f.elements.name.value='<img src=x onerror=window.__xss=1>山田';f.elements.role.value='editor';f.elements.password.value='abcdefgh';f.elements.password2.value='abcdefgh';f.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));})()`);await wait(500);const v=await evaluate("({xss:window.__xss||null,html:document.querySelector('.cms-members-list')?.innerHTML||'',text:document.querySelector('.cms-members-list')?.textContent||'',imgCount:document.querySelectorAll('.cms-members-list img').length,pass:window.__lastUpdate?.passHash||window.__fakeUsers?.[Object.keys(window.__fakeUsers||{}).find(k=>window.__fakeUsers[k].name?.includes('<img'))]?.passHash||''})");const member=await evaluate("window.__fakeUsers[Object.keys(window.__fakeUsers).find(k=>window.__fakeUsers[k].name?.includes('<img'))]");if(v.xss!==null||!v.text.includes('<img src=x onerror=window.__xss=1>山田')||v.html.includes('<img')||v.imgCount!==0||!member?.passHash||member.passHash==='abcdefgh'||!/^[0-9a-f]{64}$/.test(member.passHash))throw new Error(JSON.stringify({v,member}));return {textOnly:true,hashed:true};});
  await step('editor login is fixed and not admin',async()=>{await evaluate('cmsLogout()');await wait(700);await submitLogin('山田','abcdefgh');await wait(500);const v=await evaluate("(()=>{const el=document.querySelector('#btn-cms-members'),r=el?.getBoundingClientRect();return {label:document.querySelector('#cms-editor-name')?.textContent||'',button:!!document.querySelector('#cms-editor-name button'),membersHidden:!!el&&getComputedStyle(el).display==='none'&&(r?.height||0)===0}})()");if(!v.label.includes('山田')||v.button||!v.membersHidden)throw new Error(JSON.stringify(v));return v;});
  await step('editor restrictions are hidden and guarded',async()=>{const v=await evaluate("(()=>{window.__gasLog=[];const ids=['btn-publish-now','btn-bulk-assist','btn-bulk-import','btn-find-replace','btn-cms-members','btn-export-data','btn-open-trash'];const hidden=ids.every(id=>{const el=document.getElementById(id),r=el?.getBoundingClientRect();return !!el&&getComputedStyle(el).display==='none'&&(r?.height||0)===0});const trash=document.getElementById('btn-open-trash'),wrapper=trash?.parentElement,wrapperHidden=!!wrapper&&(getComputedStyle(wrapper).display==='none'||wrapper.getBoundingClientRect().height===0);openTrash();const trashDialog=[...document.querySelectorAll('.dialog-overlay')].some(el=>/Trash|ごみ箱/.test(el.textContent||''));loadList('article',{force:true});return {hidden,wrapperHidden,trashDialog,label:document.querySelector('#cms-editor-name')?.textContent||''}})()");await wait(500);const row=await evaluate("({deletes:[...document.querySelectorAll('.data-table tbody button')].filter(b=>b.textContent.includes('削除')).length})");await evaluate("publishDataJs();confirmDelete('article',2,'T')");const calls=await evaluate("window.__gasLog.filter(x=>x.action==='publish_data_js'||x.action==='delete_row').length");if(!v.hidden||!v.wrapperHidden||v.trashDialog||!v.label.includes('（編集者）')||row.deletes!==0||calls!==0)throw new Error(JSON.stringify({v,row,calls}));return {...v,...row,calls};});
  await step('admin controls and forbidden response panel',async()=>{await evaluate('cmsLogout()');await wait(700);await submitLogin('','shared-pass');await wait(500);const controls=await evaluate("(()=>{const ids=['btn-publish-now','btn-bulk-assist','btn-bulk-import','btn-find-replace','btn-cms-members','btn-export-data','btn-open-trash'];return {visible:ids.every(id=>{const el=document.getElementById(id),r=el?.getBoundingClientRect();return !!el&&getComputedStyle(el).display!=='none'&&(r?.height||0)>0}),label:document.querySelector('#cms-editor-name')?.textContent||''}})()");if(!controls.visible||!controls.label.includes('（共通パスワード）'))throw new Error(JSON.stringify(controls));await evaluate("loadList('article',{force:true})");await wait(500);await evaluate("window.__confirmCalled=false;window.confirm=()=>{window.__confirmCalled=true;return true};window.__forceForbidden=true;pendingDelete={section:'article',rowNum:2};executeDelete()");await wait(500);const v=await evaluate("({panel:document.querySelector('#ai-error-modal')?.textContent||'',confirmCalled:window.__confirmCalled||false,deleteCalls:window.__gasLog.filter(x=>x.action==='delete_row').length})");await evaluate("window.__forceForbidden=false");if(!v.panel.includes('この操作は管理者だけができます')||v.confirmCalled||v.deleteCalls!==1)throw new Error(JSON.stringify(v));return {...controls,...v};});
  await step('save sends expect and optimistic cache excludes internals',async()=>{await evaluate("loadList('article',{force:true})");await wait(500);await evaluate("editRow('article',2)");await wait(400);await evaluate("document.querySelector('#ar-title').value='Changed';document.querySelector('#ar-title').dispatchEvent(new Event('input',{bubbles:true}))");await evaluate("document.querySelector('#article-edit-banner button[onclick*=\"saveEdit\"]')?.click()");await wait(700);const v=await evaluate("({payload:window.__lastUpdate,cache:listCache.article.find(r=>r._row===2)})");if(v.payload?.__expect?.idField!=='id'||v.payload.__expect.idValue!=='a1'||v.payload.__expect.lastEditedAt!=='2026-12-13T06:46:34.126Z'||Object.prototype.hasOwnProperty.call(v.payload,'__force')||Object.keys(v.cache||{}).some(k=>k.startsWith('__')))throw new Error(JSON.stringify(v));return v;});
  await step('server conflict shows aiFail and v2 backup',async()=>{await evaluate("window.__serverConflict=true;loadList('article',{force:true})");await wait(400);await evaluate("editRow('article',2)");await wait(300);await evaluate("document.querySelector('#ar-title').value='Conflict title';document.querySelector('#ar-title').dispatchEvent(new Event('input',{bubbles:true}));articleQuill.clipboard.dangerouslyPasteHTML(0,'<p>Conflict body <img src=x onerror=window.__xss=1></p>','user');window.__xss=null;document.querySelector('#article-edit-banner button[onclick*=\"saveEdit\"]')?.click()");await wait(800);const v=await evaluate("(()=>{const key=Object.keys(localStorage).find(k=>k.startsWith('tj_cms_conflict_backup:article:')),b=key?JSON.parse(localStorage.getItem(key)):null;return {modal:document.querySelector('#ai-error-modal')?.textContent||'',backup:key||'',version:b?.v,form:b?.form,rich:b?.rich||{}}})()");if(!v.modal.includes('保存されませんでした')||!v.backup||v.version!==2||v.form?.['ar-title']!=='Conflict title'||!v.rich?.['ar-body-editor'])throw new Error(JSON.stringify(v));return v;});
  await step('conflict backup restores, saves, and clears',async()=>{await evaluate("loadList('article',{force:true})");await wait(400);await evaluate("editRow('article',2)");await wait(300);const shown=await evaluate("({note:document.querySelector('#article-edit-backup-note')?.textContent||'',button:!!document.querySelector('#article-edit-backup-note button')})");if(!shown.note.includes('保存されなかった入力の控えがあります')||!shown.button)throw new Error(JSON.stringify(shown));await evaluate("window.__xss=null;document.querySelector('#article-edit-backup-note button').click()");await wait(300);const restored=await evaluate("(()=>{const key='tj_cms_conflict_backup:article:a1',b=JSON.parse(localStorage.getItem(key)||'null');return {title:document.querySelector('#ar-title').value,body:document.querySelector('#ar-body-editor .ql-editor')?.textContent||'',xss:window.__xss||null,dirty:window.formDirty,backupHasOnerror:/onerror/i.test(JSON.stringify(b?.form||{}))||/onerror/i.test(JSON.stringify(b?.rich||{}))}})()");if(restored.title!=='Conflict title'||!restored.body.includes('Conflict body')||restored.xss!==null||restored.backupHasOnerror)throw new Error(JSON.stringify(restored));await evaluate("window.__serverConflict=false;document.querySelector('#article-edit-banner button[onclick*=\"saveEdit\"]')?.click()");await wait(900);const saved=await evaluate("({backup:Object.keys(localStorage).find(k=>k.startsWith('tj_cms_conflict_backup:article:'))||'',note:document.querySelector('#article-edit-backup-note')?.textContent||''})");if(saved.backup||saved.note)throw new Error(JSON.stringify(saved));return {shown,restored,saved};});
  await step('backup is isolated and can be discarded',async()=>{await evaluate("editRow('article',3)");await wait(300);const other=await evaluate("({note:!!document.querySelector('#article-edit-backup-note'),title:document.querySelector('#ar-title').value})");if(other.note||other.title!=='Other')throw new Error(JSON.stringify(other));await evaluate("editRow('article',2);localStorage.setItem('tj_cms_conflict_backup:article:a1',JSON.stringify({v:2,savedAt:new Date().toISOString(),section:'article',form:{'ar-title':'Discard me'},rich:{},payload:{}}));editRow('article',2)");await wait(300);await evaluate("document.querySelector('#article-edit-backup-note button:last-child').click()");const discarded=await evaluate("({backup:localStorage.getItem('tj_cms_conflict_backup:article:a1'),note:!!document.querySelector('#article-edit-backup-note')})");if(discarded.backup!==null||discarded.note)throw new Error(JSON.stringify(discarded));return {other,discarded};});
  await step('390px dpr2 panels fit',async()=>{await cdp('Emulation.setDeviceMetricsOverride',{width:390,height:1200,deviceScaleFactor:2,mobile:true});await evaluate('localStorage.clear();setTimeout(()=>location.reload(),0)');await waitLoginAfterReload();const login=await evaluate("(()=>{const p=document.querySelector('#cms-login .cms-login-card'),o=document.querySelector('#cms-login'),r=p.getBoundingClientRect();return {scroll:document.documentElement.scrollWidth,client:document.documentElement.clientWidth,right:r.right,hidden:o.hidden}})()");if(login.scroll>login.client+1||login.right>391)throw new Error(JSON.stringify(login));await submitLogin('','shared-pass');await wait(400);await evaluate("document.querySelector('#btn-cms-members').click()");await wait(300);const members=await evaluate("(()=>{const p=document.querySelector('#cms-members-panel .cms-members-card'),r=p.getBoundingClientRect();return {scroll:document.documentElement.scrollWidth,client:document.documentElement.clientWidth,right:r.right,hidden:document.querySelector('#cms-members-panel').hidden}})()");if(members.scroll>members.client+1||members.right>391)throw new Error(JSON.stringify(members));return {login,members};});
  await step('390px role controls are measured while menu is open',async()=>{await evaluate('cmsLogout()');await wait(700);await submitLogin('山田','abcdefgh');await wait(400);await evaluate("document.querySelector('.cms-menu-toggle').click()");await wait(250);const editor=await evaluate("(()=>{const ids=['btn-publish-now','btn-bulk-assist','btn-bulk-import','btn-find-replace','btn-cms-members','btn-export-data','btn-open-trash'];return {menuOpen:document.body.classList.contains('cms-menu-open'),hidden:ids.every(id=>{const el=document.getElementById(id),r=el?.getBoundingClientRect();return !!el&&getComputedStyle(el).display==='none'&&(r?.height||0)===0})}})()");if(!editor.menuOpen||!editor.hidden)throw new Error(JSON.stringify(editor));await evaluate('cmsLogout()');await wait(700);await submitLogin('','shared-pass');await wait(400);await evaluate("if(document.body.classList.contains('cms-menu-open'))document.querySelector('.cms-menu-toggle').click();document.querySelector('.cms-menu-toggle').click()");await wait(250);const admin=await evaluate("(()=>{const ids=['btn-publish-now','btn-bulk-assist','btn-bulk-import','btn-find-replace','btn-cms-members','btn-export-data','btn-open-trash'];return {visible:ids.every(id=>{const el=document.getElementById(id),r=el?.getBoundingClientRect();return !!el&&getComputedStyle(el).display!=='none'&&(r?.height||0)>0})}})()");if(!admin.visible)throw new Error(JSON.stringify(admin));return {editor,admin};});
}catch(error){failures.push({name:'setup',message:error.message});}
finally{
  console.log(JSON.stringify({ok:failures.length===0,results,failures},null,2));
  try{ws?.close();}catch{}
  if(browser){let exited=Promise.resolve();if(browser.exitCode===null){exited=new Promise(resolve=>{const timer=setTimeout(resolve,3000);browser.once('exit',()=>{clearTimeout(timer);resolve();});});browser.kill('SIGTERM');}await exited;}
  try{server?.close();}catch{}
  try{fs.rmSync(profile,{recursive:true,force:true,maxRetries:5,retryDelay:200});}catch{}
  if(failures.length)process.exitCode=1;
}
