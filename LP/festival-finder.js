(() => {
  const copy = {
    heading: ['Find techno festivals worldwide', '世界のテクノフェスを探す'],
    description: ['Browse techno festivals by country, month, and genre.', '世界のテクノフェスを国や開催月、ジャンルから探す。'],
    skip: ['Skip to content', '本文へ移動'],
    siteSearch: ['Search', 'サイト内検索'],
    openMenu: ['Open menu', 'メニューを開く'],
    menu: ['Menu', 'メニュー'],
    closeMenu: ['Close menu', 'メニューを閉じる'],
    mainMenu: ['Main', 'メインメニュー'],
    searchHint: ['Festival, artist, venue, city…', 'フェス、アーティスト、会場、都市…'],
    topNote: ['', 'トップ'],
    newsNote: ['Stories', 'ニュース・記事'],
    festivalsNote: ['Index', 'フェス一覧'],
    artistsNote: ['Database', 'アーティスト'],
    venuesNote: ['Clubs & sites', 'クラブ・会場'],
    aboutNote: ['', 'テクノジャパンについて'],
    apply: ['Apply', '掲載申請'],
    writer: ['Writer', 'ライター募集'],
    tag: ["Japan's Underground, Curated.", '日本のアンダーグラウンドを、キュレーションする。'],
    preferredSource: ['Add TECHNO JAPAN to favorites on Google ↗', 'Google で TECHNO JAPAN をお気に入りに追加 ↗'],
    language: ['Language', '言語'],
    filters: ['Filters', '絞り込み'],
    keyword: ['Keyword', 'キーワード'],
    country: ['Country', '国'],
    month: ['Month', '開催月'],
    genre: ['Genre', 'ジャンル'],
    allCountries: ['All countries', 'すべての国'],
    allMonths: ['All months', 'すべての月'],
    allGenres: ['All genres', 'すべてのジャンル'],
    eventStatus: ['Status', '開催状況'],
    upcoming: ['Upcoming', '今後の開催'],
    past: ['Past', '過去の開催'],
    all: ['All', 'すべて'],
    TECHNO: ['TECHNO', 'テクノ'],
    HOUSE: ['HOUSE', 'ハウス'],
    AMBIENT: ['AMBIENT', 'アンビエント'],
    BASS: ['BASS', 'ベース'],
    PSYCHEDELIC: ['PSYCHEDELIC', 'サイケデリック'],
    LIVE: ['LIVE', 'ライブ'],
    MINIMAL: ['MINIMAL', 'ミニマル'],
    EXPERIMENTAL: ['EXPERIMENTAL', 'エクスペリメンタル'],
    OTHERS: ['OTHERS', 'その他'],
    loading: ['Loading…', '読み込み中…'],
    retry: ['Retry', '再試行'],
    results: ['Search results', '検索結果'],
    pagination: ['Pagination', 'ページ送り'],
    previous: ['Previous page', '前のページ'],
    next: ['Next page', '次のページ'],
    page: [(page, pages) => `Page ${page} of ${pages}`, (page, pages) => `${page} / ${pages}ページ`],
    count: [(total, number) => `${number} ${total === 1 ? 'festival' : 'festivals'}`, (_, number) => `${number}件`],
    empty: ['No festivals listed here yet. Try fewer filters.', '条件に合うフェスは、まだ登録されていません。条件を減らしてみてください。'],
    error: ['Could not load festival information.', 'フェス情報を取得できませんでした。'],
    held: ['Last held: ', '前回の開催: '],
    unknown: ['Last listed dates (not confirmed): ', '過去の日程（開催は未確認）: '],
    noDates: ['Dates not listed', '日程未確認'],
    checked: ['Last checked: ', '最終確認日：'],
    unchecked: ['Not checked yet', '未確認'],
    source: ['Source: ', '出典：'],
    details: ['View details', '詳細を見る'],
    official: ['Official site', '公式サイト'],
    instagram: ['Instagram', 'Instagram'],
    correction: ['Report a correction', '情報の修正を送る'],
    correctionSubject: ['Correction: ', '情報の修正: '],
    correctionFields: ['What is incorrect?\r\n\r\nURL for the correct information:\r\n\r\n', '何が違うか：\r\n\r\n正しい情報の URL：\r\n\r\n'],
    correctionPage: ['Search page: ', '検索ページ：'],
    cardLink: [(name, label) => `${label} – ${name}`, (name, label) => `${name}の${label}`],
    separator: [', ', '・'],
  };
  const root = document.documentElement;
  const lang = root.lang;
  const ja = lang === 'ja';
  function t(key, ...args) {
    const value = copy[key][ja ? 1 : 0];
    return typeof value === 'function' ? value(...args) : value;
  }

  document.title = t('heading');
  document.querySelector('meta[name="description"]').content = t('description');
  for (const node of document.querySelectorAll('[data-copy]')) node.textContent = t(node.dataset.copy);
  for (const node of document.querySelectorAll('[data-aria]')) node.setAttribute('aria-label', t(node.dataset.aria));
  if (ja) {
    for (const link of document.querySelectorAll('nav a[href^="/en/"], .nav-overlay a[href^="/en/"], footer a[href^="/en/"]')) {
      const path = link.getAttribute('href').slice(3);
      link.href = path === '/index.html' ? '/' : path;
    }
  }


  const form = document.querySelector('#finder-filters');
  const status = document.querySelector('#finder-status');
  const results = document.querySelector('#finder-results');
  const retry = document.querySelector('#finder-retry');
  const pagination = document.querySelector('#finder-pagination');
  const previous = document.querySelector('#finder-prev');
  const next = document.querySelector('#finder-next');
  const pageLabel = document.querySelector('#finder-page');
  const controls = form.elements;
  const keys = ['q', 'country', 'month', 'genre', 'status'];
  const countries = new Intl.DisplayNames([lang], { type: 'region', fallback: 'none' });
  const collator = new Intl.Collator(lang);
  const countryName = code => /^[A-Z]{2}$/.test(code ?? '') ? countries.of(code) || code : code;

  const countryCodes = new Set(('AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ ' +
    'CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR ' +
    'GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP ' +
    'KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ ' +
    'NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW ' +
    'SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ ' +
    'VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW').split(' '));
  const genreGroups = ['TECHNO', 'HOUSE', 'AMBIENT', 'BASS', 'PSYCHEDELIC', 'LIVE',
    'MINIMAL', 'EXPERIMENTAL', 'OTHERS'];
  const monthFormatter = new Intl.DateTimeFormat(ja ? 'ja-JP' : 'en-GB', { month: 'long', timeZone: 'UTC' });
  const shortMonthFormatter = new Intl.DateTimeFormat('en-GB', { month: 'short', timeZone: 'UTC' });
  for (let month = 1; month <= 12; month++) {
    const date = new Date(Date.UTC(2000, month - 1));
    controls.month.add(new Option(monthFormatter.format(date), month));
  }
  for (const genre of genreGroups) controls.genre.add(new Option(t(genre), genre));
  const languageLinks = document.querySelectorAll('.finder-languages a');

  let pending;
  let controller;
  let page = 1;

  let countryCounts = null;
  let countryOptionsKey = '[]';

  function updateCountries(selected) {
    const entries = new Map(countryCounts);
    if (selected && !entries.has(selected)) entries.set(selected, countryCounts ? 0 : null);
    const options = [...entries].map(([code, count]) => ({ code, count, name: countryName(code) }))
      .sort((a, b) => collator.compare(a.name, b.name));
    const optionsKey = JSON.stringify(options);
    if (optionsKey !== countryOptionsKey) {
      const allCountries = controls.country.options[0];
      const choices = options.map(({ code, count, name }) => {
        const label = count === null ? name : ja ? `${name}（${count}）` : `${name} (${count})`;
        return new Option(label, code);
      });
      controls.country.replaceChildren(allCountries, ...choices);
      countryOptionsKey = optionsKey;
    }
    if (controls.country.value !== selected) controls.country.value = selected;
  }

  function restore() {
    const params = new URLSearchParams(location.search);
    const country = (params.get('country') ?? '').trim().toUpperCase();
    updateCountries(countryCodes.has(country) ? country : '');
    for (const key of keys) {
      if (key === 'country') continue;
      controls[key].value = params.get(key) ?? '';
      if (key === 'status' && !controls[key].value) controls[key].value = 'upcoming';
      if (controls[key].tagName === 'SELECT' && controls[key].selectedIndex < 0) {
        controls[key].selectedIndex = 0;
      }
    }
    const number = params.get('page') ?? '';
    page = /^\d+$/.test(number) && Number(number) >= 1 && Number(number) <= 1000 ? Number(number) : 1;
  }

  function currentParams() {
    const params = new URLSearchParams();
    for (const key of keys) {
      const value = controls[key].value.trim();
      if (value) params.set(key, value);
    }
    if (page > 1) params.set('page', page);
    return params;
  }

  function pageParams(filters) {
    const params = new URLSearchParams(location.search);
    for (const key of [...keys, 'page']) {
      if (filters.has(key)) params.set(key, filters.get(key));
      else params.delete(key);
    }
    return params;
  }

  function updateLanguageLinks(params = new URLSearchParams(location.search)) {
    for (const link of languageLinks) {
      const url = new URL(location.href);
      url.search = params;
      if (link.hreflang === 'ja') url.searchParams.set('lang', 'ja');
      else url.searchParams.delete('lang');
      link.href = url;
      if (link.hreflang === lang) link.setAttribute('aria-current', 'true');
      else link.removeAttribute('aria-current');
    }
  }

  function save(params) {
    const url = new URL(location.href);
    url.search = pageParams(params);
    if (url.href !== location.href) history.pushState(null, '', url);
  }

  function element(tag, value) {
    const node = document.createElement(tag);
    node.textContent = value;
    return node;
  }

  function httpUrl(value, base) {
    if (typeof value !== 'string' || !value.trim()) return null;
    try {
      const url = new URL(value, base);
      return ['http:', 'https:'].includes(url.protocol) ? url : null;
    } catch {
      return null;
    }
  }

  function dateParts(value) {
    const parts = /^(\d{4})-(\d{2})-(\d{2})(?:$|T)/.exec(value ?? '');
    if (!parts) return null;
    const [, year, month, day] = parts;
    return { year, month: Number(month), day: Number(day) };
  }

  function displayDate(startValue, precision, endValue) {
    const start = dateParts(startValue);
    if (!start) return '';
    const end = dateParts(endValue);
    const monthName = month => shortMonthFormatter.format(new Date(Date.UTC(2000, month - 1)));
    const full = ({ year, month, day }) => {
      if (precision === 'year') return ja ? `${year}年` : year;
      if (ja) return `${year}年${month}月${precision === 'month' ? '' : `${day}日`}`;
      return `${precision === 'month' ? '' : `${day} `}${monthName(month)} ${year}`;
    };
    if (!end || full(start) === full(end)) return full(start);
    if (start.year !== end.year) return `${full(start)}${ja ? '〜' : ' – '}${full(end)}`;
    if (ja) {
      const endMonth = start.month === end.month ? '' : `${end.month}月`;
      return `${full(start)}〜${endMonth}${precision === 'month' ? '' : `${end.day}日`}`;
    }
    if (start.month === end.month) return `${start.day}–${full(end)}`;
    const startDay = precision === 'month' ? '' : `${start.day} `;
    return `${startDay}${monthName(start.month)} – ${full(end)}`;
  }

  function externalLink(link, url) {
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener';
  }

  function card(item) {
    const node = document.createElement('li');
    node.className = 'finder-card';
    node.append(element('h2', item.name));
    if (ja && item.name_ja && item.name_ja !== item.name) node.append(element('p', item.name_ja));

    const upcoming = item.next_edition?.date_start ? item.next_edition : null;
    const edition = upcoming ?? item.last_edition;
    const location = [countryName(edition?.country || item.country), edition?.city || item.city].filter(Boolean);
    if (location.length) node.append(element('p', location.join(t('separator'))));

    const dates = displayDate(edition?.date_start, edition?.date_precision, edition?.date_end);
    const pastLabel = t(edition?.event_status === 'held' ? 'held' : 'unknown');
    node.append(element('p', dates ? (upcoming ? dates : pastLabel + dates) : t('noDates')));
    if (item.genres.length) node.append(element('p', item.genres.join(t('separator'))));
    const checked = displayDate(item.last_verified);
    node.append(element('p', checked ? t('checked') + checked : t('unchecked')));

    const official = httpUrl(item.official_url);
    const instagram = httpUrl(item.instagram);
    const detail = httpUrl(item.page_url, locationOrigin);
    const href = item.has_page
      ? detail?.origin === locationOrigin && /^\/festivals\/[a-z0-9-]+\.html$/.test(detail.pathname) && detail
      : official ?? instagram;
    if (href) {
      const link = element('a', t(item.has_page ? 'details' : official ? 'official' : 'instagram'));
      link.setAttribute('aria-label', t('cardLink', item.name, link.textContent));
      if (item.has_page) link.href = (ja ? '' : '/en') + href.pathname + href.search + href.hash;
      else externalLink(link, href);
      node.append(link);
    }
    const source = httpUrl(edition?.source_url);
    if (source) {
      const link = element('a', t('source') + source.hostname.replace(/^www\./, ''));
      externalLink(link, source);
      node.append(link);
    }
    const correction = element('a', t('correction'));
    correction.className = 'finder-correction';
    correction.setAttribute('aria-label', t('cardLink', item.name, correction.textContent));
    const name = item.name.replace(/[\p{Cc}\u2028\u2029]/gu, ' ');
    const subject = encodeURIComponent(t('correctionSubject') + name);
    const body = encodeURIComponent(t('correctionFields')
      + `Festival ID: ${item.festival_id}\r\n${t('correctionPage')}${window.location.href}`);
    correction.href = `mailto:press@techno-japan.media?subject=${subject}&body=${body}`;
    node.append(correction);
    return node;
  }

  const locationOrigin = location.origin;

  function loading() {
    controller?.abort();
    results.replaceChildren();
    pagination.hidden = true;
    retry.hidden = true;
    status.textContent = t('loading');
  }

  async function search(updateUrl = false) {
    clearTimeout(pending);
    loading();
    controller = new AbortController();
    const { signal } = controller;
    const params = currentParams();
    if (updateUrl) save(params);
    updateLanguageLinks();
    try {
      const response = await fetch(`/api/festivals?${params}`, { signal });
      if (!response.ok) throw new Error('search failed');
      const data = await response.json();
      if (signal.aborted) return;
      results.replaceChildren(...data.items.map(card));
      countryCounts = Array.isArray(data.countries)
        ? new Map(data.countries
          .filter(({ code, count }) => countryCodes.has(code) && Number.isInteger(count) && count > 0)
          .map(({ code, count }) => [code, count]))
        : null;
      updateCountries(params.get('country') ?? '');
      status.textContent = data.total ? t('count', data.total, data.total.toLocaleString(lang)) : t('empty');
      pagination.hidden = data.pages <= 1 && page === 1;
      previous.disabled = page <= 1;
      next.disabled = page >= Math.min(1000, data.pages);
      pageLabel.textContent = t('page', page, Math.max(data.pages, 1));
    } catch {
      if (signal.aborted) return;
      status.textContent = t('error');
      retry.hidden = false;
    }
  }

  function filterChanged() {
    page = 1;
    clearTimeout(pending);
    loading();
    updateLanguageLinks(pageParams(currentParams()));
    pending = setTimeout(() => search(true), 300);
  }

  controls.q.addEventListener('input', filterChanged);
  for (const key of keys.slice(1)) controls[key].addEventListener('change', filterChanged);
  form.addEventListener('submit', event => {
    event.preventDefault();
    page = 1;
    search(true);
  });
  retry.addEventListener('click', () => {
    status.focus();
    search();
  });
  previous.addEventListener('click', () => {
    page -= 1;
    status.focus();
    search(true);
  });
  next.addEventListener('click', () => {
    page += 1;
    status.focus();
    search(true);
  });
  addEventListener('popstate', () => {
    restore();
    search();
  });

  const initialUrl = new URL(location.href);
  if (!ja && initialUrl.searchParams.has('lang')) {
    initialUrl.searchParams.delete('lang');
    history.replaceState(history.state, '', initialUrl);
  }
  restore();
  search();
  root.classList.remove('finder-localizing');
})();
