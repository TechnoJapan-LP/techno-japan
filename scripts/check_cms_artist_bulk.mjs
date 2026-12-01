#!/usr/bin/env node
/* CMS の関連アーティスト一括入力を、ブラウザ同様に VM へ読み込んで検証する。 */
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const els=new Map();
const el=id=>{ if(!els.has(id)) els.set(id,{id,value:'',innerHTML:'',hidden:false,dataset:{},classList:{add(){},remove(){},contains(){return false}},querySelectorAll(){return []}}); return els.get(id); };
const storage=new Map();
const ctx={console,document:{documentElement:{lang:'ja'},getElementById:el,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){},createElement:()=>el('tmp'),body:{appendChild(){},classList:{add(){},remove(){}}},head:{appendChild(){}},cookie:''},
  localStorage:{getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},sessionStorage:{getItem:()=>null,setItem(){},removeItem(){}},
  location:{href:'http://localhost/cms.html',search:'',hash:'',origin:'http://localhost'},navigator:{userAgent:'node',onLine:true},setTimeout,clearTimeout,setInterval,clearInterval,
  fetch:async()=>({json:async()=>({status:'ok'})}),prompt:()=>'x',confirm:()=>true,alert:()=>{},addEventListener(){},removeEventListener(){},matchMedia:()=>({matches:false,addEventListener(){},addListener(){}}),requestAnimationFrame:f=>setTimeout(f,0),scrollTo(){},getComputedStyle:()=>({}),history:{replaceState(){},pushState(){}},IntersectionObserver:class{observe(){}unobserve(){}disconnect(){}},URL,URLSearchParams,TextEncoder,TextDecoder,crypto:{subtle:{digest:async()=>new ArrayBuffer(32)},getRandomValues:a=>a},Promise,Date,Math,JSON,Object,Array,String,Number,Boolean,RegExp,Error,Map,Set};
ctx.window=ctx;ctx.globalThis=ctx;vm.createContext(ctx);
let shortcodes=fs.readFileSync(path.join(ROOT,'LP/article-shortcodes.js'),'utf8').replace(/export\s*\{[\s\S]*?\};?\s*$/,'');
vm.runInContext(shortcodes,ctx,{filename:'article-shortcodes.js'});
vm.runInContext(fs.readFileSync(path.join(ROOT,'LP/cms.js'),'utf8'),ctx,{filename:'cms.js'});
ctx.markFormDirty=()=>{};
const rows=[
  {id:'jeff-mills',name:'Jeff Mills'}, {id:'dj-nobu',name:'DJ Nobu'}, {id:'食品まつり',name:'食品まつり'},
  {id:'ken-ishii',name:'Ken Ishii'}, {id:'short',name:'AB'}, {id:'same-a',name:'Same'}, {id:'same-b',name:'Same'},
  {id:'name-artist',name:'Name Artist'}, {id:'z-artist',name:'Z Artist'}, {id:'two',name:'AB'}
];
storage.set('sheet_cache_artist',JSON.stringify({ts:Date.now(),rows}));
const checks=[]; const check=(name,ok,detail='')=>checks.push([name,ok,detail]);
check('分割・区切り文字・重複',JSON.stringify(ctx.artistBulkSplit('Jeff Mills, DJ Nobu、食品まつり\nKen Ishii；'))===JSON.stringify(['Jeff Mills','DJ Nobu','食品まつり','Ken Ishii']));
check('中黒は分割しない',ctx.artistBulkSplit('A・B').length===1);
check('大小文字の重複除去',ctx.artistBulkSplit('dj nobu, DJ NOBU').length===1);
const m=ctx.artistBulkMatch(ctx.artistBulkSplit('ＤＪ　Ｎｏｂｕ, DJNobu, no-such, Same'),rows,[]);
check('名前・全角・compact・未登録・ambiguous',m.matched.some(x=>x.id==='dj-nobu')&&m.unmatched.includes('no-such')&&m.ambiguous[0]?.ids.length===2);
const body=' <h2>Jeff Mills</h2><p>Ken Ishii [[artist:dj-nobu|Nobu]]</p><p>[[artist-card:z-artist]] <a href="/artists/name-artist.html">x</a> Kenta</p>';
const scan=ctx.artistBodyScan(body,rows,[]);
check('本文スキャン（名前・shortcode・card・リンク・見出し・順序）',scan.found.map(x=>x.id).join(',')==='jeff-mills,ken-ishii,dj-nobu,z-artist,name-artist');
check('短すぎる名前と英単語途中を除外',!scan.found.some(x=>x.id==='short'||x.id==='two'));
const scan2=ctx.artistBodyScan('[[artist:missing]] [[artist:dj-nobu]]',rows,['dj-nobu']);
check('未登録IDを無視し既選択を分離',scan2.found.length===0&&scan2.already.length===1);
el('ar-artistIds').value='jeff-mills'; el('ar-artistIds-search').value=''; el('ar-artistIds-list').hidden=true; el('ar-artistIds-selected').hidden=true; el('ar-artistIds-bulk-input').value='DJ Nobu';
ctx.artistBulkAdd();
check('hidden input は既存IDを保持して新規を後ろへ追加',el('ar-artistIds').value==='jeff-mills,dj-nobu',el('ar-artistIds').value);
let failures=0; console.log('\nCMS 関連アーティスト一括入力');
for(const [name,ok,detail] of checks){if(!ok)failures++;console.log((ok?'✅ ':'❌ ')+name+(detail?' — '+detail:''));}
console.log(failures?`❌ ${failures}件 失敗`:`✅ 全${checks.length}件 通過`); process.exit(failures?1:0);
