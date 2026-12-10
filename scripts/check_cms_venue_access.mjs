#!/usr/bin/env node
/* VENUES の追加列が CMS の読込・保存・出力経路から落ちていないかを静的に検査する。 */
import fs from 'node:fs';

const cms = fs.readFileSync('LP/cms.js', 'utf8');
const html = fs.readFileSync('LP/cms.html', 'utf8');
const build = fs.readFileSync('scripts/build-detail-pages.mjs', 'utf8');
const fields = ['name_kana', 'access', 'access_en', 'hours_en', 'address_en', 'charge_en', 'metaDescription', 'metaDescription_en'];
const publicFields = ['name_kana', 'access', 'access_en', 'address_en', 'metaDescription', 'metaDescription_en'];
const failures = [];
const check = (ok, message) => { if (!ok) failures.push(message); };

for (const field of fields) {
  const formField = field === 'metaDescription' || field === 'metaDescription_en'
    ? cms.includes(field === 'metaDescription' ? "id=\"${p}-metaDescription\"" : 'id="v-metaDescription_en"')
    : html.includes(`id="v-${field}"`);
  check(formField || (field === 'metaDescription' && cms.includes('id="${p}-metaDescription"')),
    `フォームに v-${field} がない`);
  const readOk = field === 'metaDescription'
    ? cms.includes("setVal(p+'-metaDescription', row.metaDescription || '')")
    : new RegExp(`setVal\\('v-${field}',row\\.${field}\\)`).test(cms);
  check(readOk, `編集読込が ${field} を保持しない`);
  check(cms.includes(`'${field}'`), `SHEET_FIELD_NAMES に ${field} がない`);
  check(new RegExp(`${field}:g\\('v-${field}'\\)`).test(cms), `${field} の保存読込がない`);
  if (publicFields.includes(field)) check(new RegExp(`if\\(r\\.${field}\\) l\\.push`).test(cms), `buildVenuesJs が ${field} を出力しない`);
}
for (const field of ['hours', 'hours_en', 'charge', 'charge_en']) {
  check(!new RegExp(`if\\(r\\.${field}\\) l\\.push`).test(cms), `buildVenuesJs が公開 data.js に ${field} を出力している`);
}
check(/id="v-charge"[^>]*type="text"|id="v-charge"[^>]*placeholder=/.test(html), 'v-charge が自由入力の text input ではない');

const venuePayloads = [...cms.matchAll(/(?:Object\.assign\(payload,|payload=\{)[\s\S]*?\n\s*\};/g)]
  .map((match) => match[0]).filter((block) => block.includes("g('v-name')"));
check(venuePayloads.length >= 2, 'VENUES の保存 payload が2本見つからない');
for (const field of fields) {
  check(venuePayloads.filter((block) => block.includes(`${field}:g('v-${field}')`)).length >= 2,
    `${field} が両方のVENUES保存 payloadにない`);
}

const exportBlock = cms.slice(cms.indexOf('function submitVenue()'), cms.indexOf('function submitFestival()'));
for (const field of fields) check(exportBlock.includes(`${field}:g('v-${field}')`), `export builder に ${field} がない`);

check(/const\s+address\s*=\s*String\(\s*\(\s*lang\s*===\s*'en'\s*\?\s*\(\s*v\.address_en\s*\|\|\s*v\.address\s*\)\s*:\s*v\.address\s*\)\s*\|\|\s*''\s*\)\.trim\(\);/.test(build),
  '会場FAQの英語住所フォールバックがない');
check(/const\s+addressText\s*=\s*String\(\s*\(\s*lang\s*===\s*'en'\s*\?\s*\(\s*v\.address_en\s*\|\|\s*v\.address\s*\)\s*:\s*v\.address\s*\)\s*\|\|\s*''\s*\)\.trim\(\);/.test(build),
  '会場詳細の英語住所フォールバックがない');
check(!/\[lang === 'en' \? 'Cover charge' : DETAIL_SPEC_LABELS_JA\.venueCharge,/.test(build),
  '会場詳細に料金行が残っている');
check(build.includes("const mapQuery = v.lat && v.lng ? `${v.lat},${v.lng}` : (v.address || '');"),
  'Google Mapsクエリが日本語住所優先のままではない');

if (failures.length) {
  console.error('❌ CMS VENUES追加列検査');
  failures.forEach((message) => console.error(`  - ${message}`));
  process.exit(1);
}
console.log('✅ CMS VENUES追加8列: フォーム読込・両保存payload・export・SHEET_FIELD_NAMES・生成・EN表示を確認');
