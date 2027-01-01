#!/usr/bin/env node
/* ARTICLESフォームの表示順・区切り・差し込み先を、field idと保存処理を変えずに守る回帰検査。 */
import fs from 'node:fs';
import vm from 'node:vm';
import {runCmsFormLayoutBrowser} from './check_cms_form_layout_browser.mjs';

const html=fs.readFileSync('LP/cms.html','utf8');
const js=fs.readFileSync('LP/cms.js','utf8');
const css=fs.readFileSync('LP/cms.css','utf8');
const failures=[]; const check=(ok,msg)=>{if(!ok) failures.push(msg)};
const form=html.match(/<div class="form-grid" id="form-article">([\s\S]*?)<div class="full btn-row" id="article-btn-new">/)?.[1]||'';
const ids=[...form.matchAll(/<(?:input|select|textarea)\b[^>]*\bid="([^"]+)"/g)].map(m=>m[1]);
const expectedIds=['news-flash-kind','news-flash-urls','news-flash-source','news-flash-image-label','ar-id','ar-title','ar-category','ar-date','ar-updatedAt','ar-author','ar-image','ar-imageUrl','ar-cardRatio','ar-heroRatio','ar-readTime','ar-views','ar-featured','ar-status','ar-tags','ar-festivalId-search','ar-festivalId','ar-festivalRole','ar-artistIds-search','ar-artistIds','ar-artistIds-bulk-input','ar-venueIds-search','ar-venueIds','ar-excerpt','ar-title_en','ar-excerpt_en','ar-body_en','ar-image-layout','ar-image-crop','ar-image-zoom','ar-image-x','ar-image-y','ar-image-alt','ar-body-source','ar-body','instagram-caption'];
check(JSON.stringify(ids)===JSON.stringify(expectedIds),'記事フォームの input/select/textarea id 集合が変更されています');
check(/\.cms-form-section\{/.test(css)&&/\.cms-section-grid\{/.test(css),'汎用区切りCSSがありません');

const sectionSource=js.match(/const ARTICLE_FORM_SPEC=\{[\s\S]*?sections:\[([\s\S]*?)\n  \],/)?.[1]||'';
const sections=[...sectionSource.matchAll(/\{id:'([^']+)',title:'([^']+)',en:'([^']+)',open:(true|false)(?:,\s*note:'([^']+)')?,ids:\[([^\]]*)\]/g)]
  .map(m=>({id:m[1],title:m[2],en:m[3],open:m[4]==='true',note:m[5]||'',ids:[...m[6].matchAll(/'([^']+)'/g)].map(x=>x[1])}));
const expectedSections=[
  ['article-quick-news',['news-flash-panel-wrap'],false,''],
  ['article-basics',['ar-title','ar-id','ar-category','ar-date','ar-author','ar-authorId','ar-updatedAt'],true,''],
  ['article-content',['ar-excerpt','ar-editor-wrap','ar-body-editor','ar-body-source','ar-body'],true,''],
  ['article-english',['ar-title_en','ar-excerpt_en','ar-body_en'],false,'/en/ ページ用。空欄なら日本語を表示'],
  ['article-photo',['ar-image','ar-imageUrl','ar-cardRatio','ar-heroRatio'],true,''],
  ['article-related',['ar-festivalId-picker','ar-artistIds-picker','ar-venueIds-picker','ar-tags'],true,''],
  ['article-publishing',['ar-status','ar-featured','ar-publishAt','ar-readTime','ar-views'],true,''],
  ['article-seo',[],false,''], ['article-instagram',['instagram-tools'],false,'']
];
check(sections.length===expectedSections.length,'記事フォームの区切り数が9ではありません');
expectedSections.forEach(([id,fields,open,note],i)=>{
  const got=sections[i]; check(got?.id===id,`区切り ${i+1} の順序が不正です`);
  check(JSON.stringify(got?.ids||[])===JSON.stringify(fields),`${id} の所属 field id が不正です`);
  check(got?.open===open,`${id} の初期開閉状態が不正です`); if(note) check(got?.note===note,`${id} の注記が不正です`);
});
check(sectionSource.includes("title:'公開設定',en:'PUBLISHING'"),'公開設定の見出しが不正です');
check(js.includes("organizeForm('article', ARTICLE_FORM_SPEC)"),'記事フォームの整理呼び出しがありません');
check(js.includes("statusSummarySectionId:'article-publishing'"),'記事の公開状態summary位置がありません');
check(js.includes("if(section==='article')")&&js.includes("querySelector('#ar-authorId')")&&js.includes("querySelector('#ar-publishAt')"),'記事の差し込み欄分配処理がありません');
check(js.includes('seoGroups.filter(group=>group!==authorId && group!==publishAt)'),'記事の登録者・予約公開欄がSEOへ戻らない除外処理がありません');
check(js.includes("function organizeArticleForm()"),'記事フォーム整理関数がありません');

const build=js.slice(js.indexOf('function buildPublishingSection(section){'),js.indexOf('function updateCharCount'));
const labelHelpers=js.slice(js.indexOf('function cmsButtonLabel_'),js.indexOf('/* Static CMS controls'));
const ctx={PUB_PREFIXES:{venue:'v',festival:'f',artist:'a',event:'e',article:'ar'}};
vm.runInNewContext(`${labelHelpers}\n${build}\n;globalThis.__articleMarkup=buildPublishingSection('article');`,ctx);
const markup=ctx.__articleMarkup;
const dynamicIds=[...markup.matchAll(/<(?:input|select|textarea)\b[^>]*\bid="([^"]+)"/g)].map(m=>m[1]);
for(const id of ['ar-authorId','ar-publishAt','ar-ogImage','ar-metaDescription','ar-editorNotes']) check(dynamicIds.includes(id),`差し込み部品 ${id} がありません`);
check(markup.includes('data-cms-publishing="article"')&&markup.includes('cms-publishing-block'),'記事差し込みブロックの共通マーカーがありません');
check(markup.includes('class="form-group full"><label>予約公開'),'予約公開欄が全幅ではありません');
check(!markup.includes('公開状態（Status）とタグは'),'移動後の公開設定とタグに関する古いhintが残っています');

const browser=await runCmsFormLayoutBrowser('article');
if(browser.skipped) failures.push(`実描画検査を実行できません: ${browser.reason}`);
else{
  const allowed=['article-quick-news','article-basics','article-content','article-english','article-photo','article-related','article-publishing','article-seo','article-instagram','article-btn-new'];
  check(JSON.stringify(browser.directChildren)===JSON.stringify(allowed),'実描画後のform直下に区切り・ボタン行以外が残っています');
  for(const [id,result] of Object.entries(browser.sections||{})) check(result.present&&result.missing.length===0,`実描画で${id}の所属idが不足: ${result.missing.join(',')}`);
  for(const [pair,ok] of Object.entries(browser.pairs||{})) check(ok,`実描画でペア順が不正: ${pair}`);
  check((browser.warnings||[]).length===0,`実描画で未割当warnが${browser.warnings.length}件あります`);
  check(browser.status.includes('Published'),'実描画で公開設定summaryに公開状態が出ていません');
  check(browser.validationOpensBasics===true,'閉じた区切り内の入力エラー時にBASICSが開きません');
  check(browser.editorRendered===true,'本文エディタが実描画されていません');
  check(browser.editorBodySynced===true,'本文エディタの入力が#ar-bodyへ反映されていません');
  check(browser.scheduledHintCount===1&&browser.scheduledHintInPublishAt===true,'予約公開の説明が1つだけでPublish Atの下にありません');
  check(browser.readViewsSameTop===true,'読了時間と閲覧数が同じ行にありません');
}
if(failures.length){console.error('❌ CMS 記事フォームレイアウト検査');failures.forEach(x=>console.error('  - '+x));process.exit(1)}
console.log('✅ CMS 記事フォーム: 文字列検査＋実描画DOM検査を確認');
