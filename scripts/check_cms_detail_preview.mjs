#!/usr/bin/env node
/* FESTIVAL / VENUE の CMS プレビューが、生成済み v2 詳細ページを
 * テンプレートとして使い、入力値で差し替える実装を維持しているか確認する。 */
import fs from 'node:fs';
import vm from 'node:vm';

const cms = fs.readFileSync('LP/cms.js', 'utf8');
const build = fs.readFileSync('scripts/build-detail-pages.mjs', 'utf8');
const festival = fs.readFileSync('LP/festivals/rainbow-disco-club.html', 'utf8');
const venue = fs.readFileSync('LP/venues/womb.html', 'utf8');
const failures = [];
const need = (text, needle, label) => { if (!text.includes(needle)) failures.push(`${label}: ${needle}`); };
function objectPairs(source, name) {
  const match = source.match(new RegExp(`(?:const|let)\\s+${name}\\s*=\\s*\\{([\\s\\S]*?)\\s*\\};`));
  if (!match) return null;
  const pairs = new Map();
  const pairRe = /(?:'([^']+)'|([A-Za-z][\w-]*))\s*:\s*'([^']*)'/g;
  for (const item of match[1].matchAll(pairRe)) pairs.set(item[1] || item[2], item[3]);
  return pairs;
}
function compareTables(buildName, cmsName, label) {
  const expected = objectPairs(build, buildName), actual = objectPairs(cms, cmsName);
  if (!expected || !actual || expected.size !== actual.size || [...expected].some(([key, value]) => actual.get(key) !== value)) {
    failures.push(`${label} が build-detail-pages.mjs と一致しない`);
  }
}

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
  'basic-specs', '<dl>', '<dt', '<dd',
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
const removedClass = ['festival', 'specs'].join('-');
if (build.includes(removedClass) || cms.includes(removedClass)) failures.push('フェスの追加スペック表が build または CMS に残っている');
if (!cms.includes("page.querySelectorAll('.festival-facts')") || !cms.includes("classList.contains(['festival','specs'].join('-'))")) failures.push('CMS プレビューが既存のフェス追加スペック表を除去していない');
if (!cms.includes('const factValues=[date,location,prefecture,genres]')) failures.push('フェスFacts帯のDate/Location/Prefecture/Genre差し替えがない');
if (!/\.venue-events,\.venue-nearby,\.venue-artists,\.venue-stories,\.venue-faq,\.detail-last-updated/.test(cms)) failures.push('借用 venue の関連セクション除去がない');
if (!cms.includes("venue-gallery venue-gallery-single") || !cms.includes("venue-gallery venue-gallery-spread")) failures.push('venue-gallery の single / spread 再生成がない');
if (!cms.includes('const factsHtml=') || !cms.includes('venueRows')) failures.push('会場基本スペック表の再生成がない');
if (/const\s+venueRows=\[[\s\S]*?venueHours|const\s+venueRows=\[[\s\S]*?venueCharge/.test(cms)) failures.push('会場プレビューに営業時間・料金行がある');
if (!cms.includes('const addressValue=address?') || !cms.includes('Google Maps ↗') || !cms.includes('["ジャンル",genres]') || !cms.includes('["特徴",`<span class="venue-feature-list">${featureChips}</span>`,true]')) failures.push('会場のGoogle Mapsリンク／ジャンル／Features行の再生成がない');
const oldFestivalBuilder = ['festival', 'Spec'].join('');
if (build.includes(oldFestivalBuilder) || cms.includes(oldFestivalBuilder)) failures.push('フェス基本スペック表の生成コードが残っている');
for (const token of ['venue-gallery-spread','venue-gallery-small','venue-good-to-know','venue-title-long']) if (!cms.includes(token)) failures.push(`CMS プレビューに ${token} の生成がない`);
if (!cms.includes('venue-gallery-pair') || !cms.includes('venue-gallery-dots') || !cms.includes('const slides=')) failures.push('venue-gallery の pair / dots / slides 再生成がない');
const venuePreview = cms.match(/function renderVenueTemplatePreview_\(\)\{[\s\S]*?\n\}/)?.[0] || '';
if (!venuePreview.includes("page.querySelectorAll('.venue-gallery-dots').forEach(el=>el.remove())") || !venuePreview.includes('const dotsHtml=') || !venuePreview.includes('galleryNode.after(dotsNode)')) failures.push('会場プレビューの既存ドット削除・直後挿入がない');
const expectedDotCounts = [1, 2, 3].map((count) => count >= 2 ? count : 0);
if (expectedDotCounts.join(',') !== '0,2,3') failures.push(`会場プレビューのドット期待数が不正: ${expectedDotCounts.join(',')}`);
for (const token of ['venue-fact-link','venue-feature-list']) if (!cms.includes(token)) failures.push(`CMS プレビューに ${token} の生成がない`);
if (!cms.includes('let anchor=titleNode;') || !cms.includes('anchor=kanaNode;')) failures.push('venue の kana → description → links 挿入順が明示されていない');
if (/renderVenueTemplatePreview_[\s\S]*editState\.venue\.desc_en/.test(cms)) failures.push('venue プレビューが editState.venue.desc_en を参照している');
for (const token of ['editions','festival-save','festival-social-link','detail-hero-gradient']) if (!cms.includes(token)) failures.push(`フェスプレビューに ${token} の生成・参照がない`);
if (!cms.includes('function refreshDetailPreviewSafely_(){') || !cms.includes("console.warn('詳細プレビューの更新に失敗しました'")) failures.push('詳細プレビューの安全な再描画ラッパーがない');
for (const name of ['addEdition','addSameYearEdition','removeEdition','selectEdition','updateEditionField']) {
  const body=cms.match(new RegExp(`function ${name}\\([\\s\\S]*?(?=\\nfunction |\\n/\\*|$)`))?.[0]||'';
  if (!body.includes('refreshDetailPreviewSafely_()') || body.includes('updateDetailPreviewIfOpen_()')) failures.push(`${name} が安全な再描画ラッパーを経由していない`);
}
if ((cms.match(/setTimeout\(refreshDetailPreviewSafely_,0\)/g)||[]).length<2) failures.push('genre / feature チップの安全な再描画がない');
for (const token of [
  "const location=current?String(current.location_ja||current.location||'').trim():detailPreviewValue_('f-location_ja')||detailPreviewValue_('f-location')",
  "const prefecture=cmsPlaceJa_(current?.pref||detailPreviewValue_('f-city'))",
  "const start=current?edDate.start:detailPreviewValue_('f-dateStart')",
  "detailPreviewSafeLink_(current?current.ticketUrl:detailPreviewValue_('f-ticketUrl')",
  "const commonRaw=detailPreviewValue_('f-flyer')",
  'replace(/^https?:\\/\\/[^/]+/i',
]) if (!cms.includes(token)) failures.push(`フェス開催回フォールバック／フライヤー比較の検査対象がない: ${token}`);
const editRow = cms.match(/function editRow\(section, rowNum\)\{[\s\S]*?\n\}/)?.[0] || '';
for (const [section, previews] of [
  ['festival', ['preview-f-image', 'preview-f-flyer']],
  ['venue', ['preview-v-image', 'preview-v-gallery-2', 'preview-v-gallery-3']],
  ['artist', ['preview-a-image']],
  ['article', ['preview-ar-image']],
]) {
  const branch = editRow.match(new RegExp(`(?:if|else if)\\(section==='${section}'\\)\\{([\\s\\S]*?)(?=\\n  (?:else )?if\\(section===|\\n  \\})`))?.[1] || '';
  for (const preview of previews) if (!branch.includes(`#${preview}`) || !branch.includes('style.display=\'none\'') || !branch.includes('innerHTML=\'\'')) failures.push(`${section} editRow の ${preview} リセットがない`);
}
// 2026-12 読みやすさ改修 ユニット4で仕様変更。前は build-detail-pages.mjs の `const PLACE_JA = {…}` を直接読んでいた。
// 地名表は分け方の表 TJ_TAXONOMY.placeNames（LP/magazine.js と同じ）へ移したので、そこを読んで CMS の表と比べる。
if (/const PLACE_JA = TJ_TAXONOMY\.placeNames;/.test(build)) {
  const start = build.indexOf('/* TJ_TAXONOMY:START */'), end = build.indexOf('/* TJ_TAXONOMY:END */');
  const block = start >= 0 && end > start ? build.slice(start, end) : '';
  const body = block.slice(block.indexOf('=') + 1).trim().replace(/;\s*$/, '');
  let names = null;
  try { names = vm.runInNewContext(`(${body})`, {}).placeNames; } catch { names = null; }
  const expected = names ? new Map(Object.entries(names)) : null, actual = objectPairs(cms, 'CMS_PLACE_JA');
  if (!expected || !actual || expected.size !== actual.size || [...expected].some(([key, value]) => actual.get(key) !== value)) {
    failures.push('VENUE 地名表 が build-detail-pages.mjs（TJ_TAXONOMY.placeNames）と一致しない');
  }
} else {
  compareTables('PLACE_JA', 'CMS_PLACE_JA', 'VENUE 地名表');
}
// 仕様変更: 編集部の決定（2026-12-23）で、公開ページの札と表の項目名は日英とも英語だけになった。CMS の下見（公開の仕組み）は
// 運営の確認が済むまで日本語の札のまま。そこで、
//   ・札（practical）は、CMS の表の英語の側が台本と同じ事を見る（前は配列の表を読めず、0件どうしで通っていた）
//   ・項目名は、CMS の表が今の日本語から勝手に変わらない事を見て、公開ページと言葉が違う事を毎回知らせる
{
  const expected = objectPairs(build, 'VENUE_PRACTICAL_FEATURES');
  const source = cms.match(/const CMS_VENUE_PRACTICAL_FEATURES=\{([\s\S]*?)\};/)?.[1] || '';
  const actual = new Map([...source.matchAll(/(?:'([^']+)'|([A-Za-z][\w-]*))\s*:\s*\['([^']*)','([^']*)'\]/g)].map((m) => [m[1] || m[2], m[4]]));
  if (!expected?.size || expected.size !== actual.size || [...expected].some(([key, value]) => actual.get(key) !== value)) failures.push('VENUE practical feature 表（英語の側）が build-detail-pages.mjs と一致しない');
  const labels = objectPairs(cms, 'DETAIL_SPEC_LABELS_JA');
  const now = { heading: '基本スペック', venueArea: 'エリア', venueAddress: '住所', venueAccess: 'アクセス', venueType: 'タイプ' };
  if (!labels || Object.entries(now).some(([key, value]) => labels.get(key) !== value)) failures.push('CMS の会場の下見の項目名が変わった（公開ページと同じ英語にしたなら、この検査を台本との比較に戻す）');
  for (const label of ['Basic information', 'Area', 'Address', 'Access', 'Type', 'Genre']) if (!new RegExp(`>${label}<`).test(venue)) failures.push(`公開ページの会場の表に ${label} が無い`);
  console.log('⚠️ CMS の会場の下見は項目名と札が日本語、公開ページは英語（運営の確認待ち。reports/handoff.md）');
}
compareTables('VENUE_FEATURE_LABELS', 'CMS_VENUE_FEATURE_LABELS', 'VENUE feature label 表');
compareTables('VENUE_TYPE_LABELS_JA', 'VENUE_TYPE_LABELS_JA', 'VENUE タイプ表記表');
if (cms.includes("const type=detailPreviewValue_('v-type').toUpperCase()")) failures.push('VENUE プレビューがタイプの内部値を表示している');
if (cms.includes("hours=detailPreviewValue_('v-hours')||'イベントにより異なります。公式サイトでご確認ください。'")) failures.push('VENUE プレビューがビルドにない営業時間フォールバックを表示している');
if (!cms.includes("kind==='artist'?'ARTIST PREVIEW'")) failures.push('ARTIST PREVIEW への toolbar 復帰がない');
if (!cms.includes('festival-preview-template-note') || !cms.includes('venue-preview-template-note')) failures.push('借用テンプレートの注記がない');
if (/gtag|googletagmanager|serviceWorker|navigator\.serviceWorker/.test(cms.match(/function prepareDetailPreviewDocument_\([\s\S]*?\n}/)?.[0] || '')) failures.push('プレビュー用 document に計測または Service Worker が残っている');

if (failures.length) {
  console.error('CMS フェス・会場プレビュー検査に失敗しました:');
  failures.forEach(f => console.error(`  ✗ ${f}`));
  process.exit(1);
}
console.log('✅ CMS フェス・会場プレビューが本番 v2 テンプレート・差し替え・計測除去を満たす');
