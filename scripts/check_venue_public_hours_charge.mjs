#!/usr/bin/env node
/* 会場の hours / charge は入力データに保持するが、公開出力へ漏らさない回帰検査。 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const root = path.join(process.cwd(), 'LP');
const context = {};
vm.createContext(context);
new vm.Script(`${fs.readFileSync(path.join(root, 'data.js'), 'utf8')}\n;globalThis.__out={VENUES};`).runInContext(context);
const venues = (context.__out.VENUES || []).filter((v) => v.id && v.name);
const failures = [];
const introTerms = [];
const forbiddenLabels = /(?:営業時間|料金|(?<![-\w])Hours?\b|(?<![-\w])Cover\s+Charge\b|(?<![-\w])Charge\b)/i;
const descriptionRe = /<div class="[^"]*venue-description"[\s\S]*?(?=<div class="venue-links"|<section class="venue-facts)/g;
const stripDescription = (html) => html.replace(descriptionRe, '');
const stripJsonLd = (html) => html.replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/g, '');
const decode = (value) => String(value || '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
const valuesFor = (venue, lang) => [...new Set([
  lang === 'en' ? venue.hours_en : venue.hours,
  lang === 'en' ? venue.charge_en : venue.charge,
].map((x) => String(x || '').trim()).filter((x) => x.length >= 2))];
const hasForbiddenKey = (value) => {
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some(hasForbiddenKey);
  return Object.entries(value).some(([key, item]) => /^(openingHours|priceRange|hours|hours_en|charge|charge_en)$/i.test(key) || hasForbiddenKey(item));
};

for (const lang of ['ja', 'en']) {
  for (const venue of venues) {
    const file = path.join(root, lang === 'en' ? 'en' : '', 'venues', `${venue.id}.html`);
    if (!fs.existsSync(file)) { failures.push(`${lang}/${venue.id}: page missing`); continue; }
    const html = fs.readFileSync(file, 'utf8');
    const jsonText = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)?.[1];
    let json;
    try { json = JSON.parse(jsonText); } catch { failures.push(`${lang}/${venue.id}: JSON-LD parse failed`); continue; }
    if (json.some(hasForbiddenKey)) failures.push(`${lang}/${venue.id}: JSON-LD has hours/charge field`);
    const faq = json.find((item) => item['@type'] === 'FAQPage');
    if ((faq?.mainEntity || []).some((item) => forbiddenLabels.test(`${item.name} ${item.acceptedAnswer?.text || ''}`))) {
      failures.push(`${lang}/${venue.id}: FAQ has hours/charge`);
    }
    // 関連記事の見出し（例: “24 hours”）や After-hours の特徴pillは会場の
    // 営業時間表示ではないため、会場Facts/FAQだけを表示経路として検査する。
    const withoutDescription = [
      html.match(/<section class="venue-facts[\s\S]*?<\/section>/)?.[0] || '',
      html.match(/<section class="venue-faq"[\s\S]*?<\/section>/)?.[0] || '',
    ].join('\n');
    const title = decode(html.match(/<title>([\s\S]*?)<\/title>/i)?.[1]);
    const meta = [...html.matchAll(/<meta\s+[^>]*(?:name|property)="(?:description|og:description|twitter:description)"[^>]*content="([^"]*)"/gi)].map((m) => decode(m[1])).join('\n');
    if (forbiddenLabels.test(title)) failures.push(`${lang}/${venue.id}: title has hours/charge label`);
    if (forbiddenLabels.test(meta)) failures.push(`${lang}/${venue.id}: meta has hours/charge label`);
    if (forbiddenLabels.test(withoutDescription)) failures.push(`${lang}/${venue.id}: visible output has hours/charge label`);
    for (const value of valuesFor(venue, lang)) {
      if (withoutDescription.includes(value) || title.includes(value) || meta.includes(value) || jsonText.includes(value)) {
        failures.push(`${lang}/${venue.id}: public output has data value ${JSON.stringify(value)}`);
      }
    }
    const intro = html.match(descriptionRe)?.join('\n') || '';
    if (forbiddenLabels.test(intro)) introTerms.push(`${lang}/${venue.id}`);
  }
}

if (failures.length) {
  console.error(`❌ 会場公開出力の営業時間・料金検査: ${failures.length}件`);
  failures.forEach((failure) => console.error(`  - ${failure}`));
  process.exit(1);
}
console.log(`✅ 会場${venues.length}件 × JA/ENのtitle・本文・FAQ・JSON-LD・metaにhours/charge漏れなし`);
const introVenueIds = [...new Set(introTerms.map((x) => x.replace(/^(ja|en)\//, '')))];
console.log(`   紹介文内に営業時間・料金の語が残る会場: ${introVenueIds.length}件（${introTerms.length}言語別）${introVenueIds.length ? `: ${introVenueIds.join(', ')}` : ''}`);
