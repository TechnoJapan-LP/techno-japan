(function () {
  'use strict';

  var root = document.getElementById('festivals-phase3');
  if (!root) return;
  var isEn = document.documentElement.lang === 'en';
  var esc = window.tjEscapeHtml || function (value) {
    return String(value == null ? '' : value);
  };
  var loc = window.tjLocalized || function (primary, ja, en) {
    return isEn ? (en || primary || ja || '') : (primary || ja || en || '');
  };
  var today = tjMagToday();
  var extra = {};
  var params = new URLSearchParams(location.search);
  var seasonParam = params.get('season');
  var mainFilters = root.querySelector('.phase3-main-filters');
  var filtersScrollFrame = 0;

  function updateMainFiltersStuck() {
    if (!mainFilters) return;
    var top = parseFloat(getComputedStyle(mainFilters).top);
    if (!Number.isFinite(top)) top = 0;
    mainFilters.classList.toggle('is-stuck', window.scrollY > 0
      && mainFilters.getBoundingClientRect().top <= top + 1);
  }

  function scheduleMainFiltersStuck() {
    if (filtersScrollFrame) return;
    filtersScrollFrame = requestAnimationFrame(function () {
      filtersScrollFrame = 0;
      updateMainFiltersStuck();
    });
  }

  try {
    extra = JSON.parse(document.getElementById('festival-hub-extra')?.textContent || '{}');
  } catch (_) {}

  /* 分け方（2026-12 読みやすさ改修 ユニット4）: 地域 ?region=、時期 ?when=（今週末・今月・来月。日本時間で数える）。
     名前と地域の表は magazine.js の TJ_TAXONOMY。時期は「これから」を選んでいる時だけ出す。 */
  var TAX = window.TJ_TAXONOMY || { regions: [], periods: [] };
  /* アドレスから絞り込みを読む。戻る・進む（popstate）でも同じ関数で読み直す。 */
  function stateFromParams(p) {
    var seasonValue = p.get('season');
    var regionParam = String(p.get('region') || '').toLowerCase();
    var whenParam = String(p.get('when') || '').toLowerCase();
    var validWhen = TAX.periods.some(function (period) { return period.value === whenParam; });
    return {
      season: validWhen ? 'upcoming' : seasonValue === 'past' ? 'archive' : seasonValue === 'all' ? 'all' : 'upcoming',
      type: ['festival', 'rave'].includes(p.get('type')) ? p.get('type') : 'all',
      view: p.get('view') === 'list' ? 'list' : 'grid',
      region: TAX.regions.some(function (r) { return r.value === regionParam; }) ? regionParam : 'all',
      when: validWhen ? whenParam : 'all'
    };
  }
  var state = stateFromParams(params);
  var todayJst = typeof window.tjMagTodayJst === 'function' ? window.tjMagTodayJst() : today;
  var taxLabel = window.tjTaxLabel || function (item) { return esc(item.en); };
  var LABELS = {
    upcoming: ['これから', 'Upcoming'], archive: ['過去', 'Archive'], all: ['すべて', 'All'],
    grid: ['写真', 'Grid'], list: ['一覧', 'List'],
    'type-all': ['すべての種類', 'All types'], festival: ['フェス', 'Festival'], rave: ['レイヴ', 'Rave']
  };
  var festivals = (typeof FESTIVALS !== 'undefined' ? FESTIVALS : [])
    .map(function (festival) {
      return Object.assign({}, festival, { range: tjMagRange(festival.date) });
    })
    .filter(function (festival) {
      return festival.range;
    });
  /* 掲載が1件も無い地域（今はアジア）は ?region= で来ても選ばない（運営の決定: 件数が入るまでボタンを出さない）。 */
  function dropEmptyRegion() {
    if (state.region === 'all' || festivals.some(function (festival) { return regionOf(festival) === state.region; })) return false;
    state.region = 'all';
    return true;
  }
  if (dropEmptyRegion()) syncUrl();

  function isUpcoming(festival) {
    return tjMagIsUpcoming(festival.range, today);
  }

  function regionOf(festival) {
    if (festival._region == null) festival._region = typeof window.tjFestivalRegion === 'function' ? window.tjFestivalRegion(festival) : '';
    return festival._region;
  }
  function inWhen(festival, when) {
    if (!when || when === 'all') return true;
    var r = typeof window.tjMagPeriodRange === 'function' ? window.tjMagPeriodRange(when, todayJst) : null;
    return Boolean(r && festival.range.start <= r.end && festival.range.end >= r.start);
  }
  function matches(festival, skip, when) {
    var upcoming = isUpcoming(festival);
    var seasonMatch = state.season === 'upcoming' ? upcoming : state.season === 'archive' ? !upcoming : true;
    var typeMatch = state.type === 'all' || String(festival.type || 'festival').toLowerCase() === state.type;
    var regionMatch = skip === 'region' || state.region === 'all' || regionOf(festival) === state.region;
    var whenValue = when == null ? state.when : when;
    var whenMatch = skip === 'when' || state.season !== 'upcoming' || inWhen(festival, whenValue);
    return seasonMatch && typeMatch && regionMatch && whenMatch;
  }
  /* ?when= で来て0件の時は、時期を外した「これから」全部を並べる（分け方の設計.md §5）。 */
  function whenIsEmpty() {
    return state.season === 'upcoming' && state.when !== 'all'
      && !festivals.some(function (festival) { return matches(festival); });
  }
  function filtered() {
    var fallback = whenIsEmpty();
    var list = festivals.filter(function (festival) { return matches(festival, fallback ? 'when' : null); });
    return list.sort(function (a, b) {
      var aUpcoming = isUpcoming(a);
      var bUpcoming = isUpcoming(b);
      if (state.season === 'archive') return b.range.start.localeCompare(a.range.start);
      if (state.season === 'all' && aUpcoming !== bUpcoming) return aUpcoming ? -1 : 1;
      return aUpcoming ? a.range.start.localeCompare(b.range.start) : b.range.start.localeCompare(a.range.start);
    });
  }

  function image(festival, lead) {
    /* 写真の欄が空のフェスは <img src=""> にせず、枠だけ残す（壊れた画像の印を出さない）。
       枠はトップと同じ薄い灰色の地（CSS）で、中央にフェスの名前を小さく置く（大きな空白に見えないように。名前は下の見出しと同じなので読み上げない）。 */
    if (!festival.image || !String(festival.image).trim()) {
      return '<span class="phase3-noimage" aria-hidden="true">' + esc(loc(festival.name, '', festival.name_en)) + '</span>';
    }
    var sizes = lead
      ? '(max-width: 900px) calc(100vw - 32px), 64vw'
      : '(max-width: 760px) calc(50vw - 28px), (max-width: 1100px) calc(33vw - 40px), (max-width: 1360px) calc(25vw - 38px), 302px';
    var srcset = lead ? tjHeroSrcsetAttr(festival.image, sizes) : tjCardSrcsetAttr(festival.image, sizes);
    return '<img ' + tjImageSizeAttrs(festival.image) + srcset + ' src="' + esc(tjCardAssetPath(festival.image))
      + '" sizes="' + esc(sizes) + '" loading="' + (lead ? 'eager' : 'lazy') + '"'
      + (lead ? ' fetchpriority="high"' : '') + ' decoding="async" alt="'
      + esc(loc(festival.name, '', festival.name_en)) + '" style="' + tjMagObjectPosition(festival.imagePosition) + '">';
  }

  function place(festival) {
    return typeof window.tjMagFestivalPlace === 'function'
      ? window.tjMagFestivalPlace(festival)
      : [festival.location_ja || festival.location, festival.city].filter(Boolean).join(' · ');
  }

  function heart(festival) {
    return '<span class="phase3-heart" data-fav-mount="festival" data-fav-id="' + esc(festival.id) + '"></span>';
  }

  function card(festival) {
    var upcoming = isUpcoming(festival);
    var genreLine = (Array.isArray(festival.genre) ? festival.genre : []).map(function (genre) { return String(genre).trim(); }).filter(Boolean).join(' / ');
    return '<a class="phase3-card" href="' + (isEn ? '/en' : '') + '/festivals/' + encodeURIComponent(festival.id)
      + '.html" data-festival-detail-link><div class="phase3-card-image">' + image(festival, false) + heart(festival)
      + '</div><div class="phase3-card-top"><span class="disp phase3-card-date">' + tjMagRangeShort(festival.range)
      + '</span><span class="phase3-card-status ' + (upcoming ? '' : 'is-archive') + '">'
      + (upcoming ? 'UPCOMING' : 'ARCHIVE') + '</span></div><h3 class="disp phase3-card-name">'
      + esc(loc(festival.name, '', festival.name_en)) + '</h3><span class="mono phase3-card-meta">'
      + esc(place(festival)) + '</span><span class="mono phase3-card-meta">'
      + esc([String(festival.type || 'festival').toUpperCase(), genreLine].filter(Boolean).join(' · '))
      + '</span></a>';
  }

  function row(festival) {
    var upcoming = isUpcoming(festival);
    return '<a class="phase3-list-row" href="' + (isEn ? '/en' : '') + '/festivals/' + encodeURIComponent(festival.id)
      + '.html" data-festival-detail-link>'
      + '<span class="mono phase3-list-date">' + window.tjMagRangeList(festival.range) + '</span>'
      + '<span class="disp phase3-list-name">' + esc(loc(festival.name, '', festival.name_en)) + '</span>'
      + '<span class="mono phase3-hide">' + esc(place(festival)) + '</span>'
      + '<span class="mono phase3-hide">' + esc(String(festival.type || 'festival')) + '</span>'
      + '<span class="mono phase3-list-status ' + (upcoming ? '' : 'is-archive')
      + '" data-city="' + esc(String(festival.city || '').toUpperCase()) + '">'
      + (upcoming ? 'UPCOMING' : 'ARCHIVE') + '</span>' + heart(festival) + '</a>';
  }

  function queryFor(next) {
    var url = new URL(location.pathname, location.origin);
    if (next.season !== 'upcoming') url.searchParams.set('season', next.season === 'archive' ? 'past' : 'all');
    if (next.season === 'upcoming' && next.when !== 'all') url.searchParams.set('when', next.when);
    if (next.type !== 'all') url.searchParams.set('type', next.type);
    if (next.region !== 'all') url.searchParams.set('region', next.region);
    if (next.view !== 'grid') url.searchParams.set('view', next.view);
    return url;
  }
  /* push: 地域・時期のリンクを押した時は履歴を1つ足す（戻るで前の絞り込みに戻れる。段B の直し）。 */
  function syncUrl(push) {
    var url = queryFor(state);
    url.hash = location.hash;
    var next = url.pathname + url.search + url.hash;
    if (push && next !== location.pathname + location.search + location.hash) history.pushState(null, '', next);
    else history.replaceState(null, '', next);
  }
  function filterHref(changes) {
    var url = queryFor(Object.assign({}, state, changes));
    return url.pathname + url.search;
  }
  /* 件数が0の時は数字を出さない（選んだ札に「0」と出さない。2026-12 読みやすさ改修 ユニットF）。 */
  function chipLink(attr, value, label, count, active, href) {
    return '<a class="chip tax-chip' + (active ? ' is-active' : '') + '" href="' + esc(href) + '" ' + attr + '="' + esc(value) + '"'
      + (active ? ' aria-current="true"' : '') + '>' + label + (!count ? '' : ' <span class="tax-count">' + count + '</span>') + '</a>';
  }
  var MONTHS_EN = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  function nextLine(festival) {
    var parts = festival.range.start.split('-').map(Number);
    var name = loc(festival.name, '', festival.name_en);
    return isEn
      ? 'Next up: ' + esc(name) + ', from ' + parts[2] + ' ' + MONTHS_EN[parts[1] - 1]
      : '次の開催は ' + parts[1] + '月' + parts[2] + '日、' + esc(name);
  }
  /* 地域と時期の段。件数は他の絞り込みを掛けた後で数え、0件のボタンは出さない（選んでいる物は残す）。 */
  function renderTaxFilters() {
    var box = root.querySelector('#festival-phase3-tax');
    if (!box) return;
    var allLabel = isEn ? 'All' : 'すべて';
    var html = '';
    if (state.season === 'upcoming') {
      /* 時期のボタンも次の開催も無い時（地域を絞って0件など）は、空の「時期」の札だけを残さない。 */
      var whenPool = festivals.filter(function (festival) { return matches(festival, 'when'); });
      var whenChips = TAX.periods.map(function (period) {
        var count = whenPool.filter(function (festival) { return inWhen(festival, period.value); }).length;
        if (!count && state.when !== period.value) return '';
        return chipLink('data-when', period.value, taxLabel(period), count, state.when === period.value, filterHref({ when: period.value }));
      }).join('');
      var nextFestival = whenPool.slice().sort(function (a, b) { return a.range.start.localeCompare(b.range.start); })[0];
      if (whenChips || nextFestival) html += '<div class="phase3-filter-group phase3-tax-group" data-tax="when" role="group" aria-label="' + (isEn ? 'When' : '時期') + '">'
        + '<span class="tax-label">' + (isEn ? 'When' : '時期 <span class="tj-en">WHEN</span>') + '</span>'
        + (whenChips
          ? chipLink('data-when', 'all', allLabel, whenPool.length, state.when === 'all', filterHref({ when: 'all' })) + whenChips
          : (nextFestival ? '<span class="phase3-when-next" id="festival-phase3-when-next">' + nextLine(nextFestival) + '</span>' : ''))
        + '</div>';
    }
    /* ?when= が0件で全部を並べている時は、地域の件数も並べている物（時期を外した数）で数える */
    var whenFallback = whenIsEmpty();
    var regionPool = festivals.filter(function (festival) { return matches(festival, 'region', whenFallback ? 'all' : null); });
    var regionChips = TAX.regions.map(function (region) {
      var count = regionPool.filter(function (festival) { return regionOf(festival) === region.value; }).length;
      if (!count && state.region !== region.value) return '';
      return chipLink('data-region', region.value, taxLabel(region), count, state.region === region.value, filterHref({ region: region.value }));
    }).join('');
    html += '<div class="phase3-filter-group phase3-tax-group" data-tax="region" role="group" aria-label="' + (isEn ? 'Region' : '地域') + '">'
      + '<span class="tax-label">' + (isEn ? 'Region' : '地域 <span class="tj-en">REGION</span>') + '</span>'
      + chipLink('data-region', 'all', allLabel, regionPool.length, state.region === 'all', filterHref({ region: 'all' })) + regionChips + '</div>';
    box.innerHTML = html;
    var note = root.querySelector('#festival-phase3-when-note');
    if (note) {
      var empty = whenIsEmpty();
      var first = empty ? festivals.filter(function (festival) { return matches(festival, 'when'); }).sort(function (a, b) { return a.range.start.localeCompare(b.range.start); })[0] : null;
      note.hidden = !empty;
      note.innerHTML = empty
        ? (isEn ? 'Nothing listed for this period yet.' : 'この期間の掲載はまだありません。') + (first ? ' ' + nextLine(first) + (isEn ? '.' : '。') : '')
          + (isEn ? ' Showing all upcoming below.' : ' 下に、これからの開催をすべて並べます。')
        : '';
    }
  }
  /* 0件の時の案内（段B の直し）。「これから」で地域を絞って0件でも、その地域に過去の開催があれば、そこへのリンクを出す。 */
  function emptyMessage() {
    var base = isEn ? 'No festivals match these filters.' : '該当するフェスはありません。';
    if (state.season !== 'upcoming' || state.region === 'all') return esc(base);
    var past = festivals.filter(function (festival) { return regionOf(festival) === state.region && !isUpcoming(festival); }).length;
    if (!past) return esc(base);
    return esc(isEn ? 'No upcoming festivals listed in this region yet.' : 'この地域のこれからの開催は、まだ掲載がありません。')
      + ' <a href="' + esc(filterHref({ season: 'all', when: 'all' })) + '" data-show-all-seasons>'
      + esc(isEn ? 'See ' + past + ' past ' + (past === 1 ? 'festival' : 'festivals') : '過去のフェス ' + past + '件を見る') + '</a>';
  }
  function applyStaticLabels() {
    root.querySelectorAll('[data-filter] button').forEach(function (button) {
      var group = button.closest('[data-filter]').dataset.filter;
      var key = group === 'type' && button.dataset.value === 'all' ? 'type-all' : button.dataset.value;
      var label = LABELS[key];
      if (!label) return;
      button.innerHTML = isEn ? esc(label[1]) : esc(label[0]);
    });
  }

  function render() {
    renderTaxFilters();
    root.querySelectorAll('[data-filter]').forEach(function (group) {
      group.querySelectorAll('button').forEach(function (button) {
        button.setAttribute('aria-pressed', String(button.dataset.value === state[group.dataset.filter]));
      });
    });
    var items = filtered();
    var lead = state.season !== 'archive' ? items[0] : null;
    var visible = lead ? items.slice(1) : items;
    var next = root.querySelector('#festival-phase3-next');
    var results = root.querySelector('#festival-phase3-results');
    next.innerHTML = lead ? '<a class="phase3-next" href="' + (isEn ? '/en' : '') + '/festivals/' + encodeURIComponent(lead.id)
      + '.html" data-festival-detail-link><div class="phase3-next-image">' + image(lead, true) + heart(lead)
      + '</div><div class="phase3-next-copy"><span class="mono red">Next up · ' + esc(String(lead.type || 'festival').toUpperCase())
      + '</span><span class="disp phase3-date">' + tjMagRangeShort(lead.range) + '</span><h2 class="disp phase3-next-name">'
      + esc(loc(lead.name, '', lead.name_en)) + '</h2><span class="mono">' + esc(place(lead)) + '</span>'
      + (extra.desc?.[lead.id]?.[isEn ? 'en' : 'ja'] ? '<p class="phase3-desc">' + esc(extra.desc[lead.id][isEn ? 'en' : 'ja']) + '</p>' : '')
      + '</div></a>' : '';
    results.innerHTML = state.view === 'grid'
      ? '<div class="phase3-grid">' + visible.map(card).join('') + '</div>'
      : '<div class="phase3-list"><div class="phase3-list-head mono"><span>Date</span><span>Festival</span><span class="phase3-hide">Location</span><span class="phase3-hide">Type</span><span>Status</span></div>' + visible.map(row).join('') + '</div>';
    root.querySelector('#festival-phase3-count').textContent = isEn ? items.length + (items.length === 1 ? ' result' : ' results') : items.length + '件';
    root.querySelector('#festival-phase3-empty').innerHTML = items.length ? '' : emptyMessage();
    root.querySelectorAll('[data-fav-mount]').forEach(function (mount) {
      window.tjFav?.attachHeart(mount, 'festival', mount.dataset.favId, { size: 'sm' });
    });
    window.tjBindCursorExpand?.('a, button');
  }

  root.querySelector('[data-filter="season"]').addEventListener('click', function (event) {
    var button = event.target.closest('button');
    if (!button) return;
    state.season = button.dataset.value;
    if (state.season !== 'upcoming') state.when = 'all';
    syncUrl();
    render();
  });
  root.querySelector('[data-filter="type"]').addEventListener('click', function (event) {
    var button = event.target.closest('button');
    if (!button) return;
    state.type = button.dataset.value;
    syncUrl();
    render();
  });
  root.querySelector('[data-filter="view"]').addEventListener('click', function (event) {
    var button = event.target.closest('button');
    if (!button) return;
    state.view = button.dataset.value;
    syncUrl();
    render();
  });
  /* 地域・時期のリンクは同じ一覧の中で描き直す。新しいタブで開く操作は止めない。 */
  root.querySelector('#festival-phase3-tax')?.addEventListener('click', function (event) {
    var link = event.target.closest('a[data-region], a[data-when]');
    if (!link || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button > 0) return;
    event.preventDefault();
    if (link.dataset.region) state.region = link.dataset.region;
    if (link.dataset.when) state.when = link.dataset.when;
    syncUrl(true);
    render();
  });
  window.addEventListener('popstate', function () {
    state = stateFromParams(new URLSearchParams(location.search));
    dropEmptyRegion();
    render();
  });
  root.querySelector('#festival-phase3-head .phase3-meta').innerHTML = '<span class="mono red">'
    + (isEn
      ? festivals.filter(isUpcoming).length + ' upcoming · ' + festivals.length + ' indexed'
      : 'これから ' + festivals.filter(isUpcoming).length + '件 · 掲載 ' + festivals.length + '件')
    + '</span><span class="mono">'
    + (extra.updated ? (isEn ? 'Updated ' : '更新 ') + extra.updated.replace(/-/g, '.') : '') + '</span></div>';
  applyStaticLabels();
  root.addEventListener('click', function (event) {
    var link = event.target.closest('[data-festival-detail-link]');
    if (link) sessionStorage.setItem('tj:festival-hub-state:v1', JSON.stringify({ url: location.href, scrollY: scrollY, savedAt: Date.now() }));
  });
  window.addEventListener('scroll', scheduleMainFiltersStuck, { passive: true });
  window.addEventListener('resize', scheduleMainFiltersStuck);
  updateMainFiltersStuck();
  render();
  root.querySelector('.ssr-link-list')?.remove();
  document.documentElement.classList.add('tj-festivals-rendered');
  document.documentElement.classList.add('tj-festivals-phase3-ready');
}());
