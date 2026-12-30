import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {LIST_SQL} from '../cloudflare/cms-api.js';
import worker from '../cloudflare/worker.js';

const migrations = ['0001_init', '0002_festival_images', '0003_catalog'].map(name =>
  readFileSync(new URL(`../migrations/${name}.sql`, import.meta.url), 'utf8'));
const seed = [
  "INSERT INTO catalog_festivals (festival_id,name,coverage_tier,notes,skip_reason,airtable_record_id,updated_at) VALUES ('skip-example','Example','skip','private-example','test-reason','mock', '2030-01-01')",
  "INSERT INTO catalog_festivals (festival_id,name,coverage_tier,airtable_record_id,updated_at) VALUES ('lp-example','Shadowed','directory','mock-lp','2030-01-01')",
  "INSERT INTO festivals (festival_id,name,coverage_tier,owner,updated_at) VALUES ('lp-example','LP example','editorial','lp','2030-01-01')",
  "INSERT INTO sync_runs (run_id,finished_at) VALUES ('catalog-import','2030-01-02')",
  `WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<949)
   INSERT INTO catalog_festivals (festival_id,name,aliases,country,genres,coverage_tier,airtable_record_id,updated_at)
   SELECT 'sample-'||x,'Festival '||x,'["Alias"]','JP','["TECHNO"]','directory','mock-'||x,'2030-01-01' FROM n`,
  `WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<1245)
   INSERT INTO catalog_editions (edition_id,festival_id,date_start,event_status,airtable_record_id,updated_at)
   SELECT 'sample-edition-'||x,'sample-'||((x-1)%949+1),
   CASE WHEN x<=949 THEN '2099-01-01' ELSE '2020-01-01' END,
   'scheduled','mock-edition-'||x,'2030-01-01' FROM n`,
];
const sqlite = new DatabaseSync(':memory:');
for (const sql of [...migrations, ...seed]) sqlite.exec(sql);
const db = {
  prepare(sql) {
    const stmt = sqlite.prepare(sql);
    const wrapped = (args = []) => ({
      bind: (...parameters) => wrapped(parameters),
      first: async () => stmt.get(...args),
      all: async () => ({success:true, results: stmt.all(...args)}),
    });
    return wrapped();
  },
  batch: statements => Promise.all(statements.map(stmt => stmt.all())),
};

const origin = 'https://techno-japan.media';
const token = 'a'.repeat(64);
const secret = 'synthetic-session-secret';
const agent = 'synthetic-agent-secret';
const env = {DB:db, CMS_SESSION_SECRET:secret, CMS_AGENT_TOKEN:agent};
const agentHeader = {Authorization:'Bearer ' + agent};
const realFetch = globalThis.fetch;
let gasCalls = 0;
let shared = true;
globalThis.fetch = async (url, options) => {
  assert.equal(new URL(url).hostname, 'script.google.com');
  assert.deepEqual(JSON.parse(options.body), {action:'cms_whoami', cmsAuth:token});
  gasCalls++;
  return Response.json({status:'ok', user:{uid:shared ? '' : '123', name:'Mock', role:'admin', shared}});
};
const route = (suffix, options, bindings = env, host = origin) =>
  worker.fetch(new Request(host + '/api/cms/' + suffix, options), bindings, {});
const session = (body, headers = {}) => route('session', {
  method:'POST', headers:{Origin:origin, 'Content-Type':'application/json', ...headers}, body:JSON.stringify(body),
});

try {
  assert.equal((await route('festivals')).status, 401);
  assert.equal((await route('festivals', {headers:{Authorization:'Bearer incorrect'}})).status, 401);
  assert.equal((await route('festivals', {headers:agentHeader}, env, 'https://test.workers.dev')).status, 404);
  assert.equal((await route('unknown', {headers:agentHeader})).status, 404);
  assert.equal((await route('festivals', {method:'POST', headers:agentHeader})).status, 405);
  assert.equal((await route('festivals', {headers:agentHeader}, {DB:db})).status, 503);
  assert.equal((await session({token}, {Origin:'https://example.test'})).status, 403);
  assert.equal((await session({token}, {'Content-Type':'text/plain'})).status, 415);
  assert.equal((await session({token:'invalid'})).status, 400);
  assert.equal(gasCalls, 0);
  const issuedAt = Date.now();
  const response = await session({token});
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  const setCookie = response.headers.get('Set-Cookie');
  assert.match(setCookie, /; Max-Age=1800; Path=\/api\/cms; HttpOnly; Secure; SameSite=Strict$/);
  const cookie = setCookie.split(';')[0];
  const list = await route('festivals', {headers:{Cookie:cookie}});
  assert.equal(list.status, 200);
  assert.equal(list.headers.get('Cache-Control'), 'no-store');
  const {festivals, imported_at} = await list.json();
  assert.equal(festivals.length, 951);
  assert.equal(imported_at, '2030-01-02');
  assert.equal(festivals.find(row => row.festival_id === 'lp-example').name, 'LP example');
  assert.deepEqual(festivals.find(row => row.festival_id === 'sample-1').next_edition,
    {start:'2099-01-01', end:null, precision:null});
  assert.equal(festivals.find(row => row.festival_id === 'skip-example').coverage_tier, 'skip');
  assert.ok(festivals.every(row => !('notes' in row) && !('skip_reason' in row)));
  const [payload, signature] = cookie.split('.');
  assert.equal((await route('festivals', {headers:{Cookie:payload + '.' +
    (signature[0] === 'A' ? 'B' : 'A') + signature.slice(1)}})).status, 401);
  const now = Date.now;
  try {
    Date.now = () => issuedAt + 1801000;
    assert.equal((await route('festivals', {headers:{Cookie:cookie}})).status, 401);
  } finally {
    Date.now = now;
  }
  const detail = await route('festivals/skip-example', {headers:agentHeader});
  assert.equal(detail.status, 200);
  assert.equal((await detail.json()).festival.notes, 'private-example');
  assert.equal((await route('festivals/skip-example', {headers:{Cookie:cookie}})).status, 200);
  const lp = await (await route('festivals/lp-example', {headers:agentHeader})).json();
  assert.equal(lp.festival.owner, 'lp');
  const directory = await (await route('festivals/sample-1', {headers:agentHeader})).json();
  assert.equal(directory.editions.length, 2);
  assert.equal(directory.editions[0].date_start, '2099-01-01');
  shared = false;
  assert.equal((await session({token})).status, 200);
  assert.equal(gasCalls, 2);

  for (const path of ['/api/festivals', '/api/festivals/skip-example', '/cms']) {
    const publicResponse = await worker.fetch(new Request(origin + path), {
      DB:db, ASSETS:{fetch:() => new Response('asset')},
    }, {});
    const body = await publicResponse.text();
    assert.doesNotMatch(body, /private-example|skip-example|test-reason/);
    assert.equal(publicResponse.status, path === '/api/festivals/skip-example' ? 404 : 200);
  }
} finally {
  globalThis.fetch = realFetch;
}

const importFixture = fileURLToPath(new URL('./test_catalog_import.py', import.meta.url));
sqlite.exec(execFileSync('python3', ['-B', importFixture, '--fixture-sql'], {encoding:'utf8'}));
const imported = await (await route('festivals', {headers:agentHeader})).json();
assert.equal(imported.festivals.length, 955);
assert.ok(imported.festivals.some(festival => festival.festival_id === 'directory-test'));
assert.ok(imported.festivals.some(festival => festival.festival_id === 'skip-test'));
assert.ok(!imported.festivals.some(festival => festival.festival_id === 'editorial-test'));
assert.equal((await route('festivals/editorial-test', {headers:agentHeader})).status, 404);
assert.deepEqual(
  sqlite.prepare("SELECT edition_id FROM catalog_editions WHERE airtable_record_id IN ('recE','recF','recI','recJ') ORDER BY edition_id")
    .all().map(row => row.edition_id),
  ['directory-test-2030', 'skip-test-2030'],
);

console.log('✅ CMS カタログ認証、LP 優先、閲覧専用、公開 API 非露出');
const localMiniflare = process.env.FESTIVALS_API_MINIFLARE;
if (localMiniflare) {
  const {Miniflare} = await import(pathToFileURL(resolve(localMiniflare)));
  const mf = new Miniflare({
    modules:true, script:'export default { fetch: () => new Response() }',
    host:'127.0.0.1', d1Databases:{DB:'cms-catalog-local'},
  });
  try {
    const local = await mf.getD1Database('DB');
    const schema = migrations.join('\n').replace(/^--.*$/gm, '').split(';')
      .map(sql => sql.trim()).filter(Boolean);
    // Also populate the existing published copy: LP overlaps, other directory brands, and their editions.
    const copy = [
      `WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<810)
       INSERT INTO festivals (festival_id,name,coverage_tier,owner,updated_at)
       SELECT 'sample-'||x, 'Published '||x, CASE WHEN x<=94 THEN 'editorial' ELSE 'directory' END,
         CASE WHEN x<=94 THEN 'lp' ELSE 'airtable' END, '2030-01-01' FROM n`,
      `INSERT INTO editions (edition_id,festival_id,date_start,event_status,owner,updated_at)
       SELECT e.edition_id, e.festival_id, e.date_start, e.event_status, f.owner, e.updated_at
       FROM catalog_editions e JOIN festivals f USING (festival_id)`,
    ];
    await local.batch([...schema, ...seed, ...copy].map(sql => local.prepare(sql)));
    const samples = [];
    let reads;
    for (let i = 0; i < 25; i++) {
      const result = await local.prepare(LIST_SQL).all();
      assert.equal(JSON.parse(result.results[0].body).festivals.length, 951);
      assert.ok(result.meta.rows_read > 0);
      reads ??= result.meta.rows_read;
      assert.equal(result.meta.rows_read, reads);
      samples.push(result.meta.duration);
    }
    samples.sort((a, b) => a - b);
    console.log(`✅ ローカル D1 一覧（951件 / 開催1245件）: rows_read=${reads}, duration 中央値=${samples[12].toFixed(2)} ms, p95=${samples[23].toFixed(2)} ms`);
  } finally {
    await mf.dispose();
  }
}
