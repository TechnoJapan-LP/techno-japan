#!/usr/bin/env node
/* FESTIVALSフォームの表示順・区切り・差し込み先を、field idを変えずに守る回帰検査。 */
import fs from 'node:fs';
import vm from 'node:vm';
import {runCmsFormLayoutBrowser} from './check_cms_form_layout_browser.mjs';

const html=fs.readFileSync('LP/cms.html','utf8');
const js=fs.readFileSync('LP/cms.js','utf8');
const css=fs.readFileSync('LP/cms.css','utf8');
const failures=[];
const check=(ok,msg)=>{if(!ok) failures.push(msg)};
const form=html.match(/<div class="form-grid" id="form-festival">([\s\S]*?)<div class="full btn-row" id="festival-btn-new">/)?.[1]||'';
const ids=[...form.matchAll(/<(?:input|select|textarea)\b[^>]*\bid="([^"]+)"/g)].map(m=>m[1]);
const expectedIds=['f-id','f-type','f-name','f-name_ja','f-city','f-country','f-location','f-location_ja','f-sound','f-url','f-ticketUrl','f-instagram','f-address','f-lat','f-lng','f-dateStart','f-dateEnd','f-image','f-flyer','f-imageUrl','f-flyerUrl','f-imagePosition','f-heroGradient','f-desc','f-lineupInput','bulk-lineup-text','edition-add-year'];
check(JSON.stringify(ids)===JSON.stringify(expectedIds),'フェスフォームの input/select/textarea id 集合が変更されています');
check(/\.cms-form-section\{/.test(css)&&/\.cms-section-grid\{/.test(css),'フェス用の汎用区切りCSSがありません');

const sectionSource=js.match(/const FESTIVAL_FORM_SPEC=\{[\s\S]*?sections:\[([\s\S]*?)\n  \],/)?.[1]||'';
const sections=[...sectionSource.matchAll(/\{id:'([^']+)',title:'([^']+)',en:'([^']+)',open:(true|false)(?:,note:'([^']+)')?,ids:\[([^\]]*)\]/g)]
  .map(m=>({id:m[1],title:m[2],en:m[3],open:m[4]==='true',note:m[5]||'',ids:[...m[6].matchAll(/'([^']+)'/g)].map(x=>x[1])}));
const expectedSections=[
  ['festival-basics',['f-id','f-name','f-nameEn','f-name_ja','f-type','f-sound','f-genre'],true,''],
  ['festival-dates-place',['f-dateStart','f-dateEnd','festival-date-edit-note','f-city','f-country','f-location','f-location_ja','f-address','f-lat','f-lng','f-map'],true,'最新の開催回に反映されます'],
  ['festival-editions',['f-editions','f-add-edition-btn'],true,'年ごとの日程・会場・フライヤー・ラインナップ'],
  ['festival-lineup',['f-lineupInput','f-autocomplete','btn-fetch-lineup','bulk-lineup-wrap','bulk-lineup-text','lineup-fetch-status','f-lineupTags'],true,''],
  ['festival-photos',['f-image','f-flyer','f-imageUrl','f-flyerUrl','f-imagePosition','f-heroGradient'],true,''],
  ['festival-description',['f-desc'],true,''], ['festival-links',['f-url','f-ticketUrl','f-instagram'],true,''], ['festival-seo',[],false,'']
];
check(sections.length===expectedSections.length,'フェスフォームの区切り数が8ではありません');
expectedSections.forEach(([id,fields,open,note],i)=>{
  const got=sections[i];
  check(got?.id===id,`区切り ${i+1} の順序が不正です`);
  check(JSON.stringify(got?.ids||[])===JSON.stringify(fields),`${id} の所属 field id が不正です`);
  check(got?.open===open,`${id} の初期開閉状態が不正です`);
  if(note) check(got?.note===note,`${id} の注記が不正です`);
});
check(sectionSource.includes("title:'公開設定・SEO',en:'PUBLISHING & SEO'"),'公開設定・SEOの見出しが不正です');
for(const [section,fields] of Object.entries({
  'festival-basics':['f-name','f-nameEn','f-id','f-name_ja','f-type','f-sound','f-genre'],
  'festival-dates-place':['f-dateStart','f-dateEnd','festival-date-edit-note','f-city','f-country','f-location','f-location_ja','f-address','f-lat','f-lng','f-map'],
  'festival-editions':['f-editions','f-add-edition-btn'],
  'festival-description':['f-desc','f-descEn'], 'festival-links':['f-url','f-ticketUrl','f-instagram']
})) check(js.includes(`'${section}':${JSON.stringify(fields).replaceAll('"',"'")}`),`${section} の表示順固定配列が不正です`);
for(const [a,b,section] of [['f-dateStart','f-dateEnd','festival-dates-place'],['f-location','f-location_ja','festival-dates-place']]){
  const fields=sections.find(s=>s.id===section)?.ids||[];
  check(fields.indexOf(b)===fields.indexOf(a)+1,`${section} の ${a}/${b} が隣接していません`);
}

const build=js.slice(js.indexOf('function buildPublishingSection(section){'),js.indexOf('function updateCharCount'));
const labelHelpers=js.slice(js.indexOf('function cmsButtonLabel_'),js.indexOf('/* Static CMS controls'));
const ctx={PUB_PREFIXES:{venue:'v',festival:'f',artist:'a',event:'e',article:'ar'}};
vm.runInNewContext(`${labelHelpers}\n${build}\n;globalThis.__festivalMarkup=buildPublishingSection('festival');`,ctx);
const markup=ctx.__festivalMarkup;
const dynamicIds=[...markup.matchAll(/<(?:input|select|textarea)\b[^>]*\bid="([^"]+)"/g)].map(m=>m[1]);
for(const id of ['f-nameEn','f-descEn','f-status','f-featuredFlag','f-ogImage','f-metaDescription','f-tags-input','f-tags','f-editorNotes']) check(dynamicIds.includes(id),`差し込み部品 ${id} がありません`);
check(markup.includes('data-cms-publishing="festival"')&&markup.includes('cms-publishing-block'),'フェス差し込みブロックの共通マーカーがありません');
check(js.includes("const dynamic=originalChildren.find(child=>child.classList.contains('cms-publishing-block'))"),'動的差し込みブロックの共通処理がありません');
check(js.includes("const nameGroup=document.getElementById(prefix+'-name')?.closest('.form-group')")&&js.includes('if(nameEn) nameGroup?.after(nameEn)'),'英語名をBASICSへ移す処理がありません');
check(js.includes('const descField=spec.descField')&&js.includes("document.getElementById(prefix+'-desc')")&&js.includes('if(descEn) descGroup?.after(descEn)'),'英語紹介文をDESCRIPTIONへ移す処理がありません');
check(js.includes("const seo=sectionNodes.get(`${section}-seo`)?.body")
  && /const seoGroups=publishSection\s*\?\s*\[\.\.\.publishSection\.querySelectorAll\('\.form-group'\)\]\s*:\s*\[\];/.test(js)
  && /seoGroups\.forEach\(group=>seo\?\.appendChild\(group\)\)/.test(js), 'SEO欄をPUBLISHING & SEOへ移す処理がありません');
check(js.includes('spec.statusSummaryId')&&js.includes('updateFormStatusSummary(spec)'),'公開状態のsummary表示または更新処理がありません');
check(js.includes("field?.closest('.cms-form-section, .venue-form-section')"),'閉じた区切りを開く共通処理がありません');
check(js.includes("organizeForm('festival', FESTIVAL_FORM_SPEC)"),'フェスフォームの整理呼び出しがありません');
check(js.includes("if(child.id===section+'-btn-new'")&&js.includes("form.appendChild(btnRow)"),'フォーム末尾ボタンの処理がありません');

const browser=await runCmsFormLayoutBrowser('festival');
if(browser.skipped){failures.push(`実描画検査を実行できません: ${browser.reason}`);}
else{
  const allowed=['festival-basics','festival-dates-place','festival-editions','festival-lineup','festival-photos','festival-description','festival-links','festival-seo','festival-btn-new'];
  check(JSON.stringify(browser.directChildren)===JSON.stringify(allowed),'実描画後のform直下に区切り・ボタン行以外が残っています');
  for(const [id,result] of Object.entries(browser.sections||{})) check(result.present&&result.missing.length===0,`実描画で${id}の所属idが不足: ${result.missing.join(',')}`);
  for(const [pair,ok] of Object.entries(browser.pairs||{})) check(ok,`実描画でペア順が不正: ${pair}`);
  check((browser.warnings||[]).length===0,`実描画で未割当warnが${browser.warnings.length}件あります`);
  check(browser.status.includes('Published'),'実描画で公開設定summaryに公開状態が出ていません');
}
if(failures.length){console.error('❌ CMS フェスフォームレイアウト検査'); failures.forEach(x=>console.error('  - '+x)); process.exit(1)}
console.log('✅ CMS フェスフォーム: 文字列検査＋実描画DOM検査を確認');
