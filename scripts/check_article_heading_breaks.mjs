#!/usr/bin/env node
/* 記事見出し（タイトル・副題・h2・h3）のモバイル折り返しを全記事・3幅で検査する。 */
import { removeProfile } from './lib/remove-profile.mjs';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const LP = path.join(ROOT, 'LP');
const articleFiles = fs.readdirSync(path.join(LP, 'articles')).filter((file) => file.endsWith('.html')).sort();
const chromeCandidates = [process.env.CHROME, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', 'google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'].filter(Boolean);
const chrome = chromeCandidates.find((candidate) => candidate.includes('/') ? fs.existsSync(candidate) : spawnSync('which', [candidate]).status === 0);
if (!chrome) throw new Error('Chrome/Chromium が見つかりません');

const MIME = { '.html': 'text/html;charset=utf-8', '.js': 'text/javascript;charset=utf-8', '.css': 'text/css;charset=utf-8', '.json': 'application/json' };
const server = http.createServer((request, response) => {
  const url = new URL(request.url, "http://check.local");
  const relative = decodeURIComponent(url.pathname).replace(/^\/+/, '');
  const file = path.join(LP, relative);
  if (!file.startsWith(`${LP}${path.sep}`) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    response.writeHead(404); response.end(); return;
  }
  response.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  if (url.searchParams.has('heading-probe') && relative.endsWith('/transcendence-2025-report.html')) {
    const html = fs.readFileSync(file, 'utf8').replace(/<div class="article-body"[^>]*>/,
      '$&<div style="height:900px" aria-hidden="true"></div><h3 data-hl="2">Heading level probe</h3>');
    response.end(html);
  } else response.end(fs.readFileSync(file));
});
function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => { const port = probe.address().port; probe.close(() => resolve(port)); });
  });
}

let browser;
let ws;
let profileDir;
let cdpId = 0;
function cdp(method, params = {}, timeoutMs = 20000) {
  const id = ++cdpId;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.removeEventListener('message', onMessage);
      reject(new Error(`CDP timeout: ${method}`));
    }, timeoutMs);
    const onMessage = (event) => {
      let message;
      try { message = JSON.parse(event.data); } catch (error) {
        clearTimeout(timer); ws.removeEventListener('message', onMessage); reject(error); return;
      }
      if (message.id !== id) return;
      clearTimeout(timer); ws.removeEventListener('message', onMessage);
      if (message.error) reject(new Error(JSON.stringify(message.error))); else resolve(message.result);
    };
    ws.addEventListener('message', onMessage);
    ws.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression, timeoutMs = 20000) {
  const result = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, timeoutMs);
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || 'ブラウザ評価に失敗');
  return result.result?.value;
}
async function waitFor(expression) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    try {
      if (await evaluate(expression, 5000)) return true;
    } catch {
      // ページ遷移中の Execution context destroyed 等は次の試行で回復し得る。
    }
    await delay(100);
  }
  return false;
}
async function stopProcess(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  child.kill('SIGTERM'); await delay(300);
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
}

const katakana = /^[\u30a0-\u30ff]$/;
const badHead = /^[、。，．！？）」』ーぁぃぅぇぉっゃゅょァィゥェォッャュョ]/;
const onlyPunctuation = /^[、。，．！？）」』ー]+$/;
const clausePunctuation = /[、，。！？]/;
const lineEndingPunctuation = /[、，。！？）」』）]$/;

function danglingClause(lines) {
  return lines.slice(0, -1).some((line) => {
    return clausePunctuation.test(line.slice(0, -1)) && !lineEndingPunctuation.test(line);
  });
}

try {
  const port = await freePort();
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  const debugPort = await freePort();
  profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tj-article-heading-'));
  browser = spawn(chrome, ['--headless=new', '--no-sandbox', '--no-first-run', '--disable-extensions', `--user-data-dir=${profileDir}`, `--remote-debugging-port=${debugPort}`, 'about:blank'], { stdio: 'ignore' });
  let target;
  for (let attempt = 0; attempt < 300 && !target; attempt += 1) {
    await delay(100);
    try { target = (await (await fetch(`http://127.0.0.1:${debugPort}/json`)).json()).find((item) => item.type === 'page'); } catch { /* 起動待ち */ }
  }
  if (!target) throw new Error('Chrome DevTools のページに接続できません');
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve); ws.addEventListener('error', reject); });
  await cdp('Page.enable'); await cdp('Runtime.enable');
  const failures = [];
  for (const width of [360, 390, 430]) {
    await cdp('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 3, mobile: true });
    for (const file of articleFiles) {
      process.stderr.write(`heading_breaks: ${width}px ${file}\n`);
      const url = `http://127.0.0.1:${port}/articles/${file}`;
      await cdp('Page.navigate', { url });
      let loaded = await waitFor('document.readyState === "complete" && document.fonts.status === "loaded" && !!document.querySelector(".article-body")');
      if (!loaded) {
        await cdp('Page.navigate', { url });
        loaded = await waitFor('document.readyState === "complete" && document.fonts.status === "loaded" && !!document.querySelector(".article-body")');
      }
      if (!loaded) {
        failures.push(`${file} ${width}px: 読み込み待ちがタイムアウト`); continue;
      }
      const headings = await evaluate(`(() => {
        const japanese = /[\\u3400-\\u4dbf\\u4e00-\\u9fff\\u3040-\\u309f\\u30a0-\\u30ff]/;
        const readLines = (heading) => {
          const lineThreshold = parseFloat(getComputedStyle(heading).fontSize) / 2;
          const walker = document.createTreeWalker(heading, NodeFilter.SHOW_TEXT);
          const chars = [];
          let node;
          while ((node = walker.nextNode())) {
            for (let i = 0; i < node.textContent.length; i += 1) {
              const range = document.createRange(); range.setStart(node, i); range.setEnd(node, i + 1);
              const rect = range.getBoundingClientRect();
              if (rect.width || rect.height) chars.push({ char: node.textContent[i], top: Math.round(rect.top * 10) / 10 });
            }
          }
          const lines = [];
          for (const item of chars) {
            let line = lines.find((candidate) => Math.abs(candidate.top - item.top) < lineThreshold);
            if (!line) { line = { top: item.top, text: '' }; lines.push(line); }
            line.text += item.char;
          }
          lines.sort((a, b) => a.top - b.top);
          return lines.map((line) => line.text);
        };
        return [...document.querySelectorAll('.article-detail h1 .article-title-short, .article-detail h1 .article-title-sub, .article-body h2, .article-body h3')].map((heading) => ({
          text: heading.textContent.trim(), lines: readLines(heading),
        })).filter((heading) => japanese.test(heading.text));
      })()`);
      for (const heading of headings) {
        const badLines = heading.lines.filter((line) => onlyPunctuation.test(line) || badHead.test(line));
        const brokenKatakana = heading.lines.slice(0, -1).some((line, index) => {
          const next = heading.lines[index + 1];
          const last = [...line].at(-1); const first = [...next].at(0);
          return katakana.test(last || '') && katakana.test(first || '') && last !== '・' && first !== '・';
        });
        if (badLines.length || brokenKatakana || danglingClause(heading.lines)) {
          const reason = danglingClause(heading.lines) ? '句読点の後で次のまとまりを始めて途中で折っている' : '';
          failures.push(`${file} ${width}px: ${heading.text} ${reason} / lines=${JSON.stringify(heading.lines)}`);
        }
      }
    }
  }
  for (const prefix of ['', '/en']) {
    const url = `http://127.0.0.1:${port}${prefix}/articles/transcendence-2025-report.html?heading-probe`;
    for (const mode of ['normal', 'reduced', 'no-js']) {
      await cdp('Emulation.setScriptExecutionDisabled', { value: mode === 'no-js' });
      await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: mode === 'reduced' ? 'reduce' : 'no-preference' }] });
      await cdp('Page.navigate', { url: `${url}=${mode}` });
      if (!await waitFor(`document.readyState === 'complete' && location.search.endsWith('${mode}')`)) {
        failures.push(`${url} ${mode}: 読み込めない`);
        continue;
      }
      const headings = ['.article-body h2:not([data-hl])', '.article-body h3[data-hl="2"]'];
      for (const selector of headings) {
        const query = `document.querySelector(${JSON.stringify(selector)})`;
        const scale = `(element) => {
          const transform = getComputedStyle(element, '::after').transform;
          return transform === 'none' ? 1 : new DOMMatrixReadOnly(transform).a;
        }`;
        if (mode === 'normal') {
          if (selector !== headings[0]) {
            await cdp('Page.navigate', { url: `${url}=second` });
            await waitFor(`document.readyState === 'complete' && location.search.endsWith('second') && ${query}.classList.contains('fx-reveal')`);
          }

          const hidden = await waitFor(`(${scale})(${query}) === 0`);
          await evaluate(`${query}.scrollIntoView({block: 'center', behavior: 'instant'})`);
          if (!hidden || !await waitFor(`(${scale})(${query}) === 1`)) failures.push(`${url} ${selector}: スクロールで赤い線が左から伸びない`);
        }
        const measured = await evaluate(`(() => {
          const heading = ${query};
          if (!heading) return null;
          const line = getComputedStyle(heading, '::after');
          const body = heading.closest('.article-body');
          const probe = document.createElement('span');
          probe.style.setProperty('color', 'var(--accent)', 'important');
          body.append(probe);
          const accent = getComputedStyle(probe).color;
          probe.remove();
          return {
            border: getComputedStyle(heading).borderTopWidth, content: line.content, height: line.height,
            bottom: line.bottom, width: parseFloat(line.width), bodyWidth: body.clientWidth,
            color: line.backgroundColor, accent, scale: (${scale})(heading),
          };
        })()`);
        if (!measured || measured.border !== '0px' || measured.content !== '""' || measured.height !== '2px' ||
            measured.bottom !== '0px' || Math.abs(measured.width - measured.bodyWidth) > 1 ||
            measured.color !== measured.accent || measured.scale !== 1) {
          failures.push(`${url} ${mode} ${selector}: 赤い下線 ${JSON.stringify(measured)}`);
        }
      }
    }
  }
  await cdp('Emulation.setScriptExecutionDisabled', { value: false });
  if (failures.length) throw new Error(failures.join('\n'));
  console.log(`  ✅ 記事見出し（タイトル・副題・h2・h3）の折り返し: ${articleFiles.length}記事 × 360/390/430px、日英の赤い下線: 通常・動きを減らす・JSなし`);
} finally {
  if (ws) ws.close();
  await stopProcess(browser);
  if (server.listening) await new Promise((resolve) => server.close(resolve));
  if (profileDir) await removeProfile(profileDir);
}
