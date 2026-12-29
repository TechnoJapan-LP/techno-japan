/* Shared behavior for generated detail pages. Loaded with defer after page-specific scripts. */
(function () {
  'use strict';

  function bindHubBackLinks() {
    ['festival', 'artist', 'venue', 'article'].forEach(function (kind) {
      var attribute = 'data-' + kind + '-hub-back';
      document.querySelectorAll('[' + attribute + ']').forEach(function (link) {
        link.addEventListener('click', function (event) {
          try {
            var referrer = new URL(document.referrer);
            if (referrer.origin === window.location.origin && referrer.pathname === link.dataset[kind + 'HubBack']) {
              event.preventDefault();
              history.back();
            }
          } catch (_) {}
        });
      });
    });
  }

  function bindShareCopy() {
    document.querySelectorAll('.share-copy-btn').forEach(function (button) {
      var icon = button.querySelector('svg');
      var originalIcon = icon ? icon.cloneNode(true) : null;
      var status = document.createElement('span');
      status.className = 'share-copy-status';
      status.setAttribute('aria-live', 'polite');
      status.setAttribute('aria-atomic', 'true');
      button.appendChild(status);
      function showStatus(message, copied) {
        status.textContent = message;
        button.classList.toggle('copied', copied);
      }
      function restore() {
        button.classList.remove('copied');
        status.textContent = '';
        var currentIcon = button.querySelector('svg');
        if (originalIcon && currentIcon) currentIcon.replaceWith(originalIcon.cloneNode(true));
      }
      button.addEventListener('click', function () {
        var promise;
        try {
          promise = navigator.clipboard?.writeText(button.dataset.copyUrl);
        } catch (_) {
          promise = null;
        }
        if (!promise) {
          showStatus("Couldn't copy", false);
          return;
        }
        promise.then(function () {
          if (button._copyTimer) window.clearTimeout(button._copyTimer);
          var currentIcon = button.querySelector('svg');
          if (currentIcon) {
            var checkIcon = currentIcon.cloneNode(false);
            checkIcon.setAttribute('aria-hidden', 'true');
            var path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
            path.setAttribute('d', 'M5 12.5l4.5 4.5L19 7');
            checkIcon.appendChild(path);
            currentIcon.replaceWith(checkIcon);
          }
          showStatus('Copied', true);
          button._copyTimer = window.setTimeout(function () {
            button._copyTimer = null;
            restore();
          }, 1800);
        }).catch(function () {
          showStatus("Couldn't copy", false);
        });
      });
    });
  }

  function bindStoryImage() {
    document.querySelectorAll('.share-image-btn').forEach(function (button) {
      button.addEventListener('click', async function () {
        button.disabled = true;
        try {
          if (!document.querySelector('link[data-share-sheet-css]')) {
            var css = document.createElement('link'); css.rel = 'stylesheet'; css.href = '/share-sheet.css?v=4'; css.dataset.shareSheetCss = 'true'; document.head.appendChild(css);
          }
          var module = await import('/share-sheet.js?v=7');
          module.openShareSheet({ title: button.dataset.shareTitle, excerpt: button.dataset.shareExcerpt, category: button.dataset.shareCategory, date: button.dataset.shareDate, image: button.dataset.shareImage, url: button.dataset.shareUrl, kind: button.dataset.shareKind || 'article', lang: document.documentElement.lang === 'en' ? 'en' : 'ja' });
        } catch (error) { console.error('share image failed', error); } finally { button.disabled = false; }
      });
    });
  }

  function bindFestivalTabs() {
    var root = document.querySelector('.festival-design-v2');
    if (!root) return;
    var buttons = Array.prototype.slice.call(root.querySelectorAll('[data-festival-tab]'));
    var panels = Array.prototype.slice.call(root.querySelectorAll('[data-festival-panel]'));
    var valid = buttons.map(function (button) { return button.getAttribute('data-festival-tab'); });
    if (!buttons.length || !panels.length) return;
    function apply(tab, writeHash) {
      if (valid.indexOf(tab) < 0) tab = 'overview';
      root.classList.add('festival-tabs-ready');
      buttons.forEach(function (button) {
        var selected = button.getAttribute('data-festival-tab') === tab;
        button.setAttribute('aria-selected', selected ? 'true' : 'false');
        button.setAttribute('tabindex', selected ? '0' : '-1');
        button.classList.toggle('is-active', selected);
      });
      panels.forEach(function (panel) {
        var active = panel.getAttribute('data-festival-panel') === tab;
        panel.classList.toggle('is-active', active);
        panel.setAttribute('aria-hidden', active ? 'false' : 'true');
      });
      if (writeHash && window.history && window.history.replaceState) {
        window.history.replaceState(null, '', tab === 'overview' ? window.location.pathname + window.location.search : '#' + tab);
      }
      if (writeHash && tab !== 'overview') {
        document.dispatchEvent(new CustomEvent('tj:festival-section', { detail: { section: tab } }));
      }
    }
    buttons.forEach(function (button) {
      button.addEventListener('click', function () { apply(button.getAttribute('data-festival-tab'), true); });
      button.addEventListener('keydown', function (event) {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        event.preventDefault();
        var current = buttons.indexOf(button);
        var offset = event.key === 'ArrowRight' ? 1 : -1;
        var next = buttons[(current + offset + buttons.length) % buttons.length];
        next.focus();
        apply(next.getAttribute('data-festival-tab'), true);
      });
    });
    window.addEventListener('hashchange', function () { apply(window.location.hash.slice(1), false); });
    apply(window.location.hash.slice(1), false);
  }

  function bindFestivalFavorites() {
    var buttons = document.querySelectorAll('[data-festival-save]');
    var mounts = document.querySelectorAll('[data-festival-fav]');
    if (!buttons.length && !mounts.length) return;
    var update = function () {
      buttons.forEach(function (button) {
        var id = button.getAttribute('data-festival-save');
        var saved = window.tjFav && window.tjFav.has('festival', id);
        button.textContent = saved ? 'Saved' : 'Save';
        button.setAttribute('aria-pressed', saved ? 'true' : 'false');
      });
      mounts.forEach(function (mount) {
        var id = mount.getAttribute('data-festival-fav');
        var saved = window.tjFav && window.tjFav.has('festival', id);
        var heart = mount.querySelector('.tj-fav-heart');
        if (heart) heart.classList.toggle('active', saved);
      });
    };
    mounts.forEach(function (mount) {
      var id = mount.getAttribute('data-festival-fav');
      if (window.tjFav) window.tjFav.attachHeart(mount, 'festival', id);
    });
    buttons.forEach(function (button) {
      var id = button.getAttribute('data-festival-save');
      button.addEventListener('click', function () {
        if (window.tjFav) window.tjFav.toggle('festival', id);
        update();
      });
    });
    document.addEventListener('tj-fav-change', update);
    update();
  }

  /* 開催地の最終日が終わったカードにだけ終了を表示する。 */
  function markPastEvents() {
    var now = new Date();
    var dates = new Map();
    document.querySelectorAll('.tj-event[data-end]').forEach(function (card) {
      var tz = card.getAttribute('data-tz') || 'Asia/Tokyo';
      if (!dates.has(tz)) {
        dates.set(tz, new Intl.DateTimeFormat('sv-SE', { timeZone: tz }).format(now));
      }
      var end = card.getAttribute('data-end') || '';
      var badge = card.querySelector('.tj-event-status');
      if (badge && badge.dataset.status !== 'ended') return;
      var past = /^\d{4}-\d{2}-\d{2}$/.test(end) && end < dates.get(tz);
      card.classList.toggle('is-past', past);
      if (badge) badge.hidden = !past;
    });
  }

  function init() {
    markPastEvents();
    bindHubBackLinks();
    bindShareCopy();
    bindStoryImage();
    bindFestivalTabs();
    bindFestivalFavorites();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
