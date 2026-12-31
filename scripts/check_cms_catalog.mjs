import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {LIST_SQL} from '../cloudflare/cms-api.js';
import worker from '../cloudflare/worker.js';

const migrations = ['0001_init', '0002_festival_images', '0003_catalog', '0004_catalog_editing', '0005_catalog_proposal_snapshots'].map(name =>
  readFileSync(new URL(`../migrations/${name}.sql`, import.meta.url), 'utf8'));
const seed = [
  "INSERT INTO catalog_festivals (festival_id,name,coverage_tier,notes,skip_reason,airtable_record_id,updated_at) VALUES ('skip-example','Example','skip','private-example','test-reason','mock', '2030-01-01')",
  "INSERT INTO catalog_festivals (festival_id,name,coverage_tier,airtable_record_id,updated_at) VALUES ('lp-example','Shadowed','directory','mock-lp','2030-01-01')",
  "INSERT INTO festivals (festival_id,name,coverage_tier,owner,updated_at) VALUES ('lp-example','LP example','editorial','lp','2030-01-01')",
  "INSERT INTO editions (edition_id,festival_id,event_status,owner,updated_at) VALUES ('lp-edition','lp-example','held','lp','2030-01-01')",
  "INSERT INTO lineups (edition_id,seq,artist_id) VALUES ('lp-edition',1,'fixture-artist')",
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
  async batch(statements) {
    sqlite.exec('BEGIN');
    try {
      const results = [];
      for (const statement of statements) results.push(await statement.all());
      sqlite.exec('COMMIT');
      return results;
    } catch (error) {
      sqlite.exec('ROLLBACK');
      throw error;
    }
  },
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
let role = 'admin';
globalThis.fetch = async (url, options) => {
  assert.equal(new URL(url).hostname, 'script.google.com');
  assert.deepEqual(JSON.parse(options.body), {action:'cms_whoami', cmsAuth:token});
  gasCalls++;
  return Response.json({status:'ok', user:{uid:shared ? '' : '123', name:'Mock', role, shared}});
};
const route = (suffix, options, bindings = env, host = origin) =>
  worker.fetch(new Request(host + '/api/cms/' + suffix, options), bindings, {});
const session = (body, headers = {}) => route('session', {
  method:'POST', headers:{Origin:origin, 'Content-Type':'application/json', ...headers}, body:JSON.stringify(body),
});

async function sign(payload) {
  const data = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), {name:'HMAC', hash:'SHA-256'}, false, ['sign']);
  const signature = Buffer.from(await crypto.subtle.sign('HMAC', key, encoder.encode(data))).toString('base64url');
  return '__Secure-tj_cms=' + data + '.' + signature;
}

async function checkEditing(database, execute, snapshot, admin, editor, sharedCookie, importSql) {
  const bindings = {...env, DB:database};
  async function write(method, path, body, cookie = admin, headers = {}, host = origin) {
    const response = await route(path, {
      method, headers:{Cookie:cookie, Origin:origin, 'Content-Type':'application/json', ...headers},
      body:JSON.stringify(body),
    }, bindings, host);
    return [response.status, await response.json()];
  }
  const read = async (path, cookie = admin) =>
    (await route(path, {headers:{Cookie:cookie}}, bindings)).json();
  const create = {festival:{festival_id:'edit-test',name:'Synthetic Edit',country:'JP',city:'Tokyo',
    official_url:'https://example.test', genres:[' hard techno ','HARD TECHNO']}, source_url:'https://example.test'};
  const patch = (base_version, set) => ({base_version, set});
  const literal = {base_version:1};
  const writes = [
    ['POST','festivals',create], ['PATCH','festivals/sample-1',patch(1,{memo:'memo'})],
    ['POST','festivals/sample-1/editions',{edition:{edition_id:'sample-1-2040'}}],
    ['PATCH','editions/sample-edition-1',patch(1,{memo:'memo'})],
    ['DELETE','festivals/sample-1',literal], ['DELETE','editions/sample-edition-1',literal],
    ['POST','changes/unknown/restore',literal],
  ];
  const initial = await snapshot();
  for (const [method, path, body] of writes) {
    assert.deepEqual(await write(method, path, body), [409,{error:'editing_disabled'}]);
  }
  assert.deepEqual(await snapshot(), initial);
  assert.deepEqual(await read('me'), {name:'Mock',role:'admin',shared:false,source:'airtable',can_edit:false,can_admin:false});
  assert.equal((await write(...writes[0], admin, {Origin:'https://example.test'}))[0], 403);
  assert.equal((await write(...writes[0], admin, {'Content-Type':'text/plain'}))[0], 415);
  assert.equal((await write(...writes[0], ''))[0], 401);
  assert.equal((await write(...writes[0], sharedCookie))[1].error, 'personal_account_required');
  assert.equal((await write(...writes[0], admin, agentHeader))[0], 403);
  assert.equal((await write(...writes[0], admin, {}, 'https://test.workers.dev'))[0], 404);
  assert.equal((await write(...writes[4], editor))[1].error, 'admin_required');
  for (const identity of [
    {v:1, exp:Math.floor(Date.now()/1000)+1000},
    {v:2, exp:0},
  ]) {
    const invalid = await sign({uid:'123',shared:false,role:'admin',...identity});
    assert.equal((await write(...writes[0], invalid))[0], 401);
  }
  const [payload, signature] = admin.split('.');
  assert.equal((await write(...writes[0], payload + '.' + (signature[0] === 'A' ? 'B' : 'A') + signature.slice(1)))[0], 401);
  await execute("UPDATE catalog_state SET source = 'cms'");
  assert.equal((await read('me', editor)).can_edit, true);
  assert.equal((await read('me', editor)).can_admin, false);
  assert.equal((await write('POST','festivals',{festival:{name:'x'.repeat(65536)}}))[0], 413);
  assert.equal((await write('PATCH','festivals/lp-example',patch(1,{name:'No'})))[1].error, 'lp_owned');
  assert.equal((await write('POST','festivals?check=1',create,editor))[0], 200);
  assert.equal((await read('festivals/edit-test')).error, 'not_found');
  const [createdStatus, created] = await write('POST','festivals',create,editor);
  assert.equal(createdStatus, 200, JSON.stringify(created));
  assert.equal(created.version, 1);
  assert.equal(created.row.genres, '["HARD TECHNO"]');
  assert.equal(created.row.genre_groups, '["TECHNO"]');
  assert.equal(created.change.before, null);
  assert.equal((await write('POST','festivals',create))[1].error, 'already_exists');
  assert.equal((await write('PATCH','festivals/edit-test',patch(1,{notes:'No'})))[0], 400);
  assert.equal((await write('PATCH','festivals/edit-test',patch(1,{coverage_tier:'skip',skip_reason:'Test'}),editor))[1].error, 'admin_required');
  assert.equal((await write('PATCH','festivals/edit-test',patch(1,{memo:null})))[1].version, 1);
  const [, first] = await write('PATCH','festivals/edit-test',patch(1,{memo:'<img src=x>',city:null}),editor);
  assert.equal(first.version, 2);
  assert.equal(first.row.name, create.festival.name);
  assert.equal(first.row.city, null);
  const firstSnapshot = await snapshot();
  const [conflict, late] = await write('PATCH','festivals/edit-test',patch(1,{name:'Late'}),editor);
  assert.equal(conflict, 409);
  assert.equal(late.current.version, 2);
  assert.deepEqual(await snapshot(), firstSnapshot);

  const sameVersion = await Promise.all([
    write('PATCH','festivals/edit-test',patch(2,{memo:'First concurrent'}),editor),
    write('PATCH','festivals/edit-test',patch(2,{memo:'Second concurrent'}),editor),
  ]);
  assert.deepEqual(sameVersion.map(([status]) => status).sort(), [200,409]);
  assert.equal((await read('festivals/edit-test')).history.length, 3);
  const edition = {edition_id:'edit-test-2040',date_start:'2040-01-01',date_end:'2040-01-02',
    date_precision:'day',event_status:'scheduled',source_url:'https://example.test/event',lat:35,lng:140};
  const [editionStatus, added] = await write('POST','festivals/edit-test/editions',{edition},editor);
  assert.equal(editionStatus, 200, JSON.stringify(added));
  const beforeInvalid = await snapshot();
  for (const [set, expected] of [
    [{date_start:'2040-02-30'},'invalid_date'], [{date_end:'2039-01-01'},'before_start'],
    [{lat:99},'invalid_coordinate'], [{lat:null},'coordinate_pair_required'],
    [{source_url:null},'required'], [{date_precision:null},'required'],
  ]) {
    const [status, result] = await write('PATCH','editions/edit-test-2040',patch(1,set));
    assert.equal(status, 422, JSON.stringify(result));
    assert.ok(result.errors.some(issue => issue.code === expected));
  }
  for (const [set, expected] of [
    [{name:null},'required'], [{country:'ZZ'},'invalid_country'], [{official_url:'javascript:alert(1)'},'invalid_url'],
    [{merged_into:'absent'},'invalid_merge_target'], [{coverage_tier:'skip'},'required'],
  ]) {
    const [status, result] = await write('PATCH','festivals/edit-test',patch(3,set));
    assert.equal(status, 422, JSON.stringify(result));
    assert.ok(result.errors.some(issue => issue.code === expected));
  }
  assert.equal((await write('POST','festivals',{festival:{name:'Bad',festival_id:'Bad!'}}))[1].errors[0].code, 'invalid_id');
  assert.equal((await write('POST','festivals/edit-test/editions',{edition:{edition_id:'edit-test-2040-1'}}))[1].errors[0].code, 'invalid_id');
  const [, repeated] = await write('POST','festivals/edit-test/editions?check=1',{edition:{...edition,edition_id:'edit-test-2040-2'}});
  assert.ok(repeated.warnings.some(issue => issue.code === 'duplicate_year'));
  const [, warnings] = await write('POST','festivals?check=1',{festival:{
    festival_id:'duplicate-test', name:'Different Name', aliases:['Synthetic Edit'],
    official_url:'https://www.example.test/other', genres:['PSYTRANCE'],
  }});
  assert.deepEqual(warnings.warnings.map(issue => issue.code).sort(),
    ['duplicate_domain','duplicate_name','missing_city','missing_country','psytrance_policy']);
  assert.deepEqual(await snapshot(), beforeInvalid);

  const pub = async () => worker.fetch(new Request(origin + '/api/festivals/edit-test'), bindings, {});
  const comparison = async () => {
    for (const table of ['festivals','editions']) {
      const sql = `SELECT * FROM ${table} WHERE festival_id = 'edit-test'`;
      const rows = (await database.prepare(sql).all()).results;
      assert.deepEqual(rows, (await database.prepare(sql.replace('FROM ', 'FROM catalog_public_')).all()).results);
    }
  };
  await comparison();
  const raw = {};
  for (const table of ['festivals','editions']) {
    raw[table] = (await database.prepare(`SELECT * FROM catalog_${table} WHERE festival_id = 'edit-test'`).all()).results;
  }
  const daily = JSON.parse(execFileSync('python3', ['-B', '-c', `
import json, sqlite3, sys
from pathlib import Path
sys.path.insert(0, 'scripts/db')
import d1_sync as sync
raw = json.load(sys.stdin)
db = sqlite3.connect(':memory:')
db.row_factory = sqlite3.Row
db.executescript(Path('migrations/0001_init.sql').read_text())
rows = {table: [] for table in sync.KEYS}
for table, items in raw.items():
    columns = [row[1] for row in db.execute(f'PRAGMA table_info({table})') if row[1] != 'updated_at']
    for item in items:
        item.update(owner='airtable', source_record_id=item['airtable_record_id'])
        rows[table].append({column: item[column] for column in columns})
db.executescript(sync.make_sql(rows, sync.counts(rows), 'test', '2030-01-01', '2030-01-01'))
print(json.dumps({table: [dict(row) for row in db.execute(f'SELECT * FROM {table}')] for table in raw}))
`], {input:JSON.stringify(raw), encoding:'utf8'}));
  for (const table of ['festivals','editions']) {
    const rows = (await database.prepare(`SELECT * FROM ${table} WHERE festival_id = 'edit-test'`).all()).results;
    const withoutSyncTime = ({updated_at, ...row}) => row;
    assert.deepEqual(rows.map(withoutSyncTime), daily[table].map(withoutSyncTime));
  }
  assert.equal((await pub()).status, 200);
  let version = 3;
  for (const [method, body] of [
    ['PATCH',patch(version,{coverage_tier:'skip',skip_reason:'Test'})],
    ['PATCH',patch(version+2,{merged_into:'sample-2'})],
    ['DELETE',{base_version:version+4}],
  ]) {
    const [status, hide] = await write(method,'festivals/edit-test',body);
    assert.equal(status, 200, JSON.stringify(hide));
    assert.equal((await pub()).status, 404);
    const [restored, result] = await write('POST','changes/' + hide.change.change_id + '/restore',{base_version:hide.version});
    assert.equal(restored, 200, JSON.stringify(result));
    assert.equal((await pub()).status, 200);
    await comparison();
  }
  const [removed, deleted] = await write('DELETE','editions/edit-test-2040',literal);
  assert.equal(removed, 200, JSON.stringify(deleted));
  assert.ok(!(await database.prepare("SELECT * FROM editions WHERE edition_id = 'edit-test-2040'").first()));
  assert.equal((await write('POST','changes/' + deleted.change.change_id + '/restore',{base_version:2}))[0], 200);
  await comparison();
  const [restored, result] = await write('POST','changes/' + first.change.change_id + '/restore',{base_version:9});
  assert.equal(restored, 200, JSON.stringify(result));
  assert.equal(result.row.city, 'Tokyo');
  assert.equal(result.row.memo, null);
  const beforeImport = await snapshot();
  await assert.rejects(async () => execute(importSql), /catalog_is_cms_managed/);
  assert.deepEqual(await snapshot(), beforeImport);
  assert.deepEqual((await database.prepare("SELECT edition_id, seq, artist_id FROM lineups").all()).results.map(row => ({...row})),
    [{edition_id:'lp-edition',seq:1,artist_id:'fixture-artist'}]);
  const lp = await read('festivals/lp-example');
  assert.equal(lp.festival.name, 'LP example');
  assert.deepEqual(lp.history, []);
}

async function checkProposals(database, execute, admin, editor, sharedCookie, concurrent = false) {
  const bindings = {...env, DB:database};
  const listPath = 'proposals?status=pending';
  async function call(path, body, cookie = admin, extra = {}, overrides = {}, host = origin) {
    const headers = {...(cookie ? {Cookie:cookie, Origin:origin} : {}), ...extra};
    const response = await route(path, body === undefined ? {headers} : {
      method:'POST', headers:{'Content-Type':'application/json', ...headers}, body:JSON.stringify(body),
    }, {...bindings, ...overrides}, host);
    return [response.status, await response.json()];
  }
  const item = (entity_id, set, properties = {}) => ({
    entity:'festival', entity_id, action:'update', set, source_url:'https://example.test/source', ...properties,
  });
  const batch = (...items) => ({batch_title:'Synthetic research', items});
  const submit = (items, cookie, headers) => call('proposals', batch(...items), cookie, headers);
  const decide = (ids, decision = 'approve', cookie = admin) => call('proposals/decide', {
    decisions:ids.map(proposal_id => ({proposal_id, decision})),
  }, cookie);
  const rows = async () => (await call(listPath))[1].batches.flatMap(group => group.items);
  const proposals = () => database.prepare('SELECT * FROM catalog_proposals ORDER BY proposal_id').all();
  const initial = await snapshot(database);
  await execute("UPDATE catalog_state SET source='airtable'");
  const update = item('sample-100', {memo:'<img src=x onerror=alert(1)>'});
  for (const [cookie, headers, readStatus, submitStatus, decideStatus] of [
    ['', {}, 401, 403, 403],
    ['', {Origin:origin}, 401, 401, 401],
    [sharedCookie, {}, 200, 403, 403],
    [editor, {}, 200, 200, 403],
    [admin, {}, 200, 200, 409],
    ['', agentHeader, 200, 200, 403],
    ['', {...agentHeader, Origin:origin}, 200, 200, 403],
  ]) {
    assert.equal((await call(listPath, undefined, cookie, headers))[0], readStatus);
    assert.equal((await submit([update], cookie, headers))[0], submitStatus);
    assert.equal((await call('proposals/decide', {decisions:[]}, cookie, headers))[0], decideStatus);
  }
  const agentDecision = await call('proposals/decide', {decisions:[]}, '', {...agentHeader, Origin:origin});
  assert.equal(agentDecision[1].error, 'personal_account_required');
  assert.equal((await call('festivals', {festival:{festival_id:'never-created',name:'Never'}}, '', {...agentHeader, Origin:origin}))[0], 403);
  assert.equal((await call('proposals', batch(update), '', agentHeader, {CMS_AGENT_TOKEN:undefined}))[0], 401);
  assert.equal((await call('proposals', batch(update), '', {...agentHeader, 'Content-Type':'text/plain'}))[0], 415);
  assert.equal((await call('proposals', batch({...update,note:'x'.repeat(65536)}), '', agentHeader))[0], 413);
  assert.equal((await call('proposals', batch(update), admin, {Origin:'https://elsewhere.test'}))[0], 403);
  assert.equal((await call('proposals', batch(update), '', agentHeader, {}, 'https://test.workers.dev'))[0], 404);
  const expired = await sign({v:2, uid:'123', shared:false, role:'admin', exp:0});
  assert.equal((await call('proposals', batch(update), expired))[0], 401);
  const [cookiePayload, signature] = admin.split('.');
  const tampered = cookiePayload + '.' + (signature[0] === 'A' ? 'B' : 'A') + signature.slice(1);
  assert.equal((await call('proposals', batch(update), tampered))[0], 401);
  const invalid = await submit([
    item('sample-101', {memo:'Do not save'}),
    item('sample-102', {}, {source_url:'javascript:alert(1)'}),
    item('sample-103', {official_url:'javascript:alert(1)'}),
    item('sample-104', {unknown:'No'}),
    item('sample-105', {}, {source_url:null}),
  ]);
  assert.equal(invalid[0], 422);
  assert.deepEqual(invalid[1].items.map(issue => issue.index), [1, 2, 3, 4]);
  assert.deepEqual(await submit([update]), [200,{batch_id:null,created:[],duplicates:1}]);
  const pending = await rows();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].set.memo, update.set.memo);
  assert.deepEqual(pending[0].observed, {memo:null});
  const beforeDisabled = (await proposals()).results;
  assert.equal((await decide([pending[0].proposal_id]))[1].error, 'editing_disabled');
  assert.equal((await decide([pending[0].proposal_id], 'reject'))[1].error, 'editing_disabled');
  assert.deepEqual((await proposals()).results, beforeDisabled);
  assert.deepEqual(await snapshot(database), initial);

  await execute("UPDATE catalog_state SET source='cms'");
  const large = Array.from({length:50}, () => update);
  assert.equal((await submit(large))[1].duplicates, 50);
  assert.equal((await submit([...large, update]))[0], 400);
  assert.equal((await decide(Array(51).fill('unknown')))[0], 400);
  assert.equal((await decide(Array(50).fill('unknown')))[1].results.length, 50);

  const conflictItem = item('sample-101', {memo:'Suggested'});
  const unrelatedItem = item('sample-102', {memo:'Unrelated approved'});
  const [conflict, unrelated] = (await submit([conflictItem, unrelatedItem]))[1].created;
  await execute("UPDATE catalog_festivals SET memo='Other editor', version=version+1 WHERE festival_id='sample-101'");
  await execute("UPDATE catalog_festivals SET city='Updated city', version=version+1 WHERE festival_id='sample-102'");
  const current = await rows();
  const conflictRow = current.find(row => row.proposal_id === conflict);
  assert.ok(conflictRow.version_changed);
  assert.deepEqual(conflictRow.conflicts, ['memo']);
  assert.equal(conflictRow.current.memo, 'Other editor');
  assert.deepEqual(current.find(row => row.proposal_id === unrelated).conflicts, []);
  const mixed = (await decide([conflict, 'missing', unrelated]))[1].results;
  assert.deepEqual(mixed.map(result => result.error ?? result.status), ['conflict', 'not_found', 'approved']);
  assert.equal((await database.prepare("SELECT city FROM catalog_festivals WHERE festival_id='sample-102'").first()).city, 'Updated city');
  await execute("UPDATE catalog_festivals SET memo='Newer edit', version=version+1 WHERE festival_id='sample-101'");
  const force = async confirmed_version => (await call('proposals/decide', {
    decisions:[{proposal_id:conflict, decision:'approve', confirmed_version}],
  }))[1].results[0];
  assert.equal((await force(conflictRow.current.version)).error, 'conflict');
  assert.equal((await force(conflictRow.current.version + 1)).status, 'approved');

  const id = pending[0].proposal_id;
  const twice = concurrent
    ? (await Promise.all([decide([id]), decide([id])])).flatMap(([, answer]) => answer.results)
    : (await decide([id, id]))[1].results;
  assert.equal(twice.filter(result => result.status === 'approved').length, 1);
  assert.ok(twice.some(result => ['already_decided','conflict'].includes(result.error)));
  const history = (await database.prepare('SELECT * FROM catalog_changes WHERE proposal_id = ?').bind(id).all()).results;
  assert.equal(history.length, 1);
  assert.equal(JSON.parse(history[0].after).memo, update.set.memo);
  const [, created] = await submit([
    item('proposal-test-2030', {event_status:'scheduled', country:'JP',city:'Tokyo'}, {entity:'edition',action:'create'}),
    item('proposal-test', {name:'Proposed Festival',country:'JP',city:'Tokyo'}, {action:'create'}),
  ], '', agentHeader);
  assert.equal(created.created.length, 2);
  assert.equal((await decide([created.created[0]]))[1].results[0].error, 'not_found');
  assert.deepEqual((await decide(created.created))[1].results.map(result => result.status), ['approved','approved']);
  assert.equal((await database.prepare("SELECT festival_id FROM editions WHERE edition_id='proposal-test-2030'").first()).festival_id, 'proposal-test');
  const warningQueries = [];
  const trackedDb = {
    prepare(sql) {
      if (/^SELECT festival_id, name, name_ja, aliases|substr\(date_start, 1, 4\)/.test(sql)) warningQueries.push(sql);
      return database.prepare(sql);
    },
    batch: statements => database.batch(statements),
  };
  const [duplicateStatus, duplicates] = await call('proposals', batch(
    item('batch-first', {name:'First Festival', aliases:['Ｓｈａｒｅｄ'], official_url:'https://www.pair.test/a'}, {action:'create'}),
    item('batch-second', {name:'Shared', official_url:'https://pair.test/b'}, {action:'create'}),
    item('batch-first-2030', {event_status:'scheduled', country:'JP', city:'Tokyo'}, {entity:'edition',action:'create'}),
  ), admin, {}, {DB:trackedDb});
  assert.equal(duplicateStatus, 200);
  assert.equal(duplicates.created.length, 3);
  assert.equal(warningQueries.filter(sql => sql.includes('FROM catalog_festivals')).length, 1);
  const duplicateRows = await rows();
  for (const id of ['batch-first', 'batch-second']) {
    const saved = duplicateRows.find(row => row.entity_id === id);
    assert.deepEqual(saved.warnings.filter(warning => warning.code.startsWith('duplicate_')).map(warning => warning.code),
      ['duplicate_name', 'duplicate_domain']);
  }
  warningQueries.length = 0;
  const [approvalStatus, approvals] = await call('proposals/decide', {
    decisions:duplicates.created.map(proposal_id => ({proposal_id, decision:'approve'})),
  }, admin, {}, {DB:trackedDb});
  assert.equal(approvalStatus, 200);
  assert.deepEqual(approvals.results.map(result => result.status), ['approved', 'approved', 'approved']);
  assert.deepEqual(warningQueries, []);

  const [rejected] = (await submit([item('sample-100', {memo:'Reject example'})]))[1].created;
  const beforeReject = await snapshot(database);
  assert.equal((await decide([rejected], 'reject'))[1].results[0].status, 'rejected');
  assert.deepEqual(await snapshot(database), beforeReject);
  assert.deepEqual(await rows(), []);
}

const importFixture = fileURLToPath(new URL('./test_catalog_import.py', import.meta.url));
const importSql = execFileSync('python3', ['-B', importFixture, '--fixture-sql'], {encoding:'utf8'});
const tables = ['catalog_festivals','catalog_editions','catalog_changes','festivals','editions','articles_links','lineups','sync_runs'];
const snapshot = async database => Promise.all(tables.map(async table =>
  (await database.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()).results));
let testCookies;

try {
  assert.equal((await route('festivals')).status, 401);
  assert.equal((await route('festivals', {headers:{Authorization:'Bearer incorrect'}})).status, 401);
  assert.equal((await route('festivals', {headers:agentHeader}, env, 'https://test.workers.dev')).status, 404);
  assert.equal((await route('unknown', {headers:agentHeader})).status, 404);
  assert.equal((await route('festivals', {method:'POST', headers:agentHeader})).status, 403);
  assert.equal((await route('festivals', {headers:agentHeader}, {DB:db})).status, 401);
  assert.equal((await session({token}, {Origin:'https://example.test'})).status, 403);
  assert.equal((await session({token}, {'Content-Type':'text/plain'})).status, 415);
  assert.equal((await session({token:'invalid'})).status, 400);
  assert.equal(gasCalls, 0);
  const logout = (headers, bindings) => route('session', {method:'DELETE', headers}, bindings);
  assert.equal((await logout({})).status, 403);
  assert.equal((await logout({Origin:'https://example.test'})).status, 403);
  const cleared = await logout({Origin:origin, Cookie:'__Secure-tj_cms=expired'}, {});
  assert.equal(cleared.status, 200);
  assert.equal(cleared.headers.get('Set-Cookie'),
    '__Secure-tj_cms=; Max-Age=0; Path=/api/cms; HttpOnly; Secure; SameSite=Strict');
  assert.equal(cleared.headers.get('Cache-Control'), 'no-store');
  assert.equal(gasCalls, 0);
  const issuedAt = Date.now();
  const response = await session({token});
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  const setCookie = response.headers.get('Set-Cookie');
  assert.match(setCookie, /; Max-Age=1800; Path=\/api\/cms; HttpOnly; Secure; SameSite=Strict$/);
  const cookie = setCookie.split(';')[0];
  const mark = createHash('sha256').update(token).digest('hex').slice(0, 32);
  assert.equal((await route('me', {headers:{Cookie:cookie, 'X-CMS-Session-Mark':mark}})).status, 200);
  assert.equal((await route('me', {headers:{Cookie:cookie, 'X-CMS-Session-Mark':'0'.repeat(32)}})).status, 401);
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
  const admin = (await session({token})).headers.get('Set-Cookie').split(';')[0];
  role = 'editor';
  const editor = (await session({token})).headers.get('Set-Cookie').split(';')[0];
  role = 'unknown';
  assert.equal((await session({token})).status, 401);
  assert.equal(gasCalls, 4);
  testCookies = [admin, editor, cookie];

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

sqlite.exec(importSql);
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

await checkEditing(db, sql => sqlite.exec(sql), () => snapshot(db), ...testCookies, importSql);
await checkProposals(db, sql => sqlite.exec(sql), ...testCookies);
console.log('✅ CMS カタログ: 認証、編集停止、競合、入力検査、公開写し、履歴復元、取り込み停止、提案と承認');
const localMiniflare = process.env.FESTIVALS_API_MINIFLARE;
if (localMiniflare) {
  const {Miniflare} = await import(pathToFileURL(resolve(localMiniflare)));
  const mf = new Miniflare({
    modules:true, script:'export default { fetch: () => new Response() }',
    host:'127.0.0.1', d1Databases:{DB:'cms-catalog-local'},
  });
  try {
    const local = await mf.getD1Database('DB');
    const schema = migrations.flatMap(sql => sql.replace(/^--.*$/gm, '')
      .split(/;\s*(?=CREATE|INSERT|ALTER|$)/).map(statement => statement.trim()).filter(Boolean));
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
    const execute = async sql => {
      const statements = sql.trim().split(/;\s*(?=INSERT|$)/).map(statement => statement.trim()).filter(Boolean);
      await local.batch(statements.map(statement => local.prepare(statement)));
    };
    await checkEditing(local, execute, () => snapshot(local), ...testCookies, importSql);
    await checkProposals(local, execute, ...testCookies, true);
    console.log('✅ ローカル D1: 書き込みの権限、原子性、競合、復元、取り込み停止、提案と承認');
    console.log(`✅ ローカル D1 一覧（951件 / 開催1245件）: rows_read=${reads}, duration 中央値=${samples[12].toFixed(2)} ms, p95=${samples[23].toFixed(2)} ms`);
  } finally {
    await mf.dispose();
  }
}
