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

  var TAX = window.TJ_TAXONOMY || { periods: [] };
  /* アドレスから絞り込みを読む。戻る・進む（popstate）でも同じ関数で読み直す。 */
  function stateFromParams(p) {
    var seasonValue = p.get('season');
    var whenParam = String(p.get('when') || '').toLowerCase();
    var validWhen = TAX.periods.some(function (period) { return period.value === whenParam; });
    return {
      season: validWhen ? 'upcoming' : seasonValue === 'past' ? 'archive' : seasonValue === 'all' ? 'all' : 'upcoming',
      type: ['festival', 'rave'].includes(p.get('type')) ? p.get('type') : 'all',
      view: p.get('view') === 'list' ? 'list' : 'grid',
      when: validWhen ? whenParam : 'all'
    };
  }
  var state = stateFromParams(params);
  var todayJst = typeof window.tjMagTodayJst === 'function' ? window.tjMagTodayJst() : today;
  var LABELS = {
    upcoming: 'UPCOMING', archive: 'ARCHIVE', all: 'ALL DATES',
    festival: 'FESTIVAL', rave: 'RAVE'
  };
  var festivals = (typeof FESTIVALS !== 'undefined' ? FESTIVALS : [])
    .map(function (festival) {
      return Object.assign({}, festival, { range: tjMagRange(festival.date) });
    })
    .filter(function (festival) {
      return festival.range;
    });
  function isUpcoming(festival) {
    return tjMagIsUpcoming(festival.range, today);
  }

  function inWhen(festival, when) {
    if (!when || when === 'all') return true;
    var r = typeof window.tjMagPeriodRange === 'function' ? window.tjMagPeriodRange(when, todayJst) : null;
    return Boolean(r && festival.range.start <= r.end && festival.range.end >= r.start);
  }
  function matches(festival, ignoreWhen) {
    var upcoming = isUpcoming(festival);
    var seasonMatch = state.season === 'upcoming' ? upcoming : state.season === 'archive' ? !upcoming : true;
    var typeMatch = state.type === 'all' || String(festival.type || 'festival').toLowerCase() === state.type;
    var whenMatch = ignoreWhen || state.season !== 'upcoming' || inWhen(festival, state.when);
    return seasonMatch && typeMatch && whenMatch;
  }
  /* ?when= で来て0件の時は、時期を外した「これから」全部を並べる（分け方の設計.md §5）。 */
  function whenIsEmpty() {
    return state.season === 'upcoming' && state.when !== 'all'
      && !festivals.some(function (festival) { return matches(festival); });
  }
  function filtered() {
    var fallback = whenIsEmpty();
    var list = festivals.filter(function (festival) { return matches(festival, fallback); });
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
    var cardPlace = [festival.city, loc('', festival.location_ja, festival.location)].filter(Boolean).join(' · ');
    var genreLine = (Array.isArray(festival.genre) ? festival.genre : []).map(function (genre) { return String(genre).trim(); }).filter(Boolean).join(' / ');
    return '<a class="phase3-card" href="' + (isEn ? '/en' : '') + '/festivals/' + encodeURIComponent(festival.id)
      + '.html" data-festival-detail-link><div class="phase3-card-image">' + image(festival, false) + heart(festival)
      + '</div><div class="phase3-card-top"><span class="disp phase3-card-date">' + tjMagRangeShort(festival.range)
      + '</span><span class="phase3-card-status ' + (upcoming ? '' : 'is-archive') + '">'
      + (upcoming ? 'UPCOMING' : 'ARCHIVE') + '</span></div><h3 class="disp phase3-card-name">'
      + esc(loc(festival.name, '', festival.name_en)) + '</h3><span class="mono phase3-card-meta">'
      + esc(cardPlace) + '</span><span class="mono phase3-card-meta">'
      + '<span class="phase3-card-kind">' + esc(String(festival.type || 'festival').toUpperCase())
      + (genreLine ? ' · ' : '') + '</span>' + esc(genreLine) + '</span></a>';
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
    if (next.view !== 'grid') url.searchParams.set('view', next.view);
    return url;
  }
  /* push: 時期のリンクを押した時は履歴を1つ足す（戻るで前の絞り込みに戻れる。段B の直し）。 */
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
  var filterBar = root.querySelector('.hub-toolbar');
  var openTrigger = null;

  function closeMenu(restoreFocus) {
    if (!openTrigger) return;
    var trigger = openTrigger;
    openTrigger = null;
    trigger.setAttribute('aria-expanded', 'false');
    document.getElementById(trigger.getAttribute('aria-controls')).hidden = true;
    if (restoreFocus) trigger.focus({ preventScroll: true });
  }

  filterBar.addEventListener('click', function (event) {
    var trigger = event.target.closest('.hub-trigger');
    if (!trigger) return;
    var wasOpen = trigger === openTrigger;
    closeMenu(false);
    if (wasOpen) return;
    openTrigger = trigger;
    trigger.setAttribute('aria-expanded', 'true');
    var panel = document.getElementById(trigger.getAttribute('aria-controls'));
    panel.hidden = false;
    panel.style.setProperty('--panel-height', Math.max(44, innerHeight - panel.getBoundingClientRect().top - 12) + 'px');
  });
  document.addEventListener('click', function (event) {
    if (!event.composedPath().some(function (node) { return node.classList?.contains('hub-menu'); })) closeMenu(false);
  });
  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && openTrigger) {
      event.preventDefault();
      closeMenu(true);
    }
  });

  function setFilter(id, label, count, active, options) {
    var panel = document.getElementById(id);
    panel.innerHTML = options;
    var trigger = panel.previousElementSibling;
    trigger.classList.toggle('is-active', active);
    trigger.setAttribute('aria-label', count == null ? label : label + ' ' + count);
    trigger.querySelector('.hub-label').textContent = label;
    trigger.querySelector('.hub-count').textContent = count == null ? '' : count;
  }

  function option(value, label, count, active, href) {
    if (!count && !active && value !== 'all' && value !== 'ALL') return '';
    var attrs = ' class="hub-option" aria-pressed="' + active + '"';
    var content = '<span>' + esc(label) + '</span> <span class="hub-option-count">' + count + '</span>';
    return href
      ? '<a role="button"' + attrs + ' data-when="' + esc(value) + '" href="' + esc(href) + '">' + content + '</a>'
      : '<button type="button"' + attrs + ' data-value="' + esc(value) + '">' + content + '</button>';
  }
  filterBar.addEventListener('keydown', function (event) {
    if (event.key === ' ' && event.target.matches('a[data-when]')) {
      event.preventDefault();
      event.target.click();
    }
  });

  function renderFilters(count) {
    var typePool = festivals.filter(function (festival) {
      return state.type === 'all' || String(festival.type || 'festival').toLowerCase() === state.type;
    });
    var upcoming = typePool.filter(isUpcoming);
    var options = option('all', LABELS.upcoming, upcoming.length, state.season === 'upcoming' && state.when === 'all',
      filterHref({ season: 'upcoming', when: 'all' }));
    var periodLabel;
    var periods = TAX.periods.map(function (period) {
      var active = state.when === period.value;
      var label = period.en.toUpperCase();
      if (active) periodLabel = label;
      var count = upcoming.filter(function (festival) { return inWhen(festival, period.value); }).length;
      return option(period.value, label, count, active, filterHref({ season: 'upcoming', when: period.value }));
    }).join('');
    if (periods) options += '<div class="hub-periods">' + periods + '</div>';
    options += option('archive', LABELS.archive, typePool.length - upcoming.length, state.season === 'archive')
      + option('all', LABELS.all, typePool.length, state.season === 'all');
    setFilter('festival-seasons', periodLabel || LABELS[state.season], count,
      state.season !== 'upcoming' || state.when !== 'all', options);

    var pool = festivals.filter(function (festival) {
      return (state.season === 'all' || isUpcoming(festival) === (state.season === 'upcoming'))
        && (state.season !== 'upcoming' || inWhen(festival, state.when));
    });
    setFilter('festival-types', state.type === 'all' ? 'ALL TYPES' : LABELS[state.type], null,
      state.type !== 'all', ['all', 'festival', 'rave'].map(function (type) {
        var n = type === 'all' ? pool.length : pool.filter(function (festival) {
          return String(festival.type || 'festival').toLowerCase() === type;
        }).length;
        return option(type, type === 'all' ? 'ALL TYPES' : LABELS[type], n, state.type === type);
      }).join(''));
    filterBar.querySelectorAll('[data-view]').forEach(function (button) {
      var active = button.dataset.view === state.view;
      button.setAttribute('aria-pressed', String(active));
    });
  }

  var MONTHS_EN = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  function nextLine(festival) {
    var parts = festival.range.start.split('-').map(Number);
    var name = loc(festival.name, '', festival.name_en);
    return 'Next up: <span class="next-festival-name">' + esc(name) + '</span>, from ' + parts[2] + ' ' + MONTHS_EN[parts[1] - 1];
  }
  function renderWhenNote() {
    var note = root.querySelector('#festival-phase3-when-note');
    if (note) {
      var empty = whenIsEmpty();
      var first = empty ? festivals.filter(function (festival) { return matches(festival, true); }).sort(function (a, b) { return a.range.start.localeCompare(b.range.start); })[0] : null;
      note.hidden = !empty;
      note.innerHTML = empty
        ? 'Nothing listed for this period yet.' + (first ? ' ' + nextLine(first) + '.' : '')
          + ' Showing all upcoming below.'
        : '';
    }
  }
  function render() {
    var items = filtered();
    renderFilters(items.length);
    renderWhenNote();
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
    root.querySelector('#festival-phase3-count').textContent = items.length + (items.length === 1 ? ' result' : ' results');
    root.querySelector('#festival-phase3-empty').textContent = items.length ? '' : 'No festivals match these filters.';
    root.querySelectorAll('[data-fav-mount]').forEach(function (mount) {
      window.tjFav?.attachHeart(mount, 'festival', mount.dataset.favId, { size: 'sm' });
    });
    window.tjBindCursorExpand?.('a, button');
  }

  filterBar.addEventListener('click', function (event) {
    var view = event.target.closest('[data-view]');
    if (view) {
      state.view = view.dataset.view;
      syncUrl();
      render();
      if (window.matchMedia('(max-width: 900px)').matches) {
        filterBar.querySelector('[data-view][aria-pressed="false"]').focus({ preventScroll: true });
      }
      return;
    }
    var choice = event.target.closest('.hub-option');
    if (!choice) return;
    var when = choice.dataset.when;
    if (when) {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button > 0) return;
      event.preventDefault();
      state.season = 'upcoming';
      state.when = when;
    } else if (choice.closest('#festival-types')) {
      state.type = choice.dataset.value;
    } else {
      state.season = choice.dataset.value;
      state.when = 'all';
    }
    closeMenu(true);
    syncUrl(Boolean(when));
    render();
  });
  function removeLegacyRegion(p) {
    if (!p.has('region')) return;
    var url = new URL(location.href);
    url.searchParams.delete('region');
    history.replaceState(history.state, '', url);
  }
  removeLegacyRegion(params);
  window.addEventListener('popstate', function () {
    var currentParams = new URLSearchParams(location.search);
    closeMenu(false);
    state = stateFromParams(currentParams);
    removeLegacyRegion(currentParams);
    render();
  });
  root.querySelector('#festival-total').textContent = festivals.filter(isUpcoming).length
    + ' upcoming · ' + festivals.length + ' indexed';
  root.querySelector('#festival-updated').textContent = extra.updated ? 'Updated ' + extra.updated.replace(/-/g, '.') : '';
  filterBar.hidden = false;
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
