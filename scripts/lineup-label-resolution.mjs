/**
 * LINEUPS/FESTIVALS.LINEUP の ACT_LABEL を公開アーティストへ解決する。
 * データ取得や書き出しを伴わない純粋な判定として切り出しておく。
 */

export const ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const normName = (value) => String(value || '').toLowerCase().replace(/\s+/g, ' ').trim();
const LIVE_COMPOSITE_RE = /&|b2b| x |×|\/|\+|,/i;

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
  if (!label || /[()（）]/.test(label) || nameToArtist.has(normName(label))) return null;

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
    const key = normName(name);
    const byName = nameToArtist.get(key) || '';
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

  const byName = nameToArtist.get(normName(label)) || '';
  const byId = ID_RE.test(label) && publishedArtistIds.has(label) ? label : '';
  const artistId = byName || byId;
  if (!artistId || !ID_RE.test(artistId) || !publishedArtistIds.has(artistId)) {
    return { artistId: '', actLabel: label };
  }
  return { artistId, actLabel: '' };
}
