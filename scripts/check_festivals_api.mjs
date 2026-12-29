#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { ISO_COUNTRIES, parameters } from '../cloudflare/festivals-api.js';
import { listFestivals as referenceList } from './lib/festivals-api-sql.mjs';
import worker from '../cloudflare/worker.js';

// UTC では前日になる時刻で、日本時間の切り替えも検証する。
const RealDate = Date;
let now = RealDate.parse('2030-01-01T15:00:00Z');
globalThis.Date = class extends RealDate {
  constructor(...args) {
    super(...(args.length ? args : [now]));
  }
  static now() { return now; }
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

function binding(db) {
  return {
    queries: 0,
    imageQueries: 0,
    batches: 0,
    rowsRead: 0,
    async batch(statements) {
      this.batches++;
      return Promise.all(statements.map(statement => statement.all()));
    },
    prepare(sql) {
      if (sql.includes("FROM festival_images")) this.imageQueries++;
      else this.queries++;
      const stmt = db.prepare(sql);
      const query = values => {
        const args = sql.includes('?1')
          ? [Object.fromEntries(values.map((value, i) => [String(i + 1), value]))]
          : values;
        return {
          all: async () => {
            let rows_read = 0;
            const table = /FROM (festivals|editions) (?:f )?NOT INDEXED/.exec(sql)?.[1];
            if (table) {
              const plan = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all();
              assert.equal(plan.length, 1);
              assert.match(plan[0].detail, /^SCAN /);
              rows_read = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
            }
            this.rowsRead += rows_read;
            return { success: true, results: stmt.all(...args), meta: { rows_read } };
          },
          first: async () => stmt.get(...args) ?? null,
        };
      };
      return { ...query([]), bind: (...values) => query(values) };
    },
  };
}

let DB = binding(sqlite);
const request = (suffix = '', method = 'GET', env = { DB }, ctx) =>
  worker.fetch(new Request(`https://example.test/api/${suffix.startsWith('!') ? suffix.slice(1) : `festivals${suffix}`}`, { method }), env, ctx);

async function ok(suffix = '', method = 'GET') {
  const res = await request(suffix, method);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), suffix.startsWith('/') ? 'public, max-age=3600' : 'public, max-age=30');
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
assert.equal(DB.queries, 2);
assert.equal(DB.batches, 1);
assert.ok(DB.rowsRead > 0 && DB.rowsRead <= 2500);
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
assert.equal(DB.rowsRead, 20);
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
const beforeHit = DB.queries;
await ok('?q=Orbit%20東京%20Orbit&country=DE,JP&genre=hard%20techno,deep%20techno&genre=HOUSE&limit=024&page=01&tier=editorial,directory&status=all&unknown=1');
assert.equal(DB.queries, beforeHit);
assert.equal(cached.size, 1);
const listCacheParams = new URL([...cached.keys()][0]).searchParams;
assert.equal(listCacheParams.get('as_of'), '2030-01-02');
assert.equal(listCacheParams.get('list_version'), '4');
assert.equal(await ok('?country=jp,de&genre=techno,house&q=Orbit%20東京', 'HEAD'), '');
assert.equal(DB.queries, beforeHit);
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
DB = binding(sqlite);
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

// SQLite の照合と日付の境界値。
delete globalThis.caches;
festival('unicode', 'İST ßaa ςxx Café ÉÉ ＡＢＣ 𐐀𐐀𐐀', {
  ja: '日本の音楽祭', aliases: '["aB","X_Y","a%b","a\\\\b","quote\\"word"]', city: '京都', country: 'DE',
  setting: '  INDOOR  ', merged: '   ', genre_groups: '["hOuSe","ÉLECTRO"]',
});
festival('nonascii', 'ist SSA ΣXX CAFE éé ABC 𐐨𐐨𐐨', { city: '京', setting: '\tindoor\t', merged: '\t' });
festival('long-s', 'ſignal');
festival('split-columns', 'AB', { ja: 'CDE', city: '\t', url: '\t' });
festival('codepoint-bmp', '\uE000');
festival('codepoint-astral', '\u{10000}');
festival('ascii-case-z', 'A Name');
festival('ascii-case-a', 'a name');
festival('countries-edge', 'Country Edge', { country: 'GB', city: ' Brand City ', url: '   ' });
edition('countries-edge', 'empty', '2030-01-02', { country: '', city: '   ', url: '  https://example.test  ' });
edition('countries-edge', 'nullstart', null, { country: 'US', end: '2029-12-02', status: 'held' });
edition('countries-edge', 'nullstart2', null, { country: 'GB', end: '2029-12-02', status: 'held' });
edition('countries-edge', 'nodates', null, { country: 'FR' });
edition('countries-edge', 'future-no-source', '2030-02-03', { country: 'AU' });
edition('split-columns', 'spaces', '2030-01-02', { city: '  ', url: ' ' });
edition('split-columns', 'tab', '2030-01-02', { city: '\t' });
edition('split-columns', 'unicode-date', '𐐀030-02-05', { city: '\t' });

async function sqlList(...args) {
  const result = await referenceList(...args);
  for (const item of result.items) item.image_url = null;
  return result;
}

async function compare(db, keywords, date = '2030-01-02', requireUpcoming = false) {
  const dbBinding = binding(db);
  const reference = binding(db);
  const conditions = [
    '', 'status=upcoming', 'status=past', 'month=2', 'genre=techno',
    `from=${Number(date.slice(0, 4)) - 1}-01-01&to=${date.slice(0, 4)}-12-31`,
    'tier=editorial', 'setting=indoor',
  ];
  const codes = new Set(db.prepare(`SELECT country FROM festivals UNION SELECT country FROM editions`).all()
    .map(row => row.country).filter(code => ISO_COUNTRIES.has(code)));
  for (const code of ISO_COUNTRIES) {
    if (codes.size >= 46) break;
    codes.add(code);
  }
  const cases = ['status=upcoming', ...conditions.flatMap(condition => [...codes].map(code => [condition, `country=${code}`].join('&')))];
  for (const q of keywords) cases.push(new URLSearchParams({ q }).toString());
  cases.push('country=GB,US&month=12&status=past', 'country=DE,JP&status=upcoming', 'page=1000&limit=1');
  let count = 0;
  for (const query of cases) {
    const params = new URLSearchParams(query);
    if (!params.has('limit')) params.set('limit', '100');
    let pages;
    do {
      const expected = await sqlList(reference, parameters(params), date);
      if (requireUpcoming && query === 'status=upcoming') assert.ok(expected.total > 0, date);
      const result = await request(`?${params}`, 'GET', { DB: dbBinding });
      assert.equal(result.status, 200, String(params));
      assert.deepEqual(await result.json(), expected, String(params));
      count++;
      pages = expected.pages;
      params.set('page', Number(params.get('page') ?? 1) + 1);
    } while (Number(params.get('page')) <= pages);
  }
  assert.equal(dbBinding.batches, 1);
  return count;
}

const keywords = [
  'Alpha', '東京 Orbit', '音楽祭', '日', '京都', 'A', 'aB', 'DE', 'DÉ', 'ＡＢＣ', 'ABC D',
  'BCD', 'a%b', 'x_y', '%', '_', '%_', 'a\\b', '\\', 'quote"word', '"', 'İST', 'ist', 'ßaa',
  'SSaa', 'ΣXX', 'ςxx', 'ÉÉ', 'éé', 'Café', 'CAFE', 'signal', 'ſi', '𐐨𐐨𐐨', '𐐀𐐀', 'aB 音楽祭 京都',
];
console.log(`✅ 旧SQLとの応答比較 ${await compare(sqlite, keywords)}件（国別368通り＋検索・複合条件）`);
const snapshotFile = process.argv[2] || process.env.FESTIVALS_API_SQLITE;
if (snapshotFile) {
  const supplied = new DatabaseSync(snapshotFile, { readOnly: true });
  try {
    const { date_start: midpoint } = supplied.prepare(`
      SELECT date_start FROM editions WHERE date_start GLOB '????-??-??'
      ORDER BY date_start LIMIT 1 OFFSET (
        SELECT COUNT(*) / 2 FROM editions WHERE date_start GLOB '????-??-??'
      )
    `).get();
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new RealDate());
    const savedNow = now;
    const savedCaches = globalThis.caches;
    delete globalThis.caches;
    try {
      for (const date of new Set([midpoint, today])) {
        now = RealDate.parse(`${date}T00:00:00Z`);
        const count = await compare(supplied, keywords, date, date === midpoint);
        console.log(`✅ 指定SQLiteとの応答比較 ${count}件（${date}）`);
      }
    } finally {
      now = savedNow;
      globalThis.caches = savedCaches;
    }
  } finally {
    supplied.close();
  }
}

const ttl = 6 * 60 * 60 * 1000;
const initialTime = now;
cached.clear();
const cache = globalThis.caches = { default: {
  async match(key) { return cached.get(key.url)?.clone(); },
  async put(key, value) { cached.set(key.url, value); },
} };
const waiters = [];
const ctx = { waitUntil(promise) { waiters.push(promise); } };
const drain = async () => {
  for (let i = 0; i < waiters.length; i++) await waiters[i];
  waiters.length = 0;
};
async function listed(suffix, db, context = ctx) {
  const response = await request(suffix, 'GET', { DB: db }, context);
  assert.equal(response.status, 200, suffix);
  return response.json();
}

DB = binding(sqlite);
const originalBatch = DB.batch;
let release;
let entered;
const started = new Promise(resolve => { entered = resolve; });
DB.batch = async function (statements) {
  entered();
  await new Promise(resolve => { release = resolve; });
  return originalBatch.call(this, statements);
};
const first = listed('?limit=3', DB);
await started;
assert.equal(waiters.length, 1, '読み込み開始側が waitUntil で保持する');
const concurrent = listed('?limit=5', DB);
release();
await Promise.all([first, concurrent]);
await drain();
assert.equal(DB.batches, 1);
assert.equal(DB.queries, 2);
assert.ok(DB.rowsRead > 0 && DB.rowsRead <= 2500);
const firstRead = DB.rowsRead;
await listed('?limit=4', DB);
assert.equal(DB.rowsRead, firstRead);
await drain();

const copyKey = [...cached.keys()].find(key => new URL(key).pathname.startsWith('/api/_internal/'));
assert.ok(copyKey);
assert.equal(new URL(copyKey).hostname, 'festival-snapshot.invalid');
await error('!_internal/festivals-snapshot-v3', 404, 'not_found');
await error('?limit=3', 503, 'database_unavailable', 'GET', {});
const warmed = binding(sqlite);
now += ttl - 1000;
assert.deepEqual(await listed('?limit=6', warmed),
  await sqlList(binding(sqlite), parameters(new URLSearchParams('limit=6')), '2030-01-02'));
assert.equal(warmed.batches, 0);
assert.equal(warmed.rowsRead, 0);
await drain();

const oldCopy = cached.get(copyKey);
let attempts = 0;
warmed.batch = async () => { attempts++; throw new Error('private-db-error'); };
now += 1000;
assert.equal((await listed('?limit=7', warmed)).as_of, '2030-01-02');
await listed('?limit=8', warmed);
assert.equal(attempts, 1);
assert.equal(cached.get(copyKey), oldCopy, '古いコピーを再保存しない');
assert.equal([...cached.keys()].some(key => new URL(key).searchParams.get('filters')?.includes('"limit":7')), false);
warmed.batch = originalBatch;
now += 30_000;
await listed('?limit=9', warmed);
await drain();
assert.equal(warmed.batches, 1);
assert.notEqual(cached.get(copyKey), oldCopy);

const invalidGenres = await cached.get(copyKey).clone().json();
invalidGenres.festivals.find(brand => brand[0] === 'alpha')[5] = '{';
for (const body of ['{', JSON.stringify({ created: now, festivals: [{}] }), JSON.stringify(invalidGenres)]) {
  cached.set(copyKey, new Response(body));
  const fresh = binding(sqlite);
  await listed('?limit=10', fresh);
  await drain();
  cached.delete([...cached.keys()].find(key => new URL(key).searchParams.get('filters')?.includes('"limit":10')));
  assert.equal(fresh.batches, 1);
}

cached.clear();
const recovery = binding(sqlite);
let fail = true;
recovery.batch = async function (statements) {
  if (fail) throw new Error('private-db-error');
  return originalBatch.call(this, statements);
};
await error('?limit=11', 503, 'database_unavailable', 'GET', { DB: recovery });
fail = false;
await listed('?limit=11', recovery);
await drain();
assert.equal(recovery.batches, 1);

delete globalThis.caches;
const dateShift = binding(sqlite);
now = RealDate.parse('2030-01-02T14:59:00Z');
assert.equal((await listed('?q=Alpha&month=1&status=upcoming', dateShift)).total, 1);
now += 60_000;
assert.equal((await listed('?q=Alpha&month=1&status=upcoming', dateShift)).total, 0);
assert.equal(dateShift.batches, 1);
now = initialTime;

// 開始側のタイマーが動かなくても、別のリクエストは期限切れの読み込みから復帰する。
const stalled = binding(sqlite);
let enteredStalled;
const startedStalled = new Promise(resolve => { enteredStalled = resolve; });
let releaseStalled;
stalled.batch = async function (statements) {
  const results = await originalBatch.call(this, statements);
  enteredStalled();
  await new Promise(resolve => { releaseStalled = resolve; });
  return results;
};
const setTimer = globalThis.setTimeout;
let fireWaiter;
try {
  globalThis.setTimeout = () => undefined;
  const abandoned = error('?limit=21', 503, 'database_unavailable', 'GET', { DB: stalled });
  await startedStalled;
  globalThis.setTimeout = callback => { fireWaiter = callback; };
  const waiting = error('?limit=22', 503, 'database_unavailable', 'GET', { DB: stalled });
  while (!fireWaiter) await Promise.resolve();
  now += 5000;
  fireWaiter();
  await waiting;

  // 元の batch は停止したままでも、新しいリクエストが読み直せる。
  globalThis.setTimeout = setTimer;
  let enteredReplacement;
  const startedReplacement = new Promise(resolve => { enteredReplacement = resolve; });
  let releaseReplacement;
  stalled.batch = async function (statements) {
    const results = await originalBatch.call(this, statements);
    enteredReplacement();
    await new Promise(resolve => { releaseReplacement = resolve; });
    return results;
  };
  const replacement = listed('?limit=23', stalled);
  await startedReplacement;
  releaseStalled();
  // 古い処理が遅れて終了しても、新しい pending を消さない。
  await abandoned;
  const shared = listed('?limit=25', stalled);
  releaseReplacement();
  await Promise.all([replacement, shared]);
  await listed('?limit=26', stalled);
  assert.equal(stalled.batches, 2);
} finally {
  globalThis.setTimeout = setTimer;
  now = initialTime;
}
await drain();

// 同規模の合成データで全表走査とキャッシュ復元の CPU を測る。
const { n: brandCount } = sqlite.prepare('SELECT count(*) AS n FROM festivals').get();
const { n: editionCount } = sqlite.prepare('SELECT count(*) AS n FROM editions').get();
for (let i = brandCount; i < 737; i++) {
  const id = `scale-${i}`;
  festival(id, `Techno Festival ${i} – Open Air Music`, {
    ja: `テクノ音楽祭 ${i}`, aliases: '["International Techno Festival","Open Air Music Festival"]',
    city: '東京都中央区', country: i % 2 ? 'JP' : 'DE', url: `https://example.test/festivals/${id}`,
  });
  edition(id, 'first', '2030-03-01', { city: '東京都中央区', url: `https://example.test/editions/${id}` });
  if (i < brandCount + 1371 - editionCount - (737 - brandCount)) {
    edition(id, 'previous', '2029-03-01', { status: 'held', end: '2029-03-02' });
  }
}
globalThis.caches = cache;
cached.clear();
const scaled = binding(sqlite);
await listed('?limit=12', scaled);
await drain();
assert.equal(scaled.rowsRead, 2108);
assert.equal(scaled.batches, 1);
await listed('?limit=13', scaled);
await drain();
assert.equal(scaled.rowsRead, 2108);
assert.equal(scaled.queries, 2);
const copyBody = await cached.get(copyKey).text();
const cpuUsage = process.threadCpuUsage ?? process.cpuUsage;
const cpu = [];
let coldCpu;
globalThis.caches = { default: {
  async match(key) { if (key.url === copyKey) return new Response(copyBody); },
  async put() {},
} };
for (let i = 0; i <= 100; i++) {
  const fromCache = binding(sqlite);
  const start = cpuUsage();
  await listed('?q=Techno+東京都&limit=100', fromCache, { waitUntil() {} });
  const { user, system } = cpuUsage(start);
  assert.equal(fromCache.rowsRead, 0);
  assert.equal(fromCache.queries, 0);
  const ms = (user + system) / 1000;
  if (i === 0) coldCpu = ms;
  else cpu.push(ms);
}
cpu.sort((a, b) => a - b);
console.log(`✅ フェス API（SQLite・キャッシュ・HEAD）: 走査行数 ${scaled.rowsRead} → 追加0行`);
console.log(`コピー ${Buffer.byteLength(copyBody)} bytes / 復元・検索・応答 CPU 同一プロセスでの計測初回 ${coldCpu.toFixed(2)}ms、続く100回の中央値 ${cpu[49].toFixed(2)}ms、p95 ${cpu[94].toFixed(2)}ms、最大 ${cpu[99].toFixed(2)}ms`);
// 既存のローカル Wrangler 環境があれば D1 の rows_read でも検証する。
const miniflare = process.env.FESTIVALS_API_MINIFLARE;
if (miniflare) {
  const entry = resolve(miniflare);
  const { Miniflare } = await import(pathToFileURL(entry));
  const { build } = createRequire(entry)('esbuild');
  const root = fileURLToPath(new URL('../', import.meta.url));
  const script = await build({
    stdin: { resolveDir: root, contents: `
      import worker from './cloudflare/worker.js';
      let reads = 0;
      const bindings = new WeakMap();
      export default { async fetch(request, env, ctx) {
        if (request.method === 'POST') {
          const { schema, tables } = await request.json();
          await env.DB.batch(schema.map(sql => env.DB.prepare(sql)));
          for (const [table, rows] of Object.entries(tables)) {
            const columns = Object.keys(rows[0]);
            const insert = env.DB.prepare(\`INSERT INTO \${table} (\${columns.join(',')}) VALUES (\${columns.map(() => '?').join(',')})\`);
            for (let i = 0; i < rows.length; i += 50) {
              await env.DB.batch(rows.slice(i, i + 50).map(row => insert.bind(...columns.map(column => row[column]))));
            }
          }
          return new Response();
        }
        if (!bindings.has(env.DB) || request.headers.has('X-Test-Restore')) {
          const db = env.DB;
          bindings.set(db, {
            prepare: sql => db.prepare(sql),
            async batch(statements) {
              const result = await db.batch(statements);
              reads += result.reduce((sum, item) => sum + item.meta.rows_read, 0);
              return result;
            },
          });
        }
        const response = await worker.fetch(request, { DB: bindings.get(env.DB) }, ctx);
        return new Response(response.body, { status: response.status, headers: { 'X-Rows-Read': reads } });
      }};
    ` },
    bundle: true, format: 'esm', write: false,
  });
  const mf = new Miniflare({
    modules: true, script: script.outputFiles[0].text, host: '127.0.0.1', d1Databases: { DB: 'festivals-api-local' },
  });
  try {
    const origin = await mf.ready;
    const schema = readFileSync(new URL('../migrations/0001_init.sql', import.meta.url), 'utf8')
      .replace(/^--.*$/gm, '').split(';').map(sql => sql.trim()).filter(Boolean);
    const tables = Object.fromEntries(['festivals', 'editions'].map(table => [
      table, sqlite.prepare(`SELECT * FROM ${table}`).all(),
    ]));
    const seed = await fetch(origin, { method: 'POST', body: JSON.stringify({ schema, tables }), signal: AbortSignal.timeout(15_000) });
    assert.ok(seed.ok, await seed.text());
    const fetchList = (query, headers) => fetch(new URL(`/api/festivals?${query}`, origin), {
      headers, signal: AbortSignal.timeout(10_000),
    });
    const firstResponse = await fetchList('limit=12');
    assert.equal(firstResponse.status, 200, await firstResponse.text());
    const firstRows = Number(firstResponse.headers.get('X-Rows-Read'));
    assert.equal(firstRows, 2108);
    const secondResponse = await fetchList('limit=13');
    assert.equal(secondResponse.status, 200, await secondResponse.text());
    assert.equal(Number(secondResponse.headers.get('X-Rows-Read')) - firstRows, 0);
    const restored = await fetchList('limit=14', { 'X-Test-Restore': '1' });
    assert.equal(restored.status, 200, await restored.text());
    assert.equal(Number(restored.headers.get('X-Rows-Read')) - firstRows, 0);
    console.log(`✅ ローカル D1 の meta.rows_read: ${firstRows} → メモリ・Cache API から各0行`);
  } finally {
    await mf.dispose();
  }
}

// 画像の表が遅い場合も検索結果を返し、本体のコピーを維持する。
cached.clear();
globalThis.caches = cache;
festival('sunice-festival', 'SunIce');
const imagesDB = binding(sqlite);
const prepareImages = imagesDB.prepare;
const versionSql = 'SELECT festival_id, substr(sha, 1, 16) AS sha FROM festival_images';
imagesDB.prepare = function (sql) {
  if (sql === versionSql && !this.imageQueries) {
    this.imageQueries++;
    return { all: () => new Promise(() => {}) };
  }
  return prepareImages.call(this, sql);
};
const beforeImages = now;
const startImages = performance.now();
const noTable = await request('?limit=2', 'GET', { DB: imagesDB });
assert.equal(noTable.status, 200);
assert.ok(performance.now() - startImages < 2000);
assert.equal(noTable.headers.get('cache-control'), 'public, max-age=30');
assert.ok((await noTable.json()).items.every(item => item.image_url === null));
now += 31_000;
const missingTable = await request('?limit=2', 'GET', { DB: imagesDB });
assert.equal(missingTable.status, 200);
assert.ok((await missingTable.json()).items.every(item => item.image_url === null));
assert.equal(imagesDB.imageQueries, 2);
assert.equal(imagesDB.batches, 1);

sqlite.exec(readFileSync(new URL('../migrations/0002_festival_images.sql', import.meta.url), 'utf8'));
const bytes = Uint8Array.of(82, 73, 70, 70);
const version = '0123456789abcdef';
const sha = version.repeat(4);
const addImage = sqlite.prepare("INSERT INTO festival_images VALUES (?, ?, ?, 'image', 'page', 'stamp', 0)");
for (const id of ['alpha', 'skip', 'merged', 'sunice-festival']) addImage.run(id, sha, bytes);
now += 31_000;
const listedImages = await listed('?limit=100&q=Orbit', imagesDB, null);
assert.equal(listedImages.items.find(item => item.festival_id === 'alpha').image_url, `/api/festivals/alpha/image?v=${version}`);
assert.equal((await listed('?q=SunIce', binding(sqlite), null)).items[0].image_url, null);
assert.equal(imagesDB.imageQueries, 3);
assert.equal(imagesDB.batches, 1);

const versionsKey = 'https://example.test/api/_internal/festival-image-versions-v1';
assert.equal(cached.get(versionsKey).headers.get('cache-control'), 'public, max-age=3600');
const coldDB = binding(sqlite);
assert.equal((await listed('?q=Orbit', coldDB)).items[0].image_url, `/api/festivals/alpha/image?v=${version}`);
assert.equal((await listed('?q=SunIce', coldDB)).items[0].image_url, null);
assert.equal(coldDB.imageQueries, 0);
for (const body of ['{', JSON.stringify({ until: now + 3600_000, entries: [['alpha', 'invalid']] })]) {
  cached.set(versionsKey, new Response(body));
  const freshDB = binding(sqlite);
  const fresh = await listed('?q=Orbit', freshDB);
  await drain();
  assert.equal(fresh.items[0].image_url, `/api/festivals/alpha/image?v=${version}`);
  assert.equal(freshDB.imageQueries, 1);
}

cached.delete(versionsKey);
const slowDB = binding(sqlite);
let releaseVersions;
const delayedVersions = new Promise(resolve => { releaseVersions = resolve; });
slowDB.prepare = function (sql) {
  const statement = prepareImages.call(this, sql);
  if (sql !== versionSql) return statement;
  return { async all() {
    await delayedVersions;
    return statement.all();
  } };
};
const timedOut = await listed('?q=Orbit', slowDB);
assert.equal(timedOut.items[0].image_url, null);
releaseVersions();
await drain();
const recovered = await listed('?q=Orbit', slowDB);
assert.equal(recovered.items[0].image_url, `/api/festivals/alpha/image?v=${version}`);
assert.equal(slowDB.imageQueries, 1);
assert.ok(cached.has(versionsKey));

cached.clear();
globalThis.caches = cache;
const path = `/alpha/image?v=${version}`;
const actualKey = `https://example.test/api/festivals${path}`;
const imageEnv = { DB: imagesDB };
const firstImage = await request(path + '&ignored=1', 'GET', imageEnv);
assert.equal(firstImage.status, 200);
for (const [name, value] of Object.entries({
  'content-type': 'image/webp', 'x-robots-tag': 'noindex', 'x-content-type-options': 'nosniff',
  'cache-control': 'public, max-age=86400', 'content-length': '4',
})) assert.equal(firstImage.headers.get(name), value);
assert.deepEqual(new Uint8Array(await firstImage.arrayBuffer()), bytes);
assert.deepEqual([...cached.keys()], [actualKey]);
const headImage = await request(path + '&ignored=2', 'HEAD', imageEnv);
assert.deepEqual([...headImage.headers], [...firstImage.headers]);
assert.equal(await headImage.text(), '');
assert.deepEqual([...cached.keys()], [actualKey]);
const stale = await request('/alpha/image?v=1111111111111111', 'GET', imageEnv);
assert.equal(stale.status, 200);
assert.equal(stale.headers.get('cache-control'), 'public, max-age=300');
assert.deepEqual(new Uint8Array(await stale.arrayBuffer()), bytes);
assert.deepEqual([...cached.keys()], [actualKey]);
for (const suffix of [
  '/alpha/image', '/alpha/image?v=bogus', path + '&v=' + version,
  ...['skip', 'merged', 'missing', 'sunice-festival'].map(id => `/${id}/image?v=${version}`),
]) await error(suffix, 404, 'not_found', 'GET', imageEnv);

const hiddenDB = { prepare() { assert.fail('D1 must not be read'); } };
globalThis.caches = { get default() { assert.fail('Cache API must not be read'); } };
const hidden = await request(`/sunice-festival/image?v=${version}`, 'GET', { DB: hiddenDB });
assert.equal(hidden.status, 404);
delete globalThis.caches;
await error(path, 503, 'database_unavailable', 'GET', { DB: { prepare() { throw new Error(); } } });
for (const image of [bytes, bytes.buffer, Array.from(bytes)]) {
  const db = { prepare: () => ({ bind: () => ({ first: async () => ({ sha, image }) }) }) };
  const imageResponse = await request(path, 'GET', { DB: db });
  assert.deepEqual(new Uint8Array(await imageResponse.arrayBuffer()), bytes);
}
globalThis.caches = cache;
sqlite.exec("UPDATE festivals SET merged_into = 'beta' WHERE festival_id = 'alpha'");
await error(path, 404, 'not_found', 'GET', imageEnv);
console.log('✅ フェス画像 API（表なし・時間切れ・公開条件・バージョン・HEAD・BLOB）');
now = beforeImages;
delete globalThis.caches;
// 既存の件数・キャッシュ検査が終わってから会期の境界を検証する。
async function boundaryIds(query, expected) {
  const { items } = await listed(query, DB);
  assert.deepEqual(items.map(item => item.festival_id), expected, `${new Date().toISOString()} ${query}`);
  return items;
}

festival('ongoing-range', 'Ongoing Range');
edition('ongoing-range', 'winter', '2030-12-28', { end: '2031-01-01' });
for (const status of ['cancelled', 'postponed', 'unknown']) {
  festival(`ongoing-${status}`, `Ongoing ${status}`);
  edition(`ongoing-${status}`, 'winter', '2030-12-28', { end: '2031-01-01', status });
}

DB = binding(sqlite);
for (const date of ['2030-12-27', '2030-12-28', '2030-12-29', '2031-01-01', '2031-01-02']) {
  now = RealDate.parse(`${date}T00:00:00Z`);
  const ended = date === '2031-01-02';
  const [upcoming] = await boundaryIds('?q=Ongoing&status=upcoming', ended ? [] : ['ongoing-range']);
  const [past] = await boundaryIds('?q=Ongoing%20Range&status=past', ended ? ['ongoing-range'] : []);
  if (ended) assert.equal(past.last_edition.edition_id, 'ongoing-range-winter', date);
  else {
    assert.equal(upcoming.next_edition.edition_id, 'ongoing-range-winter', date);
    assert.equal(upcoming.last_edition, null, date);
  }
}

festival('ongoing-single', 'Ongoing Single');
edition('ongoing-single', 'day', '2030-12-30');
DB = binding(sqlite);

now = RealDate.parse('2030-12-30T00:00:00Z');
const [single] = await boundaryIds('?q=Ongoing%20Single&status=upcoming', ['ongoing-single']);
assert.equal(single.next_edition.edition_id, 'ongoing-single-day');
now += 86_400_000;
await boundaryIds('?q=Ongoing%20Single&status=upcoming', []);

edition('ongoing-range', 'next', '2031-01-03');
festival('ongoing-later', 'Ongoing Later');
edition('ongoing-later', 'winter', '2030-12-31', { end: '2031-01-02' });
DB = binding(sqlite);
const [ongoing] = await boundaryIds('?q=Ongoing%20Range&status=upcoming', ['ongoing-range']);
assert.equal(ongoing.next_edition.edition_id, 'ongoing-range-winter');
for (const month of [12, 1]) {
  const query = `q=Ongoing&status=upcoming&month=${month}`;
  const result = await listed(`?${query}`, DB);
  assert.deepEqual(result.items.map(item => item.festival_id), ['ongoing-range', 'ongoing-later'], query);
  assert.equal(result.items[0].next_edition.edition_id, 'ongoing-range-winter', query);
  assert.deepEqual(result, await sqlList(DB, parameters(new URLSearchParams(query)), '2030-12-31'), query);
}
console.log('✅ 開催中の回（会期の境界・開催ステータス・月別・次回の順序）');

// A daily article refresh can request the current D1 detail even when a cached
// response for this festival already exists.
{
  globalThis.caches = cache;
  const url = 'https://example.test/api/festivals/beta';
  const db = binding(sqlite);
  const firstDetail = await worker.fetch(new Request(url), { DB: db }, ctx);
  assert.equal(firstDetail.status, 200);
  await drain();
  const withoutDatabase = binding(sqlite);
  withoutDatabase.prepare = () => { throw new Error('unexpected D1 access'); };
  assert.equal((await worker.fetch(new Request(url), { DB: withoutDatabase }, ctx)).status, 200);
  assert.equal((await worker.fetch(new Request(url, {
    headers: { 'Cache-Control': 'no-cache' },
  }), { DB: withoutDatabase }, ctx)).status, 503);
  delete globalThis.caches;
}
sqlite.close();
