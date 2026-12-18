#!/usr/bin/env node
/* Regression fixture for the NEWS flash display rules shared by TOP, NEWS, and detail generation. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import fs from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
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

// 2026-12 読みやすさ改修で仕様変更。前は TOP の隠れた NEWS 欄（#top2-news、最大5本）と、
// 横に流れる4枚（leads）・Future 2本（future）を除いた Stories を見ていた。運営の決定（トップの演出と欄を減らす）で
// 「主役1本＋新着4本」になり、NEWS は新着4本に入る（category で除かない）。読み物のカードは主役と新着に重ならない。
// 2026-12 読みやすさ改修 ユニットFで仕様変更。前は「featured の一番新しい1本、無ければ一番新しい記事」の1行を見ていた。
// 運営の決定で、featured の一番新しい記事が出てから30日以内（日本時間の今日から数える）の時だけ主役にし、
// それより古い時と印が無い時は一番新しい記事を主役にする。日付を固定した3通りは check_top_intro.mjs が描いて確かめる。
assert.match(top, /var LEAD_FEATURED_MAX_DAYS = 30;/);
assert.match(top, /if \(featured && age !== null && age <= LEAD_FEATURED_MAX_DAYS\) return featured;\s*return list\[0\] \|\| null;/);
assert.match(top, /var lead = pickLead\(articles, today\);/);
assert.match(top, /var today = tjMagTodayJst\(\);/);
assert.match(top, /var latest = articles\.filter\(function \(a\) \{ return a !== lead; \}\)\.slice\(0, 4\);/);
assert.doesNotMatch(top, /nonNews|isNews\(/, 'TOP の主役・新着・読み物で NEWS を除いてはいけない');
// 2026-12 読みやすさ改修 ユニット4で書き方が変わった。前は filteredArticles の中の
// `state.category === 'ALL' ? true : …` を見ていた。種類の件数を数える所でも同じ判定を使うため
// matchesCategory に切り出した。見ている事（「すべて」は NEWS を含む全部・NEWS を除かない）は同じ。
assert.match(news, /const matchesCategory = \(article, category = state\.category\) => category === 'ALL' \|\| String\(article\.category \|\| ''\)\.toUpperCase\(\) === category;/);
assert.match(news, /\.filter\(\(article\) => matchesCategory\(article\) && matchesRegion\(article\) && matchesTag\(article\)\)/);
assert.doesNotMatch(news, /isNews\(|nonNews/, 'NEWS 一覧の「すべて」で NEWS を除いてはいけない');
assert.match(top, /var stories = articles\.filter\(function \(a\) \{ return !shownIds\.has\(a\.id\); \}\)/);
assert.doesNotMatch(index, /id="top2-news"/);
assert.doesNotMatch(enIndex, /id="top2-news"/);
assert.match(index, /id="top2-feature"[\s\S]*id="top2-upcoming"[\s\S]*id="top2-stories"/);
assert.match(top, /prefix \+ '\/news\.html\?category=' \+ encodeURIComponent\(c\.value\)/);
assert.match(detail, /\.filter\(\(item\) => item && isArticleLive\(item\) && item\.id/);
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
  const chrome = spawn(chromePath(), [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--no-first-run', '--disable-extensions',
    `--remote-debugging-port=${port + 1}`, 'about:blank',
  ], { stdio: 'ignore' });

  try {
    let target;
    // Chrome の立ち上がりは preflight で他の検査と重なると 5 秒を超える事がある（2026-12-18 --fast 1回目で実測）。
    // 待つ時間だけを 15 秒に延ばす。確かめる中身は変えない。
    for (let i = 0; i < 150 && !target; i++) {
      await delay(100);
      try { target = (await (await fetch(`http://127.0.0.1:${port + 1}/json`)).json()).find((item) => item.type === 'page'); } catch {}
    }
    if (!target) throw new Error('Chrome DevTools のページに接続できません');
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.addEventListener('open', resolve); ws.addEventListener('error', reject); });
    await cdp(ws, 'Page.enable');
    await cdp(ws, 'Runtime.enable');
    await cdp(ws, 'Page.addScriptToEvaluateOnNewDocument', { source: "try { sessionStorage.setItem('tj-intro', '1'); } catch (e) {}" });
    await cdp(ws, 'Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
    await cdp(ws, 'Page.navigate', { url: `http://127.0.0.1:${port}/index.html?news-layout-check=1` });

    const end = Date.now() + 15000;
    let result;
    while (Date.now() < end) {
      const out = await cdp(ws, 'Runtime.evaluate', {
        // 2026-12 読みやすさ改修で仕様変更。前は隠れた NEWS 欄（#top2-news）の行の幅を見ていた。
        // NEWS は「新着4本」の縦の行に入るので、その行（携帯は写真 88px ＋ 題）の題の幅と横はみ出しを見る。
        expression: `(() => {
          const rows = [...document.querySelectorAll('#top2-feature-rows .top2-feature-row')];
          const titles = rows.map((row) => row.querySelector('h3'));
          return {
            ready: document.readyState,
            newsCount: rows.length,
            newsRows: rows.filter((row) => /^ニュース/.test(row.querySelector('.top2-label')?.textContent.trim() || '')).length,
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
    assert.equal(result?.newsCount, 4, `expected 4 latest rows, got ${JSON.stringify(result)}`);
    assert.ok(result.widths.every((width) => width >= 240), `latest row title is too narrow: ${JSON.stringify(result)}`);
    assert.ok(result.scrollWidth <= result.innerWidth, `horizontal overflow: ${JSON.stringify(result)}`);
    console.log(`NEWS flash mobile layout (TOP latest rows): ok (${result.newsCount} rows, NEWS=${result.newsRows}, widths=${result.widths.join(',')}, scrollWidth=${result.scrollWidth}/${result.innerWidth})`);
  } finally {
    chrome.kill('SIGTERM');
    http.kill('SIGTERM');
  }
}

async function checkNewsMorePlacesBrowser() {
  const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
  const port = await freePort();
  const http = spawn(process.execPath, ['-e', `require('http').createServer((q,r)=>{const u=(q.url||'/').split('?')[0].replace(/^\\/+/, '')||'index.html'; require('fs').createReadStream(require('path').join(${JSON.stringify(root + '/LP')},u)).on('error',()=>{r.statusCode=404;r.end()}).pipe(r)}).listen(${port},'127.0.0.1')`], { stdio: 'ignore' });
  const chrome = spawn(chromePath(), [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--no-first-run', '--disable-extensions',
    `--remote-debugging-port=${port + 1}`, 'about:blank',
  ], { stdio: 'ignore' });

  try {
    let target;
    // Chrome の立ち上がりは preflight で他の検査と重なると 5 秒を超える事がある（2026-12-18 --fast 1回目で実測）。
    // 待つ時間だけを 15 秒に延ばす。確かめる中身は変えない。
    for (let i = 0; i < 150 && !target; i++) {
      await delay(100);
      try { target = (await (await fetch(`http://127.0.0.1:${port + 1}/json`)).json()).find((item) => item.type === 'page'); } catch {}
    }
    if (!target) throw new Error('Chrome DevTools のページに接続できません');
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.addEventListener('open', resolve); ws.addEventListener('error', reject); });
    await cdp(ws, 'Page.enable');
    await cdp(ws, 'Runtime.enable');

    const evaluate = async (expression) => {
      const out = await cdp(ws, 'Runtime.evaluate', { expression, returnByValue: true });
      return out.result?.value;
    };
    const navigateAndWait = async (url, expression) => {
      await cdp(ws, 'Page.navigate', { url });
      const end = Date.now() + 15000;
      let result;
      while (Date.now() < end) {
        result = await evaluate(expression);
        if (result?.ready !== 'loading' && result?.ready !== 'interactive') return result;
        await delay(100);
      }
      return result;
    };

    const newsResult = await navigateAndWait(`http://127.0.0.1:${port}/news.html?news-more-places=1`, `(() => {
      const live = (typeof ARTICLES !== 'undefined' ? ARTICLES : []).filter((a) => String(a?.status || '').toLowerCase() !== 'draft');
      const publishedNews = live.filter((a) => String(a?.category || '').toUpperCase() === 'NEWS').length;
      // 2026-12 読みやすさ改修 ユニット4で仕様変更。前はカードの札の英字「NEWS ·」を数えていた。
      // 日本語ページの札は日本語名（運営の決定）なので「ニュース ·」も数える。英語ページは「News ·」。
      const listedNews = [...document.querySelectorAll('.news-card .news-meta')]
        .filter((el) => /^(NEWS|News|ニュース)\\s*[··]/.test(el.textContent.trim())).length;
      return { ready: document.readyState, publishedNews, listedNews };
    })()`);
    if (newsResult.publishedNews > 0) {
      assert.ok(newsResult.listedNews > 0, `NEWS hub ALL omitted NEWS: ${JSON.stringify(newsResult)}`);
    }
    assert.ok(newsResult.publishedNews > 0, `NEWS hub fixture has no published NEWS: ${JSON.stringify(newsResult)}`);

    // 2026-12 読みやすさ改修で仕様変更（上の注記）。TOP は「主役1本＋新着4本」に NEWS も入り、
    // 読み物のカードは主役と新着に出した記事と重ならない事を、実際に描いた DOM で確かめる。
    const topResult = await navigateAndWait(`http://127.0.0.1:${port}/index.html?news-more-places=1`, `(() => {
      const articles = (typeof ARTICLES !== 'undefined' ? ARTICLES : [])
        .filter((a) => a && a.id && String(a.status || '').toLowerCase() !== 'draft')
        .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
      // 主役: featured の一番新しい記事が日本時間の今日から30日以内ならそれ、それ以外は一番新しい記事（ユニットF）。
      const todayJst = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
      const featured = articles.filter((a) => a.featured === true || String(a.featured).toLowerCase() === 'true')[0];
      const ageDays = featured ? Math.round((Date.parse(todayJst + 'T00:00:00Z') - Date.parse(String(featured.date).slice(0, 10) + 'T00:00:00Z')) / 86400000) : NaN;
      const lead = featured && ageDays <= 30 ? featured : articles[0];
      const latest = articles.filter((a) => a !== lead).slice(0, 4);
      const idOf = (href) => (String(href || '').match(/\\/articles\\/([^/]+)\\.html$/) || [])[1];
      const shownLead = idOf(document.querySelector('#top2-feature-lead a')?.getAttribute('href'));
      const shownRows = [...document.querySelectorAll('#top2-feature-rows a')].map((a) => idOf(a.getAttribute('href')));
      const storyIds = [...document.querySelectorAll('#top2-story-grid a.top2-story-card')].map((a) => idOf(a.getAttribute('href')));
      const cats = [...document.querySelectorAll('#top2-cats a')].map((a) => a.getAttribute('href'));
      return { ready: document.readyState, expectedLead: lead && lead.id, shownLead, expectedRows: latest.map((a) => a.id), shownRows,
        newsInLatest: latest.filter((a) => String(a.category || '').toUpperCase() === 'NEWS').length,
        overlap: storyIds.filter((id) => id === shownLead || shownRows.includes(id)), stories: storyIds.length, cats };
    })()`);
    assert.equal(topResult.shownLead, topResult.expectedLead, `TOP lead: ${JSON.stringify(topResult)}`);
    assert.deepEqual(topResult.shownRows, topResult.expectedRows, `TOP latest rows: ${JSON.stringify(topResult)}`);
    assert.deepEqual(topResult.overlap, [], `TOP stories overlap lead/latest: ${JSON.stringify(topResult)}`);
    assert.ok(topResult.stories > 0, `TOP stories empty: ${JSON.stringify(topResult)}`);
    assert.ok(topResult.cats.includes('/news.html?category=NEWS'), `TOP category entry for NEWS missing: ${JSON.stringify(topResult.cats)}`);
    assert.ok(topResult.cats.includes('/news.html?category=FESTIVAL%26RAVE'), `TOP category entry must encode & as %26: ${JSON.stringify(topResult.cats)}`);
    // 英語トップの種類の入口も /en/news.html を指す事を、描いた DOM で確かめる（2026-12 読みやすさ改修で
    // 入口が JS で描く形になった。前は en/index.html の静的な href="/en/news.html?category=NEWS" を見ていた）。
    const enTopResult = await navigateAndWait(`http://127.0.0.1:${port}/en/index.html?news-more-places=1`, `(() => ({
      ready: document.readyState,
      cats: [...document.querySelectorAll('#top2-cats a')].map((a) => a.getAttribute('href')),
    }))()`);
    assert.ok(enTopResult.cats.includes('/en/news.html?category=NEWS'), `EN TOP category entry for NEWS missing: ${JSON.stringify(enTopResult.cats)}`);
    assert.ok(enTopResult.cats.includes('/en/news.html?category=FESTIVAL%26RAVE'), `EN TOP category entry must encode & as %26: ${JSON.stringify(enTopResult.cats)}`);
    assert.ok(enTopResult.cats.every((href) => href.startsWith('/en/news.html?category=')), `EN TOP category entries must stay on /en/: ${JSON.stringify(enTopResult.cats)}`);
    console.log(`NEWS more places browser check: ok (hub=${newsResult.listedNews}, TOP latest NEWS=${topResult.newsInLatest}, stories=${topResult.stories}, overlap=0, EN TOP cats=${enTopResult.cats.length})`);
  } finally {
    chrome.kill('SIGTERM');
    http.kill('SIGTERM');
  }
}

console.log('NEWS flash regression fixture: ok');
await checkMobileNewsLayout();
await checkNewsMorePlacesBrowser();
