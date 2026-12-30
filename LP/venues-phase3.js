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
  var state = { city: 'ALL', subarea: '', type: 'ALL', featuredId: '', restored: false };
  var stateKey = 'tj:venue-hub-state:v1';
  var mapWrap = document.getElementById('venue-map');
  var mapSurface = document.getElementById('venue-map-surface');
  var mapReset = document.getElementById('venue-map-reset');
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
  var cityOrder = ['TOKYO', 'OSAKA', 'AICHI', 'KYOTO', 'HOKKAIDO', 'HAKUBA'];
  var cities = Array.from(new Set(venues.map(function (venue) { return venue.city; }).filter(Boolean)));
  cities = cityOrder.filter(function (city) { return cities.includes(city); })
    .concat(cities.filter(function (city) { return !cityOrder.includes(city); }));
  var areaGroups = {
    TOKYO: {
      'SHIBUYA': ['SHIBUYA'],
      'DAIKANYAMA / EBISU': ['DAIKANYAMA', 'EBISU', 'NAKAMEGURO'],
      'SHIMOKITAZAWA': ['SHIMOKITAZAWA'],
      'AOYAMA / HARAJUKU': ['AOYAMA', 'OMOTESANDO', 'JINGUMAE', 'HARAJUKU'],
      'SHINJUKU': ['SHINJUKU', 'KABUKICHO', 'HATAGAYA'],
      'ROPPONGI': ['ROPPONGI', 'NISHI-AZABU', 'NISHIAZABU', 'AZABU', 'AKASAKA']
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
    var groups = areaGroups[venue.city];
    if (!groups) return area || 'OTHER AREAS';
    return Object.keys(groups).find(function (label) { return groups[label].includes(area); }) || 'OTHER AREAS';
  }
  function areaSlug(label) {
    return label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  }
  function hasAreas(city) {
    return city === 'OSAKA' || !!areaGroups[city];
  }
  function readUrl() {
    var url = new URL(location.href);
    var params = url.searchParams;
    var area = params.get('area');
    var type = params.get('type') || new URLSearchParams(location.hash.replace(/^#/, '')).get('type');
    state.city = cities.includes(area) ? area : 'ALL';
    state.type = typeValues().includes(type) ? type : 'ALL';
    var subarea = params.get('subarea');
    state.subarea = hasAreas(state.city) && venues.some(function (venue) {
      return venue.city === state.city && areaSlug(areaLabel(venue)) === subarea;
    }) ? subarea : '';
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
    return state.city === 'ALL' || (venue.city === state.city
      && (!state.subarea || areaSlug(areaLabel(venue)) === state.subarea));
  }

  function renderFilters(count) {
    var typePool = venues.filter(function (venue) { return state.type === 'ALL' || venue.type === state.type; });
    var cityOptions = option('ALL', 'ALL JAPAN', typePool.length, state.city === 'ALL')
      + cities.map(function (city) {
        return option(city, city, typePool.filter(function (venue) { return venue.city === city; }).length, city === state.city);
      }).join('');
    var regionLabel = state.city === 'ALL' ? 'ALL JAPAN' : state.city;
    var areaOptions = '';
    if (hasAreas(state.city)) {
      var cityPool = typePool.filter(function (venue) { return venue.city === state.city; });
      var counts = new Map();
      venues.filter(function (venue) { return venue.city === state.city; }).forEach(function (venue) {
        var label = areaLabel(venue);
        if (!counts.has(label)) counts.set(label, 0);
        if (state.type === 'ALL' || venue.type === state.type) counts.set(label, counts.get(label) + 1);
      });
      areaOptions = '<div class="hub-areas">' + option('all', 'ALL ' + state.city, cityPool.length, !state.subarea)
        + Array.from(counts.keys()).sort(function (a, b) {
          if (a === 'OTHER AREAS') return 1;
          if (b === 'OTHER AREAS') return -1;
          return counts.get(b) - counts.get(a) || (areaGroups[state.city]
            ? Object.keys(areaGroups[state.city]).indexOf(a) - Object.keys(areaGroups[state.city]).indexOf(b) : a.localeCompare(b));
        }).map(function (label) {
          var slug = areaSlug(label);
          if (slug === state.subarea) regionLabel = label;
          return option(slug, label, counts.get(label), slug === state.subarea);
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
    syncUrl(true);
    render();
  }
  function updateMapLabels(count, featured) {
    if (mapReset) mapReset.hidden = state.city === 'ALL';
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
    }).join('') : '<p class="venues-empty">No venues match.</p>';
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
  var cityMarkers;
  function clearLeafletMarkers() {
    if (cityMarkers) cityMarkers.clearLayers();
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
    var showCities = !mobileQuery.matches && state.city === 'ALL';
    mapWrap.classList.toggle('has-city-labels', showCities);
    if (showCities) {
      if (!cityMarkers || !leafletMap.hasLayer(cityMarkers)) cityMarkers = L.layerGroup().addTo(leafletMap);
      var offsets = { TOKYO: [-12, 12], OSAKA: [92, 0], KYOTO: [88, 33], AICHI: [-12, -24], HAKUBA: [75, 45], HOKKAIDO: [-12, 12] };
      cities.forEach(function (city) {
        var pins = current.pins.filter(function (venue) { return venue.city === city; });
        if (!pins.length) return;
        var center = ['lat', 'lng'].map(function (key) {
          return pins.reduce(function (sum, venue) { return sum + Number(venue[key]); }, 0) / pins.length;
        });
        var count = current.list.filter(function (venue) { return venue.city === city; }).length;
        var icon = L.divIcon({ className: 'venue-city-marker', iconAnchor: offsets[city] || [-12, 12],
          html: '<button type="button" class="venue-city-button">' + esc(city) + ' <span>' + count + '</span></button>' });
        var marker = L.marker(center, { icon: icon, keyboard: false, zIndexOffset: 500 }).addTo(cityMarkers);
        marker.getElement().querySelector('button').addEventListener('click', function (event) {
          L.DomEvent.stopPropagation(event);
          selectRegion(city, '');
          toolbar.querySelector('.hub-trigger').focus({ preventScroll: true });
        });
      });
    }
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
    renderFilters(current.list.length);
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
  /* 種類の絞り込みは残し、地域だけ全国に戻す。ボタンは消えるので、フォーカスは地図に移す。 */
  mapReset?.addEventListener('click', function () {
    closeMenu(false);
    selectRegion('ALL', '');
    mapWrap.focus({ preventScroll: true });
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
    readUrl();
    render();
  });
  updateMapVisibility();
  render();
  root.querySelector('.ssr-link-list')?.remove();
  document.documentElement.classList.add('tj-venues-rendered');
  document.documentElement.classList.remove('tj-venues-hydrating');
}());
