(() => {
  'use strict';

  const NEWS_HUB_STATE_KEY = 'tj:news-hub-state:v1';
  const NEWS_QUERY_KEYS = ['category', 'tag', 'limit', 'sort'];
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
  const state = { category: 'ALL', tag: null, sort: 'latest', visible: 12 };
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
    return `<div class="mono red news-meta">${featured ? 'Feature · ' : ''}${escapeHtml(article.category || '')} · ${escapeHtml(dateDots(article.date))}</div>`;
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

  function syncUrl() {
    const url = new URL(location.href);
    NEWS_QUERY_KEYS.forEach((key) => url.searchParams.delete(key));
    if (state.category !== 'ALL') url.searchParams.set('category', state.category);
    if (state.tag) url.searchParams.set('tag', state.tag);
    if (state.sort === 'popular') url.searchParams.set('sort', 'popular');
    if (state.visible > 12) url.searchParams.set('limit', String(state.visible));
    url.hash = '';
    history.replaceState(null, '', url);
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

  function filteredArticles() {
    return [...published].sort(state.sort === 'popular' && popularity ? sortPopular : sortNewest).filter((article) => {
      const categoryMatches = state.category === 'ALL'
        ? true
        : String(article.category || '').toUpperCase() === state.category;
      const tagMatches = !state.tag || (Array.isArray(article.tags) && article.tags.some((tag) => String(tag).toLowerCase() === state.tag.toLowerCase()));
      return categoryMatches && tagMatches;
    });
  }

  function renderCategoryNav() {
    const nav = document.getElementById('category-nav');
    const categories = ['ALL', ...new Set(published.map((article) => String(article.category || '').toUpperCase()).filter(Boolean))];
    const tagChip = state.tag
      ? `<button class="chip is-active tag-filter-chip" type="button" data-clear-tag aria-label="${isEnglish ? 'Clear tag filter' : 'タグの絞り込みを解除'}" aria-pressed="true">#${escapeHtml(state.tag)} ×</button>`
      : '';
    nav.innerHTML = `${tagChip}${categories.map((category) => `<button class="chip${state.category === category && !state.tag ? ' is-active' : ''}" type="button" data-category="${escapeHtml(category)}" aria-pressed="${state.category === category && !state.tag}">${escapeHtml(category)}</button>`).join('')}`;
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
    const empty = isEnglish ? 'No stories in this category.' : 'このカテゴリの記事はありません。';
    document.getElementById('news-count').textContent = `${items.length} stories`;
    document.getElementById('news-updated').textContent = `Updated ${latestDate()}`;
    renderCategoryNav();
    document.getElementById('news-featured').innerHTML = lead
      ? `<a class="news-lead" href="${articleDetailHref(lead)}" data-article-detail-link>
  <div class="news-image news-image-lead">${imageMarkup(lead, 'lead', true)}</div>
  <div class="news-copy">
    <div class="news-meta"><span class="pill">${escapeHtml(lead.category || '')}</span><span class="mono">${escapeHtml(dateDots(lead.date))}</span></div>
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

  document.getElementById('category-nav').addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button) return;
    if (button.hasAttribute('data-clear-tag')) state.tag = null;
    if (button.dataset.category) {
      state.category = button.dataset.category;
      if (state.category === 'ALL') state.tag = null;
    }
    if (button.dataset.sort) state.sort = button.dataset.sort;
    state.visible = 12;
    syncUrl();
    render();
  });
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
