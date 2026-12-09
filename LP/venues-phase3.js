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
  var state = { city: 'ALL', subarea: 'ALL', type: 'ALL', featuredId: '', restored: false };
  var stateKey = 'tj:venue-hub-state:v1';
  var mapWrap = document.getElementById('venue-map');
  var mapSurface = document.getElementById('venue-map-surface');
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
  // TOKYO はユーザー指定の大きな区分だけを出す。
  // 区分を増やすときはここへ足し、会場データの AREA 自体は変更しない。
  var TOKYO_SUBAREA_GROUPS = [
    { name: 'SHIBUYA', areas: ['SHIBUYA'] },
    { name: 'DAIKANYAMA', areas: ['DAIKANYAMA', 'EBISU', 'NAKAMEGURO'] },
    { name: 'SHINJUKU', areas: ['SHINJUKU', 'HATAGAYA'] },
    { name: 'AOYAMA', areas: ['AOYAMA', 'OMOTESANDO', 'JINGUMAE', 'HARAJUKU'] },
    { name: 'ROPPONGI', areas: ['ROPPONGI', 'NISHIAZABU', 'AZABU', 'AKASAKA'] }
  ];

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
    return Math.max(0, mapWrap.getBoundingClientRect().top + scrollY - navHeightValue - toolbarHeight);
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
  function cityValues() {
    var CITY_ORDER = ['TOKYO', 'OSAKA', 'AICHI', 'HAKUBA', 'KYOTO'];
    return Array.from(new Set(venues.map(function (venue) { return String(venue.city || '').trim(); }).filter(Boolean))).sort(function (a, b) {
      var ai = CITY_ORDER.indexOf(a), bi = CITY_ORDER.indexOf(b);
      if (ai >= 0 || bi >= 0) return (ai >= 0 ? ai : CITY_ORDER.length) - (bi >= 0 ? bi : CITY_ORDER.length);
      return a.localeCompare(b, 'en');
    });
  }
  function subareaValues(city) {
    if (!city || city === 'ALL') return [];
    if (city === 'TOKYO') {
      return TOKYO_SUBAREA_GROUPS.filter(function (group) {
        return venues.some(function (venue) {
          return venue.city === city && group.areas.indexOf(String(venue.area || '').trim().toUpperCase()) >= 0;
        });
      }).map(function (group) { return group.name; });
    }
    var counts = new Map();
    venues.filter(function (venue) { return venue.city === city && String(venue.area || '').trim(); }).forEach(function (venue) {
      var area = String(venue.area).trim();
      counts.set(area, (counts.get(area) || 0) + 1);
    });
    return Array.from(counts.keys()).sort(function (a, b) {
      return counts.get(b) - counts.get(a) || a.localeCompare(b, 'en');
    });
  }
  function matchesSubarea(venue) {
    if (state.subarea === 'ALL') return true;
    if (state.city === 'TOKYO') {
      var group = TOKYO_SUBAREA_GROUPS.find(function (item) { return item.name === state.subarea; });
      return Boolean(group && group.areas.indexOf(String(venue.area || '').trim().toUpperCase()) >= 0);
    }
    return venue.area === state.subarea;
  }
  function isValidState() {
    return cityValues().indexOf(state.city) >= 0 || state.city === 'ALL';
  }
  function readUrl() {
    var params = new URLSearchParams(location.search);
    var area = params.get('area');
    var subarea = params.get('subarea');
    var type = params.get('type') || new URLSearchParams(location.hash.replace(/^#/, '')).get('type');
    if (area && cityValues().indexOf(area) >= 0) state.city = area;
    if (subarea && subareaValues(state.city).indexOf(subarea) >= 0) state.subarea = subarea;
    else if (subarea) state.subarea = 'ALL';
    if (type && typeValues().indexOf(type) >= 0) state.type = type;
    if (!isValidState()) {
      state.city = 'ALL';
      state.subarea = 'ALL';
    }
  }
  function syncUrl() {
    var url = new URL(location.href);
    url.searchParams.delete('area');
    url.searchParams.delete('type');
    url.searchParams.delete('subarea');
    if (state.city !== 'ALL') url.searchParams.set('area', state.city);
    if (state.subarea !== 'ALL') url.searchParams.set('subarea', state.subarea);
    if (state.type !== 'ALL') url.searchParams.set('type', state.type);
    url.hash = '';
    history.replaceState(history.state, '', url.pathname + url.search);
  }
  function filtered() {
    return venues.filter(function (venue) {
      return (state.city === 'ALL' || venue.city === state.city)
        && matchesSubarea(venue)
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
  function chip(value, label, current) {
    return '<button class="chip' + (value === current ? ' on' : '') + '" type="button" data-value="' + esc(value) + '" aria-pressed="' + String(value === current) + '">' + esc(label) + '</button>';
  }
  function renderChips() {
    document.getElementById('venues-city-chips').innerHTML = ['ALL'].concat(cityValues()).map(function (city) { return chip(city, city, state.city); }).join('');
    var subareas = subareaValues(state.city);
    var subareaGroup = document.getElementById('venues-subarea-chips');
    subareaGroup.hidden = subareas.length < 2;
    subareaGroup.innerHTML = subareas.length >= 2 ? ['ALL'].concat(subareas).map(function (area) { return chip(area, area, state.subarea); }).join('') : '';
    document.getElementById('venues-type-chips').innerHTML = ['ALL'].concat(typeValues()).map(function (type) { return chip(type, type.toUpperCase(), state.type); }).join('');
  }
  function updateMapLabels(count, featured) {
    document.getElementById('venue-map-count').textContent = 'Map · ' + count + ' pins';
    document.getElementById('venue-map-featured').textContent = (window.matchMedia('(hover: none) and (pointer: coarse)').matches ? 'Tap a pin · ' : 'Hover a pin · ') + (featured ? loc(featured.name, '', featured.name_en) : '');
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
    }).join('') : '<p class="venues-empty">' + (isEn ? 'No venues match.' : '該当する会場はありません。') + '</p>';
    document.getElementById('venues-grid-count').textContent = cards.length + ' / ' + venues.length;
    grid.querySelectorAll('[data-fav-mount]').forEach(function (mount) { window.tjFav?.attachHeart(mount, 'venue', mount.dataset.favId, { size: 'sm' }); });
  }
  function setActivePin(id) {
    document.querySelectorAll('#venue-map .club-pin, #venue-map .bar-pin').forEach(function (pin) { pin.classList.toggle('active', pin.dataset.id === id); });
    document.querySelectorAll('#venue-map .venue-pin').forEach(function (pin) { pin.classList.toggle('active', pin.dataset.id === id); });
    document.querySelectorAll('#venue-map .lpin').forEach(function (pin) { pin.classList.toggle('active', pin.dataset.id === id); });
  }
  function choose(id) {
    state.featuredId = id;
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
  function clearLeafletMarkers() {
    Object.keys(leafletMarkers).forEach(function (id) { leafletMap.removeLayer(leafletMarkers[id]); });
    leafletMarkers = {};
  }
  function renderLeaflet() {
    if (!leafletMap) return;
    var current = values();
    clearLeafletMarkers();
    current.pins.forEach(function (venue) {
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
    if (current.pins.length) {
      var bounds = L.latLngBounds(current.pins.map(function (venue) { return [Number(venue.lat), Number(venue.lng)]; }));
      leafletMap.fitBounds(bounds, { padding: [48, 48], maxZoom: 14 });
    }
    mapWrap.dataset.mapStatus = 'ready';
    alignMapTop();
    updateMapLabels(current.pins.length, current.featured);
    setActivePin(current.featured && current.featured.id);
  }
  function initLeaflet() {
    if (!window.L || leafletMap || !mapSurface) return;
    mapSurface.classList.remove('tjmap-local');
    leafletMap = L.map(mapSurface, { center: [35.658, 139.699], zoom: 13, minZoom: 5, maxZoom: 18, zoomControl: false, attributionControl: true, scrollWheelZoom: false });
    mapWrap.dataset.mapStatus = 'ready';
    window.tjAddMapTiles(leafletMap, { timeout: 15000, onOffline: function () { if (leafletMap) { leafletMap.remove(); leafletMap = null; } renderLocal(); } });
    renderLeaflet();
    leafletMap.invalidateSize({ pan: false });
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
    renderChips();
    renderFeatured(current.featured);
    renderGrid(current.list, current.featured);
    updateMapLabels(current.pins.length, current.featured);
    if (leafletMap) renderLeaflet();
    else if (mapWrap.dataset.mapStatus === 'offline') renderLocal();
    scheduleMapTopAlignment();
    document.getElementById('venues-total').textContent = venues.length + ' venues';
    document.querySelectorAll('#venues-city-chips button, #venues-subarea-chips button, #venues-type-chips button').forEach(function (button) {
      var group = button.closest('.venues-chip-group');
      var current = group && group.id === 'venues-city-chips' ? state.city : group && group.id === 'venues-subarea-chips' ? state.subarea : state.type;
      button.setAttribute('aria-pressed', String(button.dataset.value === current));
    });
    window.tjBindCursorExpand?.('a, button');
  }
  root.addEventListener('click', function (event) {
    if (event.target.closest('[data-venues-map-toggle]')) {
      toggleMap();
      if (mapOpen) holdToolbarOpen(700);
      return;
    }
    var chipButton = event.target.closest('.venues-chip-group button');
    if (chipButton) {
      var group = chipButton.closest('.venues-chip-group');
      if (group.id === 'venues-city-chips') state.city = chipButton.dataset.value;
      else if (group.id === 'venues-subarea-chips') state.subarea = chipButton.dataset.value;
      else state.type = chipButton.dataset.value;
      if (group.id === 'venues-city-chips') state.subarea = 'ALL';
      state.featuredId = '';
      syncUrl();
      render();
      scrollFeaturedBelowFilters();
      return;
    }
    var link = event.target.closest('[data-venue-detail-link]');
    if (link) saveState();
  });
  mapSurface?.addEventListener('mouseover', function (event) {
    var pin = event.target.closest('.lpin');
    if (pin && mapSurface.contains(pin)) choose(pin.dataset.id);
  });
  mapSurface?.addEventListener('click', function (event) {
    var pin = event.target.closest('.lpin');
    if (pin && mapSurface.contains(pin)) choose(pin.dataset.id);
  });
  readUrl();
  var saved = savedState();
  if (saved && Array.isArray(saved.order)) setOrder(saved.order); else shuffleOrder();
  if (typeof ResizeObserver === 'function') {
    new ResizeObserver(scheduleMapTopAlignment).observe(mapWrap);
  }
  window.addEventListener('resize', scheduleMapTopAlignment);
  mobileQuery.addEventListener?.('change', updateMapVisibility);
  toolbar.addEventListener('focusin', showToolbar);
  window.addEventListener('scroll', updateToolbarVisibility, { passive: true });
  window.addEventListener('resize', updateToolbarVisibility);
  mobileQuery.addEventListener?.('change', updateToolbarVisibility);
  updateToolbarStuck();
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(scheduleMapTopAlignment);
  window.addEventListener('pageshow', restoreState);
  updateMapVisibility();
  render();
  root.querySelector('.ssr-link-list')?.remove();
  document.documentElement.classList.add('tj-venues-rendered');
  document.documentElement.classList.remove('tj-venues-hydrating');
}());
