#!/usr/bin/env node
/* TOP の件数の1行（「掲載中 フェス N・アーティスト N・会場 N」）を確かめる。
   2026-12 読みやすさ改修で仕様変更。前はトップのアーティストの欄（Playing soon・6人・Shuffle）が
   出演予定を優先し、品切れ時も補充できるかを見ていた。運営の決定（トップの演出と欄を減らす）でアーティストと会場の欄を
   トップから外し、件数の1行から各一覧へ行く形にしたので、次を確かめる形に書き換えた。
   1. アーティストの数が data-hub.js の ARTISTS の数と同じで、/artists.html（英語は /en/artists.html）へリンクしている。
   2. フェス・会場の数も FESTIVALS・VENUES の数と同じで、それぞれの一覧へリンクしている。
   3. 数は手で書かず、データから数えている（データを3人に減らした模擬で 3 と出る。index.html の欄は空）。 */
import fs from 'node:fs';
import vm from 'node:vm';

const failures = [];
const top = fs.readFileSync('LP/top-phase2.js', 'utf8');
const dataSource = fs.readFileSync('LP/data-hub.js', 'utf8');
const magazineSource = fs.readFileSync('LP/magazine.js', 'utf8');
function jsonConstant(name) {
  const line = dataSource.split('\n').find((entry) => entry.startsWith(`const ${name} = `));
  if (!line) throw new Error(`${name} が data-hub.js にありません`);
  return JSON.parse(line.slice(`const ${name} = `.length, -1));
}
const artists = jsonConstant('ARTISTS');
const festivals = jsonConstant('FESTIVALS');
const venues = jsonConstant('VENUES');
function sourceWith(name, value) {
  const prefix = `const ${name} = `;
  return dataSource.split('\n').map((line) => line.startsWith(prefix) ? `${prefix}${JSON.stringify(value)};` : line).join('\n');
}
function render(lang, source) {
  const elements = new Map();
  function element(key) {
    if (!elements.has(key)) {
      const node = {key, innerHTML: '', textContent: '', hidden: false, dataset: {}, classList: {add() {}, remove() {}}, style: {},
        addEventListener() {}, setAttribute() {}, getAttribute() { return null; },
        querySelector(selector) { return element(selector); }, querySelectorAll() { return []; }};
      elements.set(key, node);
    }
    return elements.get(key);
  }
  const document = {documentElement: {lang}, getElementById(id) { return element('#' + id); }, querySelector(selector) { return element(selector); }, querySelectorAll() { return []; }};
  const window = {TJ_LANG: lang, matchMedia() { return {matches: false}; }, addEventListener() {}};
  window.window = window;
  const context = vm.createContext({console, document, window, Set, Map, Date, Math, String, Object, Array, Number, JSON, encodeURIComponent});
  vm.runInContext(source, context, {filename: 'LP/data-hub.js'});
  vm.runInContext(magazineSource, context, {filename: 'LP/magazine.js'});
  vm.runInContext(top, context, {filename: 'LP/top-phase2.js'});
  return element('#top2-counts').innerHTML;
}
function check(label, html, lang, counts) {
  const p = lang === 'en' ? '/en' : '';
  const expected = lang === 'en'
    ? [[`${p}/festivals.html`, `${counts.f} festival${counts.f === 1 ? '' : 's'}`], [`${p}/artists.html`, `${counts.a} artist${counts.a === 1 ? '' : 's'}`], [`${p}/venues.html`, `${counts.v} venue${counts.v === 1 ? '' : 's'}`]]
    : [['/festivals.html', `フェス ${counts.f}`], ['/artists.html', `アーティスト ${counts.a}`], ['/venues.html', `会場 ${counts.v}`]];
  const links = [...html.matchAll(/<a href="([^"]+)">([^<]+)<\/a>/g)].map((match) => [match[1], match[2]]);
  if (JSON.stringify(links) !== JSON.stringify(expected)) failures.push(`${label}: ${JSON.stringify(links)} / 期待 ${JSON.stringify(expected)}`);
  if (!html.includes(lang === 'en' ? 'Listed' : '掲載中')) failures.push(`${label}: 「${lang === 'en' ? 'Listed' : '掲載中'}」が無い`);
}
const real = {f: festivals.length, a: artists.length, v: venues.length};
check('実データ JA', render('ja', dataSource), 'ja', real);
check('実データ EN', render('en', dataSource), 'en', real);
check('アーティスト3人の模擬', render('ja', sourceWith('ARTISTS', artists.slice(0, 3))), 'ja', {...real, a: 3});
check('アーティスト1人の模擬 EN', render('en', sourceWith('ARTISTS', artists.slice(0, 1))), 'en', {...real, a: 1});
for (const file of ['LP/index.html', 'LP/en/index.html']) {
  const html = fs.readFileSync(file, 'utf8');
  if (!html.includes('<p class="top2-counts" id="top2-counts"></p>')) failures.push(`${file}: 件数の欄が空の入れ物になっていない（数を手で書かない）`);
  if (html.includes('top2-artist-grid') || html.includes('top2-shuffle')) failures.push(`${file}: 外したアーティストの欄が残っている`);
}
if (failures.length) {
  console.error('TOP の件数の1行に問題があります:');
  failures.forEach((failure) => console.error(`  ✗ ${failure}`));
  process.exit(1);
}
console.log(`✅ TOP 件数の1行: フェス ${real.f}・アーティスト ${real.a}・会場 ${real.v}（JA/EN、各一覧へのリンク、データを減らした模擬でも数が追従）`);
