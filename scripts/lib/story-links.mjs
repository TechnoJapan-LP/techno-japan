import { parseEvents } from '../../LP/article-shortcodes.js';
import { articleRefIds } from './article-entity-links.mjs';
import { artistNameMatches } from './artist-page-utils.mjs';
import { venueNameMatches, venueStoryNames } from './article-entity-links.mjs';

const voidTags = new Set('area base br col embed hr img input link meta param source track wbr'.split(' '));
const excluded = /^(?:article|aside|blockquote|table|ul|ol|dl|figure|figcaption|picture|pre|script|style|iframe)$/;
const protectedClass = /(?:gallery|caption|tj-(?:event|embed|calendar|artist-card|pullquote|quote|timeline|profile|details)|related-festivals|(?:^|\s)info(?:\s|$))/i;
const plain = (html) => html.replace(/<!--[\s\S]*?-->|<[^>]*>/g, '').replace(/&(?:#\w+|[a-z]+);/gi, ' ').trim();
const compareId = (a, b) => a.id.localeCompare(b.id, 'en');
const date = (a) => String(a.publishedAt || a.date || '').slice(0, 10);
const overlap = (a, b) => [...a].filter((id) => b.has(id)).length;

export function attribute(tag, name) {
  return tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'))?.slice(1).find((value) => value !== undefined) || '';
}

// Keep source offsets so body insertion leaves all original bytes intact.
export function htmlElements(html) {
  const elements = [];
  const stack = [];
  for (const match of html.matchAll(/<!--[\s\S]*?-->|<\/?[a-z][\w:-]*(?:"[^"]*"|'[^']*'|[^<>"'])*>/gi)) {
    const tag = match[0];
    const name = tag.match(/^<\/?([\w:-]+)/)?.[1].toLowerCase();
    if (!name) continue;
    if (['script', 'style'].includes(stack.at(-1)?.name) && tag.toLowerCase() !== `</${stack.at(-1).name}>`) continue;
    if (tag.startsWith('</')) {
      const index = stack.findLastIndex((node) => node.name === name);
      if (index < 0) continue;
      for (const node of stack.splice(index)) {
        node.close = match.index;
        node.end = match.index + tag.length;
      }
      continue;
    }
    const open = match.index + tag.length;
    const node = { name, tag, start: match.index, open, close: open, end: open, parent: stack.at(-1) };
    elements.push(node);
    if (!voidTags.has(name) && !tag.endsWith('/>')) stack.push(node);
  }
  return elements;
}

function localId(href, dir) {
  const relative = href.replace(/^(?:\.\.\/)+/, '/').replace(/^\.\//, '');
  return relative.match(new RegExp(`^(?:(?:https?:)?//(?:www\\.)?techno-japan\\.media)?(?:/en)?/?${dir}/([^/?#]+)\\.html(?:[?#]|$)`, 'i'))?.[1]
    || (dir === 'articles' ? href.match(/^(?:\.\/)?([a-z0-9-]+)\.html(?:[?#]|$)/i)?.[1] : undefined);
}

export function linksTo(html, dir) {
  return htmlElements(html).filter(({ name }) => name === 'a')
    .map(({ tag }) => localId(attribute(tag, 'href'), dir)).filter(Boolean);
}

export function articleBodySlot(html, sourceId, liveIds) {
  const nodes = htmlElements(html);
  if (linksTo(html, 'articles').some((id) => id !== sourceId && liveIds.has(id))) return null;
  const safe = (node) => {
    for (let parent = node; parent; parent = parent.parent) {
      if (excluded.test(parent.name) || protectedClass.test(attribute(parent.tag, 'class'))) return false;
    }
    return true;
  };
  const paragraphs = nodes.filter((node) => node.name === 'p' && safe(node)
    && !/<(?:img|picture|video|iframe)\b/i.test(html.slice(node.open, node.close))
    && plain(html.slice(node.open, node.close)));
  if (paragraphs.length < 3) return null;
  const total = plain(html).length;
  const fraction = (offset) => plain(html.slice(0, offset)).length / total;
  const headings = nodes.filter((node) => safe(node) && /^h[234]$/.test(node.name)
    && node.name === 'h2'
    && fraction(node.start) >= .4 && fraction(node.start) <= .65);
  if (headings.length) return headings[0].start;
  const boundaries = paragraphs.slice(1)
    .filter((node) => !nodes.some((other) => other.end <= node.start && other.end > other.open
      && other.parent === node.parent && /^h[234]$/.test(other.name)
      && !html.slice(other.end, node.start).trim()))
    .sort((a, b) => Math.abs(fraction(a.start) - .52) - Math.abs(fraction(b.start) - .52));
  if (boundaries.length) return boundaries[0].start;
  // Between short sections the next paragraph may always follow its heading.
  // End a preceding paragraph instead of separating that heading from its text.
  return paragraphs.slice(0, -1).map((node) => node.end)
    .sort((a, b) => Math.abs(fraction(a) - .52) - Math.abs(fraction(b) - .52))[0];
}

export function storyEvidence(article, festivals, artists, venues) {
  const bodies = [article.body, article.body_en].filter(Boolean);
  const events = bodies.flatMap(parseEvents);
  const refs = (kind, dir) => bodies.flatMap((body) => [
    ...linksTo(body, dir),
    ...[...body.matchAll(new RegExp(`\\[\\[${kind}:([a-z0-9-]+)(?:\\|[^\\]]+)?\\]\\]`, 'g'))].map((match) => match[1]),
  ]);
  const festivalIds = new Set([article.festivalId, ...refs('festival', 'festivals'), ...events.map((event) => event.festivalId)].filter(Boolean));
  for (const festival of festivals) {
    if (events.some((event) => [festival.name, festival.name_en].some((name) => name && event.name.toLowerCase() === name.toLowerCase()))) festivalIds.add(festival.id);
  }
  const prose = [article.title, article.title_en, ...bodies].filter(Boolean).map(plain).join('\n');
  const artistIds = new Set([...articleRefIds(article, 'artistIds'), ...refs('artist', 'artists')]);
  const venueIds = new Set([...articleRefIds(article, 'venueIds'), ...refs('venue', 'venues')]);
  for (const artist of artists) {
    if ([artist.name, artist.name_en].filter(Boolean).some((name) => artistNameMatches(prose, name))) artistIds.add(artist.id);
  }
  for (const venue of venues) {
    if (venueStoryNames(venue).some((name) => venueNameMatches(prose, name))) venueIds.add(venue.id);
  }
  return { festivalIds, artistIds, venueIds, events };
}

export function tokyoStoryDate(now = new Date()) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(now);
}

function roundupSeries(article) {
  if (String(article.category).toUpperCase() !== 'GUIDE') return '';
  return article.id.match(/^(.*?)-(?:20\d{2})(?:-|$)/)?.[1] || '';
}

export function storyTiming(article, refs, editionsByFestival, today) {
  if (!/^(NEWS|FESTIVAL&RAVE|GUIDE)$/i.test(article.category)) return 'unknown';
  const published = date(article);
  const publishedDay = Date.parse(`${published}T00:00:00Z`);
  // Both dates are Japan calendar days. Compare them at UTC midnight for day arithmetic.
  const undated = Number.isFinite(publishedDay) && new Date(publishedDay).toISOString().slice(0, 10) === published
    && Date.parse(`${today}T00:00:00Z`) - publishedDay > 90 * 86_400_000 ? 'ended' : 'unknown';
  const title = [article.title, article.title_en].filter(Boolean).join(' ');
  const years = new Set(title.match(/\b20\d{2}\b/g) || []);
  const ends = refs.events.map((event) => event.date.end);
  if (article.festivalId && article.festivalRole !== 'related') {
    const editions = (editionsByFestival.get(article.festivalId) || [])
      .filter((edition) => !/^(draft|cancelled|canceled)$/i.test(edition.STATUS || ''));
    const matching = years.size
      ? editions.filter((edition) => years.has(String(edition.EDITION).slice(0, 4)))
      : editions.filter((edition) => String(edition.EDITION).slice(0, 4) === date(article).slice(0, 4));
    if (matching.length) ends.push(...matching.map((edition) => edition.DATE_END || edition.DATE_START));
    else if (!ends.length) return undated;
  }
  if (!ends.length && !/^GUIDE$/i.test(article.category)) {
    const idYear = article.id.match(/(?:^|-)(20\d{2})(?:-|$)/)?.[1];
    for (const [, year, month, day] of title.matchAll(/(?:(20\d{2})年\s*)?(1[0-2]|[1-9])月\s*(3[01]|[12]\d|[1-9])日/g)) {
      if ((year || idYear) && !/[〜～–—]/.test(title)) ends.push(`${year || idYear}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`);
    }
  }
  if (!ends.length && /^GUIDE$/i.test(article.category)) {
    for (const [, year, month, endMonth, half] of title.matchAll(/(20\d{2})年\s*(?:(1[0-2]|[1-9])月(?:\s*[〜～–—-]\s*(1[0-2]|[1-9])月)?|([上下])半期)/g)) {
      const lastMonth = Number(endMonth || month || (half === '上' ? 6 : 12));
      ends.push(new Date(Date.UTC(Number(year), lastMonth, 0)).toISOString().slice(0, 10));
    }
  }
  if (ends.some((end) => /^\d{4}-\d{2}-\d{2}$/.test(end) && end >= today)) return 'current';
  return ends.length && ends.every((end) => /^\d{4}-\d{2}-\d{2}$/.test(end)) ? 'ended' : undated;
}

export function storyRelationship(source, target, evidence) {
  const from = evidence.get(source.id);
  const to = evidence.get(target.id);
  return 80 * overlap(from.festivalIds, to.festivalIds) + 18 * overlap(from.artistIds, to.artistIds)
    + 14 * overlap(from.venueIds, to.venueIds)
    + (roundupSeries(source) && roundupSeries(source) === roundupSeries(target) ? 32 : 0);
}

export function planStoryLinks(articles, evidence, inlineIds, bodyLinks, timing) {
  const newest = [...articles].sort((a, b) => date(b).localeCompare(date(a)) || compareId(a, b));
  const recency = new Map(newest.map((article, index) => [article.id, (newest.length - index) / newest.length]));
  const rows = [...articles].sort(compareId).map((source) => {
    const candidates = newest.filter(({ id }) => id !== source.id && !bodyLinks.get(source.id)?.has(id)).map((target) => {
      const shared = storyRelationship(source, target, evidence);
      const sameCategory = Boolean(source.category && source.category === target.category);
      const ended = timing.get(target.id) === 'ended';
      const preferred = timing.get(target.id) === 'current' || /^(INTERVIEW|REPORT)$/i.test(target.category);
      return { target, restricted: ended && !shared, score: shared + (sameCategory ? 8 : 0)
        + recency.get(target.id) + (preferred ? 12 : 0) - (ended ? 32 : 0) };
    }).sort((a, b) => b.score - a.score || compareId(a.target, b.target));
    return { source, candidates, next: [], inline: null };
  });
  const nextCount = new Map();
  const totalCount = new Map();
  const count = (counts, target) => counts.get(target.id) || 0;
  const add = (counts, target, amount = 1) => counts.set(target.id, count(counts, target) + amount);
  const addNext = (row, target) => {
    row.next.push(target);
    add(nextCount, target);
    add(totalCount, target);
  };
  const withinCaps = (target) => count(nextCount, target) < (timing.get(target.id) === 'ended' ? 3 : 6)
    && count(totalCount, target) < 8;
  for (const row of rows) {
    const lead = row.candidates.filter(({ restricted }) => !restricted);
    const choice = lead.find(({ target }) => withinCaps(target)) || lead[0];
    if (choice) addNext(row, choice.target);
  }

  for (const row of rows) {
    if (!inlineIds.has(row.source.id) || row.candidates.length < 3) continue;
    const options = row.candidates.filter(({ target, restricted }) => !restricted
      && (row.candidates.length < 4 || !row.next.includes(target)));
    row.inline = options.find(({ target }) => row.next.includes(target) || count(totalCount, target) < 8)?.target || null;
    if (row.inline && !row.next.includes(row.inline)) add(totalCount, row.inline);
  }

  const available = (row) => row.candidates.filter(({ target }) => !row.next.includes(target)
    && (row.inline !== target || row.candidates.length < 4));
  for (const row of rows) {
    while (row.next.length < Math.min(3, row.candidates.length)) {
      const ranked = available(row).sort((a, b) => (b.score - 7 * count(nextCount, b.target))
        - (a.score - 7 * count(nextCount, a.target)) || compareId(a.target, b.target));
      const choice = ranked.find(({ target, restricted }) => withinCaps(target) && (row.next.length || !restricted))
        || ranked.find(({ restricted }) => row.next.length || !restricted) || ranked[0];
      if (!choice) break;
      addNext(row, choice.target);
    }
  }

  // Give every story exposure by replacing the lowest-cost eligible slot.
  for (const target of newest.filter((item) => !count(nextCount, item))) {
    const swaps = rows.flatMap((row) => {
      const incoming = available(row).find((candidate) => candidate.target === target);
      if (!incoming) return [];
      return row.next.flatMap((outgoing, index) => count(nextCount, outgoing) > 1
        && (index > 0 || !incoming.restricted)
        ? [{ row, outgoing, index, loss: row.candidates.find((c) => c.target === outgoing).score - incoming.score }]
        : []);
    }).sort((a, b) => a.loss - b.loss || compareId(a.row.source, b.row.source) || a.index - b.index);
    if (!swaps.length) continue;
    const { row, outgoing, index } = swaps[0];
    row.next[index] = target;
    for (const counts of [nextCount, totalCount]) {
      add(counts, outgoing, -1);
      add(counts, target);
    }
  }
  return new Map(rows.map(({ source, next, inline }) => [source.id, { next, inline }]));
}

export function planFestivalStories(festivals, articles, evidence, editionsByFestival, lineupsByEdition, timing) {
  const counts = new Map();
  const readCount = (article) => counts.get(article.id) || 0;
  const byId = new Map(festivals.map((festival) => [festival.id, festival]));
  const locations = new Map(festivals.map((festival) => [festival.id, new Set(
    (editionsByFestival.get(festival.id) || []).map((edition) => edition.PREF).filter(Boolean),
  )]));
  return new Map([...festivals].sort(compareId).map((festival) => {
    const stories = articles.filter((article) => evidence.get(article.id).festivalIds.has(festival.id))
      .sort((a, b) => Number(b.festivalId === festival.id) - Number(a.festivalId === festival.id)
        || date(b).localeCompare(date(a)) || compareId(a, b));
    if (stories.length) return [festival.id, { stories, more: [] }];
    const lineup = new Set((editionsByFestival.get(festival.id) || []).flatMap((edition) =>
      (lineupsByEdition.get(edition.EDITION_ID) || []).filter((row) => String(row.STATUS || '').toLowerCase() !== 'draft')
        .flatMap((row) => [
          ...(Array.isArray(row.ARTIST_IDS) ? row.ARTIST_IDS : String(row.ARTIST_IDS || row.ARTIST_ID || '').split(',')),
          ...(row.ACT_PARTS || []).map((part) => part.id),
        ]).map((id) => String(id || '').trim()).filter(Boolean)));
    const type = (f) => String(f.type || f.TYPE || '').toLowerCase();
    const ranked = articles.map((article) => {
      const refs = evidence.get(article.id);
      const sameAreaOrType = [...refs.festivalIds].some((id) => byId.has(id)
        && ((type(festival) && type(festival) === type(byId.get(id))) || overlap(locations.get(festival.id), locations.get(id))));
      const sharesArtist = overlap(lineup, refs.artistIds);
      const ended = timing.get(article.id) === 'ended';
      const preferred = timing.get(article.id) === 'current' || /^(INTERVIEW|REPORT)$/i.test(article.category);
      return { article, score: 4 * Number(Boolean(sharesArtist)) + Number(sameAreaOrType)
        + Number(preferred) - (ended && !sharesArtist ? 8 : 0) };
    }).sort((a, b) => b.score - a.score || readCount(a.article) - readCount(b.article)
      || date(b.article).localeCompare(date(a.article)) || compareId(a.article, b.article));
    const eligible = ranked.filter(({ article }) => readCount(article) < 12);
    const more = [...eligible, ...ranked.filter(({ article }) => readCount(article) >= 12)].slice(0, 3).map(({ article }) => article);
    for (const article of more) counts.set(article.id, readCount(article) + 1);
    return [festival.id, { stories, more }];
  }));
}
