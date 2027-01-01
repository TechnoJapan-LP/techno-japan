import { runInNewContext } from 'node:vm';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  articleLinkPath, articleReferenceTitle, renderArticleInlineLink, validateArticleReferences,
  parseEmbedUrl,
  renderEmbed,
  parseEventFields,
  parseProfileFields,
  parseTimelineFields,
  renderSubhead,
  renderArticleShortcodes, siteEventFestival,
  safeUrl,
} from '../LP/article-shortcodes.js';

const cardArticles = [
  { id: 'photo', title: '記事名 | 日本語 | 続き', title_en: 'Article <name> | English', category: 'NEWS', date: '2026-12-18', image: 'images/articles/test.webp' },
  { id: 'text-only', title: '画像なし' },
  { id: 'draft', status: 'draft' },
  { id: 'scheduled', status: 'scheduled' },
];
const articleBlocks = '<p>[[article-card:photo]]</p><p>[[article-list:text-only, photo|注目 &amp; 関連]]</p>';
const articleOptions = { articles: cardArticles, articleId: 'current', lang: 'en' };
const cardsEn = renderArticleShortcodes(articleBlocks, articleOptions).html;
assert.match(cardsEn, /class="tj-article-card has-photo" href="\/en\/articles\/photo.html"/);
assert.match(cardsEn, /loading="lazy"[^>]+width="240" height="160"/);
assert.match(cardsEn, /NEWS · 2026.12.18/);
assert.match(cardsEn, /Article &lt;name&gt;[\s\S]*English/);
assert.match(cardsEn, /注目 &amp; 関連/);
assert.match(cardsEn, /class="tj-article-row"[^>]+text-only.html"><span/);
assert.match(cardsEn, /text-only.html[\s\S]*class="tj-article-row has-photo"/);
const cardsJa = renderArticleShortcodes(articleBlocks, { ...articleOptions, lang: 'ja' }).html;
assert.match(cardsJa, /href="\/articles\/photo.html"[\s\S]*記事名[\s\S]*日本語 \| 続き/);
assert.match(renderArticleShortcodes('<p>[[article-list:photo]]</p>', articleOptions).html, /RELATED ARTICLES/);
assert.deepEqual(articleReferenceTitle(cardArticles[0], 'ja'), { name: '記事名', subtitle: '日本語 | 続き' });
assert.equal(articleReferenceTitle(cardArticles[1], 'en').name, '画像なし');
assert.equal(articleLinkPath('photo', 'en'), '/en/articles/photo.html');
assert.equal(renderArticleInlineLink('photo', 'A &amp; B', cardArticles[0], 'ja'),
  '<a class="entity-link" href="/articles/photo.html">A &amp; B</a>');
assert.equal(renderArticleInlineLink('photo', '', cardArticles[0], 'en'),
  '<a class="entity-link" href="/en/articles/photo.html">Article &lt;name&gt;</a>');
for (const [code, error] of [
  ['article-card:missing', /current.*article-card:missing.*存在しません/],
  ['article-card:current', /current.*article-card:current.*自分自身/],
  ['article-list:photo,draft', /current.*article-list:photo,draft.*公開済み/],
  ['article-list:scheduled', /current.*article-list:scheduled.*公開済み/],
  ['article-card:photo,text-only', /記事IDを1個/],
  ['article-list:' + Array(9).fill('photo').join(','), /記事IDを1〜8個/],
]) {
  const body = `<p>[[${code}]]</p>`;
  assert.throws(() => validateArticleReferences(body, cardArticles, 'current'), error);
  assert.throws(() => renderArticleShortcodes(body, articleOptions), error);
}
assert.throws(() => renderArticleShortcodes('<p>本文 [[article-card:photo]]</p>', articleOptions), /1行・1段落/);

// 項目の並びは [[event|名前|日程|場所|URL|出演者|補足|フェスID]]
const input = 'Intro\n[[event|Epizode|2026-12-28〜2027-01-08|Phu Quoc, Vietnam|https://epizode.com|DJ NOBU;WATA IGARASHI|Techno;House]]\n[[calendar]]';
const rendered = renderArticleShortcodes(input, { lang: 'en' });
assert.equal(rendered.events.length, 1);
assert.equal(rendered.calendars, 1);
assert.match(rendered.html, /class="tj-event"/);
assert.match(rendered.html, /class="tj-calendar"/);
assert.match(rendered.html, /href="#ev-epizode-1"/);
assert.match(rendered.html, /OFFICIAL/);
assert.doesNotMatch(rendered.html, /<p>\s*<article class="tj-event/);
assert.doesNotMatch(rendered.html, /<p>\s*<nav class="tj-calendar/);
assert.doesNotMatch(rendered.html, /\[\[(event|calendar)/);

// 出演者: LINEUP 行として描画され、schema.org の performer が付く
assert.deepEqual(rendered.events[0].artists, ['DJ NOBU', 'WATA IGARASHI']);
assert.deepEqual(rendered.events[0].tags, ['Techno', 'House']);
assert.match(rendered.html, /class="tj-event-lineup"/);
assert.match(rendered.html, /itemprop="performer"/);
assert.match(rendered.html, /DJ NOBU/);
// 出演者が空でも LINEUP 行を出さない（旧5項目形式もこの形で受ける）
const noArtists = parseEventFields('Epizode|2026-12-28|Phu Quoc, Vietnam|https://epizode.com||Techno');
assert.deepEqual(noArtists.artists, []);
assert.doesNotMatch(
  renderArticleShortcodes('[[event|Epizode|2026-12-28|Phu Quoc, Vietnam]]').html,
  /tj-event-lineup/
);
// 出演者名の HTML はエスケープされる
assert.match(
  renderArticleShortcodes('[[event|X|2026-12-28|Tokyo||<b>A</b>]]').html,
  /&lt;b&gt;A&lt;\/b&gt;/
);

assert.throws(
  () => parseEventFields('Name|2026/12/28|Tokyo'),
  /日付が不正/
);
assert.throws(
  () => parseEventFields('Name|2026-12-28|Tokyo|javascript:alert(1)'),
  /URLが不正/
);
assert.throws(
  () => renderArticleShortcodes('No cards here\n[[calendar]]'),
  /eventカードが0件/
);
// 月の絞り込みは「〜」と「..」のどちらでも同じ結果になる
const rangeSource = '[[event|A|2026-12-28|Tokyo]]\n[[event|B|2027-03-01|Tokyo]]\n';
const waveRange = renderArticleShortcodes(rangeSource + '[[calendar|2026-12〜2027-02]]', { lang: 'ja' }).html;
assert.match(waveRange, /href="#ev-a-1"/);
assert.doesNotMatch(waveRange, /href="#ev-b-2"/);
assert.equal(waveRange, renderArticleShortcodes(rangeSource + '[[calendar|2026-12..2027-02]]', { lang: 'ja' }).html);
assert.throws(() => renderArticleShortcodes(rangeSource + '[[calendar|2027-02〜2026-12]]'), /期間が逆順/);
assert.throws(() => renderArticleShortcodes(rangeSource + '[[calendar|2026-12-2027-02]]'), /期間が不正/);
assert.equal(safeUrl('https://example.com/a?b=1'), 'https://example.com/a?b=1');
assert.equal(safeUrl('javascript:alert(1)'), '');

const linked = renderArticleShortcodes(
  '[[event|Rural|2027-05-01|Tokyo|||Techno|rural]]',
  { lang: 'ja', festivalIds: ['rural'] }
);
assert.match(linked.html, /class="tj-event-name-link"/);
assert.match(linked.html, /class="tj-event-link tj-event-festival-link"/);
assert.match(linked.html, /href="\/festivals\/rural\.html"/);
assert.match(
  renderArticleShortcodes('[[event|Rural|2027-05-01|Tokyo||||rural]]', { lang: 'en', festivalIds: ['rural'] }).html,
  /href="\/en\/festivals\/rural\.html"/
);
const legacy = renderArticleShortcodes('[[event|Rural|2027-05-01|Tokyo|||Techno]]').html;
assert.doesNotMatch(legacy, /tj-event-name-link|tj-event-festival-link/);
assert.throws(
  () => renderArticleShortcodes('[[event|Rural|2027-05-01|Tokyo||||Rural]]'),
  /フェスIDが不正/
);
const unknown = '[[event|Rural|2027-05-01|Tokyo|https://manual.test/|||unknown]]';
const missingWarnings = [];
const unknownBuild = renderArticleShortcodes(unknown, {
  festivalIds: ['rural'], now: null, warn: message => missingWarnings.push(message),
}).html;
assert.match(unknownBuild, /Tokyo.*https:\/\/manual\.test\//);
assert.deepEqual(missingWarnings, ['eventのフェスIDが存在しません: unknown']);
const unknownPreview = renderArticleShortcodes(unknown, { missing: new Set(['unknown']) }).html;
assert.match(unknownPreview, /このフェスIDは見つかりません。手入力の内容で表示します/);
for (const html of [unknownBuild, unknownPreview, renderArticleShortcodes(unknown).html]) {
  assert.doesNotMatch(html, /tj-event-name-link|FESTIVAL PAGE|\/festivals\/unknown/);
}
assert.doesNotMatch(renderArticleShortcodes(unknown).html, /このフェスIDは見つかりません/);

const festivalData = { rural: { imageHtml: '<img src="/images/rural.webp" alt="Rural">', lineup: ['A', 'B', 'C'] } };
const autoLineup = renderArticleShortcodes(
  '[[event|Rural|2027-05-01|Tokyo||||rural]]', { lang: 'ja', festivalData }
);
assert.match(autoLineup.html, /has-photo/);
assert.match(autoLineup.html, /tj-event-photo/);
assert.match(autoLineup.html, /src="\/images\/rural\.webp"/);
assert.equal((autoLineup.html.match(/itemprop="performer"/g) || []).length, 3);
const twelve = Array.from({ length: 12 }, (_, i) => `Artist ${i + 1}`);
const capped = renderArticleShortcodes('[[event|Rural|2027-05-01|Tokyo||||rural]]', {
  lang: 'ja', festivalData: { rural: { lineup: twelve } }
}).html;
assert.match(capped, /ほか 2 組/);
assert.equal((capped.match(/itemprop="performer"/g) || []).length, 10);
assert.match(renderArticleShortcodes('[[event|Rural|2027-05-01|Tokyo|https://example.com|Article Act||rural]]', {
  lang: 'en', festivalData: { rural: { lineup: ['Festival Act'] } }
}).html, /Article Act/);
assert.doesNotMatch(renderArticleShortcodes('[[event|Rural|2027-05-01|Tokyo||||rural]]').html, /has-photo|tj-event-main/);

const artistData = { 'dj-nobu': {
  name: 'DJ Nobu', genre: 'Techno', place: 'CHIBA, JAPAN',
  bio: '日本のテクノシーンを代表するDJ。長い経歴と豊かな経験を持つアーティスト。',
  bioEn: 'A leading DJ in Japan’s techno scene with a long career and rich experience.',
  imageHtml: '<img src="/images/dj-nobu.webp" alt="DJ Nobu">',
  links: { instagram: 'https://instagram.com/djnobu' },
} };
const artistCard = renderArticleShortcodes('[[artist-card:dj-nobu]]', { lang: 'ja', artistData });
assert.match(artistCard.html, /class="tj-artist-card has-photo"/);
assert.match(artistCard.html, /href="\/artists\/dj-nobu\.html"/);
assert.match(artistCard.html, /DJ Nobu/);
assert.match(artistCard.html, /日本のテクノシーンを代表するDJ/);
const artistNote = renderArticleShortcodes('[[artist-card:dj-nobu|この夜の<b>クロージング</b>]]', { lang: 'ja', artistData });
assert.match(artistNote.html, /tj-artist-card-note/);
assert.doesNotMatch(artistNote.html, /tj-artist-card-bio/);
assert.match(renderArticleShortcodes('[[artist-card:dj-nobu]]', { lang: 'en', artistData }).html, /A leading DJ in Japan/);
assert.match(renderArticleShortcodes('[[artist-card:dj-nobu]]', { lang: 'ja', artistData }).html, /日本のテクノシーン/);
assert.match(artistNote.html, /&lt;b&gt;クロージング&lt;\/b&gt;/);
assert.throws(() => renderArticleShortcodes('[[artist-card:unknown]]', { artistData }), /unknown/);
assert.doesNotMatch(renderArticleShortcodes('<p>[[artist-card:dj-nobu]]</p>', { artistData }).html, /<p>\s*<aside/);
assert.equal(renderArticleShortcodes('[[artist:dj-nobu]]', { artistData }).html, '[[artist:dj-nobu]]');
const longBio = { 'dj-nobu': { ...artistData['dj-nobu'], bio: 'あ'.repeat(141) } };
assert.match(renderArticleShortcodes('[[artist-card:dj-nobu]]', { lang: 'ja', artistData: longBio }).html, /あ{140}…/);
const longEnglishBio = { 'dj-nobu': { ...artistData['dj-nobu'], bioEn: 'word '.repeat(100) } };
assert.match(renderArticleShortcodes('[[artist-card:dj-nobu]]', { lang: 'en', artistData: longEnglishBio }).html, /word…<\/p>/);

const pullquote = renderArticleShortcodes('[[pullquote|本文]]');
assert.match(pullquote.html, /<aside class="tj-pullquote">/);
assert.match(pullquote.html, /class="tj-pullquote-text">本文<\/p>/);
assert.doesNotMatch(pullquote.html, /tj-pullquote-source/);
assert.match(renderArticleShortcodes('[[pullquote|本文|DJ Nobu]]').html, /tj-pullquote-source">— DJ Nobu<\/p>/);
assert.match(renderArticleShortcodes('[[pullquote|<b>本文<\/b>]]').html, /&lt;b&gt;本文&lt;\/b&gt;/);
assert.throws(() => renderArticleShortcodes('[[pullquote|]]'), /本文が空/);
assert.throws(() => renderArticleShortcodes('[[pullquote| |X]]'), /本文が空/);
assert.doesNotMatch(renderArticleShortcodes('<p>[[pullquote|本文]]</p>').html, /<p>\s*<aside/);
assert.equal(renderArticleShortcodes('[[pullquote|本文]][[pullquote|別の本文|出典]]').pullquotes, 2);

const details = renderArticleShortcodes('<p>[[details|見出し]]</p><p>中身</p><p>[[/details]]</p>');
assert.match(details.html, /<details class="tj-details">/);
assert.match(details.html, /<summary class="tj-details-summary">見出し<\/summary>/);
assert.match(details.html, /<div class="tj-details-body"><p>中身<\/p><\/div>/);
assert.doesNotMatch(details.html, /\[\[/);
assert.match(renderArticleShortcodes('[[details|A]]x[[/details]]').html, /<div class="tj-details-body">x<\/div>/);
assert.match(renderArticleShortcodes('[[details|A]]<p>[[pullquote|本文]]</p>[[/details]]').html, /tj-details-body[\s\S]*tj-pullquote/);
assert.match(renderArticleShortcodes('[[details|<b>見出し</b>]]x[[/details]]').html, /&lt;b&gt;見出し&lt;\/b&gt;/);
assert.equal(details.details, 1);
assert.throws(() => renderArticleShortcodes('[[details|A]]x'), /閉じ忘れ/);
assert.throws(() => renderArticleShortcodes('[[details|A]][[details|B]]x[[/details]][[/details]]'), /入れ子/);
assert.throws(() => renderArticleShortcodes('[[details|]]x[[/details]]'), /見出しが空/);

// インタビュー用ショートコード（JA/EN、HTMLエスケープ、単独段落、details内）
for (const lang of ['ja', 'en']) {
  const blocks = renderArticleShortcodes(
    '<p>[[quote|私にとってDJは一つの作品です|YUTA]]</p><p>[[q|自身のサウンドを心象として表すなら何か。]]</p>' +
    '<p>[[timeline|2004;東京でDJデビュー|2021.07;R&amp;D;活動を拡大|2020〜2021;海外公演]]</p>' +
    '<p>[[profile|YUTA|拠点;Tokyo|レーベル;Liquid Drop Groove]]</p>', { lang }
  );
  assert.match(blocks.html, /class="tj-quote"/);
  assert.match(blocks.html, /class="tj-q"/);
  assert.match(blocks.html, /R&amp;D;活動を拡大/);
  assert.match(blocks.html, /class="tj-timeline"/);
  assert.match(blocks.html, /class="tj-profile"/);
  assert.deepEqual({ quotes: blocks.quotes, questions: blocks.questions, timelines: blocks.timelines, profiles: blocks.profiles }, { quotes: 1, questions: 1, timelines: 1, profiles: 1 });
}
const quoteWithoutSpeaker = renderArticleShortcodes('<p>[[quote|本文]]</p>');
assert.doesNotMatch(quoteWithoutSpeaker.html, /tj-quote-speaker/);
assert.match(renderArticleShortcodes('<p>[[q|質問]]</p>').html, /tj-q-text/);
assert.equal((renderArticleShortcodes(`<p>[[timeline|${Array.from({ length: 12 }, (_, i) => `${2000 + i};出来事${i + 1}`).join('|')}]]</p>`).html.match(/tj-timeline-item/g) || []).length, 12);
assert.match(renderArticleShortcodes('<p class="x">[[q|属性付き質問]]</p>').html, /tj-q-text/);
assert.match(renderArticleShortcodes('<p>[[profile|名前]]</p>').html, /tj-profile-name/);
assert.doesNotMatch(renderArticleShortcodes('<p>[[profile|名前]]</p>').html, /tj-profile-list/);
assert.equal((renderArticleShortcodes(`<p>[[profile|名前${Array.from({ length: 8 }, (_, i) => `|項目${i + 1};値${i + 1}`).join('')}]]</p>`).html.match(/tj-profile-row/g) || []).length, 8);
assert.match(renderArticleShortcodes('<p>[[quote|&lt;b&gt;x&lt;/b&gt;]]</p>').html, /&lt;b&gt;x&lt;\/b&gt;/);
assert.match(renderArticleShortcodes('<p>[[q|長い英単語supercalifragilisticexpialidocious]]</p>').html, /supercalifragilistic/);
assert.match(renderArticleShortcodes('<p>[[q|質問]]</p><p>[[quote|発言]]</p>').html, /tj-q[\s\S]*tj-quote/);
assert.match(renderArticleShortcodes('<p>[[details|補足]]</p><p>[[quote|詳細内の発言]]</p><p>[[/details]]</p>').html, /tj-details-body[\s\S]*tj-quote/);
assert.doesNotMatch(renderArticleShortcodes('<p>[[quote|発言]]</p>').html, /<p>\s*<(figure|ol|aside)/);
assert.throws(() => renderArticleShortcodes('<p>前置き [[quote|発言]]</p>'), /quoteは1行・1段落/);
assert.throws(() => renderArticleShortcodes('<p>[[quote|]]</p>'), /quoteの本文が空/);
assert.throws(() => renderArticleShortcodes('<p>[[quote|本文|話者|余計]]</p>'), /quoteの項目が多すぎ/);
assert.throws(() => renderArticleShortcodes('<p>[[q|]]</p>'), /qの質問文が空/);
assert.throws(() => renderArticleShortcodes('<p>[[q|質問|余計]]</p>'), /qの項目が多すぎ/);
assert.throws(() => renderArticleShortcodes('<p>[[timeline]]</p>'), /timeline/);
assert.throws(() => renderArticleShortcodes('<p>[[timeline|2004]]</p>'), /「;」がありません/);
assert.throws(() => renderArticleShortcodes('<p>[[timeline|;出来事]]</p>'), /timelineの年が空/);
assert.throws(() => renderArticleShortcodes('<p>[[timeline|2004;]]</p>'), /timelineの出来事が空/);
assert.throws(() => renderArticleShortcodes('<p>[[profile|]]</p>'), /profileの名前が空/);
assert.throws(() => renderArticleShortcodes('<p>[[profile|名前|項目]]</p>'), /「;」がありません/);
assert.throws(() => renderArticleShortcodes('<p>[[profile|名前|;値]]</p>'), /profileの項目名が空/);
assert.throws(() => renderArticleShortcodes('<p>[[profile|名前|項目;]]</p>'), /profileの値が空/);
assert.throws(() => renderArticleShortcodes('文章 [[q|質問]] の途中'), /qは1行・1段落/);
assert.match(renderArticleShortcodes('<p><span style="color: rgba(240, 237, 232, 0.85);">[[profile|YUTA|DJデビュー;2004年]]</span></p>').html, /tj-profile/);
assert.match(renderArticleShortcodes('<p><strong>[[q|質問]]</strong><br></p>').html, /tj-q/);
assert.match(renderArticleShortcodes('<p><span style="color:red"><em>[[quote|本文|話者]]</em></span></p>').html, /tj-quote/);
assert.throws(() => renderArticleShortcodes('<p>本文。<span>[[profile|A]]</span></p>'), /profileは1行・1段落/);
assert.match(renderArticleShortcodes('<p>[[timeline|2004;A]]</p><p>文</p>').html, /tj-timeline/);
assert.deepEqual(parseProfileFields('YUTA|拠点;Tokyo'), { name: 'YUTA', items: [{ label: '拠点', value: 'Tokyo' }] });
assert.deepEqual(parseTimelineFields('2004;DJデビュー'), [{ year: '2004', event: 'DJデビュー' }]);
const subhead = renderArticleShortcodes('<h2>ORIGIN</h2><p>[[sub|トランスからテクノへ。]]</p>');
assert.match(subhead.html, /<p class="tj-subhead">トランスからテクノへ。<\/p>/);
assert.equal(subhead.subheads, 1);
assert.match(renderArticleShortcodes('<p><em>[[sub|A]]</em></p>').html, /class="tj-subhead"/);
assert.equal(renderArticleShortcodes('<p>[[subscribe|A]]</p>').html, '<p>[[subscribe|A]]</p>');
assert.throws(() => renderArticleShortcodes('<p>文[[sub|A]]</p>'), /subは1行・1段落/);
assert.throws(() => renderArticleShortcodes('<p>[[sub|]]</p>'), /subの本文が空/);
assert.throws(() => renderArticleShortcodes('<p>[[sub|A|B]]</p>'), /subの項目が多すぎ/);
assert.match(renderSubhead('A & B'), /A &amp; B/);

// 埋め込み先を入力のホストやクエリからコピーせず、サービスごとに組み立てる。
const videoId = 'Abc-12_3456';
const youtube = 'https://www.youtube-nocookie.com/embed/';
const video = youtube + videoId + '?rel=0';
const sc = 'https://w.soundcloud.com/player/?url=https%3A%2F%2Fsoundcloud.com%2Fuser%2F';
const options = '&color=%23ff3333&auto_play=false&hide_related=true&show_comments=false&show_user=true&show_reposts=false&visual=false';
const bc = 'https://bandcamp.com/EmbeddedPlayer/';
const style = '/size=large/bgcol=111111/linkcol=ff3333/tracklist=false/artwork=small/transparent=true/';
assert.equal(globalThis.TJArticleShortcodes.parseEmbedUrl, parseEmbedUrl);
for (const [url, provider, kind, src] of [
  ['https://www.youtube.com/watch?v=' + videoId, 'youtube', 'video', video],
  ['https://youtu.be/' + videoId + '?t=1m30s', 'youtube', 'video', video + '&start=90'],
  ['https://youtube.com/shorts/' + videoId, 'youtube', 'vertical', video],
  ['https://m.youtube.com/live/' + videoId + '?start=90', 'youtube', 'video', video + '&start=90'],
  ['https://youtube-nocookie.com/embed/' + videoId + '?start=1h2m3s', 'youtube', 'video', video + '&start=3723'],
  ['https://music.youtube.com/watch?v=' + videoId + '&amp;t=90', 'youtube', 'video', video + '&start=90'],
  ['https://youtube.com/playlist?list=PL_A-123', 'youtube', 'video', youtube + 'videoseries?list=PL_A-123'],
  ['https://soundcloud.com/user/track?si=123', 'soundcloud', 'audio', sc + 'track' + options],
  ['https://m.soundcloud.com/user/sets/name/', 'soundcloud', 'audio-list', sc + 'sets%2Fname' + options],
  ['https://www.mixcloud.com/user/show/?x=y', 'mixcloud', 'audio-mix', 'https://player-widget.mixcloud.com/widget/iframe/?hide_cover=1&feed=%2Fuser%2Fshow%2F'],
  [bc + 'album=123/size=small/bgcol=ffffff/linkcol=abcdef/tracklist=true/artwork=none/transparent=true/', 'bandcamp', 'audio-bandcamp', bc + 'album=123' + style],
  [bc + 'track=42/', 'bandcamp', 'audio-bandcamp', bc + 'track=42' + style],
]) {
  const parsed = parseEmbedUrl(url);
  assert.ok(parsed, url);
  assert.deepEqual([parsed.provider, parsed.kind, parsed.src], [provider, kind, src], url);
  const html = renderEmbed(url, 'en');
  assert.ok(html.includes(`class="tj-embed tj-embed--${kind} tj-embed--${provider}"`));
  assert.ok(html.includes(`src="${src.replaceAll('&', '&amp;')}"`));
  assert.ok(html.includes('Open on ' + parsed.title + ' ↗'));
  assert.doesNotMatch(html, /sandbox|&amp;amp;/);
}
for (const url of [
  'http://youtu.be/' + videoId, 'javascript:alert(1)', 'https://evil.example/watch?v=' + videoId,
  'https://youtube.com.evil.example/watch?v=' + videoId, 'https://youtube.com@evil.example/watch?v=' + videoId,
  'https://youtu.be/short', 'https://youtube.com/playlist?list=%22bad', 'https://on.soundcloud.com/abc',
  'https://soundcloud.com/user', 'https://soundcloud.com/user/foo/bar', 'https://mixcloud.com/user/',
  'https://artist.bandcamp.com/album/name', bc + 'album=nope/', bc + 'size=small/', bc + 'album=1/"onload=alert(1)',
  '<iframe src="' + bc + 'album=123/"></iframe>', 'not a URL &#999999999;',
]) {
  assert.equal(parseEmbedUrl(url), null, url);
  assert.doesNotMatch(renderArticleShortcodes('[[embed|' + url + ']]').html, /<iframe|\shref="javascript:|"onload=/i);
}
const shortUrl = 'https://youtu.be/' + videoId;
assert.equal(parseEmbedUrl(`<a href="https://evil.example/">${shortUrl}?si=x&amp;t=1m30s</a>`).src, video + '&start=90');
const shortcode = '[[embed|' + shortUrl + ']]';
const figure = renderEmbed(shortUrl, 'ja');
assert.match(figure, /title="YouTube player" loading="lazy" referrerpolicy="strict-origin-when-cross-origin"/);
assert.match(figure, /allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen/);
assert.match(figure, /YouTubeで開く ↗/);
assert.match(renderEmbed(bc + 'track=123/'), /href="https:\/\/bandcamp.com\/"/);
assert.equal(renderEmbed('http://example.org/a?b=1&amp;c=2'), '<p><a href="http://example.org/a?b=1&amp;c=2" target="_blank" rel="noopener">http://example.org/a?b=1&amp;c=2</a></p>');
assert.equal(renderEmbed('javascript:&quot;&lt;bad&gt;'), 'javascript:&quot;&lt;bad&gt;');
assert.equal(renderEmbed('<script>bad()</script>'), '&lt;script&gt;bad()&lt;/script&gt;');
for (const inner of [
  shortcode, '<strong>' + shortcode + '</strong><br>', '&nbsp;<em>' + shortcode + '</em>&nbsp;',
  `[[embed|<a href="${shortUrl}">${shortUrl}</a>]]`, `<a href="${shortUrl}">${shortcode}</a>`,
]) {
  const result = renderArticleShortcodes('<p class="ql-align-center">' + inner + '</p>', { lang: 'ja' });
  assert.equal(result.embeds, 1);
  assert.equal(result.html, figure);
  assert.doesNotMatch(result.html, /<p[^>]*>\s*<figure/);
}
const mixed = renderArticleShortcodes(`<p><strong>前${shortcode}後</strong>${shortcode}<img src="/photo.webp"></p>`, { lang: 'ja' });
assert.equal(mixed.embeds, 2);
assert.equal(mixed.html, `<p><strong>前</strong></p>${figure}<p><strong>後</strong></p>${figure}<p><img src="/photo.webp"></p>`);
assert.equal(renderArticleShortcodes('<p>本文</p>').embeds, 0);
assert.match(renderArticleShortcodes('<p>[[details|試聴]]</p><p>' + shortcode + '</p><p>[[/details]]</p>').html, /tj-details-body"><figure/);

// ビルド本体は実行せず、meta CSP の frame-src だけを検査する。
const build = readFileSync(new URL('build-detail-pages.mjs', import.meta.url), 'utf8');
const cms = readFileSync(new URL('../LP/cms.html', import.meta.url), 'utf8');
const buildFrames = build.match(/const CSP = `[^`]*?;\s*frame-src ([^;]+)/)?.[1].split(/\s+/);
const cmsFrames = cms.match(/<meta http-equiv="Content-Security-Policy" content="[^"]*?;\s*frame-src ([^;]+)/)?.[1].split(/\s+/);
const hosts = ['https://www.youtube-nocookie.com', 'https://w.soundcloud.com', 'https://player-widget.mixcloud.com', 'https://bandcamp.com'];
for (const host of [...hosts, 'https://www.mixcloud.com']) assert.ok(buildFrames?.includes(host), 'build frame-src: ' + host);
assert.deepEqual(cmsFrames?.sort(), hosts.sort(), 'CMS frame-src');

console.log('article shortcodes: assertions passed');

// The same resolution runs in static generation and in the CMS.
const manual = '[[event|Test|2027-07-16〜2027-07-18|Manual venue|https://manual.test/|Article artist||fest]]';
const exact = {
  start: '2027-07-16', end: '2027-07-19', location: 'Main Hall', locationJa: 'メインホール',
  pref: 'Tokyo', country: 'JP',
};
globalThis.window = {};
await import('../LP/magazine.js');
const nextYear = { ...exact, start: '2028-07-14', end: '2028-07-17' };
for (const lang of ['ja', 'en']) {
  function card(editions, options = {}) {
    const { source = manual, now = '2027-07-19T14:59:59Z', hasPage = true, warn, ...overrides } = options;
    return renderArticleShortcodes(source, {
      lang, now: now === null ? null : new Date(now), warn, placeJa: globalThis.window.tjTaxPlaceName,
      festivalData: { fest: { editions, has_page: hasPage, url: 'https://official.test/', lineup: ['Fallback artist'], ...overrides } },
    }).html;
  }
  const ended = lang === 'ja' ? /data-status="ended">終了/ : /data-status="ended">ENDED/;
  const selected = card([nextYear, exact]);
  assert.match(selected, lang === 'ja' ? /2027年7月16日\(金\)〜19日\(月\)/ : /Fri 16 – Mon 19 July 2027/);
  assert.match(selected, lang === 'ja' ? /メインホール, 東京/ : /Main Hall, Tokyo/);
  assert.match(selected, /https:\/\/manual\.test\//);
  assert.doesNotMatch(selected, /https:\/\/official\.test\//);
  assert.match(card([exact], { source: manual.replace('https://manual.test/', '') }), /https:\/\/official\.test\//);
  assert.match(card([exact], { source: manual.replace('Manual venue', 'Tokyo, Japan') }),
    lang === 'ja' ? /メインホール, 東京, 日本/ : /Main Hall, Tokyo, Japan/);
  const sameVenue = siteEventFestival({ location: 'Main Hall', city: 'NAGANO' }, [{ ...exact, DATE_START: exact.start, DATE_END: exact.end, LOCATION_JA: exact.locationJa, pref: '' }], true);
  assert.match(card(sameVenue.editions), lang === 'ja' ? /メインホール, 長野/ : /Main Hall, Nagano/);
  const otherVenue = siteEventFestival({ location: 'Other Hall', city: 'NAGANO' }, [{ ...exact, DATE_START: exact.start, DATE_END: exact.end, LOCATION_JA: exact.locationJa, pref: '' }], true);
  assert.match(card(otherVenue.editions), /Manual venue/);
  assert.doesNotMatch(card(otherVenue.editions), /Main Hall|Nagano|長野/);
  assert.match(selected, /Article artist/);
  assert.doesNotMatch(selected, /Fallback artist/);
  assert.doesNotMatch(selected, ended);
  assert.match(card([exact], { now: '2027-07-19T15:00:00Z' }), ended);
  const nl = { ...exact, country: 'NL' };
  assert.doesNotMatch(card([nl], { now: '2027-07-19T21:59:59Z' }), ended);
  assert.match(card([nl], { now: '2027-07-19T22:00:00Z' }), ended);
  assert.match(card([nl], { now: null }), /data-tz="Europe\/Amsterdam"[\s\S]*data-status="ended" hidden/);
  const moved = { ...exact, start: '2027-08-06', end: '2027-08-08' };
  assert.match(card([nextYear, moved]), /data-start="2027-08-06"/);
  const warnings = [];
  for (const editions of [[nextYear], [moved, { ...moved, start: '2027-08-05' }]]) {
    const fallback = card(editions, { warn: message => warnings.push(message) });
    assert.match(fallback, /data-end="2027-07-18"/);
    assert.match(fallback, /Manual venue/);
    assert.match(fallback, /https:\/\/manual\.test\//);
  }
  assert.equal(warnings.length, 2);
  for (const [status, ja, en] of [['cancelled', '中止', 'CANCELLED'], ['postponed', '延期', 'POSTPONED']]) {
    const result = card([{ ...exact, status }], { now: '2027-07-20T00:00:00Z' });
    assert.match(result, /<s>.*<\/s>/);
    assert.ok(result.includes(lang === 'ja' ? ja : en));
    assert.doesNotMatch(result, ended);
  }
  assert.match(card([{ ...exact, start: '2027-06' }], { source: manual.replace('2027-07-16〜2027-07-18', '2027-06') }),
    lang === 'ja' ? /2027年6月 日程未定/ : /June 2027, dates TBA/);
  assert.match(card([exact], { source: manual.replace('2027-07-16〜2027-07-18', '2027-06') }), /data-start="2027-07-16"/);
  const acrossYears = { ...exact, start: '2027-12-31', end: '2028-01-01' };
  assert.match(card([acrossYears], { source: manual.replace('2027-07-16〜2027-07-18', '2027-12-31') }),
    lang === 'ja' ? /2027年12月31日\(金\)〜2028年1月1日\(土\)/ : /Fri 31 December 2027 – Sat 1 January 2028/);
  assert.doesNotMatch(card([exact], { hasPage: false }), /FESTIVAL PAGE|tj-event-name-link/);
  assert.match(card([{ ...exact, location: '', locationJa: '' }]), /Manual venue/);
  const noId = manual.replace('||fest]]', ']]');
  const options = { lang, now: new Date('2027-07-19T14:59:59Z') };
  assert.equal(renderArticleShortcodes(noId, options).html, card([exact], { source: noId }));
  assert.equal(renderArticleShortcodes(noId, options).html, renderArticleShortcodes(noId, { ...options, festivalData: {} }).html);
  const calendarHtml = html => html.split('<nav class="tj-calendar"')[1];
  assert.equal(calendarHtml(card([moved], { source: manual + '\n[[calendar]]' })),
    calendarHtml(renderArticleShortcodes(manual + '\n[[calendar]]', options).html));
}

// 実際の記事生成経路でビルド時刻に依存しないカードと JSON-LD を確認する。
const { articlePage, makeEntityResolver } = await import('./build-detail-pages.mjs');
const article = { id: 'event-fixture', title: 'Fixture', body: manual + '\n' + unknown };
const records = { fest: { editions: [exact], has_page: true, url: 'https://official.test/' } };
const resolveEntities = makeEntityResolver({}, records);
const originalBuildNow = process.env.TJ_BUILD_NOW;
const buildWarnings = [];
const warn = console.warn;
console.warn = message => buildWarnings.push(message);
try {
  function buildCards(now) {
    process.env.TJ_BUILD_NOW = now;
    const { html } = articlePage(article, resolveEntities, 'ja', [], new Map(), [], records);
    const markup = [...html.matchAll(/<article class="tj-event[\s\S]*?<\/article>/g)].map(match => match[0]);
    const events = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
      .flatMap(match => JSON.parse(match[1])).filter(data => data['@type'] === 'Event');
    return { markup, events };
  }
  const before = buildCards('2027-07-19T14:59:59Z');
  assert.deepEqual(before, buildCards('2027-07-19T15:00:00Z'));
  assert.equal(before.markup.length, 2);
  assert.match(before.markup[0], /data-status="ended" hidden/);
  assert.match(before.markup[0], /メインホール, 東京/);
  assert.doesNotMatch(before.markup[1], /FESTIVAL PAGE|tj-event-name-link/);
  assert.equal(before.events[0].url, 'https://manual.test/');
  assert.equal(before.events[1].location.name, 'Tokyo');
  assert.equal(Object.hasOwn(before.events[1], 'sameAs'), false);
  assert.deepEqual(buildWarnings, Array(2).fill('event-fixture[ja]: eventのフェスIDが存在しません: unknown'));
} finally {
  console.warn = warn;
  if (originalBuildNow === undefined) delete process.env.TJ_BUILD_NOW;
  else process.env.TJ_BUILD_NOW = originalBuildNow;
}

const detail = readFileSync(new URL('../LP/detail.js', import.meta.url), 'utf8');
function pastCards(now) {
  const cards = [
    ['Asia/Tokyo', 'ended'], ['Europe/Amsterdam', 'ended'],
    ['Asia/Tokyo', 'cancelled'], ['Asia/Tokyo', 'postponed'], [null, null],
  ].map(([tz, status]) => ({
    badge: status && { dataset: { status }, hidden: status === 'ended' },
    getAttribute: key => key === 'data-tz' ? tz : '2027-07-19',
    querySelector() { return this.badge; },
    classList: { toggle(name, value) { if (name === 'is-past') this.past = value; } },
  }));
  runInNewContext(detail, {
    Date: class extends Date { constructor() { super(now); } },
    document: {
      readyState: 'complete',
      querySelectorAll: selector => selector === '.tj-event[data-end]' ? cards : [],
      querySelector: () => null,
    },
  });
  return cards.map(({ badge, classList }) => [Boolean(classList.past), badge?.hidden ?? null]);
}
assert.deepEqual(pastCards('2027-07-19T14:59:59Z'),
  [[false, true], [false, true], [false, false], [false, false], [false, null]]);
assert.deepEqual(pastCards('2027-07-19T15:00:00Z'),
  [[true, false], [false, true], [false, false], [false, false], [true, null]]);
assert.deepEqual(pastCards('2027-07-19T22:00:00Z'),
  [[true, false], [true, false], [false, false], [false, false], [true, null]]);

await import('./check_article_festival_snapshot.mjs');
