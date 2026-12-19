import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { buildNow, isArticleLive } from './article-visibility.mjs';
import { withPublishedTime } from './lib/article-published.mjs';

const root = path.resolve(import.meta.dirname, '..');
const cmsSource = fs.readFileSync(path.join(root, 'LP/cms.js'), 'utf8');
const checkCms = (condition, message) => { if (!condition) failures.push(message); };
const dataSource = fs.readFileSync(path.join(root, 'LP/data.js'), 'utf8');
const derivativesSource = fs.readFileSync(path.join(root, 'LP/image-derivatives.js'), 'utf8');
const context = {};
vm.createContext(context);
new vm.Script(`${dataSource}\n;globalThis.__data = { ARTICLES, ARTISTS };`).runInContext(context);
const { ARTICLES, ARTISTS } = context.__data;
const derivativesMatch = derivativesSource.match(/window\.TJ_IMAGE_DERIVATIVES\s*=\s*(\{[\s\S]*?\});/);
let derivatives = {};
try { derivatives = derivativesMatch ? JSON.parse(derivativesMatch[1]) : {}; } catch { derivatives = {}; }
const artistIds = new Set(ARTISTS.map((artist) => String(artist.id || '').trim()).filter(Boolean));
const liveArticles = ARTICLES.filter((article) => isArticleLive(article, buildNow()));
const files = liveArticles.flatMap((article) => [
  { article, lang: 'ja', file: path.join(root, 'LP/articles', `${article.id}.html`) },
  { article, lang: 'en', file: path.join(root, 'LP/en/articles', `${article.id}.html`) },
]);

const failures = [];
const check = (condition, message) => { if (!condition) failures.push(message); };
const nestedAnchorPattern = /<a\b[^>]*>[^<]*<a\b/i;
check(nestedAnchorPattern.test('<a href="/outer">outer <a href="/inner">inner</a>'), '入れ子aタグ検査のテストケースを検出できません');
check(!nestedAnchorPattern.test('<aside class="tj-artist-card"><a href="/artist">artist</a></aside>'), '入れ子aタグ検査がaside内のaタグを誤検出しています');
let totalLinks = 0;
const isoDateTime = (value) => {
  const date = String(value || '').trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(date) ? `${date}T00:00:00+09:00` : date;
};
check(!!derivativesMatch, 'image-derivatives.js: 対応表を読み取れません');
const attrValue = (tag, name) => tag.match(new RegExp(`\\b${name}\\s*=\\s*(["'])(.*?)\\1`, 'i'))?.[2] || '';
const imageTags = (html) => [...html.matchAll(/<img\b[^>]*>/gi)].map(([tag]) => tag);

// ARTICLES の UPDATED_AT は get_sheet では updated_at で返る（2026-09-14 実測）。
// 読み取り側と data.js 出力側が camelCase だけに戻らないよう静的に監視する。
checkCms(/row\.updated_at\s*\|\|\s*row\.updatedAt/.test(cmsSource),
  'cms.js: 記事フォームが updated_at を先に読んでいません');
checkCms(/const updatedAtValue\s*=\s*r\.updated_at\s*\|\|\s*r\.updatedAt/.test(cmsSource)
  && /updatedAt:\s*"\'\+q\(fmtDate\(updatedAtValue\)\)/.test(cmsSource),
  'cms.js: buildArticlesJs が updated_at から updatedAt を出力できません');

for (const { article, lang, file } of files) {
  check(fs.existsSync(file), `${article.id}: HTMLがありません`);
  if (!fs.existsSync(file)) continue;
  const html = fs.readFileSync(file, 'utf8');
  check(/<h1\b[^>]*>[\s\S]*?<\/h1>/.test(html), `${article.id} (${lang}): h1がありません`);
  check(/<div class="article-excerpt">[\s\S]*?<\/div>/.test(html), `${article.id} (${lang}): .article-excerptがありません`);
  const links = [...html.matchAll(/<a\s+class="entity-link"\s+href="\/artists\/([^"./]+)\.html">/g)];
  totalLinks += links.length;
  for (const [, id] of links) {
    check(artistIds.has(id), `${article.id}: artistリンク先がデータにありません (${id})`);
    check(fs.existsSync(path.join(root, 'LP/artists', `${id}.html`)), `${article.id}: artistリンク先ファイルがありません (${id})`);
  }
  check(!nestedAnchorPattern.test(html), `${article.id}: <a>の入れ子を検出しました`);
  const articleBody = html.match(/<div class="article-body">([\s\S]*?)<\/div>/)?.[1] || '';
  check(!/\[\[[\s\S]*?<a\s+class="entity-link"[\s\S]*?\]\]/.test(articleBody), `${article.id}: shortcode内に自動リンクがあります`);
  const headingHasLink = [...articleBody.matchAll(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/g)]
    .some(([, , content]) => /<a\s+class="entity-link"/.test(content));
  check(!headingHasLink, `${article.id}: 見出し内に自動リンクがあります`);

  for (const tag of imageTags(articleBody)) {
    const source = attrValue(tag, 'src');
    const srcset = attrValue(tag, 'srcset');
    const srcsetCount = (tag.match(/\bsrcset\s*=/gi) || []).length;
    check(srcsetCount <= 1, `${article.id}: 1つのimgにsrcsetが複数あります (${source})`);

    const localSource = source.replace(/^\/+/, '');
    const entry = /^images\/articles\//i.test(localSource) ? derivatives[localSource] : null;
    if (entry?.srcset?.length) {
      check(!!srcset, `${article.id}: 自サイト本文画像にsrcsetがありません (${source})`);
      for (const candidate of srcset.split(',').map((value) => value.trim().split(/\s+/)[0]).filter(Boolean)) {
        if (/^\/?images\//i.test(candidate)) {
          check(fs.existsSync(path.join(root, 'LP', candidate.replace(/^\/+/, ''))),
            `${article.id}: srcset候補ファイルがありません (${candidate})`);
        }
      }
    }

    if (/^https:\/\/lh3\.googleusercontent\.com\//i.test(source)) {
      /* Drive の URL は =w{幅} のあとに接尾辞が付く（2026-09-29 に -rw を追加。WebP で返させる指定）。
         幅の直後に空白が来る前提で書くと、接尾辞を付けた瞬間に全件が不正判定になる。 */
      check(!srcset || srcset.split(',').every((candidate) => /^https:\/\/lh3\.googleusercontent\.com\/.*=w\d+(?:-[a-z0-9]+)*\s+\d+w$/i.test(candidate.trim())),
        `${article.id}: Drive画像のsrcset候補が不正です (${source})`);
    }
  }

  const ld = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
    .map(([, json]) => { try { return JSON.parse(json); } catch { return null; } })
    .flatMap((item) => Array.isArray(item) ? item : [item])
    .find((item) => item?.['@type'] === 'NewsArticle');
  check(!!ld, `${article.id}: NewsArticle JSON-LDがありません`);
  if (ld) {
    const modified = String(ld.dateModified || '');
    /* 予約公開した記事は publishAt が公開日時（scripts/lib/article-published.mjs）。
       それ以外は時刻が分からないので date の 0:00。更新日は公開日より後のときだけ使う。 */
    const view = withPublishedTime(article);
    const expectedPublished = view.publishedAt || isoDateTime(view.date);
    const expected = view.updatedAt && String(view.updatedAt) > String(view.date || '') ? isoDateTime(view.updatedAt) : expectedPublished;
    check(String(ld.datePublished || '') === expectedPublished, `${article.id}: datePublished が期待値と異なります`);
    check(modified === expected, `${article.id}: dateModified が期待値と異なります`);
    check(Date.parse(modified) >= Date.parse(ld.datePublished), `${article.id}: dateModified が datePublished より前です`);
    if (article.publishAt) {
      /* 生成側と同じ関数を通さずに、元データの文字列と直接つき合わせる。 */
      const raw = String(article.publishAt);
      check(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?\+09:00$/.test(raw) ? String(ld.datePublished).slice(0, 16) === raw.slice(0, 16) : true, `${article.id}: datePublished が publishAt と一致しません`);
      check(html.includes(`<time datetime="${expectedPublished}">`) && html.includes(`${view.publishedTime} JST</time>`), `${article.id}: 画面に公開時刻がありません`);
    }
  }
  console.log(`${article.id}: ${links.length} link(s)`);
}

check(totalLinks > 0, '自動リンクが1件も生成されていません');
if (failures.length) {
  console.error(failures.map((failure) => `✗ ${failure}`).join('\n'));
  process.exit(1);
}
console.log(`article links: ${totalLinks} total; all checks passed`);
