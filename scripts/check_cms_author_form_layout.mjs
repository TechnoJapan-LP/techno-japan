#!/usr/bin/env node
/* AUTHORSフォームの表示順・区切り・必須表示を守る回帰検査。 */
import fs from 'node:fs';
import {runCmsFormLayoutBrowser} from './check_cms_form_layout_browser.mjs';
const html=fs.readFileSync('LP/cms.html','utf8'), js=fs.readFileSync('LP/cms.js','utf8');
const failures=[], check=(ok,msg)=>{if(!ok) failures.push(msg)};
const form=html.match(/<div class="form-grid" id="form-author">([\s\S]*?)<div class="full btn-row" id="author-btn-new">/)?.[1]||'';
const ids=[...form.matchAll(/<(?:input|select|textarea)\b[^>]*\bid="([^"]+)"/g)].map(m=>m[1]);
check(JSON.stringify(ids)===JSON.stringify(['au-id','au-name','au-image','au-instagram','au-twitter','au-website','au-bio']),'書き手フォームの入力IDが変更されています');
const source=js.match(/const AUTHOR_FORM_SPEC=\{[\s\S]*?sections:\[([\s\S]*?)\n  \],/)?.[1]||'';
const sections=[...source.matchAll(/\{id:'([^']+)',title:'([^']+)',en:'([^']+)',open:(true|false)[^\n]*ids:\[([^\]]*)\]/g)].map(m=>({id:m[1],ids:[...m[5].matchAll(/'([^']+)'/g)].map(x=>x[1]),open:m[4]==='true'}));
const expected=[['author-basics',['au-name','au-id'],true],['author-photo',['au-image'],true],['author-bio',['au-bio'],true],['author-links',['au-instagram','au-twitter','au-website'],true]];
check(sections.length===4,'書き手フォームの区切り数が4ではありません'); expected.forEach(([id,fields,open],i)=>{const got=sections[i];check(got?.id===id,`区切り ${i+1} の順序が不正です`);check(JSON.stringify(got?.ids||[])===JSON.stringify(fields),`${id} の所属が不正です`);check(got?.open===open,`${id} の開閉状態が不正です`)});
for(const id of ['au-name','au-id']) check(js.includes(`'${id}':`)&&js.includes("'required'"),`${id} の必須設定がありません`);
check(js.includes("organizeForm('author', AUTHOR_FORM_SPEC)"),'書き手フォームの整理呼び出しがありません');
const browser=await runCmsFormLayoutBrowser('author');
if(browser.skipped) failures.push(`実描画検査を実行できません: ${browser.reason}`); else { check(JSON.stringify(browser.directChildren)===JSON.stringify(['author-basics','author-photo','author-bio','author-links','author-btn-new']),'実描画後の直下構造が不正です'); for(const [id,result] of Object.entries(browser.sections||{})) check(result.present&&result.missing.length===0,`実描画で${id}の所属が不足: ${result.missing.join(',')}`); for(const [pair,ok] of Object.entries(browser.pairs||{})) check(ok,`実描画で順序が不正: ${pair}`); check((browser.warnings||[]).length===0,'実描画で未割当warnがあります'); check(browser.validationOpensBasics===true,'エラー時にBASICSが開きません'); }
if(failures.length){console.error('❌ CMS 書き手フォームレイアウト検査'); failures.forEach(x=>console.error('  - '+x)); process.exit(1)} console.log('✅ CMS 書き手フォーム: 文字列検査＋実描画DOM検査を確認');
