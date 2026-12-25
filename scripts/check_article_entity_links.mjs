#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { articleEntityRefWarnings, articleExplicitVenueIds, articleRefIds, articleVenueMarkIds, prioritizeEntityArticles, VENUE_AUTO_MATCH_EXCLUDE, venueAutoMatchName, venueNameMatches, venueStoryNames } from './lib/article-entity-links.mjs';
import { isArticleLive } from './article-visibility.mjs';

const articles = [
  { id: 'automatic', status: 'published', title: 'DJ NOBU story' },
  { id: 'explicit', status: 'published', artistIds: 'dj-nobu, wata-igarashi' },
  { id: 'venue-explicit', status: 'published', venueIds: ['womb'] },
  { id: 'draft', status: 'draft', artistIds: 'dj-nobu' },
  { id: 'missing', status: 'published', artistIds: 'does-not-exist' },
];
assert.deepEqual(articleRefIds(articles[1], 'artistIds'), ['dj-nobu', 'wata-igarashi']);
assert.deepEqual(articleRefIds({ artistIds: ['a', ' a ', 'bad_id', ''] }, 'artistIds'), ['a']);
assert.deepEqual(articleEntityRefWarnings(
  '\n    artistIds: ["known", "missing"],',
  '\n    id: "known",',
  'artistIds',
), ['missing']);
assert.deepEqual(articleEntityRefWarnings(
  '\n    artistIds: ["known"],',
  '\n    id: "known",',
  'artistIds',
), []);
assert.deepEqual(prioritizeEntityArticles(articles, 'dj-nobu', 'artistIds', (article) => article.id === 'automatic').map((a) => a.id), ['explicit', 'automatic']);
assert.deepEqual(prioritizeEntityArticles(articles, 'womb', 'venueIds', () => false).map((a) => a.id), ['venue-explicit']);

const cms = fs.readFileSync('LP/cms.js', 'utf8');
const festivalPayloads = (cms.match(/festivalId:g\('ar-festivalId'\)/g) || []).length;
const artistPayloads = (cms.match(/artistIds:g\('ar-artistIds'\)/g) || []).length;
const venuePayloads = (cms.match(/venueIds:g\('ar-venueIds'\)/g) || []).length;
assert.equal(festivalPayloads, 2, 'article save payload count changed unexpectedly');
assert.equal(artistPayloads, festivalPayloads);
assert.equal(venuePayloads, festivalPayloads);
assert.match(cms, /'artistIds','venueIds'/);
assert.match(cms, /const ARTICLE_FIELDS = \[[\s\S]*'artistIds','venueIds'/);
assert.match(cms, /matchAll\(\/\\n    id: "\(\[a-z0-9-\]\+\)"\/g\)/);
assert.doesNotMatch(cms, /status: "draft"/);
/* SEO A7（2026-12 読みやすさ改修で仕様変更。前は会場の Stories の自動判定を見ていなかった。
   判定は「会場名が文字の一部に含まれるか（大文字小文字を区別しない）」だった）:
   会場の自動判定は大文字小文字を区別した単語としての一致だけ。普通の英単語と同じ名前の会場は自動判定しない。 */
assert.equal(venueNameMatches('community and unity in the United States', 'UNIT'), false);
assert.equal(venueNameMatches('2025年4月のWOMB、', 'CIRCUS OSAKA'), false);
assert.equal(venueNameMatches('MUTEK.JP 2025 | WWWとO-EASTで', 'WWW'), true);
assert.equal(venueNameMatches('visit www.example.com', 'WWW'), false);
assert.equal(venueNameMatches('<p>Precious Hall「ARCHIV」</p>', 'Precious Hall'), true);
assert.equal(venueNameMatches('Precious Halls', 'Precious Hall'), false);
assert.equal(venueNameMatches('precious hall', 'Precious Hall'), false);
assert.equal(venueNameMatches('<p>suns Music Club &amp; Bar</p>', 'suns Music Club & Bar'), true);
// 書いた形のままで普通の文に出る名前（全部小文字・頭だけ大文字の1語）は自動判定から外す
for (const name of ['Enter', 'Mago', 'about', 'Buddha', 'daphnia']) {
  assert.equal(venueAutoMatchName(name), '', `${name} は自動判定から外す`);
  assert.equal(venueNameMatches(`${name} tonight`, name), false);
}
// 全部大文字の名前は外さない（2026-12 検収で仕様変更。前は UNIT・VENT・SPREAD・THE ROOM も外していた）。
// 大文字小文字を区別するので、普通の英単語には当たらず、会場名として書かれた所には当たる
for (const [name, prose, venueText] of [['UNIT', 'a unit of the community', '代官山UNIT'], ['VENT', 'an air vent at the event', 'at VENT in Omotesando'], ['SPREAD', 'the news spread fast', 'SPREAD（下北沢）'], ['THE ROOM', 'into the room', 'THE ROOM in Shibuya']]) {
  assert.equal(venueAutoMatchName(name), name, `${name} は自動判定に入れる`);
  assert.equal(venueNameMatches(prose, name), false, `${name} が普通の文「${prose}」に当たらない`);
  assert.equal(venueNameMatches(venueText, name), true, `${name} が「${venueText}」に当たる`);
}
// 会場の紹介文が大文字小文字だけ違う書き方をしていれば、その書き方も自動判定に使う（2026-12 main 取り込みの段で追加。
// 名前は BONOBO、紹介文と記事では bar bonobo と書くため、関係のある記事が出なくなっていた）。頭だけ大文字の1語は足さない
assert.deepEqual(venueStoryNames({ name: 'BONOBO', desc: 'bar bonoboは神宮前のバー', desc_en: 'bonobo is a DJ bar' }), ['BONOBO', 'bonobo']);
assert.deepEqual(venueStoryNames({ name: 'TRIANGLE', desc_en: 'Triangle is a club in Osaka' }), ['TRIANGLE']);
assert.deepEqual(venueStoryNames({ name: 'Enter', desc_en: 'ENTER is a bar' }), []);
assert.deepEqual(venueStoryNames({ name: 'UNIT', desc_en: 'UNIT in Daikanyama' }), ['UNIT']);
assert.equal(venueStoryNames({ name: 'BONOBO', desc: 'bar bonobo' }).some((n) => venueNameMatches('HOBO BRAZIL of bar bonobo', n)), true);
assert.deepEqual(prioritizeEntityArticles([{ id: 'x', status: 'published', title: 'Enter the room', venueIds: [] }], 'enter', 'venueIds',
  (article) => venueNameMatches(article.title, 'Enter')).map((a) => a.id), []);

/* 本文の [[venue:id|…]] の印は、venueIds と同じ明示の指定（2026-12 仕様変更。前は venueIds だけを明示と数えていた）。
   印の読み方は、本文の印をリンクに変える所と同じ（小文字の id。日英どちらの本文でもよい）。
   印が無ければ、大文字小文字だけ違う書き方や、自動判定から外した会場の名前には、今までどおり当たらない。 */
assert.deepEqual(articleVenueMarkIds({ body: '<p>[[venue:mitsuki|Mitsuki]]と[[venue:vent]]、[[artist:womb]]</p>', body_en: '[[venue:mitsuki]] [[venue:club-metro|METRO]]' }), ['mitsuki', 'vent', 'club-metro']);
assert.deepEqual(articleVenueMarkIds({ body: '[[venue:MITSUKI]] [[venue:]] [venue:vent] /venues/womb.html', body_en: null }), []);
assert.deepEqual(articleExplicitVenueIds({ venueIds: ['womb'], body: '[[venue:womb|WOMB]] [[venue:mitsuki]]' }), ['womb', 'mitsuki']);
const markArticles = [
  { id: 'plain', status: 'published', body: 'at Mitsuki, Enter the room' },
  { id: 'draft-mark', status: 'draft', body: '[[venue:mitsuki]]' },
  { id: 'ja-mark', status: 'published', body: '[[venue:mitsuki|Mitsuki]] [[venue:enter]]' },
  { id: 'en-mark', status: 'published', body_en: '[[venue:mitsuki|Mitsuki]]' },
];
assert.deepEqual(prioritizeEntityArticles(markArticles, 'mitsuki', 'venueIds', () => false).map((a) => a.id), ['ja-mark', 'en-mark']);
assert.deepEqual(prioritizeEntityArticles(markArticles, 'enter', 'venueIds', () => false).map((a) => a.id), ['ja-mark']);
assert.deepEqual(prioritizeEntityArticles(markArticles, 'mitsuki', 'artistIds', () => false), [], '会場の印は会場だけに効く');

// 生成された会場ページの Stories を、記事のデータと突き合わせる（日英）。
const LP = path.join(process.cwd(), 'LP');
const ctx = {};
vm.createContext(ctx);
new vm.Script(`${fs.readFileSync(path.join(LP, 'data.js'), 'utf8')}\n;globalThis.__out={VENUES,ARTICLES};`).runInContext(ctx);
const { VENUES, ARTICLES } = ctx.__out;
const articleById = new Map(ARTICLES.map((a) => [String(a.id), a]));
const storyFailures = [];
let storyPairs = 0;
let markPairs = 0;
const STORIES_MAX = 3;   // 会場ページの Stories の本数（prioritizeEntityArticles の初期値と同じ）
for (const venue of VENUES) {
  for (const dir of ['venues', 'en/venues']) {
    const file = path.join(LP, dir, `${venue.id}.html`);
    if (!fs.existsSync(file)) continue;
    const html = fs.readFileSync(file, 'utf8');
    const section = html.match(/<section class="artist-stories venue-stories">[\s\S]*?<\/section>/)?.[0] || '';
    const ids = [...new Set([...section.matchAll(/href="(?:\/en)?\/articles\/([^".]+)\.html"/g)].map((m) => m[1]))];
    for (const id of ids) {
      storyPairs += 1;
      const article = articleById.get(id);
      if (!article || !isArticleLive(article)) { storyFailures.push(`${dir}/${venue.id}: 公開されていない記事 ${id}`); continue; }
      const explicit = articleExplicitVenueIds(article).includes(String(venue.id).toLowerCase());
      const names = venueStoryNames(venue);
      const word = [article.title, article.title_en, article.body, article.body_en].some((value) => names.some((n) => venueNameMatches(value, n)));
      if (!explicit && !word) storyFailures.push(`${dir}/${venue.id}: 会場名が単語として出てこない記事 ${id}`);
    }
    // 本文に会場の印がある記事は、その会場のページの Stories に出る（2026-12 で追加）。
    // 明示の指定の記事が3本を超える時だけ、3本とも明示の記事である事を見る（全部は入らないため）
    const venueId = String(venue.id).toLowerCase();
    const explicitArticles = ARTICLES.filter((a) => isArticleLive(a) && articleExplicitVenueIds(a).includes(venueId));
    for (const article of explicitArticles.filter((a) => articleVenueMarkIds(a).includes(venueId))) {
      markPairs += 1;
      if (ids.includes(String(article.id))) continue;
      if (explicitArticles.length > STORIES_MAX && ids.length === STORIES_MAX && ids.every((id) => explicitArticles.some((a) => String(a.id) === id))) continue;
      storyFailures.push(`${dir}/${venue.id}: 本文に [[venue:${venueId}]] の印がある記事 ${article.id} が Stories に出ていない`);
    }
    // 自動判定から外した会場（2026-12 検収で仕様変更。前は unit だけを見ていた）は、明示の指定（venueIds か本文の印）の記事だけ
    if (!venueAutoMatchName(venue.name) && ids.length && !ids.every((id) => articleExplicitVenueIds(articleById.get(id)).includes(venueId))) {
      storyFailures.push(`${dir}/${venue.id}: 自動判定から外した会場に、venueIds も本文の印も無い記事が Stories に出ている（${ids.join(', ')}）`);
    }
  }
}
assert.deepEqual(storyFailures, [], storyFailures.join('\n'));
console.log(`venue stories: ${storyPairs} 組（日英）すべて venueIds・本文の印・単語としての一致のどれか`);
console.log(`venue marks: ${markPairs} 組（日英）すべて Stories に出ている`);

// 新しい会場の名前が普通の英単語なら知らせる（辞書がある環境だけ。止めない。外すかは人が決めて上の一覧に足す）
const DICT = '/usr/share/dict/words';
if (fs.existsSync(DICT)) {
  const words = new Set(fs.readFileSync(DICT, 'utf8').split('\n').map((w) => w.trim().toLowerCase()).filter(Boolean));
  const excluded = new Set(VENUE_AUTO_MATCH_EXCLUDE.map((n) => n.toLowerCase()));
  // 全部大文字の名前は大文字小文字の区別で普通の文に当たらないので数えない（全部小文字か頭だけ大文字の1語だけ）
  const newWords = VENUES.map((v) => String(v.name || '').trim()).filter((n) => /^[A-Za-z]+$/.test(n) && (n === n.toLowerCase() || /^[A-Z][a-z]+$/.test(n)) && words.has(n.toLowerCase()) && !excluded.has(n.toLowerCase()));
  if (newWords.length) console.log(`⚠ 普通の英単語と同じ名前の会場が自動判定に入っている（VENUE_AUTO_MATCH_EXCLUDE に足すか決める）: ${newWords.join(', ')}`);
}
console.log('article entity links: ok');
