#!/usr/bin/env node
/* EVENTSフォームの表示順・区切り・公開設定差し込みを守る回帰検査。 */
import fs from 'node:fs';
import vm from 'node:vm';
import {runCmsFormLayoutBrowser} from './check_cms_form_layout_browser.mjs';

const html=fs.readFileSync('LP/cms.html','utf8'), js=fs.readFileSync('LP/cms.js','utf8');
const failures=[], check=(ok,msg)=>{if(!ok) failures.push(msg)};
const form=html.match(/<div class="form-grid" id="form-event">([\s\S]*?)<div class="full btn-row" id="event-btn-new">/)?.[1]||'';
const ids=[...form.matchAll(/<(?:input|select|textarea)\b[^>]*\bid="([^"]+)"/g)].map(m=>m[1]);
check(JSON.stringify(ids)===JSON.stringify(['e-name','e-date','e-venue','e-city','e-time','e-link','e-desc','e-lineupInput']),'イベントフォームの入力IDが変更されています');
const source=js.match(/const EVENT_FORM_SPEC=\{[\s\S]*?sections:\[([\s\S]*?)\n  \],/)?.[1]||'';
const sections=[...source.matchAll(/\{id:'([^']+)',title:'([^']+)',en:'([^']+)',open:(true|false)[^\n]*ids:\[([^\]]*)\]/g)].map(m=>({id:m[1],ids:[...m[5].matchAll(/'([^']+)'/g)].map(x=>x[1]),open:m[4]==='true'}));
const expected=[['event-basics',['e-name','e-nameEn','e-date','e-time'],true],['event-venue',['e-venue','e-city'],true],['event-lineup',['e-lineupInput','e-autocomplete','e-lineupTags'],true],['event-description',['e-desc','e-descEn'],true],['event-links',['e-link'],true],['event-seo',[],false]];
check(sections.length===6,'イベントフォームの区切り数が6ではありません'); expected.forEach(([id,fields,open],i)=>{const got=sections[i];check(got?.id===id,`区切り ${i+1} の順序が不正です`);check(JSON.stringify(got?.ids||[])===JSON.stringify(fields),`${id} の所属が不正です`);check(got?.open===open,`${id} の開閉状態が不正です`)});
check(source.includes("title:'公開設定・SEO',en:'PUBLISHING & SEO'"),'公開設定・SEO見出しがありません');
const build=js.slice(js.indexOf('function buildPublishingSection(section){'),js.indexOf('function updateCharCount'));
const labelHelpers=js.slice(js.indexOf('function cmsButtonLabel_'),js.indexOf('/* Static CMS controls'));
const ctx={PUB_PREFIXES:{venue:'v',festival:'f',artist:'a',event:'e',article:'ar'}}; vm.runInNewContext(`${labelHelpers}\n${build}\n;globalThis.markup=buildPublishingSection('event');`,ctx);
const dynamicIds=[...ctx.markup.matchAll(/<(?:input|select|textarea)\b[^>]*\bid="([^"]+)"/g)].map(m=>m[1]);
for(const id of ['e-nameEn','e-descEn','e-status','e-featuredFlag','e-tags-input','e-tags','e-ogImage','e-metaDescription','e-editorNotes']) check(dynamicIds.includes(id),`差し込み部品 ${id} がありません`);
check(js.includes("organizeForm('event', EVENT_FORM_SPEC)"),'イベントフォームの整理呼び出しがありません');
const browser=await runCmsFormLayoutBrowser('event');
if(browser.skipped) failures.push(`実描画検査を実行できません: ${browser.reason}`); else { check(JSON.stringify(browser.directChildren)===JSON.stringify(['event-basics','event-venue','event-lineup','event-description','event-links','event-seo','event-btn-new']),'実描画後の直下構造が不正です'); for(const [id,result] of Object.entries(browser.sections||{})) check(result.present&&result.missing.length===0,`実描画で${id}の所属が不足: ${result.missing.join(',')}`); for(const [pair,ok] of Object.entries(browser.pairs||{})) check(ok,`実描画で順序が不正: ${pair}`); check((browser.warnings||[]).length===0,`実描画で未割当warnがあります`); check(browser.status.includes('Published'),'実描画で公開状態summaryがありません'); check(browser.validationOpensBasics===true,'エラー時にBASICSが開きません'); }
if(failures.length){console.error('❌ CMS イベントフォームレイアウト検査'); failures.forEach(x=>console.error('  - '+x)); process.exit(1)} console.log('✅ CMS イベントフォーム: 文字列検査＋実描画DOM検査を確認');
