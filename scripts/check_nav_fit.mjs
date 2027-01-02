#!/usr/bin/env node
/* 上のメニューが、ロゴとぶつからず1行に収まるか。マウスの印が見える色か。

   ■ なぜ必要か（2026-12 読みやすさ改修）
   項目にツアーを足した。2026-12-18 は「日本語の下に英字」の2段だったが、編集部の決定（2026-12-23）で
   日本語ページも英語だけの1段にした（仕様変更。2段の印が残っていない事と、1段で折れない事を見る）。
   幅が足りない所ではロゴとメニューが重なる。check_header_logo.mjs はロゴの幅を
   文字で見るだけで、描画した重なりは測らない。そこで幅ごとに描いて数える。
   あわせて、自前のマウスの印（.cursor-dot / .cursor-ring）は色の引き算で描くので、
   白で描かないと地の上でもメニューの上でも見えなくなる。比の検査は文字しか
   見ないので、ここで印の色を見る。

   ■ 何を見るか（日本語ページと英語ページ。トップ・ニュース一覧・記事・About）
   幅 1024・1100・1280・1366・1440 と、三本線に切り替える幅ちょうど・その 1px 上で:
   1. 三本線が出ていない幅では、ロゴの右端 + 16px ≦ メニューの最初の項目の左端
   2. メニューの項目どうしが重ならず、文字が箱からはみ出さない
   2b. メニューの項目の縦の中心のずれが 8px 以内（折り返していない）
   2c. メニューの項目がどれも1行で、日本語を含まない（日本語ページも）。並びは Top から About まで（2027-01-01 に先頭へ TOP を足した）
   3. 上のメニューの高さが 64px
   4. 三本線が出る幅では、メニューの項目が見えず三本線が見える。押すと携帯のメニューが開く
   5. 幅 1366 で .cursor-dot の背景が白、.cursor-ring の線が白、どちらも mix-blend-mode: difference。
      印の z-index が上のメニューより大きい（下に潜ると不透明な黒いメニューの上で見えない）
   ツアーの項目がまだ無い時（/tour.html を作る前）は、項目を1つ足した形でも測る
   （ツアーを出した時に重ならない幅で切り替えるため）。

   使い方: node scripts/check_nav_fit.mjs
          node scripts/check_nav_fit.mjs --sweep   （901〜1400px を 20px 刻みで描き、収まる一番狭い幅を出す）
*/
import { spawn, execFileSync } from 'node:child_process';
import { createServer as createNetServer } from 'node:net';
import http from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { SHOW_TOUR } from './build-detail-pages.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const LP = path.join(ROOT, 'LP');
const NAV_LABELS = ['top', 'news', 'festivals', 'artists', 'venues', ...(SHOW_TOUR ? ['tour'] : []), 'about'];
const SWEEP = process.argv.includes('--sweep');
const PAGES = ['/', '/news.html', '/articles/bondisco-2026-info.html', '/about.html',
  '/en/index.html', '/en/news.html', '/en/articles/bondisco-2026-info.html', '/en/about.html',
  // 2026-12 ユニット6: ツアーのページ（自分の項目に下線が付く形）も測る
  ...(SHOW_TOUR ? ['/tour.html', '/en/tour.html'] : [])];

/* 三本線に切り替える幅を common.css から読む（数をここに二重に持たない）。 */
const css = fs.readFileSync(path.join(LP, 'common.css'), 'utf8');
const bpMatch = css.match(/@media \(max-width: (\d+)px\) \{\s*body > nav \{[^}]*\}\s*body > nav \.nav-links \{ display: none; \}\s*\.nav-hamburger \{ display: flex; \}/);
if (!bpMatch) { console.error('❌ common.css に「三本線に切り替える幅」の塊が見つからない'); process.exit(1); }
const BP = Number(bpMatch[1]);
const WIDTHS = [...new Set([1024, 1100, 1280, 1366, 1440, BP, BP + 1])].sort((a, b) => a - b);   // 1440: 2026-12 ユニット6 で足した（ツアーの項目を足した後の広い幅）

const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.ico': 'image/x-icon' };
const server = http.createServer((req, res) => {
  let p; try { p = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400); return res.end(); }
  if (p.endsWith('/')) p += 'index.html';
  const file = path.join(LP, p);
  if (!file.startsWith(LP) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
const freePort = () => new Promise((res, rej) => { const s = createNetServer(); s.once('error', rej); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
function chromePath() { for (const p of [process.env.CHROME, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', 'google-chrome', 'chromium'].filter(Boolean)) { try { execFileSync(p, ['--version'], { stdio: 'ignore' }); return p; } catch {} } throw new Error('Chrome が見つかりません'); }

/* ツアーの項目が無ければ、About の前に同じ形の項目を1つ足す（測るためだけ。ページは変えない）。 */
const ADD_TOUR = `(() => {
  const links = document.querySelector('body > nav .nav-links');
  if (!links || [...links.children].some(a => /tour\\.html/.test(a.getAttribute('href') || ''))) return false;
  const about = [...links.querySelectorAll(':scope > a')].find(a => /about\\.html/.test(a.getAttribute('href') || ''));
  if (!about) return false;
  const t = about.cloneNode(true);
  t.removeAttribute('aria-current');
  t.setAttribute('href', document.documentElement.lang === 'en' ? '/en/tour.html' : '/tour.html');
  t.textContent = document.documentElement.lang === 'en' ? 'Tour' : 'TOUR';
  about.before(t);
  return true;
})()`;
const MEASURE = `(() => {
  const nav = document.querySelector('body > nav');
  const logo = nav.querySelector('.logo img');
  const links = nav.querySelector('.nav-links');
  const burger = nav.querySelector('.nav-hamburger');
  const vis = (e) => { if (!e) return false; const s = getComputedStyle(e); const r = e.getBoundingClientRect(); return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0; };
  const items = links ? [...links.children].filter(vis) : [];
  const mids = items.map(i => { const b = i.getBoundingClientRect(); return Math.round((b.top + b.bottom) / 2); });
  /* 1項目の文字が何行か（文字の四角の上端の種類を数える） */
  const lines = items.map(i => { const tops = new Set(); const w = document.createTreeWalker(i, NodeFilter.SHOW_TEXT); while (w.nextNode()) { const r = document.createRange(); r.selectNodeContents(w.currentNode); for (const q of r.getClientRects()) if (q.width > 0) tops.add(Math.round(q.top / 4)); } return tops.size; });
  const labels = links ? [...links.querySelectorAll(':scope > a')].map(a => a.textContent.replace(/\\s+/g, ' ').trim()) : [];
  const jaInNav = [...nav.querySelectorAll('.nav-links > *')].map(e => e.textContent).filter(t => /[\\u3040-\\u30ff\\u4e00-\\u9fff]/.test(t) && t.trim() !== '日本語');
  /* 項目どうしが重なっていないか、項目の中の文字が箱からはみ出していないか */
  let squeezed = 0;
  items.forEach((it, i) => {
    const b = it.getBoundingClientRect();
    if (items[i + 1] && b.right > items[i + 1].getBoundingClientRect().left + 0.5) squeezed++;
    if (it.scrollWidth > it.clientWidth + 1) squeezed++;
    for (const t of it.querySelectorAll('span')) { const tb = t.getBoundingClientRect(); if (tb.width && (tb.left < b.left - 0.5 || tb.right > b.right + 0.5)) squeezed++; }
  });
  const lr = logo.getBoundingClientRect();
  const first = items[0] ? items[0].getBoundingClientRect() : null;
  const dot = document.querySelector('.cursor-dot'), ring = document.querySelector('.cursor-ring');
  const ds = dot && getComputedStyle(dot), rs = ring && getComputedStyle(ring);
  return {
    navH: Math.round(nav.getBoundingClientRect().height), linksVisible: vis(links), burgerVisible: vis(burger),
    gap: first ? Math.round(first.left - lr.right) : null, logoRight: Math.round(lr.right),
    lines, labels, jaInNav, oldTwoLine: document.querySelectorAll('.nav-ja, .nav-en').length, squeezed, midSpread: mids.length ? Math.max(...mids) - Math.min(...mids) : 0, mids, itemCount: items.length, overflow: links ? links.scrollWidth > links.clientWidth + 1 : false,
    cursor: dot ? { dotBg: ds.backgroundColor, dotBlend: ds.mixBlendMode, ringBorder: rs.borderTopColor, ringBlend: rs.mixBlendMode, dotZ: Number(ds.zIndex), navZ: Number(getComputedStyle(nav).zIndex) } : null,
  };
})()`;

const port = await freePort();
await new Promise((r) => server.listen(port, '127.0.0.1', r));
const debugPort = await freePort();
const profile = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'tj-navfit-'));
const chrome = spawn(chromePath(), ['--headless=new', '--no-sandbox', '--disable-gpu', '--no-first-run', '--disable-extensions', '--hide-scrollbars', `--user-data-dir=${profile}`, `--remote-debugging-port=${debugPort}`, 'about:blank'], { stdio: 'ignore' });
const failures = [];
let checks = 0;
try {
  let target;
  for (let i = 0; i < 300 && !target; i++) { await delay(100); try { target = (await (await fetch(`http://127.0.0.1:${debugPort}/json`)).json()).find((t) => t.type === 'page'); } catch {} }
  if (!target) throw new Error('Chrome DevTools に接続できません');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.addEventListener('open', r); ws.addEventListener('error', j); });
  let id = 0;
  const send = (method, params = {}) => new Promise((resolve, reject) => { const i = ++id; const on = (e) => { const m = JSON.parse(e.data); if (m.id !== i) return; ws.removeEventListener('message', on); m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result); }; ws.addEventListener('message', on); ws.send(JSON.stringify({ id: i, method, params })); });
  const evaluate = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result.value;
  await send('Page.enable'); await send('Runtime.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `try{sessionStorage.setItem('tj-intro','1')}catch(e){}` });
  const open = async (p, width) => {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: false });
    const loaded = new Promise((resolve) => { const on = (e) => { const m = JSON.parse(e.data); if (m.method === 'Page.loadEventFired') { ws.removeEventListener('message', on); resolve(); } }; ws.addEventListener('message', on); setTimeout(resolve, 15000); });
    await send('Page.navigate', { url: `http://127.0.0.1:${port}${p}` });
    await loaded;
    await evaluate('document.fonts ? document.fonts.ready.then(() => true) : true');
    await delay(150);
  };

  if (SWEEP) {
    const FORCE = `(() => { const s = document.createElement('style'); s.textContent = 'body > nav .nav-links{display:flex!important} .nav-hamburger{display:none!important}'; document.head.appendChild(s); return true; })()`;
    for (const p of PAGES) {
      let fit = null;
      for (let w = 901; w <= 1401; w += 20) {
        await open(p, w); await evaluate(ADD_TOUR); await evaluate(FORCE); await delay(50);
        const m = await evaluate(MEASURE);
        if (m.gap >= 16 && m.midSpread <= 8 && !m.overflow && !m.squeezed) { fit = w; break; }
      }
      console.log(`${p}: ツアー込みで収まる一番狭い幅 ${fit ?? '1401 より広い'}px`);
    }
    process.exitCode = 0;
  } else {
    for (const p of PAGES) {
      for (const w of WIDTHS) {
        for (const withTour of [false, true]) {
          await open(p, w);
          if (withTour && !(await evaluate(ADD_TOUR))) continue; // 既にツアーがある
          const m = await evaluate(MEASURE);
          const tag = `${p} @${w}${withTour ? '（ツアー込み）' : ''}`;
          checks++;
          if (m.jaInNav.length) failures.push(`${tag}: メニューに日本語 ${JSON.stringify(m.jaInNav)}`);
          if (m.oldTwoLine) failures.push(`${tag}: 2段のメニューの印（.nav-ja / .nav-en）が ${m.oldTwoLine} 個残っている`);
          if (!withTour && m.labels.map((t) => t.toLowerCase()).join() !== NAV_LABELS.join()) failures.push(`${tag}: メニューの並び ${m.labels.join(' / ')}`);
          if (m.navH !== 64) failures.push(`${tag}: メニューの高さ ${m.navH}px（64px 必須）`);
          if (w <= BP) {
            if (m.linksVisible) failures.push(`${tag}: 三本線の幅（${BP}px 以下）なのにメニューの項目が見える`);
            if (!m.burgerVisible) failures.push(`${tag}: 三本線が見えない`);
          } else {
            if (!m.linksVisible) failures.push(`${tag}: メニューの項目が見えない`);
            if (m.burgerVisible) failures.push(`${tag}: 三本線の幅でないのに三本線が見える`);
            if (m.gap === null || m.gap < 16) failures.push(`${tag}: ロゴとメニューの間が ${m.gap}px（16px 以上必須）`);
            if (m.lines.some((n) => n > 1)) failures.push(`${tag}: メニューの項目の中で折り返している（行数 ${m.lines.join(',')}）`);
            if (m.midSpread > 8) failures.push(`${tag}: メニューの項目が折り返している（縦の中心 ${m.mids.join(',')}）`);
            if (m.overflow) failures.push(`${tag}: メニューの項目がはみ出している`);
            if (m.squeezed) failures.push(`${tag}: メニューの項目が押しつぶされて重なっている（${m.squeezed}か所）`);
          }
          if (w === 1366 && !withTour) {
            const c = m.cursor;
            if (!c) failures.push(`${tag}: マウスの印（.cursor-dot）が無い`);
            else {
              if (c.dotBg !== 'rgb(255, 255, 255)' || c.dotBlend !== 'difference') failures.push(`${tag}: .cursor-dot が白の引き算でない（${c.dotBg} / ${c.dotBlend}）`);
              if (c.ringBorder !== 'rgb(255, 255, 255)' || c.ringBlend !== 'difference') failures.push(`${tag}: .cursor-ring が白の引き算でない（${c.ringBorder} / ${c.ringBlend}）`);
              if (!(c.dotZ > c.navZ)) failures.push(`${tag}: マウスの印（z-index ${c.dotZ}）が上のメニュー（${c.navZ}）の下に潜る。不透明な黒いメニューの上で印が消える`);
            }
          }
        }
      }
      // 三本線が出る一番広い幅で、携帯のメニューが開くか
      await open(p, BP);
      const opened = await evaluate(`(async () => { const b = document.querySelector('.nav-hamburger'); b.click(); for (let i = 0; i < 30; i++) { const o = document.querySelector('.nav-overlay'); if (o && (o.classList.contains('active') || getComputedStyle(o).visibility === 'visible')) return true; await new Promise(r => setTimeout(r, 100)); } return false; })()`);
      checks++;
      if (!opened) failures.push(`${p} @${BP}: 三本線を押しても携帯のメニューが開かない`);
    }
    console.log(`nav_fit: ${checks} 件を確かめた（三本線に切り替える幅 ${BP}px / 幅 ${WIDTHS.join('・')}）`);
    if (failures.length) { for (const f of failures) console.error(`✗ ${f}`); process.exitCode = 1; }
  }
  ws.close();
} finally {
  chrome.kill('SIGTERM');
  server.close();
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
}
