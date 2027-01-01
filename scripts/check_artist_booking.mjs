#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const cms = fs.readFileSync('LP/cms.js', 'utf8');
const detail = fs.readFileSync('scripts/build-detail-pages.mjs', 'utf8');
const extract = (name, next) => {
  const start = cms.indexOf(`function ${name}`);
  const end = cms.indexOf(`function ${next}`, start);
  assert(start >= 0 && end > start, `${name} を切り出せません`);
  return cms.slice(start, end);
};
const context = { Intl, Date, console, String, Number, Object, Array, isNaN };
vm.createContext(context);
const qStart = cms.indexOf('function q(');
const qEnd = cms.indexOf('\n// 画像は配信フォーマット', qStart);
vm.runInContext(cms.slice(qStart, qEnd), context);
const webpStart = cms.indexOf('function webp(');
const webpEnd = cms.indexOf('\n// プレビューに出す画像 URL', webpStart);
vm.runInContext(cms.slice(webpStart, webpEnd), context);
const objectPosStart = cms.indexOf('function cmsSafeObjectPosition');
const objectPosEnd = cms.indexOf('\nfunction ', objectPosStart + 10);
vm.runInContext(cms.slice(objectPosStart, objectPosEnd), context);
vm.runInContext(extract('bookingCheckedMonth', 'buildArtistsJs'), context);
vm.runInContext(extract('buildArtistsJs', 'buildEventsJs'), context);

const month = context.bookingCheckedMonth;
assert.equal(month('2026-12'), '2026-12');
assert.equal(month('2026/6'), '2026-06');
assert.equal(month('2026-12-01'), '2026-12');
assert.equal(month('2026-11-30T15:00:00.000Z'), '2026-12');
assert.equal(month('Tue Dec 01 2026 00:00:00 GMT+0900 (Japan Standard Time)'), '2026-12');
assert.equal(month('2026-13'), '');
assert.equal(month('abc'), '');

const rows = [
  { id: 'lower', name: 'Lower', booking_agency: 'Main', booking_url: 'https://example.com', booking_territory: 'Worldwide', booking_checked: '2026-12' },
  { id: 'upper', name: 'Upper', BOOKING_AGENCY: 'Asia', BOOKING_ASIA_URL: 'javascript:alert(1)', BOOKING_CHECKED: '2026-12' },
];
const output = context.buildArtistsJs(rows);
assert(output.includes('bookingAgency: "Main"'));
assert(output.includes('bookingAgency: "Asia"'));
assert(!output.includes('javascript:alert(1)'));

const detailStart = detail.indexOf('const SAFE_URL_SCHEMES');
const detailEnd = detail.indexOf('\n// 本文HTMLからタグを除いて', detailStart);
assert(detailStart >= 0 && detailEnd > detailStart, 'artistBookingHtml の依存ブロックを切り出せません');
const detailContext = { URL, Set, String, Number, Object, Date, Intl, console, process: { env: { TJ_BUILD_NOW: '' } } };
vm.createContext(detailContext);
vm.runInContext(`const esc = (s) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');\n${detail.slice(detailStart, detailEnd)}`, detailContext);
const artistBookingHtml = detailContext.artistBookingHtml;
const bothHtml = artistBookingHtml({ bookingAgency: 'World Agency', bookingTerritory: 'Worldwide', bookingUrl: 'https://world.example', bookingAsiaAgency: 'Asia Agency', bookingAsiaTerritory: 'Japan', bookingAsiaUrl: 'https://asia.example', bookingChecked: '2026-12' }, 'ja', '2026-12-15');
assert.equal((bothHtml.match(/artist-booking-line/g) || []).length, 1);
assert(bothHtml.includes('Asia Agency') && !bothHtml.includes('World Agency'));
assert(artistBookingHtml({ bookingAgency: 'World Agency', bookingTerritory: 'Worldwide', bookingChecked: '2026-12' }, 'ja', '2026-12-15').includes('World Agency'));
assert(artistBookingHtml({ bookingAsiaAgency: 'Asia Agency', bookingAsiaTerritory: 'Japan', bookingChecked: '2026-12' }, 'ja', '2026-12-15').includes('Asia Agency'));
assert.equal(artistBookingHtml({ bookingChecked: '2026-12' }, 'ja', '2026-12-15'), '');
assert(artistBookingHtml({ bookingAgency: 'Agency', bookingChecked: '2026-05' }, 'ja', '2026-12-15') === '');
assert(artistBookingHtml({ bookingAgency: 'Agency', bookingChecked: '2027-01' }, 'ja', '2026-12-15') === '');
assert(artistBookingHtml({ bookingAsiaAgency: 'Asia', bookingChecked: '2026-12' }, 'en', '2026-12-15').match(/artist-booking-line/g)?.length === 1);
const html = artistBookingHtml({ bookingAgency: 'Agency', bookingUrl: 'https://example.com', bookingChecked: '2026-12' }, 'en', '2026-12-15');
assert(html.includes('target="_blank"') && html.includes('rel="noopener"'));
assert(html.includes('<span aria-hidden="true">&nbsp;↗</span>'));
assert(!html.includes('@'));
assert(!html.includes('artist-booking-note'));
assert(!html.includes('Report a correction'));
assert(!artistBookingHtml({ bookingAgency: 'Agency', bookingChecked: '2026-12' }, 'ja', '2026-12-15').includes('情報の訂正はこちら'));

for (const key of ['BOOKING_AGENCY','BOOKING_URL','BOOKING_TERRITORY','BOOKING_ASIA_AGENCY','BOOKING_ASIA_URL','BOOKING_ASIA_TERRITORY','BOOKING_CHECKED']) {
  assert(cms.includes(`${key}:g('a-`), `既存保存 payload に ${key} がありません`);
}
assert(cms.includes("action:'add_artist'"));
for (const id of ['a-bookingAgency','a-bookingUrl','a-bookingTerritory','a-bookingAsiaAgency','a-bookingAsiaUrl','a-bookingAsiaTerritory','a-bookingChecked']) {
  assert(fs.readFileSync('LP/cms.html', 'utf8').includes(`id="${id}"`), `${id} がありません`);
}
const hub = fs.readFileSync('LP/data-hub.js', 'utf8');
assert(!hub.includes('bookingAgency'), 'data-hub.js に bookingAgency が残っています');
const dataContext = {};
vm.createContext(dataContext);
vm.runInContext(`${fs.readFileSync('LP/data.js', 'utf8')}\n;globalThis.__artists = ARTISTS;`, dataContext);
// 生成側（artistBookingHtml）と同じく、日本時間の今月を基準にする。年月を固定すると月が変わるたびに落ちる。
const nowParts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit' })
  .formatToParts(new Date(process.env.TJ_BUILD_NOW || Date.now())).map(part => [part.type, part.value]));
const nowMonths = Number(nowParts.year) * 12 + Number(nowParts.month);
let generatedBookingPages = 0;
for (const artist of dataContext.__artists) {
  const checked = String(artist.bookingChecked || '').match(/^(\d{4})-(0[1-9]|1[0-2])$/);
  const age = checked ? nowMonths - (Number(checked[1]) * 12 + Number(checked[2])) : Infinity;
  const expected = (artist.bookingAsiaAgency || artist.bookingAgency) && age >= 0 && age <= 6;
  const ja = fs.readFileSync(`LP/artists/${artist.id}.html`, 'utf8');
  const en = fs.readFileSync(`LP/en/artists/${artist.id}.html`, 'utf8');
  assert.equal(ja.includes('artist-booking'), Boolean(expected), `${artist.id}: JA BOOKING表示判定`);
  assert.equal(en.includes('artist-booking'), Boolean(expected), `${artist.id}: EN BOOKING表示判定`);
  if (expected) generatedBookingPages++;
}
console.log(`✅ 生成済みページのBOOKING表示判定（${generatedBookingPages}件）`);
console.log('✅ アーティストのBOOKING欄');
