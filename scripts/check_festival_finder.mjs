#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

function chromePath() {
  for (const candidate of [
    process.env.CHROME, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    'google-chrome', 'chromium', 'chromium-browser',
  ].filter(Boolean)) {
    try {
      execFileSync(candidate, ['--version'], { stdio: 'ignore' });
      return candidate;
    } catch {
      // 別の Chrome / Chromium を探す。
    }
  }
  throw new Error('Chrome / Chromium が見つかりません');
}

async function until(predicate, label) {
  let lastError;
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      if (await predicate()) return;
    } catch (error) {
      // 文書の切り替え中は、待っている要素や実行コンテキストが一時的に消える。
      if (!/^TypeError: Cannot read properties of null \(reading '(?:textContent|hidden)'\)(?:\n|$)/.test(error.message)
          && !/^(?:Execution context was destroyed|Cannot find context with specified id|Cannot find default execution context)\.?$/.test(error.message)) {
        throw error;
      }
      lastError = error;
    }
    await delay(50);
  }
  const detail = lastError ? `\n${lastError.message}` : '';
  throw new Error(`確認できませんでした: ${label}${detail}`, { cause: lastError });
}

const lp = fileURLToPath(new URL('../LP/', import.meta.url));
const pagePath = '/festival-finder.html';
const base = 'https://finder.test';
const namePayload = `<img src=x onerror="window.finderXss=true"> & ? # % ' \ncc:other@example.test\u0001`;
const year = new Date().getUTCFullYear() + 1;
const longName = '連続した文字'.repeat(40);
const fixtures = [
  {
    festival_id: 'rural', name: 'rural', name_ja: 'ルーラル', country: 'JP', city: '福島',
    genres: ['HARD TECHNO', 'DEEP TECHNO'], genre_groups: ['TECHNO'], has_page: true, page_url: '/festivals/rural.html',
    next_edition: { date_start: `${year}-08-01`, date_end: `${year}-08-31`, date_precision: 'month', event_status: 'scheduled', source_url: 'https://www.example.test/rural' },
    last_verified: '2026-08-19T00:00:00Z',
  },
  {
    festival_id: 'unsafe', name: namePayload, name_ja: longName, country: 'DE', city: 'ベルリン',
    genres: ['HOUSE'], genre_groups: ['HOUSE'], has_page: false, official_url: 'javascript:window.finderXss=true',
    instagram: 'https://www.instagram.com/example/',
    last_edition: { date_start: `${year - 3}-06-15`, date_precision: 'day', event_status: 'unknown', source_url: 'javascript:window.finderXss=true' },
    last_verified: `${year - 2}-12-01`,
  },
  {
    festival_id: 'held', name: 'Held festival', country: 'JP', city: '東京',
    genres: ['TECHNO'], genre_groups: ['TECHNO'], has_page: false, official_url: 'https://example.test/festival',
    last_edition: { date_start: `${year - 3}-08-15`, date_precision: 'day', event_status: 'held', source_url: 'https://example.test/festival' },
  },
];
const dateFixtures = [
  ['2027-07-02', '2027-07-04'],
  ['2027-06-29', '2027-07-03'],
  ['2026-12-28', '2027-01-01'],
  [],
].map(([date_start, date_end], index) => ({
  ...fixtures[0], name: `Date example ${index + 1}`,
  next_edition: { date_start, date_end, date_precision: 'day' },
  last_verified: null,
}));
let retryCalls = 0;
let slowCalls = 0;
let releaseDirect;
const requests = [];
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.png': 'image/png' };
async function intercept(url) {
  if (url.origin !== base) return { status: 404, body: '' };
  if (url.pathname === '/api/festivals') {
    const params = url.searchParams;
    const { q, country, month, genre, status, page = '1' } = Object.fromEntries(params);
    requests.push(Object.fromEntries(params));
    if (q === '再試行' && ++retryCalls === 1) {
      return { status: 503, type: 'application/json', body: '{}' };
    }
    if (q === '低速') {
      slowCalls++;
      await delay(1000);
    }
    if (q === 'Held' && country === 'DE') {
      await new Promise(resolve => { releaseDirect = resolve; });
    }
    const dateExamples = q === 'date examples';
    const eligible = dateExamples ? dateFixtures : fixtures.filter(item =>
      (!genre || item.genre_groups.includes(genre))
      && (!month || Number((item.next_edition ?? item.last_edition).date_start.slice(5, 7)) === Number(month))
      && (status === 'all' || (status === 'past' ? item.last_edition : item.next_edition))
      && (!q || q === '再試行' || q === '低速' || item.name.includes(q) || item.name_ja?.includes(q)));
    const matches = eligible.filter(item => !country || item.country === country);
    const counts = new Map();
    for (const item of eligible) counts.set(item.country, (counts.get(item.country) ?? 0) + 1);
    const countries = [...counts].sort().map(([code, count]) => ({ code, count }));
    const limit = dateExamples ? 4 : 2;
    return { type: 'application/json', body: JSON.stringify({
      items: matches.slice((Number(page) - 1) * limit, Number(page) * limit),
      ...(dateExamples ? {} : { countries }),
      total: matches.length, page: Number(page), limit, pages: Math.ceil(matches.length / limit),
    }) };
  }
  try {
    // 詳細遷移自体は実際に追い、遷移先の既存スクリプトは評価しない。
    if (['/festivals/rural.html', '/en/festivals/rural.html'].includes(url.pathname)) {
      await readFile(join(lp, url.pathname));
      return { type: 'text/html', body: '<title>rural</title>' };
    }
    return {
      type: mime[extname(url.pathname)] ?? 'application/octet-stream',
      body: await readFile(join(lp, url.pathname)),
    };
  } catch {
    return { status: 404, body: '' };
  }
}

const executable = chromePath();
const profile = await mkdtemp(join(tmpdir(), 'tj-finder-'));
let chrome;
try {
  chrome = spawn(executable, [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--no-first-run',
    '--disable-extensions', '--disable-background-networking', '--disable-component-update',
    '--disable-crash-reporter', '--disable-breakpad',
    '--host-resolver-rules=MAP * ~NOTFOUND', `--user-data-dir=${profile}`,
    '--remote-debugging-pipe', 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });
  let chromeError = '';
  chrome.stderr.setEncoding('utf8');
  chrome.stderr.on('data', chunk => { chromeError = (chromeError + chunk).slice(-2000); });
  const messages = new EventEmitter();
  const events = new EventEmitter();
  let buffered = '';
  chrome.stdio[4].setEncoding('utf8');
  chrome.stdio[4].on('data', chunk => {
    const frames = (buffered + chunk).split('\0');
    buffered = frames.pop();
    for (const frame of frames) {
      const message = JSON.parse(frame);
      if (message.id) messages.emit(String(message.id), message);
      else events.emit(message.method, message.params);
    }
  });
  let sequence = 0;
  let sessionId;

  function cdp(method, params = {}) {
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        messages.removeListener(String(id), receive);
        reject(new Error(`${method} timed out\n${chromeError}`));
      }, 10000);
      function receive(message) {
        clearTimeout(timeout);
        if (message.error) reject(new Error(message.error.message));
        else resolve(message.result);
      }
      messages.once(String(id), receive);
      chrome.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0', error => {
        if (!error) return;
        clearTimeout(timeout);
        messages.removeListener(String(id), receive);
        reject(new Error(`${method}: ${error.message}\n${chromeError}`));
      });
    });
  }

  const { targetInfos } = await cdp('Target.getTargets');
  ({ sessionId } = await cdp('Target.attachToTarget', {
    targetId: targetInfos.find(target => target.type === 'page').targetId,
    flatten: true,
  }));

  async function evaluate(expression) {
    const result = await cdp('Runtime.evaluate', { expression, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description);
    return result.result.value;
  }

  const condition = (expression, label) => until(() => evaluate(expression), label);
  const statusText = 'document.querySelector("#finder-status")?.textContent';
  const resultCount = (count, ja) => {
    const text = ja ? `${count}件` : `${count} ${count === 1 ? 'festival' : 'festivals'}`;
    return condition(`${statusText} === ${JSON.stringify(text)}`, text);
  };
  const query = (key, value) => condition(
    `new URLSearchParams(location.search).get(${JSON.stringify(key)}) === ${JSON.stringify(value)}`,
    `URL ${key}=${value}`,
  );
  const control = name => `document.querySelector('[name="${name}"]')`;
  async function change(name, value) {
    await evaluate(`(() => {
      const input = ${control(name)};
      input.value = ${JSON.stringify(value)};
      input.dispatchEvent(new Event('${name === 'q' ? 'input' : 'change'}', { bubbles: true }));
    })()`);
  }
  async function keyboardClick(selector) {
    await evaluate(`document.querySelector(${JSON.stringify(selector)}).focus()`);
    await cdp('Input.dispatchKeyEvent', {
      type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13,
      text: '\r', unmodifiedText: '\r',
    });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  }

  await cdp('Page.enable');
  await cdp('Network.enable');
  const interceptionErrors = [];
  events.on('Fetch.requestPaused', async ({ request, requestId }) => {
    try {
      const { status = 200, type = 'text/plain', body } = await intercept(new URL(request.url));
      await cdp('Fetch.fulfillRequest', {
        requestId, responseCode: status, responseHeaders: [{ name: 'Content-Type', value: type }],
        body: Buffer.from(body).toString('base64'),
      });
    } catch (error) {
      // 検索条件が変わると Chrome は保留中の旧リクエストを破棄する。
      if (!/Invalid InterceptionId|Invalid state for continueInterceptedRequest/.test(error.message)) {
        interceptionErrors.push(error.message);
      }
    }
  });
  await cdp('Fetch.enable');
  await cdp('Network.setBypassServiceWorker', { bypass: true });
  await cdp('Emulation.setTimezoneOverride', { timezoneId: 'America/Los_Angeles' });
  await cdp('Emulation.setLocaleOverride', { locale: 'ja-JP' });
  for (const [width, ja] of [[1440, false], [390, false], [1440, true], [390, true]]) {
    const lang = ja ? 'ja' : 'en';
    const entry = `${base}${pagePath}${ja ? '?lang=ja' : width === 390 ? '?lang=JA' : ''}`;
    const detailPath = `${ja ? '' : '/en'}/festivals/rural.html`;
    const empty = ja ? '条件に合うフェスは、まだ登録されていません。条件を減らしてみてください。'
      : 'No festivals listed here yet. Try fewer filters.';
    const hasResultText = text => condition(
      `document.querySelector("#finder-results")?.textContent.includes(${JSON.stringify(text)})`, text,
    );
    const languageLink = target => `.finder-languages a[hreflang="${target}"]`;
    const checkLanguage = async japanese => {
      const language = japanese ? 'ja' : 'en';
      const heading = japanese ? '世界のテクノフェスを探す' : 'Find techno festivals worldwide';
      await query('lang', japanese ? 'ja' : null);
      await condition(`document.documentElement.lang === "${language}" && document.title === ${JSON.stringify(heading)} &&
        document.querySelector("h1")?.textContent === document.title`, language);
      assert.equal(await evaluate(`document.querySelector('.finder-languages [aria-current]').lang`), language);
      assert.equal(await evaluate('document.querySelector("body > nav .logo").getAttribute("href")'), japanese ? '/' : '/en/index.html');
      assert.equal(await evaluate('document.querySelector(".nav-ov-sub a").textContent'), japanese ? '掲載申請' : 'Apply');
      assert.equal(await evaluate('document.querySelector("footer a").getAttribute("href")'), japanese ? '/news.html' : '/en/news.html');
      assert.equal(await evaluate(`[...document.querySelectorAll('.finder-languages a')].every(a => a.lang === a.hreflang)`), true);
    };
    const mobile = width === 390;
    retryCalls = 0;
    slowCalls = 0;
    await cdp('Emulation.setDeviceMetricsOverride', { width, height: mobile ? 844 : 900, deviceScaleFactor: mobile ? 3 : 1, mobile });
    await cdp('Emulation.setTouchEmulationEnabled', { enabled: mobile });
    await cdp('Page.navigate', { url: entry });
    await resultCount(1, ja);
    assert.equal(requests.at(-1).status, 'upcoming');
    await checkLanguage(ja);
    await hasResultText(ja ? `${year}年8月` : `Aug ${year}`);
    await hasResultText(ja ? '最終確認日：2026年8月19日' : 'Last checked: 19 Aug 2026');
    assert.ok(await evaluate('!/31日|31 Aug/.test(document.querySelector("#finder-results").textContent)'));
    assert.equal(await evaluate('document.querySelector("#finder-results").textContent.includes("ルーラル")'), ja);
    assert.equal(await evaluate(`${control('month')}.options[1].textContent`), ja ? '1月' : 'January');
    const countryLabels = () => evaluate(`[...${control('country')}.options]
      .map(option => [option.value, option.textContent])`);
    const allCountries = ['', ja ? 'すべての国' : 'All countries'];
    const jp = count => ['JP', ja ? `日本（${count}）` : `Japan (${count})`];
    const de = count => ['DE', ja ? `ドイツ（${count}）` : `Germany (${count})`];
    assert.deepEqual(await countryLabels(), [allCountries, jp(1)]);
    if (mobile) {
      const mobileLayout = `(() => {
        const labels = [...document.querySelectorAll('#finder-filters label')];
        const [keyword, country, month, genre, status] = labels.map(label => label.getBoundingClientRect());
        const heading = document.querySelector('.finder h1').getBoundingClientRect();
        const nav = document.querySelector('body > nav').getBoundingClientRect();
        const firstName = document.querySelector('.finder-card h2').getBoundingClientRect();
        return keyword.left === country.left && keyword.right === month.right
          && keyword.bottom <= country.top && country.top === month.top
          && country.bottom <= genre.top && genre.top === status.top
          && country.left === genre.left && month.left === status.left && country.right < month.left
          && heading.top >= nav.bottom && firstName.bottom <= innerHeight
          && labels.every(label => parseFloat(getComputedStyle(label.lastElementChild).fontSize) >= 16)
          && document.documentElement.scrollWidth <= innerWidth && document.body.scrollWidth <= innerWidth;
      })()`;
      assert.equal(await evaluate(mobileLayout), true, '390×844');
      await cdp('Emulation.setDeviceMetricsOverride', { width: 320, height: 844, deviceScaleFactor: 3, mobile });
      assert.equal(await evaluate(mobileLayout), true, '320×844');
      await cdp('Emulation.setDeviceMetricsOverride', { width, height: 844, deviceScaleFactor: 3, mobile });
    }
    if (!ja) {
      const staticCopy = await evaluate(`(() => {
        const body = document.body.cloneNode(true);
        body.querySelectorAll('script, [lang=ja], #finder-results, #global-search-modal:not(.active)').forEach(node => node.remove());
        return body.textContent + [...body.querySelectorAll('[aria-label], [placeholder]')]
          .map(node => [node.getAttribute('aria-label'), node.getAttribute('placeholder')]).join('');
      })()`);
      assert.doesNotMatch(staticCopy, /[ぁ-んァ-ヶ一-龠]/);
    }

    await change('status', 'all');
    await query('status', 'all');
    await resultCount(3, ja);
    const correctionLabel = ja ? '情報の修正を送る' : 'Report a correction';
    const corrections = await evaluate(`[...document.querySelectorAll('.finder-card')].map(card => {
      const links = card.querySelectorAll('.finder-correction');
      const link = links[0];
      return {
        count: links.length, last: card.lastElementChild === link, label: link.textContent,
        aria: link.getAttribute('aria-label'), href: link.getAttribute('href'),
        target: link.hasAttribute('target'), page: location.href,
      };
    })`);
    for (const [index, correction] of corrections.entries()) {
      const { name, festival_id } = fixtures[index];
      assert.equal(correction.count, 1);
      assert.equal(correction.last, true);
      assert.equal(correction.label, correctionLabel);
      assert.equal(correction.aria, ja ? `${name}の${correctionLabel}` : `${correctionLabel} – ${name}`);
      assert.equal(correction.target, false);
      const [recipient, query] = correction.href.split('?');
      assert.equal(recipient, 'mailto:press@techno-japan.media');
      assert.deepEqual(query.split('&').map(part => {
        const [key, value] = part.split('=');
        return [key, decodeURIComponent(value)];
      }), [
        ['subject', (ja ? '情報の修正: ' : 'Correction: ') + name.replace(/[\n\u0001]/g, ' ')],
        ['body', (ja ? '何が違うか：\r\n\r\n正しい情報の URL：\r\n\r\n' : 'What is incorrect?\r\n\r\nURL for the correct information:\r\n\r\n')
          + `Festival ID: ${festival_id}\r\n${ja ? '検索ページ：' : 'Search page: '}${correction.page}`],
      ]);
      assert.match(query, /%20/);
      assert.doesNotMatch(query, /\+/);
    }
    await evaluate(`document.querySelector('.finder-correction').addEventListener('click', event => {
      event.preventDefault();
      window.correctionActivated = event.currentTarget.href;
    }, { once: true })`);
    await keyboardClick('.finder-correction');
    assert.equal(await evaluate('window.correctionActivated'), corrections[0].href);
    assert.deepEqual(await countryLabels(), [allCountries, ...[de(1), jp(2)]
      .sort((a, b) => new Intl.Collator(lang).compare(a[1], b[1]))]);
    const safe = await evaluate(`(() => {
      const cards = [...document.querySelectorAll('.finder-card')];
      const editorial = cards[0].querySelector('a');
      const directory = cards[1].querySelector('a');
      return {
        text: cards[1].querySelector('h2').textContent,
        injected: !!cards[1].querySelector('img') || !!window.finderXss,
        detail: editorial.getAttribute('href').replace(location.origin, ''),
        detailTarget: editorial.target,
        external: directory.href, target: directory.target, rel: directory.rel,
        unknown: cards[1].textContent.includes(${JSON.stringify(ja ? '過去の日程（開催は未確認）: ' : 'Last listed dates (not confirmed): ')}),
        source: [...cards[0].querySelectorAll('a:not(.finder-correction)')].slice(1).map(a => [a.textContent, a.href, a.target, a.rel]),
        unsafeSource: cards[1].querySelectorAll('a:not(.finder-correction)').length !== 1,
        overflow: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) > innerWidth
          || [...document.querySelectorAll('.finder, .finder *')].some(node => {
            const rect = node.getBoundingClientRect();
            return rect.width > 0 && (rect.left < -1 || rect.right > innerWidth + 1);
          }),
        targets: [...document.querySelectorAll('.finder input,.finder select,.finder a,.finder button:not([hidden])')]
          .filter(node => node.getClientRects().length)
          .every(node => { const rect = node.getBoundingClientRect(); return rect.height >= 44 && rect.width >= 44; }),
        labels: [...document.querySelectorAll('#finder-filters input,#finder-filters select')].every(node => node.labels.length === 1),
      };
    })()`);
    assert.deepEqual(safe, {
      text: namePayload, injected: false, detail: detailPath, detailTarget: '',
      external: 'https://www.instagram.com/example/', target: '_blank', rel: 'noopener',
      unknown: true,
      source: [[ja ? '出典：example.test' : 'Source: example.test', 'https://www.example.test/rural', '_blank', 'noopener']],
      unsafeSource: false, overflow: false, targets: true, labels: true,
    });

    await keyboardClick('#finder-next');
    await query('page', '2');
    await hasResultText(ja ? '前回の開催: ' : 'Last held: ');
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('#finder-results a:not(.finder-correction)')].map(a => [a.textContent, a.href])`), [
      [ja ? '公式サイト' : 'Official site', 'https://example.test/festival'],
      [ja ? '出典：example.test' : 'Source: example.test', 'https://example.test/festival'],
    ]);
    await cdp('Page.reload');
    await condition('document.querySelector("#finder-results").textContent.includes("Held festival")', 'ページ番号の再読み込み');
    assert.equal(await evaluate(`${control('status')}.value`), 'all');
    await evaluate('history.back()');
    await query('page', null);
    await hasResultText(ja ? 'ルーラル' : 'rural');
    await evaluate('history.forward()');
    await query('page', '2');
    await condition('document.querySelector("#finder-results").textContent.includes("Held festival")', '進む');

    await keyboardClick(languageLink(ja ? 'en' : 'ja'));
    await checkLanguage(!ja);
    await query('page', '2');
    await query('status', 'all');
    await hasResultText(ja ? 'Last held: ' : '前回の開催: ');
    await cdp('Page.reload');
    await hasResultText('Held festival');
    await checkLanguage(!ja);
    await evaluate('history.back()');
    await checkLanguage(ja);
    await query('page', '2');
    await evaluate('history.forward()');
    await checkLanguage(!ja);
    await query('page', '2');
    await evaluate('history.back()');
    await checkLanguage(ja);
    await hasResultText('Held festival');

    await evaluate(`window.countryOption = ${control('country')}.options[1]; ${control('country')}.focus()`);
    await change('country', 'JP');
    await resultCount(2, ja);
    assert.equal(await evaluate(`document.activeElement === ${control('country')}
      && window.countryOption === ${control('country')}.options[1]`), true);
    await change('month', '8');
    await query('month', '8');
    assert.deepEqual(await evaluate(`[...${control('genre')}.options].map(option => option.value)`), [
      '', 'TECHNO', 'HOUSE', 'AMBIENT', 'BASS', 'PSYCHEDELIC', 'LIVE',
      'MINIMAL', 'EXPERIMENTAL', 'OTHERS',
    ]);
    await change('genre', 'TECHNO');
    await query('genre', 'TECHNO');
    await change('status', 'upcoming');
    await resultCount(1, ja);
    assert.deepEqual(requests.at(-1), { country: 'JP', month: '8', genre: 'TECHNO', status: 'upcoming' });
    await hasResultText(ja ? 'HARD TECHNO・DEEP TECHNO' : 'HARD TECHNO, DEEP TECHNO');
    await change('q', 'rural');
    const draft = await evaluate(`Object.fromEntries(new URL(document.querySelector('${languageLink(ja ? 'en' : 'ja')}').href).searchParams)`);
    assert.deepEqual(draft, {
      q: 'rural', country: 'JP', month: '8', genre: 'TECHNO', status: 'upcoming', ...(!ja ? { lang: 'ja' } : {}),
    });

    await change('q', '低速');
    await until(() => slowCalls === 1, '低速応答のリクエスト');
    await change('q', '存在しない');
    await condition(`${statusText} === ${JSON.stringify(empty)}`, '0件');
    await delay(1050);
    assert.equal(await evaluate(statusText), empty);
    assert.deepEqual(await countryLabels(), [allCountries, jp(0)]);
    assert.equal(await evaluate(`${control('country')}.value`), 'JP');

    await change('q', '再試行');
    await condition('!document.querySelector("#finder-retry").hidden', '再試行を表示');
    assert.equal(await evaluate(statusText), ja ? 'フェス情報を取得できませんでした。' : 'Could not load festival information.');
    assert.deepEqual(await countryLabels(), [allCountries, jp(0)]);
    await keyboardClick('#finder-retry');
    await resultCount(1, ja);
    assert.equal(await evaluate(`${control('q')}.value`), '再試行');
    await keyboardClick('#finder-results a');
    await condition(`location.pathname === "${detailPath}"`, '詳細ページへの通常遷移');
    await cdp('Page.navigate', { url: `${base}${pagePath}?q=date+examples${ja ? '&lang=ja' : ''}` });
    await resultCount(4, ja);
    const dateLabels = await evaluate(`[...document.querySelectorAll('.finder-card')].map(card =>
      [...card.querySelectorAll('p')].map(p => p.textContent))`);
    const expectedDates = ja
      ? ['2027年7月2日〜4日', '2027年6月29日〜7月3日', '2026年12月28日〜2027年1月1日', '日程未確認']
      : ['2–4 Jul 2027', '29 Jun – 3 Jul 2027', '28 Dec 2026 – 1 Jan 2027', 'Dates not listed'];
    for (const [index, date] of expectedDates.entries()) {
      assert.ok(dateLabels[index].includes(date), date);
      assert.ok(dateLabels[index].includes(ja ? '未確認' : 'Not checked yet'));
    }
    assert.deepEqual(await countryLabels(), [allCountries]);
    const directUrl = `${base}${pagePath}?q=Held&status=all&country=DE${ja ? '&lang=ja' : ''}`;
    await cdp('Page.navigate', { url: directUrl });
    await until(() => releaseDirect, '直接URLのリクエスト');
    assert.equal(requests.at(-1).country, 'DE');
    assert.equal(await evaluate(`${control('country')}.value`), 'DE');
    assert.deepEqual(await countryLabels(), [allCountries, ['DE', ja ? 'ドイツ' : 'Germany']]);
    releaseDirect();
    releaseDirect = undefined;
    await condition(`${statusText} === ${JSON.stringify(empty)}`, '直接URLで0件');
    assert.ok((await countryLabels()).some(option => option[1] === de(0)[1]));
    await change('country', 'JP');
    await resultCount(1, ja);
    await evaluate('history.back()');
    await query('country', 'DE');
    await until(() => releaseDirect, '戻る操作のリクエスト');
    assert.equal(await evaluate(`${control('country')}.value`), 'DE');
    releaseDirect();
    releaseDirect = undefined;
    await condition(`${statusText} === ${JSON.stringify(empty)}`, '戻る操作で0件');
    await evaluate('history.forward()');
    await query('country', 'JP');
    await resultCount(1, ja);
    await keyboardClick(languageLink(ja ? 'en' : 'ja'));
    await checkLanguage(!ja);
    await resultCount(1, !ja);
    assert.equal(await evaluate(`${control('country')}.value`), 'JP');
    assert.equal((await countryLabels())[1][1], ja ? 'Japan (1)' : '日本（1）');
    assert.deepEqual(interceptionErrors, []);
    console.log(`✅ ${entry} ${width}px (${lang}): 絞り込み・履歴・0件・再試行・リンク・XSS・横幅・タップ領域`);
  }
} finally {
  if (chrome && chrome.exitCode === null && chrome.signalCode === null) {
    chrome.kill();
    await once(chrome, 'exit');
  }
  await rm(profile, { recursive: true, force: true, maxRetries: 3 });
}
