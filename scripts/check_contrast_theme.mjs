#!/usr/bin/env node
/* 描画した後の文字の色と、後ろの地の色の明るさの比（コントラスト比）を全ページで測る。

   ■ なぜ必要か（2026-12 読みやすさ改修）
   全ページが黒い地（#080808）に明るい文字で、後ろに細い白い線の背景（.tj-bg）が出る。
   2026-12-23 仕様変更: 編集部の決定で黒基調に戻した。前は「中は明るい地・外枠は黒い区画」の2通りの地で
   測っていた。今は全ページを黒い地として測り、地の色・明るい面の残り・線の背景も確かめる（7〜9 を足した）。
   色は変数で決めるが、直書きの色（CSS・手書きページの <style>・記事本文の中の CMS の色）や、薄めた文字
   （opacity）で読めない所が必ず漏れる。文字の1つ1つを描画した後の色で測って拾う。

   ■ 何を見るか
   1. 見える文字（TreeWalker の文字）ごとに、前景（祖先の opacity を掛けた色）と
      背景（祖先をたどった最初の不透明な色。半透明は下と混ぜる。見つからなければ
      document.body の実際の地の色）を出し、比が 4.5 未満（24px 以上か 18.66px 以上の太字は 3.0 未満）なら失敗。
   2. 文字の後ろに写真（<img>・<video>・背景画像）がある時は、写真の色を測れないので
      「写真が一番悪い色だった時」で測る（明るい文字なら白い写真、暗い文字なら黒い写真）。
      文字と写真の間にある幕（地の色を持つ要素。文字の祖先でも、重ねた別の要素でもよい）を
      その上に重ねて比を出す。幕が1枚も無ければ「写真の上の文字に幕が無い」で失敗。
      幕がグラデーションだけの時は値を測れないので、写真の区画（PHOTO_BLOCK。暗い幕を敷くと決めた所）の中なら
      #080808 とみなし、その外なら「写真の上の文字が写真の区画として扱われていない」で失敗。
      うすい飾りのグラデーション（色の濃さが .15 以下だけ）は幕にも写真にも数えない。
      区画の地も、区画の要素で止めずに本当の祖先までたどる（区画の地が半透明なら下の地と混ぜる）。
   3. 本文まわりの文字で 12px 未満を数える。aria-hidden の祖先を持つ飾りは除く。
      例外は無い（仕様変更: 編集部の決定（2026-12-23）で日本語ページのメニューを英語だけの1段にし、10px の英字の例外を外した）。
   4. 入力欄の薄い字（placeholder）も 1 と同じ比で測る（値が空で見えている物だけ）。
   6. 何かの上に重なる区画（PHOTO_BLOCK。写真・地図の区画、上のメニュー、携帯のメニュー、検索の窓。他の区画の中に
      ない一番外の物）は、地の色の濃さが .95 以上で、暗い色（明るさ .05 以下）である事。写真が出るまで・出ない時は
      区画の地がそのまま見える。メニューと窓は、下を明るい写真が通る。
   5. ページを開いただけでは出ない窓も測る（2026-12 検収の指摘で足した）: 検索の窓（空と「tokyo」を
      入れた後）と、携帯のメニュー。窓の中の文字だけを測る。窓が開かなければ失敗。
      フェスのページのタブ（プログラム・出演・開催の記録）も、タブを押して開いた区画の中を測る（2026-12 段D の検収で足した。
      最初に開くのは概要のタブだけなので、プログラム表の出演のつなぎの文字 x・& の比 2.40 を見逃していた）。見本は
      プログラム表・つなぎの文字・SPECIAL の枠がある mutek と wonderfruit-kyoto（日英）。区画が開かなければ失敗。

   7. ページの地（body。html の地も）が #080808 である事。区画に地を敷かないフッターなども、祖先をたどった地で 1 が測る。
   8. 明るい面が残っていない事。明るさ .35 を超える不透明な地（濃さ .5 以上）を持つ見える要素で、面積 6000px² 以上の
      物を失敗にする。写真・動画・地図・外の埋め込みと、ボタン（button・a・input[type=submit]・言語の今いる側）は除く
      （明るいボタンは改修前の本番にもある）。
   9. 線の背景 .tj-bg がある事: display が none でない・画面いっぱい・粒の画像・80px の格子の線（::before の
      repeating-linear-gradient の線の濃さが .02 以上）・走査線の印。その上に幅いっぱい（画面の 90% 以上）で高さ 600px 以上の
      不透明な地を敷いた要素が無い事（線を隠すため）。写真・地図の区画（PHOTO_BLOCK）は除く。地図だけのページ（/map.html）は
      画面いっぱいが地図なので、隠す要素の確かめだけを外す。

   対象: トップ・4一覧・About・掲載申請・ライター・お気に入り・404・地図（日英）、
   記事は全ファイル（日英。転送用の空のページは除く）、フェス・アーティスト・会場は各2枚、書き手1枚（日英）。
   幅 1366x768 と 390x844。外へは繋がない（LP/ を手元で配る）。
   全文は reports/contrast-theme.json。失敗が1件でもあれば終了コード1。

   10. 赤い面が無い事。濃さ .15 以上の赤い地を持つ要素で、縦も横も 14px を超える物を失敗にする（赤は点と線だけ。地図の印は除く）。
   11. マウスを乗せた時・押した時・キーボードで選んだ時の色（2026-12-23 検収で足した。乗せると全面が赤くなり、字の比が 2.99 に
       なるボタンを見逃していた）。HOVER_PAGES（全種類）で、リンク・ボタン・入力欄と、CSS に :hover のある要素を1種類に1つずつ、
       その状態にして、1〜4・8・10 と同じ確かめをする。幅は 1366 だけ（携帯は乗せる操作が無い）。

   使い方: node scripts/check_contrast_theme.mjs
          ONLY=/,/en/index.html node scripts/check_contrast_theme.mjs   （作業中の確かめ用。preflight では使わない。窓の画面も ONLY のページだけ）
*/
import { spawn, execFileSync } from 'node:child_process';
import { createServer as createNetServer } from 'node:net';
import http from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { SHOW_TOUR } from './build-detail-pages.mjs';
import { readPart, takePart } from './lib/check-part.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const LP = path.join(ROOT, 'LP');
const OUT = path.join(ROOT, 'reports', 'contrast-theme.json');
const CONCURRENCY = Number(process.env.CONTRAST_TABS || 4);
const WIDTHS = [[1366, 768, false], [390, 844, true]];

function isRedirectStub(file) {
  const head = fs.readFileSync(file, 'utf8').slice(0, 4000);
  return /<meta http-equiv="refresh"/i.test(head);
}
function articlePages(dir, prefix) {
  return fs.readdirSync(path.join(LP, dir)).filter((f) => f.endsWith('.html') && !/\s/.test(f))
    .filter((f) => !isRedirectStub(path.join(LP, dir, f))).sort().map((f) => `${prefix}/${f}`);
}
const PAGES = [
  '/', '/news.html', '/festivals.html', '/artists.html', '/venues.html', '/about.html', '/submit.html',
  '/writers.html', '/favorites.html', '/404.html', '/newsletter-check-email.html', '/newsletter-confirmed.html', '/map.html',
  '/en/index.html', '/en/news.html', '/en/festivals.html', '/en/artists.html', '/en/venues.html',
  '/en/about.html', '/en/submit.html', '/en/writers.html', '/en/favorites.html',
  ...(SHOW_TOUR ? ['/tour.html'] : []),
  ...(SHOW_TOUR ? ['/en/tour.html'] : []),
  '/festivals/ensou.html', '/festivals/asagiri-jam.html', '/en/festivals/ensou.html', '/en/festivals/asagiri-jam.html',
  '/artists/foodman.html', '/artists/alabaster-deplume.html', '/en/artists/foodman.html', '/en/artists/alabaster-deplume.html',
  '/venues/meimei.html', '/venues/www.html', '/en/venues/meimei.html', '/en/venues/www.html',
  '/writers/masafumi-take.html', '/en/writers/masafumi-take.html',
  ...articlePages('articles', '/articles'),
  ...articlePages(path.join('en', 'articles'), '/en/articles'),
];
const part = readPart();   // --part=2/3 で3組に分けた2組目だけを測る
const ONLY = process.env.ONLY ? process.env.ONLY.split(',') : null;
const pages = ONLY || PAGES;
/* 開いて出る窓。root は測る範囲。query は検索の窓に入れる語。 */
const STATES = [
  { p: '/news.html', state: 'search', root: '#global-search-modal' },
  { p: '/news.html', state: 'search', query: 'tokyo', root: '#global-search-modal' },
  { p: '/en/index.html', state: 'search', root: '#global-search-modal' },
  { p: '/en/index.html', state: 'search', query: 'tokyo', root: '#global-search-modal' },
  { p: '/en/news.html', state: 'menu', root: '.nav-overlay', mobileOnly: true },
  { p: '/festivals/ensou.html', state: 'menu', root: '.nav-overlay', mobileOnly: true },
  { p: '/en/festivals/ensou.html', state: 'menu', root: '.nav-overlay', mobileOnly: true },
  ...['/festivals/mutek.html', '/en/festivals/mutek.html'].flatMap((p) => ['programs', 'lineup', 'editions'].map((tab) => ({ p, state: 'tab', tab, root: `#${tab}` }))),
  ...['/festivals/wonderfruit-kyoto.html', '/en/festivals/wonderfruit-kyoto.html'].flatMap((p) => ['programs', 'lineup'].map((tab) => ({ p, state: 'tab', tab, root: `#${tab}` }))),
].filter((s) => !ONLY || ONLY.includes(s.p));
/* 11. 乗せた時・押した時・選んだ時を測るページ */
const HOVER_PAGES = ['/', '/news.html', '/festivals.html', '/artists.html', '/venues.html', '/about.html', ...(SHOW_TOUR ? ['/tour.html'] : []), '/submit.html', '/writers.html', '/favorites.html', '/404.html', '/newsletter-check-email.html', '/newsletter-confirmed.html', '/map.html',
  '/en/index.html', '/en/about.html', ...(SHOW_TOUR ? ['/en/tour.html'] : []), '/en/submit.html', '/en/writers.html',
  '/articles/rural-2027-lineup.html', '/festivals/mutek.html', '/artists/foodman.html', '/venues/www.html', '/writers/masafumi-take.html',
].filter((p) => !ONLY || ONLY.includes(p));
const PSEUDO = [['乗せた時', ['hover']], ['押した時', ['hover', 'active']], ['選んだ時', ['focus', 'focus-visible']]];
const HOVER_MINIMUM = 5;   // 1ページで試す要素の下限（空振りしない事）

const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.ico': 'image/x-icon' };
const server = http.createServer((req, res) => {
  let p;
  try { p = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400); return res.end(); }
  if (p.endsWith('/')) p += 'index.html';
  const file = path.join(LP, p);
  if (!file.startsWith(LP) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
function freePort() { return new Promise((res, rej) => { const s = createNetServer(); s.once('error', rej); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); }); }
function chromePath() { for (const p of [process.env.CHROME, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', 'google-chrome', 'chromium'].filter(Boolean)) { try { execFileSync(p, ['--version'], { stdio: 'ignore' }); return p; } catch {} } throw new Error('Chrome が見つかりません'); }

function client(ws) {
  let next = 0;
  return (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++next;
    const on = (e) => { const m = JSON.parse(e.data); if (m.id !== id) return; ws.removeEventListener('message', on); m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result); };
    ws.addEventListener('message', on);
    ws.send(JSON.stringify({ id, method, params }));
  });
}

/* ブラウザの中で動かす測り方。PHOTO_BLOCK の写真と地図の区画は common.css の「写真と地図の区画」と同じ物にすること。 */
const MEASURE = `((rootSel) => {
  const ROOT = rootSel ? document.querySelector(rootSel) : document.body;
  if (!ROOT) return { error: '測る範囲 ' + rootSel + ' がありません', fails: [], small: [], checked: 0 };
  { const rs = getComputedStyle(ROOT); const rr = ROOT.getBoundingClientRect(); if (rs.display === 'none' || rs.visibility === 'hidden' || rr.width * rr.height < (rootSel && rootSel.startsWith('[data-hx=') ? 4 : 100)) return { error: '窓 ' + rootSel + ' が開いていません', fails: [], small: [], checked: 0 }; }
  const PHOTO_BLOCK = 'body > nav, .nav-overlay, #global-search-modal, .article-hero, .festival-detail-hero, .tj-map, .festival-map, .venue-map';
  const lum = ([r,g,b]) => { const f = c => { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); }; return 0.2126*f(r) + 0.7152*f(g) + 0.0722*f(b); };
  const parse = s => { const m = String(s).match(/rgba?\\(([^)]+)\\)/); if (!m) return null; const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return { rgb: p.slice(0,3), a: p.length > 3 ? p[3] : 1 }; };
  const blend = (fg, bg) => fg.rgb.map((c, i) => Math.round(c * fg.a + bg[i] * (1 - fg.a)));
  const pageBg = (() => { for (const el of [document.body, document.documentElement]) { const c = parse(getComputedStyle(el).backgroundColor); if (c && c.a > 0.99) return c.rgb; } return [255,255,255]; })();
  const faintGradient = (img) => { if (/url\\(/.test(img)) return false; const cs = img.match(/rgba?\\([^)]+\\)|#[0-9a-f]{3,8}\\b|transparent/gi) || []; return cs.every(c => { if (/transparent/i.test(c)) return true; const p = parse(c); return p ? p.a <= 0.15 : false; }); };
  /* 背景: {rgb} か {image:true} を返す。祖先を本当にたどる（写真・地図の区画でも止めない）。 */
  const bgOf = (el) => {
    let e = el;
    while (e && e.nodeType === 1) {
      const s = getComputedStyle(e);
      if (s.backgroundImage && s.backgroundImage !== 'none' && !faintGradient(s.backgroundImage)) return { image: true, el: e };
      const c = parse(s.backgroundColor);
      if (c && c.a > 0.99) return { rgb: c.rgb };
      if (c && c.a > 0) { const under = bgOf(e.parentElement); if (under.image) return under; return { rgb: blend(c, under.rgb) }; }
      e = e.parentElement;
    }
    return { rgb: pageBg };
  };
  /* 写真: <img>・<video>・<canvas> と、url() の背景画像を持つ要素。ページの座標で持つ。 */
  const isUrlBg = (x) => /url\\(/.test(getComputedStyle(x).backgroundImage || '');
  const isPhoto = (x) => ['IMG', 'VIDEO', 'CANVAS', 'PICTURE'].includes(x.tagName) || isUrlBg(x);
  const photos = [];
  for (const x of ROOT.querySelectorAll('*')) {
    if (!isPhoto(x)) continue;
    const r = x.getBoundingClientRect(); if (r.width * r.height < 2000) continue;
    const st = getComputedStyle(x); if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity) < 0.05) continue;
    photos.push({ x, l: r.left + scrollX, t: r.top + scrollY, r: r.right + scrollX, b: r.bottom + scrollY });
  }
  const scrimOf = (x) => { const st = getComputedStyle(x); const c = parse(st.backgroundColor); const img = st.backgroundImage; const grad = img && img !== 'none' && !/url\\(/.test(img) && !faintGradient(img); return { color: c && c.a > 0 ? c : null, grad }; };
  /* 文字の後ろに写真があれば {bg, kind} を返す。無ければ null。 */
  const photoBg = (el, fgRgb, inBlock) => {
    const r = el.getBoundingClientRect(); const cx = r.left + r.width / 2, cy = r.top + r.height / 2 + scrollY;
    if (!photos.some(p => p.x !== el && cx >= p.l && cx <= p.r && cy >= p.t && cy <= p.b)) return null;
    const y0 = scrollY; window.scrollTo(0, Math.max(0, cy - innerHeight / 2));
    const stack = document.elementsFromPoint(cx, cy - scrollY);
    window.scrollTo(0, y0);
    const i = stack.indexOf(el); if (i < 0) return null;
    const j = stack.findIndex((x, k) => k >= i && isPhoto(x)); if (j < 0) return null;
    const layers = stack.slice(i, j).map(scrimOf).filter(s => s.color || s.grad);
    if (!layers.length) return { kind: 'photo-no-scrim' };
    if (layers.some(s => s.grad) && !layers.some(s => s.color && s.color.a > 0.99)) {
      if (!inBlock) return { kind: 'photo-not-in-block' };
      return { bg: [8, 8, 8] };
    }
    let bg = lum(fgRgb) > 0.4 ? [255, 255, 255] : [0, 0, 0];
    for (const s of layers.slice().reverse()) if (s.color) bg = blend(s.color, bg);
    return { bg };
  };
  const sel = (el) => { const cls = typeof el.className === 'string' ? el.className.trim().split(/\\s+/).slice(0, 2).join('.') : ''; const p = el.parentElement; const sib = p ? [...p.children].filter(x => x.tagName === el.tagName) : []; return el.tagName.toLowerCase() + (cls ? '.' + cls : '') + (p && p !== document.body ? ' < ' + p.tagName.toLowerCase() + (typeof p.className === 'string' && p.className ? '.' + p.className.trim().split(/\\s+/)[0] : '') : ''); };
  const fails = [], small = [], seen = new Map();
  let checked = 0;
  const w = document.createTreeWalker(ROOT, NodeFilter.SHOW_TEXT);
  while (w.nextNode()) {
    const t = w.currentNode; const text = t.textContent.replace(/\\s+/g, ' ').trim(); if (!text) continue;
    const el = t.parentElement; if (!el || ['SCRIPT','STYLE','NOSCRIPT','TEMPLATE','OPTION'].includes(el.tagName)) continue;
    const r = el.getBoundingClientRect(); if (r.width * r.height < 4) continue;
    const s = getComputedStyle(el); if (s.visibility === 'hidden' || s.display === 'none') continue;
    if (el.closest('[hidden], .sr-only, .visually-hidden')) continue;
    const clip = s.clip; if (clip && clip !== 'auto' && /rect\\(0(px)?,? 0(px)?/.test(clip)) continue;
    let op = 1; for (let e = el; e && e.nodeType === 1; e = e.parentElement) op *= parseFloat(getComputedStyle(e).opacity);
    if (op < 0.05) continue;
    const fg = parse(s.color); if (!fg) continue;
    const px = parseFloat(s.fontSize); const bold = parseInt(s.fontWeight, 10) >= 700;
    const decorative = !!el.closest('[aria-hidden="true"]');
    if (px < 12 && !decorative) {
      const k = 'small|' + sel(el) + '|' + px;
      if (!seen.has(k)) { seen.set(k, 1); small.push({ sel: sel(el), px, text: text.slice(0, 20) }); } else seen.set(k, seen.get(k) + 1);
    }
    const inBlock = !!el.closest(PHOTO_BLOCK);
    let bg;
    const ph = photoBg(el, fg.rgb, inBlock);
    if (ph && ph.kind) { const k = ph.kind + '|' + sel(el); if (!seen.has(k)) { seen.set(k, 1); fails.push({ kind: ph.kind, sel: sel(el), text: text.slice(0, 20), fg: s.color, bg: 'image', ratio: null, px }); } continue; }
    if (ph) bg = { rgb: ph.bg };
    else {
      bg = bgOf(el);
      if (bg.image) {
        if (!inBlock) { const k = 'img|' + sel(el); if (!seen.has(k)) { seen.set(k, 1); fails.push({ kind: 'photo-not-in-block', sel: sel(el), text: text.slice(0, 20), fg: s.color, bg: 'image', ratio: null, px }); } continue; }
        bg = { rgb: [8, 8, 8] };
      }
    }
    checked++;
    const fgc = blend({ rgb: fg.rgb, a: fg.a * op }, bg.rgb);
    const L1 = lum(fgc), L2 = lum(bg.rgb); const ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
    const need = (px >= 24 || (px >= 18.66 && bold)) ? 3 : 4.5;
    if (ratio < need) {
      const k = 'c|' + sel(el) + '|' + fgc.join(',') + '|' + bg.rgb.join(',');
      if (!seen.has(k)) { seen.set(k, 1); fails.push({ kind: 'contrast', sel: sel(el), text: text.slice(0, 20), fg: 'rgb(' + fgc.join(',') + ')', bg: 'rgb(' + bg.rgb.join(',') + ')', ratio: Math.round(ratio * 100) / 100, need, px, decorative, inBlock }); }
      else seen.set(k, seen.get(k) + 1);
    }
  }
  /* 6. 重なる区画の地は不透明（.95 以上）で暗い。 */
  for (const el of [ROOT, ...ROOT.querySelectorAll(PHOTO_BLOCK)]) {
    if (!el.matches(PHOTO_BLOCK) || (el.parentElement && el.parentElement.closest(PHOTO_BLOCK))) continue;
    const st = getComputedStyle(el); const r = el.getBoundingClientRect();
    if (st.display === 'none' || st.visibility === 'hidden' || r.width * r.height < 100 || el.closest('[hidden]')) continue;
    const c = parse(st.backgroundColor);
    if (!c || c.a < 0.95) fails.push({ kind: 'block-not-opaque', sel: sel(el), text: '', fg: '', bg: st.backgroundColor, ratio: null, px: null });
    else if (lum(c.rgb) > 0.05) fails.push({ kind: 'block-not-dark', sel: sel(el), text: '', fg: '', bg: st.backgroundColor, ratio: null, px: null });
  }
  if (!rootSel) {
    /* 7. ページの地 */
    for (const el of [document.body, document.documentElement]) {
      const c = parse(getComputedStyle(el).backgroundColor);
      if ((el === document.body || (c && c.a > 0)) && (!c || c.a < 0.99 || c.rgb.join() !== '8,8,8')) fails.push({ kind: 'page-ground', sel: el.tagName.toLowerCase(), text: '', fg: '', bg: getComputedStyle(el).backgroundColor, ratio: null, px: null });
    }
    /* 9. 線の背景 */
    const bgFail = (why) => fails.push({ kind: 'tj-bg', sel: '.tj-bg', text: why, fg: '', bg: '', ratio: null, px: null });
    const layer = document.querySelectorAll('body > .tj-bg');
    if (layer.length !== 1) bgFail('線の背景が ' + layer.length + ' 個（1個必須）');
    else {
      const st = getComputedStyle(layer[0]), line = getComputedStyle(layer[0], '::before'), r = layer[0].getBoundingClientRect();
      if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity) < 0.99) bgFail('出ていない（display ' + st.display + '）');
      if (st.position !== 'fixed' || r.width < innerWidth - 1 || r.height < innerHeight - 1) bgFail('画面いっぱいでない（' + Math.round(r.width) + 'x' + Math.round(r.height) + '）');
      if (!/bg-grain/.test(st.backgroundImage)) bgFail('粒の画像が無い');
      const alphas = (line.backgroundImage.match(/rgba?\\([^)]+\\)/g) || []).map((x) => parse(x)).filter((c) => c.a > 0);
      if (line.content === 'none' || line.display === 'none' || (line.backgroundImage.match(/repeating-linear-gradient/g) || []).length < 2 || line.backgroundSize.split(',')[0].trim() !== '80px 80px') bgFail('80px の格子が無い');
      else if (!alphas.length || alphas.some((c) => c.a < 0.02 || lum(c.rgb) < 0.5)) bgFail('格子の線が見えない濃さ・色');
      if (!layer[0].querySelector('.tj-scan')) bgFail('走査線の印が無い');
    }
  }
  /* 8. 明るい面 ／ 9. 線を隠す大きな地 */
  const skipFace = 'img, video, canvas, picture, iframe, svg, button, a, input[type="submit"], .nav-ov-lang-current, .cursor-dot, .cursor-ring, .skip-to-content, .leaflet-container *, .tjmap *';
  for (const el of [...(rootSel ? [ROOT] : []), ...ROOT.querySelectorAll('*')]) {
    const st = getComputedStyle(el); const c = parse(st.backgroundColor); if (!c || c.a < 0.15) continue;
    if (st.display === 'none' || st.visibility === 'hidden' || el.closest('[hidden]')) continue;
    const r = el.getBoundingClientRect(); const area = r.width * r.height;
    if (c.a >= 0.5 && area >= 6000 && lum(c.rgb) > 0.35 && !el.closest(skipFace)) { const k = 'face|' + sel(el); if (!seen.has(k)) { seen.set(k, 1); fails.push({ kind: 'light-face', sel: sel(el), text: Math.round(r.width) + 'x' + Math.round(r.height), fg: '', bg: st.backgroundColor, ratio: null, px: null }); } }
    /* 10. 赤い面 */
    if (c.a >= 0.15 && c.rgb[0] > 120 && c.rgb[1] < 90 && c.rgb[2] < 90 && r.width > 14 && r.height > 14 && !el.closest('.leaflet-container *, .tjmap *')) { const k = 'red|' + sel(el); if (!seen.has(k)) { seen.set(k, 1); fails.push({ kind: 'red-face', sel: sel(el), text: Math.round(r.width) + 'x' + Math.round(r.height), fg: '', bg: st.backgroundColor, ratio: null, px: null }); } }
    if (!rootSel && location.pathname !== '/map.html' && c.a >= 0.95 && r.width >= innerWidth * 0.9 && r.height >= 600 && !el.closest(PHOTO_BLOCK) && !isPhoto(el)) { const k = 'cover|' + sel(el); if (!seen.has(k)) { seen.set(k, 1); fails.push({ kind: 'covers-lines', sel: sel(el), text: Math.round(r.width) + 'x' + Math.round(r.height), fg: '', bg: st.backgroundColor, ratio: null, px: null }); } }
  }
  /* 入力欄の薄い字（placeholder）。値が空で見えている物だけ。 */
  for (const el of ROOT.querySelectorAll('input[placeholder], textarea[placeholder]')) {
    if (!el.getAttribute('placeholder').trim() || el.value) continue;
    const r = el.getBoundingClientRect(); if (r.width * r.height < 4) continue;
    const s = getComputedStyle(el); if (s.visibility === 'hidden' || s.display === 'none' || el.closest('[hidden]')) continue;
    let op = 1; for (let e = el; e && e.nodeType === 1; e = e.parentElement) op *= parseFloat(getComputedStyle(e).opacity);
    if (op < 0.05) continue;
    const ps = getComputedStyle(el, '::placeholder'); const fg = parse(ps.color); if (!fg) continue;
    const pOp = parseFloat(ps.opacity || '1');
    const bg = bgOf(el); if (bg.image) continue;
    checked++;
    const fgc = blend({ rgb: fg.rgb, a: fg.a * op * pOp }, bg.rgb);
    const L1 = lum(fgc), L2 = lum(bg.rgb); const ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
    const px = parseFloat(ps.fontSize || s.fontSize); const bold = parseInt(ps.fontWeight || s.fontWeight, 10) >= 700;
    const need = (px >= 24 || (px >= 18.66 && bold)) ? 3 : 4.5;
    if (ratio < need) { const k = 'ph|' + sel(el) + '|' + fgc.join(','); if (!seen.has(k)) { seen.set(k, 1); fails.push({ kind: 'placeholder', sel: sel(el), text: el.getAttribute('placeholder').slice(0, 20), fg: 'rgb(' + fgc.join(',') + ')', bg: 'rgb(' + bg.rgb.join(',') + ')', ratio: Math.round(ratio * 100) / 100, need, px }); } }
  }
  return { checked, fails, small, pageBg: 'rgb(' + pageBg.join(',') + ')' };
})`;

/* 11 の対象に印を付ける。同じ形（種類・クラス・親のクラス）は1つだけ。 */
const MARK = `(() => {
  const subjects = new Set(['a', 'button', 'summary', 'input', 'select', 'textarea']);
  const walk = (rules) => { for (const r of rules) { if (r.cssRules && r.cssRules.length) walk(r.cssRules); if (!r.selectorText || !r.selectorText.includes(':hover')) continue; for (const part of r.selectorText.split(',')) if (part.includes(':hover')) subjects.add(part.slice(0, part.indexOf(':hover')).trim()); } };
  for (const sheet of document.styleSheets) { try { walk(sheet.cssRules); } catch {} }
  const st = document.createElement('style'); st.textContent = '*, *::before, *::after { transition: none !important; }'; document.head.appendChild(st);
  const seen = new Set(); let n = 0;
  for (const s of subjects) { let list; try { list = document.querySelectorAll(s); } catch { continue; }
    for (const e of list) {
      if (e === document.body || e === document.documentElement || e.dataset.hx) continue;
      const r = e.getBoundingClientRect(); if (r.width * r.height < 4 || !e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
      const p = e.parentElement; const k = e.tagName + '|' + (e.getAttribute('class') || '') + '|' + (p ? p.tagName + (p.getAttribute('class') || '') : '');
      if (seen.has(k)) continue; seen.add(k); e.dataset.hx = String(n++);
    } }
  return n;
})()`;

const port = await freePort();
await new Promise((r) => server.listen(port, '127.0.0.1', r));
const debugPort = await freePort();
const profile = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'tj-contrast-'));
const chrome = spawn(chromePath(), ['--headless=new', '--no-sandbox', '--disable-gpu', '--no-first-run', '--disable-extensions', '--hide-scrollbars', `--user-data-dir=${profile}`, `--remote-debugging-port=${debugPort}`, 'about:blank'], { stdio: 'ignore' });
const results = [];
let exitCode = 0, hoverTried = 0, expected = 0;
try {
  let ok = false;
  for (let i = 0; i < 100 && !ok; i++) { await delay(100); try { await (await fetch(`http://127.0.0.1:${debugPort}/json/version`)).json(); ok = true; } catch {} }
  if (!ok) throw new Error('Chrome DevTools に接続できません');
  let jobs = [];
  for (const [w, h, mobile] of WIDTHS) for (const p of pages) jobs.push({ p, w, h, mobile });
  jobs = takePart(jobs, part);
  const pageScreens = jobs.length;
  /* 窓は1つのタブで順に、タブを前に出して測る（後ろのタブでは窓の出る動きが進まず、文字が0件になった） */
  let stateJobs = [];
  for (const [w, h, mobile] of WIDTHS) for (const st of STATES) if (mobile || !st.mobileOnly) stateJobs.push({ ...st, w, h, mobile });
  stateJobs = takePart(stateJobs, part);
  const hoverPages = takePart(HOVER_PAGES, part);
  expected = pageScreens + stateJobs.length + hoverPages.length;
  async function worker(jobs, front = false) {
    const t = await (await fetch(`http://127.0.0.1:${debugPort}/json/new?about:blank`, { method: 'PUT' })).json();
    const ws = new WebSocket(t.webSocketDebuggerUrl);
    await new Promise((r, j) => { ws.addEventListener('open', r); ws.addEventListener('error', j); });
    const send = client(ws);
    await send('Page.enable'); await send('Runtime.enable');
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `try{sessionStorage.setItem('tj-intro','1')}catch(e){}` });
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    while (jobs.length) {
      const job = jobs.shift();
      await send('Emulation.setDeviceMetricsOverride', { width: job.w, height: job.h, deviceScaleFactor: 1, mobile: job.mobile });
      const loaded = new Promise((resolve) => { const on = (e) => { const m = JSON.parse(e.data); if (m.method === 'Page.loadEventFired') { ws.removeEventListener('message', on); resolve(); } }; ws.addEventListener('message', on); setTimeout(resolve, 15000); });
      if (front) await send('Page.bringToFront');
      await send('Page.navigate', { url: `http://127.0.0.1:${port}${job.p}` });
      await loaded;
      await delay(500);
      await send('Runtime.evaluate', { expression: 'window.scrollTo(0, document.body.scrollHeight)' });
      await delay(700);
      await send('Runtime.evaluate', { expression: 'window.scrollTo(0, 0)' });
      await delay(400);
      if (job.state === 'search') {
        await send('Runtime.evaluate', { expression: `window.openGlobalSearch ? window.openGlobalSearch() : document.querySelector('.gs-trigger')?.click()` });
        await delay(1500);
        if (job.query) { await send('Runtime.evaluate', { expression: `(() => { const i = document.querySelector('#gs-input'); if (i) { i.value = ${JSON.stringify(job.query)}; i.dispatchEvent(new Event('input')); } })()` }); await delay(800); }
      } else if (job.state === 'tab') {
        await send('Runtime.evaluate', { expression: `document.querySelector('[data-festival-tab=${JSON.stringify(job.tab)}]')?.click()` });
        await delay(1000);
      } else if (job.state === 'menu') {
        await send('Runtime.evaluate', { expression: `document.querySelector('.nav-hamburger')?.click()` });
        await delay(1000);
      } else if (job.state === 'hover') {
        const n = (await send('Runtime.evaluate', { expression: MARK, returnByValue: true })).result?.value || 0;
        await send('DOM.enable'); await send('CSS.enable');
        const { root } = await send('DOM.getDocument', { depth: 0 });
        const found = new Map(); let checked = 0;
        for (let i = 0; i < n; i++) {
          const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: `[data-hx="${i}"]` });
          if (!nodeId) continue;
          for (const [name, forcedPseudoClasses] of PSEUDO) {
            await send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses });
            const r = await send('Runtime.evaluate', { expression: `(${MEASURE})(${JSON.stringify(`[data-hx="${i}"]`)})`, returnByValue: true });
            const m = r.result?.value; if (!m || m.error) continue;
            checked += 1;
            for (const f of m.fails) { const k = [f.kind, f.sel, f.fg, f.bg].join('|'); if (!found.has(k)) found.set(k, { ...f, when: name }); }
          }
          await send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: [] });
        }
        await send('CSS.disable'); await send('DOM.disable');
        hoverTried += checked;
        const fails = [...found.values()];
        const error = n < HOVER_MINIMUM || checked < n * 2 ? `乗せて試せた要素が少ない（印 ${n}・測れた ${checked}）` : undefined;
        results.push({ page: `${job.p} [hover]`, width: job.w, checked: 0, tried: checked, fails, small: [], ...(error ? { error } : {}) });
        if (fails.length || error) console.log(`  ✗ ${job.p} [乗せた時など] @${job.w}: ${fails.map((f) => `${f.when} ${f.kind} ${f.sel}${f.ratio ? ' 比' + f.ratio : ''} ${f.bg}`).join(' / ')}${error ? ' / ' + error : ''}`);
        continue;
      }
      const out = await send('Runtime.evaluate', { expression: `(${MEASURE})(${JSON.stringify(job.root || null)})`, returnByValue: true });
      const v = out.result?.value || { error: JSON.stringify(out.exceptionDetails || out.result).slice(0, 300), fails: [], small: [], checked: 0 };
      if (job.state && !v.error && !v.checked) v.error = '窓の中で測れた文字が0件（窓が開き切っていない）';
      const label = job.state ? `${job.p} [${job.state}${job.query ? ':' + job.query : ''}${job.tab ? ':' + job.tab : ''}]` : job.p;
      results.push({ page: label, width: job.w, ...v });
      const n = (v.fails || []).length + (v.small || []).length;
      if (n || v.error) console.log(`  ✗ ${label} @${job.w}: 比 ${v.fails?.length || 0}件 / 12px未満 ${v.small?.length || 0}件${v.error ? ' / ' + v.error : ''}`);
    }
    ws.close();
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, jobs.length) }, () => worker(jobs)));
  if (stateJobs.length) await worker(stateJobs, true);
  if (hoverPages.length) await worker(hoverPages.map((p) => ({ p, w: 1366, h: 768, mobile: false, state: 'hover' })), true);
} finally {
  chrome.kill('SIGTERM');
  server.close();
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
}
results.sort((a, b) => a.page.localeCompare(b.page) || a.width - b.width);
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(results, null, 1));
const nFail = results.reduce((s, r) => s + (r.fails?.length || 0), 0);
const nSmall = results.reduce((s, r) => s + (r.small?.length || 0), 0);
const nErr = results.filter((r) => r.error).length;
const nChecked = results.reduce((s, r) => s + (r.checked || 0), 0);
console.log(`contrast_theme: ${results.length} 画面（組 ${part.index}/${part.count}・予定 ${expected}）/ 測った文字 ${nChecked} / 乗せた・押した・選んだ ${hoverTried} 回 / 比の失敗 ${nFail} / 12px未満 ${nSmall} / 測れなかった画面 ${nErr}  → reports/contrast-theme.json`);
if (nFail || nSmall || nErr || !expected || results.length !== expected) exitCode = 1;
process.exitCode = exitCode;
