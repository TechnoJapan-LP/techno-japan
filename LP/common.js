/* ============================================================
   TECHNO JAPAN — common.js
   Shared cursor + scroll-reveal behavior loaded by every page.
   Page-specific scripts remain inline in each HTML file.
   Exposes window.tjBindCursorExpand(selector) for pages that
   need extra hover targets (cards, etc.) beyond plain links.
   ============================================================ */
(function () {
  'use strict';

  /* ---------- CUSTOM CURSOR ---------- */
  function ensureCursorElement(className) {
    const existing = document.querySelector('.' + className);
    if (existing) return existing;
    const element = document.createElement('div');
    element.className = className;
    element.setAttribute('aria-hidden', 'true');
    document.body.appendChild(element);
    return element;
  }

  // Hand-written pages already contain these nodes. Reuse them when present,
  // and create only the missing node(s) on generated detail pages.
  const touchCursor = window.matchMedia('(hover: none) and (pointer: coarse)').matches;
  const dot = touchCursor ? null : ensureCursorElement('cursor-dot');
  const ring = touchCursor ? null : ensureCursorElement('cursor-ring');
  let mouseX = 0, mouseY = 0, ringX = 0, ringY = 0;
  const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  let ringAnimationFrame = 0;

  if (!touchCursor && dot && ring) {
    function setRingPosition() {
      ring.style.left = ringX + 'px';
      ring.style.top = ringY + 'px';
    }

    setRingPosition();

    function animateRing() {
      ringAnimationFrame = 0;
      if (reducedMotionQuery.matches) {
        ringX = mouseX;
        ringY = mouseY;
        setRingPosition();
        return;
      }
      ringX += (mouseX - ringX) * 0.15;
      ringY += (mouseY - ringY) * 0.15;
      setRingPosition();
      if (Math.max(Math.abs(mouseX - ringX), Math.abs(mouseY - ringY)) >= 0.1) {
        ringAnimationFrame = requestAnimationFrame(animateRing);
      }
    }

    function scheduleRingAnimation() {
      if (reducedMotionQuery.matches) {
        if (ringAnimationFrame) cancelAnimationFrame(ringAnimationFrame);
        ringAnimationFrame = 0;
        ringX = mouseX;
        ringY = mouseY;
        setRingPosition();
        return;
      }
      if (!ringAnimationFrame) ringAnimationFrame = requestAnimationFrame(animateRing);
    }

    document.addEventListener('mousemove', (e) => {
      if (!document.documentElement.classList.contains('tj-cursor-on')) document.documentElement.classList.add('tj-cursor-on');
      mouseX = e.clientX;
      mouseY = e.clientY;
      dot.style.left = mouseX + 'px';
      dot.style.top = mouseY + 'px';
      scheduleRingAnimation();
    });
    reducedMotionQuery.addEventListener?.('change', scheduleRingAnimation);

    /* Default hover targets — every link expands the ring. */
    bindCursorExpand('a');
  }

  function bindCursorExpand(selector) {
    if (!ring) return;
    document.querySelectorAll(selector).forEach((el) => {
      if (el.dataset.tjCursor === '1') return;
      el.dataset.tjCursor = '1';
      el.addEventListener('mouseenter', () => {
        ring.style.width = '52px';
        ring.style.height = '52px';
      });
      el.addEventListener('mouseleave', () => {
        ring.style.width = '36px';
        ring.style.height = '36px';
      });
    });
  }
  window.tjBindCursorExpand = bindCursorExpand;

  /* ---------- SCROLL REVEAL ---------- */
  function initScrollReveal() {
    const reveals = document.querySelectorAll('.reveal');
    if (!reveals.length) return;
    const observer = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          const children = entry.target.querySelectorAll('.reveal');
          if (children.length) {
            children.forEach((child, i) => {
              child.style.transitionDelay = (i * 100) + 'ms';
              child.classList.add('visible');
            });
          }
          entry.target.classList.add('visible');
          observer.unobserve(entry.target);
        }
      });
    }, { threshold: 0.15 });
    reveals.forEach((el) => observer.observe(el));
  }
  window.tjInitScrollReveal = initScrollReveal;

  /* ---------- MOBILE NAV STATE ---------- */
  function initMobileNav() {
    const nav = document.querySelector('nav');
    if (!nav) return;
    const update = () => {
      const scrolled = window.scrollY > 24;
      nav.classList.toggle('nav-scrolled', scrolled);
      if (window.innerWidth <= 900) {
        nav.style.backgroundColor = scrolled ? 'rgba(8,8,8,0.78)' : 'transparent';
        nav.style.borderBottomColor = scrolled ? 'rgba(240,237,232,0.12)' : 'transparent';
        nav.style.backdropFilter = scrolled ? 'blur(12px)' : 'none';
        nav.style.webkitBackdropFilter = scrolled ? 'blur(12px)' : 'none';
        nav.style.mixBlendMode = scrolled ? 'normal' : 'difference';
      }
    };
    update();
    window.addEventListener('scroll', update, { passive: true });
  }

  /* Keep the full-screen menu pinned to the current viewport, even when it
     is opened deep inside a long page. Opening and closing are handled here
     (onclick attributes removed on 2026-09-24 in preparation for CSP nonces). */
  function initMobileNavOverlay() {
    const overlay = document.querySelector('.nav-overlay');
    if (!overlay) return;
    let lastFocus = null;
    const closeMenu = ({ restoreFocus = true } = {}) => {
      overlay.classList.remove('active');
      document.querySelector('.nav-hamburger')?.classList.remove('active');
      document.documentElement.classList.remove('nav-open');
      document.body.classList.remove('nav-open');
      if (restoreFocus) lastFocus?.focus();
    };
    const sync = () => {
      const open = overlay.classList.contains('active');
      document.documentElement.classList.toggle('nav-open', open);
      document.body.classList.toggle('nav-open', open);
      if (open) overlay.querySelector('.nav-close')?.focus();
      else if (!document.querySelector('#global-search-modal.active')) lastFocus?.focus();
    };
    window.closeMobileNavMenu = closeMenu;
    document.addEventListener('click', (event) => {
      const hamburger = event.target.closest('.nav-hamburger');
      const close = event.target.closest('.nav-close, .nav-overlay a');
      const back = event.target.closest('.nav-back');
      if (hamburger) {
        lastFocus = hamburger;
        if (overlay.classList.contains('active')) closeMenu();
        else {
          overlay.classList.add('active');
          hamburger.classList.add('active');
        }
      } else if (back) {
        closeMenu();
        history.back();
      } else if (close && !close.matches('.nav-search-link')) {
        closeMenu();
      } else {
        return;
      }
      window.setTimeout(sync, 0);
    });
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !overlay.classList.contains('active')) return;
      closeMenu();
      sync();
    });
    sync();
  }

  /* Auto-init on DOM ready (or immediately if already parsed). */
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      initScrollReveal();
      initMobileNav();
      initMobileNavOverlay();
    });
  } else {
    initScrollReveal();
    initMobileNav();
    initMobileNavOverlay();
  }
})();

/* ============================================================
   TECHNO JAPAN — アナリティクス（GA4 カスタムイベント）
   価値の高いユーザー行動だけを計測する。gtag が無い環境（
   ボット除外や広告ブロック）でも無害に no-op になる。
   ============================================================ */
(function () {
  'use strict';
  function track(name, params) {
    try {
      if (typeof window.gtag === 'function') window.gtag('event', name, params || {});
    } catch (_) {}
  }
  window.tjTrack = track;

  function ready(fn) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fn);
    else fn();
  }

  ready(function () {
    /* 1) お気に入り登録/解除（何が人気か） */
    document.addEventListener('tj-fav-change', function (e) {
      var d = e.detail || {};
      track(d.added ? 'favorite_add' : 'favorite_remove', {
        item_type: d.type,          // festival / artist / venue
        item_id: d.id
      });
    });

    /* 2) 外部リンク遷移（チケット/公式/SNS のどれが押されるか） */
    document.addEventListener('click', function (e) {
      var a = e.target.closest && e.target.closest('a[href]');
      if (!a) return;
      var href = a.getAttribute('href') || '';
      if (!/^https?:\/\//i.test(href)) return;                 // 内部リンクは対象外
      if (a.hostname === location.hostname) return;
      var kind = 'external';
      if (/instagram\.com/i.test(href)) kind = 'instagram';
      else if (/twitter\.com|x\.com|threads\.net/i.test(href)) kind = 'social';
      else if (/ticket|eplus|peatix|zaiko|resident|linktr/i.test(href)) kind = 'ticket';
      track('outbound_click', { link_domain: a.hostname, link_kind: kind, link_url: href.slice(0, 200) });
    }, true);

    /* 3) 言語切替（JA/EN どちらの需要が大きいか） */
    document.addEventListener('click', function (e) {
      var a = e.target.closest && e.target.closest('.nav-lang a');
      if (!a) return;
      track('language_switch', {
        to_lang: /\/en\//.test(a.getAttribute('href') || '') ? 'en' : 'ja',
        from_path: location.pathname
      });
    }, true);

    /* 4) ニュースレター登録。フォームは magazine.js が後から挿入するため委譲する。 */
    document.addEventListener('submit', function (e) {
      var form = e.target;
      if (!form.matches || !form.matches('.newsletter-form')) return;
      var honeypot = form.querySelector('input[name="_honey"], input[name="website"]');
      if (honeypot && honeypot.value.trim()) return;
      track('sign_up', {
        method: 'newsletter',
        language: document.documentElement.lang
      });
    }, true);

    /* 5) 記事共有（既存の outbound_click はそのまま併送する）。 */
    document.addEventListener('click', function (e) {
      var button = e.target.closest && e.target.closest('.article-share .share-btn:not(.share-image-btn), .article-share-btn');
      if (!button) return;
      var href = button.getAttribute('href') || '';
      var label = button.getAttribute('aria-label') || '';
      var method = button.classList.contains('share-copy-btn') ? 'copy_link'
        : /facebook/i.test(href + label) ? 'facebook'
        : /line/i.test(href + label) ? 'line'
        : /twitter|x\.com/i.test(href + label) ? 'x' : 'share';
      track('share', {
        method: method,
        content_type: 'article',
        item_id: location.pathname
      });
    }, true);

    /* 6) 記事の読了（本当に最後まで読まれた記事はどれか）
          記事本文がある時だけ、末尾が一度でも見えたら1回送る。 */
    var body = document.querySelector('.article-body');
    if (body && 'IntersectionObserver' in window) {
      var sent = false;
      var end = document.createElement('span');
      end.setAttribute('aria-hidden', 'true');
      body.appendChild(end);
      var io = new IntersectionObserver(function (entries) {
        if (sent) return;
        if (entries.some(function (x) { return x.isIntersecting; })) {
          sent = true;
          track('article_read_complete', { page_path: location.pathname });
          io.disconnect();
        }
      }, { threshold: 0 });
      io.observe(end);
    }

    /* 5) フェス詳細の「何を見に来たか」を測る（2026-09-13）。
          検索の入口は「フェス名＋年」が大多数で、ラインナップ/アクセスへの
          関心は着地後の行動でしか分からない。セクション到達と
          リンク種別をフェス単位で数える。gtag が無ければ全て no-op。 */
    var festRoot = document.querySelector('.festival-detail-page');
    if (festRoot) {
      var festId = (location.pathname.match(/\/festivals\/([^/]+)\.html$/) || [])[1] || '';
      var festLang = document.documentElement.lang === 'en' ? 'en' : 'ja';

      // 5-1) セクション到達（1ページ1回だけ送る）
      var sections = [
        ['lineup',   '.festival-program-section'],
        ['editions', '.festival-editions-v2'],
        ['faq',      '.festival-faq'],
        ['related',  '.related-festivals']
      ];
      var seen = {};
      var sendSectionView = function (key) {
        if (!key || seen[key]) return;
        seen[key] = true;
        track('festival_section_view', { section: key, festival_id: festId, page_lang: festLang });
      };
      document.addEventListener('tj:festival-section', function (e) {
        var key = e.detail && e.detail.section;
        if (key !== 'lineup' && key !== 'editions') return;
        sendSectionView(key);
      });

      if ('IntersectionObserver' in window) {
        var sectionIo = new IntersectionObserver(function (entries) {
          entries.forEach(function (entry) {
            if (!entry.isIntersecting) return;
            var key = entry.target.getAttribute('data-tj-section');
            if (!key || seen[key]) return;
            sendSectionView(key);
            sectionIo.unobserve(entry.target);
          });
        // 巨大なセクションは threshold では発火しないため、rootMargin で判定する。
        }, { threshold: 0, rootMargin: '0px 0px -25% 0px' });
        sections.forEach(function (pair) {
          var el = festRoot.querySelector(pair[1]);
          if (!el) return;
          el.setAttribute('data-tj-section', pair[0]);
          sectionIo.observe(el);
        });
      }

      // 5-2) リンククリックをフェス単位で（外部・内部の両方）。
      // 既存の outbound_click はサイト全体の外部遷移用なので、重複送信を許容する。
      festRoot.addEventListener('click', function (e) {
        var a = e.target.closest && e.target.closest('a[href]');
        if (!a) return;
        var href = a.getAttribute('href') || '';
        var kind = '';
        if (a.classList.contains('festival-ticket-link')) kind = 'ticket';
        else if (a.classList.contains('festival-official-link')) kind = 'official';
        else if (a.classList.contains('festival-social-link')) kind = 'social';
        else if (a.classList.contains('lineup-item')) kind = 'lineup_artist';
        else if (a.closest('.related-card')) kind = 'related_festival';
        else if (a.classList.contains('share-btn')) kind = 'share';
        if (!kind) return;
        track('festival_link_click', {
          link_kind: kind,
          festival_id: festId,
          page_lang: festLang,
          link_target: href.slice(0, 100)
        });
      }, true);
    }

    /* 6) 記事内の関連記事・関連リンク */
    var articleRoot = document.querySelector('.article-detail');
    if (!articleRoot || festRoot) return;
    var articleLang = document.documentElement.lang === 'en' ? 'en' : 'ja';
    var storySections = [
      ['inline_story_view', '.article-inline-story'],
      ['read_next_view', '.article-related-stories']
    ];
    if ('IntersectionObserver' in window) {
      storySections.forEach(function (pair) {
        var sections = articleRoot.querySelectorAll(pair[1]);
        if (!sections.length) return;
        var seen = false;
        var observer = new IntersectionObserver(function (entries) {
          if (seen || !entries.some(function (entry) { return entry.isIntersecting; })) return;
          seen = true;
          observer.disconnect();
          track(pair[0], { page_lang: articleLang });
        }, { threshold: 0, rootMargin: '0px 0px -25% 0px' });
        sections.forEach(function (section) { observer.observe(section); });
      });
    }

    var articleLinks = [
      ['inline_story_click', '.article-inline-story a[href]'],
      ['read_next_click', '.article-related-stories a.article-story-card[href]'],
      ['article_festival_click', '.related-festivals a.related-card[href]'],
      ['article_entity_click', 'a.article-entity-card[href]']
    ];
    function trackArticleLink(event) {
      if (event.type === 'auxclick' && event.button !== 1) return;
      var link = event.target.closest && event.target.closest('a[href]');
      if (!link) return;
      var pair = articleLinks.find(function (item) { return link.matches(item[1]); });
      if (!pair) return;
      track(pair[0], {
        link_url: link.getAttribute('href').slice(0, 100),
        link_position: Array.prototype.indexOf.call(articleRoot.querySelectorAll(pair[1]), link) + 1,
        page_lang: articleLang
      });
    }
    articleRoot.addEventListener('click', trackArticleLink, true);
    articleRoot.addEventListener('auxclick', trackArticleLink, true);
  });
})();

/* ---------- 言語の切替で、一覧の絞り込みを引き継ぐ（2026-12） ----------
   一覧（ニュース・フェス・アーティスト・会場）は絞り込みを ?category= などで持つが、
   JA / EN の切替は固定のリンクなので、押すと条件が消えて一覧の頭に戻っていた
   （2026-12-18 に全種類のページで切替を試して見つけた。日英切替の表）。
   相手の言語の「同じページ」を指す切替だけに、今の ?… と #… を付ける。一覧の JS は
   日英で同じファイルなので、同じ条件の名前がそのまま通じる。絞り込みは
   history.replaceState で書き換わるので、押す直前（と読み込み時）に付け直す。 */
(function () {
  'use strict';
  var SELECTOR = 'nav .nav-lang a, .nav-overlay .nav-ov-lang';
  function samePage(href) {
    try {
      var to = new URL(href, location.href);
      if (to.origin !== location.origin) return false;
      var norm = function (p) { p = p.replace(/^\/en(?=\/|$)/, ''); if (p === '' || p === '/') p = '/index.html'; return p; };
      return norm(to.pathname) === norm(location.pathname);
    } catch (e) { return false; }
  }
  function sync(a) {
    var base = a.getAttribute('data-tj-lang-base');
    if (base === null) { base = a.getAttribute('href') || ''; a.setAttribute('data-tj-lang-base', base); }
    if (!base || base.indexOf('?') >= 0 || base.indexOf('#') >= 0 || !samePage(base)) return;
    var next = base + location.search + location.hash;
    if (a.getAttribute('href') !== next) a.setAttribute('href', next);
  }
  function syncAll() { document.querySelectorAll(SELECTOR).forEach(sync); }
  function onEvent(e) {
    var a = e.target && e.target.closest && e.target.closest(SELECTOR);
    if (a) sync(a);
  }
  ['pointerdown', 'focusin', 'click', 'contextmenu'].forEach(function (type) {
    document.addEventListener(type, onEvent, true);
  });
  syncAll();
  window.addEventListener('hashchange', syncAll);
  window.tjSyncLangLinks = syncAll;
})();
