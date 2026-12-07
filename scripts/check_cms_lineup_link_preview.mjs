#!/usr/bin/env node
/**
 * CMS の Lineupリンク確認と、サイト側の splitCompositeActLabel の規則が
 * 同じであることを検査する。保存・GAS・本番データには触れない。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { splitCompositeActLabel } from './lineup-label-resolution.mjs';

const ROOT=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const source=fs.readFileSync(path.join(ROOT,'LP','cms.js'),'utf8');
const bridge=`;globalThis.__T={lineupPreviewMaps_,lineupPreviewSplit_,lineupPreviewPanelHtml_,lineupPreviewPanelWithIdHtml_,updateEditionLineupPreview_,refreshEditionLineupPreviews_,renderEditions,get editions(){return editions},get artistDbLoaded(){return artistDbLoaded},set artistDbLoaded(v){artistDbLoaded=v}};`;
const context={
  console,JSON,Math,String,Number,Boolean,Object,Array,RegExp,Map,Set,Date,
  document:{getElementById:()=>null,addEventListener(){}},window:{},globalThis:null,
  addEventListener(){},fetch:async()=>({json:async()=>({status:'ok',rows:[]})}),
};
context.globalThis=context; context.window=context;
vm.createContext(context);
vm.runInContext(source+bridge,context,{filename:'LP/cms.js'});
const cms=context.__T;
assert(cms&&cms.lineupPreviewSplit_&&cms.lineupPreviewPanelHtml_,'CMS preview helpers are unavailable');

const artists=[
  {id:'ken-ishii',name:'KEN ISHII',status:'published'},
  {id:'risa-taniguchi',name:'RISA TANIGUCHI',status:'published'},
  {id:'dj-nobu',name:'DJ Nobu',status:'published'},
  {id:'sisi',name:'Sisi',status:'published'},
  {id:'yamarchy',name:'Yamarchy',status:'published'},
  {id:'antal',name:'Antal',status:'published'},
  {id:'hunee',name:'Hunee',status:'published'},
  {id:'hypnotic-black-magic',name:'Hypnotic Black Magic',status:'published'},
  {id:'blank-status',name:'Blank Status',status:''},
  {id:'other-status',name:'Other Status',status:'announced'},
  {id:'ouissam',name:'Ouissam',status:'draft'},
  {id:'qmico',name:'Qmico',status:'archived'},
  {id:'foo-bar',name:'Foo & Bar',status:'published'},
  {id:'you-forgot',name:'You Forgot',status:'published'},
  {id:'yama',name:'Yama',status:'published'},
  {id:'yuta',name:'Yuta',status:'published'},
  {id:'yuta-ushimado',name:'Yuta USHIMADO',status:'published'},
  {id:'haruka',name:'Haruka',status:'published'},
  {id:'haruka-hirata',name:'Haruka Hirata',status:'published'},
  {id:'a-b',name:'A-B',status:'published'},
  {id:'ab',name:'AB',status:'published'},
];
const maps=cms.lineupPreviewMaps_(artists);
const siteMap=new Map();
artists.filter(a=>a.status==='published').forEach(a=>{
  siteMap.set(a.name.toLowerCase().replace(/\s+/g,' ').trim(),a.id);
  siteMap.set(a.id,a.id);
});
const siteIds=new Set(artists.filter(a=>a.status==='published').map(a=>a.id));
const cases=[
  'KEN ISHII B2B RISA TANIGUCHI',
  'DJ Nobu b2b Batu',
  'Sisi b2b Ouissam b2b Yamarchy',
  'Antal & Hunee',
  'Hypnotic Black Magic × Qmico',
  'Aus Isoda (aus × Kenichiro Isoda)',
  'Antal（Hunee）',
  'Unknown b2b Nobody',
  'Foo & Bar',
  'Blank Status',
  'Other Status',
  'a/b',
  'ken ishii',
  '  KEN   ISHII  ',
];
for(const label of cases){
  const cmsResult=cms.lineupPreviewSplit_(label,maps.published,maps.publishedIds);
  const siteResult=splitCompositeActLabel(label,siteMap,siteIds);
  assert.equal(JSON.stringify(cmsResult),JSON.stringify(siteResult),`split mismatch: ${label}`);
}

const looseCases=[
  'YOUFORGOT', "yama'", 'Yuta USHIMADO', 'yuta', 'Haruka Hirata', 'haruka',
  'YOUFORGOT b2b Yama', 'A B',
];
const looseSiteMap=new Map();
artists.filter(a=>a.status==='published').forEach(a=>{
  looseSiteMap.set(a.name.toLowerCase().replace(/\s+/g,' ').trim(),a.id);
  looseSiteMap.set(a.id,a.id);
});
for(const label of looseCases){
  const cmsResult=cms.lineupPreviewSplit_(label,maps.published,maps.publishedIds);
  const siteResult=splitCompositeActLabel(label,looseSiteMap,siteIds);
  assert.equal(JSON.stringify(cmsResult),JSON.stringify(siteResult),`loose split mismatch: ${label}`);
}
assert.match(cms.lineupPreviewPanelHtml_(looseCases.join('\n'),artists),/リンク You Forgot/,'ゆるい一致のCMS表示');
assert.match(cms.lineupPreviewPanelHtml_(looseCases.join('\n'),artists),/未登録（A B）/,'曖昧なゆるい一致はCMSでも未登録');

const html=cms.lineupPreviewPanelHtml_(cases.join('\n'),artists);
assert.equal((html.match(/lineup-preview-linked/g)||[]).length,13,'公開リンクの表示数');
assert.match(html,/非公開のためリンクなし/,'非公開アーティストの表示');
assert.match(html,/未登録（Batu）/,'未登録パートの表示');
assert.match(html,/括弧付きのため分けません（名前だけ表示）/,'半角括弧の理由');
assert.match(html,/登録済みの人がいないため分けません（名前だけ表示）/,'登録済みゼロの理由');
assert.match(html,/リンク付き \d+組 \/ 共演 \d+組（リンク \d+人）\/ 未登録 \d+組/,'集計行');

// 入力のたびに中身だけを差し替え、外側の枠を増やさない。
{
  const panel={innerHTML:'',outerHTML:''};
  const textarea={value:'KEN ISHII'};
  const elements=new Map([
    ['edition-lineup-preview-0',panel],
    ['edition-lineup-input-0',textarea],
  ]);
  context.document.getElementById=id=>elements.get(id)||null;
  const renderOuter=()=>{
    panel.innerHTML=cms.lineupPreviewPanelWithIdHtml_(0,textarea.value,artists);
    panel.outerHTML=panel.innerHTML;
  };
  renderOuter();
  for(const value of ['RISA TANIGUCHI','DJ Nobu','Sisi']){
    textarea.value=value;
    cms.updateEditionLineupPreview_(textarea,0);
    panel.outerHTML='<div id="edition-lineup-preview-0" class="lineup-link-preview">'+panel.innerHTML+'</div>';
    assert.equal((panel.outerHTML.match(/class="lineup-link-preview"/g)||[]).length,1,`入力後の枠が1つ: ${value}`);
  }
}

// ARTIST_DB の読み込み中に入力値を変えても、読み込み後は textarea の現在値で再描画する。
{
  const elements=new Map();
  const host={_html:'',set innerHTML(value){
    this._html=value;
    const textarea=value.match(/<textarea id="(edition-lineup-input-\d+)"[^>]*>([\s\S]*?)<\/textarea>/);
    const panel=value.match(/<div id="(edition-lineup-preview-\d+)" class="lineup-link-preview">/);
    if(textarea) elements.set(textarea[1],{id:textarea[1],value:textarea[2],innerHTML:''});
    if(panel) elements.set(panel[1],{id:panel[1],value:'',innerHTML:value});
  },get innerHTML(){return this._html}};
  elements.set('f-editions',host);
  elements.set('f-add-edition-btn',{textContent:''});
  context.document.getElementById=id=>elements.get(id)||null;
  let fetchCalls=0, resolveFetch;
  context.fetch=()=>{fetchCalls++;return new Promise(resolve=>{resolveFetch=resolve;});};
  cms.editions.length=0;
  cms.editions.push({year:'2026',lineup:['Old Artist']});
  cms.artistDbLoaded=false;
  cms.renderEditions();
  assert.equal(fetchCalls,1,'ARTIST_DBの読み込みは1回だけ開始');
  assert.match(elements.get('edition-lineup-preview-0').innerHTML,/アーティスト名簿を読み込み中…/,'読み込み中の表示');
  elements.get('edition-lineup-input-0').value='Blank Status';
  cms.renderEditions();
  assert.equal(fetchCalls,1,'読み込み中の再描画でfetchを重複させない');
  elements.get('edition-lineup-input-0').value='Blank Status';
  resolveFetch({json:async()=>({status:'ok',rows:[{id:'blank-status',name:'Blank Status',status:''}]})});
  await new Promise(resolve=>setTimeout(resolve,0));
  const preview=elements.get('edition-lineup-preview-0');
  assert.match(preview.innerHTML,/リンク Blank Status/,'読み込み後にtextareaの現在値で再描画');
  preview.outerHTML='<div id="edition-lineup-preview-0" class="lineup-link-preview">'+preview.innerHTML+'</div>';
  assert.equal((preview.outerHTML.match(/class="lineup-link-preview"/g)||[]).length,1,'ARTIST_DB読込後の再描画でも枠が1つ');
}
console.log(`✅ CMS Lineupリンク確認: ${cases.length}件の分割結果 + HTML表示 + ARTIST_DB読み込み後の再描画を検証`);
