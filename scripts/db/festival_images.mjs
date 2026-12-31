import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';

import { excluded, hostname, httpUrl, limitRequests, readFestivals, redirects, userAgent } from './festival_health.mjs';
import overrides from '../../cloudflare/festival-image-overrides.json' with { type: 'json' };

const baseUrl = 'https://techno-japan.media';
const limits = { api: 2_000_000, page: 2_000_000, robots: 512_000, image: 10_000_000 };
const validId = id => typeof id === 'string' && /^[a-z0-9-]+$/.test(id);
class Failure extends Error {}

const blocked = new BlockList();
for (const [address, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 3],
]) blocked.addSubnet(address, bits);
for (const [address, bits] of [
  ['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20],
]) blocked.addSubnet(address, bits, 'ipv6');

export function publicAddress(address) {
  const family = isIP(address);
  if (family === 4) return !blocked.check(address);
  if (family !== 6 || address.includes('%')) return false;
  const canonical = new URL(`http://[${address}]/`).hostname.slice(1, -1);
  const mapped = /^::ffff:([\da-f]+):([\da-f]+)$/.exec(canonical);
  if (mapped) {
    const hi = parseInt(mapped[1], 16);
    const lo = parseInt(mapped[2], 16);
    return publicAddress([hi >> 8, hi & 255, lo >> 8, lo & 255].join('.'));
  }
  return /^[23][\da-f]{3}:/.test(canonical) && !blocked.check(canonical, 'ipv6');
}

function target(value, base) {
  const url = httpUrl(value, base);
  if (!url || url.href.length > 8192 || excluded(url) || (url.port && !['80', '443'].includes(url.port))) return null;
  const host = hostname(url).replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || (isIP(host) && !publicAddress(host))) return null;
  return url;
}

export function pinnedLookup(resolve = lookup) {
  return (host, options, done) => {
    resolve(host, { all: true }).then(addresses => {
      if (!addresses.length || addresses.some(({ address, family }) =>
        family !== isIP(address) || !publicAddress(address))) throw new Failure('address');
      if (options.all) done(null, addresses);
      else done(null, addresses[0].address, addresses[0].family);
    }).catch(done);
  };
}

function collect(stream, limit) {
  return (async () => {
    let size = 0;
    const chunks = [];
    for await (const chunk of stream) {
      size += chunk.length;
      if (size > limit) throw new Failure('too_large');
      chunks.push(chunk);
    }
    return Buffer.concat(chunks, size);
  })();
}

export async function readBody(res, limit) {
  const encoding = String(res.headers['content-encoding'] ?? 'identity').trim().toLowerCase();
  if (encoding === 'identity') return collect(res, limit);
  const decoders = { gzip: createGunzip, deflate: createInflate, br: createBrotliDecompress };
  if (!Object.hasOwn(decoders, encoding)) throw new Failure('encoding');
  const output = decoders[encoding]();
  const decoded = collect(output, limit);
  let received = 0;
  res.on('data', chunk => {
    received += chunk.length;
    if (received > limit) res.destroy(new Failure('too_large'));
  });
  res.once('error', error => output.destroy(error));
  res.pipe(output);
  return decoded;
}

export function connect(url, { signal, limit }) {
  if (!target(url)) throw new Failure('address');
  return new Promise((resolve, reject) => {
    const secure = url.protocol === 'https:';
    const req = (secure ? https : http).get(url, {
      agent: false, signal, lookup: pinnedLookup(),
      headers: { 'User-Agent': userAgent, 'Accept-Encoding': 'gzip, deflate, br' },
    }, async res => {
      const { statusCode: status, headers } = res;
      try {
        const body = status >= 200 && status < 300 ? await readBody(res, limit) : Buffer.alloc(0);
        resolve({ status, location: headers.location, body });
      } catch (error) {
        reject(error);
      } finally {
        res.destroy();
      }
    });
    const timer = setTimeout(() => req.destroy(new Failure('timeout')), 5000);
    req.once('socket', socket => socket.once(secure ? 'secureConnect' : 'connect', () => clearTimeout(timer)));
    req.once('close', () => clearTimeout(timer));
    req.on('error', reject);
  });
}

function robotsPath(value) {
  return encodeURI(value).replace(/%25([\da-f]{2})/gi, (_, hex) => {
    const char = String.fromCharCode(parseInt(hex, 16));
    return /[\w.~\-]/.test(char) ? char : '%' + hex.toUpperCase();
  });
}

export function robotsRules(text) {
  const groups = [];
  let group;
  for (const line of text.split(/\r?\n/)) {
    const field = /^\s*([^:]+):\s*(.*?)\s*$/.exec(line.split('#', 1)[0]);
    if (!field) continue;
    const [, rawKey, value] = field;
    const key = rawKey.trim().toLowerCase();
    if (key === 'user-agent') {
      if (!group || group.rules.length) groups.push(group = { agents: [], rules: [] });
      group.agents.push(value.toLowerCase());
    } else if (group && ['allow', 'disallow'].includes(key)) {
      group.rules.push({ key, value });
    }
  }
  const agent = userAgent.split('/')[0].toLowerCase();
  const specific = groups.filter(group => group.agents.includes(agent));
  const selected = specific.length ? specific : groups.filter(group => group.agents.includes('*'));
  const rules = selected.flatMap(group => group.rules).filter(rule => rule.value).map(({ key, value }) => {
    const end = value.endsWith('$');
    const pattern = robotsPath(end ? value.slice(0, -1) : value);
    return {
      parts: pattern.split(/\*+/), end, allow: key === 'allow',
      length: pattern.replace(/\*|%[\da-f]{2}/gi, token => token === '*' ? '' : 'x').length,
    };
  }).sort((a, b) => b.length - a.length || Number(b.allow) - Number(a.allow));

  return url => {
    const path = robotsPath(url.pathname + url.search);
    return rules.find(rule => matchesRobots(path, rule))?.allow ?? true;
  };
}

function matchesRobots(path, { parts, end }) {
  if (!path.startsWith(parts[0])) return false;
  if (parts.length === 1) return !end || path === parts[0];
  let offset = parts[0].length;
  const last = parts.at(-1);
  const boundary = end ? path.length - last.length : path.length;
  if (end && !path.endsWith(last)) return false;
  for (const part of parts.slice(1, end ? -1 : undefined)) {
    const index = path.indexOf(part, offset);
    if (index < 0) return false;
    offset = index + part.length;
  }
  return offset <= boundary;
}

function crawler(request = connect) {
  const limited = limitRequests();
  const robotFiles = new Map();

  async function get(original, kind, signal = AbortSignal.timeout(15_000)) {
    let url = original;
    for (let hop = 0; hop <= 5; hop++) {
      if (!target(url)) throw new Failure('target');
      if (['page', 'image'].includes(kind)) {
        const host = hostname(url);
        if (!robotFiles.has(host)) {
          robotFiles.set(host, get(new URL('/robots.txt', url), 'robots').then(({ status, body }) => {
            if (status >= 400 && status < 500) return () => true;
            if (status >= 200 && status < 300) return robotsRules(body.toString('utf8'));
            throw new Failure('robots_unavailable');
          }).catch(() => { throw new Failure('robots_unavailable'); }));
        }
        if (!(await robotFiles.get(host))(url)) throw new Failure('robots_denied');
      }
      const result = await limited(url, () => {
        signal.throwIfAborted();
        return request(url, { signal, limit: limits[kind] });
      });
      if (!redirects.has(result.status)) {
        if (result.body.length > limits[kind]) throw new Failure('too_large');
        return { ...result, url };
      }
      const redirected = httpUrl(result.location, url);
      if (kind === 'page' && redirected && excluded(redirected)) throw new Failure('social_page');
      const next = target(redirected);
      if (kind === 'api' && next?.origin !== original.origin) throw new Failure('api_redirect');
      url = next;
    }
    throw new Failure('redirect_limit');
  }

  return get;
}

function python(args, input, maxBuffer) {
  return new Promise((resolve, reject) => {
    const child = execFile('python3', args, { encoding: 'buffer', maxBuffer, timeout: 15_000 },
      (error, stdout) => error ? reject(error) : resolve(stdout));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

const metaParser = `
import json, sys
from html.parser import HTMLParser
class Meta(HTMLParser):
    def __init__(self):
        super().__init__()
        self.images = [[], []]
    def handle_starttag(self, tag, attrs):
        if tag != 'meta':
            return
        attrs = dict(attrs)
        for attr in ('property', 'name'):
            key = (attrs.get(attr) or '').strip().lower()
            value = (attrs.get('content') or '').strip()
            if not value:
                continue
            if key in ('og:image', 'og:image:secure_url', 'og:image:url'):
                self.images[0].append(value)
            elif key == 'twitter:image':
                self.images[1].append(value)
parser = Meta()
parser.feed(sys.stdin.buffer.read().decode('utf-8', 'replace'))
print(json.dumps(parser.images[0] + parser.images[1]))
`;
const converter = fileURLToPath(new URL('./festival_image_convert.py', import.meta.url));
const sqlText = value => "'" + value.replaceAll("'", "''") + "'";
const deleteRow = id => `DELETE FROM festival_images WHERE festival_id = ${sqlText(id)};\n`;

function existingState(rows) {
  if (!Array.isArray(rows)) throw new Failure('state');
  const state = new Map();
  for (const row of rows) {
    if (!validId(row?.festival_id) || state.has(row.festival_id) || !/^[a-f0-9]{64}$/.test(row.sha)
        || typeof row.source_image_url !== 'string' || ![0, 1, 2].includes(row.failures)) throw new Failure('state');
    state.set(row.festival_id, row);
  }
  return state;
}

export async function festivalImages({
  base = baseUrl, request = connect, previous = [], only, changed, previewDir, now = () => new Date(),
} = {}) {
  if (only && changed) throw new Failure('arguments');
  const summary = { checked: 0, updated: 0, unchanged: 0, reset: 0, removed: 0, failures: {} };
  if (changed?.size === 0) return { summary, sql: '' };
  const state = existingState(previous);
  const get = crawler(request);
  const stamp = now().toISOString();
  const items = await readFestivals(async (url, { signal }) => {
    const reply = await get(url, 'api', signal);
    return new Response(reply.body, { status: reply.status });
  }, base, 'upcoming').catch(() => { throw new Failure('festival_api'); });
  const ids = new Set(items.map(item => item.festival_id));
  if (!items.length || ids.size !== items.length || !items.every(item => validId(item.festival_id))) {
    throw new Failure('festival_api');
  }
  if (previewDir) await mkdir(previewDir, { recursive: true });
  const sql = [];
  function remove(id) {
    if (!state.has(id)) return;
    summary.removed++;
    if (!only) sql.push(deleteRow(id));
  }

  if (!only && !changed) for (const id of state.keys()) if (!ids.has(id)) remove(id);
  const selection = changed ?? only;
  const selected = items.filter(item => !selection || selection.has(item.festival_id));
  let index = 0;
  async function worker() {
    while (index < selected.length) {
      const item = selected[index++];
      const id = item.festival_id;
      const override = Object.hasOwn(overrides, id) ? overrides[id] : null;
      const page = item.has_page ? target(item.page_url, base) : target(item.official_url);
      if (override === 'none' || !page || (item.has_page && page.origin !== new URL(base).origin)) {
        remove(id);
        continue;
      }
      const old = state.get(id);
      summary.checked++;
      let webp;
      let image;
      let finalPage = page;
      try {
        let link;
        if (override) {
          link = target(override);
        } else {
          const reply = await get(page, 'page');
          if (reply.status < 200 || reply.status >= 300) throw new Failure('page_http');
          finalPage = reply.url;
          const candidates = JSON.parse(await python(['-c', metaParser], reply.body, limits.page * 8));
          link = candidates.map(value => target(value, finalPage)).find(Boolean);
        }
        if (!link) throw new Failure('image_url');
        image = await get(link, 'image');
        if (image.status < 200 || image.status >= 300) throw new Failure('image_http');
        webp = await python([converter], image.body, 30_000).catch(() => { throw new Failure('conversion'); });
      } catch (error) {
        const reason = error instanceof Failure ? error.message : 'connection_or_parse';
        if (reason === 'social_page') {
          remove(id);
          continue;
        }
        summary.failures[reason] = (summary.failures[reason] ?? 0) + 1;
        if (changed) continue;
        if (old?.failures === 2) remove(id);
        else if (old && !only) sql.push(`UPDATE festival_images SET failures = failures + 1 WHERE festival_id = ${sqlText(id)};\n`);
        continue;
      }
      if (previewDir) await writeFile(join(previewDir, id + '.webp'), webp);
      const sha = createHash('sha256').update(webp).digest('hex');
      if (sha === old?.sha) {
        if (old.failures) summary.reset++;
        else summary.unchanged++;
        if (!only && (changed || old.failures)) {
          const fetchedAt = changed ? `, fetched_at = ${sqlText(stamp)}` : '';
          sql.push(`UPDATE festival_images SET failures = 0${fetchedAt} WHERE festival_id = ${sqlText(id)};\n`);
        }
      } else {
        summary.updated++;
        if (!only) {
          const values = [id, sha].map(sqlText).concat(`X'${webp.toString('hex')}'`,
            [image.url.href, finalPage.href, stamp].map(sqlText));
          sql.push(`INSERT INTO festival_images (festival_id, sha, image, source_image_url, source_page_url, fetched_at)
VALUES (${values.join(', ')}) ON CONFLICT(festival_id) DO UPDATE SET sha=excluded.sha, image=excluded.image,
source_image_url=excluded.source_image_url, source_page_url=excluded.source_page_url, fetched_at=excluded.fetched_at, failures=0;\n`);
        }
      }
    }
  }
  await Promise.all(Array.from({ length: 8 }, worker));
  if (sql.some(statement => Buffer.byteLength(statement) > 100_000)) throw new Failure('sql_size');
  return { summary, sql: sql.join('') };
}

async function main() {
  try {
    const { values } = parseArgs({ options: {
      previous: { type: 'string' }, out: { type: 'string' }, only: { type: 'string' },
      changed: { type: 'string' }, 'preview-dir': { type: 'string' },
    } });
    const only = values.only === undefined ? undefined : new Set(values.only.split(','));
    if (only && ![...only].every(validId)) throw new Failure('arguments');
    let changed;
    if (values.changed !== undefined) {
      if (only) throw new Failure('arguments');
      const rows = await readFile(values.changed, 'utf8').then(JSON.parse).catch(() => {
        throw new Failure('arguments');
      });
      if (!Array.isArray(rows) || !rows.every(row => validId(row?.festival_id) && Object.keys(row).length === 1)) {
        throw new Failure('arguments');
      }
      changed = new Set(rows.map(row => row.festival_id));
    }
    const previous = values.previous ? JSON.parse(await readFile(values.previous, 'utf8')) : [];
    const { summary, sql } = await festivalImages({ previous, only, changed, previewDir: values['preview-dir'] });
    if (!only && values.out) await writeFile(values.out, sql, { mode: 0o600 });
    console.log(JSON.stringify(summary));
  } catch (error) {
    const changedArgError = error.code?.startsWith('ERR_PARSE_ARGS_')
      && process.argv.slice(2).some(arg => arg === '--changed' || arg.startsWith('--changed='));
    const reason = error instanceof Failure ? error.message : changedArgError ? 'arguments' : 'input_or_output';
    console.error(JSON.stringify({ error: reason }));
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
