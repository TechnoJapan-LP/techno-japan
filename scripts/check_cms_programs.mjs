#!/usr/bin/env node
/* PROGRAMS / LINEUPS の CMS 同期を、本番データへ書き込まず VM 上で検査する。 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const renderer=fs.readFileSync(path.join(root,'LP/festival-programs.js'),'utf8');
const source=fs.readFileSync(path.join(root,'LP/cms.js'),'utf8');
const bridge=`;globalThis.__T={
 get programSheetRows(){return programSheetRows},set programSheetRows(v){programSheetRows=v},
 get programSheetMaxRow(){return programSheetMaxRow},set programSheetMaxRow(v){programSheetMaxRow=v},
 get programSheetAvailable(){return programSheetAvailable},set programSheetAvailable(v){programSheetAvailable=v},
 get lineupSheetRows(){return lineupSheetRows},set lineupSheetRows(v){lineupSheetRows=v},
 get lineupSheetMaxRow(){return lineupSheetMaxRow},set lineupSheetMaxRow(v){lineupSheetMaxRow=v},
 get editionSheetLoaded(){return editionSheetLoaded},set editionSheetLoaded(v){editionSheetLoaded=v},
 updateProgramField,updateLineupMetaField,syncProgramRowsForEdition,syncLineupRowsForEdition,validateEditionSyncBeforeSave,
 fetchAllSheets,fetchOptionalSheetInto,fetchOptionalSheetsInto,buildFullDataJs,
 get editions(){return editions}
};`;
function context(){
  const calls=[]; const element=()=>({value:'',style:{},classList:{add(){},remove(){},toggle(){},contains:()=>false},querySelectorAll:()=>[],addEventListener(){}});
  const c={console,document:{documentElement:{lang:'ja'},getElementById:element,querySelector:()=>null,querySelectorAll:()=>[],createElement:element,addEventListener(){},body:{appendChild(){},classList:{add(){},remove(){},toggle(){},contains:()=>false}},head:{appendChild(){}}},window:null,globalThis:null,
    fetch:async(_u,o)=>{if(o?.body)calls.push(JSON.parse(o.body));return{json:async()=>({status:'ok'})}},navigator:{userAgent:'node',onLine:true},location:{href:'http://localhost/cms.html',origin:'http://localhost',search:'',hash:''},localStorage:{getItem:()=>null,setItem(){},removeItem(){}},sessionStorage:{getItem:()=>null,setItem(){},removeItem(){}},prompt:()=>'',confirm:()=>true,alert(){},addEventListener(){},removeEventListener(){},matchMedia:()=>({matches:false,addEventListener(){},addListener(){}}),requestAnimationFrame:f=>f(),scrollTo(){},getComputedStyle:()=>({}),history:{replaceState(){},pushState(){}},IntersectionObserver:class{observe(){}unobserve(){}disconnect(){}},URL,URLSearchParams,TextEncoder,TextDecoder,crypto:{subtle:{digest:async()=>new ArrayBuffer(32)},getRandomValues:a=>a},Promise,Date,Math,JSON,Object,Array,String,Number,Boolean,RegExp,Error,Map,Set,setTimeout,clearTimeout,setInterval,clearInterval};
  c.window=c;c.globalThis=c;vm.createContext(c);vm.runInContext(renderer,c);vm.runInContext(source+bridge,c,{filename:'cms.js'});c.calls=calls;return c;
}
const columns=['PROGRAM_ID','EDITION_ID','NAME','NAME_JA','SERIES','TYPE','DATE','DATE_END','START','END','ROOM','PLACE','VENUE_ID','LAT','LNG','TICKET','DESC','DESC_EN','URL','HIGHLIGHT','SORT','STATUS'];
const program=(id,row)=>Object.assign({_row:row,PROGRAM_ID:id,EDITION_ID:'fest-2026',NAME:id,TYPE:'show',DATE:'2026-04-16',STATUS:'published',VENUE_ID:'venue-kept'},Object.fromEntries(columns.filter(k=>!['PROGRAM_ID','EDITION_ID','NAME','TYPE','DATE','STATUS','VENUE_ID'].includes(k)).map(k=>[k,''])));
const results=[];const check=(name,ok,detail)=>results.push([name,ok,detail]);

function publishDataContext(programResponse){
 const c=context();
 const calls=[]; let inflight=0; let maxInflight=0;
 const coreRows={VENUES:[{id:'v1',status:'published'}],FESTIVALS:[{id:'f1',status:'published'}],ARTISTS:[{id:'a1',status:'published'}],EVENTS:[],ARTICLES:[{id:'article-1',status:'published',title:'Article'}]};
 c.fetch=async url=>{
   const sheet=new URL(url).searchParams.get('sheet');
   calls.push(sheet); inflight++; maxInflight=Math.max(maxInflight,inflight);
   await new Promise(resolve=>setTimeout(resolve,2));
   inflight--;
   if(sheet==='PROGRAMS') return {json:async()=>programResponse};
   return {json:async()=>({status:'ok',rows:coreRows[sheet]||[]})};
 };
 c.calls=calls; c.maxInflight=()=>maxInflight;
 return c;
}

async function readPublishData(programResponse){
 const c=publishDataContext(programResponse);
 const d=await c.__T.fetchAllSheets(['VENUES','FESTIVALS','ARTISTS','EVENTS','ARTICLES'],{fresh:true,perSheet:true});
 await c.__T.fetchOptionalSheetInto(d,'PROGRAMS',{warn:true});
 return {c,d,content:c.__T.buildFullDataJs(d)};
}

{
 const {c,d,content}=await readPublishData({status:'error',message:'シートなし'});
 check('PROGRAMS取得失敗でもPublish相当のdata.js生成まで進む',!!content&&c.calls.at(-1)==='PROGRAMS',c.calls.join(' → '));
 check('PROGRAMS未取得時はdata.jsにconst PROGRAMSを出さない',!content.includes('const PROGRAMS'),content.match(/const PROGRAMS/g));
 check('PROGRAMS取得失敗時もGETは1本ずつ順番に実行する',c.maxInflight()===1,`最大 ${c.maxInflight()} 本`);
}
{
 const {content}=await readPublishData({status:'ok',rows:[program('fest-2026-program',12)]});
 check('PROGRAMS取得成功時はdata.jsにconst PROGRAMSを出す',content.includes('const PROGRAMS = ['),content.slice(-180));
}
{
 const date='Sat Dec 30 1899 09:30:00 GMT+0900 (日本標準時)';
 const row={...program('fest-2026-test',12),START:date,END:'17:00:00'};
 const {c,d,content}=await readPublishData({status:'ok',rows:[row]});
 const [published]=vm.runInNewContext(content+';PROGRAMS');
 check('PROGRAMSのDate文字列と秒付き時刻を正規化',published.START==='09:30'&&published.END==='17:00',JSON.stringify(published));
 c.fetch=async()=>({json:async()=>({status:'ok',rows:[{start:'9:30',end:date}]})});
 await c.__T.fetchOptionalSheetInto(d,'LINEUPS');
 check('LINEUPSの小文字列名でも開始と終了を正規化',d.LINEUPS[0].START==='09:30'&&d.LINEUPS[0].END==='09:30',JSON.stringify(d.LINEUPS));
 check('直接のdata.js生成も1桁時刻を正規化',c.__T.buildFullDataJs({PROGRAMS:[{...row,START:'9:30'}]}).includes('"START":"09:30"'),row.START);
}
{
 const c=context(), ed={programs:[program('fest-2026-test',12)],lineup:['Artist']};
 c.__T.editions.push(ed);
 const index=c.__T.editions.length-1;
 c.__T.updateProgramField(index,0,'START','9:3');
 check('編集中の時刻を消さない',ed.programs[0].START==='9:3',ed.programs[0].START);
 c.__T.updateProgramField(index,0,'START','9:30');
 c.__T.updateLineupMetaField(index,0,'END','9:45:00');
 check('手入力したPROGRAMSとLINEUPSの時刻も正規化',ed.programs[0].START==='09:30'&&ed.lineupMeta.artist[0].END==='09:45',JSON.stringify(ed.lineupMeta));
}
{
 const names=['publishDataJs','viewPendingChanges','exportDataJs'];
 const lines=source.split('\n');
 for(const name of names){
   const start=lines.findIndex(line=>line.startsWith(`function ${name}(`));
   const end=lines.findIndex((line,index)=>index>start&&line.startsWith('function '));
   const body=lines.slice(start,end<0?lines.length:end).join('\n');
   check(`${name}はPROGRAMSを必須取得リストに含めない`,!body.includes("fetchAllSheets(['VENUES','FESTIVALS','ARTISTS','EVENTS','ARTICLES','PROGRAMS']"),body.match(/fetchAllSheets\([^\n]+/g)?.join(' | '));
   check(`${name}はPROGRAMSを任意取得する`,body.includes("fetchOptionalSheetInto(d,'PROGRAMS'")||body.includes("{sheet:'PROGRAMS',opts:{warn:true}}"),body.match(/PROGRAMS/g)?.length);
 }
}
{
 const c=context(), rows=[program('fest-2026-one',10),program('fest-2026-two',11)], requests=[]; c.__T.programSheetRows=[...rows,{...program('other-2026-x',200),EDITION_ID:'other-2026'}];c.__T.programSheetMaxRow=200;c.__T.syncProgramRowsForEdition('fest-2026',[rows[0],rows[1],{...program('fest-2026-three',null),_row:null}],rows,requests);const writes=requests.map(x=>x.payload);check('既存2行＋新規1行を3本更新する',writes.length===3&&writes.every(x=>x.action==='update_row'),JSON.stringify(writes));check('新規はシート全体の最大行+1に書く',writes[2].row===201,writes[2].row);check('PROGRAMSの正規22列を送る',columns.every(k=>Object.hasOwn(writes[0],k)),Object.keys(writes[0]));
}
{
 const c=context(), old=program('fest-2026-one',10), extra=program('fest-2026-two',11), requests=[];c.__T.programSheetRows=[old,extra];c.__T.programSheetMaxRow=11;c.__T.syncProgramRowsForEdition('fest-2026',[old],[old,extra],requests);const blank=requests[1].payload;check('削除した余り行は全列空で更新する',blank.action==='update_row'&&!('delete_row'===blank.action)&&columns.every(k=>blank[k]===''),JSON.stringify(blank));
}
{
 const c=context(), p=program('fest-2026-one',10), requests=[];c.__T.programSheetRows=[p];c.__T.programSheetMaxRow=10;c.__T.syncProgramRowsForEdition('fest-2026',[p],[p],requests);const first=c.__T.programSheetMaxRow;c.__T.syncProgramRowsForEdition('fest-2026',[p],c.__T.programSheetRows.filter(r=>r.EDITION_ID==='fest-2026'),requests);check('同じ画面の2回保存で行番号が増えない',c.__T.programSheetMaxRow===first&&requests.at(-1).payload.row===10,`${first}/${requests.at(-1).payload.row}`);
}
{
 const c=context(), requests=[];c.__T.programSheetRows=[{_row:20,PROGRAM_ID:'same-id',EDITION_ID:'other-2026'}];try{c.__T.syncProgramRowsForEdition('fest-2026',[program('same-id',null)],[],requests);}catch(_){}check('他フェスとのPROGRAM_ID重複で送信しない',requests.length===0,String(requests.length));
 const bad=[];try{c.__T.syncProgramRowsForEdition('fest-2026',[{...program('fest-2026-bad',null),START:'9:00'}],[],bad);}catch(_){}check('時刻形式違反で送信しない',bad.length===0,String(bad.length));
}
{
 const c=context(), requests=[], ed={lineup:['B','A'],lineupMeta:{a:[{PROGRAM_ID:'p-a',STAGE:'A',START:'20:00'}],b:[{PROGRAM_ID:'p-b',STAGE:'B',START:'21:00'}]},_lineupRows:[{_row:30,ACT_LABEL:'A',ARTIST_ID:''},{_row:31,ACT_LABEL:'B',ARTIST_ID:''}]};
 const metaFor=(label,occurrence)=>ed.lineupMeta[label.toLowerCase()]?.[occurrence]||{};
 c.__T.syncLineupRowsForEdition('fest-2026',ed.lineup,ed._lineupRows,requests,metaFor);
 const a=requests.find(x=>x.payload.ACT_LABEL==='A')?.payload,b=requests.find(x=>x.payload.ACT_LABEL==='B')?.payload;
 check('lineupMetaを名前に追従させてPROGRAM_ID/STAGE/STARTを送る',a?.PROGRAM_ID==='p-a'&&a?.STAGE==='A'&&a?.START==='20:00'&&b?.PROGRAM_ID==='p-b',JSON.stringify(requests));
}
{
 const c=context(), requests=[], existing=[{_row:49,ACT_LABEL:'Existing Artist',ARTIST_ID:'existing'}];
 const metaFor=(label)=>label==='New Test Artist'?{PROGRAM_ID:'mutek-2026-av3',START:'20:30'}:{};
 c.__T.lineupSheetMaxRow=49;
 c.__T.syncLineupRowsForEdition('mutek-2026',['Existing Artist','New Test Artist'],existing,requests,metaFor);
 const created=requests.find(x=>x.payload.row===50)?.payload;
 check('新しい出演者のPROGRAM_IDとSTARTを新規行へ送る',created?.PROGRAM_ID==='mutek-2026-av3'&&created?.START==='20:30',JSON.stringify(created));
}
{
 const c=context(), requests=[], existing=[{_row:20,ACT_LABEL:'Max Cooper',START:'20:00',PROGRAM_ID:'old-program'}];
 c.__T.syncLineupRowsForEdition('fest-2026',['Max Cooper'],existing,requests,()=>({START:''}));
 check('表で消したSTARTを空文字で送る',requests[0]?.payload.START==='','START='+requests[0]?.payload.START);
}
{
 const c=context(), requests=[];
 c.__T.programSheetAvailable=true;
 c.__T.programSheetRows=[program('fest-2026-live',10)];
 c.__T.editionSheetLoaded=true;
 const edition={_row:5,_editionId:'fest-2026',year:'2026',lineup:['New Test Artist'],lineupMeta:{'new test artist':[{
   PROGRAM_ID:'fest-2026-deleted',STAGE:'',DAY:'',START:'',END:''
 }]},programs:[program('fest-2026-live',10)]};
 const errors=c.__T.validateEditionSyncBeforeSave('fest', [edition]);
 check('削除済みPROGRAM_IDなら保存前に止める',errors.some(x=>x.includes('New Test Artist')&&x.includes('fest-2026-deleted'))&&requests.length===0,JSON.stringify(errors));
}
{
 const c=context(), requests=[], existing=[{_row:30,ACT_LABEL:'Same Name'},{_row:31,ACT_LABEL:'Same Name'}];
 const metaFor=(label,occurrence)=>({PROGRAM_ID:`program-${occurrence+1}`});
 c.__T.syncLineupRowsForEdition('fest-2026',['Same Name','Same Name'],existing,requests,metaFor);
 check('同名2行の詳細値を出現順で分離する',requests[0]?.payload.PROGRAM_ID==='program-1'&&requests[1]?.payload.PROGRAM_ID==='program-2',JSON.stringify(requests));
}
{
 const c=context();c.__T.programSheetAvailable=false;check('PROGRAMSシート不可でも同期関数を呼び出さなければ送信0本',c.calls.length===0,String(c.calls.length));
}
let failed=0;for(const [name,ok,detail] of results){console.log(name+'  '+(ok?'✅':'❌')+'  '+detail);if(!ok)failed++;}if(failed)process.exitCode=1;
