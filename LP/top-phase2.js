/* TOP: one data model for JA and EN; language is selected at runtime.
   2026-12 読みやすさ改修: 5秒の演出・横に流れる4枚・流れる文字をやめ、
   「何のサイトかの1行と件数 → 主役1本＋新着4本 → これからのフェス・レイヴ → 読み物 → ツアーの枠」に並べ直した。 */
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
  var tjMagSplitTitle = window.tjMagSplitTitle || function (value) { var parts = String(value || '').split(/[|｜]/); return {main: parts[0].trim(), sub: (parts[1] || '').trim()}; };
  var tjMagObjectPosition = window.tjMagObjectPosition || function (value) { return value ? 'object-position:' + value + ';' : ''; };
  var tjMagTodayJst = window.tjMagTodayJst || function () { return new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10); };
  var tjMagPeriodRange = window.tjMagPeriodRange || function () { return null; };
  var root = document.getElementById('top-phase2');
  if (!root) return;
  var currentLang = typeof window.TJ_LANG === 'string' ? window.TJ_LANG : document.documentElement.lang;
  var isEn = currentLang === 'en';
  var prefix = isEn ? '/en' : '';
  // data-hub.js はトップレベル const を使うため、window のプロパティにはならない。
  // 同じ classic script の字句環境から直接読み、未読込時だけ空配列にする。
  var articles = (typeof ARTICLES !== 'undefined' ? ARTICLES : []).filter(function (a) { return a && a.id && String(a.status || '').toLowerCase() !== 'draft'; }).sort(function (a, b) { return String(b.date || '').localeCompare(String(a.date || '')); });
  var allFestivals = typeof FESTIVALS !== 'undefined' ? FESTIVALS : [];
  var festivals = allFestivals.map(function (f) { return Object.assign({}, f, {_range: tjMagRange(f.date)}); }).filter(function (f) { return f._range; });
  var artists = typeof ARTISTS !== 'undefined' ? ARTISTS : [], venues = typeof VENUES !== 'undefined' ? VENUES : [];
  var today = tjMagTodayJst();
  var futureFestivals = festivals.filter(function (f) { return f._range.end >= today; }).sort(function (a, b) { return a._range.start.localeCompare(b._range.start); });

  /* 記事の種類。データの値（NEWS など）は変えず、見せる名前だけを変える（分け方の設計.md §3）。 */
  var CATEGORIES = [
    {value: 'NEWS', ja: 'ニュース', en: 'NEWS', enLabel: 'News', enName: 'News', jaDesc: '出演者の発表や開催の決定など、決まった事を短く伝える', enDesc: 'Line-ups, dates and announcements, kept short'},
    {value: 'FESTIVAL&RAVE', ja: 'フェス・レイヴ', en: 'FESTIVAL & RAVE', enLabel: 'Festival & Rave', enName: 'Festivals & Raves', jaDesc: '開催前に、日程・場所・出演者・行き方をまとめた紹介', enDesc: 'Before the gates open: dates, site, line-up and how to get there'},
    {value: 'INTERVIEW', ja: 'インタビュー', en: 'INTERVIEW', enLabel: 'Interview', enName: 'Interviews', jaDesc: 'アーティストや主催者に話を聞いた記事', enDesc: 'Conversations with artists and organisers'},
    {value: 'REPORT', ja: 'レポート', en: 'REPORT', enLabel: 'Report', enName: 'Reports', jaDesc: '現場に行って見た事を書いた記事', enDesc: 'What we saw on the floor'},
    {value: 'GUIDE', ja: 'ガイド', en: 'GUIDE', enLabel: 'Guide', enName: 'Guides', jaDesc: '月ごとのフェスのまとめと、街やクラブの作法の案内', enDesc: 'Monthly round-ups, and how clubbing works in Japan'}
  ];
  function categoryOf(a) { var value = String(a && a.category || '').toUpperCase(); return CATEGORIES.filter(function (c) { return c.value === value; })[0] || null; }
  function categoryLabel(a, long) {
    var c = categoryOf(a);
    if (!c) return esc(a && a.category || 'STORY');
    if (isEn) return esc(c.enLabel);
    return esc(c.ja) + (long ? ' <span class="top2-en">' + esc(c.en) + '</span>' : '');
  }
  function title(a) { var p = tjMagSplitTitle(loc(a.title, '', a.title_en)); return {main: p.main, sub: p.sub}; }
  function dateText(d) { return tjMagDot(d); }
  function detailHref(type, id) { return prefix + '/' + type + '/' + encodeURIComponent(id) + '.html'; }
  function img(value, sizes, eager, useHero, position, width, height) {
    var u = asset(value);
    return '<img src="' + esc(u) + '"' + (useHero ? heroSrcset(value, sizes) : srcset(value, sizes)) + ' alt=""'
      + (width ? ' width="' + width + '" height="' + height + '"' : '')
      + ' loading="' + (eager ? 'eager' : 'lazy') + '"' + (eager ? ' fetchpriority="high"' : '')
      + ' decoding="async" style="' + tjMagObjectPosition(position) + '">';
  }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }

  /* 1. 件数の1行（数はデータから数える。手で書かない）。 */
  var counts = document.getElementById('top2-counts');
  if (counts) {
    counts.innerHTML = isEn
      ? '<span>Listed</span> <a href="' + prefix + '/festivals.html">' + plural(allFestivals.length, 'festival', 'festivals') + '</a> · <a href="' + prefix + '/artists.html">' + plural(artists.length, 'artist', 'artists') + '</a> · <a href="' + prefix + '/venues.html">' + plural(venues.length, 'venue', 'venues') + '</a>'
      : '<span>掲載中</span> <a href="/festivals.html">フェス ' + allFestivals.length + '</a>・<a href="/artists.html">アーティスト ' + artists.length + '</a>・<a href="/venues.html">会場 ' + venues.length + '</a>';
  }

  /* 2. 主役1本＋新着4本。主役は featured の一番新しい1本、無ければ一番新しい記事。新着は NEWS も含む。 */
  var lead = articles.filter(function (a) { return a.featured === true || String(a.featured).toLowerCase() === 'true'; })[0] || articles[0] || null;
  var latest = articles.filter(function (a) { return a !== lead; }).slice(0, 4);
  var shownIds = new Set((lead ? [lead] : []).concat(latest).map(function (a) { return a.id; }));
  var leadBox = document.getElementById('top2-feature-lead');
  if (leadBox && lead) {
    var lt = title(lead);
    /* 題の前半が【2026年11月】のような札だけの時は、大きい題が札だけになって何の記事か分からない。
       後半とつないで1つの大きい題にする（2026-12 検収の指摘。データの題は変えない）。 */
    if (lt.sub && /^[【\[［(（][^】\]］)）]*[】\]］)）]$/.test(String(lt.main || '').trim())) lt = {main: String(lt.main).trim() + lt.sub, sub: ''};
    leadBox.innerHTML = '<a class="top2-feature-item top2-feature-main" href="' + detailHref('articles', lead.id) + '">'
      + '<div class="top2-feature-photo">' + img(lead.image, '(max-width: 860px) calc(100vw - 32px), 60vw', true, true, lead.imagePosition, 1600, 900) + '</div>'
      + '<p class="top2-feature-meta"><span class="top2-label">' + categoryLabel(lead, true) + '</span><time datetime="' + esc(lead.date || '') + '">' + esc(dateText(lead.date)) + '</time></p>'
      + '<h2 class="top2-feature-title">' + esc(lt.main) + '</h2>'
      + (lt.sub ? '<p class="top2-feature-sub">' + esc(lt.sub) + '</p>' : '')
      + '</a>';
  }
  var rows = document.getElementById('top2-feature-rows');
  if (rows) {
    rows.innerHTML = latest.map(function (a) {
      var t = title(a);
      return '<li><a class="top2-feature-item top2-feature-row" href="' + detailHref('articles', a.id) + '">'
        + '<div class="top2-feature-thumb">' + img(a.image, '104px', false, false, a.imagePosition, 400, 300) + '</div>'
        + '<div class="top2-feature-row-text"><p class="top2-feature-meta"><span class="top2-label">' + categoryLabel(a, false) + '</span><time datetime="' + esc(a.date || '') + '">' + esc(dateText(a.date)) + '</time></p>'
        + '<h3>' + esc(t.main) + '</h3>' + (t.sub ? '<p class="top2-feature-row-sub">' + esc(t.sub) + '</p>' : '') + '</div></a></li>';
    }).join('');
  }

  /* 3. これからのフェス・レイヴ。時期は日本時間で数え、0件のボタンは出さない。 */
  var PERIODS = [
    {key: 'all', ja: 'すべて', en: 'All', jaCount: 'これから', enCount: 'upcoming'},
    {key: 'weekend', ja: '今週末', en: 'This weekend', jaCount: '今週末', enCount: 'this weekend'},
    {key: 'month', ja: '今月', en: 'This month', jaCount: '今月', enCount: 'this month'},
    {key: 'next-month', ja: '来月', en: 'Next month', jaCount: '来月', enCount: 'next month'}
  ];
  function inPeriod(f, key) {
    if (key === 'all') return true;
    var r = tjMagPeriodRange(key, today);
    return Boolean(r && f._range.start <= r.end && f._range.end >= r.start);
  }
  function festivalKind(f) {
    var type = String(f.type || 'festival').toLowerCase();
    if (type === 'rave') return isEn ? 'Rave' : 'レイヴ';
    if (type === 'festival') return isEn ? 'Festival' : 'フェス';
    return type;
  }
  function place(f) { return typeof window.tjMagFestivalPlace === 'function' ? window.tjMagFestivalPlace(f) : [f.location_ja || f.location, f.city].filter(Boolean).join(' · '); }
  function festivalCard(f) {
    return '<a class="top2-festival-card top2-fx" data-type="' + esc(String(f.type || 'festival').toLowerCase()) + '" href="'
      + detailHref('festivals', f.id) + '"><div class="top2-image">'
      + img(f.image, '(max-width: 760px) 50vw, 33vw', false, false, f.imagePosition)
      + '</div><div class="top2-festival-meta"><div class="top2-date">' + esc(tjMagRangeShort(f._range))
      + '</div><span class="top2-kind">' + esc(festivalKind(f)) + '</span></div><h3>'
      + esc(loc(f.name, '', f.name_en)) + '</h3><p>' + esc(place(f)) + '</p></a>';
  }
  var MONTHS_EN = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  function nextLine(f) {
    var parts = f._range.start.split('-').map(Number);
    var name = loc(f.name, '', f.name_en);
    return isEn
      ? 'Next up: ' + esc(name) + ', from ' + parts[2] + ' ' + MONTHS_EN[parts[1] - 1]
      : '次の開催は ' + parts[1] + '月' + parts[2] + '日、' + esc(name);
  }
  var MAX_FESTIVALS = 18;
  var chips = document.getElementById('top2-chips');
  var nextBox = document.getElementById('top2-next');
  function renderFestivals(key) {
    var selected = futureFestivals.filter(function (f) { return inPeriod(f, key); });
    var grid = document.getElementById('top2-festival-grid');
    grid.innerHTML = selected.length
      ? selected.slice(0, MAX_FESTIVALS).map(festivalCard).join('')
      : '<p class="top2-empty">' + (isEn ? 'No upcoming events.' : '開催予定のイベントはありません。') + '</p>';
    var period = PERIODS.filter(function (p) { return p.key === key; })[0];
    root.querySelector('.top2-upcoming-count').textContent = isEn
      ? plural(selected.length, 'event', 'events') + ' · ' + period.enCount
      : selected.length + '件 · ' + period.jaCount;
    observe();
  }
  var available = PERIODS.filter(function (p) { return p.key === 'all' || futureFestivals.some(function (f) { return inPeriod(f, p.key); }); });
  if (available.length > 1) {
    chips.innerHTML = available.map(function (p, i) {
      return '<button type="button" class="chip' + (i === 0 ? ' is-on' : '') + '" data-filter="' + p.key + '" aria-pressed="' + (i === 0) + '">' + esc(isEn ? p.en : p.ja) + '</button>';
    }).join('');
    chips.querySelectorAll('.chip').forEach(function (b) {
      b.addEventListener('click', function () {
        chips.querySelectorAll('.chip').forEach(function (x) { x.classList.remove('is-on'); x.setAttribute('aria-pressed', 'false'); });
        b.classList.add('is-on'); b.setAttribute('aria-pressed', 'true');
        renderFestivals(b.dataset.filter);
      });
    });
  } else {
    chips.hidden = true;
    if (futureFestivals.length) { nextBox.innerHTML = nextLine(futureFestivals[0]); nextBox.hidden = false; }
  }
  renderFestivals('all');

  /* 4. 読み物: 5種類の入口と、主役・新着に出していない記事のカード。 */
  var cats = document.getElementById('top2-cats');
  if (cats) {
    cats.innerHTML = CATEGORIES.map(function (c) {
      var n = articles.filter(function (a) { return String(a.category || '').toUpperCase() === c.value; }).length;
      if (!n) return '';
      return '<li><a class="top2-cat" href="' + prefix + '/news.html?category=' + encodeURIComponent(c.value) + '">'
        + '<span class="top2-cat-name">' + (isEn ? esc(c.enName) : esc(c.ja) + ' <span class="top2-en">' + esc(c.en) + '</span>') + '</span>'
        + '<span class="top2-cat-count">' + n + '</span>'
        + '<span class="top2-cat-desc">' + esc(isEn ? c.enDesc : c.jaDesc) + '</span></a></li>';
    }).join('');
  }
  var stories = articles.filter(function (a) { return !shownIds.has(a.id); }).slice(0, 6);
  root.querySelector('.top2-story-grid').innerHTML = stories.map(function (a) {
    var t = title(a);
    return '<a class="top2-card top2-fx top2-story-card" href="' + detailHref('articles', a.id) + '"><div class="top2-image">'
      + img(a.image, '(max-width: 860px) 50vw, 33vw', false, false, a.imagePosition) + '</div><p class="top2-card-meta"><span class="top2-label">'
      + categoryLabel(a, false) + '</span><time datetime="' + esc(a.date || '') + '">' + esc(dateText(a.date)) + '</time></p><h3>' + esc(t.main) + '</h3>'
      + (t.sub ? '<p class="top2-card-sub">' + esc(t.sub) + '</p>' : '') + '</a>';
  }).join('');

  /* 5. ツアーの枠（ユニット6まで hidden）。街の会場の数は VENUES から数える。
     東京は東京都だけ（決定事項 §7）。大阪・関西は大阪・京都・兵庫・奈良・滋賀・和歌山（分け方の設計.md §4）。 */
  var cityList = document.getElementById('top2-tour-cities');
  if (cityList) {
    var KANSAI = ['OSAKA', 'KYOTO', 'HYOGO', 'KOBE', 'NARA', 'SHIGA', 'WAKAYAMA'];
    var cityRows = [
      {region: 'tokyo', ja: '東京の会場', en: 'Venues in Tokyo', n: venues.filter(function (v) { return String(v.city || '').toUpperCase() === 'TOKYO'; }).length},
      {region: 'kansai', ja: '大阪・関西の会場', en: 'Venues in Osaka & Kansai', n: venues.filter(function (v) { return KANSAI.indexOf(String(v.city || '').toUpperCase()) >= 0; }).length}
    ];
    cityList.innerHTML = cityRows.filter(function (c) { return c.n > 0; }).map(function (c) {
      return '<li><a href="' + prefix + '/venues.html?region=' + c.region + '"><span>' + esc(isEn ? c.en : c.ja) + '</span><span class="top2-tour-city-count">' + c.n + '</span></a></li>';
    }).join('');
  }

  if (typeof window.tjMagNewsletter === 'function') window.tjMagNewsletter(root.querySelector('[data-tj-newsletter]'));
  function observe() { if (!('IntersectionObserver' in window)) { root.querySelectorAll('.top2-fx').forEach(function (x) { x.classList.add('is-in'); }); return; } var io = new IntersectionObserver(function (es) { es.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add('is-in'); io.unobserve(e.target); } }); }, {rootMargin:'0px 0px -8%'}); root.querySelectorAll('.top2-fx:not(.is-in)').forEach(function (x) { io.observe(x); }); }
  observe();
})();
