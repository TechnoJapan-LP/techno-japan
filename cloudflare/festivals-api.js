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
  return new Response(head ? null : JSON.stringify(body), {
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

function summaryEdition(alias) {
  const properties = editionFields.map(field => `'${field}', ${editionValue(field, alias, 'f')}`);
  return `CASE WHEN ${alias}.edition_id IS NOT NULL THEN json_object(${properties.join(', ')}) END`;
}

function festival(row) {
  const item = Object.fromEntries(festivalFields.map(field => [field, row[field]]));
  const { last_verified_at, ...fields } = item;
  const has_page = item.coverage_tier === 'editorial';
  return {
    ...fields,
    genres: JSON.parse(item.genres),
    genre_groups: JSON.parse(item.genre_groups),
    has_page,
    page_url: has_page ? `/festivals/${item.festival_id}.html` : null,
    last_verified: last_verified_at,
  };
}

const visible = "f.coverage_tier IN ('directory', 'editorial') AND NULLIF(TRIM(f.merged_into), '') IS NULL";

async function listFestivals(db, filters, today) {
  const bound = [];
  const bind = value => {
    bound.push(value);
    return `?${bound.length}`;
  };
  const asOf = bind(today);
  const { country, month, from, to, status, genre, setting, tier, terms, page, limit } = filters;
  const upcoming = `e.event_status = 'scheduled' AND e.date_start >= ${asOf}
    AND COALESCE(e.date_end, e.date_start) >= ${asOf}
    AND NULLIF(TRIM(e.date_precision), '') IS NOT NULL
    AND COALESCE(NULLIF(TRIM(e.city), ''), NULLIF(TRIM(f.city), '')) IS NOT NULL
    AND COALESCE(NULLIF(TRIM(e.source_url), ''), NULLIF(TRIM(f.official_url), '')) IS NOT NULL`;
  const past = `COALESCE(e.date_end, e.date_start) < ${asOf}
    AND e.event_status NOT IN ('cancelled', 'postponed')`;
  const editionFilters = [];
  const countryChoices = country.map(bind).join(', ');
  const editionCountry = editionValue('country', 'e', 'f');
  const nextCountry = country.length ? `AND ${editionCountry} IN (${countryChoices})` : '';
  if (month) {
    const mm = bind(String(month).padStart(2, '0'));
    editionFilters.push(`(${mm} = SUBSTR(e.date_start, 6, 2) OR ${mm} = SUBSTR(e.date_end, 6, 2))`);
  }
  if (from) editionFilters.push(`COALESCE(e.date_end, e.date_start) >= ${bind(from)}`);
  if (to) editionFilters.push(`e.date_start <= ${bind(to)}`);
  if (status === 'upcoming') editionFilters.push(upcoming);
  if (status === 'past') editionFilters.push(past);
  const matchingEdition = editionFilters.join(' AND ') || '1';

  const where = [visible, `f.coverage_tier IN (${tier.map(bind).join(', ')})`];
  if (genre.length) {
    where.push(`EXISTS (SELECT 1 FROM json_each(f.genre_groups) g
      WHERE UPPER(g.value) IN (${genre.map(bind).join(', ')}))`);
  }
  if (setting) where.push(`LOWER(TRIM(f.setting)) = ${bind(setting)}`);

  const long = terms.filter(term => [...term].length >= 3);
  const short = terms.filter(term => [...term].length < 3);
  if (long.length) {
    const match = long.map(term => `"${term.replaceAll('"', '""')}"`).join(' AND ');
    where.push(`f.festival_id IN (SELECT festival_id FROM festivals_fts WHERE festivals_fts MATCH ${bind(match)})`);
  }
  if (short.length) {
    const patterns = short.map(term => `%${term.replace(/[\\%_]/g, '\\$&')}%`);
    const columns = ['name', 'name_ja', 'aliases', 'city', 'country'];
    where.push(`NOT EXISTS (SELECT 1 FROM json_each(${bind(JSON.stringify(patterns))}) term
      WHERE NOT (${columns.map(column => `COALESCE(f.${column}, '') LIKE term.value ESCAPE '\\'`).join(' OR ')}))`);
  }

  const requiresEdition = status !== 'all' || month || from || to;
  const withoutEdition = requiresEdition ? '' : `
      UNION ALL
      SELECT f.festival_id, f.country FROM eligible f
      WHERE NOT EXISTS (SELECT 1 FROM editions e WHERE e.festival_id = f.festival_id)`;
  const countryMatch = country.length ? `AND c.code IN (${countryChoices})` : '';
  const matchingFestival = country.length || requiresEdition
    ? `WHERE EXISTS (SELECT 1 FROM matching_countries c WHERE c.festival_id = f.festival_id ${countryMatch})`
    : '';
  const validCountries = bind(JSON.stringify([...ISO_COUNTRIES]));
  const order = 'n.date_start IS NULL, n.date_start, f.name COLLATE NOCASE, f.festival_id';
  const { results } = await db.prepare(`
    WITH eligible AS (
      SELECT f.* FROM festivals f WHERE ${where.join(' AND ')}
    ), matching_countries AS (
      SELECT f.festival_id, ${editionCountry} AS code
      FROM eligible f JOIN editions e ON e.festival_id = f.festival_id
      WHERE ${matchingEdition}
      ${withoutEdition}
    ), country_counts AS (
      SELECT json_group_array(json_object('code', code, 'count', count)) AS countries
      FROM (
        SELECT code, COUNT(DISTINCT festival_id) AS count FROM matching_countries
        WHERE code IN (SELECT value FROM json_each(${validCountries}))
        GROUP BY code ORDER BY code
      )
    ), matches AS (
      SELECT f.*, (
        SELECT e.edition_id FROM editions e
        WHERE e.festival_id = f.festival_id AND ${matchingEdition} ${nextCountry} AND ${upcoming}
        ORDER BY e.date_start, e.edition_id LIMIT 1
      ) AS next_id
      FROM eligible f ${matchingFestival}
    ), page_items AS (
      SELECT f.festival_id FROM matches f LEFT JOIN editions n ON n.edition_id = f.next_id
      ORDER BY ${order} LIMIT ${bind(limit)} OFFSET ${bind((page - 1) * limit)}
    )
    SELECT (SELECT COUNT(*) FROM matches) AS total,
      (SELECT countries FROM country_counts) AS countries,
      ${festivalFields.map(field => `f.${field}`).join(', ')},
      ${summaryEdition('n')} AS next_edition, ${summaryEdition('l')} AS last_edition
    FROM (SELECT 1) LEFT JOIN page_items p ON 1
    LEFT JOIN matches f ON f.festival_id = p.festival_id
    LEFT JOIN editions n ON n.edition_id = f.next_id
    LEFT JOIN editions l ON l.edition_id = (
      SELECT e.edition_id FROM editions e WHERE e.festival_id = f.festival_id AND ${past}
      ORDER BY COALESCE(e.date_end, e.date_start) DESC, e.date_start DESC, e.edition_id DESC LIMIT 1
    )
    ORDER BY ${order}
  `).bind(...bound).all();
  const total = results[0].total;
  const items = results.filter(row => row.festival_id !== null).map(row => ({
    ...festival(row),
    next_edition: JSON.parse(row.next_edition),
    last_edition: JSON.parse(row.last_edition),
  }));
  return { items, total, page, limit, pages: Math.ceil(total / limit), as_of: today, countries: JSON.parse(results[0].countries) };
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
  try {
    data = listing ? await listFestivals(env.DB, filters, today) : await festivalDetail(env.DB, id);
  } catch {
    return unavailable();
  }
  if (!data) return notFound();
  const result = response(data, 200, false);
  if (cache) {
    const store = async () => {
      try {
        await cache.put(key, result.clone());
      } catch {
        // キャッシュの書き込み失敗は API 応答に影響させない。
      }
    };
    if (ctx?.waitUntil) ctx.waitUntil(store());
    else await store();
  }
  return head ? new Response(null, { status: 200, headers: result.headers }) : result;
}
