import { isArticleLive } from "../article-visibility.mjs";

const ENTITY_ID_RE = /^[a-z0-9-]+$/;

/* 記事の本文の [[festival:id]] / [[artist:id]] / [[venue:id|見せる名前]] / [[article:id]] の印の読み方。
   詳細ページへのリンクに変える所（build-detail-pages.mjs の makeEntityResolver）と、下の articleVenueMarkIds が同じ物を使う。 */
export const ENTITY_MARK_RE = /\[\[(festival|artist|venue|article):([a-z0-9-]+)(?:\|([^\]]+))?\]\]/g;

export function articleRefIds(article, field) {
  const value = article?.[field];
  const values = Array.isArray(value) ? value : String(value || '').split(',');
  return [...new Set(values.map((id) => String(id || '').trim().toLowerCase())
    .filter((id) => ENTITY_ID_RE.test(id)))];
}

/* 本文（日英のどちらか）で [[venue:id|…]] と名指しした会場の ID（2026-12）。
   編集部が会場を名指しした印なので、会場ページの Stories では venueIds と同じ明示の指定として数える。
   前は venueIds と名前の一致だけを見ていたため、本文の書き方が会場の名前と大文字小文字だけ違う記事
   （名前は MITSUKI、本文は [[venue:mitsuki|Mitsuki]]）が、会場のページに出なくなっていた。 */
export function articleVenueMarkIds(article) {
  return [...new Set([article?.body, article?.body_en]
    .flatMap((body) => [...String(body || '').matchAll(ENTITY_MARK_RE)])
    .filter((match) => match[1] === 'venue')
    .map((match) => match[2]))];
}

/* 会場ページの Stories に出すと編集部が決めた会場の ID（venueIds と、本文の印）。 */
export function articleExplicitVenueIds(article) {
  return [...new Set([...articleRefIds(article, 'venueIds'), ...articleVenueMarkIds(article)])];
}

export function articleEntityRefWarnings(articlesBlock, entityBlock, fieldName) {
  const refs = [...String(articlesBlock || '').matchAll(new RegExp(`${fieldName}: \\[([^\\]]*)\\]`, 'g'))]
    .flatMap((match) => [...match[1].matchAll(/"([a-z0-9-]+)"/g)].map((match) => match[1]));
  const known = new Set([...String(entityBlock || '').matchAll(/\n    id: "([a-z0-9-]+)"/g)]
    .map((match) => match[1]));
  return [...new Set(refs.filter((id) => !known.has(id)))];
}

export function prioritizeEntityArticles(articles, entityId, field, automaticMatch, max = 3, { includeNews = false } = {}) {
  const id = String(entityId || '').trim().toLowerCase();
  const published = (articles || []).filter((article) => article && isArticleLive(article)
    && (includeNews || String(article.category || '').toUpperCase() !== 'NEWS'));
  const explicitIds = (article) => (field === 'venueIds' ? articleExplicitVenueIds(article) : articleRefIds(article, field));
  const explicit = published.filter((article) => explicitIds(article).includes(id));
  const automatic = published.filter((article) => !explicit.includes(article) && automaticMatch(article));
  return [...explicit, ...automatic].slice(0, max);
}

/* 会場の記事（Stories）の自動判定（SEO A7・2026-12）。
   前は会場名が記事の文字の一部に含まれるか（大文字小文字を区別しない）で選んでいたため、
   UNIT が community・United States・unity に、Enter・VENT・SPREAD・THE ROOM が普通の英単語に当たっていた。
   - 大文字小文字を区別し、前後が英数字でない「単語としての一致」だけを数える。本文の HTML タグは外してから見る。
   - 書いた形のままで普通の文に出てくる名前（全部小文字、または頭だけ大文字の1語）の会場は自動判定から外し、
     記事の venueIds か本文の [[venue:id]] の印があるときだけ出す。WOMB・VENT・UNIT のように全部大文字で書く名前は、大文字小文字を区別するので
     普通の英単語（vent・unit）には当たらない。外さない（2026-12 検収: 外していたため、VENT で開く回の記事が
     VENT の会場ページに出なくなっていた）。
     一覧は下の1か所。決め方: 2026-12 の会場の名前のうち、英語の辞書（macOS の /usr/share/dict/words）にある
     全部小文字か頭だけ大文字の1語と、Mago（スペイン語・イタリア語の普通の言葉）。
     新しい会場が増えた時の当たり付けは check_article_entity_links.mjs が辞書のある環境で知らせる（止めはしない）。
     会場の名前の一覧をコードに持つ形でよいか（データはスプレッドシートが元という決まり）は、運営の確認待ち。 */
export const VENUE_AUTO_MATCH_EXCLUDE = ['about', 'Buddha', 'daphnia', 'Enter', 'Mago'];
const VENUE_AUTO_MATCH_EXCLUDE_KEYS = new Set(VENUE_AUTO_MATCH_EXCLUDE.map((name) => name.toLowerCase()));

export function venueAutoMatchName(name) {
  const candidate = String(name || '').trim();
  if (!candidate || VENUE_AUTO_MATCH_EXCLUDE_KEYS.has(candidate.toLowerCase())) return '';
  return candidate;
}

/* 会場の自動判定に使う名前の一覧（2026-12 main 取り込みの段の直し）。
   大文字小文字を区別する一致にしたため、会場のデータ自身が別の書き方（例: 名前は BONOBO、紹介文では bar bonobo）で
   書いている会場の記事が出なくなっていた。会場の紹介文（desc・desc_en・metaDescription・metaDescription_en・name_en）の中に
   単語として出てくる、名前と大文字小文字だけが違う書き方も足す。名前の一覧をコードに持たず、データから決める。
   頭だけ大文字の1語（Triangle など）は文の頭や別の固有名詞（Golden Triangle）にも当たるので足さない。
   自動判定から外した会場（VENUE_AUTO_MATCH_EXCLUDE）は空のまま。 */
export function venueStoryNames(venue) {
  const name = venueAutoMatchName(venue?.name);
  if (!name) return [];
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?<![A-Za-z0-9])${escaped}(?![A-Za-z0-9])`, 'gi');
  const names = new Set([name]);
  for (const text of [venue.desc, venue.desc_en, venue.metaDescription, venue.metaDescription_en, venue.name_en]) {
    for (const match of String(text || '').matchAll(re)) {
      const form = match[0];
      if (/^[A-Z][a-z]+$/.test(form)) continue;
      if (venueAutoMatchName(form)) names.add(form);
    }
  }
  return [...names];
}

export function venueNameMatches(text, name) {
  const candidate = venueAutoMatchName(name);
  if (!candidate) return false;
  const plain = String(text || '').replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&#0?39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  const escaped = candidate.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![A-Za-z0-9])${escaped}(?![A-Za-z0-9])`).test(plain);
}

export { ENTITY_ID_RE };
