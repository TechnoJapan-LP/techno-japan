#!/usr/bin/env node
/* 確認用URLの Worker が、本番のデータ・ドメイン・解析に触れない事を確かめる。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';

const root = new URL('../', import.meta.url);
const text = fs.readFileSync(new URL('cloudflare/preview/wrangler.jsonc', root), 'utf8');
const config = JSON.parse(text.replace(/^\s*\/\/.*$/gm, ''));
assert.equal(config.name, 'techno-japan-preview', '本番と同じ名前にしない');
// 足してよい項目だけを並べる。データベースやドメインなど、ほかの項目が増えたら止める。
assert.deepEqual(Object.keys(config).sort(),
  ['assets', 'compatibility_date', 'main', 'name', 'preview_urls', 'workers_dev'].sort(), '確認用に本番の設定を足さない');
assert.equal(config.assets.run_worker_first, true, '全ページで worker.js を先に通す');
const production = fs.readFileSync(new URL('wrangler.jsonc', root), 'utf8');
assert.match(production, /"name": "techno-japan",/);

const { default: worker } = await import(new URL('cloudflare/preview/worker.js', root));
const pages = new Map([
  ['/index.html', '<h1>top</h1>'], ['/articles/a.html', '<h1>a</h1>'], ['/404.html', '<h1>404</h1>'],
  ['/cms.html', 'CMS'], ['/cms.js', 'CMS'],
]);
const env = {
  ASSETS: { fetch: async (request) => {
    const body = pages.get(new URL(request.url).pathname);
    return new Response(body ?? '', { status: body ? 200 : 404, headers: { 'Content-Security-Policy': "default-src 'self'" } });
  } },
  get DB() { throw new Error('確認用から本番のデータベースに触れた'); },
};
const upstream = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => { upstream.push([String(input), init]); return new Response('{}', { status: 200 }); };
const get = (path, init) => worker.fetch(new Request(`https://pr-1.example.workers.dev${path}`, init), env, {});
try {
  for (const [path, status] of [['/', 200], ['/articles/a.html', 200], ['/articles/a', 200], ['/none.html', 404], ['/api/festivals?q=x', 200]]) {
    const response = await get(path, { headers: { Cookie: 'session=secret' } });
    assert.equal(response.status, status, path);
    assert.match(response.headers.get('X-Robots-Tag'), /noindex/, `${path}: 検索避け`);
    const csp = response.headers.get('Content-Security-Policy');
    assert.match(csp, /connect-src 'self'; form-action 'self'/, `${path}: 解析と登録を止める`);
    assert.doesNotMatch(csp, /google/, path);
  }
  assert.deepEqual(upstream, [['https://techno-japan.media/api/festivals?q=x', { method: 'GET' }]], '読み取りだけを Cookie なしで頼む');
  for (const path of ['/cms.html', '/cms', '/cms.js', '/CMS.html', '/%63ms.html', '//cms.html', '/cms-world.js', '/api/cms', '/api/cms/session', '/api/festivals/../cms', '/api/other']) {
    assert.equal((await get(path)).status, 404, `${path} は開けない`);
  }
  for (const path of ['/', '/api/festivals', '/api/cms/session']) {
    assert.equal((await get(path, { method: 'POST', body: 'x' })).status, 405, `${path} へは送信できない`);
  }
  assert.equal(upstream.length, 1, '止めた操作は本番へ届かない');
} finally {
  globalThis.fetch = realFetch;
}
console.log('✅ 確認用URL: 本番のデータ・ドメイン・解析・CMS に触れず、検索にも載らない');
