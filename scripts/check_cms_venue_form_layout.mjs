#!/usr/bin/env node
/* 会場フォームの表示順・区切り・差し込み先を、field id を変えずに守る回帰検査。 */
import fs from 'node:fs';
import vm from 'node:vm';
import {runCmsFormLayoutBrowser} from './check_cms_form_layout_browser.mjs';

const html=fs.readFileSync('LP/cms.html','utf8');
const js=fs.readFileSync('LP/cms.js','utf8');
const css=fs.readFileSync('LP/cms.css','utf8');
const failures=[];
const check=(ok,msg)=>{if(!ok) failures.push(msg)};
const form=html.match(/<div class="form-grid" id="form-venue">([\s\S]*?)<div class="full btn-row" id="venue-btn-new">/)?.[1]||'';
const ids=[...form.matchAll(/<(?:input|select|textarea)\b[^>]*\bid="([^"]+)"/g)].map(m=>m[1]);
const expected=['v-id','v-name','v-city','v-area','v-type','v-subtype','v-hours','v-name_kana','v-access','v-access_en','v-hours_en','v-charge','v-address_en','v-charge_en','v-image','v-capacity','v-url','v-address','v-lat','v-lng','v-instagram','v-imageUrl','v-imagePosition','v-gallery','v-gallery-position','v-gallery-2-path','v-gallery-2-url','v-gallery-2-position','v-gallery-3-path','v-gallery-3-url','v-gallery-3-position','v-desc'];
check(JSON.stringify(ids)===JSON.stringify(expected),'会場フォームの input/select/textarea id 集合が変更されています');
check(/\.form-group\[hidden\]\{display:none\}/.test(css),'form-group の hidden 属性を有効にするCSSがありません');

const subtypeSource=js.match(/function updateVenueSubtypeVisibility\(\)\s*\{[\s\S]*?\n\}/)?.[0]||'';
const subtype={wrap:{hidden:true},select:{value:'keep'},type:{value:'club'}};
const subtypeContext={document:{getElementById:id=>({
  'v-subtype-wrap':subtype.wrap,'v-subtype':subtype.select,'v-type':subtype.type
}[id])}};
vm.runInNewContext(`${subtypeSource}\nupdateVenueSubtypeVisibility();`,subtypeContext);
check(subtype.wrap.hidden===true && subtype.select.value==='','種別 club で v-subtype-wrap が非表示になりません');
subtype.type.value='bar';
vm.runInNewContext(`${subtypeSource}\nupdateVenueSubtypeVisibility();`,subtypeContext);
check(subtype.wrap.hidden===false,'種別 bar で v-subtype-wrap が表示されません');

const sectionSource=js.match(/const VENUE_FORM_SPEC=\{[\s\S]*?sections:\[([\s\S]*?)\n  \],/)?.[1]||'';
const sectionIds=[...sectionSource.matchAll(/\{id:'([^']+)',title:'([^']+)',en:'([^']+)',open:(true|false)[\s\S]*?ids:\[([^\]]*)\]/g)]
  .map(m=>({id:m[1],title:m[2],en:m[3],open:m[4]==='true',ids:[...m[5].matchAll(/'([^']+)'/g)].map(x=>x[1])}));
const expectedSections=[
  ['venue-basics',['v-id','v-name','v-name_kana','v-type','v-subtype','v-capacity','v-genre','v-features'],true],
  ['venue-location',['v-city','v-area','v-address','v-address_en','v-access','v-access_en','v-lat','v-lng','v-map'],true],
  ['venue-photos',['v-image','v-imageUrl','v-imagePosition','v-gallery','v-gallery-2-path','v-gallery-2-url','v-gallery-2-position','v-gallery-3-path','v-gallery-3-url','v-gallery-3-position'],true],
  ['venue-description',['v-desc'],true], ['venue-links',['v-url','v-instagram'],true],
  ['venue-hours',['v-hours','v-hours_en','v-charge','v-charge_en'],false], ['venue-seo',[],false]
];
const expectedDisplayOrder={
  'venue-basics':['v-name','v-nameEn','v-id','v-name_kana','v-type','v-subtype','v-capacity','v-genre','v-features'],
  'venue-location':['v-city','v-area','v-address','v-address_en','v-access','v-access_en','v-lat','v-lng','v-map'],
  'venue-description':['v-desc','v-descEn']
};
check(sectionIds.length===expectedSections.length,'会場フォームの区切り数が7ではありません');
expectedSections.forEach(([id,fields,open],i)=>{
  const got=sectionIds[i];
  check(got?.id===id,`区切り ${i+1} の順序が不正です`);
  check(JSON.stringify(got?.ids||[])===JSON.stringify(fields),`${id} の所属 field id が不正です`);
  check(got?.open===open,`${id} の初期開閉状態が不正です`);
});
check(sectionSource.includes("title:'公開設定・SEO',en:'PUBLISHING & SEO'"),'7番目の区切り見出しが不正です');
for(const [section,fields] of Object.entries(expectedDisplayOrder)){
  const literal=`'${section}':${JSON.stringify(fields).replaceAll('"',"'")}`;
  check(js.includes(literal),`${section} の表示順固定配列が不正です`);
}
for(const [a,b,section] of [['v-address','v-address_en','venue-location'],['v-access','v-access_en','venue-location'],['v-hours','v-hours_en','venue-hours'],['v-charge','v-charge_en','venue-hours']]){
  const fields=sectionIds.find(s=>s.id===section)?.ids||[]; check(fields.indexOf(b)===fields.indexOf(a)+1,`${section} の ${a}/${b} が隣接していません`);
}

const build=js.slice(js.indexOf('function buildPublishingSection(section){'),js.indexOf('function updateCharCount'));
const labelHelpers=js.slice(js.indexOf('function cmsButtonLabel_'),js.indexOf('/* Static CMS controls'));
const buildContext={PUB_PREFIXES:{venue:'v',festival:'f',artist:'a',event:'e',article:'ar'}};
vm.runInNewContext(`${labelHelpers}\n${build}\n;globalThis.__venueMarkup=buildPublishingSection('venue');`,buildContext);
const venueMarkup=buildContext.__venueMarkup;
const dynamicIds=[...venueMarkup.matchAll(/<(?:input|select|textarea)\b[^>]*\bid="([^"]+)"/g)].map(m=>m[1]);
const expectedDynamic=['v-nameEn','v-descEn','v-metaDescription_en','v-status','v-featuredFlag','v-ogImage','v-metaDescription','v-tags-input','v-tags','v-editorNotes'];
check(expectedDynamic.every(id=>dynamicIds.includes(id)),'差し込み部品の input/select/textarea id が不足しています');
check(typeof venueMarkup==='string' && venueMarkup.includes('id="v-descEn"'),'差し込み関数の実行結果に v-descEn がありません');
check(typeof venueMarkup==='string' && venueMarkup.includes('id="v-metaDescription"') && venueMarkup.includes('id="v-metaDescription_en"'),'差し込み関数の実行結果に SEO 欄がありません');
check(venueMarkup.includes('venue-publishing-block') && venueMarkup.includes('data-cms-publishing="venue"'),'VENUE差し込みブロックに専用マーカーがありません');
check(build.includes("section === 'venue' ? '<div class=\"venue-dynamic-description\">'"),'desc_en の DESCRIPTION 差し込み先マーカーがありません');
check(build.includes('id="v-metaDescription_en"') && build.includes('id="${p}-metaDescription"'),'SEO 差し込み部品が失われています');
check(js.includes('const originalChildren=[...form.children]'),'会場フォーム直下の全子要素を走査していません');
check(js.includes("spec.movePlainClass") && js.includes("targetId=spec.movePlainTo"),'upload-fallback の PHOTOS 割り当てがありません');
check(js.includes("const childIds=[child.id,...[...child.querySelectorAll('[id]')].map(el=>el.id)]") && js.includes('childIds.find(id=>sectionForId.has(id))'),'子要素内の既知idをid文字列で割り当てていません');
check(js.includes("console.warn(`[CMS ${section} layout] 未割当の直下要素`"),'未割当の直下要素を警告していません');
check(js.includes('const descField=spec.descField') && js.includes("document.getElementById(prefix+'-desc')") && js.includes('if(descEn) descGroup?.after(descEn)'),'英語紹介文を DESCRIPTION の直後へ移す処理がありません');
check(/const seoGroups=publishSection\s*\?\s*\[\.\.\.publishSection\.querySelectorAll\('\.form-group'\)\]\s*:\s*\[\];/.test(js)
  && /seoGroups\.forEach\(group=>seo\?\.appendChild\(group\)\)/.test(js), 'SEO項目を SEO へ移す処理がありません');
check(js.includes('spec.statusSummaryId') && js.includes('updateFormStatusSummary(spec)'),'SEO summary に公開状態表示と更新処理がありません');
check(js.includes("if(descEn) descEn.classList.add('full')"),'英語紹介文が全幅になっていません');
check(!js.includes("form.querySelector(':scope > .form-group.full')"),'曖昧な full グループ選択が残っています');

const browser=await runCmsFormLayoutBrowser('venue');
if(browser.skipped){failures.push(`実描画検査を実行できません: ${browser.reason}`);}
else{
  const allowed=['venue-basics','venue-location','venue-photos','venue-description','venue-links','venue-hours','venue-seo','venue-btn-new'];
  check(JSON.stringify(browser.directChildren)===JSON.stringify(allowed),'実描画後のform直下に区切り・ボタン行以外が残っています');
  for(const [id,result] of Object.entries(browser.sections||{})) check(result.present&&result.missing.length===0,`実描画で${id}の所属idが不足: ${result.missing.join(',')}`);
  for(const [pair,ok] of Object.entries(browser.pairs||{})) check(ok,`実描画でペア順が不正: ${pair}`);
  check((browser.warnings||[]).length===0,`実描画で未割当warnが${browser.warnings.length}件あります`);
  check(browser.clubHidden===true&&browser.clubDisplay==='none','実描画でClub時のv-subtype-wrapが非表示になりません');
  check(browser.status.includes('Published'),'実描画で公開設定summaryに公開状態が出ていません');
}
if(failures.length){console.error('❌ CMS 会場フォームレイアウト検査'); failures.forEach(x=>console.error('  - '+x)); process.exit(1)}
console.log('✅ CMS 会場フォーム: 文字列検査＋実描画DOM検査を確認');
