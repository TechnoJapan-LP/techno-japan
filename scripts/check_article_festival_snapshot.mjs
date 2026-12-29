import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { refreshArticleFestivals } from './fetch-article-festivals.mjs';

const folder = await mkdtemp(join(tmpdir(), 'tj-article-festivals-'));
try {
  const output = pathToFileURL(join(folder, 'article-festivals.json'));
  const event = id => `[[event|Test|2027-07-16|Venue||||${id}]]`;
  const source = `const FESTIVALS = [{id:'local'}]; const ARTICLES = ${JSON.stringify([
    { body: event('local'), body_en: event('directory') },
    { body: event('directory') },
    { body: event('draft'), status: 'draft' },
  ])};`;
  const requests = [];
  const request = async url => {
    requests.push(url);
    return Response.json({
      festival_id: 'directory', name: 'Test', has_page: false, official_url: 'https://official.test/',
      private_field: 'omit', editions: [{ date_start: '2027-07-16', date_precision: 'day', source_url: 'omit' }],
    });
  };
  assert.equal(await refreshArticleFestivals({ source, output, request }), true);
  assert.deepEqual(requests, ['https://techno-japan.media/api/festivals/directory']);
  const saved = await readFile(output, 'utf8');
  assert.doesNotMatch(saved, /omit|draft|local/);
  assert.equal(await refreshArticleFestivals({ source, output, request }), false);
  assert.equal(await refreshArticleFestivals({ source, output, request, missingOnly: true }), false);
  assert.equal(requests.length, 2);
  const warnings = [];
  const warn = console.warn;
  console.warn = message => warnings.push(message);
  try {
    const unavailable = async () => new Response(null, { status: 503 });
    assert.equal(await refreshArticleFestivals({ source, output, request: unavailable }), false);
    assert.equal(await readFile(output, 'utf8'), saved);
    const mixed = source.replace("const ARTICLES = [", `const ARTICLES = [${JSON.stringify({ body: event('new-fest') })},`);
    const requestMixed = async url => url.endsWith('/directory') ? request(url) : unavailable();
    assert.equal(await refreshArticleFestivals({ source: mixed, output, request: requestMixed }), false);
    assert.equal(await readFile(output, 'utf8'), saved);
    assert.deepEqual(warnings, [
      '::warning::directory: 公開 API が HTTP 503 を返しました',
      '::warning::new-fest: 公開 API が HTTP 503 を返しました',
    ]);
    assert.equal(await refreshArticleFestivals({
      source, output, request: async () => new Response(null, { status: 404 }),
    }), true);
    assert.deepEqual(JSON.parse(await readFile(output, 'utf8')), {});
    assert.match(warnings.at(-1), /::warning::directory:.*HTTP 404/);
    assert.equal(await refreshArticleFestivals({ source, output, request: unavailable }), false);
    assert.deepEqual(JSON.parse(await readFile(output, 'utf8')), {});
  } finally {
    console.warn = warn;
  }
} finally {
  await rm(folder, { recursive: true, force: true });
}
console.log('article festival snapshot: assertions passed');
