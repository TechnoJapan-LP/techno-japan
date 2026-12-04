#!/usr/bin/env node
/* CMS の暦日処理が実行環境の TZ に依存しないことを検査する。 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const script = fileURLToPath(import.meta.url);
const zones = ['Asia/Taipei', 'Asia/Tokyo', 'UTC', 'America/Los_Angeles'];

if (!process.env.CMS_DATE_TZ_CHILD) {
  const failures = [];
  for (const TZ of zones) {
    const result = spawnSync(process.execPath, [script], {
      env: {...process.env, TZ, CMS_DATE_TZ_CHILD:'1'},
      encoding: 'utf8',
    });
    if (result.status !== 0) failures.push(`${TZ}: ${result.stderr || result.stdout}`.trim());
  }
  if (failures.length) {
    console.error('❌ CMS 日付 timezone 検査');
    failures.forEach(message => console.error(message));
    process.exit(1);
  }
  console.log('✅ CMS 日付 timezone 検査: '+zones.join(', '));
  process.exit(0);
}

const cms = fs.readFileSync(path.join(root, 'LP', 'cms.js'), 'utf8');
const el = () => ({value:'',style:{},disabled:false,hidden:false,dataset:{},addEventListener(){},querySelectorAll:()=>[],classList:{add(){},remove(){},toggle(){},contains(){return false;}}});
const ctx = {
  console,
  document:{documentElement:{lang:'ja'},getElementById:el,querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){},createElement:()=>el(),body:{appendChild(){},classList:{add(){},remove(){}}},head:{appendChild(){}},cookie:''},
  localStorage:{getItem:()=>null,setItem(){},removeItem(){}},sessionStorage:{getItem:()=>null,setItem(){},removeItem(){}},
  location:{href:'http://localhost/cms.html',search:'',hash:'',origin:'http://localhost'},navigator:{userAgent:'node',onLine:true},
  fetch:async()=>({json:async()=>({status:'ok'})}),prompt:()=>'',confirm:()=>true,alert:()=>{},addEventListener(){},removeEventListener(){},
  setTimeout,clearTimeout,setInterval,clearInterval,requestAnimationFrame:f=>setTimeout(f,0),scrollTo(){},getComputedStyle:()=>({}),matchMedia:()=>({matches:false,addEventListener(){},addListener(){}}),
  history:{replaceState(){},pushState(){}},IntersectionObserver:class{observe(){}unobserve(){}disconnect(){}},
  URL,URLSearchParams,TextEncoder,TextDecoder,crypto:{subtle:{digest:async()=>new ArrayBuffer(32)}},
  Promise,Date,Math,JSON,Object,Array,String,Number,Boolean,RegExp,Error,Map,Set,
};
ctx.window=ctx; ctx.globalThis=ctx;
vm.createContext(ctx);
vm.runInContext(`${cms}\n;globalThis.__T={fmtDate,ymOf,newsFlashFormatDate_,buildEventsJs,buildFestivalsJs,buildArticlesJs};`, ctx, {filename:'cms.js'});

const failures = [];
const check = (actual, expected, label) => { if (actual !== expected) failures.push(`${label}: ${actual} !== ${expected}`); };
const T = ctx.__T;
check(T.fmtDate('Sat Oct 10 2026 00:00:00 GMT+0900 (日本標準時)'), '2026-10-10', 'Date.toString() 00:00');
check(T.fmtDate('Sat Oct 10 2026 23:59:00 GMT+0900 (日本標準時)'), '2026-10-10', 'Date.toString() 23:59');
check(T.fmtDate(new Date('2026-10-09T15:30:00Z')), '2026-10-10', 'Date instance');
check(T.fmtDate('2026-10-10'), '2026-10-10', 'YYYY-MM-DD');
check(T.fmtDate('2026-10-10T22:00:00+09:00'), '2026-10-10', 'ISO datetime');
check(T.fmtDate('2026-10-10/2026-10-11'), '2026-10-10/2026-10-11', 'date range');
check(T.ymOf('Sat Oct 10 2026 00:00:00 GMT+0900 (日本標準時)'), '2026-10', 'year-month');
check(T.newsFlashFormatDate_('Sat Oct 10 2026 00:00:00 GMT+0900 (日本標準時)'), '2026.10.10', 'NEWS速報 date');
check(T.buildEventsJs([{id:'e1',name:'E',date:'Sat Oct 10 2026 00:00:00 GMT+0900 (日本標準時)',status:'published'}]).includes('date: "2026-10-10"'), true, 'EVENTS生成');
check(T.buildFestivalsJs([{id:'f1',name:'F',date:'Sat Oct 10 2026 00:00:00 GMT+0900 (日本標準時)',status:'published'}]).includes('date: "2026-10-10"'), true, 'FESTIVALS生成');
check(T.buildArticlesJs([{id:'a1',title:'A',date:'Sat Oct 10 2026 00:00:00 GMT+0900 (日本標準時)',status:'published'}]).includes('date: "2026-10-10"'), true, 'ARTICLES生成');

if (failures.length) {
  console.error(`TZ=${process.env.TZ}`);
  failures.forEach(message => console.error('  - '+message));
  process.exit(1);
}
