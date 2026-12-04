#!/usr/bin/env node
/**
 * 速報下書きの文体ガイドが生成物・GASプロンプト・貼り付け忘れ検知に
 * 一貫して使われていることをNode上のvmで検証する。
 */

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const webGuidePath = path.join(root, 'docs/writing/Techno_Japan_Web_Style_Guide.md');
const japaneseGuidePath = path.join(root, 'docs/writing/Japanese_Writing_Guidelines.md');
const stylePath = path.join(root, 'scripts/gas-update/news-draft-style.gs');
const draftPath = path.join(root, 'scripts/gas-update/ai-news-draft.gs');
const expectedGuide = `${fs.readFileSync(webGuidePath, 'utf8').trim()}\n\n---\n\n${fs.readFileSync(japaneseGuidePath, 'utf8').trim()}`;
const styleSource = fs.readFileSync(stylePath, 'utf8');
const draftSource = fs.readFileSync(draftPath, 'utf8');

const failures = [];
function assert(condition, message) { if (!condition) failures.push(message); }

const generatedContext = {};
vm.createContext(generatedContext);
vm.runInContext(styleSource, generatedContext, { filename: stylePath });
assert(generatedContext.NEWS_DRAFT_STYLE_GUIDE === expectedGuide, 'news-draft-style.gs がガイドから生成した内容と一致しません');

function run({ includeStyle }) {
  const calls = [];
  const context = {
    console, JSON, Math, Date, String, Number, Boolean, Object, Array, RegExp, Error,
    ...(includeStyle ? { NEWS_DRAFT_STYLE_GUIDE: expectedGuide } : {}),
    callClaude_: (system, user, maxTokens) => {
      calls.push({ system, user, maxTokens });
      return { status: 'ok', text: JSON.stringify({
        title: 'Festival | Announcement', title_en: 'Festival | Announcement',
        excerpt: 'Excerpt', excerpt_en: 'Excerpt', body: '<p>Body</p>', body_en: '<p>Body</p>',
        facts: [], artists: [], warnings: [],
      }) };
    },
  };
  vm.createContext(context);
  vm.runInContext(draftSource, context, { filename: draftPath });
  const result = context.aiNewsDraft({
    festival: { id: 'test-festival', name: 'Test Festival' },
    kind: 'lineup',
    sources: [{ url: 'https://example.com/source', text: 'Test Festival announced the lineup.' }],
  });
  return { result, calls };
}

const withStyle = run({ includeStyle: true });
assert(withStyle.result.status === 'ok', `文体ガイドありの速報下書きが失敗しました: ${withStyle.result.message || withStyle.result.status}`);
assert(withStyle.calls.length === 1, `文体ガイドありで callClaude_ が ${withStyle.calls.length} 回呼ばれました`);
const system = withStyle.calls[0]?.system || '';
assert(system.includes('事実主義'), 'systemプロンプトにガイドの特徴的な見出し「事実主義」がありません');
assert(/出典本文に明記された事実だけを書く/.test(system), 'systemプロンプトに事実優先の文言がありません');
assert(/次のJSONだけを返す|JSONだけを返す/.test(system), 'systemプロンプトにJSON形式の指示がありません');
assert(system.includes('<style_guide>') && system.includes('</style_guide>'), 'systemプロンプトにstyle_guideタグがありません');
assert(system.endsWith('前置き、説明、Markdownコードフェンスを付けず、次のJSONだけを返す。\n{"title":"","title_en":"","excerpt":"","excerpt_en":"","body":"","body_en":"","facts":[{"field":"","value":"","quote":""}],"artists":[""],"warnings":[""]}'), 'systemプロンプト末尾が「次のJSONだけを返す」行→JSONテンプレートの順で終わっていません');

const withoutStyle = run({ includeStyle: false });
assert(withoutStyle.result.status === 'error' && withoutStyle.result.message === '文体ガイド（news-draft-style.gs）が GAS に入っていません', '文体ガイドなしのエラー文言が正しくありません');
assert(withoutStyle.calls.length === 0, '文体ガイドなしで callClaude_ が呼ばれました');

if (failures.length) {
  console.error(`❌ ${failures.length}件 失敗`);
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}
console.log('✅ 速報下書きの文体ガイド 検証通過');
