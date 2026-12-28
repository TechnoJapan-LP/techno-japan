import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { festivalHealth } from './db/festival_health.mjs';

const now = () => new Date('2026-04-01T15:00:00Z'); // JST 4/2。90日前は 1/2。
const host = 'https://links.test';
const upcoming = (name, path = null, source_url = null) => ({
  festival_id: name, name, official_url: path?.startsWith('/') ? host + path : path,
  next_edition: { date_start: '2026-05-02', date_end: null, event_status: 'scheduled', source_url },
  last_edition: null,
});
const past = (name, date_start, event_status = 'unknown', date_end = null) => ({
  festival_id: name, name, official_url: null, next_edition: null,
  last_edition: { date_start, date_end, event_status, source_url: null },
});
const unsafe = '<img> [link] `x` |\n::set-output';
const data = {
  upcoming: [
    upcoming(unsafe, '/gone?a=[b]&x=1', host + '/gone?a=[b]&x=1'),
    upcoming('Shared URL', '/gone?a=[b]&x=1#section'),
    upcoming('404', '/missing'), upcoming('DNS', '/dns'),
    ...[400, 403, 429, 503].map(code => upcoming('status-' + code, '/' + code)),
    upcoming('Timeout', '/timeout'), upcoming('Certificate', '/certificate'), upcoming('Connection', '/connection'),
    upcoming('Recovered', '/recover'), upcoming('Redirect', '/move'),
    upcoming('WWW redirect', '/www'), upcoming('Subdomain redirect', '/sub'),
    upcoming('Parent redirect', 'https://sub.links.test/parent'),
    upcoming('Instagram', 'https://www.instagram.com/test'),
    upcoming('Facebook', 'https://m.facebook.com/test'),
    upcoming('Wrong protocol', 'javascript:alert(1)'),
    ...Array.from({ length: 81 }, (_, index) => upcoming('No URL ' + index)),
    upcoming('Last page', '/last-page'),
    ...Array.from({ length: 10 }, (_, index) => upcoming('Parallel ' + index, `https://host${index}.test/ok`)),
  ],
  past: [
    past('At 90 days', '2026-01-02'),
    past('91 days ago', '2026-01-01'),
    past('Today', '2026-04-02'), past('Future', '2026-04-03'),
    past('Newest', '2025-12-31', 'scheduled', '2026-04-01'),
    ...['held', 'cancelled', 'postponed'].map(status => past('settled-' + status, '2026-03-31', status)),
    ...Array.from({ length: 92 }, (_, index) => past('No date ' + index, null)),
    past('Past page 2', '2026-02-01'),
  ],
};

const hits = new Map();
const requests = [];
const active = new Set();
let maxActive = 0;
let hostOverlap = false;
let retries = 0;
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/api/festivals') {
    const { status, page } = Object.fromEntries(url.searchParams);
    if (url.searchParams.get('limit') !== '100') return res.writeHead(400).end();
    requests.push([status, Number(page)]);
    const items = data[status];
    return res.end(JSON.stringify({
      items: items.slice((page - 1) * 100, page * 100), total: items.length,
      pages: Math.ceil(items.length / 100), page: Number(page), limit: 100,
    }));
  }
  await delay(15);
  const path = url.pathname;
  const destinations = {
    '/move': 'https://other.test/ok?x=1&y=2',
    '/www': 'https://www.links.test/ok',
    '/sub': 'https://sub.links.test/ok',
    '/parent': 'https://links.test/ok',
  };
  if (destinations[path]) return res.writeHead(302, { Location: destinations[path] }).end();
  const status = { '/gone': 410, '/missing': 404, '/recover': Number(req.headers['x-attempt']) === 1 ? 503 : 200 }[path]
    ?? (/^\/\d+$/.test(path) ? Number(path.slice(1)) : 200);
  res.writeHead(status).end();
});

const cli = fileURLToPath(new URL('./db/festival_health.mjs', import.meta.url));
function runCli(base, ...args) {
  const child = spawn(process.execPath, [cli, '--base', base, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  return once(child, 'close').then(([code]) => ({ code, stdout }));
}

server.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${server.address().port}`;
async function fetcher(url, options) {
  if (url.origin === base) return fetch(url, options);
  assert.equal(options.method, 'GET');
  assert.equal(options.redirect, 'manual');
  assert.equal(options.headers['User-Agent'], 'Mozilla/5.0 (compatible; LinkCheck/1.0)');
  if (active.has(url.hostname)) hostOverlap = true;
  active.add(url.hostname);
  maxActive = Math.max(maxActive, active.size);
  const count = (hits.get(url.href) ?? 0) + 1;
  hits.set(url.href, count);
  try {
    if (url.pathname === '/dns') throw new TypeError('fetch failed', { cause: { code: 'ENOTFOUND' } });
    if (url.pathname === '/timeout') throw new DOMException('Timeout', 'TimeoutError');
    if (url.pathname === '/certificate') throw new TypeError('fetch failed', { cause: { code: 'CERT_HAS_EXPIRED' } });
    if (url.pathname === '/connection') throw new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } });
    const response = await fetch(base + url.pathname + url.search, {
      ...options, headers: { ...options.headers, 'x-attempt': count },
    });
    return {
      status: response.status, headers: response.headers,
      body: { cancel: () => response.body.cancel() },
    };
  } finally {
    active.delete(url.hostname);
  }
}

try {
  const report = await festivalHealth({
    base, fetcher, now,
    pause: async ms => { assert.ok(ms > 0); retries++; },
  });
  assert.deepEqual(requests.sort(), [['past', 1], ['past', 2], ['upcoming', 1], ['upcoming', 2]]);
  assert.match(report.split('\n')[0], /SNS対象外 2件 .*リンク切れ 3件 .*機械では確認できず 7件 .*別のサイトへ転送 1件 .*終了後の結果が未確認 3件 .*90日より前の未確認 1件/);
  assert.equal(maxActive, 8);
  assert.equal(hostOverlap, false);
  assert.equal(retries, 11);
  assert.equal(hits.get(host + '/gone?a=[b]&x=1'), 2);
  assert.equal(hits.get(host + '/recover'), 2);
  assert.equal(hits.get(host + '/last-page'), 1);
  assert.equal(hits.get('https://other.test/ok?x=1&y=2'), 1);
  assert.ok(![...hits.keys()].some(url => /instagram|facebook/.test(url)));
  const [broken, uncertain, moved, pending] = report.split(/^## /m).slice(1);
  assert.match(broken, /&lt;|&#60;/);
  assert.match(broken, /&#91;link&#93; &#96;x&#96; &#124; &#58;&#58;set&#45;output、Shared URL/);
  assert.match(broken, /<https:\/\/links\.test\/gone\?a=\[b\]&#38;x=1>/);
  assert.doesNotMatch(report, /<img>|::set-output|Recovered|WWW redirect|Subdomain redirect|Parent redirect/);
  assert.match(broken, /HTTP 404[\s\S]*アドレスが見つかりません/);
  assert.match(uncertain, /HTTP 400[\s\S]*HTTP 403[\s\S]*HTTP 429[\s\S]*HTTP 503[\s\S]*時間内[\s\S]*接続できません/);
  assert.match(moved, /other\.test/);
  assert.match(pending, /Newest[\s\S]*Past page 2[\s\S]*At 90 days/);
  assert.doesNotMatch(pending, /91 days ago|Today|Future|settled/);

  // CLI はローカル API の応答だけで失敗・成功とファイル出力を確認する。
  const cliServer = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    assert.equal(url.pathname, '/api/festivals');
    if (mode === 'failed' && url.searchParams.get('status') === 'past') return res.writeHead(503).end();
    if (mode === 'malformed') return res.end('{}');
    const items = mode !== 'empty' && url.searchParams.get('status') === 'upcoming' ? [upcoming('Local only')] : [];
    res.end(JSON.stringify({ items, total: items.length, pages: items.length, page: 1, limit: 100 }));
  });
  let mode;
  const work = await mkdtemp(join(tmpdir(), 'festival-health-'));
  try {
    cliServer.listen(0, '127.0.0.1');
    await once(cliServer, 'listening');
    const cliBase = `http://127.0.0.1:${cliServer.address().port}`;
    for (mode of ['failed', 'malformed', 'empty']) assert.equal((await runCli(cliBase)).code, 1, mode);
    mode = 'success';
    const out = join(work, 'report.md');
    const result = await runCli(cliBase, '--out', out);
    assert.equal(result.code, 0);
    assert.equal(result.stdout, await readFile(out, 'utf8'));
    assert.equal([...result.stdout.matchAll(/^なし$/gm)].length, 4);
  } finally {
    cliServer.close();
    await rm(work, { recursive: true, force: true });
  }
  console.log('✅ 世界フェス検索の日次チェック（ページ取得・リンク・再試行・接続数・日付・Markdown・終了コード）');
} finally {
  server.close();
}
