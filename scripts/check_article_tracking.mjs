#!/usr/bin/env node
/* 記事の行動計測とリンク遷移を実ブラウザで確認する。 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

import assert from 'node:assert/strict';

const chromeCandidates = [
  process.env.CHROME,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  'google-chrome',
  'google-chrome-stable',
  'chromium',
  'chromium-browser',
].filter(Boolean);
const chrome = chromeCandidates.find((candidate) => (
  candidate.includes('/')
    ? fs.existsSync(candidate)
    : spawnSync('which', [candidate]).status === 0
));

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}

function cdp(ws, method, params = {}) {
  const id = ++cdp.nextId;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => {
    const onMessage = (event) => {
      const message = JSON.parse(event.data);
      if (message.id !== id) return;
      ws.removeEventListener('message', onMessage);
      if (message.error) reject(new Error(JSON.stringify(message.error)));
      else resolve(message.result);
    };
    ws.addEventListener('message', onMessage);
  });
}
cdp.nextId = 0;

async function evaluate(ws, expression) {
  const result = await cdp(ws, 'Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
    userGesture: true,
  });
  if (result.exceptionDetails) {
    const detail = result.exceptionDetails.exception?.description
      || result.exceptionDetails.text
      || 'ブラウザ内の評価に失敗しました';
    throw new Error(String(detail).split('\n')[0]);
  }
  return result.result?.value;
}

async function waitFor(ws, expression, timeout = 10000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await evaluate(ws, expression)) return true;
    await delay(100);
  }
  return false;
}

async function stopProcess(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;

  child.kill('SIGTERM');
  const exited = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), 2000);
    child.once('close', () => {
      clearTimeout(timer);
      resolve(true);
    });
  });
  if (!exited && child.exitCode === null && child.signalCode === null) {
    child.kill('SIGKILL');
    await new Promise((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) {
        resolve();
        return;
      }
      child.once('close', resolve);
    });
  }
}

function removeProfileDir(dir) {
  try {
    fs.rmSync(dir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 200,
    });
  } catch (error) {
    console.warn(`⚠️ 一時プロフィールの削除に失敗しました（検査結果には影響しません）: ${error.message}`);
  }
}

assert.ok(chrome, 'Chrome/Chromium が見つかりません');
const groups = [
  ['inline_story', 'article-inline-story', ''],
  ['read_next', 'article-related-stories', 'article-story-card'],
  ['article_festival', 'related-festivals', 'related-card'],
  ['article_entity', '', 'article-entity-card'],
];
const longUrl = '/target?' + 'x'.repeat(110);
const server = http.createServer((req, res) => {
  if (req.url === '/common.js') {
    res.setHeader('Content-Type', 'text/javascript');
    return res.end(fs.readFileSync(new URL('../LP/common.js', import.meta.url)));
  }
  if (req.url.startsWith('/target')) return res.end('destination');
  const mode = req.url.slice(1);
  const root = mode === 'festival' ? 'festival-detail-page' : 'article-detail';
  const sections = groups.map(([event, section, card]) =>
    `<section class="${section}" id="${event}">
      <a class="${card}" href="#first">first</a>
      <a class="${card}" href="${longUrl}" target="_blank"><span>second</span></a>
    </section>`).join('');
  res.setHeader('Content-Type', 'text/html;charset=utf-8');
  res.end(`<!doctype html><html lang="${mode === 'en' ? 'en' : 'ja'}">
    <style>section{height:1400px}body{margin:0}</style>
    <script>
      window.calls = [];
      ${mode === 'blocked' ? '' : 'window.gtag = (_, name, params) => calls.push({name, params});'}
    </script><script src="/common.js" defer></script>
    <main class="${root}" style="padding-top:1000px">${sections}</main>`);
});

const debugPort = await freePort();
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'tj-article-tracking-'));
const browser = spawn(chrome, [
  '--headless=new', '--no-sandbox', '--disable-gpu', '--no-first-run',
  `--user-data-dir=${profile}`, `--remote-debugging-port=${debugPort}`, 'about:blank',
], { stdio: 'ignore' });
const targets = async () => (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
let ws;
try {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  let page;
  for (let i = 0; i < 60 && !page; i++) {
    await delay(100);
    try { page = (await targets()).find((target) => target.type === 'page'); } catch {}
  }
  assert.ok(page, 'Chrome DevTools のページに接続できません');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve);
    ws.addEventListener('error', reject);
  });
  await cdp(ws, 'Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });

  for (const mode of ['ja', 'en', 'blocked', 'festival']) {
    await cdp(ws, 'Page.navigate', { url: `${base}/${mode}` });
    assert.ok(await waitFor(ws, `location.pathname === '/${mode}' && document.readyState === 'complete' && !!window.tjTrack`));
    const expected = [];
    const tracked = mode === 'ja' || mode === 'en';
    for (const [index, [event]] of groups.entries()) {
      const section = `document.getElementById('${event}')`;
      if (index < 2) {
        // rootMargin の内外を往復して、到達前と再到達時の件数も見る。
        for (const [step, top] of [700, 300, 700, 300].entries()) {
          await evaluate(ws, `scrollTo(0, ${section}.offsetTop - ${top})`);
          await delay(180);
          const views = await evaluate(ws, `calls.filter(call => call.name === '${event}_view').length`);
          assert.equal(views, tracked && step > 0 ? 1 : 0);
        }
        if (tracked) expected.push({ name: `${event}_view`, params: { page_lang: mode } });
      }
      const [uncancelled, hash] = await evaluate(ws, `(() => {
        const link = ${section}.querySelector('a');
        const event = new MouseEvent('click', { bubbles: true, cancelable: true });
        return [link.dispatchEvent(event), location.hash];
      })()`);
      assert.ok(uncancelled);
      assert.equal(hash, '#first');
      if (tracked) expected.push({ name: `${event}_click`, params: {
        link_url: '#first', link_position: 1, page_lang: mode,
      } });
      const before = new Set((await targets()).map(({ id }) => id));
      await evaluate(ws, `${section}.querySelector('a[target] span').click()`);
      let opened;
      for (let i = 0; i < 30 && !opened; i++) {
        await delay(50);
        opened = (await targets()).find(({ id, url }) => !before.has(id) && url === `${base}${longUrl}`);
      }
      assert.ok(opened, `${mode}/${event}: 新しいタブでリンクが開きません`);
      await cdp(ws, 'Target.closeTarget', { targetId: opened.id });
      if (tracked) expected.push({ name: `${event}_click`, params: {
        link_url: longUrl.slice(0, 100), link_position: 2, page_lang: mode,
      } });
    }
    const events = await evaluate(ws, 'calls.filter(({name}) => /^(inline_story|read_next|article_|festival_link_click)/.test(name))');
    if (mode === 'festival') {
      assert.ok(events.some(({ name }) => name === 'festival_link_click'));
      assert.ok(events.every(({ name }) => name === 'festival_link_click'));
    } else {
      assert.deepEqual(events, expected, mode);
    }
  }
  console.log('✅ 記事の6イベント、日英、リンク遷移、gtag 無し、フェス詳細での分離を実ブラウザで確認');
} finally {
  ws?.close();
  server.close();
  await stopProcess(browser);
  removeProfileDir(profile);
}
