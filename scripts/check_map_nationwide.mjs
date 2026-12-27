#!/usr/bin/env node
/**
 * クラブ地図（map.html）が、東京以外の会場も出しているか。
 *
 * ■ 何を守るか（AUDIT §9-76）
 *
 *   `map.html` は長らく `v.city === 'TOKYO'` で絞っていた。
 *   **大阪6件・京都1件が地図に1つも出ていなかった。**
 *   一覧は `[...new Set(VENUES.map(v => v.city))]` で自動追随するのに、
 *   地図だけが取り残されていた。福岡や札幌を足しても同じことが起きる。
 *
 *   絞り込みを外すだけでは足りない。次の2つで**静かに元通りになる。**
 *
 *   1. `minZoom` が高いままだと、日本全体が画面に入らない。
 *      引けないので、東京以外のピンに辿り着けない。
 *   2. 初期表示が固定の中心・ズームだと、増えた都市が画面外に出る。
 *
 *   さらに、`#map` は position:absolute で読み込み直後の高さが 0 のことがあり、
 *   その状態の `fitBounds` は**黙って無視される。**実際、同じコードで
 *   ズームが 9 になったり 13 になったりした。**1回の確認では気づけない。**
 *
 * ■ 何を見るか（実際に描画して測る）
 *
 *   ・data.js にある全都市のピンが出ていること
 *   ・引いた状態で東京の地名ラベルが隠れること
 *   ・**5回読み込んで結果がぶれないこと**（初期化のタイミング依存を検出する）
 *   ・PC 幅とモバイル幅の両方
 *
 *   ・全部のピンを1つずつ押して、出てくる会場の窓が使えること（2026-12 に足した）
 *     窓の × と WEBSITE が、上のメニュー・絞り込み・凡例の下に隠れずに押せる。窓が画面に収まる。
 *     窓の中の字が 12px 以上で、地との比が 4.5 以上。× で閉じる。携帯では押したピンが窓の下に隠れない。
 *     前は common.css の指定に負けて窓が画面の上に出ていて、パソコンは71件とも × が、携帯は61件とも WEBSITE が押せなかった。
 *
 * 使い方:
 *   node scripts/check_map_nationwide.mjs
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const LP = path.join(ROOT, 'LP');

const CHROME_CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  'google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser',
];
function findChrome() {
  for (const c of CHROME_CANDIDATES) {
    if (c.includes('/')) { if (fs.existsSync(c)) return c; continue; }
    const r = spawnSync('which', [c]);
    if (r.status === 0) return String(r.stdout).trim();
  }
  return null;
}

const PROBE = `<script>window.addEventListener('load',()=>setTimeout(()=>{
  var o={zoom:map.getZoom(), pins:document.querySelectorAll('.club-pin,.bar-pin').length,
    cities:[...new Set(CLUBS.map(function(c){return c.city}))].sort(),
    minZoom:map.getMinZoom(),
    labelsHidden:[].slice.call(document.querySelectorAll('.area-label')).every(function(e){return e.style.display==='none'})};
  document.title='RES:'+JSON.stringify(o);
},2500));</script>`;

const MIME = { '.html': 'text/html;charset=utf-8', '.js': 'text/javascript;charset=utf-8',
  '.css': 'text/css;charset=utf-8', '.json': 'application/json' };

const PROBE_PATH = '/__map-nationwide-probe.html';

/* 会場の窓。決めた大きさの枠（iframe）の中で地図を開き、ピンを1つずつ押して測る。
   ブラウザの窓そのものは 500px より細くできないので、枠の大きさで幅を決める。 */
const CARD_PATH = '/__map-card-probe.html';
const cardProbe = (w, h) => `<!doctype html><meta charset="utf-8"><title>-</title><style>body{margin:0}iframe{border:0;display:block}</style>
<iframe id="f" src="/map.html" width="${w}" height="${h}"></iframe>
<script>document.getElementById('f').addEventListener('load', function () { setTimeout(function () {
  var W = this.contentWindow, D = W.document, o = { inner: [W.innerWidth, W.innerHeight], n: 0, links: 0, bad: [], fonts: {}, ratios: {} };
  try {
    var st = D.createElement('style'); st.textContent = '*{transition:none!important;animation:none!important}'; D.head.appendChild(st);
    var sc = D.createElement('script'); sc.textContent = 'window.__markers = markers; (function (p) { map.panInside = function (at, o) { return p.call(map, at, Object.assign({}, o, { animate: false })); }; })(map.panInside);'; D.head.appendChild(sc);
    var card = D.getElementById('info-card');
    var name = function (e) { return e ? (e.id || String(e.className.baseVal || e.className) || e.tagName) : 'なし'; };
    var lum = function (c) { var f = c.map(function (v) { v /= 255; return v <= .03928 ? v / 12.92 : Math.pow((v + .055) / 1.055, 2.4); }); return .2126 * f[0] + .7152 * f[1] + .0722 * f[2]; };
    var rgba = function (s) { var a = s.match(/[\\d.]+/g).map(Number); return a.length < 4 ? a.concat(1) : a; };
    var hits = function (e) { e.scrollIntoView({ block: 'nearest' }); var b = e.getBoundingClientRect(), t = D.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return { ok: !!t && (t === e || e.contains(t)), by: name(t), b: b }; };
    W.__markers.forEach(function (m) {
      var bad = function (why) { if (o.bad.length < 12) o.bad.push(m.club.id + ': ' + why); else o.more = (o.more || 0) + 1; };
      m.leaflet.getElement().click(); o.n++;
      if (!card.classList.contains('visible')) return bad('窓が出ない');
      var r = card.getBoundingClientRect();
      if (r.top < 100 || r.left < 0 || r.bottom > W.innerHeight + 1 || r.right > W.innerWidth + 1) bad('窓が絞り込みに重なるか画面の外（' + [r.left, r.top, r.right, r.bottom].map(Math.round).join() + '）');
      ['.map-legend', '.hint-strip'].forEach(function (id) { var x = D.querySelector(id), g = x.getBoundingClientRect(); if (g.width && +W.getComputedStyle(x).opacity > .05 && g.left < r.right && g.right > r.left && g.top < r.bottom && g.bottom > r.top) bad(id + ' が窓に重なる'); });
      card.querySelectorAll('*').forEach(function (e) {
        if (![].some.call(e.childNodes, function (c) { return c.nodeType === 3 && c.data.trim(); }) || !e.getClientRects().length) return;
        var s = W.getComputedStyle(e), px = parseFloat(s.fontSize), g = rgba(W.getComputedStyle(card).backgroundColor), c = rgba(s.color), a = c[3];
        for (var x = e; x && x !== card; x = x.parentElement) a *= +W.getComputedStyle(x).opacity;
        var f = [0, 1, 2].map(function (i) { return c[i] * a + g[i] * (1 - a); }), p = lum(f), q = lum(g), ratio = (Math.max(p, q) + .05) / (Math.min(p, q) + .05), k = e.id || e.className;
        o.fonts[k] = Math.min(o.fonts[k] || 99, px); o.ratios[k] = Math.min(o.ratios[k] || 99, Math.round(ratio * 100) / 100);
      });
      var pin = m.leaflet.getElement().getBoundingClientRect(), y = pin.top + 5;
      if (W.innerWidth <= 640 && (y > r.top || y < 100)) bad('押したピンが窓の下に隠れる');
      var link = D.getElementById('card-link');
      if (link.style.display !== 'none') { o.links++; var l = hits(link); if (!l.ok) bad('WEBSITE の上に ' + l.by); if (!/^https?:/.test(link.href)) bad('WEBSITE の行き先が無い'); }
      var close = D.getElementById('info-card-close'), c2 = hits(close);
      if (!c2.ok) bad('× の上に ' + c2.by); if (c2.b.width < 40 || c2.b.height < 40) bad('× の押せる範囲が小さい');
      close.click(); if (card.classList.contains('visible')) bad('× で閉じない');
    });
  } catch (e) { o.error = String(e && e.stack || e); }
  document.title = 'RES:' + JSON.stringify(o);
}.bind(this), 1500); });</script>`;

const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p === PROBE_PATH) {
    const html = fs.readFileSync(path.join(LP, 'map.html'), 'utf8').replace('</body>', PROBE + '</body>');
    res.writeHead(200, { 'Content-Type': MIME['.html'] });
    return res.end(html);
  }
  if (p === CARD_PATH) {
    const q = new URL(req.url, 'http://x').searchParams;
    res.writeHead(200, { 'Content-Type': MIME['.html'] });
    return res.end(cardProbe(+q.get('w'), +q.get('h')));
  }
  const f = path.join(LP, p);
  if (!f.startsWith(LP) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' });
  res.end(fs.readFileSync(f));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const CHROME = findChrome();
if (!CHROME) { server.close(); console.error('✗ headless Chrome が見つかりません'); process.exit(1); }

/** data.js に入っている都市を、描画せずに読み出す（期待値の作成用）。 */
function citiesInData() {
  const src = fs.readFileSync(path.join(LP, 'data.js'), 'utf8');
  const m = src.match(/const VENUES\s*=\s*(\[[\s\S]*?\n\];)/);
  if (!m) return null;
  // eslint-disable-next-line no-eval
  const venues = eval(m[1]);
  return [...new Set(venues.filter((v) => v.lat && v.lng).map((v) => v.city))].sort();
}

function render(size, url = PROBE_PATH) {
  return new Promise((resolve) => {
    const pr = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-sandbox',
      `--window-size=${size}`, '--virtual-time-budget=6000', '--dump-dom', `${base}${url}`],
      { stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    pr.stdout.on('data', (d) => { out += d; });
    pr.on('close', () => {
      const m = out.match(/<title>RES:([^<]*)<\/title>/);
      resolve(m ? JSON.parse(m[1].replace(/&quot;/g, '"')) : null);
    });
  });
}

let failed = 0;
const check = (name, ok, detail = '') => {
  if (ok) console.log(`  ✅ ${name}`);
  else { console.log(`  ❌ ${name}${detail ? ' — ' + detail : ''}`); failed++; }
};

const expected = citiesInData();
console.log(`data.js の都市: ${expected ? expected.join(' / ') : '読めず'}\n`);

for (const [label, size] of [['PC 1440x900', '1440,900'], ['モバイル 390x844', '390,844']]) {
  console.log(label);
  const runs = [];
  for (let i = 0; i < 5; i++) runs.push(await render(size));

  if (runs.some((r) => r === null)) {
    check('描画できる', false, '計測できなかった回がある');
    continue;
  }
  check('全都市のピンが出る',
    runs.every((r) => JSON.stringify(r.cities) === JSON.stringify(expected)),
    runs.map((r) => r.cities.join('+')).join(' / '));
  check('会場の件数だけピンがある',
    new Set(runs.map((r) => r.pins)).size === 1 && runs[0].pins > 0,
    runs.map((r) => r.pins).join(', '));
  check('日本全体まで引ける（minZoom が十分低い）',
    runs.every((r) => r.minZoom <= 7), `minZoom = ${runs[0].minZoom}`);
  check('引いた状態で東京の地名ラベルが隠れる',
    runs.every((r) => r.labelsHidden === true),
    runs.map((r) => r.labelsHidden).join(', '));
  // ここが本命。1回だけ見ても分からない種類の不具合を検出する。
  check('5回読み込んでも結果がぶれない',
    new Set(runs.map((r) => r.zoom)).size === 1,
    'ズーム = ' + runs.map((r) => r.zoom).join(', '));
  console.log();
}

for (const [w, h] of [[1366, 768], [390, 844]]) {
  console.log(`会場の窓 ${w}x${h}`);
  const r = await render('1500,1000', `${CARD_PATH}?w=${w}&h=${h}`);
  if (!r || r.error) { check('全部のピンを押して測れる', false, r ? r.error : '計測できなかった'); continue; }
  check('決めた幅で描けている', r.inner[0] === w && r.inner[1] === h, r.inner.join('x'));
  check('全部のピンを押した', r.n > 0 && r.links >= 3, `${r.n}件・リンクのある会場 ${r.links}件`);
  check('× と WEBSITE が押せる・窓が画面に収まる・凡例や絞り込みと重ならない・× で閉じる', r.bad.length === 0, r.bad.join(' / ') + (r.more ? ` ほか${r.more}件` : ''));
  const small = Object.entries(r.fonts).filter(([, px]) => px < 12); const weak = Object.entries(r.ratios).filter(([, x]) => x < 4.5);
  check('窓の中の字が 12px 以上', small.length === 0 && Object.keys(r.fonts).length >= 6, JSON.stringify(small));
  check('窓の中の字と地の比が 4.5 以上', weak.length === 0, JSON.stringify(weak));
  console.log(`     押したピン ${r.n}・WEBSITE ${r.links}・一番小さい字 ${Math.min(...Object.values(r.fonts))}px・一番低い比 ${Math.min(...Object.values(r.ratios))}\n`);
}

server.close();
if (failed) { console.log(`❌ ${failed}件の問題があります`); process.exit(1); }
console.log('✅ クラブ地図は全国の会場を表示できる');
