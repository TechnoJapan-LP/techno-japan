#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../cloudflare/worker.js';

// UTC では前日になる時刻で、日本時間の切り替えも検証する。
const RealDate = Date;
globalThis.Date = class extends RealDate {
  constructor(...args) {
    super(...(args.length ? args : ['2030-01-01T15:00:00Z']));
  }
};

const sqlite = new DatabaseSync(':memory:');
sqlite.exec(readFileSync(new URL('../migrations/0001_init.sql', import.meta.url), 'utf8'));
const addFestival = sqlite.prepare(`
  INSERT INTO festivals (festival_id, name, name_ja, aliases, country, city, genres, genre_groups, setting,
    coverage_tier, official_url, instagram, merged_into, owner, source_record_id, last_verified_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'lp', 'secret', '2029-12-01', '2029-12-01')
`);
const addFts = sqlite.prepare('INSERT INTO festivals_fts VALUES (?, ?, ?, ?, ?, ?)');
const addEdition = sqlite.prepare(`
  INSERT INTO editions (edition_id, festival_id, date_start, date_end, date_precision,
    event_status, ticket_status, country, city, source_url, location, location_ja, ticket_url, owner, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, 'on-sale', ?, ?, ?, 'Park', '公園', 'https://example.test/tickets', 'lp', '2029-12-01')
`);

function festival(id, name, options = {}) {
  const {
    ja = null, aliases = '[]', country = 'JP', city = '東京', genres = '["TECHNO"]', genre_groups = genres, setting = 'open-air',
    tier = 'directory', url = 'https://example.test/', merged = null,
  } = options;
  addFestival.run(id, name, ja, aliases, country, city, genres, genre_groups, setting, tier, url, null, merged);
  addFts.run(id, name, ja, aliases, city, country);
}

function edition(festivalId, label, start, options = {}) {
  const { end = null, precision = 'day', status = 'scheduled', country = null, city = null, url = null } = options;
  addEdition.run(`${festivalId}-${label}`, festivalId, start, end, precision, status, country, city, url);
}

festival('alpha', 'Alpha Orbit', { ja: 'アルファ', tier: 'editorial', aliases: '["Aurora"]',
  genres: '["HARD TECHNO","DEEP TECHNO","PSYTRANCE","MINIMAL"]',
  genre_groups: '["TECHNO","PSYCHEDELIC","MINIMAL"]',
});
edition('alpha', 'today', '2030-01-02', { city: '' });
edition('alpha', 'feb', '2030-02-27', { end: '2030-03-02', country: 'DE' });
edition('alpha', 'old', '2029-08-20', { status: 'held' });
edition('alpha', 'last', '2029-09-12', { status: 'unknown', end: '2029-09-30' });
edition('alpha', 'cancelled', '2029-12-25', { status: 'cancelled' });
edition('alpha', 'postponed', '2029-12-29', { status: 'postponed' });
festival('beta', 'Beta Orbit', { city: '大阪', genres: '["HOUSE"]', setting: 'indoor' });
edition('beta', 'feb', '2030-02-02');
festival('nourl', 'No URL', { url: null });
edition('nourl', 'future', '2030-01-04');
festival('expired', 'Expired', { setting: 'beach' });
edition('expired', 'old', '2030-01-01', { end: '2030-01-01' });
edition('expired', 'backwards', '2030-01-03', { end: '2030-01-01' });
festival('unclear', 'Unclear', { city: null, setting: 'forest' });
edition('unclear', 'nocity', '2030-01-02');
edition('unclear', 'noprecision', '2030-01-02', { city: '大阪', precision: null });
festival('brand', 'Brand Only %_', { setting: 'urban' });
festival('skip', 'Skip Me', { tier: 'skip' });
festival('merged', 'Merged', { merged: 'alpha' });

let queries = 0;
const DB = {
  prepare(sql) {
    queries++;
    const stmt = sqlite.prepare(sql);
    return {
      bind(...values) {
        assert.ok(values.length <= 100);
        const args = sql.includes('?1')
          ? [Object.fromEntries(values.map((value, i) => [String(i + 1), value]))]
          : values;
        return {
          all: async () => ({ success: true, results: stmt.all(...args) }),
          first: async () => stmt.get(...args) ?? null,
        };
      },
    };
  },
};

const request = (suffix = '', method = 'GET', env = { DB }) =>
  worker.fetch(new Request(`https://example.test/api/${suffix.startsWith('!') ? suffix.slice(1) : `festivals${suffix}`}`, { method }), env);

async function ok(suffix = '', method = 'GET') {
  const res = await request(suffix, method);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'public, max-age=3600');
  assert.equal(res.headers.get('x-robots-tag'), 'noindex');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.equal(res.headers.has('access-control-allow-origin'), false);
  return method === 'HEAD' ? res.text() : res.json();
}

async function ids(query, expected) {
  const { items } = await ok(query);
  assert.deepEqual(items.map(item => item.festival_id), expected, query);
  return items;
}

async function error(path, status, code, method, env) {
  const res = await request(path, method, env);
  assert.equal(res.status, status, path);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('x-robots-tag'), 'noindex');
  if (status === 405) assert.equal(res.headers.get('allow'), 'GET, HEAD');
  if (method === 'HEAD') {
    assert.equal(await res.text(), '');
    return;
  }
  const body = await res.json();
  assert.equal(body.code, code, path);
  assert.match(body.message, /^[ -~]*[a-zA-Z][ -~]*\.$/);
  assert.doesNotMatch(JSON.stringify(body), /private-db-error/);
}

const all = await ok();
assert.equal(queries, 1);
assert.equal(all.as_of, '2030-01-02');
assert.equal(all.total, 6);
assert.equal(all.pages, 1);
assert.equal(all.page, 1);
assert.equal(all.limit, 24);
assert.deepEqual(all.items.slice(0, 2).map(item => item.festival_id), ['alpha', 'beta']);
const [alpha, beta] = await ids('?status=upcoming', ['alpha', 'beta']);
assert.equal(alpha.has_page, true);
assert.equal(alpha.page_url, '/festivals/alpha.html');
assert.equal(alpha.last_verified, '2029-12-01');
assert.equal(beta.page_url, null);
assert.deepEqual(alpha.genres, ['HARD TECHNO', 'DEEP TECHNO', 'PSYTRANCE', 'MINIMAL']);
assert.deepEqual(alpha.genre_groups, ['TECHNO', 'PSYCHEDELIC', 'MINIMAL']);
assert.deepEqual(alpha.next_edition, {
  edition_id: 'alpha-today', date_start: '2030-01-02', date_end: null,
  date_precision: 'day', event_status: 'scheduled', ticket_status: 'on-sale',
  city: '東京', country: 'JP', source_url: null,
});
assert.equal(alpha.last_edition.edition_id, 'alpha-last');
assert.equal(alpha.last_edition.event_status, 'unknown');
const past = await ids('?status=past', ['alpha', 'expired']);
assert.equal(past[0].next_edition, null);
await ids('?country=DE&month=1', []);
await ids('?country=DE&month=2&from=2030-03-01&to=2030-03-01&status=upcoming', ['alpha']);
await ids('?country=DE&month=3&to=2030-02-27', ['alpha']);
await ids('?country=JP&month=3', []);
await ids('?country=DE&status=past', []);
await ids('?country=jp&tier=directory&q=Brand', ['brand']);
await ids('?country=jp&month=1&q=Brand', []);
await ids('?genre=house,experimental&genre=HOUSE', ['beta']);
await ids('?genre=hard%20techno,deep%20techno&status=upcoming', ['alpha']);
await ids('?genre=psytrance', ['alpha']);
await ids('?genre=psychedelic', ['alpha']);
await ids('?genre=minimal', ['alpha']);
await ids('?status=upcoming&setting=INDOOR', ['beta']);
await ids('?setting=open-air&q=Alpha', ['alpha']);
await ids('?setting=beach', ['expired']);
await ids('?setting=forest', ['unclear']);
await ids('?setting=urban', ['brand']);
await ids('?tier=editorial', ['alpha']);
await ids('?q=東京%20Ｏｒｂｉｔ', ['alpha']);
await ids('?q=Aurora%20Alpha', ['alpha']);
await ids('?q=Alpha%20Absent', []);
await ids('?q=%25_', ['brand']);
await ids('?q=' + encodeURIComponent('Alpha" OR ""'), []);
await ids('?q=' + encodeURIComponent("x' OR 1=1 --"), []);
await ids('?limit=1&page=2', ['beta']);
const overflow = await ok('?limit=1&page=1000');
assert.deepEqual(overflow.items, []);
assert.equal(overflow.total, 6);
assert.equal(overflow.pages, 6);

const detail = await ok('/alpha');
assert.deepEqual(detail.genres, alpha.genres);
assert.deepEqual(detail.genre_groups, alpha.genre_groups);
assert.equal(detail.editions.length, 6);
assert.equal(detail.editions[0].edition_id, 'alpha-feb');
assert.equal(detail.editions[0].country, 'DE');
assert.equal(detail.editions[0].location, 'Park');
assert.equal(detail.editions[0].location_ja, '公園');
assert.equal(detail.editions[0].ticket_url, 'https://example.test/tickets');
assert.doesNotMatch(JSON.stringify([detail, all]), /source_record_id|"owner"|secret/);
for (const suffix of ['/skip', '/merged', '/missing', '!unrelated', '!festivals/a/b', '!']) {
  await error(suffix, 404, 'not_found');
}
await error('/Upper', 400, 'invalid_id');
await error('', 405, 'method_not_allowed', 'POST');
await error('', 503, 'database_unavailable', 'HEAD', {});
await error('', 503, 'database_unavailable', 'GET', {});
await error('', 503, 'database_unavailable', 'GET', { DB: { prepare() { throw new Error('private-db-error'); } } });
for (const [name, value] of Object.entries({
  country: 'Japan', month: '13', from: '2030-02-29', to: '2030-01-01&from=2030-01-02',
  genre: 'house,', setting: 'invalid', status: 'invalid', q: 'あ'.repeat(101),
  tier: 'skip', page: '1001', limit: '0',
})) {
  await error(`?${name}=${value}`, 400, `invalid_${name}`);
}
const bigCountries = 'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF'.split(' ');
const bigGenres = Array.from({ length: 21 }, (_, index) => `G${index}`);
await error('?country=ZZ', 400, 'invalid_country');
await error('?setting=outdoor', 400, 'invalid_setting');
await error('?setting=mixed', 400, 'invalid_setting');
await error(`?country=${bigCountries}`, 400, 'invalid_country');
await error(`?genre=${bigGenres}`, 400, 'invalid_genre');
await ids(`?genre=${bigGenres.slice(0, 20)}&country=${bigCountries.slice(0, 20)}&q=${'a '.repeat(49)}`, []);

const cached = new Map();
globalThis.caches = { default: {
  async match(key) { return cached.get(key.url)?.clone(); },
  async put(key, value) { cached.set(key.url, value); },
} };
await ok('?genre=house,TECHNO&country=jp&country=de,JP&q=東京%20Orbit');
const beforeHit = queries;
await ok('?q=Orbit%20東京%20Orbit&country=DE,JP&genre=hard%20techno,deep%20techno&genre=HOUSE&limit=024&page=01&tier=editorial,directory&status=all&unknown=1');
assert.equal(queries, beforeHit);
assert.equal(cached.size, 1);
assert.equal(new URL([...cached.keys()][0]).searchParams.get('as_of'), '2030-01-02');
assert.equal(await ok('?country=jp,de&genre=techno,house&q=Orbit%20東京', 'HEAD'), '');
assert.equal(queries, beforeHit);
await error('/missing', 404, 'not_found', 'HEAD');
assert.equal(cached.size, 1);
assert.equal(await ok('/alpha', 'HEAD'), '');
assert.equal((await ok('/alpha')).festival_id, 'alpha');
globalThis.caches.default = {
  async match() { throw new Error('cache read'); },
  async put() { throw new Error('cache write'); },
};
await ids('?status=upcoming', ['alpha', 'beta']);
// 複数開催回が同じ国にあっても、国ごとにフェスを1件と数える。
edition('alpha', 'feb-extra', '2030-02-28', { country: 'DE' });
festival('editionless', 'Editionless Festival', { country: 'GB' });
festival('unknown-country', 'Unknown Country', { country: null });
festival('invalid-country', 'Invalid Country', { country: 'JPN' });
festival('unassigned-country', 'Unassigned Country', { country: 'ZZ' });
edition('invalid-country', 'future', '2030-02-10', { country: 'JPN' });
const countryCounts = (de, gb, jp) => [['DE', de], ['GB', gb], ['JP', jp]]
  .filter(([, count]) => count > 0).map(([code, count]) => ({ code, count }));
for (const [conditions, expected] of [
  ['status=all', countryCounts(1, 1, 6)],
  ['status=upcoming', countryCounts(1, 0, 2)],
  ['status=past', countryCounts(0, 0, 2)],
  ['month=2', countryCounts(1, 0, 1)],
  ['genre=house', countryCounts(0, 0, 1)],
  ['q=東京+Orbit', countryCounts(1, 0, 1)],
  ['from=2030-03-01&to=2030-03-01', countryCounts(1, 0, 0)],
  ['tier=editorial', countryCounts(1, 0, 1)],
  ['tier=directory&setting=indoor', countryCounts(0, 0, 1)],
  ['q=Editionless', countryCounts(0, 1, 0)],
  ['q=Editionless&month=2', []],
  ['status=upcoming&month=2&genre=techno&q=Alpha', countryCounts(1, 0, 0)],
]) {
  const { countries } = await ok(`?${conditions}`);
  assert.deepEqual(countries, expected, conditions);
  for (const code of new Set([...countries.map(country => country.code), 'DE', 'GB', 'JP', 'US'])) {
    const filtered = await ok(`?${conditions}&country=${code}&limit=1&page=1000`);
    assert.deepEqual(filtered.countries, countries, conditions);
    assert.equal(filtered.total, countries.find(country => country.code === code)?.count ?? 0,
      `${conditions}&country=${code}`);
  }
  assert.deepEqual((await ok(`?${conditions}&limit=1`)).countries, countries);
  assert.deepEqual((await ok(`?${conditions}&page=2`)).countries, countries);
}
assert.equal('countries' in detail, false);
sqlite.close();
console.log('✅ フェス API（SQLite・キャッシュ・HEAD）');
