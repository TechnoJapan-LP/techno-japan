/* TOP: one data model for JA and EN; language is selected at runtime.
   2026-12 読みやすさ改修: 5秒の演出・横に流れる4枚・流れる文字をやめ、
   「主役1本＋新着4本 → これからのフェス・レイヴ → 読み物 → ツアーの枠」に並べ直した。 */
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
  var allFestivals = typeof FESTIVALS !== 'undefined' ? FESTIVALS : [];
  var festivals = allFestivals.map(function (f) { return Object.assign({}, f, {_range: tjMagRange(f.date)}); }).filter(function (f) { return f._range; });
  var today = tjMagTodayJst();
  var futureFestivals = festivals.filter(function (f) { return f._range.end >= today; }).sort(function (a, b) { return a._range.start.localeCompare(b._range.start); });

  /* 記事の種類・時期・地域の名前は magazine.js の TJ_TAXONOMY（1か所。2026-12 ユニット4で表をそこへ移した）。
     データの値（NEWS など）は変えず、見せる名前だけを変える（分け方の設計.md §3）。 */
  var TAX = window.TJ_TAXONOMY || { categories: [], periods: [], regions: [] };
  var CATEGORIES = TAX.categories;
  function categoryOf(a) { var value = String(a && a.category || '').toUpperCase(); return CATEGORIES.filter(function (c) { return c.value === value; })[0] || null; }
  function categoryLabel(a) {
    var c = categoryOf(a);
    return esc(c ? c.enLabel : (a && a.category || 'STORY'));
  }
  function title(a) { var p = tjMagSplitTitle(loc(a.title, '', a.title_en)); return {main: p.main, sub: p.sub}; }
  function dateText(d) { return tjMagDot(d); }
  function detailHref(type, id) { return prefix + '/' + type + '/' + encodeURIComponent(id) + '.html'; }
  function img(value, sizes, eager, useHero, position, width, height) {
    /* 写真の欄が空のデータ（例: 写真がまだ無いフェス）は <img src=""> にせず、枠だけ残す（壊れた画像の印を出さない）。 */
    if (!value || !String(value).trim()) return '';
    var u = asset(value);
    return '<img src="' + esc(u) + '"' + (useHero ? heroSrcset(value, sizes) : srcset(value, sizes)) + ' alt=""'
      + (width ? ' width="' + width + '" height="' + height + '"' : '')
      + ' loading="' + (eager ? 'eager' : 'lazy') + '"' + (eager ? ' fetchpriority="high"' : '')
      + ' decoding="async" style="' + tjMagObjectPosition(position) + '">';
  }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }

  /* 2. 主役1本＋新着4本。新着は NEWS も含む。
     主役の選び方（2026-12 運営の決定）: featured の印の記事のうち一番新しい物が、出てから30日以内ならそれ。
     30日より古い時と、印の記事が無い時は、一番新しい記事。30日は日本時間の今日（tjMagTodayJst）から数える。
     新着4本は主役を除いた新しい順のまま。 */
  var LEAD_FEATURED_MAX_DAYS = 30;
  function daysSince(date, todayIso) {
    var a = String(date || '').match(/^(\d{4})-(\d{2})-(\d{2})/), b = String(todayIso || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!a || !b) return null;
    return Math.round((Date.UTC(+b[1], b[2] - 1, +b[3]) - Date.UTC(+a[1], a[2] - 1, +a[3])) / 86400000);
  }
  function pickLead(list, todayIso) {
    var featured = list.filter(function (a) { return a.featured === true || String(a.featured).toLowerCase() === 'true'; })[0];
    var age = featured ? daysSince(featured.date, todayIso) : null;
    if (featured && age !== null && age <= LEAD_FEATURED_MAX_DAYS) return featured;
    return list[0] || null;
  }
  var lead = pickLead(articles, today);
  var candidates = articles.filter(function (a) { return a.id !== (lead && lead.id); });
  var featured = candidates.filter(function (a) {
    return String(a.category).toUpperCase() !== 'NEWS' && String(a.featured).toLowerCase() === 'true';
  }).slice(0, 2);
  var guides = candidates.filter(function (a) {
    return String(a.category).toUpperCase() === 'GUIDE' && !featured.includes(a);
  });
  featured = featured.concat(guides.slice(0, 2 - featured.length));
  var shownIds = new Set((lead ? [lead] : []).concat(featured).map(function (a) { return a.id; }));
  var latest = articles.filter(function (a) { return !shownIds.has(a.id); }).slice(0, 5);
  latest.forEach(function (a) { shownIds.add(a.id); });
  var leadBox = document.getElementById('top2-feature-lead');
  if (leadBox && lead) {
    var lt = title(lead);
    /* 題の前半が【2026年11月】のような札だけの時は、大きい題が札だけになって何の記事か分からない。
       後半とつないで1つの大きい題にする（2026-12 検収の指摘。データの題は変えない）。 */
    if (lt.sub && /^[【\[［(（][^】\]］)）]*[】\]］)）]$/.test(String(lt.main || '').trim())) lt = {main: String(lt.main).trim() + lt.sub, sub: ''};
    leadBox.innerHTML = '<a class="top2-feature-item top2-feature-main" href="' + detailHref('articles', lead.id) + '">'
    // 861〜1100px は写真が縦に長く、左右が切れる。切れる分も入れた幅（高さ×16/9）で画像を選ぶ。
      + '<div class="top2-feature-photo">' + img(lead.image, '(max-width: 860px) calc(100vw - 32px), (max-width: 1100px) 105vw, 60vw', true, true, lead.imagePosition, 1600, 900) + '</div>'
      + '<p class="top2-feature-meta"><span class="top2-label">' + categoryLabel(lead) + '</span><time datetime="' + esc(lead.date || '') + '">' + esc(dateText(lead.date)) + '</time></p>'
      + '<h2 class="top2-feature-title">' + esc(lt.main) + '</h2>'
      + (lt.sub ? '<p class="top2-feature-sub">' + esc(lt.sub) + '</p>' : '')
      + '</a>';
  }
  var rows = document.getElementById('top2-feature-rows');
  if (rows) {
    rows.innerHTML = latest.map(function (a) {
      var t = title(a);
      return '<li><a class="top2-feature-item top2-feature-row" href="' + detailHref('articles', a.id) + '">'
        + '<div class="top2-feature-thumb">' + img(a.image, '(max-width: 860px) 72px, 80px', false, false, a.imagePosition, 400, 300) + '</div>'
        + '<div class="top2-feature-row-text"><p class="top2-feature-meta"><span class="top2-label">' + categoryLabel(a) + '</span><time datetime="' + esc(a.date || '') + '">' + esc(dateText(a.date)) + '</time></p>'
        + '<h3>' + esc(t.main) + '</h3>' + (t.sub ? '<p class="top2-feature-row-sub">' + esc(t.sub) + '</p>' : '') + '</div></a></li>';
    }).join('');
  }

  /* 3. Upcoming Festival & Rave。時期は日本時間で数え、0件のボタンは出さない。 */
  var PERIODS = [{key: 'all', en: 'All', count: 'upcoming'}].concat(TAX.periods.map(function (p) {
    return {key: p.value, en: p.en, count: p.en.toLowerCase()};
  }));
  function inPeriod(f, key) {
    if (key === 'all') return true;
    var r = tjMagPeriodRange(key, today);
    return Boolean(r && f._range.start <= r.end && f._range.end >= r.start);
  }
  function festivalKind(f) {
    var type = String(f.type || 'festival').toLowerCase();
    if (type === 'rave') return 'Rave';
    if (type === 'festival') return 'Festival';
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
  var MAX_FESTIVALS = 6;
  var chips = document.getElementById('top2-chips');
  function renderFestivals(key) {
    var selected = futureFestivals.filter(function (f) { return inPeriod(f, key); });
    var grid = document.getElementById('top2-festival-grid');
    grid.innerHTML = selected.length
      ? selected.slice(0, MAX_FESTIVALS).map(festivalCard).join('')
      : '<p class="top2-empty">No upcoming events.</p>';
    var period = PERIODS.filter(function (p) { return p.key === key; })[0];
    root.querySelector('.top2-upcoming-count').textContent = selected.length > MAX_FESTIVALS
      ? MAX_FESTIVALS + ' of ' + plural(selected.length, 'event', 'events')
      : plural(selected.length, 'event', 'events') + ' · ' + period.count;
    observe();
  }
  var available = PERIODS.filter(function (p) { return p.key === 'all' || futureFestivals.some(function (f) { return inPeriod(f, p.key); }); });
  if (available.length > 1) {
    chips.innerHTML = available.map(function (p, i) {
      return '<button type="button" class="chip' + (i === 0 ? ' is-on' : '') + '" data-filter="' + p.key + '" aria-pressed="' + (i === 0) + '">' + esc(p.en) + '</button>';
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
  }
  renderFestivals('all');

  /* 4. Stories: 全記事・種類別の入口と、主役・新着に出していない記事のカード。 */
  var cats = document.getElementById('top2-cats');
  if (cats) {
    var newsHref = prefix + '/news.html';
    cats.innerHTML = '<li><a class="top2-cat is-all" href="' + newsHref + '">All <span class="top2-cat-count">'
      + articles.length + '</span></a></li>' + CATEGORIES.map(function (c) {
      var n = articles.filter(function (a) { return String(a.category || '').toUpperCase() === c.value; }).length;
      if (!n) return '';
      return '<li><a class="top2-cat" href="' + newsHref + '?category=' + encodeURIComponent(c.value) + '">'
        + esc(c.en) + ' <span class="top2-cat-count">' + n + '</span></a></li>';
    }).join('');
  }
  var stories = articles.filter(function (a) { return !shownIds.has(a.id); }).slice(0, 6);
  function storyCard(a, isFeature) {
    var t = title(a);
    return '<a class="top2-card top2-fx ' + (isFeature ? 'top2-featured-card' : 'top2-story-card') + '" href="' + detailHref('articles', a.id) + '"><div class="top2-image">'
      + img(a.image, isFeature ? '(max-width: 860px) calc(100vw - 32px), 50vw' : '(max-width: 860px) 50vw, 33vw',
        false, false, a.imagePosition, isFeature ? 1600 : 400, isFeature ? 900 : 300) + '</div><p class="top2-card-meta"><span class="top2-label">'
      + categoryLabel(a) + '</span><time datetime="' + esc(a.date || '') + '">' + esc(dateText(a.date)) + '</time></p><h3>' + esc(t.main) + '</h3>'
      + (t.sub ? '<p class="top2-card-sub">' + esc(t.sub) + '</p>' : '') + '</a>';
  }
  root.querySelector('.top2-story-grid').innerHTML = stories.map(function (a) { return storyCard(a, false); }).join('');
  var featuredSection = document.getElementById('top2-featured');
  if (featuredSection) {
    featuredSection.hidden = !featured.length;
    document.getElementById('top2-featured-grid').innerHTML = featured.map(function (a) { return storyCard(a, true); }).join('');
  }

  function shuffleItems(items) {
    for (var i = items.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var entry = items[i];
      items[i] = items[j];
      items[j] = entry;
    }
  }

  var artistGrid = document.getElementById('top2-artists');
  var shuffle = document.getElementById('top2-shuffle');
  function artistKey(name) {
    return String(name || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  }
  if (artistGrid) {
    var artistLookup = new Map();
    var artists = typeof ARTISTS !== 'undefined' ? ARTISTS : [];
    artists.forEach(function (a) {
      [a.id, a.name, a.name_en].filter(Boolean).forEach(function (name) {
        if (!artistLookup.has(artistKey(name))) artistLookup.set(artistKey(name), a);
      });
    });
    var appearances = new Map();
    futureFestivals.forEach(function (f) {
      (f.lineup || []).forEach(function (name) {
        var a = artistLookup.get(artistKey(name));
        if (a && !appearances.has(a.id)) appearances.set(a.id, {artist: a, festival: f});
      });
    });
    var pool = Array.from(appearances.values()).slice(0, 12);
    var previous = '';
    function renderArtists() {
      var shuffled = pool.slice();
      shuffleItems(shuffled);
      function order() { return shuffled.slice(0, 6).map(function (entry) { return entry.artist.id; }).join(','); }
      if (shuffled.length > 1 && order() === previous) shuffled.push(shuffled.shift());
      previous = order();
      var names = [];
      artistGrid.innerHTML = shuffled.slice(0, 6).map(function (entry) {
        var a = entry.artist;
        var f = entry.festival;
        var name = loc(a.name, '', a.name_en);
        names.push(name);
        return '<a class="top2-artist" href="' + detailHref('artists', a.id) + '"><div class="top2-image">'
          + img(a.image, '(max-width: 860px) 33vw, 18vw', false, false, a.imagePosition, 400, 300)
          + '</div><h3>' + esc(name) + '</h3><p>' + esc(loc(f.name, '', f.name_en))
          + ' · ' + esc(tjMagRangeShort(f._range)) + '</p></a>';
      }).join('') || '<p class="top2-empty">No upcoming appearances.</p>';
      return names;
    }
    renderArtists();
    shuffle.hidden = pool.length < 2;
    shuffle.addEventListener('click', function () {
      document.getElementById('top2-shuffle-status').textContent = 'Artists shuffled: ' + renderArtists().join(', ');
    });
  }

  var venues = typeof VENUES !== 'undefined' ? VENUES : [];
  var venueGrid = document.getElementById('top2-venues');
  if (venueGrid) {
    var photographedVenues = venues.filter(function (v) { return v.image && String(v.image).trim(); });
    shuffleItems(photographedVenues);
    venueGrid.innerHTML = photographedVenues.slice(0, 6).map(function (v) {
      return '<a class="top2-venue" href="' + detailHref('venues', v.id) + '"><div class="top2-image">'
        + img(v.image, '80px', false, false, v.imagePosition, 400, 300)
        + '</div><div><h3>' + esc(loc(v.name, '', v.name_en)) + '</h3><p>'
        + esc([v.area, v.city].filter(Boolean).join(' · ')) + '</p></div></a>';
    }).join('');
  }

  /* ツアーの枠の街別件数は VENUES と TJ_TAXONOMY から求める。 */
  var cityList = document.getElementById('top2-tour-cities');
  if (cityList) {
    var venueRegion = window.tjVenueRegion || function () { return ''; };
    var cityRows = [
      {region: 'tokyo', en: 'Venues in Tokyo', n: venues.filter(function (v) { return venueRegion(v) === 'tokyo'; }).length},
      {region: 'kansai', en: 'Venues in Osaka & Kansai', n: venues.filter(function (v) { return venueRegion(v) === 'kansai'; }).length}
    ];
    cityList.innerHTML = cityRows.filter(function (c) { return c.n > 0; }).map(function (c) {
      return '<li><a href="' + prefix + '/venues.html' + (c.region === 'tokyo' ? '?area=TOKYO' : '') + '"><span>' + esc(c.en) + '</span><span class="top2-tour-city-count">' + c.n + '</span></a></li>';
    }).join('');
  }

  /* ツアーの「次の日程」。台本が tour.json の受付中の日を data-tour-dates に全部書く。
     日本時間の今日以降で一番早い日をここで選ぶ（ビルドの時刻で決めない。日付が過ぎただけで生成物が変わらないように）。
     無ければ何も出さない（枠の「最初のツアーは〜から」の行のまま）。 */
  var tourCard = root.querySelector('.top2-tour-card[data-tour-dates]');
  var tourNext = tourCard && tourCard.querySelector('.top2-tour-next');
  if (tourNext) {
    var nextTour = String(tourCard.getAttribute('data-tour-dates') || '').split(/\s+/).filter(function (d) { return /^\d{4}-\d{2}-\d{2}$/.test(d) && d >= today; }).sort()[0];
    if (nextTour) {
      var tp = nextTour.split('-').map(Number);
      var tw = new Date(Date.UTC(tp[0], tp[1] - 1, tp[2])).getUTCDay();
      tourNext.textContent = 'Next date: ' + (isEn
        ? ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][tw] + ' ' + tp[2] + ' ' + ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][tp[1] - 1] + ' ' + tp[0]
        : tp[0] + '年' + tp[1] + '月' + tp[2] + '日（' + ['日', '月', '火', '水', '木', '金', '土'][tw] + '）');
      tourNext.hidden = false;
    }
  }

  if (typeof window.tjMagNewsletter === 'function') window.tjMagNewsletter(root.querySelector('[data-tj-newsletter]'));
  function observe() { if (!('IntersectionObserver' in window)) { root.querySelectorAll('.top2-fx').forEach(function (x) { x.classList.add('is-in'); }); return; } var io = new IntersectionObserver(function (es) { es.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add('is-in'); io.unobserve(e.target); } }); }, {rootMargin:'0px 0px -8%'}); root.querySelectorAll('.top2-fx:not(.is-in)').forEach(function (x) { io.observe(x); }); }
  observe();
})();
