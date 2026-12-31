import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { gzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { festivalImages, pinnedLookup, publicAddress, readBody, robotsRules } from './db/festival_images.mjs';

for (const address of [
  '0.0.0.0', '10.1.2.3', '100.64.0.1', '127.0.0.1', '169.254.169.254', '172.31.0.1', '192.168.1.1',
  '192.0.2.1', '224.1.2.3', '255.255.255.255', '::', '::1', 'fc00::1', 'fe80::1', 'ff02::1',
  '2001:db8::1', '::ffff:127.0.0.1', '::ffff:c0a8:ffff',
]) assert.equal(publicAddress(address), false, address);
for (const address of ['8.8.8.8', '2606:4700::1111', '::ffff:8.8.8.8']) assert.equal(publicAddress(address), true);
function resolveWith(addresses, all = true) {
  const resolve = pinnedLookup(async (_host, options) => {
    assert.deepEqual(options, { all: true });
    return addresses;
  });
  return new Promise((ok, fail) => {
    resolve('fake.test', { all }, (error, ...result) => error ? fail(error) : ok(result));
  });
}
const publicDns = [{ address: '8.8.8.8', family: 4 }];
await assert.rejects(resolveWith([...publicDns, { address: '::1', family: 6 }]), /address/);
assert.deepEqual(await resolveWith(publicDns), [publicDns]);
assert.deepEqual(await resolveWith(publicDns, false), ['8.8.8.8', 4]);

function body(chunks, encoding = 'identity') {
  return Object.assign(Readable.from(chunks), { headers: { 'content-encoding': encoding } });
}
await assert.rejects(readBody(body([Buffer.alloc(10), Buffer.alloc(10)]), 15), /too_large/);
const zipped = gzipSync(Buffer.alloc(10_000, 65));
await assert.rejects(readBody(body([zipped], 'gzip'), 1000), /too_large/);
assert.deepEqual(await readBody(body([zipped], 'gzip'), 10_000), Buffer.alloc(10_000, 65));

const allowed = robotsRules(`
User-agent: *
Disallow: /

User-agent: LinkCheck
Disallow: /private*
Allow: /private/open$
Disallow: /private/open$
Disallow: /encoded/%7e
`);
for (const path of ['/other', '/private/open']) assert.equal(allowed(new URL(path, 'https://fake.test')), true);
for (const path of ['/private/open?q=x', '/private-2', '/encoded/~']) {
  assert.equal(allowed(new URL(path, 'https://fake.test')), false);
}

function pillow(code, input) {
  const result = spawnSync('python3', ['-c', code], { input, maxBuffer: 4_000_000, timeout: 5000 });
  assert.equal(result.status, 0);
  return result.stdout;
}
const fixtures = JSON.parse(pillow(`
import base64, io, json, random
from PIL import Image
images = {}
def save(key, image, fmt, **options):
    output = io.BytesIO()
    image.save(output, fmt, **options)
    images[key] = base64.b64encode(output.getvalue()).decode()
square = Image.new("RGBA", (90, 90), (250, 0, 0, 255))
square.putpixel((45, 45), (0, 0, 0, 0))
save("square", square, "PNG")
save("wide", Image.new("RGB", (200, 100), (250, 0, 0)), "JPEG")
palette = Image.new("P", (200, 100), 1)
palette.putpalette([250, 0, 0, 0, 0, 0] + [0] * 762)
palette.paste(0, (0, 0, 100, 100))
save("palette", palette, "PNG", transparency=bytes([255, 0]))
save("broken-icc", square, "PNG", icc_profile=b"broken ICC profile")
rng = random.Random(42)
noise = Image.frombytes("RGB", (480, 252), bytes(
    128 + rng.randint(-60, 60) for _ in range(480 * 252 * 3)
))
for quality in (35, 25):
    output = io.BytesIO()
    noise.save(output, "WEBP", quality=quality)
    assert (output.tell() > 30_000) == (quality == 35)
save("quality-floor", noise, "PNG")
save("apng", square, "PNG", save_all=True, default_image=True,
     append_images=[Image.new("RGBA", square.size, "green")])
save("animated", square, "WEBP", save_all=True,
     append_images=[Image.new("RGBA", square.size, "green")])
print(json.dumps(images))
`));
const input = key => Buffer.from(fixtures[key], 'base64');
const converter = new URL('./db/festival_image_convert.py', import.meta.url);
const convert = key => spawnSync('python3', ['-B', fileURLToPath(converter)], {
  input: input(key), timeout: 5000,
});
const palette = convert('palette');
assert.equal(palette.status, 0);
pillow(`
import io, sys
from PIL import Image
with Image.open(io.BytesIO(sys.stdin.buffer.read())) as image:
    assert image.size == (480, 252)
    assert image.getpixel((60, 126))[0] > 235
    assert all(abs(channel - 20) <= 5 for channel in image.getpixel((420, 126)))
`, palette.stdout);
const brokenIcc = convert('broken-icc');
assert.equal(brokenIcc.status, 0);
assert.deepEqual(brokenIcc.stdout, convert('square').stdout);
const qualityFloor = convert('quality-floor');
assert.equal(qualityFloor.status, 1);
assert.equal(qualityFloor.stdout.length, 0);

const make = (id, url, more = {}) => ({
  festival_id: id, name: 'Sensitive Festival Name', official_url: url, next_edition: null, last_edition: null, ...more,
});
const items = [
  make('square', 'https://page.test/start'),
  make('wide', null, { has_page: true, page_url: '/festivals/wide.html' }),
  make('svg', 'https://page.test/svg'),
  make('apng', 'https://page.test/apng'),
  make('animated', 'https://page.test/animated'),
  make('huge', 'https://page.test/huge'),
  make('internal', 'https://page.test/internal'),
  make('private', 'https://page.test/private'),
  make('loop', 'https://page.test/loop'),
  make('unavailable', 'https://error.test/site'),
  make('no-url', null),
  make('sns', 'https://instagram.com/sensitive'),
  make('sns-move', 'https://page.test/sns-move'),
  make('sunice-festival', 'https://never.test/sunice'),
];
const seen = new Map();
const inFlight = new Set();
const reply = (status, text = '', location) => ({ status, body: Buffer.from(text), location });
const markup = value => `<meta content="${value}" property="og:image">`;
let apiItems = items;
let apiStatus = 200;
let imageStatus = 200;
async function mock(url) {
  assert.ok(!inFlight.has(url.hostname), '同じホストへの接続は逐次');
  inFlight.add(url.hostname);
  const key = url.host + url.pathname + url.search;
  seen.set(key, (seen.get(key) ?? 0) + 1);
  try {
    await new Promise(resolve => setImmediate(resolve));
    if (url.pathname === '/api/festivals') return reply(apiStatus, JSON.stringify({
      items: apiItems, page: 1, limit: 100, total: apiItems.length, pages: Math.ceil(apiItems.length / 100),
    }));
    if (url.pathname === '/robots.txt') {
      if (url.host === 'error.test') return reply(503);
      if (url.host === 'page.test') return reply(200, 'User-agent: *\nDisallow: /private');
      if (url.host === 'cdn.test') return reply(200, 'User-agent: LinkCheck\nDisallow: /*huge*\nAllow: /huge$');
      return reply(404);
    }
    switch (url.pathname) {
      case '/start': return reply(302, '', 'https://final.test/sub/page');
      case '/internal': return reply(302, '', 'http://[::ffff:127.0.0.1]/private');
      case '/sns-move': return reply(302, '', 'https://facebook.com/festival');
      case '/loop': return reply(302, '', '/loop');
      case '/sub/page': return reply(200, `<!-- ${markup('/ignore')} --><script>"${markup('/ignore')}"</script>
        <meta name=twitter:image content=/ignore><META content='cover&apos;s?x=1&amp;y=two&apos;s' name=og:image:secure_url>`);
      case "/sub/cover's": return reply(imageStatus, input('square'));
      case '/festivals/wide.html': return reply(200, '<meta name=twitter:image content=https://cdn.test/wide>');
      case '/wide': return reply(200, input('wide'));
      case '/svg': case '/huge': case '/apng': case '/animated':
        if (url.host === 'page.test') return reply(200, markup('https://cdn.test' + url.pathname));
        if (url.pathname === '/huge') return reply(200, Buffer.alloc(10_000_001));
        if (url.pathname === '/svg') return reply(200, '<svg xmlns="http://www.w3.org/2000/svg"></svg>');
        return reply(200, input(url.pathname.slice(1)));
      default: throw new Error('Unexpected fixture URL: ' + url);
    }
  } finally {
    inFlight.delete(url.hostname);
  }
}

const db = new DatabaseSync(':memory:');
db.exec(await readFile(new URL('../migrations/0002_festival_images.sql', import.meta.url), 'utf8'));
const state = () => db.prepare('SELECT festival_id, sha, source_image_url, failures FROM festival_images').all();
const add = db.prepare("INSERT INTO festival_images VALUES (?, ?, X'00', 'image', 'page', 'stamp', 0)");
for (const id of ['sunice-festival', 'past', 'no-url', 'sns', 'sns-move']) add.run(id, 'a'.repeat(64));
const dir = await mkdtemp(join(tmpdir(), 'festival-images-'));
try {
  const run = options => festivalImages({
    base: 'https://site.test', request: mock, previous: state(), ...options,
  });
  const test = await run({ previewDir: dir });
  assert.deepEqual(test.summary, {
    checked: 11, updated: 2, unchanged: 0, reset: 0, removed: 5,
    failures: { target: 1, redirect_limit: 1, robots_denied: 1, robots_unavailable: 1, too_large: 1, conversion: 3 },
  });
  db.exec(test.sql);
  for (const [host, path] of [['page.test', '/private'], ['never.test', '/sunice'], ['final.test', '/ignore']]) {
    assert.ok(!seen.has(host + path));
  }
  for (const host of ['page.test', 'final.test', 'cdn.test', 'site.test', 'error.test']) {
    assert.equal(seen.get(host + '/robots.txt'), 1);
  }
  const stored = db.prepare('SELECT * FROM festival_images ORDER BY festival_id').all();
  assert.equal(stored.length, 2);
  assert.equal(stored[0].source_image_url, "https://final.test/sub/cover's?x=1&y=two%27s");
  assert.equal(stored[0].source_page_url, 'https://final.test/sub/page');
  for (const row of stored) {
    assert.ok(row.image.byteLength <= 30_000);
    assert.deepEqual(await readFile(join(dir, row.festival_id + '.webp')), Buffer.from(row.image));
    const [size, metadata, corner] = JSON.parse(pillow(`
import io, json, sys
from PIL import Image
image = Image.open(io.BytesIO(sys.stdin.buffer.read()))
assert image.format == "WEBP"
print(json.dumps([image.size, sorted(set(image.info) & {"exif", "icc_profile", "xmp"}), image.getpixel((0, 0))]))
`, row.image));
    assert.deepEqual(size, [480, 252]);
    assert.deepEqual(metadata, []);
    if (row.festival_id === 'square') assert.ok(corner.every(channel => Math.abs(channel - 20) <= 5));
    else assert.ok(corner[0] > 230 && corner[1] < 20 && corner[2] < 20);
  }
  apiItems = items.map(item => item.festival_id === 'wide' ? {
    ...item,
    next_edition: { date_start: '2030-12-28', date_end: '2031-01-01', source_url: null, event_status: 'scheduled', date_precision: 'day' },
  } : item);
  const duringFestival = await run({ now: () => new Date('2030-12-30T00:00:00Z') });
  assert.ok([...seen.keys()].some(key => key.startsWith('site.test/api/festivals?')
    && new URL(`https://${key}`).searchParams.get('status') === 'upcoming'));
  assert.equal(duringFestival.summary.removed, 0);
  assert.equal(duringFestival.sql, '');
  apiItems = items.slice(0, 2);
  imageStatus = 500;
  const only = await run({ only: new Set(['square']) });
  assert.equal(only.sql, '');
  assert.equal(only.summary.checked, 1);
  for (const expected of [1, 2]) {
    db.exec((await run()).sql);
    assert.equal(state().find(row => row.festival_id === 'square').failures, expected);
  }
  imageStatus = 200;
  const recovered = await run();
  assert.equal(recovered.summary.reset, 1);
  db.exec(recovered.sql);
  assert.equal(state().find(row => row.festival_id === 'square').failures, 0);
  imageStatus = 500;
  for (let i = 0; i < 3; i++) db.exec((await run()).sql);
  assert.deepEqual(state().map(row => row.festival_id), ['wide']);
  apiItems = [];
  await assert.rejects(run(), /festival_api/);
  apiStatus = 503;
  await assert.rejects(run(), /festival_api/);
  assert.deepEqual(state().map(row => row.festival_id), ['wide']);
  const cli = spawnSync(process.execPath, ['scripts/db/festival_images.mjs', '--only', 'Sensitive Festival Name'], {
    encoding: 'utf8', timeout: 5000,
  });
  assert.equal(cli.status, 1);
  assert.equal(cli.stdout, '');
  assert.deepEqual(JSON.parse(cli.stderr), { error: 'arguments' });
  assert.doesNotMatch(JSON.stringify(test.summary), /Sensitive Festival Name|sunice-festival|https?:\/\//);

  apiStatus = 200;
  imageStatus = 200;
  apiItems = items.map(item => item.festival_id === 'wide' ? {
    ...item,
    next_edition: { date_start: '2031-01-01', date_end: null, source_url: null, event_status: 'scheduled', date_precision: 'day' },
  } : item);
  db.prepare("UPDATE festival_images SET sha = ?, fetched_at = 'old' WHERE festival_id = 'wide'").run('a'.repeat(64));
  for (const id of ['past', 'no-url', 'sns', 'sunice-festival']) add.run(id, 'a'.repeat(64));
  const readRow = db.prepare('SELECT * FROM festival_images WHERE festival_id = ?');
  const past = readRow.get('past');
  const unselected = readRow.get('no-url');
  const stamp = '2030-12-30T00:00:00.000Z';
  seen.clear();
  const changed = await run({
    changed: new Set(['square', 'wide', 'past', 'sunice-festival', 'sns']),
    now: () => {
      assert.equal(seen.size, 0, 'API に接続する前に時刻を決める');
      return new Date(stamp);
    },
  });
  assert.deepEqual(changed.summary, {
    checked: 2, updated: 2, unchanged: 0, reset: 0, removed: 2, failures: {},
  });
  db.exec(changed.sql);
  for (const row of stored) {
    assert.deepEqual({ ...readRow.get(row.festival_id) }, { ...row, fetched_at: stamp });
  }
  assert.deepEqual(readRow.get('past'), past);
  assert.deepEqual(readRow.get('no-url'), unselected);
  assert.equal(readRow.get('sunice-festival'), undefined);
  assert.equal(readRow.get('sns'), undefined);
  assert.ok(!seen.has('never.test/sunice'));

  const newer = '2030-12-31T00:00:00.000Z';
  const squareOnly = { changed: new Set(['square']), now: () => new Date(newer) };
  const before = readRow.get('square');
  const same = await run(squareOnly);
  assert.equal(same.summary.unchanged, 1);
  db.exec(same.sql);
  assert.deepEqual({ ...readRow.get('square') }, { ...before, fetched_at: newer });
  imageStatus = 500;
  for (const failures of [0, 2]) {
    db.prepare("UPDATE festival_images SET failures = ? WHERE festival_id = 'square'").run(failures);
    const previousRow = readRow.get('square');
    const failed = await run(squareOnly);
    assert.deepEqual(failed.summary.failures, { image_http: 1 });
    assert.equal(failed.sql, '');
    assert.deepEqual(readRow.get('square'), previousRow);
  }
  imageStatus = 200;
  const reset = await run(squareOnly);
  assert.equal(reset.summary.reset, 1);
  db.exec(reset.sql);
  assert.deepEqual({ ...readRow.get('square') }, { ...before, fetched_at: newer });
  apiItems = [];
  await assert.rejects(run(squareOnly), /festival_api/);
  seen.clear();
  const empty = await run({ changed: new Set() });
  assert.equal(seen.size, 0);
  assert.deepEqual(empty, {
    summary: { checked: 0, updated: 0, unchanged: 0, reset: 0, removed: 0, failures: {} }, sql: '',
  });

  const changedFile = join(dir, 'changed.json');
  const out = join(dir, 'images.sql');
  function changedCli(...args) {
    return spawnSync(process.execPath, ['scripts/db/festival_images.mjs', '--changed', changedFile, ...args], {
      encoding: 'utf8', timeout: 5000,
    });
  }
  for (const [source, args] of [
    ['{private-input', []],
    ['{"festival_id":"private-input"}', []],
    ['[{"festival_id":"Private Input"}]', []],
    ['[{"festival_id":"private-input","extra":true}]', []],
    ['[{"festival_id":"private-input"}]', ['--only', 'square']],
  ]) {
    await writeFile(changedFile, source);
    const result = changedCli(...args);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr.trim(), '{"error":"arguments"}');
  }
  const missingPath = spawnSync(process.execPath, ['scripts/db/festival_images.mjs', '--changed'], {
    encoding: 'utf8', timeout: 5000,
  });
  assert.equal(missingPath.status, 1);
  assert.equal(missingPath.stdout, '');
  assert.equal(missingPath.stderr.trim(), '{"error":"arguments"}');
  await writeFile(changedFile, '[]');
  await writeFile(out, 'stale');
  const emptyCli = changedCli('--out', out);
  assert.equal(emptyCli.status, 0);
  assert.deepEqual(JSON.parse(emptyCli.stdout), empty.summary);
  assert.equal(await readFile(out, 'utf8'), '');
} finally {
  db.close();
  await rm(dir, { recursive: true, force: true });
}

const changedSql = await readFile(new URL('./db/festival_images_changed.sql', import.meta.url), 'utf8');
const workflow = await readFile(new URL('../.github/workflows/festival-images.yml', import.meta.url), 'utf8');
assert.ok(workflow.includes('$(cat scripts/db/festival_images_changed.sql)'));
assert.match(changedSql, /^(SELECT|WITH)\b/);
const changesDb = new DatabaseSync(':memory:');
try {
  for (const migration of ['0001_init.sql', '0002_festival_images.sql']) {
    changesDb.exec(await readFile(new URL('../migrations/' + migration, import.meta.url), 'utf8'));
  }
  const festival = changesDb.prepare("INSERT INTO festivals (festival_id, name, coverage_tier, owner, updated_at) VALUES (?, 'Fixture', 'directory', 'lp', ?)");
  const edition = changesDb.prepare("INSERT INTO editions (edition_id, festival_id, event_status, owner, updated_at) VALUES (?, ?, 'scheduled', 'lp', ?)");
  const image = changesDb.prepare("INSERT INTO festival_images VALUES (?, 'sha', X'00', 'image', 'page', ?, 0)");
  const recent = '2030-01-03T12:00:00.000Z';
  const old = '2029-12-31 00:00:00';
  const invalid = 'invalid';
  const expected = [];
  for (const [id, updated, fetched, selected, editions = []] of [
    ['inside', '2030-01-01 00:00:00.001', null, true],
    ['boundary-iso', '2030-01-01T00:00:00.000Z', null, true],
    ['boundary-space', '2030-01-01 00:00:00', null, true],
    ['boundary-offset', '2029-12-31T19:00:00.000000-05:00', null, true],
    ['outside', '2030-01-01T00:59:59.999+01:00', null, false],
    ['new', recent, null, true],
    ['edition-only', old, '2030-01-03 19:59:59', true, [recent, invalid, old]],
    ['festival-newer', recent, null, true, [old]],
    ['before-grace', recent, '2030-01-03 19:59:59', true],
    ['at-grace', recent, '2030-01-03T20:00:00.000Z', false],
    ['at-grace-offset', recent, '2030-01-03T15:00:00.000000-05:00', false],
    ['after-grace', recent, '2030-01-03 20:00:00.001', false],
    ['invalid-image', recent, invalid, true],
    ['invalid-edition', recent, null, true, [invalid]],
    ['invalid-festival', invalid, null, true, ['2030-01-03T12:00:00.123456+00:00']],
    ['invalid-both', invalid, null, false, [invalid]],
  ]) {
    festival.run(id, updated);
    if (fetched !== null) image.run(id, fetched);
    editions.forEach((at, index) => edition.run(id + '-' + index, id, at));
    if (selected) expected.push(id);
  }
  // 境界の検査で時計の進み方に依存しないよう、現在時刻だけを固定する。
  const rows = changesDb.prepare(changedSql.replaceAll("'now'", "'2030-01-04 00:00:00'")).all();
  assert.deepEqual(rows.map(row => ({ ...row })).sort((a, b) => a.festival_id.localeCompare(b.festival_id)),
    expected.sort((a, b) => a.localeCompare(b)).map(festival_id => ({ festival_id })));
} finally {
  changesDb.close();
}
console.log('✅ フェス画像取り込み（手元の応答・WebP・SQLite）');
