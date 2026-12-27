#!/usr/bin/env node
/* TOP（日英）の件数行、ツアー枠、Feature、出演フェス名、会場の抽選を検査する。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const readLp = (file) => fs.readFileSync(new URL('../LP/' + file, import.meta.url), 'utf8');
const topSource = readLp('top-phase2.js');

const failures = [];
for (const file of ['index.html', 'en/index.html', 'top-phase2.js', 'top-phase2.css']) {
  const source = readLp(file);
  if (/top2-counts|\bListed\b/i.test(source)) failures.push(file);
}
if (failures.length) {
  console.error('TOP の件数の行が残っています', failures.join(', '));
  process.exit(1);
}
console.log('✅ TOP 日英の HTML・JS・CSS に件数の行がありません');

for (const lang of ['ja', 'en']) {
  const cities = { innerHTML: '' };
  const containers = { '.top2-story-grid': {}, '.top2-upcoming-count': {} };
  const root = {
    querySelector: (selector) => containers[selector] ?? null,
    querySelectorAll: () => [],
  };
  const elements = {
    'top-phase2': root,
    'top2-tour-cities': cities,
    'top2-chips': { querySelectorAll: () => [] },
    'top2-festival-grid': {},
  };
  const window = {};
  const context = vm.createContext({
    window,
    document: { documentElement: { lang }, getElementById: (id) => elements[id] ?? null },
  });
  vm.runInContext(readLp('data-hub.js'), context, { filename: 'data-hub.js' });
  vm.runInContext(readLp('magazine.js'), context, { filename: 'magazine.js' });
  vm.runInContext(topSource, context, { filename: 'top-phase2.js' });

  const venues = vm.runInContext('VENUES', context);
  const prefix = lang === 'en' ? '/en' : '';
  const links = [...cities.innerHTML.matchAll(/<a href="([^"]+)"><span>[^<]+<\/span><span class="top2-tour-city-count">(\d+)<\/span><\/a>/g)];
  for (const region of ['tokyo', 'kansai']) {
    const count = venues.filter((venue) => window.tjVenueRegion(venue) === region).length;
    assert.ok(count > 0, `${region} の会場が VENUES にありません`);
    const href = `${prefix}/venues.html${region === 'tokyo' ? '?area=TOKYO' : ''}`;
    assert.equal(links.find((link) => link[1] === href)?.[2], String(count), `${lang} の ${href} の会場数`);
  }
}
console.log('✅ TOP 日英のツアー枠に東京と大阪・関西の会場数リンクが出ます');

function renderFeature(articles) {
  const section = { hidden: false };
  const grid = {};
  const containers = { '.top2-story-grid': {}, '.top2-upcoming-count': {} };
  const elements = {
    'top-phase2': { querySelector: (selector) => containers[selector], querySelectorAll: () => [] },
    'top2-featured': section,
    'top2-featured-grid': grid,
    'top2-festival-grid': {},
    'top2-chips': {},
  };
  const window = { tjMagTodayJst: () => '2026-12-27' };
  vm.runInNewContext(topSource, {
    ARTICLES: articles, window,
    document: { documentElement: { lang: 'ja' }, getElementById: (id) => elements[id] },
  });
  return { hidden: section.hidden, ids: [...grid.innerHTML.matchAll(/href="\/articles\/([^"]+)\.html"/g)].map((match) => match[1]) };
}

const featuredNews = { id: 'lead', category: 'NEWS', featured: true, date: '2026-12-26' };
const otherNews = { id: 'other-news', category: 'NEWS', featured: true, date: '2026-12-25' };
const guide = { id: 'guide', category: 'GUIDE', date: '2026-12-24' };
const interview = { id: 'interview', category: 'INTERVIEW', featured: 'TRUE', date: '2026-12-23' };
assert.deepEqual(renderFeature([guide, interview, otherNews, featuredNews]), { hidden: false, ids: ['interview', 'guide'] });
assert.deepEqual(renderFeature([featuredNews, otherNews]), { hidden: true, ids: [] });
assert.deepEqual(renderFeature([featuredNews, guide]), { hidden: false, ids: ['guide'] });
console.log('✅ Feature は NEWS と主役を除き、GUIDE で補い、0本なら非表示');

function renderPeople(lang, random) {
  const containers = { '.top2-story-grid': {}, '.top2-upcoming-count': {} };
  const elements = {
    'top-phase2': { querySelector: (selector) => containers[selector], querySelectorAll: () => [] },
    'top2-festival-grid': {},
    'top2-chips': {},
    'top2-artists': {},
    'top2-shuffle': { addEventListener() {} },
    'top2-venues': {},
  };
  const context = vm.createContext({
    window: { tjMagTodayJst: () => '2026-12-27' },
    document: { documentElement: { lang }, getElementById: (id) => elements[id] },
    Math: Object.assign(Object.create(Math), { random: () => random }),
    FESTIVALS: [{
      id: 'rainbow-disco-club', date: '2027-04-16/2027-04-18', lineup: ['DJ'],
      name: 'Rainbow Disco Club', name_ja: 'レインボーディスコ・クラブ', name_en: 'Rainbow Disco Club EN',
    }],
    ARTISTS: [{ id: 'dj', name: 'DJ' }],
    VENUES: [
      { id: 'no-photo', image: '  ' },
      ...Array.from({ length: 8 }, (_, index) => ({ id: 'venue-' + index, image: 'venue-' + index + '.webp' })),
    ],
  });
  vm.runInContext(readLp('localize.js'), context, { filename: 'localize.js' });
  vm.runInContext(topSource, context, { filename: 'top-phase2.js' });
  return elements;
}

for (const lang of ['ja', 'en']) {
  const selections = [0, 0.99].map((random) => {
    const elements = renderPeople(lang, random);
    const upcoming = elements['top2-festival-grid'].innerHTML.match(/<h3>([^<]+)<\/h3>/)?.[1];
    const appearance = elements['top2-artists'].innerHTML.match(/<p>([^<]+) · 04\.16–04\.18<\/p>/)?.[1];
    assert.equal(upcoming, lang === 'en' ? 'Rainbow Disco Club EN' : 'Rainbow Disco Club');
    assert.equal(appearance, upcoming, lang + ' の出演フェス名');
    const rows = elements['top2-venues'].innerHTML.match(/<a class="top2-venue"[^]*?<\/a>/g) ?? [];
    assert.equal(rows.length, 6, lang + ' の会場数');
    const ids = rows.map((row) => {
      const id = row.match(/\/venues\/(venue-\d+)\.html"/)?.[1];
      assert.ok(id && row.includes('src="/' + id + '.webp"'), lang + ' の会場写真');
      return id;
    });
    assert.equal(new Set(ids).size, 6, lang + ' の会場の重複');
    return ids.sort();
  });
  assert.notDeepEqual(...selections, lang + ' の乱数による会場の入れ替わり');
}
console.log('✅ TOP 日英の出演フェス名は Upcoming と一致し、写真つき会場6件が重複なく入れ替わります');
