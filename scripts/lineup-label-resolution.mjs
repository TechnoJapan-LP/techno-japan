/**
 * LINEUPS/FESTIVALS.LINEUP の ACT_LABEL を公開アーティストへ解決する。
 * データ取得や書き出しを伴わない純粋な判定として切り出しておく。
 */

export const ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const normName = (value) => String(value || '').toLowerCase().replace(/\s+/g, ' ').trim();
const looseName = (value) => String(value || '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const looseIndexCache = new WeakMap();
const LIVE_COMPOSITE_RE = /&|b2b| x |×|\/|\+|,/i;

/** CMS が未登録アクトに付ける表示用マーカーを保存前に除去する。 */
export function stripLeadingLineupMarkers(value) {
  return typeof value === 'string' ? value.replace(/^\?+/, '') : value;
}

/** 文字列配列を、先頭マーカーがある要素だけコピーして正規化する。 */
export function normalizeLineupArray(values) {
  if (!Array.isArray(values)) return values;
  let normalized = values;
  for (let i = 0; i < values.length; i += 1) {
    const next = stripLeadingLineupMarkers(values[i]);
    if (next !== values[i]) {
      if (normalized === values) normalized = values.slice();
      normalized[i] = next;
    }
  }
  return normalized;
}

/** LINEUPS の行を、変更が必要な値だけ遅延コピーして正規化する。 */
export function normalizeLineupRowMarkers(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return row;
  let normalized = row;
  const set = (key, value) => {
    if (value === row[key]) return;
    if (normalized === row) normalized = { ...row };
    normalized[key] = value;
  };

  set('ACT_LABEL', stripLeadingLineupMarkers(row.ACT_LABEL));

  if (Array.isArray(row.ACT_PARTS)) {
    const parts = row.ACT_PARTS;
    let normalizedParts = parts;
    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i];
      if (!part || typeof part !== 'object' || Array.isArray(part)) continue;
      const name = stripLeadingLineupMarkers(part.name);
      if (name === part.name) continue;
      if (normalizedParts === parts) normalizedParts = parts.slice();
      normalizedParts[i] = { ...part, name };
    }
    set('ACT_PARTS', normalizedParts);
  }

  return normalized;
}

/** LINEUPS の行配列を、変更が必要な行だけ遅延コピーして正規化する。 */
export function normalizeLineupRows(rows) {
  if (!Array.isArray(rows)) return rows;
  let normalized = rows;
  for (let i = 0; i < rows.length; i += 1) {
    const next = normalizeLineupRowMarkers(rows[i]);
    if (next !== rows[i]) {
      if (normalized === rows) normalized = rows.slice();
      normalized[i] = next;
    }
  }
  return normalized;
}

/** data.js と lineups.json の公開用ラインナップマーカーを同じ規則で正規化する。 */
export function normalizeLineupMarkersInData(data, lineups) {
  const normalizedData = data && typeof data === 'object' ? data : data;
  if (normalizedData && Array.isArray(normalizedData.FESTIVALS)) {
    let festivals = normalizedData.FESTIVALS;
    for (let i = 0; i < normalizedData.FESTIVALS.length; i += 1) {
      const festival = normalizedData.FESTIVALS[i];
      const lineup = normalizeLineupArray(festival?.lineup);
      let editions = festival?.editions;
      if (Array.isArray(festival?.editions)) {
        editions = festival.editions;
        for (let j = 0; j < festival.editions.length; j += 1) {
          const edition = festival.editions[j];
          const normalizedLineup = normalizeLineupArray(edition?.lineup);
          if (normalizedLineup !== edition?.lineup) {
            if (editions === festival.editions) editions = festival.editions.slice();
            editions[j] = { ...edition, lineup: normalizedLineup };
          }
        }
      }
      if (lineup !== festival?.lineup || editions !== festival?.editions) {
        if (festivals === normalizedData.FESTIVALS) festivals = normalizedData.FESTIVALS.slice();
        festivals[i] = { ...festival, lineup, editions };
      }
    }
    if (festivals !== normalizedData.FESTIVALS) return { ...normalizedData, FESTIVALS: festivals, LINEUPS: normalizeLineupRows(lineups) };
  }
  return { ...normalizedData, LINEUPS: normalizeLineupRows(lineups) };
}

function looseNameIndex(nameToArtist) {
  let index = looseIndexCache.get(nameToArtist);
  if (index) return index;
  index = new Map();
  for (const [name, id] of nameToArtist) {
    const key = looseName(name);
    if (!key || !id) continue;
    const previous = index.get(key);
    if (previous === undefined) index.set(key, id);
    else if (previous !== id) index.set(key, '');
  }
  looseIndexCache.set(nameToArtist, index);
  return index;
}

function resolveNameToArtist(name, nameToArtist, publishedArtistIds) {
  const exact = nameToArtist.get(normName(name)) || '';
  if (exact && publishedArtistIds.has(exact)) return exact;
  const loose = looseName(name);
  if (!loose) return '';
  const candidate = looseNameIndex(nameToArtist).get(loose) || '';
  return candidate && publishedArtistIds.has(candidate) ? candidate : '';
}

/**
 * ACT_LABEL を安全側の規則で共演パートへ分解する。
 * 分割は取得時に一度だけ行い、公開アーティストに少なくとも1人
 * 照合できた場合だけ結果を返す。括弧内はユニットの構成情報を含み得るため触らない。
 *
 * @param {string} actLabel
 * @param {Map<string,string>} nameToArtist - 公開アーティスト名/IDの正規化キー→ID
 * @param {Set<string>} publishedArtistIds
 * @returns {{parts: Array<{name:string,id:string}>, joins:string[]}|null}
 */
export function splitCompositeActLabel(actLabel, nameToArtist, publishedArtistIds) {
  const label = String(actLabel || '').trim();
  if (!label || /[()（）]/.test(label) || resolveNameToArtist(label, nameToArtist, publishedArtistIds)) return null;

  const separator = /(\s+b2b\s+|×|\s+x\s+|\s+&\s+)/ig;
  const parts = [];
  const joins = [];
  let last = 0;
  let match;
  while ((match = separator.exec(label)) !== null) {
    parts.push(label.slice(last, match.index).trim());
    joins.push(match[0].trim());
    last = match.index + match[0].length;
  }
  if (!joins.length) return null;
  parts.push(label.slice(last).trim());
  if (parts.some((part) => !part)) return null;

  const resolved = parts.map((name) => {
    const byName = resolveNameToArtist(name, nameToArtist, publishedArtistIds);
    const byId = ID_RE.test(name) && publishedArtistIds.has(name) ? name : '';
    const id = byName || byId;
    return { name, id: id && publishedArtistIds.has(id) ? id : '' };
  });
  return resolved.some((part) => part.id) ? { parts: resolved, joins } : null;
}

/**
 * 正式 LINEUPS 経路で、ARTIST_ID の検証後に複合枠を分解する。
 * シート側の ACT_LABEL を優先し、空欄なら解決後のラベルを使う。
 */
export function splitLineupComposite({ artistId, rawActLabel, actLabel, nameToArtist, publishedArtistIds }) {
  const label = rawActLabel || actLabel;
  return !artistId && label
    ? splitCompositeActLabel(label, nameToArtist, publishedArtistIds)
    : null;
}

/**
 * @param {object} options
 * @param {string} options.actLabel
 * @param {string} options.setType
 * @param {Map<string,string>} options.nameToArtist - 公開アーティスト名→ID
 * @param {Set<string>} options.publishedArtistIds
 * @returns {{artistId: string, actLabel: string}}
 */
export function resolveActLabel({ actLabel, setType, nameToArtist, publishedArtistIds }) {
  const label = String(actLabel || '').trim();
  const type = String(setType || 'dj').trim().toLowerCase();
  if (!label || (type !== 'dj' && type !== 'live')) {
    return { artistId: '', actLabel: label };
  }
  if (type === 'live' && LIVE_COMPOSITE_RE.test(label)) {
    return { artistId: '', actLabel: label };
  }

  const byName = resolveNameToArtist(label, nameToArtist, publishedArtistIds);
  const byId = ID_RE.test(label) && publishedArtistIds.has(label) ? label : '';
  const artistId = byName || byId;
  if (!artistId || !ID_RE.test(artistId) || !publishedArtistIds.has(artistId)) {
    return { artistId: '', actLabel: label };
  }
  return { artistId, actLabel: '' };
}
