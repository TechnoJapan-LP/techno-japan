#!/usr/bin/env node
/* ARTISTSフォームの表示順・区切り・差し込み先を、field idと保存処理を変えずに守る回帰検査。 */
import fs from 'node:fs';
import vm from 'node:vm';
import {runCmsFormLayoutBrowser} from './check_cms_form_layout_browser.mjs';

const html=fs.readFileSync('LP/cms.html','utf8');
const js=fs.readFileSync('LP/cms.js','utf8');
const css=fs.readFileSync('LP/cms.css','utf8');
const failures=[]; const check=(ok,msg)=>{if(!ok) failures.push(msg)};
const form=html.match(/<div class="form-grid" id="form-artist">([\s\S]*?)<div class="full btn-row" id="artist-btn-new">/)?.[1]||'';
const ids=[...form.matchAll(/<(?:input|select|textarea)\b[^>]*\bid="([^"]+)"/g)].map(m=>m[1]);
const expectedIds=['a-id','a-name','a-city','a-country','a-genre','a-venueIds-search','a-venueIds','a-image','a-imageUrl','a-imagePosition','a-instagram','a-soundcloud','a-bandcamp','a-website','a-bookingAgency','a-bookingUrl','a-bookingTerritory','a-bookingAsiaAgency','a-bookingAsiaUrl','a-bookingAsiaTerritory','a-bookingChecked','a-bio'];
check(JSON.stringify(ids)===JSON.stringify(expectedIds),'アーティストフォームの input/select/textarea id 集合が変更されています');
check(/\.cms-form-section\{/.test(css)&&/\.cms-section-grid\{/.test(css),'汎用区切りCSSがありません');
const sectionSource=js.match(/const ARTIST_FORM_SPEC=\{[\s\S]*?sections:\[([\s\S]*?)\n  \],/)?.[1]||'';
const sections=[...sectionSource.matchAll(/\{id:'([^']+)',title:'([^']+)',en:'([^']+)',open:(true|false)[^\n]*ids:\[([^\]]*)\]/g)].map(m=>({id:m[1],title:m[2],en:m[3],open:m[4]==='true',ids:[...m[5].matchAll(/'([^']+)'/g)].map(x=>x[1])}));
const expectedSections=[
  ['artist-basics',['a-name','a-nameEn','a-id','a-genre'],true], ['artist-base',['a-city','a-country','a-venueIds-picker'],true],
  ['artist-photo',['a-image','a-imageUrl','a-imagePosition'],true], ['artist-bio',['a-bio','a-bioEn'],true],
  ['artist-links',['a-instagram','a-soundcloud','a-bandcamp','a-website'],true], ['artist-booking',['a-bookingAgency','a-bookingUrl','a-bookingTerritory','a-bookingAsiaAgency','a-bookingAsiaUrl','a-bookingAsiaTerritory','a-bookingChecked'],false], ['artist-seo',[],false]
];
check(sections.length===expectedSections.length,'アーティストフォームの区切り数が6ではありません');
expectedSections.forEach(([id,fields,open],i)=>{const got=sections[i];check(got?.id===id,`区切り ${i+1} の順序が不正です`);check(JSON.stringify(got?.ids||[])===JSON.stringify(fields),`${id} の所属 field id が不正です`);check(got?.open===open,`${id} の初期開閉状態が不正です`);});
check(sectionSource.includes("title:'公開設定・SEO',en:'PUBLISHING & SEO'"),'公開設定・SEOの見出しが不正です');
for(const [section,fields] of Object.entries({'artist-basics':['a-name','a-nameEn','a-id','a-genre'],'artist-base':['a-city','a-country','a-venueIds-picker'],'artist-photo':['a-image','a-imageUrl','a-imagePosition'],'artist-bio':['a-bio','a-bioEn'],'artist-links':['a-instagram','a-soundcloud','a-bandcamp','a-website']})) check(js.includes(`'${section}':${JSON.stringify(fields).replaceAll('"',"'")}`),`${section} の表示順固定配列が不正です`);
const build=js.slice(js.indexOf('function buildPublishingSection(section){'),js.indexOf('function updateCharCount'));
const labelHelpers=js.slice(js.indexOf('function cmsButtonLabel_'),js.indexOf('/* Static CMS controls'));
const ctx={PUB_PREFIXES:{venue:'v',festival:'f',artist:'a',event:'e',article:'ar'}};
vm.runInNewContext(`${labelHelpers}\n${build}\n;globalThis.__artistMarkup=buildPublishingSection('artist');`,ctx);
const markup=ctx.__artistMarkup; const dynamicIds=[...markup.matchAll(/<(?:input|select|textarea)\b[^>]*\bid="([^"]+)"/g)].map(m=>m[1]);
for(const id of ['a-nameEn','a-bioEn','a-status','a-featuredFlag','a-ogImage','a-metaDescription','a-tags-input','a-tags','a-editorNotes']) check(dynamicIds.includes(id),`差し込み部品 ${id} がありません`);
check(markup.includes('data-cms-publishing="artist"')&&markup.includes('cms-publishing-block'),'アーティスト差し込みブロックの共通マーカーがありません');
check(js.includes("organizeForm('artist', ARTIST_FORM_SPEC)"),'アーティストフォームの整理呼び出しがありません');
check(js.includes("if(section==='artist')"),'アーティストの差し込み分配処理がありません');
const browser=await runCmsFormLayoutBrowser('artist');
if(browser.skipped) failures.push(`実描画検査を実行できません: ${browser.reason}`);
else{
  check(JSON.stringify(browser.directChildren)===JSON.stringify(['artist-basics','artist-base','artist-photo','artist-bio','artist-links','artist-booking','artist-seo','artist-btn-new']),'実描画後のform直下に区切り・ボタン行以外が残っています');
  for(const [id,result] of Object.entries(browser.sections||{})) check(result.present&&result.missing.length===0,`実描画で${id}の所属idが不足: ${result.missing.join(',')}`);
  for(const [pair,ok] of Object.entries(browser.pairs||{})) check(ok,`実描画でペア順が不正: ${pair}`);
  check((browser.warnings||[]).length===0,`実描画で未割当warnが${browser.warnings.length}件あります`);
  check(browser.status.includes('Published'),'実描画で公開設定summaryに公開状態が出ていません');
  check(browser.validationOpensBasics===true,'閉じた区切り内の入力エラー時にBASICSが開きません');
}
if(failures.length){console.error('❌ CMS アーティストフォームレイアウト検査');failures.forEach(x=>console.error('  - '+x));process.exit(1)}
console.log('✅ CMS アーティストフォーム: 文字列検査＋実描画DOM検査を確認');
