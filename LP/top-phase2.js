/* TOP phase 2: one data model for JA and EN; language is selected at runtime. */
(function () {
  'use strict';
  var esc = window.tjEscapeHtml || function (v) { return String(v == null ? '' : v); };
  var loc = window.tjLocalized || function (p, j, e) { return p || j || e || ''; };
  var asset = window.tjCardAssetPath || function (v) { return v || ''; };
  var srcset = window.tjCardSrcsetAttr || function () { return ''; };
  var heroSrcset = window.tjHeroSrcsetAttr || srcset;
  var tjMagRange = window.tjMagRange || function (value) { var parts = String(value || '').split('/'); var valid = function (date) { return /^\d{4}-\d{2}-\d{2}$/.test(date); }; return parts.length <= 2 && valid(parts[0]) && valid(parts[1] || parts[0]) ? {start: parts[0], end: parts[1] || parts[0]} : null; };
  var tjMagRangeShort = window.tjMagRangeShort || function (range) { return range.start.slice(5).replace('-', '.') + (range.start === range.end ? '' : '–' + range.end.slice(5).replace('-', '.')); };
  var tjMagDot = window.tjMagDot || function (value) { return String(value || '').replace(/-/g, '.'); };
  var tjMagIsUpcoming = window.tjMagIsUpcoming || function (range, date) { return range && range.end >= date; };
  var tjMagSplitTitle = window.tjMagSplitTitle || function (value) { var parts = String(value || '').split(/[|｜]/); return {main: parts[0].trim(), sub: (parts[1] || '').trim()}; };
  var tjMagObjectPosition = window.tjMagObjectPosition || function (value) { return value ? 'object-position:' + value + ';' : ''; };
  var tjMagToday = window.tjMagToday || function () { var now = new Date(); return now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0'); };
  var root = document.getElementById('top-phase2');
  if (!root) return;
  var currentLang = typeof window.TJ_LANG === 'string' ? window.TJ_LANG : document.documentElement.lang;
  var isEn = currentLang === 'en';
  // data-hub.js はトップレベル const を使うため、window のプロパティにはならない。
  // 同じ classic script の字句環境から直接読み、未読込時だけ空配列にする。
  /* 予約公開した記事は publishAt（日本時間）の日付が実際の公開日。data-hub.js の date は
     原稿を作った日のままのことがある。詳細ページは scripts/lib/article-published.mjs が
     同じ規則で読み替える。片方だけ直さないこと（news-phase3.js にも同じ関数がある）。 */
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
  var articles = (typeof ARTICLES !== 'undefined' ? ARTICLES : []).map(function (a) { return a && a.publishAt ? Object.assign({}, a, {date: publishedDate(a)}) : a; }).filter(function (a) { return a && a.id && String(a.status || '').toLowerCase() !== 'draft'; }).sort(function (a, b) { return String(b.date || '').localeCompare(String(a.date || '')); });
  function isNews(a) { return String(a && a.category || '').toUpperCase() === 'NEWS'; }
  var festivals = (typeof FESTIVALS !== 'undefined' ? FESTIVALS : []).map(function (f) { return Object.assign({}, f, {_range: tjMagRange(f.date)}); }).filter(function (f) { return f._range; });
  var artists = typeof ARTISTS !== 'undefined' ? ARTISTS : [], venues = typeof VENUES !== 'undefined' ? VENUES : [], today = tjMagToday();
  var futureFestivals = festivals.filter(function (f) { return tjMagIsUpcoming(f._range, today); }).sort(function (a, b) { return a._range.start.localeCompare(b._range.start); });
  function title(a) { var p = tjMagSplitTitle(loc(a.title, '', a.title_en)); return {h1:p.main, h2:p.sub}; }
  function dateText(d) { return tjMagDot(d); }
  function range(f) { return tjMagRangeShort(f._range); }
  function place(f) { return typeof window.tjMagFestivalPlace === 'function' ? window.tjMagFestivalPlace(f) : [f.location_ja || f.location, f.city].filter(Boolean).join(' · '); }
  function detailHref(type, id) {
    return (isEn ? '/en' : '') + '/' + type + '/' + encodeURIComponent(id) + '.html';
  }
  function img(value, sizes, eager, useHero, position) { var u = asset(value); return '<img src="' + esc(u) + '"' + (useHero ? heroSrcset(value, sizes) : srcset(value, sizes)) + ' alt="" loading="' + (eager ? 'eager' : 'lazy') + '"' + (eager ? ' fetchpriority="high"' : '') + ' decoding="async" style="' + tjMagObjectPosition(position) + '">'; }
  function articleCard(a, cls) {
    var t = title(a);
    var sizes = cls === 'top2-future-card'
      ? '(max-width: 900px) calc(100vw - 32px), 50vw'
      : '(max-width: 900px) 50vw, 33vw';
    return '<a class="top2-card top2-fx ' + cls + '" href="' + detailHref('articles', a.id) + '"><div class="top2-image">'
      + img(a.image, sizes, false, cls === 'top2-future-card') + '</div><span class="top2-card-meta">'
      + esc(a.category || 'STORY') + ' · ' + dateText(a.date) + '</span><h3>' + esc(t.h1) + '</h3>'
      + (t.h2 ? '<p>' + esc(t.h2) + '</p>' : '') + '</a>';
  }
  function articleMeta(a) { var t = title(a); return '<div class="top2-meta"><span class="pill">' + esc(a.category || 'STORY') + '</span> ' + dateText(a.date) + (a.readTime ? ' · ' + esc(a.readTime) + ' min' : '') + '</div><h2 class="top2-panel-title">' + esc(t.h1) + '</h2>' + (t.h2 ? '<p class="top2-panel-sub">' + esc(t.h2) + '</p>' : ''); }
  var nonNews = articles.filter(function (a) { return !isNews(a); });
  var future = nonNews.filter(function (a) { return a.featured === true || String(a.featured).toLowerCase() === 'true'; }).slice(0, 2); if (future.length < 2) future = future.concat(nonNews.filter(function (a) { return String(a.category || '').toUpperCase() === 'GUIDE' && future.indexOf(a) < 0; }).slice(0, 2 - future.length));
  var futureIds = new Set(future.map(function (a) { return a.id; }));
  var leads = articles.filter(function (a) { return !futureIds.has(a.id); }).slice(0, 4);
  var stories = articles.filter(function (a) { return !futureIds.has(a.id) && leads.indexOf(a) < 0; }).slice(0, 6);
  var leadTrack = document.getElementById('top2-lead-track');
  leadTrack.innerHTML = leads.map(function (a, i) {
    return '<a class="top2-panel" href="' + detailHref('articles', a.id) + '"><div class="top2-panel-photo">'
      + img(a.image, '100vw', i === 0, true) + '</div><div class="top2-panel-content">'
      + articleMeta(a) + '</div></a>';
  }).join('');
  document.querySelector('.top2-future-grid').innerHTML = future.map(function (a) { return articleCard(a, 'top2-future-card'); }).join('');
  var newsSection = document.getElementById('top2-news');
  var newsArticles = articles.filter(isNews).slice(0, 5);
  var festivalById = new Map((typeof FESTIVALS !== 'undefined' ? FESTIVALS : []).map(function (f) { return [String(f.id), f]; }));
  newsSection.hidden = newsArticles.length === 0;
  document.getElementById('top2-news-list').innerHTML = newsArticles.map(function (a) {
    var festival = festivalById.get(String(a.festivalId || '').trim());
    var festivalName = festival ? loc(festival.name, '', festival.name_en) : '';
    return '<li><a class="top2-news-row" href="' + detailHref('articles', a.id) + '"><time datetime="' + esc(a.date || '') + '">' + esc(dateText(a.date)) + '</time><span class="top2-news-title">' + esc(title(a).h1) + '</span>' + (festivalName ? '<span class="top2-news-festival">' + esc(festivalName) + '</span>' : '') + '</a></li>';
  }).join('');
  document.querySelector('.top2-story-grid').innerHTML = stories.map(function (a) { return articleCard(a, 'top2-story-card'); }).join('');
  function festivalCard(f) {
    var type = String(f.type || 'festival').toLowerCase();
    var location = place(f);
    return '<a class="top2-festival-card top2-fx" data-type="' + esc(type) + '" href="'
      + detailHref('festivals', f.id) + '"><div class="top2-image">'
      + img(f.image, '(max-width: 760px) 240px, 33vw', false, false, f.imagePosition)
      + '</div><div class="top2-festival-meta"><div class="top2-date">' + range(f)
      + '</div><span class="top2-kind">' + esc(type) + '</span></div><h3>'
      + esc(loc(f.name, '', f.name_en)) + '</h3><p>' + esc(location) + '</p></a>';
  }
  function addDays(date, days) { var parts = date.split('-').map(Number); var value = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2])); value.setUTCDate(value.getUTCDate() + days); return value.toISOString().slice(0, 10); }
  var weekEnd = addDays(today, 6);
  function renderFestivals(filter) {
    var selected = futureFestivals.filter(function (f) {
      if (filter === 'all') return true;
      if (filter === 'week') return f._range.start <= weekEnd && f._range.end >= today;
      return String(f.type || '').toLowerCase() === filter;
    });
    var list = selected.slice(0, 6);
    var grid = document.querySelector('.top2-festival-grid');
    var emptyMessage = filter === 'week'
      ? (isEn ? 'No events this week.' : '今週開催のイベントはありません。')
      : (isEn ? 'No upcoming events.' : '開催予定のイベントはありません。');
    grid.innerHTML = list.length ? list.map(festivalCard).join('') : '<p class="top2-empty">' + emptyMessage + '</p>';
    var label = filter === 'week' ? 'this week' : filter === 'all' ? 'upcoming' : filter;
    document.querySelector('.top2-upcoming-count').textContent = selected.length + ' events · ' + label;
    observe();
  }
  renderFestivals('all'); root.querySelectorAll('.top2-chips .chip').forEach(function (b) { b.addEventListener('click', function () { root.querySelectorAll('.top2-chips .chip').forEach(function (x) { x.classList.remove('is-on'); }); b.classList.add('is-on'); renderFestivals(b.dataset.filter); }); });
  var index = festivals.slice().sort(function (a, b) {
    var af = tjMagIsUpcoming(a._range, today);
    var bf = tjMagIsUpcoming(b._range, today);
    return af !== bf ? (af ? -1 : 1) : (af ? a._range.start.localeCompare(b._range.start) : b._range.start.localeCompare(a._range.start));
  }).slice(0, 8);
  document.querySelector('.top2-index-table').innerHTML = '<div class="top2-index-row"><span>Date</span><span>Festival</span><span class="top2-location">Location</span><span class="top2-type">Type</span><span>Status</span></div>'
    + index.map(function (f) {
      var upcoming = tjMagIsUpcoming(f._range, today);
      var city = String(f.city || '').toUpperCase();
      return '<a class="top2-index-row" href="' + detailHref('festivals', f.id) + '"><span>' + range(f)
        + '</span><span>' + esc(loc(f.name, '', f.name_en)) + '</span><span class="top2-location">'
        + esc(place(f)) + '</span><span class="top2-type">' + esc(f.type || 'Festival')
        + '</span><span class="top2-status ' + (upcoming ? 'is-future' : 'is-archive') + '" data-city="'
        + esc(city) + '">' + (upcoming ? 'UPCOMING' : 'ARCHIVE') + '</span></a>';
    }).join('');
  var nextByArtist = window.tjMagNextAppearances(artists, festivals, today); var pool = artists.filter(function (a) { return nextByArtist.has(a.id) && a.image; }).sort(function (a, b) { return nextByArtist.get(a.id).range.start.localeCompare(nextByArtist.get(b.id).range.start); }).slice(0, 12);
  var backupPool = artists.filter(function (a) { return a.image && pool.indexOf(a) < 0; }); var shown = [];
  function shuffle(list) { return list.slice().sort(function () { return Math.random() - .5; }); }
  function renderArtists() {
    var planned = shuffle(pool).slice(0, 6);
    var backups = planned.length < 6 ? shuffle(backupPool).slice(0, 6 - planned.length) : [];
    shown = planned.concat(backups);
    document.querySelector('.top2-artist-grid').innerHTML = shown.map(function (a) {
      var item = nextByArtist.get(a.id);
      var sub = item
        ? loc(item.festival.name, '', item.festival.name_en) + ' · ' + tjMagRangeShort(item.range)
        : [a.genre, a.city].filter(Boolean).join(' · ');
      return '<a class="top2-card top2-artist-card top2-fx" href="' + detailHref('artists', a.id)
        + '"><div class="top2-image">' + img(a.image, '(max-width: 760px) 30vw, 14vw', false, false, a.imagePosition)
        + '</div><h3>' + esc(loc(a.name, '', a.name_en)) + '</h3><p>'
        + esc(sub) + '</p></a>';
    }).join('');
    observe();
  }
  renderArtists(); root.querySelector('.top2-shuffle').addEventListener('click', renderArtists);
  var venueList = shuffle(venues.filter(function (v) { return v.image; })).slice(0, 6);
  document.querySelector('.top2-venue-list').innerHTML = venueList.map(function (v) {
    return '<a class="top2-venue-card top2-fx" href="' + detailHref('venues', v.id) + '"><div class="top2-image">'
      + img(v.image, '96px', false, false, v.imagePosition) + '</div><div><h3>'
      + esc(loc(v.name, '', v.name_en)) + '</h3><p>' + esc([v.area, v.city, v.type].filter(Boolean).join(' · '))
      + '</p></div></a>';
  }).join('');
  if (typeof window.tjMagNewsletter === 'function') window.tjMagNewsletter(root.querySelector('[data-tj-newsletter]'));
  var leadCarousel = window.tjMagPinnedCarousel({
    section: document.getElementById('top2-lead'),
    sticky: document.querySelector('.top2-lead-sticky'),
    track: leadTrack,
    panels: leadTrack.querySelectorAll('.top2-panel'),
    dwell: .1,
    startDwell: .1,
    endDwell: .15,
    shift: 14,
    scale: 1.16,
    dimScale: .28,
    stickyTop: function () {
      return parseFloat(window.getComputedStyle(document.querySelector('.top2-lead-sticky')).top) || 0;
    },
    startAt: 0,
    onIndex: function (panel) {
      document.getElementById('top2-counter').textContent = String(Math.min(4, panel + 1)).padStart(2, '0') + ' / 04';
      document.getElementById('top2-dots').innerHTML = [0,1,2,3].map(function (i) {
        return '<i class="top2-dot ' + (i === panel ? 'is-on' : '') + '"></i>';
      }).join('');
    }
  });
  if (leadCarousel.reduced) document.querySelector('.top2-lead').classList.add('is-reduced');
  function observe() { if (!('IntersectionObserver' in window)) { root.querySelectorAll('.top2-fx').forEach(function (x) { x.classList.add('is-in'); }); return; } var io = new IntersectionObserver(function (es) { es.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add('is-in'); io.unobserve(e.target); } }); }, {rootMargin:'0px 0px -8%'}); root.querySelectorAll('.top2-fx:not(.is-in)').forEach(function (x) { io.observe(x); }); }
  observe();
})();
