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
    moreCountries: [n => `Show all ${n} countries`, n => `${n}の国をすべて見る`],
    fewerCountries: ['Show fewer countries', '国を閉じる'],
    noUpcoming: ['No upcoming dates', '次回の日程なし'],
    noLink: ['Official link not listed', '公式リンク未登録'],
    clear: ['Clear filters', '条件をクリア'],
    emptyHint: ['Try fewer filters.', ''],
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
    empty: ['No festivals match your filters.', '条件に合うフェスは、まだ登録されていません。条件を減らしてみてください。'],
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
  const countryStrip = document.querySelector('#finder-countries');
  const monthStrip = document.querySelector('#finder-months');
  const countryToggle = document.querySelector('#finder-country-toggle');
  const clear = document.querySelector('#finder-clear');
  const emptyHint = document.querySelector('#finder-empty-hint');
  const fields = ['q', 'genre', 'status'];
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
  const monthFormatter = new Intl.DateTimeFormat(lang, { month: 'long', timeZone: 'UTC' });
  const shortMonths = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const weekdayFormatter = new Intl.DateTimeFormat(lang, { weekday: 'short', timeZone: 'UTC' });
  const monthName = month => shortMonths[month - 1];
  const languageLinks = document.querySelectorAll('.finder-languages a');
  for (const genre of genreGroups) controls.genre.add(new Option(t(genre), genre));

  let pending;
  let controller;
  let page = 1;
  let country = '';
  let month = '';
  let countryCounts = null;
  let total = null;
  let countriesOpen = false;

  function filterButton(value, label, pressed, count = null) {
    const button = element('button', label);
    button.type = 'button';
    button.value = value;
    button.setAttribute('aria-pressed', pressed);
    if (count !== null) button.append(' ', element('span', count.toLocaleString(lang)));
    return button;
  }

  function updateCountries() {
    const focused = document.activeElement;
    const focusedValue = countryStrip.contains(focused) ? focused.value : null;
    const entries = new Map(countryCounts);
    const options = [...entries].filter(([code]) => code !== country)
      .sort(([a, aCount], [b, bCount]) => bCount - aCount || collator.compare(countryName(a), countryName(b)));
    if (country) options.unshift([country, entries.get(country) ?? (countryCounts ? 0 : null)]);
    countryToggle.hidden = options.length <= 8;
    const expanded = countriesOpen && !countryToggle.hidden;
    countryToggle.setAttribute('aria-expanded', expanded);
    countryToggle.textContent = expanded ? t('fewerCountries') : t('moreCountries', options.length);
    countryStrip.classList.toggle('finder-expanded', expanded);
    const buttons = [
      filterButton('', t('allCountries'), !country, !country && countryCounts ? total : null),
      ...(expanded ? options : options.slice(0, 8)).map(([code, count]) =>
        filterButton(code, countryName(code), code === country, count)),
    ];
    countryStrip.replaceChildren(...buttons);
    if (focusedValue !== null || (focused === countryToggle && countryToggle.hidden)) {
      // 選択解除で8か国の外に戻ったときは、展開ボタンに戻す。
      const replacement = buttons.find(button => button.value === focusedValue)
        ?? (countryToggle.hidden ? buttons.find(button => button.value === country) : countryToggle);
      replacement.focus({ preventScroll: true });
      if (countryStrip.contains(replacement)) revealButton(countryStrip, replacement);
    }
  }

  for (let number = 0; number <= 12; number++) {
    const label = number === 0 ? t('all') : ja ? `${number}月` : monthName(number).toUpperCase();
    monthStrip.append(filterButton(number ? String(number) : '', label, false));
  }

  function revealButton(strip, selected) {
    const bounds = strip.getBoundingClientRect();
    const button = selected.getBoundingClientRect();
    if (button.left < bounds.left) strip.scrollLeft += button.left - bounds.left - 4;
    if (button.right > bounds.right) strip.scrollLeft += button.right - bounds.right + 4;
  }

  function updateMonths() {
    for (const button of monthStrip.children) button.setAttribute('aria-pressed', button.value === month);
    revealButton(monthStrip, monthStrip.querySelector('[aria-pressed="true"]'));
  }

  function restore() {
    const params = new URLSearchParams(location.search);
    const code = (params.get('country') ?? '').trim().toUpperCase();
    if (country !== code) total = null;
    country = countryCodes.has(code) ? code : '';
    const requestedMonth = params.get('month') ?? '';
    month = /^(?:[1-9]|1[0-2])$/.test(requestedMonth) ? requestedMonth : '';
    updateCountries();
    updateMonths();
    for (const key of fields) {
      controls[key].value = params.get(key) ?? '';
      if (controls[key].tagName === 'SELECT' && controls[key].selectedIndex < 0) controls[key].selectedIndex = 0;
    }
    const number = params.get('page') ?? '';
    page = /^\d+$/.test(number) && Number(number) >= 1 && Number(number) <= 1000 ? Number(number) : 1;
  }

  function currentParams() {
    const params = new URLSearchParams();
    for (const key of keys) {
      const value = key === 'country' ? country : key === 'month' ? month : controls[key].value.trim();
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
    const parts = /^(\d{4})-(0[1-9]|1[0-2])-(\d{2})(?:$|T)/.exec(value ?? '');
    if (!parts) return null;
    const [, year, month, day] = parts;
    return { year, month: Number(month), day: Number(day) };
  }

  function checkedDate(value) {
    const date = dateParts(value);
    if (!date) return '';
    const { year, month, day } = date;
    return ja ? `${year}年${month}月${day}日` : `${day} ${monthName(month)} ${year}`;
  }

  function editionDate(edition) {
    const start = dateParts(edition?.date_start);
    if (!start) return ['—', t('noDates')];
    const end = dateParts(edition.date_end) ?? start;
    const years = start.year === end.year ? start.year : `${start.year}–${end.year}`;
    if (edition.date_precision === 'year') return [years, ''];
    const monthLabel = value => ja ? `${value.month}月` : monthName(value.month).toUpperCase();
    const sameMonth = start.month === end.month && start.year === end.year;
    if (edition.date_precision === 'month') {
      return [sameMonth ? monthLabel(start) : `${monthLabel(start)}–${monthLabel(end)}`, years];
    }
    const dayLabel = value => ja ? `${value.month}/${value.day}` : `${value.day} ${monthLabel(value)}`;
    const sameDay = sameMonth && start.day === end.day;
    let date = dayLabel(start);
    if (!sameDay) {
      date = sameMonth
        ? ja ? `${date}–${end.day}` : `${start.day}–${dayLabel(end)}`
        : `${date}–${dayLabel(end)}`;
    }
    const weekday = value => weekdayFormatter.format(new Date(Date.UTC(+value.year, value.month - 1, value.day)));
    return [date, `${weekday(start)}${sameDay ? '' : `–${weekday(end)}`} · ${years}`];
  }

  function imageFor(item) {
    if (typeof item.image_url !== 'string') return null;
    const match = /^\/api\/festivals\/([a-z0-9-]+)\/image\?v=[a-f0-9]{8,64}$/.exec(item.image_url);
    if (!match || match[0] !== item.image_url || match[1] !== item.festival_id) return null;
    const image = document.createElement('img');
    image.className = 'finder-image';
    image.alt = '';
    image.loading = 'lazy';
    image.width = 200;
    image.height = 105;
    image.addEventListener('error', () => image.remove(), { once: true });
    image.src = item.image_url;
    return image;
  }

  function externalLink(link, url) {
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener';
  }

  function card(item, grouped) {
    const node = document.createElement('li');
    node.className = 'finder-card';
    const upcoming = item.next_edition?.date_start ? item.next_edition : null;
    const edition = upcoming ?? item.last_edition;
    const [date, dateNote] = editionDate(edition);
    const when = element('div', '');
    when.className = 'finder-when';
    const day = element('p', date);
    day.className = 'finder-date';
    when.append(day);
    const pastLabel = !upcoming && date !== '—' ? t(edition.event_status === 'held' ? 'held' : 'unknown') : '';
    if (pastLabel || dateNote) when.append(element('p', (pastLabel + dateNote).trimEnd()));
    node.append(when);

    const who = element('div', '');
    who.className = 'finder-who';
    who.append(element(grouped ? 'h3' : 'h2', item.name));
    if (ja && item.name_ja && item.name_ja !== item.name) who.append(element('p', item.name_ja));
    if (item.genres.length) {
      const genres = element('p', item.genres.join(t('separator')));
      genres.className = 'finder-genres';
      who.append(genres);
    }
    node.append(who);

    const where = element('div', '');
    where.className = 'finder-where';
    const code = edition?.country || item.country;
    const city = edition?.city || item.city;
    if (code) where.append(element('p', countryName(code)));
    if (city) where.append(element('p', city));
    node.append(where);
    const image = imageFor(item);
    if (image) node.append(image);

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
      link.className = 'finder-action finder-button';
      node.append(link);
    } else {
      const missing = element('p', t('noLink'));
      missing.className = 'finder-action finder-no-link';
      node.append(missing);
    }

    const meta = element('div', '');
    meta.className = 'finder-meta';
    const checked = checkedDate(item.last_verified);
    meta.append(element('span', checked ? t('checked') + checked : t('unchecked')));
    const source = httpUrl(edition?.source_url);
    if (source) {
      const link = element('a', t('source') + source.hostname.replace(/^www\./, ''));
      externalLink(link, source);
      meta.append(link);
    }
    const correction = element('a', t('correction'));
    correction.className = 'finder-correction';
    correction.setAttribute('aria-label', t('cardLink', item.name, correction.textContent));
    const name = item.name.replace(/[\p{Cc}\u2028\u2029]/gu, ' ');
    const subject = encodeURIComponent(t('correctionSubject') + name);
    const body = encodeURIComponent(t('correctionFields')
      + `Festival ID: ${item.festival_id}\r\n${t('correctionPage')}${window.location.href}`);
    correction.href = `mailto:press@techno-japan.media?subject=${subject}&body=${body}`;
    meta.append(correction);
    node.append(meta);
    return node;
  }

  function renderResults(items, eventStatus) {
    if (!items.length) return;
    const fragment = document.createDocumentFragment();
    function listFor(title) {
      if (title) {
        const heading = element('h2', title);
        heading.className = 'finder-month-heading';
        fragment.append(heading);
      }
      const list = document.createElement('ul');
      list.setAttribute('role', 'list');
      fragment.append(list);
      return list;
    }
    if (eventStatus === 'past') {
      const list = listFor();
      list.className = 'finder-past-list';
      list.append(...items.map(item => card(item, false)));
    } else {
      let monthKey;
      let list;
      const undated = [];
      for (const item of items) {
        const start = dateParts(item.next_edition?.date_start);
        if (!start) {
          undated.push(item);
          continue;
        }
        const { year, month } = start;
        const key = `${year}-${month}`;
        if (key !== monthKey) {
          monthKey = key;
          const name = monthFormatter.format(new Date(Date.UTC(+year, month - 1)));
          list = listFor(ja ? `${year}年${name}` : `${name.toUpperCase()} ${year}`);
        }
        list.append(card(item, true));
      }
      if (undated.length) listFor(t('noUpcoming')).append(...undated.map(item => card(item, true)));
    }
    results.replaceChildren(fragment);
  }

  const locationOrigin = location.origin;

  function loading() {
    controller?.abort();
    results.replaceChildren();
    pagination.hidden = true;
    retry.hidden = true;
    clear.hidden = true;
    emptyHint.hidden = true;
    status.className = 'finder-loading';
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
      renderResults(data.items, params.get('status'));
      countryCounts = Array.isArray(data.countries)
        ? new Map(data.countries
          .filter(({ code, count }) => countryCodes.has(code) && Number.isInteger(count) && count > 0)
          .map(({ code, count }) => [code, count]))
        : null;
      total = data.total;
      updateCountries();
      status.className = data.total ? '' : 'finder-message';
      clear.hidden = Boolean(data.total);
      emptyHint.hidden = Boolean(data.total) || ja;
      status.textContent = data.total ? t('count', data.total, data.total.toLocaleString(lang)) : t('empty');
      pagination.hidden = data.pages <= 1 && page === 1;
      previous.disabled = page <= 1;
      next.disabled = page >= Math.min(1000, data.pages);
      pageLabel.textContent = t('page', page, Math.max(data.pages, 1));
    } catch {
      if (signal.aborted) return;
      status.className = 'finder-message';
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
  for (const key of fields.slice(1)) controls[key].addEventListener('change', filterChanged);
  countryStrip.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button) return;
    country = country === button.value ? '' : button.value;
    total = null;
    updateCountries();
    filterChanged();
  });
  countryToggle.addEventListener('click', () => {
    countriesOpen = !countriesOpen;
    updateCountries();
  });
  monthStrip.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button) return;
    month = button.value;
    updateMonths();
    filterChanged();
  });
  clear.addEventListener('click', () => {
    form.reset();
    country = month = '';
    total = null;
    updateCountries();
    updateMonths();
    status.focus();
    filterChanged();
  });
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
