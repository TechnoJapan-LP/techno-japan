#!/usr/bin/env node

import worker from '../cloudflare/worker.js';

const origin = 'https://techno-japan.media';
const assets = new Map([
  ['/index.html', 'INDEX'],
  ['/en/index.html', 'EN INDEX'],
  ['/festivals/rural.html', 'RURAL'],
  ['/404.html', 'NOT FOUND'],
]);

const env = {
  ASSETS: {
    async fetch(request) {
      const pathname = new URL(request.url).pathname;
      const body = assets.get(pathname);
      if (body === undefined) return new Response('asset missing', { status: 404 });
      if (request.headers.get('If-None-Match') === '"etag-x"') {
        return new Response(null, { status: 304, headers: { ETag: '"etag-x"' } });
      }
      return new Response(body, { headers: { ETag: '"etag-x"' } });
    },
  },
};

async function check(path, expectedStatus, expectedBody) {
  const response = await worker.fetch(new Request(`${origin}${path}`), env);
  const body = await response.text();
  if (response.status !== expectedStatus || body !== expectedBody) {
    throw new Error(`${path}: got ${response.status} ${JSON.stringify(body)}`);
  }
}

async function checkConditional(path, expectedStatus, expectedBody) {
  const response = await worker.fetch(
    new Request(`${origin}${path}`, { headers: { 'If-None-Match': '"etag-x"' } }),
    env,
  );
  const body = await response.text();
  if (response.status !== expectedStatus || body !== expectedBody) {
    throw new Error(`${path} (conditional): got ${response.status} ${JSON.stringify(body)}`);
  }
}

async function checkWorkerHeaders(path) {
  const response = await worker.fetch(new Request(`${origin}${path}`), env);
  for (const [name, expected] of [
    ['X-Content-Type-Options', 'nosniff'],
    ['Referrer-Policy', 'strict-origin-when-cross-origin'],
    ['Cache-Control', 'public, max-age=0, must-revalidate'],
  ]) {
    if (response.headers.get(name) !== expected) throw new Error(`${path}: ${name} header is incorrect`);
  }
}

async function checkRedirect(path, expectedLocationSuffix) {
  const response = await worker.fetch(new Request(`${origin}${path}`), env);
  const location = response.headers.get('Location') || '';
  if (response.status !== 301 || !location.endsWith(expectedLocationSuffix)) {
    throw new Error(`${path}: got ${response.status} Location=${JSON.stringify(location)}`);
  }
}

await check('/', 200, 'INDEX');
await check('/en/', 200, 'EN INDEX');
await check('/festivals/rural', 200, 'RURAL');
await checkRedirect('/en', '/en/');
await checkRedirect('/en?x=1', '/en/?x=1');
await check('/nope', 404, 'NOT FOUND');
await check('/nope.html', 404, 'NOT FOUND');
await checkConditional('/', 304, '');
await checkConditional('/festivals/rural', 304, '');
await checkConditional('/nope', 404, 'NOT FOUND');
await checkConditional('/en', 301, '');
await checkWorkerHeaders('/');
await checkWorkerHeaders('/nope');

// DB 設定前も API だけが JSON を返し、静的アセットへの問い合わせをしない。
let assetRequests = 0;
const noDb = { ASSETS: { async fetch(request) {
  assetRequests++;
  return env.ASSETS.fetch(request);
} } };
for (const [path, expected] of [['/api/festivals', 503], ['/api/missing', 404]]) {
  const response = await worker.fetch(new Request(origin + path), noDb);
  if (response.status !== expected || response.headers.get('X-Robots-Tag') !== 'noindex'
      || !response.headers.get('Content-Type')?.startsWith('application/json')) {
    throw new Error(`${path}: expected API JSON ${expected}`);
  }
}
if (assetRequests) throw new Error('API hit the asset binding');
const staticResponse = await worker.fetch(new Request(origin + '/festivals/rural'), {
  ...noDb,
  get DB() { throw new Error('Static routing accessed the DB binding'); },
});
if (await staticResponse.text() !== 'RURAL' || staticResponse.headers.has('X-Robots-Tag')) {
  throw new Error('API routing changed the static response');
}

console.log('✅ Cloudflare worker routing');
