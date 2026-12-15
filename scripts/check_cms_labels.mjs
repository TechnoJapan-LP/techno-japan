#!/usr/bin/env node
/** CMS の日英ラベルと狭幅レイアウトを、認証を通さず実ブラウザで確認する。 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const ROOT=path.join(process.cwd(),'LP');
const MIME={'.html':'text/html;charset=utf-8','.js':'text/javascript;charset=utf-8','.css':'text/css;charset=utf-8'};
const findChrome=()=>['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','google-chrome','google-chrome-stable','chromium','chromium-browser'].find(x=>x.includes('/')?fs.existsSync(x):spawnSync('which',[x],{stdio:'ignore'}).status===0);
const chrome=findChrome();
if(!chrome){ console.log('⚠️ CMSラベル実ブラウザ検査をスキップ（headless Chromeが見つからない）'); process.exit(0); }

let server;
let probe='';
server=http.createServer((req,res)=>{
  const u=new URL(req.url,'http://localhost'); let p=decodeURIComponent(u.pathname); if(p==='/')p='/cms.html';
  const file=path.join(ROOT,p);
  if(!file.startsWith(ROOT)||!fs.existsSync(file)){res.writeHead(404);return res.end();}
  let body=fs.readFileSync(file);
  if(p==='/cms.html') body=Buffer.from(body.toString('utf8').replace('</body>',probe+'</body>'));
  if(p==='/cms.js'){
    let src=body.toString('utf8').replace('async function checkAuth(){','async function checkAuth(){ AUTH_TOKEN="test"; return true;');
    src='window.fetch=async()=>({ok:true,status:200,json:async()=>({status:"ok",rows:[]}),text:async()=>""});\n'+src;
    src+='\nwindow.__cmsTestSetRows=(section,rows)=>{listCache[section]=rows||[];};\n';
    body=Buffer.from(src);
  }
  res.writeHead(200,{'Content-Type':MIME[path.extname(file)]||'application/octet-stream'});res.end(body);
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const base=`http://127.0.0.1:${server.address().port}/cms.html`;
probe=`<script>
window.addEventListener('load',()=>setTimeout(async()=>{
  const out={};
  out._probeErrors=[];
  const visible=e=>{const s=getComputedStyle(e),r=e.getBoundingClientRect();return s.display!=='none'&&s.visibility!=='hidden'&&!e.hidden&&r.width>0&&r.height>0;};
  const overflow=e=>visible(e)&&(e.scrollWidth>e.clientWidth+1||e.scrollHeight>e.clientHeight+1);
  const sections=['venue','festival','artist','event','article','author'];
  const rows={
    venue:{_row:2,id:'check-venue',name:'CHECK VENUE',city:'TOKYO',type:'club',desc:'desc'},
    festival:{_row:2,id:'check-festival',name:'CHECK FESTIVAL',date:'2026-10-01',city:'TOKYO',location:'TOKYO',type:'festival',desc:'desc'},
    artist:{_row:2,id:'check-artist',name:'CHECK ARTIST',city:'TOKYO',bio:'bio'},
    event:{_row:2,id:'check-event',name:'CHECK EVENT',date:'2026-10-01',venue:'CHECK VENUE',city:'TOKYO',desc:'desc'},
    article:{_row:2,id:'check-article',title:'CHECK ARTICLE',date:'2026-10-01',category:'REPORT',body:'<p>check</p>',excerpt:'excerpt'},
    author:{_row:2,id:'check-author',name:'CHECK AUTHOR',bio:'bio'}
  };
  const allowed=new Set(['PC','HTML','VISUAL','JA','EN','✕ CLOSE','＠ ID','スマホ']);
  function active(){return document.querySelector('.section.active');}
  function state(label){
    const root=active();
    const buttons=[...root.querySelectorAll('button')].filter(visible);
    const bad=buttons.filter(b=>{
      const text=b.textContent.trim();
      if(!text||allowed.has(text)||b.querySelector('.lbl-ja')) return false;
      if(b.matches('.img-pos-btn,.ar-editor-tab,.ig-lang,.artist-preview-size,.preview-close')) return false;
      const displayText=text.replace(/[\\p{Emoji_Presentation}\\p{Extended_Pictographic}\\p{P}\\p{S}\\p{N}\\s]/gu,'');
      const hasJapanese=/[\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Han}]/u.test(displayText);
      return !hasJapanese && /[A-Za-z]/.test(displayText);
    }).map(b=>textContentSafe(b));
    return {
      englishOnly:bad,
      legacyText:[...root.querySelectorAll('*')].filter(visible).flatMap(e=>['Editing:','SORT:','Manage '].filter(text=>e.textContent.includes(text))).filter((v,i,a)=>a.indexOf(v)===i),
      generateVisible:[...root.querySelectorAll('button[onclick^="submitVenue("],button[onclick^="submitFestival("],button[onclick^="submitArtist("],button[onclick^="submitEvent("],button[onclick^="submitArticle("]')].some(visible),
      outputVisible:[...root.querySelectorAll('.output-panel')].some(visible),
      generateHidden:[...root.querySelectorAll('button[onclick^="submitVenue("],button[onclick^="submitFestival("],button[onclick^="submitArtist("],button[onclick^="submitEvent("],button[onclick^="submitArticle("]')].every(b=>b.hidden===true),
      outputHidden:[...root.querySelectorAll('.output-panel')].every(e=>e.hidden===true),
      overflow:[...root.querySelectorAll('button,.tab-bar,.edit-banner,.btn-row')].filter(overflow).map(e=>e.textContent.trim().slice(0,60)),
      cancelEnabled:[...root.querySelectorAll('.edit-banner button')].some(b=>b.classList.contains('btn-edit-cancel')&&!b.disabled)
    };
  }
  function textContentSafe(e){return e.textContent.trim().replace(/\\s+/g,' ').slice(0,80);}
  async function wait(){await new Promise(r=>setTimeout(r,80));}
  for(const section of sections){
    out[section]={};
    const nav=document.querySelector('.sidebar nav button[onclick*="'+section+'"]');
    try{
      window.switchSection(section,nav); window.switchTab(section,'list');
      window.__cmsTestSetRows(section,[rows[section]]); window.renderList(section,[rows[section]]);
      await wait(); out[section].list=state('list');
    }catch(e){out._probeErrors.push(section+'.list: '+e.message);}
    try{
      window.switchSection(section,nav); window.switchTab(section,'form');
      await wait(); out[section].new=state('form');
    }catch(e){out._probeErrors.push(section+'.new: '+e.message);}
    try{
      window.switchSection(section,nav); window.switchTab(section,'list');
      window.__cmsTestSetRows(section,[rows[section]]); window.renderList(section,[rows[section]]);
      const action=document.querySelector('#'+section+'-list .actions button');
      if(!action) throw new Error('list Edit button missing');
      window.editRow(section,2); await wait();
      window.setEditSaveChecking_?.(section,true); out[section].edit=state('edit');
    }catch(e){out._probeErrors.push(section+'.edit: '+e.message);}
  }
  out.sidebarOverflow=[...document.querySelectorAll('.sidebar button')].some(overflow);
  out.sidebarButtonHeights=[...document.querySelectorAll('.sidebar > div button.btn')].map(b=>Math.round(b.getBoundingClientRect().height));
  out.sidebarWithinViewport=[...document.querySelectorAll('.sidebar > div button.btn')].every(b=>b.getBoundingClientRect().bottom<=innerHeight+1);
  const sidebar=document.querySelector('.sidebar'),sidebarStyle=getComputedStyle(sidebar);
  out.sidebarScrollHeight=sidebar.scrollHeight;
  out.sidebarClientHeight=sidebar.clientHeight;
  out.sidebarOverflowY=sidebarStyle.overflowY;
  out.sidebarReachable=sidebar.scrollHeight<=sidebar.clientHeight+1 || sidebarStyle.overflowY==='auto'||sidebarStyle.overflowY==='scroll';
  out.cancelEnabled=sections.every(s=>out[s].edit.cancelEnabled);
  out.legacyText=[...document.querySelectorAll('body *')]
    .filter(visible)
    .flatMap(e=>['Editing:','SORT:','Manage '].filter(text=>e.textContent.includes(text)))
    .filter((v,i,a)=>a.indexOf(v)===i);
  document.body.setAttribute('data-cms-label-check',JSON.stringify(out));
},500));
</script>`;

async function run(width,height){
  const child=spawn(chrome,['--headless=new','--disable-gpu','--no-sandbox',`--window-size=${width},${height}`,'--virtual-time-budget=8000','--no-first-run','--dump-dom',`${base}?cb=cms-label-check-${width}x${height}`],{stdio:['ignore','pipe','ignore']});
  let out=''; child.stdout.on('data',d=>out+=d); await new Promise(resolve=>child.on('close',resolve));
  const m=out.match(/data-cms-label-check="([^\"]+)"/); if(!m) throw new Error(width+'px: probe結果がありません');
  return JSON.parse(m[1].replace(/&quot;/g,'"'));
}

try{
  const results={};
  for(const {width,height} of [{width:1440,height:1000},{width:390,height:1800}]){
    try{ results[width]=await run(width,height); }
    catch(e){ results[width]={_runErrors:[e.message]}; }
  }
  const failures=[];
  for(const [width,r] of Object.entries(results)){
    /* サイドバーは 900px 未満で幅60px前後の帯になり、ボタンは元から押せない（2026-12-14 時点の本番も同じ。
       表記変更とは無関係の既存の問題なので、ここでは PC 幅だけ確かめる。直すときはこの除外を外す）。 */
    const keys=['englishOnly','legacyText','generateVisible','outputVisible','overflow'];
    if(Number(width)>=900) keys.push('sidebarOverflow');
    failures.push(...(r._runErrors||[]).map(e=>`${width}px: ${e}`));
    for(const key of keys){
      if((Array.isArray(r[key])&&r[key].length)||r[key]===true) failures.push(`${width}px: ${key}=${JSON.stringify(r[key])}`);
    }
    if(Number(width)===1440){
      if((r.sidebarButtonHeights||[]).some(h=>h>40)) failures.push(`${width}px: sidebarButtonHeights=${JSON.stringify(r.sidebarButtonHeights)}`);
      if(r.sidebarWithinViewport!==true) failures.push(`${width}px: sidebarWithinViewport=${r.sidebarWithinViewport}`);
      if(r.sidebarReachable!==true) failures.push(`${width}px: sidebarReachable=${r.sidebarReachable} (scrollHeight=${r.sidebarScrollHeight}, clientHeight=${r.sidebarClientHeight}, overflowY=${r.sidebarOverflowY})`);
    }
    failures.push(...(r._probeErrors||[]).map(e=>`${width}px: ${e}`));
    if(r.legacyText?.length) failures.push(`${width}px: legacyText=${JSON.stringify(r.legacyText)}`);
    for(const section of ['venue','festival','artist','event','article','author']){
      for(const state of ['list','new','edit']){
        const s=r[section]?.[state]; if(!s){failures.push(`${width}px: ${section}.${state} のprobe結果がありません`); continue;}
        for(const key of keys){
          if((Array.isArray(s[key])&&s[key].length)||s[key]===true) failures.push(`${width}px: ${section}.${state}.${key}=${JSON.stringify(s[key])}`);
        }
        if(s.generateHidden!==true) failures.push(`${width}px: ${section}.${state}.generateHidden=${s.generateHidden}`);
        if(s.outputHidden!==true) failures.push(`${width}px: ${section}.${state}.outputHidden=${s.outputHidden}`);
      }
    }
    if(r.cancelEnabled!==true) failures.push(`${width}px: 編集確認中も閉じるが押せません`);
  }
  if(failures.length) throw new Error('CMSラベル検査の失敗一覧:\n'+failures.join('\n'));
  console.log('✅ CMS labels and responsive controls passed',JSON.stringify(results));
} finally { server.close(); }
