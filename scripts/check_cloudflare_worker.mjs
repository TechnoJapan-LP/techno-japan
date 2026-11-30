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
      const body = assets.get(new URL(request.url).pathname);
      return body === undefined ? new Response('asset missing', { status: 404 }) : new Response(body);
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

console.log('✅ Cloudflare worker routing');
