#!/usr/bin/env node
/*
 * 2026-09-11、build-detail-pages.mjs で lineupsByEdition への行登録が
 * 2箇所に存在し、全フェスのLINEUPが2重表示になる事故が起きた（修正済み）。
 * 既存の回帰しきい値は増加を検知しなかったため、この検査では表示数と
 * データソースの行数を厳密に一致させる。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const lineupDataPath = path.join(root, 'LP/data/lineups.json');
const lineupData = JSON.parse(fs.readFileSync(lineupDataPath, 'utf8'));
const sourceItems = Array.isArray(lineupData.items) ? lineupData.items : [];
const editionData = JSON.parse(fs.readFileSync(path.join(root, 'LP/data/editions.json'), 'utf8'));
const editionToFestival = new Map((editionData.items || []).map((ed) => [String(ed.EDITION_ID), String(ed.FESTIVAL_ID)]));

const sourceCounts = new Map();
for (const row of sourceItems) {
  const editionId = String(row?.EDITION_ID || '').trim();
  if (!editionId) continue;
  sourceCounts.set(editionId, (sourceCounts.get(editionId) || 0) + 1);
}

// LINEUP パネルにはグループごとの section が入る。改行や字下げに頼らず、
// パネル自身の閉じタグまでを取り出し、後続の過去回を含めない。
function lineupPanelBody(html, openingTag) {
  const rest = html.slice(openingTag.index + openingTag[0].length);
  let depth = 1;
  for (const tag of rest.matchAll(/<\/?section\b[^>]*>/gi)) {
    depth += tag[0].startsWith('</') ? -1 : 1;
    if (depth === 0) return rest.slice(0, tag.index);
  }
  throw new Error(`LINEUPパネルの閉じタグがありません: ${openingTag[0]}`);
}

function renderedCounts(directory) {
  const counts = new Map();
  const files = fs.readdirSync(directory).filter((file) => file.endsWith('.html'));

  for (const file of files) {
    const html = fs.readFileSync(path.join(directory, file), 'utf8');
    const festivalId = file.slice(0, -'.html'.length);
    const sections = html.matchAll(
      /<section\b[^>]*\bclass\s*=\s*["'][^"']*\bedition-lineup\b[^"']*["'][^>]*>([\s\S]*?)<\/section>/gi,
    );

    for (const match of sections) {
      const sectionBody = match[1];
      const editionId = match[0].match(/\bdata-edition-id\s*=\s*["']([^"']+)["']/i)?.[1]
        || `${festivalId}-${sectionBody.match(/<h3\b[^>]*>\s*(\d{4})\s*<\/h3>/i)?.[1] || ''}`;
      if (!editionId || editionId.endsWith('-')) continue;
      const displayedCount = (sectionBody.match(/\bdata-lineup-slot\b/g) || []).length;
      counts.set(editionId, (counts.get(editionId) || 0) + displayedCount);
    }

    const currentSections = html.matchAll(
      /<section\b[^>]*\sdata-festival-panel\s*=\s*["']lineup["'][^>]*>/gi,
    );
    for (const match of currentSections) {
      const editionId = match[0].match(/\sdata-edition-id\s*=\s*["']([^"']+)["']/i)?.[1];
      if (!editionId) continue; // 通常表示は上の edition-lineup で検査済み。
      const body = lineupPanelBody(html, match);
      if (!/<section\b[^>]*\sdata-lineup-group(?=[\s=>])/i.test(body)) continue;
      // slotHtml は共演も含めて1行1要素。別タブの gridSlotHtml はこの属性を外す。
      const displayedCount = (body.match(/<(?:a|span)\b[^>]*\sdata-lineup-slot(?=[\s=>])/gi) || []).length;
      counts.set(editionId, (counts.get(editionId) || 0) + displayedCount);
    }
  }

  return counts;
}

const languages = [
  { label: 'JA', directory: path.join(root, 'LP/festivals') },
  { label: 'EN', directory: path.join(root, 'LP/en/festivals') },
];
const renderedByLanguage = languages.map(({ directory }) => renderedCounts(directory));
const mismatches = [];
let verifiedIds = 0;

for (const editionId of [...sourceCounts.keys()].sort()) {
  const sourceCount = sourceCounts.get(editionId);
  const hasAllLanguageSections = renderedByLanguage.every((counts) => counts.has(editionId));
  if (hasAllLanguageSections) verifiedIds += 1;

  for (let index = 0; index < languages.length; index += 1) {
    const displayedCount = renderedByLanguage[index].get(editionId) || 0;
    if (displayedCount !== sourceCount) {
      mismatches.push(
        `${languages[index].label} ${editionId}: ソース${sourceCount}行 / 表示${displayedCount}件`,
      );
    }
  }
}

if (verifiedIds === 0) {
  console.error('LINEUP表示数の検証対象0件');
  for (const mismatch of mismatches) console.error(`- ${mismatch}`);
  process.exit(1);
}

if (mismatches.length > 0) {
  console.error(`LINEUP表示数の不一致 ${mismatches.length}件`);
  for (const mismatch of mismatches) console.error(`- ${mismatch}`);
  process.exit(1);
}

console.log(`LINEUP表示数の一致 ${verifiedIds}件（JA/EN）`);

const compositeRows = sourceItems.filter((row) => Array.isArray(row.ACT_PARTS) && row.ACT_PARTS.length > 1);
const compositeErrors = [];
for (const row of compositeRows) {
  const festivalId = editionToFestival.get(String(row.EDITION_ID || ''));
  const parts = row.ACT_PARTS.filter((part) => part && part.id).map((part) => String(part.id));
  const festivalPath = path.join(root, 'LP/festivals', `${festivalId}.html`);
  if (!festivalId || !fs.existsSync(festivalPath)) continue;
  const festivalHtml = fs.readFileSync(festivalPath, 'utf8');
  for (const id of parts) {
    if (!festivalHtml.includes(`data-lineup-artist="${id}"`)) compositeErrors.push(`${row.EDITION_ID}: festival link ${id}`);
    const artistPath = path.join(root, 'LP/artists', `${id}.html`);
    const artistHtml = fs.existsSync(artistPath) ? fs.readFileSync(artistPath, 'utf8') : '';
    const appearanceEditionIds = [...artistHtml.matchAll(/\bdata-edition-id\s*=\s*["']([^"']*)["']/gi)]
      .flatMap((match) => match[1].split(',').map((value) => value.trim()).filter(Boolean));
    if (!appearanceEditionIds.includes(String(row.EDITION_ID))) compositeErrors.push(`${row.EDITION_ID}: appearance ${id}`);
    if (!festivalHtml.includes(`artists/${id}.html`) || !festivalHtml.includes('"performer"')) compositeErrors.push(`${row.EDITION_ID}: JSON-LD performer ${id}`);
  }
}
if (compositeErrors.length) {
  console.error(`ACT_PARTS描画の不一致 ${compositeErrors.length}件`);
  for (const error of compositeErrors) console.error(`- ${error}`);
  process.exit(1);
}
console.log(`ACT_PARTS描画の検証 ${compositeRows.length}行`);
