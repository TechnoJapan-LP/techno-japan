import fs from 'node:fs';
import assert from 'node:assert/strict';

const js=fs.readFileSync('LP/cms.js','utf8');
const html=fs.readFileSync('LP/cms.html','utf8');
const css=fs.readFileSync('LP/cms.css','utf8');
for(const text of ['cms-login','userName','localStorage.setItem(\'cms_user\'','cms_users_list','cms_users_save','cms_users_disable','__expect','__force','saveEditConflictBackup_','readEditConflictBackup_','restoreEditConflictBackup_']) assert.ok(js.includes(text),`CMSメンバー実装がありません: ${text}`);
for(const text of ['cms-login','cms-members-panel','btn-cms-members','パスワード（8文字以上）']) assert.ok(html.includes(text),`CMSメンバーUIがありません: ${text}`);
assert.ok(!/prompt\(/.test(js.slice(0,2200)),'ログイン処理に prompt が残っています');
assert.ok(css.includes('.cms-login-overlay')&&css.includes('.cms-members-overlay'),'ログイン／メンバーパネルのレスポンシブCSSがありません');
assert.ok(/textContent=u\.name/.test(js),'メンバー名をtextContentで描画していません');
assert.ok(js.includes("lastEditedAt:latest.lastEditedAt??''"),'空のlatest.lastEditedAtがstateへフォールバックしていません');
assert.ok(/Object\.keys\(fields\).*startsWith\('__'\)/s.test(js),'楽観的更新から内部キーを除外していません');
assert.ok(/savedPayload\s*=\s*d\.lastEditedAt===undefined\s*\?\s*payload/.test(js),'サーバー時刻で保存マーカーを更新していません');
console.log('✅ CMS メンバーUI・ログイン・競合payloadの静的probe（実ブラウザ操作は環境依存）');
