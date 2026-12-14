import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {spawn,spawnSync} from 'node:child_process';

const root=path.join(process.cwd(),'LP');
const findChrome=()=>{
  for(const candidate of ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','google-chrome','chromium','chromium-browser']){
    if(candidate.includes('/')){if(fs.existsSync(candidate)) return candidate; continue;}
    const found=spawnSync('which',[candidate]); if(found.status===0) return String(found.stdout).trim();
  }
  return '';
};
const cms=fs.readFileSync(path.join(root,'cms.js'),'utf8');
for(const text of ['ほかの人がこの項目を先に保存しています','相手の変更を残して保存','自分の内容で上書き保存','tj_cms_conflict_backup','editions']) if(!cms.includes(text)) throw new Error('競合UIの実装が見つかりません: '+text);
const chrome=findChrome();
if(!chrome){ console.log('⚠️ 実ブラウザ検査をスキップ（headless Chromeが見つからない）'); process.exit(0); }

const baseArticle={_row:7,id:'article-7',title:'Original',excerpt:'Original excerpt',body:'本文',category:'REPORT',date:'2026-01-01',status:'published',lastEditedAt:'2026-01-01T00:00:00.000Z',lastEditedBy:'editor'};
const baseFestival={_row:9,id:'festival-9',name:'Festival',editions:'old-editions'};
const probe=`<script>
localStorage.setItem('cms_token','browser-test'); localStorage.setItem('cms_token_exp',String(Date.now()+600000));
window.__gasRows=[]; window.__gasPosts=[];
window.fetch=async (url,options)=>{
  if(String(url).includes('script.google.com')) return {ok:true,status:200,clone(){return this},json:async()=>({status:'ok',rows:window.__gasRows})};
  return window.__realFetch(url,options);
};
</script>`;
const postProbe=`<script>
window.__realFetch=window.fetch;
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const clone=o=>JSON.parse(JSON.stringify(o));
const articlePayload=(excerpt='Original excerpt',title='Original')=>({action:'update_row',sheet:'ARTICLES',row:7,id:'article-7',title,excerpt,lastEditedAt:new Date().toISOString(),lastEditedBy:'tester'});
const setArticleForm=(title,excerpt)=>{document.getElementById('ar-title').value=title;document.getElementById('ar-excerpt').value=excerpt;};
const runConflict=async(section,state,payload,latest)=>{
  window.__gasRows=[latest]; window.__gasPosts=[]; window.fetch=async(url,options)=>{
    if(String(url).includes('script.google.com')){
      if(options?.method==='POST'){window.__gasPosts.push(JSON.parse(options.body));return {ok:true,json:async()=>({status:'ok',success:true})};}
      return {ok:true,json:async()=>({status:'ok',rows:window.__gasRows})};
    }
    return window.__realFetch(url,options);
  };
  await checkEditConflict(section,state,payload,{rowNum:state._row,editionsForSync:null,unregisteredArtists:[],autoEditionYear:''});
  await sleep(80);
};
setTimeout(async()=>{
  const out={scenarios:{},error:''};
  try{
    let state=clone(${JSON.stringify(baseArticle)}); listCache.article=[clone(state)]; editRow('article',7); await sleep(80); setArticleForm('Original','Original excerpt');
    await runConflict('article',state,articlePayload(),clone(state));
    out.scenarios.noChange={posts:window.__gasPosts.length,payload:window.__gasPosts[0]||null};

    // 自分の保存直後、一覧再読込前に再度開く → 書式差分だけならパネルを出さず保存
    const ownAt='2026-12-12T01:02:03.000Z'; const ownPayload={...articlePayload('自分の概要','Original'),lastEditedAt:ownAt};
    const optimistic={...clone(${JSON.stringify(baseArticle)}),...ownPayload}; listCache.article=[optimistic]; rememberEditSave_('article',ownPayload); window.__gasRows=[{...optimistic,date:'2026-01-01T00:00:00.000Z',lastEditedAt:ownAt}]; editRow('article',7); await sleep(80); const ownBanner=!!document.getElementById('article-edit-stale-banner');
    await runConflict('article',optimistic,ownPayload,{...optimistic,date:'2026-01-01T00:00:00.000Z',lastEditedAt:ownAt});
    out.scenarios.ownRecent={posts:window.__gasPosts.length,panel:!!document.getElementById('cms-edit-conflict-panel'),banner:ownBanner};
    listCache.article=[clone(optimistic)]; editRow('article',7); await sleep(80);
    const ownSaveButton=Array.from(document.querySelectorAll('#article-edit-banner button')).find(b=>String(b.getAttribute('onclick')||'').includes('saveEdit('));
    out.scenarios.ownRecentNextEdit={saveEnabled:!!ownSaveButton&&!ownSaveButton.disabled};

    // 自分の保存後に別の lastEditedAt で保存された場合は衝突を表示
    state=clone(${JSON.stringify(baseArticle)}); const otherAt='2026-12-12T01:02:04.000Z'; rememberEditSave_('article',{...articlePayload(),lastEditedAt:ownAt});
    await runConflict('article',state,articlePayload('自分の概要','Original'),{...clone(state),title:'他人のタイトル',lastEditedAt:otherAt,lastEditedBy:'other'});
    out.scenarios.otherAfterOwn={panel:!!document.getElementById('cms-edit-conflict-panel'),posts:window.__gasPosts.length}; document.getElementById('cms-edit-conflict-panel')?.remove();

    state=clone(${JSON.stringify(baseArticle)}); listCache.article=[clone(state)]; editRow('article',7); await sleep(80); setArticleForm('Original','自分の概要');
    const panel=()=>document.getElementById('cms-edit-conflict-panel');
    const otherTitle='<scr'+'ipt>window.__xss=1</scr'+'ipt><img src=x onerror="window.__xss=1"> 山田さんが直したタイトル';
    await runConflict('article',state,articlePayload('自分の概要','Original'),{...clone(state),title:otherTitle});
    const renderedPanel=panel(); const keep=Array.from(renderedPanel?.querySelectorAll('button')||[]).find(b=>b.textContent.includes('相手の変更を残して保存')); if(!keep) throw new Error('自動マージボタンがない');
    const renderedText=renderedPanel?.textContent||''; const valueShown=renderedText.includes('山田さんが直したタイトル'); const scriptElement=!!renderedPanel?.querySelector('script,img')||window.__xss===1;
    keep.click(); await sleep(100);
    out.scenarios.theirsOnly={posts:window.__gasPosts.length,payload:window.__gasPosts[0]||null,valueShown,scriptElement};

    state=clone(${JSON.stringify(baseArticle)}); listCache.article=[clone(state)]; editRow('article',7); await sleep(80);
    await runConflict('article',state,articlePayload('Original excerpt','自分のタイトル'),{...clone(state),title:'相手のタイトル'});
    const buttons=Array.from(panel()?.querySelectorAll('button')||[]); const overwrite=buttons.find(b=>b.textContent.includes('自分の内容で上書き保存'));
    out.scenarios.overlapBefore={keep:buttons.some(b=>b.textContent.includes('相手の変更を残して保存')),posts:window.__gasPosts.length}; overwrite?.click(); await sleep(40); out.scenarios.overlapAfterFirst={posts:window.__gasPosts.length}; overwrite?.click(); await sleep(100); out.scenarios.overlapAfterSecond={posts:window.__gasPosts.length};

    state=clone(${JSON.stringify(baseArticle)}); listCache.article=[clone(state)]; editRow('article',7); await sleep(80); setArticleForm('入力保持','保存しない'); localStorage.removeItem('tj_cms_conflict_backup:article:article-7');
    await runConflict('article',state,articlePayload('保存しない','入力保持'),{...clone(state),id:'別の記事'});
    out.scenarios.identityMismatch={posts:window.__gasPosts.length,title:document.getElementById('ar-title')?.value,backup:!!localStorage.getItem('tj_cms_conflict_backup:article:article-7')};

    const stale=clone(${JSON.stringify(baseArticle)}); listCache.article=[clone(stale)]; window.__gasRows=[{...clone(stale),title:'開いた後の最新'}]; editRow('article',7); await sleep(150);
    const staleBanner=document.getElementById('article-edit-stale-banner'); const latestButton=Array.from(staleBanner?.querySelectorAll('button')||[]).find(b=>b.textContent.includes('最新を読み込む')); latestButton?.click(); await sleep(150);
    out.scenarios.staleReload={banner:!!staleBanner,title:document.getElementById('ar-title')?.value};

    const festival=clone(${JSON.stringify(baseFestival)}); window.__gasRows=[{...clone(festival),editions:'new-editions'}]; window.__gasPosts=[];
    await checkEditConflict('festival',festival,{action:'update_row',sheet:'FESTIVALS',row:9,id:'festival-9',name:'Festival',editions:'old-editions',lastEditedAt:new Date().toISOString(),lastEditedBy:'tester'},{rowNum:9,editionsForSync:[],unregisteredArtists:[],autoEditionYear:''});
    const fp=document.getElementById('cms-edit-conflict-panel'); out.scenarios.festivalEditions={keep:Array.from(fp?.querySelectorAll('button')||[]).some(b=>b.textContent.includes('相手の変更を残して保存'))}; fp?.remove();

    // 保存直後に一覧へ戻り、別の記事を開いて2件目も保存できることを確認する。
    const articleA=clone(${JSON.stringify(baseArticle)}); const articleB={...clone(articleA),_row:8,id:'article-8',title:'Second',excerpt:'Second excerpt'};
    listCache.article=[articleA,articleB]; window.__gasRows=[clone(articleA),clone(articleB)]; window.__gasPosts=[];
    editRow('article',7); await sleep(80); setArticleForm('First changed','First excerpt'); await saveEdit('article'); await sleep(120);
    editRow('article',8); await sleep(80);
    const secondSaveButton=Array.from(document.querySelectorAll('#article-edit-banner button')).find(b=>String(b.getAttribute('onclick')||'').includes('saveEdit('));
    const firstSaveCount=window.__gasPosts.length; setArticleForm('Second changed','Second excerpt'); await saveEdit('article'); await sleep(120);
    out.scenarios.saveTwice={firstSaveCount,secondSaveCount:window.__gasPosts.length,saveEnabled:!!secondSaveButton&&!secondSaveButton.disabled};

    const s=out.scenarios;
    if(s.noChange.posts!==1) throw new Error('変更なし保存の送信回数が不正');
    if(s.ownRecent.posts!==1 || s.ownRecent.panel || s.ownRecent.banner) throw new Error('自分の保存直後の誤検知を抑止できない');
    if(!s.ownRecentNextEdit.saveEnabled) throw new Error('自分の保存直後の次の編集で保存ボタンが無効');
    if(!s.otherAfterOwn.panel || s.otherAfterOwn.posts!==0) throw new Error('自分の保存後の他人変更を検出できない');
    if(s.theirsOnly.posts!==1 || s.theirsOnly.payload.title!==otherTitle || s.theirsOnly.payload.excerpt!=='自分の概要' || !s.theirsOnly.valueShown || s.theirsOnly.scriptElement) throw new Error('自動マージpayloadまたは相手の値表示が不正');
    if(s.overlapBefore.keep || s.overlapAfterFirst.posts!==0 || s.overlapAfterSecond.posts!==1) throw new Error('重複変更の2段階上書きが不正');
    if(s.identityMismatch.posts!==0 || s.identityMismatch.title!=='入力保持' || !s.identityMismatch.backup) throw new Error('識別値不一致の停止が不正');
    if(!s.staleReload.banner || s.staleReload.title!=='開いた後の最新') throw new Error('古い状態の再読込が不正');
    if(s.festivalEditions.keep) throw new Error('festival editions に自動マージボタンがある');
    if(s.saveTwice.firstSaveCount!==1 || s.saveTwice.secondSaveCount!==2 || !s.saveTwice.saveEnabled) throw new Error('同じ画面で2件目の保存ができない: saveTwice='+JSON.stringify(s.saveTwice)+' ownRecentNextEdit='+JSON.stringify(s.ownRecentNextEdit));
  }catch(error){out.error=String(error?.stack||error)}
  document.body.setAttribute('data-cms-edit-conflict-browser',JSON.stringify(out));
},2200);
</script>`;
for(const html of [probe,postProbe]) new Function(html.match(/<script>([\s\S]*)<\/script>/)[1]);

const server=http.createServer((req,res)=>{
  const pathname=new URL(req.url,'http://x').pathname;
  if(pathname==='/cms.html'){
    let html=fs.readFileSync(path.join(root,'cms.html'),'utf8');
    html=html.replace('</head>',probe+'</head>').replace('</body>',postProbe+'</body>');
    res.writeHead(200,{'Content-Type':'text/html'}); return res.end(html);
  }
  const file=path.join(root,pathname);
  if(file.startsWith(root)&&fs.existsSync(file)){res.writeHead(200);return res.end(fs.readFileSync(file));}
  res.writeHead(404);res.end();
});
try{await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});}
catch(error){if(error.code==='EPERM'||error.code==='EACCES'){console.log('⚠️ 実ブラウザ検査をスキップ（localhost bind不可）');process.exit(0);}throw error;}
const url=`http://127.0.0.1:${server.address().port}/cms.html?cb=edit-conflict-test`;
const result=await new Promise(resolve=>{
  const child=spawn(chrome,['--headless=new','--disable-gpu','--no-sandbox','--window-size=1440,1800','--virtual-time-budget=12000','--no-first-run','--dump-dom',url],{stdio:['ignore','pipe','ignore']});
  let output=''; child.stdout.on('data',chunk=>output+=chunk); child.on('close',()=>resolve(output));
});
server.close();
const match=result.match(/data-cms-edit-conflict-browser="([^"]*)"/);
if(!match) throw new Error('ブラウザprobeの結果を取得できません');
const data=JSON.parse(match[1].replaceAll('&quot;','"').replaceAll('&#39;',"'").replaceAll('&amp;','&'));
if(data.error) throw new Error(data.error);
console.log('✅ CMS同時編集の実ブラウザprobe（5場面＋festival editions）');
