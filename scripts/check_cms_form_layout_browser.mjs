import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import {spawn, spawnSync} from 'node:child_process';

const ROOT=path.join(process.cwd(),'LP');
const MIME={'.html':'text/html;charset=utf-8','.js':'text/javascript;charset=utf-8','.css':'text/css;charset=utf-8','.json':'application/json','.svg':'image/svg+xml'};

function findChrome(){
  for(const candidate of ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','google-chrome','google-chrome-stable','chromium','chromium-browser']){
    if(candidate.includes('/')){if(fs.existsSync(candidate)) return candidate; continue;}
    const found=spawnSync('which',[candidate]); if(found.status===0) return String(found.stdout).trim();
  }
  return '';
}

export async function runCmsFormLayoutBrowser(kind){
  const formId=kind==='venue'?'form-venue':kind==='festival'?'form-festival':kind==='artist'?'form-artist':kind==='event'?'form-event':kind==='author'?'form-author':'form-article';
  const sectionId=kind==='venue'?'venue':kind==='festival'?'festival':kind==='artist'?'artist':kind==='event'?'event':kind==='author'?'author':'article';
  const expected=kind==='venue' ? {
    'venue-basics':['v-id','v-name','v-name_kana','v-type','v-subtype','v-capacity','v-genre','v-features'],
    'venue-location':['v-city','v-area','v-address','v-address_en','v-access','v-access_en','v-lat','v-lng','v-map'],
    'venue-photos':['v-image','v-imageUrl','v-imagePosition','v-gallery','v-gallery-2-path','v-gallery-2-url','v-gallery-2-position','v-gallery-3-path','v-gallery-3-url','v-gallery-3-position'],
    'venue-description':['v-desc','v-descEn'], 'venue-links':['v-url','v-instagram'],
    'venue-hours':['v-hours','v-hours_en','v-charge','v-charge_en'], 'venue-seo':[]
  } : kind==='festival' ? {
    'festival-basics':['f-id','f-name','f-nameEn','f-name_ja','f-type','f-sound','f-genre'],
    'festival-dates-place':['f-dateStart','f-dateEnd','festival-date-edit-note','f-city','f-country','f-location','f-location_ja','f-address','f-lat','f-lng','f-map'],
    'festival-editions':['f-editions','f-add-edition-btn'],
    'festival-lineup':['f-lineupInput','f-autocomplete','btn-fetch-lineup','bulk-lineup-wrap','bulk-lineup-text','lineup-fetch-status','f-lineupTags'],
    'festival-photos':['f-image','f-flyer','f-imageUrl','f-flyerUrl','f-imagePosition','f-heroGradient'],
    'festival-description':['f-desc','f-descEn'], 'festival-links':['f-url','f-ticketUrl','f-instagram'], 'festival-seo':[]
  } : kind==='artist' ? {
    'artist-basics':['a-name','a-nameEn','a-id','a-genre'],
    'artist-base':['a-city','a-country','a-venueIds-picker'],
    'artist-photo':['a-image','a-imageUrl','a-imagePosition'],
    'artist-bio':['a-bio','a-bioEn'], 'artist-links':['a-instagram','a-soundcloud','a-bandcamp','a-website'],
    'artist-booking':['a-bookingAgency','a-bookingUrl','a-bookingTerritory','a-bookingAsiaAgency','a-bookingAsiaUrl','a-bookingAsiaTerritory','a-bookingChecked'], 'artist-seo':[]
  } : kind==='event' ? {
    'event-basics':['e-name','e-nameEn','e-date','e-time'],
    'event-venue':['e-venue','e-city'], 'event-lineup':['e-lineupInput','e-autocomplete','e-lineupTags'],
    'event-description':['e-desc','e-descEn'], 'event-links':['e-link'], 'event-seo':[]
  } : kind==='author' ? {
    'author-basics':['au-name','au-id'], 'author-photo':['au-image'], 'author-bio':['au-bio'],
    'author-links':['au-instagram','au-twitter','au-website']
  } : {
    'article-quick-news':['news-flash-panel-wrap'],
    'article-basics':['ar-title','ar-id','ar-category','ar-date','ar-author','ar-authorId','ar-updatedAt'],
    'article-content':['ar-excerpt','ar-editor-wrap','ar-body-editor','ar-body-source','ar-body'],
    'article-english':['ar-title_en','ar-excerpt_en','ar-body_en'],
    'article-photo':['ar-image','ar-imageUrl','ar-cardRatio','ar-heroRatio'],
    'article-related':['ar-festivalId-picker','ar-artistIds-picker','ar-venueIds-picker','ar-tags'],
    'article-publishing':['ar-status','ar-featured','ar-publishAt','ar-readTime','ar-views'],
    'article-seo':[], 'article-instagram':['instagram-tools']
  };
  const warnings=[];
  const probe=buildProbe(kind,formId,sectionId,expected);
  assertProbeSyntax(kind,probe);
  const server=http.createServer((req,res)=>{
    const u=new URL(req.url,'http://x'); let p=decodeURIComponent(u.pathname); if(p==='/') p='/cms.html';
    if(p==='/__cms_form_probe.html'){
      res.writeHead(200,{'Content-Type':MIME['.html']});
      return res.end(fs.readFileSync(path.join(ROOT,'cms.html'),'utf8').replace('</body>',probe+'</body>'));
    }
    const file=path.join(ROOT,p);
    if(!file.startsWith(ROOT)||!fs.existsSync(file)){res.writeHead(404);return res.end();}
    let body=fs.readFileSync(file);
    if(p==='/cms.js'){
      let text=body.toString('utf8');
      text=text.replace('async function checkAuth(){','async function checkAuth(){ AUTH_TOKEN="layout-test"; return true;');
      text='window.__origFetch=window.fetch;window.fetch=async(u,o)=>String(u).includes("script.google.com")?{ok:true,status:200,clone(){return this},json:async()=>({status:"ok",rows:[],sheets:{}})}:window.__origFetch(u,o);window.prompt=()=>"layout-test";\n'+text;
      body=Buffer.from(text,'utf8');
    }
    res.writeHead(200,{'Content-Type':MIME[path.extname(file)]||'application/octet-stream'}); res.end(body);
  });
  try{
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  }catch(error){
    if(error?.code==='EPERM' || error?.code==='EACCES') return {skipped:true,reason:`localhost bind不可 (${error.code})`};
    throw error;
  }
  const chrome=findChrome();
  if(!chrome){server.close();return {skipped:true,reason:'headless Chromeが見つからない'};}
  const base=`http://127.0.0.1:${server.address().port}`;
  const dom=await new Promise(resolve=>{
    const child=spawn(chrome,['--headless=new','--disable-gpu','--no-sandbox','--window-size=1440,2400','--virtual-time-budget=10000','--no-first-run','--dump-dom',`${base}/__cms_form_probe.html`],{stdio:['ignore','pipe','ignore']});
    let output=''; child.stdout.on('data',chunk=>output+=chunk); child.on('close',()=>resolve(output));
  });
  server.close();
  const match=dom.match(/data-cms-form-check="([^"]*)"/);
  if(!match) return {skipped:true,reason:'実描画probeの結果を取得できない'};
  const json=match[1].replaceAll('&quot;','"').replaceAll('&#39;',"'").replaceAll('&amp;','&');
  return JSON.parse(json);
}

function assertProbeSyntax(kind,probe){
  const script=probe.match(/<script>([\s\S]*)<\/script>/)?.[1];
  if(!script) throw new Error(`CMS ${kind} probe の script を抽出できません`);
  try{ new Function(script); }
  catch(error){ throw new Error(`CMS ${kind} probe の構文エラー: ${error.message}`); }
}

function buildProbe(kind,formId,sectionId,expected){
  if(kind==='edition-add') return `<script>
window.addEventListener('load',()=>setTimeout(async()=>{
  const out={button:false,input:false,created:false,selected:false,createdInputHidden:false,duplicateInputVisible:false,duplicateInputValue:'',options:[],error:''};
  const isVisible=el=>{if(!el)return false;const style=getComputedStyle(el);return style.display!=='none'&&el.getBoundingClientRect().height>0;};
  document.querySelectorAll('.section').forEach(e=>e.classList.remove('active'));
  document.getElementById('sec-festival')?.classList.add('active');
  window.switchTab?.('festival','form');
  const editionsSection=document.getElementById('festival-editions');
  if(editionsSection) editionsSection.open=true;
  const host=document.getElementById('f-editions');
  const button=host?.querySelector('button[onclick*="showEditionAddInput"]'); out.button=!!button;
  button?.click();
  const input=document.getElementById('edition-add-year'); out.input=isVisible(document.getElementById('edition-add-input'));
  if(input){
    input.value='1997';
    document.querySelector('#edition-add-input button[onclick*="addEdition"]')?.click();
    out.createdInputHidden=!isVisible(document.getElementById('edition-add-input'));
    document.querySelector('button[onclick*="showEditionAddInput"]')?.click();
    const duplicateInput=document.getElementById('edition-add-year');
    if(duplicateInput){
      duplicateInput.value='1997';
      document.querySelector('#edition-add-input button[onclick*="addEdition"]')?.click();
      const currentInput=document.getElementById('edition-add-year');
      out.duplicateInputVisible=isVisible(document.getElementById('edition-add-input'));
      out.duplicateInputValue=currentInput?.value||'';
    }
  }
  const select=host?.querySelector('.edition-selector-row select');
  out.options=[...(select?.options||[])].map(o=>({text:o.textContent,value:o.value}));
  out.created=out.options.some(o=>o.text.includes('1997'));
  if(select){const chosen=select.options[select.selectedIndex];out.selected=chosen?.textContent.includes('1997')===true;}
  document.body.setAttribute('data-cms-form-check',JSON.stringify(out));
},1500));
</script>`;
  
  return `<script>
window.addEventListener('load',()=>setTimeout(async()=>{
  const out={kind:${JSON.stringify(kind)},sections:{},directChildren:[],pairs:{},warnings:window.__layoutWarnings||[],status:'',clubHidden:null,clubDisplay:null,scheduledHintCount:null,scheduledHintInPublishAt:null,readViewsSameTop:null};
  const form=document.getElementById(${JSON.stringify(formId)});
  document.querySelectorAll('.section').forEach(e=>e.classList.remove('active'));
  document.getElementById('sec-'+${JSON.stringify(sectionId)})?.classList.add('active');
  document.querySelectorAll('#${sectionId}-tab-form, #${sectionId}-tab-list').forEach(e=>e.classList.remove('active'));
  document.getElementById('${sectionId}-tab-form')?.classList.add('active');
  const expected=${JSON.stringify(expected)};
  for(const [id,ids] of Object.entries(expected)){
    const node=document.getElementById(id);
    out.sections[id]={present:!!node,ids:ids.filter(fieldId=>{const field=document.getElementById(fieldId);return !!field&&!!node&&node.contains(field);}),missing:ids.filter(fieldId=>{const field=document.getElementById(fieldId);return !field||!node||!node.contains(field);})};
  }
  if(form) out.directChildren=[...form.children].map(e=>e.id||e.className||e.tagName);
  const order=ids=>ids.map(id=>document.getElementById(id)).filter(Boolean);
  const before=(a,b)=>!!(a.compareDocumentPosition(b)&Node.DOCUMENT_POSITION_FOLLOWING);
  const pairs=${JSON.stringify(kind==='venue'?[['v-name','v-nameEn'],['v-desc','v-descEn']]:kind==='festival'?[['f-name','f-nameEn','f-id','f-name_ja'],['f-location','f-location_ja']]:kind==='artist'?[['a-name','a-nameEn','a-id','a-genre'],['a-bio','a-bioEn']]:kind==='event'?[['e-name','e-nameEn'],['e-desc','e-descEn']]:kind==='author'?[['au-name','au-id']]:[['ar-title','ar-id'],['ar-title_en','ar-excerpt_en','ar-body_en']])};
  pairs.forEach(pair=>{const nodes=order(pair);out.pairs[pair.join('→')]=nodes.length===pair.length&&nodes.every((el,i)=>i===nodes.length-1||before(el,nodes[i+1]));});
  const summary=document.getElementById(${JSON.stringify(kind==='venue'?'venue-status-summary':kind==='festival'?'festival-status-summary':kind==='artist'?'artist-status-summary':kind==='event'?'event-status-summary':'article-status-summary')}); out.status=summary?.textContent||'';
  if(${JSON.stringify(kind)}==='venue'){
    const type=document.getElementById('v-type'), wrap=document.getElementById('v-subtype-wrap');
    if(type&&wrap){type.value='club';type.dispatchEvent(new Event('change'));out.clubHidden=wrap.hidden;out.clubDisplay=getComputedStyle(wrap).display;}
  }
  if(${JSON.stringify(kind)}==='artist'){
    const basics=document.getElementById('artist-basics'); if(basics) basics.open=false;
    window.openFormSectionForField('a-id'); out.validationOpensBasics=!!basics?.open;
  }
  if(${JSON.stringify(kind)}==='event'){
    const basics=document.getElementById('event-basics'); if(basics) basics.open=false;
    window.openFormSectionForField('e-name'); out.validationOpensBasics=!!basics?.open;
  }
  if(${JSON.stringify(kind)}==='author'){
    const basics=document.getElementById('author-basics'); if(basics) basics.open=false;
    window.openFormSectionForField('au-id'); out.validationOpensBasics=!!basics?.open;
  }
  if(${JSON.stringify(kind)}==='article'){
    const basics=document.getElementById('article-basics'); if(basics) basics.open=false;
    window.openFormSectionForField('ar-id'); out.validationOpensBasics=!!basics?.open;
    const editor=document.querySelector('#ar-body-editor .ql-editor');
    out.editorRendered=!!editor;
    if(typeof window.setArticleBody==='function'){
      window.setArticleBody('<p>layout probe</p>');
      await new Promise(resolve=>setTimeout(resolve,500));
    }
    out.editorBodySynced=document.getElementById('ar-body')?.value.includes('layout probe')===true;
    const scheduledHints=[...document.querySelectorAll('.label-hint')].filter(el=>el.textContent.includes('Scheduled:'));
    const publishAtGroup=document.getElementById('ar-publishAt')?.closest('.form-group');
    const readTimeGroup=document.getElementById('ar-readTime')?.closest('.form-group');
    const viewsGroup=document.getElementById('ar-views')?.closest('.form-group');
    out.scheduledHintCount=scheduledHints.length;
    out.scheduledHintInPublishAt=scheduledHints.length===1 && publishAtGroup?.contains(scheduledHints[0])===true;
    out.readViewsSameTop=!!readTimeGroup&&!!viewsGroup&&Math.abs(readTimeGroup.getBoundingClientRect().top-viewsGroup.getBoundingClientRect().top)<1;
  }
  window.__layoutWarnings=[];
  document.body.setAttribute('data-cms-form-check',JSON.stringify(out));
},1500));
const __oldWarn=console.warn;window.__layoutWarnings=[];console.warn=(...args)=>{if(String(args[0]||'').includes('未割当の直下要素'))window.__layoutWarnings.push(String(args[0]));__oldWarn(...args)};
</script>`;
}
