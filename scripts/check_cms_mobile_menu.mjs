#!/usr/bin/env node
/* CMSの引き出し式モバイルメニューをCDPの実ブラウザ操作で確認する。 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {spawn, spawnSync} from 'node:child_process';

const ROOT=path.join(process.cwd(),'LP');
const MIME={'.html':'text/html;charset=utf-8','.js':'text/javascript;charset=utf-8','.css':'text/css;charset=utf-8'};
const chrome=['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','google-chrome','google-chrome-stable','chromium','chromium-browser'].find(x=>x.includes('/')?fs.existsSync(x):spawnSync('which',[x],{stdio:'ignore'}).status===0);
if(!chrome){console.log('⚠️ CMSモバイルメニュー検査をスキップ（headless Chromeが見つからない）');process.exit(0);}
let server,browser,ws,nextId=0;const pending=new Map();const port=12000+Math.floor(Math.random()*1000);const profile=fs.mkdtempSync(path.join(os.tmpdir(),'tj-cms-mobile-'));
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const cdp=(method,params={})=>new Promise((resolve,reject)=>{const id=++nextId,t=setTimeout(()=>{pending.delete(id);reject(new Error('CDP timeout: '+method));},20000);pending.set(id,{resolve,reject,t});ws.send(JSON.stringify({id,method,params}));});
const evaluate=async expression=>{const r=await cdp('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw new Error(r.exceptionDetails.text||'Runtime.evaluate failed');return r.result?.value;};
server=http.createServer((req,res)=>{const u=new URL(req.url,'http://localhost');let p=decodeURIComponent(u.pathname);if(p==='/')p='/cms.html';const file=path.join(ROOT,p);if(!file.startsWith(ROOT)||!fs.existsSync(file)){res.writeHead(404);return res.end();}let body=fs.readFileSync(file);if(p==='/cms.js'){let src=body.toString('utf8').replace('async function checkAuth(){','async function checkAuth(){ AUTH_TOKEN="mobile-test"; return true;');src='window.fetch=async()=>({ok:true,status:200,json:async()=>({status:"ok",rows:[]}),text:async()=>""});\n'+src+'\nwindow.__cmsTestSetRows=(section,rows)=>{listCache[section]=rows||[]};\n';body=Buffer.from(src);}res.writeHead(200,{'Content-Type':MIME[path.extname(file)]||'application/octet-stream'});res.end(body);});

try{
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve);});
  browser=spawn(chrome,['--headless=new','--disable-gpu','--no-sandbox','--no-first-run','--disable-extensions','--remote-debugging-port='+String(port+1),'--user-data-dir='+profile,'about:blank'],{stdio:'ignore'});
  const deadline=Date.now()+15000;let target=null,lastError=null;
  while(Date.now()<deadline&&!target){try{const list=await (await fetch('http://127.0.0.1:'+String(port+1)+'/json/list')).json();target=list.find(t=>t.type==='page');}catch(error){lastError=error;}if(!target)await wait(100);}
  if(!target)throw new Error('CDP page unavailable'+(lastError?': '+lastError.message:''));
  ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((resolve,reject)=>{ws.addEventListener('open',resolve);ws.addEventListener('error',reject);});
  ws.addEventListener('message',event=>{const m=JSON.parse(event.data);const p=pending.get(m.id);if(!p)return;pending.delete(m.id);clearTimeout(p.t);if(m.error)p.reject(new Error(JSON.stringify(m.error)));else p.resolve(m.result||{});});
  await cdp('Page.enable');await cdp('Emulation.setDeviceMetricsOverride',{width:390,height:1800,deviceScaleFactor:2,mobile:true});await cdp('Page.navigate',{url:'http://127.0.0.1:'+port+'/cms.html?cb=cms-mobile-menu'});
  const pageDeadline=Date.now()+15000;let pageReady=false;
  while(Date.now()<pageDeadline&&!pageReady){try{pageReady=await evaluate("document.readyState==='complete'&&typeof switchSection==='function'");}catch{}if(!pageReady)await wait(100);}
  if(!pageReady)throw new Error('CMS page did not become ready within 15s');
  const failures=[];const check=async(label,expression)=>{const r=await evaluate(expression);if(!r.ok)failures.push(label+': '+(r.reason||JSON.stringify(r)));};
  await check('390px 閉じた状態',"(()=>{const s=document.querySelector('.sidebar'),m=document.querySelector('.main'),t=document.querySelector('.cms-menu-toggle'),sr=s.getBoundingClientRect(),mr=m.getBoundingClientRect(),tr=t.getBoundingClientRect(),hit=document.elementFromPoint(tr.left+tr.width/2,tr.top+tr.height/2);return {ok:sr.right<=1&&Math.round(mr.left)===0&&tr.width>0&&tr.height>0&&(hit===t||t.contains(hit)),reason:JSON.stringify({sidebarRight:sr.right,mainLeft:mr.left,toggleHit:hit?.className})}})()");
  await evaluate("document.querySelector('.cms-menu-toggle').click()");await wait(300);
  await check('390px 開いたメニュー',"(()=>{const s=document.querySelector('.sidebar'),bs=[...s.querySelectorAll('button')],r=s.getBoundingClientRect(),logout=s.querySelector('[onclick=\"cmsLogout()\"]');return {ok:r.left===0&&r.right<=391&&bs.every(b=>b.innerText.trim())&&s.scrollWidth<=s.clientWidth+1&&logout&&s.scrollHeight>=logout.offsetTop+logout.offsetHeight,reason:JSON.stringify({left:r.left,right:r.right,empty:bs.filter(b=>!b.innerText.trim()).length,scrollWidth:s.scrollWidth,clientWidth:s.clientWidth,scrollHeight:s.scrollHeight,logoutTop:logout?.offsetTop})}})()");
  await evaluate("document.querySelector('button[onclick=\"openFindReplace()\"]').click()");
  await check('検索と置換クリック後にトグルへフォーカスしない',"(()=>({ok:document.activeElement!==document.querySelector('.cms-menu-toggle'),reason:'activeElement='+document.activeElement?.className}))()");
  await evaluate("document.querySelector('.dialog-overlay')?.remove()");
  await evaluate("document.querySelector('.sidebar nav button[onclick*=\"article\"]').click()");await wait(250);
  await check('記事切替で閉じる',"(()=>({ok:document.querySelector('#sec-article').classList.contains('active')&&!document.body.classList.contains('cms-menu-open')&&document.querySelector('#cms-mobile-title').textContent.trim()==='記事',reason:JSON.stringify({active:document.querySelector('.section.active')?.id,open:document.body.classList.contains('cms-menu-open'),title:document.querySelector('#cms-mobile-title')?.textContent})}))()");
  await evaluate("document.querySelector('.cms-menu-toggle').click()");await wait(250);await evaluate("document.querySelector('.cms-menu-backdrop').click()");await wait(250);
  await check('暗幕で閉じる',"(()=>({ok:!document.body.classList.contains('cms-menu-open')&&document.querySelector('.cms-menu-backdrop').hidden,reason:'menuOpen='+document.body.classList.contains('cms-menu-open')}))()");
  await evaluate("document.querySelector('.cms-menu-toggle').click()");await wait(250);await evaluate("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");await wait(250);
  await check('Escapeで閉じる',"(()=>({ok:!document.body.classList.contains('cms-menu-open')&&document.activeElement===document.querySelector('.cms-menu-toggle'),reason:'open='+document.body.classList.contains('cms-menu-open')}))()");
  await evaluate("document.querySelectorAll('.section').forEach(s=>{s.classList.toggle('active',s.id==='sec-article')});window.__cmsTestSetRows('article',[{_row:2,id:'check-article',title:'CHECK ARTICLE',date:'2026-10-01',category:'REPORT',body:'<p>check</p>',excerpt:'excerpt'}]);window.renderList('article',[{_row:2,id:'check-article',title:'CHECK ARTICLE',date:'2026-10-01',category:'REPORT',body:'<p>check</p>',excerpt:'excerpt'}]);window.editRow('article',2)");await wait(500);
  await check('編集帯がバーと重ならない',"(()=>{const b=document.querySelector('.edit-banner.show'),bar=document.querySelector('.cms-mobile-bar');return {ok:!!b&&b.getBoundingClientRect().top>=bar.getBoundingClientRect().bottom-1,reason:JSON.stringify({bannerTop:b?.getBoundingClientRect().top,barBottom:bar?.getBoundingClientRect().bottom})}})()");
  await cdp('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});await wait(300);
  await check('1440px PC回帰',"(()=>{const bar=getComputedStyle(document.querySelector('.cms-mobile-bar')),s=document.querySelector('.sidebar'),m=document.querySelector('.main'),root=getComputedStyle(document.documentElement);return {ok:bar.display==='none'&&Math.round(s.getBoundingClientRect().left)===0&&Math.round(s.getBoundingClientRect().width)===parseFloat(root.getPropertyValue('--sidebar-w'))&&getComputedStyle(m).marginLeft===root.getPropertyValue('--sidebar-w').trim(),reason:JSON.stringify({bar:bar.display,sidebarWidth:s.getBoundingClientRect().width,sidebarVar:root.getPropertyValue('--sidebar-w'),mainMargin:getComputedStyle(m).marginLeft})}})()");
  await cdp('Emulation.setDeviceMetricsOverride',{width:1440,height:560,deviceScaleFactor:1,mobile:false});await wait(300);
  await check('低い画面のサイドバースクロール',"(()=>{const s=document.querySelector('.sidebar');s.scrollTop=s.scrollHeight;const cs=getComputedStyle(s),buttons=[...s.querySelectorAll('button')].filter(b=>{const r=b.getBoundingClientRect(),c=getComputedStyle(b);return c.display!=='none'&&c.visibility!=='hidden'&&r.width>0&&r.height>0}),last=buttons.at(-1),r=last?.getBoundingClientRect();const values={scrollHeight:s.scrollHeight,clientHeight:s.clientHeight,overflowY:cs.overflowY,scrollTop:s.scrollTop,lastButtonBottom:r?.bottom??null,viewportHeight:window.innerHeight};return {ok:values.scrollHeight>values.clientHeight&&(values.overflowY==='auto'||values.overflowY==='scroll')&&values.lastButtonBottom!==null&&values.lastButtonBottom<=values.viewportHeight,reason:JSON.stringify(values)}})()");
  if(failures.length){console.error('❌ CMSモバイルメニュー検査');failures.forEach(x=>console.error('  - '+x));process.exitCode=1;}else console.log('✅ CMSモバイルメニュー: 390px操作と1440px回帰・低い画面のスクロールを確認');
}catch(error){console.error('❌ CMSモバイルメニュー検査: '+error.message);process.exitCode=1;}
finally{try{ws?.close();}catch{}if(browser){let exited=Promise.resolve();if(browser.exitCode===null){exited=new Promise(resolve=>{const timer=setTimeout(resolve,3000);browser.once('exit',()=>{clearTimeout(timer);resolve();});});browser.kill('SIGTERM');}await exited;}server?.close();try{fs.rmSync(profile,{recursive:true,force:true,maxRetries:5,retryDelay:200});}catch{}}
