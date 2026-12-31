/* 記事プレビューの書き出し（PDF・画像）。CMSの「本番表示」で開いた画面だけで読み込む。 */
(function(){
  const WIDTH=390, OUT=1080, MAX=3000; // スマホ幅／書き出す横幅(px)／1枚の高さの上限(CSS px)
  const SITE_ONLY='.tj-bg,nav,.nav-overlay,body>footer,.cursor-dot,.cursor-ring,#global-search-modal,.fx-progress,.tj-export,.tj-preview-label,.skip-link,.skip-to-content';
  const VISIBLE='.fx-reveal,.fx-reveal .fx-frame,.fx-reveal .fx-fig{opacity:1!important;transform:none!important;clip-path:none!important}*,*::before,*::after{animation:none!important;transition:none!important}';
  const id=document.documentElement.dataset.previewId||'article-preview';

  // 公開時に自動で決まる欄（READ NEXT、シェア、関連フェスなど）は共有物に入れない
  function markTail(doc){
    const inner=doc.querySelector('.article-detail-inner'), body=inner&&inner.querySelector('.article-body');
    for(let at=body;at&&at!==doc.body;at=at.parentElement){
      for(let el=at.nextElementSibling;el;el=el.nextElementSibling){
        el.classList.add('tj-export-skip');
      }
    }
  }
  const css=document.createElement('style');
  css.textContent=`
  .tj-export{position:fixed;right:12px;bottom:12px;z-index:2147483647;display:flex;gap:6px;align-items:center;padding:8px;background:rgba(8,8,8,.92);border:1px solid rgba(240,237,232,.25);color:#f0ede8;font:12px/1.2 'DM Sans',sans-serif}
  .tj-export button{min-height:36px;padding:0 14px;background:#f0ede8;color:#080808;border:0;font:inherit;font-weight:500;cursor:pointer}
  .tj-export button:disabled{opacity:.5}
  @media screen{
    body{padding-bottom:72px}
    .tj-export{max-width:calc(100vw - 24px);box-sizing:border-box;flex-wrap:wrap;justify-content:flex-end}
    .tj-export button{min-height:44px}
    .tj-export span{flex-basis:100%;overflow-wrap:anywhere;text-align:right}
    @media (max-width:720px){.tj-preview-label{bottom:88px!important;max-width:calc(100vw - 42px)}}
  }
  .tj-export span:empty{display:none}
  @media print{
    @page{size:A4;margin:12mm 0;background:#080808}
    html,body{background:#080808!important;padding-bottom:0!important}
    *{-webkit-print-color-adjust:exact!important;print-color-adjust:exact!important}
    ${VISIBLE}
    ${SITE_ONLY},.tj-export-skip{display:none!important}
    main,.article-detail,.article-detail-inner{padding-top:0!important;margin-top:0!important}
    img,figure,.article-hero,blockquote,.article-body>div,.article-body>aside,li{break-inside:avoid}
    h2,h3,h4{break-after:avoid}
    .article-body img{max-height:220mm}
  }`;
  document.head.appendChild(css);
  markTail(document);

  const bar=document.createElement('aside'); bar.className='tj-export';
  bar.innerHTML='<span role="status"></span><button type="button">PDFで保存</button><button type="button">画像で保存</button>';
  document.body.appendChild(bar);
  const [status]=bar.getElementsByTagName('span'), [pdfBtn,imgBtn]=bar.getElementsByTagName('button');
  const say=t=>{status.textContent=t};
  const busy=on=>{pdfBtn.disabled=imgBtn.disabled=on};
  const photos=doc=>[...doc.querySelectorAll('.article-detail img')].filter(img=>
    !img.closest(SITE_ONLY+',.tj-export-skip')
  );
  const decode=async img=>{
    let timeout;
    try{
      await Promise.race([
        img.decode(),
        new Promise((_,reject)=>{timeout=setTimeout(()=>reject(new Error('画像の読み込みがタイムアウトしました')),20000)})
      ]);
    }finally{clearTimeout(timeout)}
  };

  // CSPで外部画像をfetchできないため、CORS付きのimgからcanvasで取り出す。
  async function toData(url,type='image/jpeg'){
    const img=new Image();
    img.crossOrigin='anonymous';
    img.src=url;
    await decode(img);
    const scale=Math.min(1,OUT/img.naturalWidth);
    const canvas=document.createElement('canvas');
    canvas.width=Math.max(1,Math.round(img.naturalWidth*scale));
    canvas.height=Math.max(1,Math.round(img.naturalHeight*scale));
    canvas.getContext('2d').drawImage(img,0,0,canvas.width,canvas.height);
    return canvas.toDataURL(type,.92);
  }

  async function preparePhotos(doc,forPrint){
    const cache=new Map();
    const restores=[];
    const results=await Promise.all(photos(doc).map(async img=>{
      try{
        img.loading='eager';
        await decode(img);
        const url=img.currentSrc;
        if(url.startsWith('data:')&&!forPrint) return true;
        const type=!forPrint&&/\.png(\?|$)/i.test(url)?'image/png':'image/jpeg';
        if(!cache.has(url)) cache.set(url,toData(url,type));
        const data=await cache.get(url);
        const sources=[...(img.closest('picture')?.querySelectorAll('source[srcset]')||[])];
        const attributes=[[img,'src'],[img,'srcset'],...sources.map(el=>[el,'srcset'])]
          .map(([el,name])=>[el,name,el.getAttribute(name)]);
        if(forPrint) restores.push(()=>{
          for(const [el,name,value] of attributes){
            if(value===null) el.removeAttribute(name);
            else el.setAttribute(name,value);
          }
        });
        sources.forEach(el=>el.removeAttribute('srcset'));
        img.removeAttribute('srcset');
        img.src=data;
        await decode(img);
        return true;
      }catch(error){
        console.warn('書き出し用の写真を読み込めませんでした',error);
        if(!forPrint){
          // 写真を抜いた書き出しを続ける。外部URLの再取得も避ける。
          const box=img.getBoundingClientRect();
          const placeholder=doc.createElement('span');
          placeholder.style.cssText=`display:block;width:${box.width}px;height:${box.height}px`;
          (img.closest('picture')||img).replaceWith(placeholder);
        }
        return false;
      }
    }));
    return {missing:results.filter(result=>!result).length,restore:()=>restores.forEach(fn=>fn())};
  }

  async function renderImages(){
    const src=document.documentElement.cloneNode(true);
    src.querySelectorAll('script,iframe,link[href*="fonts.googleapis"],link[rel=preload],'+SITE_ONLY+',.tj-export-skip').forEach(e=>e.remove());
    const st=document.createElement('style'); st.textContent=VISIBLE+'html,body{background:#080808!important;overflow:hidden;padding-bottom:0!important}main,.article-detail{padding-top:0!important;margin-top:0!important}'; src.querySelector('head').appendChild(st);
    const f=document.createElement('iframe'); f.title='書き出し用'; f.style.cssText=`position:fixed;left:-9999px;top:0;width:${WIDTH}px;height:844px;border:0`;
    f.srcdoc='<!doctype html>'+src.outerHTML;
    try{
      await new Promise(r=>{f.onload=r;document.body.appendChild(f)});
      const d=f.contentDocument; await d.fonts.ready; const {missing}=await preparePhotos(d,false);
      const target=d.querySelector('.article-detail'), top=target.getBoundingClientRect().top, H=Math.ceil(target.getBoundingClientRect().height);
      const inner=d.querySelector('.article-detail-inner'), body=d.querySelector('.article-body');
      const edges=[...inner.children,...body.children].map(e=>{const p=e.previousElementSibling; const y=e.getBoundingClientRect().top-top; return p&&/^H[2-4]$/.test(p.tagName)?0:Math.floor(p?(y+p.getBoundingClientRect().bottom-top)/2:y)}).filter(y=>y>0).sort((a,b)=>a-b);
      const cuts=[0]; while(H-cuts[cuts.length-1]>MAX){const s=cuts[cuts.length-1]; const y=edges.filter(e=>e>s+MAX*.4&&e<=s+MAX).pop()||s+MAX; cuts.push(y)} cuts.push(H);
      const svg=await modernScreenshot.domToForeignObjectSvg(target,{width:WIDTH,height:H,backgroundColor:'#080808',fetchFn:u=>/\.(woff2?|ttf)(\?|$)/.test(u)||u.startsWith('data:')?false:toData(u).catch(()=>false)});
      const fo=svg.querySelector('foreignObject'); fo.setAttribute('width',WIDTH); fo.setAttribute('height',H); // 100%のままだと2枚目以降が空になる
      const out=[];
      for(let n=0;n<cuts.length-1;n++){
        say(`画像を作っています ${n+1}/${cuts.length-1}`);
        const h=cuts[n+1]-cuts[n], c=document.createElement('canvas'); c.width=OUT; c.height=Math.round(h*OUT/WIDTH);
        svg.setAttribute('viewBox',`0 ${cuts[n]} ${WIDTH} ${h}`); svg.setAttribute('width',c.width); svg.setAttribute('height',c.height);
        const i=new Image(); i.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(new XMLSerializer().serializeToString(svg)); await i.decode();
        const g=c.getContext('2d'); g.fillStyle='#080808'; g.fillRect(0,0,c.width,c.height); g.drawImage(i,0,0);
        const blob=await new Promise(resolve=>c.toBlob(resolve,'image/jpeg',.9));
        if(!blob) throw new Error('JPEGを作成できませんでした');
        out.push(blob);
      }
      return {out,missing};
    } finally { f.remove(); }
  }
  const wrap=fn=>async()=>{busy(true);try{await fn()}catch(e){console.error(e);say('保存できませんでした: '+(e&&e.message||e))}finally{busy(false)}};
  pdfBtn.onclick=wrap(async()=>{
    say('写真を読み込んでいます');
    const {missing,restore}=await preparePhotos(document,true);
    say((missing?`写真${missing}枚を変換できませんでした。 `:'')+'印刷画面で「PDFに保存」を選んでください');
    window.addEventListener('afterprint',restore,{once:true});
    try{print()}catch(error){
      window.removeEventListener('afterprint',restore);
      restore();
      throw error;
    }
  });
  imgBtn.onclick=wrap(async()=>{ say('写真を読み込んでいます'); const {out,missing}=await renderImages();
    for(let n=0;n<out.length;n++){const a=document.createElement('a'); a.href=URL.createObjectURL(out[n]); a.download=`${id}-${String(n+1).padStart(2,'0')}.jpg`; a.click(); setTimeout(()=>URL.revokeObjectURL(a.href),60000); await new Promise(r=>setTimeout(r,400));}
    say(`${out.length}枚を保存しました`+(missing?`（写真${missing}枚は読み込めず）`:'')); });
})();
