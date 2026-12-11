#!/usr/bin/env node
/* CMSを実ブラウザで開き、年入力→作成→選択欄反映を確認する。 */
import {runCmsFormLayoutBrowser} from './check_cms_form_layout_browser.mjs';

const result=await runCmsFormLayoutBrowser('edition-add');
if(result.skipped){console.error(`❌ 実描画検査を実行できません: ${result.reason}`);process.exit(1)}
const failures=[];
if(!result.button) failures.push('過去回追加ボタンが表示されていません');
if(!result.input) failures.push('ボタン押下後のページ内入力行が表示されていません');
if(!result.created) failures.push('1997年の作成結果が選択欄に表示されていません');
if(!result.selected) failures.push('作成した1997年の回が選択状態になっていません');
if(!result.createdInputHidden) failures.push('作成成功後も年入力行が非表示になっていません');
if(!result.duplicateInputVisible || result.duplicateInputValue!=='1997') failures.push('重複年エラー時に年入力行または入力値が保持されていません');
if(failures.length){console.error('❌ CMS開催回追加の実描画検査');failures.forEach(x=>console.error('  - '+x));console.error(JSON.stringify(result));process.exit(1)}
console.log('✅ CMS開催回追加: 実ブラウザでボタン→入力→作成→選択を確認');
