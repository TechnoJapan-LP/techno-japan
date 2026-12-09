#!/usr/bin/env node
/* VENUES §6-3: 詳細ページのJSON-LD / Facts / 回遊回帰検査 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const root = path.join(process.cwd(), 'LP');
const esc = (s) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const dataSource = fs.readFileSync(path.join(root, 'data.js'), 'utf8');
const context = {};
vm.createContext(context);
new vm.Script(`${dataSource}\n;globalThis.__out={VENUES,FESTIVALS};`).runInContext(context);
const venues = context.__out.VENUES.filter(v => v.name && v.city && v.city !== 'undefined');
const festivals = context.__out.FESTIVALS.filter(f => f.name && f.id);
const practical = new Set(['cash-only','cashless-only','id-required','no-photo','smoking','no-reentry']);
const practicalLabels = {
  'cash-only': ['現金のみ', 'CASH ONLY'], 'cashless-only': ['キャッシュレスのみ', 'CASHLESS ONLY'],
  'id-required': ['要ID', 'ID REQUIRED'], 'no-photo': ['撮影禁止', 'NO PHOTOS'],
  smoking: ['喫煙可', 'SMOKING'], 'no-reentry': ['再入場不可', 'NO RE-ENTRY'],
};
const featureLabels = { 'after-hours': 'After-hours', daytime: 'Daytime', vinyl: 'Vinyl', outdoor: 'Outdoor', rooftop: 'Rooftop', listening: 'Listening', 'no-cover': 'No cover' };
const featureLabel = (feature, lang) => practicalLabels[feature]?.[lang === 'en' ? 1 : 0] || featureLabels[feature] || feature;
const failures = [];
let nearbyCount = 0;
const localizedVenueText = (venue, field, lang) => String((lang === 'en'
  ? (venue[`${field}_en`] || venue[field])
  : venue[field]) || '').trim();

// 回帰確認: 英語値も日本語値も無い場合、String(undefined) をHTMLへ出さない。
const emptyCharge = localizedVenueText({ charge: undefined, charge_en: undefined }, 'charge', 'en');
if (emptyCharge !== '') failures.push('EN料金フォールバック: charge/charge_enが無い場合は空文字になる');
const emptyChargeFact = emptyCharge
  ? `<div class="fact venue-fact"><span class="mono">Charge</span><span>${esc(emptyCharge)}</span></div>`
  : '';
if (emptyChargeFact.includes('undefined') || emptyChargeFact.includes('>Charge<')) {
  failures.push('EN料金表示: charge/charge_enが無い場合はundefinedもCHARGE行も出ない');
}

for (const lang of ['ja', 'en']) {
  for (const venue of venues) {
    const file = path.join(root, lang === 'en' ? 'en' : '', 'venues', `${venue.id}.html`);
    if (!fs.existsSync(file)) { failures.push(`${lang}/${venue.id}: 詳細ページが無い`); continue; }
    const html = fs.readFileSync(file, 'utf8');
    if (html.includes('undefined')) failures.push(`${lang}/${venue.id}: undefinedが残っている`);
    const jsonText = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)?.[1];
    let json;
    try { json = JSON.parse(jsonText); } catch { failures.push(`${lang}/${venue.id}: JSON-LDを解析できない`); continue; }
    const ld = json.find(item => item['@type']);
    const expected = venue.type === 'bar' ? ['BarOrPub','MusicVenue'] : venue.type === 'club' ? ['NightClub','MusicVenue'] : 'MusicVenue';
    if (JSON.stringify(ld?.['@type']) !== JSON.stringify(expected)) failures.push(`${lang}/${venue.id}: JSON-LD typeが不一致`);
    const hours = String((lang === 'en' ? venue.hours_en : venue.hours) || '').trim();
    const charge = String((lang === 'en' ? venue.charge_en : venue.charge) || '').trim();
    const facts = html.match(/<div class="fact venue-fact[\s\S]*?<\/div>/g) || [];
    const factFor = (label) => {
      const labelRe = new RegExp(`<dt[^>]*>\\s*${label.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\$&')}\\s*<\\/dt>([\\s\\S]*?)<\\/div>`);
      return html.match(labelRe)?.[0] || '';
    };
    const hoursFact = factFor(lang === 'en' ? 'Hours' : '営業時間');
    if (hours && (!hoursFact || !hoursFact.includes(esc(hours)))) failures.push(`${lang}/${venue.id}: HOURSの実値が基本スペック表に無い`);
    const chargeFact = factFor(lang === 'en' ? 'Cover charge' : '料金');
    if (charge && (!chargeFact || !chargeFact.includes(esc(charge)))) failures.push(`${lang}/${venue.id}: CHARGEがFactsに無い`);
    if (!charge && chargeFact) failures.push(`${lang}/${venue.id}: 空のCHARGE行がある`);
    if (lang === 'en' && !venue.charge && !venue.charge_en
      && (html.includes('undefined') || chargeFact)) {
      failures.push(`${lang}/${venue.id}: charge/charge_enが無いのにundefinedまたはCHARGE行がある`);
    }
    const features = (Array.isArray(venue.features) ? venue.features : String(venue.features || '').split(/[;,]/)).map(x => String(x).trim()).filter(Boolean);
    const genres = (Array.isArray(venue.genre) ? venue.genre : String(venue.genre || '').split('/')).map(x => String(x).trim()).filter(Boolean);
    const genreLabel = lang === 'en' ? 'Genre' : 'ジャンル';
    if (genres.length && !new RegExp(`<dt[^>]*>\\s*${genreLabel}\\s*<\\/dt>[\\s\\S]*?${esc(genres[0])}`).test(html)) failures.push(`${lang}/${venue.id}: GENREが基本スペック表に無い`);
    const featureLabelText = lang === 'en' ? 'Features' : '特徴';
    const featureFact = factFor(featureLabelText);
    if (features.length) {
      if (!featureFact.includes('venue-feature-list')) failures.push(`${lang}/${venue.id}: Featuresが基本スペック表に無い`);
      for (const feature of features) if (!featureFact.includes(`>${esc(featureLabel(feature, lang))}<`)) failures.push(`${lang}/${venue.id}: Featuresの${feature}がpillに無い`);
    } else if (featureFact) failures.push(`${lang}/${venue.id}: featuresが空なのにFeatures行がある`);
    const mapQuery = venue.lat && venue.lng ? `${venue.lat},${venue.lng}` : (venue.address || '');
    if (mapQuery && !html.includes('>Google Maps ↗</a>')) failures.push(`${lang}/${venue.id}: Google Mapsリンクが無い`);
    const hasPractical = features.some(x => practical.has(x));
    if (hasPractical && !html.includes('GOOD TO KNOW')) failures.push(`${lang}/${venue.id}: GOOD TO KNOWが無い`);
    if (html.includes('<span class="mono">Capacity</span>') || html.includes('>Capacity<') || html.includes('>キャパシティ<')) failures.push(`${lang}/${venue.id}: Capacityが表示されている`);
    const nearby = html.match(/<section class="venue-nearby">([\s\S]*?)<\/section>/);
    const count = nearby ? (nearby[1].match(/class="venue-nearby-card card"/g) || []).length : 0;
    if (count > 4) failures.push(`${lang}/${venue.id}: 近隣会場が${count}件`);
    const faqVisible = (html.match(/<summary>/g) || []).length;
    const faqLd = json.find((item) => item['@type'] === 'FAQPage');
    const faqJson = faqLd?.mainEntity?.length || 0;
    if (faqVisible !== faqJson) failures.push(`${lang}/${venue.id}: FAQの表示数(${faqVisible})とJSON-LD(${faqJson})が不一致`);
    if (lang === 'ja') nearbyCount += count;
  }
}
for (const lang of ['ja', 'en']) {
  for (const festival of festivals) {
    const file = path.join(root, lang === 'en' ? 'en' : '', 'festivals', `${festival.id}.html`);
    if (!fs.existsSync(file)) continue;
    const html = fs.readFileSync(file, 'utf8');
    const editions = Array.isArray(festival.editions) ? festival.editions : [];
    const hasDate = String(festival.date || '').trim() || editions.some((edition) => String(edition.date || '').trim());
    const hasLocation = String(festival.location || festival.location_ja || festival.city || '').trim();
    const hasGenre = (Array.isArray(festival.genre) ? festival.genre : String(festival.genre || '').split('/')).some((value) => String(value).trim());
    const hasLineup = (Array.isArray(festival.lineup) && festival.lineup.length) || editions.some((edition) => Array.isArray(edition.lineup) && edition.lineup.length);
    if (hasDate && !html.includes('>Date</span>')) failures.push(`${lang}/${festival.id}: DateがFactsに無い`);
    if (hasLocation && !html.includes('>Location</span>')) failures.push(`${lang}/${festival.id}: LocationがFactsに無い`);
    if (hasLocation && !html.includes('>Map ↗</a>')) failures.push(`${lang}/${festival.id}: Mapリンクが無い`);
    if (String(festival.city || '').trim() && !html.includes('>Prefecture</span>')) failures.push(`${lang}/${festival.id}: PrefectureがFactsに無い`);
    if (hasGenre && !html.includes('>Genre</span>')) failures.push(`${lang}/${festival.id}: GenreがFactsに無い`);
    if (hasLineup && !html.includes('>Lineup</span>')) failures.push(`${lang}/${festival.id}: LineupがFactsに無い`);
    if (editions.length && !html.includes('>Editions</span>')) failures.push(`${lang}/${festival.id}: EditionsがFactsに無い`);
  }
}
if (!nearbyCount) failures.push('近隣会場ブロックが1件も生成されていない');
if (failures.length) { console.log('VENUES詳細ページに問題があります:'); failures.forEach(f => console.log('  ✗ ' + f)); process.exit(1); }
console.log(`  ✅ JSON-LD / INFORMATION / GOOD TO KNOW / 近隣4件上限（${venues.length}件 × JA/EN）`);
