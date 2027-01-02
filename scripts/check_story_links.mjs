#!/usr/bin/env node
import { removeProfile } from './lib/remove-profile.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { buildNow, isArticleLive } from './article-visibility.mjs';
import { articleBodySlot, attribute, htmlElements, linksTo, planFestivalStories, planStoryLinks, storyEvidence, storyRelationship, storyTiming, tokyoStoryDate } from './lib/story-links.mjs';
import { normalizeLineupMarkersInData } from './lineup-label-resolution.mjs';
import { withPublishedTime } from './lib/article-published.mjs';

// CI は Node 20。Map.groupBy は使えない
function groupBy(items, key) {
  const groups = new Map();
  let index = 0;
  for (const item of items) {
    const groupKey = key(item, index++);
    const group = groups.get(groupKey);
    if (group) group.push(item);
    else groups.set(groupKey, [item]);
  }
  return groups;
}

const root = fileURLToPath(new URL('../LP/', import.meta.url));
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const data = vm.runInNewContext(
  read('data.js') + '\n;({ ARTICLES, FESTIVALS, ARTISTS, VENUES })',
);
const { ARTICLES, FESTIVALS, ARTISTS, VENUES, LINEUPS } = normalizeLineupMarkersInData(data, JSON.parse(read('data/lineups.json')).items);
const now = buildNow();
const today = tokyoStoryDate(now);
const articles = Array.from(ARTICLES).filter((item) => item?.id && isArticleLive(item, now)).map(withPublishedTime);
const byId = new Map(articles.map((article) => [article.id, article]));
const editions = groupBy(JSON.parse(read('data/editions.json')).items, (edition) => edition.FESTIVAL_ID);
const lineups = groupBy(LINEUPS, (row) => row.EDITION_ID);
const festivals = Array.from(FESTIVALS).filter((item) => item?.id);
const live = new Set(articles.map(({ id }) => id));
const evidence = new Map(articles.map((article) => [
  article.id, storyEvidence(article, festivals, ARTISTS.filter((a) => a?.id), VENUES.filter((v) => v?.id && v.name && v.city && v.city !== 'undefined')),
]));
const timing = new Map(articles.map((article) => [article.id, storyTiming(article, evidence.get(article.id), editions, today)]));
const festivalPlan = planFestivalStories(festivals, articles, evidence, editions, lineups, timing);
const eligible = articles.filter(({ id }) => timing.get(id) !== 'ended').map(({ id }) => id);
const activeEditions = new Map([...editions].map(([id, rows]) => [id, rows.filter((row) => {
  const isoDate = /^\d{4}-\d{2}-\d{2}$/;
  const end = isoDate.test(row.DATE_END || '') ? row.DATE_END : row.DATE_START;
  return isoDate.test(row.DATE_START || '') && end >= today
    && !['cancelled', 'draft', 'finished'].includes(String(row.STATUS || '').trim().toLowerCase());
})]));
const isClass = (node, name) => attribute(node.tag, 'class').split(/\s+/).includes(name);
const inside = (html, node) => html.slice(node.open, node.close);
const max = (counts) => Math.max(0, ...counts.values());
const count = (counts, ids) => {
  for (const id of new Set(ids)) counts.set(id, (counts.get(id) || 0) + 1);
};
const hasText = (html, tag, value) => new RegExp(`<${tag}(?:\\s[^>]*)?>\\s*${value}\\s*</${tag}>`).test(html);

function validateTargets(html, ids, prefix, own, context) {
  for (const id of ids) {
    assert(live.has(id) && id !== own, `${context}: 非公開または自分自身へのリンク ${id}`);
    assert(html.includes(`href="${prefix}/articles/${id}.html"`), `${context}: リンクの言語が一致しない ${id}`);
  }
}

function checkCards(html, ids, prefix, context, inline = false) {
  const cards = htmlElements(html).filter((node) => isClass(node, 'article-story-card'));
  assert.equal(cards.length, ids.length, `${context}: 回遊カード数`);
  for (const [index, card] of cards.entries()) {
    const target = byId.get(ids[index]);
    const title = prefix ? target.title_en || target.title : target.title;
    const content = inside(html, card);
    const nodes = htmlElements(content);
    const heading = nodes.find((node) => isClass(node, 'article-story-title'));
    const subtitle = nodes.find((node) => isClass(node, 'article-story-subtitle'));
    assert(heading?.name === 'strong' && !/[|｜]/.test(inside(content, heading)), `${context}: 題の分割・太字`);
    assert.equal(Boolean(subtitle), /[|｜]\s*\S/.test(title), `${context}: 副題の分割`);
    if (inline) {
      const badge = nodes.filter((node) => isClass(node, 'article-story-kind') || isClass(node, 'article-story-label'));
      assert(badge.length === 1 && /^Related story · \S[^<]*$/.test(inside(content, badge[0])), `${context}: 本文カードの札`);
      if (target.category === 'NEWS') assert.equal(inside(content, badge[0]), 'Related story · News');
    }
  }
}

function checkStyles(css) {
  assert(/\.article-related-stories\s*\{[^}]*margin:\s*56px 0 0;[^}]*border-top:\s*1px solid var\(--text-a12\)/.test(css)
    && /@media \(max-width: 640px\) \{\s*\.article-related-stories \{ margin-top: 40px;/.test(css), 'Read next の余白・細線');
  assert(/\.article-related-stories \.related-section-head::after\s*\{[^}]*width:\s*32px;[^}]*background: var\(--accent\)/.test(css), 'Read next の赤線');
  assert(/\.article-story-subtitle\s*\{[^}]*color: var\(--meta\);[^}]*font: 13px[^}]*-webkit-line-clamp: 2;/.test(css), '副題の表示');
  assert(/\.article-body \.article-inline-story a\s*\{[^}]*align-items: start;/.test(css)
    && /\.article-story-inline \.article-story-kind \{ white-space: nowrap;/.test(css), '本文カードの写真と札の配置');
}

function checkArticle(html, id, prefix) {
  const label = `${prefix}/articles/${id}`;
  const nodes = htmlElements(html);
  const sections = nodes.filter((node) => isClass(node, 'article-related-stories'));
  const body = nodes.find((node) => isClass(node, 'article-body'));
  const share = nodes.find((node) => isClass(node, 'article-share'));
  const [next] = sections;
  assert(body && share, `${label}: 本文または共有欄がない`);
  assert(sections.length <= 1, `${label}: Read next の区画数`);
  if (next) {
    assert(body.parent === next.parent && next.parent === share.parent && body.end <= next.start && next.end <= share.start
      && !html.slice(body.end, next.start).trim() && !html.slice(next.end, share.start).trim(),
    `${label}: 本文 → Read next → 共有の順序と配置`);
    assert(hasText(inside(html, next), 'h2', 'Read next') && inside(html, next).includes('class="related-section-head"'), `${label}: Read next 見出し`);
  }
  const nextHtml = next ? inside(html, next) : '';
  const nextIds = linksTo(nextHtml, 'articles');
  assert.equal(new Set(nextIds).size, nextIds.length, `${label}: Read next の重複`);
  validateTargets(nextHtml, nextIds, prefix, id, label);
  assert(nextIds.every((target) => timing.get(target) !== 'ended'), `${label}: Read next に会期終了記事`);
  checkCards(nextHtml, nextIds, prefix, label);

  const cards = nodes.filter((node) => isClass(node, 'article-inline-story'));
  assert(cards.length <= 1, `${label}: Related story の重複`);
  const [card] = cards;
  const original = card
    ? html.slice(body.open, card.start) + html.slice(card.end, body.close)
    : inside(html, body);
  const originalIds = linksTo(original, 'articles');
  assert(!nextIds.some((target) => originalIds.includes(target)), `${label}: 本文の既存リンクと Read next が重複`);
  const slot = articleBodySlot(original, id, live);
  const inline = card ? linksTo(inside(html, card), 'articles') : [];
  if (card) {
    assert.equal(card.name, 'aside', `${label}: Related story は aside が必要`);
    assert.equal(attribute(card.tag, 'aria-label'), 'Related story', `${label}: Related story の読み上げ名`);
    assert(card.start >= body.open && card.end <= body.close && card.start - body.open === slot,
      `${label}: Related story が本文の安全な境界から外れている`);
    assert.equal(inline.length, 1, `${label}: Related story の本数`);
    validateTargets(inside(html, card), inline, prefix, id, label);
    checkCards(inside(html, card), inline, prefix, label, true);
    assert(timing.get(inline[0]) !== 'ended', `${label}: 本文内に会期終了記事`);
    assert(!originalIds.includes(inline[0]), `${label}: 本文の既存リンクと Related story が重複`);
  }
  const related = nodes.filter((node) => isClass(node, 'related-festivals'));
  assert(related.length <= 1, `${label}: 記事下のフェス欄の重複`);
  const festivalIds = related.flatMap((node) => linksTo(inside(html, node), 'festivals'));
  assert(festivalIds.length <= 3 && new Set(festivalIds).size === festivalIds.length, `${label}: 記事下のフェスカード数・重複`);
  assert(festivalIds.every((target) => activeEditions.get(target)?.length), `${label}: 記事下に終了済み、または開催回のないフェス`);
  for (const node of related) {
    const section = inside(html, node);
    assert(!hasText(section, 'span', 'Archive'), `${label}: フェスカードに終了済みの表示`);
    assert(festivalIds.every((target) => section.includes(`href="${prefix}/festivals/${target}.html"`)), `${label}: フェスカードの言語`);
  }
  const primary = String(byId.get(id).festivalId || '').trim();
  const primaryFestival = festivals.find((festival) => festival.id === primary);
  if (primaryFestival && String(primaryFestival.status || '').toLowerCase() !== 'draft' && activeEditions.get(primary)?.length) {
    assert.equal(festivalIds[0], primary, `${label}: 主役のフェスが先頭`);
  }
  return { nextIds, inline, slot, originalIds, hasNext: Boolean(next) };
}

function checkFestival(html, id, prefix) {
  const label = `${prefix}/festivals/${id}`;
  const nodes = htmlElements(html);
  const stories = nodes.find((node) => attribute(node.tag, 'data-festival-panel') === 'stories');
  const more = nodes.find((node) => isClass(node, 'festival-more-stories'));
  const expected = articles.filter((article) => evidence.get(article.id).festivalIds.has(id)).map((article) => article.id);
  assert.equal(Boolean(stories), Boolean(expected.length), `${label}: Stories の根拠`);
  assert.equal(Boolean(more), Boolean(!expected.length && articles.length), `${label}: More stories の有無`);
  const panel = more || stories;
  if (!panel) return { kind: 'none', ids: [] };
  const section = inside(html, panel);
  const ids = linksTo(section, 'articles');
  validateTargets(section, ids, prefix, null, label);
  if (stories) {
    assert(hasText(section, 'h2', 'Stories'), `${label}: Stories 見出し`);
    assert(nodes.some((node) => attribute(node.tag, 'data-festival-tab') === 'stories'), `${label}: Stories タブ`);
    assert.deepEqual([...ids].sort(), expected.sort(), `${label}: Stories の記事`);
  } else {
    checkCards(section, ids, prefix, label);
    assert(hasText(section, 'h2', 'More stories'), `${label}: More stories 見出し`);
    assert(nodes.some((node) => isClass(node, 'festival-lower-content') && panel.parent === node),
      `${label}: More stories の位置`);
    assert.equal(new Set(ids).size, Math.min(3, articles.length), `${label}: More stories の本数`);
    assert.equal(ids.length, new Set(ids).size, `${label}: More stories の重複`);
    assert.deepEqual(ids, festivalPlan.get(id).more.map((article) => article.id), `${label}: More stories の優先順`);
  }
  return { kind: stories ? 'stories' : 'more', ids };
}

function verify(readPage) {
  const inlineIds = new Set();
  const ja = new Map();
  const bodyLinks = new Map();
  const pageResults = new Map();
  const combined = new Map();
  const nextCounts = new Map();
  const moreCounts = new Map();
  for (const { id } of articles) {
    const japanese = checkArticle(readPage(`articles/${id}.html`), id, '');
    const english = checkArticle(readPage(`en/articles/${id}.html`), id, '/en');
    pageResults.set(id, japanese);
    pageResults.set('en/' + id, english);
    if (english.inline.length && japanese.inline.length) {
      assert.deepEqual(english.inline, japanese.inline, `${id}: Related story の日英差`);
    }
    if (japanese.slot != null || english.slot != null) inlineIds.add(id);
    bodyLinks.set(id, new Set([...japanese.originalIds, ...english.originalIds]));
    ja.set(id, { nextIds: japanese.nextIds, inline: japanese.inline[0] || english.inline[0] || null });
    count(nextCounts, japanese.nextIds);
    count(combined, [...japanese.nextIds, ...japanese.inline, ...english.inline]);
  }
  const plan = planStoryLinks(articles, evidence, inlineIds, bodyLinks, timing);
  assert.deepEqual(planStoryLinks([...articles].reverse(), evidence, inlineIds, bodyLinks, timing), plan, '記事の入力順で選定が変わる');
  for (const [id, { next, inline }] of plan) {
    const candidateCount = eligible.filter((target) => target !== id && !bodyLinks.get(id).has(target)).length;
    const expectedSlots = Math.min(3, candidateCount);
    for (const prefix of ['', 'en/']) {
      const page = pageResults.get(prefix + id);
      assert.equal(page.hasNext, expectedSlots > 0, `${prefix}${id}: Read next の区画数`);
      assert.equal(page.nextIds.length, expectedSlots, `${prefix}${id}: Read next の本数`);
      if (candidateCount >= 4) assert(!page.nextIds.includes(page.inline[0]), `${prefix}${id}: Read next と Related story が重複`);
      if (candidateCount >= 3) assert.equal(Boolean(page.inline.length), page.slot != null, `${prefix}${id}: 長い本文の関連記事リンク`);
    }
    assert.deepEqual(pageResults.get('en/' + id).nextIds, pageResults.get(id).nextIds, `${id}: Read next の日英差`);
    assert.deepEqual(ja.get(id), { nextIds: next.map((article) => article.id), inline: inline?.id || null },
      `${id}: 選定結果と生成HTMLが不一致`);
  }
  const recommendable = eligible.filter((target) => [...bodyLinks].some(([id, links]) => id !== target && !links.has(target)));
  assert.equal(nextCounts.size, recommendable.length, 'Read next に一度も出ない適格な公開記事');
  const ended = articles.filter(({ id }) => timing.get(id) === 'ended').map(({ id }) => id);
  assert(ended.every((id) => !combined.has(id)), '会期終了記事の出現数は0');
  assert(max(nextCounts) <= 16, 'Read next の出現上限 16');
  assert(max(combined) <= 20, '本文カード込みの出現上限 20');
  for (const { id } of festivals) {
    const japanese = checkFestival(readPage(`festivals/${id}.html`), id, '');
    const english = checkFestival(readPage(`en/festivals/${id}.html`), id, '/en');
    assert.deepEqual(japanese, english, `${id}: フェスの記事選定の日英差`);
    if (japanese.kind === 'more') count(moreCounts, japanese.ids);
  }
  if (articles.length * 12 >= [...moreCounts.values()].reduce((sum, n) => sum + n, 0)) {
    assert(max(moreCounts) <= 12, 'More stories の出現上限 12');
  }
  const min = (counts) => counts.size ? Math.min(...counts.values()) : 0;
  const byLanguage = Object.fromEntries(['ja', 'en'].map((lang) => {
    const exposures = new Map(eligible.map((id) => [id, 0]));
    for (const { id } of articles) {
      const { nextIds, inline } = pageResults.get(lang === 'en' ? 'en/' + id : id);
      for (const target of [...nextIds, ...inline]) exposures.set(target, exposures.get(target) + 1);
    }
    const endedRecommendations = articles.flatMap(({ id }) => {
      const { nextIds, inline } = pageResults.get(lang === 'en' ? 'en/' + id : id);
      return [...nextIds, ...inline];
    }).filter((target) => timing.get(target) === 'ended').length;
    return [lang, { min: min(exposures), max: max(exposures), endedRecommendations }];
  }));
  return { today, ended: ended.length, next: nextCounts.size, minNext: min(nextCounts),
    maxNext: max(nextCounts), byLanguage, maxMore: max(moreCounts) };
}

function checkGeometry(result, width) {
  assert.equal(result.margin, width <= 640 ? 40 : 56, 'Read next の実表示の余白');
  assert(result.distance > 0 && result.distance <= 460, `本文の最終行から1本目の題まで ${result.distance}px（上限460px）`);
  assert.equal(result.rule, 1, 'Read next の実表示の細線');
  assert.equal(result.underline, 2, 'Read next の実表示の赤線');
  assert(result.topAligned && result.singleBadge, '本文カードの写真・札の実表示');
}

async function checkBrowser() {
  const chrome = process.env.CHROME_BIN || [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome', '/usr/bin/chromium',
  ].find((file) => fs.existsSync(file));
  assert(chrome, 'CHROME_BIN で Chrome の場所を指定してください');
  const probe = `<script>
    window.addEventListener('DOMContentLoaded', async () => {
      await document.fonts.ready;
      const body = document.querySelector('.article-body');
      const section = document.querySelector('.article-related-stories');
      const first = section?.querySelector('.article-story-title');
      const inline = document.querySelector('.article-story-inline');
      if (body && first) {
        const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
        let line = 0;
        for (let node; (node = walker.nextNode());) {
          if (!node.textContent.trim() || node.parentElement.closest('script, style, .article-inline-story')) continue;
          const range = document.createRange();
          range.selectNodeContents(node);
          for (const rect of range.getClientRects()) if (rect.width) line = Math.max(line, rect.bottom);
        }
        const badge = inline?.querySelector('.article-story-kind');
        const photo = inline?.querySelector('img');
        document.body.dataset.storyGeometry = JSON.stringify({
          margin: parseFloat(getComputedStyle(section).marginTop),
          rule: parseFloat(getComputedStyle(section).borderTopWidth),
          underline: parseFloat(getComputedStyle(section.querySelector('.related-section-head'), '::after').height),
          distance: Math.ceil(first.getBoundingClientRect().bottom - line),
          topAligned: !photo || Math.abs(photo.getBoundingClientRect().top - badge.getBoundingClientRect().top) < 1,
          singleBadge: !badge || badge.getBoundingClientRect().height <= parseFloat(getComputedStyle(badge).lineHeight) + 1,
        });
      }
    });
  </script>`;
  const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.webp': 'image/webp' };
  const moreFestival = festivals.find(({ id }) => festivalPlan.get(id).more.length);
  const server = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://localhost');
    if (url.pathname === '/__story_navigation') {
      const prefix = url.searchParams.has('en') ? '/en' : '';
      response.setHeader('Content-Type', 'text/html; charset=utf-8');
      response.end(`<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1">
        <style>iframe { width: 100%; height: 320px; border: 0; }</style>
        <iframe src="${prefix}/articles/kyotophonie-2027-info.html" data-card=".article-inline-story a" data-destination=".article-body"></iframe>
        <iframe src="${prefix}/articles/kyotophonie-2027-info.html" data-card=".article-next-list a" data-destination=".article-body"></iframe>
        <iframe src="${prefix}/festivals/${moreFestival.id}.html" data-card=".festival-more-stories a.article-story-card" data-destination=".article-body"></iframe>
        <iframe src="${prefix}/articles/kyotophonie-2027-info.html" data-card=".related-festivals a.related-card" data-destination=".festival-detail-page"></iframe>
        <script>
          let checked = 0;
          for (const frame of document.querySelectorAll('iframe')) {
            let target;
            frame.addEventListener('load', () => {
              const doc = frame.contentDocument;
              if (!target) {
                const card = doc.querySelector(frame.dataset.card);
                if (!card || !doc.querySelector('.article-body, .festival-more-stories')) return;
                target = new URL(card.href).pathname;
                card.focus();
                if (doc.activeElement === card) card.click();
              } else if (frame.contentWindow.location.pathname === target && doc.querySelector(frame.dataset.destination)) {
                checked++;
                document.body.dataset.verifiedNavigations = checked;
              }
            });
          }
        </script>`);
      return;
    }
    const file = path.resolve(root, '.' + url.pathname);
    if (!file.startsWith(root) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      response.writeHead(404).end();
      return;
    }
    const ext = path.extname(file);
    response.setHeader('Content-Type', mime[ext] || 'application/octet-stream');
    response.end(url.searchParams.has('measure') && ext === '.html'
      ? fs.readFileSync(file, 'utf8').replace('</body>', probe + '</body>')
      : fs.readFileSync(file));
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'story-links-chrome-'));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    for (const width of [390, 1280]) {
      for (const prefix of ['', '/en']) {
        const file = `${prefix}/articles/kyotophonie-2027-info.html`;
        const render = (url) => promisify(execFile)(chrome, [
          '--headless', '--no-first-run', '--disable-gpu', '--disable-background-networking',
          '--no-sandbox', `--user-data-dir=${profile}`, `--window-size=${width},844`,
          '--virtual-time-budget=7000', '--dump-dom', `${base}${url}`,
        ], { timeout: 30000, maxBuffer: 8 * 1024 * 1024 });
        const { stdout } = await render(file + '?measure');
        const raw = stdout.match(/data-story-geometry="([^"]+)"/)?.[1];
        assert(raw, `${file} ${width}px: ブラウザの計測結果なし`);
        const result = JSON.parse(raw.replace(/&quot;/g, '"'));
        checkGeometry(result, width);
        const navigation = await render('/__story_navigation' + (prefix ? '?en' : ''));
        assert(navigation.stdout.includes('data-verified-navigations="4"'), `${prefix || '/ja'} ${width}px: 4種のカードからの遷移`);
        console.log(`story links: ${base}${file} ${width}px、最終行から題まで ${result.distance}px、4種のカードから記事・フェスに遷移`);
      }
    }
  } finally {
    server.close();
    await removeProfile(profile);
  }
}

checkStyles(read('detail.css'));
const stats = verify(read);
if (process.argv.includes('--self-test')) {
  const id = articles.find(({ id }) => read(`articles/${id}.html`).includes('article-inline-story')).id;
  const file = `articles/${id}.html`;
  const corrupt = (target, mutate) => (name) => name === target ? mutate(read(name)) : read(name);
  assert.throws(() => verify(corrupt(file, (html) => html.replace(/<section class="article-related-stories"[\s\S]*?<\/section>/, ''))), /Read next の区画数/);
  assert.throws(() => verify(corrupt(file, (html) => html.replace(/<aside class="article-inline-story"[\s\S]*?<\/aside>/, ''))), /長い本文/);
  assert.throws(() => verify(corrupt(file, (html) => html.replace(/(<aside class="article-inline-story"[\s\S]*?href=")[^"]+/, `$1/articles/${id}.html`))), /自分自身/);
  assert.throws(() => verify(corrupt(file, (html) => html.replace(/(<aside class="article-inline-story"[\s\S]*?<\/aside>)/, '<blockquote>$1</blockquote>'))), /安全な境界/);
  const other = festivals.find(({ id }) => read(`festivals/${id}.html`).includes('festival-more-stories')).id;
  assert.throws(() => verify(corrupt(`festivals/${other}.html`, (html) => html.replace('>More stories<', '>Stories<'))), /More stories 見出し/);
  assert.throws(() => verify(corrupt(file, (html) => html.replace('strong class="article-story-title"', 'span class="article-story-title"'))), /題の分割・太字/);
  assert.throws(() => verify(corrupt(file, (html) => html.replace('Related story · ', 'Related story '))), /本文カードの札/);
  assert.throws(() => checkStyles(read('detail.css').replace('margin-top: 40px; }\n  .article-story-lead', 'margin-top: 16px; }\n  .article-story-lead')), /余白/);
  assert.throws(() => checkStyles(read('detail.css').replace('align-items: start; padding: 10px;', 'align-items: center; padding: 10px;')), /写真/);
  const nextTarget = linksTo(read(file).split('class="article-related-stories"')[1].split('</section>')[0], 'articles')[0];
  assert.throws(() => verify(corrupt(file, (html) => html.replace('<div class="article-body">', `<div class="article-body"><a href="/articles/${nextTarget}.html">既存</a>`))), /既存リンク/);
  const fixedToday = tokyoStoryDate(new Date('2026-12-26T15:00:00Z'));
  assert.equal(fixedToday, '2026-12-27');
  const event = (end) => ({ date: { end } });
  const timingFor = (category, events, article = {}) =>
    storyTiming({ id: 'fixture', category, ...article }, { events }, editions, fixedToday);
  assert.equal(timingFor('NEWS', [event('2026-12-26')]), 'ended');
  assert.equal(timingFor('NEWS', [event('2026-12-26'), event('2026-12-27')]), 'current');
  assert.equal(timingFor('NEWS', [event('2026-12-26'), event(undefined)]), 'unknown');
  assert.equal(timingFor('INTERVIEW', [event('2026-12-26')]), 'unknown');
  assert.equal(timingFor('REPORT', [event('2026-12-26')]), 'unknown');
  assert.equal(timingFor('GUIDE', [], { title: '2026年11月のフェス' }), 'ended');
  assert.equal(timingFor('GUIDE', [], { title: '2026年下半期のフェス' }), 'current');
  assert.equal(timingFor('NEWS', [], { title: 'MUTEK.JP 2026', festivalId: 'mutek' }), 'ended');
  assert.equal(timingFor('NEWS', [], { title: 'KYOTOPHONIE 2027', festivalId: 'kyotophonie' }), 'current');
  for (const category of ['FESTIVAL&RAVE', 'NEWS', 'GUIDE']) {
    assert.equal(timingFor(category, [], { date: '2026-09-29' }), 'unknown', `${category}: 公開から89日`);
    assert.equal(timingFor(category, [], { date: '2026-09-28' }), 'unknown', `${category}: 公開から90日`);
    assert.equal(timingFor(category, [], { date: '2026-09-27' }), 'ended', `${category}: 公開から91日`);
  }
  assert.equal(timingFor('NEWS', [], { date: '2026-09-27', publishedAt: '2026-09-28T00:00:00+09:00' }), 'unknown');
  assert.equal(timingFor('NEWS', [], { date: '2026-09-27', festivalId: 'no-edition' }), 'ended');
  assert.equal(timingFor('NEWS', [event('2026-12-27')], { date: '2026-09-27' }), 'current');
  for (const category of ['INTERVIEW', 'REPORT']) {
    assert.equal(timingFor(category, [], { date: '2026-09-27' }), 'unknown');
  }
  const fixtures = [
    { id: 'old', title: 'Old event', category: 'NEWS', date: '2026-09-27' },
    { id: 'upcoming', title: 'Upcoming event', category: 'NEWS', date: '2026-12-24' },
    { id: 'interview', title: 'Interview', category: 'INTERVIEW', date: '2026-12-23' },
    { id: 'report', title: 'Report', category: 'REPORT', date: '2026-12-22' },
  ];
  const fixtureEvidence = new Map(fixtures.map(({ id }) => [id, {
    festivalIds: new Set(), artistIds: new Set(), venueIds: new Set(),
  }]));
  const fixtureTiming = new Map([['old', timingFor('NEWS', [], fixtures[0])], ['upcoming', 'current']]);
  const fixtureMore = () => planFestivalStories([{ id: 'unrelated' }], fixtures, fixtureEvidence, new Map(),
    new Map(), fixtureTiming).get('unrelated').more.map(({ id }) => id);
  assert.deepEqual(fixtureMore(), ['upcoming', 'interview', 'report'], 'More stories は会期終了記事を後回し');
  const fallback = planStoryLinks(fixtures, fixtureEvidence, new Set(['upcoming']), new Map(), fixtureTiming);
  assert.deepEqual(fallback.get('upcoming').next.map(({ id }) => id), ['interview', 'report'],
    '候補が2本なら会期終了記事を足さない');
  assert.equal(fallback.get('upcoming').inline, null, '本文カードの候補が不足');
  fixtureEvidence.get('old').venueIds.add('shared');
  fixtureEvidence.get('upcoming').venueIds.add('shared');
  assert(storyRelationship(fixtures[0], fixtures[1], fixtureEvidence) > 0, '同じ会場の記事には関連性がある');
  const shared = planStoryLinks(fixtures, fixtureEvidence, new Set(['upcoming']), new Map(), fixtureTiming);
  assert.deepEqual(shared.get('upcoming'), fallback.get('upcoming'), '終了済みは同じ会場でも候補外');
  const geometry = { margin: 40, distance: 460, rule: 1, underline: 2, topAligned: true, singleBadge: true };
  checkGeometry(geometry, 390);
  assert.throws(() => checkGeometry({ ...geometry, distance: 461 }, 390), /上限460px/);
  const endedTarget = articles.find(({ id }) => timing.get(id) === 'ended' && id !== nextTarget && id !== articles[0].id);
  const unrelated = articles.find(({ id }) => id !== endedTarget.id);
  const unrelatedFile = `articles/${unrelated.id}.html`;
  assert.throws(() => verify(corrupt(unrelatedFile, (html) => html.replace(
    /(<div class="article-next-list">[\s\S]*?href=")\/articles\/[^"]+/,
    `$1/articles/${endedTarget.id}.html`,
  ))), /Read next に会期終了記事/);
  const endedFestival = festivals.find(({ id }) => !activeEditions.get(id)?.length);
  assert.throws(() => verify(corrupt(file, (html) => html.replace(
    /(<div class="related-festivals-track">[\s\S]*?href=")\/festivals\/[^"]+/,
    `$1/festivals/${endedFestival.id}.html`,
  ))), /記事下に終了済み/);
  console.log('story links: 表示・選定の破壊検査と会期境界の固定日付検査が成功');
}
console.log(`story links: 日英各 ${articles.length} 記事・${festivals.length} フェス ${JSON.stringify(stats)}`);

if (process.argv.includes('--browser')) await checkBrowser();
