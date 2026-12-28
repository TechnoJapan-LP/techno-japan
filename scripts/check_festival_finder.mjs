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
    image_url: '/api/festivals/rural/image?v=abcdef12',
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
const imageVariants = [
  '/api/festivals/design-0/image?v=abcdef12',
  null,
  '/api/festivals/design-2/image?v=12345678',
  'https://example.test/api/festivals/design-3/image?v=abcdef12',
  '/api/festivals/wrong-id/image?v=abcdef12',
  '/api/festivals/design-5/image?v=ABCDEF12',
  '/api/festivals/design-6/image?v=abcdef12&extra=1',
  '/api/festivals/design-7/image?v=abcdef12#extra',
  undefined,
  '/api/festivals/design-9/image?v=abcdef1',
];
const designFixtures = imageVariants.map((image_url, index) => ({
  festival_id: `design-${index}`, name: `Design festival ${index}`, image_url,
  country: ['DE', 'JP', 'US', 'GB', 'NL', 'FR', 'ES', 'AU', 'BE', 'IT'][index],
  genres: ['TECHNO'], genre_groups: ['TECHNO'], official_url: index === 8 ? null : 'https://example.test/',
  next_edition: index < 9 ? { date_start: '2026-12-28', date_end: '2027-01-01', date_precision: 'day' } : null,
  last_edition: index === 9 ? { date_start: '2020-01-01', date_precision: 'year', event_status: 'held' } : null,
}));
const imageRequests = [];
const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jS9sAAAAASUVORK5CYII=', 'base64');
let retryCalls = 0;
let slowCalls = 0;
let releaseDirect;
const requests = [];
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.png': 'image/png' };
async function intercept(url, resourceType) {
  const festivalImage = /^\/api\/festivals\/[^/]+\/image$/.test(url.pathname);
  const externalImage = resourceType === 'Image' && url.origin !== base;
  if (festivalImage || externalImage) {
    imageRequests.push(url.href);
    if (['/api/festivals/rural/image', '/api/festivals/design-0/image'].includes(url.pathname) && url.origin === base) {
      return { type: 'image/png', body: pixel };
    }
    return { status: 404, body: '' };
  }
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
    const design = q === 'Design';
    const eligible = dateExamples ? dateFixtures : (design ? designFixtures : fixtures).filter(item =>
      (!genre || item.genre_groups.includes(genre))
      && (!month || ['date_start', 'date_end'].some(key =>
        Number((item.next_edition ?? item.last_edition)?.[key]?.slice(5, 7)) === Number(month)))
      && (status === 'all' || (status === 'past' ? item.last_edition : item.next_edition))
      && (!q || q === '再試行' || q === '低速' || item.name.includes(q) || item.name_ja?.includes(q)));
    const matches = eligible.filter(item => !country || item.country === country);
    const counts = new Map();
    for (const item of eligible) counts.set(item.country, (counts.get(item.country) ?? 0) + 1);
    const countries = [...counts].sort().map(([code, count]) => ({ code, count }));
    const limit = dateExamples ? 4 : design ? (status === 'all' ? 20 : 3) : 2;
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
  const filterSelector = (name, value) => `#finder-${name === 'country' ? 'countries' : 'months'} button[value="${value}"]`;
  const selectedCountry = `document.querySelector('#finder-countries [aria-pressed="true"]')?.value`;
  async function change(name, value) {
    if (name === 'country' || name === 'month') return keyboardClick(filterSelector(name, value));
    await evaluate(`(() => {
      const input = ${control(name)};
      input.value = ${JSON.stringify(value)};
      input.dispatchEvent(new Event('${name === 'q' ? 'input' : 'change'}', { bubbles: true }));
    })()`);
  }
  async function keyboardClick(selector) {
    // 動きを減らす設定でも、表示直後は transition で一時的にフォーカスできない。
    await condition(`(() => {
      const element = document.querySelector(${JSON.stringify(selector)});
      element?.focus();
      return document.activeElement === element;
    })()`, `フォーカス ${selector}`);
    await cdp('Input.dispatchKeyEvent', {
      type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13,
      text: '\r', unmodifiedText: '\r',
    });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  }

  await cdp('Page.enable');
  await cdp('Network.enable');
  const interceptionErrors = [];
  events.on('Fetch.requestPaused', async ({ request, requestId, resourceType }) => {
    try {
      const { status = 200, type = 'text/plain', body } = await intercept(new URL(request.url), resourceType);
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
  await cdp('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
  });
  for (const [width, ja] of [[1440, false], [390, false], [1440, true], [390, true]]) {
    const lang = ja ? 'ja' : 'en';
    const entry = `${base}${pagePath}${ja ? '?lang=ja' : width === 390 ? '?lang=JA' : ''}`;
    const detailPath = `${ja ? '' : '/en'}/festivals/rural.html`;
    const empty = ja ? '条件に合うフェスは、まだ登録されていません。条件を減らしてみてください。'
      : 'No festivals match your filters.';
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
    await hasResultText(ja ? `${year}年8月` : `AUGUST ${year}`);
    await hasResultText(ja ? '最終確認日：2026年8月19日' : 'Last checked: 19 Aug 2026');
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('.finder-when p')].map(p => p.textContent)`),
      [ja ? '8月' : 'AUG', String(year)]);
    assert.equal(await evaluate('document.querySelector("#finder-results").textContent.includes("ルーラル")'), ja);
    assert.equal(await evaluate(`document.querySelector('${filterSelector('month', '1')}').textContent`), ja ? '1月' : 'JAN');
    assert.equal(await evaluate(`document.querySelector('${filterSelector('month', '9')}').textContent`), ja ? '9月' : 'SEP');
    assert.equal(await evaluate(`document.querySelector('${filterSelector('month', '')}').textContent`), ja ? 'すべて' : 'All');
    const countryLabels = () => evaluate(`[...document.querySelectorAll('#finder-countries button')]
      .map(button => [button.value, button.textContent])`);
    const allCountries = ['', ja ? 'すべての国' : 'All countries'];
    const allCount = count => ['', `${allCountries[1]} ${count}`];
    const jp = count => ['JP', `${ja ? '日本' : 'Japan'} ${count}`];
    const de = count => ['DE', `${ja ? 'ドイツ' : 'Germany'} ${count}`];
    assert.deepEqual(await countryLabels(), [allCount(1), jp(1)]);
    if (mobile) {
      const mobileLayout = `(() => {
        const labels = [...document.querySelectorAll('#finder-filters label')];
        const [keyword, genre, status] = labels.map(label => label.getBoundingClientRect());
        const heading = document.querySelector('.finder h1').getBoundingClientRect();
        const nav = document.querySelector('body > nav').getBoundingClientRect();
        const firstName = document.querySelector('.finder-who :is(h2, h3)').getBoundingClientRect();
        const country = document.querySelector('.finder-country-row').getBoundingClientRect();
        const month = document.querySelector('.finder-month-row').getBoundingClientRect();
        return keyword.left === genre.left && keyword.right === status.right
          && keyword.bottom <= genre.top && genre.top === status.top && genre.right < status.left
          && genre.bottom <= country.top && country.bottom <= month.top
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
        count: links.length, last: card.lastElementChild.lastElementChild === link, label: link.textContent,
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
    assert.deepEqual(await countryLabels(), [allCount(3), jp(2), de(1)]);
    const safe = await evaluate(`(() => {
      const cards = [...document.querySelectorAll('.finder-card')];
      const editorial = cards[0].querySelector('a');
      const directory = cards[1].querySelector('a');
      return {
        text: cards[1].querySelector('.finder-who h3').textContent,
        injected: !!cards[1].querySelector('img') || !!window.finderXss,
        detail: editorial.getAttribute('href').replace(location.origin, ''),
        detailTarget: editorial.target,
        external: directory.href, target: directory.target, rel: directory.rel,
        unknown: cards[1].textContent.includes(${JSON.stringify(ja ? '過去の日程（開催は未確認）: ' : 'Last listed dates (not confirmed): ')}),
        source: [...cards[0].querySelectorAll('a:not(.finder-correction)')].slice(1).map(a => [a.textContent, a.href, a.target, a.rel]),
        unsafeSource: cards[1].querySelectorAll('a:not(.finder-correction)').length !== 1,
        overflow: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) > innerWidth
          || [...document.querySelectorAll('.finder, .finder *')].some(node => {
            if (node.closest('.finder-strip') && !node.matches('.finder-strip')) return false;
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

    await change('country', 'JP');
    await resultCount(2, ja);
    assert.equal(await evaluate(`document.activeElement.matches('${filterSelector('country', 'JP')}[aria-pressed="true"]')`), true);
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
    assert.equal(await evaluate(`(() => {
      const line = document.querySelector('.finder-loading-line');
      return getComputedStyle(line).display !== 'none' &&
        getComputedStyle(line, '::before').animationName === 'none' &&
        document.querySelector('#finder-filters').getBoundingClientRect().height > 0;
    })()`), true);
    await change('q', '存在しない');
    await condition(`${statusText} === ${JSON.stringify(empty)}`, '0件');
    await delay(1050);
    assert.equal(await evaluate(statusText), empty);
    assert.deepEqual(await countryLabels(), [allCountries, jp(0)]);
    assert.equal(await evaluate(selectedCountry), 'JP');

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
    const dateLabels = await evaluate(`[...document.querySelectorAll('.finder-card')].map(card => ({
      dates: [...card.querySelectorAll('.finder-when p')].map(p => p.textContent),
      checked: card.querySelector('.finder-meta span').textContent,
    }))`);
    const expectedDates = ja
      ? [['7/2–4', '金–日 · 2027'], ['6/29–7/3', '火–土 · 2027'], ['12/28–1/1', '月–金 · 2026–2027'], ['—', '日程未確認']]
      : [['2–4 JUL', 'Fri–Sun · 2027'], ['29 JUN–3 JUL', 'Tue–Sat · 2027'], ['28 DEC–1 JAN', 'Mon–Fri · 2026–2027'], ['—', 'Dates not listed']];
    assert.deepEqual(dateLabels, expectedDates.map(dates => ({ dates, checked: ja ? '未確認' : 'Not checked yet' })));
    assert.deepEqual(await countryLabels(), [allCountries]);
    const directUrl = `${base}${pagePath}?q=Held&status=all&country=DE${ja ? '&lang=ja' : ''}`;
    await cdp('Page.navigate', { url: directUrl });
    await until(() => releaseDirect, '直接URLのリクエスト');
    assert.equal(requests.at(-1).country, 'DE');
    assert.equal(await evaluate(selectedCountry), 'DE');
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
    assert.equal(await evaluate(selectedCountry), 'DE');
    releaseDirect();
    releaseDirect = undefined;
    await condition(`${statusText} === ${JSON.stringify(empty)}`, '戻る操作で0件');
    await evaluate('history.forward()');
    await query('country', 'JP');
    await resultCount(1, ja);
    await keyboardClick(languageLink(ja ? 'en' : 'ja'));
    await checkLanguage(!ja);
    await resultCount(1, !ja);
    assert.equal(await evaluate(selectedCountry), 'JP');
    assert.equal((await countryLabels())[1][1], ja ? 'Japan 1' : '日本 1');
    imageRequests.length = 0;
    await cdp('Page.navigate', { url: `${base}${pagePath}?q=Design&status=all${ja ? '&lang=ja' : ''}` });
    await resultCount(10, ja);
    assert.equal((await countryLabels()).length, 9);
    assert.deepEqual((await countryLabels())[0], allCount(10));
    assert.deepEqual((await countryLabels()).slice(1).map(([code]) => code), designFixtures.map(item => item.country)
      .sort((a, b) => new Intl.Collator(lang).compare(
        new Intl.DisplayNames([lang], { type: 'region' }).of(a), new Intl.DisplayNames([lang], { type: 'region' }).of(b),
      )).slice(0, 8));
    const toggle = '#finder-country-toggle';
    assert.equal(await evaluate(`document.querySelector('${toggle}').textContent`), ja ? '10の国をすべて見る' : 'Show all 10 countries');
    await keyboardClick(toggle);
    assert.equal(await evaluate(`document.querySelector('${toggle}').getAttribute('aria-expanded')`), 'true');
    assert.equal((await countryLabels()).length, 11);
    await keyboardClick(toggle);
    assert.equal(await evaluate(`document.querySelector('${toggle}').getAttribute('aria-expanded')`), 'false');
    assert.equal((await countryLabels()).length, 9);
    await keyboardClick(toggle);
    const lastCountry = (await countryLabels()).at(-1)[0];
    await change('country', lastCountry);
    await resultCount(1, ja);
    await query('country', lastCountry);
    assert.deepEqual((await countryLabels())[0], allCountries);
    assert.equal((await countryLabels())[1][0], lastCountry);
    await keyboardClick(toggle);
    assert.equal((await countryLabels()).length, 9);
    await change('country', lastCountry);
    await resultCount(10, ja);
    await query('country', null);
    assert.equal(await evaluate(`document.activeElement.id`), 'finder-country-toggle');

    const december = ja ? '2026年12月' : 'DECEMBER 2026';
    const headings = () => evaluate(`[...document.querySelectorAll('.finder-month-heading')].map(h => h.textContent)`);
    assert.deepEqual(await headings(), [december, ja ? '次回の日程なし' : 'No upcoming dates']);
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('#finder-results ul')].map(ul => ul.children.length)`), [9, 1]);
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('.finder-card:last-child .finder-when p')].slice(-2).map(p => p.textContent)`),
      ['2020', ja ? '前回の開催:' : 'Last held:']);
    assert.equal(await evaluate(`document.querySelector('.finder-no-link').textContent`), ja ? '公式リンク未登録' : 'Official link not listed');
    await condition(`document.querySelector('.finder-image')?.naturalWidth > 0 &&
      !document.querySelector('.finder-image[src*="design-2"]') && document.querySelectorAll('.finder-image').length === 1`, '画像の成功・失敗・非表示');
    assert.deepEqual(await evaluate(`(() => {
      const img = document.querySelector('.finder-image');
      const rect = img.getBoundingClientRect();
      return [img.alt, img.loading, img.getAttribute('width'), img.getAttribute('height'), rect.width, rect.height];
    })()`), ['', 'lazy', '200', '105', mobile ? 126 : 200, mobile ? 66 : 105]);
    assert.ok(imageRequests.includes(`${base}${imageVariants[0]}`));
    assert.ok(imageRequests.includes(`${base}${imageVariants[2]}`));
    assert.ok(imageRequests.every(url => [imageVariants[0], imageVariants[2]].map(path => base + path).includes(url)));
    assert.equal(await evaluate(`[...document.querySelectorAll('.finder-card a.finder-action')].every(link => {
      const heading = link.closest('li').querySelector('h3');
      const name = heading.getBoundingClientRect();
      const action = link.getBoundingClientRect();
      return Boolean(heading.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING)
        && (action.top >= name.bottom || (action.top >= name.top - 1 && action.left >= name.right));
    })`), true);
    if (mobile) {
      assert.equal(await evaluate(`[...document.querySelectorAll('.finder-card:not(:has(img))')].every(row =>
        row.querySelector('.finder-who').getBoundingClientRect().top - row.querySelector('.finder-when').getBoundingClientRect().bottom === 10)`), true);
    }

    await change('status', 'upcoming');
    await resultCount(9, ja);
    await change('month', '1');
    await query('month', '1');
    assert.equal(await evaluate(`document.querySelector('${filterSelector('month', '1')}').getAttribute('aria-pressed')`), 'true');
    await resultCount(9, ja);
    assert.deepEqual(await headings(), [december]);
    await keyboardClick('#finder-next');
    await query('page', '2');
    await hasResultText('Design festival 3');
    assert.deepEqual(await headings(), [december]);
    await change('status', 'past');
    await resultCount(1, ja);
    assert.deepEqual(await headings(), []);
    assert.equal(await evaluate(`document.querySelectorAll('#finder-results > ul > li > .finder-who h2').length`), 1);

    const emptyUrl = `${base}${pagePath}?q=Design&country=DE&genre=HOUSE&month=12&status=past&page=2${ja ? '&lang=ja' : ''}`;
    await cdp('Page.navigate', { url: emptyUrl });
    await condition(`${statusText} === ${JSON.stringify(empty)}`, 'クリア前の0件');
    assert.equal(await evaluate(`document.querySelector('#finder-status').getAttribute('aria-live')`), 'polite');
    if (mobile) {
      assert.equal(await evaluate(`(() => {
        const strip = document.querySelector('#finder-months');
        const selected = strip.querySelector('[aria-pressed="true"]');
        return strip.scrollLeft > 0 && selected.getBoundingClientRect().right <= strip.getBoundingClientRect().right;
      })()`), true);
    }
    await keyboardClick('#finder-clear');
    await resultCount(1, ja);
    assert.deepEqual(requests.at(-1), { status: 'upcoming' });
    for (const key of ['q', 'country', 'month', 'genre', 'page']) await query(key, null);
    assert.equal(await evaluate(`document.querySelector('#finder-clear').hidden`), true);
    assert.deepEqual(interceptionErrors, []);
    console.log(`✅ ${entry} ${width}px (${lang}): 絞り込み・履歴・0件・再試行・リンク・XSS・横幅・タップ領域`);
  }

  await cdp('Emulation.setTouchEmulationEnabled', { enabled: false });
  const designUrl = `${base}${pagePath}?q=Design`;
  for (const width of [320, 821, 960, 1119]) {
    const mobile = width === 320;
    await cdp('Emulation.setDeviceMetricsOverride', { width, height: mobile ? 844 : 900, deviceScaleFactor: mobile ? 3 : 1, mobile });
    if (mobile) await cdp('Page.navigate', { url: designUrl });
    await resultCount(9, false);
    await condition(`innerWidth === ${width} && document.fonts.status === 'loaded'`, `${width}px の描画`);
    const overflow = await evaluate('Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - innerWidth');
    assert.equal(overflow, 0, `${width}px の横はみ出し`);
    if (width === 821) {
      console.log(`✅ ${designUrl} ${width}px: 横はみ出し0px`);
      continue;
    }
    const layout = await evaluate(`(() => {
      const card = document.querySelector('.finder-card:has(.finder-image)');
      const lineFits = element => {
        const range = document.createRange();
        range.selectNodeContents(element);
        const [line, ...rest] = range.getClientRects();
        const box = element.getBoundingClientRect();
        return Boolean(line && !rest.length && line.left >= box.left && line.right <= box.right + 1);
      };
      const date = card.querySelector('.finder-date');
      const weekdays = date.nextElementSibling;
      const dates = {
        date: date.textContent === '28 DEC–1 JAN' && lineFits(date),
        weekdays: weekdays.textContent === 'Mon–Fri · 2026–2027' && lineFits(weekdays),
      };
      if (${mobile}) return dates;
      const action = card.querySelector('.finder-action');
      return {
        ...dates,
        action: action.textContent === 'Official site' && lineFits(action) && action.scrollWidth <= action.clientWidth,
        name: card.querySelector('.finder-who').getBoundingClientRect().width >= 180,
      };
    })()`);
    const expected = { date: true, weekdays: true };
    assert.deepEqual(layout, mobile ? expected : { ...expected, action: true, name: true }, `${width}px`);
    const checks = mobile ? '日付・曜日と年が1行' : '日付・曜日と年・公式リンクが1行、名前欄180px以上';
    console.log(`✅ ${designUrl} ${width}px: ${checks}、横はみ出し0px`);
  }
} finally {
  if (chrome && chrome.exitCode === null && chrome.signalCode === null) {
    chrome.kill();
    await once(chrome, 'exit');
  }
  await rm(profile, { recursive: true, force: true, maxRetries: 3 });
}
