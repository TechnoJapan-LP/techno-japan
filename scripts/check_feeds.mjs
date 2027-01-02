#!/usr/bin/env node
/* RSS / Google News sitemap / related stories の生成物検査。外部パッケージ不要。 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { buildNow, isArticleLive, parsePublishAt } from './article-visibility.mjs';

const root = path.join(process.cwd(), 'LP');
const errors = [];
const warnings = [];
const fail = (message) => errors.push(message);
const read = (file) => fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';

function loadArticles() {
  const context = {};
  vm.createContext(context);
  try {
    new vm.Script(read(path.join(root, 'data.js')) + '\nthis.__articles = ARTICLES;').runInContext(context);
  } catch (error) {
    fail(`data.js の ARTICLES を読めない: ${error.message}`);
    return [];
  }
  return Array.isArray(context.__articles) ? context.__articles : [];
}

function checkNoBreakNames() {
  const context = { document: { documentElement: { lang: 'ja' } } };
  context.window = context;
  vm.createContext(context);
  try {
    new vm.Script(read(path.join(root, 'localize.js'))).runInContext(context);
  } catch (error) {
    fail(`localize.js の tjNoBreakNames を読めない: ${error.message}`);
    return;
  }
  const noBreak = context.tjNoBreakNames;
  const japanese = noBreak('【2026年9月】日本の音楽フェスティバル&レイヴまとめ');
  if (!japanese.includes('<span class="tj-nobr">フェスティバル</span>')) {
    fail('tjNoBreakNames が「フェスティバル」を保護していない');
  }
  if (!japanese.includes('<span class="tj-nobr">レイヴ</span>')) {
    fail('tjNoBreakNames が「レイヴ」を保護していない');
  }
  if (!japanese.includes('&amp;') || japanese.includes('&amp</')) {
    fail('tjNoBreakNames の & エンティティが壊れている');
  }

  const mixed = noBreak('香港の谷で16時間踊り続ける Shi Fu Miz が10周年アニバーサリー');
  if (!mixed.includes('<span class="tj-nobr">Shi Fu Miz</span>')) {
    fail('tjNoBreakNames が「Shi Fu Miz」を保護していない');
  }
  if (!mixed.includes('<span class="tj-nobr">アニバーサリー</span>')) {
    fail('tjNoBreakNames が「アニバーサリー」を保護していない');
  }

  const longKana = noBreak('日本のアイウエオカキクケコサシス情報');
  if (longKana.includes('<span class="tj-nobr">')) {
    fail('tjNoBreakNames が12文字を超えるカタカナ語を保護している');
  }

  const english = 'Shi Fu Miz celebrates its anniversary';
  if (noBreak(english) !== english) fail('英文のみのタイトルが素通りしていない');
}

checkNoBreakNames();

function checkXml(file, label) {
  const xml = read(file);
  if (!xml) {
    fail(`${label} が存在しない`);
    return '';
  }
  if (/(^|[^&])&(?!amp;|lt;|gt;|quot;|apos;|#\d+;|#x[0-9a-f]+;)/i.test(xml)) fail(`${label} に未エスケープの & がある`);
  const stack = [];
  const tags = xml.match(/<!--[\s\S]*?-->|<\?[^>]*\?>|<!DOCTYPE[^>]*>|<[^>]+>/gi) || [];
  for (const token of tags) {
    if (token.startsWith('<!--') || token.startsWith('<?') || token.startsWith('<!DOCTYPE')) continue;
    if (token.startsWith('</')) {
      const name = token.match(/^<\/\s*([\w:.-]+)/)?.[1];
      if (!name || stack.pop() !== name) { fail(`${label} のタグ対応が不正`); break; }
    } else if (!token.endsWith('/>')) {
      const name = token.match(/^<\s*([\w:.-]+)/)?.[1];
      if (name) stack.push(name);
    }
  }
  if (stack.length) fail(`${label} の閉じタグが不足`);
  return xml;
}

const hasMarkdownDecoration = (value) => {
  const text = String(value || '').trim();
  return /^#|^```|^\*\*[\s\S]+\*\*$/.test(text);
};

function checkArticleMetadata(file, html) {
  const title = html.match(/<title>([\s\S]*?)<\/title>/i)?.[1];
  if (title !== undefined && hasMarkdownDecoration(title)) {
    fail(`${file} <title> にマークダウン記号が残っている: ${title}`);
  }
  for (const match of html.matchAll(/<meta\b[^>]*>/gi)) {
    const tag = match[0];
    if (!/\bproperty=["']og:title["']/i.test(tag)) continue;
    const value = tag.match(/\bcontent=["']([^"']*)["']/i)?.[1];
    if (value !== undefined && hasMarkdownDecoration(value)) {
      fail(`${file} og:title にマークダウン記号が残っている: ${value}`);
    }
  }
}

const articles = loadArticles();
const published = articles.filter((article) => isArticleLive(article, buildNow()) && article.id);
const rss = checkXml(path.join(root, 'articles.xml'), 'articles.xml');
const rssItems = [...rss.matchAll(/<item>([\s\S]*?)<\/item>/g)].map((match) => match[1]);
if (rss && rssItems.length !== Math.min(published.length, 20)) {
  fail(`articles.xml の記事数が不一致: ${rssItems.length} / 期待 ${Math.min(published.length, 20)}`);
}
for (const item of rssItems) {
  const link = item.match(/<link>([^<]*)<\/link>/)?.[1] || '';
  if (!link.includes('/articles/')) fail(`articles.xml に記事以外のリンク: ${link}`);
}
const latest = [...published].sort((a, b) => String(b.publishedAt || b.date || '').localeCompare(String(a.publishedAt || a.date || '')))[0];
if (latest && !rss.includes(`/articles/${latest.id}.html`)) fail(`articles.xml に最新記事がない: ${latest.id}`);

for (const [file, label] of [[path.join(root, 'articles.xml'), 'articles.xml'], [path.join(root, 'rss.xml'), 'rss.xml']]) {
  const xml = read(file);
  for (const item of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    for (const field of ['title', 'description']) {
      const value = item[1].match(new RegExp(`<${field}>([\\s\\S]*?)<\\/${field}>`, 'i'))?.[1];
      if (value !== undefined && hasMarkdownDecoration(value)) {
        fail(`${label} <${field}> にマークダウン記号が残っている: ${value}`);
      }
    }
  }
}

const newsSitemap = checkXml(path.join(root, 'sitemap-news.xml'), 'sitemap-news.xml');
if (newsSitemap && !newsSitemap.includes('xmlns:news="http://www.google.com/schemas/sitemap-news/0.9"')) {
  fail('sitemap-news.xml に news 名前空間がない');
}
const parseDate = (article) =>
  (parsePublishAt(article.publishedAt) || parsePublishAt(article.publishAt) || parsePublishAt(article.date))?.getTime() ?? NaN;
const NEWS_WINDOW = 48 * 60 * 60 * 1000;
const hasEnglish = (article) => String(article.title_en || '').trim() && String(article.body_en || '').trim();

export function checkNewsSitemap(newsXml, articlesForLookup, now = buildNow().getTime()) {
  const errors = [];
  const warnings = [];
  const published = new Map(articlesForLookup.filter((article) =>
    article.id && isArticleLive(article, new Date(now))).map((article) => [article.id, article]));
  const actualNews = new Set();
  const seen = new Set();
  for (const [, entry] of newsXml.matchAll(/<url>([\s\S]*?)<\/url>/g)) {
    const loc = entry.match(/<loc>https:\/\/techno-japan\.media(\/en)?\/articles\/([^<]+)\.html<\/loc>/);
    if (!loc) {
      errors.push('sitemap-news.xml に記事以外の URL');
      continue;
    }
    const [, prefix = '', encodedId] = loc;
    const id = decodeURIComponent(encodedId);
    const key = prefix + '/' + id;
    const article = published.get(id);
    if (seen.has(key)) errors.push(`sitemap-news.xml に重複した URL: ${key}`);
    seen.add(key);
    if (!article || (prefix && !hasEnglish(article))) {
      errors.push(`sitemap-news.xml に非公開または存在しない記事: ${key}`);
      continue;
    }
    const time = parseDate(article);
    if (!Number.isFinite(time) || time > now) {
      errors.push(`sitemap-news.xml の公開日時が不正または未来の記事: ${key}`);
      continue;
    }
    if (!entry.includes('<news:news>')) continue;
    actualNews.add(key);
    if (now - time > NEWS_WINDOW) {
      warnings.push(`⚠ sitemap-news.xml に48時間を超えたニュース情報が残っています: ${key}（次回生成時に更新）`);
    }
    const date = entry.match(/<news:publication_date>([^<]+)<\/news:publication_date>/)?.[1];
    if (Date.parse(date) !== time) errors.push(`sitemap-news.xml の公開日時が記事と不一致: ${key}`);
    if (!entry.includes(`<news:language>${prefix ? 'en' : 'ja'}</news:language>`)) {
      errors.push(`sitemap-news.xml の言語が URL と不一致: ${key}`);
    }
  }
  for (const [id, article] of published) {
    const time = parseDate(article);
    if (!(time <= now && now - time <= NEWS_WINDOW)) continue;
    for (const prefix of hasEnglish(article) ? ['', '/en'] : ['']) {
      const key = prefix + '/' + id;
      if (!actualNews.has(key)) errors.push(`sitemap-news.xml に直近48時間の記事のニュース情報がない: ${key}`);
    }
  }
  return { errors, warnings, actualNews };
}

const newsCheck = checkNewsSitemap(newsSitemap, articles);
for (const message of newsCheck.errors) fail(message);
for (const message of newsCheck.warnings) warnings.push(message);

if (process.argv.includes('--self-test')) {
  const at = Date.parse('2026-10-21T12:00:00Z');
  const xml = (id, metadata = '', prefix = '') =>
    `<url><loc>https://techno-japan.media${prefix}/articles/${id}.html</loc>${metadata}</url>`;
  const metadata = (date, lang) =>
    `<news:news><news:language>${lang}</news:language><news:publication_date>${date}</news:publication_date></news:news>`;
  const old = { id: 'old', status: 'published', publishedAt: '2026-10-18T12:00:00Z' };
  const archive = checkNewsSitemap(xml('old'), [old], at);
  if (archive.errors.length || archive.warnings.length) throw new Error('48時間超の loc は収録できる');
  const stale = checkNewsSitemap(xml('old', metadata(old.publishedAt, 'ja')), [old], at);
  if (stale.errors.length || stale.warnings.length !== 1) throw new Error('48時間超のニュース情報は警告する');
  const draft = checkNewsSitemap(xml('draft'), [{ id: 'draft', status: 'draft', publishedAt: '2026-10-21T11:00:00Z' }], at);
  if (draft.errors.length !== 1 || draft.warnings.length) throw new Error('draft記事はfailであるべき');
  const article = { id: 'fresh', status: 'published', publishAt: '2026-10-21T11:00:00Z', title_en: 'Fresh', body_en: 'Body' };
  const ja = xml('fresh', metadata(article.publishAt, 'ja'));
  const en = xml('fresh', metadata(article.publishAt, 'en'), '/en');
  const fresh = checkNewsSitemap(ja + en, [article], at);
  if (fresh.errors.length || fresh.warnings.length) throw new Error('日英の記事は成功すべき');
  if (checkNewsSitemap(ja, [article], at).errors.length !== 1) throw new Error('英語版の欠落を検出する');
  console.log('✅ check_feeds news sitemap self-test: archive / stale warning / draft failure / bilingual success');
  process.exit(0);
}

if (!read(path.join(root, 'robots.txt')).includes('Sitemap: https://techno-japan.media/sitemap-news.xml')) {
  fail('robots.txt に sitemap-news.xml の行がない');
}

for (const lang of ['', 'en/']) {
  for (const article of published) {
    const file = path.join(root, lang, 'articles', `${article.id}.html`);
    const html = read(file);
    if (!html) { fail(`${lang || 'ja/'}${article.id}.html が存在しない`); continue; }
    checkArticleMetadata(file, html);
    const section = html.match(/<section class="article-related-stories" aria-labelledby="read-next-title">([\s\S]*?)<\/section>/)?.[1];
    if (published.length >= 2 && !section) { fail(`${file} に Read next がない`); continue; }
    if (!section) continue;
    for (const link of section.matchAll(/href="([^"]*\/articles\/([^"/]+)\.html)"/g)) {
      if (link[2] === article.id) fail(`${file} の関連記事が自分自身を指す`);
      const target = path.join(root, lang, 'articles', `${link[2]}.html`);
      if (!fs.existsSync(target)) fail(`${file} の関連記事リンク先がない: ${link[1]}`);
    }
  }
}

const festivalFixture = path.join(root, 'festivals', 're-birth-festival.html');
const festivalHtml = read(festivalFixture);
if (!festivalHtml) {
  fail('フェス関連記事の確認対象が存在しない: re-birth-festival.html');
} else {
  // フェス詳細はStoriesを静的タブパネルに出す。旧版の
  // `festival-related-stories-v2` も受け付け、関連記事とリンク先の検査は維持する。
  const festivalSection = festivalHtml.match(/<section\b[^>]*\bdata-festival-panel="stories"[^>]*>([\s\S]*?)<\/section>/)?.[1]
    || festivalHtml.match(/<section class="detail-section festival-related-stories-v2">([\s\S]*?)<\/section>/)?.[1];
  if (!festivalSection || !festivalSection.includes('class="related-stories"')) fail('フェス関連記事の既存セクションが維持されていない');
  for (const link of festivalSection.matchAll(/href="([^"]*\/articles\/([^"/]+)\.html)"/g)) {
    if (!fs.existsSync(path.join(root, 'articles', `${link[2]}.html`))) fail(`フェス関連記事リンク先がない: ${link[1]}`);
  }
}

if (errors.length) {
  for (const error of errors) console.error(`❌ ${error}`);
  process.exit(1);
}
for (const warning of warnings) console.warn(warning);
console.log(`✅ feeds OK: RSS ${rssItems.length}件 / News sitemap ${newsCheck.actualNews.size}件 / related stories ${published.length * 2}ページ`);
