#!/usr/bin/env node
/**
 * 速報下書き用の文体ガイドを、GASへ貼り付け可能なJavaScriptとして生成する。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const webGuidePath = path.join(root, 'docs/writing/Techno_Japan_Web_Style_Guide.md');
const japaneseGuidePath = path.join(root, 'docs/writing/Japanese_Writing_Guidelines.md');
const outputPath = path.join(root, 'scripts/gas-update/news-draft-style.gs');
const webGuide = fs.readFileSync(webGuidePath, 'utf8').trim();
const japaneseGuide = fs.readFileSync(japaneseGuidePath, 'utf8').trim();
const guide = `${webGuide}\n\n---\n\n${japaneseGuide}`;
const header = [
  '// 自動生成。手で直さない。',
  '// 元: docs/writing/Techno_Japan_Web_Style_Guide.md / docs/writing/Japanese_Writing_Guidelines.md',
  '// 再生成: node scripts/build-news-draft-style.mjs',
].join('\n');

fs.writeFileSync(outputPath, `${header}\nvar NEWS_DRAFT_STYLE_GUIDE = ${JSON.stringify(guide)};\n`);
console.log(`生成しました: ${path.relative(root, outputPath)}`);
