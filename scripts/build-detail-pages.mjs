#!/usr/bin/env node
/**
 * 個別詳細ページ（実URL）を data.js から生成する。
 *
 * なぜ必要か:
 *   これまで詳細ページは `news.html#article/xxx` のようなハッシュURLだけだった。
 *   Google はハッシュ以降を別ページとして扱わないため、記事もフェスも
 *   アーティストも「1ページ」としてしか認識されず、個別に検索結果へ出なかった。
 *   ここで実URL（/articles/xxx.html 等）の静的ページを生成して初めて
 *   インデックス対象になる。
 *
 * 出力:
 *   LP/articles/<id>.html
 *   LP/festivals/<id>.html
 *   LP/artists/<id>.html
 *   LP/venues/<id>.html
 *
 * 使い方: node scripts/build-detail-pages.mjs
 * draft確認: node scripts/build-detail-pages.mjs --draft-preview=reports/fixtures/phase5-asian-festival-roundup.json
 */

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { imageSizeAttrs } from './lib/image-size.mjs';
import { addHeadingPhraseBreaks, clauseBreaks } from './lib/phrase-breaks.mjs';
import { autolinkArtists, parseEvents, renderArticleShortcodes } from '../LP/article-shortcodes.js';
import { articleMatchesArtist, artistNameMatches } from './lib/artist-page-utils.mjs';
import { articleEditionFor } from './lib/article-edition.mjs';
import { articleRefIds, prioritizeEntityArticles, venueNameMatches, venueStoryNames } from './lib/article-entity-links.mjs';
import { loadArticleImageMap, replaceMappedArticleImages } from './lib/article-body-images.mjs';
import { contentHash, contentRow } from './lib/content-dates.mjs';
import { resolveLineupArtist } from './lib/lineup-artist.mjs';
import { normalizeArticleHeadingLevels } from './lib/article-heading-levels.mjs';
import { buildNow, isArticleLive, parsePublishAt } from './article-visibility.mjs';
import { withPublishedTime } from './lib/article-published.mjs';
import { pickFlyer as selectFlyer } from './pick-flyer.mjs';
import { normalizeLineupMarkersInData } from './lineup-label-resolution.mjs';
const require = createRequire(import.meta.url);
let FestivalPrograms;
try { FestivalPrograms = require('../LP/festival-programs.js'); } catch { FestivalPrograms = null; }
if (!FestivalPrograms || !FestivalPrograms.resolveLayout) {
  const moduleShim = { exports: {} };
  vm.runInNewContext(fs.readFileSync(fileURLToPath(new URL('../LP/festival-programs.js', import.meta.url)), 'utf8'), { module: moduleShim, exports: moduleShim.exports, globalThis: {} });
  FestivalPrograms = moduleShim.exports;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LP_DIR = process.env.TJ_LP_DIR
  ? path.resolve(process.env.TJ_LP_DIR)
  : path.join(__dirname, '..', 'LP');
const DATA_PATH = path.join(LP_DIR, 'data.js');

/* ==============================================================
   アセットの ?v（キャッシュバスティング）

   **ここより下で ?v を文字列にべた書きしないこと。**

   2026-08-07〜08 のデプロイ失敗6件のうち3件がこれだった。
   article-fx の版を文字列で埋めていたため、HTML の ?v を手で上げても
   次のビルドで元に戻り、「直したつもりが直らない」状態が続いた。
   検査は毎回正しく落としていたが、落ちる場所（HTML）と直す場所（ここ）が
   ずれていて原因に辿り着けなかった。AUDIT §9-58。

   使う場所より前で定義すること（2026-08-08 に下方で定義していて
   ReferenceError でビルドが止まった）。scripts/check_no_hardcoded_versions.py
   がべた書きを禁止する。
   ============================================================== */
/* detail.css の ?v は全ページで同一にすること。
   1932e50「Redesign all festival detail pages」で detail.css に259行を追記した際、
   フェス詳細だけを ?v=4 にし、artists/venues/articles/en の226ページは ?v=3 のまま
   残った。追記が .festival-design-v2 配下だけだったので実害は出なかったが、
   sw.js は /detail.css を cacheFirst で持つため（scripts/check_sw_routing.mjs）、
   次に共通ルールを触ったときは 226ページに新CSSが届かない。
   呼び出し側で上書きできる引数にしておくと同じことが起きるので定数にする。
   CSS を変更したら、ここを上げて全詳細ページを再生成する。AUDIT §9-44。 */
const DETAIL_CSS_VERSION = 119;   // 119: 段D の検収の直し（出演のつなぎの文字を --meta の色に・コメントの言い方）。118: ユニットF（本文の写真を改修前の幅に戻す・単独の小さなリンクの押せる高さ・段落の中の ql-font-bebas）。117: main の取り込みの後の直し（Bandcamp のプレーヤーの枠を暗い地に）。116: main の取り込み（main 側の 112 は記事本文のプレーヤーの CSS。枝の 112〜115 と番号が重なったので両方より上げた）。115: 段B の直し（本文の見出しと段落の中の ql-size・ql-font を打ち消す）。114: ユニット3（本文 17px・小見出し・題の下の1行・区画の見出しの日本語）。2026-12-18 読みやすさ改修（明るい地・12px の下限・本文の色の打ち消し）。113: 検収の直し（写真の上の区画の地・縦書きの幕・赤い面のボタン・メニューの言語の切替）

/* 記事ページの演出アセット。**べた書きしないこと。**

   2026-08-07〜08 のデプロイ失敗6件のうち3件がこれだった。
   生成側が `?v=1` `?v=2` を文字列で埋めていたため、
   article-fx を編集して HTML の ?v を手で上げても、
   **次のビルドで元に戻る。** 直したつもりが直っていない状態が続いた。
   検査（check_asset_versions.py）は毎回正しく落としていたのに、
   落ちる場所と直す場所がずれていて原因に辿り着けなかった。AUDIT §9-58。

   article-fx.js / article-fx.css を変更したら、ここを上げる。 */
const ARTICLE_FX_JS_VERSION = 20;
const ARTICLE_FX_CSS_VERSION = 28;   // 28: 段B の直し（写真の説明文 fx-fig を 13px に。ユニット3 手順1）

/* 全ページ共通アセットの版。ここも同じ理由でべた書きしない
   （変更しても次のビルドで戻り、直したつもりが直らない）。 */
const COMMON_JS_VERSION = 25;   // 2026-12-18 言語の切替で絞り込みを引き継ぐ
const COMMON_CSS_VERSION = 66;   // 66: 頭のコメントをリポジトリの中で通じる文に（main 取り込みの段の直し）。65: ユニット4（分け方の絞り込みの札・一覧の日本語の題。使っていない流れる文字の指定を外した）。2026-12-18 読みやすさ改修（外枠は黒・中は明るい）。64: 入力欄の薄い字を --meta に（検収の直し）
const DETAIL_JS_VERSION = 7;     // 2026-12-18 share-sheet.css の版。7: 記事のイベントカードの is-past をページで付ける
const DATA_HUB_VERSION = 11;
const SEARCH_JS_VERSION = 13;
const LANG_TOGGLE_VERSION = 4;
const SUBMIT_FORM_VERSION = 4;
const WRITER_FORM_VERSION = 1;
const MAGAZINE_JS_VERSION = 12;   // 12: main の取り込み（Google のお気に入りリンク。main 側は 9）。11: 段B の直し（ガイドの説明文を今ある記事に合わせる）。10: ユニット4（分け方の表 TJ_TAXONOMY と地域の関数）。9: 2026-12 日本時間の今日（tjMagTodayJst）と時期の範囲（tjMagPeriodRange）
const FAVORITES_JS_VERSION = 6;   // 2026-12-18 ハートの色を白に固定
const MAP_TILES_JS_VERSION = 2;
const FESTIVAL_MAP_JS_VERSION = 2;
const FESTIVAL_PROGRAMS_CSS_VERSION = 3;   // 3: SPECIAL の枠の薄い赤の地を外す（赤は線だけ。2026-12 段D の検収）
const FESTIVAL_PROGRAMS_JS_VERSION = 2;
const TOUR_CSS_VERSION = 3;   // 3: 幅 380px 以下で申込のボタンを最初の画面に入れる（余白だけ詰める）。1: 2026-12 読みやすさ改修 ユニット6（ツアーのページ）。2: 申込ボタンを押す時も赤い面にしない
const TOUR_JS_VERSION = 1;    // 1: 2026-12 読みやすさ改修 ユニット6（過ぎた日程を隠す・予約リクエストのフォーム）
const TOUR_PATH = path.join(LP_DIR, 'data', 'tour.json');
const EDITIONS_PATH = path.join(LP_DIR, 'data', 'editions.json');
const LINEUPS_PATH = path.join(LP_DIR, 'data', 'lineups.json');
const PROGRAMS_PATH = path.join(LP_DIR, 'data', 'programs.json');
const ARTISTS_PATH = path.join(LP_DIR, 'data', 'artists.json');
const AUTHORS_PATH = path.join(LP_DIR, 'data', 'authors.json');
const IMAGE_DIMENSIONS_PATH = path.join(LP_DIR, 'image-dimensions.json');
const ARTICLE_IMAGE_MAP = loadArticleImageMap(path.join(__dirname, '..'));
/* 分け方の表（記事の種類・地域・時期・束ねるタグ・地名の日本語）。2026-12 読みやすさ改修 ユニット4。
   ⚠ 同じ表が LP/magazine.js（一覧とトップがブラウザで使う）にもある。片方だけ直さない。
   2つが同じかは scripts/check_taxonomy_mirror.mjs が preflight で確かめる。PLACE_JA はこの表の placeNames。 */
/* TJ_TAXONOMY:START */
const TJ_TAXONOMY = {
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
const VISITING_JAPAN_TAG = 'visiting-japan';
let TOUR = null;   // main() で tour.json を読む（ツアーのページとトップの枠が使う）
let VISITING_JAPAN_STORIES = 0;   // main() で数える。1本以上の時だけフッターに「日本で遊ぶ」を出す（運営が決めた分け方）
const taxCategory = (value) => TJ_TAXONOMY.categories.find((c) => c.value === String(value || '').toUpperCase()) || null;
/* 記事の種類の見せる名前（短い札）。日本語ページは日本語、英語ページは英語。知らない値はデータのまま。 */
const categoryDisplayName = (value, lang, fallback = 'NEWS') => {
  const c = taxCategory(value || fallback);
  return c ? (lang === 'en' ? c.enLabel : c.ja) : String(value || fallback);
};
/* その種類の記事一覧へのリンク。& は %26 にする（?category=FESTIVAL%26RAVE）。 */
const categoryListHref = (value, lang, fallback = 'NEWS') => `${lang === 'en' ? '/en' : ''}/news.html?category=${encodeURIComponent(String(value || fallback).toUpperCase())}`;

/* 地域と時期の数え方（JS が無い時に見せる絞り込みのリンク用。2026-12 段B の直し）。
   ⚠ LP/magazine.js の tjRegionOfPlace・tjArticleRegions・tjMagPeriodRange と同じ規則。片方だけ直さない。
   一覧の画面は JS がこの3つで件数を数えて <a href> のボタンを描く。ここでは「件数0のボタンを出さない」ためだけに数える。 */
const taxRegionDef = (value) => TJ_TAXONOMY.regions.find((r) => r.value === value);
function taxRegionOfPlace(place, country) {
  const code = String(country || '').trim().toUpperCase();
  if (code && code !== 'JP') return taxRegionDef('asia').countries.includes(code) ? 'asia' : '';
  const key = String(place || '').trim().toLowerCase();
  if (!key) return '';
  if (taxRegionDef('tokyo').places.includes(key)) return 'tokyo';
  if (taxRegionDef('kansai').places.includes(key)) return 'kansai';
  return 'japan';
}
function taxArticleRegions(article, festivalsById) {
  const festival = article?.festivalId ? festivalsById.get(String(article.festivalId)) : null;
  const fromFestival = festival ? taxRegionOfPlace(festival.city, festival.country) : '';
  if (fromFestival) return [fromFestival];
  const out = [];
  for (const tag of (Array.isArray(article?.tags) ? article.tags : [])) {
    const key = String(tag || '').trim().toLowerCase();
    let region = '';
    if (taxRegionDef('tokyo').places.includes(key)) region = 'tokyo';
    else if (taxRegionDef('kansai').places.includes(key)) region = 'kansai';
    else if (taxRegionDef('asia').places.includes(key)) region = 'asia';
    else if (Object.prototype.hasOwnProperty.call(TJ_TAXONOMY.placeNames, key)) region = 'japan';
    if (region && !out.includes(region)) out.push(region);
  }
  return out;
}
/* 絞り込みのボタンの名前。日本語ページは「日本語＋小さい英字」、英語ページは英語だけ（magazine.js の tjTaxLabel と同じ形）。 */
const taxChipLabel = (item, lang) => (lang === 'en' ? escHtmlTax(item.en) : `${escHtmlTax(item.ja)} <span class="tj-en">${escHtmlTax(item.sub)}</span>`);
const escHtmlTax = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
/* JS が無い時（と JS を実行しないクローラー）に見せる絞り込みのリンク（SEO A9）。<noscript> の中なので、
   JS が動く時は画面に出ず、JS が描く同じ <a href> のボタンに置き換わる。件数は出さない（JS の数え方と日付で変わるため）。
   href は日本語ページの形で出し、英語ページは enHubFromJa の内部リンクの付け替えで /en/ になる。 */
function noscriptFilterLinks(lang, groups) {
  const allLabel = lang === 'en' ? 'All' : 'すべて';
  const body = groups.filter((group) => group.items.length).map((group) => {
    const label = group.label ? `<span class="tax-label">${lang === 'en' ? escHtmlTax(group.label.en) : `${escHtmlTax(group.label.ja)} <span class="tj-en">${escHtmlTax(group.label.sub)}</span>`}</span>` : '';
    const all = group.allHref ? `<a class="chip tax-chip" href="${escHtmlTax(group.allHref)}">${allLabel}</a>` : '';
    return `${label}${all}${group.items.map((item) => `<a class="chip tax-chip" href="${escHtmlTax(item.href)}">${taxChipLabel(item.def, lang)}</a>`).join('')}`;
  }).join('');
  return `<noscript>${body}</noscript>`;
}
const BASE = 'https://techno-japan.media';
// 2026-12 に Google が「優先ソース」を「お気に入り」へ改称し、リンクも /preferences/favorites に変えた
// （旧 /preferences/source は 302 で転送される）。文言は公式の「Add to favorites」に合わせる。
const PREFERRED_SOURCE_URL = 'https://www.google.com/preferences/favorites?q=techno-japan.media';
const NEWSLETTER_CONFIG_PATH = path.join(__dirname, 'newsletter-config.json');
const NEWSLETTER_CONFIG = fs.existsSync(NEWSLETTER_CONFIG_PATH)
  ? JSON.parse(fs.readFileSync(NEWSLETTER_CONFIG_PATH, 'utf8'))
  : { provider: 'formsubmit', buttondownUsername: '' };
const BUTTONDOWN_USERNAME = String(NEWSLETTER_CONFIG.buttondownUsername || '').trim();
const USE_BUTTONDOWN = NEWSLETTER_CONFIG.provider === 'buttondown' && Boolean(BUTTONDOWN_USERNAME);
const DRAFT_PREVIEW_ARG = process.argv.find((arg) => arg.startsWith('--draft-preview='));
const DRAFT_PREVIEW_PATH = DRAFT_PREVIEW_ARG ? path.resolve(process.cwd(), DRAFT_PREVIEW_ARG.slice('--draft-preview='.length)) : '';
const DRAFT_PREVIEW_DIR = path.join(__dirname, '..', 'reports', 'phase5-preview');
const CONTENT_DATES_PATH = path.join(LP_DIR, 'data', 'content-dates.json');
let CONTENT_DATES = {};
let CONTENT_DATE_UPDATES = {};
const CONTENT_SNAPSHOTS = new Map();
const ARTICLE_HEADING_REPORTS = [];

/* 最終更新日は、ページに出るデータのハッシュを台帳で追跡する。 */
function loadContentDates() {
  if (!fs.existsSync(CONTENT_DATES_PATH)) return {};
  try { return JSON.parse(fs.readFileSync(CONTENT_DATES_PATH, 'utf8')) || {}; } catch { return {}; }
}
function contentDate(kind, id, snapshot) {
  const key = `${kind}:${id}`;
  const hash = contentHash(snapshot);
  const old = CONTENT_DATES[key];
  if (old?.hash === hash) return old.date || '';
  const date = jstToday();
  CONTENT_DATE_UPDATES[key] = { hash, date };
  return date;
}
function writeContentDates() {
  const next = {};
  for (const key of CONTENT_SNAPSHOTS.keys()) {
    if (CONTENT_DATE_UPDATES[key]) next[key] = CONTENT_DATE_UPDATES[key];
    else if (CONTENT_DATES[key]) next[key] = CONTENT_DATES[key];
  }
  const sorted = Object.fromEntries(Object.keys(next).sort().map((key) => [key, next[key]]));
  const text = JSON.stringify(sorted, null, 2) + '\n';
  if (!fs.existsSync(CONTENT_DATES_PATH) || fs.readFileSync(CONTENT_DATES_PATH, 'utf8') !== text) fs.writeFileSync(CONTENT_DATES_PATH, text);
}
function updatedLabel(date, lang) {
  return date ? `<p class="detail-last-updated"><time datetime="${esc(date)}">${lang === 'en' ? 'Last updated' : '最終更新'}: ${esc(date)}</time></p>` : '';
}

/* 開催回の識別子は "YYYY" または "YYYY-N"（同年複数回・2026-09-13 対応）。
   EDITION_ID={festivalId}-{この値} なので、同年でも一意になる。
   表示は "2026 #2"。CMS側 LP/cms.js の editionKeyParts()/editionLabel() と
   同じ規則。片方だけ直さないこと。 */
function editionKeyParts(value) {
  const m = String(value || '').trim().match(/^(\d{4})(?:-(\d+))?$/);
  return m ? { year: Number(m[1]), seq: m[2] ? Number(m[2]) : 1 } : { year: 0, seq: 0 };
}
function editionLabel(value) {
  const p = editionKeyParts(value);
  return p.year ? (p.seq > 1 ? `${p.year} #${p.seq}` : String(p.year)) : String(value || '');
}
function editionIdentifier(ed) {
  return ed?.EDITION || ed?.editionKey || (ed?.EDITION_ID ? '' : ed?.year) || '';
}

// ブランドロゴ（Organization.logo 用）と OGP フォールバック画像は役割が違うので分ける。
// ロゴは正方形のブランド識別子、OGP は SNS カード向けの横長ビジュアル。
// ロゴを差し替えるときはこのパスのファイルを置き換えるだけでよい（URL は変えない）。
const ORG_ID = `${BASE}/#org`;
const ORG_LOGO = `${BASE}/images/logo-512.png?v=2`;
/* About の「運営」の区画（2026-12 読みやすさ改修 ユニット5・SEO A3）。
   編集長の表示名は、この定数1か所から About の日英の本文と JSON-LD（Person・組織の employee）に配る。
   名前の書き方（英語の姓名の順を含む）は編集長本人の確認待ちの仮。直す時はここだけを直して作り直す。
   ja を空にすると、本文の編集長の行・Person・employee を出さない（名前だけ外して戻す時の引き返し方）。 */
const EDITOR_IN_CHIEF = Object.freeze({ ja: '柴田達也', en: 'Tatsuya Shibata', titleJa: '編集長', titleEn: 'Editor-in-Chief' });
const EDITOR_ID = `${BASE}/about.html#editor-in-chief`;
const hasEditorInChief = () => Boolean(String(EDITOR_IN_CHIEF.ja || '').trim());
/* 決まっている事だけを書く: 開始 2024年2月・拠点は日本・公式 Instagram。
   お金の出どころの説明（ownershipFundingInfo）は中身が決まるまで入れない（運営の決定）。 */
const ORG_JSONLD = {
  '@context': 'https://schema.org',
  '@type': 'NewsMediaOrganization',
  '@id': ORG_ID,
  name: 'TECHNO JAPAN',
  url: `${BASE}/`,
  logo: { '@type': 'ImageObject', url: ORG_LOGO, width: 512, height: 512 },
  sameAs: [
    'https://www.instagram.com/techno.japan_/',
    'https://www.threads.net/@techno.japan_',
  ],
  knowsAbout: ['techno', 'house music', 'music festivals in Japan', 'Japanese club culture'],
  publishingPrinciples: `${BASE}/about.html`,
  inLanguage: ['ja', 'en'],
  foundingDate: '2024-02',
  address: { '@type': 'PostalAddress', addressCountry: 'JP' },
  masthead: `${BASE}/about.html#team`,
  ...(hasEditorInChief() ? { employee: { '@id': EDITOR_ID } } : {}),
};
/* About にだけ出す編集長の Person。英語ページは英語の表記と肩書き。個人の SNS は sameAs に入れない。 */
function editorPersonJsonLd(lang) {
  if (!hasEditorInChief()) return null;
  const en = lang === 'en';
  return {
    '@context': 'https://schema.org',
    '@type': 'Person',
    '@id': EDITOR_ID,
    name: en ? (EDITOR_IN_CHIEF.en || EDITOR_IN_CHIEF.ja) : EDITOR_IN_CHIEF.ja,
    jobTitle: en ? EDITOR_IN_CHIEF.titleEn : EDITOR_IN_CHIEF.titleJa,
    worksFor: { '@id': ORG_ID },
  };
}
const ldBlock = (value) => `<script type="application/ld+json">\n${JSON.stringify(value, null, 2)}\n</script>`;
/* About の「運営」の区画の中身。about.html の TJ_ABOUT_TEAM の印の間に、日本語は fixJaHub が、
   英語は enHubFromJa が毎ビルド書き込む（手で直さない）。広告・協賛の一文には id="ads"。
   ツアーへのリンクは、ツアーのページができる（SHOW_TOUR_NAV が true になる）まで出さない。 */
function aboutTeamHtml(lang) {
  const en = lang === 'en';
  const rows = [];
  if (hasEditorInChief()) {
    rows.push(`<div class="about-team-row" id="editor-in-chief"><dt>${en ? EDITOR_IN_CHIEF.titleEn : EDITOR_IN_CHIEF.titleJa}</dt><dd>${esc(en ? (EDITOR_IN_CHIEF.en || EDITOR_IN_CHIEF.ja) : EDITOR_IN_CHIEF.ja)}</dd></div>`);
  }
  rows.push(`<div class="about-team-row"><dt>${en ? 'Started' : '開始'}</dt><dd>${en ? 'February 2024' : '2024年2月'}</dd></div>`);
  rows.push(`<div class="about-team-row"><dt>${en ? 'Based in' : '拠点'}</dt><dd>${en ? 'Japan' : '日本'}</dd></div>`);
  rows.push(`<div class="about-team-row"><dt>${en ? 'Official Instagram' : '公式 Instagram'}</dt><dd><a href="https://www.instagram.com/techno.japan_/" target="_blank" rel="noopener">@techno.japan_</a></dd></div>`);
  const lines = [
    `<dl class="about-team-list">`,
    ...rows.map((row) => `  ${row}`),
    `</dl>`,
    `<p class="about-team-ads" id="ads">${en ? 'Any article or post that is advertising or sponsored says so clearly.' : '広告や協賛を受けた記事と投稿には、そのことを明記します。'}</p>`,
  ];
  if (SHOW_TOUR_NAV) {
    lines.push(`<p class="about-team-tour"><a href="${en ? '/en/tour.html' : '/tour.html'}">TECHNO JAPAN PRESENTS / TOKYO PARTY TOUR →</a></p>`);
  }
  return lines.join('\n');
}
const ABOUT_TEAM_START = '<!-- TJ_ABOUT_TEAM:START -->';
const ABOUT_TEAM_END = '<!-- TJ_ABOUT_TEAM:END -->';
/* 自前の写真を持たないページ（トップ・ABOUT・一覧など283枚）が SNS で
   共有されたときのサムネイル。

   ⚠️ 2026-08-14 まで **他社フェスの写真（Rainbow Disco Club）** が
   全ページの既定になっていた。トップページを X や Instagram で共有すると、
   TECHNO JAPAN と無関係の写真がカードに出ていた。
   ロゴ入りの専用画像（1200x630）に差し替えた。AUDIT §9-86。 */
const DEFAULT_OG = `${BASE}/images/og-default.png?v=1`;

// ID 規約違反(DATA_SCHEMA §1.1)の是正に伴う旧ID→新ID。JA/EN 双方で使う。
// 一度発行したIDは変更しない原則の例外で、一括登録時に ID 欄へ NAME を
// そのまま貼ってしまった分。旧URLは %20 入りで配信されていた。
const ARTIST_ID_FIXES = {
  'Acid Pauli': 'acid-pauli',
  'Alabaster DePlume': 'alabaster-deplume',
  'Juana Molina': 'juana-molina',
  'Kiko Dinucci': 'kiko-dinucci',
  'Kuo from Sunset Rollercoaster': 'kuo-from-sunset-rollercoaster',
  'Sylvan Esso': 'sylvan-esso',
  'The Master Musicians of Joujouka': 'the-master-musicians-of-joujouka',
  // 表示名 "Suze Ijó" のアクセント付き ó が落ちて "ij" になっていた（2026-08-14）。
  // 上の7件と違い %20 は出ていないが、名前と ID が対応しない点で同じ違反。
  // ⚠️ シート側（ARTISTS.ID と LINEUPS.ARTIST_ID の rainbow-disco-club-2026 の1行）を
  //    suze-ijo に直して Publish するまで、この行は何もしない。
  //    redirectStubs が「旧IDが消えて新IDが出てから」しかスタブを出さないため、
  //    先に入れておいても安全（順序を気にしなくてよい）。
  'suze-ij': 'suze-ijo',
};

// 名称の転記誤りに伴う旧ID→新ID。
// INBOX に「FuliRock」と入力されたまま FESTIVALS へ登録されていたが、
// 実体は FUJI ROCK FESTIVAL（日程 2026-07-24/26・新潟県湯沢町 苗場スキー場が
// 公式発表と完全一致し、desc / desc_en も当初から FUJI ROCK について
// 書かれていた）。誤っていたのは id と name だけ。
// 詳細ページが JA/EN で配信済み・sitemap 掲載済みのため、旧URLは残す。
// §9-28 の分類では「正しいコンテンツの正しくないURL」に当たり、
// リダイレクトが妥当（存在すべきでないコンテンツの 404 とは扱いが違う）。
const FESTIVAL_ID_FIXES = {
  fulirock: 'fuji-rock',
};

/* ---------- data.js を読み込む ---------- */
function loadData() {
  const src = fs.readFileSync(DATA_PATH, 'utf8');
  const ctx = {};
  vm.createContext(ctx);
  new vm.Script(src + '\n;globalThis.__out = { ARTISTS, EVENTS, FESTIVALS, VENUES, ARTICLES };').runInContext(ctx);
  return ctx.__out;
}

/* CMS の Publish でも data-hub.js を送っているが、GAS 側が複数ファイルに
   対応していない場合に備えてビルドでも生成する（2026-09-15）。
   除外する18項目は cms.js の buildHubDataJs と同じ。片方だけ変えないこと。 */
function buildHubDataJs(data) {
  const strip = (name, row) => Object.fromEntries(Object.entries(row).filter(([key]) => {
    if (name === 'ARTICLES') return key !== 'body' && key !== 'body_en';
    if (name === 'FESTIVALS') return key !== 'desc' && key !== 'desc_en' && key !== 'editions' && key !== 'sound';
    if (name === 'VENUES') return !['gallery', 'hours', 'hours_en', 'charge', 'charge_en', 'galleryPosition'].includes(key);
    if (name === 'ARTISTS') return !['bookingAgency', 'bookingUrl', 'bookingTerritory', 'bookingAsiaAgency', 'bookingAsiaUrl', 'bookingAsiaTerritory', 'bookingChecked'].includes(key);
    return true;
  }));
  const rows = (name) => (data[name] || []).map((row) => strip(name, row));
  const header = `/* ==========================================================
   TECHNO JAPAN — HUB DATA

   Lightweight shared data for hub pages. Detail-only content stays in data.js.
   ========================================================== */`;
  return [
    header,
    'const ARTISTS = ' + JSON.stringify(rows('ARTISTS')) + ';',
    'const EVENTS = ' + JSON.stringify(rows('EVENTS')) + ';',
    'const FESTIVALS = ' + JSON.stringify(rows('FESTIVALS')) + ';',
    'const VENUES = ' + JSON.stringify(rows('VENUES')) + ';',
    'const ARTICLES = ' + JSON.stringify(rows('ARTICLES')) + ';',
    'const AUTHORS = ' + JSON.stringify(rows('AUTHORS')) + ';',
  ].join('\n\n');
}

function writeHubDataJs(data) {
  const file = path.join(LP_DIR, 'data-hub.js');
  const content = buildHubDataJs(data);
  if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === content) return false;
  fs.writeFileSync(file, content);
  return true;
}

function loadDraftPreview(file) {
  const article = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!article || typeof article !== 'object' || Array.isArray(article)) {
    throw new Error(`draft preview: objectが必要です (${file})`);
  }
  if (String(article.status || '').toLowerCase() !== 'draft') {
    throw new Error(`draft preview: status は draft にしてください (${file})`);
  }
  return article;
}

function loadItems(file, label) {
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!data || !Array.isArray(data.items)) throw new Error(`${label}: items 配列がありません`);
  if (Number.isFinite(data.count) && data.count !== data.items.length) {
    throw new Error(`${label}: count=${data.count} と items=${data.items.length} が一致しません`);
  }
  return data.items;
}

function loadOptionalItems(file, label) {
  if (!fs.existsSync(file)) return [];
  return loadItems(file, label);
}

/* ---------- ユーティリティ ---------- */
const esc = (s) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/* href に入れる URL のスキーム検証。
   esc() は " を潰すので属性からの脱出は防げるが、`javascript:alert(1)` は
   そのまま href に残り、クリックで実行される。URL・TICKETURL・INSTAGRAM・
   SOUNDCLOUD 等はスプレッドシート（CMS）から来るので、現時点では信頼できるが、
   「入力元が1つで信頼できる」という前提はフォーム投稿や取り込みが増えれば崩れる。
   HTML として解釈させる値と同じく、出所を問わず通す。AUDIT §9-44。

   相対パスは自前で組み立てたものなのでそのまま通す。
   3か所（build-detail-pages.mjs / app/app.js / cms.js）で同じ規則。片方だけ直さない。 */
const SAFE_URL_SCHEMES = new Set(['http:', 'https:', 'mailto:', 'tel:']);
function safeUrl(value) {
  const v = String(value ?? '').trim();
  if (!v) return '';
  let protocol;
  try {
    protocol = new URL(v, 'https://techno-japan.media/').protocol;
  } catch { /* 壊れたURLは落とす */ }
  if (SAFE_URL_SCHEMES.has(protocol)) return v;
  console.warn(`  ⚠ 危険なスキームの URL を除去: ${v.slice(0, 80)}`);
  return '';
}

function artistBookingHtml(a, lang, now = process.env.TJ_BUILD_NOW || new Date()) {
  const checked = String(a.bookingChecked || '').match(/^(\d{4})-(0[1-9]|1[0-2])$/);
  if (!checked) return '';
  const buildDate = new Date(now);
  if (Number.isNaN(buildDate.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit' })
    .formatToParts(buildDate);
  const current = Object.fromEntries(parts.filter((part) => part.type !== 'literal').map((part) => [part.type, part.value]));
  const elapsed = (Number(current.year) * 12 + Number(current.month)) - (Number(checked[1]) * 12 + Number(checked[2]));
  if (elapsed < 0 || elapsed > 6) return '';
  const booking = String(a.bookingAsiaAgency || '').trim()
    ? [a.bookingAsiaAgency, a.bookingAsiaTerritory, a.bookingAsiaUrl]
    : String(a.bookingAgency || '').trim()
      ? [a.bookingAgency, a.bookingTerritory, a.bookingUrl]
      : null;
  if (!booking) return '';
  const [agency, territory, url] = booking;
  const name = esc(String(agency).trim());
  const agencyName = `<span class="artist-booking-name">${name}</span>`;
  const safe = safeUrl(url);
  const agencyHtml = safe ? `<a href="${esc(safe)}" target="_blank" rel="noopener">${agencyName}<span aria-hidden="true">&nbsp;↗</span></a>` : agencyName;
  const region = String(territory || '').trim();
  const line = `<span class="artist-booking-line">${region ? `${esc(region)} — ` : ''}${agencyHtml}</span>`;
  return `<div class="fact artist-booking"><span class="mono">Booking</span><div class="artist-booking-body">${line}</div></div>`;
}

// 本文HTMLからタグを除いて説明文を作る（meta description 用）
const stripTags = (html) => String(html ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

/* AI 翻訳が残すマークダウン記号を表示側でも落とす（2026-09-13）。
   CMS の stripMarkdownDecorations_（LP/cms.js）と同じ規則。ガード導入前に
   翻訳されたデータが残っており、EN の <title> に "# " が出ていた。
   本文には使わない（本文は HTML なのでそのまま出す）。 */
function stripTitleMarkdown(text) {
  let t = String(text == null ? '' : text).trim();
  t = t.replace(/^```[a-z]*\n?/, '').replace(/\n?```$/, '').trim();
  t = t.replace(/^#{1,6}\s+/, '');
  for (const [re, delim] of [[/^\*\*([\s\S]+)\*\*$/, '**'], [/^\*([\s\S]+)\*$/, '*'], [/^__([\s\S]+)__$/, '__'], [/^_([\s\S]+)_$/, '_']]) {
    const m = t.match(re);
    if (m && !m[1].includes(delim)) { t = m[1].trim(); break; }
  }
  return t;
}

// パンくずJSON-LD（検索結果に「TECHNO JAPAN › フェス › 名前」のパスを出す）
/* SEO A5（2026-12）: 言語ごとに作る。英語ページは /en/ のトップと /en/ の一覧を指し、名前も英語。
   前は言語を受け取らず、英語ページでも日本語のトップと一覧（名前は英字の NEWS など）を指していた。
   区画の名前はこの表1か所。一覧（手書きの JA と enHubFromJa が作る EN）のパンくずも同じ表を使う。 */
const BREADCRUMB_SECTIONS = {
  '/news.html':      { ja: 'ニュース',       en: 'News' },
  '/festivals.html': { ja: 'フェス',         en: 'Festivals' },
  '/artists.html':   { ja: 'アーティスト',   en: 'Artists' },
  '/venues.html':    { ja: '会場',           en: 'Venues' },
  '/writers.html':   { ja: 'ライター',       en: 'Writers' },
  '/about.html':     { ja: '私たちについて', en: 'About' },
  '/submit.html':    { ja: '掲載申請',       en: 'Apply' },
};
function breadcrumbLd(sectionPath, name, canonical, lang) {
  const section = BREADCRUMB_SECTIONS[sectionPath];
  if (!section) throw new Error(`BREADCRUMB_SECTIONS に ${sectionPath} がありません`);
  if (lang !== 'ja' && lang !== 'en') throw new Error(`breadcrumbLd: lang が ja / en でない（${lang}）`);
  const en = lang === 'en';
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'TECHNO JAPAN', item: en ? `${BASE}/en/index.html` : `${BASE}/` },
      { '@type': 'ListItem', position: 2, name: section[lang], item: `${BASE}${en ? '/en' : ''}${sectionPath}` },
      { '@type': 'ListItem', position: 3, name: String(name), item: canonical },
    ],
  };
}

const truncate = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

function jstToday() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo' }).format(new Date());
}

function latestEdition(editions = []) {
  return [...editions].sort((a, b) => String(b.DATE_START || '').localeCompare(String(a.DATE_START || '')))[0] || null;
}

function isEndedFestival(editions = [], today = jstToday()) {
  const latest = latestEdition(editions);
  if (!latest || !ISO_DATE.test(String(latest.DATE_END || ''))) return false;
  const hasFutureEdition = editions.some((ed) => ISO_DATE.test(String(ed.DATE_START || '')) && String(ed.DATE_START) >= today);
  return String(latest.DATE_END) < today && !hasFutureEdition;
}

function truncateAtWord(value, max) {
  const text = String(value || '').trim();
  if (text.length <= max) return text;
  if (max <= 1) return '…'.slice(0, max);
  const cut = text.slice(0, max - 1).replace(/\s+\S*$/, '').trim();
  return `${cut || text.slice(0, max - 1).trim()}…`;
}

function articleSeoTitle(title) {
  const { short, sub } = splitArticleTitle(title);
  const suffix = ' | TECHNO JAPAN';
  return sub ? `${short} — ${sub}${suffix}` : `${short}${suffix}`;
}

function japaneseArticleSeoTitle(title) {
  const { short, sub } = splitArticleTitle(title);
  const suffix = ' — TECHNO JAPAN';
  if (!sub) return `${short}${suffix}`;

  const joiner = /[】」』]$/.test(short) ? '' : '｜';
  return `${short}${joiner}${sub}${suffix}`;
}

// primary は既存互換の値。言語別値が未入力なら primary、さらに反対言語へ
// フォールバックし、列追加直後でも表示を欠落させない。
function localizedValue(primary, ja, en, lang) {
  const values = {
    primary: String(primary || '').trim(),
    ja: String(ja || '').trim(),
    en: String(en || '').trim(),
  };
  return lang === 'en'
    ? (values.en || values.primary || values.ja)
    : (values.ja || values.primary || values.en);
}

// ブラウザ側の tjAuthorPresentation() と同じ判定・表示規則。
// 記事データの author 値と JSON-LD の組織名は変更せず、表示名だけを解決する。
function authorPresentation(authorName, lang) {
  const raw = String(authorName ?? '').trim();
  const isOrganization = !raw || /TECHNO JAPAN/i.test(raw);
  return {
    isOrganization,
    name: isOrganization ? (lang === 'en' ? 'TECHNO JAPAN Editorial' : 'TECHNO JAPAN 編集部') : raw,
  };
}

function isoDateTime(value) {
  const date = String(value || '').trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(date) ? `${date}T00:00:00+09:00` : date;
}

function loadImageDimensions() {
  if (!fs.existsSync(IMAGE_DIMENSIONS_PATH)) throw new Error('image-dimensions.json がありません。先に node scripts/build-image-dimensions.mjs を実行してください');
  return JSON.parse(fs.readFileSync(IMAGE_DIMENSIONS_PATH, 'utf8'));
}
let IMAGE_DIMENSIONS = {};
function dimensionAttrs(source) {
  const key = String(source || '').split(/[?#]/)[0].replace(/^\/+/, '');
  const size = IMAGE_DIMENSIONS[String(source || '').split(/[?#]/)[0]] || IMAGE_DIMENSIONS[key];
  if (process.env.TJ_SKIP_IMAGE_DIMENSIONS) return size ? `width="${size[0]}" height="${size[1]}"` : '';
  return size ? `width="${size[0]}" height="${size[1]}"` : imageSizeAttrs(LP_DIR, source);
}
/* CMS の Image Position を style に落とす。

   写真は object-fit: cover（枠に合わせて切り抜く）で出すため、位置指定が
   無いと必ず中央基準で切れる。CMS の入力欄に「頭が切れるときは top を選ぶ」
   と書いてあるのは、まさにこれを避けるため。

   ⚠️ 2026-08-14 まで、この指定はフェスにしか効いていなかった。
   アーティストと会場の詳細ページが object-position を出しておらず、
   CMS で "center top" を入れても実際の描画は 50% 50% のままだった。
   WATA IGARASHI は原画 1440×1440 が 3:2 の枠に入るため縦の33%が切られ、
   上から17%（＝頭）が消えていた。AUDIT §9-83。

   同じ式を3箇所に書くと必ず片方だけ古くなるので、ここに1本化する。 */
function imagePositionStyle(item) {
  return ` style="object-position:${esc(safeObjectPosition(item && item.imagePosition) || 'center')}"`;
}
function safeObjectPosition(value) {
  const tokens = String(value || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length || tokens.length > 2) return '';
  const keywords = new Set(['left', 'center', 'right', 'top', 'bottom']);
  return tokens.every((token) => keywords.has(token) || (/^\d+(?:\.\d+)?%$/.test(token) && Number.parseFloat(token) <= 100)) ? tokens.join(' ') : '';
}
/* カード用の縮小版画像を使う。

   ハブ（festivals.html 等）は image-derivatives.js の対応表を JS で引いて
   カード画像を縮小版に差し替えているが、**詳細ページは静的生成なので
   その仕組みが効かない**。実測で festivals/ala.html が 0.48MB → 1.07MB に
   増えていたのは、下部の「関連フェス」カード4枚が原寸を読んでいたため
   （850KB / 4枚）。カードは 1枚あたり数百pxでしか表示しないので、
   960px 上限の縮小版で十分。AUDIT §9-51。

   対応表が無い画像（外部URL・記事画像など）は原本のままにする。 */
const DERIVATIVES_PATH = path.join(LP_DIR, 'image-derivatives.js');
function loadCardDerivatives() {
  if (!fs.existsSync(DERIVATIVES_PATH)) return {};
  const src = fs.readFileSync(DERIVATIVES_PATH, 'utf8');
  const m = src.match(/window\.TJ_IMAGE_DERIVATIVES\s*=\s*(\{[\s\S]*?\});/);
  if (!m) return {};
  try { return JSON.parse(m[1]); } catch { return {}; }
}
let CARD_DERIVATIVES = {};
/* 対応表は {src, srcset:[[path,幅],...]}。旧形式（文字列）も受ける。 */
function cardEntry(source) {
  const key = String(source || '').trim().replace(/^\/+/, '');
  const hit = CARD_DERIVATIVES[key];
  if (!hit) return null;
  return typeof hit === 'string' ? { src: hit, srcset: null } : hit;
}
function cardImagePath(source) {
  const hit = cardEntry(source);
  return hit && hit.src ? hit.src : String(source || '').trim().replace(/^\/+/, '');
}
/* 派生画像から srcset を組む。sizes は「その画像が実際に何px幅で出るか」。

   ⚠️ sizes は実測で決めること。憶測で書くとブラウザが小さすぎる／
   大きすぎる候補を選び、ボケるか無駄に重くなる。
   下の3つの数値はすべて headless Chrome の実測（2026-08-15）。 */
function srcsetAttr(source, sizes) {
  const hit = cardEntry(source);
  if (!hit || !hit.srcset || !hit.srcset.length) return '';
  const set = hit.srcset.map(([p, w]) => `/${p} ${w}w`).join(', ');
  return ` srcset="${esc(set)}" sizes="${esc(sizes)}"`;
}

function imageSourceWidth(source) {
  const key = String(source || '').split(/[?#]/)[0].replace(/^\/+/, '');
  const size = IMAGE_DIMENSIONS[String(source || '').split(/[?#]/)[0]] || IMAGE_DIMENSIONS[key];
  return size && Number(size[0]) > 0 ? Number(size[0]) : 0;
}

function coverSizes(source, boxAspect, sizes) {
  const key = String(source || '').split(/[?#]/)[0].replace(/^\/+/, '');
  const size = IMAGE_DIMENSIONS[String(source || '').split(/[?#]/)[0]] || IMAGE_DIMENSIONS[key];
  const imageAspect = size && Number(size[0]) > 0 && Number(size[1]) > 0
    ? Number(size[0]) / Number(size[1])
    : 1;
  const frameAspect = Number(boxAspect) > 0 ? Number(boxAspect) : 1;
  const scale = Math.max(1, imageAspect / frameAspect);
  if (scale <= 1.0001) return sizes;
  const parts = [];
  let start = 0;
  let depth = 0;
  const rawSizes = String(sizes || '');
  for (let index = 0; index < rawSizes.length; index += 1) {
    if (rawSizes[index] === '(') depth += 1;
    if (rawSizes[index] === ')') depth -= 1;
    if (rawSizes[index] === ',' && depth === 0) {
      parts.push(rawSizes.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(rawSizes.slice(start));
  return parts.map((part) => {
    const value = part.trim();
    const factor = Math.round(scale * 1000) / 1000;
    const calcIndex = value.lastIndexOf('calc(');
    if (calcIndex >= 0 && value.endsWith(')')) {
      const prefix = value.slice(0, calcIndex);
      const calc = value.slice(calcIndex);
      return `${prefix}calc((${calc.slice(5, -1)}) * ${factor})`;
    }
    const match = value.match(/(\d+(?:\.\d+)?(?:vw|vh|px|rem))\s*$/);
    if (!match) return value;
    const scaled = `calc(${match[1]} * ${factor})`;
    return value.slice(0, match.index) + scaled;
  }).join(', ');
}

function largeSrcsetAttr(source, sizes) {
  const hit = cardEntry(source);
  const candidates = (hit?.srcset || []).concat(hit?.heroSrcset || []);
  const sourceWidth = imageSourceWidth(source);
  const sourceKey = String(source || '').trim().replace(/^\/+/, '');
  if (sourceWidth && sourceKey && !/^https?:/i.test(sourceKey)) candidates.push([sourceKey, sourceWidth]);
  const unique = [...new Map(candidates.map(([pathName, width]) => [`${pathName}:${width}`, [pathName, width]])).values()]
    .sort((a, b) => Number(a[1]) - Number(b[1]));
  if (!unique.length) return '';
  const set = unique.map(([pathName, width]) => `/${pathName} ${width}w`).join(', ');
  return ` srcset="${esc(set)}" sizes="${esc(sizes)}"`;
}
function bodySrcsetAttr(source, sizes) {
  const hit = cardEntry(source);
  if (!hit || !hit.bodySrcset || !hit.bodySrcset.length) return '';
  const set = hit.bodySrcset.map(([p, w]) => `/${p} ${w}w`).join(', ');
  return ` srcset="${esc(set)}" sizes="${esc(sizes)}"`;
}
/* 関連カードは実測 324px 幅で表示される。960px を全端末へ配らない。 */
const cardSrcsetAttr = (s) => srcsetAttr(s, '(max-width: 700px) 100vw, 360px');
/* 記事ページの関連フェスはPCで左の見出し列を除いた3等分になる。
   表示幅の2倍を取得できるよう、各ブレークポイントの実測幅を sizes に反映する。 */
const threeColumnCardSizes = '(max-width: 900px) 80vw, calc((min(100vw, 1360px) - 80px - 64px) / 3)';
const relatedFestivalSrcsetAttr = (s) => srcsetAttr(s, threeColumnCardSizes);
// 記事内アーティストカードの写真枠は detail.css の 132px / 96px と揃える。
const artistCardSrcsetAttr = (s) => srcsetAttr(s, '(max-width: 600px) 96px, 132px');
/* 関連記事のサムネは CSS で 120px（640px以下は 88px）に固定表示される。
   ここを cardSrcsetAttr（360px 想定）や原寸にすると、88px の枠に 1280〜1920px の
   画像を読み込むことになる。実測では記事1ページで 915KB の無駄が出ていた
   （2026-09-15）。sizes は detail.css の .related-story-thumb と揃えること。 */
const storyThumbSrcsetAttr = (s) => srcsetAttr(s, '(max-width: 640px) 88px, 120px');
// フェス・会場・アーティスト詳細の関連記事は従来の画像とsrcsetを維持する。
// 他フォルダに追加した切り抜きは NewsArticle.image だけで使う。
function relatedStoryAspect(source) {
  const key = String(source || '').trim().replace(/^\/+/, '');
  return key.startsWith('images/articles/') ? cardEntry(key)?.aspect : null;
}
function articleWideImagePath(source, imagePosition) {
  const wide = relatedStoryAspect(source)?.wide;
  const position = articlePositionKey(imagePosition);
  return wide?.[position]?.path || wide?.center?.path || cardImagePath(source);
}
function articleFourThreeImagePath(source, imagePosition) {
  const fourThree = relatedStoryAspect(source)?.fourThree;
  const position = articlePositionKey(imagePosition);
  return fourThree?.[position]?.path || fourThree?.center?.path || cardImagePath(source);
}
function articleWideSrcsetAttr(source, imagePosition, sizes) {
  const wide = relatedStoryAspect(source)?.wide;
  const position = articlePositionKey(imagePosition);
  const entry = wide?.[position] || wide?.center;
  if (!entry) return largeSrcsetAttr(source, sizes);
  const hit = cardEntry(source);
  const candidates = [
    [entry.path, entry.w],
    ...(hit?.srcset || []),
    ...(hit?.heroSrcset || []),
  ];
  const sourceWidth = imageSourceWidth(source);
  const sourceKey = String(source || '').trim().replace(/^\/+/, '');
  if (sourceWidth && sourceKey && !/^https?:/i.test(sourceKey)) {
    candidates.push([sourceKey, sourceWidth]);
  }
  const unique = [...new Map(
    candidates.map(([pathName, width]) => [`${pathName}:${width}`, [pathName, width]]),
  ).values()]
    .sort((a, b) => Number(a[1]) - Number(b[1]));
  const set = unique.map(([pathName, width]) => `/${pathName} ${width}w`).join(', ');
  return ` srcset="${esc(set)}" sizes="${esc(sizes)}"`;
}
function articleFourThreeSrcsetAttr(source, imagePosition, sizes) {
  const fourThree = relatedStoryAspect(source)?.fourThree;
  const position = articlePositionKey(imagePosition);
  const entry = fourThree?.[position] || fourThree?.center;
  if (!entry) return articleWideSrcsetAttr(source, imagePosition, sizes);
  return ` srcset="/${esc(entry.path)} ${esc(String(entry.w))}w" sizes="${esc(sizes)}"`;
}
// 記事末尾の大判は 260px 幅。
const relatedStoryWideSrcsetAttr = (s) => srcsetAttr(s, '(max-width: 700px) 100vw, 260px');
const artistRelatedSizes = '(max-width: 900px) calc((100vw - 48px) / 2), calc((min(100vw, 1360px) - 80px - 80px) / 5)';
const artistStoryGridSizes = '(max-width: 900px) calc(100vw - 32px), calc((min(100vw, 1360px) - 80px - 64px) / 3)';

function splitArticleTitle(title) {
  const value = String(title || '');
  const delimiter = value.search(/[｜|]/);
  if (delimiter < 0) return { short: value, sub: '' };
  return {
    short: value.slice(0, delimiter).trim(),
    sub: value.slice(delimiter + 1).trim(),
  };
}

function articlePositionKey(value) {
  const v = String(value || '').toLowerCase();
  if (v.includes('top')) return 'top';
  if (v.includes('bottom')) return 'bottom';
  if (v.includes('left')) return 'left';
  if (v.includes('right')) return 'right';
  return 'center';
}

/* NewsArticle.image は同じ原画の水増しではなく、実際の切り出し画像を出す。
   imagePosition は crop 生成時の center/top/bottom 等と同じキーへ変換する。 */
function articleImageVariants(source, imagePosition) {
  const entry = cardEntry(source);
  const aspect = entry?.aspect;
  if (!aspect) return [absUrl(source)];
  const position = articlePositionKey(imagePosition);
  const variants = ['wide', 'square', 'fourThree']
    .map((name) => aspect[name]?.[position]?.path || aspect[name]?.center?.path)
    .filter(Boolean);
  return variants.length === 3 ? variants.map((p) => absUrl(p)) : [absUrl(source)];
}

/* hero（詳細ページの一番大きい画像）。実測 モバイル480px / PC 696px。

   ⚠️ 2026-08-15 まで hero だけ srcset が無く、原寸をそのまま配っていた。
   関連カードには srcset が付いていたのに、**一番重い画像だけ**素通し。

     フェス詳細  原画 1920px(407KB) → モバイル表示 480px
     記事        原画 1920px        → モバイル表示 496px

   LCP（最初に大きな絵が出るまでの時間）に直接効く。 */
const heroSrcsetAttr = (s, sizes = '100vw', _articleHero = false) => largeSrcsetAttr(s, sizes);

/* 記事ヒーローはモバイルで min(80vh, 640px) の縦長枠に cover する。
   横長写真をそのまま 100vw で読むと、表示に必要な横幅を満たさず粗くなるため、
   dimensionAttrs と同じ原画寸法から cover の拡大率を sizes に反映する。 */
function coverHeroSizes(source, frameAspect) {
  const key = String(source || '').split(/[?#]/)[0].replace(/^\/+/, '');
  const size = IMAGE_DIMENSIONS[String(source || '').split(/[?#]/)[0]] || IMAGE_DIMENSIONS[key];
  if (!size || !size[0] || !size[1]) return '100vw';
  const scale = Math.max(1, (size[0] / size[1]) / frameAspect);
  const factor = Math.round(scale * 1000) / 1000;
  return `(max-width: 900px) calc(100vw * ${factor}), 100vw`;
}

function articleHeroSizes(source) {
  return coverHeroSizes(source, 0.6);
}

function festivalHeroSizes(source) {
  return coverHeroSizes(source, 0.7);
}

/* 開催回のフライヤー。実測 モバイル488px / タブレット582px / PC 511px。

   ⚠️ hero を直した直後の計測で、**フライヤーが 624KB で最大の重量**だと
   分かった（フェス詳細のモバイル総量1,080KBのうち624KB）。
   派生は50件すべて生成済みだったのに、出力側で使っていなかった。
   「一番大きい画像」を直したら次に大きいものが顔を出す。 */
const flyerSrcsetAttr = (s) => largeSrcsetAttr(s, '(max-width: 700px) calc(100vw - 32px), 520px');

/* 開催回ごとのフライヤーを優先して選ぶ。

   フライヤーは年ごとに違うのに、詳細ページは長らく FESTIVALS.FLYER
   （フェス共通の1枚）だけを出していた。EDITIONS.FLYER は CMS に
   アップロード欄まであって保存もされていたのに、**どこにも表示されず
   26件が死蔵されていた**（2026-08-07 調査 / AUDIT §9-48）。

   ただし、そのうち15件は拡張子が .jpg のままで実ファイルが無い
   （サイトが配信するのは webp のみ）。そのまま出すと画像が割れるので、
   実在するものだけを採用し、無ければフェス共通のものへ落とす。
   捨てずに warn を出して、直すべき行が見えるようにする。 */
const missingEditionFlyers = new Set();
const rewrittenEditionFlyers = new Set();

function localImageExists(source) {
  const s = String(source || '').trim();
  if (!s) return false;
  if (/^https?:/i.test(s)) return true;          // 外部URLは取得可否を見ない
  return fs.existsSync(path.join(LP_DIR, s.replace(/^\/+/, '')));
}

/* シートに記録された拡張子が古いことがある。

   CMS の「Image from URL」が原本(jpg/png/heic)を Drive に置き、
   sync-drive-images.yml が **同じ名前の .webp に変換して**取り込む。
   このときシートの FLYER は原本の名前のまま残るため、
   `arch-flyer.jpg` と書いてあるのに実体は `arch-flyer.webp`、
   という行ができる。EDITIONS.FLYER の26件中15件がこれだった。

   サイトが配信するのは webp だけなので（AGENTS.md「ビルド運用の注意」）、
   同名の .webp が在るならそれが実体。推測ではなく変換規則そのもの。 */
function resolveImagePath(source) {
  const s = String(source || '').trim();
  if (!s || /^https?:/i.test(s)) return s;
  if (localImageExists(s)) return s;
  const asWebp = s.replace(/\.(jpe?g|png|heic|heif)$/i, '.webp');
  return asWebp !== s && localImageExists(asWebp) ? asWebp : '';
}

/* 開催回ごとのフライヤーを優先する。無ければフェス共通のものへ落とす。 */
function pickFlyer(festival, edition, editions = []) {
  const editionFlyer = String(edition?.FLYER || '').trim();
  if (editionFlyer) {
    const resolved = resolveImagePath(editionFlyer);
    if (resolved) {
      if (resolved !== editionFlyer) {
        rewrittenEditionFlyers.add(`${edition?.EDITION_ID || '?'}: ${editionFlyer} → ${resolved}`);
      }
      return { src: resolved, edition: edition?.EDITION || '' };
    }
    missingEditionFlyers.add(`${edition?.EDITION_ID || '?'}: ${editionFlyer}`);
  }
  return selectFlyer(festival, edition, editions, resolveImagePath);
}

/* 記事本文の Google Drive 画像を、端末に合った大きさで配る。

   ■ なぜ必要か（AUDIT §9-91）

   本文の画像は CMS から Drive のURLで入っており、末尾が `=w2000` だった。
   実測（2026-08-15）:

     表示幅   スマホ 484px / PC 468〜1332px
     配信     2000px = 1枚 628KB
     記事1本に8枚 → 約3MB

   Drive は URL 末尾の `=w数字` でその場で縮小した画像を返す。
   **同じIDから複数サイズを出せるので srcset が組める。**

     =w2000  628KB  1920x2485
     =w1200  227KB  1200x1553
     =w800    99KB   800x1035
     =w480    39KB   480x621

   ■ src は変えない

   src を変えると IMAGE_DIMENSIONS の引き当てキーが変わって
   addHtmlImageDimensions が落ちる。また width/height が実物と
   食い違いになる。**srcset を足すだけ**にすれば、
   srcset を解釈する現代のブラウザは小さい方を選び、
   解釈しない環境は従来どおり src を読む。どちらも壊れない。

   ■ この見落としが起きた理由

   前夜の計測で「記事 501KB → 209KB」と報告したが、
   **自サイトへの通信しか数えておらず、Drive の画像は素通りしていた。**
   実際の記事ページはモバイルで約3.2MBだった。
   「実測した」と言うとき、利用者が実際に受け取るもの全部を
   数えているかを確かめること。 */
const DRIVE_IMG = /(<img\b[^>]*\bsrc=(["']))(https:\/\/lh3\.googleusercontent\.com\/d\/[A-Za-z0-9_-]+)=w(\d+)(\2[^>]*>)/gi;
/* 候補の幅。⚠️ 実測で決めること。

   1600 を足して測ったら、実機相当（390px / dpr3）が
   1,836KB → 2,646KB と **44%重くなった**（2026-08-15 実測）。
   得られるのは PC の全幅画像を Retina で見たときの精細さだけで、
   モバイル優先の方針に見合わない。**足さずに戻した。**

   なお Drive は原本より大きくは返さない。原本1100pxの画像は
   =w1200 も =w2000 も同じ 1100px・208KB が返る。
   「w2000 だから1920px」とは限らない。 */
const DRIVE_WIDTHS = [480, 800, 1200];
/* Drive に WebP で返させる接尾辞。

   2026-09-29 実測（記事 synapse-2026-info の本文画像 1枚・1200x800）:
     =w1200        357KB  image/jpeg
     =w1200-rw     242KB  image/webp   −32%・画素は同じ 1200x800
     =w1200-rw-v1  175KB  image/webp   −51% だが PSNR 31.8dB で劣化が見える → 使わない

   ⚠️ -rw は Accept に image/webp が無いクライアントにも WebP を返す（実測）。
   ただしこのサイトは自前画像を全て .webp で配っており、既に WebP 必須。
   したがって新たな互換性リスクは無い。

   JPEG と WebP の差は PSNR 34.3dB。同じ原本を別方式で圧縮した差であり、
   この容量帯では WebP の方が実質的に有利。 */
const DRIVE_WEBP = '-rw';
function addDriveImageSrcset(html) {
  return String(html || '').replace(DRIVE_IMG, (tag, head, _q, base, w, tail) => {
    if (/\bsrcset=/i.test(tag)) return tag;           // 既にあるものは触らない
    const set = DRIVE_WIDTHS.map((n) => `${base}=w${n}${DRIVE_WEBP} ${n}w`).join(', ');
    /* sizes は実測値。本文画像はスマホ484px / PC は 503px〜1332px（fx-full が全幅）。
       PC は article-fx.css で figure.fx-full が min(100vw, 1200px)。
       視差の拡大込みで実測1332px。ここを実際より小さく書くと
       ブラウザは正直に小さい画像を選び、ぼやける。 */
    const attrs = ` srcset="${esc(set)}" sizes="(max-width: 700px) 100vw, 1200px"`;
    const lazy = /\bloading=/i.test(tag) ? '' : ' loading="lazy" decoding="async"';
    return `${head}${base}=w${w}${DRIVE_WEBP}${tail.slice(0, 1)}${attrs}${lazy}${tail.slice(1)}`;
  });
}

/* 本文の自サイト画像に srcset を付ける（2026-09-15）。
   Drive 直リンクからの移行で、本文画像が /images/articles/… を指すようになった。
   addDriveImageSrcset は Drive URL 専用なので、こちらで派生画像を割り当てる。
   sizes は addDriveImageSrcset と同じ実測値（本文はスマホ全幅 / PC は最大1200px）。
   派生が無い画像（登録前・外部URL）はそのまま返す。 */
const LOCAL_ARTICLE_IMG = /(<img\b[^>]*\bsrc=(["']))(\/?images\/[^"']+)(\2[^>]*>)/gi;
function addLocalImageSrcset(html) {
  return String(html || '').replace(LOCAL_ARTICLE_IMG, (tag, head, _q, source, tail) => {
    if (/\bsrcset=/i.test(tag)) return tag;           // 既にあるものは触らない
    // 本文用派生が無い既存の自サイト画像は、従来のカード用派生へフォールバックする。
    const attrs = bodySrcsetAttr(source, '(max-width: 700px) 100vw, 1200px')
      || srcsetAttr(source, '(max-width: 700px) 100vw, 1200px');
    if (!attrs) return tag;                           // 派生が無いものはそのまま
    const lazy = /\bloading=/i.test(tag) ? '' : ' loading="lazy" decoding="async"';
    return `${head}${source}${tail.slice(0, 1)}${attrs}${lazy}${tail.slice(1)}`;
  });
}

function addHtmlImageDimensions(html) {
  return String(html || '').replace(/<img\b(?![^>]*\bwidth=)([^>]*?)\bsrc=(["'])([^"']+)\2([^>]*)>/gi, (tag, before, quote, src, after) => {
    const attrs = dimensionAttrs(src);
    if (!attrs) throw new Error(`画像寸法メタデータがありません: ${src}`);
    return `<img ${attrs}${before}src=${quote}${src}${quote}${after}>`;
  });
}

/* ---------- 回遊導線（ページ間の相互リンク）。main() が索引をセットする ---------- */
let XLINK = { fests: [], venues: [], appearMap: new Map() };

/* EN ハブの静的リンク一覧。main() が { page: { marker, html } } をセットし、
   enHubFromJa がラベルを差し替える。JA から機械生成する経路では URL しか
   書き換わらず、ラベルは JA のまま残っていた。 */
let EN_HUB_LINKS = {};
/* 英語の一覧に入れる、JS が無い時の絞り込みのリンク（STATIC_LINKS の印ごと）。main() で作る。 */
let EN_HUB_FILTERS = {};
function relatedChips(items, dir, lang) {
  const prefix = lang === 'en' ? '/en' : '';
  return `<div class="lineup-list">` + items.map((x) =>
    `<a class="lineup-item" href="${prefix}/${dir}/${x.id}.html">${esc(lang === 'en' ? (x.name_en || x.name) : x.name)}</a>`
  ).join('') + `</div>`;
}

const absUrl = (img) => {
  if (!img) return DEFAULT_OG;
  return String(img).startsWith('http') ? String(img) : `${BASE}/${String(img).replace(/^\//, '')}`;
};


// CMS で指定した表示比率を data 属性 + inline style にする。未指定なら何も出さず既定のCSSが効く。
function ratioAttr(r) {
  const v = String(r || '').trim();
  if (!v) return '';
  if (v === 'auto') return ' data-ratio="auto"';
  if (!/^\d+:\d+$/.test(v)) return '';
  return ` data-ratio="${v}" style="aspect-ratio:${v.replace(':', '/')}"`;
}
// 説明文トグルを持つページ（festival/venue/artist）に読み込むスクリプト。
// .bilingual が無いページでは no-op なので副作用なし。
const LANG_TOGGLE_SCRIPT = `\n<script src="/lang-toggle.js?v=${LANG_TOGGLE_VERSION}" defer></script>`;
const DETAIL_SCRIPT = `
<script src="/detail.js?v=${DETAIL_JS_VERSION}" defer></script>`;
// 説明文（desc/bio）をバイリンガル表示する。ja=日本語スロット, en=英語スロット。
// 両方あるときだけ言語トグルを出し、pageLang をデフォルト表示にする（SEO: 既定言語を
// 可視・もう一方は lang 属性付きで hidden → 言語シグナルを濁さない）。片方だけなら従来通り。
function bilingualBody(ja, en, pageLang, extraClass = '') {
  const jaT = String(ja || '').trim();
  const enT = String(en || '').trim();
  if (jaT && enT) {
    const hid = (l) => (l === pageLang ? '' : ' hidden');   // 既定言語以外は hidden 属性で隠す
    const act = (l) => (l === pageLang ? ' is-active' : '');
    return `<div class="detail-body bilingual${extraClass ? ` ${extraClass}` : ''}">
      <div class="lang-toggle" role="group" aria-label="${pageLang === 'en' ? 'Description language' : '説明文の言語'}">
        <button type="button" class="lang-btn${act('ja')}" data-lang="ja" lang="ja" aria-label="日本語" aria-pressed="${pageLang === 'ja' ? 'true' : 'false'}">JA</button>
        <button type="button" class="lang-btn${act('en')}" data-lang="en" lang="en" aria-label="English" aria-pressed="${pageLang === 'en' ? 'true' : 'false'}">EN</button>
      </div>
      <div class="lang-body" data-lang="ja" lang="ja"${hid('ja')}><p>${esc(jaT)}</p></div>
      <div class="lang-body" data-lang="en" lang="en"${hid('en')}><p>${esc(enT)}</p></div>
    </div>`;
  }
  const only = jaT || enT;
  if (!only) return '';
  return `<div class="detail-body${extraClass ? ` ${extraClass}` : ''}"><p lang="${jaT ? 'ja' : 'en'}">${esc(only)}</p></div>`;
}
// 本文中の [[festival:id]] / [[artist:id]] / [[venue:id]] を詳細ページへのリンクに変換
function buildEventFestivalData({ festivals = [], editionsByFestival = new Map(), lineupsByEdition = new Map(), artists = [] }) {
  const artistsById = new Map(artists.map((artist) => [String(artist.id), artist]));
  return Object.fromEntries(festivals.map((f) => {
    const editions = [...(editionsByFestival.get(String(f.id)) || [])].sort((a, b) => {
      const ap = editionKeyParts(editionIdentifier(a)), bp = editionKeyParts(editionIdentifier(b));
      return bp.year - ap.year || bp.seq - ap.seq;
    });
    const latest = editions[0];
    const lineup = latest
      ? (lineupsByEdition.get(String(latest.EDITION_ID)) || []).map((row) => {
          const ids = lineupArtistIds(row);
          if (ids.length === 1 && artistsById.has(ids[0])) return artistsById.get(ids[0]).name || ids[0];
          return row.ACT_LABEL || ids[0] || '';
        }).filter(Boolean)
      : [];
    const img = f.image || f.flyer;
    return [String(f.id), {
      ...(img ? { imageHtml: `<img ${dimensionAttrs(cardImagePath(img))} src="/${cardImagePath(img)}"${cardSrcsetAttr(img)} alt="${esc(f.name)}" loading="lazy" decoding="async">` } : {}),
      ...(lineup.length ? { lineup } : {}),
    }];
  }).filter(([, value]) => value.imageHtml || value.lineup));
}

function buildArtistCardData(artists = []) {
  return Object.fromEntries(artists.map((a) => {
    const image = a.image;
    return [String(a.id), {
      name: a.name,
      genre: a.genre,
      place: [a.city, a.country].filter(Boolean).join(', '),
      bio: a.bio,
      bioEn: a.bio_en,
      links: a.links || {},
      ...(image ? { imageHtml: `<img ${dimensionAttrs(cardImagePath(image))} src="/${cardImagePath(image)}"${artistCardSrcsetAttr(image)} alt="${esc(a.name)}" loading="lazy" decoding="async"${imagePositionStyle(a)}>` } : {}),
    }];
  }).filter(([id]) => id));
}

function makeEntityResolver(data, festivalData = null, artistData = null) {
  const table = { festival: data.FESTIVALS || [], artist: data.ARTISTS || [], venue: data.VENUES || [], article: data.ARTICLES || [] };
  const festivalIds = new Set(table.festival.map((x) => String(x.id || '').trim()).filter(Boolean));
  return (html, lang = 'en') => {
    const entityHtml = String(html || '').replace(/\[\[(festival|artist|venue|article):([a-z0-9-]+)(?:\|([^\]]+))?\]\]/g, (m, type, id, label) => {
    const rec = (table[type] || []).find((x) => x.id === id);
    const name = label || (rec && (rec.name || rec.title)) || id;
    const dir = type === 'article' ? 'articles' : type + 's';
    return `<a class="entity-link" href="/${dir}/${id}.html">${esc(name)}</a>`;
    });
    /* 記事のイベントカードの「過ぎた」印（is-past）は、article-shortcodes.js がその時の日付で付ける（CMS のプレビュー用）。
       生成ページには書かない: ビルドの時刻で中身が変わると、GitHub の自動検査（作り直しとコミット済みの一致）が
       日付が過ぎただけで落ちる。印はページのスクリプト（detail.js）が日本時間の今日で付ける（2026-12）。 */
    return renderArticleShortcodes(entityHtml, { lang, festivalIds, festivalData, artistData }).html
      .replace(/<article class="tj-event is-past/g, '<article class="tj-event');
  };
}

// 公開記事本文の entity shortcode は、生成前に参照先を検証する。
// 未知のIDをそのままリンク化すると、見た目は正常でも404リンクが公開されるため、
// draft以外の記事だけを対象にビルドを停止する（draftは未完成本文を保存できる）。
function validateArticleShortcodes(data) {
  const table = {
    festival: new Set((data.FESTIVALS || []).map((x) => String(x.id || '').trim()).filter(Boolean)),
    artist: new Set((data.ARTISTS || []).map((x) => String(x.id || '').trim()).filter(Boolean)),
    venue: new Set((data.VENUES || []).map((x) => String(x.id || '').trim()).filter(Boolean)),
    article: new Set((data.ARTICLES || []).map((x) => String(x.id || '').trim()).filter(Boolean)),
  };
  const re = /\[\[(festival|artist|venue|article):([^\]|]+)(?:\|([^\]]+))?\]\]/g;
  const artistCardRe = /\[\[artist-card:([a-z0-9-]+)(?:\|([^\]]*))?\]\]/g;
  const errors = [];
  for (const article of (data.ARTICLES || [])) {
    if (String(article.status || '').toLowerCase() === 'draft') continue;
    for (const [lang, body] of [['ja', article.body], ['en', article.body_en]]) {
      const text = String(body || '');
      let match;
      while ((match = re.exec(text)) !== null) {
        if (!table[match[1]].has(match[2])) {
          errors.push(`${article.id || '(no-id)'}[${lang}]: ${match[1]}:${match[2]}`);
        }
      }
      re.lastIndex = 0;
      while ((match = artistCardRe.exec(text)) !== null) {
        if (!table.artist.has(match[1])) errors.push(`${article.id || '(no-id)'}[${lang}]: artist-card:${match[1]}`);
      }
      artistCardRe.lastIndex = 0;
      try {
        renderArticleShortcodes(text, { lang, festivalIds: table.festival });
      } catch (error) {
        errors.push(`${article.id || '(no-id)'}[${lang}]: ${error.message}`);
      }
    }
  }
  if (errors.length) {
    throw new Error(`記事本文の shortcode 参照切れ（${errors.length}件）:\n  - ${errors.join('\n  - ')}`);
  }
}

const MONTHS = ['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'];
function fmtDate(d) {
  return fmtDateDots(d);
}
function fmtMetaDateJa(start, end) {
  if (!ISO_DATE.test(String(start || ''))) return '';
  const [sy, sm, sd] = String(start).split('-').map(Number);
  if (!ISO_DATE.test(String(end || '')) || end === start) return `${sy}年${sm}月${sd}日`;
  const [ey, em, ed] = String(end).split('-').map(Number);
  if (sy === ey && sm === em) return `${sy}年${sm}月${sd}日〜${ed}日`;
  if (sy === ey) return `${sy}年${sm}月${sd}日〜${em}月${ed}日`;
  return `${sy}年${sm}月${sd}日〜${ey}年${em}月${ed}日`;
}
function fmtMetaDateEn(start, end) {
  if (!ISO_DATE.test(String(start || ''))) return '';
  const month = (value) => MONTHS[Number(String(value).split('-')[1]) - 1]
    .toLowerCase().replace(/^./, (char) => char.toUpperCase());
  const [sy, sm, sd] = String(start).split('-').map(Number);
  if (!ISO_DATE.test(String(end || '')) || end === start) return `${month(start)} ${sd}, ${sy}`;
  const [ey, em, ed] = String(end).split('-').map(Number);
  if (sy === ey && sm === em) return `${month(start)} ${sd}–${ed}, ${sy}`;
  if (sy === ey) return `${month(start)} ${sd}–${month(end)} ${ed}, ${sy}`;
  return `${month(start)} ${sd}, ${sy}–${month(end)} ${ed}, ${ey}`;
}
function fmtDateDots(d) {
  const match = String(d || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  return match ? `${match[1]}.${match[2]}.${match[3]}` : '';
}
function fmtFestDate(d) {
  if (!d) return 'DATE TBA';
  const s = String(d);
  if (s.includes('/')) {
    const [start, end] = s.split('/');
    const [sy, sm, sd] = start.split('-').map(Number);
    const ed = end.split('-').map(Number)[2];
    if (!sy || !sm || !sd) return 'DATE TBA';
    return `${MONTHS[sm - 1]} ${sd} — ${ed}, ${sy}`;
  }
  return fmtDate(s) || 'DATE TBA';
}

/* ---------- 共通のページ骨格 ---------- */
// 使わない強力な機能を明示的に閉じる。サードパーティのスクリプトが混入しても
// 位置情報やカメラを勝手に要求できない。interest-cohort は FLoC の無効化。
/* ファビコン。Google 検索結果とブラウザのタブに出る小さいアイコン。

   2026-08-07 まで**サイト全体で1つも宣言が無く**、`/favicon.ico` も404だった。
   PWA の manifest.json には icons があるが、Google はあれを検索結果に使わない。
   その結果、検索結果には既定の地球アイコンが出ていた。

   Google の条件: 正方形で48pxの倍数、サイト全体で同一、robots で拒否しない。
   `/favicon.ico` は宣言が無くても取りに来るので、実体を置いたうえで明示もする。
   反映には Google の再クロールが要るので、置いてすぐには変わらない。

   画像はロゴのマーク部分だけを切り出したもの（`TECHNO JAPAN` の文字は
   16pxでは必ず潰れ、その分マークが小さくなるので入れていない）。 */
const FAVICON_TAGS = [
  '<link rel="icon" href="/favicon.ico?v=2" sizes="32x32">',
  '<link rel="icon" type="image/png" href="/images/favicon-192.png?v=2" sizes="192x192">',
  '<link rel="apple-touch-icon" href="/apple-touch-icon.png?v=2">',
].join('\n');

const PERMISSIONS_POLICY = 'geolocation=(), microphone=(), camera=(), interest-cohort=()';

const CSP = `default-src 'self'; script-src 'self' 'unsafe-inline' https://www.googletagmanager.com https://www.google-analytics.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: blob: https:; media-src 'self' https:; connect-src 'self' https://www.google-analytics.com https://*.google-analytics.com https://*.analytics.google.com https://stats.g.doubleclick.net; frame-src 'self' https://www.google.com https://www.youtube.com https://www.youtube-nocookie.com https://w.soundcloud.com https://player-widget.mixcloud.com https://www.mixcloud.com https://bandcamp.com; form-action 'self' https://formsubmit.co https://buttondown.com; base-uri 'self'; object-src 'none'; upgrade-insecure-requests`;
const APPLY_CSP = CSP.replace("connect-src 'self'", "connect-src 'self' https://docs.google.com https://formsubmit.co");
const WRITER_CSP = APPLY_CSP.replace("form-action 'self' https://formsubmit.co", "form-action 'self' https://docs.google.com https://formsubmit.co");

const FONT_HEAD = `<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Noto+Sans+JP:wght@300;400;500;700&display=swap" rel="stylesheet">
<link rel="preload" as="font" type="font/woff2" href="/fonts/dm-sans-v17-latin.woff2" crossorigin>
<link rel="preload" as="font" type="font/woff2" href="/fonts/bebas-neue-v16-latin.woff2" crossorigin>
`;

/* 詳細ページの nav。EN ページでは EN 版が実在するリンク先だけ /en/ へ向ける。
   EN_PAGES に無いものは JA のままにして 404 を作らない。
   これを入れる前は EN 詳細206枚の nav が全て JA を指しており、
   英語ユーザーはどこを押しても日本語ページに出てしまっていた。 */
function navLink(lang, page) {
  if (page === 'index.html') return lang === 'en' ? '/en/index.html' : '/';
  return (lang === 'en' && EN_PAGES.has(page)) ? `/en/${page}` : `/${page}`;
}

/* 上のメニュー・携帯のメニュー・フッターの言葉（2026-12 読みやすさ改修）。
   運営が選んだ見本（外枠は黒・中は明るい形）に合わせる。
   日本語ページは日本語を大きく、英字を小さく添える（運営の決定）。英語ページは英語だけ。
   上のメニューに「トップ」は出さない（ロゴがトップへのリンク）。携帯のメニューには残す。 */
const NAV_ITEMS = [
  // [key, 日本語, 添える英字, 英語ページの言葉, ファイル]
  ['news', 'ニュース', 'NEWS', 'News', 'news.html'],
  ['festivals', 'フェス・レイヴ', 'FESTIVALS', 'Festivals', 'festivals.html'],
  ['artists', 'アーティスト', 'ARTISTS', 'Artists', 'artists.html'],
  ['venues', '会場', 'VENUES', 'Venues', 'venues.html'],
  ['tour', 'ツアー', 'TOUR', 'Tour', 'tour.html'],
  ['about', '私たちについて', 'ABOUT', 'About', 'about.html'],
];
/* ツアー（/tour.html）の項目をメニュー・携帯のメニュー・フッターに出すかの切替（運営の決定: 常に出す）。
   ページは tourPage() が tour.json から作る。 */
const SHOW_TOUR_NAV = true;   // 2026-12 ユニット6 でページを作ったので true。false にして作り直すと、メニュー・トップの枠・About のリンクからツアーが消える
function navItems() {
  return NAV_ITEMS.filter(([key]) => key !== 'tour' || SHOW_TOUR_NAV);
}

function menuOverlayHtml(lang, currentKey = '', altHref = null) {
  const en = lang === 'en';
  const prefix = en ? '/en' : '';
  const enNotes = { top: '', news: 'Stories', festivals: 'Index', artists: 'Database', venues: 'Clubs & sites', tour: '', about: '' };
  const labels = [['top', 'トップ', 'TOP', 'Top', 'index.html'], ...navItems()]
    .map(([key, ja, jaEn, enLabel, file]) => (en ? [key, enLabel, enNotes[key] || '', file] : [key, ja, jaEn, file]));
  const href = (file) => file === 'index.html' ? (en ? '/en/index.html' : '/') : navLink(lang, file);
  const labelClass = en ? 'nav-ov-label' : 'nav-ov-label nav-ov-label-ja';
  const items = labels.map(([key, label, note, file], i) => `    <a href="${href(file)}" class="nav-ov-item" style="animation-delay:${(0.06 + i * 0.06).toFixed(2)}s"${key === currentKey ? ' aria-current="page"' : ''}><span class="nav-ov-num">${String(i + 1).padStart(2, '0')}</span><span class="${labelClass}">${label}</span><span class="nav-ov-note">${note}</span></a>`).join('\n');
  const language = altHref
    ? (en
      ? `<a href="${altHref}" class="nav-ov-lang">JA</a><span class="nav-ov-lang-current" aria-current="true">EN</span>`
      : `<span class="nav-ov-lang-current" aria-current="true">JA</span><a href="${altHref}" class="nav-ov-lang">EN</a>`)
    : '';
  return `<div class="nav-overlay" role="dialog" aria-modal="true" aria-label="Menu">
  <div class="nav-ov-top"><a href="${href('index.html')}" class="nav-ov-logo" aria-label="TECHNO JAPAN"><img src="/images/logo-wordmark.png?v=1" alt="TECHNO JAPAN" width="158" height="13"></a><button class="nav-close" type="button" aria-label="${en ? 'Close menu' : 'メニューを閉じる'}"><svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M3 3l12 12M15 3L3 15"/></svg></button></div>
  <button class="nav-search-link" type="button"><svg class="nav-search-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="11" cy="11" r="7"></circle><path d="M20 20l-3.5-3.5"></path></svg><span>${en ? 'Festival, artist, venue, city…' : 'フェス、アーティスト、会場、都市…'}</span></button>
  <nav class="nav-ov-main" aria-label="Main">
${items}
  </nav>
  <div class="nav-ov-foot">
    <div class="nav-ov-sub"><a href="${prefix}/submit.html">${en ? 'Apply' : '掲載申請'}</a><a href="${prefix}/writers.html">${en ? 'Writer' : 'ライター募集'}</a><a href="${en ? '/en/favorites.html' : '/favorites.html'}">${en ? 'Favorites' : 'お気に入り'}</a></div>
    <div class="nav-ov-row">${altHref ? `<div class="nav-lang" role="group" aria-label="Language">${language}</div>` : ''}<div class="nav-ov-social"><a href="https://www.instagram.com/techno.japan_/" target="_blank" rel="noopener">Instagram</a><a href="https://www.threads.net/@techno.japan_" target="_blank" rel="noopener">Threads</a></div></div>
    <span class="nav-ov-tag">${en ? "Japan's Underground, Curated." : '日本のアンダーグラウンドを、キュレーションする。'}</span>
  </div>
</div>`;
}

/* 上のメニュー（<nav> の部分だけ）。携帯のメニューは menuOverlayHtml。
   enHubFromJa はこの関数の日本語版の文字列を英語版に差し替えるので、
   日英で行数を同じに保つこと（1項目1行）。 */
function navBarHtml(lang, altHref, currentKey = '') {
  const en = lang === 'en';
  // 言語トグル: 対になるページがある時だけ JA / EN を出す
  const toggle = altHref
    ? (lang === 'ja'
        ? `<span class="nav-lang"><span class="nav-lang-cur">JA</span><span class="nav-lang-sep">/</span><a href="${altHref}">EN</a></span>`
        : `<span class="nav-lang"><a href="${altHref}">JA</a><span class="nav-lang-sep">/</span><span class="nav-lang-cur">EN</span></span>`)
    : '';
  const items = navItems().map(([key, ja, jaEn, enLabel, file]) => {
    const current = key === currentKey ? ' aria-current="page"' : '';
    const label = en ? enLabel : `<span class="nav-ja">${ja}</span><span class="nav-en">${jaEn}</span>`;
    return `    <a href="${navLink(lang, file)}"${current}>${label}</a>`;
  }).join('\n');
  const searchLabel = en ? '<span>Search</span>' : '<span class="nav-gs-label"><span class="nav-ja">検索</span><span class="nav-en">SEARCH</span></span>';
  return `<nav>
  <a href="${navLink(lang, 'index.html')}" class="logo"><img src="/images/logo-wordmark.png?v=1" alt="TECHNO JAPAN" width="158" height="13" decoding="async"></a>
  <div class="nav-links">
${items}
    <button class="gs-trigger" type="button" aria-label="${en ? 'Search' : '検索'}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m21 21-4.35-4.35M11 19a8 8 0 1 1 0-16 8 8 0 0 1 0 16Z" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>${searchLabel}</button>
    ${toggle}
  </div>
  <button class="nav-hamburger" aria-label="${en ? 'Open menu' : 'メニューを開く'}"><span></span><span></span><span></span></button>
</nav>`;
}

function navHtml(lang, altHref, currentKey = '') {
  return `${navBarHtml(lang, altHref, currentKey)}
${menuOverlayHtml(lang, currentKey, altHref)}`;
}

function footerHtml(lang) {
  const submissionHref = lang === 'en' ? '/en/submit.html' : '/submit.html';
  const en = lang === 'en';
  const submissionLabel = en ? 'Apply' : '掲載申請';
  const favoritesHref = lang === 'en' ? '/en/favorites.html' : '/favorites.html';
  const preferredSourceLabel = lang === 'en'
    ? 'Add TECHNO JAPAN to favorites on Google'
    : 'Google で TECHNO JAPAN をお気に入りに追加';
  return `<!-- tj:footer:start -->
<footer>
  <div class="footer-top">
    <div class="footer-logo"><img src="/images/logo-wordmark.png?v=1" alt="TECHNO JAPAN" width="158" height="13" loading="lazy" decoding="async"></div>
    <div class="footer-link-group">
      <div class="footer-links">
${navItems().map(([, ja, , enLabel, file]) => `        <a href="${navLink(lang, file)}">${en ? enLabel : ja}</a>`).join('\n')}
        <a href="${submissionHref}">${submissionLabel}</a>
        <a href="${en ? '/en/writers.html' : '/writers.html'}">${en ? 'Writers' : 'ライター募集'}</a>
        <a href="${favoritesHref}">${en ? 'Favorites' : 'お気に入り'}</a>
${VISITING_JAPAN_STORIES > 0 ? `        <a href="${en ? '/en' : ''}/news.html?tag=${VISITING_JAPAN_TAG}">${en ? 'Visiting Japan' : '日本で遊ぶ'}</a>\n` : ''}      </div>
      <a class="preferred-source preferred-source-footer" href="${PREFERRED_SOURCE_URL}" target="_blank" rel="noopener">${preferredSourceLabel} ↗</a>
    </div>
    <span class="footer-social"><a href="https://www.instagram.com/techno.japan_/" target="_blank" rel="noopener">Instagram</a><a href="https://www.threads.net/@techno.japan_" target="_blank" rel="noopener">Threads</a></span>
  </div>
  <div class="footer-copy"><span>&copy; 2026 Techno Japan</span><span>Japan's Underground, Curated.</span></div>
</footer>
<!-- tj:footer:end -->`;
}

/* 手書きページも、生成詳細ページと同じ枠を使う。タグの対応する閉じタグを
   数えて範囲を求めるため、閉じタグの並びを境界にしない（AUDIT §9-16）。 */
function replaceElement(html, tag, startAt, replacement) {
  const open = new RegExp(`<${tag}\\b[^>]*>`, 'i');
  const close = new RegExp(`</${tag}>`, 'ig');
  const startMatch = open.exec(html.slice(startAt));
  if (!startMatch) return html;
  const start = startAt + startMatch.index;
  const bodyStart = start + startMatch[0].length;
  const token = new RegExp(`<${tag}\\b[^>]*>|</${tag}>`, 'ig');
  token.lastIndex = bodyStart;
  let depth = 1;
  let match;
  while ((match = token.exec(html))) {
    if (match[0][1] === '/') depth -= 1;
    else depth += 1;
    if (depth === 0) return html.slice(0, start) + replacement + html.slice(token.lastIndex);
  }
  throw new Error(`${tag} の対応する閉じタグが見つかりません`);
}

function normalizeStaticChrome(fileName, lang) {
  const file = path.join(LP_DIR, fileName);
  if (!fs.existsSync(file)) throw new Error(`${fileName}: 静的ページがありません`);
  const before = fs.readFileSync(file, 'utf8');
  const currentKey = ({ 'index.html': 'top', 'news.html': 'news', 'festivals.html': 'festivals', 'artists.html': 'artists', 'venues.html': 'venues', 'tour.html': 'tour', 'about.html': 'about', 'favorites.html': 'favorites' })[path.basename(fileName)] || '';
  const is404 = path.basename(fileName) === '404.html';
  const altHref = is404
    ? (lang === 'en' ? '/' : '/en/index.html')
    : (lang === 'en'
      ? (path.basename(fileName) === 'index.html' ? '/' : `/${path.basename(fileName)}`)
      : `/en/${path.basename(fileName)}`);
  let next = before;
  // 旧版が複数の overlay を持つ場合も、生成した1個だけを残す。
  let oldOverlay;
  while ((oldOverlay = next.search(/<div\b[^>]*class="nav-overlay"/i)) >= 0) {
    next = replaceElement(next, 'div', oldOverlay, '');
  }
  // 既存の手書き／前回の中間版が複数あっても、先に全 nav を除去して1個だけ挿入する。
  const firstNav = next.search(/<nav\b/i);
  if (firstNav < 0) throw new Error(`${fileName}: nav がありません`);
  const navPrefix = next.slice(0, firstNav);
  let navRest = next.slice(firstNav);
  while (/<nav\b/i.test(navRest)) navRest = replaceElement(navRest, 'nav', 0, '');
  next = navPrefix + navHtml(lang, altHref, currentKey) + navRest;
  // 目印だけを消すと、その行の改行が残って毎ビルド空行が増える。
  // 既存の累積分も含め、目印は行ごと除去して枠の前後を1改行に戻す。
  next = next.replace(/[ \t]*<!-- tj:footer:(?:start|end) -->[ \t]*(?:\r?\n|$)/g, '');
  next = next.replace(/(?:\r?\n[ \t]*){2,}(?=<footer\b)/g, '\n');
  const footer = footerHtml(lang);
  const footerStart = next.indexOf('<footer');
  next = footerStart < 0
    ? next.replace(/<\/body>/i, `${footer}\n</body>`)
    : replaceElement(next, 'footer', footerStart, footer);
  next = next.replace(/(<\/footer>)(?:\r?\n[ \t]*){2,}(?=<script\b)/g, '$1\n');
  next = next.replace(/href="(?:\.\/|\/)?common\.css\?v=\d+"/g, `href="/common.css?v=${COMMON_CSS_VERSION}"`)
    .replace(/(?:src|href)="(?:\.\/)?common\.js\?v=\d+"/g, (m) => m.replace(/"[^"/]*common\.js/, `"/common.js`).replace(/\?v=\d+/, `?v=${COMMON_JS_VERSION}`))
    .replace(/src="(?:\.\/|\/)?magazine\.js\?v=\d+"/g, `src="/magazine.js?v=${MAGAZINE_JS_VERSION}"`)
    .replace(/src="(?:\.\/|\/)?submit-form\.js\?v=\d+"/g, `src="/submit-form.js?v=${SUBMIT_FORM_VERSION}"`)
    .replace(/src="(?:\.\/|\/)?writer-form\.js\?v=\d+"/g, `src="/writer-form.js?v=${WRITER_FORM_VERSION}"`);
  next = next.replace(/((?:src|href)=")(?!\/|https?:|#|data:)([^"\s]+\.(?:js|css)(?:\?v=\d+)?)(")/g, '$1/$2$3');
  // 旧版の累積分も含め、手書きページの連続空行は最大2行に揃える。
  next = next.replace(/(?:\r?\n[ \t]*){3,}/g, '\n\n');
  const appleCapable = '<meta name="apple-mobile-web-app-capable" content="yes">';
  if (next.includes(appleCapable) && !next.includes('<meta name="mobile-web-app-capable" content="yes">')) {
    next = next.replace(appleCapable, `${appleCapable}\n<meta name="mobile-web-app-capable" content="yes">`);
  }
  if (next !== before) fs.writeFileSync(file, next);
  return next !== before;
}

const GA = `<script>
(function(){
  // ボット（headless / Lighthouse / 自動操作）は計測しない。
  // 2026-09-28 の GA4 では Direct 75%・Chrome の 90% が非エンゲージで、
  // 0秒滞在のページ8本が lighthouse.yml の URL と一致していた（自分たちの検査を利用者として数えていた）。
  if (location.hostname !== 'techno-japan.media') return;
  if (navigator.webdriver || /HeadlessChrome|Chrome-Lighthouse|Lighthouse|Speed Insights|PTST|GTmetrix|TJAudit/i.test(navigator.userAgent)) return;
  var s = document.createElement('script');
  s.async = true;
  s.src = 'https://www.googletagmanager.com/gtag/js?id=G-4MHCNR7D26';
  document.head.appendChild(s);
  window.dataLayer = window.dataLayer || [];
  window.gtag = function(){ dataLayer.push(arguments); };
  gtag('js', new Date());
  gtag('config', 'G-4MHCNR7D26');
})();
</script>`;

const VENUE_GALLERY_SCRIPT = `
<script>
(function() {
  'use strict';
  var gallery = document.querySelector('.venue-gallery-spread');
  var dots = document.querySelectorAll('.venue-gallery-dots span');
  if (!gallery || !dots.length) return;
  function update() {
    var width = gallery.clientWidth;
    if (!width) return;
    var index = Math.max(0, Math.min(dots.length - 1, Math.round(gallery.scrollLeft / width)));
    dots.forEach(function(dot, i) { dot.classList.toggle('on', i === index); });
  }
  gallery.addEventListener('scroll', update, { passive: true });
  update();
}());
</script>`;

const STATIC_GA = `<!-- Google Analytics 4 -->
<script>
(function(){
  // ボット（headless / Lighthouse / 自動操作）は計測しない。
  if (location.hostname !== 'techno-japan.media') return;
  if (navigator.webdriver || /HeadlessChrome|Chrome-Lighthouse|Lighthouse|Speed Insights|PTST|GTmetrix|TJAudit/i.test(navigator.userAgent)) return;
  var s = document.createElement('script');
  s.async = true;
  s.src = 'https://www.googletagmanager.com/gtag/js?id=G-4MHCNR7D26';
  document.head.appendChild(s);
  window.dataLayer = window.dataLayer || [];
  window.gtag = function(){ dataLayer.push(arguments); };
  gtag('js', new Date());
  gtag('config', 'G-4MHCNR7D26');
})();
</script>`;



/* ogTitle・ogDesc: SNS の札だけ題と説明を変える時（ツアー。運営が決めた文）。gaInHead: 一覧と同じく GA を head に置く
   （ツアー。check_hub_head.py が head の GA を見る）。csp: ページだけ送り先を足す時（ツアーの予約リクエスト）。
   descMax: 説明を切る長さを変える時（ツアーの英語。運営が決めた 156 字の文を途中で切らない）。 */
function page({ title, desc, canonical, image, ogType = 'article', jsonLd, body, lang = 'ja', altHref = null, currentKey = '', extraScripts = '', extraStyles = '', backgroundLayer = false, robots = 'max-image-preview:large', ogTitle = null, ogDesc = null, gaInHead = false, csp = CSP, descMax = null }) {
  /* 検索結果に出る長さは言語で違う。日本語は全角のため PC で約120字、
     英語は約155字で切られる。160 固定だと日本語の135ページが途中で切れていた
     （2026-09-15 実測: JA 275件中120字超が135件）。 */
  const d = truncate(desc || '', descMax || (lang === 'en' ? 155 : 120));
  const socialTitle = ogTitle || title;
  const socialDesc = ogDesc ? truncate(ogDesc, lang === 'en' ? 155 : 120) : d;
  // hreflang: JA/EN 両方が存在するページだけ相互宣言する
  const abs = (path) => `${BASE}${path}`;
  const hreflang = altHref
    ? (lang === 'ja'
        ? `<link rel="alternate" hreflang="ja" href="${esc(canonical)}">\n<link rel="alternate" hreflang="en" href="${esc(abs(altHref))}">\n<link rel="alternate" hreflang="x-default" href="${esc(abs(altHref))}">`
        : `<link rel="alternate" hreflang="en" href="${esc(canonical)}">\n<link rel="alternate" hreflang="ja" href="${esc(abs(altHref))}">\n<link rel="alternate" hreflang="x-default" href="${esc(canonical)}">`)
    : '';
  const imagePath = String(image || '').replace(/^https?:\/\/[^/]+\//, '').split(/[?#]/)[0].replace(/^\/+/, '');
  const ogImageSize = imagePath === 'images/og-default.png'
    ? [1200, 630]
    : IMAGE_DIMENSIONS[imagePath];
  const ogImageDimensions = ogImageSize
    ? `\n<meta property="og:image:width" content="${ogImageSize[0]}">\n<meta property="og:image:height" content="${ogImageSize[1]}">`
    : '';
  /* 中身は <main id="main-content"> で囲む（SEO A11・2026-12 読みやすさ改修 ユニット3）。
     common.css の「body > main」は前から重ねの指定に入っている。手書きの一覧と同じ id。 */
  return `<!DOCTYPE html>
<html lang="${lang}">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta http-equiv="X-Content-Type-Options" content="nosniff">
<meta name="referrer" content="strict-origin-when-cross-origin">
<meta http-equiv="Permissions-Policy" content="${PERMISSIONS_POLICY}">
${FAVICON_TAGS}

<title>${esc(title)}</title>
<meta name="description" content="${esc(d)}">
<meta name="robots" content="${robots}"${robots === 'noindex,follow' ? ' data-tj-thin="artist"' : ''}>
<link rel="canonical" href="${esc(canonical)}">
${hreflang}
<link rel="manifest" href="/manifest.json">
<meta name="theme-color" content="#080808">

<meta property="og:title" content="${esc(socialTitle)}">
<meta property="og:description" content="${esc(socialDesc)}">
<meta property="og:image" content="${esc(image)}">
${ogImageDimensions}
<meta property="og:url" content="${esc(canonical)}">
<meta property="og:type" content="${ogType}">
<meta property="og:site_name" content="TECHNO JAPAN">
<meta property="og:locale" content="${lang === 'ja' ? 'ja_JP' : 'en_US'}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(socialTitle)}">
<meta name="twitter:description" content="${esc(socialDesc)}">
<meta name="twitter:image" content="${esc(image)}">

${FONT_HEAD}
<link rel="stylesheet" href="/common.css?v=${COMMON_CSS_VERSION}">
<link rel="stylesheet" href="/detail.css?v=${DETAIL_CSS_VERSION}">${extraStyles ? '\n' + extraStyles : ''}
<script type="application/ld+json">${JSON.stringify(jsonLd)}</script>${gaInHead ? '\n' + GA : ''}
</head>
<body>
${backgroundLayer ? '<div class="tj-bg" aria-hidden="true"><div class="tj-scan"></div></div>\n' : ''}${navHtml(lang, altHref, currentKey)}
<main id="main-content">
${body}
</main>
${footerHtml(lang)}
${gaInHead ? '' : GA + '\n'}<script src="/common.js?v=${COMMON_JS_VERSION}" defer></script>
<script src="/search.js?v=${SEARCH_JS_VERSION}" defer data-hub-src="/data-hub.js?v=${DATA_HUB_VERSION}"></script>${extraScripts}${DETAIL_SCRIPT}
</body>
</html>
`;
}

/* ---------- ツアーのページ（TOKYO PARTY TOUR。2026-12 読みやすさ改修 ユニット6） ----------
   /tour.html と /en/tour.html を LP/data/tour.json（手で書く1枚）から作る。文は運営が決めた
   ツアーの文だけ。英語が主のページなので、日本語から置換で作らず、区画ごとに日英の文を持つ。
   ⚠ ビルドの時刻で中身を変えない（GitHub の自動検査は、今の時刻で作り直した結果とコミット済みの
     生成ページの一致を見る）。過ぎた日程を隠すのと「日程0件」の文は、ページのスクリプト（tour.js）が
     日本時間の今日で出し分ける。トップの枠の「次の日程」も同じ（top-phase2.js）。
   栓: sales_open が true で、送り先（Google フォームの formResponse）と10問の entry.数字 が全部ある時だけ
   受付を出す。それ以外（tour.json が読めない・壊れている時も）は「受付は準備中」（状態 A）。
   ただし金曜と土曜以外の日付・知らない案内役・知らない状態はビルドを止める（間違った日を出さない）。 */
const TOUR_CSP = CSP.replace("connect-src 'self'", "connect-src 'self' https://docs.google.com");
const TOUR_FORM_FIELDS = ['name', 'email', 'whatsapp', 'people', 'date', 'instagram', 'notes', 'agreement', 'source', 'page_lang'];
const TOUR_STATUSES = new Set(['open', 'few', 'full', 'cancelled']);
/* tour.json が読めない時の案内役（名前の表記は About の編集長の定数と同じ）。 */
const TOUR_FALLBACK_GUIDES = {
  shibata: { name_en: EDITOR_IN_CHIEF.en, name_ja: EDITOR_IN_CHIEF.ja, role_en: `${EDITOR_IN_CHIEF.titleEn}, Techno Japan`, role_ja: `TECHNO JAPAN ${EDITOR_IN_CHIEF.titleJa}`, confirmed: false },
  joma: { name_en: 'JOMA', name_ja: 'JOMA', role_en: 'Guide', role_ja: '案内役', confirmed: false },
};

function tourWeekday(date) {
  const [y, m, d] = date.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return -1;
  return t.getUTCDay();
}

/* tour.json を読む。壊れている時は準備中のまま出す（止めない）。中身の間違いは止める。 */
function normalizeTour(raw) {
  const str = (v) => String(v ?? '').trim();
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const guidesSrc = src.guides && typeof src.guides === 'object' && Object.keys(src.guides).length ? src.guides : TOUR_FALLBACK_GUIDES;
  const guides = Object.entries(guidesSrc).map(([key, g]) => ({
    key,
    nameEn: str(g?.name_en) || str(g?.name_ja),
    nameJa: str(g?.name_ja) || str(g?.name_en),
    roleEn: str(g?.role_en),
    roleJa: str(g?.role_ja),
    confirmed: g?.confirmed === true,
    bioEn: str(g?.bio_en),
    bioJa: str(g?.bio_ja),
    photo: str(g?.photo),
    instagram: str(g?.instagram),
  })).filter((g) => g.nameEn || g.nameJa);
  const guideKeys = new Set(guides.map((g) => g.key));
  const meetTime = /^\d{2}:\d{2}$/.test(str(src.meet_time)) ? str(src.meet_time) : '22:00';
  const meetAreaEn = str(src.meet_area_en) || 'Shibuya area';
  const meetAreaJa = str(src.meet_area_ja) || '渋谷エリア';
  const seen = new Set();
  const dates = (Array.isArray(src.dates) ? src.dates : []).map((d) => {
    const date = str(d?.date);
    if (!ISO_DATE.test(date)) throw new Error(`tour.json: 日付の形が違います "${date}"（YYYY-MM-DD）`);
    const day = tourWeekday(date);
    if (day < 0) throw new Error(`tour.json: 存在しない日付です "${date}"`);
    if (day !== 5 && day !== 6) throw new Error(`tour.json: ${date} は金曜でも土曜でもありません（ツアーは金曜と土曜だけ）`);
    if (seen.has(date)) throw new Error(`tour.json: 日付が重なっています "${date}"`);
    seen.add(date);
    const status = str(d?.status) || 'open';
    if (!TOUR_STATUSES.has(status)) throw new Error(`tour.json: ${date} の status "${status}" は open / few / full / cancelled のどれでもありません`);
    const dateGuides = (Array.isArray(d?.guides) ? d.guides : []).map(str).filter(Boolean);
    for (const key of dateGuides) if (!guideKeys.has(key)) throw new Error(`tour.json: ${date} の案内役 "${key}" が guides にありません`);
    const spotsLeft = Number.isInteger(d?.spots_left) && d.spots_left >= 0 ? d.spots_left : null;
    return {
      date,
      weekday: day,
      meetTime: /^\d{2}:\d{2}$/.test(str(d?.meet_time)) ? str(d.meet_time) : meetTime,
      meetAreaEn: str(d?.meet_area_en) || meetAreaEn,
      meetAreaJa: str(d?.meet_area_ja) || meetAreaJa,
      guides: dateGuides,
      // 主催者の OK が出たパーティだけ（運営の決定）
      parties: (Array.isArray(d?.parties) ? d.parties : []).filter((p) => p && p.organiser_ok === true && str(p.name)).map((p) => ({
        name: str(p.name), venueEn: str(p.venue_en) || str(p.venue_ja), venueJa: str(p.venue_ja) || str(p.venue_en), venuePage: str(p.venue_page),
      })),
      partiesPending: (Array.isArray(d?.parties) ? d.parties : []).some((p) => !p || p.organiser_ok !== true),
      // 「残りわずか」は残りの数が入っている時だけ（煽りに見せない。運営の決定）
      status: status === 'few' && spotsLeft === null ? 'open' : status,
    };
  }).sort((a, b) => a.date.localeCompare(b.date));
  const entries = src.form_entries && typeof src.form_entries === 'object' ? src.form_entries : {};
  const formAction = str(src.form_action);
  const formReady = /^https:\/\/docs\.google\.com\/forms\/d\/e\/[A-Za-z0-9_-]+\/formResponse$/.test(formAction)
    && TOUR_FORM_FIELDS.every((field) => /^entry\.\d+$/.test(str(entries[field])));
  const open = src.sales_open === true && formReady;
  const bookable = dates.filter((d) => d.status === 'open' || d.status === 'few');
  return {
    state: !open ? 'A' : (bookable.length ? 'C' : 'B'),
    formAction: open ? formAction : '',
    formViewUrl: /^https:\/\/docs\.google\.com\/forms\//.test(str(src.form_view_url)) ? str(src.form_view_url) : '',
    entries: open ? Object.fromEntries(TOUR_FORM_FIELDS.map((field) => [field, str(entries[field])])) : {},
    price: Number.isFinite(Number(src.price_usd)) && Number(src.price_usd) > 0 ? Number(src.price_usd) : 80,
    minGuests: Number.isInteger(src.min_guests) ? src.min_guests : 3,
    maxGuests: Number.isInteger(src.max_guests) ? src.max_guests : 10,
    meetTime, meetAreaEn, meetAreaJa,
    firstToursEn: raw ? str(src.first_tours_en) : 'late January 2027',
    firstToursJa: raw ? str(src.first_tours_ja) : '2027年1月後半',
    guides,
    dates,
  };
}

function loadTour(file = TOUR_PATH) {
  let raw = null;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    console.warn(`⚠️ tour.json を読めません（${error.message}）。ツアーは「受付は準備中」で出します。`);
  }
  return normalizeTour(raw);
}

const TOUR_DAYS_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const TOUR_DAYS_JA = ['日', '月', '火', '水', '木', '金', '土'];
const TOUR_MONTHS_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function tourDateLabel(date, lang) {
  const [y, m, d] = date.split('-').map(Number);
  const w = tourWeekday(date);
  return lang === 'en' ? `${TOUR_DAYS_EN[w]} ${d} ${TOUR_MONTHS_EN[m - 1]} ${y}` : `${y}年${m}月${d}日（${TOUR_DAYS_JA[w]}）`;
}
function tourTimeLabel(hhmm, lang) {
  const [h, min] = hhmm.split(':').map(Number);
  if (lang === 'en') {
    const h12 = h % 12 === 0 ? 12 : h % 12;
    return `around ${h12}${min ? `:${String(min).padStart(2, '0')}` : ''}${h < 12 ? 'am' : 'pm'}`;
  }
  return `${h}時${min ? `${min}分` : ''}ごろ`;
}

function tourHeading(id, ja, small, en, lang) {
  const inner = lang === 'en' ? esc(en) : `<span class="sec-ja">${esc(ja)}</span> <span class="sec-en">${esc(small)}</span>`;
  return `<h2 class="tour-h2" id="${id}">${inner}</h2>`;
}

/* 区画は運営が決めた10個。文も運営が決めた物。 */
function tourPage(lang, tour) {
  const en = lang === 'en';
  const L = (ja, enText) => (en ? enText : ja);
  const canonical = `${BASE}${en ? '/en' : ''}/tour.html`;
  const altHref = en ? '/tour.html' : '/en/tour.html';
  const prefix = en ? '/en' : '';
  const instagram = '<a href="https://www.instagram.com/techno.japan_/" target="_blank" rel="noopener">@techno.japan_</a>';
  const price = `US$${tour.price}`;
  const meet = en ? `${tour.meetAreaEn}, ${tourTimeLabel(tour.meetTime, 'en')}` : `${tour.meetAreaJa}、${tourTimeLabel(tour.meetTime, 'ja')}`;
  const firstTours = en ? tour.firstToursEn : tour.firstToursJa;
  const guideByKey = new Map(tour.guides.map((g) => [g.key, g]));
  const guideName = (g) => (en ? g.nameEn : g.nameJa);

  // 区画1 はじめの画面
  const facts = [
    [L('参加費', 'Price'), L(`1人 ${price}。各店の入場料は別。`, `${price} per person. Club entry not included.`)],
    [L('含む物', 'Includes'), L('案内とゲスト枠の手配', 'Your guide and guest list arrangements')],
    [L('開催', 'Nights'), firstTours ? L(`金曜と土曜。${firstTours}から`, `Fridays and Saturdays, from ${firstTours}`) : L('金曜と土曜', 'Fridays and Saturdays')],
    [L('集合', 'Meet'), meet],
    [L('人数', 'Group'), L(`${tour.minGuests}人から${tour.maxGuests}人まで`, `${tour.minGuests} to ${tour.maxGuests} people`)],
    [L('年齢', 'Age'), L('20歳以上。写真付きの身分証が要ります。海外から来る方はパスポートです', '20+. Bring photo ID. Visitors to Japan need a passport.')],
    [L('言葉', 'Language'), L('英語が基本です', 'Mainly English')],
  ];
  const primaryB = L('次の日程を知らせてもらう', 'Get the next dates');
  const primary = tour.state === 'A'
    ? `<span class="tour-btn tour-btn-primary is-disabled" aria-disabled="true" data-tour-cta>${L('受付は準備中です', 'Requests open soon')}</span>`
    : `<a class="tour-btn tour-btn-primary" href="#request" data-tour-cta data-tour-cta-b="${esc(primaryB)}">${tour.state === 'C' ? L('予約をリクエストする', 'Request a spot') : primaryB}</a>`;
  const hero = `<header class="tour-hero">
    <p class="tour-kicker">TECHNO JAPAN PRESENTS</p>
    <h1 class="tour-title">${en ? 'Tokyo Party Tour' : 'TOKYO PARTY TOUR<span class="tour-title-ja">東京のパーティを回るツアー</span>'}</h1>
    <p class="tour-lead">${L('TECHNO JAPAN の案内役と少人数で、東京のテクノとハウスのパーティを2〜3軒回る夜。', 'Spend the night at two or three techno and house parties in Tokyo with a small group and a Techno Japan guide.')}</p>
    <dl class="tour-facts">
${facts.map(([k, v]) => `      <div class="tour-fact"><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('\n')}
    </dl>
    <div class="tour-cta">${primary}<a class="tour-btn tour-btn-ghost" href="#dates">${L('日程を見る', 'See dates')}</a></div>
    <p class="tour-cta-note">${L('リクエストは無料です。参加できる時は、支払いのリンクをメールで送ります。支払いが済んだら予約確定です。', "There's no charge to request a spot. If we can offer you one, we'll email you a payment link. Your booking is confirmed once you pay.")}</p>
  </header>`;

  // 区画2 日程（札は全部書き出し、過ぎた日は tour.js が隠す）
  const statusLabel = { open: L('受付中', 'Open'), few: L('残りわずか', 'A few spots left'), full: L('満員', 'Full'), cancelled: L('中止', 'Cancelled') };
  const pendingParties = L('パーティと入場料は開催の4日前までにお知らせします', 'Parties and entry fees shared at least four days before the tour');
  const morePending = L('ほかは開催の4日前までにお知らせします', 'More shared at least four days before the tour');
  const venueHref = (p) => (/^\/venues\/[a-z0-9-]+\.html$/.test(p.venuePage) && fs.existsSync(path.join(LP_DIR, p.venuePage)) ? `${prefix}${p.venuePage}` : '');
  const partyHtml = (p) => {
    const venue = en ? p.venueEn : p.venueJa;
    const href = venueHref(p);
    const venueText = venue ? (href ? `<a href="${href}">${esc(venue)}</a>` : esc(venue)) : '';
    if (!venueText) return esc(p.name);
    return en ? `${esc(p.name)} at ${venueText}` : `${esc(p.name)}（${venueText}）`;
  };
  const cards = tour.dates.map((d) => {
    const guides = d.guides.map((key) => guideByKey.get(key)).filter(Boolean).map(guideName);
    const parties = d.parties.length
      ? `${d.parties.map(partyHtml).join(en ? '; ' : '、')}${d.partiesPending ? `<br><span class="tour-date-more">${esc(morePending)}</span>` : ''}`
      : esc(pendingParties);
    const bookable = d.status === 'open' || d.status === 'few';
    const rows = [
      [L('集合', 'Meet'), esc(en ? `${d.meetAreaEn}, ${tourTimeLabel(d.meetTime, 'en')}` : `${d.meetAreaJa}、${tourTimeLabel(d.meetTime, 'ja')}`)],
      ...(guides.length ? [[L('案内役', 'Guide'), esc(guides.join(en ? ' and ' : '、'))]] : []),
      [L('パーティ', 'Parties'), parties],
    ];
    return `      <li class="tour-date is-${d.status}" data-date="${d.date}">
        <p class="tour-date-day"><time datetime="${d.date}">${esc(tourDateLabel(d.date, lang))}</time></p>
        <dl class="tour-date-rows">${rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${v}</dd></div>`).join('')}</dl>
        <p class="tour-date-status"><span class="tour-dot" aria-hidden="true"></span>${esc(statusLabel[d.status])}</p>${bookable && tour.state === 'C' ? `\n        <a class="tour-date-btn" href="#request" data-tour-date="${d.date}">${L('この日をリクエストする', 'Request this date')}</a>` : ''}
      </li>`;
  }).join('\n');
  // 日程が0件（全部過ぎた時も）の文。受付中なら状態 B の文、準備中なら最初の開催の知らせ。
  const emptyText = tour.state === 'A'
    ? `${firstTours ? L(`最初のツアーは${firstTours}からです。`, `The first tours run from ${firstTours}.`) : ''}${L(`日程が出たら Instagram の ${instagram} で知らせます。`, ` Follow ${instagram} on Instagram to hear when dates go up.`)}`.trim()
    : (firstTours
      ? L(`最初のツアーは${firstTours}からです。メールアドレスを残してもらえれば、日程が出た時に知らせます。`, `The first tours run from ${firstTours}. Leave your email and we'll tell you when dates go up.`)
      : L('いま受付中の日程はありません。メールアドレスを残してもらえれば、次の日程が出た時に知らせます。', "No dates are open right now. Leave your email and we'll tell you when the next ones go up."));
  const datesSection = `<section class="tour-section" aria-labelledby="dates">
    ${tourHeading('dates', '日程', 'DATES', 'Dates', lang)}
    <p class="tour-prose">${L('開催は金曜と土曜です。パーティの名前は、主催者の OK が出たものだけここに載せます。開催の4日前までに、回るパーティの名前と、それぞれの入場料をお知らせします。', "Tours run on Fridays and Saturdays. A party is named here only once its organiser has said OK. At least four days before the tour, we'll tell you which parties we're going to and what entry costs at each.")}</p>
    <ol class="tour-dates" data-tour-dates${tour.dates.length ? '' : ' hidden'}>
${cards}
    </ol>
    <p class="tour-dates-empty" data-tour-empty${tour.dates.length ? ' hidden' : ''}>${emptyText}</p>
  </section>`;

  // 区画3 一晩の流れ
  const nightSteps = en
    ? [`We meet ${tourTimeLabel(tour.meetTime, 'en')} in the ${esc(tour.meetAreaEn)}. You get the exact spot after your booking is confirmed.`, 'Your guide walks you through the plan and the house rules.', 'We go to two or three parties, on foot or by taxi.', 'The tour ends at the last venue. You can stay on or head home from there.']
    : [`${tourTimeLabel(tour.meetTime, 'ja')}、${esc(tour.meetAreaJa)}に集合。詳しい場所は、予約が確定した後に知らせます。`, '案内役が、その夜の流れと決まりを説明します。', 'パーティを2〜3軒回ります。移動は歩きかタクシーです。', '最後の店で解散。残るのも帰るのも自由です。'];
  const nightSection = `<section class="tour-section" aria-labelledby="night">
    ${tourHeading('night', '一晩の流れ', 'THE NIGHT', 'How the night goes', lang)}
    <ol class="tour-steps">${nightSteps.map((t) => `<li>${t}</li>`).join('')}</ol>
    <p class="tour-prose">${L('回る店は、その週のパーティで毎回変わります。', "Where we go depends on what's on that week.")}</p>
  </section>`;

  // 区画4 含む物・含まない物
  const included = en ? ['A guide for the night', 'Guest list arrangements at each party'] : ['その夜の案内', '各パーティのゲスト枠の手配'];
  const excluded = en ? ['Club entry', 'Drinks', 'Taxi fares', 'Travel to Tokyo and accommodation'] : ['各店の入場料', '飲み物', 'タクシー代', '東京までの交通と宿'];
  const includedSection = `<section class="tour-section" aria-labelledby="included">
    ${tourHeading('included', '参加費に含む物', "WHAT'S INCLUDED", `What ${price} covers`, lang)}
    <div class="tour-incl">
      <div class="tour-incl-col"><h3>${L('含む物', 'Included')}</h3><ul>${included.map((t) => `<li>${t}</li>`).join('')}</ul></div>
      <div class="tour-incl-col is-out"><h3>${L('含まない物', 'Not included')}</h3><ul>${excluded.map((t) => `<li>${t}</li>`).join('')}</ul></div>
    </div>
    <p class="tour-prose">${L('参加費は、案内とゲスト枠の手配の代金です。各店の入場料は別です。ゲスト枠での入場は、パーティによって無料のことも割引のこともあります。開催の4日前までに、回るパーティの名前と、それぞれの入場料をお知らせします。入場料がある時は、各店の入口で払ってください。', `The ${price} covers your guide and guest list arrangements. Club entry is separate. Depending on the party, guest list entry may be free or discounted. At least four days before the tour, we'll tell you which parties we're going to and what entry costs at each. If there's a fee, you pay it at the door.`)}</p>
    <p class="tour-prose">${L('タクシーに乗る時は、同じ車に乗った人で割り勘にして、運転手に直接払います。', 'When we take a taxi, the people in each car split the fare and pay the driver.')}</p>
  </section>`;

  // 区画5 案内役（紹介文と写真は本人が確かめた物だけ。それまでは準備中。写真の枠は作らない）
  const guideCards = tour.guides.map((g) => {
    const bio = g.confirmed ? (en ? g.bioEn : g.bioJa) : '';
    const photo = g.confirmed && /^images\/[A-Za-z0-9._/-]+\.(?:webp|jpe?g|png)$/.test(g.photo) && fs.existsSync(path.join(LP_DIR, g.photo)) ? g.photo : '';
    const ig = g.confirmed && /^https:\/\/www\.instagram\.com\/[A-Za-z0-9._]+\/?$/.test(g.instagram) ? g.instagram : '';
    return `      <li class="tour-guide${photo ? ' has-photo' : ''}">${photo ? `<img src="/${photo}" alt="${esc(guideName(g))}" loading="lazy" decoding="async" width="160" height="200">` : ''}<div>
        <p class="tour-guide-name">${esc(guideName(g))}</p>
        <p class="tour-guide-role">${esc(en ? g.roleEn : g.roleJa)}</p>
        <p class="tour-guide-bio">${bio ? esc(bio) : L('紹介は準備中です。', 'Profile coming soon.')}</p>${ig ? `\n        <p class="tour-guide-link"><a href="${esc(ig)}" target="_blank" rel="noopener">Instagram</a></p>` : ''}
      </div></li>`;
  }).join('\n');
  const guidesSection = `<section class="tour-section" aria-labelledby="guides">
    ${tourHeading('guides', '案内役', 'GUIDES', 'Your guides', lang)}
    <p class="tour-prose">${L('その日の案内役は、日程の欄に載せます。', "You'll find your guide's name next to each date.")}</p>
    <ul class="tour-guides">
${guideCards}
    </ul>
  </section>`;

  // 区画6 参加の条件（「これらの決まり」は薬物とナンパ等の2行の後に置く。並びを変えない）
  const rules = en
    ? ["You must be 20 or older to join. If you're visiting Japan, bring your passport. All guests need photo ID. Venues may ask for it at the door.", "If a venue turns you away because you don't have photo ID, we can't give you a refund.", "No illegal drugs. Don't bring them and don't use them on the tour.", 'No hitting on people, harassment, disruptive behaviour, or photos and videos on the dancefloor.', "If you break these rules, your tour ends immediately and you won't get a refund.", "Sending a request doesn't guarantee a spot. We'll let you know by email whether we can take your booking."]
    : ['20歳以上の方に限ります。海外から来る方はパスポートを持ってきてください。写真付きの身分証は全員に必要です。店の入口で見せることがあります。', '身分証が無くて店に入れなかった時も、返金はできません。', '違法な薬物は一切認めません。持ち込みも使用もお断りします。', 'ナンパ、嫌がらせ、迷惑行為、フロアでの写真と動画の撮影はお断りします。', 'これらの決まりに反した時は、その場で参加を終わりにします。返金はしません。', 'リクエストを送っても、参加が決まるわけではありません。受けられるかどうかは、メールでお知らせします。'];
  const rulesSection = `<section class="tour-section" aria-labelledby="rules">
    ${tourHeading('rules', '参加の条件', 'HOUSE RULES', 'Before you book', lang)}
    <ul class="tour-rules">${rules.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>
  </section>`;

  // 区画7 申し込みの流れ＋フォーム（状態 A はフォームの代わりに準備中の文）
  const bookSteps = en
    ? ["Send a request. It's free.", "We'll email you to let you know if we can offer you a spot.", "We send a payment link. Your booking is confirmed once you've paid.", "We'll invite you to a WhatsApp group for your tour date. The meeting spot and the parties are posted there. If you'd rather not use WhatsApp, tell us in your request and we'll send everything by email.", 'On the night, bring your photo ID, plus cash or a card for entry and drinks.']
    : ['リクエストを送る。無料です。', '参加できるかを、メールで返事します。', '支払いのリンクを送ります。支払いが済んだら予約確定です。', 'その日の WhatsApp グループに招待します。集合場所とパーティはそこで知らせます。WhatsApp を使わない方は、リクエストの時に書いてもらえれば、メールで案内します。', '当日は、写真付きの身分証と、入場料と飲み物のための現金かカードを持ってきてください。'];
  const pending = `${L('受付は準備中です。', 'Requests open soon.')}${firstTours ? L(`最初のツアーは${firstTours}からです。`, ` The first tours run from ${firstTours}.`) : ''}${L(`日程が出たら Instagram の ${instagram} で知らせます。`, ` Follow ${instagram} on Instagram to hear when dates go up.`)}`;
  const nextDatesLabel = L('次の日程を知らせてほしい', 'Tell me about the next dates');
  const field = (key, labelHtml, control, note = '') => `      <div class="tour-field" data-field="${key}">
        ${labelHtml}
        ${control}${note ? `\n        <p class="tour-field-note">${note}</p>` : ''}
        <p class="tour-field-error" hidden></p>
      </div>`;
  const entry = (key) => esc(tour.entries[key] || '');
  const optional = L('（任意）', ' (optional)');
  const dateOptions = tour.dates.filter((d) => d.status === 'open' || d.status === 'few').map((d) => {
    const value = `${d.date} (${TOUR_DAYS_EN[d.weekday]})`;
    return `<label class="tour-choice" data-date="${d.date}"><input type="radio" name="${entry('date')}" value="${esc(value)}" data-date="${d.date}"> <span>${esc(tourDateLabel(d.date, lang))}</span></label>`;
  }).join('');
  const form = tour.state === 'A' ? '' : `
    <form class="tour-form" id="tour-form" novalidate data-action="${esc(tour.formAction)}">
${field('name', `<label for="tour-name">${L('お名前', 'Name')}</label>`, `<input id="tour-name" type="text" name="${entry('name')}" autocomplete="name" required>`)}
${field('email', `<label for="tour-email">${L('メールアドレス', 'Email')}</label>`, `<input id="tour-email" type="email" name="${entry('email')}" autocomplete="email" required>`)}
${field('whatsapp', `<label for="tour-whatsapp">${L('WhatsApp の番号', 'WhatsApp number')}${optional}</label>`, `<input id="tour-whatsapp" type="tel" name="${entry('whatsapp')}" autocomplete="tel">`, L('その日のグループに招待するためだけに使います。', 'Only used to invite you to the group chat for your tour date.'))}
${field('people', `<label for="tour-people">${L('人数', 'Number of people')}</label>`, `<select id="tour-people" name="${entry('people')}" required><option value="">-</option>${Array.from({ length: tour.maxGuests }, (_, i) => `<option value="${i + 1}">${i + 1}</option>`).join('')}</select>`)}
${field('date', `<p class="tour-field-label" id="tour-date-label">${L('希望日', 'Preferred date')}</p>`, `<div class="tour-choices" role="radiogroup" aria-labelledby="tour-date-label">${dateOptions}<label class="tour-choice"><input type="radio" name="${entry('date')}" value="next dates" data-next${dateOptions ? '' : ' checked'}> <span>${esc(nextDatesLabel)}</span></label></div>`)}
${field('instagram', `<label for="tour-instagram">Instagram${optional}</label>`, `<input id="tour-instagram" type="text" name="${entry('instagram')}" autocomplete="off">`)}
${field('notes', `<label for="tour-notes">${L('ほかに伝えたい事', 'Anything we should know?')}${optional}</label>`, `<textarea id="tour-notes" name="${entry('notes')}" rows="4"></textarea>`)}
${field('agreement', '', `<label class="tour-choice tour-agree"><input type="checkbox" name="${entry('agreement')}" value="${en ? 'Agreed' : '同意'}" required> <span>${L('20歳以上で、写真付きの身分証を持参し、参加の条件とキャンセルの決まりに同意します。', "I'm 20 or older, I'll bring photo ID, and I agree to the house rules and the cancellation policy.")}</span></label>`)}
      <input type="hidden" name="${entry('source')}" value="direct" data-tour-source>
      <input type="hidden" name="${entry('page_lang')}" value="${lang}">
      <div class="tour-hp" aria-hidden="true"><label>Website <input type="text" name="website" tabindex="-1" autocomplete="off"></label></div>
      <p class="tour-privacy">${L('いただいた情報は、リクエストへの返事とツアーの運営にだけ使います。', 'We use these details only to reply to your request and to run your tour.')}</p>
      <button class="tour-btn tour-btn-primary" type="submit" id="tour-submit">${L('リクエストを送る', 'Send request')}</button>
    </form>
    <p class="tour-form-done" id="tour-form-done" role="status" hidden>${L('リクエストを受け付けました。メールで返事をします。届かない時は迷惑メールのフォルダも見てください。', "Request received. We'll reply by email. If nothing arrives, check your spam folder.")}</p>
    <p class="tour-form-error" id="tour-form-error" role="alert" hidden>${L('送信できませんでした。入力した内容は残っています。', "That didn't go through. Your answers are still here.")}${tour.formViewUrl ? L(`<a href="${esc(tour.formViewUrl)}" target="_blank" rel="noopener">こちらのフォーム</a>からも送れます。`, ` You can also send them through <a href="${esc(tour.formViewUrl)}" target="_blank" rel="noopener">this form</a>.`) : ''}</p>`;
  const bookSection = `<section class="tour-section" aria-labelledby="book">
    ${tourHeading('book', '申し込みの流れ', 'HOW TO BOOK', 'How to book', lang)}
    <ol class="tour-steps">${bookSteps.map((t) => `<li>${esc(t)}</li>`).join('')}</ol>
    <div class="tour-request" id="request">${tour.state === 'A' ? `\n    <p class="tour-pending">${pending}</p>` : form}
    </div>
  </section>`;

  // 区画8 キャンセル
  const cancels = en
    ? ['Cancel at least 72 hours before the meeting time for a full refund.', "If you cancel less than 72 hours before the meeting time, you won't get a refund.", "We need at least three guests to run the tour. If fewer than three people book, we'll let you know by the day before the tour and give you a full refund.", "If we cancel the tour for any other reason, you'll also get a full refund.", "If your tour ends early because you break the house rules, you won't get a refund.", "Late requests: from three days before the tour up to the day before, we take requests if there are spots left. Before you pay, we'll email you the parties we're going to and the entry fees. Once you've paid, there's no refund, unless we cancel the tour.", "When we email you to offer a spot, we'll include the meeting time and your refund deadline, both in Japan time."]
    : ['集合時刻の72時間前までにキャンセルした場合は、参加費を全額返金します。', '集合時刻まで72時間を切ってからのキャンセルは、返金できません。', '参加者が3人に満たない場合は、開催前日までに中止をお知らせし、参加費を全額返金します。', 'ほかの理由でこちらがツアーを中止した時も、参加費を全額返金します。', '参加条件に違反して途中で参加を終了した場合は、返金できません。', '直前の申込: 開催の3日前から前日までは、空きがあればリクエストを受けます。支払いの前に、回るパーティと入場料をメールでお知らせします。支払いの後は返金できません（こちらがツアーを中止した時は全額返金します）。', '参加できる時に送る返事のメールに、日本時間での集合時刻と返金の期限を書きます。'];
  const cancelSection = `<section class="tour-section" aria-labelledby="cancellations">
    ${tourHeading('cancellations', 'キャンセル', 'CANCELLATIONS', 'Cancellations', lang)}
    <ul class="tour-rules">${cancels.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>
  </section>`;

  // 区画9 よくある質問（14問。質問ごとのページは作らない）
  const faq = en ? [
    ['Is club entry included?', `No. The ${price} covers your guide and guest list arrangements. Club entry is separate. If there's an entry fee, you pay it at the door.`],
    ['What does the guest list get me?', "We let each organiser know ahead of time that our group is coming. Depending on the party, guest list entry may be free or discounted. At least four days before the tour, we'll tell you which parties we're going to and what entry costs at each."],
    ['Can I cancel?', 'Yes. Up to 72 hours before the meeting time, you get a full refund. After that, there is no refund.'],
    ['How old do I need to be?', "20 or older. Venues may ask for photo ID at the door, so bring your passport if you're visiting Japan. Without ID, a venue can refuse entry."],
    ['What should I wear?', 'Nothing formal. Wear shoes you can walk in, since we move between venues. Travel light.'],
    ['Can I come alone?', "Yes. You're with the group and your guide all night."],
    ['What language is the tour in?', 'Mainly English. People living in Japan are welcome too.'],
    ['Where do we meet?', `In the ${tour.meetAreaEn}, ${tourTimeLabel(tour.meetTime, 'en')}. We send the exact spot by email and in your WhatsApp group once your booking is confirmed.`],
    ['How do I pay?', `If we can offer you a spot, we email you a payment link. The price is ${price} per person, and your booking is confirmed once you pay. There is nothing to pay when you send a request.`],
    ['Who pays for taxis?', "Taxis aren't part of the price. When we take one, the people in each car split the fare."],
    ['Which parties do we go to?', "It changes every week. A party is listed on the date once its organiser has said OK. At least four days before the tour, we'll tell you which parties we're going to and what entry costs at each."],
    ['When does the tour end?', 'At the last venue. The time depends on the night. You can stay on or head home from there.'],
    ['What if not enough people book?', "We need at least three guests to run the tour. If fewer than three people book, we'll let you know by the day before the tour and give you a full refund."],
    ['Can I book for a group?', `Yes, as long as there are enough spots left. We take up to ${tour.maxGuests} people per night. Just tell us how many of you are coming when you request a spot.`],
  ] : [
    ['入場料は参加費に入っていますか？', '入っていません。参加費は案内とゲスト枠の手配の代金です。入場料がある時は、各店の入口で払ってください。'],
    ['ゲスト枠だと何が違いますか？', '各パーティの主催者に、私たちのグループが行くことを前もって伝えてあります。ゲスト枠での入場は、パーティによって無料のことも割引のこともあります。開催の4日前までに、回るパーティの名前と、それぞれの入場料をお知らせします。'],
    ['キャンセルはできますか？', 'できます。集合の72時間前までなら全額を返金します。それより後は返金しません。'],
    ['年齢の決まりはありますか？', '20歳以上です。店の入口で写真付きの身分証を見せることがあります。海外から来る方はパスポートを持ってきてください。身分証がないと、入れないことがあります。'],
    ['服装は？', 'かしこまった服は要りません。店の間を歩くので、歩きやすい靴で。荷物は少なめにしてください。'],
    ['1人でも参加できますか？', 'できます。夜の間は、グループと案内役が一緒です。'],
    ['案内は何語ですか？', '英語が基本です。日本から参加する方も歓迎します。'],
    ['どこに集合しますか？', `${tour.meetAreaJa}に${tourTimeLabel(tour.meetTime, 'ja')}です。詳しい場所は、予約が確定した後にメールと WhatsApp のグループで知らせます。`],
    ['支払いはどうしますか？', `参加できる時は、支払いのリンクをメールで送ります。参加費は1人 ${price} で、支払いが済んだら予約確定です。リクエストを送る時点では、お金はかかりません。`],
    ['タクシー代は？', '参加費には入っていません。タクシーに乗る時は、同じ車に乗った人で割り勘にします。'],
    ['どのパーティに行きますか？', '毎週変わります。主催者の OK が出たパーティは、日程の欄に載せます。開催の4日前までに、回るパーティの名前と、それぞれの入場料をお知らせします。'],
    ['何時に終わりますか？', '最後の店で解散です。時間はその夜によって変わります。そのまま残っても、帰っても大丈夫です。'],
    ['人数が集まらなかったら？', '3人から開催します。参加者が3人に満たない場合は、開催前日までに中止をお知らせし、参加費を全額返金します。'],
    ['何人かでまとめて申し込めますか？', `できます。1晩${tour.maxGuests}人までなので、その日の空きの範囲でお受けします。人数はリクエストに書いてください。`],
  ];
  const faqSection = `<section class="tour-section" aria-labelledby="faq">
    ${tourHeading('faq', 'よくある質問', 'FAQ', 'FAQ', lang)}
    <div class="tour-faq">
${faq.map(([q, a]) => `      <div class="tour-faq-item"><h3>${esc(q)}</h3><p>${esc(a)}</p></div>`).join('\n')}
    </div>
  </section>`;

  // 区画10 運営の明記（フッターの手前）
  const operator = `<p class="tour-operator" id="operator">${L('TOKYO PARTY TOUR は TECHNO JAPAN が運営しています。交通と宿の手配はしていません。パーティの名前は、主催者の OK が出たものだけ載せています。', "Tokyo Party Tour is run by Techno Japan. We don't arrange transport or accommodation. A party is named on this page only with its organiser's OK.")} <a href="${prefix}/about.html#team">${L('私たちについて', 'About Techno Japan')}</a></p>`;

  const body = `<article class="tour-page" data-tour-state="${tour.state}">
  ${hero}
  ${datesSection}
  ${nightSection}
  ${includedSection}
  ${guidesSection}
  ${rulesSection}
  ${bookSection}
  ${cancelSection}
  ${faqSection}
  ${operator}
</article>`;

  // 構造化データ: ツアーそのものと値段だけ。受付中で日程がある時（状態 C）だけ availability。口コミ・日付ごとの Event は作らない。
  const offer = {
    '@type': 'Offer', price: String(tour.price), priceCurrency: 'USD', url: canonical,
    description: L('1人あたり。参加費は、案内とゲスト枠の手配の代金です。', 'Per person. Covers the guide and guest list arrangements.'),
    ...(tour.state === 'C' ? { availability: 'https://schema.org/InStock' } : {}),
  };
  const trip = {
    '@context': 'https://schema.org',
    '@type': 'TouristTrip',
    '@id': `${canonical}#tour`,
    name: L('TOKYO PARTY TOUR', 'Tokyo Party Tour'),
    description: L('TECHNO JAPAN の案内役と、東京のテクノとハウスのパーティを回る夜。1人 US$80、入場料は別。'.replace('US$80', price), `A night at Tokyo's techno and house parties with a guide from Techno Japan. Fridays and Saturdays, groups of ${tour.minGuests} to ${tour.maxGuests}. Club entry, drinks and taxi fares are not included.`),
    url: canonical,
    inLanguage: lang,
    provider: { '@id': ORG_ID },
    offers: offer,
  };
  const breadcrumb = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'TECHNO JAPAN', item: `${BASE}${en ? '/en/index.html' : '/'}` },
      { '@type': 'ListItem', position: 2, name: L('TOKYO PARTY TOUR', 'Tokyo Party Tour'), item: canonical },
    ],
  };
  // title / description / og（運営が決めた文。check_tour_page.mjs が1字ずつ比べる）
  const title = L('TOKYO PARTY TOUR｜東京のクラブを案内役と回る夜 | TECHNO JAPAN', 'Tokyo Party Tour: club nights with a local guide | TECHNO JAPAN');
  const desc = L(`TECHNO JAPAN の案内役と、東京のテクノとハウスのパーティを回るツアー。金曜と土曜、${tour.minGuests}〜${tour.maxGuests}人、1人 ${price}。各店の入場料は別です。`, `Go out in Tokyo with the Techno Japan team. Techno and house parties on Fridays and Saturdays, groups of ${tour.minGuests} to ${tour.maxGuests}, ${price} per person. Club entry not included.`);
  const ogTitle = L('TOKYO PARTY TOUR | TECHNO JAPAN', 'Tokyo Party Tour | TECHNO JAPAN');
  const ogDesc = L(`TECHNO JAPAN の案内役と、東京のテクノとハウスのパーティを回る夜。1人 ${price}、入場料は別。`, `A night at Tokyo's techno and house parties with a guide from Techno Japan. ${price} per person, club entry not included.`);
  const swRegister = `
<script>
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').catch(err => console.warn('SW registration failed:', err));
    });
  }
</script>`;
  return {
    file: path.join(LP_DIR, ...(en ? ['en'] : []), 'tour.html'),
    html: page({
      title, desc, canonical, image: DEFAULT_OG, ogType: 'website', jsonLd: [trip, breadcrumb], body, lang, altHref, currentKey: 'tour',
      extraStyles: `<link rel="stylesheet" href="/tour.css?v=${TOUR_CSS_VERSION}">`,
      extraScripts: `\n<script src="/tour.js?v=${TOUR_JS_VERSION}" defer></script>${swRegister}`,
      ogTitle, ogDesc, gaInHead: true, csp: TOUR_CSP,
      // 英語の説明は運営が決めた文のまま（156 字）。155 で切ると「Club entry not include…」と大事な所が欠ける
      descMax: 160,
    }),
  };
}

/* トップの「日本で遊ぶ」の枠（index.html の #top2-tour）。ツアーの切替で出し入れし、日程の日付を
   data-tour-dates に書く（一番早い日は top-phase2.js が日本時間の今日で選ぶ。ビルドの時刻で決めない）。 */
/* トップのツアーの枠の値段と「最初のツアーは…から」の行。tour.json の price_usd・first_tours_ja / first_tours_en から作る
   （2026-12 段D の検収: 手書きの index.html に日付を書いていたので、tour.json の first_tours を空にしても残っていた）。
   最初の開催が済んだら tour.json の first_tours_ja と first_tours_en を "" にして作り直すと、ツアーのページとこの枠から一緒に消える。 */
function topTourFactsHtml(lang, tour) {
  const en = lang === 'en';
  const first = en ? tour.firstToursEn : tour.firstToursJa;
  const price = en ? `US$${tour.price} per person. Club entry not included.` : `1人 US$${tour.price}（各店の入場料は別）`;
  const firstLine = first ? (en ? `<br>First tours from ${esc(first)}` : `<br>最初のツアーは${esc(first)}から`) : '';
  return `<span class="top2-tour-facts">${price}${firstLine}</span>`;
}

function fillTopTour(html, tour) {
  const sectionRe = /<section class="top2-wrap top2-section" id="top2-tour"( hidden)?>/;
  if (!sectionRe.test(html)) throw new Error('index.html: ツアーの枠（#top2-tour）が見つからない');
  let s = html.replace(sectionRe, `<section class="top2-wrap top2-section" id="top2-tour"${SHOW_TOUR_NAV ? '' : ' hidden'}>`);
  const dates = tour.dates.filter((d) => d.status === 'open' || d.status === 'few').map((d) => d.date).join(' ');
  const cardRe = /data-tour-dates="[^"]*"/;
  if (!cardRe.test(s)) throw new Error('index.html: ツアーの枠の data-tour-dates が見つからない');
  s = s.replace(cardRe, `data-tour-dates="${dates}"`);
  const factsRe = /<span class="top2-tour-facts">[^<]*(?:<br>[^<]*)?<\/span>/;
  if ((s.match(new RegExp(factsRe.source, 'g')) || []).length !== 1) throw new Error('index.html: ツアーの枠の top2-tour-facts が1件ではない');
  s = s.replace(factsRe, () => topTourFactsHtml('ja', tour));
  return s;
}

/* ---------- 記事ページ ---------- */
/* [[event]] の place 文字列を VENUES と突合する。
   一致すれば Event JSON-LD に住所・座標を出せる（Google のイベント
   リッチリザルトは location の住所が実質必須。親設計 SEO_GEO_NEWS.md 1-3）。
   表記ゆれに耐えるよう NFKC 正規化＋英数字のみで比較する。
   一致しなければ従来どおり名前だけ出す（壊れない設計）。 */
function venueByPlaceName(place, venues) {
  const norm = (v) => String(v || '').normalize('NFKC').toLowerCase().replace(/[^a-z0-9ぁ-んァ-ヶ一-龠]/g, '');
  const key = norm(place);
  if (!key) return null;
  return venues.find((v) => norm(v.name) === key) || null;
}

function venueByEdition(edition, venues) {
  const id = String(edition?.VENUE_ID || edition?.venueId || '').trim();
  if (!id) return null;
  return (venues || []).find((venue) => String(venue.id || '').trim() === id) || null;
}

function articleEventEdition(event, festivalId, editionsByFestival) {
  if (!festivalId || !event?.date?.start) return null;
  return (editionsByFestival.get(festivalId) || []).find((edition) => (
    String(edition.DATE_START || '') === event.date.start
    && String(edition.DATE_END || edition.DATE_START || '') === event.date.end
  )) || null;
}

function venueAddressLd(venue) {
  return postalAddressLd({
    streetAddress: venue?.address || venue?.ADDRESS,
    addressLocality: venue?.city || venue?.CITY,
    addressRegion: venue?.pref || venue?.PREF,
    addressCountry: 'JP',
  });
}

function newsletterFormHtml({ canonical = '', lang = 'ja', indent = '        ' } = {}) {
  if (USE_BUTTONDOWN) {
    return [
      `<form class="newsletter-form" action="https://buttondown.com/api/emails/embed-subscribe/${esc(BUTTONDOWN_USERNAME)}" method="POST">`,
      `${indent}<input type="email" name="email" placeholder="your@email.com" required>`,
      `${indent}<input type="hidden" name="embed" value="1">`,
      `${indent}<input type="hidden" name="tag" value="${lang === 'en' ? 'en' : 'ja'}">`,
      `${indent}<button type="submit">SUBSCRIBE</button>`,
      `${indent.slice(0, -2)}</form>`,
    ].join('\n');
  }
  return [
    `<form class="newsletter-form" action="https://formsubmit.co/press@techno-japan.media" method="POST">`,
    `${indent}<input type="text" name="_honey" tabindex="-1" autocomplete="off" class="tj-honeypot" aria-hidden="true">`,
    `${indent}<input type="email" name="email" placeholder="your@email.com" required>`,
    `${indent}<input type="hidden" name="_subject" value="TECHNO JAPAN — Newsletter signup">`,
    `${indent}<input type="hidden" name="_captcha" value="true">`,
    `${indent}<input type="hidden" name="_next" value="${esc(canonical)}">`,
    `${indent}<button type="submit">SUBSCRIBE</button>`,
    `${indent.slice(0, -2)}</form>`,
  ].join('\n');
}

/* 記事末尾のニュースレター登録。provider が formsubmit の間は従来の
   フォームをそのまま出し、Buttondown に切り替えた時だけ専用項目にする。 */
function articleNewsletterHtml(canonical, lang = 'ja') {
  const isEn = lang === 'en';
  return `<section class="newsletter article-newsletter">
      <div class="newsletter-eyebrow">NEWSLETTER</div>
      <div class="newsletter-title">${isEn ? "Get Japan's open-air festival news" : '日本の野外フェスの情報を受け取る'}</div>
      <div class="newsletter-desc">${isEn ? 'Upcoming festivals and new stories in one email. Free, unsubscribe anytime.' : '来月の開催予定と新着記事をまとめてメールで届けます。無料、いつでも解除できます。'}</div>
      ${newsletterFormHtml({ canonical, lang })}
    </section>`;
}

function articlePreferredSourceHtml(lang = 'ja') {
  const isEn = lang === 'en';
  return `<div class="preferred-source preferred-source-article">
      <span class="preferred-source-label">${isEn ? 'Google Search' : 'Google 検索'}</span>
      <a href="${PREFERRED_SOURCE_URL}" target="_blank" rel="noopener">${isEn ? 'See more TECHNO JAPAN stories in Google Search' : 'Google 検索で TECHNO JAPAN の記事を見つけやすくできます'} ↗</a>
    </div>`;
}

/* 詳細ページ（記事・フェス・アーティスト・会場・書き手）の区画の見出し（2026-12 読みやすさ改修 ユニット3）。
   日本語ページは「日本語を大きく、英字を小さく添える」（運営の決定。上のメニューの「ニュース NEWS」と同じ考え）。
   英語ページは前からの英語の文字のまま（en は今の文字。ここを変えると英語ページの見た目が変わる）。
   日本語の言葉は仮（運営の確認待ち）。差し替えはこの表1か所。
   日英の出し分けは台本の lang で行う（enHubFromJa の置換には頼らない）。 */
const SECTION_HEADINGS = {
  overview:      { ja: '概要',             small: 'OVERVIEW',        en: 'Overview' },
  festival:      { ja: 'フェスの情報',     small: 'FESTIVAL',        en: 'Festival' },
  relatedStories:{ ja: '関連記事',         small: 'RELATED STORIES', en: 'Related Stories' },
  access:        { ja: 'アクセス',         small: 'ACCESS',          en: 'Access' },
  lineup:        { ja: '出演',             small: 'LINEUP',          en: 'Lineup' },
  editions:      { ja: '開催の記録',       small: 'EDITIONS',        en: 'Editions' },
  timetable:     { ja: 'タイムテーブル',   small: 'TIMETABLE',       en: 'Timetable' },
  programs:      { ja: 'プログラム',       small: 'PROGRAMS',        en: 'Programs' },
  moreFestivals: { ja: 'ほかのフェス',     small: 'MORE FESTIVALS',  en: 'More festivals' },
  stories:       { ja: '記事',             small: 'STORIES',         en: 'Stories' },
  appearances:   { ja: '出演の記録',       small: 'APPEARANCES',     en: 'Appearances' },
  homeVenue:     { ja: '拠点の会場',       small: 'HOME VENUE',      en: 'HOME VENUE' },
  relatedArtists:{ ja: '関連アーティスト', small: 'RELATED',         en: 'Related artists' },
  nearby:        { ja: '近くの会場',       small: 'NEARBY',          en: 'Nearby' },
  upcomingAt:    { ja: 'この会場の予定',   small: 'UPCOMING',        en: 'Upcoming' },   // SEO A6: 予定が1件以上の会場だけ
  pastAt:        { ja: 'これまでの開催',   small: 'PAST',            en: 'Past events' },// SEO A6: 予定が0件の会場
  residents:     { ja: 'レジデント',       small: 'RESIDENTS',       en: 'RESIDENTS' },
  faq:           { ja: 'よくある質問',     small: 'FAQ',             en: 'FAQ' },
  crumbArtists:  { ja: 'アーティスト',     small: 'ARTISTS',         en: 'Artists' },
  crumbVenues:   { ja: '会場',             small: 'VENUES',          en: 'Venues' },
};
/* 見出しの中身（HTML）を返す。en / small を渡すと、その区画だけの文字（都市名・ジャンル・会場名など）に差し替える。
   日本語ページ: <span class="sec-ja">出演</span> <span class="sec-en">LINEUP</span>（間の空白は読み上げと文字の取り出しのため） */
function sectionHeadingHtml(key, lang, { en = null, small = null } = {}) {
  const h = SECTION_HEADINGS[key];
  if (!h) throw new Error(`SECTION_HEADINGS に ${key} がありません`);
  if (lang === 'en') return esc(en ?? h.en);
  return `<span class="sec-ja">${esc(h.ja)}</span> <span class="sec-en">${esc(small ?? h.small)}</span>`;
}

function relatedStoryCardsHtml(items, lang, { forceEnglishPath = false, compactDate = false, wide = false, grid = false, heading = 'RELATED STORIES', clauseBreakSub = false } = {}) {
  const cards = (items || []).map((a) => {
    const englishPath = lang === 'en' && (forceEnglishPath || a.title_en || a.body_en) ? '/en' : '';
    const title = stripTitleMarkdown(lang === 'en' ? (a.title_en || a.title) : a.title);
    const date = compactDate
      ? String(a.date || '').split('/')[0].replace(/-/g, '.')
      : fmtDate(a.date);
    const cardClass = wide ? 'related-story-card is-wide' : (grid ? 'related-story-card is-grid' : 'related-story-card');
    const thumbSrcsetAttr = wide
      ? relatedStoryWideSrcsetAttr
      : grid
        ? (source) => articleFourThreeSrcsetAttr(source, a.imagePosition, artistStoryGridSizes)
        : storyThumbSrcsetAttr;
    const storyTitle = wide || grid ? splitArticleTitle(title) : null;
    const titleSubHtml = storyTitle?.sub
      ? (clauseBreakSub && lang === 'ja' ? clauseBreaks(storyTitle.sub) : esc(storyTitle.sub))
      : '';
    const titleHtml = storyTitle
      ? `<span class="story-title-short">${esc(storyTitle.short)}</span>${titleSubHtml ? `<span class="story-title-sub">${titleSubHtml}</span>` : ''}`
      : esc(title);
    const storyImagePath = grid
      ? articleFourThreeImagePath(a.image, a.imagePosition)
      : cardImagePath(a.image);
    const thumb = grid
      ? `<div class="related-story-thumb artist-story-thumb">${a.image ? `<img ${dimensionAttrs(storyImagePath)} src="/${storyImagePath}"${thumbSrcsetAttr(a.image)} alt="" loading="lazy" decoding="async">` : ''}</div>`
      : (a.image ? `<img ${dimensionAttrs(storyImagePath)} class="related-story-thumb" src="/${storyImagePath}"${thumbSrcsetAttr(a.image)} alt="" loading="lazy" decoding="async">` : '');
    return `<a class="${cardClass}" href="${englishPath}/articles/${a.id}.html">
          ${thumb}
          <div><div class="related-story-meta">${esc(a.category ? categoryDisplayName(a.category, lang) : 'STORY')} · ${esc(date)}</div>
          <div class="related-story-title">${titleHtml}</div></div>
        </a>`;
  }).join('');
  return cards ? `<div class="related-stories">${heading ? `<h2>${heading}</h2>` : ''}${cards}</div>` : '';
}

function authorMatches(articleName, authorName) {
  return String(articleName || '').trim().toLocaleLowerCase() === String(authorName || '').trim().toLocaleLowerCase();
}

const isNewsArticle = (article) => String(article?.category || '').toUpperCase() === 'NEWS';

function buildAuthorIndex(authors, articles) {
  const published = (articles || []).filter((article) => article && isArticleLive(article) && !isNewsArticle(article));
  return new Map((authors || []).filter((author) => author?.id && author?.name).map((author) => {
    const stories = published.filter((article) => authorMatches(article.author, author.name))
      .sort((a, b) => String(b.publishedAt || b.date || '').localeCompare(String(a.publishedAt || a.date || '')));
    return [author.id, { ...author, stories }];
  }));
}

function resolveAuthor(authorName, authorIndex) {
  const name = String(authorName || '').trim();
  return [...(authorIndex || new Map()).values()].find((author) => authorMatches(name, author.name)) || null;
}

function authorHref(author, lang) {
  return `${lang === 'en' ? '/en' : ''}/writers/${encodeURIComponent(author.id)}.html`;
}

function writerPage(author, lang, authorIndex) {
  const prefix = lang === 'en' ? '/en' : '';
  const canonical = `${BASE}${authorHref(author, lang)}`;
  const altHref = `${lang === 'ja' ? '/en' : ''}/writers/${encodeURIComponent(author.id)}.html`;
  const name = author.name;
  const bio = String(author.bio || '').trim();
  const stories = author.stories || [];
  const image = absUrl(author.image);
  const links = [
    ['INSTAGRAM', author.instagram],
    ['X', author.twitter],
    ['WEBSITE', author.website],
  ].map(([label, value]) => ({ label, href: String(value || '').trim() })).filter(({ href }) => href);
  const title = lang === 'ja' ? `${name}（ライター）| TECHNO JAPAN` : `${name} — Writer | TECHNO JAPAN`;
  const desc = bio || (lang === 'ja' ? `${name} が TECHNO JAPAN に書いた記事の一覧。` : `${name} — writer at TECHNO JAPAN.`);
  const person = {
    '@type': 'Person', name, url: canonical,
    ...(bio ? { description: bio } : {}),
    ...(author.image ? { image } : {}),
    ...(links.length ? { sameAs: links.map(({ href }) => href) } : {}),
  };
  const jsonLd = {
    '@context': 'https://schema.org', '@type': 'ProfilePage', name: `${name} | TECHNO JAPAN`, url: canonical,
    mainEntity: person, inLanguage: lang,
  };
  const linkHtml = links.map(({ label, href }) => `<a class="detail-link" href="${esc(safeUrl(href))}" target="_blank" rel="me noopener">${label}</a>`).join('');
  const body = `<article class="detail-page writer-detail">
  <div class="detail-inner">
    <div class="detail-eyebrow">WRITER</div>
    <h1>${esc(name)}</h1>
    ${author.image ? `<div class="detail-hero detail-hero-portrait"><img ${dimensionAttrs(author.image)} src="/${String(author.image).replace(/^\//, '')}"${heroSrcsetAttr(author.image)} alt="${esc(name)}" fetchpriority="high"></div>` : ''}
    ${bio ? `<div class="detail-body"><p>${esc(bio)}</p></div>` : ''}
    ${linkHtml ? `<div class="detail-links">${linkHtml}</div>` : ''}
    ${stories.length ? `<section class="detail-section writer-stories">${relatedStoryCardsHtml(stories, lang, { forceEnglishPath: true, compactDate: true, wide: true, heading: sectionHeadingHtml('stories', lang, { en: 'STORIES' }) })}</section>` : ''}
    <div class="article-footer"><a class="article-back" href="${prefix}/writers.html" style="margin:0"><span class="arrow"></span> WRITERS</a></div>
  </div>
</article>`;
  return { file: path.join(LP_DIR, ...(lang === 'en' ? ['en', 'writers'] : ['writers']), `${author.id}.html`), html: page({ title, desc, canonical, image, ogType: 'profile', jsonLd: [jsonLd, breadcrumbLd('/writers.html', name, canonical, lang)], body, lang, altHref, currentKey: 'about', backgroundLayer: true }) };
}

function isPublishedFestival(festival) {
  return festival && festival.id && String(festival.status || '').toLowerCase() !== 'draft';
}

function relatedFestivalCardHtml(festival, lang, prefix, editionsByFestival, editionOverride = null, imageSrcsetAttr = cardSrcsetAttr, articleContext = false) {
  const feds = editionOverride
    ? [editionOverride]
    : [...(editionsByFestival.get(String(festival.id)) || [])].sort((x, y) =>
      String(y.DATE_START || '').localeCompare(String(x.DATE_START || '')));
  const current = feds[0];
  const name = lang === 'en' ? (festival.name_en || festival.name) : festival.name;
  const image = festival.image || festival.flyer;
  const place = [
    current ? editionLocationName(current, lang) : localizedValue(festival.location, festival.location_ja, '', lang),
    current?.PREF || festival.city,
  ].filter(Boolean).join(' — ');
  const date = current?.DATE_START
    ? [current.DATE_START, current.DATE_END].filter(Boolean).filter((v, i, arr) => arr.indexOf(v) === i).join(' — ')
    : (festival.date || '');
  const today = jstToday();
  const end = current?.DATE_END || current?.DATE_START || '';
  const status = ISO_DATE.test(String(end)) && end >= today
    ? (lang === 'en' ? 'Upcoming' : '開催予定')
    : (lang === 'en' ? 'Archive' : '過去');
  return `<a class="related-card" href="${prefix}/festivals/${encodeURIComponent(festival.id)}.html">
    <div class="related-card-img">${image ? `<img ${dimensionAttrs(cardImagePath(image))} src="/${cardImagePath(image)}"${imageSrcsetAttr(image)} alt="${esc(name)}" loading="lazy"${imagePositionStyle(festival)}>` : ''}</div>
    <div class="related-card-info">
      <div class="related-card-date">${esc(date)}${articleContext ? ` · <span class="related-card-status">${esc(status)}</span>` : ''}</div>
      <div class="related-card-name">${esc(name)}</div>
      <div class="related-card-loc">${esc(place)}</div>
    </div>
  </a>`;
}

function relatedEntityCardHtml(entity, kind, lang, prefix) {
  const id = String(entity.id || '').trim();
  const isArtist = kind === 'artist';
  const name = lang === 'en' ? (entity.name_en || entity.name) : entity.name;
  const detail = isArtist
    ? artistGenres(entity).join(' / ')
    : (lang === 'en' ? placeEn(entity.city || entity.area) : placeJa(entity.city || entity.area));
  const sub = `${isArtist ? (lang === 'en' ? 'Artist' : 'アーティスト') : (lang === 'en' ? 'Venue' : '会場')}${detail ? ` · ${detail}` : ''}`;
  const image = entity.image ? cardImagePath(entity.image) : '';
  const href = `${prefix}/${isArtist ? 'artists' : 'venues'}/${encodeURIComponent(id)}.html`;
  return `<a class="article-entity-card" href="${href}">
    <div class="article-entity-thumb">${image ? `<img ${dimensionAttrs(image)} src="/${image}"${largeSrcsetAttr(entity.image, coverSizes(entity.image, 1, '88px'))} alt="${esc(name)}" loading="lazy" decoding="async"${imagePositionStyle(entity)}>` : ''}</div>
    <div class="article-entity-copy"><div class="article-entity-name">${esc(name)}</div><div class="article-entity-meta">${esc(sub)}</div></div>
  </a>`;
}

function relatedEntityHtml(artists, venues, lang, prefix) {
  const items = [
    ...(artists || []).map((item) => ({ item, kind: 'artist' })),
    ...(venues || []).map((item) => ({ item, kind: 'venue' })),
  ];
  if (!items.length) return '';
  return `<section class="article-entities"><div class="related-section-head"><h2 class="disp">${lang === 'en' ? 'In this story' : 'この記事に登場する'}</h2></div><div class="article-entities-grid">${items.map(({ item, kind }) => relatedEntityCardHtml(item, kind, lang, prefix)).join('')}</div></section>`;
}

function selectRelatedFestivals(article, body, festivals, editionsByFestival, primaryFestivalId) {
  const maxRelatedFestivals = 6;
  const published = (festivals || []).filter(isPublishedFestival);
  const byId = new Map(published.map((festival) => [String(festival.id), festival]));
  const selected = [];
  const add = (festival) => {
    if (festival && !selected.some((item) => String(item.id) === String(festival.id)) && selected.length < maxRelatedFestivals) selected.push(festival);
  };
  add(byId.get(String(primaryFestivalId || '')));

  const shortcodeRe = /\[\[festival:([a-z0-9-]+)(?:\|[^\]]+)?\]\]/gi;
  let match;
  while ((match = shortcodeRe.exec(String(body || ''))) !== null) add(byId.get(match[1]));

  const plainBody = stripTags(body || '').toLocaleLowerCase();
  for (const festival of published) {
    const name = String(festival.name || '').trim();
    if (name.length >= 4 && plainBody.includes(name.toLocaleLowerCase())) add(festival);
  }

  if (selected.length >= maxRelatedFestivals) return selected;
  const today = new Date().toISOString().slice(0, 10);
  const primaryEditions = editionsByFestival.get(String(primaryFestivalId || '')) || [];
  const primaryPrefs = new Set(primaryEditions.map((edition) => String(edition.PREF || '').trim().toLowerCase()).filter(Boolean));
  const upcoming = [];
  for (const festival of published) {
    if (selected.some((item) => String(item.id) === String(festival.id))) continue;
    const editions = (editionsByFestival.get(String(festival.id)) || [])
      .filter((edition) => {
        const start = String(edition.DATE_START || '');
        const end = ISO_DATE.test(String(edition.DATE_END || '')) ? edition.DATE_END : start;
        return ISO_DATE.test(start) && end >= today && String(edition.STATUS || '').trim().toLowerCase() !== 'cancelled';
      })
      .sort((a, b) => String(a.DATE_START).localeCompare(String(b.DATE_START)));
    if (!editions.length) continue;
    const edition = editions[0];
    upcoming.push({ festival, edition, samePref: primaryPrefs.has(String(edition.PREF || '').trim().toLowerCase()) });
  }
  upcoming.sort((a, b) => Number(b.samePref) - Number(a.samePref)
    || String(a.edition.DATE_START).localeCompare(String(b.edition.DATE_START))
    || String(a.festival.name || '').localeCompare(String(b.festival.name || '')));
  upcoming.forEach(({ festival }) => add(festival));
  return selected;
}

function articleOverviewHtml(festival, edition, lineupsByEdition, artists, allArtists, lang) {
  if (!festival || !edition) return '';
  const publicArtistsById = new Map((artists || []).map((artist) => [String(artist.id || '').trim(), artist]));
  const allArtistsById = new Map((allArtists || []).map((artist) => [String(artist.ID || artist.id || '').trim(), artist]).filter(([id]) => id));
  const lineupRows = lineupsByEdition.get(String(edition.EDITION_ID || '')) || [];
  const lineup = lineupRows.map((row) => {
    const parts = lineupCompositeParts(row);
    if (parts.length > 1) {
      const prefix = lang === 'en' ? '/en' : '';
      const joins = Array.isArray(row.ACT_JOINS) ? row.ACT_JOINS : [];
      return parts.map((part, index) => {
        const artist = lineupPartArtist(part, publicArtistsById, allArtistsById);
        const name = lineupPartName(part, artist, lang);
        const value = artist && publicArtistsById.has(part.id)
          ? `<a class="ent" href="${prefix}/artists/${encodeURIComponent(part.id)}.html">${esc(name)}</a>`
          : `<span>${esc(name)}</span>`;
        return `${index ? `<span class="article-overview-sep">${esc(joins[index - 1] || '')}</span>` : ''}${value}`;
      }).join('');
    }
    if (isCompositeLineup(row)) return `<span>${esc(row.ACT_LABEL || '')}</span>`;
    const id = lineupArtistIds(row)[0];
    const resolved = resolveLineupArtist(row, publicArtistsById, allArtistsById);
    if (resolved.status === 'published') {
      const artist = resolved.artist;
      const name = lang === 'en' ? (artist.name_en || artist.name) : artist.name;
      return `<a class="ent" href="${lang === 'en' ? '/en' : ''}/artists/${encodeURIComponent(id)}.html">${esc(name)}</a>`;
    }
    const artist = resolved.artist;
    const name = String(row.ACT_LABEL || artist?.NAME || artist?.name || id || '').trim();
    return `<span>${esc(name)}</span>`;
  }).filter(Boolean).join('<span class="article-overview-sep">, </span>');
  const date = lang === 'en'
    ? fmtMetaDateEn(edition.DATE_START, edition.DATE_END)
    : fmtMetaDateJa(edition.DATE_START, edition.DATE_END);
  const venue = [editionLocationName(edition, lang), festival.city].filter(Boolean).join(', ');
  const genre = Array.isArray(festival.genre) ? festival.genre.join(' / ') : String(festival.genre || '').trim();
  const sound = String(festival.sound || festival.SOUND || '').trim();
  const status = String(edition.STATUS || '').trim();
  const statusHtml = status && status.toLowerCase() !== 'announced'
    ? `<div class="article-overview-row is-status"><dt>STATUS</dt><dd>${esc(status)}</dd></div>`
    : '';
  const optionalRows = [
    lineup ? `<div class="article-overview-row"><dt>ARTISTS</dt><dd class="article-overview-artists">${lineup}</dd></div>` : '',
    genre ? `<div class="article-overview-row"><dt>GENRE</dt><dd>${esc(genre)}</dd></div>` : '',
    sound ? `<div class="article-overview-row"><dt>SOUND</dt><dd>${esc(sound)}</dd></div>` : '',
    statusHtml,
  ].filter(Boolean).join('\n    ');
  return `<section class="article-overview">
  <h2 class="mono red">${sectionHeadingHtml('overview', lang)}</h2>
  <dl>
    <div class="article-overview-row"><dt>DATE</dt><dd>${esc(date || '—')}</dd></div>
    <div class="article-overview-row"><dt>VENUE</dt><dd>${esc(venue || '—')}</dd></div>
${optionalRows ? `    ${optionalRows}\n` : ''}  </dl>
  <p class="article-overview-source mono">From festivals DB · ${esc(edition.EDITION_ID || edition.EDITION || '')}</p>
</section>`;
}

/* 読む時間（分）。2026-12 読みやすさ改修 ユニット3。
   記事のデータに readTime（CMS が本文から数えて入れる値。編集部が手で直す事もある）があれば、それを使う。
   英語ページで英語の本文（body_en）がある時は、英語の語数から数える（データの値は日本語の本文から数えた物のため）。
   どちらも無い時だけ本文から数える。速さは仮の値（運営の確認待ち）。差し替えはこの2つの定数。 */
const READ_SPEED_JA_CHARS_PER_MIN = 500;
const READ_SPEED_EN_WORDS_PER_MIN = 230;
function articleReadMinutes(a, lang, body) {
  const text = stripTags(String(body || '')).replace(/&[a-z#0-9]+;/gi, ' ');
  if (lang === 'en' && String(a.body_en || '').trim()) {
    const words = (text.match(/[A-Za-z0-9\u00C0-\u024F'’-]+/g) || []).length;
    return Math.max(1, Math.round(words / READ_SPEED_EN_WORDS_PER_MIN));
  }
  const fromData = parseInt(a.readTime, 10);
  if (Number.isFinite(fromData) && fromData > 0) return fromData;
  if (lang === 'en') {
    const words = (text.match(/[A-Za-z0-9\u00C0-\u024F'’-]+/g) || []).length;
    if (words > 0) return Math.max(1, Math.round(words / READ_SPEED_EN_WORDS_PER_MIN));
  }
  const chars = text.replace(/\s+/g, '').length;
  return Math.max(1, Math.round(chars / READ_SPEED_JA_CHARS_PER_MIN));
}
function readTimeLabel(minutes, lang) {
  return lang === 'en' ? `${minutes} min read` : `${minutes}分で読めます`;
}

function articlePage(a, resolveEntities, lang = 'ja', festivals = [], editionsByFestival = new Map(), venues = [], festivalData = null, articles = [], artists = [], authorIndex = new Map(), lineupsByEdition = new Map(), allArtists = []) {
  // EN版は title_en / excerpt_en / body_en を使う（無い項目はJAへフォールバック）
  const L = lang === 'en'
    ? { title: stripTitleMarkdown(a.title_en || a.title), excerpt: stripTitleMarkdown(a.excerpt_en || a.excerpt), body: a.body_en || a.body, prefix: '/en' }
    : { title: stripTitleMarkdown(a.title), excerpt: stripTitleMarkdown(a.excerpt), body: a.body, prefix: '' };
  const hasAlt = lang === 'ja' ? !!(a.title_en || a.body_en) : true;
  const altHref = hasAlt ? (lang === 'ja' ? `/en/articles/${a.id}.html` : `/articles/${a.id}.html`) : null;
  const canonical = `${BASE}${L.prefix}/articles/${a.id}.html`;
  const hubHref = `${L.prefix}/news.html`;
  const desc = L.excerpt || truncate(stripTags(L.body), 160);
  const image = absUrl(a.image);
  const tags = (a.tags || []).map((t) => `<span class="article-tag">#${esc(t)}</span>`).join('');
  const rawAuthorName = String(a.author || '').trim();
  const authorView = authorPresentation(rawAuthorName, lang);
  const author = resolveAuthor(rawAuthorName, authorIndex);
  const articleEvents = parseEvents(L.body || '');
  const festivalId = String(a.festivalId || '').trim();
  const relatedFestival = festivalId
    ? (festivals || []).find((f) => String(f.id) === festivalId && isPublishedFestival(f))
    : null;
  const selectedEdition = relatedFestival ? articleEditionFor(a, festivalId, editionsByFestival.get(festivalId) || []) : null;
  const hasIdYear = /(?:^|[^0-9])20\d{2}(?![0-9])/.test(String(a.id || ''));
  const hasArticleDate = Boolean(String(a.date || '').trim() || String(a.publishAt || '').trim());
  const relatedEdition = relatedFestival && (selectedEdition || (!hasIdYear && !hasArticleDate ? latestEdition(editionsByFestival.get(festivalId) || []) : null));
  const title = lang === 'en'
    ? articleSeoTitle(L.title)
    : japaneseArticleSeoTitle(L.title);
  const relatedFestivalPath = relatedFestival
    ? path.join(LP_DIR, 'festivals', `${relatedFestival.id}.html`)
    : '';
  const manualArtistIds = articleRefIds(a, 'artistIds');
  const manualArtists = manualArtistIds
    .map((id) => (artists || []).find((artist) => String(artist.id || '').toLowerCase() === id))
    .filter((artist) => artist && String(artist.status || '').toLowerCase() !== 'draft');
  const publicArtistsById = new Map((artists || []).map((artist) => [String(artist.id || ''), artist]));
  const allArtistsById = new Map((allArtists || []).map((artist) => [String(artist.ID || artist.id || '').trim(), artist]).filter(([id]) => id));
  const articleText = [a.title, a.title_en, a.excerpt, a.excerpt_en, a.body, a.body_en]
    .filter(Boolean).map((value) => stripTags(value)).join('\n');
  const automaticArtists = relatedFestival && selectedEdition
    ? (lineupsByEdition.get(String(selectedEdition.EDITION_ID || '')) || [])
      .filter((row) => String(row.STATUS || '').toLowerCase() !== 'draft')
      .flatMap((row, index) => {
        const compositeParts = lineupCompositeParts(row);
        const candidates = compositeParts.length > 1
          ? compositeParts.map((part) => ({ row: { ...row, ARTIST_ID: part.id, ACT_LABEL: part.name }, index }))
          : [{ row, index }];
        return candidates.map(({ row: candidate, index: candidateIndex }) => {
        const resolved = resolveLineupArtist(candidate, publicArtistsById, allArtistsById);
        if (resolved.status !== 'published' || !resolved.artist) return null;
        const artist = resolved.artist;
        const names = [artist.name, artist.name_en].filter(Boolean);
        if (!names.some((name) => artistNameMatches(articleText, name))) return null;
        const positions = names.map((name) => {
          const position = articleText.toLocaleLowerCase().indexOf(String(name).toLocaleLowerCase());
          return position < 0 ? Number.MAX_SAFE_INTEGER : position;
        });
        return { artist, index: candidateIndex, position: Math.min(...positions) };
        });
      }).flat().filter(Boolean)
      .sort((left, right) => left.position - right.position || left.index - right.index)
      .map(({ artist }) => artist)
    : [];
  const linkedArtists = [...manualArtists, ...automaticArtists.filter((artist) => !manualArtists.some((manual) => String(manual.id) === String(artist.id)))];
  const linkedVenues = (venues || []).filter((venue) => articleRefIds(a, 'venueIds').includes(String(venue.id || '').toLowerCase()) && String(venue.status || '').toLowerCase() !== 'draft');
  const about = relatedFestival && fs.existsSync(relatedFestivalPath)
    ? [{ '@id': `${BASE}/festivals/${encodeURIComponent(relatedFestival.id)}.html#festival` }]
    : [];
  about.push(...linkedArtists.map((artist) => {
    const url = `${BASE}${L.prefix}/artists/${encodeURIComponent(artist.id)}.html`;
    return { '@type': artistSchemaType(artist), name: lang === 'en' ? (artist.name_en || artist.name) : artist.name, url, sameAs: url };
  }));
  const articleImages = articleImageVariants(a.image, a.imagePosition);
  const isOrganizationAuthor = authorView.isOrganization;
  const articleOverview = articleOverviewHtml(relatedFestival, relatedEdition, lineupsByEdition, artists, allArtists, lang);
  const articlePublished = a.publishedAt || (a.date ? isoDateTime(a.date) : '');
  const articleModified = a.updatedAt && String(a.updatedAt) > String(a.date || '') ? isoDateTime(a.updatedAt) : articlePublished;

  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'NewsArticle',
    headline: L.title,
    description: desc,
    image: articleImages,
    isAccessibleForFree: true,
    /* 音声アシスタントと生成AIに「記事の要点はここ」を明示する（2026-09-15）。
       Google は speakable をニュース記事向けにサポートしている。
       セレクタは実際のマークアップと一致させること（h1 と .article-excerpt）。 */
    speakable: {
      '@type': 'SpeakableSpecification',
      cssSelector: ['h1', '.article-excerpt'],
    },
    wordCount: stripTags(L.body || '').length,
    thumbnailUrl: articleImages[0] || image,
    ...(about.length ? { about } : {}),
    ...(linkedVenues.length ? { mentions: linkedVenues.map((venue) => { const url = `${BASE}${L.prefix}/venues/${encodeURIComponent(venue.id)}.html`; return { '@type': 'Place', name: venue.name, url, sameAs: url }; }) } : {}),
    inLanguage: lang,
    ...(articlePublished ? { datePublished: articlePublished } : {}),
    ...(articleModified ? { dateModified: articleModified } : {}),
    /* 署名の無い記事の著者は組織。@id で #org（NewsMediaOrganization）につなぐ（SEO A4・2026-12）。
       編集長個人を著者にはしない（書いていない人を著者にすると事実と違う）。 */
    author: isOrganizationAuthor
      ? { '@type': 'Organization', '@id': ORG_ID, name: 'TECHNO JAPAN', url: `${BASE}/` }
      : author
        ? { '@type': 'Person', name: rawAuthorName, url: `${BASE}${authorHref(author, lang)}`, ...(author.instagram || author.twitter || author.website ? { sameAs: [author.instagram, author.twitter, author.website].filter(Boolean) } : {}) }
        : { '@type': 'Person', name: rawAuthorName },
    publisher: { '@id': ORG_ID },
    mainEntityOfPage: { '@type': 'WebPage', '@id': canonical },
    articleSection: a.category || 'NEWS',
    // SPA(news.html) は動的注入で keywords を出していたが、静的ページ側が
    // 欠けていた。JS を実行しないクローラーには SPA の注入が届かないため、
    // A5（共有URLがハッシュ版）と同じ「SPAだけ対応済み」の取りこぼし。
    // 出力形式は SPA と揃える（カンマ区切り文字列・空なら省略）。
    ...(Array.isArray(a.tags) && a.tags.length
      ? { keywords: a.tags.join(', ') }
      : {}),
    url: canonical,
  };
  const eventJsonLd = articleEvents.map((event) => {
    const eventFestivalId = String(event.festivalId || festivalId).trim();
    const eventFestival = eventFestivalId
      ? (festivals || []).find((f) => String(f.id) === eventFestivalId && isPublishedFestival(f))
      : null;
    const eventEdition = articleEventEdition(event, eventFestivalId, editionsByFestival);
    const venue = venueByPlaceName(event.place, venues) || venueByEdition(eventEdition, venues);
    const eventAddress = editionAddressLd(eventEdition || {}) || venueAddressLd(venue);
    return {
      '@context': 'https://schema.org',
      '@type': 'Event',
      name: event.name,
      ...(event.date.start ? { startDate: event.date.start, endDate: event.date.end || event.date.start } : {}),
      location: venue
        ? {
            '@type': 'Place',
            name: venue.name,
            ...(eventAddress ? { address: eventAddress } : {}),
            ...(venue.lat && venue.lng ? { geo: { '@type': 'GeoCoordinates', latitude: venue.lat, longitude: venue.lng } } : {}),
          }
        : {
            '@type': 'Place',
            name: event.place,
            ...(eventAddress ? { address: eventAddress } : {}),
          },
      eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode',
      ...eventLdShared({ festival: eventFestival, edition: eventEdition, editions: editionsByFestival.get(eventFestivalId) || [], lang }),
      eventStatus: editionStatusLd(eventEdition?.STATUS),
      ...(event.url ? { url: event.url } : {}),
      ...(eventFestivalId ? { sameAs: [`${BASE}/festivals/${eventFestivalId}.html`] } : {}),
      ...((event.artists.length ? event.artists : festivalData?.[event.festivalId]?.lineup || []).length
        ? { performer: (event.artists.length ? event.artists : festivalData[event.festivalId].lineup).map((name) => ({ '@type': 'Person', name })) }
        : {}),
    };
  });

  const updatedDate = String(a.updatedAt || '').trim();
  const updatedHtml = updatedDate && updatedDate !== String(a.date || '').trim()
    ? `<span class="article-updated">${lang === 'en' ? 'Updated: ' : '更新: '}${esc(fmtDateDots(updatedDate))}</span>`
    : '';
  const authorHtml = isOrganizationAuthor
    ? `<a class="article-author-link" href="${lang === 'en' ? '/en/about.html' : '/about.html'}">${esc(authorView.name)}</a>`
    : author
      ? `<a class="article-author-link" href="${authorHref(author, lang)}">${esc(authorView.name)}</a>`
      : esc(authorView.name);
  const { short: articleTitleShort, sub: articleTitleSub } = splitArticleTitle(L.title);
  const articleTitleHtml = `<span class="article-title-short">${clauseBreaks(articleTitleShort)}</span>${articleTitleSub ? `<span class="article-title-sub">${clauseBreaks(articleTitleSub)}</span>` : ''}`;
  /* 題のすぐ下の1行（日付・書いた人・読む時間）。2026-12 読みやすさ改修 ユニット3。
     前は携帯だけ写真の右上に縦書きの .article-hero-meta を出していた（パソコンでは出ていなかった）。
     最初の画面に「題・日付・書いた人」が入るよう、横書きの1行にした。写真の大きさ・置き方は変えない（10月の却下）。
     書いた人の無い記事は「TECHNO JAPAN 編集部」（authorPresentation）。書いていない人の名前は出さない。 */
  const readMinutes = articleReadMinutes(a, lang, L.body);
  const publishedLabel = fmtDate(a.date);
  // 区切りの「·」は後ろの項目の中に入れる（携帯で折り返した時に、行の終わりに「·」だけが残らないように）
  const bylineSep = '<span class="article-byline-sep" aria-hidden="true">·</span>';
  const articleBylineHtml = `<p class="article-byline">${publishedLabel ? `<time datetime="${esc(String(a.date).slice(0, 10))}">${esc(publishedLabel)}</time>` : ''}<span class="article-byline-author">${publishedLabel ? bylineSep : ''}${authorHtml}</span><span class="article-byline-read">${bylineSep}${esc(readTimeLabel(readMinutes, lang))}</span></p>`;
  const heroBlock = a.image
    ? `<header class="article-hero"${ratioAttr(a.heroRatio)}>
        <img ${dimensionAttrs(a.image)} src="/${String(a.image).replace(/^\//, '')}"${heroSrcsetAttr(a.image, articleHeroSizes(a.image), true)}${imagePositionStyle(a)} alt="${esc(L.title)}" fetchpriority="high" decoding="async">
        <div class="article-hero-overlay">
          <div class="article-hero-overlay-inner">
            <div class="article-chips"><a class="cat-pill" href="${categoryListHref(a.category, lang)}">${esc(categoryDisplayName(a.category, lang))}</a></div>
            <h1 class="disp">${articleTitleHtml}</h1>
            ${articleBylineHtml}
          </div>
        </div>
      </header>`
    : `<header class="article-meta-top"><a class="pill" href="${categoryListHref(a.category, lang)}">${esc(categoryDisplayName(a.category, lang))}</a></header><h1 class="disp">${articleTitleHtml}</h1>\n    ${articleBylineHtml}`;

  /* 記事に紐づくフェス（ARTICLES.festivalId）。

     紐づけ自体は前からあり、**フェス側の「RELATED STORIES」だけが**
     それを使っていた。記事 → フェスの導線は無く、片方向だった
     （2026-08-07 / AUDIT §9-55）。詳細 → 詳細が繋がらない状態は
     §9-23 で回遊が切れたときと同じ形なので、対にしておく。

     カード画像はハブと同じ縮小版を使う（§9-51）。 */
  const relatedFestivals = selectRelatedFestivals(a, L.body, festivals, editionsByFestival, festivalId);
  const relatedFestivalHtml = relatedFestivals.length
    ? `<section class="related-festivals">
    <div class="related-section-head"><h2 class="disp">${lang === 'en' ? 'Related festivals' : '関連フェスティバル'}</h2></div>
    <div class="related-festivals-track">${relatedFestivals.map((festival) => relatedFestivalCardHtml(festival, lang, L.prefix, editionsByFestival, null, relatedFestivalSrcsetAttr, true)).join('')}</div>
  </section>`
    : '';
  const linkedEntityHtml = relatedEntityHtml(linkedArtists, linkedVenues, lang, L.prefix);

  const articleDateKey = (item) => String(item.publishedAt || item.date || '').trim();
  const publishedArticles = (articles || [])
    .filter((item) => item && isArticleLive(item) && item.id && item.id !== a.id)
    .sort((x, y) => articleDateKey(y).localeCompare(articleDateKey(x)));
  const relatedArticles = [];
  const addRelated = (items) => {
    for (const item of items) {
      if (!relatedArticles.some((selected) => selected.id === item.id) && relatedArticles.length < 3) {
        relatedArticles.push(item);
      }
    }
  };
  addRelated(publishedArticles.filter((item) => festivalId && String(item.festivalId || '').trim() === festivalId));
  addRelated(publishedArticles.filter((item) => (
    articleRefIds(a, 'artistIds').some((id) => articleRefIds(item, 'artistIds').includes(id))
    || articleRefIds(a, 'venueIds').some((id) => articleRefIds(item, 'venueIds').includes(id))
  )));
  addRelated(publishedArticles.filter((item) => a.category && item.category === a.category));
  addRelated(publishedArticles);
  const relatedStoriesHtml = relatedArticles.length
    ? `<section class="detail-section festival-related-stories-v2 article-related-stories">${relatedStoryCardsHtml(relatedArticles, lang, { forceEnglishPath: true, compactDate: true, wide: true, heading: sectionHeadingHtml('relatedStories', lang) })}</section>`
    : '';

  const festivalName = relatedFestival
    ? (lang === 'en' ? (relatedFestival.name_en || relatedFestival.name) : relatedFestival.name)
    : '';
  const festivalImage = relatedFestival?.image || relatedFestival?.flyer || '';
  const festivalDate = relatedEdition
    ? (lang === 'en' ? fmtMetaDateEn(relatedEdition.DATE_START, relatedEdition.DATE_END) : fmtMetaDateJa(relatedEdition.DATE_START, relatedEdition.DATE_END))
    : '';
  const festivalPlace = relatedEdition
    ? [editionLocationName(relatedEdition, lang), relatedFestival.city].filter(Boolean).join(' · ')
    : '';
  const festivalStatus = relatedEdition && ISO_DATE.test(String(relatedEdition.DATE_END || relatedEdition.DATE_START || '')) && String(relatedEdition.DATE_END || relatedEdition.DATE_START) >= jstToday()
    ? (lang === 'en' ? 'Upcoming' : '開催予定')
    : (lang === 'en' ? 'Archive' : '過去');
  const festivalHref = relatedFestival ? `${L.prefix}/festivals/${encodeURIComponent(relatedFestival.id)}.html` : '';
  const festivalAside = relatedFestival
    ? `<section class="article-festival">
    <div class="article-festival-desktop">
      <h2 class="mono red">${sectionHeadingHtml('festival', lang)}</h2>
      <a class="article-festival-name disp" href="${festivalHref}">${esc(festivalName)}</a>
      <a class="article-festival-details mono" href="${festivalHref}">Festival details →</a>
    </div>
    <a class="article-festival-mobile" href="${festivalHref}">
      <span class="article-festival-thumb">${festivalImage ? `<img ${dimensionAttrs(cardImagePath(festivalImage))} src="/${cardImagePath(festivalImage)}"${relatedFestivalSrcsetAttr(festivalImage)} alt="${esc(festivalName)}" loading="lazy" decoding="async"${imagePositionStyle(relatedFestival)}>` : ''}</span>
      <span class="article-festival-copy"><span class="mono red">${esc(festivalDate)} · ${esc(festivalStatus)}</span><span class="disp">${esc(festivalName)}</span><span class="mono">${esc(festivalPlace)}</span></span>
      <span class="mono article-festival-arrow" aria-hidden="true">→</span>
    </a>
  </section>`
    : '';
  // 自動リンクを先に適用し、カードHTMLはその後に生成する（二重リンク防止）。
  const linkedBody = autolinkArtists(L.body || '', artists);
  const headingReport = { page: `${lang === 'en' ? 'en/' : ''}articles/${a.id}.html`, changes: [], classSkips: [] };
  ARTICLE_HEADING_REPORTS.push(headingReport);
  const renderedBody = addLocalImageSrcset(addDriveImageSrcset(addHtmlImageDimensions(normalizeArticleHeadingLevels(addHeadingPhraseBreaks(replaceMappedArticleImages(resolveEntities(linkedBody, lang), ARTICLE_IMAGE_MAP, path.join(__dirname, '..'))), headingReport))));
  const body = `<article class="article-detail">
  <div class="article-detail-inner">
    ${heroBlock}
    <div class="article-main-grid">
      <div class="article-content">
        <div class="article-excerpt">${esc(L.excerpt || '')}</div>
        <div class="article-body">${renderedBody}</div>
        <div class="article-share">${festivalShareButtons(L.title, canonical, lang, { excerpt: L.excerpt || truncate(stripTags(L.body || ''), 160), category: a.category || 'NEWS', date: a.date, image: a.image })}</div>
        ${articlePreferredSourceHtml(lang)}
      </div>
      <aside class="article-sidebar">
        <dl class="article-specs">
          <div><dt>WORDS BY</dt><dd>${authorHtml}</dd></div>
          <div><dt>PUBLISHED</dt><dd>${a.date ? `<time datetime="${esc(a.publishedAt || a.date)}">${esc(fmtDate(a.date))}${a.publishedTime ? ` ${esc(a.publishedTime)} JST` : ''}</time>` : '—'}${updatedHtml}</dd></div>
          <div><dt>READING TIME</dt><dd>${esc(readMinutes)} MIN</dd></div>
        </dl>
${festivalAside ? `        ${festivalAside}\n` : ''}${articleOverview ? `        ${articleOverview}\n` : ''}        <a class="article-sidebar-back mono" href="${hubHref}" data-article-hub-back="${hubHref}">${lang === 'en' ? 'All stories' : 'ALL STORIES'} →</a>
      </aside>
    </div>
    ${linkedEntityHtml}
    ${relatedStoriesHtml}
    ${relatedFestivalHtml}
    <div class="article-footer">
      ${tags ? `<div class="article-tags">${tags}</div>` : ''}
      <a class="article-back" href="${hubHref}" data-article-hub-back="${hubHref}" style="margin:0"><span class="arrow"></span> ALL STORIES</a>
    </div>
    ${articleNewsletterHtml(canonical, lang)}
  </div>
</article>`;

  return { file: path.join(LP_DIR, ...(lang === 'en' ? ['en', 'articles'] : ['articles']), `${a.id}.html`), html: page({ title, desc, canonical, image, jsonLd: [jsonLd, ORG_JSONLD, breadcrumbLd('/news.html', L.title, canonical, lang), ...eventJsonLd], body, lang, altHref, currentKey: 'news', backgroundLayer: true, extraScripts: `\n<link rel="stylesheet" href="/article-fx.css?v=${ARTICLE_FX_CSS_VERSION}">\n<script src="/article-fx.js?v=${ARTICLE_FX_JS_VERSION}" defer></script>` }) };
}

/* ---------- フェスティバルページ ---------- */
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/* 地名の日本語表記。EDITIONS.PREF / FESTIVALS.city / VENUES.city・area は英字で入っている
   （"Hokkaido" "TOKYO" "SHIBUYA"）。JA ページの title に "Hokkaidoのテクノ・野外フェス" と
   出すと、利用者が実際に検索する「北海道」「札幌」「渋谷」と一致しない（2026-09-28 の GSC:
   `big fun 札幌 2026` 277表示、`the room 渋谷` 333表示）。知らない値はそのまま返す（嘘を書かない）。 */
const PLACE_JA = TJ_TAXONOMY.placeNames;   // 表は上の TJ_TAXONOMY（LP/magazine.js と同じ）
const DETAIL_SPEC_LABELS_JA = {
  heading: '基本スペック',
  venueArea: 'エリア', venueAddress: '住所', venueAccess: 'アクセス', venueHours: '営業時間', venueCharge: '料金', venueType: 'タイプ',
  festivalDate: '開催日', festivalVenue: '会場', festivalLocation: '所在地', festivalTickets: 'チケット', festivalOfficial: '公式サイト',
};
const VENUE_TYPE_LABELS_JA = { bar: 'バー', livehouse: 'ライブハウス', club: 'クラブ' };
const placeJa = (value) => PLACE_JA[String(value || '').trim().toLowerCase()] || String(value || '').trim();
const placeEn = (value) => String(value || '').trim().replace(/[A-Za-z]+/g, (w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase());


function editionLocationName(ed, lang) {
  return localizedValue(ed.LOCATION, ed.LOCATION_JA, ed.LOCATION_EN, lang);
}

function editionPlace(ed, lang) {
  const pref = lang === 'en' ? placeEn(ed.PREF) : placeJa(ed.PREF);
  return [editionLocationName(ed, lang), pref].filter(Boolean).join(', ');
}

function postalAddressLd({ streetAddress = '', addressLocality = '', addressRegion = '', addressCountry = '' } = {}) {
  const fields = [
    ['streetAddress', streetAddress],
    ['addressLocality', addressLocality],
    ['addressRegion', addressRegion],
    ['addressCountry', addressCountry],
  ].filter(([, value]) => String(value || '').trim());
  return fields.length
    ? { '@type': 'PostalAddress', ...Object.fromEntries(fields.map(([key, value]) => [key, String(value).trim()])) }
    : null;
}

function editionAddressLd(ed) {
  return postalAddressLd({
    streetAddress: ed.ADDRESS,
    addressLocality: ed.CITY || ed.city,
    addressRegion: ed.PREF,
    // EDITIONS は日本のフェス開催回データなので、国コードはデータの前提に従う。
    addressCountry: 'JP',
  });
}

function editionLocationLd(ed, lang) {
  const address = editionAddressLd(ed);
  return {
    '@type': 'Place',
    name: editionLocationName(ed, lang) || ed.PREF || 'Japan',
    ...(address ? { address } : {}),
    ...(ed.LAT && ed.LNG ? {
      geo: { '@type': 'GeoCoordinates', latitude: ed.LAT, longitude: ed.LNG },
    } : {}),
  };
}

/* JSON-LD 用の出演者。ARTIST_ID が解決できれば登録アーティストへのリンク付き、
   できなければ ACT_LABEL の名前だけで出す。

   LINEUPS 621行のうち **501行は ARTIST_ID を持たない名前だけの行**（2026-08-13 実測）。
   lineupEntity（リンク必須）だけに頼ると、出演者情報のほとんどが
   構造化データから消える。名前だけでも schema.org として有効で、
   AI検索が「誰が出るか」を読める。AUDIT §9-79。 */
function lineupPerformerLd(row, artistsById, allArtistsById, lang) {
  const parts = lineupCompositeParts(row);
  if (parts.length > 1) {
    return parts.map((part) => {
      const artist = lineupPartArtist(part, artistsById, allArtistsById);
      if (!artist || !artistsById.has(part.id)) return { '@type': 'MusicGroup', name: part.name };
      return {
        '@type': artistSchemaType(artist),
        '@id': artistEntityId(part.id),
        name: lineupPartName(part, artist, lang),
        url: `${BASE}/artists/${encodeURIComponent(part.id)}.html`,
      };
    });
  }
  const linked = lineupEntity(row, artistsById, allArtistsById, lang);  // 参照切れは従来どおり例外で止める
  if (linked) return linked;
  const label = String(row.ACT_LABEL || '').trim();
  return label ? { '@type': 'MusicGroup', name: label } : null;
}

/* 同じ出演者が複数の開催回に出ると親の performer が重複するので名寄せする。 */
function dedupePerformers(list) {
  const seen = new Set();
  return list.filter((p) => {
    const key = p['@id'] || p.name;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function editionStatusLd(status) {
  const values = {
    announced: 'EventScheduled',
    'on-sale': 'EventScheduled',
    soldout: 'EventScheduled',
    finished: 'EventScheduled',
    cancelled: 'EventCancelled',
  };
  const value = values[String(status || '').trim().toLowerCase()];
  /* 空欄・規約外（published 等が36件ある。§9-79）は EventScheduled を出す。
     掲載している開催回である以上 scheduled は事実であり、eventStatus は
     リッチリザルトの推奨項目。cancelled だけは明示値が必要なので既定にしない。
     規約外の値そのものは直さず報告する（AGENTS.md）。 */
  return `https://schema.org/${value || 'EventScheduled'}`;
}

function eventLdShared({ festival, edition, editions = [], lang }) {
  if (!festival) return {};
  const festivalName = lang === 'en' ? (festival.name_en || festival.name) : festival.name;
  const officialUrl = safeUrl(festival.url);
  const ticketUrl = safeUrl(String(
    edition?.TICKETURL || festival.ticketUrl || festival.ticket_url || festival.tickets || '',
  ).trim());
  const imageSource = String((pickFlyer(festival, edition, editions).src || festival.image || '')).trim();
  const description = lang === 'en' ? (festival.desc_en || festival.desc) : (festival.desc || festival.desc_en);
  return {
    eventStatus: editionStatusLd(edition?.STATUS),
    ...(officialUrl ? { organizer: { '@type': 'Organization', name: festivalName, url: officialUrl } } : {}),
    ...(ticketUrl ? { offers: { '@type': 'Offer', url: ticketUrl } } : {}),
    ...(imageSource ? { image: absUrl(imageSource) } : {}),
    ...(description ? { description } : {}),
  };
}

// 画面には日程未定のプログラムも残す。JSON-LD は開催回と同じく日付単位で出す。
function programEventLd(program, parent, lang) {
  const startDate = String(program.DATE || '');
  const name = localizedValue(program.NAME, program.NAME_JA, '', lang);
  if (!ISO_DATE.test(startDate) || !name) return null;

  const place = String(program.PLACE || '').trim() || String(program.ROOM || '').trim();
  let location = parent.location;
  if (place) {
    location = { '@type': 'Place', name: place };
    const lat = String(program.LAT ?? '').trim();
    const lng = String(program.LNG ?? '').trim();
    if (lat && lng && Number.isFinite(Number(lat)) && Number.isFinite(Number(lng))) {
      location.geo = { '@type': 'GeoCoordinates', latitude: Number(lat), longitude: Number(lng) };
    }
  }
  if (!location) return null;

  const url = safeUrl(program.URL);
  return {
    '@type': 'Event',
    name,
    startDate,
    endDate: ISO_DATE.test(String(program.DATE_END || '')) ? program.DATE_END : startDate,
    eventStatus: parent.eventStatus || 'https://schema.org/EventScheduled',
    eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode',
    location,
    ...(url ? { url } : {}),
  };
}

/* 開催回を参照するページ（フェス・アーティスト・会場）で共用する
   最小のイベントノード。開催回の実データが不足している場合は、
   検索エンジンに不完全な Event を渡さない。 */
function editionEventLd({ festival, edition, editions = [], lang, idSuffix = '#festival', includeUrl = true, programs = [] }) {
  const startDate = String(edition?.DATE_START || '');
  const locationAvailable = [
    edition?.LOCATION, edition?.LOCATION_JA, edition?.LOCATION_EN,
    edition?.PREF, edition?.ADDRESS, edition?.LAT, edition?.LNG,
  ].some((value) => String(value ?? '').trim());
  if (!festival || !edition || !ISO_DATE.test(startDate) || !locationAvailable) return null;

  const festivalName = lang === 'en' ? (festival.name_en || festival.name) : festival.name;
  const festivalPath = `${lang === 'en' ? '/en' : ''}/festivals/${encodeURIComponent(festival.id)}.html`;
  const event = {
    '@type': 'Festival',
    '@id': `${BASE}/festivals/${encodeURIComponent(festival.id)}.html${idSuffix}`,
    name: `${festivalName || ''} ${editionLabel(editionIdentifier(edition))}`.trim(),
    startDate,
    endDate: ISO_DATE.test(String(edition.DATE_END || '')) ? edition.DATE_END : startDate,
    ...eventLdShared({ festival, edition, editions, lang }),
    location: editionLocationLd(edition, lang),
    ...(includeUrl ? { url: `${BASE}${festivalPath}` } : {}),
  };
  const subEvents = programs
    .filter((p) => p.EDITION_ID === edition.EDITION_ID)
    .map((p) => programEventLd(p, event, lang))
    .filter(Boolean);
  if (subEvents.length) event.subEvent = subEvents;
  return event;
}

function editionDateHtml(ed, lang) {
  const start = String(ed.DATE_START || '');
  const end = String(ed.DATE_END || '');
  const startHtml = ISO_DATE.test(start) ? `<time datetime="${start}">${esc(start)}</time>` : esc(start);
  if (!end || end === start) return startHtml;
  const endHtml = ISO_DATE.test(end) ? `<time datetime="${end}">${esc(end)}</time>` : esc(end);
  return `${startHtml}<span class="edition-date-sep" aria-label="${lang === 'en' ? 'to' : 'から'}"> — </span>${endHtml}`;
}

function editionsTable(editions, lang) {
  if (!editions.length) return '';
  const rows = editions.map((ed) => `<tr>
      <th scope="row">${esc(editionLabel(editionIdentifier(ed)) || ed.EDITION_ID)}</th>
      <td class="edition-date">${editionDateHtml(ed, lang)}</td>
      <td>${esc(editionPlace(ed, lang) || '—')}</td>
      <td>${esc(ed.STATUS || '—')}</td>
      <td>${ed.TICKETURL ? `<a href="${esc(safeUrl(ed.TICKETURL))}" target="_blank" rel="noopener">${lang === 'en' ? 'Tickets' : 'チケット'}</a>` : '—'}</td>
    </tr>`).join('\n');
  return `<h2>${lang === 'en' ? 'EDITIONS' : '開催ヒストリー'}</h2>
  <div class="editions-table-wrap">
    <table class="editions-table">
      <caption>${lang === 'en' ? 'Festival edition history' : 'フェスティバル開催履歴'}</caption>
      <thead><tr>
        <th scope="col">${lang === 'en' ? 'EDITION' : '開催回'}</th>
        <th scope="col">${lang === 'en' ? 'DATES' : '日程'}</th>
        <th scope="col">${lang === 'en' ? 'VENUE' : '会場'}</th>
        <th scope="col">STATUS</th>
        <th scope="col">${lang === 'en' ? 'LINK' : 'リンク'}</th>
      </tr></thead>
      <tbody>${rows}</tbody>
    </table>
  </div>`;
}

function lineupArtistIds(row) {
  const value = row.ARTIST_IDS || row.ARTIST_ID || [];
  return (Array.isArray(value) ? value : String(value).split(','))
    .map((id) => String(id).trim())
    .filter(Boolean);
}

function lineupCompositeParts(row) {
  return Array.isArray(row.ACT_PARTS) ? row.ACT_PARTS
    .map((part) => ({ name: String(part?.name || '').trim(), id: String(part?.id || '').trim() }))
    .filter((part) => part.name) : [];
}

function lineupPartArtist(part, artistsById, allArtistsById) {
  if (!part.id) return null;
  return artistsById.get(part.id) || allArtistsById.get(part.id) || null;
}

function lineupPartName(part, artist, lang) {
  return artist
    ? (lang === 'en' ? (artist.name_en || artist.name || artist.NAME || part.name) : (artist.name || artist.NAME || part.name))
    : part.name;
}

// 新列へ移行するまでの安全側フォールバック。ACT_LABELは分割せず、
// 複合の可能性がある枠をリンク/performer対象から丸ごと除外する。
function isCompositeLineup(row) {
  const ids = lineupArtistIds(row);
  return lineupCompositeParts(row).length > 1 || ids.length > 1 || !!String(row.JOIN_TYPE || '').trim() ||
    String(row.SET_TYPE || '').trim().toLowerCase() === 'b2b' ||
    (!ids.length && /\s&\s/.test(String(row.ACT_LABEL || '')));
}

function lineupEntity(row, artistsById, allArtistsById, lang) {
  if (isCompositeLineup(row)) return null;
  const id = lineupArtistIds(row)[0];
  if (!id) return null;
  const resolved = resolveLineupArtist(row, artistsById, allArtistsById);
  if (resolved.status === 'missing') throw new Error(`lineups.json: ARTIST_ID 参照切れ "${id}"`);
  const artist = resolved.artist;
  if (resolved.status === 'unpublished') {
    const name = String(row.ACT_LABEL || artist.NAME || artist.name || id).trim();
    return name ? { '@type': 'MusicGroup', name } : null;
  }
  return {
    '@type': artistSchemaType(artist),
    '@id': artistEntityId(id),
    name: lang === 'en' ? (artist.name_en || artist.name) : artist.name,
    url: `${BASE}/artists/${encodeURIComponent(id)}.html`,
  };
}

function lineupSlotHtml(row, artistsById, allArtistsById, lang) {
  const parts = lineupCompositeParts(row);
  if (parts.length > 1) {
    const prefix = lang === 'en' ? '/en' : '';
    const joins = Array.isArray(row.ACT_JOINS) ? row.ACT_JOINS : [];
    const content = parts.map((part, index) => {
      const artist = lineupPartArtist(part, artistsById, allArtistsById);
      const name = lineupPartName(part, artist, lang);
      const value = artist && artistsById.has(part.id)
        ? `<a data-lineup-artist="${esc(part.id)}" href="${prefix}/artists/${encodeURIComponent(part.id)}.html">${esc(name)}</a>`
        : `<span>${esc(name)}</span>`;
      return `${index ? `<span class="lineup-join">${esc(joins[index - 1] || '')}</span>` : ''}${value}`;
    }).join('');
    return `<span class="lineup-item disp" data-lineup-slot data-lineup-composite>${content}</span>`;
  }
  if (isCompositeLineup(row)) return `<span class="lineup-item disp" data-lineup-slot data-lineup-composite>${esc(row.ACT_LABEL || '')}</span>`;
  const id = lineupArtistIds(row)[0];
  if (!id) return `<span class="lineup-item disp" data-lineup-slot>${esc(row.ACT_LABEL || '')}</span>`;
  const resolved = resolveLineupArtist(row, artistsById, allArtistsById);
  if (resolved.status === 'missing') throw new Error(`lineups.json: ARTIST_ID 参照切れ "${id}"`);
  const artist = resolved.artist;
  if (resolved.status === 'unpublished') {
    const name = String(row.ACT_LABEL || artist.NAME || artist.name || id).trim();
    return `<span class="lineup-item disp" data-lineup-slot>${esc(name)}</span>`;
  }
  const prefix = lang === 'en' ? '/en' : '';
  const name = lang === 'en' ? (artist.name_en || artist.name) : artist.name;
  return `<a class="lineup-item disp" data-lineup-slot data-lineup-artist="${esc(id)}" href="${prefix}/artists/${encodeURIComponent(id)}.html">${esc(name)}</a>`;
}

function lineupArtistImageHtml(row, artistsById, allArtistsById) {
  if (isCompositeLineup(row)) return '';
  const resolved = resolveLineupArtist(row, artistsById, allArtistsById);
  if (resolved.status === 'missing') throw new Error(`lineups.json: ARTIST_ID 参照切れ "${lineupArtistIds(row)[0]}"`);
  if (resolved.status !== 'published' || !resolved.artist?.image) return '';
  const source = resolved.artist.image;
  const image = cardImagePath(source);
  return `<img ${dimensionAttrs(image)} src="/${image}"${srcsetAttr(source, '56px')} alt="" loading="lazy" decoding="async"${imagePositionStyle(resolved.artist)}>`;
}

function festivalLineupsHtml(editions, lineupsByEdition, artistsById, allArtistsById, lang) {
  const groups = editions.map((ed) => ({ ed, rows: lineupsByEdition.get(ed.EDITION_ID) || [] }))
    .filter((group) => group.rows.length);
  if (!groups.length) return '';
  const body = groups.map(({ ed, rows }) => {
    const slots = [...rows]
      .sort((a, b) => Number(a.SORT || 0) - Number(b.SORT || 0))
      .map((row) => lineupSlotHtml(row, artistsById, allArtistsById, lang)).join('');
    return groups.length > 1
      ? `<section class="edition-lineup"><h3>${esc(editionLabel(editionIdentifier(ed)) || ed.EDITION_ID)}</h3><div class="lineup-list">${slots}</div></section>`
      : `<div class="lineup-list">${slots}</div>`;
  }).join('');
  return `<section class="festival-lineups"><h2>LINE UP</h2>${body}</section>`;
}

function festivalDateText(ed, lang) {
  const start = String(ed?.DATE_START || '');
  const end = String(ed?.DATE_END || '');
  if (!ISO_DATE.test(start)) return '';
  const format = (value) => {
    const [year, month, day] = value.split('-').map(Number);
    return lang === 'en'
      ? new Intl.DateTimeFormat('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(year, month - 1, day)))
      : `${year}年${month}月${day}日`;
  };
  if (!ISO_DATE.test(end) || end === start) return format(start);
  return lang === 'en' ? `${format(start)} to ${format(end)}` : `${format(start)}から${format(end)}`;
}

function festivalAreaText(festival, edition, lang) {
  const parts = [edition?.PREF, festival.city]
    .map((value) => String(value || '').trim())
    .filter((value, index, values) => value && values.findIndex((other) => other.toLowerCase() === value.toLowerCase()) === index);
  return lang === 'en' ? parts.reverse().join(', ') : parts.join('');
}

function festivalGenreText(festival, lang) {
  const genres = (Array.isArray(festival.genre) ? festival.genre : String(festival.genre || '').split('/'))
    .map((genre) => String(genre).trim())
    .filter(Boolean);
  if (!genres.length) return '';
  return lang === 'en' ? genres.join(' / ').toLowerCase() : genres.join('／');
}

function festivalSummary(festival, edition, name, lang) {
  const area = festivalAreaText(festival, edition, lang);
  const genre = festivalGenreText(festival, lang);
  const date = festivalDateText(edition, lang);
  const venue = edition ? editionLocationName(edition, lang) : '';
  if (lang === 'en') {
    const kind = genre ? `${genre} festival` : (festival.type === 'rave' ? 'rave' : 'festival');
    const first = `${name} is a ${kind}${area ? ` held in ${area}` : ''}.`;
    const second = date ? `The latest listed edition is ${date}${venue ? ` at ${venue}` : ''}.` : '';
    return [first, second].filter(Boolean).join(' ');
  }
  const kind = genre ? `${genre}のフェスティバル` : (festival.type === 'rave' ? 'レイヴ' : 'フェスティバル');
  const first = `${name}は、${area ? `${area}で開催される` : ''}${kind}です。`;
  const second = date ? `最新の開催回は${date}${venue ? `、${venue}で` : ''}の開催です。` : '';
  return [first, second].filter(Boolean).join('');
}

function festivalFaqItems(editions, lineupsByEdition, artistsById, allArtistsById, name, lang, lineupEdition = editions[0]) {
  const current = lineupEdition;
  if (!current) return [];
  const date = festivalDateText(current, lang);
  const address = String(current.ADDRESS || '').trim();
  const englishAddress = address && !/[\u3040-\u30ff\u3400-\u9fff]/.test(address) ? address : '';
  const venueParts = (lang === 'en'
    ? [editionLocationName(current, 'en'), englishAddress, placeEn(current.PREF)]
    : [editionLocationName(current, lang), address, current.PREF])
    .map((value) => String(value || '').trim())
    .filter((value, index, values) => value && values.indexOf(value) === index);
  const rows = lineupsByEdition.get(current.EDITION_ID) || [];
  const acts = [...rows]
    .sort((a, b) => Number(a.SORT || 0) - Number(b.SORT || 0))
    .map((row) => {
      if (isCompositeLineup(row)) return String(row.ACT_LABEL || '').trim();
      const id = lineupArtistIds(row)[0];
      const artist = id ? (artistsById.get(id) || allArtistsById.get(id)) : null;
      return artist ? (lang === 'en' ? (artist.name_en || artist.name) : artist.name) : String(row.ACT_LABEL || '').trim();
    })
    .filter(Boolean);
  const items = [];
  if (date) items.push(lang === 'en'
    ? { question: `When is ${name} held?`, answer: `The latest listed date for ${name} is ${date}.` }
    : { question: `${name}の開催日はいつですか？`, answer: `${name}の最新の開催日は${date}です。` });
  if (venueParts.length) items.push(lang === 'en'
    ? { question: `Where is ${name} held?`, answer: `${name} is held at ${venueParts.join(', ')}.` }
    : { question: `${name}の会場はどこですか？`, answer: `${name}の会場は${venueParts.join('、')}です。` });
  if (current.TICKETURL) items.push(lang === 'en'
    ? { question: `Where can I buy tickets for ${name}?`, answer: `Tickets for ${name} are available at ${current.TICKETURL}.`, url: current.TICKETURL }
    : { question: `${name}のチケットはどこで買えますか？`, answer: `${name}のチケットは${current.TICKETURL}で購入できます。`, url: current.TICKETURL });
  if (acts.length) {
    const visibleActs = acts.slice(0, 10);
    const remaining = Math.max(0, acts.length - visibleActs.length);
    items.push(lang === 'en'
      ? { question: `Which artists are playing at ${name}?`, answer: `${name} ${editionIdentifier(current)} lineup: ${visibleActs.join(', ')}${remaining ? ` and ${remaining} more.` : '.'}` }
      : { question: `${name}にはどんなアーティストが出演しますか？`, answer: `${editionIdentifier(current)}年の出演は${visibleActs.join('、')}${remaining ? `ほか${remaining}組` : ''}です。` });
  }
  return items;
}

function festivalFaqHtml(items, lang) {
  if (!items.length) return '';
  const answerHtml = (item) => item.url
    ? esc(item.answer).replace(esc(item.url), `<a href="${esc(safeUrl(item.url))}" target="_blank" rel="noopener">${esc(item.url)}</a>`)
    : esc(item.answer);
  return `<section class="festival-faq"><h2>${lang === 'en' ? 'FREQUENTLY ASKED QUESTIONS' : 'よくある質問'}</h2><dl>${items.map((item) =>
    `<div><dt>${esc(item.question)}</dt><dd>${answerHtml(item)}</dd></div>`
  ).join('')}</dl></section>`;
}

function festivalFaqDetailsHtml(items, lang, artistHeading = false) {
  if (!items.length) return '';
  const answerHtml = (item) => item.url
    ? esc(item.answer).replace(esc(item.url), `<a href="${esc(safeUrl(item.url))}" target="_blank" rel="noopener">${esc(item.url)}</a>`)
    : esc(item.answer);
  const heading = artistHeading
    ? `<div class="festival-section-heading"><h2 class="disp">${sectionHeadingHtml('faq', lang)}</h2></div>`
    : `<h2 class="detail-section-label">${lang === 'en' ? 'FREQUENTLY ASKED QUESTIONS' : 'よくある質問'}</h2>`;
  return `<section class="detail-section festival-faq festival-faq-details">
      ${heading}
      <div class="festival-faq-list">${items.map((item) => `<details>
        <summary>${esc(item.question)}</summary>
        <div class="festival-faq-answer"><p>${answerHtml(item)}</p></div>
      </details>`).join('')}</div>
    </section>`;
}

/* 自動で作る FAQ（会場・アーティスト・フェスの詳細ページ）を止められる切替（SEO A12・2026-12）。
   値は今のまま true（出力は変わらない）。外すかは運営の判断待ち（SEO B1）。false にして作り直すと、
   その種類のページから見える FAQ と FAQPage が同時に消える（check_jsonld.mjs の「見える数と一致」はそのまま通る）。 */
const AUTO_FAQ = { venue: true, artist: true, festival: true };

function faqJsonLd(items) {
  return items.length ? {
    '@context': 'https://schema.org', '@type': 'FAQPage',
    mainEntity: items.map((item) => ({ '@type': 'Question', name: item.question,
      acceptedAnswer: { '@type': 'Answer', text: item.answer } })),
  } : null;
}

function venueFaqItems(v, venueName, venueFestivals, lang) {
  const access = lang === 'en' ? (v.access_en || v.access) : v.access;
  const address = String((lang === 'en' ? (v.address_en || v.address) : v.address) || '').trim();
  const genres = (Array.isArray(v.genre) ? v.genre : String(v.genre || '').split('/'))
    .map((x) => String(x).trim()).filter(Boolean);
  const items = [];
  if (access) items.push(lang === 'en'
    ? { question: `How do I get to ${venueName}?`, answer: access }
    : { question: `${venueName}へのアクセスは？`, answer: access });
  if (genres.length) items.push(lang === 'en'
    ? { question: `What genres are played at ${venueName}?`, answer: genres.join(' / ') }
    : { question: `${venueName}ではどんなジャンルが流れる？`, answer: genres.join('／') });
  if (address) items.push(lang === 'en'
    ? { question: `What is the address of ${venueName}?`, answer: address }
    : { question: `${venueName}の住所は？`, answer: address });
  const upcoming = venueFestivals.filter((x) => x.upcoming && x.latest);
  if (upcoming.length) {
    const answer = upcoming.map(({ festival, latest }) => {
      const festivalName = lang === 'en' ? (festival.name_en || festival.name) : festival.name;
      return `${festivalName} (${festivalDateText(latest, lang) || String(latest.DATE_START || '')})`;
    }).join(lang === 'en' ? ', ' : '、');
    items.push(lang === 'en'
      ? { question: `What festivals and events are scheduled at ${venueName}?`, answer }
      : { question: `${venueName}で開催予定のフェス・イベントは？`, answer });
  }
  return items;
}

function artistFaqItems(name, a, nearest, pastByFestival, lang) {
  const items = [];
  if (nearest) {
    const festivalName = lang === 'en' ? (nearest.festival.name_en || nearest.festival.name) : nearest.festival.name;
    const place = editionLocationName(nearest.edition, lang);
    const date = festivalDateText(nearest.edition, lang) || String(nearest.edition.DATE_START || '');
    items.push(lang === 'en'
      ? { question: `When is ${name}'s next appearance?`, answer: `${date} at ${festivalName}${place ? ` (${place})` : ''}` }
      : { question: `${name}の次の出演はいつ？`, answer: `${date}の${festivalName}${place ? `（${place}）` : ''}` });
  }
  const city = String(a.city || '').trim();
  const country = String(a.country || '').trim();
  if (city || country) items.push(lang === 'en'
    ? { question: `Where is ${name} based?`, answer: [city, country].filter(Boolean).join(', ') }
    : { question: `${name}の拠点は？`, answer: [city, country].filter(Boolean).join('、') });
  if (pastByFestival.size) {
    const answer = [...pastByFestival.values()].slice(0, 5).map(({ festival, editions }) => {
      const label = lang === 'en' ? (festival.name_en || festival.name) : festival.name;
      // 英語ページに「・」を出さない（段B の直し）。英語は年をかっこの中に「, 」で並べる。
      const yearList = [...new Set(editions.map((ed) => editionLabel(editionIdentifier(ed))))];
      return lang === 'en' ? `${label} (${yearList.join(', ')})` : `${label} ${yearList.join('・')}`;
    }).join(lang === 'en' ? ', ' : '、');
    items.push(lang === 'en'
      ? { question: `What festivals has ${name} played?`, answer }
      : { question: `${name}はどんなフェスに出演している？`, answer });
  }
  return items;
}

function festivalEditionsTimelineHtml(editions, lang) {
  if (editions.length < 2) return '';
  const rows = editions.map((ed, index) => `<tr class="edition-timeline-row reveal" style="transition-delay:${index * 100}ms">
        <th class="edition-year" scope="row">${esc(editionLabel(editionIdentifier(ed)) || ed.EDITION_ID)}</th>
        <td class="edition-date">${editionDateHtml(ed, lang)}</td>
        <td class="edition-place">${esc(editionPlace(ed, lang) || '—')}</td>
      </tr>`).join('');
  return `<section class="detail-section festival-editions-history">
      <h2 class="detail-section-label">${lang === 'en' ? 'PAST EDITIONS' : '開催ヒストリー'}</h2>
      <div class="editions-timeline-wrap"><table class="editions-timeline">
        <caption>${lang === 'en' ? 'Festival edition history' : 'フェスティバル開催履歴'}</caption>
        <thead><tr>
          <th scope="col">${lang === 'en' ? 'EDITION' : '開催回'}</th>
          <th scope="col">${lang === 'en' ? 'DATES' : '日程'}</th>
          <th scope="col">${lang === 'en' ? 'VENUE' : '会場'}</th>
        </tr></thead>
        <tbody>${rows}</tbody>
      </table></div>
    </section>`;
}

function festivalLineupGroupsHtml(editions, lineupsByEdition, artistsById, allArtistsById, lang) {
  const groups = editions.map((ed) => ({ ed, rows: lineupsByEdition.get(ed.EDITION_ID) || [] }))
    .filter((group) => group.rows.length);
  return groups.map(({ ed, rows }) => {
    const slots = [...rows]
      .sort((a, b) => Number(a.SORT || 0) - Number(b.SORT || 0))
      .map((row, index) => {
        const number = String(index + 1).padStart(2, '0');
        const image = lineupArtistImageHtml(row, artistsById, allArtistsById);
        const numberHtml = image
          ? `<span class="festival-act-number festival-act-number-image"><span class="festival-act-photo">${image}</span><span class="festival-act-number-label mono">${number}</span></span>`
          : `<span class="festival-act-number mono">${number}</span>`;
        return `<li class="festival-act">${numberHtml}${lineupSlotHtml(row, artistsById, allArtistsById, lang)}</li>`;
      });
    const visible = slots.slice(0, 30).join('');
    const overflow = slots.slice(30);
    const more = overflow.length ? `<details class="lineup-more">
        <summary>${lang === 'en' ? `SHOW ALL ${slots.length} ARTISTS` : `全${slots.length}組を表示`}</summary>
        <ul class="detail-lineup-list">${overflow.join('')}</ul>
      </details>` : '';
    const heading = groups.length > 1 ? `<h3>${esc(editionLabel(editionIdentifier(ed)) || ed.EDITION_ID)}</h3>` : '';
    return `<section class="edition-lineup reveal" data-edition-id="${esc(ed.EDITION_ID)}">${heading}<ul class="detail-lineup-list">${visible}</ul>${more}</section>`;
  }).join('');
}

function festivalRelatedCards(current, lang) {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo' }).format(new Date());
  const dateStatus = (item) => {
    const parts = String(item.date || '').split('/').map((s) => s.trim()).filter(Boolean);
    const end = parts[1] || parts[0] || '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(end)) return 'unknown';
    return end >= today ? 'upcoming' : 'past';
  };
  const genres = (item) => (Array.isArray(item.genre) ? item.genre : String(item.genre || '').split('/'))
    .map((genre) => String(genre).trim()).filter(Boolean);
  const currentGenres = genres(current);
  // CITY一致=10点、共通GENRE=1点/ジャンル。従来どおり地域を優先する。
  const candidates = XLINK.fests
    .filter((item) => item.id !== current.id && (item.type || 'festival') === (current.type || 'festival'))
    .map((item) => {
      const sameCity = item.city && current.city && String(item.city).toLowerCase() === String(current.city).toLowerCase();
      const sharedGenres = genres(item).filter((genre) => currentGenres.includes(genre)).length;
      return { item, sameCity, sharedGenres, score: (sameCity ? 10 : 0) + sharedGenres, status: dateStatus(item) };
    })
    .filter(({ sameCity, sharedGenres, status }) => (sameCity || sharedGenres) && status !== 'unknown')
    .sort((a, b) => b.score - a.score || String(a.item.name || '').localeCompare(String(b.item.name || '')))
  // 未来/開催中を優先。現行条件で1件以下なら過去開催で最大4件まで補完する。
  const upcoming = candidates.filter((candidate) => candidate.status === 'upcoming');
  const past = candidates.filter((candidate) => candidate.status === 'past');
  const selected = upcoming.length <= 1
    ? upcoming.concat(past).slice(0, 4)
    : upcoming.slice(0, 4);
  if (!selected.length) return '';
  const prefix = lang === 'en' ? '/en' : '';
  const cards = selected.map(({ item, status }, index) => {
    const name = lang === 'en' ? (item.name_en || item.name) : item.name;
    const img = item.image || item.flyer;
    const pastLabel = status === 'past'
      ? `<span class="related-card-past" style="opacity:.55;font-size:.72em;letter-spacing:.04em">${lang === 'en' ? 'Past event' : '過去の開催'}</span> · `
      : '';
    return `<a class="related-card reveal" style="transition-delay:${index * 100}ms" href="${prefix}/festivals/${encodeURIComponent(item.id)}.html">
        <div class="related-card-img">${img ? `<img ${dimensionAttrs(cardImagePath(img))} src="/${cardImagePath(img)}"${cardSrcsetAttr(img)} alt="${esc(name)}" loading="lazy"${imagePositionStyle(item)}>` : ''}</div>
        <div class="related-card-info">
          <div class="related-card-date">${pastLabel}${esc(item.date || '')}</div>
          <div class="related-card-name">${esc(name)}</div>
          <div class="related-card-loc">${esc(item.city || '')}</div>
        </div>
      </a>`;
  }).join('');
  return `<section class="detail-section related-festivals">
      <h2 class="detail-section-label">RELATED FESTIVALS</h2>
      <div class="related-grid">${cards}</div>
    </section>`;
}

function festivalRelatedCardsForPage(current, lang, allFestivals, editionsByFestival) {
  const today = jstToday();
  const genresOf = (f) => (Array.isArray(f.genre) ? f.genre : String(f.genre || '').split('/'))
    .map((g) => String(g).trim().toLowerCase()).filter(Boolean);
  const currentEdition = latestEdition(editionsByFestival.get(String(current.id)) || []);
  const currentPref = String(currentEdition?.PREF || current.city || '').trim().toLowerCase();
  const currentMonth = String(currentEdition?.DATE_START || '').slice(5, 7);
  const currentGenres = new Set(genresOf(current));
  const ranked = (allFestivals || []).filter((f) => isPublishedFestival(f) && String(f.id) !== String(current.id))
    .map((festival) => {
      const edition = latestEdition(editionsByFestival.get(String(festival.id)) || []);
      const pref = String(edition?.PREF || festival.city || '').trim().toLowerCase();
      const month = String(edition?.DATE_START || '').slice(5, 7);
      const sharedGenre = genresOf(festival).some((g) => currentGenres.has(g));
      const future = !!edition && ISO_DATE.test(String(edition.DATE_START || '')) && String(edition.DATE_END || edition.DATE_START) >= today;
      const group = pref && currentPref && pref === currentPref ? 0 : month && currentMonth && month === currentMonth ? 1 : sharedGenre ? 2 : 3;
      return { festival, edition, group, future };
    })
    .sort((a, b) => a.group - b.group || Number(b.future) - Number(a.future)
      || String(b.edition?.DATE_START || '').localeCompare(String(a.edition?.DATE_START || ''))
      || String(a.festival.name || '').localeCompare(String(b.festival.name || '')))
  const chosen = ranked.slice(0, 6);
  // Keep the preference/month/genre ranking, but add a small deterministic ring
  // so isolated festivals also receive inbound links from nearby detail pages.
  const ringAll = (allFestivals || []).filter(isPublishedFestival).sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const currentIndex = ringAll.findIndex((f) => String(f.id) === String(current.id));
  const ring = [1, 2, 3].map((offset) => ringAll[(currentIndex + offset + ringAll.length) % ringAll.length]).filter(Boolean);
  for (const festival of ring) {
    const hit = ranked.find((item) => String(item.festival.id) === String(festival.id));
    if (hit && !chosen.some((item) => String(item.festival.id) === String(festival.id))) {
      chosen.pop();
      chosen.push(hit);
    }
  }
  const candidates = chosen;
  if (!candidates.length) return '';
  const prefix = lang === 'en' ? '/en' : '';
  const cards = candidates.map(({ festival, edition }, index) => {
    const name = lang === 'en' ? (festival.name_en || festival.name) : festival.name;
    const image = festival.image || festival.flyer;
    const date = edition ? festivalShortDateText(edition, lang) : String(festival.date || '').replace(/-/g, '.');
    const region = edition?.PREF || festival.city;
    const place = [edition ? editionLocationName(edition, lang) : localizedValue(festival.location, festival.location_ja, '', lang), lang === 'en' ? placeEn(region) : placeJa(region)].filter(Boolean).join(' · ');
    return `<a class="related-card reveal" style="transition-delay:${index * 100}ms" href="${prefix}/festivals/${encodeURIComponent(festival.id)}.html">
      <div class="related-card-img">${image ? `<img ${dimensionAttrs(cardImagePath(image))} src="/${cardImagePath(image)}"${relatedFestivalSrcsetAttr(image)} alt="${esc(name)}" loading="lazy"${imagePositionStyle(festival)}>` : ''}</div>
      <div class="related-card-info"><div class="related-card-date">${esc(date)}</div><div class="related-card-name">${esc(name)}</div><div class="related-card-loc">${esc(place)}</div></div>
    </a>`;
  }).join('');
  return `<section class="detail-section related-festivals festival-more-festivals"><div class="festival-section-heading"><h2 class="disp">${sectionHeadingHtml('moreFestivals', lang)}</h2><a class="mono" href="${prefix}/festivals.html">Full index →</a></div><div class="related-grid">${cards}</div></section>`;
}

// 記事ページでも使う共有ボタン markup。
function festivalShareButtons(name, canonical, lang, storyData = null) {
  const title = encodeURIComponent(`${name} — TECHNO JAPAN`);
  const url = encodeURIComponent(canonical);
  const label = lang === 'en' ? 'Share' : '共有';
  const localImage = storyData?.image && !/^https?:\/\//i.test(String(storyData.image)) ? `/${String(storyData.image).replace(/^\/+/, '')}` : '';
  const storyButton = storyData && localImage
    ? `<button class="share-btn share-image-btn" type="button" data-share-title="${esc(name)}" data-share-excerpt="${esc(storyData.excerpt || '')}" data-share-category="${esc(storyData.category || 'NEWS')}" data-share-date="${esc(storyData.date || '')}" data-share-kind="${esc(storyData.kind || 'article')}" data-share-image="${esc(localImage)}" data-share-url="${esc(canonical)}" aria-label="${lang === 'en' ? 'Create share image' : 'シェア画像を作る'}"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="3" width="16" height="18" rx="2"></rect><circle cx="9" cy="9" r="1.5"></circle><path d="m6 17 4-4 3 3 2-2 3 3"></path></svg></button>` : '';
  return `<div class="share-buttons">
      <span class="share-buttons-label">SHARE</span>
      <a class="share-btn" href="https://twitter.com/intent/tweet?text=${title}&url=${url}" target="_blank" rel="noopener" aria-label="${label}: X"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"></path></svg></a>
      <a class="share-btn" href="https://www.facebook.com/sharer/sharer.php?u=${url}" target="_blank" rel="noopener" aria-label="${label}: Facebook"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9.101 23.691v-7.98H6.627v-3.667h2.474v-1.58c0-4.085 1.848-5.978 5.858-5.978.401 0 .955.042 1.468.103a8.68 8.68 0 0 1 1.141.195v3.325a8.623 8.623 0 0 0-.653-.036 26.805 26.805 0 0 0-.733-.009c-.707 0-1.259.096-1.675.309a1.686 1.686 0 0 0-.679.622c-.258.42-.374.995-.374 1.752v1.297h3.919l-.673 3.667h-3.246v7.98z"></path></svg></a>
      <a class="share-btn" href="https://social-plugins.line.me/lineit/share?url=${url}" target="_blank" rel="noopener" aria-label="${label}: LINE"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19.365 9.863c.349 0 .63.285.63.631 0 .345-.281.63-.63.63H17.61v1.125h1.755c.349 0 .63.283.63.63 0 .344-.281.629-.63.629h-2.386c-.345 0-.627-.285-.627-.629V8.108c0-.345.282-.63.63-.63h2.386c.346 0 .627.285.627.63 0 .349-.281.63-.63.63H17.61v1.125h1.755zm-3.855 3.016c0 .27-.174.51-.432.596-.275.091-.52-.008-.709-.219l-2.443-3.317v2.94c0 .344-.279.629-.631.629-.346 0-.626-.285-.626-.629V8.108c0-.27.173-.51.43-.595.254-.09.51.001.689.221l2.462 3.33V8.108c0-.345.282-.63.63-.63.345 0 .63.285.63.63v4.771zM9.769 8.108v4.771c0 .344-.282.629-.631.629-.345 0-.627-.285-.627-.629V8.108c0-.345.282-.63.63-.63.346 0 .628.285.628.63zm-2.466 5.4H4.917c-.345 0-.63-.285-.63-.629V8.108c0-.345.285-.63.63-.63.348 0 .63.285.63.63v4.141h1.756c.348 0 .629.283.629.63 0 .344-.282.629-.629.629M24 10.314C24 4.943 18.615.572 12 .572S0 4.943 0 10.314c0 4.811 4.27 8.842 10.035 9.608.391.082.923.258 1.058.59.12.301.079.766.038 1.08l-.164 1.02c-.045.301-.24 1.186 1.049.645 1.291-.539 6.916-4.078 9.436-6.975C23.176 14.393 24 12.458 24 10.314"></path></svg></a>
      <button class="share-btn share-copy-btn" type="button" data-copy-url="${esc(canonical)}" aria-label="${lang === 'en' ? 'Copy URL' : 'URLをコピー'}">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 7h11v14H8zM5 17H3V3h12v2"></path></svg>
      </button>
      ${storyButton}
    </div>`;
}

function festivalHeroDateHtml(edition, lang = 'ja', ended = false) {
  const start = String(edition?.DATE_START || '');
  const end = String(edition?.DATE_END || '');
  if (!ISO_DATE.test(start)) return ended ? `<span class="festival-ended-label">${lang === 'en' ? 'ENDED' : '終了'}</span>` : '';
  const label = ended ? `<span class="festival-ended-label">${lang === 'en' ? 'ENDED' : '終了'}</span>` : '';
  const withLabel = (date) => `<span class="detail-date-text">${date}</span>${label}`;
  const months = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
  const parts = (value) => {
    const [year, month, day] = value.split('-').map(Number);
    return { year, month, day, monthName: months[month - 1] };
  };
  const first = parts(start);
  if (!ISO_DATE.test(end) || end === start) {
    return withLabel(`<time datetime="${start}">${first.monthName} ${first.day}, ${first.year}</time>`);
  }
  const last = parts(end);
  if (first.year === last.year && first.month === last.month) {
    return withLabel(`<time datetime="${start}">${first.monthName} ${first.day}</time> — <time datetime="${end}">${last.day}, ${last.year}</time>`);
  }
  if (first.year === last.year) {
    return withLabel(`<time datetime="${start}">${first.monthName} ${first.day}</time> — <time datetime="${end}">${last.monthName} ${last.day}, ${last.year}</time>`);
  }
  return withLabel(`<time datetime="${start}">${first.monthName} ${first.day}, ${first.year}</time> — <time datetime="${end}">${last.monthName} ${last.day}, ${last.year}</time>`);
}

function festivalShortDateText(edition, lang = 'ja') {
  const start = String(edition?.DATE_START || '');
  const end = String(edition?.DATE_END || '');
  if (!ISO_DATE.test(start)) return '';
  const [, startMonth, startDay] = start.split('-').map(Number);
  const formatMonth = (month) => lang === 'en'
    ? ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][month - 1]
    : String(month);
  if (!ISO_DATE.test(end) || end === start) return `${formatMonth(startMonth)}.${startDay}`;
  const [, endMonth, endDay] = end.split('-').map(Number);
  if (startMonth === endMonth) return `${formatMonth(startMonth)}.${startDay}–${endDay}`;
  return `${formatMonth(startMonth)}.${startDay}–${formatMonth(endMonth)}.${endDay}`;
}

function storyEditionDateText(edition) {
  const start = String(edition?.DATE_START || '');
  const end = String(edition?.DATE_END || '');
  if (!ISO_DATE.test(start)) return '';
  const [sy, sm, sd] = start.split('-');
  if (!ISO_DATE.test(end) || end === start) return `${sy}.${sm}.${sd}`;
  const [ey, em, ed] = end.split('-');
  return sy === ey ? `${sy}.${sm}.${sd} – ${em}.${ed}` : `${sy}.${sm}.${sd} – ${ey}.${em}.${ed}`;
}

function festivalPageV2Body({ f, editions, lineupsByEdition, programs = [], artistsById, allArtistsById, lang, name, canonical, summary, faqItems, relatedHtml, relatedArticles, lineupEdition, ended, endedNotice, allFestivals, editionsByFestival, modified, programResolution: resolvedProgramLayout = null }) {
  const prefix = lang === 'en' ? '/en' : '';
  const hubHref = `${prefix}/festivals.html`;
  const currentEdition = lineupEdition || editions[0];
  const dateHtml = festivalHeroDateHtml(currentEdition, lang, ended);
  const locationName = currentEdition
    ? editionLocationName(currentEdition, lang)
    : localizedValue(f.location, f.location_ja, '', lang);
  const locationRegion = lang === 'en' ? placeEn(currentEdition?.PREF || f.city) : placeJa(currentEdition?.PREF || f.city);
  const locationParts = [locationName, locationRegion].filter(Boolean);
  const location = locationParts.filter((part, index) => index === 0 || !String(locationParts[0]).toLowerCase().includes(String(part).toLowerCase())).join(' · ');
  const hasGeo = !!String(currentEdition?.LAT || '').trim() && !!String(currentEdition?.LNG || '').trim()
    && Number.isFinite(Number(currentEdition.LAT)) && Number.isFinite(Number(currentEdition.LNG));
  const mapQuery = hasGeo
    ? `${Number(currentEdition.LAT)},${Number(currentEdition.LNG)}`
    : [locationName, locationRegion].filter(Boolean).join(' ');
  const mapUrl = mapQuery ? `https://maps.google.com/?q=${encodeURIComponent(mapQuery)}` : '';
  const genres = (Array.isArray(f.genre) ? f.genre : String(f.genre || '').split('/'))
    .map((genre) => String(genre).trim()).filter(Boolean);
  const heroImage = f.image || f.flyer;
  const featureStory = [...(relatedArticles || [])].sort((a, b) => String(b.publishedAt || b.date || '').localeCompare(String(a.publishedAt || a.date || '')))[0];
  const featureStoryTitle = featureStory ? stripTitleMarkdown(lang === 'en' ? (featureStory.title_en || featureStory.title) : featureStory.title) : '';
  const featureStoryTitleParts = splitArticleTitle(featureStoryTitle);
  const festivalSubText = (text) => lang === 'ja' ? clauseBreaks(text) : esc(text);
  const heroSub = featureStoryTitleParts.sub
    ? `<p class="festival-hero-sub">${festivalSubText(featureStoryTitleParts.sub)}</p>`
    : '';
  const heroHtml = heroImage ? `<div class="detail-hero-image">
        <img ${dimensionAttrs(heroImage)} src="/${String(heroImage).replace(/^\//, '')}"${heroSrcsetAttr(heroImage, festivalHeroSizes(heroImage))} alt="${esc(name)}" fetchpriority="high" decoding="async"${imagePositionStyle(f)}>
      </div>` : '<div class="detail-hero-image detail-hero-gradient" aria-hidden="true"></div>';
  const official = f.url
    ? `<a class="btn festival-official-link" href="${esc(safeUrl(f.url))}" target="_blank" rel="noopener">Official site ↗</a>`
    : '';
  const tickets = currentEdition?.TICKETURL
    ? `<a class="btn2 festival-ticket-link" href="${esc(safeUrl(currentEdition.TICKETURL))}" target="_blank" rel="noopener">Tickets</a>`
    : '';
  const instagram = f.instagram
    ? `<a class="btn2 festival-social-link" href="${esc(safeUrl(f.instagram))}" target="_blank" rel="noopener" aria-label="Instagram">Instagram</a>`
    : '';
  const lineupRows = currentEdition ? (lineupsByEdition.get(currentEdition.EDITION_ID) || []) : [];
  const programResolution = resolvedProgramLayout || (currentEdition ? FestivalPrograms.resolveLayout({ edition: currentEdition, programs, lineups: lineupRows }) : { layout: null, warnings: [] });
  const programLayout = programResolution.layout;
  programResolution.warnings.forEach((warning) => console.warn(`⚠️ ${name}: ${warning}`));
  const programModel = programLayout ? FestivalPrograms.buildModel({ layout: programLayout, edition: currentEdition, programs, lineups: lineupRows, lang }) : null;
  const programHelpers = {
    esc,
    lang,
    slotHtml: (row) => lineupSlotHtml(row, artistsById, allArtistsById, lang),
    gridSlotHtml: (row) => lineupSlotHtml(row, artistsById, allArtistsById, lang).replace(/ data-lineup-slot(?![\w-])/g, ''),
    thumbHtml: (row) => lineupArtistImageHtml(row, artistsById, allArtistsById),
    artistHref: (id) => `${lang === 'en' ? '/en' : ''}/artists/${encodeURIComponent(id)}.html`,
    t: (key) => key,
  };
  const lineupCount = lineupRows.length;
  const firstYear = editions.map((edition) => editionKeyParts(editionIdentifier(edition)).year).filter(Boolean).sort((a, b) => a - b)[0] || '';
  const flyerPick = pickFlyer(f, currentEdition, editions);
  const flyerAlt = flyerPick.edition ? `${name} ${flyerPick.edition} Flyer` : `${name} Flyer`;
  const flyer = flyerPick.src ? `<div class="detail-flyer-col">
        <div class="mono red festival-overview-label">Flyer</div>
        <div class="detail-flyer-image"><img ${dimensionAttrs(flyerPick.src)} src="/${String(flyerPick.src).replace(/^\//, '')}"${flyerSrcsetAttr(flyerPick.src)} alt="${esc(flyerAlt)}" loading="lazy"></div>
      </div>` : '';
  const lineupGroups = festivalLineupGroupsHtml(currentEdition ? [currentEdition] : [], lineupsByEdition, artistsById, allArtistsById, lang);
  const pastEditions = currentEdition ? editions.filter((edition) => edition.EDITION_ID !== currentEdition.EDITION_ID) : editions;
  const pastLineupGroups = festivalLineupGroupsHtml(pastEditions, lineupsByEdition, artistsById, allArtistsById, lang);
  const historyHtml = festivalEditionsTimelineHtml(editions, lang);
  const faqDetailsHtml = festivalFaqDetailsHtml(faqItems, lang);
  const shareExcerpt = location || truncate(stripTags(lang === 'en' ? (f.desc_en || f.desc) : (f.desc || f.desc_en)), 80);
  const shareHtml = `<section class="festival-share-section">${festivalShareButtons(name, canonical, lang, { kind: 'festival', category: 'FESTIVAL', date: storyEditionDateText(currentEdition), excerpt: shareExcerpt, image: f.image || f.flyer })}</section>`;
  const hasDescription = !!String(f.desc || f.desc_en || '').trim();
  const description = hasDescription ? bilingualBody(f.desc, f.desc_en, lang, 'festival-description-inline') : '';
  const overviewDescription = description || (summary ? `<p class="festival-summary">${esc(summary)}</p>` : '');
  const featureStoryHref = featureStory ? `${lang === 'en' ? '/en' : ''}/articles/${featureStory.id}.html` : '';
  const featureStoryHtml = featureStory ? `<a class="festival-feature-story" href="${featureStoryHref}">
        <span class="mono red">Feature story</span>
        ${featureStory.image ? (() => { const image = articleWideImagePath(featureStory.image, featureStory.imagePosition); return `<img ${dimensionAttrs(image)} src="/${image}"${articleWideSrcsetAttr(featureStory.image, featureStory.imagePosition, '(max-width: 900px) calc(100vw - 32px), 520px')} alt="" loading="lazy" decoding="async">`; })() : ''}
        <span class="festival-feature-story-title">${esc(featureStoryTitleParts.short)}</span>${featureStoryTitleParts.sub ? `<span class="festival-feature-story-sub">${festivalSubText(featureStoryTitleParts.sub)}</span>` : ''}
        <span class="mono red">Read →</span>
      </a>` : '';
  const actionButtons = [official, tickets,
    `<button class="btn2 festival-save" type="button" data-festival-save="${esc(f.id)}" aria-pressed="false">Save</button>`,
    instagram].filter(Boolean).join('');
  const shortDate = festivalShortDateText(currentEdition, lang) || String(f.date || '').replace(/-/g, '.');
  const statusLabel = ended ? 'ARCHIVE' : 'UPCOMING';
  const statusClass = ended ? '' : 'red';
  const typeLabel = f.type === 'rave' ? 'RAVE' : 'FESTIVAL';
  const programFact = programModel ? FestivalPrograms.renderFactCell(programModel, programHelpers) : '';
  const journeyPlaces = programModel && programLayout === 'journey' ? [...new Set(programModel.programs.map(p => String(p.PLACE || '').trim()).filter(Boolean))] : [];
  const journeyLocation = journeyPlaces.length
    ? (lang === 'en'
      ? `${placeEn(currentEdition?.PREF || f.city)} (${journeyPlaces.length} places)`
      : `${placeJa(currentEdition?.PREF || f.city)}（${journeyPlaces.length}か所）`)
    : '';
  const festivalFactsHtml = `<section class="festival-facts facts${programFact ? ' has-program-fact' : ''}" aria-label="Festival facts">
        <div class="fact"><span class="mono">Date</span><span class="disp fact-big fact-date">${esc(shortDate)}</span><span class="mono">${esc(String(currentEdition?.DATE_START || '').slice(0, 4))}</span></div>
        <div class="fact"><span class="mono">Location</span><b>${programLayout === 'journey' && journeyLocation ? esc(journeyLocation) : (locationName ? clauseBreaks(locationName) : '—')}</b>${mapUrl ? `<a class="mono red" href="${esc(safeUrl(mapUrl))}" target="_blank" rel="noopener">Map ↗</a>` : ''}</div>
        <div class="fact"><span class="mono">Prefecture</span><b>${esc(locationRegion || '—')}</b><span class="mono">Japan</span></div>
        <div class="fact"><span class="mono">Genre</span><b>${esc(genres.join(' / ') || '—')}</b></div>
        <div class="fact"><span class="mono">Lineup</span><span class="disp fact-big">${lineupCount}</span><span class="mono">artists</span></div>${programFact ? `\n        ${programFact}` : ''}
        <div class="fact"><span class="mono">Editions</span><span class="disp fact-big">${editions.length}</span><span class="mono">since ${esc(String(firstYear || '—'))}</span></div>
      </section>`;
  const locationMapHtml = hasGeo
    ? `<div class="festival-map tj-map" data-lat="${esc(String(Number(currentEdition.LAT)))}" data-lng="${esc(String(Number(currentEdition.LNG)))}" data-map-label="${esc(location || name)}" data-map-status="loading" aria-label="${esc(lang === 'en' ? 'Map for ' + (location || name) : (location || name) + ' の地図')}">
        <div class="festival-map-surface"></div>
        <svg class="tj-map-filter-defs" width="0" height="0" aria-hidden="true" focusable="false" style="position:absolute;width:0;height:0;overflow:hidden">
          <filter id="tj-map-osm-dark" color-interpolation-filters="sRGB">
            <feColorMatrix type="matrix" values="-0.494 -0.117 0.447 0 0.209  -0.640 -0.152 0.580 0 0.255  -0.753 -0.179 0.682 0 0.290  0 0 0 1 0"/>
          </filter>
        </svg>
        <span class="festival-map-dot festival-map-fallback-dot" aria-hidden="true"></span>
        ${mapUrl ? `<a class="festival-map-link mono" href="${esc(safeUrl(mapUrl))}" target="_blank" rel="noopener">Google Maps ↗</a>` : ''}
      </div>
      <script src="/map-tiles.js?v=${MAP_TILES_JS_VERSION}" defer></script>
      <script src="/festival-map.js?v=${FESTIVAL_MAP_JS_VERSION}" defer></script>`
    : '';
  const lineupHeadingMeta = programModel
    ? `${esc(editionLabel(editionIdentifier(currentEdition)) || '')} · ${programModel.lineups.length} ACTS · ${programLayout === 'timetable' ? `${new Set(programModel.groups.map((group) => group.stage).filter(Boolean)).size} STAGES` : `${programModel.programs.filter((program) => String(program.TYPE || '').toLowerCase() === 'show').length} SHOWS`}`
    : esc(editionLabel(editionIdentifier(currentEdition)) || '');
  const lineupEditionAttr = programModel ? ` data-edition-id="${esc(currentEdition?.EDITION_ID || '')}"` : '';
  const currentLineupPanel = `<section class="festival-tab-panel festival-program-section" id="lineup"${lineupEditionAttr} data-festival-panel="lineup" role="tabpanel" aria-labelledby="festival-tab-lineup">
      <div class="festival-panel-heading"><h2 class="disp">${sectionHeadingHtml('lineup', lang)}</h2><span class="mono">${lineupHeadingMeta}</span></div>
      ${programModel ? FestivalPrograms.renderLineupGroups(programModel, programHelpers) : (lineupGroups || `<p class="festival-empty mono">${lang === 'en' ? 'Lineup information is not available.' : '出演者情報はありません。'}</p>`)}
    </section>`;
  const programHeadingMeta = programLayout === 'journey'
    ? `${esc(FestivalPrograms.formatDateRange({ DATE: currentEdition?.DATE_START, DATE_END: currentEdition?.DATE_END }) || '')} · ${esc(lang === 'en' ? placeEn(currentEdition?.PREF || f.city) : placeJa(currentEdition?.PREF || f.city))} · ${journeyPlaces.length} PLACES`
    : `${lang === 'en' ? 'Days' : '日程'} × ${programLayout === 'timetable' ? (lang === 'en' ? 'stages' : 'ステージ') : (lang === 'en' ? 'spaces' : '空間')} · ${esc(editionLabel(editionIdentifier(currentEdition)) || '')}`;
  const programPanel = programModel ? `<section class="festival-tab-panel festival-program-section" id="${programLayout === 'timetable' ? 'timetable' : 'programs'}" data-festival-panel="${programLayout === 'timetable' ? 'timetable' : 'programs'}" role="tabpanel" aria-labelledby="festival-tab-${programLayout === 'timetable' ? 'timetable' : 'programs'}"><div class="festival-panel-heading"><h2 class="disp">${sectionHeadingHtml(programLayout === 'timetable' ? 'timetable' : 'programs', lang)}</h2><span class="mono">${programHeadingMeta}</span></div>${FestivalPrograms.renderProgramsPanel(programModel, programHelpers)}</section>` : '';
  const editionsPanel = `<section class="festival-tab-panel festival-editions-v2" id="editions" data-festival-panel="editions" role="tabpanel" aria-labelledby="festival-tab-editions">
      <div class="festival-panel-heading"><h2 class="disp">${sectionHeadingHtml('editions', lang)}</h2><span class="mono">${editions.length} ${lang === 'en' ? 'indexed' : '開催回'}</span></div>
      <div class="festival-edition-rows">${editions.map((edition) => {
        const editionStatus = String(edition.STATUS || '').trim().toLowerCase();
        const editionEnded = editionStatus === 'finished' || (ISO_DATE.test(String(edition.DATE_END || edition.DATE_START || '')) && String(edition.DATE_END || edition.DATE_START) < jstToday());
        const place = editionPlace(edition, lang);
        return `<div class="festival-edition-row"><span class="disp festival-edition-year">${esc(editionLabel(editionIdentifier(edition)) || edition.EDITION_ID)}</span><span class="festival-edition-name">${esc(name)} ${esc(editionLabel(editionIdentifier(edition)) || '')}</span><span class="festival-edition-place">${esc(place || '—')}</span><span class="mono ${editionEnded ? '' : 'red'}">${editionEnded ? 'ARCHIVE' : 'UPCOMING'}</span></div>`;
      }).join('')}</div>
      ${pastLineupGroups ? `<div class="festival-past-lineups"><h3 class="mono red">${lang === 'en' ? 'Past lineups' : '過去の出演者'}</h3>${pastLineupGroups}</div>` : ''}
      ${historyHtml || ''}
    </section>`;
  const storiesPanel = relatedHtml ? `<section class="festival-tab-panel festival-stories-panel" id="stories" data-festival-panel="stories" role="tabpanel" aria-labelledby="festival-tab-stories"><div class="festival-panel-heading"><h2 class="disp">${sectionHeadingHtml('stories', lang)}</h2><span class="mono">${relatedArticles.length}</span></div>${relatedHtml}</section>` : '';

  const body = `<article class="festival-detail-page festival-design-v2">
  <div class="festival-detail-inner">
    <header class="festival-detail-hero">
      ${heroHtml}
      <div class="festival-hero-fav" data-festival-fav="${esc(f.id)}"></div>
      <div class="festival-hero-overlay"><div class="wrap">
        <div class="festival-hero-meta"><span class="pill">${typeLabel}</span><span class="mono ${statusClass}">${statusLabel}${editionLabel(editionIdentifier(currentEdition)) ? ` · ${esc(editionLabel(editionIdentifier(currentEdition)))}` : ''}</span></div>
        <h1 class="disp festival-hero-title">${esc(name)}</h1>${heroSub}
      </div></div>
    </header>

    <div class="wrap festival-content">
      ${festivalFactsHtml}

      ${endedNotice ? `<p class="festival-ended-notice mono">${esc(endedNotice)}</p>` : ''}
      <div class="festival-actions"><div class="festival-action-buttons">${actionButtons}</div>${relatedArticles.length ? `<span class="mono festival-shared">Shared by ${relatedArticles.length} ${relatedArticles.length === 1 ? 'story' : 'stories'} on Techno Japan</span>` : ''}</div>

      <nav class="tabs festival-tabs" role="tablist" aria-label="Festival details">
        <button class="tab is-active" id="festival-tab-overview" type="button" role="tab" data-festival-tab="overview" aria-controls="overview" aria-selected="true" tabindex="0">${sectionHeadingHtml('overview', lang)}</button>${programModel ? `\n        <button class="tab" id="festival-tab-${programLayout === 'timetable' ? 'timetable' : 'programs'}" type="button" role="tab" data-festival-tab="${programLayout === 'timetable' ? 'timetable' : 'programs'}" aria-controls="${programLayout === 'timetable' ? 'timetable' : 'programs'}" aria-selected="false" tabindex="-1">${sectionHeadingHtml(programLayout === 'timetable' ? 'timetable' : 'programs', lang)}</button>` : ''}
        <button class="tab" id="festival-tab-lineup" type="button" role="tab" data-festival-tab="lineup" aria-controls="lineup" aria-selected="false" tabindex="-1">${sectionHeadingHtml('lineup', lang)}</button>
        <button class="tab" id="festival-tab-editions" type="button" role="tab" data-festival-tab="editions" aria-controls="editions" aria-selected="false" tabindex="-1">${sectionHeadingHtml('editions', lang)}</button>
        ${relatedHtml ? `<button class="tab" id="festival-tab-stories" type="button" role="tab" data-festival-tab="stories" aria-controls="stories" aria-selected="false" tabindex="-1">${sectionHeadingHtml('stories', lang)}</button>` : ''}
      </nav>

      <section class="festival-tab-panel festival-overview-panel" id="overview" data-festival-panel="overview" role="tabpanel" aria-labelledby="festival-tab-overview">
        <div class="festival-overview-grid">
          <div class="festival-overview-copy">${overviewDescription}${flyer ? `<div class="festival-flyer-wrap">${flyer}</div>` : ''}</div>
          <aside class="festival-access"><div class="festival-panel-heading"><h2 class="mono red">${sectionHeadingHtml('access', lang)}</h2></div>${locationMapHtml}<span class="mono">${esc(location || '—')}</span>${featureStoryHtml}</aside>
        </div>
        ${faqDetailsHtml || ''}
      </section>${programPanel ? `\n      ${programPanel}` : ''}
      ${currentLineupPanel}
      ${editionsPanel}
      ${storiesPanel}
    </div>

    <div class="wrap festival-lower-content">
      ${shareHtml}
      ${festivalRelatedCardsForPage(f, lang, allFestivals, editionsByFestival)}
      ${updatedLabel(modified, lang)}
      <div class="article-footer"><a class="detail-back" href="${hubHref}" data-festival-hub-back="${hubHref}" style="margin:0"><span class="arrow"></span> BACK TO FESTIVALS</a></div>
    </div>
  </div>
</article>`;
  // ACCESS があればタイル用スクリプトは読み込み済み。経路の全地点が座標未定なら地図自体がない。
  const needsRouteTiles = programLayout === 'journey' && !hasGeo && programPanel.includes('class="festival-route-map tj-map"');
  return { body, needsRouteTiles };
}

function programResolutionForEdition(programs, edition, lineupsByEdition) {
  return FestivalPrograms.resolveLayout({ edition, programs, lineups: lineupsByEdition.get(edition?.EDITION_ID) || [] }).layout;
}

function festivalPage(f, festivalEditions, lineupsByEdition, artistsById, allArtistsById, articles, allFestivals = [], editionsByFestival = new Map(), lang = 'ja', programs = []) {
  const prefix = lang === 'en' ? '/en' : '';
  const altHref = (lang === 'ja' ? '/en' : '') + `/festivals/${f.id}.html`;
  const name = lang === 'en' ? (f.name_en || f.name) : f.name;
  const nameJa = String(f.name_ja || '').trim();
  const seoName = lang === 'ja' && nameJa && nameJa !== name ? `${name}（${nameJa}）` : name;
  const bodyDesc = lang === 'en' ? (f.desc_en || f.desc) : (f.desc || f.desc_en);
  const canonical = `${BASE}${prefix}/festivals/${f.id}.html`;
  const desc = bodyDesc || (lang === 'en'
    ? `${name} — edition history and information for a techno / house festival in Japan.`
    : `${name}の開催履歴・基本情報。日本のテクノ／ハウスのフェスティバル情報。`);
  const image = absUrl(f.image || f.flyer);

  // このフェスに紐づく記事（ARTICLES.festivalId で関連付け）
  const related = (articles || []).filter((a) => a.festivalId === f.id && isArticleLive(a));
  const relatedHtml = related.length
    ? relatedStoryCardsHtml(related, lang, { forceEnglishPath: true, compactDate: true, wide: true, heading: sectionHeadingHtml('stories', lang), clauseBreakSub: true })
    : '';

  const editions = [...festivalEditions].sort((a, b) => {
    const ap = editionKeyParts(editionIdentifier(a)), bp = editionKeyParts(editionIdentifier(b));
    return bp.year - ap.year || bp.seq - ap.seq || String(b.DATE_START || '').localeCompare(String(a.DATE_START || ''));
  });
  const modified = contentDate('festival', f.id, CONTENT_SNAPSHOTS.get(`festival:${f.id}`));
  const latestEdition = editions[0];
  const ended = isEndedFestival(editions);
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const lineupEdition = editions.find((ed) => {
    const end = String(ed.DATE_END || ed.DATE_START || '');
    return ISO_DATE.test(end) && new Date(`${end}T23:59:59`) >= today;
  }) || latestEdition;
  const currentEdition = lineupEdition;
  const lineupRows = lineupEdition ? (lineupsByEdition.get(lineupEdition.EDITION_ID) || []) : [];
  const lineupActs = lineupRows.map((row) => {
    if (isCompositeLineup(row)) return String(row.ACT_LABEL || '').trim();
    const id = lineupArtistIds(row)[0];
    const artist = id ? artistsById.get(id) : null;
    return artist ? (lang === 'en' ? (artist.name_en || artist.name) : artist.name) : String(row.ACT_LABEL || '').trim();
  }).filter(Boolean);
  const lineupCount = lineupRows.length;
  const hasLineup = lineupCount >= 3;
  const year = String(currentEdition?.EDITION || '').match(/^\d{4}/)?.[0] || '';
  const prefRaw = currentEdition?.PREF || f.city || '';
  const pref = lang === 'en' ? placeEn(prefRaw) : placeJa(prefRaw);
  const festivalTypeJa = f.type === 'rave' ? 'テクノ・レイヴ' : 'テクノ・野外フェス';
  const festivalTypeEn = f.type === 'rave' ? 'Rave' : 'Festival';
  const nameYear = `${seoName}${year ? ` ${year}` : ''}`;
  /* 指名検索（フェス名＋年）に「日程・出演者・チケット」で応える。長い名前では
     種別を先に削り、日程・チケットと地名は最後まで残す。 */
  const titleName = nameJa || name;
  const titleNameYear = `${titleName}${year ? ` ${year}` : ''}`;
  const jaCandidates = ended ? [
    `${seoName}｜次回開催情報・過去の出演者（${pref || '日本'}）— TECHNO JAPAN`,
    `${seoName}｜次回開催情報・過去の出演者 — TECHNO JAPAN`,
  ] : [
    ...(hasLineup ? [
    `${titleNameYear}｜出演者・日程・チケット（${pref || '日本'}）— TECHNO JAPAN`,
      `${titleNameYear}｜出演者・日程・チケット — TECHNO JAPAN`,
    ] : []),
    `${titleNameYear}｜${pref || '日本'}の${festivalTypeJa} 日程・チケット — TECHNO JAPAN`,
    `${titleNameYear}｜${pref || '日本'}の${festivalTypeJa} — TECHNO JAPAN`,
    `${titleNameYear}｜${pref || '日本'} 日程・チケット — TECHNO JAPAN`,
  ];
  const enCandidates = ended ? [
    `${name} — Next Edition & Past Lineups | TECHNO JAPAN`,
    `${name} — Next Edition | TECHNO JAPAN`,
    `${name} | TECHNO JAPAN`,
  ] : [
    ...(hasLineup ? [`${nameYear} — Lineup, Dates & Tickets (${pref || 'Japan'}) | TECHNO JAPAN`] : []),
    `${nameYear} — Lineup, Dates & Tickets | TECHNO JAPAN`,
    `${nameYear} | TECHNO JAPAN`,
  ];
  const title = lang === 'en'
    ? truncate(enCandidates.find((t) => t.length <= 65) || enCandidates[enCandidates.length - 1], 65)
    : truncate(jaCandidates.find((t) => t.length <= 60) || jaCandidates[jaCandidates.length - 1], 60);
  const editionDate = currentEdition
    ? (lang === 'en'
        ? fmtMetaDateEn(currentEdition.DATE_START, currentEdition.DATE_END)
        : fmtMetaDateJa(currentEdition.DATE_START, currentEdition.DATE_END))
    : '';
  const editionLocation = currentEdition ? editionLocationName(currentEdition, lang) : '';
  const metaLead = ended && editionDate && editionLocation
    ? (lang === 'en'
        ? `${name} has been held in ${pref || 'Japan'}. The latest edition took place on ${editionDate} at ${editionLocation}. `
        : `${seoName}は${pref || '日本'}で開催されてきた${festivalTypeJa}。直近は${editionDate}に${editionLocation}で開催。`)
    : editionDate && editionLocation
    ? (lang === 'en'
        ? (hasLineup
            ? `${editionDate}, ${editionLocation} (${pref || 'Japan'}). Lineup: ${lineupActs.slice(0, 5).join(', ')}${Math.max(0, lineupCount - 5) ? ` and ${Math.max(0, lineupCount - 5)} more.` : '.'}`
            : `${editionDate} at ${editionLocation}, ${pref || 'Japan'}. `)
        : (hasLineup
            ? `${seoName} ${year}は${editionDate}、${editionLocation}（${pref || '日本'}）で開催。出演は${lineupActs.slice(0, 5).join('、')}${Math.max(0, lineupCount - 5) ? `ほか${Math.max(0, lineupCount - 5)}組` : ''}。`
            : `${editionDate}、${editionLocation}（${pref || '日本'}）で開催。`))
    : '';
  const metaFallback = lang === 'en'
    ? `${name} — edition history and information for a techno / house festival in Japan.`
    : `${name}の開催履歴・基本情報。日本のテクノ／ハウスのフェスティバル情報。`;
  const metaDescSource = ended
    ? `${metaLead}${bodyDesc || metaFallback}`
    : hasLineup
    ? `${metaLead}${bodyDesc || metaFallback}`
    : (lang === 'ja' && seoName !== name
      ? `${seoName}は、${editionDate && editionLocation ? `${editionDate}、${editionLocation}（${pref || '日本'}）で開催。` : ''}${bodyDesc || '開催履歴・基本情報。日本のテクノ／ハウスのフェスティバル情報。'}`
      : `${metaLead}${bodyDesc || metaFallback}`);
  const metaDesc = truncate(metaDescSource, hasLineup ? 120 : 160);
  const summary = festivalSummary(f, currentEdition, name, lang);
  const faqItems = AUTO_FAQ.festival ? festivalFaqItems(editions, lineupsByEdition, artistsById, allArtistsById, seoName, lang, lineupEdition) : [];
  const performers = dedupePerformers(
    editions.flatMap((ed) => lineupsByEdition.get(ed.EDITION_ID) || [])
    .flatMap((row) => lineupPerformerLd(row, artistsById, allArtistsById, lang)).filter(Boolean));
  const sameAs = [f.url, f.instagram]
    .map((value) => String(value || '').trim())
    .filter((value, index, values) => value && values.indexOf(value) === index);
  /* 親の Festival ノードにも startDate / location を持たせる。

     日付・会場は開催回（subEvent）にだけ書く設計だったが、Google は
     親ノードを独立した Event アイテムとして評価するため、親が
     「startDate なし / location なし」の**無効アイテム**として
     Search Console に積まれていた（2026-08-27 実測: 無効14件。
     subEvent 側は有効12件と別勘定。クロールが進めば全フェスに広がる）。

     値は開催回があれば最新回（editions[0]）から、無ければ FESTIVALS の
     date（"開始/終了" の範囲形式）と location / address / lat / lng から取る。
     どちらも無いフェスは従来どおり出さない（嘘の値は書かない）。 */
  const parentDates = (() => {
    if (currentEdition) {
      return {
        ...(ISO_DATE.test(String(currentEdition.DATE_START || '')) ? { startDate: currentEdition.DATE_START } : {}),
        endDate: ISO_DATE.test(String(currentEdition.DATE_END || '')) ? currentEdition.DATE_END : currentEdition.DATE_START,
      };
    }
    const [ds, de] = String(f.date || '').split('/');
    return {
      ...(ISO_DATE.test(String(ds || '')) ? { startDate: ds } : {}),
      ...(ISO_DATE.test(String(de || '')) ? { endDate: de } : (ISO_DATE.test(String(ds || '')) ? { endDate: ds } : {})),
    };
  })();
  const parentLocation = currentEdition
    ? editionLocationLd(currentEdition, lang)
    : ((f.location || f.city) ? {
        '@type': 'Place',
        name: localizedValue(f.location, f.location_ja, '', lang) || f.city || 'Japan',
        address: {
          '@type': 'PostalAddress',
          addressRegion: f.city || '',
          addressCountry: 'JP',
          ...(f.address ? { streetAddress: f.address } : {}),
        },
        ...(f.lat && f.lng ? { geo: { '@type': 'GeoCoordinates', latitude: f.lat, longitude: f.lng } } : {}),
      } : null);
  const parentTicketUrl = [currentEdition?.TICKETURL, f.ticketUrl, f.ticket_url, f.tickets]
    .map((value) => String(value || '').trim()).find(Boolean) || '';
  const parentOfficialUrl = safeUrl(f.url);
  const currentProgramResolution = currentEdition
    ? FestivalPrograms.resolveLayout({
      edition: currentEdition,
      programs,
      lineups: lineupsByEdition.get(currentEdition.EDITION_ID) || [],
    })
    : { layout: null, warnings: [] };
  const programLayoutForPage = currentProgramResolution.layout;

  const subEvents = editions.map((ed) => ({
    edition: ed,
    event: editionEventLd({
      festival: f,
      edition: ed,
      editions,
      lang,
      idSuffix: `#edition-${encodeURIComponent(ed.EDITION_ID)}`,
      includeUrl: false,
      programs: ed.EDITION_ID === currentEdition?.EDITION_ID && ['programs', 'journey'].includes(programLayoutForPage)
        ? programs : [],
    }),
  })).filter(({ event }) => event).map(({ edition: ed, event }) => ({
    ...event,
    ...((lineupsByEdition.get(ed.EDITION_ID) || []).map((row) => lineupPerformerLd(row, artistsById, allArtistsById, lang)).filter(Boolean).length
      ? { performer: (lineupsByEdition.get(ed.EDITION_ID) || []).flatMap((row) => lineupPerformerLd(row, artistsById, allArtistsById, lang)).filter(Boolean) }
      : {}),
    /* image / description は SC で「任意項目なし」警告が各11件出ていた（2026-08-27）。
       開催回に固有の画像・説明は無いので、フェス本体のものを渡す。 */
    image: [image],
    ...(desc ? { description: desc } : {}),
    /* 現地開催であることを明示する。Google / AI 検索が「配信のみ」と
       誤解しないための項目で、無いと Event のリッチリザルトで警告になる。
       このサイトが扱うのは屋外フェスとクラブ公演だけなので、
       全件 Offline で事実として正しい。2026-08-15 追加（AUDIT §9-90）。 */
    eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode',
    ...(ed.TICKETURL ? { offers: { '@type': 'Offer', url: ed.TICKETURL } } : {}),
  }));

  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'Festival',
    '@id': `${BASE}/festivals/${encodeURIComponent(f.id)}.html#festival`,
    name: name,
    ...(nameJa && nameJa !== name ? { alternateName: nameJa } : {}),
    description: desc,
    inLanguage: lang,
    image: [image],
    url: canonical,
    ...(modified ? { dateModified: modified } : {}),
    ...parentDates,
    ...(parentLocation ? { location: parentLocation } : {}),
    eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode',
    eventStatus: editionStatusLd(currentEdition?.STATUS) || 'https://schema.org/EventScheduled',
    /* 親ノードにも offers。subEvent だけだと親が「チケット情報なし」の Event として評価される（2026-09-28 GSC/GA4 分析） */
    ...(parentTicketUrl && safeUrl(parentTicketUrl) ? { offers: { '@type': 'Offer', url: safeUrl(parentTicketUrl) } } : {}),
    ...(parentOfficialUrl ? { organizer: { '@type': 'Organization', name, url: parentOfficialUrl } } : {}),
    ...(sameAs.length ? { sameAs } : {}),
    ...(performers.length ? { performer: performers } : {}),
    ...(subEvents.length ? { subEvent: subEvents } : {}),
  };

  const endedNotice = ended ? (lang === 'en' ? "The next edition hasn't been announced yet. We'll update this page." : '次回の開催は未発表です。決まり次第このページで更新します。') : '';
  const { body, needsRouteTiles } = festivalPageV2Body({ f, editions, lineupsByEdition, programs, artistsById, allArtistsById, lang, name, canonical, summary, faqItems, relatedHtml, relatedArticles: related, lineupEdition, ended, endedNotice, allFestivals, editionsByFestival, modified, programResolution: currentProgramResolution });
  const faqLd = faqItems.length ? {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faqItems.map((item) => ({
      '@type': 'Question',
      name: item.question,
      acceptedAnswer: { '@type': 'Answer', text: item.answer },
    })),
  } : null;
  const programScripts = programLayoutForPage
    ? `${needsRouteTiles ? `\n<script src="/map-tiles.js?v=${MAP_TILES_JS_VERSION}" defer></script>` : ''}\n<script src="/festival-programs.js?v=${FESTIVAL_PROGRAMS_JS_VERSION}"></script>`
    : '';
  return { file: path.join(LP_DIR, ...(lang === 'en' ? ['en', 'festivals'] : ['festivals']), `${f.id}.html`), html: page({ title, desc: metaDesc, canonical, image, ogType: 'website', jsonLd: [jsonLd, breadcrumbLd('/festivals.html', name, canonical, lang), ...(faqLd ? [faqLd] : [])], body, lang, altHref, currentKey: 'festivals', extraStyles: programLayoutForPage ? `<link rel="stylesheet" href="/festival-programs.css?v=${FESTIVAL_PROGRAMS_CSS_VERSION}">` : '', extraScripts: LANG_TOGGLE_SCRIPT + `\n<script src="/magazine.js?v=${MAGAZINE_JS_VERSION}"></script>\n<script src="/favorites.js?v=${FAVORITES_JS_VERSION}"></script>${programScripts}`, backgroundLayer: true }) };
}

/* ---------- アーティストページ ---------- */
const artistEntityId = (id) => `${BASE}/artists/${encodeURIComponent(id)}.html#artist`;
const artistSchemaType = (artist) =>
  String(artist?.schemaType || artist?.schema_type || artist?.SCHEMA_TYPE || 'person').trim().toLowerCase() === 'music-group'
    ? 'MusicGroup'
    : 'Person';
const artistMemberIds = (artist) => {
  const value = artist?.memberIds || artist?.member_ids || artist?.MEMBER_IDS || [];
  return (Array.isArray(value) ? value : String(value).split(','))
    .map((id) => String(id).trim())
    .filter(Boolean);
};

function artistGenres(artist) {
  const values = Array.isArray(artist?.genre) ? artist.genre : String(artist?.genre || '').split(/[\/·,]/);
  return values.map((genre) => String(genre).trim()).filter(Boolean);
}

function artistLinkLabel(key) {
  const labels = {
    instagram: 'Instagram',
    soundcloud: 'SoundCloud',
    bandcamp: 'Bandcamp',
    website: 'Website',
  };
  const raw = String(key || '').trim();
  return labels[raw.toLowerCase()] || `${raw.charAt(0).toUpperCase()}${raw.slice(1).toLowerCase()}`;
}

function artistNameClass(name) {
  const words = String(name || '').trim().split(/\s+/).filter(Boolean);
  const longest = Math.max(0, ...words.map((word) => [...word].length));
  if (longest > 16) return ' artist-title-longest';
  if (longest > 10) return ' artist-title-long';
  return '';
}

function artistStableHash(left, right) {
  const value = `${left}\u0000${right}`;
  let hash = 2166136261;
  for (const character of value) {
    hash ^= character.codePointAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function artistPage(a, artistsById, lang = 'ja', artistAppearances = new Map(), editionsByFestival = new Map(), articles = [], venues = [], programs = []) {
  const hubHref = `${lang === 'en' ? '/en' : ''}/artists.html`;
  const prefix = lang === 'en' ? '/en' : '';
  const altHref = (lang === 'ja' ? '/en' : '') + `/artists/${a.id}.html`;
  const name = lang === 'en' ? (a.name_en || a.name) : a.name;
  const bio = lang === 'en' ? (a.bio_en || a.bio) : (a.bio || a.bio_en);
  const canonical = `${BASE}${prefix}/artists/${a.id}.html`;
  const fromJapan = !a.country || /japan/i.test(String(a.country));
  const appearances = artistAppearances.get(String(a.id)) || [];
  const upcoming = appearances.filter((item) => item.upcoming).sort((x, y) => {
    const xDate = ISO_DATE.test(String(x.edition.DATE_START || '')) ? String(x.edition.DATE_START) : '9999-99-99';
    const yDate = ISO_DATE.test(String(y.edition.DATE_START || '')) ? String(y.edition.DATE_START) : '9999-99-99';
    return xDate.localeCompare(yDate) || String(x.festival.name || '').localeCompare(String(y.festival.name || ''));
  });
  const nearest = upcoming[0] || null;
  const nearestName = nearest ? (lang === 'en' ? (nearest.festival.name_en || nearest.festival.name) : nearest.festival.name) : '';
  const title = lang === 'en'
    ? (() => {
      const candidates = nearest
        ? [`${name} at ${nearestName} — DJ Profile | TECHNO JAPAN`, `${name} — DJ Profile & Festival Appearances | TECHNO JAPAN`, `${name} | TECHNO JAPAN`]
        : [`${name} — DJ Profile & Festival Appearances | TECHNO JAPAN`, `${name} | TECHNO JAPAN`];
      return candidates.find((candidate) => candidate.length <= 65) || candidates[candidates.length - 1];
    })()
    : (() => {
      const candidates = nearestName
        ? [`${name}｜${nearestName}出演・プロフィール — TECHNO JAPAN`, `${name}｜${nearestName}出演・プロフィール`, `${name}｜出演フェス・プロフィール — TECHNO JAPAN`, `${name}｜プロフィール`]
        : [`${name}｜DJ・アーティストのプロフィールと出演フェス — TECHNO JAPAN`, `${name}｜プロフィールと出演フェス — TECHNO JAPAN`, `${name}｜プロフィール`];
      return candidates.find((candidate) => candidate.length <= 60) || candidates[candidates.length - 1];
    })();
  const place = [a.city, a.country].filter(Boolean).join(', ');
  // bioが無い/短い時は、ジャンル・拠点入りのキーワードリッチな定型文にフォールバック
  const bioDesc = bio ? truncate(stripTags(bio), 160) : '';
  const genreTxt = String(a.genre || '').trim();
  const upcomingLead = nearest
    ? (lang === 'en'
      ? `${nearestName} (${fmtMetaDateEn(nearest.edition.DATE_START, nearest.edition.DATE_END) || 'Date TBA'}) — upcoming appearance. `
      : `${nearestName}（${fmtMetaDateJa(nearest.edition.DATE_START, nearest.edition.DATE_END) || '日程未定'}）に出演予定。`)
    : '';
  const desc = bioDesc.length >= 50 ? bioDesc : (lang === 'en'
    ? `${upcomingLead}${name}${place ? ' (' + place + ')' : ''} — ${genreTxt || 'techno / house'} DJ & artist. Profile, links and festival appearances in Japan's underground scene.`
    : `${upcomingLead}${name}${place ? '（' + place + '）' : ''} — ${genreTxt ? genreTxt + 'の' : ''}DJ／アーティスト。プロフィール・SNSリンク・日本のテクノ／ハウスシーンでの出演フェス情報。TECHNO JAPANのアーティスト名鑑。`);
  const image = absUrl(a.image);
  const links = a.links || {};
  const schemaType = artistSchemaType(a);
  const members = schemaType === 'MusicGroup'
    ? artistMemberIds(a).map((id) => artistsById.get(id)).filter(Boolean)
    : [];
  const modified = contentDate('artist', a.id, CONTENT_SNAPSHOTS.get(`artist:${a.id}`));
  const performerIn = upcoming.slice(0, 6)
    .map(({ festival, edition }) => editionEventLd({ festival, edition, editions: editionsByFestival.get(String(festival.id)) || [], lang }))
    .filter(Boolean);

  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': schemaType,
    '@id': artistEntityId(a.id),
    name: name,
    inLanguage: lang,
    description: desc,
    ...(a.image ? { image: [image] } : {}),
    url: canonical,
    ...(modified ? { dateModified: modified } : {}),
    ...(performerIn.length ? { performerIn } : {}),
    ...(place ? { location: { '@type': 'Place', name: place } } : {}),
    ...(Array.isArray(a.genre) && a.genre.length ? { genre: a.genre } : {}),
    ...(Object.values(links).filter(Boolean).length ? { sameAs: Object.values(links).filter(Boolean) } : {}),
    ...(members.length ? { member: members.map((member) => ({
      '@type': artistSchemaType(member),
      '@id': artistEntityId(member.id),
      name: lang === 'en' ? (member.name_en || member.name) : member.name,
      url: `${BASE}${lang === 'en' ? '/en' : ''}/artists/${encodeURIComponent(member.id)}.html`,
    })) } : {}),
  };

  const genreList = artistGenres(a);
  const genreLine = genreList.join(' / ');
  const localizedCity = lang === 'en' ? placeEn(a.city) : placeJa(a.city);
  const localizedCountry = lang === 'en' ? placeEn(a.country) : placeJa(a.country);
  const basedIn = [localizedCity, localizedCountry].filter(Boolean).join(' · ');
  const linkRow = Object.entries(links)
    .filter(([, value]) => value)
    .map(([key, value]) => `<a class="btn2" href="${esc(safeUrl(value))}" target="_blank" rel="noopener">${esc(artistLinkLabel(key))} ↗</a>`)
    .join('');
  const pastByFestival = new Map();
  for (const item of appearances.filter((entry) => !entry.upcoming)) {
    const key = String(item.festival.id);
    if (!pastByFestival.has(key)) pastByFestival.set(key, { festival: item.festival, editions: [], programIds: [] });
    const group = pastByFestival.get(key);
    for (const id of item.programIds || []) if (!group.programIds.includes(id)) group.programIds.push(id);
    const editionKey = String(item.edition.EDITION_ID || editionIdentifier(item.edition));
    if (!group.editions.some((edition) => String(edition.EDITION_ID || editionIdentifier(edition)) === editionKey)) group.editions.push(item.edition);
  }
  const appearanceLocation = (edition) => [
    editionLocationName(edition, lang),
    lang === 'en' ? placeEn(edition.PREF) : placeJa(edition.PREF),
  ].filter(Boolean).join(' · ');
  const appearanceRow = ({ festival, edition, upcoming: isUpcoming, yearLabels = null, editionIds = [], programIds = [] }) => {
    const festivalName = lang === 'en' ? (festival.name_en || festival.name) : festival.name;
    const date = festivalShortDateText(edition, lang) || '—';
    const programNames = [...new Set(programIds.map(id => programs.find(p => String(p.PROGRAM_ID) === String(id))).filter(Boolean).map(p => lang === 'en' ? (p.NAME || '') : (p.NAME_JA || p.NAME || '')).filter(Boolean))];
    const yearLine = (yearLabels || editionLabel(editionIdentifier(edition))) + (programNames.length ? ` · ${programNames.join(' / ')}` : '');
    const ids = editionIds.length ? editionIds : [edition.EDITION_ID || editionIdentifier(edition)];
    return `<a class="artist-appearance-row row" href="${prefix}/festivals/${encodeURIComponent(festival.id)}.html" data-edition-id="${esc(ids.join(','))}" data-date="${esc(String(edition.DATE_START || ''))}" data-status="${isUpcoming ? 'upcoming' : 'archive'}">
      <span class="artist-appearance-date"><span class="disp">${esc(date)}</span><span class="mono">${esc(yearLine || '—')}</span></span>
      <span class="artist-appearance-festival">${esc(festivalName)}</span>
      <span class="artist-appearance-location hide">${esc(appearanceLocation(edition) || '—')}</span>
      <span class="mono${isUpcoming ? ' red' : ''}">${isUpcoming ? 'UPCOMING' : 'ARCHIVE'}</span>
    </a>`;
  };
  const upcomingRows = upcoming.map((item) => appearanceRow(item)).join('');
  const pastGroups = [...pastByFestival.values()]
    .map((group) => ({ ...group, editions: [...group.editions].sort((x, y) => String(y.DATE_START || '').localeCompare(String(x.DATE_START || ''))) }))
    .sort((x, y) => String(y.editions[0]?.DATE_START || '').localeCompare(String(x.editions[0]?.DATE_START || '')));
  const pastRows = pastGroups.map(({ festival, editions, programIds }) => {
    const latest = editions[0];
    const years = editions.map((edition) => editionLabel(editionIdentifier(edition))).filter(Boolean).join(' · ');
    const ids = editions.map((edition) => edition.EDITION_ID || editionIdentifier(edition));
    return appearanceRow({ festival, edition: latest, upcoming: false, yearLabels: years, editionIds: ids, programIds });
  }).join('');
  const upcomingBlock = upcomingRows ? `\n      <div class="artist-upcoming">${upcomingRows}</div>` : '';
  const pastBlock = pastRows ? `\n      <div class="artist-past">${pastRows}</div>` : '';
  const appearancesHtml = upcoming.length || pastGroups.length
    ? `<section class="artist-appearances">
      <div class="festival-section-heading"><h2 class="disp">${sectionHeadingHtml('appearances', lang)}</h2></div>
      <div class="artist-appearance-columns row mono"><span>Date</span><span>Festival</span><span class="hide">Location</span><span>Status</span></div>${upcomingBlock}${pastBlock}
    </section>`
    : '';
  const homeVenues = articleRefIds(a, 'venueIds')
    .map((id) => venues.find((venue) => String(venue.id || '').toLowerCase() === id))
    .filter(Boolean);
  const homeVenuesHtml = homeVenues.length
    ? `<section class="venue-nearby artist-home-venues">
      <div class="festival-section-heading"><h2 class="disp">${sectionHeadingHtml('homeVenue', lang)}</h2></div>
      <div class="venue-nearby-grid">${homeVenues.map((venue) => {
        const venueName = lang === 'en' ? (venue.name_en || venue.name) : venue.name;
        const venueArea = lang === 'en' ? placeEn(venue.area || venue.city) : placeJa(venue.area || venue.city);
        const venueImage = venue.image ? cardImagePath(venue.image) : '';
        const venueSrc = venueImage ? (/^https?:/i.test(venueImage) ? venueImage : `/${venueImage}`) : '';
        return `<a class="venue-nearby-card card" href="${prefix}/venues/${encodeURIComponent(venue.id)}.html">
          <div class="venue-nearby-image img">${venueSrc ? `<img ${dimensionAttrs(venueImage)} src="${esc(venueSrc)}"${largeSrcsetAttr(venue.image, '(max-width: 900px) calc((100vw - 48px) / 2), calc((min(100vw, 1360px) - 80px - 72px) / 4)')} alt="${esc(venueName)}" loading="lazy" decoding="async"${imagePositionStyle(venue)}>` : ''}</div>
          <span class="disp venue-nearby-name">${esc(venueName)}</span>
          <span class="mono">${esc(venueArea || '')}</span>
        </a>`;
      }).join('')}</div>
    </section>`
    : '';
  const relatedCandidates = [...artistsById.values()]
    .filter((artist) => String(artist.id) !== String(a.id))
    .map((artist) => {
      const common = genreList.filter((genre) => artistGenres(artist).includes(genre)).length;
      const hasBio = Boolean(stripTags(artist.bio || artist.bio_en));
      const hasPhoto = Boolean(artist.image);
      const sameOrigin = fromJapan === (!artist.country || /japan/i.test(String(artist.country)));
      return { artist, common, hasBio, hasPhoto, sameOrigin, hash: artistStableHash(a.id, artist.id) };
    });
  const relatedComparator = (left, right) => right.common - left.common
    || Number(right.hasBio) - Number(left.hasBio)
    || Number(right.hasPhoto) - Number(left.hasPhoto)
    || Number(right.sameOrigin) - Number(left.sameOrigin)
    || left.hash - right.hash;
  const relatedArtists = [
    ...relatedCandidates.filter((candidate) => candidate.common > 0).sort(relatedComparator),
    ...relatedCandidates.filter((candidate) => candidate.common === 0 && candidate.sameOrigin).sort(relatedComparator),
    ...relatedCandidates.filter((candidate) => candidate.common === 0 && !candidate.sameOrigin).sort(relatedComparator),
  ].slice(0, 5);
  const relatedHeading = sectionHeadingHtml('relatedArtists', lang, genreLine
    ? { en: `Related · ${genreLine}`, small: `RELATED · ${genreLine}` }
    : { small: 'RELATED ARTISTS' });
  const relatedHtml = relatedArtists.length
    ? `<section class="artist-related-artists">
      <div class="festival-section-heading"><h2 class="disp">${relatedHeading}</h2><a class="mono" href="${hubHref}">All artists →</a></div>
      <div class="artist-related-grid">${relatedArtists.map(({ artist }) => {
        const relatedName = lang === 'en' ? (artist.name_en || artist.name) : artist.name;
        const relatedGenres = artistGenres(artist).join(' / ');
        const relatedImage = artist.image;
        return `<a class="artist-related-card card" href="${prefix}/artists/${encodeURIComponent(artist.id)}.html">
          <div class="artist-related-image img">${relatedImage ? `<img ${dimensionAttrs(cardImagePath(relatedImage))} src="/${cardImagePath(relatedImage)}"${largeSrcsetAttr(relatedImage, coverSizes(relatedImage, 1, artistRelatedSizes))} alt="${esc(relatedName)}" loading="lazy" decoding="async"${imagePositionStyle(artist)}>` : ''}</div>
          <span class="disp artist-related-name">${esc(relatedName)}</span>
          <span class="mono">${esc(relatedGenres)}</span>
        </a>`;
      }).join('')}</div>
    </section>`
    : '';
  const faqItems = AUTO_FAQ.artist && stripTags(a.bio || a.bio_en) && !(!stripTags(a.bio) && !stripTags(a.bio_en))
    ? artistFaqItems(name, a, nearest, pastByFestival, lang) : [];
  const faqHtml = faqItems.length ? festivalFaqDetailsHtml(faqItems, lang, true) : '';
  const faqLd = faqJsonLd(faqItems);
  const artistFestivalIds = appearances.map(({ festival }) => festival.id);
  const artistEditionIds = appearances.map(({ edition }) => edition.EDITION_ID).filter(Boolean);
  const artistArticles = prioritizeEntityArticles(articles, a.id, 'artistIds', (article) => articleMatchesArtist(article, a, {
    artistFestivalIds,
    artistEditionIds,
    festivals: XLINK.fests,
    editionsByFestival,
  }), 3, { includeNews: true });
  const articlesHtml = artistArticles.length
    ? `<section class="artist-stories">
      <div class="festival-section-heading"><h2 class="disp">${sectionHeadingHtml('stories', lang)}</h2><a class="mono" href="${prefix}/news.html">All stories →</a></div>
      ${relatedStoryCardsHtml(artistArticles, lang, { forceEnglishPath: true, compactDate: true, grid: true, heading: '' })}
    </section>`
    : '';
  const bioHtml = bilingualBody(a.bio, a.bio_en, lang, 'artist-bio').replaceAll('class="lang-btn', 'class="lang-btn chip');
  const bookingHtml = artistBookingHtml(a, lang);
  const factsHtml = `<div class="artist-facts facts">
      <div class="fact"><span class="mono">Based in</span><span>${esc(basedIn || '—')}</span></div>
      <div class="fact"><span class="mono">Genre</span><span>${esc(genreLine || '—')}</span></div>${bookingHtml ? '\n      ' + bookingHtml : ''}
    </div>`;
  const headImage = a.image
    ? `<img ${dimensionAttrs(a.image)} src="/${String(a.image).replace(/^\//, '')}"${heroSrcsetAttr(a.image, '(max-width: 900px) calc(100vw - 32px), min(510px, 41vw)')} alt="${esc(name)}" fetchpriority="high"${imagePositionStyle(a)}>`
    : '';
  const sectionsHtml = appearancesHtml || homeVenuesHtml || relatedHtml || articlesHtml || faqHtml
    ? `\n    ${appearancesHtml}${homeVenuesHtml}${relatedHtml}${articlesHtml}${faqHtml}`
    : '';
  const artistShareDate = [localizedCity, localizedCountry].filter(Boolean).join(', ');
  const artistNextDate = nearest ? storyEditionDateText(nearest.edition) : '';
  const artistShareExcerpt = nearest
    ? `NEXT: ${nearestName}${artistNextDate ? (lang === 'en' ? ` (${artistNextDate})` : `（${artistNextDate}）`) : ''}`
    : genreLine;
  const artistShareHtml = `<section class="detail-share-section">${festivalShareButtons(name, canonical, lang, { kind: 'artist', category: 'ARTIST', date: artistShareDate, excerpt: artistShareExcerpt, image: a.image })}</section>`;

  const body = `<article class="detail-page artist-detail artist-detail-v2">
  <div class="wrap artist-detail-wrap">
    <nav class="artist-breadcrumb mono" aria-label="Breadcrumb"><a href="${hubHref}">${sectionHeadingHtml('crumbArtists', lang)}</a><span>/</span><span>${esc(name)}</span></nav>
    <section class="artist-head">
      <div class="artist-head-photo img">${headImage}</div>
      <div class="artist-head-copy">
        <h1 class="disp artist-title${artistNameClass(name)}">${esc(name)}</h1>
        ${bioHtml}${linkRow ? `\n        <div class="artist-links">${linkRow}</div>` : ''}
        ${factsHtml}
      </div>
    </section>${sectionsHtml}
    ${artistShareHtml}
    ${updatedLabel(modified, lang)}
    <div class="article-footer artist-footer"><a class="article-back" href="${hubHref}" data-artist-hub-back="${hubHref}"><span class="arrow"></span> ALL ARTISTS</a></div>
  </div>
</article>`;

  const thin = !stripTags(a.bio) && !stripTags(a.bio_en);
  return { file: path.join(LP_DIR, ...(lang === 'en' ? ['en', 'artists'] : ['artists']), `${a.id}.html`), html: page({ title, desc, canonical, image, ogType: 'profile', jsonLd: [jsonLd, breadcrumbLd('/artists.html', name, canonical, lang), ...(faqLd ? [faqLd] : [])], body, lang, altHref, currentKey: 'artists', robots: thin ? 'noindex,follow' : 'max-image-preview:large', extraScripts: LANG_TOGGLE_SCRIPT, backgroundLayer: true }) };
}

/* Instagram の URL から表示用の @ハンドルを取り出す。

   会場詳細に Instagram を出す（2026-08-09）。22件すべてに入力があるのに
   詳細ページのどこにも出ていなかった（一覧では使われていた。AUDIT §9-60）。
   クラブは公式サイトを持たない・更新が止まっている例が多く、
   Instagram が実質の一次情報になっている。

   URL をそのまま出すと長いので @womb_tokyo の形にする。
   取り出せない形の URL は、そのまま出して壊さない。 */
function instagramHandle(url) {
  const m = String(url || '').match(/instagram\.com\/([^/?#]+)/i);
  return m && m[1] ? '@' + m[1] : String(url || '');
}

const VENUE_PRACTICAL_FEATURES = {
  'cash-only': ['現金のみ', 'CASH ONLY'],
  'cashless-only': ['キャッシュレスのみ', 'CASHLESS ONLY'],
  'id-required': ['要ID', 'ID REQUIRED'],
  'no-photo': ['撮影禁止', 'NO PHOTOS'],
  'smoking': ['喫煙可', 'SMOKING'],
  'no-reentry': ['再入場不可', 'NO RE-ENTRY'],
};

function venueFeatures(value) {
  return (Array.isArray(value) ? value : String(value || '').split(/[;,]/))
    .map((item) => String(item).trim()).filter(Boolean);
}

const VENUE_FEATURE_LABELS = {
  'after-hours': 'After-hours',
  daytime: 'Daytime',
  vinyl: 'Vinyl',
  outdoor: 'Outdoor',
  rooftop: 'Rooftop',
  listening: 'Listening',
  'no-cover': 'No cover',
};

function venueFeatureLabel(feature, lang) {
  const key = String(feature || '').trim();
  if (Object.prototype.hasOwnProperty.call(VENUE_PRACTICAL_FEATURES, key)) {
    return VENUE_PRACTICAL_FEATURES[key][lang === 'en' ? 1 : 0];
  }
  return VENUE_FEATURE_LABELS[key] || key;
}

function venueTitleClass(name) {
  const longest = Math.max(0, ...String(name || '').trim().split(/\s+/).filter(Boolean).map((word) => [...word].length));
  if (longest > 16) return ' venue-title-longest';
  if (longest > 8) return ' venue-title-long';
  return '';
}

function venueGallerySources(value) {
  return (Array.isArray(value) ? value : String(value || '').split(','))
    .map((item) => String(item || '').trim()).filter(Boolean).slice(0, 2);
}
function venueGalleryPositions(value) {
  return (Array.isArray(value) ? value : String(value || '').split('|')).map((item) => safeObjectPosition(item));
}

const VENUE_EVENTS_SCRIPT = `
<script>
(function() {
  'use strict';
  document.querySelectorAll('[data-venue-events]').forEach(function(section) {
    var buttons = Array.prototype.slice.call(section.querySelectorAll('[data-venue-event-toggle]'));
    var rows = Array.prototype.slice.call(section.querySelectorAll('[data-venue-event-row]'));
    if (!buttons.length || !rows.length) return;
    function apply(status) {
      buttons.forEach(function(button) {
        var selected = button.getAttribute('data-venue-event-toggle') === status;
        button.setAttribute('aria-pressed', selected ? 'true' : 'false');
        button.classList.toggle('is-active', selected);
      });
      rows.forEach(function(row) {
        row.hidden = row.getAttribute('data-venue-event-status') !== status;
      });
    }
    buttons.forEach(function(button) {
      button.addEventListener('click', function() { apply(button.getAttribute('data-venue-event-toggle')); });
    });
    apply(section.getAttribute('data-venue-event-default') || 'upcoming');
  });
}());
</script>`;

function venueDistance(a, b) {
  const lat1 = Number(a.lat), lng1 = Number(a.lng), lat2 = Number(b.lat), lng2 = Number(b.lng);
  if (![lat1, lng1, lat2, lng2].every(Number.isFinite)) return Infinity;
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad, dLng = (lng2 - lng1) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

function venueUpcomingEditions(v, allFestivals, editionsByFestival) {
  const venueName = String(v.name || '').trim().toLocaleLowerCase();
  return (allFestivals || []).filter(isPublishedFestival).flatMap((festival) =>
    (editionsByFestival.get(String(festival.id)) || []).filter((edition) => {
      const textMatch = [edition.LOCATION, edition.LOCATION_JA, edition.ADDRESS]
        .some((value) => venueName && String(value || '').toLocaleLowerCase().includes(venueName));
      const near = v.lat && v.lng && edition.LAT && edition.LNG
        && venueDistance(v, { lat: edition.LAT, lng: edition.LNG }) <= 0.15;
      const end = String(edition.DATE_END || edition.DATE_START || '');
      return (textMatch || near) && (!ISO_DATE.test(end) || end >= jstToday());
    }).map((edition) => ({ festivalId: festival.id, edition: contentRow(edition) }))
  );
}
function prepareContentDateSnapshots({ pubFests, pubArtists, pubVenues, editionsByFestival, lineupsByEdition, artistAppearances }) {
  CONTENT_DATES = loadContentDates();
  for (const artist of pubArtists) {
    const appearances = (artistAppearances.get(String(artist.id)) || []).map(({ edition, festival }) => ({
      festivalId: festival.id,
      edition: { EDITION_ID: edition.EDITION_ID, DATE_START: edition.DATE_START, DATE_END: edition.DATE_END, LOCATION: edition.LOCATION, LOCATION_JA: edition.LOCATION_JA, ADDRESS: edition.ADDRESS },
    })).sort((a, b) => String(a.edition.EDITION_ID).localeCompare(String(b.edition.EDITION_ID)));
    CONTENT_SNAPSHOTS.set(`artist:${artist.id}`, { artist: contentRow(artist), appearances });
  }
  for (const venue of pubVenues) {
    const upcoming = venueUpcomingEditions(venue, pubFests, editionsByFestival)
      .sort((a, b) => String(a.edition.EDITION_ID).localeCompare(String(b.edition.EDITION_ID)));
    CONTENT_SNAPSHOTS.set(`venue:${venue.id}`, { venue: contentRow(venue), upcoming });
  }
  for (const festival of pubFests) {
    const editions = (editionsByFestival.get(String(festival.id)) || []).map((edition) => ({
      edition: contentRow(edition), lineups: (lineupsByEdition.get(edition.EDITION_ID) || []).map(contentRow),
    }));
    CONTENT_SNAPSHOTS.set(`festival:${festival.id}`, { festival: contentRow(festival), editions });
  }
}

/* ---------- ヴェニューページ ---------- */
function venueTypeLabels(type) {
  const key = String(type || '').trim().toLowerCase();
  if (key === 'bar') return { ja: VENUE_TYPE_LABELS_JA.bar, en: 'Bar' };
  if (key === 'livehouse') return { ja: VENUE_TYPE_LABELS_JA.livehouse, en: 'Live House' };
  return { ja: VENUE_TYPE_LABELS_JA.club, en: 'Club' };
}

function venueTitleTypeJa(type) {
  const key = String(type || '').trim().toLowerCase();
  if (key === 'club') return 'クラブ';
  if (key === 'livehouse') return 'ライブハウス';
  return 'ヴェニュー';
}

function venueMetaDescription(v, lang, fallback) {
  const direct = lang === 'en'
    ? (v.metaDescription_en || v.meta_description_en)
    : (v.metaDescription || v.meta_description);
  const trimmed = String(direct ?? '').trim();
  return trimmed && !venueMetaDescriptionHasCapacity(trimmed, lang) ? trimmed : fallback;
}

function venueMetaDescriptionHasCapacity(text, lang = 'ja') {
  const value = String(text || '');
  return lang === 'en'
    ? /(?:\bcapacity\b|\b(?:seats?|people|persons|standing)\b|\bfor(?:\s+(?:about|around|roughly|up\s+to|some))?\s+\d[\d,]*\b|\bhold(?:s|ing)?\s+(?:about|around|up\s+to)?\s*\d[\d,]*\b|\b\d[\d,]*\s+(?:guests|patrons|capacity|standing|seated)\b|\broom\s+for\s+\d[\d,]*\b)/i.test(value)
    : /(?:キャパ(?:シティ)?|収容(?:人数)?|\d[\d,]*\s*(?:人|名|席))/.test(value);
}

function firstSentence(text, lang) {
  const value = String(text || '').trim();
  if (!value) return '';
  const match = lang === 'en'
    ? value.match(/^.*?[.!?](?=\s|$)/)
    : value.match(/^.*?[。！？]/);
  return (match ? match[0] : value).trim();
}

function venueIntroHasCapacity(text, lang) {
  return lang === 'en'
    ? /(?:\bcapacity\b|\b(?:seats?|people|persons|standing)\b|\bfor(?:\s+(?:about|around|roughly|up\s+to|some))?\s+\d[\d,]*\b|\bhold(?:s|ing)?\s+(?:about|around|up\s+to)?\s*\d[\d,]*\b|\b\d[\d,]*\s+(?:guests|patrons|capacity|standing|seated)\b|\broom\s+for\s+\d[\d,]*\b)/i.test(text)
    : /(?:キャパ|収容|\d[\d,]*\s*(?:人|名|席))/.test(text);
}

function venueGeneratedDescription({ name, type, area, city, intro, access, lang, fallback, max }) {
  // Keep source wording intact. Only trim the field boundary and add a
  // sentence boundary when a source field omitted terminal punctuation.
  const normalize = (text) => String(text || '').trim();
  const stop = lang === 'en' ? '.' : '。';
  const sentence = (text) => {
    const value = normalize(text);
    if (!value) return '';
    if (lang === 'en' && /[.!?]$/.test(value)) return value;
    if (lang === 'ja' && /[。！？]$/.test(value)) return value;
    return `${value}${stop}`;
  };
  const introSentences = [];
  let remainingIntro = normalize(intro);
  while (remainingIntro && introSentences.length < 2) {
    const current = firstSentence(remainingIntro, lang);
    if (!current) break;
    introSentences.push(normalize(current));
    remainingIntro = normalize(remainingIntro.slice(current.length));
  }
  const introSentence = introSentences[0] || '';
  const introSecondSentence = introSentences[1] || '';
  const accessSentence = sentence(access);
  const join = (parts) => parts.filter(Boolean).join(lang === 'en' ? ' ' : '');
  const maxLength = max;
  const introAllowed = introSentence && !venueIntroHasCapacity(introSentence, lang)
    && introSentence.length <= maxLength
    ? introSentence
    : '';
  const secondAllowed = introSecondSentence && !venueIntroHasCapacity(introSecondSentence, lang)
    ? introSecondSentence
    : '';
  const rawType = normalize(type).toLowerCase();
  const hasType = Boolean(rawType);
  const typeLabel = hasType ? venueTypeLabels(rawType)[lang] : '';
  const areaLabel = lang === 'en' ? placeEn(area) : placeJa(area);
  const cityLabel = lang === 'en' ? placeEn(city) : placeJa(city);
  const areaWithoutCity = areaLabel && cityLabel
    && areaLabel.toLocaleLowerCase() !== cityLabel.toLocaleLowerCase()
    && !areaLabel.toLocaleLowerCase().includes(cityLabel.toLocaleLowerCase())
    ? areaLabel
    : '';
  const japanesePlace = (value) => /[\u3040-\u30ff\u3400-\u9fff]/.test(value);
  const japaneseAreaLabel = lang === 'ja' && japanesePlace(areaLabel) ? areaLabel : '';
  const japaneseCityLabel = lang === 'ja' && japanesePlace(cityLabel) ? cityLabel : '';
  const japaneseLeadPlace = japaneseAreaLabel || japaneseCityLabel;
  const lead = lang === 'en'
    ? (name && typeLabel && (areaWithoutCity || cityLabel)
      ? `${name} is ${/^[aeiou]/i.test(typeLabel) ? 'an' : 'a'} ${typeLabel.toLocaleLowerCase()} in ${areaWithoutCity || cityLabel}${areaWithoutCity && cityLabel ? `, ${cityLabel}` : ''}.`
      : '')
    : (name && typeLabel && japaneseLeadPlace
      ? `${name}は、${japaneseLeadPlace}の${typeLabel}。`
      : '');
  const accessWithLead = join([lead, accessSentence]);
  const candidates = introAllowed
    ? [
      join([introAllowed, secondAllowed, accessSentence]), // 1. I1 → I2 → A
      join([introAllowed, accessSentence]),                 // 2. I1 → A
      introAllowed,                                          // 3. I1
      fallback,                                              // 4. fallback
    ]
    : [
      join([lead, secondAllowed, accessSentence]),            // 3. L → I2 → A
      accessWithLead,                                         // 4. L → A
      lead,                                                   // 5. L
      accessSentence,                                         // 6. A (only without I1/L)
      fallback,                                               // 7. fallback
    ];
  return candidates.find((candidate) => candidate && candidate.length <= maxLength) || fallback;
}

function venueEnglishTitle(v, name, area, city, attributes) {
  const lowerName = String(name || '').toLocaleLowerCase();
  const includesPlace = (place) => place && lowerName.includes(String(place).toLocaleLowerCase());
  const location = [
    area && !includesPlace(area) ? area : '',
  ].filter(Boolean);
  const nameWithLocation = location.length ? `${name} (${location.join(', ')})` : name;
  const type = venueTypeLabels(v.type).en;
  // City is useful context even when it is already part of the venue name
  // (e.g. CIRCUS TOKYO — Club in Tokyo). Keep it whenever the full title fits.
  const suffix = ' | TECHNO JAPAN';
  const candidates = [];
  for (let count = attributes.length; count >= 0; count -= 1) {
    const attrs = attributes.slice(0, count);
    const attrText = attrs.length ? `: ${attrs.join(', ')}` : '';
    if (city) candidates.push(`${nameWithLocation} — ${type} in ${city}${attrText}${suffix}`);
    candidates.push(`${nameWithLocation} — ${type}${attrText}${suffix}`);
  }
  return candidates.find((candidate) => candidate.length <= 65) || `${name} | TECHNO JAPAN`;
}

function venuePage(v, lang = 'ja', allFestivals = [], editionsByFestival = new Map(), articles = [], lineupsByEdition = new Map(), artistsById = new Map(), allArtistsById = new Map()) {
  const prefix = lang === 'en' ? '/en' : '';
  const hubHref = `${prefix}/venues.html`;
  const altHref = (lang === 'ja' ? '/en' : '') + `/venues/${v.id}.html`;
  const name = lang === 'en' ? (v.name_en || v.name) : v.name;
  const bodyDescJa = v.desc || v.desc_en;
  const bodyDescEn = v.desc_en || v.desc;
  const bodyDesc = lang === 'en' ? bodyDescEn : bodyDescJa;
  const canonical = `${BASE}${prefix}/venues/${v.id}.html`;
  const cityRaw = String(v.city || '').trim();
  const areaRaw = String(v.area || '').trim();
  const city = lang === 'en' ? placeEn(cityRaw) : placeJa(cityRaw);
  const areaLabel = areaRaw && areaRaw.toLowerCase() !== cityRaw.toLowerCase() ? (lang === 'en' ? placeEn(areaRaw) : placeJa(areaRaw)) : '';
  const place = [areaRaw, cityRaw].filter(Boolean).join(', ');
  const nameKana = String(v.name_kana || '').trim();
  const areaTitle = areaLabel || city;
  const titleTypeJa = venueTitleTypeJa(v.type);
  const titleName = nameKana
    ? `${name}（${nameKana}）${areaTitle}`
    : areaTitle
      ? `${name}（${areaTitle}）`
      : name;
  const titleNameWithoutArea = nameKana ? `${name}（${nameKana}）` : name;
  const pick = (en, ja) => String((lang === 'en' ? (en || ja) : ja) ?? '').trim();
  const accessText = pick(v.access_en, v.access);
  const hasAccess = Boolean(accessText);
  const jaAttributes = [
    hasAccess && 'アクセス',
  ].filter(Boolean);
  const enAttributes = [
    hasAccess && 'Access',
  ].filter(Boolean);
  const jaTitleCandidates = [
    `${titleName}｜${titleTypeJa}${jaAttributes.length ? `の${jaAttributes.join('・')}` : ''} — TECHNO JAPAN`,
    `${titleName}｜${titleTypeJa}${jaAttributes.slice(0, 2).length ? `の${jaAttributes.slice(0, 2).join('・')}` : ''} — TECHNO JAPAN`,
    `${titleName}｜${titleTypeJa}${jaAttributes.slice(0, 1).length ? `の${jaAttributes[0]}` : ''} — TECHNO JAPAN`,
    `${titleNameWithoutArea}｜${titleTypeJa}${jaAttributes.slice(0, 2).length ? `の${jaAttributes.slice(0, 2).join('・')}` : ''} — TECHNO JAPAN`,
    `${titleNameWithoutArea}｜${titleTypeJa} — TECHNO JAPAN`,
  ];
  const title = lang === 'en'
    ? venueEnglishTitle(v, name, areaLabel, city, enAttributes)
    : jaTitleCandidates.find((candidate) => candidate.length <= 60) || truncate(jaTitleCandidates[jaTitleCandidates.length - 1], 60);
  const jsonLdDesc = bodyDesc || (lang === 'en'
    ? `${name}${place ? ' (' + place + ')' : ''} — club / venue guide. Japan's underground dance music.`
    : `${name}${place ? '（' + place + '）' : ''}の基本情報。日本のアンダーグラウンド・ダンスミュージックのクラブ／ヴェニュー。`);
  const metaAccessText = lang === 'en' ? v.access_en : v.access;
  const addressText = String((lang === 'en' ? (v.address_en || v.address) : v.address) || '').trim();
  const metaFallback = lang === 'en'
    ? `${name} — club / venue guide. Japan's underground dance music.`
    : `${name}の基本情報。日本のアンダーグラウンド・ダンスミュージックの会場。`;
  const generatedDesc = venueGeneratedDescription({
    name,
    type: v.type,
    area: v.area,
    city: v.city,
    intro: lang === 'en' ? v.desc_en : v.desc,
    access: metaAccessText,
    lang,
    fallback: metaFallback,
    max: lang === 'en' ? 155 : 110,
  });
  const desc = venueMetaDescription(v, lang, generatedDesc);
  const image = absUrl(v.image);
  const venueLdType = v.type === 'bar'
    ? ['BarOrPub', 'MusicVenue']
    : v.type === 'club'
      ? ['NightClub', 'MusicVenue']
      : 'MusicVenue';

  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': venueLdType,
    '@id': `${BASE}/venues/${encodeURIComponent(v.id)}.html#venue`,
    name: name,
    ...(nameKana ? { alternateName: nameKana } : {}),
    inLanguage: lang,
    description: jsonLdDesc,
    ...(v.image ? { image: [image] } : {}),
    url: canonical,
    /* sameAs は「同じ主体を指す別のURL」。公式サイトと Instagram の両方を
       並べると、検索エンジンが同一の店だと判断しやすくなる。 */
    ...((() => {
      const same = [v.url, v.instagram].map((u) => String(u || '').trim()).filter(Boolean);
      return same.length ? { sameAs: same.length === 1 ? same[0] : same } : {};
    })()),
    address: { '@type': 'PostalAddress', addressLocality: v.city || '', addressCountry: 'JP', ...(addressText ? { streetAddress: addressText } : {}) },
    ...(v.lat && v.lng ? { geo: { '@type': 'GeoCoordinates', latitude: v.lat, longitude: v.lng } } : {}),
  };

  const genres = (Array.isArray(v.genre) ? v.genre : String(v.genre || '').split('/').filter(Boolean))
    .map((g) => String(g).trim()).filter(Boolean);
  const genreLine = genres.join(' / ');
  const features = venueFeatures(v.features);
  const practical = features.filter((feature) => Object.prototype.hasOwnProperty.call(VENUE_PRACTICAL_FEATURES, feature));
  const goodToKnow = practical.map((feature) => venueFeatureLabel(feature, lang));
  const mapQuery = v.lat && v.lng ? `${v.lat},${v.lng}` : (v.address || '');
  const mapUrl = mapQuery ? `https://maps.google.com/?q=${encodeURIComponent(mapQuery)}` : '';
  const typeUpper = String(v.type || '').trim().toUpperCase();
  const areaCity = [areaLabel, city].filter(Boolean).join(' · ') || '—';
  const featureChips = features.map((feature) => `<span class="pill">${esc(venueFeatureLabel(feature, lang))}</span>`).join('');
  const goodToKnowHtml = goodToKnow.length ? `<div class="venue-good-to-know">
        <span class="mono red">GOOD TO KNOW</span>
        <div class="venue-good-to-know-items">${goodToKnow.map((item) => `<span>${esc(item)}</span>`).join(' · ')}</div>
        <p>${lang === 'en' ? 'Check the official source for the latest information.' : '最新の情報は公式サイトでご確認ください。'}</p>
      </div>` : '';

  const venueNameForMatch = String(v.name || '').trim().toLocaleLowerCase();   // 開催回の場所の照合（下）に使う。記事の照合は venueStoryNameList
  // SEO A7: 記事（Stories）の自動判定に使う名前。普通の英単語と同じ名前の会場は空（自動判定しない。venueIds の記事だけ出す）。
  // 会場の紹介文が大文字小文字だけ違う書き方（bar bonobo など）をしていれば、その書き方も足す（venueStoryNames）
  const venueStoryNameList = venueStoryNames(v);
  const venueNameForLocation = new RegExp('(?<![a-z0-9])' + venueNameForMatch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![a-z0-9])');
  const venueFestivals = (allFestivals || []).filter(isPublishedFestival).map((festival) => {
    const editions = editionsByFestival.get(String(festival.id)) || [];
    const matching = editions.filter((edition) => {
      /* 開催回の場所に会場名が「単語として」入っている時だけ（2026-12）。前は文字の一部でも当たり、
         Enter が Conference Center・Cycle Sports Center に、Mago が Tsumagoi に、VENT が Event Plaza・Adventures に当たって、
         その会場で開かれないフェスを「この会場の予定」と構造化データの event に出していた。前後が英数字でなければ一致
         （代官山UNIT・渋谷WWW のように日本語に続く名前は今までどおり当たる）。 */
      const textMatch = venueNameForMatch && [edition.LOCATION, edition.LOCATION_JA, edition.ADDRESS]
        .some((value) => venueNameForLocation.test(String(value || '').toLocaleLowerCase()));
      const near = v.lat && v.lng && edition.LAT && edition.LNG
        && venueDistance(v, { lat: edition.LAT, lng: edition.LNG }) <= 0.15;
      return textMatch || near;
    });
    if (!matching.length) return null;
    const latest = [...matching].sort((a, b) => String(b.DATE_START || '').localeCompare(String(a.DATE_START || '')))[0];
    const end = String(latest.DATE_END || latest.DATE_START || '');
    return { festival, latest, upcoming: !ISO_DATE.test(end) || end >= jstToday() };
  }).filter(Boolean).sort((a, b) => Number(b.upcoming) - Number(a.upcoming)
    || String(a.latest.DATE_START || '').localeCompare(String(b.latest.DATE_START || ''))).slice(0, 6);
  const modified = contentDate('venue', v.id, CONTENT_SNAPSHOTS.get(`venue:${v.id}`));
  const eventRefs = venueFestivals.filter((x) => x.upcoming).slice(0, 6)
    .map(({ festival, latest }) => editionEventLd({ festival, edition: latest, editions: editionsByFestival.get(String(festival.id)) || [], lang }))
    .filter(Boolean);
  const faqItems = AUTO_FAQ.venue ? venueFaqItems(v, name, venueFestivals, lang) : [];
  const faqLd = faqJsonLd(faqItems);
  if (modified) jsonLd.dateModified = modified;
  if (eventRefs.length) jsonLd.event = eventRefs;
  const venueArticles = prioritizeEntityArticles(articles, v.id, 'venueIds', (article) => {
    if (!article || !venueNameForMatch) return false;
    if (!venueStoryNameList.length) return false;   // SEO A7: 普通の英単語と同じ名前の会場は自動判定しない
    // SEO A7: 大文字小文字を区別した「単語としての一致」（前は文字の一部の一致で、関係ない記事が出ていた）
    return [article.title, article.title_en, article.body, article.body_en]
      .some((value) => venueStoryNameList.some((storyName) => venueNameMatches(value, storyName)));
  }, 3, { includeNews: true });
  const gallery = venueGallerySources(v.gallery || v.GALLERY);
  const galleryPositions = venueGalleryPositions(v.galleryPosition || v.GALLERY_POSITION);
  const coverPosition = safeObjectPosition(v.imagePosition) || 'center';
  const galleryImage = (source, sizes, loading = 'lazy', position = coverPosition) => {
    const sourcePath = String(source || '').trim().replace(/^\/+/, '');
    const src = /^https?:/i.test(sourcePath) ? sourcePath : `/${sourcePath}`;
    const srcset = loading === 'high' ? heroSrcsetAttr(source, sizes) : largeSrcsetAttr(source, sizes);
    return `<img ${dimensionAttrs(sourcePath)} src="${esc(src)}"${srcset} alt="${esc(name)}" ${loading === 'high' ? 'fetchpriority="high"' : `loading="${loading}"`} decoding="async" style="object-position:${esc(safeObjectPosition(position) || coverPosition)}">`;
  };
  const slides = [{source:v.image, position:coverPosition}, ...gallery.map((source, index) => ({source, position:safeObjectPosition(galleryPositions[index]) || coverPosition}))].filter((slide) => slide.source);
  const mainSizes = '(max-width: 900px) calc(100vw - 32px), calc((min(100vw, 1360px) - 80px - 132px) * 2 / 3 + 84px)';
  const smallSizes = '(max-width: 900px) calc(100vw - 32px), calc((min(100vw, 1360px) - 80px - 132px) / 3 + 36px)';
  const galleryLabel = lang === 'en' ? `${esc(name)} photos` : `${esc(name)} の写真`;
  const galleryHtml = slides.length >= 2
    ? `<div class="venue-gallery venue-gallery-spread${slides.length === 2 ? ' venue-gallery-pair' : ''}" aria-label="${galleryLabel}" tabindex="0">
        <div class="venue-gallery-main img">${galleryImage(slides[0].source, mainSizes, 'high', slides[0].position)}</div>
        ${slides.slice(1).map((slide) => `<div class="venue-gallery-small img">${galleryImage(slide.source, smallSizes, 'lazy', slide.position)}</div>`).join('')}
      </div><div class="venue-gallery-dots" aria-hidden="true">${slides.map((_, index) => `<span${index === 0 ? ' class="on"' : ''}></span>`).join('')}</div>`
    : `<div class="venue-gallery venue-gallery-single img">${slides[0] ? galleryImage(slides[0].source, '(max-width: 900px) calc(100vw - 32px), calc(min(100vw, 1360px) - 80px)', 'high', slides[0].position) : ''}</div>`;
  const buttonLink = (label, url) => url
    ? `<a class="btn2" href="${esc(safeUrl(url))}" target="_blank" rel="noopener">${label} ↗</a>`
    : '';
  const instagramLink = v.instagram
    ? `<a class="btn2" href="${esc(safeUrl(v.instagram))}" target="_blank" rel="noopener" aria-label="Instagram ${esc(instagramHandle(v.instagram))}">Instagram</a>`
    : '';
  const linkRow = [
    buttonLink('Website', v.url),
    instagramLink,
    buttonLink('Google Maps', mapUrl),
  ].filter(Boolean).join('');
  const addressValue = addressText
    ? `${esc(addressText)}${mapUrl ? ` <a class="mono venue-fact-link" href="${esc(safeUrl(mapUrl))}" target="_blank" rel="noopener">Google Maps ↗</a>` : ''}`
    : '—';
  const venueSpecRows = [
    [lang === 'en' ? 'Area' : DETAIL_SPEC_LABELS_JA.venueArea, areaCity],
    [lang === 'en' ? 'Address' : DETAIL_SPEC_LABELS_JA.venueAddress, addressValue, true],
    [lang === 'en' ? 'Access' : DETAIL_SPEC_LABELS_JA.venueAccess, lang === 'en' ? v.access_en : v.access],
    [lang === 'en' ? 'Type' : DETAIL_SPEC_LABELS_JA.venueType, venueTypeLabels(v.type)[lang]],
    [lang === 'en' ? 'Genre' : 'ジャンル', genreLine],
    ...(features.length ? [[lang === 'en' ? 'Features' : '特徴', `<span class="venue-feature-list">${featureChips}</span>`, true]] : []),
  ].filter(([, value]) => String(value || '').trim());
  const factsHtml = `<section class="venue-facts basic-specs" aria-label="${lang === 'en' ? 'Basic information' : DETAIL_SPEC_LABELS_JA.heading}">
      <h2 class="mono red venue-facts-heading">${lang === 'en' ? 'Basic information' : DETAIL_SPEC_LABELS_JA.heading}</h2>
      <dl>${venueSpecRows.map(([label, value, isHtml], index) => `<div class="fact venue-fact${index === 0 ? ' venue-fact-first' : ''}"><dt class="mono">${label}</dt><dd>${isHtml ? value : esc(value)}</dd></div>`).join('')}</dl>
      ${goodToKnowHtml}
    </section>`;

  const lineupLine = (edition) => {
    const lineupRows = [...(lineupsByEdition.get(String(edition.EDITION_ID || '')) || [])]
      .sort((a, b) => Number(a.SORT || 0) - Number(b.SORT || 0));
    const acts = lineupRows.map((row) => {
      const ids = lineupArtistIds(row);
      const artist = ids.length === 1 ? (artistsById.get(ids[0]) || allArtistsById.get(ids[0])) : null;
      return artist ? (lang === 'en' ? (artist.name_en || artist.name || artist.NAME) : (artist.name || artist.NAME)) : (row.ACT_LABEL || ids[0] || '');
    }).filter(Boolean).slice(0, 3);
    if (acts.length) return acts.join(' · ');
    return [editionLocationName(edition, lang), lang === 'en' ? placeEn(edition.PREF) : placeJa(edition.PREF)].filter(Boolean).join(' · ') || '—';
  };
  const venueEventRows = venueFestivals.map(({ festival, latest, upcoming }) => {
    const festivalName = lang === 'en' ? (festival.name_en || festival.name) : festival.name;
    const date = festivalShortDateText(latest, lang) || '—';
    const year = editionLabel(editionIdentifier(latest)) || String(latest.DATE_START || '').slice(0, 4) || '—';
    const status = upcoming ? 'upcoming' : 'past';
    return `<a class="venue-event-row row" href="${prefix}/festivals/${encodeURIComponent(festival.id)}.html" data-venue-event-row data-venue-event-status="${status}">
        <span class="venue-event-date"><span class="disp">${esc(date)}</span><span class="mono">${esc(year)}</span></span>
        <span class="venue-event-name">${esc(festivalName)}</span>
        <span class="venue-event-lineup hide">${esc(lineupLine(latest))}</span>
        <span class="mono${upcoming ? ' red' : ''}">${upcoming ? 'UPCOMING' : 'PAST'}</span>
      </a>`;
  }).join('');
  const upcomingCount = venueFestivals.filter((item) => item.upcoming).length;
  /* SEO A6（2026-12）: 予定が0件の会場で「Upcoming at …」と出していた（中身は過去の回）。
     予定が1件以上なら「この会場の予定 UPCOMING」／Upcoming at 名前、0件なら「これまでの開催 PAST」／Past events at 名前。
     0件の時は Upcoming のボタンを出さない。予定の判定（upcoming）は前からの物で、構造化データの event・FAQ も今のまま。 */
  const eventsHtml = venueFestivals.length ? `<section class="venue-events" data-venue-events data-venue-event-default="${upcomingCount ? 'upcoming' : 'past'}">
      <div class="festival-section-heading"><h2 class="disp">${upcomingCount
        ? sectionHeadingHtml('upcomingAt', lang, { en: `Upcoming at ${name}` })
        : sectionHeadingHtml('pastAt', lang, { en: `Past events at ${name}` })}</h2><div class="venue-event-tabs">${upcomingCount ? `<button class="chip is-active" type="button" data-venue-event-toggle="upcoming" aria-pressed="true">Upcoming</button>` : ''}<button class="chip${upcomingCount ? '' : ' is-active'}" type="button" data-venue-event-toggle="past" aria-pressed="${upcomingCount ? 'false' : 'true'}">Past</button></div></div>
      <div class="venue-event-columns row mono"><span>Date</span><span>Event</span><span class="hide">Lineup</span><span>Status</span></div>
      ${venueEventRows}
    </section>` : '';
  const sameCity = XLINK.venues.filter((x) => x.id !== v.id && x.city && v.city && String(x.city).toLowerCase() === String(v.city).toLowerCase());
  const withDistance = v.lat && v.lng && XLINK.venues.some((x) => x.lat && x.lng)
    ? XLINK.venues.filter((x) => x.id !== v.id && x.lat && x.lng).sort((a, b) => venueDistance(v, a) - venueDistance(v, b))
    : sameCity;
  const nearby = withDistance.slice(0, 4);
  const nearbyCardSizes = '(max-width: 900px) calc((100vw - 48px) / 2), calc((min(100vw, 1360px) - 80px - 72px) / 4)';
  const nearbyHtml = nearby.length ? `<section class="venue-nearby">
      <div class="festival-section-heading"><h2 class="disp">${sectionHeadingHtml('nearby', lang, { en: `Nearby · ${city || 'Japan'}`, small: `NEARBY · ${city || 'Japan'}` })}</h2><a class="mono" href="${hubHref}">All venues →</a></div>
      <div class="venue-nearby-grid">${nearby.map((near) => {
        const nearName = lang === 'en' ? (near.name_en || near.name) : near.name;
        const nearArea = lang === 'en' ? placeEn(near.area || near.city) : placeJa(near.area || near.city);
        const nearType = String(near.type || '').trim().toUpperCase();
        const nearImage = near.image ? cardImagePath(near.image) : '';
        const nearSrc = nearImage ? (/^https?:/i.test(nearImage) ? nearImage : `/${nearImage}`) : '';
        return `<a class="venue-nearby-card card" href="${prefix}/venues/${encodeURIComponent(near.id)}.html">
          <div class="venue-nearby-image img">${nearSrc ? `<img ${dimensionAttrs(nearImage)} src="${esc(nearSrc)}"${largeSrcsetAttr(near.image, nearbyCardSizes)} alt="${esc(nearName)}" loading="lazy" decoding="async"${imagePositionStyle(near)}>` : ''}</div>
          <span class="disp venue-nearby-name">${esc(nearName)}</span>
          <span class="mono">${esc([nearArea, nearType].filter(Boolean).join(' · '))}</span>
        </a>`;
      }).join('')}</div>
    </section>` : '';
  const storiesHtml = venueArticles.length ? `<section class="artist-stories venue-stories">
      <div class="festival-section-heading"><h2 class="disp">${sectionHeadingHtml('stories', lang)}</h2><a class="mono" href="${prefix}/news.html">All stories →</a></div>
      ${relatedStoryCardsHtml(venueArticles, lang, { forceEnglishPath: true, compactDate: true, grid: true, heading: '' })}
    </section>` : '';
  const venueArtists = [...artistsById.values()]
    .filter((artist) => articleRefIds(artist, 'venueIds').includes(String(v.id || '').toLowerCase()))
    .sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'ja') || String(a.id).localeCompare(String(b.id)));
  const venueArtistsHtml = venueArtists.length ? `<section class="artist-related-artists venue-artists">
      <div class="festival-section-heading"><h2 class="disp">${sectionHeadingHtml('residents', lang)}</h2></div>
      <div class="artist-related-grid">${venueArtists.map((artist) => {
        const artistName = lang === 'en' ? (artist.name_en || artist.name) : artist.name;
        const artistGenreText = artistGenres(artist).join(' / ');
        const artistImage = artist.image;
        return `<a class="artist-related-card card" href="${prefix}/artists/${encodeURIComponent(artist.id)}.html">
          <div class="artist-related-image img">${artistImage ? `<img ${dimensionAttrs(cardImagePath(artistImage))} src="/${cardImagePath(artistImage)}"${largeSrcsetAttr(artistImage, '(max-width: 900px) calc((100vw - 48px) / 2), calc((min(100vw, 1360px) - 80px - 72px) / 5)')} alt="${esc(artistName)}" loading="lazy" decoding="async"${imagePositionStyle(artist)}>` : ''}</div>
          <span class="disp artist-related-name">${esc(artistName)}</span>
          <span class="mono">${esc(artistGenreText)}</span>
        </a>`;
      }).join('')}</div>
    </section>` : '';

  const body = `<article class="detail-page venue-detail venue-detail-v2">
  <div class="wrap venue-detail-wrap">
    <nav class="venue-breadcrumb mono" aria-label="Breadcrumb"><a href="${hubHref}">${sectionHeadingHtml('crumbVenues', lang)}</a><span>/</span>${city ? `<a href="${hubHref}?area=${encodeURIComponent(cityRaw)}">${esc(city)}</a><span>/</span>` : ''}<span>${esc(name)}</span></nav>
    ${galleryHtml}
    <section class="venue-head">
      <div class="venue-head-copy">
        <div class="venue-head-meta"><span class="pill">${esc(typeUpper || 'VENUE')}</span><span class="mono">${esc(areaCity)}</span></div>
        <h1 class="disp venue-title${venueTitleClass(name)}">${esc(name)}</h1>
        ${lang === 'ja' && nameKana ? `<span class="mono venue-kana">${esc(nameKana)}</span>` : ''}
        ${bilingualBody(bodyDescJa, bodyDescEn, lang, 'venue-description').replaceAll('class="lang-btn', 'class="lang-btn chip')}
        ${linkRow ? `<div class="venue-links">${linkRow}</div>` : ''}
      </div>
      ${factsHtml}
    </section>
    ${eventsHtml}
    ${nearbyHtml}
    ${venueArtistsHtml}
    ${storiesHtml}
    ${faqItems.length ? `\n    <section class="venue-faq">${festivalFaqDetailsHtml(faqItems, lang, true)}</section>` : ''}
    <section class="detail-share-section">${festivalShareButtons(name, canonical, lang, { kind: 'venue', category: typeUpper || 'VENUE', date: areaCity === '—' ? '' : areaCity, excerpt: truncate(stripTags(bodyDesc), 90), image: v.image })}</section>
    ${updatedLabel(modified, lang)}
    <div class="article-footer venue-footer"><a class="article-back" href="${hubHref}" data-venue-hub-back="${hubHref}" style="margin:0"><span class="arrow"></span> ALL VENUES</a></div>
  </div>
</article>`;

  const html = page({ title, desc, canonical, image, ogType: 'website', jsonLd: [jsonLd, breadcrumbLd('/venues.html', name, canonical, lang), ...(faqLd ? [faqLd] : [])], body, lang, altHref, currentKey: 'venues', extraScripts: LANG_TOGGLE_SCRIPT + (slides.length >= 2 ? VENUE_GALLERY_SCRIPT : '') + (eventsHtml ? VENUE_EVENTS_SCRIPT : ''), backgroundLayer: true })
    .replace(/[ \t]+$/gm, '');
  return { file: path.join(LP_DIR, ...(lang === 'en' ? ['en', 'venues'] : ['venues']), `${v.id}.html`), html };
}

/* ---------- 実行 ---------- */
function writeAll(pages, dirName) {
  const dir = path.join(LP_DIR, dirName);
  fs.mkdirSync(dir, { recursive: true });

  // 中身が変わったファイルだけ書く。
  // 毎回「全削除→全書き直し」にすると、iCloud/Drive 同期下では大量の書き込みが
  // 競合コピー（"foo 2.html"）を生む。差分だけ触れば通常は書き込み0件で済む。
  const wanted = new Map(pages.map((p) => [path.basename(p.file), p]));
  let written = 0;

  for (const [name, p] of wanted) {
    const cur = fs.existsSync(p.file) ? fs.readFileSync(p.file, 'utf8') : null;
    if (cur !== p.html) { fs.writeFileSync(p.file, p.html); written++; }
  }

  // データから消えたページは削除する（同期が作った重複コピーもここで掃除される）
  let removed = 0;
  for (const f of fs.readdirSync(dir)) {
    if (!f.endsWith('.html')) continue;
    if (!wanted.has(f)) { fs.unlinkSync(path.join(dir, f)); removed++; }
  }

  return { total: pages.length, written, removed };
}

/* ---------- ハブページの静的リンク ---------- */
function festivalHubLabel(f, editions = [], lang = 'ja') {
  const details = [];
  const current = [...editions].sort((a, b) => String(b.DATE_START || '').localeCompare(String(a.DATE_START || '')))[0];
  const year = String(current?.EDITION || current?.DATE_START || '').match(/\b\d{4}\b/)?.[0];
  if (year) details.push(year);
  // lang を 'ja' で固定していたため、EN ハブの静的リンクに JA の会場名が出ていた。
  // editionPlace はもともと lang を受け取れる（LOCATION_EN → LOCATION → LOCATION_JA）。
  const place = current ? editionPlace(current, lang) : '';
  if (place) details.push(place);
  const name = lang === 'en' ? (f.name_en || f.name || '') : (f.name || '');
  return `${name}${details.length ? ` — ${details.join(' · ')}` : ''}`;
}

function hubLinkList(items, dirName, labelFor) {
  return `<ul class="ssr-link-list">\n${items.map((item) =>
    `  <li><a href="/${dirName}/${encodeURIComponent(item.id)}.html">${esc(labelFor(item))}</a></li>`
  ).join('\n')}\n</ul>`;
}

function topLinkList(items) {
  return `<ul class="ssr-link-list">\n${items.map((item) =>
    `  <li><a href="${item.href}">${esc(item.label)}</a></li>`
  ).join('\n')}\n</ul>`;
}

function todayInJapan() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo' }).format(new Date());
}

/* ---------- EN ハブページの生成 ----------
   JA ハブ（手書きHTML）を唯一のソースとし、機械置換で EN 版を作る。
   テンプレート化しない理由: ハブ4枚は互いに style 7-19% / JS 9-25% しか
   共通しておらず、畳めるのは nav/footer 等の外枠 10.8KB だけ。労力に見合わない。
   一方 JA→EN の差分は「メタ + 内部リンク + 固定文言1つ」しかないので、
   置換のほうが確実で、JA を直せば EN が自動追随する（二重管理が起きない）。 */

// EN 版が実在するページ。ここに無いものは JA を指したままにする（404 を作らない）。
const EN_PAGES = new Set(['index.html', 'about.html', 'submit.html', 'writers.html', 'festivals.html', 'artists.html', 'venues.html', 'news.html', 'favorites.html', 'tour.html']);

// EN ハブの meta description（JA は日英併記なので英語のみに差し替える）
const EN_HUB_DESC = {
  'submit.html': "Submit a techno or underground electronic music festival or event held in Japan for consideration by Techno Japan. Listing is free of charge.",
  // 2026-12 ユニット4（SEO A1・A8）: エムダッシュと「definitive」（最上級に近い）を外した。
  'writers.html': "Write for TECHNO JAPAN and report on Japan's underground dance music scene from the perspective of someone who is there.",
  'festivals.html': "Techno, house and open-air festivals and raves across Japan. Browse dates, line-ups and places by region and by month.",
  'artists.html': "DJs and artists shaping Japan's underground techno and house scene. Profiles, genres and festival appearances.",
  'venues.html': "Clubs, warehouses and music bars across Japan. The venues that define the country's underground electronic music scene.",
  'news.html': "Stories, interviews and reports from Japan's underground techno and house scene.",
  'index.html': "Techno and house festivals, raves, clubs and artists in Japan, in English and Japanese. Previews, line-up news and reports from the floor.",
  // 2026-12 ユニット5（SEO A1・A3）: 運営と広告・協賛の扱いを載せたので、説明にも足した（155字以内）。
  'about.html': "About TECHNO JAPAN, a selective media for Japan's underground dance music scene: our principles, who runs it, and how we label advertising.",
  'favorites.html': "Your saved festivals, artists, and venues from Japan's underground scene.",
};

/* 一覧の題（SEO A1。2026-12 ユニット4）。日本語ページの題は日本語にしたので、英語ページは
   <title>・og:title・twitter:title・CollectionPage.name をこの英語に差し替える（enHubFromJa の replaceHubTitle）。
   区切りは " | "、エムダッシュと最上級は使わない。トップは EN_PAGE_TEXT['index.html'] で差し替えている。 */
const EN_HUB_TITLE = {
  'news.html': "News and Stories from Japan's Underground | TECHNO JAPAN",
  'festivals.html': 'Techno and Open-Air Festivals in Japan | TECHNO JAPAN',
  'venues.html': 'Techno Clubs and Venues in Japan | TECHNO JAPAN',
  'artists.html': "DJs and Artists in Japan's Techno Scene | TECHNO JAPAN",
};

// 本文に残る日本語の固定文言（データ由来の日本語は対象外）
const EN_HUB_TEXT = [
  ['日本の野外フェスの情報を受け取る', "Get Japan's open-air festival news"],
  ['来月の開催予定と新着記事をまとめてメールで届けます。無料、いつでも解除できます。', 'Upcoming festivals and new stories in one email. Free, unsubscribe anytime.'],
  ['最新の投稿とお知らせをInstagramで。', 'Latest posts and updates on Instagram.'],
  ['お問い合わせを受け付けました。編集部から返信します。', "We've received your message. The editors will be in touch."],
  ['続きを読む +', 'Read more +'],
  ['APPLY', 'APPLY'],
  ['過去30日の閲覧数順 · 更新', 'Ranked by views over the last 30 days · updated'],
  ['集計データを準備中です（過去30日の閲覧数で並びます）', 'Counting in progress — ranked by views over the last 30 days'],
];

const EN_PAGE_TEXT = {
  // 2026-12 読みやすさ改修（ユニット2）: トップの演出をやめて見える h1 と日本語の見出しにした。
  // 日本語ページの文を変えたら、ここの対訳も必ず変える（1件だけ一致しないとビルドが止まる）。
  // JS が描く文（件数・ボタン・カード）は top-phase2.js の中で TJ_LANG で出し分ける。
  'index.html': [
    ['<title>TECHNO JAPAN｜日本のテクノ・ハウスのフェス、クラブ、アーティスト</title>', '<title>TECHNO JAPAN | Techno, Festivals and Clubs in Japan</title>'],
    ['<meta property="og:title" content="TECHNO JAPAN｜日本のテクノ・ハウスのフェス、クラブ、アーティスト">', '<meta property="og:title" content="TECHNO JAPAN | Techno, Festivals and Clubs in Japan">'],
    ['<meta name="twitter:title" content="TECHNO JAPAN｜日本のテクノ・ハウスのフェス、クラブ、アーティスト">', '<meta name="twitter:title" content="TECHNO JAPAN | Techno, Festivals and Clubs in Japan">'],
    ['<h1 class="top2-title">日本のテクノ・ハウスのフェス、クラブ、アーティストを伝えるメディア</h1>', '<h1 class="top2-title">Covering techno and house festivals, clubs and artists in Japan</h1>'],
    ['<h2>新着記事 <span class="top2-en">LATEST</span></h2>', '<h2>Latest</h2>'],
    ['">すべて見る</a>', '">See all</a>'],
    ['<h2>これからのフェス・レイヴ <span class="top2-en">UPCOMING</span></h2>', '<h2>Upcoming festivals and raves</h2>'],
    ['aria-label="時期"', 'aria-label="When"'],
    ['">フェス・レイヴをすべて見る</a>', '">All festivals and raves</a>'],
    ['<span class="top2-sponsor-label">協賛</span>', '<span class="top2-sponsor-label">Sponsored</span>'],
    ['<h2>読み物 <span class="top2-en">STORIES</span></h2>', '<h2>Stories</h2>'],
    ['">記事をすべて見る</a>', '">All stories</a>'],
    ['<h2>日本で遊ぶ <span class="top2-en">VISITING JAPAN</span></h2>', '<h2>Visiting Japan</h2>'],
    ['TECHNO JAPAN の案内役と少人数で、東京のテクノとハウスのパーティを2〜3軒回る夜。', 'Spend the night at two or three techno and house parties in Tokyo with a small group and a Techno Japan guide.'],
    ['>ツアーを見る<', '>See the tour<'],
    ['>街から探す<', '>Explore by city<'],
  ],
  'news.html': [
    ['並べ替え', 'Sort'],
    ['<h1 class="disp pagehead pagehead-ja">ニュース・記事 <span class="pagehead-en">NEWS</span></h1>', '<h1 class="disp pagehead">News</h1>'],
  ],
  'artists.html': [
    ['アーティスト一覧', 'All artists'],
    ['<h1 class="disp pagehead pagehead-ja">アーティスト <span class="pagehead-en">ARTISTS</span></h1>', '<h1 class="disp pagehead">Artists</h1>'],
  ],
  'festivals.html': [
    ['<h1 class="disp pagehead pagehead-ja">フェス・レイヴ <span class="pagehead-en">FESTIVALS</span></h1>', '<h1 class="disp pagehead">Festivals</h1>'],
  ],
  'venues.html': [
    ['<h1 class="disp pagehead pagehead-ja">会場 <span class="pagehead-en">VENUES</span></h1>', '<h1 class="disp pagehead">Venues</h1>'],
  ],
  // 2026-12 ユニット5（SEO A1・A3）: About の題・h1・運営の区画の見出し。運営の区画の中身は aboutTeamHtml が作る。
  'about.html': [
    ['<title>TECHNO JAPAN について｜運営と編集方針</title>', '<title>About TECHNO JAPAN | Who We Are</title>'],
    ['<meta property="og:title" content="TECHNO JAPAN について｜運営と編集方針">', '<meta property="og:title" content="About TECHNO JAPAN | Who We Are">'],
    ['<meta name="twitter:title" content="TECHNO JAPAN について｜運営と編集方針">', '<meta name="twitter:title" content="About TECHNO JAPAN | Who We Are">'],
    ['<span class="mono">Japan / Underground dance music / Media / 2024年2月から</span>', '<span class="mono">Japan / Underground dance music / Media / Since February 2024</span>'],
    ['<h1 class="disp pagehead pagehead-ja">TECHNO JAPAN について <span class="pagehead-en">ABOUT</span></h1>', '<h1 class="disp pagehead about-title-en">About <span class="about-title-line">TECHNO JAPAN</span></h1>'],
    ['<h2 class="about-team-title">運営 <span class="about-team-en">TEAM</span></h2>', '<h2 class="about-team-title">Team</h2>'],
  ],
  'submit.html': [
    ['Techno Japanへのフェスティバル・イベント掲載申請。掲載は無料です。', 'Submit a festival or event for consideration by Techno Japan. Listing is free of charge.'],
    ['本文へ移動', 'Skip to content'],
    ['Techno Japanでは、日本国内で開催されるテクノおよびアンダーグラウンドなエレクトロニックミュージックのフェスティバル・イベント情報を掲載しています。掲載は無料です。下記フォームよりご申請ください。', 'Techno Japan lists techno and underground electronic music festivals and events held in Japan. Listing is free of charge. Please apply using the form below.'],
    ['掲載について', 'About listings'],
    ['掲載するフェスティバル・イベントは、編集部がメディアの方向性に照らして判断しています。掲載の考え方は', 'The editorial team reviews festival and event listings against the direction of the media. For our approach, see '],
    ['をご覧ください。', '.'],
    ['掲載は無料です。掲載に伴う費用は一切発生しません', 'Listing is free. There is no charge for publication.'],
    ['申請いただいたすべてのイベントの掲載をお約束するものではありません', 'We cannot guarantee that every submitted event will be listed.'],
    ['掲載可否の理由について、個別のご回答は行っておりません', 'We do not provide individual explanations for listing decisions.'],
    ['提供いただいた情報は、掲載時に編集部で編集する場合があります', 'The editorial team may edit the information provided when publishing it.'],
    ['掲載後の情報修正・削除のご依頼は、フォーム記載の連絡先より承ります', 'For corrections or removal after publication, please use the contact details in the form.'],
    ['掲載の目安', 'What we list'],
    ['テクノ、ハウス、ミニマル、アンビエント、エクスペリメンタルなど、エレクトロニックミュージックを軸としたフェスティバル・イベントを対象としています。', 'We focus on festivals and events centered on electronic music, including techno, house, minimal, ambient and experimental music.'],
    ['掲載までの流れ', 'How it works'],
    ['フォームより申請', 'Submit the form'],
    ['編集部で内容を確認', 'The editorial team reviews your information'],
    ['掲載が決定した場合、サイトに公開されます', 'If approved, your event will be published on the site'],
    ['(お急ぎの場合は備考欄にその旨をお書きください)', '(If your request is urgent, please note that in the comments.)'],
    ['掲載後の情報更新、ラインナップの追加発表なども随時受け付けています。', 'We also accept updates after publication, including newly announced lineups.'],
    ['同じフォームよりご連絡ください。', 'Please contact us using the same form.'],
    ['SUBMISSION · 掲載は無料', 'SUBMISSION · Listing is free'],
    ['応募フォームへ', 'Application form'],
    ['STATEMENT →', 'STATEMENT →'],
    ['04 — 申請フォーム', '04 — Application form'],
    ['Genres', 'Genres'],
    ['Flow', 'Flow'],
    ['Submit an event', 'Submit an event'],
    ['選択してください', 'Select'],
    ['フェスティバル名', 'Festival name'],
    ['開催日', 'Start date'],
    ['終了日', 'End date'],
    ['※ 複数日開催の場合', '※ For multi-day events'],
    ['会場名', 'Venue name'],
    ['都道府県', 'Prefecture'],
    ['会場住所', 'Venue address'],
    ['※ シークレットロケーションの場合や、公開前の場合は未記入で構いません', '※ Leave blank for secret locations or if not yet announced'],
    ['公式サイトURL', 'Official website'],
    ['※ 公式サイトがない場合は未記入で構いません。SNSのみでも掲載可能です', '※ Optional. Social media accounts alone are sufficient'],
    ['公式Instagram', 'Official Instagram'],
    ['チケット販売URL', 'Ticket page'],
    ['※ 未定・未公開の場合は未記入で構いません。決まり次第ご連絡いただければ追記します', '※ Leave blank if not yet available. Let us know once tickets go on sale'],
    ['ジャンル', 'Genre'],
    ['紹介文(日本語)', 'Description in Japanese'],
    ['※ 200字程度', '※ About 200 Japanese characters'],
    ['紹介文(英語)', 'Description in English'],
    ['※ 200 words or fewer', '※ 200 words or fewer'],
    ['ラインナップ', 'Lineup'],
    ['※ 1行につき1組ご記入ください。発表済みの範囲で構いません', '※ One artist per line. Announced acts only is fine'],
    ['プレスキット・その他資料のURL', 'Press kit or other materials'],
    ['※ プレスキット、素材フォルダ、リリース文など', '※ Press kits, asset folders, or press releases'],
    ['備考・特記事項', 'Remarks'],
    ['※ 掲載にあたってお伝えしたいことがあればご自由にどうぞ', '※ Anything else you would like us to know'],
    ['掲載許諾', 'Permission'],
    ['<span>提供した画像・情報のTechno Japan上での掲載に許諾します</span>', '<span>I grant permission to publish the submitted images and information on Techno Japan</span>'],
    ['フライヤー画像はフォーム送信後にメールで受け付けます', 'Flyer images can be sent by email after submitting the form'],
    ['申請する', 'Apply'],
    ['うまく送れない場合は', 'If the form does not work, use'],
    ['こちらのフォーム', 'this form'],
    ['Google フォームから', 'Google Forms'],
    ['Upcoming on Techno Japan', 'Upcoming on Techno Japan'],
    ['All festivals →', 'All festivals →'],
    ['申請を受け付けました。編集部で確認のうえ、掲載が決まった場合はサイトに公開されます。', 'The editorial team will review your submission and publish it if approved.'],
    ['送信できませんでした。入力内容は保持しています。', 'We could not send your application. Your entries have been kept.'],
    ['から送信してください。', ' to send it.'],
  ],
  'writers.html': [
    ['応募を受け付けました。編集部から連絡します。', "Thanks — we've received your application. The editors will be in touch."],
    ['送信できませんでした。入力内容を確認してください。', 'We could not send your application. Please check your entries.'],
    ['TECHNO JAPAN の<wbr>ライター募集', 'Write for TECHNO JAPAN'],
    ['日本のアンダーグラウンドなダンスミュージックの現場を、現場にいる人の目で書き残したいと考えています。', "We want to document Japan's underground dance music scene through the eyes of the people who are actually there."],
    ['レポート、インタビュー、ガイド、短報を募集しています。', "We're looking for reports, interviews, guides and short news pieces."],
    ['TECHNO JAPAN で<wbr>書くと', 'What you get'],
    ['TECHNO JAPAN のフォロワー（ダンスミュージックが好きな人たち）に、記事を直接届けられる', "Your piece reaches TECHNO JAPAN's followers — people who love dance music — directly"],
    ['署名記事として残り、筆者ページに蓄積される', "It's published under your byline and collected on your writer page"],
    ['日本語と英語の2言語で公開される。英語版は編集部が用意する', 'Published in both Japanese and English; the editors prepare the translation'],
    ['記事がフェス・アーティスト・会場のデータベースと自動でつながり、関連ページから読まれ続ける', 'Articles link automatically to the festival, artist and venue database, so they keep being read from related pages'],
    ['Google ニュースの索引に載っている媒体で、ウェブ検索からも読まれる', 'TECHNO JAPAN is indexed by Google News and found through web search'],
    ['校正・写真のレイアウト・検索向けの調整は編集部が行う。書くことに集中できる', 'Editing, photo layout and search optimisation are handled by the editors — you focus on writing'],
    ['公開時に Instagram / Threads で告知する', 'Every piece is announced on Instagram and Threads'],
    ['書いている<wbr>人', 'Our writers'],
    ['ライターに<wbr>応募する', 'Apply to write'],
    ['過去の執筆記事', 'Previous articles (links)'],
    ['SNS アカウント', 'Social accounts'],
    ['URL を改行で。無ければ空欄で構いません', 'One URL per line; leave blank if none'],
    ['Instagram / X / Threads など', 'Instagram / X / Threads etc.'],
    ['WRITERS WANTED · レポート / インタビュー / ガイド / ニュース', 'WRITERS WANTED · Reports / Interviews / Guides / News'],
    ['応募フォームへ', 'Application form'],
    ['Stories →', 'Stories →'],
    ['01 — About', '01 — About'],
    ['02 — Why write', '02 — Why write'],
    ['Formats', 'Formats'],
    ['03 — Writers', '03 — Writers'],
    ['04 — Apply', '04 — Apply'],
    ['4 formats', '4 formats'],
    ['フェスやパーティの現場レポート。音、空間、人の動きを、その場にいた人の目で。', 'Reports from festivals and parties — sound, space and movement, seen by someone who was there.'],
    ['アーティスト、オーガナイザー、ベニューへのインタビュー。', 'Interviews with artists, organisers and venues.'],
    ['街、季節、ジャンルごとのガイド。初めて来る人にも、通う人にも。', 'Guides by city, season and genre — for first-timers and regulars alike.'],
    ['新しいフェスの告知、ラインナップ発表などのニュース。', 'News including new festival announcements and lineup reveals.'],
    ['authors DB', 'authors DB'],
    ['過去の記事や SNS を見て、編集部から連絡します。書きたいテーマがあれば一言添えてください。', 'The editors will review your previous work and social accounts. Tell us briefly what you would like to write about.'],
  ],
};

/* about.html の STATEMENT を EN 版で英語にするための対訳。
   **en/about.html は writeEnHub が JA から毎ビルド生成する。**手で英語化しても
   次のビルドで消える（2026-08-26 に実際に起きた。デプロイ中のビルドが
   手編集の英語を日本語へ巻き戻した）。文面を変えるときは JA 側と、
   この対訳の両方を更新する。JA 側の文が見つからなければビルドを止める
   （黙って JA のまま公開される事故を防ぐ）。 */
const ABOUT_EN_TEXT = [
  ['本物の音楽体験だけを。', 'Only real music experiences.'],
  ['すべては発信しない。厳選して届ける。', "We don't publish everything. We select."],
  ['日本と世界を、交差させる。', 'Crossing Japan and the world.'],
  ['どこにも偏らず、フラットであり続ける。', 'No capital, no agenda, no bias.'],
  ['日本のダンスフロアには、世界に誇るべき圧倒的なクオリティ、細部に宿るホスピタリティ、そして真摯な音楽体験が存在します。',
   "Japan's dancefloors hold world-class quality, hospitality woven into every detail, and a sincerity toward music itself."],
  ['私たちの目的は、音楽そのものを目的に世界中から人々が訪れるような、持続可能で熱量ある循環を、この地に生み出すことです。',
   'Our purpose is to create a lasting, passionate cycle here, one that draws people from around the world for the music itself.'],
  ['しかし、アンダーグラウンドカルチャーの美しさは、「ただ広めればいい」というものではありません。知る人ぞ知る場の空気感、限られた空間だからこそ成り立つ純度。それは、私たちが何よりも守るべき境界線です。',
   'But the beauty of underground culture is not something to simply spread. The air of places known only to those who know, the purity that exists because a space is limited. That is the boundary we protect above all.'],
  ['だからこそ、Techno Japanは、すべての情報を発信するメディアではありません。現場で感じ、深く賛同したイベントとカルチャーだけを、厳選して届けます。',
   'This is why Techno Japan does not publish everything. We select only the events and cultures we have felt and believed in, on the floor.'],
  ['私たちの視線は日本の内側にとどまりません。世界のダンスフロアで生まれるムーブメントを日本へ、日本の熱量を世界へ。本物の音楽体験に、国境はないからです。',
   "Our gaze does not stop at Japan's borders. Movements from the world's dancefloors to Japan, Japan's heat to the world. Authenticity knows no borders."],
  ['日本と世界をボーダレスに交差させることが、シーンを次へと進めていく。私たちはそう信じています。',
   'Crossing Japan and the world, borderless, is what moves this scene forward. That is what we believe.'],
  ['そして、ひとつの約束を。特定の資本や過度な商業的思惑、偏った思想を介入させず、客観的でフラットな視点を貫き続けます。',
   'And one promise. No capital, no agenda, no bias. We stay objective and flat, always.'],
  ['私たちが目指すのは、人、場所、音楽をつなぐ、シーンの接続点となるフラットなメディアです。',
   'What we aim to be is a flat, open media, a point of contact connecting people, places, and music.'],
  ['Techno Japanは、この姿勢で届けていきます。', 'This is how Techno Japan will keep delivering.'],
  // ---- STATEMENT 以外の about 全文（2026-08-27 ユーザー採用） ----
  ['Techno Japanは、日本のアンダーグラウンドなテクノ/ハウスシーンを扱うカルチャーメディアです。イベント情報の羅列にとどまらず、アーティスト、会場、フェスティバル、クラブカルチャーを、編集的な視点とシーンへの理解をもって紹介します。',
   "Techno Japan is a culture media covering Japan's underground techno and house scene. More than a listing of events, we present artists, venues, festivals and club culture with an editorial eye and a real understanding of the scene."],
  ['国内外の読者に向けて、日本のアンダーグラウンドをより見えやすく、より意味のあるものにすること。それが私たちの存在理由です。',
   "To make Japan's underground more visible, and more meaningful, for readers at home and abroad. That is why we exist."],
  ['日本のアンダーグラウンドシーンの最新記事、インタビュー、特集など。',
   "The latest stories, interviews and features from Japan's underground scene."],
  ['オープンエアのギャザリング、レイヴ、そして日本を代表する野外電子音楽フェスティバル。',
   "Open-air gatherings, raves, and Japan's defining outdoor electronic music festivals."],
  ['新しい才能から、確かなセレクターまで。日本のサウンドを形づくるアーティスト達。',
   "From emerging talent to trusted selectors. The artists shaping Japan's sound."],
  ['日本のアンダーグラウンドなナイトクラブやミュージックバー、そしてユニークな空間。',
   "Japan's underground nightclubs, music bars and singular spaces."],
  ['コラボレーション、取材・掲載のご相談、広告掲載、その他のお問い合わせはこちらから。',
   // 2026-12 ユニット5: エムダッシュを外した（編集の決まり）
   'For collaborations, press and listing inquiries, advertising, and anything else, reach us here.'],
  ['APPLY →', 'APPLY →'],
];

function enHubFromJa(html, page) {
  let s = html;
  const abs = (p) => `${BASE}/${p === 'index.html' ? '' : p}`;
  const menuKey = ({ 'index.html': 'top', 'news.html': 'news', 'festivals.html': 'festivals', 'artists.html': 'artists', 'venues.html': 'venues', 'tour.html': 'tour', 'about.html': 'about', 'favorites.html': 'favorites' })[page] || '';
  /* JA へ戻るリンクは、下の「内部リンクを /en/ へ」の置換に巻き込まれないよう、
     一時的な印（/__ja-top__・/__ja__/）で作って最後に戻す。
     2026-12 まで携帯のメニューの JA は `/${page}` で作っていたため、置換で
     /en/${page}（自分自身）に変わり、英語の一覧8枚で携帯から日本語に戻れなかった。 */
  const jaAlt = page === 'index.html' ? '/__ja-top__' : `/__ja__/${page}`;
  const jaMenu = menuOverlayHtml('ja', menuKey, `/en/${page}`);
  const enMenu = menuOverlayHtml('en', menuKey, jaAlt);
  if (!s.includes(jaMenu)) throw new Error(`${page}: JAメニューが見つからない（生成と不整合）`);
  s = s.split(jaMenu).join(enMenu);
  // 上のメニュー（<nav>）も日本語版の固定文字列を英語版へ。正規表現で <nav> を切らない（AGENTS.md）。
  const jaBar = navBarHtml('ja', `/en/${page}`, menuKey);
  const jaBarCount = s.split(jaBar).length - 1;
  if (jaBarCount !== 1) throw new Error(`${page}: JA の上のメニューの出現数が${jaBarCount}件（1件必須）`);
  s = s.replace(jaBar, navBarHtml('en', jaAlt, menuKey));
  const jaFooter = footerHtml('ja');
  if (!s.includes(jaFooter)) throw new Error(`${page}: JAフッターが見つからない（生成と不整合）`);
  s = s.split(jaFooter).join(footerHtml('en'));

  // トップのツアーの枠の値段と最初のツアーの行（tour.json から作る。fillTopTour と同じ関数で英語に）
  if (page === 'index.html') {
    const jaFacts = topTourFactsHtml('ja', TOUR);
    if (s.split(jaFacts).length - 1 !== 1) throw new Error('en/index: ツアーの枠の top2-tour-facts（日本語）が1件ではない（生成と不整合）');
    s = s.replace(jaFacts, () => topTourFactsHtml('en', TOUR));
  }

  // About の「運営」の区画と編集長の Person を英語に（どちらも名前の定数から作り直す。固定文字列で1件だけ置き換える）
  if (page === 'about.html') {
    const jaTeam = aboutTeamHtml('ja');
    if (s.split(jaTeam).length - 1 !== 1) throw new Error('en/about: 運営の区画（日本語）が1件ではない（生成と不整合）');
    s = s.replace(jaTeam, () => aboutTeamHtml('en'));
    const jaPerson = editorPersonJsonLd('ja');
    if (jaPerson) {
      const jaPersonBlock = ldBlock(jaPerson);
      if (s.split(jaPersonBlock).length - 1 !== 1) throw new Error('en/about: 編集長の Person が1件ではない（生成と不整合）');
      s = s.replace(jaPersonBlock, () => ldBlock(editorPersonJsonLd('en')));
    }
  }

  // パンくずと一覧の URL（JSON-LD）を英語ページの物に（SEO A5）。下の固定文言の置換より先に行う。
  s = localizeHubJsonLd(s, page);

  // 言語シグナル
  s = s.replace(/<html lang="[^"]*"/, '<html lang="en"');
  s = s.replace(/(property="og:locale" content=")[^"]*/, '$1en_US');

  // 正規URL と OGP URL を /en/ 側へ。
  // index.html だけ JA 側が "https://techno-japan.media/" とディレクトリ表記なので、
  // abs() が返す末尾スラッシュ形と一致させる。EN 側は /en/index.html を明示する
  // （/en/ でも配信されるが、canonical は1つに定めたいので実ファイル名にする）。
  const jaUrl = abs(page);
  s = s.replace(new RegExp(`(rel="canonical" href=")${jaUrl}"`), `$1${BASE}/en/${page}"`);
  s = s.replace(new RegExp(`(property="og:url" content=")${jaUrl}"`), `$1${BASE}/en/${page}"`);

  // description 系を英語のみに
  const d = EN_HUB_DESC[page];
  if (d) {
    for (const attr of ['name="description"', 'property="og:description"', 'name="twitter:description"']) {
      s = s.replace(new RegExp(`(<meta ${attr} content=")[^"]*`), `$1${d}`);
    }
    s = replaceCollectionPageDesc(s, d, page);
  }
  if (EN_HUB_TITLE[page]) s = replaceHubTitle(s, EN_HUB_TITLE[page], page);

  // Buttondown の言語タグだけは固定 HTML 属性を置換する。JS の式や
  // data.js の参照を置換すると、別の式まで巻き込むため行わない。
  if (USE_BUTTONDOWN && (page === 'index.html' || page === 'news.html')) {
    s = s.split('name="tag" value="ja"').join('name="tag" value="en"');
  }

  // 静的リンク一覧のラベルを EN 版へ差し替える。
  // href はこの下の /en/ 書き換えに任せるので、JA と同じ表記で出しておく。
  // 日本語名のフェス（森、道、市場 等）は name_en が無いので JA のまま残るが、
  // 会場名は EDITIONS の LOCATION が英字表記を持っているぶんだけ英語になる。
  const links = EN_HUB_LINKS[page];
  if (links) s = replaceHubLinksBlock(s, links.marker, links.html, `en/${page}`);
  for (const filter of (EN_HUB_FILTERS[page] || [])) s = replaceHubLinksBlock(s, filter.marker, filter.html, `en/${page}`);

  // 内部リンク: EN 版があるページだけ /en/ へ。相対・絶対の両表記に対応する。
  s = s.replace(/href="\/?((?:index|news|festivals|artists|venues|about|submit|writers|favorites|tour)\.html)(\?[^\"]*)?"/g,
    (m, p, query = '') => (EN_PAGES.has(p) ? `href="/en/${p}${query}"` : m));
  // JA の正式なトップURLを EN 側の正式なトップURLへ変換する。
  // EN メニュー内の JA 切替だけは後でルートへ戻すため一時的な印を使う。
  s = s.replace(/href="\/"/g, 'href="/en/index.html"');
  s = s.replace(/href="\/__ja-top__"/g, 'href="/"');
  s = s.replace(/href="\/__ja__\//g, 'href="/');
  s = s.replace(/href="\/index\.html"/g, 'href="/"');

  // JA ハブは共有アセットを相対パスで読んでいる。/en/ に置くと /en/data-hub.js を
  // 探して 404 になり、FESTIVALS is not defined でページ全体が死ぬ。
  // ルート相対へ正規化する。?v のクエリは維持する（キャッシュバスティング §9-11）。
  s = s.replace(/(<(?:script|link)[^>]*(?:src|href)=")((?!https?:|\/|#|mailto:|data:)[a-z0-9-]+\.(?:js|css)(?:\?v=\d+)?)"/g,
    '$1/$2"');

  // 詳細ページへのリンクを EN 側へ。A1 の静的リンク一覧と、SPA が描画する
  // カードの両方が対象。EN 詳細は 206枚すべて実在する。
  s = s.replace(/href="\/(festivals|artists|venues|articles)\//g, 'href="/en/$1/');
  s = s.replace(/href="\/\$\{/g, 'href="/en/${');   // JS テンプレート内の絶対パス
  s = s.replace(/`\/(festivals|artists|venues|articles)\/\$\{/g, '`/en/$1/${');

  // 固定文言
  for (const [ja, en] of EN_HUB_TEXT) s = s.split(ja).join(en);

  // about の STATEMENT 対訳（各文は JA 内で一意であることを 2026-08-26 に確認済み）
  if (page === 'about.html') {
    for (const [ja, en] of ABOUT_EN_TEXT) {
      if (!s.includes(ja)) throw new Error(`en/about: 置換元が見つからない（JA側の文が変わった？）: ${ja.slice(0, 24)}…`);
      s = s.split(ja).join(en);
    }
  }

  const pageText = EN_PAGE_TEXT[page];
  if (pageText) {
    for (const [ja, en] of pageText) {
      const occurrences = s.split(ja).length - 1;
      if (occurrences !== 1) throw new Error(`en/${page}: 置換元の出現数が${occurrences}件（1件必須）: ${ja.slice(0, 24)}…`);
      s = s.replace(ja, en);
    }
  }
  if (page === 'submit.html') s = localizeEnglishApplyPrefectureOptions(s);
  s = s.split('メニューを開く').join('Open menu');
  s = s.split('メニューを閉じる').join('Close menu');
  s = s.split('本文へ移動').join('Skip to content');
  if (page === 'writers.html') s = s.replace('https://techno-japan.media/writers.html?sent=1', 'https://techno-japan.media/en/writers.html?sent=1');

  // hreflang: JA 側の3行を EN 視点の3行へ「置換」する。
  // 追記にすると JA から引き継いだ分と二重になる（6本出る）。
  s = s.replace(/<link rel="alternate" hreflang="[^"]*" href="[^"]*">\n?/g, '');
  s = s.replace(`<link rel="canonical" href="${BASE}/en/${page}">`,
    `<link rel="canonical" href="${BASE}/en/${page}">\n${hreflangPair(page, 'en')}`);

  // 言語トグル（JA 側と対になる形）。
  // `<span class="nav-lang">[\s\S]*?</span></span>` のような緩い正規表現は使わない。
  // nav-lang 内には </span></span> が現れないため 10KB 先まで走り、
  // 詳細ビューのマークアップ152行を巻き込んで消す事故を起こした。
  // 実際に生成される固定文字列だけを対象にする。
  // 2026-12: 上のメニューは navBarHtml('en') で丸ごと差し替えるので、ここでは置換でなく
  // 「JA の印が残っていない」「EN の印が1つある」を確かめるだけにする。
  const jaToggle = `<span class="nav-lang"><span class="nav-lang-cur">JA</span><span class="nav-lang-sep">/</span><a href="/en/${page}">EN</a></span>`;
  const enToggle = `<span class="nav-lang"><a href="${page === 'index.html' ? '/' : `/${page}`}">JA</a><span class="nav-lang-sep">/</span><span class="nav-lang-cur">EN</span></span>`;
  if (s.includes(jaToggle)) throw new Error(`${page}: JA の言語トグルが英語版に残っている`);
  if (s.split(enToggle).length - 1 !== 1) throw new Error(`${page}: 英語版の言語トグルが1つではない（生成と不整合）`);
  if (s.includes('/__ja__/') || s.includes('/__ja-top__')) throw new Error(`${page}: JA へ戻るリンクの一時的な印が残っている`);

  return s;
}

/* 一覧の JSON-LD を英語ページの物に（SEO A5・2026-12）。
   - BreadcrumbList: 各段の item を /en/ 側（トップは /en/index.html）へ、名前を BREADCRUMB_SECTIONS の英語へ。
   - CollectionPage・WebPage の url: 日本語の URL なら /en/ 側へ。inLanguage が ja なら en へ。
   JSON として読んで値を確かめてから、その値の文字列だけを差し替える（生の塊を正規表現で書き換えない。§9-16）。
   整形も行数も変わらない。見つからない・2つ以上ある時はビルドを止める（日本語の URL が英語ページに残る事故を防ぐ）。 */
function localizeHubJsonLd(html, page) {
  const enUrl = (url) => {
    if (url === `${BASE}/`) return `${BASE}/en/index.html`;
    const m = url.startsWith(`${BASE}/`) ? url.slice(BASE.length + 1) : null;
    if (m && EN_PAGES.has(m)) return `${BASE}/en/${m}`;
    return null;
  };
  const reEsc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return html.replace(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g, (block, json) => {
    let parsed;
    try { parsed = JSON.parse(json); } catch { return block; }
    let out = block;
    const swap = (re, to, what) => {
      const hits = out.match(new RegExp(re.source, 'g')) || [];
      if (hits.length !== 1) throw new Error(`en/${page}: JSON-LD の${what}が${hits.length}件（1件必須）`);
      out = out.replace(re, to);
    };
    for (const o of (Array.isArray(parsed) ? parsed : [parsed])) {
      if (!o || typeof o !== 'object') continue;
      if (o['@type'] === 'BreadcrumbList') {
        for (const it of o.itemListElement || []) {
          const url = String(it.item || '');
          if (url.startsWith(`${BASE}/en/`)) continue;
          const toUrl = enUrl(url);
          if (!toUrl) throw new Error(`en/${page}: パンくずの ${url} に英語ページが無い`);
          const path = url.slice(BASE.length);
          const section = BREADCRUMB_SECTIONS[path];
          const toName = it.name === 'TECHNO JAPAN' ? it.name : section ? section.en : null;
          if (!toName) throw new Error(`en/${page}: パンくずの名前 ${it.name} の英語が BREADCRUMB_SECTIONS に無い`);
          swap(new RegExp(`("name":\\s*)${reEsc(JSON.stringify(it.name))}(,\\s*"item":\\s*)${reEsc(JSON.stringify(url))}`),
            (_, a, b) => `${a}${JSON.stringify(toName)}${b}${JSON.stringify(toUrl)}`, `パンくず（${it.name}）`);
        }
      }
      if ((o['@type'] === 'CollectionPage' || o['@type'] === 'WebPage') && typeof o.url === 'string' && !o.url.startsWith(`${BASE}/en/`)) {
        const toUrl = enUrl(o.url);
        if (!toUrl) throw new Error(`en/${page}: ${o['@type']}.url ${o.url} に英語ページが無い`);
        swap(new RegExp(`("url":\\s*)${reEsc(JSON.stringify(o.url))}`), (_, a) => `${a}${JSON.stringify(toUrl)}`, `${o['@type']}.url`);
      }
      // 掲載申請の WebPage は inLanguage "ja" のまま英語ページに来ていた（2026-12 に気づいて直した）
      if ((o['@type'] === 'CollectionPage' || o['@type'] === 'WebPage') && o.inLanguage === 'ja') {
        swap(/("inLanguage":\s*)"ja"/, (_, a) => `${a}"en"`, `${o['@type']}.inLanguage`);
      }
    }
    return out;
  });
}

/* Google Form の value は JA/EN で共通のまま、EN 版の表示だけ英語にする。
   value を変えるとフォームの選択肢と一致せず送信できなくなるため、option の
   value 属性から表示文字列を作る。手編集で戻る事故を防ぐため、EN ハブ生成時に
   毎回適用する。 */
function localizeEnglishApplyPrefectureOptions(html) {
  const selectPattern = /(<select\b[^>]*\bid="apply-prefecture"[^>]*>)([\s\S]*?)(<\/select>)/;
  const match = html.match(selectPattern);
  if (!match) throw new Error('en/submit.html: apply-prefecture が見つからない');
  const body = match[2].replace(/(<option\b[^>]*\bvalue="([^"]*)"[^>]*>)([\s\S]*?)(<\/option>)/g,
    (option, open, value, _text, close) => {
      if (!value) return option;
      const separator = value.indexOf(' / ');
      const label = separator >= 0 ? value.slice(separator + 3) : value;
      return `${open}${label}${close}`;
    });
  return html.replace(selectPattern, `${match[1]}${body}${match[3]}`);
}

/* JSON-LD の description を EN 版へ。

   EN_HUB_DESC を meta 3種にしか適用しておらず、JSON-LD の description が
   JA のまま残っていた（2026-08-03、en_hub_jsonld_ja_chars で検出。
   EN ハブ4枚が日本語併記だった）。

   対象は CollectionPage.description だけにする。index.html の
   WebSite.description は「サイト全体の説明」で、ページの説明で上書きするのは
   意味的に誤り。あちらは元から英語で日本語の混入も無い。

   置換は JSON.parse で値を特定してから、その文字列リテラルだけを差し替える。
   生ブロックを正規表現で書き換えない（§9-16）。整形も行数も変わらないので、
   「JA と EN の行数を比較する」という検証がそのまま使える。 */
function replaceCollectionPageDesc(html, desc, page) {
  return html.replace(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g, (block, json) => {
    let parsed;
    try { parsed = JSON.parse(json); } catch { return block; }   // 解析できない塊は触らない
    let out = block;
    for (const o of (Array.isArray(parsed) ? parsed : [parsed])) {
      if (!o || o['@type'] !== 'CollectionPage') continue;
      if (typeof o.description !== 'string' || o.description === desc) continue;
      const literal = JSON.stringify(o.description);
      // 見つからないなら黙って素通りさせない。JSON の整形が想定と違うということで、
      // 素通りさせると「置換したつもりで JA が残る」= 今回直している事故そのものになる。
      if (!out.includes(literal)) {
        throw new Error(`${page}: JSON-LD の description を特定できない（整形が想定と違う）`);
      }
      out = out.split(literal).join(JSON.stringify(desc));
    }
    return out;
  });
}

/* 一覧の題を英語に。日本語の題を <title> から読み、og:title・twitter:title・CollectionPage.name の
   同じ文字列だけを差し替える（JSON-LD は JSON として読んで name を確かめる。生の塊を正規表現で書き換えない）。
   どこか1つでも見つからなければビルドを止める（日本語の題が英語ページに残る事故を防ぐ）。 */
function replaceHubTitle(html, title, page) {
  const ja = (html.match(/<title>([^<]*)<\/title>/) || [])[1];
  if (!ja) throw new Error(`${page}: <title> が見つからない`);
  let out = html;
  for (const [from, to] of [
    [`<title>${ja}</title>`, `<title>${esc(title)}</title>`],
    [`<meta property="og:title" content="${ja}">`, `<meta property="og:title" content="${esc(title)}">`],
    [`<meta name="twitter:title" content="${ja}">`, `<meta name="twitter:title" content="${esc(title)}">`],
  ]) {
    if (out.split(from).length - 1 !== 1) throw new Error(`${page}: 題の置換元が1件ではない: ${from.slice(0, 40)}…`);
    out = out.replace(from, to);
  }
  let named = 0;
  out = out.replace(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g, (block, json) => {
    let parsed;
    try { parsed = JSON.parse(json); } catch { return block; }
    const items = Array.isArray(parsed) ? parsed : [parsed];
    if (!items.some((o) => o && o['@type'] === 'CollectionPage' && o.name === ja)) return block;
    const literal = `"name": ${JSON.stringify(ja)}`;
    if (block.split(literal).length - 1 !== 1) throw new Error(`${page}: CollectionPage.name を特定できない（整形が想定と違う）`);
    named += 1;
    return block.replace(literal, `"name": ${JSON.stringify(title)}`);
  });
  if (named !== 1) throw new Error(`${page}: CollectionPage.name の置換が${named}件（1件必須）`);
  return out;
}

function hreflangPair(page, self) {
  // index の JA 版は "/" で配信される（canonical もそう書かれている）ので合わせる
  const ja = page === 'index.html' ? `${BASE}/` : `${BASE}/${page}`;
  const en = `${BASE}/en/${page}`;
  return [
    `<link rel="alternate" hreflang="${self}" href="${self === 'ja' ? ja : en}">`,
    `<link rel="alternate" hreflang="${self === 'ja' ? 'en' : 'ja'}" href="${self === 'ja' ? en : ja}">`,
    `<link rel="alternate" hreflang="x-default" href="${en}">`,
  ].join('\n');
}

/* JA ハブを正す（lang / hreflang / 言語トグル）。EN 生成の前に実行する。
   全ハブが <html lang="en"> なのに og:locale="ja_JP" という矛盾状態だった。 */
function fixJaHub(fileName) {
  const file = path.join(LP_DIR, fileName);
  let s = fs.readFileSync(file, 'utf8');
  const before = s;
  const menuKey = ({ 'index.html': 'top', 'news.html': 'news', 'festivals.html': 'festivals', 'artists.html': 'artists', 'venues.html': 'venues', 'about.html': 'about' })[fileName] || '';
  const menuStart = s.indexOf('<div class="nav-overlay"');
  const menuEndCandidates = menuStart < 0 ? [] : ['\n<!--', '\n<main', '\n<section', '\n<footer'].map((marker) => s.indexOf(marker, menuStart)).filter((index) => index >= 0);
  const menuEnd = menuEndCandidates.length ? Math.min(...menuEndCandidates) : -1;
  if (menuStart < 0 || menuEnd < 0) throw new Error(`${fileName}: nav-overlay の境界が見つからない`);
  const menu = menuOverlayHtml('ja', menuKey, `/en/${fileName}`);
  s = s.slice(0, menuStart) + menu + s.slice(menuEnd);

  // favorites.js が更新する見出しを共通部品の差し替えで失わない。
  // EN はこの JA ハブから生成するため、ここで構造を復元しておく。
  if (fileName === 'favorites.html' && !s.includes('id="page-subtitle"')) {
    s = s.replace(
      '<div class="nav-overlay"',
      '<header class="page-header">\n' +
      '  <h1 class="page-title">FAVORITES</h1>\n' +
      '  <div class="page-subtitle" id="page-subtitle">YOUR SAVED FESTIVALS · ARTISTS · VENUES</div>\n' +
      '</header>\n' +
      '<div class="nav-overlay"',
    );
  }

  s = s.replace(/<html lang="[^"]*"/, '<html lang="ja"');
  s = s.replace(/(<meta http-equiv="Content-Security-Policy" content=")[^"]*/, `$1${fileName === 'submit.html' ? APPLY_CSP : fileName === 'writers.html' ? WRITER_CSP : CSP}`);

  if ((fileName === 'submit.html' || fileName === 'writers.html') && !s.includes("G-4MHCNR7D26")) {
    s = s.replace('</head>', `${STATIC_GA}\n</head>`);
  }

  if (USE_BUTTONDOWN && (fileName === 'index.html' || fileName === 'news.html')) {
    s = s.replace(/(<section class="newsletter"[\s\S]*?<form class="newsletter-form")[^>]*>[\s\S]*?<\/form>([\s\S]*?<\/section>)/,
      (match, formStart, afterForm) => {
        const button = match.match(/<button type="submit">([\s\S]*?)<\/button>/)?.[1] || 'SUBSCRIBE';
        const form = [
          `${formStart} action="https://buttondown.com/api/emails/embed-subscribe/${esc(BUTTONDOWN_USERNAME)}" method="POST">`,
          '    <input type="email" name="email" required placeholder="your@email.com">',
          '    <input type="hidden" name="embed" value="1">',
          '    <input type="hidden" name="tag" value="ja">',
          `    <button type="submit">${button}</button>`,
          '  </form>',
        ].join('\n');
        return `${form}${afterForm}`;
      });
  }

  if (!/<meta name="robots" content="noindex(?:,|\")/.test(s) && !s.includes('max-image-preview:large')) {
    s = s.replace(/(<meta name="description"[^>]*>)/, '$1\n<meta name="robots" content="max-image-preview:large">');
  }

  if (fileName === 'index.html' || fileName === 'about.html') {
    s = ensureNewsMediaOrganization(s, fileName);
  }
  if (fileName === 'about.html') s = fillAboutTeam(s, 'ja', fileName);
  if (fileName === 'index.html') s = fillTopTour(s, TOUR);

  const canon = fileName === 'index.html'
    ? `<link rel="canonical" href="${BASE}/">`
    : `<link rel="canonical" href="${BASE}/${fileName}">`;
  if (s.includes(canon) && !s.includes('hreflang')) {
    s = s.replace(canon, `${canon}\n${hreflangPair(fileName, 'ja')}`);
  }
  // 言語トグルを nav-social の直後に置く（無ければ nav-links の末尾）
  if (!s.includes('nav-lang')) {
    const toggle = `<span class="nav-lang"><span class="nav-lang-cur">JA</span><span class="nav-lang-sep">/</span><a href="/en/${fileName}">EN</a></span>`;
    s = s.replace(/(<span class="nav-social">[\s\S]*?<\/span>)(\s*<\/div>)/, `$1\n    ${toggle}$2`);
  }
  if (s === before) return false;
  fs.writeFileSync(file, s);
  return true;
}

/* index/about は手書きのJSON-LDを持つため、JAを正規化してからENへ引き継ぐ。
   既存のWebSite / BreadcrumbListは残し、報道主体だけを独立ブロックで宣言する。
   2026-12 ユニット5（SEO A3）: 前は「もう入っていれば何もしない」作りで、ORG_JSONLD を変えても
   index と about の塊が古いまま残った。今は既存の塊を JSON として読み、今の ORG_JSONLD に置き換える。
   About だけは編集長の Person を組織の直後に置く（名前の定数が空なら出さない・古い塊は消す）。 */
function ensureNewsMediaOrganization(html, page) {
  const orgBlock = ldBlock(ORG_JSONLD);
  const person = page === 'about.html' ? editorPersonJsonLd('ja') : null;
  const replacement = person ? `${orgBlock}\n${ldBlock(person)}` : orgBlock;
  let orgs = 0;
  // 塊と、その後ろの改行1つを単位に扱う（消す時に空行を残さない）
  let out = html.replace(/<script type="application\/ld\+json">([\s\S]*?)<\/script>\n?/g, (block, json) => {
    let parsed;
    try { parsed = JSON.parse(json); } catch { return block; }   // 解析できない塊は触らない
    if (parsed?.['@type'] === 'NewsMediaOrganization') {
      orgs += 1;
      return `${replacement}\n`;
    }
    if (parsed?.['@type'] === 'Person' && parsed?.['@id'] === EDITOR_ID) return '';
    return block;
  });
  if (orgs > 1) throw new Error(`${page}: NewsMediaOrganization の塊が${orgs}件ある（1件にまとめる）`);
  if (orgs === 0) {
    const first = '<script type="application/ld+json">';
    if (!out.includes(first)) throw new Error(`${page}: JSON-LDの挿入位置が見つかりません`);
    out = out.replace(first, `${replacement}\n${first}`);
  }
  return out;
}

/* About の「運営」の区画の中身を、名前の定数から書き込む（印の間だけ。印が無ければビルドを止める）。 */
function fillAboutTeam(html, lang, page) {
  const start = html.indexOf(ABOUT_TEAM_START);
  const end = html.indexOf(ABOUT_TEAM_END);
  if (start < 0 || end < start || html.indexOf(ABOUT_TEAM_START, start + 1) >= 0) {
    throw new Error(`${page}: 運営の区画の印（TJ_ABOUT_TEAM）が1組ではない`);
  }
  return `${html.slice(0, start + ABOUT_TEAM_START.length)}\n${aboutTeamHtml(lang)}\n${html.slice(end)}`;
}

function writeEnHub(fileName) {
  const src = fs.readFileSync(path.join(LP_DIR, fileName), 'utf8');
  const out = path.join(LP_DIR, 'en', fileName);
  const html = enHubFromJa(src, fileName);
  const cur = fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : null;
  if (cur === html) return false;
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, html);
  return true;
}

/* STATIC_LINKS ブロックの中身を差し替える。JA への書き出し（writeHubLinks）と
   EN 生成時のラベル差し替え（enHubFromJa）で共通に使う。
   START/END はマーカー名込みの固定文字列なので、間を [\s\S]*? で取って安全。 */
function replaceHubLinksBlock(source, markerName, html, label) {
  const start = `<!-- STATIC_LINKS:${markerName}:START -->`;
  const end = `<!-- STATIC_LINKS:${markerName}:END -->`;
  const pattern = new RegExp(`${start}[\\s\\S]*?${end}`);
  if (!pattern.test(source)) {
    throw new Error(`${label}: 静的リンクの生成マーカーが見つかりません`);
  }
  return source.replace(pattern, `${start}\n${html}\n${end}`);
}

function festivalHubExtraBlock(festivals) {
  const today = todayInJapan();
  const desc = {};
  for (const festival of festivals) {
    const range = String(festival.date || '').split('/');
    const end = range[1] || range[0];
    if (!ISO_DATE.test(range[0]) || !ISO_DATE.test(end) || end < today) continue;
    if (festival.desc || festival.desc_en) {
      desc[festival.id] = {
        ...(festival.desc ? { ja: truncate(festival.desc, 160) } : {}),
        ...(festival.desc_en ? { en: truncateAtWord(festival.desc_en, 280) } : {}),
      };
    }
  }
  const allDates = { ...CONTENT_DATES, ...CONTENT_DATE_UPDATES };
  const updated = Object.entries(allDates)
    .filter(([key]) => key.startsWith('festival:'))
    .map(([, value]) => value.date)
    .filter(Boolean)
    .sort()
    .pop() || '';
  const json = JSON.stringify({ updated, desc }).replace(/<\/script/gi, '<\\/script');
  return `<!-- HUB_EXTRA:FESTIVALS:START -->\n<script type="application/json" id="festival-hub-extra">${json}</script>\n<!-- HUB_EXTRA:FESTIVALS:END -->`;
}

function replaceFestivalHubExtra(source, block, label) {
  const pattern = /<!-- HUB_EXTRA:FESTIVALS:START -->[\s\S]*?<!-- HUB_EXTRA:FESTIVALS:END -->/;
  if (!pattern.test(source)) throw new Error(`${label}: FESTIVALS HUB_EXTRA marker missing`);
  return source.replace(pattern, block);
}

function writeHubLinks(fileName, markerName, html) {
  const file = path.join(LP_DIR, fileName);
  const source = fs.readFileSync(file, 'utf8');
  const next = replaceHubLinksBlock(source, markerName, html, fileName);
  if (next === source) return false;
  fs.writeFileSync(file, next);
  return true;
}


/* ==============================================================
   AI検索向けの機械可読データ（llms.txt / events.json）
   ==============================================================

   生成AI検索（ChatGPT / Perplexity / AI Overviews）は「一覧を1回で
   読める場所」を強く好む。HTML を473ページ巡回させるより、
   要点をまとめた2ファイルを置くほうが引用されやすい。AUDIT §9-79。

   ・events.json … 今後の開催回（日付・場所・座標・チケット）。日付昇順
   ・llms.txt    … サイトの説明と主要な入口（llmstxt.org の慣行に沿う）

   **タイムスタンプを埋めない。**毎日の再生成コミット（generate-meta）で
   中身が変わっていないのに毎回差分が出る、を避ける。 */
function buildAiSurface({ pubFests, editionsByFestival, pubVenues, pubArtists, pubArticles }) {
  const today = todayInJapan();
  const events = [];
  for (const f of pubFests) {
    for (const ed of (editionsByFestival.get(String(f.id)) || [])) {
      const start = String(ed.DATE_START || '');
      if (!ISO_DATE.test(start)) continue;
      const end = ISO_DATE.test(String(ed.DATE_END || '')) ? ed.DATE_END : start;
      if (end < today) continue;                                   // 終わった回は載せない
      if (String(ed.STATUS || '').trim().toLowerCase() === 'cancelled') continue;
      events.push({
        name: `${f.name} ${editionLabel(editionIdentifier(ed))}`.trim(),
        url: `${BASE}/festivals/${encodeURIComponent(f.id)}.html`,
        start,
        end,
        ...(ed.LOCATION ? { venue: ed.LOCATION } : {}),
        ...(ed.PREF ? { pref: ed.PREF } : {}),
        ...(Number(ed.LAT) && Number(ed.LNG) ? { lat: Number(ed.LAT), lng: Number(ed.LNG) } : {}),
        ...(Array.isArray(f.genre) && f.genre.length ? { genres: f.genre } : {}),
        ...(ed.TICKETURL ? { tickets: ed.TICKETURL } : {}),
      });
    }
  }
  events.sort((a, b) => a.start.localeCompare(b.start) || a.name.localeCompare(b.name));

  const eventsJson = JSON.stringify({
    source: `${BASE}/`,
    license: 'データの出典として techno-japan.media へのリンクを求めます',
    count: events.length,
    events,
  }, null, 2) + '\n';

  const lines = [
    '# TECHNO JAPAN',
    '',
    `> 日本のテクノ / ハウスの独立メディア。フェスティバル${pubFests.length}件・`,
    `> アーティスト${pubArtists.length}名・会場${pubVenues.length}件・記事${pubArticles.length}本を日英で掲載し、`,
    '> 開催日・場所・出演者を構造化データ（schema.org）付きで公開している。',
    '',
    `## 今後の開催予定（${events.length}件）`,
    '',
    ...events.slice(0, 40).map((e) =>
      `- ${e.start}${e.end !== e.start ? `〜${e.end}` : ''}: [${e.name}](${e.url})` +
      `${e.venue ? ` — ${e.venue}` : ''}${e.pref ? `, ${e.pref}` : ''}`),
    ...(events.length > 40 ? [`- …ほか ${events.length - 40} 件は events.json を参照`] : []),
    '',
    '## 一覧',
    '',
    `- [Festivals](${BASE}/festivals.html)`,
    `- [Artists](${BASE}/artists.html)`,
    `- [Venues](${BASE}/venues.html)`,
    `- [News](${BASE}/news.html)`,
    `- [English](${BASE}/en/)`,
    '',
    '## 最新記事',
    '',
    ...[...pubArticles]
      .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')))
      .slice(0, 20)
      .map((a) => {
        const title = String(a.title || a.id || '').replace(/\s+/g, ' ').trim();
        const excerpt = stripTags(a.excerpt || '').replace(/\s+/g, ' ').trim();
        const ja = `${BASE}/articles/${encodeURIComponent(a.id)}.html`;
        const hasEn = !!(a.title_en || a.body_en);
        const en = hasEn ? ` / [EN](${BASE}/en/articles/${encodeURIComponent(a.id)}.html)` : '';
        return `- ${a.date || ''}: [${title}](${ja}) — ${excerpt}${en}`;
      }),
    '',
    '## 機械可読データ',
    '',
    `- [Events (JSON)](${BASE}/events.json): 今後の開催回。日付・場所・座標・チケットURL`,
    `- [Sitemap](${BASE}/sitemap.xml)`,
    `- [RSS](${BASE}/rss.xml)`,
    '',
  ];
  const llmsTxt = lines.join('\n');

  const writeIfChanged = (file, content) => {
    if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === content) return false;
    fs.writeFileSync(file, content);
    return true;
  };
  const w1 = writeIfChanged(path.join(LP_DIR, 'events.json'), eventsJson);
  const w2 = writeIfChanged(path.join(LP_DIR, 'llms.txt'), llmsTxt);
  console.log(`AI surface: events.json ${events.length}件 (${w1 ? 'updated' : 'unchanged'}), llms.txt (${w2 ? 'updated' : 'unchanged'})`);
}


function main() {
  // tour.json は最初に読む。金曜・土曜以外の日付などで止まる時に、記事やフェスのページを書き出す前に止める
  // （途中まで作り直した生成物を残さない）。
  TOUR = loadTour();
  IMAGE_DIMENSIONS = loadImageDimensions();
  CARD_DERIVATIVES = loadCardDerivatives();
  const rawData = loadData();
  const rawLineups = loadItems(LINEUPS_PATH, 'lineups.json');
  const normalized = normalizeLineupMarkersInData(rawData, rawLineups);
  const data = normalized;
  const AUTHORS = loadOptionalItems(AUTHORS_PATH, 'authors.json');
  data.AUTHORS = AUTHORS;
  const now = buildNow();
  // Freeze the clock for every downstream helper in this pipeline.
  if (!process.env.TJ_BUILD_NOW) process.env.TJ_BUILD_NOW = now.toISOString();
  const sourceArticles = Array.isArray(data.ARTICLES) ? data.ARTICLES : [];
  // Validate scheduled articles before filtering them so a future article cannot
  // become invalid at the moment it is released.
  validateArticleShortcodes({ ...data, ARTICLES: sourceArticles });
  const invalidScheduled = sourceArticles.filter((article) => String(article?.status || '').trim().toLowerCase() === 'scheduled' && !parsePublishAt(article?.publishAt));
  invalidScheduled.forEach((article) => console.warn(`⚠️ scheduled記事 ${article.id || '(no-id)'} の publishAt を解釈できません。非公開として扱います。`));
  const pendingArticles = sourceArticles.filter((article) => String(article?.status || '').trim().toLowerCase() === 'scheduled' && parsePublishAt(article?.publishAt)?.getTime() > now.getTime());
  if (pendingArticles.length) {
    console.log(`予約中の記事: ${pendingArticles.length}件`);
    pendingArticles.forEach((article) => console.log(`  - ${article.id || '(no-id)'}: ${article.publishAt}`));
  }
  data.ARTICLES = sourceArticles.filter((article) => isArticleLive(article, now));
  /* data-hub.js は CMS の Publish が送るものと同じ中身に保つ（check_data_hub.mjs が突き合わせる）。
     公開日時の読み替えはその後に行い、ハブ側は LP/localize.js が同じ規則で読み替える。 */
  console.log(`Hub data: ${writeHubDataJs(data) ? 'updated' : 'unchanged'}`);
  data.ARTICLES = data.ARTICLES.map(withPublishedTime);
  const { ARTISTS = [], FESTIVALS = [], VENUES = [], ARTICLES = [] } = data;
  VISITING_JAPAN_STORIES = ARTICLES.filter((article) => Array.isArray(article?.tags) && article.tags.some((tag) => String(tag).trim().toLowerCase() === VISITING_JAPAN_TAG)).length;
  const EDITIONS = loadItems(EDITIONS_PATH, 'editions.json');
  const PROGRAMS = loadOptionalItems(PROGRAMS_PATH, 'programs.json');
  const LINEUPS = normalized.LINEUPS;
  const ALL_ARTISTS = loadItems(ARTISTS_PATH, 'artists.json');

  // 安全弁: data.js の主要配列が空なのに既存ページが大量にある場合、
  // 生成を続けると writeAll の掃除で全ページ削除→本番404になる
  // （2026-07-23〜30 のフェス全消失事故の再発防止・CI側の最後の砦）。
  for (const [name, arr, dir] of [['FESTIVALS', FESTIVALS, 'festivals'], ['ARTISTS', ARTISTS, 'artists'], ['VENUES', VENUES, 'venues']]) {
    const existing = fs.existsSync(path.join(LP_DIR, dir)) ? fs.readdirSync(path.join(LP_DIR, dir)).filter((f) => f.endsWith('.html')).length : 0;
    if (arr.length === 0 && existing > 10) {
      console.error(`⛔ ${name} が data.js で0件ですが既存ページが${existing}件あります。` +
        `シート/Publishの障害の可能性が高いため、ページ削除を防ぐべく生成を中断します。`);
      process.exit(1);
    }
  }

  const valid = (x) => x && x.id && String(x.id).trim();
  const festivalIds = new Set(FESTIVALS.filter(valid).map((f) => String(f.id)));
  const editionIds = new Set();
  const editionsByFestival = new Map();
  for (const ed of EDITIONS) {
    if (!ed.EDITION_ID || !ed.FESTIVAL_ID) throw new Error('editions.json: EDITION_ID / FESTIVAL_ID が空の行があります');
    if (editionIds.has(ed.EDITION_ID)) throw new Error(`editions.json: EDITION_ID 重複 "${ed.EDITION_ID}"`);
    if (!festivalIds.has(String(ed.FESTIVAL_ID))) throw new Error(`editions.json: FESTIVAL_ID 参照切れ "${ed.FESTIVAL_ID}"`);
    editionIds.add(ed.EDITION_ID);
    if (!editionsByFestival.has(ed.FESTIVAL_ID)) editionsByFestival.set(ed.FESTIVAL_ID, []);
    editionsByFestival.get(ed.FESTIVAL_ID).push(ed);
  }
  const lineupsByEdition = new Map();
  for (const row of LINEUPS) {
    const key = String(row.EDITION_ID || '');
    if (!lineupsByEdition.has(key)) lineupsByEdition.set(key, []);
    lineupsByEdition.get(key).push(row);
  }
  const festivalData = buildEventFestivalData({ festivals: FESTIVALS, editionsByFestival, lineupsByEdition, artists: ARTISTS });
  const artistData = buildArtistCardData(ARTISTS);
  const resolveEntities = makeEntityResolver({ ARTISTS, FESTIVALS, VENUES, ARTICLES }, festivalData, artistData);
  // Re-check the actual public set so a live article cannot link to a future
  // scheduled article whose page is intentionally absent.
  validateArticleShortcodes({ ARTISTS, FESTIVALS, VENUES, ARTICLES });
  const authorIndex = buildAuthorIndex(AUTHORS, ARTICLES);

  // CMS未接続のローカル確認用。通常ビルドには一切含めず、reports配下へ
  // JA/ENの静的ページだけを書き出す。公開データのdraft除外ルールは維持する。
  if (DRAFT_PREVIEW_PATH) {
    const draft = loadDraftPreview(DRAFT_PREVIEW_PATH);
    const jaEvents = parseEvents(draft.body || '');
    const enEvents = parseEvents(draft.body_en || draft.body || '');
    if (jaEvents.length < 5 || enEvents.length < 5) {
      throw new Error(`draft preview: JA/ENともイベントカード5件以上が必要です (JA=${jaEvents.length}, EN=${enEvents.length})`);
    }
    fs.rmSync(DRAFT_PREVIEW_DIR, { recursive: true, force: true });
    for (const lang of ['ja', 'en']) {
      const built = articlePage(draft, resolveEntities, lang, FESTIVALS, editionsByFestival, [], festivalData, ARTICLES, ARTISTS, authorIndex, lineupsByEdition, ALL_ARTISTS);
      const relative = path.relative(LP_DIR, built.file);
      const file = path.join(DRAFT_PREVIEW_DIR, relative);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, built.html);
      console.log(`Draft preview ${lang}: ${file}`);
    }
    console.log(`Draft preview events: JA=${jaEvents.length}, EN=${enEvents.length}`);
    return;
  }

  const pubArticles = ARTICLES.filter(valid).filter((a) => isArticleLive(a, now));
  const pubFests = FESTIVALS.filter(valid);
  const pubArtists = ARTISTS.filter(valid);
  const pubVenues = VENUES.filter(valid).filter((v) => v.name && v.city && v.city !== 'undefined');
  const pubAuthors = [...authorIndex.values()].filter((author) => author.stories.length > 0);
  const artistsById = new Map(pubArtists.map((artist) => [String(artist.id), artist]));
  const allArtistsById = new Map(ALL_ARTISTS.map((artist) => [String(artist.ID || artist.id || '').trim(), artist]).filter(([id]) => id));
  const festivalsById = new Map(pubFests.map((festival) => [String(festival.id), festival]));
  const editionById = new Map(EDITIONS.map((edition) => [String(edition.EDITION_ID), edition]));
  const appearMap = new Map();
  const artistAppearances = new Map();
  const missingArtistRefs = new Map();
  const unpublishedArtistRefs = new Map();
  for (const row of LINEUPS) {
    const edition = editionById.get(String(row.EDITION_ID || ''));
    if (!edition) throw new Error(`lineups.json: EDITION_ID 参照切れ "${row.EDITION_ID || ''}"`);
    // ⚠ lineupsByEdition への push はここでしない。2026-09-11、イベントカード用の
    // 早いループ（buildEventFestivalData の前）に集約した際、この行を残して
    // **全フェスの LINEUP が2重表示**になった。登録は1箇所だけに保つこと。

    const compositeIds = lineupCompositeParts(row).map((part) => part.id).filter((id) => artistsById.has(id));
    const artistIds = compositeIds.length ? compositeIds : (isCompositeLineup(row) ? [] : [lineupArtistIds(row)[0]].filter(Boolean));
    for (const artistId of artistIds) {
    if (!artistsById.has(artistId) && allArtistsById.has(artistId)) {
      const refs = unpublishedArtistRefs.get(artistId) || [];
      refs.push(String(row.EDITION_ID || ''));
      unpublishedArtistRefs.set(artistId, refs);
      continue;
    }
    if (!artistsById.has(artistId)) {
      const refs = missingArtistRefs.get(artistId) || [];
      refs.push(String(row.EDITION_ID || ''));
      missingArtistRefs.set(artistId, refs);
      continue;
    }
    const festival = festivalsById.get(String(edition.FESTIVAL_ID));
    if (!festival) throw new Error(`lineups.json: FESTIVAL_ID 参照切れ "${edition.FESTIVAL_ID}"`);
    if (!appearMap.has(artistId)) appearMap.set(artistId, new Map());
    appearMap.get(artistId).set(festival.id, festival);
    if (!artistAppearances.has(artistId)) artistAppearances.set(artistId, []);
    const appearanceKey = `${artistId}\u0000${String(edition.EDITION_ID)}`;
    const existingAppearances = artistAppearances.get(artistId);
    const existingAppearance = existingAppearances.find((item) => item.key === appearanceKey);
    if (existingAppearance) {
      if (row.PROGRAM_ID && !existingAppearance.programIds.includes(String(row.PROGRAM_ID))) existingAppearance.programIds.push(String(row.PROGRAM_ID));
      continue;
    }
    existingAppearances.push({
      key: appearanceKey,
      festival,
      edition,
      programIds: row.PROGRAM_ID ? [String(row.PROGRAM_ID)] : [],
      upcoming: !ISO_DATE.test(String(edition.DATE_END || '')) || String(edition.DATE_END || '') >= jstToday(),
    });
    }
  }
  if (missingArtistRefs.size) {
    const details = [...missingArtistRefs.entries()]
      .map(([id, editions]) => `  - ${id}: ${[...new Set(editions)].join(', ')}`)
      .join('\n');
    throw new Error(`lineups.json: ARTIST_ID 参照切れ ${missingArtistRefs.size}件。ARTISTSシートに追加するか、LINEUPSのIDを修正してください。\n${details}`);
  }
  if (unpublishedArtistRefs.size) {
    const ids = [...unpublishedArtistRefs.keys()].sort();
    const count = ids.length;
    console.log(`Lineup: 非公開アーティスト ${count}件はリンク無しで表示 (${ids.join(', ')})`);
  }
  prepareContentDateSnapshots({ pubFests, pubArtists, pubVenues, editionsByFestival, lineupsByEdition, artistAppearances });
  XLINK = {
    fests: FESTIVALS,
    venues: VENUES,
    appearMap: new Map([...appearMap].map(([artistId, festivals]) => [artistId, [...festivals.values()]])),
  };

  // ID変更に伴う旧URLのリダイレクトスタブ（writeAll の掃除で消されないよう wanted に含める）
  // { dir: { oldId: newId } }
  const REDIRECTS = {
    articles: { transcendence: 'transcendence-2025-report' },
    // 一括登録時に ID 欄へ NAME をそのまま貼ってしまった7件（大文字・スペース入り、
    // DATA_SCHEMA §1.1 違反）。URL に %20 が出ていたため slug へ修正した。
    // 発行済みIDの変更なので旧URLからのリダイレクトを必ず残す。
    artists: ARTIST_ID_FIXES,
    'en/artists': ARTIST_ID_FIXES,
    festivals: FESTIVAL_ID_FIXES,
    'en/festivals': FESTIVAL_ID_FIXES,
  };
  // 旧IDがまだ data.js に現役で存在する間はスタブを出さない。
  // writeAll は basename をキーにした Map で後勝ちになるため、スタブを出すと
  // 同名の本物のページを上書きし、まだ存在しない新URLへ飛ばす壊れたページになる。
  // 新IDが未登場の間も出さない（リダイレクト先が 404 になるため）。
  // これにより CMS の Publish Now より先にこのパッチを入れても安全で、
  // Publish 後は次回ビルドで自動的にスタブが出る。
  const redirectStubs = (dirName, liveIds = new Set()) =>
    Object.entries(REDIRECTS[dirName] || {})
      .filter(([oldId, newId]) => !liveIds.has(oldId) && liveIds.has(newId))
      .map(([oldId, newId]) => {
      const to = `/${dirName}/${newId}.html`;
      return {
        file: path.join(LP_DIR, dirName, `${oldId}.html`),
        html: `<!DOCTYPE html>
<html lang="ja"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${CSP}">
<meta http-equiv="X-Content-Type-Options" content="nosniff">
<meta name="referrer" content="strict-origin-when-cross-origin">
<meta http-equiv="Permissions-Policy" content="${PERMISSIONS_POLICY}">
${FAVICON_TAGS}
<title>Redirecting…</title>
<meta name="robots" content="noindex">
<link rel="canonical" href="${BASE}${to}">
<meta http-equiv="refresh" content="0; url=${to}">
</head><body><p>Moved: <a href="${to}">${BASE}${to}</a></p></body></html>
`,
      };
    });

  // リダイレクトスタブの衝突判定に使う「現役ID」の集合
  const liveArticleIds = new Set(pubArticles.map((a) => a.id));
  const liveArtistIds = new Set(pubArtists.map((a) => a.id));
  const liveFestivalIds = new Set(pubFests.map((f) => f.id));

  const counts = {
    articles: writeAll(pubArticles.map((a) => articlePage(a, resolveEntities, 'ja', pubFests, editionsByFestival, pubVenues, festivalData, ARTICLES, ARTISTS, authorIndex, lineupsByEdition, ALL_ARTISTS)).concat(redirectStubs('articles', liveArticleIds)), 'articles'),
    festivals: writeAll(pubFests.map((f) => festivalPage(f, editionsByFestival.get(f.id) || [], lineupsByEdition, artistsById, allArtistsById, ARTICLES, pubFests, editionsByFestival, 'ja', PROGRAMS)).concat(redirectStubs('festivals', liveFestivalIds)), 'festivals'),
    artists: writeAll(pubArtists.map((a) => artistPage(a, artistsById, 'ja', artistAppearances, editionsByFestival, pubArticles, pubVenues, PROGRAMS)).concat(redirectStubs('artists', liveArtistIds)), 'artists'),
    venues: writeAll(pubVenues.map((v) => venuePage(v, 'ja', pubFests, editionsByFestival, pubArticles, lineupsByEdition, artistsById, allArtistsById)), 'venues'),
    writers: writeAll(pubAuthors.map((author) => writerPage(author, 'ja', authorIndex)), 'writers'),
    // 英語版（/en/…）。未翻訳フィールドは articlePage 内で元データへ
    // フォールバックし、EN ハブの通常遷移先を必ず実在させる。
    'en/articles': writeAll(pubArticles.map((a) => articlePage(a, resolveEntities, 'en', pubFests, editionsByFestival, pubVenues, festivalData, ARTICLES, ARTISTS, authorIndex, lineupsByEdition, ALL_ARTISTS)), 'en/articles'),
    'en/festivals': writeAll(pubFests.map((f) => festivalPage(f, editionsByFestival.get(f.id) || [], lineupsByEdition, artistsById, allArtistsById, ARTICLES, pubFests, editionsByFestival, 'en', PROGRAMS)).concat(redirectStubs('en/festivals', liveFestivalIds)), 'en/festivals'),
    'en/artists': writeAll(pubArtists.map((a) => artistPage(a, artistsById, 'en', artistAppearances, editionsByFestival, pubArticles, pubVenues, PROGRAMS)).concat(redirectStubs('en/artists', liveArtistIds)), 'en/artists'),
    'en/venues': writeAll(pubVenues.map((v) => venuePage(v, 'en', pubFests, editionsByFestival, pubArticles, lineupsByEdition, artistsById, allArtistsById)), 'en/venues'),
    'en/writers': writeAll(pubAuthors.map((author) => writerPage(author, 'en', authorIndex)), 'en/writers'),
  };
  writeContentDates();

  // ツアーのページ（日英）。tour.json から作る（読むのは main() の最初）。過ぎた日程の出し分けはページのスクリプトがする。
  const tourWritten = ['ja', 'en'].map((lang) => tourPage(lang, TOUR)).filter(({ file, html }) => {
    if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === html) return false;
    fs.writeFileSync(file, html);
    return true;
  }).length;
  console.log(`Tour: state ${TOUR.state}, dates ${TOUR.dates.length} (${tourWritten ? `updated ${tourWritten}` : 'unchanged'})`);

  const today = todayInJapan();
  const upcomingTopFests = pubFests
    .map((festival) => {
      const edition = (editionsByFestival.get(String(festival.id)) || [])
        .filter((ed) => {
          const start = String(ed.DATE_START || '');
          const end = ISO_DATE.test(String(ed.DATE_END || '')) ? ed.DATE_END : start;
          return ISO_DATE.test(start) && end >= today && String(ed.STATUS || '').trim().toLowerCase() !== 'cancelled';
        })
        .sort((a, b) => String(a.DATE_START).localeCompare(String(b.DATE_START)))[0];
      return edition ? { festival, edition } : null;
    })
    .filter(Boolean)
    .sort((a, b) => String(a.edition.DATE_START).localeCompare(String(b.edition.DATE_START)))
    .slice(0, 12);
  const latestTopArticles = [...pubArticles]
    .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')))
    .slice(0, 8);
  const topLinksJa = topLinkList([
    ...upcomingTopFests.map(({ festival, edition }) => ({
      href: `/festivals/${encodeURIComponent(festival.id)}.html`,
      label: festivalHubLabel(festival, [edition]),
    })),
    ...latestTopArticles.map((article) => ({
      href: `/articles/${encodeURIComponent(article.id)}.html`,
      label: article.title || article.id || '',
    })),
  ]);

  const hubCounts = {
    'index.html': {
      total: upcomingTopFests.length + latestTopArticles.length,
      written: writeHubLinks('index.html', 'TOP', topLinksJa),
    },
    'news.html': {
      total: pubArticles.length,
      written: writeHubLinks('news.html', 'ARTICLES', hubLinkList(pubArticles, 'articles', (a) => a.title || '')),
    },
    'festivals.html': {
      total: pubFests.length,
      written: writeHubLinks('festivals.html', 'FESTIVALS', hubLinkList(pubFests, 'festivals', (f) => festivalHubLabel(f, editionsByFestival.get(f.id) || []))),
    },
    'artists.html': {
      total: pubArtists.length,
      written: writeHubLinks('artists.html', 'ARTISTS', hubLinkList(pubArtists, 'artists', (a) => a.name || '')),
    },
    'venues.html': {
      total: pubVenues.length,
      written: writeHubLinks('venues.html', 'VENUES', hubLinkList(pubVenues, 'venues', (v) => v.name || '')),
    },
  };
  /* JS が無い時の絞り込みのリンク（SEO A9・2026-12 段B の直し）。件数0の物は出さない（数え方は magazine.js と同じ規則）。 */
  const hubFilterBlocks = (lang) => {
    const festivalsById = new Map(FESTIVALS.map((festival) => [String(festival.id), festival]));
    const articleCount = (pred) => pubArticles.filter(pred).length;
    const categoryItems = TJ_TAXONOMY.categories
      .filter((c) => articleCount((a) => String(a.category || '').toUpperCase() === c.value) > 0)
      .map((c) => ({ def: c, href: `/news.html?category=${encodeURIComponent(c.value)}` }));
    const articleRegionItems = TJ_TAXONOMY.regions
      .filter((r) => articleCount((a) => taxArticleRegions(a, festivalsById).includes(r.value)) > 0)
      .map((r) => ({ def: r, href: `/news.html?region=${r.value}` }));
    const festRanges = pubFests.map((f) => {
      const [start, endRaw] = String(f.date || '').split('/');
      const end = endRaw || start;
      return ISO_DATE.test(start || '') && ISO_DATE.test(end || '') && end >= start ? { f, start, end } : null;
    }).filter(Boolean);
    const festRegionItems = TJ_TAXONOMY.regions
      .filter((r) => festRanges.some((x) => taxRegionOfPlace(x.f.city, x.f.country) === r.value))
      .map((r) => ({ def: r, href: `/festivals.html?season=all&region=${r.value}` }));
    const venueRegionItems = TJ_TAXONOMY.regions
      .filter((r) => pubVenues.some((v) => taxRegionOfPlace(v.city, v.country) === r.value))
      .map((r) => ({ def: r, href: `/venues.html?region=${r.value}` }));
    const regionLabel = { ja: '地域', sub: 'REGION', en: 'Region' };
    return {
      'news.html': [
        { marker: 'FILTER_NEWS_CATEGORY', html: noscriptFilterLinks(lang, [{ allHref: '/news.html', items: categoryItems }]) },
        { marker: 'FILTER_NEWS_REGION', html: noscriptFilterLinks(lang, [{ label: regionLabel, allHref: '/news.html', items: articleRegionItems }]) },
      ],
      'festivals.html': [
        /* 時期（?when=）は JS なしのリンクに出さない。どの時期にフェスがあるかは今日の日付で変わり、
           ビルドの時刻で生成ページの中身が変わる作りになるため（運営の決定・2026-12 段D の検収）。時期のボタンはページのスクリプトが出す。 */
        { marker: 'FILTER_FESTIVALS', html: noscriptFilterLinks(lang, [
          { label: regionLabel, allHref: '/festivals.html?season=all', items: festRegionItems },
        ]) },
      ],
      'venues.html': [
        { marker: 'FILTER_VENUES_REGION', html: noscriptFilterLinks(lang, [{ label: regionLabel, allHref: '/venues.html', items: venueRegionItems }]) },
      ],
      'index.html': [
        { marker: 'FILTER_TOP_CATEGORIES', html: noscriptFilterLinks(lang, [{ items: categoryItems }]) },
      ],
    };
  };
  const jaFilterBlocks = hubFilterBlocks('ja');
  for (const [fileName, blocks] of Object.entries(jaFilterBlocks)) {
    for (const block of blocks) writeHubLinks(fileName, block.marker, block.html);
  }
  EN_HUB_FILTERS = hubFilterBlocks('en');
  const festivalExtra = festivalHubExtraBlock(pubFests);
  const festivalHubFile = path.join(LP_DIR, 'festivals.html');
  const festivalHubSource = fs.readFileSync(festivalHubFile, 'utf8');
  fs.writeFileSync(festivalHubFile, replaceFestivalHubExtra(festivalHubSource, festivalExtra, 'festivals.html'));

  // EN ハブ用のラベル。JA と同じ items・同じ順序で、ラベルだけ EN 規則にする。
  // 件数や順序を変えると en_hub_leaks_to_ja や静的リンク数の検査とズレるため、
  // hubLinkList の呼び出し方は JA 側と対称に保つこと。
  const topLinksEn = topLinkList([
    ...upcomingTopFests.map(({ festival, edition }) => ({
      href: `/festivals/${encodeURIComponent(festival.id)}.html`,
      label: festivalHubLabel(festival, [edition], 'en'),
    })),
    ...latestTopArticles.map((article) => ({
      href: `/articles/${encodeURIComponent(article.id)}.html`,
      label: article.title_en || article.title || article.id || '',
    })),
  ]);
  EN_HUB_LINKS = {
    'index.html': { marker: 'TOP', html: topLinksEn },
    'news.html': { marker: 'ARTICLES', html: hubLinkList(pubArticles, 'articles', (a) => a.title_en || a.title || '') },
    'festivals.html': { marker: 'FESTIVALS', html: hubLinkList(pubFests, 'festivals', (f) => festivalHubLabel(f, editionsByFestival.get(f.id) || [], 'en')) },
    'artists.html': { marker: 'ARTISTS', html: hubLinkList(pubArtists, 'artists', (a) => a.name_en || a.name || '') },
    'venues.html': { marker: 'VENUES', html: hubLinkList(pubVenues, 'venues', (v) => v.name_en || v.name || '') },
  };

  // JA ハブを正してから EN を作る。順序が逆だと、直す前の JA から EN が生まれる。
  // 静的リンクの差し替え（上の hubCounts）も EN へ引き継ぐため、この位置に置く。
  const STATIC_CHROME_PAGES = [
    'index.html', 'about.html', 'submit.html', 'festivals.html', 'artists.html', 'venues.html',
    'news.html', 'about.html', 'submit.html', 'writers.html', 'favorites.html', '404.html',
  ];
  const staticChromeUpdated = STATIC_CHROME_PAGES.filter((fileName, index, all) =>
    all.indexOf(fileName) === index && normalizeStaticChrome(fileName, fileName === '404.html' ? 'en' : 'ja'));
  const HUBS = ['index.html', 'about.html', 'submit.html', 'festivals.html', 'artists.html', 'venues.html', 'news.html', 'writers.html', 'favorites.html'];
  const jaFixed = HUBS.filter(fixJaHub);
  const enWritten = HUBS.filter(writeEnHub);
  console.log(`Shared chrome: ${staticChromeUpdated.length} JA pages normalized (app/cms/map/redirect stubs excluded)`);

  buildAiSurface({ pubFests, editionsByFestival, pubVenues, pubArtists, pubArticles });

  console.log('Detail pages:');
  let total = 0, written = 0, removed = 0;
  for (const [k, v] of Object.entries(counts)) {
    console.log(`  ${k}: ${v.total} pages (updated ${v.written}, removed ${v.removed})`);
    total += v.total; written += v.written; removed += v.removed;
  }
  console.log(`  total: ${total} pages — ${written} written, ${removed} removed`);
  const headingChanges = ARTICLE_HEADING_REPORTS.flatMap((report) => report.changes.map((change) => ({ ...change, page: report.page })));
  const headingClassSkips = ARTICLE_HEADING_REPORTS.flatMap((report) => report.classSkips.map((skip) => ({ ...skip, page: report.page })));
  console.log(`Article heading normalization: ${headingChanges.length} changed, ${headingClassSkips.length} class付き段飛びを未変更`);
  for (const change of headingChanges) console.log(`  - ${change.page}: h${change.originalLevel} → h${change.normalizedLevel}: ${change.text}`);
  for (const skip of headingClassSkips) console.log(`  - class付きのため未変更 ${skip.page}: h${skip.originalLevel} → h${skip.normalizedLevel}: ${skip.text}`);
  if (rewrittenEditionFlyers.size) {
    // シートの拡張子が原本(jpg等)のまま。表示は webp で通しているが、
    // シート側の拡張子を直せば、この読み替えは不要になる。
    console.log(`EDITIONS.FLYER の拡張子を実体(.webp)に読み替えた: ${rewrittenEditionFlyers.size}件`);
    for (const m of [...rewrittenEditionFlyers].sort()) console.log(`  - ${m}`);
  }
  if (missingEditionFlyers.size) {
    // 実ファイルが無いので表示できず、フェス共通のフライヤーに落としたもの。
    // 黙って落とすと「入れたのに出ない」が続くため、毎ビルドで出す。
    console.log(`EDITIONS.FLYER のファイルが無く共通フライヤーに落とした: ${missingEditionFlyers.size}件`);
    for (const m of [...missingEditionFlyers].sort()) console.log(`  - ${m}`);
  }
  console.log(`JA hubs fixed (lang/hreflang/toggle): ${jaFixed.length ? jaFixed.join(', ') : 'none'}`);
  console.log(`EN hubs written: ${enWritten.length ? enWritten.join(', ') : 'none (up to date)'}`);
  console.log('Hub static links:');
  for (const [file, result] of Object.entries(hubCounts)) {
    console.log(`  ${file}: ${result.total} links (${result.written ? 'updated' : 'unchanged'})`);
  }
}

export { normalizeTour, tourPage, TOUR_FORM_FIELDS, venueMetaDescriptionHasCapacity, venueMetaDescription, venueIntroHasCapacity, venueGeneratedDescription, artistBookingHtml, editionEventLd, festivalPage, prepareContentDateSnapshots };

if (path.basename(process.argv[1] || '') === 'build-detail-pages.mjs') {
  // 詳細ページとハブが同じ最新寸法を参照できるよう、ページ生成時だけ先に再生成する。
  await import('./build-image-dimensions.mjs');
  main();
}
