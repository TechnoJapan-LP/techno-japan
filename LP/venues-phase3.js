/* VENUES magazine phase 3-4: filters, Leaflet/offline map, featured venue and grid. */
(function () {
  'use strict';

  var root = document.getElementById('venues-list-view');
  if (!root) return;
  var isEn = document.documentElement.lang === 'en';
  var esc = window.tjEscapeHtml || function (value) { return String(value == null ? '' : value); };
  var loc = window.tjLocalized || function (primary, ja, en) { return isEn ? (en || primary || ja || '') : (primary || ja || en || ''); };
  var venues = (typeof VENUES !== 'undefined' ? VENUES : []).filter(function (venue) { return venue && venue.id; });
  var orderRank = {};
  var state = { city: 'ALL', subarea: '', type: 'ALL', featuredId: '', picked: false, restored: false };
  var stateKey = 'tj:venue-hub-state:v1';
  var mapWrap = document.getElementById('venue-map');
  var mapSurface = document.getElementById('venue-map-surface');
  var mapReset = document.getElementById('venue-map-reset');
  var mapZoom = document.getElementById('venue-map-zoom');
  var placeBar = document.getElementById('venue-places');
  var leafletMap = null;
  var leafletMarkers = {};
  var mapAlignFrame = 0;
  var mapToggle = root.querySelector('[data-venues-map-toggle]');
  var mapOpen = false;
  var mobileQuery = window.matchMedia('(max-width: 900px)');
  var toolbar = root.querySelector('.venues-filters');
  var toolbarScrollFrame = 0;
  var toolbarLastY = window.scrollY;
  var toolbarDirection = 0;
  var toolbarDirectionAnchor = window.scrollY;
  var toolbarOpenUntil = 0;
  var toolbarStartY = toolbar ? toolbar.getBoundingClientRect().top + window.scrollY : 0;
  function navHeight() {
    var nav = document.querySelector('body > nav');
    return nav ? nav.getBoundingClientRect().height : 64;
  }
  function updateToolbarStuck() {
    if (!toolbar) return;
    var top = parseFloat(getComputedStyle(toolbar).top);
    if (!Number.isFinite(top)) top = 0;
    toolbar.classList.toggle('is-stuck', window.scrollY > 0
      && toolbar.getBoundingClientRect().top <= top + 1);
  }
  function alignMapTop() {
    if (!mapWrap) return;
    mapWrap.style.marginTop = '0px';
    var top = mapWrap.getBoundingClientRect().top + window.scrollY;
    var fraction = top - Math.floor(top);
    var shift = fraction > 0.0001 ? 1 - fraction : 0;
    mapWrap.style.marginTop = shift ? shift.toFixed(4) + 'px' : '0px';
    if (leafletMap) leafletMap.invalidateSize({ pan: false });
  }
  function scheduleMapTopAlignment() {
    if (mapAlignFrame) cancelAnimationFrame(mapAlignFrame);
    mapAlignFrame = requestAnimationFrame(function () {
      mapAlignFrame = 0;
      alignMapTop();
    });
  }
  function mapScrollTarget() {
    var toolbar = root.querySelector('.venues-filters');
    var navHeightValue = navHeight();
    var toolbarHeight = toolbar ? toolbar.getBoundingClientRect().height : 0;
    return Math.max(0, placeBar.getBoundingClientRect().top + scrollY - navHeightValue - toolbarHeight);
  }
  function scrollMapIntoView() {
    requestAnimationFrame(function () {
      scrollTo({ top: mapScrollTarget(), behavior: 'instant' });
    });
  }
  function scrollFeaturedBelowFilters() {
    holdToolbarOpen(700);
    requestAnimationFrame(function () {
      var featured = root.querySelector('.venues-featured-section');
      var toolbar = root.querySelector('.venues-filters');
      if (!featured || !toolbar) return;
      var featuredTop = featured.getBoundingClientRect().top;
      var toolbarBottom = toolbar.getBoundingClientRect().bottom;
      if (featuredTop >= toolbarBottom) return;
      scrollTo({ top: Math.max(0, scrollY + featuredTop - toolbarBottom), behavior: 'instant' });
    });
  }
  function toolbarNavHeight() {
    return navHeight();
  }
  function showToolbar() {
    toolbar.classList.remove('is-hidden');
  }
  function holdToolbarOpen(duration) {
    toolbarOpenUntil = Math.max(toolbarOpenUntil, performance.now() + duration);
    showToolbar();
  }
  function toolbarMustStayVisible() {
    return !mobileQuery.matches
      || toolbarOpenUntil > performance.now()
      || openTrigger
      || toolbar.matches(':focus-within')
      || window.scrollY <= toolbarStartY - toolbarNavHeight();
  }
  function updateToolbarVisibility() {
    if (toolbarScrollFrame) return;
    toolbarScrollFrame = requestAnimationFrame(function () {
      toolbarScrollFrame = 0;
      updateToolbarStuck();
      var y = window.scrollY;
      if (toolbarMustStayVisible()) {
        showToolbar();
        toolbarLastY = y;
        toolbarDirection = 0;
        toolbarDirectionAnchor = y;
        return;
      }
      var delta = y - toolbarLastY;
      if (Math.abs(delta) >= 1) {
        var direction = delta > 0 ? 1 : -1;
        if (direction !== toolbarDirection) {
          toolbarDirection = direction;
          toolbarDirectionAnchor = y;
        } else if (Math.abs(y - toolbarDirectionAnchor) >= 10) {
          toolbar.classList.toggle('is-hidden', direction > 0);
          toolbarDirectionAnchor = y;
        }
      }
      toolbarLastY = y;
    });
  }
  function updateMapVisibility() {
    var isMobile = mobileQuery.matches;
    if (mapToggle) {
      mapToggle.hidden = !isMobile;
      mapToggle.setAttribute('aria-expanded', String(isMobile && mapOpen));
    }
    if (isMobile) {
      mapWrap.hidden = !mapOpen;
    } else {
      mapOpen = true;
      mapWrap.hidden = false;
    }
    renderPlaces();
    if (!isMobile && !leafletMap && !mapWrap.classList.contains('tjmap-local')) {
      tjLoadLeaflet().then(initLeaflet).catch(function () { renderLocal(); });
    }
    scheduleMapTopAlignment();
  }
  function toggleMap() {
    mapOpen = !mapOpen;
    updateMapVisibility();
    if (!mapOpen) return;
    if (!leafletMap && mapWrap.dataset.mapStatus !== 'offline') {
      tjLoadLeaflet().then(initLeaflet).catch(function () { renderLocal(); });
    } else if (leafletMap) {
      leafletMap.invalidateSize({ pan: false });
      renderLeaflet();
    } else {
      renderLocal();
    }
    scrollMapIntoView();
  }

  function typeValues() {
    var order = ['club', 'bar', 'livehouse'];
    return order.filter(function (type) { return venues.some(function (venue) { return venue.type === type; }); });
  }
  /* 地図と絞り込みの分け方。地方 → 県。CITY が県名でない会場は cityPrefecture で県に直す。
     北海道と沖縄は地方と県が同じ名前なので、1段だけになる。 */
  var regionGroups = {
    'HOKKAIDO': ['HOKKAIDO'],
    'TOHOKU': ['AOMORI', 'IWATE', 'MIYAGI', 'AKITA', 'YAMAGATA', 'FUKUSHIMA'],
    'KANTO': ['TOKYO', 'KANAGAWA', 'CHIBA', 'SAITAMA', 'IBARAKI', 'TOCHIGI', 'GUNMA'],
    'CHUBU': ['AICHI', 'NAGANO', 'NIIGATA', 'TOYAMA', 'ISHIKAWA', 'FUKUI', 'YAMANASHI', 'GIFU', 'SHIZUOKA'],
    'KANSAI': ['OSAKA', 'KYOTO', 'HYOGO', 'NARA', 'SHIGA', 'WAKAYAMA', 'MIE'],
    'CHUGOKU-SHIKOKU': ['HIROSHIMA', 'OKAYAMA', 'TOTTORI', 'SHIMANE', 'YAMAGUCHI', 'KAGAWA', 'TOKUSHIMA', 'EHIME', 'KOCHI'],
    'KYUSHU': ['FUKUOKA', 'SAGA', 'NAGASAKI', 'KUMAMOTO', 'OITA', 'MIYAZAKI', 'KAGOSHIMA'],
    'OKINAWA': ['OKINAWA']
  };
  var cityPrefecture = { HAKUBA: 'NAGANO' };
  function prefectureOf(venue) { return cityPrefecture[venue.city] || venue.city || ''; }
  function regionOf(venue) {
    var prefecture = prefectureOf(venue);
    return Object.keys(regionGroups).find(function (region) { return regionGroups[region].includes(prefecture); }) || prefecture;
  }
  function placeLabel(value) { return value === 'CHUGOKU-SHIKOKU' ? 'CHUGOKU / SHIKOKU' : value; }
  /* 名前ごとの会場を、数の多い順に並べる。同じ数なら名前順。 */
  function groupVenues(list, nameOf) {
    var groups = {};
    list.forEach(function (venue) {
      var name = nameOf(venue);
      if (name) (groups[name] = groups[name] || []).push(venue);
    });
    return Object.keys(groups).map(function (name) { return { name: name, venues: groups[name] }; })
      .sort(function (a, b) { return b.venues.length - a.venues.length || a.name.localeCompare(b.name); });
  }
  var areaGroups = {
    TOKYO: {
      'SHIBUYA': ['SHIBUYA'],
      'DAIKANYAMA / EBISU': ['DAIKANYAMA', 'EBISU', 'NAKAMEGURO'],
      'SHIMOKITAZAWA': ['SHIMOKITAZAWA'],
      'AOYAMA / HARAJUKU': ['AOYAMA', 'OMOTESANDO', 'JINGUMAE', 'HARAJUKU'],
      'SHINJUKU': ['SHINJUKU', 'KABUKICHO', 'HATAGAYA'],
      'ROPPONGI': ['ROPPONGI', 'NISHI-AZABU', 'NISHIAZABU', 'AZABU', 'AKASAKA'],
      'AKIHABARA / ASAKUSA': ['AKIHABARA', 'JIMBOCHO', 'ASAKUSABASHI', 'ASAKUSA', 'UENO', 'YOSHIWARA', 'KITA-SENJU'],
      'NAKANO / KOENJI': ['NAKANO', 'HIGASHI-KOENJI', 'KOENJI', 'OCHIAI', 'TAKADANOBABA'],
      'SANGENJAYA / IKEJIRI': ['SANGENJAYA', 'IKEJIRI-OHASHI']
    },
    OSAKA: {
      'SHINSAIBASHI / NAMBA': ['SHINSAIBASHI', 'SOEMONCHO', 'MINAMI-HORIE', 'URA-NAMBA', 'NAMBA'],
      'HONMACHI / KITAHAMA': ['SAKAISUJI-HONMACHI', 'HONMACHI', 'KITAHAMA'],
      'UMEDA': ['UMEDA']
    },
    AICHI: {
      'NAGOYA': ['NAGOYA', 'SAKAE', 'SHINSAKAE', 'IMAIKE', 'FUSHIMI', 'OSU', 'MEIEKI', 'KANAYAMA', 'CHIKUSA'],
      'TOYOHASHI': ['TOYOHASHI']
    },
    HOKKAIDO: {
      'SAPPORO': ['SAPPORO', 'SUSUKINO', 'ODORI'],
      'NISEKO': ['NISEKO', 'NISEKO-HIRAFU', 'HIRAFU', 'KUTCHAN']
    }
  };

  function areaLabel(venue) {
    var area = String(venue.area || '').trim().toUpperCase();
    var groups = areaGroups[prefectureOf(venue)];
    if (!groups) return area || 'OTHER AREAS';
    return Object.keys(groups).find(function (label) { return groups[label].includes(area); }) || 'OTHER AREAS';
  }
  /* OTHER AREAS は、中身が3か所までなら地名で見せる（例 HACHIOJI / MAGOME）。 */
  function areaText(label, place) {
    if (label !== 'OTHER AREAS') return label;
    var names = groupVenues(venues.filter(function (venue) { return inPlace(venue, place) && areaLabel(venue) === label; }), function (venue) { return String(venue.area || '').toUpperCase(); });
    return names.length && names.length <= 3 ? names.map(function (group) { return group.name; }).join(' / ') : label;
  }
  function areaSlug(label) {
    return label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  }
  /* place は県か地方の名前。 */
  function inPlace(venue, place) { return prefectureOf(venue) === place || regionOf(venue) === place; }
  function hasAreas(city) { return !!areaGroups[city]; }
  /* 1つ前の段。エリア → 県 → 地方 → 全国。会場のある県が1つだけの地方は、県と同じ画面になるので飛ばす。 */
  function parentPlace() {
    if (state.city === 'ALL') return null;
    if (state.subarea) return state.city;
    var venue = venues.find(function (item) { return prefectureOf(item) === state.city; });
    var region = venue && regionOf(venue);
    if (!region || region === state.city) return 'ALL';
    return venues.some(function (item) { return regionOf(item) === region && prefectureOf(item) !== state.city; }) ? region : 'ALL';
  }
  function parentLabel(parent) { return parent === 'ALL' ? 'ALL JAPAN' : placeLabel(parent); }
  function readUrl() {
    var url = new URL(location.href);
    var params = url.searchParams;
    var area = params.get('area');
    var type = params.get('type') || new URLSearchParams(location.hash.replace(/^#/, '')).get('type');
    area = cityPrefecture[area] || area;
    state.city = venues.some(function (venue) { return prefectureOf(venue) === area || regionOf(venue) === area; }) ? area : 'ALL';
    state.type = typeValues().includes(type) ? type : 'ALL';
    var subarea = params.get('subarea');
    /* まとめる前のエリア名（例 shinsaibashi）の古いアドレスは、今のまとまりに読み替える。 */
    var inArea = hasAreas(state.city) && subarea && venues.find(function (venue) {
      return inPlace(venue, state.city) && [areaSlug(areaLabel(venue)), areaSlug(String(venue.area || ''))].includes(subarea);
    });
    state.subarea = inArea ? areaSlug(areaLabel(inArea)) : '';
    if (params.has('region') || (params.has('subarea') && !state.subarea)) {
      params.delete('region');
      if (!state.subarea) params.delete('subarea');
      history.replaceState(history.state, '', url);
    }
  }
  function queryFor(next) {
    var url = new URL(location.pathname, location.origin);
    if (next.city !== 'ALL') url.searchParams.set('area', next.city);
    if (next.subarea) url.searchParams.set('subarea', next.subarea);
    if (next.type !== 'ALL') url.searchParams.set('type', next.type);
    return url.pathname + url.search;
  }
  /* push: 都市の解除をした時は履歴を1つ足す（戻るで前の絞り込みに戻れる。段B の直し）。 */
  function syncUrl(push) {
    var next = queryFor(state);
    if (push && next !== location.pathname + location.search) history.pushState(null, '', next);
    else history.replaceState(history.state, '', next);
  }
  function filtered() {
    return venues.filter(function (venue) {
      return matchesRegion(venue)
        && (state.type === 'ALL' || venue.type === state.type);
    }).sort(function (a, b) { return orderRank[a.id] - orderRank[b.id]; });
  }
  function genreLine(venue) {
    var values = Array.isArray(venue.genre) ? venue.genre : String(venue.genre || '').split(/[\s,\/]+/);
    return values.map(function (value) { return String(value).trim(); }).filter(Boolean).slice(0, 3).join(' / ');
  }
  function typeLine(venue) {
    return String(venue.type || '').toUpperCase();
  }
  function metaLine(venue) {
    return [venue.area, venue.city, typeLine(venue)].filter(Boolean).join(' · ');
  }
  function imageMarkup(venue, sizes, eager, className) {
    if (!venue.image || !String(venue.image).trim()) return '<div class="venue-image-placeholder" aria-hidden="true"></div>';
    var src = typeof tjCardAssetPath === 'function' ? tjCardAssetPath(venue.image) : tjAssetPath(venue.image);
    var srcset = eager && typeof tjHeroSrcsetAttr === 'function' ? tjHeroSrcsetAttr(venue.image, sizes) : (typeof tjCardSrcsetAttr === 'function' ? tjCardSrcsetAttr(venue.image, sizes) : '');
    var dimensions = typeof tjImageSizeAttrs === 'function' ? tjImageSizeAttrs(venue.image) : '';
    return '<img class="' + (className || '') + '" ' + dimensions + srcset + ' src="' + esc(src) + '" alt="" loading="' + (eager ? 'eager' : 'lazy') + '"' + (eager ? ' fetchpriority="high"' : '') + ' decoding="async" style="' + esc(window.tjMagObjectPosition(venue.imagePosition) || '') + '">';
  }
  function detailHref(venue) {
    return (isEn ? '/en' : '') + '/venues/' + encodeURIComponent(venue.id) + '.html';
  }
  function values() {
    var list = filtered();
    var featured = list.find(function (venue) { return venue.id === state.featuredId; }) || list[0] || venues[0] || null;
    if (featured && !list.some(function (venue) { return venue.id === featured.id; })) featured = list[0] || null;
    state.featuredId = featured ? featured.id : '';
    return { list: list, featured: featured, pins: list.filter(function (venue) { return Number.isFinite(Number(venue.lat)) && Number.isFinite(Number(venue.lng)); }) };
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

  function matchesRegion(venue) {
    return state.city === 'ALL' || (inPlace(venue, state.city)
      && (!state.subarea || areaSlug(areaLabel(venue)) === state.subarea));
  }

  function renderFilters(count) {
    var typePool = venues.filter(function (venue) { return state.type === 'ALL' || venue.type === state.type; });
    var cityOptions = option('ALL', 'ALL JAPAN', typePool.length, state.city === 'ALL')
      + groupVenues(typePool, regionOf).map(function (region) {
        var prefectures = groupVenues(region.venues, prefectureOf).filter(function (item) { return item.name !== region.name; });
        return '<div class="hub-region" role="group" aria-label="' + esc(placeLabel(region.name)) + '">'
          + option(region.name, placeLabel(region.name), region.venues.length, region.name === state.city)
          + prefectures.map(function (item) { return option(item.name, item.name, item.venues.length, item.name === state.city); }).join('') + '</div>';
      }).join('');
    var regionLabel = state.city === 'ALL' ? 'ALL JAPAN' : placeLabel(state.city);
    var areaOptions = '';
    if (hasAreas(state.city)) {
      var cityPool = typePool.filter(function (venue) { return inPlace(venue, state.city); });
      var counts = new Map();
      venues.filter(function (venue) { return inPlace(venue, state.city); }).forEach(function (venue) {
        var label = areaLabel(venue);
        if (!counts.has(label)) counts.set(label, 0);
        if (state.type === 'ALL' || venue.type === state.type) counts.set(label, counts.get(label) + 1);
      });
      areaOptions = '<div class="hub-areas">' + option('all', 'ALL ' + state.city, cityPool.length, !state.subarea)
        + Array.from(counts.keys()).sort(function (a, b) {
          if (a === 'OTHER AREAS') return 1;
          if (b === 'OTHER AREAS') return -1;
          return counts.get(b) - counts.get(a) || a.localeCompare(b);
        }).map(function (label) {
          var slug = areaSlug(label);
          if (slug === state.subarea) regionLabel = areaText(label, state.city);
          return option(slug, areaText(label, state.city), counts.get(label), slug === state.subarea);
        }).join('') + '</div>';
    }
    setFilter('venue-regions', regionLabel, count, state.city !== 'ALL', '<div>' + cityOptions + '</div>' + areaOptions);
    var regionPool = venues.filter(matchesRegion);
    setFilter('venue-types', state.type === 'ALL' ? 'ALL TYPES' : state.type.toUpperCase(), null, state.type !== 'ALL',
      option('ALL', 'ALL TYPES', regionPool.length, state.type === 'ALL') + typeValues().map(function (type) {
        return option(type, type.toUpperCase(), regionPool.filter(function (venue) { return venue.type === type; }).length, type === state.type);
      }).join(''));
  }

  function selectRegion(city, subarea) {
    state.city = city;
    state.subarea = subarea;
    state.featuredId = '';
    state.picked = false;
    syncUrl(true);
    render();
  }
  function areaItems(list) {
    return groupVenues(list, areaLabel).sort(function (a, b) { return (a.name === 'OTHER AREAS') - (b.name === 'OTHER AREAS'); })
      .map(function (group) { return { city: state.city, subarea: areaSlug(group.name), label: areaText(group.name, state.city), count: group.venues.length }; });
  }
  /* 地図の上の横並びのボタン（スマホだけ）。次に選べる場所。その先が無い時は、同じ段のほかの場所を出す。
     戻るボタンは地図の右上にあるので、ここにはスマホで地図を閉じている時だけ出す。 */
  function renderPlaces() {
    var pool = venues.filter(function (venue) { return state.type === 'ALL' || venue.type === state.type; });
    var parent = parentPlace();
    var toItem = function (group) { return { city: group.name, subarea: '', label: placeLabel(group.name), count: group.venues.length }; };
    var items;
    if (!parent) items = groupVenues(pool, regionOf).map(toItem);
    else if (hasAreas(state.city)) items = areaItems(pool.filter(function (venue) { return inPlace(venue, state.city); }));
    else if (regionGroups[state.city] && groupVenues(venues.filter(function (venue) { return regionOf(venue) === state.city; }), prefectureOf).length > 1) {
      items = groupVenues(pool.filter(function (venue) { return regionOf(venue) === state.city; }), prefectureOf).map(toItem);
    } else items = groupVenues(pool.filter(function (venue) { return parent === 'ALL' || regionOf(venue) === parent; }), parent === 'ALL' ? regionOf : prefectureOf).map(toItem);
    var html = parent && mapWrap.hidden ? '<button type="button" class="venue-place venue-place-back" data-back aria-label="Back to ' + esc(parentLabel(parent)) + '"><span aria-hidden="true">←</span> ' + esc(parentLabel(parent)) + '</button>' : '';
    placeBar.innerHTML = html + '<div class="venue-places-list">' + items.map(function (item) {
      var active = item.city === state.city && item.subarea === state.subarea;
      return '<button type="button" class="venue-place" aria-pressed="' + active + '" data-city="' + esc(item.city) + '" data-subarea="' + esc(item.subarea) + '">' + esc(item.label) + ' <span class="venue-bubble-count">' + item.count + '</span></button>';
    }).join('') + '</div>';
    var list = placeBar.querySelector('.venue-places-list');
    var current = list.querySelector('[aria-pressed="true"]');
    if (current) list.scrollLeft = current.offsetLeft - list.offsetLeft - 24;
  }
  function goBack() {
    var parent = parentPlace();
    if (!parent) return;
    closeMenu(false);
    selectRegion(parent, '');
  }
  function updateMapLabels(count, featured) {
    var parent = parentPlace();
    mapReset.hidden = !parent;
    mapZoom.hidden = !parent || !leafletMap;
    if (parent) {
      mapReset.lastElementChild.textContent = parentLabel(parent);
      mapReset.setAttribute('aria-label', 'Back to ' + parentLabel(parent));
    }
    var grouped = mapWrap.classList.contains('has-bubbles');
    document.getElementById('venue-map-count').textContent = 'Map · ' + count + (grouped ? ' venue' : ' pin') + (count === 1 ? '' : 's');
    /* 選ぶ前は使い方、選んだ後はその会場のページへのリンクにする。 */
    var label = document.getElementById('venue-map-featured');
    var picked = state.picked && featured;
    label.hidden = grouped && !picked;
    if (picked) label.href = detailHref(featured); else label.removeAttribute('href');
    label.textContent = picked ? loc(featured.name, '', featured.name_en) + ' →'
      : (window.matchMedia('(hover: none) and (pointer: coarse)').matches ? 'Tap a pin' : 'Hover a pin');
  }
  function renderFeatured(featured) {
    var card = document.getElementById('venue-featured-card');
    if (!featured) { card.hidden = true; return; }
    card.hidden = false;
    card.href = detailHref(featured);
    card.innerHTML = '<div class="venue-featured-image">' + imageMarkup(featured, '(max-width: 900px) calc(100vw - 32px), 36vw', true) + '</div><div class="venue-featured-copy"><span class="mono red">Featured venue</span><h2 class="disp">' + esc(loc(featured.name, '', featured.name_en)) + '</h2><span class="mono venue-featured-meta">' + esc(metaLine(featured)) + '</span><p class="venue-featured-desc">' + esc(loc(featured.desc, '', featured.desc_en)) + '</p></div>';
  }
  function renderGrid(list, featured) {
    var cards = list.filter(function (venue) { return !featured || venue.id !== featured.id; });
    var grid = document.getElementById('venues-grid');
    grid.innerHTML = cards.length ? cards.map(function (venue) {
      return '<a class="venue-grid-card" data-venue-detail-link data-type="' + esc(venue.type || '') + '" href="' + detailHref(venue) + '"><div class="venue-grid-image">' + imageMarkup(venue, '(max-width: 900px) calc(100vw - 32px), (max-width: 1360px) calc(25vw - 40px), 302px', false) + '<span class="venue-fav-mount" data-fav-mount="venue" data-fav-id="' + esc(venue.id) + '"></span></div><div class="venue-grid-title-row"><h3 class="disp venue-grid-title">' + esc(loc(venue.name, '', venue.name_en)) + '</h3><span class="mono venue-grid-city">' + esc(venue.city || '') + '</span></div><span class="mono venue-grid-meta">' + esc(typeLine(venue)) + '</span><span class="mono venue-grid-genre">' + esc(genreLine(venue)) + '</span></a>';
    }).join('') : '<p class="venues-empty">No venues match.</p>';
    document.getElementById('venues-grid-count').textContent = cards.length + ' / ' + venues.length;
    grid.querySelectorAll('[data-fav-mount]').forEach(function (mount) { window.tjFav?.attachHeart(mount, 'venue', mount.dataset.favId, { size: 'sm' }); });
  }
  function setActivePin(id) {
    /* 選んだ会場の名前が、隣のピンの下に隠れないよう一番上に出す。 */
    shownPins.forEach(function (venue) { leafletMarkers[venue.id]?.setZIndexOffset(String(venue.id) === id ? 1000 : 0); });
    document.querySelectorAll('#venue-map .club-pin, #venue-map .bar-pin').forEach(function (pin) { pin.classList.toggle('active', pin.dataset.id === id); });
    document.querySelectorAll('#venue-map .venue-pin').forEach(function (pin) { pin.classList.toggle('active', pin.dataset.id === id); });
    document.querySelectorAll('#venue-map .lpin').forEach(function (pin) { pin.classList.toggle('active', pin.dataset.id === id); });
  }
  function choose(id) {
    state.featuredId = id;
    state.picked = true;
    var current = values();
    renderFeatured(current.featured);
    updateMapLabels(current.pins.length, current.featured);
    setActivePin(current.featured && current.featured.id);
  }
  function renderLocal() {
    if (!mapSurface) return;
    mapSurface.classList.add('tjmap-local');
    var current = values();
    var pins = current.pins;
    var points = pins.map(function (venue) { return [Number(venue.lng), Math.log(Math.tan(Math.PI / 4 + Number(venue.lat) * Math.PI / 360))]; });
    var width = mapSurface.clientWidth || 800;
    var height = mapSurface.clientHeight || 600;
    var padding = 56;
    var minX = points.length ? Math.min.apply(null, points.map(function (point) { return point[0]; })) : 0;
    var maxX = points.length ? Math.max.apply(null, points.map(function (point) { return point[0]; })) : 1;
    var minY = points.length ? Math.min.apply(null, points.map(function (point) { return point[1]; })) : 0;
    var maxY = points.length ? Math.max.apply(null, points.map(function (point) { return point[1]; })) : 1;
    var sx = maxX - minX || 0.01;
    var sy = maxY - minY || 0.01;
    var scale = points.length > 1 ? Math.min((width - padding * 2) / sx, (height - padding * 2) / sy) : 1;
    var ox = (width - sx * scale) / 2;
    var oy = (height - sy * scale) / 2;
    mapSurface.innerHTML = '<div class="lgrid"></div>' + pins.map(function (venue, index) {
      var point = points[index];
      var x = points.length > 1 ? ox + (point[0] - minX) * scale : width / 2;
      var y = points.length > 1 ? oy + (maxY - point[1]) * scale : height / 2;
      var id = esc(venue.id);
      var name = esc(loc(venue.name, '', venue.name_en));
      return '<button class="lpin" data-id="' + id + '" style="left:' + x.toFixed(1) + 'px;top:' + y.toFixed(1) + 'px" aria-label="' + name + '"><span class="venue-pin" data-id="' + id + '"><span class="' + (venue.type === 'bar' ? 'bar-pin' : 'club-pin') + '" data-id="' + id + '"></span><span class="pin-lbl">' + name + '</span></span></button>';
    }).join('');
    mapWrap.dataset.mapStatus = 'offline';
    alignMapTop();
    updateMapLabels(pins.length, current.featured);
    setActivePin(current.featured && current.featured.id);
  }
  var bubbles = [];
  var shownPins = [];
  var mapOkinawa = document.getElementById('venue-map-okinawa');
  /* 全国は地方ごと、県が2つ以上ある地方は県ごと、エリア分けのある県はエリアごとの丸にまとめる。
     どのまとまりにも入らない会場（OTHER AREAS）は loose として、ピンのまま出す。 */
  function mapGroups(pins) {
    if (state.city === 'ALL') return groupVenues(pins, regionOf);
    if (regionGroups[state.city]) {
      var groups = groupVenues(pins, prefectureOf);
      if (groups.length > 1) return groups;
    }
    if (!hasAreas(state.city) || state.subarea) return null;
    var areas = groupVenues(pins, areaLabel);
    var named = areas.filter(function (group) { return group.name !== 'OTHER AREAS'; });
    if (!named.length || areas.length < 2) return null;
    named.loose = areas.filter(function (group) { return group.name === 'OTHER AREAS'; }).flatMap(function (group) { return group.venues; });
    return named;
  }
  function clearLeafletMarkers() {
    Object.keys(leafletMarkers).forEach(function (id) { leafletMap.removeLayer(leafletMarkers[id]); });
    leafletMarkers = {};
    bubbles = [];
    shownPins = [];
  }
  function selectFromMap(place, subarea) {
    selectRegion(place, subarea || '');
    toolbar.querySelector('.hub-trigger').focus({ preventScroll: true });
  }
  function renderPins(pins, loose) {
    shownPins = pins;
    pins.forEach(function (venue) {
      var id = String(venue.id);
      var name = esc(loc(venue.name, '', venue.name_en));
      var pinClass = venue.type === 'bar' ? 'bar-pin' : 'club-pin';
      var icon = L.divIcon({ className: '', html: '<div class="venue-pin" data-id="' + esc(id) + '"><span class="' + pinClass + '" data-id="' + esc(id) + '"></span><span class="pin-lbl">' + name + '</span></div>', iconSize: [10, 10], iconAnchor: [5, 5] });
      var marker = L.marker([Number(venue.lat), Number(venue.lng)], { icon: icon, alt: name }).addTo(leafletMap);
      marker.on('mouseover', function () { choose(id); });
      marker.on('click', function () { choose(id); });
      if (marker._icon) marker._icon.setAttribute('aria-label', name);
      leafletMarkers[id] = marker;
    });
    /* 動きを付けない。動いている途中で次のエリアを押すと、前の位置に引き戻されるため。 */
    if (pins.length && !loose) leafletMap.fitBounds(pinBounds(pins), { padding: [48, 48], maxZoom: 16, animate: false });
    spreadPins();
  }
  /* 同じビルや隣どうしの会場は、どこまで拡大しても重なる。押し分けられる間隔まで、画面の上で少しずつ離す。 */
  function spreadPins() {
    if (!leafletMap) return;
    var items = spread(shownPins.map(function (venue) { return leafletMap.latLngToContainerPoint([Number(venue.lat), Number(venue.lng)]); }), mobileQuery.matches ? 24 : 18);
    items.forEach(function (item, index) {
      var pin = leafletMarkers[shownPins[index].id]?.getElement().querySelector('.venue-pin');
      if (!pin) return;
      pin.classList.toggle('is-right', item.x > mapWrap.clientWidth * 0.6);
      pin.style.left = (item.x - item.startX).toFixed(1) + 'px';
      pin.style.top = (item.y - item.startY).toFixed(1) + 'px';
    });
  }
  function spread(points, gap) {
    var items = points.map(function (point, index) { return { x: point.x, y: point.y, startX: point.x, startY: point.y, angle: index * 2.4 }; });
    for (var pass = 0; pass < 60; pass += 1) {
      var moved = false;
      items.forEach(function (a, i) {
        items.slice(i + 1).forEach(function (b) {
          var dx = b.x - a.x, dy = b.y - a.y, distance = Math.hypot(dx, dy);
          if (distance >= gap - 0.5) return;
          if (distance < 0.01) { dx = Math.cos(b.angle); dy = Math.sin(b.angle); distance = 0; }
          var push = (gap - distance) / 2, length = distance || 1;
          a.x -= dx / length * push; a.y -= dy / length * push;
          b.x += dx / length * push; b.y += dy / length * push;
          moved = true;
        });
      });
      if (!moved) break;
    }
    return items;
  }
  function pinBounds(pins) {
    return L.latLngBounds(pins.map(function (venue) { return [Number(venue.lat), Number(venue.lng)]; }));
  }
  function renderBubbles(groups) {
    var national = state.city === 'ALL';
    var areas = !!groups.loose;
    var small = mobileQuery.matches;
    var centers = [];
    groups.forEach(function (group) {
      /* 沖縄まで1画面に入れると本州が小さくなるので、全国では左下のボタンにする。 */
      if (national && group.name === 'OKINAWA') return;
      var count = group.venues.length;
      var center = ['lat', 'lng'].map(function (key) {
        return group.venues.reduce(function (sum, venue) { return sum + Number(venue[key]); }, 0) / count;
      });
      var size = Math.round((small ? 8 : 10) + Math.min(Math.sqrt(count), 8) * (small ? 2 : 2.8));
      /* スマホのエリアは丸が近いので、軒数を丸の中に出し、名前は重ならない所だけに付ける。名前は地図の上のボタンにもある。 */
      var compact = areas && small;
      if (compact) size = Math.max(26, size + 8);
      var text = compact ? group.name.split(' / ')[0] : placeLabel(group.name);
      var icon = L.divIcon({ className: 'venue-bubble-marker', iconSize: [0, 0],
        html: '<button type="button" class="venue-bubble" data-place="' + esc(group.name) + '" aria-label="' + esc(placeLabel(group.name)) + ' ' + count + '" style="--size:' + size + 'px"><span class="venue-bubble-dot" aria-hidden="true">' + (compact ? count : '') + '</span>'
          + '<span class="venue-bubble-label">' + esc(text) + (compact ? '' : ' <span class="venue-bubble-count">' + count + '</span>') + '</span></button>' });
      var marker = L.marker(center, { icon: icon, keyboard: false }).addTo(leafletMap);
      var button = marker.getElement().querySelector('button');
      button.addEventListener('click', function (event) {
        L.DomEvent.stopPropagation(event);
        if (areas) selectFromMap(state.city, areaSlug(group.name)); else selectFromMap(group.name);
      });
      leafletMarkers['place:' + group.name] = marker;
      bubbles.push({ marker: marker, button: button, compact: compact, count: count, size: size, label: button.querySelector('.venue-bubble-label') });
      centers.push(center);
    });
    if (national) leafletMap.fitBounds([[31.5, 130.2], [43.3, 141.6]], { padding: small ? [0, 12] : [20, 34], animate: false });
    else leafletMap.fitBounds(L.latLngBounds(centers), { padding: small ? (areas ? [28, 56] : [64, 64]) : [110, 80], maxZoom: areas ? 13 : 9, animate: false });
    /* 遠くの1軒に合わせて縮尺が広がらないよう、丸だけで範囲を決めた後にピンを足す。 */
    if (areas) renderPins(groups.loose, true);
  }
  /* 名前の札を、ほかの札・丸・地図の上の表示と重ならない側に置く。会場や県が増えても手で直さなくてよい。 */
  function placeBubbleLabels() {
    if (!leafletMap || !bubbles.length) return;
    var frame = mapWrap.getBoundingClientRect();
    if (!frame.width) return;
    var overlap = function (a, b) {
      return Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
    };
    var taken = Array.from(mapWrap.querySelectorAll('.maplbl, .venue-map-reset, .venue-map-okinawa, .venue-map-zoom, .leaflet-control-attribution')).map(function (el) {
      var rect = el.getBoundingClientRect();
      return { left: rect.left - frame.left, right: rect.right - frame.left, top: rect.top - frame.top, bottom: rect.bottom - frame.top };
    });
    shownPins.forEach(function (venue) {
      var point = leafletMap.latLngToContainerPoint([Number(venue.lat), Number(venue.lng)]);
      taken.push({ left: point.x - 12, right: point.x + 12, top: point.y - 12, bottom: point.y + 12 });
    });
    bubbles.sort(function (a, b) { return b.count - a.count; });
    var points = bubbles.map(function (bubble) { return leafletMap.latLngToContainerPoint(bubble.marker.getLatLng()); });
    if (bubbles[0].compact) points = spread(points, 32);
    /* 前の配置で隠した札も、幅を測り直せるよう一度出す。 */
    bubbles.forEach(function (bubble) { bubble.label.hidden = false; });
    var items = bubbles.map(function (bubble, index) {
      var point = points[index];
      if (bubble.compact) {
        bubble.button.style.left = (point.x - point.startX).toFixed(1) + 'px';
        bubble.button.style.top = (point.y - point.startY).toFixed(1) + 'px';
      }
      var half = bubble.size / 2 + 2;
      /* よその丸のすぐ横に札が来ると、その丸の名前に見えるので、8px 余分に空ける。 */
      var dot = { left: point.x - half - 8, right: point.x + half + 8, top: point.y - half - 8, bottom: point.y + half + 8 };
      return { bubble: bubble, dot: dot, point: point, half: half, label: bubble.label, width: bubble.label.offsetWidth, height: bubble.label.offsetHeight };
    });
    if (bubbles[0].compact) {
      var placed = [];
      items.forEach(function (item) {
        var others = taken.concat(items.filter(function (other) { return other !== item; }).map(function (other) {
          return { left: other.dot.left + 7, right: other.dot.right - 7, top: other.dot.top + 7, bottom: other.dot.bottom - 7 };
        }), placed);
        var best = bestLabelBox(item, others, [], frame, overlap);
        item.label.hidden = others.some(function (other) { return overlap(best, other) > 0; });
        if (item.label.hidden) return;
        placed.push(best);
        item.label.style.left = (best.left - item.point.x).toFixed(1) + 'px';
        item.label.style.top = (best.top - item.point.y).toFixed(1) + 'px';
      });
      return;
    }
    /* 先に置いた札が場所を取りすぎないよう、全部置いた後にもう2回だけ選び直す。 */
    for (var pass = 0; pass < 3; pass += 1) {
      items.forEach(function (item) {
        var others = taken.slice(), labels = [];
        items.forEach(function (other) {
          if (other === item) return;
          others.push(other.dot);
          if (other.box) labels.push(other.box);
        });
        item.box = bestLabelBox(item, others, labels, frame, overlap);
      });
    }
    items.forEach(function (item) {
      item.label.style.left = (item.box.left - item.point.x).toFixed(1) + 'px';
      item.label.style.top = (item.box.top - item.point.y).toFixed(1) + 'px';
    });
  }
  function bestLabelBox(item, others, labels, frame, overlap) {
    var w = item.width, h = item.height, best = null;
    [item.half + 4, item.half + 18].forEach(function (gap, far) {
      var offsets = [[gap, -h / 2], [-gap - w, -h / 2]];
      [0.5, 0.25, 0.75, 0, 1].forEach(function (slide) { offsets.push([-w * slide, gap], [-w * slide, -gap - h]); });
      offsets.forEach(function (offset) {
        var left = item.point.x + offset[0], top = item.point.y + offset[1];
        var box = { left: left, right: left + w, top: top, bottom: top + h };
        var padded = { left: left - 2, right: left + w + 2, top: top - 2, bottom: top + h + 2 };
        var inside = overlap(box, { left: 4, top: 4, right: frame.width - 4, bottom: frame.height - 4 });
        var cost = (w * h - inside) * 4 + far * 20 + others.reduce(function (sum, other) { return sum + overlap(padded, other); }, 0)
          + labels.reduce(function (sum, other) { return sum + overlap(padded, other) * 4; }, 0);
        if (!best || cost < best.cost - 0.5) best = { cost: cost, box: box };
      });
    });
    return best.box;
  }
  function renderLeaflet() {
    if (!leafletMap) return;
    var current = values();
    var groups = mapGroups(current.pins);
    clearLeafletMarkers();
    /* 途中の拡大率は、地図の細かさより収まりを優先する全国とエリアの丸だけで使う。 */
    leafletMap.options.zoomSnap = groups && (state.city === 'ALL' || groups.loose) ? 0.25 : 1;
    mapWrap.classList.toggle('has-bubbles', !!groups);
    if (groups) renderBubbles(groups); else renderPins(current.pins);
    var okinawa = state.city === 'ALL' && groups.find(function (group) { return group.name === 'OKINAWA'; });
    mapOkinawa.hidden = !okinawa;
    if (okinawa) mapOkinawa.querySelector('.venue-bubble-count').textContent = okinawa.venues.length;
    mapWrap.dataset.mapStatus = 'ready';
    alignMapTop();
    updateMapLabels(current.pins.length, current.featured);
    setActivePin(current.featured && current.featured.id);
    placeBubbleLabels();
  }
  function initLeaflet() {
    if (!window.L || leafletMap || !mapSurface) return;
    mapSurface.classList.remove('tjmap-local');
    leafletMap = L.map(mapSurface, { center: [35.658, 139.699], zoom: 13, minZoom: 4, maxZoom: 18, zoomControl: false, attributionControl: true, scrollWheelZoom: false });
    mapWrap.dataset.mapStatus = 'ready';
    window.tjAddMapTiles(leafletMap, { timeout: 15000, onOffline: function () { mapWrap.classList.remove('has-bubbles'); mapOkinawa.hidden = true; mapZoom.hidden = true; bubbles = []; shownPins = []; leafletMarkers = {}; if (leafletMap) { leafletMap.remove(); leafletMap = null; } renderLocal(); } });
    renderLeaflet();
    leafletMap.invalidateSize({ pan: false });
    leafletMap.on('zoomend resize', function () { spreadPins(); placeBubbleLabels(); });
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(placeBubbleLabels);
  }
  function saveState() {
    try {
      sessionStorage.setItem(stateKey, JSON.stringify({ url: location.pathname + location.search, scrollY: scrollY, savedAt: Date.now(), order: venues.slice().sort(function (a, b) { return orderRank[a.id] - orderRank[b.id]; }).map(function (venue) { return venue.id; }) }));
    } catch (_) {}
  }
  function savedState(event) {
    if (event && event.persisted) return null;
    try {
      var saved = JSON.parse(sessionStorage.getItem(stateKey) || 'null');
      if (!saved || saved.url !== location.pathname + location.search || Date.now() - saved.savedAt > 1800000) return null;
      return saved;
    } catch (_) { return null; }
  }
  function setOrder(order) {
    var seen = {};
    var ids = [];
    (order || []).forEach(function (id) {
      if (!seen[id] && venues.some(function (venue) { return venue.id === id; })) { seen[id] = true; ids.push(id); }
    });
    venues.forEach(function (venue) { if (!seen[venue.id]) { seen[venue.id] = true; ids.push(venue.id); } });
    orderRank = {};
    ids.forEach(function (id, index) { orderRank[id] = index; });
  }
  function shuffleOrder() {
    var ids = venues.map(function (venue) { return venue.id; });
    for (var i = ids.length - 1; i > 0; i -= 1) {
      var j = Math.floor(Math.random() * (i + 1));
      var tmp = ids[i]; ids[i] = ids[j]; ids[j] = tmp;
    }
    setOrder(ids);
  }
  function restoreState(event) {
    if (event && event.persisted) return;
    try {
      var saved = savedState(event);
      if (!saved) return;
      sessionStorage.removeItem(stateKey);
      requestAnimationFrame(function () { requestAnimationFrame(function () { scrollTo(0, saved.scrollY); }); });
    } catch (_) {}
  }
  function render() {
    var current = values();
    renderFilters(current.list.length);
    renderPlaces();
    renderFeatured(current.featured);
    renderGrid(current.list, current.featured);
    updateMapLabels(current.pins.length, current.featured);
    if (leafletMap) renderLeaflet();
    else if (mapWrap.dataset.mapStatus === 'offline') renderLocal();
    scheduleMapTopAlignment();
    document.getElementById('venues-total').textContent = venues.length + ' venues';
    window.tjBindCursorExpand?.('a, button');
  }
  root.addEventListener('click', function (event) {
    if (event.target.closest('[data-venues-map-toggle]')) {
      toggleMap();
      if (mapOpen) holdToolbarOpen(700);
      return;
    }
    var choice = event.target.closest('.hub-option');
    if (choice) {
      var value = choice.dataset.value;
      var type = choice.closest('#venue-types');
      var subarea = choice.closest('.hub-areas');
      var keepOpen = !type && !subarea && hasAreas(value);
      if (!keepOpen) closeMenu(true);
      if (type) {
        state.type = value;
        state.featuredId = '';
        state.picked = false;
        syncUrl(false);
        render();
      } else {
        selectRegion(subarea ? state.city : value, subarea && value !== 'all' ? value : '');
        if (keepOpen) toolbar.querySelector('.hub-areas button')?.focus({ preventScroll: true });
      }
      if (!keepOpen) scrollFeaturedBelowFilters();
      return;
    }
    var link = event.target.closest('[data-venue-detail-link]');
    if (link) saveState();
  });
  /* 種類の絞り込みは残し、場所だけ1つ前の段に戻す。全国に戻るとボタンが消えるので、フォーカスは地図に移す。 */
  mapReset.addEventListener('click', function () {
    goBack();
    (mapReset.hidden ? mapWrap : mapReset).focus({ preventScroll: true });
  });
  placeBar.addEventListener('click', function (event) {
    var button = event.target.closest('.venue-place');
    if (!button) return;
    if (button.hasAttribute('data-back')) goBack();
    else selectRegion(button.dataset.city, button.dataset.subarea);
    (placeBar.querySelector('[aria-pressed="true"]') || placeBar.querySelector('button'))?.focus({ preventScroll: true });
  });
  mapZoom.addEventListener('click', function (event) {
    var button = event.target.closest('button');
    if (button && leafletMap) leafletMap.setZoom(leafletMap.getZoom() + Number(button.dataset.zoom), { animate: false });
  });
  mapOkinawa?.addEventListener('click', function () { selectFromMap('OKINAWA'); });
  mapSurface?.addEventListener('mouseover', function (event) {
    var pin = event.target.closest('.lpin');
    if (pin && mapSurface.contains(pin)) choose(pin.dataset.id);
  });
  mapSurface?.addEventListener('click', function (event) {
    var pin = event.target.closest('.lpin');
    if (pin && mapSurface.contains(pin)) choose(pin.dataset.id);
  });
  readUrl();
  toolbar.hidden = false;
  toolbarStartY = toolbar.getBoundingClientRect().top + window.scrollY;
  var saved = savedState();
  if (saved && Array.isArray(saved.order)) setOrder(saved.order); else shuffleOrder();
  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(scheduleMapTopAlignment).observe(mapWrap);
  }
  window.addEventListener('resize', scheduleMapTopAlignment);
  mobileQuery.addEventListener?.('change', function () {
    closeMenu(false);
    updateMapVisibility();
    if (leafletMap) renderLeaflet();
  });
  toolbar.addEventListener('focusin', showToolbar);
  window.addEventListener('scroll', updateToolbarVisibility, { passive: true });
  window.addEventListener('resize', updateToolbarVisibility);
  mobileQuery.addEventListener?.('change', updateToolbarVisibility);
  updateToolbarStuck();
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(scheduleMapTopAlignment);
  window.addEventListener('pageshow', restoreState);
  /* 戻る・進むで来た時は、アドレスの絞り込みを読み直して描き直す。 */
  window.addEventListener('popstate', function () {
    closeMenu(false);
    state.featuredId = '';
    state.picked = false;
    readUrl();
    render();
  });
  updateMapVisibility();
  render();
  root.querySelector('.ssr-link-list')?.remove();
  document.documentElement.classList.add('tj-venues-rendered');
  document.documentElement.classList.remove('tj-venues-hydrating');
}());
