#!/usr/bin/env node
/* CMS本文画像の設定パネルを、実ブラウザでPC/モバイル両方確認する。GASへは接続しない。 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawn, spawnSync} from 'node:child_process';

const ROOT = path.join(process.cwd(), 'LP');
const chrome = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', 'google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']
  .find(candidate => candidate.includes('/') ? fs.existsSync(candidate) : spawnSync('which', [candidate], {stdio: 'ignore'}).status === 0);
if (!chrome) { console.log('⚠️ CMS本文画像の設定パネル検査をスキップ（headless Chromeが見つからない）'); process.exit(0); }

const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const passHash = hash('pass');
const fake = `(function(){
  const pass=${JSON.stringify(passHash)}, sessions=new Set();
  const reply=data=>({ok:true,status:200,json:async()=>data,clone(){return reply(data)}});
  const original=window.fetch;
  window.fetch=async function(url,opt){
    if(!String(url).includes('script.google.com')) return original.apply(this,arguments);
    let body={}; try{body=opt?.body?JSON.parse(opt.body):{}}catch{}
    if(body.action==='login'){
      if(body.passHash!==pass || String(body.userName||'')!=='') return reply({status:'error',message:'invalid credentials'});
      const token='compact-token'; sessions.add(token);
      return reply({status:'ok',token,expires:Date.now()+86400000,user:{id:'',name:'',role:'admin',shared:true}});
    }
    return reply({status:'ok',rows:[],sheets:{}});
  };
})();`;
const MIME={'.html':'text/html;charset=utf-8','.js':'text/javascript;charset=utf-8','.css':'text/css;charset=utf-8','.json':'application/json'};
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
let server,browser,ws,sequence=0; const pending=new Map();
const profile=fs.mkdtempSync(path.join(os.tmpdir(),'tj-cms-image-tools-'));
const port=13000+Math.floor(Math.random()*500), cdpPort=port+1;
const cdp=(method,params={})=>new Promise((resolve,reject)=>{const id=++sequence,t=setTimeout(()=>{pending.delete(id);reject(new Error('CDP timeout: '+method));},20000);pending.set(id,{resolve,reject,t});ws.send(JSON.stringify({id,method,params}));});
const evaluate=async expression=>{const result=await cdp('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(result.exceptionDetails)throw new Error((result.exceptionDetails.exception?.description||result.exceptionDetails.text||'browser evaluation failed').slice(0,500));return result.result?.value;};
const until=async(expression,timeout=15000)=>{const deadline=Date.now()+timeout;while(Date.now()<deadline){try{if(await evaluate(expression))return;}catch{}await wait(100);}throw new Error('待ち切れません: '+expression.slice(0,160));};

const serve=(req,res)=>{
  let pathname=decodeURIComponent(new URL(req.url,'http://x').pathname); if(pathname==='/')pathname='/cms.html';
  const file=path.resolve(ROOT,'.'+pathname);
  if(!file.startsWith(ROOT)||!fs.existsSync(file)){res.writeHead(404);return res.end();}
  let body=fs.readFileSync(file); if(pathname==='/cms.js')body=Buffer.from(fake+'\n'+body);
  res.writeHead(200,{'Content-Type':MIME[path.extname(file)]||'application/octet-stream'});res.end(body);
};

async function login(){
  await until('(()=>{const l=document.querySelector("#cms-login");return document.readyState==="complete"&&l&&!l.hidden&&l.querySelector("[name=password]")})()');
  await evaluate("(()=>{const f=document.querySelector('#cms-login form');f.elements.userName.value='';f.elements.password.value='pass';f.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}))})()");
  await until("document.querySelector('#cms-login').hidden"); await wait(600);
}

try{
  server=http.createServer(serve); await new Promise((resolve,reject)=>server.listen(port,'127.0.0.1',error=>error?reject(error):resolve()));
  browser=spawn(chrome,['--headless=new','--disable-gpu','--no-sandbox','--no-first-run','--disable-extensions','--remote-debugging-port='+cdpPort,'--user-data-dir='+profile,'about:blank'],{stdio:'ignore'});
  let target; const deadline=Date.now()+15000;
  while(Date.now()<deadline&&!target){try{target=(await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json()).find(item=>item.type==='page');}catch{}if(!target)await wait(100);}
  if(!target)throw new Error('CDP page unavailable');
  ws=new WebSocket(target.webSocketDebuggerUrl); await new Promise((resolve,reject)=>{ws.addEventListener('open',resolve);ws.addEventListener('error',reject)});
  ws.addEventListener('message',event=>{const message=JSON.parse(event.data),item=pending.get(message.id);if(!item)return;pending.delete(message.id);clearTimeout(item.t);message.error?item.reject(new Error(JSON.stringify(message.error))):item.resolve(message.result||{});});
  await cdp('Page.enable');
  await cdp('Emulation.setDeviceMetricsOverride',{width:1440,height:1200,deviceScaleFactor:1,mobile:false});
  await cdp('Page.navigate',{url:`http://127.0.0.1:${port}/cms.html?cb=image-tools-compact-${Date.now()}`});
  await login();
  await evaluate(`switchSection('article',document.querySelector('.sidebar nav button[onclick*="switchSection(\\'article\\'"]'));switchTab('article','form')`);
  await until("document.querySelector('#sec-article').classList.contains('active')&&typeof articleQuill!=='undefined'&&!!articleQuill&&document.querySelector('#ar-body-editor').getBoundingClientRect().height>0");
  await evaluate("articleQuill.clipboard.dangerouslyPasteHTML(0,'<p><img src=\\\"/images/bg-grain.webp\\\"></p>','user')");
  await until("!!document.querySelector('#ar-body-editor img')");
  await evaluate("document.querySelector('#ar-body-editor img').click()");
  await until("document.querySelector('#ar-image-layout-tools')?.getBoundingClientRect().height>0 && !document.querySelector('#ar-image-layout').disabled");
  const desktop=await evaluate(`(()=>{const panel=document.querySelector('#ar-image-layout-tools'),crop=document.querySelector('#ar-image-crop'),trio=document.querySelector('#ar-image-trio'),apply=document.querySelector('#ar-image-layout-apply'),text=panel.textContent;const r=e=>e.getBoundingClientRect();return {text,pair:document.querySelector('#ar-image-pair').textContent.trim(),trio:trio.textContent.trim(),height:r(panel).height,cropTop:r(crop).top,trioTop:r(trio).top,trioRight:r(trio).right,applyTop:r(apply).top,applyLeft:r(apply).left}})()`);
  desktop.layoutTop=await evaluate("document.querySelector('#ar-image-layout').getBoundingClientRect().top");
  const errors=[];
  if(desktop.text.includes('\u81ea\u52d5\u306f\u672c\u756a\u3067\u5168\u5e45')||desktop.text.includes('\u76ee\u306e\u898b\u3048\u306a\u3044\u65b9\u306e\u8aad\u307f\u4e0a\u3052'))errors.push('削除対象のヒントが残っています');
  if(desktop.pair!=='2枚セット'||desktop.trio!=='3枚セット')errors.push('セットボタンの表示');
  if(Math.abs(desktop.cropTop-desktop.layoutTop)>4)errors.push('トリミング位置');
  if(Math.abs(desktop.applyTop-desktop.trioTop)>4||desktop.applyLeft<=desktop.trioRight)errors.push('適用ボタンの位置');
  if(desktop.height>=130)errors.push(`パネル高さ ${desktop.height}px`);

  // 広い画面でもプレビュー併用時はパネルだけが狭くなる。
  await cdp('Emulation.setDeviceMetricsOverride',{width:1440,height:1200,deviceScaleFactor:2,mobile:false});
  const compact=await evaluate(`(async()=>{
    await document.fonts.ready;
    const panel=document.querySelector('#ar-image-layout-tools');
    panel.style.width='600px';
    panel.style.maxWidth='600px';
    const rect=id=>document.getElementById('ar-image-'+id).getBoundingClientRect();
    const zoom=rect('zoom'),pair=rect('pair'),trio=rect('trio'),apply=rect('layout-apply');
    const row=[zoom,rect('x'),rect('y'),pair,trio,apply];
    const bounds=panel.getBoundingClientRect();
    const result={
      width:bounds.width,height:bounds.height,
      zoomTop:zoom.top,pairTop:pair.top,trioTop:trio.top,applyTop:apply.top,
      trioRight:trio.right,applyLeft:apply.left,overflow:apply.right-bounds.right,
      gapAbove:Math.min(...row.map(r=>r.top))-rect('crop').bottom,
      gapBelow:rect('alt').top-Math.max(...row.map(r=>r.bottom))
    };
    panel.style.removeProperty('width');
    panel.style.removeProperty('max-width');
    return result;
  })()`);
  if(compact.width!==600)errors.push(`パネル幅 ${compact.width}px（600px想定）`);
  if(Math.abs(compact.pairTop-compact.zoomTop)>6||Math.abs(compact.trioTop-compact.pairTop)>4)errors.push('600px: スライダーとセットボタンが別の行');
  if(Math.abs(compact.applyTop-compact.trioTop)>4||compact.applyLeft<=compact.trioRight||compact.overflow>0)errors.push('600px: 適用ボタンの位置');
  if(compact.gapAbove<0||compact.gapAbove>10)errors.push(`600px: 1〜2行目の間隔 ${compact.gapAbove}px`);
  if(compact.gapBelow<0||compact.gapBelow>12)errors.push(`600px: 2行目〜説明文の間隔 ${compact.gapBelow}px`);
  await cdp('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:2,mobile:true}); await wait(300);
  const mobile=await evaluate("({scroll:document.documentElement.scrollWidth,client:document.documentElement.clientWidth})");
  if(mobile.scroll>mobile.client+1)errors.push(`モバイル横 overflow ${mobile.scroll}/${mobile.client}`);
  if(errors.length)throw new Error(errors.join('、')+'; '+JSON.stringify({desktop,compact,mobile}));
  console.log(JSON.stringify({ok:true,desktop,compact,mobile},null,2));
}catch(error){console.error('✗ '+(error.message||error));process.exitCode=1;}
finally{try{ws?.close()}catch{}if(browser&&browser.exitCode===null){browser.kill('SIGTERM');await wait(300)}try{server?.close()}catch{}try{fs.rmSync(profile,{recursive:true,force:true,maxRetries:5,retryDelay:100})}catch{}}
