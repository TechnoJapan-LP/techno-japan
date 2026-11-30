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

console.log('✅ Cloudflare worker routing');
