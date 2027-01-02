#!/usr/bin/env node
/* ツアーのページ（/tour.html・/en/tour.html。TOKYO PARTY TOUR）が決まりどおりか。2026-12 読みやすさ改修 ユニット6 で作った。

   ■ なぜ必要か
   ツアーはお金と個人情報を扱う唯一のページ。受付の栓（Google フォームの送り先が無い間は「準備中」）が
   開いたり、過ぎた日を受け付けたり、編集の決まり（円・エムダッシュ・最上級・「選ぶ」・WhatsApp の番号）を
   破った文が出たりすると、そのまま人が申し込める。目で見るだけでは日付の出し分けが確かめられない。

   ■ 何を見るか
   1. 今のページ（LP/tour.html・LP/en/tour.html。データは data/tour.json）
      - 栓が閉じている間（状態 A）: はじめの画面のボタンは押せない形（a でも button でもない）で「Requests open soon」、
        フォームが無い、日程の札のボタンが無い、準備中の文に tour.json の最初の開催の時期
      - 案内役: tour.json の名前が出る。本人が確かめる前（confirmed:false）は「紹介は準備中です」／「Profile coming soon」
        で、写真（img）が無い。名前が空の案内役は出さない
      - 本文・題・説明・構造化データに、WhatsApp の番号・円・エムダッシュ・最上級・「選」の字と select/curate/pick・
        許可の言い切り・水曜・「日本語も話せる」・ハッシュタグが0件
      - hreflang 3行が日英で互いを指す。canonical に utm が無い。題・description・og:description・
        twitter:description が運営の決めた文と1字も違わない（途中で切った「…」が無い）
      - トップの「日本で遊ぶ」の枠がツアーへのリンクで、受付中の日を data-tour-dates に持つ
   2. 台本の関数（tourPage / normalizeTour）を作りのデータで呼ぶ（LP は書き換えない）
      - sales_open:false → 状態 A。sales_open:true でも送り先が空・entry の番号が欠けている → 状態 A
      - 受付中・日程0件 → 状態 B（文とボタン）、受付中・日程あり → 状態 C（札のボタン・Offer の availability）
      - 金曜と土曜以外の日付・存在しない日付・知らない案内役・知らない状態 → ビルドが止まる
      - tour.json が読めない（null）→ 止めずに状態 A。主催者の OK が無いパーティは名前を出さない
      - 「残りわずか」は残りの数がある時だけ。ビルドの時刻（TJ_BUILD_NOW）を変えても HTML が1文字も変わらない
   3. ブラウザで（手元の Chrome。送り先は docs.google.com を止め、fetch も差し替えて、実際には送らない）
      - ツアー非表示時は静的検査と同じ生成 HTML を仮の URL で開く。写真・CSS・JS は LP から配信する。
      - 日付を固定して、過ぎた札を隠す・今日と先の札は出す。全部過ぎたら状態 B の文とボタンの言葉に変わる（日英とも）
      - トップ（日英）の「日本で遊ぶ」の枠の「次の日程」: 過ぎた日を飛ばして一番早い日。全部過ぎたら出さない
      - 状態 A の今のページ: 日程0件の文が見える、フォームが無い、最初の画面（1366×768・390×844）に
        名前・US$80・金土・22時ごろ・渋谷・人数・申込のボタンが入る。日本語ページは携帯の2幅で「受付は準備中です。」も入る
      - トップの枠の写真（tour.json の block_image）: 日英・幅1366と390で写真が出て、文字と背景の比が 4.5 以上（写真の一番明るい画素で測る）。
        欄が空なら写真の印ごと消える。写真を読めない時も文字が読め、枠の高さが変わらない
   仕様変更: 編集部の決定（2026-12-23）で、日本語ページも見出し・項目名・ボタンは英語だけ（文は日本語のまま）。言葉の期待を英語に書き換えた。
      - フォーム: 空で送ると5か所に印が付き送らない。ロボットよけの欄に中身があると送らない。正しく入れると
        送り先へ1回だけ、entry の番号で送り、受付の文を出す。utm の印が流入元の隠し欄に入る。札のボタンでその日に印

   使い方: node scripts/check_tour_page.mjs
*/
import { spawn, execFileSync } from 'node:child_process';
import { createServer as createNetServer } from 'node:net';
import http from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const LP = path.join(ROOT, 'LP');
const failures = [];
let checks = 0;
const check = (name, ok, detail = '') => { checks += 1; if (!ok) failures.push(`${name}${detail ? ` : ${detail}` : ''}`); };

const { SHOW_TOUR, normalizeTour, tourPage, fillTopTour, TOUR_FORM_FIELDS } = await import(pathToFileURL(path.join(ROOT, 'scripts', 'build-detail-pages.mjs')).href);
const tourJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'tour.json'), 'utf8'));

const decode = (s) => String(s).replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const between = (html, start, end) => { const i = html.indexOf(start); const j = html.indexOf(end, i + 1); return i < 0 || j < 0 ? '' : html.slice(i, j); };
const mainOf = (html) => between(html, '<main id="main-content">', '</main>');
const textOf = (fragment) => decode(fragment.replace(/<script\b[\s\S]*?<\/script>/gi, ' ').replace(/<style\b[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ');
const headMeta = (html) => [...html.matchAll(/<(?:title)>([^<]*)<\/title>|<meta (?:name|property)="(?:description|og:title|og:description|twitter:title|twitter:description)" content="([^"]*)"/g)].map((m) => decode(m[1] || m[2])).join(' \n ');
const ldText = (html) => [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => m[1]).join('\n');

/* 編集の決まりで、ページに出してはいけない言葉（運営が決めた編集の決まり） */
const BANNED = [
  // 電話番号の形（+81 90 1234 5678・090-1234-5678・10桁以上の続き）。人数の選択肢「1 2 3 …」は当てない
  ['WhatsApp の番号（電話番号の形）', /(?:\+\d{1,3}[ -]?)?\(?\d{2,4}\)?[ -]\d{2,4}[ -]\d{3,4}|\d{10,}/],
  ['円の値段', /円|¥|￥|\bJPY\b/],
  ['エムダッシュ・全角ダッシュ', /[—―]/],
  ['最上級（英語）', /\b(?:best|top|ultimate|most|greatest|no\.\s?1|unforgettable|unique)\b/i],
  ['最上級（日本語）', /最高|一番|いちばん|最も|唯一|最大|随一/],
  ['「選ぶ」の仲間', /選|\bselect|\bcurat|\bpick/i],
  ['許可の言い切り', /許可不要|許可|認可|\blicen[cs]ed\b|no permit/i],
  ['水曜に知らせる（古い決まり）', /水曜|wednesday/i],
  ['確かめていない「日本語も話せる」', /speak japanese|日本語も話せ/i],
  ['言い切りの「入口で身分証を確かめる」', /venues check photo id/i],
  ['ハッシュタグ', /(?:^|\s)#[A-Za-z0-9぀-ヿ一-鿿]/],
];
function bannedIn(label, text) {
  for (const [name, re] of BANNED) {
    const m = text.match(re);
    check(`${label}: ${name}が0件`, !m, m ? text.slice(Math.max(0, m.index - 20), m.index + 30) : '');
  }
}

/* ---------- 1. 今のページ ---------- */
const tour = normalizeTour(tourJson);
const pages = Object.fromEntries(['ja', 'en'].map((lang) => {
  const { file, html } = tourPage(lang, tour);
  const exists = fs.existsSync(file);
  check(`${path.relative(LP, file)} の有無が切り替えと一致`, exists === SHOW_TOUR);
  return [lang, SHOW_TOUR && exists ? fs.readFileSync(file, 'utf8') : html];
}));
check('ツアーデータが公開ディレクトリにない', !fs.existsSync(path.join(LP, 'data', 'tour.json')));
if (!SHOW_TOUR) {
  const publicFiles = fs.readdirSync(LP, { recursive: true }).filter((rel) =>
    /\.html$|^sitemap.*\.xml$|^sw\.js$|^data\/sitemap-dates\.json$|search.*\.(?:js|json)$/i.test(rel));
  const leaks = publicFiles.filter((rel) => /\btour\.html\b/i.test(fs.readFileSync(path.join(LP, rel), 'utf8')));
  check('公開 HTML・sitemap・検索・サービスワーカーにツアーの URL がない', leaks.length === 0, leaks.join(', '));
}
const tops = Object.fromEntries(['ja', 'en'].map((lang) => {
  const rel = lang === 'en' ? 'en/index.html' : 'index.html';
  const html = fs.readFileSync(path.join(LP, rel), 'utf8');
  if (!SHOW_TOUR) check(`${rel} にツアーの枠がない`, !/\bid="top2-tour"/.test(html));
  return [rel, SHOW_TOUR ? html : fillTopTour(html, tour, lang, true)];
}));
const topHtml = (rel) => tops[rel];
for (const [lang, html] of Object.entries(pages)) {
  const en = lang === 'en';
  const label = en ? 'en/tour.html' : 'tour.html';
  const main = mainOf(html);
  const text = textOf(main);
  check(`${label} の状態が tour.json と合う（${tour.state}）`, html.includes(`data-tour-state="${tour.state}"`));
  const canonical = `https://techno-japan.media${en ? '/en' : ''}/tour.html`;
  check(`${label} の canonical に印が無い`, html.includes(`<link rel="canonical" href="${canonical}">`));
  const alts = [...html.matchAll(/<link rel="alternate" hreflang="([^"]+)" href="([^"]+)">/g)].map((m) => `${m[1]}=${m[2]}`).sort();
  check(`${label} の hreflang 3行が日英で互いを指す`, JSON.stringify(alts) === JSON.stringify(['en=https://techno-japan.media/en/tour.html', 'ja=https://techno-japan.media/tour.html', 'x-default=https://techno-japan.media/en/tour.html']), alts.join(', '));
  const title = decode((html.match(/<title>([^<]*)<\/title>/) || [])[1] || '');
  check(`${label} の題（運営が決めた文）`, title === (en ? 'Tokyo Party Tour: club nights with a local guide | TECHNO JAPAN' : 'TOKYO PARTY TOUR｜東京のクラブを案内役と回る夜 | TECHNO JAPAN'), title);
  check(`${label} の og:title（運営が決めた文）`, html.includes(`<meta property="og:title" content="${en ? 'Tokyo Party Tour | TECHNO JAPAN' : 'TOKYO PARTY TOUR | TECHNO JAPAN'}">`));
  // 説明（description）と SNS の説明も1字ずつ比べる（2026-12 検収: 英語の説明が 155 字で切られ「Club entry not include…」になっていたのを見逃した）
  const metaContent = (attr, key) => decode((html.match(new RegExp(`<meta ${attr}="${key}" content="([^"]*)">`)) || [])[1] ?? '(無い)');
  const wantDesc = en
    ? 'Go out in Tokyo with the Techno Japan team. Techno and house parties on Fridays and Saturdays, groups of 3 to 10, US$80 per person. Club entry not included.'
    : 'TECHNO JAPAN の案内役と、東京のテクノとハウスのパーティを回るツアー。金曜と土曜、3〜10人、1人 US$80。各店の入場料は別です。';
  const wantSocial = en
    ? "A night at Tokyo's techno and house parties with a guide from Techno Japan. US$80 per person, club entry not included."
    : 'TECHNO JAPAN の案内役と、東京のテクノとハウスのパーティを回る夜。1人 US$80、入場料は別。';
  check(`${label} の description（運営が決めた文。途中で切らない）`, metaContent('name', 'description') === wantDesc, metaContent('name', 'description'));
  check(`${label} の og:description（運営が決めた文）`, metaContent('property', 'og:description') === wantSocial, metaContent('property', 'og:description'));
  check(`${label} の twitter:description（運営が決めた文）`, metaContent('name', 'twitter:description') === wantSocial, metaContent('name', 'twitter:description'));
  check(`${label} の説明に途中で切った印（…）が無い`, !/…/.test(headMeta(html)));
  check(`${label} の上のメニューのツアー項目が切り替えと一致`, new RegExp(`<a href="${en ? '/en' : ''}/tour\\.html" aria-current="page">`).test(html) === SHOW_TOUR);
  check(`${label} の h1 が1つ`, (main.match(/<h1\b/g) || []).length === 1);
  check(`${label} に US$${tour.price}`, text.includes(`US$${tour.price}`));
  check(`${label} の区画が10個（はじめの画面・日程・流れ・含む物・案内役・条件・申込・キャンセル・質問・運営）`,
    /class="tour-hero"/.test(main) && ['dates', 'night', 'included', 'guides', 'rules', 'book', 'cancellations', 'faq'].every((id) => main.includes(`id="${id}"`)) && main.includes('id="operator"'));
  check(`${label} のよくある質問が14問`, (main.match(/class="tour-faq-item"/g) || []).length === 14);
  bannedIn(label, `${text}\n${headMeta(html)}\n${ldText(html)}`);

  if (tour.state === 'A') {
    const cta = (main.match(/<([a-z]+)[^>]*data-tour-cta[^>]*>([^<]*)</) || []);
    check(`${label} のはじめの画面のボタンが押せない形（a でも button でもない）`, cta[1] === 'span' && /aria-disabled="true"/.test(cta[0] || ''), cta[0] || '');
    check(`${label} のボタンの言葉が「Requests open soon」`, cta[2] === 'Requests open soon', cta[2] || '');
    // ボタンは日英とも英語なので、日本語ページは同じ画面の文でも準備中と分かるようにする（2026-12-23 検収）
    if (!en) check(`${label} のボタンの下の文が「受付は準備中です。」で始まる`, textOf(between(main, 'class="tour-cta-note"', '</p>')).replace(/^[^>]*>/, '').trim().startsWith('受付は準備中です。'));
    check(`${label} にフォームが無い（状態 A）`, !/<form\b/.test(main));
    check(`${label} に日程の札のボタンが無い（状態 A）`, !main.includes('tour-date-btn'));
    const first = en ? tourJson.first_tours_en : tourJson.first_tours_ja;
    if (first) {
      const pending = textOf(between(main, 'class="tour-pending"', '</p>'));
      check(`${label} の準備中の文に最初の開催の時期`, pending.includes(en ? `The first tours run from ${first}.` : `最初のツアーは${first}からです。`), pending);
    }
  }
  // 案内役
  const guidesHtml = between(main, 'class="tour-guides"', '</ul>');
  for (const g of tour.guides) {
    const name = en ? g.nameEn : g.nameJa;
    check(`${label} に案内役 ${en ? 'EN' : 'JA'} の名前（tour.json の表記）`, textOf(guidesHtml).includes(name));
  }
  const namedGuides = tour.guides;
  const unconfirmed = namedGuides.filter((g) => !g.confirmed).length;
  check(`${label} の「紹介は準備中」が本人の確認前の人数と同じ`, (guidesHtml.match(en ? /Profile coming soon\./g : /紹介は準備中です。/g) || []).length === unconfirmed, String(unconfirmed));
  if (unconfirmed === namedGuides.length) check(`${label} の案内役に写真の枠が無い`, !/<img\b/.test(guidesHtml));
}
const editorGuide = tourJson.guides?.editor;
check('案内役 editor の名前と肩書きが空', !!editorGuide && ['name_ja', 'name_en', 'role_ja', 'role_en'].every((key) => editorGuide[key] === ''));
check('名前が空の案内役 editor は表示対象外', !tour.guides.some((guide) => guide.key === 'editor'));
// トップの枠
for (const rel of ['index.html', 'en/index.html']) {
  const html = topHtml(rel);
  const section = html.match(/<section class="top2-wrap top2-section" id="top2-tour"( hidden)?>/);
  check(`${rel} の「日本で遊ぶ」の枠が出ている`, !!section && !section[1]);
  check(`${rel} の枠がツアーへのリンクで TECHNO JAPAN PRESENTS の表記`, new RegExp(`<a class="top2-tour-card(?: has-photo)?" href="${rel.startsWith('en/') ? '/en' : ''}/tour\\.html" data-tour-dates="[^"]*">(?:<picture class="top2-tour-photo">.*?</picture>)?<span class="top2-tour-kicker">TECHNO JAPAN PRESENTS</span>`).test(html));
  const want = tour.dates.filter((d) => d.status === 'open' || d.status === 'few').map((d) => d.date).join(' ');
  check(`${rel} の data-tour-dates が tour.json の受付中の日`, html.includes(`data-tour-dates="${want}"`));
  check(`${rel} の枠に東京と大阪・関西の会場へのつなぎ（会場一覧の絞り込み）`, html.includes('id="top2-tour-cities"'));
  // 「最初のツアーは…から」は tour.json の first_tours から作る。空にしたら枠からも消える（2026-12 段D の検収）
  const facts = (html.match(/<span class="top2-tour-facts">([^]*?)<\/span>/) || [])[1] || '';
  const firstTours = rel.startsWith('en/') ? tourJson.first_tours_en : tourJson.first_tours_ja;
  check(`${rel} の枠の最初のツアーの行が tour.json の first_tours と合う（${firstTours || '空なので行なし'}）`, firstTours ? facts.includes(`<br>`) && facts.includes(firstTours) : !facts.includes('<br>'));
}

/* トップの枠の写真（編集部の決定（2026-12-23））。tour.json の欄と一致し、空なら印ごと消える。ツアーのページには入れない */
const PHOTO_RE = /<picture class="top2-tour-photo">.*?<\/picture>/;
const jaTop = topHtml('index.html');
for (const rel of ['index.html', 'en/index.html']) {
  const html = topHtml(rel);
  const photo = (html.match(PHOTO_RE) || [])[0] || '';
  check(`${rel} の枠の写真が tour.json の欄と合う`, tourJson.block_image ? photo.includes(`src="/${tourJson.block_image}"`) && photo.includes(`srcset="/${tourJson.block_image_mobile}"`) && /<img [^>]*width="\d+"[^>]*height="\d+"|<img width="\d+" height="\d+"/.test(photo) && photo.includes('loading="lazy"') && photo.includes('alt=""') && html.includes('top2-tour-card has-photo') : !photo && !html.includes('has-photo'), photo);
}
for (const [lang, html] of Object.entries(pages)) check(`${lang} のツアーページに枠の写真を入れない`, !html.includes('images/tour/tour-block'));
const emptyTop = fillTopTour(jaTop, normalizeTour({ ...tourJson, block_image: '', block_image_mobile: '' }), 'ja', true);
check('枠の写真の欄が空なら、写真と has-photo が消えて、ほかは同じ', !PHOTO_RE.test(emptyTop) && !emptyTop.includes('has-photo') && emptyTop === jaTop.replace(PHOTO_RE, '').replace('top2-tour-card has-photo', 'top2-tour-card'));
check('枠の写真の欄を戻すと元の HTML に戻る', fillTopTour(emptyTop, normalizeTour(tourJson), 'ja', true) === jaTop);

/* ---------- 2. 台本の関数を作りのデータで ---------- */
const ACTION = 'https://docs.google.com/forms/d/e/TJCHECKONLY/formResponse';
const ENTRIES = Object.fromEntries(TOUR_FORM_FIELDS.map((f, i) => [f, `entry.${1000 + i}`]));
const base = (over = {}) => ({ ...JSON.parse(JSON.stringify(tourJson)), ...over });
const openData = (dates) => base({ sales_open: true, form_action: ACTION, form_view_url: 'https://docs.google.com/forms/d/e/TJCHECKONLY/viewform', form_entries: ENTRIES, dates });
const D = (date, extra = {}) => ({ date, guides: tour.guides.slice(0, 1).map((guide) => guide.key), parties: [], status: 'open', ...extra });
const stateOf = (raw) => normalizeTour(raw).state;
check('sales_open:false は状態 A', stateOf(base({ sales_open: false, form_action: ACTION, form_entries: ENTRIES, dates: [D('2027-01-22')] })) === 'A');
check('sales_open:true でも送り先が空なら状態 A', stateOf(base({ sales_open: true, form_action: '', form_entries: ENTRIES, dates: [D('2027-01-22')] })) === 'A');
check('sales_open:true でも entry の番号が1つ欠けたら状態 A', stateOf(base({ sales_open: true, form_action: ACTION, form_entries: { ...ENTRIES, agreement: '' }, dates: [D('2027-01-22')] })) === 'A');
check('送り先が Google フォームの formResponse 以外なら状態 A', stateOf(base({ sales_open: true, form_action: 'https://formsubmit.co/x', form_entries: ENTRIES, dates: [D('2027-01-22')] })) === 'A');
check('tour.json が読めない時は止めずに状態 A', (() => { try { return normalizeTour(null).state === 'A'; } catch { return false; } })());
check('受付中・日程0件は状態 B', stateOf(openData([])) === 'B');
check('受付中・満員と中止だけは状態 B', stateOf(openData([D('2027-01-22', { status: 'full' }), D('2027-01-23', { status: 'cancelled' })])) === 'B');
check('受付中・受付中の日ありは状態 C', stateOf(openData([D('2027-01-22')])) === 'C');
const throws = (raw) => { try { normalizeTour(raw); return false; } catch { return true; } };
check('木曜の日付でビルドが止まる', throws(openData([D('2027-01-21')])));
check('日曜の日付でビルドが止まる', throws(base({ dates: [D('2027-01-24')] })));
check('存在しない日付でビルドが止まる', throws(base({ dates: [D('2027-02-30')] })));
check('知らない案内役でビルドが止まる', throws(base({ dates: [D('2027-01-22', { guides: ['nobody'] })] })));
check('知らない状態でビルドが止まる', throws(base({ dates: [D('2027-01-22', { status: 'soldout' })] })));
check('同じ日付が2つでビルドが止まる', throws(base({ dates: [D('2027-01-22'), D('2027-01-22')] })));
check('「残りわずか」は残りの数が無ければ受付中で出す', normalizeTour(openData([D('2027-01-22', { status: 'few' })])).dates[0].status === 'open');
check('「残りわずか」は残りの数があれば出す', normalizeTour(openData([D('2027-01-22', { status: 'few', spots_left: 2 })])).dates[0].status === 'few');
{
  const t = normalizeTour(openData([D('2027-01-22', { parties: [{ name: 'TJCHECK-SECRET', venue_en: 'V', venue_ja: 'V', organiser_ok: false }, { name: 'TJCHECK-OK', venue_en: 'V', venue_ja: 'V', organiser_ok: true }] })]));
  const html = tourPage('en', t).html;
  check('主催者の OK が無いパーティの名前は出さない', !html.includes('TJCHECK-SECRET') && html.includes('TJCHECK-OK') && html.includes('More shared at least four days before the tour'));
}
for (const lang of ['ja', 'en']) {
  const b = tourPage(lang, normalizeTour(openData([]))).html;
  const c = tourPage(lang, normalizeTour(openData([D('2027-01-22'), D('2027-01-23', { status: 'full' })]))).html;
  const a = tourPage(lang, normalizeTour(base({ sales_open: false }))).html;
  const en = lang === 'en';
  check(`${lang} 状態 B のボタン「Get the next dates」`, b.includes('>Get the next dates</a>'));
  check(`${lang} 状態 B のフォームは「次の日程を知らせてほしい」だけで印が付いている`, (b.match(/type="radio"/g) || []).length === 1 && /value="next dates" data-next checked/.test(b));
  check(`${lang} 状態 B に availability が無い`, !b.includes('schema.org/InStock'));
  const firstTours = en ? tourJson.first_tours_en : tourJson.first_tours_ja;
  const bText = firstTours ? (en ? `The first tours run from ${firstTours}. Leave your email` : `最初のツアーは${firstTours}からです。メールアドレスを残してもらえれば`) : (en ? 'No dates are open right now.' : 'いま受付中の日程はありません。');
  check(`${lang} 状態 B の日程0件の文`, b.includes(bText));
  check(`${lang} 状態 C のボタン「Request a spot」と札のボタン`, c.includes('>Request a spot</a>') && (c.match(/class="tour-date-btn"/g) || []).length === 1);
  check(`${lang} 状態 C は満員の日に札のボタンを出さない・希望日の選択肢にも出さない`, !c.includes('data-tour-date="2027-01-23"') && !c.includes('data-date="2027-01-23"><input') && !/value="2027-01-23/.test(c));
  check(`${lang} 状態 C の Offer に availability InStock`, c.includes('"availability":"https://schema.org/InStock"'));
  check(`${lang} 状態 C の送り先は data-action で、formsubmit が無い`, c.includes(`data-action="${ACTION}"`) && !/formsubmit/.test(mainOf(c)));
  check(`${lang} 状態 A に availability・フォーム・送り先が無い`, !a.includes('InStock') && !/<form\b/.test(mainOf(a)) && !a.includes('formResponse'));
  check(`${lang} 曜日は日付から（${en ? 'Fri 22 Jan 2027' : '2027年1月22日（金）'}）`, c.includes(en ? 'Fri 22 Jan 2027' : '2027年1月22日（金）'));
  // ビルドの時刻で中身が変わらない（GitHub の自動検査は作り直しとコミット済みの一致を見る）
  const saved = process.env.TJ_BUILD_NOW;
  const outs = ['2026-12-19T03:00:00Z', '2027-01-30T03:00:00Z', '2027-12-19T03:00:00Z'].map((now) => { process.env.TJ_BUILD_NOW = now; return tourPage(lang, normalizeTour(openData([D('2027-01-22'), D('2027-01-29')]))).html; });
  if (saved === undefined) delete process.env.TJ_BUILD_NOW; else process.env.TJ_BUILD_NOW = saved;
  check(`${lang} ビルドの時刻を今日・1か月後・1年後に変えても HTML が同じ`, outs.every((h) => h === outs[0]));
  for (const [s, h] of [['A', a], ['B', b], ['C', c]]) bannedIn(`${lang} 状態 ${s}`, `${textOf(mainOf(h))}\n${headMeta(h)}\n${ldText(h)}`);
}

if (process.argv.includes('--static-only')) {
  for (const failure of failures) console.error(`✗ ${failure}`);
  console.log(`check_tour_page (static): ${checks - failures.length} passed, ${failures.length} failed`);
  process.exit(failures.length ? 1 : 0);
}

/* ---------- 3. ブラウザ ---------- */
const VIRTUAL = {
  // 今日（固定）2027-01-29（金）。過ぎた 01-22、今日の 01-29、先の 02-06
  '/__tourcheck/c/tour.html': tourPage('en', normalizeTour(openData([D('2027-01-22'), D('2027-01-29'), D('2027-02-06')]))).html,
  '/__tourcheck/c-ja/tour.html': tourPage('ja', normalizeTour(openData([D('2027-01-22'), D('2027-01-29'), D('2027-02-06')]))).html,
  // 全部過ぎた（状態 C で作ったが、今日には全部過去）
  '/__tourcheck/past/tour.html': tourPage('en', normalizeTour(openData([D('2027-01-22'), D('2027-01-23')]))).html,
  '/__tourcheck/past-ja/tour.html': tourPage('ja', normalizeTour(openData([D('2027-01-22'), D('2027-01-23')]))).html,
};
const browserPages = Object.fromEntries(['ja', 'en'].map((lang) => {
  const prefix = lang === 'en' ? '/en' : '';
  const tourPath = SHOW_TOUR ? `${prefix}/tour.html` : `/__tourcheck/current-${lang}/tour.html`;
  const topPath = SHOW_TOUR ? `${prefix}/` : `/__tourcheck/current-${lang}/index.html`;
  if (!SHOW_TOUR) {
    VIRTUAL[tourPath] = pages[lang];
    VIRTUAL[topPath] = topHtml(`${prefix}/index.html`.slice(1));
  }
  return [lang, { tourPath, topPath }];
}));

/* トップの「日本で遊ぶ」の枠の「次の日程」（top-phase2.js が日本時間の今日以降で一番早い日を出す）。
   今のトップ（日英）の data-tour-dates だけを差し替えた写しを、同じ固定の今日で開く。 */
const topWithDates = (rel, dates) => {
  const html = topHtml(rel);
  const out = html.replace(/(<a class="top2-tour-card(?: has-photo)?" href="[^"]*" data-tour-dates=")[^"]*(")/, `$1${dates}$2`);
  if (out === html && !html.includes(`data-tour-dates="${dates}"`)) throw new Error(`${rel} に data-tour-dates がありません`);
  return out;
};
for (const [key, rel] of [['top-ja', 'index.html'], ['top-en', path.join('en', 'index.html')]]) {
  VIRTUAL[`/__tourcheck/${key}/index.html`] = topWithDates(rel, '2027-01-22 2027-01-29 2027-02-06');
  VIRTUAL[`/__tourcheck/${key}-past/index.html`] = topWithDates(rel, '2027-01-22 2027-01-23');
}
VIRTUAL['/__tourcheck/photo-none-ja/index.html'] = emptyTop;
VIRTUAL['/__tourcheck/photo-none-en/index.html'] = topHtml('en/index.html').replace(PHOTO_RE, '').replace('top2-tour-card has-photo', 'top2-tour-card');
for (const [key, rel] of [['ja', 'index.html'], ['en', 'en/index.html']]) VIRTUAL[`/__tourcheck/photo-broken-${key}/index.html`] = topHtml(rel).replaceAll('/images/tour/', '/images/tour-missing/');
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.ico': 'image/x-icon' };
const server = http.createServer((req, res) => {
  let p; try { p = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400); return res.end(); }
  if (VIRTUAL[p]) { res.writeHead(200, { 'Content-Type': MIME['.html'] }); return res.end(VIRTUAL[p]); }
  if (p.endsWith('/')) p += 'index.html';
  const file = path.join(LP, p);
  if (!file.startsWith(LP) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
const freePort = () => new Promise((res, rej) => { const s = createNetServer(); s.once('error', rej); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
function chromePath() { for (const p of [process.env.CHROME, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', 'google-chrome', 'chromium'].filter(Boolean)) { try { execFileSync(p, ['--version'], { stdio: 'ignore' }); return p; } catch {} } throw new Error('Chrome が見つかりません'); }

let photoMin = Infinity;
const FIXED_NOW = '2027-01-29T03:00:00.000Z';   // 日本時間 2027-01-29（金）12時
/* 日付の固定と、送信の差し替え（実際には送らない。送った回数と中身を記録する） */
const PRELUDE = `(() => {
  const NativeDate = Date; const fixed = NativeDate.parse(${JSON.stringify(FIXED_NOW)});
  class FixedDate extends NativeDate { constructor(...a) { if (a.length) super(...a); else super(fixed); } static now() { return fixed; } }
  FixedDate.parse = NativeDate.parse; FixedDate.UTC = NativeDate.UTC; window.Date = FixedDate;
  window.__tourSent = [];
  window.fetch = (url, opts = {}) => { window.__tourSent.push({ url: String(url), mode: opts.mode, body: String(opts.body || '') }); return Promise.resolve(new Response(null)); };
})();`;

const port = await freePort();
await new Promise((r) => server.listen(port, '127.0.0.1', r));
const debugPort = await freePort();
const profile = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'tj-tour-'));
const chrome = spawn(chromePath(), ['--headless=new', '--no-sandbox', '--disable-gpu', '--no-first-run', '--disable-extensions', '--hide-scrollbars', `--user-data-dir=${profile}`, `--remote-debugging-port=${debugPort}`, 'about:blank'], { stdio: 'ignore' });
try {
  let target;
  for (let i = 0; i < 300 && !target; i++) { await delay(100); try { target = (await (await fetch(`http://127.0.0.1:${debugPort}/json`)).json()).find((t) => t.type === 'page'); } catch {} }
  if (!target) throw new Error('Chrome DevTools に接続できません');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.addEventListener('open', r); ws.addEventListener('error', j); });
  let id = 0;
  const send = (method, params = {}) => new Promise((resolve, reject) => { const i = ++id; const on = (e) => { const m = JSON.parse(e.data); if (m.id !== i) return; ws.removeEventListener('message', on); m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result); }; ws.addEventListener('message', on); ws.send(JSON.stringify({ id: i, method, params })); });
  const evaluate = async (expression) => { const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(`${expression.slice(0, 60)}: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`); return r.result.value; };
  await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
  // 念のため外へ出さない: Google フォームと formsubmit への通信を止める
  await send('Network.setBlockedURLs', { urls: ['*docs.google.com*', '*formsubmit.co*', '*googletagmanager.com*'] });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: PRELUDE });
  const open = async (p, width, height, mobile = false) => {
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
    const loaded = new Promise((resolve) => { const on = (e) => { const m = JSON.parse(e.data); if (m.method === 'Page.loadEventFired') { ws.removeEventListener('message', on); resolve(); } }; ws.addEventListener('message', on); setTimeout(resolve, 15000); });
    await send('Page.navigate', { url: `http://127.0.0.1:${port}${p}` });
    await loaded;
    await evaluate('document.fonts ? document.fonts.ready.then(() => true) : true');
    await delay(200);
  };

  // 3-1. 過ぎた札を隠す
  await open('/__tourcheck/c/tour.html?utm_source=instagram&utm_medium=social&utm_content=profile', 1366, 900);
  let r = await evaluate(`(() => { const shown = [...document.querySelectorAll('.tour-date')].filter(c => !c.hidden).map(c => c.dataset.date);
    const choices = [...document.querySelectorAll('.tour-choice[data-date]')].map(c => [c.dataset.date, !c.hidden, !c.querySelector('input').disabled]);
    return { shown, choices, empty: document.querySelector('[data-tour-empty]').hidden, cta: document.querySelector('[data-tour-cta]').textContent, source: document.querySelector('[data-tour-source]').value }; })()`);
  check('ブラウザ: 過ぎた札（01-22）を隠し、今日（01-29）と先（02-06）は出す', JSON.stringify(r.shown) === JSON.stringify(['2027-01-29', '2027-02-06']), JSON.stringify(r.shown));
  check('ブラウザ: 過ぎた日は希望日の選択肢からも外す', JSON.stringify(r.choices) === JSON.stringify([['2027-01-22', false, false], ['2027-01-29', true, true], ['2027-02-06', true, true]]), JSON.stringify(r.choices));
  check('ブラウザ: 受付中の日がある間は日程0件の文を隠し、ボタンは「Request a spot」', r.empty === true && r.cta === 'Request a spot', JSON.stringify(r));
  check('ブラウザ: utm の印が流入元の隠し欄に入る', r.source === 'instagram / social / profile', r.source);
  // 札のボタンでその日に印
  r = await evaluate(`(() => { document.querySelector('.tour-date-btn[data-tour-date="2027-02-06"]').click(); return document.querySelector('input[data-date="2027-02-06"]').checked; })()`);
  check('ブラウザ: 札の「Request this date」でその日に印が付く', r === true);
  // 空で送る → 送らない・印が付く
  r = await evaluate(`(() => { document.querySelectorAll('input[type=radio]').forEach(i => { i.checked = false; }); document.getElementById('tour-submit').click();
    return { sent: window.__tourSent.length, invalid: [...document.querySelectorAll('.tour-field.is-invalid')].map(f => f.dataset.field), formShown: !document.getElementById('tour-form').hidden }; })()`);
  check('ブラウザ: 空で送ると5か所に印が付き、送らない', r.sent === 0 && JSON.stringify(r.invalid) === JSON.stringify(['name', 'email', 'people', 'date', 'agreement']) && r.formShown, JSON.stringify(r));
  // 正しく入れて送る
  r = await evaluate(`(async () => {
    const set = (sel, v) => { const e = document.querySelector(sel); e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); };
    set('#tour-name', 'TJ CHECK'); set('#tour-email', 'check@example.com'); set('#tour-people', '2');
    document.querySelector('input[data-date="2027-01-29"]').checked = true;
    document.querySelector('.tour-agree input').checked = true;
    document.getElementById('tour-submit').click();
    for (let i = 0; i < 30 && !window.__tourSent.length; i++) await new Promise(r => setTimeout(r, 50));
    await new Promise(r => setTimeout(r, 100));
    return { sent: window.__tourSent, done: !document.getElementById('tour-form-done').hidden, formHidden: document.getElementById('tour-form').hidden };
  })()`);
  const sent = r.sent[0] || {};
  const body = new URLSearchParams(sent.body || '');
  check('ブラウザ: 正しく入れると送り先へ1回だけ、no-cors で送る', r.sent.length === 1 && sent.url === ACTION && sent.mode === 'no-cors', JSON.stringify(r.sent.map((s) => s.url)));
  check('ブラウザ: 送る中身が entry の番号で、名前・人数・希望日・同意・流入元・言葉が入り、ロボットよけの欄は送らない',
    body.get(ENTRIES.name) === 'TJ CHECK' && body.get(ENTRIES.email) === 'check@example.com' && body.get(ENTRIES.people) === '2' && body.get(ENTRIES.date) === '2027-01-29 (Fri)'
      && body.get(ENTRIES.agreement) === 'Agreed' && body.get(ENTRIES.source) === 'instagram / social / profile' && body.get(ENTRIES.page_lang) === 'en' && !body.has('website'),
    sent.body || '');
  check('ブラウザ: 送った後は受付の文を出してフォームを隠す', r.done && r.formHidden);

  // 日本語のページでも過ぎた札を隠す（tour.js は日英共通だが、日本語の札の作りで確かめる）
  await open('/__tourcheck/c-ja/tour.html', 1366, 900);
  r = await evaluate(`(() => ({ shown: [...document.querySelectorAll('.tour-date')].filter(c => !c.hidden).map(c => c.dataset.date),
    choices: [...document.querySelectorAll('.tour-choice[data-date]')].map(c => [c.dataset.date, !c.hidden, !c.querySelector('input').disabled]),
    empty: document.querySelector('[data-tour-empty]').hidden, cta: document.querySelector('[data-tour-cta]').textContent }))()`);
  check('ブラウザ（日本語）: 過ぎた札（01-22）を隠し、今日（01-29）と先（02-06）は出す', JSON.stringify(r.shown) === JSON.stringify(['2027-01-29', '2027-02-06']), JSON.stringify(r.shown));
  check('ブラウザ（日本語）: 過ぎた日は希望日の選択肢からも外す', JSON.stringify(r.choices) === JSON.stringify([['2027-01-22', false, false], ['2027-01-29', true, true], ['2027-02-06', true, true]]), JSON.stringify(r.choices));
  check('ブラウザ（日本語）: 受付中の日がある間は日程0件の文を隠し、ボタンは「Request a spot」', r.empty === true && r.cta === 'Request a spot', JSON.stringify(r));

  // ロボットよけ
  await open('/__tourcheck/c-ja/tour.html', 1366, 900);
  r = await evaluate(`(async () => {
    const set = (sel, v) => { document.querySelector(sel).value = v; };
    set('#tour-name', 'BOT'); set('#tour-email', 'bot@example.com'); set('#tour-people', '1'); set('[name="website"]', 'http://spam.example');
    document.querySelector('input[data-date="2027-01-29"]').checked = true; document.querySelector('.tour-agree input').checked = true;
    document.getElementById('tour-submit').click(); await new Promise(r => setTimeout(r, 200));
    return { sent: window.__tourSent.length, done: !document.getElementById('tour-form-done').hidden, error: document.querySelector('.tour-field-error:not([hidden])')?.textContent || '' };
  })()`);
  check('ブラウザ: ロボットよけの欄に中身があると送らず受付の表示だけ', r.sent === 0 && r.done, JSON.stringify(r));

  // 3-2. 全部過ぎた → 状態 B の文とボタン
  await open('/__tourcheck/past/tour.html', 1366, 900);
  r = await evaluate(`(() => ({ listHidden: document.querySelector('[data-tour-dates]').hidden, empty: document.querySelector('[data-tour-empty]').hidden ? '' : document.querySelector('[data-tour-empty]').textContent,
    cta: document.querySelector('[data-tour-cta]').textContent, next: document.querySelector('input[data-next]').checked, visibleChoices: [...document.querySelectorAll('.tour-choices .tour-choice')].filter(c => !c.hidden).length }))()`);
  const firstEn = tourJson.first_tours_en;
  check('ブラウザ: 日程が全部過ぎたら札を隠し、日程0件の文（状態 B）を出す', r.listHidden && r.empty.startsWith(firstEn ? `The first tours run from ${firstEn}.` : 'No dates are open right now.'), JSON.stringify(r));
  check('ブラウザ: 全部過ぎたらボタンは「Get the next dates」、希望日は「次の日程」だけで印', r.cta === 'Get the next dates' && r.next && r.visibleChoices === 1, JSON.stringify(r));
  await open('/__tourcheck/past-ja/tour.html', 1366, 900);
  r = await evaluate(`(() => ({ listHidden: document.querySelector('[data-tour-dates]').hidden, empty: !document.querySelector('[data-tour-empty]').hidden,
    cta: document.querySelector('[data-tour-cta]').textContent, next: document.querySelector('input[data-next]').checked }))()`);
  check('ブラウザ（日本語）: 日程が全部過ぎたら札を隠し、日程0件の文とボタン「Get the next dates」', r.listHidden && r.empty && r.cta === 'Get the next dates' && r.next, JSON.stringify(r));

  // 3-4. トップの枠の「次の日程」（日英）。今日（固定）01-29 → 一番早いのは今日の 01-29。全部過ぎたら出さない
  for (const [key, want] of [['top-ja', 'Next date: 2027年1月29日（金）'], ['top-en', 'Next date: Fri 29 Jan 2027']]) {
    await open(`/__tourcheck/${key}/index.html`, 1366, 900);
    r = await evaluate(`(() => { const n = document.querySelector('#top2-tour .top2-tour-next'); return n ? { hidden: n.hidden, text: n.textContent } : null; })()`);
    check(`ブラウザ: トップ（${key}）の「次の日程」が過ぎた日を飛ばして一番早い日`, !!r && r.hidden === false && r.text === want, JSON.stringify(r));
    await open(`/__tourcheck/${key}-past/index.html`, 1366, 900);
    r = await evaluate(`(() => { const n = document.querySelector('#top2-tour .top2-tour-next'); return n ? { hidden: n.hidden, text: n.textContent } : null; })()`);
    check(`ブラウザ: トップ（${key}）の日程が全部過ぎたら「次の日程」を出さない`, !!r && r.hidden === true && r.text === '', JSON.stringify(r));
  }

  // 3-3. 今のページ（状態 A）: 最初の画面に必要な事が入る
  for (const { tourPath } of Object.values(browserPages)) {
    for (const [w, h, mobile] of [[1366, 768, false], [390, 844, true]]) {
      await open(tourPath, w, h, mobile);
      r = await evaluate(`(() => {
        const vh = innerHeight; const inView = (e) => { if (!e) return false; const b = e.getBoundingClientRect(); return b.height > 0 && b.top >= 0 && b.bottom <= vh; };
        const facts = [...document.querySelectorAll('.tour-fact')];
        const fact = (i) => inView(facts[i]);
        const cta = document.querySelector('[data-tour-cta]');
        return { h1: inView(document.querySelector('.tour-title')), price: fact(0), nights: fact(2), meet: fact(3), group: fact(4), cta: inView(cta),
          ctaFocusable: cta.tabIndex >= 0 || cta.tagName === 'A' || cta.tagName === 'BUTTON', ctaBottom: Math.round(cta.getBoundingClientRect().bottom), vh,
          form: !!document.querySelector('form'), empty: !document.querySelector('[data-tour-empty]').hidden,
          overflow: document.documentElement.scrollWidth > innerWidth + 1, state: document.querySelector('.tour-page').dataset.tourState };
      })()`);
      const tag = `${tourPath} @${w}×${h}`;
      check(`ブラウザ: ${tag} の最初の画面に名前・US$・金土・集合・人数・申込のボタン`, r.h1 && r.price && r.nights && r.meet && r.group && r.cta, JSON.stringify(r));
      check(`ブラウザ: ${tag} で横にはみ出さない`, !r.overflow);
      if (r.state === 'A') {
        check(`ブラウザ: ${tag} の準備中のボタンはキーボードでも押せない`, !r.ctaFocusable);
        check(`ブラウザ: ${tag} はフォームが無く、日程0件の文が見える`, !r.form && (tour.dates.length ? true : r.empty), JSON.stringify(r));
      }
    }
  }

  // 3-3b. 日本語ページの携帯の最初の画面に「受付は準備中です。」が全部入る（ボタンは英語なので、日本語でも準備中だと分かるように）
  for (const [w, h] of [[390, 844], [375, 812]]) {
    await open(browserPages.ja.tourPath, w, h, true);
    r = await evaluate(`(() => { const word = '受付は準備中です。'; const t = document.querySelector('.tour-cta-note').firstChild;
      if (document.querySelector('.tour-page').dataset.tourState !== 'A') return { state: 'open' };
      if (!t || !t.data || !t.data.startsWith(word)) return { state: 'A', bottom: null };
      const g = document.createRange(); g.setStart(t, 0); g.setEnd(t, word.length); const b = g.getBoundingClientRect();
      return { state: 'A', top: Math.round(b.top), bottom: Math.round(b.bottom), vh: innerHeight }; })()`);
    check(`ブラウザ: ${browserPages.ja.tourPath} @${w}×${h} の最初の画面に「受付は準備中です。」が全部入る`, r.state !== 'A' || (r.bottom !== null && r.top > 64 && r.bottom <= r.vh - 4), JSON.stringify(r));
  }

  // 3-5. トップの枠の写真。文字を消して枠を写し、文字の四角の中の一番明るい画素と文字の色で比を測る
  const lum = (c) => { const f = c.map((v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2]; };
  const heights = {};
  for (const [lang, { topPath }] of Object.entries(browserPages)) {
    for (const [w, h, mobile] of [[1366, 768, false], [390, 844, true]]) {
      for (const kind of ['photo', 'none', 'broken']) {
        const p = kind === 'photo' ? topPath : `/__tourcheck/photo-${kind}-${lang}/index.html`;
        const tag = `トップの枠 ${lang} @${w} ${kind === 'photo' ? '写真あり' : kind === 'none' ? '欄が空' : '写真を読めない'}`;
        await open(p, w, h, mobile);
        const m = await evaluate(`(async () => {
          const card = document.querySelector('.top2-tour-card'); document.documentElement.style.scrollBehavior = 'auto';
          const settle = async () => { let last = null; for (let i = 0; i < 40; i++) { card.scrollIntoView({ block: 'center', behavior: 'instant' }); await new Promise(r => setTimeout(r, 100)); const t = card.getBoundingClientRect().top; if (last !== null && Math.abs(t - last) < 0.5 && i > 8) return; last = t; } };
          await settle();
          const img = card.querySelector('.top2-tour-photo img');
          for (let i = 0; i < 40 && img && !img.complete; i++) await new Promise(r => setTimeout(r, 50));
          await settle();
          const c = card.getBoundingClientRect();
          const texts = [...card.querySelectorAll('span')].filter(e => !e.hidden && e.textContent.trim()).map(e => { const r = document.createRange(); r.selectNodeContents(e); const b = r.getBoundingClientRect(); return { cls: e.className, color: getComputedStyle(e).color, x: b.left - c.left, y: b.top - c.top, w: b.width, h: b.height, inside: b.left >= c.left && b.right <= c.right + 1 && b.top >= c.top && b.bottom <= c.bottom + 1 }; });
          const st = document.createElement('style'); st.textContent = '.top2-tour-card > span{opacity:0!important;transition:none!important}.cursor-dot,.cursor-ring{display:none!important}'; document.head.appendChild(st);
          await new Promise(r => setTimeout(r, 400));
          const c2 = card.getBoundingClientRect();
          return { x: c2.left, y: c2.top, w: c2.width, h: c2.height, inScreen: c2.top >= 64 && c2.bottom <= innerHeight, texts, loaded: !!img && img.naturalWidth > 0, src: img ? img.currentSrc : '', overflow: document.documentElement.scrollWidth > innerWidth + 1 };
        })()`);
        heights[`${lang}${w}${kind}`] = m.h;
        check(`${tag}: 写真の出し分け`, m.loaded === (kind === 'photo' && !!tourJson.block_image), JSON.stringify([m.loaded, m.src]));
        if (kind === 'photo' && tourJson.block_image) check(`${tag}: 幅に合う写真`, m.src.endsWith(w < 861 ? tourJson.block_image_mobile : tourJson.block_image), m.src);
        check(`${tag}: 横にはみ出さず、文字が枠の中`, !m.overflow && m.texts.length >= 4 && m.texts.every((t) => t.inside), JSON.stringify(m.texts.filter((t) => !t.inside)));
        check(`${tag}: 枠が画面の中に収まる（メニューに隠れない）`, m.inScreen, JSON.stringify([m.y, m.h]));
        const shot = (await send('Page.captureScreenshot', { format: 'png' })).data;
        const worst = await evaluate(`(async () => { const i = new Image(); i.src = 'data:image/png;base64,${shot}'; await i.decode(); const c = document.createElement('canvas'); c.width = i.width; c.height = i.height; const g = c.getContext('2d'); g.drawImage(i, 0, 0);
          return ${JSON.stringify(m.texts)}.map(t => { const d = g.getImageData(Math.max(0, Math.floor(${m.x} + t.x)), Math.max(0, Math.floor(${m.y} + t.y)), Math.max(1, Math.ceil(t.w)), Math.max(1, Math.ceil(t.h))).data; let best = [0, 0, 0], s = -1; for (let k = 0; k < d.length; k += 4) { const v = d[k] * .2126 + d[k + 1] * .7152 + d[k + 2] * .0722; if (v > s) { s = v; best = [d[k], d[k + 1], d[k + 2]]; } } return best; }); })()`);
        m.texts.forEach((t, i) => {
          const fg = lum((t.color.match(/[\d.]+/g) || []).slice(0, 3).map(Number)), bg = lum(worst[i]);
          const ratio = (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
          check(`${tag}: ${t.cls} の文字の比 4.5 以上`, ratio >= 4.5, `${ratio.toFixed(2)}（${t.color} / 一番明るい背景 rgb(${worst[i].join(',')})）`);
          if (kind === 'photo') photoMin = Math.min(photoMin, ratio);
        });
      }
      check(`トップの枠 ${lang} @${w}: 写真を読めない時も枠の高さが同じ`, Math.abs(heights[`${lang}${w}photo`] - heights[`${lang}${w}broken`]) < 1, JSON.stringify(heights));
      check(`トップの枠 ${lang} @${w}: 枠が画面より高くならない`, heights[`${lang}${w}photo`] <= h * 0.7, String(heights[`${lang}${w}photo`]));
    }
  }
  ws.close();
} finally {
  chrome.kill('SIGTERM');
  server.close();
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
}

if (failures.length) {
  for (const f of failures) console.error(`✗ ${f}`);
  console.error(`❌ ツアーのページ: ${failures.length}件 失敗（${checks}件中）`);
  process.exit(1);
}
console.log(`✅ ツアーのページ: ${checks}件 成功（状態 ${tour.state}・日程 ${tour.dates.length}件・ブラウザの日付は ${FIXED_NOW.slice(0, 10)} に固定・トップの枠の写真の上の文字の比は最小 ${photoMin.toFixed(1)}）`);
