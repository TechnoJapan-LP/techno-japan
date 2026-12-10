#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const source = fs.readFileSync('scripts/build-detail-pages.mjs', 'utf8');
assert.match(source, /function venueMetaDescriptionHasCapacity\(text, lang = 'ja'\)/);
assert.match(source, /venueMetaDescriptionHasCapacity\(trimmed, lang\)/);
assert.match(source, /function venueGeneratedDescription\(\{ intro, access, lang, fallback, max \}\)/);
assert.doesNotMatch(source, /venueGeneratedDescription\(\{[^}]*hours/);
const venueMetaDescriptionHasCapacity = (text, lang = 'ja') => lang === 'en'
  ? /(?:\bcapacity\b|\b\d[\d,]*\s*(?:people|persons|seats?)\b|\bstanding(?:\s+capacity)?\b|\b\d[\d,]*\s*standing\b)/i.test(String(text || ''))
  : /(?:キャパ(?:シティ)?|収容(?:人数)?|\d[\d,]*\s*(?:人|名|席))/.test(String(text || ''));
const venueMetaDescription = (v, lang, fallback) => {
  const direct = lang === 'en' ? (v.metaDescription_en || v.meta_description_en) : (v.metaDescription || v.meta_description);
  const trimmed = String(direct ?? '').trim();
  return trimmed && !venueMetaDescriptionHasCapacity(trimmed, lang) ? trimmed : fallback;
};

const fallback = '自動生成の説明文。';
assert.equal(venueMetaDescriptionHasCapacity('約500人を収容する会場', 'ja'), true);
assert.equal(venueMetaDescriptionHasCapacity('A 500-capacity venue', 'en'), true);
assert.equal(venueMetaDescriptionHasCapacity('Standing room with people close to the DJ', 'en'), true);
assert.equal(venueMetaDescriptionHasCapacity('渋谷の地下クラブ。', 'ja'), false);
assert.equal(venueMetaDescription({ metaDescription: '渋谷の地下クラブ。' }, 'ja', fallback), '渋谷の地下クラブ。');
assert.equal(venueMetaDescription({ metaDescription: '約500人を収容する会場。' }, 'ja', fallback), fallback);
assert.equal(venueMetaDescription({ metaDescription_en: 'A 500-capacity venue.' }, 'en', fallback), fallback);

const root = process.cwd();
const dataSource = fs.readFileSync(path.join(root, 'LP', 'data.js'), 'utf8');
const context = {};
vm.createContext(context);
new vm.Script(`${dataSource}\n;globalThis.__out={VENUES};`).runInContext(context);
const venues = context.__out.VENUES.filter((v) => v.name && v.city && v.city !== 'undefined');
const firstSentence = (text, lang) => {
  const value = String(text || '').trim();
  if (!value) return '';
  const match = lang === 'en' ? value.match(/^.*?[.!?](?=\s|$)/) : value.match(/^.*?[。！？]/);
  return (match ? match[0] : value).trim();
};
const venueIntroHasCapacity = (text, lang) => lang === 'en'
  ? /\b(?:capacity|seats?|people|persons|standing)\b|\b\d[\d,]*\s*(?:seats?|people|persons)\b/i.test(text)
  : /(?:キャパ|収容|\d[\d,]*\s*(?:人|名|席))/.test(text);
const sentence = (text, lang) => {
  const value = String(text || '').trim();
  if (!value) return '';
  if (lang === 'en' && /[.!?]$/.test(value)) return value;
  if (lang === 'ja' && /[。！？]$/.test(value)) return value;
  return `${value}${lang === 'en' ? '.' : '。'}`;
};
const candidateFor = (venue, lang) => {
  const intro = firstSentence(lang === 'en' ? venue.desc_en : venue.desc, lang);
  const access = sentence(lang === 'en' ? venue.access_en : venue.access, lang);
  const introAllowed = intro && !venueIntroHasCapacity(intro, lang) ? intro : '';
  const fallback = lang === 'en'
    ? `${venue.name} — club / venue guide. Japan's underground dance music.`
    : `${venue.name}の基本情報。日本のアンダーグラウンド・ダンスミュージックの会場。`;
  const candidates = [
    [introAllowed, access].filter(Boolean).join(lang === 'en' ? ' ' : ''),
    access,
    introAllowed,
    fallback,
  ];
  const max = lang === 'en' ? 155 : 110;
  const index = candidates.findIndex((candidate) => candidate && candidate.length <= max);
  return index === -1 ? 4 : index + 1;
};

const counts = { ja: [0, 0, 0, 0], en: [0, 0, 0, 0] };
const directFor = (venue, lang) => String((lang === 'en'
  ? (venue.metaDescription_en || venue.meta_description_en)
  : (venue.metaDescription || venue.meta_description)) ?? '').trim();
const metaContent = (html, attr) => html.match(new RegExp(`<meta ${attr} content="([^"]*)">`))?.[1] || '';
const skippedDirect = [];
for (const lang of ['ja', 'en']) {
  for (const venue of venues) {
    const file = path.join(root, 'LP', lang === 'en' ? 'en' : '', 'venues', `${venue.id}.html`);
    assert.ok(fs.existsSync(file), `${lang}/${venue.id}: venue page is missing`);
    const html = fs.readFileSync(file, 'utf8');
    const description = metaContent(html, 'name="description"');
    const og = metaContent(html, 'property="og:description"');
    const twitter = metaContent(html, 'name="twitter:description"');
    assert.equal(og, description, `${lang}/${venue.id}: og:description differs`);
    assert.equal(twitter, description, `${lang}/${venue.id}: twitter:description differs`);
    const direct = directFor(venue, lang);
    if (direct && !venueMetaDescriptionHasCapacity(direct, lang)) {
      skippedDirect.push(`${lang}/${venue.id}`);
      continue;
    }
    assert.doesNotMatch(description, /営業時間|Hours:/i, `${lang}/${venue.id}: generated description contains hours`);
    counts[lang][candidateFor(venue, lang) - 1] += 1;
  }
}
assert.equal(Object.values(counts).reduce((sum, values) => sum + values.reduce((a, b) => a + b, 0), 0), venues.length * 2 - skippedDirect.length);
console.log(`✅ venue meta description: 候補採用 JA=${counts.ja.map((n, i) => `${i + 1}:${n}`).join(' ')} EN=${counts.en.map((n, i) => `${i + 1}:${n}`).join(' ')}`);
console.log(`   手書きmeta description除外: ${skippedDirect.length ? skippedDirect.join(', ') : '0件'}（手書き文には営業時間検査を適用しない）`);
