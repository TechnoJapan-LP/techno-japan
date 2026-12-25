import { trigramFold } from './sqlite-trigram-fold.js';
import genreGroups from './genre-groups.json' with { type: 'json' };

const ROOT = '/api/festivals';
const TIERS = ['directory', 'editorial'];
const ISO_COUNTRIES = new Set(('AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ ' +
  'CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR ' +
  'GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP ' +
  'KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ ' +
  'NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW ' +
  'SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ ' +
  'VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW').split(' '));
const todayInJapan = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' });
const editionFields = [
  'edition_id', 'date_start', 'date_end', 'date_precision', 'event_status',
  'ticket_status', 'city', 'country', 'source_url',
];
const festivalFields = [
  'festival_id', 'name', 'name_ja', 'country', 'city', 'genres', 'genre_groups', 'setting',
  'coverage_tier', 'official_url', 'instagram', 'last_verified_at',
];

function response(body, status, head, extra) {
  return jsonResponse(head ? null : JSON.stringify(body), status, extra);
}

function jsonResponse(body, status, extra) {
  return new Response(body, {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Robots-Tag': 'noindex',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': status === 200 ? 'public, max-age=3600' : 'no-store',
      ...extra,
    },
  });
}

class InvalidParameter extends Error {
  constructor(name, expectation) {
    super(`${name}: ${expectation}`);
    this.code = `invalid_${name}`;
  }
}

function parameters(params) {
  function one(name, fallback = null) {
    const values = params.getAll(name);
    if (values.length > 1) throw new InvalidParameter(name, 'Specify only one value.');
    return values[0] ?? fallback;
  }
  function list(name, fallback, normalize, valid, expectation, max = 20) {
    if (!params.has(name)) return fallback;
    const values = [...new Set(params.getAll(name).flatMap(value =>
      value.split(',').map(part => normalize(part.trim()))))].sort();
    if (values.length > max || !values.every(valid)) {
      throw new InvalidParameter(name, expectation);
    }
    return values;
  }
  function integer(name, max, fallback) {
    const value = one(name);
    if (value === null) return fallback;
    if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > max) {
      throw new InvalidParameter(name, `Enter an integer from 1 to ${max}.`);
    }
    return Number(value);
  }
  function date(name) {
    const value = one(name);
    if (value === null) return null;
    const parsed = new Date(`${value}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-')
      || !Number.isFinite(+parsed) || parsed.toISOString().slice(0, 10) !== value) {
      throw new InvalidParameter(name, 'Enter a valid date in YYYY-MM-DD format.');
    }
    return value;
  }
  const from = date('from');
  const to = date('to');
  if (from && to && from > to) throw new InvalidParameter('to', 'Enter a date on or after from.');
  const status = one('status', 'all');
  if (!['upcoming', 'past', 'all'].includes(status)) {
    throw new InvalidParameter('status', 'Choose upcoming, past, or all.');
  }
  const setting = one('setting')?.trim().toLowerCase() ?? null;
  if (setting !== null && !['open-air', 'indoor', 'beach', 'forest', 'urban'].includes(setting)) {
    throw new InvalidParameter('setting', 'Choose open-air, indoor, beach, forest, or urban.');
  }
  const q = one('q', '').normalize('NFKC').trim();
  if ([...q].length > 100 || q.includes('\0')) {
    throw new InvalidParameter('q', 'Enter a search term of up to 100 characters without null characters.');
  }
  return {
    country: list('country', [], value => value.toUpperCase(), value => ISO_COUNTRIES.has(value),
      'Enter up to 20 two-letter country codes.'),
    genre: list('genre', [], value => {
      const upper = value.toUpperCase();
      return genreGroups[upper] ?? upper;
    }, value => /^[\p{L}\p{N}][\p{L}\p{N} &/+._-]{0,63}$/u.test(value),
      'Enter up to 20 valid genre names.'),
    tier: list('tier', TIERS, value => value, value => TIERS.includes(value),
      'Choose directory, editorial, or both.', 2),
    month: integer('month', 12, null), from, to, status, setting,
    terms: [...new Set(q.split(/\s+/u).filter(Boolean))].sort(),
    page: integer('page', 1000, 1), limit: integer('limit', 100, 24),
  };
}

function editionValue(field, alias, brand) {
  if (field === 'country') return `COALESCE(${alias}.country, ${brand}.country)`;
  if (field === 'city') return `COALESCE(NULLIF(TRIM(${alias}.city), ''), ${brand}.city)`;
  return `${alias}.${field}`;
}

function festival(row) {
  const {
    festival_id, name, name_ja, country, city, genres, genre_groups, setting,
    coverage_tier, official_url, instagram, last_verified_at,
  } = row;
  const has_page = coverage_tier === 'editorial';
  return {
    festival_id, name, name_ja, country, city,
    genres: JSON.parse(genres), genre_groups: JSON.parse(genre_groups),
    setting, coverage_tier, official_url, instagram, has_page,
    page_url: has_page ? `/festivals/${festival_id}.html` : null,
    last_verified: last_verified_at,
  };
}

const visible = "f.coverage_tier IN ('directory', 'editorial') AND NULLIF(TRIM(f.merged_into), '') IS NULL";

const snapshotTtl = 6 * 60 * 60 * 1000;
const snapshotRetry = 30 * 1000;
const snapshots = new WeakMap();
// 公開 URL と応答キャッシュから分ける。
const snapshotUrl = 'https://festival-snapshot.invalid/api/_internal/festivals-snapshot-v3';
const snapshotFestivalFields = [...festivalFields, 'aliases'];
const snapshotEditionFields = ['festival_id', ...editionFields];
const snapshotTimeout = 5000;

// 保存形式ではフィールド名を省き、開催回をブランドごとにまとめる。
function packBrand(brand) {
  const {
    festival_id, name, name_ja, country, city, genres, genre_groups, setting,
    coverage_tier, official_url, instagram, last_verified_at, aliases, editions,
  } = brand;
  return [
    festival_id, name, name_ja, country, city, genres, genre_groups, setting,
    coverage_tier, official_url, instagram, last_verified_at, aliases,
    editions.map(row => [
      row.edition_id, row.date_start, row.date_end, row.date_precision, row.event_status,
      row.ticket_status, row.city, row.country, row.source_url,
    ]),
  ];
}

function unpackBrand(values) {
  if (!Array.isArray(values) || values.length !== 14) throw new Error('Invalid snapshot brand');
  const [
    festival_id, name, name_ja, country, city, genres, genre_groups, setting,
    coverage_tier, official_url, instagram, last_verified_at, aliases, rows,
  ] = values;
  if (typeof festival_id !== 'string' || typeof name !== 'string' || !TIERS.includes(coverage_tier)
    || !Array.isArray(rows)) throw new Error('Invalid snapshot brand');
  const editions = rows.map(row => {
    if (!Array.isArray(row) || row.length !== 9) throw new Error('Invalid snapshot edition');
    return {
      edition_id: row[0], date_start: row[1], date_end: row[2], date_precision: row[3],
      event_status: row[4], ticket_status: row[5], city: row[6], country: row[7], source_url: row[8],
    };
  });
  return {
    festival_id, name, name_ja, country, city, genres, genre_groups, setting,
    coverage_tier, official_url, instagram, last_verified_at, aliases, editions,
  };
}

async function readSnapshot(db, cache, key, pending) {
  try {
    const cached = await cache?.match(key);
    if (cached?.status === 200) {
      const copy = await cached.json();
      const { created, festivals } = copy;
      const now = Date.now();
      if (Number.isFinite(created) && created <= now && now - created < snapshotTtl
        && Array.isArray(festivals)) {
        return { copy: { created, festivals: festivals.map(unpackBrand), restored: true } };
      }
    }
  } catch {
    // 壊れたコピーは D1 で作り直す。
  }

  if (pending.expired) throw new Error('Snapshot read timed out');
  const created = Date.now();
  const [brands, events] = await db.batch([
    db.prepare(`SELECT ${snapshotFestivalFields.join(', ')} FROM festivals f NOT INDEXED WHERE ${visible}`),
    db.prepare(`SELECT ${snapshotEditionFields.join(', ')} FROM editions NOT INDEXED`),
  ]);
  if (!brands.success || !events.success) throw new Error('Snapshot query failed');
  const byId = new Map();
  for (const brand of brands.results) {
    brand.editions = [];
    byId.set(brand.festival_id, brand);
  }
  for (const row of events.results) byId.get(row.festival_id)?.editions.push(row);
  return { copy: { created, festivals: brands.results }, fromD1: true };
}

function expireSnapshot(state, pending) {
  if (state.pending !== pending) return;
  pending.expired = true;
  state.pending = null;
}

async function refreshSnapshot(state, pending, db, cache, key, ctx, invalidCopy) {
  try {
    const { copy, fromD1 } = await readSnapshot(db, invalidCopy ? null : cache, key, pending);
    // 期限切れの読み込みは、遅れて完了しても新しいコピーを書き換えない。
    if (state.pending !== pending || Date.now() >= pending.deadline) {
      throw new Error('Snapshot read timed out');
    }
    state.copy = copy;
    state.retryAt = 0;
    if (fromD1 && cache) {
      const store = async () => {
        try {
          const packed = { created: copy.created, festivals: copy.festivals.map(packBrand) };
          await cache.put(key, new Response(JSON.stringify(packed), {
            headers: { 'Cache-Control': `public, max-age=${Math.floor(snapshotTtl / 1000)}` },
          }));
        } catch {
          // コピーはメモリからも使える。
        }
      };
      if (ctx?.waitUntil) ctx.waitUntil(store());
      else await store();
    }
    return copy;
  } catch (cause) {
    if (!state.copy) throw cause;
    if (state.pending === pending) state.retryAt = Date.now() + snapshotRetry;
    return state.copy;
  } finally {
    if (state.pending === pending) state.pending = null;
  }
}

// 開始側が中断されても、待つリクエスト自身のタイマーで共有の読み込みを解除する。
async function waitForSnapshot(state, pending) {
  let timer;
  try {
    const timeout = new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        expireSnapshot(state, pending);
        if (state.copy) resolve(state.copy);
        else reject(new Error('Snapshot read timed out'));
      }, Math.max(0, pending.deadline - Date.now()));
    });
    return await Promise.race([pending.promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function loadSnapshot(db, cache, ctx, invalidCopy) {
  let state = snapshots.get(db);
  if (!state) {
    state = {};
    snapshots.set(db, state);
  }
  if (invalidCopy && state.copy === invalidCopy) {
    state.copy = null;
    state.retryAt = 0;
  }
  const now = Date.now();
  if (state.pending && now >= state.pending.deadline) expireSnapshot(state, state.pending);
  if (state.copy && (now - state.copy.created < snapshotTtl || now < state.retryAt)) return state.copy;
  if (state.pending) return waitForSnapshot(state, state.pending);
  const pending = { deadline: now + snapshotTimeout };
  state.pending = pending;
  pending.promise = refreshSnapshot(state, pending, db, cache, new Request(snapshotUrl), ctx, invalidCopy);
  const waiting = waitForSnapshot(state, pending);
  ctx?.waitUntil?.(waiting.catch(() => {}));
  return waiting;
}

const nonAscii = /[^\x00-\x7F]/;
const asciiLower = value => nonAscii.test(value) ? value.replace(/[A-Z]+/g, chars => chars.toLowerCase()) : value.toLowerCase();
const asciiUpper = value => value.replace(/[a-z]+/g, chars => chars.toUpperCase());
function trimSpaces(value) {
  if (!value) return null;
  return value[0] === ' ' || value.at(-1) === ' ' ? value.replace(/^ +| +$/g, '') || null : value;
}
function beforeNul(value) {
  if (!value) return '';
  const index = value.indexOf('\0');
  return index < 0 ? value : value.slice(0, index);
}

const surrogate = /[\uD800-\uDBFF]/;

function binaryOrder(a, b, hasSurrogate) {
  if (a === b) return 0;
  if (a === null) return -1;
  if (b === null) return 1;
  if (!(hasSurrogate ?? (surrogate.test(a) || surrogate.test(b)))) return a < b ? -1 : 1;
  // UTF-8 はコードポイント順。
  let i = 0;
  while (i < a.length && a.charCodeAt(i) === b.charCodeAt(i)) i++;
  if (i === a.length) return -1;
  if (i === b.length) return 1;
  return a.codePointAt(i) - b.codePointAt(i);
}

const utf8 = new TextEncoder();
function monthOf(date) {
  const text = beforeNul(date);
  return surrogate.test(text) ? [...text].slice(5, 7).join('') : text.slice(5, 7);
}

function editionSummary(row, brand) {
  if (!row) return null;
  const { edition_id, date_start, date_end, date_precision, event_status, ticket_status, source_url } = row;
  return {
    edition_id, date_start, date_end, date_precision, event_status, ticket_status,
    city: trimSpaces(row.city) ?? brand.city, country: row.country ?? brand.country, source_url,
  };
}

function lastEdition(editions, today) {
  let last = null;
  let lastEnd = null;
  for (const edition of editions) {
    const end = edition.date_end ?? edition.date_start;
    if (end === null || end >= today || edition.event_status === null
      || edition.event_status === 'cancelled' || edition.event_status === 'postponed') continue;
    if (!last || (binaryOrder(end, lastEnd) || binaryOrder(edition.date_start, last.date_start)
      || binaryOrder(edition.edition_id, last.edition_id)) > 0) {
      last = edition;
      lastEnd = end;
    }
  }
  return last;
}

function searchColumns(brand) {
  return [brand.name, brand.name_ja, brand.aliases, brand.city, brand.country];
}

function listFestivals(copy, filters, today) {
  const { country, month, from, to, status, genre, setting, tier, terms, page, limit } = filters;
  const long = [];
  const short = [];
  for (const term of terms) {
    if ([...term].length >= 3) long.push(trigramFold(term));
    else short.push(asciiLower(term));
  }
  const requiresEdition = Boolean(month || from || to || status !== 'all');
  const mm = String(month).padStart(2, '0');
  const counts = new Map();
  const matches = [];
  for (const brand of copy.festivals) {
    if (!tier.includes(brand.coverage_tier)) continue;
    if (setting && asciiLower(trimSpaces(brand.setting) ?? '') !== setting) continue;
    if (genre.length) {
      const groups = JSON.parse(brand.genre_groups);
      const values = groups && typeof groups === 'object' ? Object.values(groups) : [groups];
      if (!values.some(group => typeof group === 'string' && genre.includes(asciiUpper(group)))) continue;
    }
    // 検索語に空白はないので、改行で列を区切る。
    if (short.length || long.length) {
      const columns = searchColumns(brand);
      if (short.length) {
        const text = asciiLower(columns.map(beforeNul).join('\n'));
        if (!short.every(term => text.includes(term))) continue;
      }
      if (long.length) {
        const text = trigramFold(columns.join('\n').replaceAll('\0', ''));
        if (!long.every(term => text.includes(term))) continue;
      }
    }

    const editions = brand.editions;
    const codes = new Set();
    if (!editions.length && !requiresEdition) codes.add(brand.country);
    let next = null;
    for (const edition of editions) {
      const start = edition.date_start;
      const end = edition.date_end ?? start;
      if (month && monthOf(start) !== mm && monthOf(edition.date_end) !== mm) continue;
      if (from && (end === null || end < from)) continue;
      if (to && (start === null || start > to)) continue;
      const upcoming = edition.event_status === 'scheduled' && start !== null && start >= today
        && end >= today && trimSpaces(edition.date_precision)
        && (trimSpaces(edition.city) || trimSpaces(brand.city))
        && (trimSpaces(edition.source_url) || trimSpaces(brand.official_url));
      if (status === 'upcoming' && !upcoming) continue;
      if (status === 'past' && (end === null || end >= today || edition.event_status === null
        || edition.event_status === 'cancelled' || edition.event_status === 'postponed')) continue;
      const code = edition.country ?? brand.country;
      codes.add(code);
      if (upcoming && (!country.length || country.includes(code))
        && (!next || (binaryOrder(start, next.date_start) || binaryOrder(edition.edition_id, next.edition_id)) < 0)) {
        next = edition;
      }
    }
    for (const code of codes) {
      if (ISO_COUNTRIES.has(code)) counts.set(code, (counts.get(code) ?? 0) + 1);
    }
    if (country.length ? !country.some(code => codes.has(code)) : requiresEdition && !codes.size) continue;
    const name = beforeNul(brand.name);
    const nameSuffixBytes = name.length === brand.name.length ? 0 : utf8.encode(brand.name.slice(name.length)).length;
    const foldedName = asciiLower(name);
    matches.push({
      brand, next, start: next?.date_start ?? null, name: foldedName,
      nameSuffixBytes, wideName: surrogate.test(foldedName),
    });
  }
  matches.sort((a, b) => (a.start === b.start ? 0
    : a.start === null ? 1 : b.start === null ? -1 : binaryOrder(a.start, b.start))
    || binaryOrder(a.name, b.name, a.wideName || b.wideName) || a.nameSuffixBytes - b.nameSuffixBytes
    || binaryOrder(a.brand.festival_id, b.brand.festival_id));
  const total = matches.length;
  const items = matches.slice((page - 1) * limit, page * limit).map(({ brand, next }) => ({
    ...festival(brand),
    next_edition: editionSummary(next, brand),
    last_edition: editionSummary(lastEdition(brand.editions, today), brand),
  }));
  const countries = [...counts.keys()].sort().map(code => ({ code, count: counts.get(code) }));
  return { items, total, page, limit, pages: Math.ceil(total / limit), as_of: today, countries };
}

async function festivalDetail(db, id) {
  const row = await db.prepare(`SELECT ${festivalFields.map(field => `f.${field}`).join(', ')}
    FROM festivals f WHERE f.festival_id = ? AND ${visible}`).bind(id).first();
  if (!row) return null;
  const fields = [...editionFields, 'location', 'location_ja', 'ticket_url'];
  const projection = fields.map(field => `${editionValue(field, 'e', 'f')} AS ${field}`);
  const { results: editions } = await db.prepare(`SELECT ${projection.join(', ')}
    FROM editions e JOIN festivals f ON f.festival_id = e.festival_id
    WHERE e.festival_id = ? ORDER BY e.date_start DESC, e.date_end DESC, e.edition_id DESC`).bind(id).all();
  return { ...festival(row), editions };
}

export async function festivalsApi(request, env, ctx) {
  const head = request.method === 'HEAD';
  const error = (status, code, message, extra) => response({ code, message }, status, head, extra);
  if (request.method !== 'GET' && !head) {
    return error(405, 'method_not_allowed', 'Use GET or HEAD.', { Allow: 'GET, HEAD' });
  }

  const url = new URL(request.url);
  const listing = url.pathname === ROOT;
  const detail = /^\/api\/festivals\/([^/]+)$/.exec(url.pathname);
  const notFound = () => error(404, 'not_found', 'The requested page was not found.');
  if (!listing && !detail) return notFound();
  const id = detail?.[1];
  if (id && !/^[a-z0-9-]+$/.test(id)) {
    return error(400, 'invalid_id', 'Use lowercase ASCII letters, digits, and hyphens in the ID.');
  }
  const unavailable = () => error(503, 'database_unavailable', 'Festival information is unavailable. Try again later.');
  let filters;
  try {
    filters = listing ? parameters(url.searchParams) : null;
  } catch (cause) {
    if (cause instanceof InvalidParameter) return error(400, cause.code, cause.message);
    throw cause;
  }
  if (!env?.DB) return unavailable();

  const today = todayInJapan.format(new Date());
  url.search = new URLSearchParams({ as_of: today, ...(filters && { filters: JSON.stringify(filters), list_version: '2' }) });
  const key = new Request(url);
  let cache;
  try {
    cache = globalThis.caches?.default;
    const cached = await cache?.match(key);
    if (cached?.status === 200) {
      return head ? new Response(null, { status: 200, headers: cached.headers }) : cached;
    }
  } catch {
    // キャッシュが使えない場合も D1 から返す。
  }

  let data;
  let snapshot;
  try {
    if (listing) {
      snapshot = await loadSnapshot(env.DB, cache, ctx);
      try {
        data = listFestivals(snapshot, filters, today);
      } catch (cause) {
        if (!snapshot.restored) throw cause;
        snapshot = await loadSnapshot(env.DB, cache, ctx, snapshot);
        data = listFestivals(snapshot, filters, today);
      }
    } else {
      data = await festivalDetail(env.DB, id);
    }
  } catch {
    return unavailable();
  }
  if (!data) return notFound();
  const body = JSON.stringify(data);
  if (cache && (!snapshot || Date.now() - snapshot.created < snapshotTtl)) {
    const store = async () => {
      try {
        await cache.put(key, jsonResponse(body, 200));
      } catch {
        // キャッシュの書き込み失敗は API 応答に影響させない。
      }
    };
    if (ctx?.waitUntil) ctx.waitUntil(store());
    else await store();
  }
  return jsonResponse(head ? null : body, 200);
}

export { editionFields, editionValue, festival, festivalFields, ISO_COUNTRIES, parameters, visible };
