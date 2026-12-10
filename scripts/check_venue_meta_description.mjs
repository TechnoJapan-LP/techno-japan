#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const source = fs.readFileSync('scripts/build-detail-pages.mjs', 'utf8');
assert.match(source, /function venueMetaDescriptionHasCapacity\(text, lang = 'ja'\)/);
assert.match(source, /venueMetaDescriptionHasCapacity\(trimmed, lang\)/);
assert.match(source, /function venueGeneratedDescription\(\{ name, type, area, city, intro, access, lang, fallback, max \}\)/);
assert.doesNotMatch(source, /venueGeneratedDescription\(\{[^}]*hours/);
const venueMetaDescriptionHasCapacity = (text, lang = 'ja') => lang === 'en'
  ? /(?:\bcapacity\b|\b(?:seats?|people|persons|standing)\b|\bfor(?:\s+(?:about|around|roughly|up\s+to|some))?\s+\d[\d,]*\b|\bhold(?:s|ing)?\s+(?:about|around|up\s+to)?\s*\d[\d,]*\b|\b\d[\d,]*\s+(?:guests|patrons|capacity|standing|seated)\b|\broom\s+for\s+\d[\d,]*\b)/i.test(String(text || ''))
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
for (const example of [
  'with a floor for about 300',
  'holds about 500 standing',
  'holding around 200 in total',
  'It holds 1,300 standing or 565 seated',
  'room for 80',
]) {
  assert.equal(venueMetaDescriptionHasCapacity(example, 'en'), true, `capacity example was missed: ${example}`);
}
for (const example of [
  'opened in April 1990',
  '2 min walk from Daikanyama Station',
  'Exit 2',
  'the second floor',
]) {
  assert.equal(venueMetaDescriptionHasCapacity(example, 'en'), false, `non-capacity example was detected: ${example}`);
}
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
  ? /(?:\bcapacity\b|\b(?:seats?|people|persons|standing)\b|\bfor(?:\s+(?:about|around|roughly|up\s+to|some))?\s+\d[\d,]*\b|\bhold(?:s|ing)?\s+(?:about|around|up\s+to)?\s*\d[\d,]*\b|\b\d[\d,]*\s+(?:guests|patrons|capacity|standing|seated)\b|\broom\s+for\s+\d[\d,]*\b)/i.test(text)
  : /(?:キャパ|収容|\d[\d,]*\s*(?:人|名|席))/.test(text);
const sentence = (text, lang) => {
  const value = String(text || '').trim();
  if (!value) return '';
  if (lang === 'en' && /[.!?]$/.test(value)) return value;
  if (lang === 'ja' && /[。！？]$/.test(value)) return value;
  return `${value}${lang === 'en' ? '.' : '。'}`;
};
const candidateFor = (venue, lang) => {
  const introText = String((lang === 'en' ? venue.desc_en : venue.desc) || '').trim();
  const introSentences = [];
  let remaining = introText;
  while (remaining && introSentences.length < 2) {
    const current = firstSentence(remaining, lang);
    if (!current) break;
    introSentences.push(current);
    remaining = remaining.slice(current.length).trim();
  }
  const intro = introSentences[0] || '';
  const second = introSentences[1] || '';
  const access = sentence(lang === 'en' ? venue.access_en : venue.access, lang);
  const expectedName = lang === 'en' ? (venue.name_en || venue.name) : venue.name;
  const max = lang === 'en' ? 155 : 110;
  const introAllowed = intro && !venueIntroHasCapacity(intro, lang) && intro.length <= max ? intro : '';
  const secondAllowed = second && !venueIntroHasCapacity(second, lang) ? second : '';
  const rawType = String(venue.type || '').trim().toLowerCase();
  const typeLabel = rawType ? (lang === 'en' ? (rawType === 'bar' ? 'Bar' : rawType === 'livehouse' ? 'Live House' : 'Club') : (rawType === 'bar' ? 'バー' : rawType === 'livehouse' ? 'ライブハウス' : 'クラブ')) : '';
  const area = String(venue.area || '').trim();
  const city = String(venue.city || '').trim();
  const label = (value) => lang === 'en'
    ? value.replace(/[A-Za-z]+/g, (w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    : ({ tokyo: '東京', kyoto: '京都', osaka: '大阪', shibuya: '渋谷', nakagyo: '中京', daikanyama: '代官山' }[value.toLowerCase()] || value);
  const areaLabel = label(area);
  const cityLabel = label(city);
  const areaWithoutCity = areaLabel && areaLabel.toLowerCase() !== cityLabel.toLowerCase() && !areaLabel.toLowerCase().includes(cityLabel.toLowerCase()) ? areaLabel : '';
  const isJapanesePlace = (value) => /[\u3040-\u30ff\u3400-\u9fff]/.test(value);
  const leadPlace = lang === 'ja'
    ? (isJapanesePlace(areaLabel) ? areaLabel : (isJapanesePlace(cityLabel) ? cityLabel : ''))
    : (areaLabel || cityLabel);
  const lead = expectedName && typeLabel && leadPlace
    ? lang === 'en'
      ? `${expectedName} is ${/^[aeiou]/i.test(typeLabel) ? 'an' : 'a'} ${typeLabel.toLowerCase()} in ${areaWithoutCity || cityLabel}${areaWithoutCity && cityLabel ? `, ${cityLabel}` : ''}.`
      : `${expectedName}は、${leadPlace}の${typeLabel}。`
    : '';
  const accessWithLead = [lead, access].filter(Boolean).join(lang === 'en' ? ' ' : '');
  const fallback = lang === 'en'
    ? `${expectedName} — club / venue guide. Japan's underground dance music.`
    : `${expectedName}の基本情報。日本のアンダーグラウンド・ダンスミュージックの会場。`;
  const candidates = introAllowed
    ? [
      [introAllowed, secondAllowed, access].filter(Boolean).join(lang === 'en' ? ' ' : ''),
      [introAllowed, access].filter(Boolean).join(lang === 'en' ? ' ' : ''),
      introAllowed,
      fallback,
    ]
    : [
      [lead, secondAllowed, access].filter(Boolean).join(lang === 'en' ? ' ' : ''),
      accessWithLead,
      lead,
      access,
      fallback,
    ];
  const index = candidates.findIndex((candidate) => candidate && candidate.length <= max);
  return {
    rank: index === -1 ? candidates.length : index + 1,
    name: expectedName,
    introAllowed,
    lead,
    description: index === -1 ? fallback : candidates[index],
    autoLead: !introAllowed && Boolean(lead) && index >= 0 && candidates[index].startsWith(lead),
  };
};

const counts = { ja: [0, 0, 0, 0, 0, 0, 0], en: [0, 0, 0, 0, 0, 0, 0] };
const lengths = { ja: [], en: [] };
const autoLeads = { ja: [], en: [] };
const directFor = (venue, lang) => String((lang === 'en'
  ? (venue.metaDescription_en || venue.meta_description_en)
  : (venue.metaDescription || venue.meta_description)) ?? '').trim();
const metaContent = (html, attr) => html.match(new RegExp(`<meta ${attr} content="([^"]*)">`))?.[1] || '';
const decodeHtml = (value) => String(value || '')
  .replace(/&#39;/g, "'")
  .replace(/&quot;/g, '"')
  .replace(/&amp;/g, '&')
  .replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>');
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
    assert.equal(venueMetaDescriptionHasCapacity(decodeHtml(description), lang), false, `${lang}/${venue.id}: description contains capacity wording`);
    const direct = directFor(venue, lang);
    if (direct && !venueMetaDescriptionHasCapacity(direct, lang)) {
      skippedDirect.push(`${lang}/${venue.id}`);
      continue;
    }
    const candidate = candidateFor(venue, lang);
    const decodedDescription = decodeHtml(description);
    if (candidate.introAllowed) {
      assert.ok(decodedDescription.startsWith(candidate.introAllowed), `${lang}/${venue.id}: generated description does not start with intro first sentence`);
    } else if (candidate.autoLead) {
      assert.ok(decodedDescription.toLocaleLowerCase().startsWith(String(candidate.name).toLocaleLowerCase()), `${lang}/${venue.id}: generated lead does not start with venue name`);
    }
    if (lang === 'ja') {
      assert.doesNotMatch(description, /は、[A-Z][A-Z0-9-]*(?:の|。)/, `${lang}/${venue.id}: Japanese generated description contains an unresolved uppercase place`);
    }
    assert.doesNotMatch(description, /営業時間|Hours?:|料金|Cover Charge|cover charge|admission fee|entry fee|\d[\d,]*円|¥/i, `${lang}/${venue.id}: generated description contains hours or charges`);
    assert.ok(description.length <= (lang === 'en' ? 155 : 110), `${lang}/${venue.id}: generated description exceeds limit`);
    counts[lang][candidate.rank - 1] += 1;
    lengths[lang].push({ id: venue.id, name: candidate.name, length: description.length });
    if (candidate.autoLead) autoLeads[lang].push(`${venue.id} (${candidate.name})`);
  }
}
assert.equal(Object.values(counts).reduce((sum, values) => sum + values.reduce((a, b) => a + b, 0), 0), venues.length * 2 - skippedDirect.length);
console.log(`✅ venue meta description: 候補採用 JA=${counts.ja.map((n, i) => `${i + 1}:${n}`).join(' ')} EN=${counts.en.map((n, i) => `${i + 1}:${n}`).join(' ')}`);
console.log(`   手書きmeta description除外: ${skippedDirect.length ? skippedDirect.join(', ') : '0件'}（手書き文には営業時間検査を適用しない）`);
for (const lang of ['ja', 'en']) {
  const sorted = [...lengths[lang]].sort((a, b) => a.length - b.length);
  if (!sorted.length) {
    console.log(`   ${lang.toUpperCase()} 自動生成 0件（全件手書き）`);
    console.log(`   ${lang.toUpperCase()} 自動リード: ${autoLeads[lang].length ? autoLeads[lang].join(', ') : '0件'}`);
    continue;
  }
  console.log(`   ${lang.toUpperCase()} 最短: ${sorted[0].length}字 ${sorted[0].id} (${sorted[0].name}) / 最長: ${sorted.at(-1).length}字 ${sorted.at(-1).id} (${sorted.at(-1).name})`);
  console.log(`   ${lang.toUpperCase()} 自動リード: ${autoLeads[lang].length ? autoLeads[lang].join(', ') : '0件'}`);
}
