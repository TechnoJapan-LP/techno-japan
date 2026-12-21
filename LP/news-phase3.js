(() => {
  'use strict';

  const NEWS_HUB_STATE_KEY = 'tj:news-hub-state:v1';
  const NEWS_QUERY_KEYS = ['category', 'region', 'tag', 'limit', 'sort'];
  const isEnglish = document.documentElement.lang === 'en';
  /* 予約公開した記事は publishAt（日本時間）の日付が実際の公開日。data-hub.js の date は
     原稿を作った日のままのことがある。詳細ページは scripts/lib/article-published.mjs が
     同じ規則で読み替える。片方だけ直さないこと（top-phase2.js にも同じ関数がある）。 */
  function publishedDate(article) {
    var raw = String(article && article.publishAt || '').trim();
    var normalized = '';
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(raw)) normalized = raw + ':00+09:00';
    else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(raw)) normalized = raw + '+09:00';
    else if (/^\d{4}-\d{2}-\d{2}T/.test(raw) && /Z$|[+-]\d{2}:?\d{2}$/.test(raw)) normalized = raw;
    var time = normalized ? Date.parse(normalized) : NaN;
    return isNaN(time) ? String(article && article.date || '') : new Date(time + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
  }
  const published = (typeof ARTICLES !== 'undefined' ? ARTICLES : [])
    .map((article) => (article && article.publishAt ? { ...article, date: publishedDate(article) } : article))
    .filter((article) => String(article?.status || '').toLowerCase() !== 'draft');
  const state = { category: 'ALL', region: 'ALL', tag: null, sort: 'latest', visible: 12 };
  /* 分け方（2026-12 読みやすさ改修 ユニット4）。名前と地域の表は magazine.js の TJ_TAXONOMY（1か所）。 */
  const TAX = window.TJ_TAXONOMY || { categories: [], regions: [], tags: [] };
  const festivalsById = new Map((typeof FESTIVALS !== 'undefined' ? FESTIVALS : []).map((festival) => [String(festival.id), festival]));
  const regionCache = new Map();
  const regionsOf = (article) => {
    if (!regionCache.has(article.id)) regionCache.set(article.id, typeof tjArticleRegions === 'function' ? tjArticleRegions(article, festivalsById) : []);
    return regionCache.get(article.id);
  };
  const categoryName = (value) => (typeof tjTaxCategoryName === 'function' ? tjTaxCategoryName(value) : String(value || ''));
  const taxLabel = (item) => (typeof tjTaxLabel === 'function' ? tjTaxLabel(item) : escapeHtml(item?.en || ''));
  let popularity = null;
  let popularityError = false;
  let popularityLoading = false;

  const escapeHtml = (value) => (
    typeof tjEscapeHtml === 'function'
      ? tjEscapeHtml(String(value ?? ''))
      : String(value ?? '').replace(/[&<>"']/g, (character) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
      }[character]))
  );

  const localized = (article, key) => (
    typeof tjLocalized === 'function'
      ? tjLocalized(article[key], '', article[`${key}_en`])
      : (isEnglish ? (article[`${key}_en`] || article[key] || '') : (article[key] || article[`${key}_en`] || ''))
  );

  const articleDetailHref = (article) => `${isEnglish ? '/en' : ''}/articles/${encodeURIComponent(article.id)}.html`;
  const sortNewest = (left, right) => String(right.date || '').localeCompare(String(left.date || ''));
  const sortPopular = (left, right) => {
    const views = (article) => popularity?.viewsById.get(String(article.id)) || 0;
    return views(right) - views(left) || sortNewest(left, right);
  };
  const dateDots = (date) => tjMagDot(date);
  const latestDate = () => dateDots([...published].sort(sortNewest)[0]?.date);

  function splitTitle(value) {
    const parts = tjMagSplitTitle(value);
    return { title: parts.main, sub: parts.sub };
  }

  function titleMarkup(article, headingTag) {
    const parts = splitTitle(localized(article, 'title'));
    const shortTitle = typeof tjNoBreakNames === 'function' ? tjNoBreakNames(parts.title) : escapeHtml(parts.title);
    return `<${headingTag} class="disp news-title"><span class="news-title-main">${shortTitle}</span></${headingTag}>${parts.sub ? `<p class="sub news-title-sub">${escapeHtml(parts.sub)}</p>` : ''}`;
  }

  function imageMarkup(article, kind, eager = false) {
    if (!article.image) return '<span class="news-image-placeholder" aria-hidden="true"></span>';
    const sizes = {
      lead: '(max-width: 900px) calc(100vw - 32px), 58vw',
      wide: '(max-width: 900px) calc(100vw - 32px), (max-width: 1360px) calc(50vw - 60px), 620px',
      three: '(max-width: 900px) calc(100vw - 32px), (max-width: 1360px) calc(33vw - 40px), 405px',
      list: '(max-width: 900px) 120px, 260px',
    }[kind];
    const src = typeof tjCardAssetPath === 'function' ? tjCardAssetPath(article.image) : article.image;
    const srcset = kind === 'list' ? tjCardSrcsetAttr(article.image, sizes) : tjHeroSrcsetAttr(article.image, sizes);
    const dimensions = typeof tjImageSizeAttrs === 'function' ? tjImageSizeAttrs(article.image) : '';
    return `<img ${dimensions}${srcset} src="${escapeHtml(src)}" loading="${eager ? 'eager' : 'lazy'}"${eager ? ' fetchpriority="high"' : ''} decoding="async" alt="${escapeHtml(localized(article, 'title'))}">`;
  }

  function metaMarkup(article, featured = false) {
    return `<div class="mono red news-meta">${featured ? 'Feature · ' : ''}${escapeHtml(categoryName(article.category))} · ${escapeHtml(dateDots(article.date))}</div>`;
  }

  function cardMarkup(article, kind, featured = false, index = 0) {
    const className = kind === 'list' ? 'news-list-card news-card' : `news-card news-${kind}-card`;
    const copy = `${metaMarkup(article, featured)}
  ${titleMarkup(article, 'h3')}`;
    return `<a class="${className}" href="${articleDetailHref(article)}" data-article-detail-link>
  <div class="news-image news-image-${kind}">${imageMarkup(article, kind)}</div>
  ${kind === 'list' ? `<div class="news-list-copy">${copy}</div>` : copy}
</a>`;
  }

  function sanitizeTag(raw) {
    const value = String(raw == null ? '' : raw).trim();
    if (!value || value.length > 64) return null;
    const known = new Set(published.flatMap((article) => Array.isArray(article.tags) ? article.tags.map(String) : []));
    const existing = [...known].find((tag) => tag.toLowerCase() === value.toLowerCase());
    if (existing) return existing;
    return /^[\w-]+$/.test(value) ? value : null;
  }

  function readStateFromUrl() {
    const params = new URLSearchParams(location.search);
    if (params.get('category')) state.category = params.get('category').toUpperCase();
    const region = String(params.get('region') || '').toLowerCase();
    if (TAX.regions.some((item) => item.value === region)) state.region = region;
    if (params.get('tag')) state.tag = sanitizeTag(params.get('tag'));
    const limit = Number(params.get('limit'));
    if (Number.isInteger(limit) && limit >= 12) state.visible = limit;
    if (params.get('sort') === 'popular') state.sort = 'popular';
    const articleMatch = location.hash.match(/^#article\/([^/?#]+)/);
    if (articleMatch) {
      const id = decodeURIComponent(articleMatch[1]);
      const article = published.find((item) => item.id === id);
      location.replace(article ? articleDetailHref(article) : `/articles/${encodeURIComponent(id)}.html`);
      return false;
    }
    if (location.hash.startsWith('#tag/')) {
      state.tag = sanitizeTag(decodeURIComponent(location.hash.slice(5)));
      state.category = 'ALL';
      syncUrl();
    }
    return true;
  }

  /* push: 絞り込みのリンクを押した時は履歴を1つ足す（戻るで前の絞り込みに戻れる。段B の直し）。それ以外は置き換える。 */
  function syncUrl(push = false) {
    const url = new URL(location.href);
    NEWS_QUERY_KEYS.forEach((key) => url.searchParams.delete(key));
    if (state.category !== 'ALL') url.searchParams.set('category', state.category);
    if (state.region !== 'ALL') url.searchParams.set('region', state.region);
    if (state.tag) url.searchParams.set('tag', state.tag);
    if (state.sort === 'popular') url.searchParams.set('sort', 'popular');
    if (state.visible > 12) url.searchParams.set('limit', String(state.visible));
    url.hash = '';
    if (push && url.href !== location.href) history.pushState(null, '', url);
    else history.replaceState(null, '', url);
  }

  function saveHubState() {
    sessionStorage.setItem(NEWS_HUB_STATE_KEY, JSON.stringify({ url: location.href, scrollY, savedAt: Date.now() }));
  }

  function restoreHubScroll() {
    try {
      const saved = JSON.parse(sessionStorage.getItem(NEWS_HUB_STATE_KEY) || 'null');
      if (!saved || saved.url !== location.href || Date.now() - saved.savedAt > 30 * 60 * 1000) return;
      sessionStorage.removeItem(NEWS_HUB_STATE_KEY);
      requestAnimationFrame(() => requestAnimationFrame(() => scrollTo(0, saved.scrollY)));
    } catch (_) {
      // sessionStorage が使えない環境では復元を省略する。
    }
  }

  const matchesCategory = (article, category = state.category) => category === 'ALL' || String(article.category || '').toUpperCase() === category;
  const matchesRegion = (article, region = state.region) => region === 'ALL' || regionsOf(article).includes(region);
  const matchesTag = (article) => !state.tag || (Array.isArray(article.tags) && article.tags.some((tag) => String(tag).toLowerCase() === state.tag.toLowerCase()));

  function filteredArticles() {
    return [...published].sort(state.sort === 'popular' && popularity ? sortPopular : sortNewest)
      .filter((article) => matchesCategory(article) && matchesRegion(article) && matchesTag(article));
  }

  /* 絞り込みのリンク先。JS が無くても辿れるよう、ボタンは <a href> で出す（SEO A9）。
     canonical は news.html のまま（新しいページは作らない）。 */
  function filterHref(changes) {
    const next = { ...state, ...changes };
    const url = new URL(location.pathname, location.origin);
    if (next.category !== 'ALL') url.searchParams.set('category', next.category);
    if (next.region !== 'ALL') url.searchParams.set('region', next.region);
    if (next.tag) url.searchParams.set('tag', next.tag);
    if (next.sort === 'popular') url.searchParams.set('sort', 'popular');
    return url.pathname + url.search;
  }

  /* 件数が0の時は数字を出さない（選んだ札に「0」と出さない。2026-12 読みやすさ改修 ユニットF）。 */
  function chipLink(attr, value, label, count, active, href) {
    return `<a class="chip tax-chip${active ? ' is-active' : ''}" href="${escapeHtml(href)}" ${attr}="${escapeHtml(value)}"${active ? ' aria-current="true"' : ''}>${label}${!count ? '' : ` <span class="tax-count">${count}</span>`}</a>`;
  }

  function renderCategoryNav() {
    const nav = document.getElementById('category-nav');
    // 種類: 決まった順（ニュース → フェス・レイヴ → インタビュー → レポート → ガイド）。表に無い種類は後ろに値のまま。
    // 件数は地域とタグの絞り込みを掛けた後で数える。0件の種類は出さない（選んでいる物だけは残す）。
    const pool = published.filter((article) => matchesRegion(article) && matchesTag(article));
    const values = [...TAX.categories.map((item) => item.value), ...new Set(published.map((article) => String(article.category || '').toUpperCase()).filter(Boolean))]
      .filter((value, index, list) => list.indexOf(value) === index);
    const countOf = (value) => pool.filter((article) => matchesCategory(article, value)).length;
    const knownTag = state.tag ? TAX.tags.find((item) => item.value === state.tag.toLowerCase()) : null;
    const tagChip = state.tag
      ? `<button class="chip is-active tag-filter-chip" type="button" data-clear-tag aria-label="${isEnglish ? 'Clear tag filter' : 'タグの絞り込みを解除'}" aria-pressed="true">${knownTag ? taxLabel(knownTag) : `#${escapeHtml(state.tag)}`} ×</button>`
      : '';
    const allLabel = isEnglish ? 'All' : 'すべて';
    nav.innerHTML = `${tagChip}${chipLink('data-category', 'ALL', allLabel, pool.length, state.category === 'ALL' && !state.tag, filterHref({ category: 'ALL', tag: null }))}${values.map((value) => {
      const count = countOf(value);
      if (!count && state.category !== value) return '';
      const item = TAX.categories.find((category) => category.value === value);
      return chipLink('data-category', value, item ? taxLabel(item) : escapeHtml(value), count, state.category === value, filterHref({ category: value }));
    }).join('')}`;
    const desc = document.getElementById('news-category-desc');
    if (desc) {
      const item = TAX.categories.find((category) => category.value === state.category);
      desc.hidden = !item;
      desc.textContent = item ? (isEnglish ? item.enDesc : item.jaDesc) : '';
    }
    const regionNav = document.getElementById('region-nav');
    if (regionNav) {
      const regionPool = published.filter((article) => matchesCategory(article) && matchesTag(article));
      const chips = TAX.regions.map((item) => {
        const count = regionPool.filter((article) => matchesRegion(article, item.value)).length;
        if (!count && state.region !== item.value) return '';
        return chipLink('data-region', item.value, taxLabel(item), count, state.region === item.value, filterHref({ region: item.value }));
      }).join('');
      regionNav.innerHTML = `<span class="tax-label">${isEnglish ? 'Region' : '地域 <span class="tj-en">REGION</span>'}</span>${chipLink('data-region', 'ALL', allLabel, regionPool.length, state.region === 'ALL', filterHref({ region: 'ALL' }))}${chips}`;
    }
    const sort = document.getElementById('news-sort');
    if (sort) {
      sort.innerHTML = `<button class="mono${state.sort === 'latest' ? ' is-active' : ''}" type="button" data-sort="latest" aria-pressed="${state.sort === 'latest'}">Latest</button>`
        + `<button class="mono${state.sort === 'popular' ? ' is-active' : ''}" type="button" data-sort="popular" aria-pressed="${state.sort === 'popular'}">Popular</button>`;
    }
    const note = document.getElementById('news-popularity-note');
    if (note) {
      note.hidden = state.sort !== 'popular';
      note.textContent = state.sort !== 'popular'
        ? ''
        : popularityError || !popularity
          ? (isEnglish ? 'Popularity data is not ready yet (showing latest).' : '集計データを準備中です（新着順で表示しています）')
          : (isEnglish ? `Most read in the last 30 days · Updated ${popularity.updated}` : `過去30日の閲覧数順 · 更新 ${popularity.updated}`);
    }
  }

  function render() {
    const items = filteredArticles();
    const visible = items.slice(0, state.visible);
    const lead = visible[0];
    const wide = visible.slice(1, 3);
    const pool = visible.slice(3);
    const featured = pool.filter((article) => article.featured === true);
    const regular = pool.filter((article) => article.featured !== true);
    const three = [...featured, ...regular].slice(0, 3);
    const used = new Set([...(lead ? [lead] : []), ...wide, ...three].map((article) => article.id));
    const rest = visible.filter((article) => !used.has(article.id));
    const empty = isEnglish ? 'No stories match these filters.' : 'この条件の記事はありません。';
    document.getElementById('news-count').textContent = `${items.length} stories`;
    document.getElementById('news-updated').textContent = `Updated ${latestDate()}`;
    renderCategoryNav();
    document.getElementById('news-featured').innerHTML = lead
      ? `<a class="news-lead" href="${articleDetailHref(lead)}" data-article-detail-link>
  <div class="news-image news-image-lead">${imageMarkup(lead, 'lead', true)}</div>
  <div class="news-copy">
    <div class="news-meta"><span class="pill">${escapeHtml(categoryName(lead.category))}</span><span class="mono">${escapeHtml(dateDots(lead.date))}</span></div>
    ${titleMarkup(lead, 'h2')}
    ${localized(lead, 'excerpt') ? `<p class="news-excerpt">${escapeHtml(localized(lead, 'excerpt'))}</p>` : ''}
    <span class="mono news-read">Read →</span>
  </div>
</a>`
      : `<p class="news-empty">${empty}</p>`;
    document.getElementById('news-two-section').innerHTML = wide.length
      ? `<div class="news-grid">${wide.map((article, index) => cardMarkup(article, 'wide', false, index)).join('')}</div>` : '';
    document.getElementById('news-three-section').innerHTML = three.length
      ? `<div class="news-three">${three.map((article, index) => cardMarkup(article, 'three', state.sort !== 'popular' && article.featured === true, index)).join('')}</div>` : '';
    document.getElementById('feed-grid').innerHTML = rest.map((article) => cardMarkup(article, 'list')).join('');
    document.getElementById('news-shown').textContent = `${Math.min(state.visible, items.length)} / ${items.length}`;
    document.getElementById('load-more-btn').hidden = state.visible >= items.length;
    bindArticleNavigation();
    window.tjBindCursorExpand?.('a, button');
    document.documentElement.classList.add('tj-news-rendered');
    document.documentElement.classList.remove('tj-news-hydrating');
  }

  function bindArticleNavigation() {
    document.querySelectorAll('[data-article-detail-link]:not([data-news-state-bound])').forEach((link) => {
      link.dataset.newsStateBound = 'true';
      link.addEventListener('click', saveHubState);
    });
  }

  /* 絞り込みのリンクは同じページの中で描き直す（行き先は同じ一覧なので、遷移を止めても詳細ページへの導線は変わらない）。
     新しいタブで開く操作（Cmd・Ctrl・Shift・中ボタン）は止めない。 */
  const plainClick = (event) => !(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button > 0);
  function onFilterClick(event) {
    const control = event.target.closest('a[data-category], a[data-region], button');
    if (!control) return;
    if (control.tagName === 'A') {
      if (!plainClick(event)) return;
      event.preventDefault();
    }
    if (control.hasAttribute('data-clear-tag')) state.tag = null;
    if (control.dataset.category) {
      state.category = control.dataset.category;
      if (state.category === 'ALL') state.tag = null;
    }
    if (control.dataset.region) state.region = control.dataset.region;
    if (control.dataset.sort) state.sort = control.dataset.sort;
    state.visible = 12;
    syncUrl(control.tagName === 'A');
    render();
  }
  /* 戻る・進むで来た時は、アドレスの絞り込みを読み直して描き直す。 */
  addEventListener('popstate', () => {
    Object.assign(state, { category: 'ALL', region: 'ALL', tag: null, sort: 'latest', visible: 12 });
    if (readStateFromUrl()) { render(); loadPopularity(); }
  });
  document.getElementById('category-nav').addEventListener('click', onFilterClick);
  document.getElementById('region-nav')?.addEventListener('click', onFilterClick);
  document.getElementById('news-sort')?.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-sort]');
    if (!button) return;
    state.sort = button.dataset.sort;
    state.visible = 12;
    syncUrl();
    render();
    loadPopularity();
  });
  document.getElementById('load-more-btn').addEventListener('click', () => {
    state.visible += 6;
    syncUrl();
    render();
  });
  if (typeof tjMagNewsletter === 'function') tjMagNewsletter(document.getElementById('news-newsletter'));

  function loadPopularity() {
    if (state.sort !== 'popular' || popularity || popularityLoading || popularityError) return;
    popularityLoading = true;
    fetch('/data/popular.json', { credentials: 'same-origin' })
      .then((response) => {
        if (!response.ok) throw new Error(`popular.json: ${response.status}`);
        return response.json();
      })
      .then((data) => {
        const items = Array.isArray(data.items) ? data.items : [];
        const date = String(data.generatedAt || '').slice(0, 10).replace(/-/g, '.');
        if (!items.length || !date) throw new Error('popular.json has no usable items');
        popularity = { viewsById: new Map(items.map((item) => [String(item.id), Number(item.views) || 0])), updated: date };
        popularityLoading = false;
        render();
      })
      .catch(() => {
        popularityLoading = false;
        popularityError = true;
        render();
      });
  }

  if (readStateFromUrl()) {
    render();
    loadPopularity();
    addEventListener('pageshow', restoreHubScroll);
  } else {
    document.documentElement.classList.add('tj-news-rendered');
    document.documentElement.classList.remove('tj-news-hydrating');
  }
})();
