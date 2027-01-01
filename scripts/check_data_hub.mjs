#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { buildNow, isArticleLive } from './article-visibility.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataPath = path.join(root, 'LP', 'data.js');
const hubPath = path.join(root, 'LP', 'data-hub.js');

const REQUIRED = {
  FESTIVALS: ['id', 'name', 'name_en', 'date', 'city', 'image', 'imagePosition', 'genre',
    'location', 'location_ja', 'name_ja', 'type', 'venue', 'venue_en', 'lineup', 'status', 'featured', 'area', 'country'],
  ARTISTS: ['id', 'name', 'name_en', 'city', 'country', 'genre', 'image', 'imagePosition'],
  VENUES: ['id', 'name', 'name_en', 'city', 'area', 'genre', 'image', 'imagePosition', 'type',
    'subtype', 'name_kana', 'access', 'access_en', 'features', 'lat', 'lng', 'desc', 'desc_en', 'status'],
  ARTICLES: ['id', 'title', 'title_en', 'excerpt', 'excerpt_en', 'image', 'imagePosition',
    'date', 'category', 'readTime', 'tags', 'views', 'status', 'featured', 'festivalId', 'festivalRole'],
};
const EXCLUDED = {
  FESTIVALS: ['desc', 'desc_en', 'editions', 'sound'],
  VENUES: ['gallery', 'hours', 'hours_en', 'charge', 'charge_en', 'galleryPosition'],
  ARTICLES: ['body', 'body_en'],
  ARTISTS: ['bookingAgency', 'bookingUrl', 'bookingTerritory', 'bookingAsiaAgency', 'bookingAsiaUrl', 'bookingAsiaTerritory', 'bookingChecked'],
};
const DATASETS = ['FESTIVALS', 'ARTISTS', 'VENUES', 'ARTICLES', 'EVENTS'];

const fail = (message) => { throw new Error(message); };
const read = (file) => fs.readFileSync(file, 'utf8');
const evaluate = (source, label) => {
  try {
    const context = {};
    vm.createContext(context);
    new vm.Script(`${source}\n;globalThis.__data = {FESTIVALS, ARTISTS, VENUES, ARTICLES, EVENTS};`).runInContext(context);
    return context.__data;
  } catch (error) {
    fail(`${label} を評価できません: ${error.message}`);
  }
};
const hasValue = (value) => value !== undefined && value !== null && value !== '';
const ids = (rows, name) => rows.map((row, index) => {
  if (!row || !hasValue(row.id)) fail(`${name}[${index}] に id がありません`);
  return row.id;
});

if (!fs.existsSync(hubPath)) fail('LP/data-hub.js がありません');
const data = evaluate(read(dataPath), 'LP/data.js');
const hub = evaluate(read(hubPath), 'LP/data-hub.js');
const now = buildNow();
console.log('✅ data-hub.js は vm で評価できます');

// build-detail-pages.mjs の保険生成と同じ規約で、data.js から期待値を組み立てる。
// 実ファイルを退避・復元するテストではなく、生成関数の入力と出力の対応を検証する。
const expectedHub = {};
for (const name of DATASETS) {
    const sourceRows = name === 'ARTICLES' ? (data[name] || []).filter((row) => isArticleLive(row, now)) : (data[name] || []);
    expectedHub[name] = sourceRows.map((row) => Object.fromEntries(Object.entries(row).filter(([key]) => {
    if (name === 'ARTICLES') return key !== 'body' && key !== 'body_en';
    if (name === 'FESTIVALS') return key !== 'desc' && key !== 'desc_en' && key !== 'editions' && key !== 'sound';
    if (name === 'VENUES') return !['gallery', 'hours', 'hours_en', 'charge', 'charge_en', 'galleryPosition'].includes(key);
    if (name === 'ARTISTS') return !['bookingAgency', 'bookingUrl', 'bookingTerritory', 'bookingAsiaAgency', 'bookingAsiaUrl', 'bookingAsiaTerritory', 'bookingChecked'].includes(key);
    return true;
  })));
}
if (JSON.stringify(expectedHub) !== JSON.stringify(hub)) {
  fail('data.js から保険生成した期待値と data-hub.js の内容が一致しません');
}
const buildSource = read(path.join(root, 'scripts', 'build-detail-pages.mjs'));
if (!buildSource.includes('function buildHubDataJs(data)') || !buildSource.includes('writeHubDataJs(data)')) {
  fail('build-detail-pages.mjs に data-hub.js の保険生成経路がありません');
}
const cmsSource = read(path.join(root, 'LP', 'cms.js'));
const extractQuotedKeys = (source, pattern, label) => {
  const match = source.match(pattern);
  if (!match) fail(`${label} の VENUES 除外リストを取得できません`);
  return [...match[1].matchAll(/'([^']+)'/g)].map(([, key]) => key);
};
const checkVenueOmit = EXCLUDED.VENUES;
const buildVenueOmit = extractQuotedKeys(
  buildSource,
  /if \(name === 'VENUES'\) return !\[([^\]]+)\]\.includes\(key\)/,
  'build-detail-pages.mjs',
);
const cmsVenueOmit = extractQuotedKeys(
  cmsSource,
  /VENUES: omit\(d\.VENUES, \[([^\]]+)\]\)/,
  'cms.js',
);
if (JSON.stringify(checkVenueOmit) !== JSON.stringify(buildVenueOmit)
  || JSON.stringify(checkVenueOmit) !== JSON.stringify(cmsVenueOmit)) {
  fail(`VENUES の data-hub 除外リストが不一致です\n  check_data_hub: ${JSON.stringify(checkVenueOmit)}\n  build-detail-pages: ${JSON.stringify(buildVenueOmit)}\n  cms.js: ${JSON.stringify(cmsVenueOmit)}`);
}
console.log(`✅ VENUES の data-hub 除外リスト3箇所が一致: ${checkVenueOmit.join(', ')}`);
console.log('✅ data.js から保険生成した data-hub.js と一致');

for (const name of DATASETS) {
  if (!Array.isArray(data[name]) || !Array.isArray(hub[name])) fail(`${name} が配列ではありません`);
  const expectedCount = (expectedHub[name] || []).length;
  if (expectedCount !== hub[name].length) {
    fail(`${name} の件数が不一致: 期待=${expectedCount}, data-hub.js=${hub[name].length}`);
  }
  const dataIds = ids(expectedHub[name] || [], name);
  const hubIds = ids(hub[name], `hub ${name}`);
  if (JSON.stringify(dataIds) !== JSON.stringify(hubIds)) {
    fail(`${name} の id 集合または並び順が不一致です`);
  }
  console.log(`✅ ${name}: ${data[name].length}件、id順一致`);
}

const missing = [];
for (const [name, fields] of Object.entries(REQUIRED)) {
  (expectedHub[name] || []).forEach((row, index) => {
    const hubRow = hub[name].find((candidate) => candidate.id === row.id);
    if (!hubRow) fail(`${name}[${index}] ${row.id}: data-hub.js に対応する id がありません`);
    fields.forEach((field) => {
      if (hasValue(row[field]) && !hasValue(hubRow[field])) {
      missing.push(`${name}[${index}] ${row.id}: ${field}`);
      }
    });
  });
}
if (missing.length) fail(`保持項目が欠落しています:\n${missing.join('\n')}`);
console.log('✅ 保持項目: data.js に値がある項目は欠落なし');

const excludedFound = [];
for (const [name, fields] of Object.entries(EXCLUDED)) {
  hub[name].forEach((row, index) => fields.forEach((field) => {
    if (Object.prototype.hasOwnProperty.call(row, field)) excludedFound.push(`${name}[${index}] ${field}`);
  }));
}
if (excludedFound.length) fail(`除外項目が data-hub.js に残っています:\n${excludedFound.join('\n')}`);
console.log('✅ 詳細専用項目: data-hub.js に含まれていません');

const dataSize = fs.statSync(dataPath).size;
const hubSize = fs.statSync(hubPath).size;
console.log(`ℹ️ サイズ: data.js=${dataSize} bytes / data-hub.js=${hubSize} bytes (${(hubSize / dataSize * 100).toFixed(1)}%)`);
if (hubSize >= dataSize) fail('data-hub.js が data.js 以上のサイズです');
if (hubSize > 130 * 1024) console.warn('⚠️ data-hub.js が130KBを超えています');

const jaHubs = ['index.html', 'festivals.html', 'artists.html', 'venues.html', 'news.html', 'about.html', 'favorites.html', 'map.html'];
const enHubs = ['index.html', 'festivals.html', 'artists.html', 'venues.html', 'news.html'];
for (const file of jaHubs) {
  const html = read(path.join(root, 'LP', file));
  if (!/src="\/?data-hub\.js\?v=\d+"/.test(html) || /src="\/?data\.js\?v=\d+"/.test(html)) {
    fail(`JA ${file} のデータ参照が不正です`);
  }
}
for (const file of enHubs) {
  const html = read(path.join(root, 'LP', 'en', file));
  if (!/src="\/?data-hub\.js\?v=\d+"/.test(html) || /src="\/?data\.js\?v=\d+"/.test(html)) {
    fail(`EN ${file} のデータ参照が不正です（enHubFromJa で生成してください）`);
  }
}

/* ★CMS は CSP（script-src 'self' 'unsafe-inline'）で動くため、
   ブラウザで実行されるコードに eval / new Function があると
   Publish が「CSP違反」で落ちる（2026-09-15 実際に発生）。
   cms.js に入り込んでいないかを機械で止める。 */
{
  const cms = fs.readFileSync(path.join(root, 'LP', 'cms.js'), 'utf8');
  const hits = cms.split('\n')
    .map((line, i) => ({ line, n: i + 1 }))
    .filter(({ line }) => /\bnew Function\s*\(|\beval\s*\(/.test(line))
    .filter(({ line }) => !/^\s*(\/\/|\*|\/\*)/.test(line));   // コメント行は除く
  if (hits.length) {
    fail(`cms.js に eval / new Function があります（CSPで実行できません）: ${hits.map(h => 'L' + h.n).join(', ')}`);
  }
  console.log('✅ cms.js に eval / new Function が無い（CSP違反の再発防止）');
}

console.log(`✅ ハブHTML: JA${jaHubs.length}枚 / EN${enHubs.length}枚が data-hub.js のみ参照`);
