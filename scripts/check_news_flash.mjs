#!/usr/bin/env node
/* Regression fixture for the NEWS flash display rules shared by TOP, NEWS, and detail generation. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import vm from 'node:vm';
import { isArticleLive } from './article-visibility.mjs';
import { planFestivalStories, planStoryLinks, storyEvidence } from './lib/story-links.mjs';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const top = fs.readFileSync('LP/top-phase2.js', 'utf8');
const news = fs.readFileSync('LP/news-phase3.js', 'utf8');
const detail = fs.readFileSync('scripts/build-detail-pages.mjs', 'utf8');
const entityLinks = fs.readFileSync('scripts/lib/article-entity-links.mjs', 'utf8');
const index = fs.readFileSync('LP/index.html', 'utf8');
const enIndex = fs.readFileSync('LP/en/index.html', 'utf8');

const fixture = [
  { id: 'news-old', category: 'news', date: '2026-11-20', festivalId: 'f1' },
  { id: 'story-new', category: 'STORY', date: '2026-11-25' },
  { id: 'news-new', category: 'NEWS', date: '2026-11-26', festivalId: 'f1' },
  { id: 'guide', category: 'GUIDE', date: '2026-11-24' },
];
const isNews = (article) => String(article.category || '').toUpperCase() === 'NEWS';
const sorted = fixture.slice().sort((a, b) => b.date.localeCompare(a.date));
assert.deepEqual(sorted.filter((article) => !isNews(article)).map((article) => article.id), ['story-new', 'guide']);
assert.deepEqual(sorted.filter(isNews).slice(0, 5).map((article) => article.id), ['news-new', 'news-old']);
assert.equal(sorted.length, 4, 'ALL count must include NEWS');
assert.equal(sorted.filter(isNews).length, 2, 'NEWS tab must retain every NEWS article');
assert.equal(sorted.filter(isNews).slice(0, 5).length <= 5, true, 'TOP NEWS must be capped at five');
assert.equal([].filter(isNews).length, 0, 'empty NEWS fixture must hide the section');

// 主役の30日ルールと、日英で描画した記事の選出を確認する。
assert.match(top, /var LEAD_FEATURED_MAX_DAYS = 30;/);
assert.match(top, /if \(featured && age !== null && age <= LEAD_FEATURED_MAX_DAYS\) return featured;\s*return list\[0\] \|\| null;/);
assert.match(top, /var lead = pickLead\(articles, today\);/);
assert.match(top, /var today = tjMagTodayJst\(\);/);
// 2026-12 読みやすさ改修 ユニット4で書き方が変わった。前は filteredArticles の中の
// `state.category === 'ALL' ? true : …` を見ていた。種類の件数を数える所でも同じ判定を使うため
// matchesCategory に切り出した。見ている事（「すべて」は NEWS を含む全部・NEWS を除かない）は同じ。
assert.match(news, /const matchesCategory = \(article, category = state\.category\) => category === 'ALL' \|\| String\(article\.category \|\| ''\)\.toUpperCase\(\) === category;/);
assert.match(news, /\.filter\(\(article\) => matchesCategory\(article\) && matchesTag\(article\)\)/);
assert.doesNotMatch(news, /matchesRegion|regionsOf|state\.region/, '廃止した地域の絞り込みを呼ばない');
assert.doesNotMatch(news, /isNews\(|nonNews/, 'NEWS 一覧の「すべて」で NEWS を除いてはいけない');
assert.match(top, /var stories = articles\.filter\(function \(a\) \{ return !shownIds\.has\(a\.id\); \}\)/);
assert.doesNotMatch(index, /id="top2-news"/);
assert.doesNotMatch(enIndex, /id="top2-news"/);
for (const home of [index, enIndex]) {
  assert.match(home, /id="top2-feature"[\s\S]*id="top2-featured"[\s\S]*id="top2-stories"[\s\S]*id="top2-upcoming"[\s\S]*id="top2-sponsor"[\s\S]*id="top2-people"[\s\S]*TJ_TOP_TOUR:START[\s\S]*data-tj-newsletter/);
}
function checkRelatedStoryVisibility() {
  const now = new Date('2026-12-28T12:00:00+09:00');
  const pubFests = [{ id: 'linked' }, { id: 'unlinked' }];
  const ARTICLES = [
    { id: 'live-news', date: '2026-12-28', status: 'published' },
    { id: 'live-legacy', date: '2026-12-23' },
    { id: 'live-scheduled', date: '2026-12-22', status: 'scheduled', publishAt: '2026-12-28T12:00+09:00' },
    { id: 'live-story', date: '2026-12-21', status: 'published' },
    { id: 'draft', date: '2026-12-27', status: 'draft' },
    { id: 'future', date: '2026-12-27', status: 'scheduled', publishAt: '2026-12-29' },
  ].map((article) => ({ category: 'NEWS', festivalId: 'linked', ...article }));

  // Run the generator's selection and planner calls in memory, without invoking the build.
  const declarations = ['valid', 'pubArticles', 'storyPlans', 'festivalStoryPlans'].map((name) => {
    const statement = detail.match(new RegExp(`^  const ${name} = .*;$`, 'm'));
    assert.ok(statement, `generator declaration missing: ${name}`);
    return statement[0];
  });
  const run = (visibility) => {
    const [valid, published, storyPlans, festivalPlans] = declarations;
    const sections = vm.runInNewContext(`
      ${valid}
      ${published}
      const evidence = new Map(pubArticles.map((item) => [item.id, storyEvidence(item, pubFests, [], [])]));
      const inlineIds = new Set(pubArticles.map(({ id }) => id));
      ${storyPlans}
      ${festivalPlans}
      ;({
        'Read next': [...storyPlans.values()].flatMap(({ next }) => next),
        '本文カード': [...storyPlans.values()].map(({ inline }) => inline).filter(Boolean),
        'Stories': festivalStoryPlans.get('linked').stories,
        'More stories': festivalStoryPlans.get('unlinked').more,
      })
    `, {
      ARTICLES, now, pubFests, isArticleLive: visibility, storyEvidence, planStoryLinks, planFestivalStories,
      bodyLinks: new Map(), timing: new Map(), editionsByFestival: new Map(), lineupsByEdition: new Map(),
    });
    return Object.entries(sections).map(([name, cards]) => [name, Array.from(cards, ({ id }) => id)]);
  };
  const liveIds = ARTICLES.slice(0, 4).map(({ id }) => id);
  const verify = (name, ids) => {
    for (const id of ids) assert.ok(liveIds.includes(id), `${name}: 非公開記事 ${id}`);
    assert.ok(ids.includes('live-news'), `${name}: 公開中の NEWS が無い`);
  };
  for (const [name, ids] of run(isArticleLive)) verify(name, ids);
  for (const blocked of ['draft', 'future']) {
    const mutant = (article, at) => article.id === blocked || isArticleLive(article, at);
    const sections = run(mutant);
    for (const [name, ids] of sections) {
      assert.throws(() => verify(name, ids), { message: `${name}: 非公開記事 ${blocked}` });
    }
  }
}
checkRelatedStoryVisibility();
assert.doesNotMatch(detail, /publishedArticles[\s\S]*!isNewsArticle\(item\)/);
assert.match(detail, /const related = \(articles \|\| \[\]\)\.filter\(\(a\) => a\.festivalId === f\.id && isArticleLive\(a\)\);/);
assert.match(detail, /const artistArticles = prioritizeEntityArticles\(articles, a\.id, 'artistIds', \(article\) => articleMatchesArtist\(article, a, \{[\s\S]*?\}\), 3, \{ includeNews: true \}\);/);
assert.match(detail, /const venueArticles = prioritizeEntityArticles\(articles, v\.id, 'venueIds', \(article\) => \{\n    if \(!article \|\| !venueNameForMatch\)[\s\S]*?\}, 3, \{ includeNews: true \}\);/);
assert.match(entityLinks, /String\(article\.category \|\| ''\)\.toUpperCase\(\) !== 'NEWS'/);
assert.match(entityLinks, /includeNews \|\| String\(article\.category \|\| ''\)\.toUpperCase\(\) !== 'NEWS'/);

function chromePath() {
  for (const p of [
    process.env.CHROME,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    'google-chrome', 'chromium', 'chromium-browser',
  ].filter(Boolean)) {
    try { execFileSync(p, ['--version'], { stdio: 'ignore' }); return p; } catch {}
  }
  throw new Error('Chrome/Chromium が見つかりません');
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

async function cdp(ws, method, params = {}) {
  const id = ++cdp.nextId;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => {
    const onMessage = (event) => {
      const message = JSON.parse(event.data);
      if (message.id !== id) return;
      ws.removeEventListener('message', onMessage);
      if (message.error) reject(new Error(JSON.stringify(message.error)));
      else resolve(message.result);
    };
    ws.addEventListener('message', onMessage);
  });
}
cdp.nextId = 0;

async function checkMobileNewsLayout() {
  const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
  const port = await freePort();
  const http = spawn(process.execPath, ['-e', `require('http').createServer((q,r)=>{const u=(q.url||'/').split('?')[0].replace(/^\\/+/, '')||'index.html'; require('fs').createReadStream(require('path').join(${JSON.stringify(root + '/LP')},u)).on('error',()=>{r.statusCode=404;r.end()}).pipe(r)}).listen(${port},'127.0.0.1')`], { stdio: 'ignore' });
  const debugPort = await freePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'tj-news-flash-'));
  const chrome = spawn(chromePath(), [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--no-first-run', '--disable-extensions',
    `--user-data-dir=${profile}`, `--remote-debugging-port=${debugPort}`, 'about:blank',
  ], { stdio: 'ignore' });

  try {
    let target;
    // Chrome の立ち上がりは preflight で他の検査と重なると 5 秒を超える事がある（2026-12-18 --fast 1回目で実測）。
    // 待つ時間だけを 15 秒に延ばす。確かめる中身は変えない。
    for (let i = 0; i < 150 && !target; i++) {
      await delay(100);
      try { target = (await (await fetch(`http://127.0.0.1:${debugPort}/json`)).json()).find((item) => item.type === 'page'); } catch {}
    }
    if (!target) throw new Error('Chrome DevTools のページに接続できません');
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.addEventListener('open', resolve); ws.addEventListener('error', reject); });
    await cdp(ws, 'Page.enable');
    await cdp(ws, 'Runtime.enable');
    await cdp(ws, 'Page.addScriptToEvaluateOnNewDocument', { source: "try { sessionStorage.setItem('tj-intro', '1'); } catch (e) {}" });
    await cdp(ws, 'Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
    await cdp(ws, 'Emulation.setTouchEmulationEnabled', { enabled: true });
    await cdp(ws, 'Page.navigate', { url: `http://127.0.0.1:${port}/index.html?news-layout-check=1` });

    const end = Date.now() + 15000;
    let result;
    while (Date.now() < end) {
      const out = await cdp(ws, 'Runtime.evaluate', {
        // 2026-12 読みやすさ改修で仕様変更。前は隠れた NEWS 欄（#top2-news）の行の幅を見ていた。
        // NEWS は「新着5本」の縦の行に入るので、その行（携帯は写真 88px ＋ 題）の題の幅と横はみ出しを見る。
        expression: `(() => {
          const rows = [...document.querySelectorAll('#top2-feature-rows .top2-feature-row')];
          const titles = rows.map((row) => row.querySelector('h3'));
          return {
            ready: document.readyState,
            newsCount: rows.length,
            newsRows: rows.filter((row) => /^News\\b/.test(row.querySelector('.top2-label')?.textContent.trim() || '')).length,
            widths: titles.map((title) => Math.round(title.getBoundingClientRect().width)),
            scrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth,
          };
        })()`,
        returnByValue: true,
      });
      result = out.result?.value;
      if (result?.ready !== 'loading' && result?.newsCount > 0) break;
      await delay(100);
    }
    assert.equal(result?.newsCount, 5, `expected 5 latest rows, got ${JSON.stringify(result)}`);
    assert.ok(result.widths.every((width) => width >= 240), `latest row title is too narrow: ${JSON.stringify(result)}`);
    assert.ok(result.scrollWidth <= result.innerWidth, `horizontal overflow: ${JSON.stringify(result)}`);
    await cdp(ws, 'Runtime.evaluate', {
      expression: "document.querySelector('#top2-cats').scrollIntoView({block:'center', behavior:'instant'})",
    });
    const tabs = (await cdp(ws, 'Runtime.evaluate', {
      expression: `(() => {
        const list = document.querySelector('#top2-cats');
        const links = [...list.querySelectorAll('li > a')];
        const boxes = links.map((link) => link.getBoundingClientRect());
        const style = getComputedStyle(list);
        const rect = list.getBoundingClientRect();
        return {
          count: links.length,
          rows: new Set(boxes.map((box) => box.top)).size,
          heights: boxes.map((box) => box.height),
          noWrap: links.every((link) => getComputedStyle(link).whiteSpace === 'nowrap'),
          coarse: matchMedia('(pointer: coarse)').matches,
          overflowX: style.overflowX,
          overflowY: style.overflowY,
          horizontalRange: list.scrollWidth - list.clientWidth,
          verticalRange: list.scrollHeight - list.clientHeight,
          pageOverflow: document.documentElement.scrollWidth - 390,
          right: rect.right,
          y: Math.round(rect.top + rect.height / 2),
        };
      })()`,
      returnByValue: true,
    })).result.value;
    assert.ok(tabs.count > 1 && tabs.rows === 1 && tabs.noWrap, JSON.stringify(tabs));
    assert.ok(tabs.coarse && tabs.heights.every((height) => height >= 44), JSON.stringify(tabs));
    assert.equal(tabs.overflowX, 'auto');
    assert.equal(tabs.overflowY, 'hidden');
    assert.ok(tabs.horizontalRange > 0, JSON.stringify(tabs));
    assert.equal(tabs.verticalRange, 0);
    assert.equal(tabs.pageOverflow, 0);
    assert.equal(tabs.right, 390);

    await cdp(ws, 'Input.synthesizeScrollGesture', {
      x: 300, y: tabs.y, xDistance: -220, yDistance: 0, gestureSourceType: 'touch',
    });
    const swipe = (await cdp(ws, 'Runtime.evaluate', {
      expression: "document.querySelector('#top2-cats').scrollLeft",
      returnByValue: true,
    })).result.value;
    assert.ok(swipe > 0, 'swipe must scroll the Stories tabs');
    console.log(`TOP Stories mobile tabs: ok (390px, 1 row, height=${Math.min(...tabs.heights)}px, swipe=${swipe}px, page overflow=0)`);
    console.log(`NEWS flash mobile layout (TOP latest rows): ok (${result.newsCount} rows, NEWS=${result.newsRows}, widths=${result.widths.join(',')}, scrollWidth=${result.scrollWidth}/${result.innerWidth})`);
  } finally {
    http.kill('SIGTERM');
    if (chrome.exitCode === null && chrome.signalCode === null) {
      await new Promise((resolve) => { chrome.once('exit', resolve); chrome.kill('SIGTERM'); });
    }
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

async function checkNewsMorePlacesBrowser() {
  const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
  const port = await freePort();
  const http = spawn(process.execPath, ['-e', `require('http').createServer((q,r)=>{const u=(q.url||'/').split('?')[0].replace(/^\\/+/, '')||'index.html'; require('fs').createReadStream(require('path').join(${JSON.stringify(root + '/LP')},u)).on('error',()=>{r.statusCode=404;r.end()}).pipe(r)}).listen(${port},'127.0.0.1')`], { stdio: 'ignore' });
  const debugPort = await freePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'tj-news-flash-'));
  const chrome = spawn(chromePath(), [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--no-first-run', '--disable-extensions',
    `--user-data-dir=${profile}`, `--remote-debugging-port=${debugPort}`, 'about:blank',
  ], { stdio: 'ignore' });

  try {
    let target;
    // Chrome の立ち上がりは preflight で他の検査と重なると 5 秒を超える事がある（2026-12-18 --fast 1回目で実測）。
    // 待つ時間だけを 15 秒に延ばす。確かめる中身は変えない。
    for (let i = 0; i < 150 && !target; i++) {
      await delay(100);
      try { target = (await (await fetch(`http://127.0.0.1:${debugPort}/json`)).json()).find((item) => item.type === 'page'); } catch {}
    }
    if (!target) throw new Error('Chrome DevTools のページに接続できません');
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.addEventListener('open', resolve); ws.addEventListener('error', reject); });
    await cdp(ws, 'Page.enable');
    await cdp(ws, 'Runtime.enable');

    const evaluate = async (expression) => {
      const out = await cdp(ws, 'Runtime.evaluate', { expression, returnByValue: true });
      if (out.exceptionDetails) throw new Error(out.exceptionDetails.exception?.description || out.exceptionDetails.text);
      return out.result?.value;
    };
    const navigateAndWait = async (url, expression) => {
      await cdp(ws, 'Page.navigate', { url });
      const end = Date.now() + 15000;
      let result;
      while (Date.now() < end) {
        result = await evaluate(`location.href === ${JSON.stringify(url)} && document.readyState === 'complete' ? (${expression}) : null`);
        if (result) return result;
        await delay(100);
      }
      return result;
    };

    const newsResult = await navigateAndWait(`http://127.0.0.1:${port}/news.html?news-more-places=1`, `(() => {
      const live = (typeof ARTICLES !== 'undefined' ? ARTICLES : []).filter((a) => String(a?.status || '').toLowerCase() !== 'draft');
      const publishedNews = live.filter((a) => String(a?.category || '').toUpperCase() === 'NEWS').length;
      // 2026-12 読みやすさ改修 ユニット4で仕様変更。前はカードの札の英字「NEWS ·」を数えていた。
      // 仕様変更: 編集部の決定（2026-12-23）で日本語ページの札も英語だけ。日英とも「News ·」を数える。
      const listedNews = [...document.querySelectorAll('.news-card .news-meta')]
        .filter((el) => /^News\\s*[··]/.test(el.textContent.trim())).length;
      return { ready: document.readyState, publishedNews, listedNews };
    })()`);
    if (newsResult.publishedNews > 0) {
      assert.ok(newsResult.listedNews > 0, `NEWS hub ALL omitted NEWS: ${JSON.stringify(newsResult)}`);
    }
    assert.ok(newsResult.publishedNews > 0, `NEWS hub fixture has no published NEWS: ${JSON.stringify(newsResult)}`);

    // 2026-12 読みやすさ改修で仕様変更（上の注記）。TOP は「主役1本＋新着5本」に NEWS も入り、
    // 読み物のカードは主役と新着に出した記事と重ならない事を、実際に描いた DOM で確かめる。
    const readStoryTabs = `(prefix) => {
      const articles = ARTICLES.filter((a) => a && a.id && String(a.status || '').toLowerCase() !== 'draft');
      const href = prefix + '/news.html';
      const expected = [{ href, name: 'All', count: articles.length }];
      for (const category of window.TJ_TAXONOMY.categories) {
        const count = articles.filter((a) => String(a.category || '').toUpperCase() === category.value).length;
        if (count) expected.push({ href: href + '?category=' + encodeURIComponent(category.value), name: category.en, count });
      }
      const links = [...document.querySelectorAll('#top2-cats > li > a.top2-cat')];
      const actual = links.map((a) => {
        const label = a.cloneNode(true);
        const count = label.querySelector('.top2-cat-count');
        const value = Number(count?.textContent);
        count?.remove();
        return { href: a.getAttribute('href'), name: label.textContent.trim(), count: value };
      });
      const colors = links.map((a) => getComputedStyle(a).color);
      return { expected, actual, colors };
    }`;
    function assertStoryTabColors({ actual, colors }, lang) {
      const red = 'rgb(255, 45, 45)';
      assert.equal(colors[0], red, `${lang} Stories All tab must be red`);
      actual.slice(1).forEach(({ name }, index) => {
        assert.notEqual(colors[index + 1], red, `${lang} Stories ${name} tab must not be red`);
      });
    }
    const inspectTop = (prefix) => `(() => {
      const articles = ARTICLES.filter((a) => a && a.id && String(a.status || '').toLowerCase() !== 'draft')
        .map((a) => {
          if (!a.publishAt) return a;
          const raw = a.publishAt.trim();
          const date = raw.length === 10 ? raw : new Date(Date.parse(
            /(?:Z|[+-]\\d{2}:?\\d{2})$/.test(raw) ? raw : raw + '+09:00'
          ) + 9 * 3600000).toISOString().slice(0, 10);
          return {...a, date};
        }).sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
      const pinned = articles.filter((a) => String(a.featured).toLowerCase() === 'true');
      const age = pinned.length ? (Date.parse(tjMagTodayJst()) - Date.parse(pinned[0].date)) / 86400000 : Infinity;
      const lead = age <= 30 ? pinned[0] : articles[0];
      const selected = new Set([lead]);
      const take = (items, limit) => items.filter((a) => !selected.has(a)).slice(0, limit).map((a) => {
        selected.add(a);
        return a;
      });
      const features = take(pinned.filter((a) => String(a.category).toUpperCase() !== 'NEWS'), 2);
      features.push(...take(articles.filter((a) => String(a.category).toUpperCase() === 'GUIDE'), 2 - features.length));
      const latest = take(articles, 5);
      const stories = take(articles, 6);
      const prefix = ${JSON.stringify(prefix)};
      const hrefs = (selector) => [...document.querySelectorAll(selector)].map((a) => a.getAttribute('href'));
      const articleLinks = (items) => items.map((a) => prefix + '/articles/' + encodeURIComponent(a.id) + '.html');
      return {
        actual: ['#top2-feature-lead a', '#top2-featured-grid a', '#top2-feature-rows a', '#top2-story-grid a'].map(hrefs),
        expected: [[lead], features, latest, stories].map(articleLinks),
        featureAll: hrefs('#top2-featured .top2-head a')[0],
        newsInLatest: latest.filter((a) => String(a.category || '').toUpperCase() === 'NEWS').length,
        newsRows: [...document.querySelectorAll('#top2-feature-rows .top2-label')]
          .filter((label) => /^News\\b/.test(label.textContent.trim())).length,
        tabs: (${readStoryTabs})(prefix), cats: hrefs('#top2-cats a'),
        stories: stories.length,
      };
    })()`;
    const topResult = await navigateAndWait(`http://127.0.0.1:${port}/index.html?news-more-places=1`, inspectTop(''));
    const enTopResult = await navigateAndWait(`http://127.0.0.1:${port}/en/index.html?news-more-places=1`, inspectTop('/en'));
    for (const [prefix, result] of [['', topResult], ['/en', enTopResult]]) {
      assert.deepEqual(result.actual, result.expected, `${prefix} TOP article selection`);
      assert.deepEqual(result.actual.map((links) => links.length), [1, 2, 5, 6], `${prefix} TOP article counts`);
      assert.equal(new Set(result.actual.flat()).size, 14, `${prefix} TOP article duplication`);
      assert.equal(result.newsRows, result.newsInLatest, `${prefix} TOP latest NEWS labels`);
      assert.equal(result.featureAll, prefix + '/news.html');
    }
    assert.deepEqual(topResult.tabs.actual, topResult.tabs.expected, 'JA Stories tab order, labels and counts');
    assertStoryTabColors(topResult.tabs, 'JA');
    assert.ok(topResult.cats.includes('/news.html?category=NEWS'), 'JA TOP NEWS entry missing');
    assert.ok(topResult.cats.includes('/news.html?category=FESTIVAL%26RAVE'), 'JA TOP encoded Festival & Rave entry missing');
    assert.ok(enTopResult.cats.includes('/en/news.html?category=NEWS'), `EN TOP category entry for NEWS missing: ${JSON.stringify(enTopResult.cats)}`);
    assert.ok(enTopResult.cats.includes('/en/news.html?category=FESTIVAL%26RAVE'), `EN TOP category entry must encode & as %26: ${JSON.stringify(enTopResult.cats)}`);
    assert.deepEqual(enTopResult.tabs.actual, enTopResult.tabs.expected, 'EN Stories tab order, labels and counts');
    assertStoryTabColors(enTopResult.tabs, 'EN');
    console.log(`NEWS more places browser check: ok (hub=${newsResult.listedNews}, TOP latest NEWS=${topResult.newsInLatest}, stories=${topResult.stories}, overlap=0, EN TOP cats=${enTopResult.cats.length})`);
  } finally {
    http.kill('SIGTERM');
    if (chrome.exitCode === null && chrome.signalCode === null) {
      await new Promise((resolve) => { chrome.once('exit', resolve); chrome.kill('SIGTERM'); });
    }
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

console.log('NEWS flash regression fixture: ok');
await checkMobileNewsLayout();
await checkNewsMorePlacesBrowser();
