/*
 * Article shortcode parser/renderer, including event, artist-card, pullquote, embed and details blocks.
 *
 * This is an ES module so the Node build and the CMS can import the same
 * implementation.  The browser global is also exposed for a CMS script that
 * is loaded as type="module": globalThis.TJArticleShortcodes.
 */

const EVENT_RE = /\[\[event\|([^\]]*)\]\]/g;
const ARTIST_CARD_RE = /\[\[artist-card:([a-z0-9-]+)(?:\|([^\]]*))?\]\]/g;
const PULLQUOTE_RE = /\[\[pullquote\|([^\]]*)\]\]/g;
const EMBED_RE = /\[\[embed\|([^\]]*)\]\]/g;
const HTML_TAG_RE = /<(?:[^>"']|"[^"]*"|'[^']*')+>/g;
const CALENDAR_RE = /\[\[calendar(?:\|([^\]]+))?\]\]/g;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TBA_RE = /^(?:TBA\s+)?(\d{4})-(\d{2})$/i;
const MONTHS_EN = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const MONTHS_JA = ['1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月', '12月'];

function decodeHtmlEntities(value) {
  let text = String(value ?? '');
  for (let i = 0; i < 3; i += 1) {
    const decoded = text.replace(/&(amp|lt|gt|quot|apos|#39|#x27|#(\d+)|#x([\da-f]+));/gi, (match, name, decimal, hex) => {
      const lower = name.toLowerCase();
      if (lower === 'amp') return '&';
      if (lower === 'lt') return '<';
      if (lower === 'gt') return '>';
      if (lower === 'quot') return '"';
      if (lower === 'apos' || lower === '#39' || lower === '#x27') return "'";
      const code = decimal ? Number(decimal) : parseInt(hex, 16);
      return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    });
    if (decoded === text) break;
    text = decoded;
  }
  return text;
}

function escapeHtml(value) {
  return decodeHtmlEntities(value).replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[char]));
}

/* 本文に出てくるアーティスト名を、そのアーティストページへ自動でリンクする。
   [[artist:id]] ショートコードと同じ見た目（entity-link）にする。 */
const AUTOLINK_DENY = new Set([
  'ground',   // "Camping Ground, Nagano"（会場名）に誤爆した
]);
const AUTOLINK_EXCLUDED_TAGS = new Set(['a', 'code', 'pre', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
const regexEscape = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function autolinkArtists(html, artists = []) {
  const candidates = artists.map((artist) => ({
    id: String(artist.id || '').trim(),
    name: String(artist.name || '').trim(),
  })).filter(({ id, name }) => id && name.length >= 3 && !AUTOLINK_DENY.has(name.toLowerCase()));
  const used = new Set();
  const boundary = (name) => /[A-Za-z0-9]/.test(name) ? '(?<![A-Za-z0-9])' + regexEscape(name) + '(?![A-Za-z0-9])' : regexEscape(name);

  const replaceText = (text) => {
    const hits = [];
    for (const artist of candidates) {
      if (used.has(artist.id)) continue;
      const match = text.match(new RegExp(boundary(artist.name), 'i'));
      if (match) hits.push({ artist, index: match.index, length: match[0].length, value: match[0] });
    }
    hits.sort((a, b) => a.index - b.index || b.length - a.length);
    const selected = [];
    for (const hit of hits) {
      if (selected.some((item) => hit.index < item.index + item.length && item.index < hit.index + hit.length)) continue;
      selected.push(hit);
      used.add(hit.artist.id);
    }
    selected.sort((a, b) => a.index - b.index);
    let out = '';
    let cursor = 0;
    for (const hit of selected) {
      out += text.slice(cursor, hit.index);
      out += `<a class="entity-link" href="/artists/${encodeURIComponent(hit.artist.id)}.html">${escapeHtml(hit.value)}</a>`;
      cursor = hit.index + hit.length;
    }
    return out + text.slice(cursor);
  };

  let out = '';
  let cursor = 0;
  let excludedDepth = 0;
  const source = String(html || '');
  while (cursor < source.length) {
    const nextTag = source.indexOf('<', cursor);
    const nextShortcode = source.indexOf('[[', cursor);
    const next = [nextTag, nextShortcode].filter((index) => index >= 0).sort((a, b) => a - b)[0];
    if (next === undefined) {
      out += excludedDepth ? source.slice(cursor) : replaceText(source.slice(cursor));
      break;
    }
    if (next > cursor) out += excludedDepth ? source.slice(cursor, next) : replaceText(source.slice(cursor, next));
    if (next === nextShortcode && (nextTag < 0 || nextShortcode < nextTag)) {
      const end = source.indexOf(']]', next + 2);
      if (end < 0) { out += source.slice(next); break; }
      out += source.slice(next, end + 2);
      cursor = end + 2;
      continue;
    }
    const end = source.indexOf('>', next + 1);
    if (end < 0) { out += source.slice(next); break; }
    const tag = source.slice(next, end + 1);
    const closing = tag.match(/^<\s*\/\s*([a-z0-9-]+)/i);
    const opening = tag.match(/^<\s*([a-z0-9-]+)/i);
    if (closing && AUTOLINK_EXCLUDED_TAGS.has(closing[1].toLowerCase())) excludedDepth = Math.max(0, excludedDepth - 1);
    out += tag;
    if (opening && !closing && !/\/\s*>$/.test(tag) && AUTOLINK_EXCLUDED_TAGS.has(opening[1].toLowerCase())) excludedDepth += 1;
    cursor = end + 1;
  }
  return out;
}

function safeUrl(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  try {
    const url = new URL(text);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : '';
  } catch {
    return '';
  }
}

// Quill が URL に付けたリンクは表示文字だけを使う。貼り付けた HTML を iframe に流用しない。
function embedText(raw) {
  return decodeHtmlEntities(String(raw ?? '').replace(HTML_TAG_RE, '')).replace(/&nbsp;/gi, ' ').trim();
}

function youtubeStart(value) {
  if (!value) return null;
  const time = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/i.exec(value);
  if (!time) return null;
  const seconds = Number(time[1] || 0) * 3600 + Number(time[2] || 0) * 60 + Number(time[3] || 0);
  return Number.isSafeInteger(seconds) ? seconds : null;
}

function parseEmbedUrl(raw) {
  let page;
  try { page = new URL(embedText(raw)); } catch { return null; }
  if (page.protocol !== 'https:' || page.username || page.password || page.port) return null;
  const { hostname, pathname, searchParams, href: url } = page;
  const path = pathname.replace(/\/$/, '');
  const segments = path.slice(1).split('/');
  if (segments.some(segment => !segment)) return null;

  if (['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be', 'youtube-nocookie.com'].includes(hostname)) {
    const base = 'https://www.youtube-nocookie.com/embed/';
    let id;
    if (hostname === 'youtu.be' && segments.length === 1) id = segments[0];
    else if (hostname !== 'youtu.be') {
      if (path === '/watch') id = searchParams.get('v');
      if (segments.length === 2 && ['shorts', 'live', 'embed'].includes(segments[0])) id = segments[1];
      const list = searchParams.get('list');
      if (!id && (path === '/playlist' || path === '/watch') && list && /^[\w-]+$/.test(list)) {
        return { provider: 'youtube', src: base + 'videoseries?list=' + list, title: 'YouTube', kind: 'video', url };
      }
    }
    if (!id || !/^[A-Za-z0-9_-]{11}$/.test(id)) return null;
    const start = youtubeStart(searchParams.get('t')) ?? youtubeStart(searchParams.get('start'));
    const src = base + id + '?rel=0' + (start === null ? '' : '&start=' + start);
    return { provider: 'youtube', src, title: 'YouTube', kind: segments[0] === 'shorts' ? 'vertical' : 'video', url };
  }
  // on.soundcloud.com は転送先を判別できないので、通常の公開 URL だけを使う。
  if (['soundcloud.com', 'www.soundcloud.com', 'm.soundcloud.com'].includes(hostname)) {
    const list = segments[1] === 'sets';
    if (segments.length !== (list ? 3 : 2)) return null;
    const src = 'https://w.soundcloud.com/player/?url=' + encodeURIComponent('https://soundcloud.com' + path)
      + '&color=%23ff3333&auto_play=false&hide_related=true&show_comments=false&show_user=true&show_reposts=false&visual=false';
    return { provider: 'soundcloud', src, title: 'SoundCloud', kind: list ? 'audio-list' : 'audio', url };
  }
  if (['mixcloud.com', 'www.mixcloud.com', 'm.mixcloud.com'].includes(hostname) && segments.length >= 2) {
    const src = 'https://player-widget.mixcloud.com/widget/iframe/?hide_cover=1&feed=' + encodeURIComponent('/' + segments.join('/') + '/');
    return { provider: 'mixcloud', src, title: 'Mixcloud', kind: 'audio-mix', url };
  }
  if (hostname === 'bandcamp.com' && segments[0] === 'EmbeddedPlayer') {
    const params = segments.slice(1);
    const allowed = /^(?:(?:album|track)=\d+|size=(?:large|small)|(?:bgcol|linkcol)=[0-9a-fA-F]{6}|tracklist=(?:true|false)|artwork=(?:small|large|none)|transparent=true)$/;
    if (!params.every(part => allowed.test(part))) return null;
    // アルバム中の1曲を指定したコードでは track を優先。色や寸法はサイト側で固定する。
    const id = params.find(part => part.startsWith('track=')) || params.find(part => part.startsWith('album='));
    if (!id) return null;
    const src = 'https://bandcamp.com/EmbeddedPlayer/' + id + '/size=large/bgcol=111111/linkcol=ff3333/tracklist=false/artwork=small/transparent=true/';
    return { provider: 'bandcamp', src, title: 'Bandcamp', kind: 'audio-bandcamp', url: 'https://bandcamp.com/' };
  }
  return null;
}

function renderEmbed(raw, lang = 'en') {
  const player = parseEmbedUrl(raw);
  if (!player) {
    const text = embedText(raw);
    const href = safeUrl(text);
    return href
      ? `<p><a href="${escapeHtml(href)}" target="_blank" rel="noopener">${escapeHtml(text)}</a></p>`
      : escapeHtml(raw);
  }
  const { provider, src, title, kind, url } = player;
  const label = lang === 'ja' ? title + 'で開く' : 'Open on ' + title;
  return `<figure class="tj-embed tj-embed--${escapeHtml(kind)} tj-embed--${escapeHtml(provider)}">` +
    `<div class="tj-embed-frame"><iframe src="${escapeHtml(src)}" title="${escapeHtml(title)} player" loading="lazy" referrerpolicy="strict-origin-when-cross-origin" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen></iframe></div>` +
    `<figcaption class="mono"><a href="${escapeHtml(url)}" target="_blank" rel="noopener">${escapeHtml(label)} ↗</a></figcaption></figure>`;
}

function utcDate(value) {
  const match = DATE_RE.exec(value);
  if (!match) return null;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return date.getUTCFullYear() === Number(match[1])
    && date.getUTCMonth() === Number(match[2]) - 1
    && date.getUTCDate() === Number(match[3]) ? date : null;
}

function parseDateSpec(value, label) {
  const text = String(value || '').trim();
  const tba = TBA_RE.exec(text);
  if (tba && Number(tba[2]) >= 1 && Number(tba[2]) <= 12) {
    return { raw: text, start: null, end: null, tba: `${tba[1]}-${tba[2]}`, label };
  }
  const parts = text.split('〜');
  if (parts.length > 2 || !parts[0] || !utcDate(parts[0]) || (parts[1] && !utcDate(parts[1]))) {
    throw new Error(`eventの日付が不正です: ${text}`);
  }
  const start = parts[0];
  const end = parts[1] || start;
  if (end < start) throw new Error(`eventの日付の開始日が終了日より後です: ${text}`);
  return { raw: text, start, end, tba: '', label };
}

// 期間の区切りは「〜」（仕様書・CMSヘルプの書き方）と「..」の両方を受け付ける。
function parseMonthFilter(value) {
  if (!value) return null;
  const match = /^(\d{4})-(\d{2})(?:〜|\.\.)(\d{4})-(\d{2})$/.exec(String(value).trim());
  if (!match || Number(match[2]) > 12 || Number(match[4]) > 12) {
    throw new Error(`calendarの期間が不正です: ${value}`);
  }
  const start = `${match[1]}-${match[2]}`;
  const end = `${match[3]}-${match[4]}`;
  if (end < start) throw new Error(`calendarの期間が逆順です: ${value}`);
  return { start, end };
}

/* 項目の並びは [[event|名前|日程|場所|URL|出演者|補足|フェスID]]。
   2026-09-10 に「出演者」を6番目へ追加し、補足を最後（7番目）へ移した。
   フェスIDは8番目の任意項目。
   このとき本番の [[event]] 使用は0件だったため、旧5項目順との互換処理は
   持たない（docs/design/ARTICLE_EVENT_BLOCKS.md）。 */
function parseEventFields(fields) {
  const values = String(fields).split('|').map((value) => value.trim());
  const [name, date, place, officialUrl = '', artistsRaw = '', note = '', festivalId = ''] = values;
  const errors = [];
  if (!name) errors.push('eventの名前が空です');
  if (!date) errors.push('eventの日程が空です');
  if (!place) errors.push('eventの場所が空です');
  let parsedDate = null;
  if (date) {
    try { parsedDate = parseDateSpec(date, date); } catch (error) { errors.push(error.message); }
  }
  let url = '';
  if (officialUrl) {
    url = safeUrl(officialUrl);
    if (!url) errors.push(`eventのURLが不正です: ${officialUrl}`);
  }
  if (festivalId && !/^[a-z0-9-]+$/.test(festivalId)) {
    errors.push(`eventのフェスIDが不正です: ${festivalId}`);
  }
  if (errors.length) throw new Error(errors.join(' / '));
  return {
    name, date: parsedDate, place, url,
    // 本文中の &amp; のセミコロンを出演者区切りと誤認しないよう、先にデコードする。
    // HTMLエスケープは renderEvent の出力時に一度だけ行う。
    artists: decodeHtmlEntities(artistsRaw).split(';').map((artist) => artist.trim()).filter(Boolean),
    tags: note.split(';').map((tag) => tag.trim()).filter(Boolean),
    festivalId,
  };
}

function parseEvents(source) {
  const events = [];
  let match;
  EVENT_RE.lastIndex = 0;
  while ((match = EVENT_RE.exec(String(source || ''))) !== null) {
    const event = parseEventFields(match[1]);
    event.index = events.length;
    event.slug = `${slugify(event.name)}-${event.index + 1}`;
    events.push(event);
  }
  return events;
}

function slugify(value) {
  return String(value).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'event';
}

function formatDate(date, lang = 'en') {
  if (!date) return '';
  const [year, month, day] = date.split('-').map(Number);
  return lang === 'ja' ? `${year}年${month}月${day}日` : `${MONTHS_EN[month - 1]} ${day}, ${year}`;
}

function formatEventDate(date, lang = 'en') {
  if (date.tba) return lang === 'ja' ? `${date.tba.replace('-', '年')}月 日程未定` : `TBA ${date.tba}`;
  if (date.start === date.end) return formatDate(date.start, lang);
  return `${formatDate(date.start, lang)} – ${formatDate(date.end, lang)}`;
}

function siteEventFestival(row, editions, hasPage) {
  return {
    name: row.name,
    url: row.url,
    has_page: hasPage,
    editions: editions.map(ed => {
      const [start, end] = String(ed.date || ed.DATE || '').split('/');
      const location = String(ed.LOCATION || ed.location || '').trim();
      const sameVenue = location && location === String(row.location || row.LOCATION || '').trim();
      return {
        start: ed.DATE_START || start,
        end: ed.DATE_END || end,
        location,
        locationJa: ed.LOCATION_JA || ed.location_ja,
        pref: String(ed.PREF || ed.pref || '').trim() || (sameVenue ? row.city || row.CITY : ''),
        country: ed.COUNTRY || ed.country || row.country,
        status: ed.STATUS || ed.status,
        timeZone: ed.TIME_ZONE || ed.timeZone,
      };
    }),
  };
}

function publicEventFestival(row) {
  return {
    name: row.name,
    has_page: row.has_page === true,
    url: safeUrl(row.official_url),
    editions: row.editions.map(ed => ({
      start: ed.date_precision === 'month' ? ed.date_start?.slice(0, 7) : ed.date_start,
      end: ed.date_end,
      location: ed.location,
      locationJa: ed.location_ja,
      city: ed.city || row.city,
      country: ed.country || row.country,
      status: ed.event_status,
      pref: ed.pref,
      timeZone: ed.time_zone,
    })),
  };
}

function editionDate(ed) {
  if (!ed?.start) return null;
  try {
    return parseDateSpec(ed.start + (utcDate(ed.start) && ed.end ? '〜' + ed.end : ''), ed.start);
  } catch {
    return null;
  }
}

function selectEventEdition(date, editions) {
  const anchor = date.start || date.tba;
  const year = anchor.slice(0, 4);
  const candidates = editions.filter(ed => ed.start?.slice(0, 4) === year);
  if (date.start) {
    const exact = candidates.filter(ed => ed.start === date.start);
    if (exact.length) return exact.length === 1 ? exact[0] : null;
    const nearby = candidates.filter(ed => {
      const start = utcDate(ed.start);
      return start && Math.abs(start - utcDate(date.start)) <= 180 * 86400000;
    });
    return nearby.length === 1 ? nearby[0] : null;
  }
  return candidates.length === 1 ? candidates[0] : null;
}

// Use the venue's local date when the territory identifies one civil time zone.
const EVENT_TIME_ZONES = {
  JP: 'Asia/Tokyo', NL: 'Europe/Amsterdam', TH: 'Asia/Bangkok', GB: 'Europe/London',
  DE: 'Europe/Berlin', BE: 'Europe/Brussels', FR: 'Europe/Paris', IT: 'Europe/Rome',
  AT: 'Europe/Vienna', CH: 'Europe/Zurich', CZ: 'Europe/Prague', PL: 'Europe/Warsaw',
  DK: 'Europe/Copenhagen', SE: 'Europe/Stockholm', NO: 'Europe/Oslo', FI: 'Europe/Helsinki',
  HU: 'Europe/Budapest', HR: 'Europe/Zagreb', GR: 'Europe/Athens', TR: 'Europe/Istanbul',
  KR: 'Asia/Seoul', CN: 'Asia/Shanghai', TW: 'Asia/Taipei', HK: 'Asia/Hong_Kong',
  SG: 'Asia/Singapore', MY: 'Asia/Kuala_Lumpur', VN: 'Asia/Ho_Chi_Minh', KH: 'Asia/Phnom_Penh',
  IN: 'Asia/Kolkata', LK: 'Asia/Colombo', IS: 'Atlantic/Reykjavik', IE: 'Europe/Dublin',
};

function editionPlace(ed, manualPlace, lang, placeJa) {
  const name = lang === 'ja' ? ed?.locationJa || ed?.location : ed?.location || ed?.locationJa;
  const pref = String(ed?.pref || '').trim();
  if (!name || !pref) return '';
  const region = lang === 'ja' ? placeJa(pref)
    : pref.replace(/[A-Za-z]+/g, word => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase());
  const country = /^[A-Z]{2}$/.test(ed.country || '')
    ? new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' }).of(ed.country)
    : '';
  const manualCountry = String(manualPlace || '').split(',').at(-1).trim();
  const localizedCountry = country && new Intl.DisplayNames([lang], { type: 'region', fallback: 'none' }).of(ed.country);
  const keepCountry = manualCountry && (manualCountry.toLowerCase() === country?.toLowerCase() || manualCountry === localizedCountry);
  return [...new Set([name, region, keepCountry && localizedCountry].filter(Boolean))].join(', ');
}

function resolveEvent(event, data, lang, now = new Date(), warn = () => {}, placeJa = globalThis.tjTaxPlaceName || (value => value)) {
  if (!event.festivalId || !data?.editions) return event;
  const edition = selectEventEdition(event.date, data.editions);
  if (!edition) warn(`記事イベント ${event.festivalId} (${event.date.raw}): 開催回を一意に特定できません。手入力の日程・会場を使用します。`);
  const date = editionDate(edition) || event.date;
  const timeZone = edition?.timeZone || EVENT_TIME_ZONES[edition?.country] || 'Asia/Tokyo';
  const today = now && new Intl.DateTimeFormat('sv-SE', { timeZone }).format(now);
  const sourceStatus = String(edition?.status || '').trim().toLowerCase();
  const status = ['cancelled', 'postponed'].includes(sourceStatus) ? sourceStatus
    : today && date.end && date.end < today ? 'ended' : '';
  return {
    ...event, date, status, timeZone,
    place: editionPlace(edition, event.place, lang, placeJa) || event.place,
    url: event.url || safeUrl(data.url),
    hasPage: data.has_page === true,
    enriched: true,
  };
}

function formatResolvedDate(date, lang) {
  const monthName = month => new Intl.DateTimeFormat('en', { month: 'long', timeZone: 'UTC' })
    .format(new Date(Date.UTC(2000, month - 1, 1)));
  if (date.tba) {
    const [year, month] = date.tba.split('-').map(Number);
    return lang === 'ja' ? `${year}年${month}月 日程未定` : `${monthName(month)} ${year}, dates TBA`;
  }
  const [sy, sm, sd] = date.start.split('-').map(Number);
  const [ey, em, ed] = date.end.split('-').map(Number);
  const weekday = value => lang === 'ja' ? '日月火水木金土'[utcDate(value).getUTCDay()]
    : ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][utcDate(value).getUTCDay()];
  if (lang === 'ja') {
    const start = `${sy}年${sm}月${sd}日(${weekday(date.start)})`;
    if (date.start === date.end) return start;
    return `${start}〜${sy !== ey ? ey + '年' : ''}${sy !== ey || sm !== em ? em + '月' : ''}${ed}日(${weekday(date.end)})`;
  }
  const start = `${weekday(date.start)} ${sd}`;
  const finish = `${weekday(date.end)} ${ed} ${monthName(em)} ${ey}`;
  if (date.start === date.end) return finish;
  return `${start}${sy !== ey || sm !== em ? ' ' + monthName(sm) : ''}${sy !== ey ? ' ' + sy : ''} – ${finish}`;
}

const EVENT_STATUS_LABELS = {
  cancelled: ['中止', 'CANCELLED'],
  postponed: ['延期', 'POSTPONED'],
  ended: ['終了', 'ENDED'],
};

function renderEvent(event, lang = 'en', festivalData = null, now = new Date(), warn, { known, missing, placeJa } = {}) {
  const id = event.festivalId;
  const data = id && festivalData && Object.hasOwn(festivalData, id) ? festivalData[id] : null;
  event = resolveEvent(event, data, lang, now, warn, placeJa);
  const past = event.enriched ? event.status === 'ended'
    : Boolean(now && event.date.end && event.date.end < now.toISOString().slice(0, 10));
  const tags = event.tags.length ? ` · ${event.tags.map(escapeHtml).join(' · ')}` : '';
  const official = event.url
    ? `<a class="tj-event-link" href="${escapeHtml(event.url)}" rel="noopener" target="_blank" itemprop="url">OFFICIAL ↗</a>`
    : '';
  const festivalHref = id && (data ? data.has_page !== false : known?.has(id))
    ? `${lang === 'en' ? '/en' : ''}/festivals/${event.festivalId}.html`
    : '';
  const festivalLink = festivalHref
    ? `<a class="tj-event-link tj-event-festival-link" href="${escapeHtml(festivalHref)}">FESTIVAL PAGE →</a>`
    : '';
  const name = festivalHref
    ? `<a class="tj-event-name-link" href="${escapeHtml(festivalHref)}">${escapeHtml(event.name)}</a>`
    : escapeHtml(event.name);
  const acts = event.artists.length ? event.artists : (data?.lineup || []);
  const visibleActs = acts.slice(0, 10);
  const moreCount = acts.length - visibleActs.length;
  const lineup = acts.length
    ? `<p class="tj-event-lineup"><span class="tj-event-lineup-label">LINEUP</span>` +
      visibleActs.map((artist) => `<span class="tj-event-artist" itemprop="performer" itemscope itemtype="https://schema.org/Person"><span itemprop="name">${escapeHtml(artist)}</span></span>`).join('<span class="tj-event-artist-sep"> · </span>') +
      (moreCount ? `<span class="tj-event-lineup-more">${lang === 'en' ? `+${moreCount} more` : `ほか ${moreCount} 組`}</span>` : '') +
      `</p>`
    : '';
  const dateLabel = escapeHtml(event.enriched ? formatResolvedDate(event.date, lang) : formatEventDate(event.date, lang));
  const dateHtml = ['cancelled', 'postponed'].includes(event.status) ? `<s>${dateLabel}</s>` : dateLabel;
  const status = event.status || (event.enriched && !now ? 'ended' : '');
  const badge = status ? `<strong class="tj-event-status" data-status="${status}"${status === 'ended' && !now ? ' hidden' : ''}>${EVENT_STATUS_LABELS[status][lang === 'ja' ? 0 : 1]}</strong>` : '';
  const notice = missing?.has(id) ? '<p role="status">このフェスIDは見つかりません。手入力の内容で表示します</p>' : '';
  const content =
    `<div class="tj-event-when"><time class="tj-event-date" datetime="${escapeHtml(event.date.start || event.date.tba)}" itemprop="startDate">${dateHtml}</time>${badge}</div>` +
    notice +
    `<h3 class="tj-event-name" itemprop="name">${name}</h3>` +
    `<p class="tj-event-place" itemprop="location">${escapeHtml(event.place)}${tags}</p>${lineup}${festivalLink}${official}`;
  const photo = data?.imageHtml && festivalHref
    ? `<a class="tj-event-photo" href="${escapeHtml(festivalHref)}">${data.imageHtml}</a>`
    : '';
  return `<article class="tj-event${past ? ' is-past' : ''}${photo ? ' has-photo' : ''}" id="ev-${escapeHtml(event.slug)}" itemscope itemtype="https://schema.org/Event" data-start="${escapeHtml(event.date.start || '')}" data-end="${escapeHtml(event.date.end || '')}"${event.timeZone ? ` data-tz="${escapeHtml(event.timeZone)}"` : ''}>` +
    (photo ? `<div class="tj-event-main">${content}</div>${photo}` : content) + '</article>';
}

function renderArtistCard(id, note = '', lang = 'en', artistData = null) {
  const data = artistData ? artistData[id] : null;
  const record = artistData ? data : { name: id };
  if (!record) throw new Error(`artist-cardのIDが存在しません: ${id}`);
  const name = record.name || id;
  const genre = Array.isArray(record.genre) ? record.genre.join(', ') : record.genre;
  const place = record.place;
  const kicker = [genre, place].filter(Boolean).map(escapeHtml).join('<span class="tj-artist-card-sep"> · </span>');
  const bioSource = lang === 'en' ? (record.bioEn || record.bio) : (record.bio || record.bioEn);
  const bioText = String(bioSource || '');
  const bioHead = bioText.slice(0, 140);
  const wordBoundary = (lang === 'en' || bioText.includes(' ')) ? bioHead.lastIndexOf(' ') : -1;
  const bio = bioText.length > 140 ? `${bioHead.slice(0, wordBoundary > 0 ? wordBoundary : bioHead.length)}…` : bioText;
  const photo = record.imageHtml
    ? `<a class="tj-artist-card-photo" href="/artists/${escapeHtml(id)}.html">${record.imageHtml}</a>` : '';
  const links = ['instagram', 'soundcloud', 'bandcamp', 'website'].map((type) => {
    const url = safeUrl(record.links?.[type]);
    if (!url) return '';
    return `<a class="tj-artist-card-link" href="${escapeHtml(url)}" rel="noopener" target="_blank">${type.toUpperCase()} ↗</a>`;
  }).join('');
  const body =
    `<p class="tj-artist-card-kicker">ARTIST${kicker ? `<span class="tj-artist-card-sep"> · </span>${kicker}` : ''}</p>` +
    `<h3 class="tj-artist-card-name" itemprop="name"><a href="/artists/${escapeHtml(id)}.html">${escapeHtml(name)}</a></h3>` +
    (note ? `<p class="tj-artist-card-note">${escapeHtml(note)}</p>` : (bio ? `<p class="tj-artist-card-bio" itemprop="description">${escapeHtml(bio)}</p>` : '')) +
    `<p class="tj-artist-card-links"><a class="tj-artist-card-link tj-artist-card-page" href="/artists/${escapeHtml(id)}.html">${lang === 'en' ? 'ARTIST PAGE →' : 'アーティストページ →'}</a>${links}</p>`;
  return `<aside class="tj-artist-card${photo ? ' has-photo' : ''}" data-artist="${escapeHtml(id)}" itemscope itemtype="https://schema.org/Person">${photo}<div class="tj-artist-card-main">${body}</div></aside>`;
}

function renderPullquote(text, source = '', lang = 'en') {
  const quote = String(text || '').trim();
  const attribution = String(source || '').trim();
  if (!quote) throw new Error('pullquoteの本文が空です');
  return `<aside class="tj-pullquote"><p class="tj-pullquote-text">${escapeHtml(quote)}</p>${attribution ? `<p class="tj-pullquote-source">— ${escapeHtml(attribution)}</p>` : ''}</aside>`;
}

function splitFirstSemicolon(value) {
  const decoded = decodeHtmlEntities(value);
  const index = decoded.indexOf(';');
  if (index < 0) return null;
  return [decoded.slice(0, index).trim(), decoded.slice(index + 1).trim()];
}

function renderQuote(text, speaker = '', lang = 'en') {
  const fields = String(text ?? '').split('|').map((value) => value.trim());
  if (!fields[0]) throw new Error('quoteの本文が空です');
  if (fields.length > 2) throw new Error('quoteの項目が多すぎます（本文|話者名）');
  const quote = fields[0];
  const attribution = String(speaker || fields[1] || '').trim();
  return `<figure class="tj-quote"><p class="tj-quote-text">${escapeHtml(quote)}</p>${attribution ? `<figcaption class="tj-quote-speaker">— ${escapeHtml(attribution)}</figcaption>` : ''}</figure>`;
}

function renderQuestion(text, lang = 'en') {
  const fields = String(text ?? '').split('|').map((value) => value.trim());
  if (!fields[0]) throw new Error('qの質問文が空です');
  if (fields.length > 1) throw new Error('qの項目が多すぎます（質問文のみ）');
  return `<p class="tj-q"><span class="tj-q-mark">Q</span><span class="tj-q-text">${escapeHtml(fields[0])}</span></p>`;
}

function renderSubhead(text, lang = 'en') {
  const fields = String(text ?? '').split('|').map((value) => value.trim());
  if (!fields[0]) throw new Error('subの本文が空です');
  if (fields.length > 1) throw new Error('subの項目が多すぎます（本文のみ）');
  return `<p class="tj-subhead">${escapeHtml(fields[0])}</p>`;
}

function parseTimelineFields(fields) {
  const values = String(fields ?? '').split('|').map((value) => value.trim());
  if (!values.length || (values.length === 1 && !values[0])) throw new Error('timelineの項目がありません');
  return values.map((value) => {
    const pair = splitFirstSemicolon(value);
    if (!pair) throw new Error(`timelineの項目に「;」がありません: ${value}`);
    const [year, event] = pair;
    if (!year) throw new Error('timelineの年が空です');
    if (!event) throw new Error('timelineの出来事が空です');
    return { year, event };
  });
}

function renderTimeline(fields, lang = 'en') {
  const items = parseTimelineFields(fields);
  return `<ol class="tj-timeline">${items.map(({ year, event }) => `<li class="tj-timeline-item"><span class="tj-timeline-year">${escapeHtml(year)}</span><span class="tj-timeline-text">${escapeHtml(event)}</span></li>`).join('')}</ol>`;
}

function parseProfileFields(fields) {
  const values = String(fields ?? '').split('|').map((value) => value.trim());
  const name = values.shift() || '';
  if (!name) throw new Error('profileの名前が空です');
  return { name, items: values.map((value) => {
    const pair = splitFirstSemicolon(value);
    if (!pair) throw new Error(`profileの項目に「;」がありません: ${value}`);
    const [label, itemValue] = pair;
    if (!label) throw new Error('profileの項目名が空です');
    if (!itemValue) throw new Error('profileの値が空です');
    return { label, value: itemValue };
  }) };
}

function renderProfile(fields, lang = 'en') {
  const profile = parseProfileFields(fields);
  const list = profile.items.length
    ? `<dl class="tj-profile-list">${profile.items.map(({ label, value }) => `<div class="tj-profile-row"><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd></div>`).join('')}</dl>`
    : '';
  return `<aside class="tj-profile" aria-label="Profile"><p class="tj-profile-kicker">PROFILE</p><p class="tj-profile-name">${escapeHtml(profile.name)}</p>${list}</aside>`;
}

function renderDetails(summary, innerHtml) {
  const heading = String(summary || '').trim();
  if (!heading) throw new Error('detailsの見出しが空です');
  return `<details class="tj-details"><summary class="tj-details-summary">${escapeHtml(heading)}</summary><div class="tj-details-body">${innerHtml}</div></details>`;
}

function eventMonth(event) {
  return event.date.start ? event.date.start.slice(0, 7) : event.date.tba;
}

function renderCalendar(events, range = null, lang = 'en') {
  if (!events.length) throw new Error('calendarがあるのにeventカードが0件です');
  const filtered = events.filter((event) => !range || (eventMonth(event) >= range.start && eventMonth(event) <= range.end));
  const groups = new Map();
  filtered.sort((a, b) => eventMonth(a).localeCompare(eventMonth(b)) || a.index - b.index);
  for (const event of filtered) {
    const month = eventMonth(event);
    if (!groups.has(month)) groups.set(month, []);
    groups.get(month).push(event);
  }
  const months = [...groups.entries()].map(([month, monthEvents]) => {
    const [year, monthNumber] = month.split('-').map(Number);
    const heading = lang === 'ja' ? `${year}年 ${MONTHS_JA[monthNumber - 1]}` : `${year} ${MONTHS_EN[monthNumber - 1]}`;
    const rows = monthEvents.map((event) => `<li><time datetime="${escapeHtml(event.date.start || event.date.tba)}">${escapeHtml(formatEventDate(event.date, lang))}</time><a href="#ev-${escapeHtml(event.slug)}">${escapeHtml(event.name)}</a><span>${escapeHtml(event.place)}</span></li>`).join('');
    return `<div class="tj-cal-month"><h3>${heading}</h3><ol>${rows}</ol></div>`;
  }).join('');
  return `<nav class="tj-calendar" aria-label="${lang === 'ja' ? '開催カレンダー' : 'Event calendar'}">${months}</nav>`;
}

// figure や代替リンクの p を段落の外へ出す。文中の場合も、前後の Quill の装飾を保つ。
// タグ自体を一つのトークンにして、href などの属性値の中では置換しない。
function replaceEmbedBlocks(html, render) {
  if (!html.includes('[[embed|')) return html;
  const decoration = /<\/?(?:a|span|strong|em|b|i|u|s|code|sub|sup|br)\b[^>]*>/gi;
  const tagOrEmbed = new RegExp(HTML_TAG_RE.source + '|' + EMBED_RE.source, 'g');
  const paragraphOrEmbed = new RegExp('(<[pP](?:\\s[^>]*)?>)([\\s\\S]*?)</[pP]>|' + tagOrEmbed.source, 'g');
  return html.replace(paragraphOrEmbed, (match, opening, inner, raw) => {
    if (!opening) return raw === undefined ? match : render(raw);
    const plain = inner.replace(decoration, '').replace(/&nbsp;/gi, ' ').trim();
    if (/^\[\[embed\|[^\]]*\]\]$/.test(plain)) return plain.replace(EMBED_RE, (_, value) => render(value));
    if (!inner.includes('[[embed|')) return match;
    const stack = [];
    let out = '', part = '', cursor = 0;
    const flush = () => {
      if (!part.replace(decoration, '').trim()) return;
      out += opening + part + stack.slice().reverse().map(tag => '</' + tag.name + '>').join('') + '</p>';
    };
    for (const token of inner.matchAll(tagOrEmbed)) {
      part += inner.slice(cursor, token.index);
      cursor = token.index + token[0].length;
      if (token[1] !== undefined) {
        flush();
        out += render(token[1]);
        part = stack.map(tag => tag.html).join('');
      } else {
        const tag = /^<(\/?)(a|span|strong|em|b|i|u|s|code|sub|sup)\b/i.exec(token[0]);
        if (tag && !tag[1]) stack.push({ name: tag[2], html: token[0] });
        if (tag && tag[1]) stack.pop();
        part += token[0];
      }
    }
    part += inner.slice(cursor);
    flush();
    return out;
  });
}

const ARTICLE_BLOCK_MARK = /\[\[article-(?:card|list):/;
const ARTICLE_BLOCK_PARAGRAPH = /<p(?:\s[^>]*)?>\s*(\[\[(article-card|article-list):([^\]\r\n]*)\]\])\s*<\/p>/gi;

function articleLinkPath(id, lang) {
  return `${lang === 'en' ? '/en' : ''}/articles/${encodeURIComponent(id)}.html`;
}

function articleReferenceTitle(article, lang) {
  const title = String((lang === 'en' && String(article?.title_en || '').trim()) || article?.title || '').trim();
  const separator = title.indexOf(' | ');
  return separator < 0 ? { name: title, subtitle: '' } : {
    name: title.slice(0, separator).trim(),
    subtitle: title.slice(separator + 3).trim(),
  };
}

function renderArticleInlineLink(id, label, article, lang) {
  const text = label || articleReferenceTitle(article, lang).name || id;
  return `<a class="entity-link" href="${articleLinkPath(id, lang)}">${escapeHtml(text)}</a>`;
}

function isArticleReferencePublished(article) {
  // 空欄は既存の公開記事。予約のままの行は編集部が公開済みに切り替えるまで選ばない。
  return Boolean(article) && !['draft', 'scheduled'].includes(String(article.status || '').trim().toLowerCase());
}

function articleBlockEntries(source, articles, articleId) {
  const lookup = new Map((articles || []).map(article => [String(article.id || '').trim(), article]));
  const text = String(source || '');
  const entries = [];
  const remainder = text.replace(ARTICLE_BLOCK_PARAGRAPH, (paragraph, shortcode, type, payload) => {
    const fail = message => { throw new Error(`${articleId || '(no-id)'}: ${shortcode} — ${message}`); };
    const list = type === 'article-list';
    const separator = payload.indexOf('|');
    const ids = (separator < 0 ? payload : payload.slice(0, separator)).split(',').map(id => id.trim());
    if (ids.length > (list ? 8 : 1) || ids.some(id => !/^[a-z0-9-]+$/.test(id)) || (!list && separator >= 0)) {
      fail(list ? '記事IDを1〜8個指定してください' : '記事IDを1個指定してください');
    }
    const records = ids.map(id => {
      if (id === articleId) fail(`自分自身の記事は紹介できません（${id}）`);
      const article = lookup.get(id);
      if (!article) fail(`記事IDが存在しません（${id}）`);
      if (!isArticleReferencePublished(article)) fail(`公開済みの記事を指定してください（${id}）`);
      return article;
    });
    const heading = (separator < 0 ? '' : decodeHtmlEntities(payload.slice(separator + 1)).trim()) || 'RELATED ARTICLES';
    entries.push({ list, records, heading });
    return '';
  });
  const malformed = remainder.match(/\[\[article-(?:card|list):[^\r\n<]*/);
  if (malformed) throw new Error(`${articleId || '(no-id)'}: ${malformed[0]} — 1行・1段落で書いてください`);
  return entries;
}

function validateArticleReferences(source, articles, articleId) {
  if (ARTICLE_BLOCK_MARK.test(source)) articleBlockEntries(source, articles, articleId);
}

function renderArticleReference(article, lang, list) {
  const { name, subtitle } = articleReferenceTitle(article, lang);
  const rawImage = String(article.image || '').trim();
  const imageUrl = rawImage && (/^[a-z][a-z0-9+.-]*:|^\/\//i.test(rawImage)
    ? safeUrl(rawImage) : '/' + rawImage.replace(/^\/+/, ''));
  const photo = imageUrl ? `<img class="${list ? 'tj-article-row-photo' : 'tj-article-card-photo'}" src="${escapeHtml(imageUrl)}" alt="" loading="lazy" decoding="async" width="${list ? 96 : 240}" height="${list ? 64 : 160}">` : '';
  const metadata = [article.category, String(article.date || '').split('/')[0].replace(/-/g, '.')].filter(Boolean).join(' · ');
  const meta = !list && metadata ? `<span class="tj-article-meta">${escapeHtml(metadata)}</span>` : '';
  return `<a class="${list ? 'tj-article-row' : 'tj-article-card'}${photo ? ' has-photo' : ''}" href="${articleLinkPath(article.id, lang)}">${photo}<span class="tj-article-copy">${meta}<strong class="tj-article-name">${escapeHtml(name || article.id)}</strong>${subtitle ? `<span class="tj-article-subtitle">${escapeHtml(subtitle)}</span>` : ''}${list ? '' : '<span class="tj-article-read" aria-hidden="true">READ →</span>'}</span>${list ? '<span class="tj-article-arrow" aria-hidden="true">→</span>' : ''}</a>`;
}

function renderArticleReferenceBlocks(source, articles, articleId, lang) {
  if (!ARTICLE_BLOCK_MARK.test(source)) return source;
  const entries = articleBlockEntries(source, articles, articleId);
  let index = 0;
  return source.replace(ARTICLE_BLOCK_PARAGRAPH, () => {
    const { list, records, heading } = entries[index++];
    if (!list) return renderArticleReference(records[0], lang, false);
    const items = records.map(article => `<li>${renderArticleReference(article, lang, true)}</li>`).join('');
    return `<div class="tj-article-list"><div class="tj-article-list-heading">${escapeHtml(heading)}</div><ul>${items}</ul></div>`;
  });
}

function renderArticleShortcodes(source, { lang = 'en', festivalIds, festivalData, artistData, articles, articleId, now, warn, missing, placeJa } = {}) {
  const text = String(source || '');
  let details = 0;
  const detailsError = 'detailsの開始と終了が対応していません（[[/details]] の閉じ忘れ、または入れ子）';
  const replaceDetails = (summary, innerHtml) => {
    if (innerHtml.includes('[[details|')) throw new Error(detailsError);
    details += 1;
    return renderDetails(summary, innerHtml);
  };
  // detailsを最初に変換する。中の段落に書かれた[[event]]や[[artist-card]]は、
  // その後の置換でそのまま変換される。
  const detailsSource = text
    .replace(/<p>\s*\[\[details\|([^\]]*)\]\]\s*<\/p>([\s\S]*?)<p>\s*\[\[\/details\]\]\s*<\/p>/g,
      (_, summary, innerHtml) => replaceDetails(summary, innerHtml))
    .replace(/\[\[details\|([^\]]*)\]\]([\s\S]*?)\[\[\/details\]\]/g,
      (_, summary, innerHtml) => replaceDetails(summary, innerHtml));
  if (detailsSource.includes('[[details|') || detailsSource.includes('[[/details]]')) throw new Error(detailsError);
  const events = parseEvents(text);
  const artistCards = [];
  ARTIST_CARD_RE.lastIndex = 0;
  let artistMatch;
  while ((artistMatch = ARTIST_CARD_RE.exec(text)) !== null) {
    artistCards.push(artistMatch[1]);
    if (artistData && !artistData[artistMatch[1]]) throw new Error(`artist-cardのIDが存在しません: ${artistMatch[1]}`);
  }
  const pullquotes = [];
  PULLQUOTE_RE.lastIndex = 0;
  let pullquoteMatch;
  while ((pullquoteMatch = PULLQUOTE_RE.exec(text)) !== null) {
    const [quote, source = ''] = pullquoteMatch[1].split('|');
    pullquotes.push({ text: quote.trim(), source: source.trim() });
  }
  const known = new Set(festivalIds || []);
  if (warn) {
    for (const { festivalId } of events) {
      if (festivalId && !known.has(festivalId) && !Object.hasOwn(festivalData || {}, festivalId)) {
        warn(`eventのフェスIDが存在しません: ${festivalId}`);
      }
    }
  }
  const calendarMatches = [];
  CALENDAR_RE.lastIndex = 0;
  let match;
  while ((match = CALENDAR_RE.exec(text)) !== null) calendarMatches.push({ raw: match[0], range: parseMonthFilter(match[1]) });
  if (calendarMatches.length && !events.length) throw new Error('calendarがあるのにeventカードが0件です');
  let eventIndex = 0;
  let html = detailsSource.replace(EVENT_RE, (_, fields) => {
    const event = parseEventFields(fields);
    event.index = eventIndex;
    event.slug = `${slugify(event.name)}-${eventIndex + 1}`;
    eventIndex += 1;
    return renderEvent(event, lang, festivalData, now, warn, { known, missing, placeJa });
  });
  html = html.replace(CALENDAR_RE, (_, value) => renderCalendar(events, parseMonthFilter(value), lang));
  html = html.replace(ARTIST_CARD_RE, (_, id, note = '') => renderArtistCard(id, note, lang, artistData));
  html = html.replace(PULLQUOTE_RE, (_, fields) => {
    const [quote, source = ''] = fields.split('|');
    return renderPullquote(quote, source, lang);
  });
  // Quill で装飾を付けたブロックも、ショートコードだけの段落なら正規化する。
  // 許可するタグを限定し、本文が混ざる段落は従来どおりエラーにする。
  html = html.replace(/<p(?:\s[^>]*)?>([\s\S]*?)<\/p>/gi, (paragraph, inner) => {
    const plain = inner
      .replace(/<\/?(?:span|strong|em|b|i|u|s)(?:\s[^>]*)?>/gi, '')
      .replace(/<br\s*\/?>(?:\s*)/gi, '')
      .trim();
    if (/^\[\[(quote|q|timeline|profile|sub)\|[^\]]*\]\]$/.test(plain)) {
      return `<p>${plain}</p>`;
    }
    return paragraph;
  });
  const blockCounts = { quotes: 0, questions: 0, timelines: 0, profiles: 0, subheads: 0, embeds: 0 };
  html = html.replace(/<p(?:\s[^>]*)?>\s*(\[\[(quote|q|timeline|profile|sub)\|[^\]]*\]\])\s*<\/p>/g, (_, shortcode, type) => {
    const match = /^\[\[(quote|q|timeline|profile|sub)\|([^\]]*)\]\]$/.exec(shortcode);
    const fields = match[2];
    const countKey = { quote: 'quotes', q: 'questions', timeline: 'timelines', profile: 'profiles', sub: 'subheads' }[type];
    blockCounts[countKey] += 1;
    if (type === 'quote') return renderQuote(fields, '', lang);
    if (type === 'q') return renderQuestion(fields, lang);
    if (type === 'timeline') return renderTimeline(fields, lang);
    if (type === 'profile') return renderProfile(fields, lang);
    return renderSubhead(fields, lang);
  });
  if (/\[\[(quote|q|timeline|profile|sub)(?:\||\]\])/.test(html)) {
    const type = html.match(/\[\[(quote|q|timeline|profile|sub)/)?.[1] || 'shortcode';
    throw new Error(`${type}は1行・1段落で書いてください: [[${type}|…]]`);
  }
  // CMSのQuillは短いコードを<p>[[event|...]]</p>として保存する。
  // article/nav はpの子にできないため、ブロックの外側だけを取り除いて
  // ブラウザのHTMLパーサーによるDOMの組み替えを防ぐ。
  html = html
    .replace(/<p>\s*(<article class="tj-event[\s\S]*?<\/article>)\s*<\/p>/g, '$1')
    .replace(/<p>\s*(<nav class="tj-calendar[\s\S]*?<\/nav>)\s*<\/p>/g, '$1')
    .replace(/<p>\s*(<aside class="tj-artist-card[\s\S]*?<\/aside>)\s*<\/p>/g, '$1')
    .replace(/<p>\s*(<aside class="tj-pullquote[\s\S]*?<\/aside>)\s*<\/p>/g, '$1');
  html = replaceEmbedBlocks(html, raw => {
    blockCounts.embeds += 1;
    return renderEmbed(raw, lang);
  });
  html = renderArticleReferenceBlocks(html, articles, articleId, lang);
  return { html, events, calendars: calendarMatches.length, artistCards, pullquotes: pullquotes.length, details, ...blockCounts };
}

const API = { parseEventFields, parseEvents, siteEventFestival, publicEventFestival, selectEventEdition, resolveEvent, editionDate, parseTimelineFields, parseProfileFields, parseEmbedUrl, replaceEmbedBlocks, renderEvent, renderArtistCard, renderPullquote, renderEmbed, renderQuote, renderQuestion, renderSubhead, renderTimeline, renderProfile, renderDetails, renderCalendar, renderArticleShortcodes, autolinkArtists, safeUrl, articleLinkPath, articleReferenceTitle, renderArticleInlineLink, isArticleReferencePublished, validateArticleReferences };
globalThis.TJArticleShortcodes = API;
export { parseEventFields, parseEvents, siteEventFestival, publicEventFestival, selectEventEdition, resolveEvent, editionDate, parseMonthFilter, parseTimelineFields, parseProfileFields, parseEmbedUrl, renderEvent, renderArtistCard, renderPullquote, renderEmbed, renderQuote, renderQuestion, renderSubhead, renderTimeline, renderProfile, renderDetails, renderCalendar, renderArticleShortcodes, autolinkArtists, safeUrl, articleLinkPath, articleReferenceTitle, renderArticleInlineLink, isArticleReferencePublished, validateArticleReferences };
