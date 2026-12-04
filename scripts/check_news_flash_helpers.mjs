#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync('LP/cms.js', 'utf8');
const fmtDateStart = source.indexOf('function fmtDate(d){');
const fmtDateEnd = source.indexOf('\nfunction buildArtistsJs', fmtDateStart);
assert(fmtDateStart >= 0, 'fmtDate の定義開始が LP/cms.js から切り出せません');
assert(fmtDateEnd > fmtDateStart, 'fmtDate の定義終了が LP/cms.js から切り出せません');
const fmtDateSource = source.slice(fmtDateStart, fmtDateEnd).trim();
assert(fmtDateSource.endsWith('}'), 'fmtDate の関数全体を LP/cms.js から切り出せません');
const start = source.indexOf('function newsFlashNormalize_');
const end = source.indexOf('function lineupArtistKey', start);
assert(start >= 0 && end > start, 'NEWS_FLASH helper block が見つかりません');
const calls = {uploadImage: [], uploadArticleImageFile: [], insertImageAtCursor: []};
const elements = {
  'news-flash-canvas': {toBlob(callback, type, quality) { callback({type, quality, size: 1}); }},
  'news-flash-image-error': {textContent: ''},
  'ar-id': {value: 'news-flash-test'},
  'preview-ar-image': {scrollIntoView(options) { this.scrollOptions = options; }}
};
const context = {
  window: {},
  console,
  File: class FileStub extends Blob {
    constructor(parts, name, options) { super(parts, options); this.name = name; }
  },
  document: {
    getElementById(id) { return elements[id] || null; },
    addEventListener() {}
  },
  uploadImage(...args) { calls.uploadImage.push(args); },
  uploadArticleImageFile(...args) { calls.uploadArticleImageFile.push(args); },
  insertImageAtCursor(...args) { calls.insertImageAtCursor.push(args); }
};
vm.createContext(context);
vm.runInContext(fmtDateSource, context, {filename: 'LP/cms.js:fmtDate'});
vm.runInContext(source.slice(start, end), context, {filename: 'LP/cms.js:NEWS_FLASH'});
const api = context.window.TJNewsFlash;
assert(api, 'window.TJNewsFlash が公開されていません');
assert.equal(api.contains('DJ ＮＯＢＵ', 'DJ NOBU'), true);
assert.equal(api.contains('日程は2027年5月3日です', '2027年5月3日'), true);
const verification = api.verifyDraft({artists:['DJ ＮＯＢＵ','NOT IN SOURCE'], facts:[{field:'date',quote:'2027年5月3日'},{field:'bad',quote:'存在しない'}]}, 'DJ NOBUの出演が決定。日程は2027年5月3日です。');
assert.deepEqual(verification.artists, ['DJ ＮＯＢＵ']);
assert.deepEqual(verification.rejectedArtists, ['NOT IN SOURCE']);
assert.equal(verification.facts[0].ok, true);
assert.equal(verification.facts[1].ok, false);
assert.equal(api.buildSlug('Rural Fest', 'lineup', '2027-05-03'), 'rural-fest-lineup-20270503');
assert.equal(api.selectBackground({id:'rural', image:'images/festival.webp', flyer:'images/old.webp'}, [{FESTIVAL_ID:'rural',EDITION:'2026',FLYER:'images/2026.webp'},{FESTIVAL_ID:'rural',EDITION:'2027',FLYER:'images/2027.webp'}]), 'images/2027.webp');
assert.equal(api.selectBackground({id:'rural', image:'images/festival.webp', flyer:'images/old.webp'}, []), 'images/festival.webp');
assert.equal(api.selectBackground({id:'rural', flyer:'images/old.webp'}, []), 'images/old.webp');
assert.equal(api.formatDate('2027-07-16/2027-07-19'), '2027.07.16 – 07.19');
assert.equal(api.formatDate('2027-07-16'), '2027.07.16');
assert.equal(api.formatDate('2026-12-31/2027-01-02'), '2026.12.31 – 2027.01.02');
assert.equal(api.formatDate(' not-a-date '), 'not-a-date');
assert.equal(api.formatDate(''), '');
await context.useNewsFlashImage();
assert.equal(calls.uploadImage.length, 1);
assert.equal(calls.uploadImage[0][1], 'article');
assert.equal(calls.uploadImage[0][2], 'ar');
assert.equal(calls.uploadImage[0][0].value, '');
assert.equal(calls.uploadImage[0][0].files.length, 1);
assert.equal(calls.uploadImage[0][0].files[0].type, 'image/webp');
assert.equal(calls.uploadArticleImageFile.length, 0);
assert.equal(calls.insertImageAtCursor.length, 0);
assert.equal(elements['preview-ar-image'].scrollOptions.block, 'center');

calls.uploadImage.length = 0;
elements['ar-id'].value = '  ';
elements['news-flash-image-error'].textContent = '';
await context.useNewsFlashImage();
assert.equal(calls.uploadImage.length, 0);
assert.equal(elements['news-flash-image-error'].textContent, '先に記事のID（URL slug）を入れてください。下書きを作ると自動で入ります');
console.log('✅ NEWS_FLASH verification helpers');
