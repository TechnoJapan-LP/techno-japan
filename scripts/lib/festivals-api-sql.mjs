import { editionFields, editionValue, festival, festivalFields, ISO_COUNTRIES, visible } from '../../cloudflare/festivals-api.js';

function summaryEdition(alias) {
  const properties = editionFields.map(field => `'${field}', ${editionValue(field, alias, 'f')}`);
  return `CASE WHEN ${alias}.edition_id IS NOT NULL THEN json_object(${properties.join(', ')}) END`;
}

export async function listFestivals(db, filters, today) {
  const bound = [];
  const bind = value => {
    bound.push(value);
    return `?${bound.length}`;
  };
  const asOf = bind(today);
  const { country, month, from, to, status, genre, setting, tier, terms, page, limit } = filters;
  const upcoming = `e.event_status = 'scheduled' AND e.date_start IS NOT NULL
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

