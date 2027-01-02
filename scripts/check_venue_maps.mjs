#!/usr/bin/env node
/* VENUES phase 3-4: the shared filtered map renders every coordinate pin. */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const LP = path.join(ROOT, 'LP');
const hubSource = fs.readFileSync(path.join(LP, 'data-hub.js'), 'utf8');
const venuesMatch = hubSource.match(/const VENUES\s*=\s*(\[[\s\S]*?\]);/);
if (!venuesMatch) throw new Error('data-hub.js の VENUES が読めません');
const coordinateVenues = JSON.parse(venuesMatch[1]).filter((venue) => Number.isFinite(Number(venue.lat)) && Number.isFinite(Number(venue.lng)));
const expectedPins = coordinateVenues.length;
const expectedBarPins = coordinateVenues.filter((venue) => venue.type === 'bar').length;
// 全国の地図は地方ごと、地方は県ごとの丸。沖縄は左下のボタン。県の数え方は venues-phase3.js と同じ（HAKUBA は NAGANO）。
const phase3Source = fs.readFileSync(path.join(LP, 'venues-phase3.js'), 'utf8');
const regionGroups = new Function('return ' + phase3Source.match(/var regionGroups = (\{[\s\S]*?\n  \});/)[1])();
const prefectureOf = (venue) => venue.city === 'HAKUBA' ? 'NAGANO' : venue.city;
const regionOf = (venue) => Object.keys(regionGroups).find((region) => regionGroups[region].includes(prefectureOf(venue)));
const unknownPlaces = coordinateVenues.filter((venue) => !regionOf(venue)).map((venue) => `${venue.id}:${venue.city}`);
const countLabels = (list, nameOf) => [...new Set(list.map(nameOf))].map((name) => name + ' ' + list.filter((venue) => nameOf(venue) === name).length).sort();
const expectedRegionLabels = countLabels(coordinateVenues, regionOf);
const expectedKantoLabels = countLabels(coordinateVenues.filter((venue) => regionOf(venue) === 'KANTO'), prefectureOf);
const expectedShibuyaPins = coordinateVenues.filter((venue) => venue.city === 'TOKYO' && venue.area === 'SHIBUYA').length;
const areaGroups = new Function('return ' + phase3Source.match(/var areaGroups = (\{[\s\S]*?\n  \});/)[1])();
const tokyoAreaOf = (venue) => Object.keys(areaGroups.TOKYO).find((label) => areaGroups.TOKYO[label].includes(String(venue.area).toUpperCase())) || '';
const tokyoVenues = coordinateVenues.filter((venue) => venue.city === 'TOKYO');
const expectedTokyoLabels = countLabels(tokyoVenues.filter(tokyoAreaOf), tokyoAreaOf);
const expectedTokyoLoose = tokyoVenues.filter((venue) => !tokyoAreaOf(venue)).length;
const expectedTokyoPins = coordinateVenues.filter((venue) => venue.city === 'TOKYO').length;
const PROBE_PATH = '/__venue-map-probe.html';
const PROBE = `<script>
window.addEventListener('load', async () => {
  const out = { errors: [], ready: false, status: '', pins: 0, filteredPins: 0, mapRect: null, attribution: null, lowerLabels: [], fullMapHitTests: null, attributionCenterHit: false };
  const wait = async (read, ok, timeout = 12000) => { const deadline = Date.now() + timeout; let value = read(); while (!ok(value) && Date.now() < deadline) { await new Promise(r => setTimeout(r, 100)); value = read(); } return value; };
  try {
    const map = await wait(() => document.getElementById('venue-map'), el => el?.dataset.mapStatus === 'ready' && el.querySelector('.leaflet-container'));
    out.ready = !!map;
    out.status = map?.dataset.mapStatus || '';
    const labels = () => [...map.querySelectorAll('.venue-bubble, .venue-map-okinawa:not([hidden])')]
      .map(button => (button.dataset.place || 'OKINAWA') + ' ' + button.querySelector('.venue-bubble-count').textContent);
    const total = () => labels().reduce((sum, label) => sum + Number(label.split(' ').pop()), 0);
    // 札どうし・地図の上の表示との重なり。1px 以下の接触は数えない。
    const overlaps = () => {
      const boxes = [...map.querySelectorAll('.venue-bubble-label, .venue-map-okinawa:not([hidden]), .maplbl:not([hidden]), .venue-map-reset:not([hidden])')]
        .map(el => ({ text: el.textContent.trim(), rect: el.getBoundingClientRect() }));
      return boxes.flatMap((a, i) => boxes.slice(i + 1).filter(b =>
        Math.min(a.rect.right, b.rect.right) - Math.max(a.rect.left, b.rect.left) > 1
        && Math.min(a.rect.bottom, b.rect.bottom) - Math.max(a.rect.top, b.rect.top) > 1).map(b => a.text + ' × ' + b.text));
    };
    out.pins = total();
    out.overlaps = overlaps();
    if (map) {
      const mapRect = map.getBoundingClientRect();
      const attribution = map.querySelector('.leaflet-control-attribution');
      const attributionRect = attribution?.getBoundingClientRect();
      out.mapRect = { top: mapRect.top, bottom: mapRect.bottom, height: mapRect.height };
      out.attribution = attribution && attributionRect ? {
        top: attributionRect.top,
        bottom: attributionRect.bottom,
        height: attributionRect.height,
        fontSize: parseFloat(getComputedStyle(attribution).fontSize),
      } : null;
      const fullMap = map.querySelector('.maplbl-full-map');
      const fullMapRect = fullMap?.getBoundingClientRect();
      const hit = (x, y) => {
        const element = document.elementFromPoint(x, y);
        return !!element && (element === fullMap || fullMap.contains(element));
      };
      out.fullMapHitTests = fullMap && fullMapRect ? {
        center: hit(fullMapRect.left + fullMapRect.width / 2, fullMapRect.top + fullMapRect.height / 2),
        top: hit(fullMapRect.left + fullMapRect.width / 2, fullMapRect.top - 10),
        bottom: hit(fullMapRect.left + fullMapRect.width / 2, fullMapRect.bottom + 9),
      } : null;
      out.attributionCenterHit = !!attributionRect && (() => {
        const element = document.elementFromPoint(attributionRect.left + attributionRect.width / 2, attributionRect.top + attributionRect.height / 2);
        return element === attribution || attribution.contains(element);
      })();
      const lowerHalf = mapRect.top + mapRect.height / 2;
      out.lowerLabels = [...map.querySelectorAll('.maplbl')].map((label) => {
        const rect = label.getBoundingClientRect();
        return {
          id: label.id || '',
          text: label.textContent.trim(),
          top: rect.top,
          bottom: rect.bottom,
          height: rect.height,
          inLowerHalf: rect.bottom > lowerHalf,
        };
      }).filter((label) => label.inLowerHalf);
    }
    const bar = document.querySelector('#venue-types button[data-value="bar"]');
    if (!bar) throw new Error('会場の種類に Bar が無い');
    out.regionLabels = labels();
    out.loosePins = map.querySelectorAll('.club-pin, .bar-pin').length;
    const reset = document.getElementById('venue-map-reset');
    out.reset = { before: reset.hidden };
    map.querySelector('[data-place=KANTO]').click();
    out.kantoLabels = labels();
    out.kantoUrl = location.search;
    out.overlaps.push(...overlaps());
    const tokyo = map.querySelector('[data-place=TOKYO]');
    if (!tokyo) throw new Error('地図に TOKYO の札が無い');
    tokyo.click();
    out.tokyoLabels = labels();
    out.tokyoLoose = map.querySelectorAll('.club-pin, .bar-pin').length;
    out.overlaps.push(...overlaps());
    map.querySelector('[data-place=SHIBUYA]').click();
    out.subareaUrl = location.search;
    out.cityLabelsAfter = labels().length;
    out.subareaPins = map.querySelectorAll('.club-pin, .bar-pin').length;
    // ピンどうしが、押し分けられる間隔まで離れているか。
    const pins = [...map.querySelectorAll('.venue-pin')].map(el => el.getBoundingClientRect());
    out.pinGap = Math.min(...pins.flatMap((a, i) => pins.slice(i + 1).map(b => Math.hypot(a.left - b.left, a.top - b.top))));
    // どの会場を選んでいても、どのピンも真ん中を押せるか（動かす前の位置に残る枠が重なっていないか）。
    map.scrollIntoView({ block: 'center' });
    const pinEls = [...map.querySelectorAll('.venue-pin')];
    out.blockedPins = pinEls.filter(el => { const r = el.getBoundingClientRect(); return !el.contains(document.elementFromPoint(r.left + 6, r.top + 6)); }).map(el => el.dataset.id);
    // 1つ前の段へ、1段ずつ戻る。
    out.reset.shown = !reset.hidden;
    out.steps = [];
    for (let i = 0; i < 3; i++) { const text = reset.textContent.trim(); reset.click(); out.steps.push(text + ' ' + location.search); }
    // 地図の上のボタンでも同じ段をたどれる。
    const place = (city, subarea) => document.querySelector('.venue-place[data-city="' + city + '"][data-subarea="' + subarea + '"]');
    place('KANTO', '').click(); place('TOKYO', '').click(); place('TOKYO', 'shibuya').click();
    out.placeHidden = !document.getElementById('venue-places').offsetHeight;
    out.placeUrl = location.search;
    out.placePressed = document.querySelector('.venue-place[aria-pressed=true]')?.textContent.trim();
    for (let i = 0; i < 3; i++) reset.click();
    out.reset.after = reset.hidden;
    out.reset.pins = total();
    out.reset.labels = labels().length;
    out.reset.url = location.search;
    document.querySelector('[aria-controls=venue-types]').click();
    document.querySelector('#venue-types [data-value=bar]').click();
    const filtered = await wait(total, count => count === ${expectedBarPins});
    out.filteredPins = filtered;
  } catch (error) { out.errors.push(error.message); }
  document.title = 'RES:' + JSON.stringify(out);
});
</script>`;
const MIME = { '.html': 'text/html;charset=utf-8', '.js': 'text/javascript;charset=utf-8', '.css': 'text/css;charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.webp': 'image/webp' };
const server = http.createServer((req, res) => {
  const requestPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (requestPath === PROBE_PATH) {
    const html = fs.readFileSync(path.join(LP, 'venues.html'), 'utf8').replace('</body>', PROBE + '</body>');
    res.writeHead(200, { 'Content-Type': MIME['.html'] });
    return res.end(html);
  }
  const file = path.join(LP, requestPath);
  if (!file.startsWith(LP) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  res.end(fs.readFileSync(file));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const candidates = ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', 'google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'];
const chrome = candidates.find(candidate => candidate.includes('/') ? fs.existsSync(candidate) : spawnSync('which', [candidate]).status === 0);
if (!chrome) { server.close(); console.error('✗ headless Chrome が見つかりません'); process.exit(1); }
const dom = await new Promise(resolve => {
  const child = spawn(chrome, ['--headless=new', '--disable-gpu', '--no-sandbox', '--window-size=1440,1200', '--virtual-time-budget=30000', '--dump-dom', `${base}${PROBE_PATH}`], { stdio: ['ignore', 'pipe', 'ignore'] });
  let out = ''; child.stdout.on('data', data => { out += data; }); child.on('close', () => resolve(out));
});
server.close();
const match = dom.match(/<title>RES:([^<]*)<\/title>/);
if (!match) { console.error('✗ 計測できませんでした'); process.exit(1); }
const result = JSON.parse(match[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
const failures = [];
if (unknownPlaces.length) failures.push(`regionGroups に無い県: ${unknownPlaces.join(', ')}`);
if (JSON.stringify(result.regionLabels?.sort()) !== JSON.stringify(expectedRegionLabels) || result.loosePins !== 0) failures.push(`全国の地方の丸: ${JSON.stringify([result.regionLabels, result.loosePins])} / 期待 ${JSON.stringify(expectedRegionLabels)}`);
if (JSON.stringify(result.kantoLabels?.sort()) !== JSON.stringify(expectedKantoLabels) || result.kantoUrl !== '?area=KANTO') failures.push(`KANTO の県の丸: ${JSON.stringify([result.kantoLabels, result.kantoUrl])}`);
if (result.overlaps?.length) failures.push(`地図の札の重なり: ${result.overlaps.join(' / ')}`);
if (JSON.stringify(result.tokyoLabels?.sort()) !== JSON.stringify(expectedTokyoLabels) || result.tokyoLoose !== expectedTokyoLoose) failures.push(`TOKYO のエリアの丸: ${JSON.stringify([result.tokyoLabels, result.tokyoLoose])} / 期待 ${JSON.stringify([expectedTokyoLabels, expectedTokyoLoose])}`);
if (result.subareaPins !== expectedShibuyaPins || result.cityLabelsAfter !== 0 || result.subareaUrl !== '?area=TOKYO&subarea=shibuya' || !(result.pinGap > 15)) failures.push(`エリアの選択後のピン: ${JSON.stringify([result.subareaPins, result.cityLabelsAfter, result.subareaUrl, result.pinGap])}`);
if (result.blockedPins?.length !== 0) failures.push(`押せない会場のピン: ${JSON.stringify(result.blockedPins)}`);
if (JSON.stringify(result.steps) !== JSON.stringify(['← TOKYO ?area=TOKYO', '← KANTO ?area=KANTO', '← ALL JAPAN '])) failures.push(`1つ前に戻る: ${JSON.stringify(result.steps)}`);
if (!result.placeHidden) failures.push('PC で地図の上の場所ボタンが出ている（スマホだけ）');
if (result.placeUrl !== '?area=TOKYO&subarea=shibuya' || result.placePressed !== 'SHIBUYA ' + expectedShibuyaPins) failures.push(`地図の上の場所ボタン: ${JSON.stringify([result.placeUrl, result.placePressed])}`);
if (!result.reset?.before || !result.reset.shown || !result.reset.after || result.reset.pins !== expectedPins || result.reset.labels !== expectedRegionLabels.length || result.reset.url) failures.push(`地図の「全国へ戻る」ボタン: ${JSON.stringify(result.reset)}`);
if (result.errors.length) failures.push(result.errors.join(' / '));
if (!result.ready || result.status !== 'ready') failures.push(`Leaflet map status=${result.status}`);
if (result.pins !== expectedPins) failures.push(`座標ピン ${result.pins}件（期待 ${expectedPins}件）`);
if (!result.filteredPins || result.filteredPins !== expectedBarPins) failures.push(`Bar filter pins=${result.filteredPins}`);
if (!result.attribution) failures.push('出典表示の矩形を取得できません');
if (!result.fullMapHitTests || !result.fullMapHitTests.center || !result.fullMapHitTests.top || !result.fullMapHitTests.bottom) failures.push('Open full map の中心・上下44px当たり判定がリンクではない');
if (!result.attributionCenterHit) failures.push('出典表示の中心が出典表示ではない');
if (result.attribution && (!Number.isFinite(result.attribution.fontSize) || result.attribution.fontSize < 10)) failures.push(`出典表示 font-size=${result.attribution.fontSize}px（10px未満または計測不能）`);
if (result.attribution) {
  result.lowerLabels.forEach((label) => {
    if (label.bottom > result.attribution.top) failures.push(`${label.id || '.maplbl'} bottom=${label.bottom}px > attribution top=${result.attribution.top}px`);
  });
}
if (failures.length) { console.log('VENUES地図に問題があります:'); failures.forEach(f => console.log('  ✗ ' + f)); process.exit(1); }
console.log(`  ✅ Leaflet map ready / coordinate pins ${result.pins}件`);
console.log(`  ✅ Bar filter pins ${result.filteredPins}件`);
console.log(`  ✅ attribution top=${result.attribution.top}px bottom=${result.attribution.bottom}px height=${result.attribution.height}px font-size=${result.attribution.fontSize}px`);
result.lowerLabels.forEach((label) => console.log(`  ✅ ${label.id || '.maplbl'} top=${label.top}px bottom=${label.bottom}px <= attribution top=${result.attribution.top}px`));

if (typeof WebSocket === 'undefined') {
  console.log(`  ⚠ モバイル地図の検査は省略（Node ${process.versions.node} に WebSocket が無い。ローカルの preflight（Node 22+）で実行される）`);
} else {
  // Chrome does not reproduce Safari's zero-height grid/aspect-ratio bug, so the
  // mobile guard checks both the expected geometry and the Safari-specific
  // computed align-self fix. The safe-area check uses the same CDP override as
  // the header guard and fails when the method is unavailable.
  const freePort = () => new Promise((resolve, reject) => {
  const probe = createServer();
  probe.once('error', reject);
  probe.listen(0, '127.0.0.1', () => { const port = probe.address().port; probe.close(() => resolve(port)); });
  });
  const mobilePort = await freePort();
  const debugPort = await freePort();
  const mobileChrome = spawn(chrome, ['--headless=new', '--no-sandbox', '--disable-gpu', '--no-first-run', '--disable-extensions', `--remote-debugging-port=${debugPort}`, 'about:blank'], { stdio: 'ignore' });
  let mobileWs;
  let cdpId = 0;
  const cdp = (method, params = {}) => {
  const id = ++cdpId;
  mobileWs.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => {
    const onMessage = (event) => {
      const message = JSON.parse(event.data);
      if (message.id !== id) return;
      mobileWs.removeEventListener('message', onMessage);
      if (message.error) reject(new Error(JSON.stringify(message.error)));
      else resolve(message.result);
    };
    mobileWs.addEventListener('message', onMessage);
  });
  };
  const mobileServer = http.createServer((req, res) => {
  const requestPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const file = path.join(LP, requestPath);
  if (!file.startsWith(LP) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  res.end(fs.readFileSync(file));
  });
  await new Promise(resolve => mobileServer.listen(mobilePort, '127.0.0.1', resolve));
  try {
  let target;
  for (let i = 0; i < 300 && !target; i++) {
    await delay(100);
    try { target = (await (await fetch(`http://127.0.0.1:${debugPort}/json`)).json()).find(t => t.type === 'page'); } catch {}
  }
  if (!target) throw new Error('Chrome DevTools のページに接続できません');
  mobileWs = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { mobileWs.addEventListener('open', resolve); mobileWs.addEventListener('error', reject); });
  await cdp('Page.enable');
  await cdp('Runtime.enable');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 402, height: 874, deviceScaleFactor: 2, mobile: true });
  try {
    await cdp('Emulation.setSafeAreaInsetsOverride', { insets: { top: 62, bottom: 34, left: 0, right: 0 } });
  } catch (error) {
    throw new Error(`setSafeAreaInsetsOverride が利用できません: ${error.message}`);
  }
  await cdp('Page.navigate', { url: `http://127.0.0.1:${mobilePort}/venues.html?area=TOKYO` });
  const clickAndMeasure = await cdp('Runtime.evaluate', { returnByValue: true, awaitPromise: true, expression: `(async () => {
    const wait = async (read, ok, timeout = 12000) => { const deadline = Date.now() + timeout; let value = read(); while (!ok(value) && Date.now() < deadline) { await new Promise(r => setTimeout(r, 100)); value = read(); } return value; };
    const ready = await wait(() => ({ complete: document.readyState === 'complete', button: document.querySelector('[data-venues-map-toggle]') }), value => value.complete && value.button);
    if (!ready.complete) throw new Error('document が complete になりません');
    if (!ready.button) throw new Error('MAP toggle が見つかりません');
    const button = ready.button;
    button.click();
    let expanded = await wait(() => button.getAttribute('aria-expanded'), value => value === 'true');
    if (expanded !== 'true') {
      button.click();
      expanded = await wait(() => button.getAttribute('aria-expanded'), value => value === 'true');
    }
    const map = await wait(() => document.querySelector('#venue-map'), el => el && !el.hidden && el.dataset.mapStatus === 'ready');
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const rect = map.getBoundingClientRect();
    const filters = document.querySelector('.venues-filters').getBoundingClientRect();
    const readPins = () => map.querySelectorAll('.club-pin, .bar-pin').length + [...map.querySelectorAll('.venue-bubble-dot')].reduce((sum, el) => sum + Number(el.textContent), 0);
    const tokyoPins = await wait(readPins, count => count === ${expectedTokyoPins});
    if (!document.getElementById('venue-places').offsetHeight) throw new Error('スマホで地図の上の場所ボタンが出ていない');
    const reset = document.getElementById('venue-map-reset');
    const resetRect = reset.getBoundingClientRect();
    const resetHit = document.elementFromPoint(resetRect.left + resetRect.width / 2, resetRect.top + resetRect.height / 2)?.closest('button') === reset;
    reset.click();
    reset.click();
    const restoredPins = await wait(() => [...map.querySelectorAll('.venue-bubble .venue-bubble-count, .venue-map-okinawa:not([hidden]) .venue-bubble-count')].reduce((sum, el) => sum + Number(el.textContent), 0), count => count === ${expectedPins});
    const boxes = [...map.querySelectorAll('.venue-bubble-label, .venue-map-okinawa, .maplbl:not([hidden])')].map(el => ({ text: el.textContent.trim(), rect: el.getBoundingClientRect() }));
    const frame = map.getBoundingClientRect();
    const mobileOverlaps = boxes.flatMap((a, i) => boxes.slice(i + 1).filter(b =>
      Math.min(a.rect.right, b.rect.right) - Math.max(a.rect.left, b.rect.left) > 1
      && Math.min(a.rect.bottom, b.rect.bottom) - Math.max(a.rect.top, b.rect.top) > 1).map(b => a.text + ' × ' + b.text))
      .concat(boxes.filter(({ rect }) => rect.left < frame.left || rect.right > frame.right || rect.top < frame.top || rect.bottom > frame.bottom).map(({ text }) => '枠の外 ' + text));
    return { map: { top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height }, filters: { bottom: filters.bottom }, alignSelf: getComputedStyle(map).alignSelf, expanded, tokyoPins, restoredPins, mobileOverlaps, resetHit };
  })()` });
  if (clickAndMeasure.exceptionDetails) throw new Error(`モバイル計測で例外: ${clickAndMeasure.exceptionDetails.exception?.description || clickAndMeasure.exceptionDetails.text}`);
  const mobileResult = clickAndMeasure.result?.value;
  const mobileFailures = [];
  if (!mobileResult) mobileFailures.push('モバイル計測結果を取得できません');
  else {
    const expectedHeight = mobileResult.map.width;
    if (Math.abs(mobileResult.map.height - expectedHeight) > 2) mobileFailures.push(`モバイル地図 height=${mobileResult.map.height}px（期待 ${expectedHeight}px ±2）`);
    if (mobileResult.alignSelf !== 'start') mobileFailures.push(`モバイル地図 align-self=${mobileResult.alignSelf}（期待 start）`);
    if (mobileResult.map.top + 1 < mobileResult.filters.bottom) mobileFailures.push(`モバイル地図 top=${mobileResult.map.top}px < filter bottom=${mobileResult.filters.bottom}px`);
    if (!mobileResult.resetHit) mobileFailures.push('スマホの地図の「全国へ戻る」ボタンが押せない');
    if (mobileResult.mobileOverlaps.length) mobileFailures.push(`スマホの地図の札の重なり: ${mobileResult.mobileOverlaps.join(' / ')}`);
    if (mobileResult.expanded !== 'true') mobileFailures.push(`MAP aria-expanded=${mobileResult.expanded}`);
    if (mobileResult.tokyoPins !== expectedTokyoPins || mobileResult.restoredPins !== expectedPins) mobileFailures.push(`都市指定と解除後のピン数: ${mobileResult.tokyoPins} → ${mobileResult.restoredPins}（期待 ${expectedTokyoPins} → ${expectedPins}）`);
  }
  if (mobileFailures.length) { console.log('VENUESモバイル地図に問題があります:'); mobileFailures.forEach(f => console.log('  ✗ ' + f)); process.exitCode = 1; }
  else {
    console.log(`  ✅ mobile MAP tap / map ${mobileResult.map.width}px × ${mobileResult.map.height}px / align-self=${mobileResult.alignSelf}`);
    console.log(`  ✅ Tokyo filter pins ${mobileResult.tokyoPins}件 / 解除後 ${mobileResult.restoredPins}件`);
    console.log(`  ✅ safe-area top=${mobileResult.map.top}px >= filters bottom=${mobileResult.filters.bottom}px`);
  }
  } finally {
    mobileWs?.close();
    mobileChrome.kill('SIGTERM');
    mobileServer.close();
  }
}
