#!/usr/bin/env node
/* FESTIVAL / VENUE の CMS プレビューが、生成済み v2 詳細ページを
 * テンプレートとして使い、入力値で差し替える実装を維持しているか確認する。 */
import fs from 'node:fs';

const cms = fs.readFileSync('LP/cms.js', 'utf8');
const build = fs.readFileSync('scripts/build-detail-pages.mjs', 'utf8');
const festival = fs.readFileSync('LP/festivals/rainbow-disco-club.html', 'utf8');
const venue = fs.readFileSync('LP/venues/womb.html', 'utf8');
const failures = [];
const need = (text, needle, label) => { if (!text.includes(needle)) failures.push(`${label}: ${needle}`); };

for (const [label, needle] of [
  ['FESTIVAL の no-store 取得', "fetch(`/${prefix}/${encodeURIComponent(id)}.html`,{cache:'no-store'})"],
  ['v2 テンプレート判定', ".festival-detail-page.festival-design-v2"],
  ['VENUE v2 テンプレート判定', ".detail-page.venue-detail.venue-detail-v2"],
  ['iframe の srcdoc 表示', "iframe.srcdoc='<!doctype html>'"],
  ['計測 script の除去', 'script[type="application/ld+json"]'],
  ['lang-toggle.js 以外の script 除去', '/\\/lang-toggle\\.js(?:\\?|$)/'],
  ['簡易表示フォールバック', 'renderFestivalPreview():renderVenuePreview()'],
  ['入力中の再描画', 'updateDetailPreviewIfOpen_'],
]) need(cms, needle, label);

for (const token of [
  'festival-detail-hero', 'detail-hero-image', 'festival-hero-title', 'festival-facts',
  'festival-actions', 'festival-overview-copy', 'festival-flyer-wrap', 'festival-access',
  'venue-gallery', 'venue-head-meta', 'venue-title', 'venue-kana', 'venue-links', 'venue-facts',
]) {
  if (!build.includes(token)) failures.push(`build-detail-pages.mjs にクラス ${token} がない`);
  if (!cms.includes(token)) failures.push(`CMS プレビューにクラス ${token} がない`);
}
if (!festival.includes('festival-detail-page festival-design-v2')) failures.push('生成済み festival に v2 クラスがない');
if (!venue.includes('detail-page venue-detail venue-detail-v2')) failures.push('生成済み venue に v2 クラスがない');
for (const token of ['festival-hero-title','festival-facts','festival-overview-copy','festival-flyer-wrap']) {
  if (!festival.includes(token)) failures.push(`生成済み festival に差し替え対象 ${token} がない`);
}
for (const token of ['venue-gallery','venue-head-meta','venue-title','venue-description','venue-facts']) {
  if (!venue.includes(token)) failures.push(`生成済み venue に差し替え対象 ${token} がない`);
}
if (!/festival-tab-panel:not\(\.festival-overview-panel\)/.test(cms)) failures.push('借用 festival の動的セクション除去がない');
if (!cms.includes("label==='Lineup' || label==='Editions'")) failures.push('借用 festival の Lineup / Editions fact 除去がない');
if (!/\.venue-events,\.venue-nearby,\.venue-stories,\.venue-faq/.test(cms)) failures.push('借用 venue の関連セクション除去がない');
if (!cms.includes("gallery.classList.contains('venue-gallery-single')")) failures.push('venue-gallery 自身の single 判定がない');
if (!cms.includes('const chargeValue=detailPreviewValue_(\'v-charge\')') || !cms.includes('chargeFact.className=\'fact venue-fact\'')) failures.push('Charge 行の生成・再描画がない');
if (!cms.includes("kind==='artist'?'ARTIST PREVIEW'")) failures.push('ARTIST PREVIEW への toolbar 復帰がない');
if (!cms.includes('festival-preview-template-note') || !cms.includes('venue-preview-template-note')) failures.push('借用テンプレートの注記がない');
if (/gtag|googletagmanager|serviceWorker|navigator\.serviceWorker/.test(cms.match(/function prepareDetailPreviewDocument_\([\s\S]*?\n}/)?.[0] || '')) failures.push('プレビュー用 document に計測または Service Worker が残っている');

if (failures.length) {
  console.error('CMS フェス・会場プレビュー検査に失敗しました:');
  failures.forEach(f => console.error(`  ✗ ${f}`));
  process.exit(1);
}
console.log('✅ CMS フェス・会場プレビューが本番 v2 テンプレート・差し替え・計測除去を満たす');
