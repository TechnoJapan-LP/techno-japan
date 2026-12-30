import genreGroups from './genre-groups.json' with {type:'json'};

export const fields = {
  festival:'name name_ja aliases country region city timezone type genres size_band setting founded_year brand_status official_url instagram ra_promoter_id coverage_tier merged_into last_verified_at skip_reason last_source_url memo'.split(' '),
  edition:'edition_no date_start date_end date_precision event_status ticket_status country city location location_ja lat lng ticket_url source_url confidence memo'.split(' '),
};

const choices = {
  coverage_tier:['directory','skip'],
  date_precision:['day','month','season','year'],
  event_status:['scheduled','held','postponed','cancelled','unknown'],
  ticket_status:['announced','on-sale','soldout'],
};
const countries = new Set('AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW'.split(' '));

export function domain(value) {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value) || /[\s\u0000-\u001f]/.test(value)) return null;
  try {
    const url = new URL(value);
    if (['http:', 'https:'].includes(url.protocol)) return url.hostname.replace(/^www\./, '');
  } catch {}
  return null;
}

function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false;
  const date = new Date(value);
  return Number.isFinite(+date) && date.toISOString().slice(0, 10) === value;
}

export function validateCatalog({entity, id, festivalId, current, patch, sourceUrl, create}) {
  const errors = [];
  const fail = (field, code) => errors.push({field, code});
  const values = {};
  for (const [field, raw] of Object.entries(patch)) {
    let value = typeof raw === 'string' ? raw.trim() || null : raw;
    if (['aliases','genres'].includes(field)) {
      if (value === null) value = [];
      if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) {
        fail(field, 'invalid_array');
        continue;
      }
      value = JSON.stringify([...new Set(value.map(item =>
        field === 'genres' ? item.trim().toUpperCase() : item.trim()).filter(Boolean))]);
    } else if (value !== null) {
      if (['lat','lng'].includes(field)) {
        if (!Number.isFinite(value) || Math.abs(value) > (field === 'lat' ? 90 : 180)) fail(field, 'invalid_coordinate');
      } else if (['founded_year','edition_no'].includes(field)) {
        if (!Number.isSafeInteger(value)) fail(field, 'invalid_integer');
      } else if (typeof value !== 'string') {
        fail(field, 'invalid_text');
      } else if (['date_start','date_end','last_verified_at'].includes(field) && !validDate(value)) {
        fail(field, 'invalid_date');
      } else if (['official_url','instagram','ticket_url','source_url','last_source_url'].includes(field) && !domain(value)) {
        fail(field, 'invalid_url');
      } else if (field === 'country' && !countries.has(value)) {
        fail(field, 'invalid_country');
      } else if (Object.hasOwn(choices, field) && !choices[field].includes(value)) {
        fail(field, 'invalid_choice');
      }
    }
    values[field] = value;
  }
  if (sourceUrl != null && !domain(sourceUrl)) fail('source_url', 'invalid_url');
  const row = {...current, ...values};
  if (entity === 'festival') {
    if (create && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)) fail('festival_id', 'invalid_id');
    if (!row.name) fail('name', 'required');
    if (!row.coverage_tier) fail('coverage_tier', 'required');
    if (row.coverage_tier === 'skip' && !row.skip_reason && (create || 'coverage_tier' in patch || 'skip_reason' in patch)) {
      fail('skip_reason', 'required');
    }
    if ('genres' in values) {
      values.genre_groups = JSON.stringify([...new Set(JSON.parse(values.genres).map(genre =>
        Object.hasOwn(genreGroups, genre) ? genreGroups[genre] : genre))]);
    }
  } else {
    const suffix = id.startsWith(festivalId + '-') ? id.slice(festivalId.length + 1) : '';
    if (create && !/^\d{4}(?:-(?:[2-9]|[1-9]\d+))?$/.test(suffix)) fail('edition_id', 'invalid_id');
    if (!row.event_status) fail('event_status', 'required');
    if (row.event_status === 'scheduled' && !(sourceUrl || row.source_url)) fail('source_url', 'required');
    if ((row.date_start || row.date_end) && !row.date_precision) fail('date_precision', 'required');
    if (row.date_start && row.date_end && row.date_end < row.date_start) fail('date_end', 'before_start');
    if ((row.lat == null) !== (row.lng == null)) fail(row.lat == null ? 'lat' : 'lng', 'coordinate_pair_required');
  }
  return {values, errors};
}
