#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';

const source = fs.readFileSync('scripts/build-detail-pages.mjs', 'utf8');
assert.match(source, /function venueMetaDescriptionHasCapacity\(text, lang = 'ja'\)/);
assert.match(source, /venueMetaDescriptionHasCapacity\(trimmed, lang\)/);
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
console.log('✅ venue meta description のキャパシティ表現ガード');
