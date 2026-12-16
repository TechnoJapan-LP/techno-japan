#!/usr/bin/env node
/* CMS「最近の変更」の集計を固定データで検査する。 */
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const source=fs.readFileSync('LP/cms.js','utf8');
const ctx={console,document:{getElementById:()=>null,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){},removeEventListener(){},documentElement:{lang:'ja'}},localStorage:{getItem:()=>null,setItem(){},removeItem(){}},sessionStorage:{getItem:()=>null},location:{hostname:'localhost',href:'http://localhost/cms.html'},navigator:{userAgent:'node'},fetch:async()=>({ok:true,json:async()=>({}),text:async()=>''}),setTimeout,clearTimeout,setInterval,clearInterval,crypto:{subtle:{digest:async()=>new ArrayBuffer(0)}},TextEncoder,TextDecoder,URL,URLSearchParams,Promise,Date,Math,JSON,Object,Array,String,Number,Boolean,RegExp,Error,Map,Set,Intl,confirm:()=>true,alert(){},prompt(){},matchMedia:()=>({matches:false,addEventListener(){}}),requestAnimationFrame:f=>setTimeout(f,0),scrollTo(){},getComputedStyle:()=>({}),history:{replaceState(){},pushState(){}},addEventListener(){},removeEventListener(){}};
ctx.window=ctx;ctx.globalThis=ctx;vm.createContext(ctx);vm.runInContext(source+'\n;globalThis.__T={buildRecentChanges_,pendingRowValue_,pendingDate_};',ctx,{filename:'cms.js'});
const {buildRecentChanges_}=ctx.__T, now=Date.parse('2026-12-16T12:00:00Z'), ago=n=>new Date(now-n*86400000).toISOString();
const sheets={ARTICLES:[{_row:2,ID:'a1',TITLE:'記事1',LASTEDITEDBY:'  山田 ',LASTEDITEDAT:ago(1),status:'draft'},{_row:3,id:'old',title:'古い',lastEditedAt:ago(40)},{id:'bad',title:'不正',lastEditedAt:'not-a-date'}],FESTIVALS:[{id:'f1',name:'フェス1',lastEditedAt:ago(2),lastEditedBy:'佐藤'}],ARTISTS:[{id:'a2',name:'Artist',lastEditedAt:ago(3)}],VENUES:[],EVENTS:[{id:'e1',name:'Event',lastEditedAt:ago(4)}]};
const trash=[{id:'t1',section:'article',name:'削除記事',deletedBy:'鈴木',deletedAt:ago(1),item:{row:{id:'gone'}}},{id:'too-old',section:'venue',name:'古い削除',deletedAt:ago(31)}];
const result=buildRecentChanges_(sheets,trash,now);
assert.equal(result.length,5);assert.equal(JSON.stringify(result.map(x=>x.kind)),JSON.stringify(['change','remove','change','change','change']));assert.equal(result[0].label,'記事1');assert.equal(result[0].by,'山田');assert.equal(result[0].sheet,'ARTICLES');assert.equal(result[1].label,'削除記事');assert.equal(result[1].row,null);assert.equal(result.some(x=>x.id==='old'),false);assert.equal(result.some(x=>x.id==='bad'),false);assert.equal(result.find(x=>x.id==='a2').label,'Artist');
const many={ARTICLES:Array.from({length:205},(_,i)=>({id:'x'+i,title:'x'+i,lastEditedAt:ago(i/1000)}))};assert.equal(buildRecentChanges_(many,[],now).length,200);
console.log('✅ CMS最近の変更: 混合大文字キー・期間・並び順・削除・上限を検査しました');
