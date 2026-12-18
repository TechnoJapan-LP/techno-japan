/* Shared date, title and image-position helpers for the magazine hubs. */
(function () {
  'use strict';

  var PREFERRED_SOURCE_URL = 'https://www.google.com/preferences/source?q=techno-japan.media';

  function isoDate(value) {
    var match = String(value || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) return null;
    var month = Number(match[2]);
    var day = Number(match[3]);
    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    return match[1] + '-' + match[2] + '-' + match[3];
  }

  window.tjMagToday = function () {
    var now = new Date();
    return now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0');
  };

  /* 日本時間（UTC+9、夏時間なし）の「今日」。tjMagToday() は見ている人の端末の時計なので、
     海外から見ると1日ずれる事がある。トップの時期の絞り込み（今週末・今月・来月）はこちらを使う。
     tjMagToday() を全部差し替えるかは別に判断する（広く効くため。2026-12 読みやすさ改修）。 */
  window.tjMagTodayJst = function () {
    return new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
  };

  /* 時期の範囲（日本時間の日付 YYYY-MM-DD で数える）。
     weekend: 月〜木に見た時はその週の金〜日、金〜日に見た時は今日〜その日曜。
     month: 今日〜その月の末日。next-month: 翌月の1日〜末日。 */
  window.tjMagPeriodRange = function (kind, today) {
    var date = isoDate(today);
    if (!date) return null;
    var parts = date.split('-').map(Number);
    var base = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
    var iso = function (value) { return value.toISOString().slice(0, 10); };
    var plus = function (days) { var value = new Date(base.getTime()); value.setUTCDate(value.getUTCDate() + days); return iso(value); };
    if (kind === 'weekend') {
      var dow = base.getUTCDay();
      if (dow >= 1 && dow <= 4) return { start: plus(5 - dow), end: plus(7 - dow) };
      return { start: date, end: plus(dow === 0 ? 0 : 7 - dow) };
    }
    if (kind === 'month') return { start: date, end: iso(new Date(Date.UTC(parts[0], parts[1], 0))) };
    if (kind === 'next-month') return { start: iso(new Date(Date.UTC(parts[0], parts[1], 1))), end: iso(new Date(Date.UTC(parts[0], parts[1] + 1, 0))) };
    return null;
  };

  /* 分け方の表（記事の種類・地域・時期・束ねるタグ・地名の日本語）。2026-12 読みやすさ改修 ユニット4。
     ⚠ 同じ表が scripts/build-detail-pages.mjs にもある。片方だけ直さない（scripts/check_taxonomy_mirror.mjs が止める）。
     データの値（NEWS・TOKYO など）は変えず、見せる名前だけをここで決める。地域の「東京」は東京都だけ（決定事項 §7）。
     regions[].places は小文字で比べる地名。'japan' は places を持たず「日本の地名で、東京と大阪・関西以外」。 */
  /* TJ_TAXONOMY:START */
  window.TJ_TAXONOMY = {
    categories: [
      { value: 'NEWS', ja: 'ニュース', sub: 'NEWS', en: 'News', enLabel: 'News', jaDesc: '出演者の発表や開催の決定など、決まった事を短く伝える', enDesc: 'Line-ups, dates and announcements, kept short' },
      { value: 'FESTIVAL&RAVE', ja: 'フェス・レイヴ', sub: 'FESTIVAL & RAVE', en: 'Festivals & Raves', enLabel: 'Festival & Rave', jaDesc: '開催前に、日程・場所・出演者・行き方をまとめた紹介', enDesc: 'Before the gates open: dates, site, line-up and how to get there' },
      { value: 'INTERVIEW', ja: 'インタビュー', sub: 'INTERVIEW', en: 'Interviews', enLabel: 'Interview', jaDesc: 'アーティストや主催者に話を聞いた記事', enDesc: 'Conversations with artists and organisers' },
      { value: 'REPORT', ja: 'レポート', sub: 'REPORT', en: 'Reports', enLabel: 'Report', jaDesc: '現場に行って見た事を書いた記事', enDesc: 'What we saw on the floor' },
      { value: 'GUIDE', ja: 'ガイド', sub: 'GUIDE', en: 'Guides', enLabel: 'Guide', jaDesc: 'これからのフェスを月ごとや地域ごとにまとめた記事', enDesc: 'Round-ups of upcoming festivals, by month and by region' }
    ],
    regions: [
      { value: 'tokyo', ja: '東京', sub: 'TOKYO', en: 'Tokyo', places: ['tokyo', 'shibuya', 'ebisu', 'daikanyama', 'nakameguro', 'omotesando', 'jingumae', 'hatagaya'] },
      { value: 'kansai', ja: '大阪・関西', sub: 'OSAKA / KANSAI', en: 'Osaka & Kansai', places: ['osaka', 'kyoto', 'hyogo', 'nara', 'shiga', 'wakayama', 'kobe', 'shinsaibashi', 'umeda', 'kitahama', 'jingu-marutamachi'] },
      { value: 'japan', ja: 'その他の日本', sub: 'ELSEWHERE IN JAPAN', en: 'Elsewhere in Japan', places: [] },
      { value: 'asia', ja: 'アジア', sub: 'ASIA', en: 'Asia', places: ['asia', 'taiwan', 'thailand', 'korea', 'china', 'hongkong', 'vietnam', 'indonesia', 'philippines', 'singapore', 'malaysia', 'bali'], countries: ['TW', 'TH', 'KR', 'CN', 'HK', 'MO', 'VN', 'ID', 'PH', 'SG', 'MY', 'KH', 'LA', 'MM', 'MN', 'IN', 'LK', 'NP'] }
    ],
    periods: [
      { value: 'weekend', ja: '今週末', sub: 'THIS WEEKEND', en: 'This weekend' },
      { value: 'month', ja: '今月', sub: 'THIS MONTH', en: 'This month' },
      { value: 'next-month', ja: '来月', sub: 'NEXT MONTH', en: 'Next month' }
    ],
    tags: [
      { value: 'visiting-japan', ja: '日本で遊ぶ', sub: 'VISITING JAPAN', en: 'Visiting Japan' }
    ],
    placeNames: {
      hokkaido: '北海道', aomori: '青森', iwate: '岩手', miyagi: '宮城', akita: '秋田', yamagata: '山形', fukushima: '福島',
      ibaraki: '茨城', tochigi: '栃木', gunma: '群馬', saitama: '埼玉', chiba: '千葉', tokyo: '東京', kanagawa: '神奈川',
      niigata: '新潟', toyama: '富山', ishikawa: '石川', fukui: '福井', yamanashi: '山梨', nagano: '長野', gifu: '岐阜',
      shizuoka: '静岡', aichi: '愛知', mie: '三重', shiga: '滋賀', kyoto: '京都', osaka: '大阪', hyogo: '兵庫', nara: '奈良',
      wakayama: '和歌山', tottori: '鳥取', shimane: '島根', okayama: '岡山', hiroshima: '広島', yamaguchi: '山口',
      tokushima: '徳島', kagawa: '香川', ehime: '愛媛', kochi: '高知', fukuoka: '福岡', saga: '佐賀', nagasaki: '長崎',
      kumamoto: '熊本', oita: '大分', miyazaki: '宮崎', kagoshima: '鹿児島', okinawa: '沖縄',
      kanto: '関東', hakuba: '白馬', kawasaki: '川崎', sapporo: '札幌', nagoya: '名古屋', kobe: '神戸', yokohama: '横浜',
      shibuya: '渋谷', ebisu: '恵比寿', daikanyama: '代官山', nakameguro: '中目黒', omotesando: '表参道', jingumae: '神宮前',
      hatagaya: '幡ヶ谷', shinsaibashi: '心斎橋', umeda: '梅田', kitahama: '北浜', 'jingu-marutamachi': '神宮丸太町'
    }
  };
  /* TJ_TAXONOMY:END */

  function taxIsEn() { return typeof document !== 'undefined' && document.documentElement.lang === 'en'; }
  function taxEsc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; });
  }
  function taxRegion(value) { return window.TJ_TAXONOMY.regions.filter(function (r) { return r.value === value; })[0] || null; }

  /* 名前の HTML。日本語ページは「日本語＋小さい英字」、英語ページは英語だけ。 */
  window.tjTaxLabel = function (item) {
    if (!item) return '';
    return taxIsEn() ? taxEsc(item.en) : taxEsc(item.ja) + ' <span class="tj-en">' + taxEsc(item.sub) + '</span>';
  };
  window.tjTaxCategory = function (value) {
    var key = String(value || '').toUpperCase();
    return window.TJ_TAXONOMY.categories.filter(function (c) { return c.value === key; })[0] || null;
  };
  /* カードの札の短い名前（日本語ページは日本語だけ）。知らない種類はデータの値のまま。 */
  window.tjTaxCategoryName = function (value) {
    var c = window.tjTaxCategory(value);
    if (!c) return String(value || '');
    return taxIsEn() ? c.enLabel : c.ja;
  };
  window.tjTaxPlaceName = function (value) {
    var key = String(value || '').trim().toLowerCase();
    return window.TJ_TAXONOMY.placeNames[key] || String(value || '').trim();
  };
  /* 地名（都道府県・都市の英字）と国コードから地域の値を返す。分からない時は ''。 */
  window.tjRegionOfPlace = function (place, country) {
    var code = String(country || '').trim().toUpperCase();
    var asia = taxRegion('asia');
    if (code && code !== 'JP') return asia.countries.indexOf(code) >= 0 ? 'asia' : '';
    var key = String(place || '').trim().toLowerCase();
    if (!key) return '';
    if (taxRegion('tokyo').places.indexOf(key) >= 0) return 'tokyo';
    if (taxRegion('kansai').places.indexOf(key) >= 0) return 'kansai';
    return 'japan';
  };
  window.tjFestivalRegion = function (festival) { return festival ? window.tjRegionOfPlace(festival.city, festival.country) : ''; };
  window.tjVenueRegion = function (venue) { return venue ? window.tjRegionOfPlace(venue.city, venue.country) : ''; };
  /* 記事の地域（複数ありうる）。① festivalId のフェスの地域 ② 無ければタグの中の決まった地名だけを見る。 */
  window.tjArticleRegions = function (article, festivalsById) {
    if (!article) return [];
    var festival = article.festivalId && festivalsById ? festivalsById.get(String(article.festivalId)) : null;
    var fromFestival = festival ? window.tjFestivalRegion(festival) : '';
    if (fromFestival) return [fromFestival];
    var out = [];
    (Array.isArray(article.tags) ? article.tags : []).forEach(function (tag) {
      var key = String(tag || '').trim().toLowerCase();
      var region = '';
      if (taxRegion('tokyo').places.indexOf(key) >= 0) region = 'tokyo';
      else if (taxRegion('kansai').places.indexOf(key) >= 0) region = 'kansai';
      else if (taxRegion('asia').places.indexOf(key) >= 0) region = 'asia';
      else if (Object.prototype.hasOwnProperty.call(window.TJ_TAXONOMY.placeNames, key)) region = 'japan';
      if (region && out.indexOf(region) < 0) out.push(region);
    });
    return out;
  };

  window.tjMagRange = function (dateStr) {
    var parts = String(dateStr || '').split('/');
    if (parts.length > 2) return null;
    var start = isoDate(parts[0]);
    var end = isoDate(parts[1] || parts[0]);
    if (!start || !end || end < start) return null;
    return { start: start, end: end };
  };

  window.tjMagDot = function (dateStr) {
    var date = isoDate(dateStr);
    return date ? date.replace(/-/g, '.') : '';
  };

  window.tjMagRangeShort = function (range) {
    if (!range) return '';
    var start = range.start.slice(5).replace('-', '.');
    var end = range.end.slice(5).replace('-', '.');
    return range.start === range.end ? start : start + '–' + end;
  };

  window.tjMagRangeFull = function (range) {
    if (!range) return '';
    return tjMagDot(range.start) + (range.start === range.end ? '' : '–' + tjMagDot(range.end));
  };

  window.tjMagRangeList = function (range) {
    if (!range) return '';
    if (range.start === range.end) return tjMagDot(range.start);
    var start = tjMagDot(range.start);
    var end = range.start.slice(0, 4) === range.end.slice(0, 4)
      ? range.end.slice(5).replace('-', '.')
      : tjMagDot(range.end);
    return start + '–' + end;
  };

  window.tjMagIsUpcoming = function (range, today) {
    return Boolean(range && range.end >= String(today || tjMagToday()));
  };

  window.tjMagSplitTitle = function (title) {
    var parts = String(title || '').split(/[|｜]/);
    return { main: parts[0].trim(), sub: (parts[1] || '').trim() };
  };

  window.tjMagObjectPosition = function (value) {
    var position = String(value || '').trim();
    return /^[a-z0-9.%\s-]{1,40}$/i.test(position) ? 'object-position:' + position + ';' : '';
  };

  window.tjMagFestivalPlace = function (festival) {
    festival = festival || {};
    var isEn = typeof document !== 'undefined' && document.documentElement.lang === 'en';
    var primary = isEn ? festival.location : festival.location_ja;
    var fallback = isEn ? festival.location_ja : festival.location;
    return [primary || fallback, festival.city].map(function (value) {
      return String(value || '').trim();
    }).filter(Boolean).join(' · ');
  };

  window.tjMagCoverSizes = function (source, boxAspect, sizes) {
    var dimensions = typeof window.tjImageDimensions === 'function' ? window.tjImageDimensions(source) : null;
    var imageAspect = dimensions && dimensions[0] && dimensions[1] ? dimensions[0] / dimensions[1] : 1;
    var frameAspect = Number(boxAspect) > 0 ? Number(boxAspect) : 1;
    var scale = Math.max(1, imageAspect / frameAspect);
    if (scale <= 1.0001) return sizes;
    return String(sizes || '').split(',').map(function (part) {
      var value = part.trim();
      var match = value.match(/(calc\([^)]*\)|\d+(?:\.\d+)?(?:vw|vh|px|rem))\s*$/);
      if (!match) return value;
      var scaled = 'calc(' + match[1] + ' * ' + String(Math.round(scale * 1000) / 1000) + ')';
      return value.slice(0, match.index) + scaled;
    }).join(', ');
  };

  window.tjMagNewsletter = function (root) {
    if (!root) return;
    var isEn = typeof document !== 'undefined' && document.documentElement.lang === 'en';
    var now = new Date();
    var month = now.getMonth() === 11
      ? String(now.getFullYear() + 1) + '-01'
      : String(now.getFullYear()) + '-' + String(now.getMonth() + 2).padStart(2, '0');
    root.innerHTML = '<div class="mag-newsletter">'
      + '<div class="mag-newsletter-copy">'
      + '<p class="mag-newsletter-meta">Newsletter · <span>' + month.replace('-', '.') + '</span></p>'
      + '<h2><span lang="ja">日本の野外フェスの<br>情報を受け取る</span><span lang="en">Get updates from<br>Japan\'s open-air festivals</span></h2>'
      + '<p><span lang="ja">来月の開催予定と新着記事をまとめてメールで届けます。無料、いつでも解除できます。</span><span lang="en">A monthly digest of upcoming festivals and new stories from Japan.</span></p>'
      + '</div>'
      + '<form class="newsletter-form" action="https://buttondown.com/api/emails/embed-subscribe/technojapan" method="POST">'
      + '<input type="email" name="email" required placeholder="your@email.com">'
      + '<input type="hidden" name="embed" value="1">'
      + '<input type="hidden" name="tag" value="' + (isEn ? 'en' : 'ja') + '">'
      + '<input type="text" name="_honey" tabindex="-1" autocomplete="off" class="tj-honeypot" aria-hidden="true">'
      + '<button type="submit">SUBSCRIBE</button>'
      + '</form>'
      + '<p class="mag-newsletter-preferred-source"><a href="' + PREFERRED_SOURCE_URL + '" target="_blank" rel="noopener">'
      + (isEn ? 'Add TECHNO JAPAN as a preferred source on Google' : 'Google で TECHNO JAPAN を優先ソースに追加')
      + ' ↗</a></p>'
      + '</div>';
  };

  window.tjMagNextAppearances = function (artists, festivals, today) {
    var byId = new Map();
    var byName = new Map();
    (artists || []).forEach(function (artist) {
      if (!artist) return;
      byId.set(String(artist.id || '').trim().toLowerCase(), artist);
      byName.set(String(artist.name || '').trim().toLowerCase(), artist);
    });
    var out = new Map();
    (festivals || []).map(function (festival) {
      var range = festival && (festival._range || window.tjMagRange(festival.date));
      return { festival: festival, range: range };
    }).filter(function (item) {
      return item.range && item.range.end >= String(today || window.tjMagToday());
    }).sort(function (a, b) {
      return a.range.start.localeCompare(b.range.start);
    }).forEach(function (item) {
      var lineup = Array.isArray(item.festival.lineup) ? item.festival.lineup : [];
      lineup.forEach(function (entry) {
        var id = typeof entry === 'object' ? entry.id : entry;
        var name = typeof entry === 'object' ? (entry.name || entry.label) : entry;
        var artist = byId.get(String(id || '').trim().toLowerCase())
          || byName.get(String(name || '').trim().toLowerCase());
        if (artist && !out.has(artist.id)) out.set(artist.id, item);
      });
    });
    return out;
  };

  window.tjMagPinnedCarousel = function (options) {
    var section = options.section;
    var sticky = options.sticky;
    var track = options.track;
    var panels = Array.from(options.panels || []);
    var count = panels.length;
    var reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (!section || !sticky || !track || count < 2 || reduced.matches) return { reduced: reduced.matches };
    var target = 0;
    var current = 0;
    var raf = 0;
    var dwell = Number(options.dwell || 0.1);
    var shift = Number(options.shift || 0);
    var scale = Number(options.scale || 1);
    var dimScale = Number(options.dimScale == null ? 0.55 : options.dimScale);
    var startDwell = Math.max(0, Math.min(0.45, Number(options.startDwell == null ? 0.1 : options.startDwell)));
    var endDwell = Math.max(0, Math.min(0.45, Number(options.endDwell == null ? 0.15 : options.endDwell)));
    if (startDwell + endDwell >= 0.95) endDwell = 0.95 - startDwell;
    var stickyTop = options.stickyTop || function () { return 0; };
    var paint = function () {
      current += (target - current) * 0.055;
      if (Math.abs(target - current) < 0.0003) current = target;
      track.style.transform = 'translate3d(' + (-current * 100 / count) + '%,0,0)';
      panels.forEach(function (panel, index) {
        var delta = index - current;
        var image = panel.querySelector('img');
        if (image) image.style.transform = 'translate3d(' + (delta * shift) + '%,0,0) scale(' + scale + ')';
        panel.style.setProperty('--dim', String(Math.min(0.55, Math.abs(delta) * dimScale)));
      });
      var index = Math.max(0, Math.min(count - 1, Math.round(current)));
      if (typeof options.onIndex === 'function') options.onIndex(index);
      raf = current === target ? 0 : requestAnimationFrame(paint);
    };
    var onScroll = function () {
      var top = Number(stickyTop()) || 0;
      var rect = section.getBoundingClientRect();
      var span = Math.max(1, rect.height - sticky.offsetHeight - top);
      var startAt = options.startAt == null ? top : Number(options.startAt);
      var progress = Math.max(0, Math.min(1, (startAt - rect.top) / span));
      var motion = Math.max(0.01, 1 - startDwell - endDwell);
      var motionProgress = progress <= startDwell ? 0
        : progress >= 1 - endDwell ? 1
        : (progress - startDwell) / motion;
      var position = Math.max(0, Math.min(1, motionProgress)) * (count - 1);
      var base = Math.min(count - 2, Math.floor(position));
      var fraction = position - base;
      var eased = fraction < dwell ? 0 : fraction > 1 - dwell ? 1 : (function (x) { return x * x * (3 - 2 * x); })((fraction - dwell) / (1 - 2 * dwell));
      target = Math.min(count - 1, base + eased);
      if (!raf) raf = requestAnimationFrame(paint);
    };
    var snapNow = function () {
      onScroll();
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      current = target;
      paint();
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
    return { onScroll: onScroll, snapNow: snapNow, destroy: function () { window.removeEventListener('scroll', onScroll); if (raf) cancelAnimationFrame(raf); } };
  };
}());
