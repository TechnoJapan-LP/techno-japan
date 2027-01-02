import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { storyEvidence, storyTiming } from './lib/story-links.mjs';

const output = fs.mkdtempSync(path.join(os.tmpdir(), 'tj-article-festival-roles-'));
const satelles = 'satelles-records-2026-interview';
const synthasia = 'synthasia-chamber-matricaria-2026-info';
const transcendence = 'transcendence-2025-report';
const topia = 'topia-2026-info';
const rdc = 'rdc-2027-lineup';
const today = '2027-01-01';
const read = (file) => fs.readFileSync(path.join('LP', file), 'utf8');
const page = (id, prefix = '') => fs.readFileSync(path.join(output, prefix, 'articles', id + '.html'), 'utf8');
const sidebar = (html) => html.match(/<aside class="article-sidebar">([\s\S]*?)<\/aside>/)[1];
const schema = (html) => [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
  .flatMap(match => JSON.parse(match[1])).find(block => block['@type'] === 'NewsArticle');
const festivalEntity = (id) => ({ '@id': `https://techno-japan.media/festivals/${id}.html#festival` });

try {
  process.env.TJ_BUILD_NOW = today + 'T00:00:00+09:00';
  process.env.TJ_LP_DIR = output;
  process.env.TJ_SKIP_IMAGE_DIMENSIONS = '1';
  const { articlePage } = await import('./build-detail-pages.mjs');
  const data = vm.runInNewContext(read('data.js') + '\n({ARTICLES, FESTIVALS, VENUES, ARTISTS})');
  const byId = new Map(data.ARTICLES.map(article => [article.id, article]));
  const group = (rows, field) => {
    const groups = new Map();
    for (const row of rows) {
      const key = row[field];
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
    }
    return groups;
  };
  const editions = group(JSON.parse(read('data/editions.json')).items, 'FESTIVAL_ID');
  editions.set('topia', editions.get('topia').filter(edition => edition.DATE_START < today));
  const lineups = group(JSON.parse(read('data/lineups.json')).items, 'EDITION_ID');
  const allArtists = JSON.parse(read('data/artists.json')).items;
  fs.mkdirSync(path.join(output, 'festivals'));
  for (const id of ['transcendence', 'matricaria', 'topia', 'rainbow-disco-club']) {
    fs.writeFileSync(path.join(output, 'festivals', id + '.html'), '');
  }
  const cleanFixture = (id, base, fields) => ({
    ...byId.get(base), id, body: '<p>Fixture.</p>', body_en: '', ...fields
  });
  const fixtures = [
    cleanFixture('festival-role-no-next', topia, { festivalRole: 'related' }),
    { ...byId.get(transcendence), id: 'festival-role-main-2025', festivalRole: 'main' },
    { ...byId.get(transcendence), id: 'festival-role-unknown-2025', festivalRole: 'unknown' },
    cleanFixture('festival-role-missing-2020', transcendence, { festivalRole: 'main' }),
  ];
  const cases = [
    ...fixtures,
    { ...byId.get(satelles), festivalRole: 'related', venueIds: ['womb'] },
    { ...byId.get(synthasia), festivalRole: 'related' },
    ...[transcendence, topia, rdc].map(id => byId.get(id)),
  ];
  for (const lang of ['ja', 'en']) {
    for (const article of cases) {
      const { file, html } = articlePage(article, null, lang, data.FESTIVALS, editions, data.VENUES,
        null, data.ARTISTS, new Map(), lineups, allArtists, null, { html: article.body });
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, html);
    }
  }

  for (const prefix of ['', 'en/']) {
    const related = page(satelles, prefix);
    const card = sidebar(related);
    assert.match(card, /class="article-related-fest"/);
    assert.doesNotMatch(card, /class="article-(?:festival|overview)"|Archive|STATUS|ARTISTS/);
    assert.ok(card.includes(`href="/${prefix}festivals/transcendence.html"`));
    assert.match(card, prefix ? /May 8–10, 2027[\s\S]*Choujya no Mori, Nagano/ : /2027年5月8日〜10日[\s\S]*長者の森, Nagano/);
    assert.ok(related.includes('2027-05-08 — 2027-05-10'));
    assert.deepEqual(schema(related).mentions, [
      { '@type': 'Place', name: 'WOMB', url: `https://techno-japan.media/${prefix}venues/womb.html`, sameAs: `https://techno-japan.media/${prefix}venues/womb.html` },
      festivalEntity('transcendence'),
    ]);
    assert.ok(!schema(related).about?.some(entity => entity['@id'] === festivalEntity('transcendence')['@id']));

    const main = sidebar(page(transcendence, prefix));
    assert.match(main, /class="article-festival-mobile-next"/);
    assert.match(main, /class="article-overview-next"[\s\S]*From festivals DB · transcendence-2025/);
    assert.deepEqual(schema(page(transcendence, prefix)).about[0], festivalEntity('transcendence'));
    assert.equal(main, sidebar(page('festival-role-main-2025', prefix)));
    assert.equal(main, sidebar(page('festival-role-unknown-2025', prefix)));
    assert.doesNotMatch(sidebar(page('festival-role-missing-2020', prefix)), /class="article-overview(?:-next)?"/);
    assert.doesNotMatch(sidebar(page(rdc, prefix)), /class="article-overview-next"/);
    assert.doesNotMatch(sidebar(page(topia, prefix)), /class="article-overview-next"/);
    const noNext = sidebar(page('festival-role-no-next', prefix));
    assert.match(noNext, /class="article-related-fest-card"[\s\S]*<img [\s\S]*class="disp">/);
    assert.doesNotMatch(noNext, /class="article-(?:overview|related-fest-place)"|2026年|Archive/);
  }
  assert.match(sidebar(page(synthasia)), /2027年5月28日〜30日/);
  const article = byId.get(synthasia);
  const refs = storyEvidence(article, [], [], []);
  const mainArticle = { ...article, festivalRole: 'main' };
  const relatedArticle = { ...article, festivalRole: 'related' };
  assert.equal(storyTiming(mainArticle, refs, editions, today), 'ended');
  assert.equal(storyTiming(relatedArticle, { events: [] }, editions, today), 'unknown');
  assert.equal(storyTiming(mainArticle, { events: [] }, editions, today), 'ended');
  // The real article also contains a separately dated Seoul event in both languages.
  assert.equal(storyTiming(relatedArticle, refs, editions, today), 'ended');
  assert.deepEqual(storyEvidence(relatedArticle, [], [], []), refs);
  console.log('✅ 記事のフェス欄: 日英、主役・関連・空欄・未知・次回なし・開催回なし、JSON-LD、記事の時期判定');
  if (process.argv.includes('--keep-fixture')) console.log(output);
} finally {
  if (!process.argv.includes('--keep-fixture')) fs.rmSync(output, { recursive: true, force: true });
}
