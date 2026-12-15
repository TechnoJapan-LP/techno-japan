#!/usr/bin/env node
/* CMSの「公開待ちの変更」を、固定データで読み取り専用に検査する。 */
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const cmsSource=fs.readFileSync('LP/cms.js','utf8');
const src=cmsSource+`\n;globalThis.__T={buildPendingChanges_,savedNextStepMessage_,showPendingChanges_,closePendingChanges,publishContentDiff_};`;
const el=()=>({value:'',textContent:'',innerHTML:'',style:{},classList:{add(){},remove(){},toggle(){}},addEventListener(){},querySelectorAll:()=>[]});
const ctx={console,document:{getElementById:()=>el(),querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){},removeEventListener(){},createElement:()=>el(),documentElement:{lang:'ja'}},localStorage:{getItem:()=>null,setItem(){},removeItem(){}},sessionStorage:{getItem:()=>null},location:{hostname:'localhost',href:'http://localhost/cms.html'},navigator:{userAgent:'node'},setTimeout,clearTimeout,setInterval,clearInterval,fetch:async()=>({ok:true,text:async()=>''}),confirm:()=>true,alert(){},prompt(){},addEventListener(){},removeEventListener(){},matchMedia:()=>({matches:false,addEventListener(){},addListener(){}}),requestAnimationFrame:f=>setTimeout(f,0),scrollTo(){},getComputedStyle:()=>({}),history:{replaceState(){},pushState(){}},IntersectionObserver:class{observe(){}},URL,URLSearchParams,TextEncoder,TextDecoder,Promise,Date,Math,JSON,Object,Array,String,Number,Boolean,RegExp,Error,Map,Set};
ctx.window=ctx;ctx.globalThis=ctx;vm.createContext(ctx);vm.runInContext(src,ctx,{filename:'cms.js'});const {buildPendingChanges_,savedNextStepMessage_,publishContentDiff_}=ctx.__T;
const pendingElements=new Map();
const pendingDocumentListeners=new Set();
const pendingElement=(id)=>{const listeners=new Map();const item={id,value:'',textContent:'',innerHTML:'',hidden:true,style:{},classList:{add(){},remove(){},toggle(){}},addEventListener(type,fn){listeners.set(type,fn);},removeEventListener(type,fn){if(listeners.get(type)===fn)listeners.delete(type);},emit(type,event={}){listeners.get(type)?.(event);},querySelectorAll:()=>[]};pendingElements.set(id,item);return item;};
['cms-pending-panel','cms-pending-content','cms-pending-actions','btn-publish-now'].forEach(pendingElement);
const pendingConfirm=pendingElement('pending-confirm');const pendingCancel=pendingElement('pending-cancel');
ctx.document={getElementById:id=>pendingElements.get(id)||pendingElement(id),querySelector:selector=>selector==='[data-pending-confirm]'?pendingConfirm:selector==='[data-pending-cancel]'?pendingCancel:null,querySelectorAll:()=>[],addEventListener:(type,fn)=>{if(type==='keydown')pendingDocumentListeners.add(fn);},removeEventListener:(type,fn)=>pendingDocumentListeners.delete(fn),createElement:()=>pendingElement('created'),documentElement:{lang:'ja'}};
ctx.window.document=ctx.document;
const row=(id,extra={})=>({id,name:id,title:id,lastEditedBy:'佐藤',lastEditedAt:new Date().toISOString(),...extra});
const live=`const FESTIVALS = [\n  {\n    id: "f1",\n    name: "Old"\n  }\n];\nconst ARTISTS = [];\nconst VENUES = [];\nconst ARTICLES = [\n  {\n    id: "a1",\n    title: "Old title"\n  }\n];\nconst EVENTS = [];`;
const next=`const FESTIVALS = [\n  {\n    id: "f1",\n    name: "New"\n  },\n  {\n    id: "f2",\n    name: "Added"\n  }\n];\nconst ARTISTS = [];\nconst VENUES = [];\nconst ARTICLES = [];\nconst EVENTS = [];`;
const pendingForTest={changes:[],drafts:[],names:{}};
const closeByX=ctx.__T.showPendingChanges_(pendingForTest,live,false,live);ctx.__T.closePendingChanges();assert.equal(await closeByX,false);ctx.__T.closePendingChanges();
const closeByEsc=ctx.__T.showPendingChanges_(pendingForTest,live,false,live);for(const listener of [...pendingDocumentListeners])listener({key:'Escape'});assert.equal(await closeByEsc,false);assert.equal(pendingElements.get('cms-pending-panel').hidden,true);
const closeByCancel=ctx.__T.showPendingChanges_(pendingForTest,live,true,live);pendingCancel.emit('click');assert.equal(await closeByCancel,false);
const sheets={FESTIVALS:[row('f1',{name:'New'}),row('f2',{name:'Added'})],ARTISTS:[],VENUES:[],ARTICLES:[row('a1',{title:'Old title',status:'draft'})],EVENTS:[]};
const pending=buildPendingChanges_(live,next,sheets);assert.equal(pending.changes.length,3);assert.equal(JSON.stringify([...pending.changes].map(x=>x.kind).sort()),JSON.stringify(['add','change','remove']));assert.equal(pending.changes.find(x=>x.id==='a1').label,'Old title');assert.equal(pending.drafts.length,1);assert.equal(buildPendingChanges_(live,live,sheets).changes.length,0);
assert.equal(savedNextStepMessage_('article',{status:'draft'}),'保存しました。下書きなので、サイトには出ません');assert.equal(savedNextStepMessage_('article',{status:'scheduled'}),'保存しました。予約した日時に公開されます');
assert.ok(fs.readFileSync('LP/cms.html','utf8').includes('btn-pending-view'));assert.ok(cmsSource.includes('showPendingChanges_'));assert.ok(cmsSource.includes("esc(x.label)"));
assert.ok(cmsSource.includes('function closePendingChanges(){finishPendingChanges_(false);}'));
assert.ok(cmsSource.includes("if(e.key==='Escape')closePendingChanges();"));
assert.ok(cmsSource.includes('publishContentDiff_(live,content)'));
assert.match(cmsSource,/\.finally\(\(\)=>\{\s*if \(btn\) \{ btn\.disabled = false;/);
assert.equal((cmsSource.match(/action:\s*'publish_data_js'/g)||[]).length,1);
assert.match(cmsSource,/showPendingChanges_\(pending, content, true, live\)/);
assert.match(publishContentDiff_(live,next),/FESTIVALS: 追加 1 \/ 削除 0 \/ 変更 1/);
console.log('✅ CMS公開待ちの変更: 差分・下書き・保存後案内・CSP禁止事項を検査しました');
