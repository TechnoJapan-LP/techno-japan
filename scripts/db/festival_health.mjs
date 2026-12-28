import { writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const day = 86_400_000;
const userAgent = 'LinkCheck/1.0';
const redirects = new Set([301, 302, 303, 307, 308]);

function httpUrl(value, base) {
  if (!value) return null;
  try {
    const url = new URL(value, base);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
    url.hash = '';
    return url;
  } catch {
    return null;
  }
}

function hostname(url) {
  return url.hostname.replace(/\.$/, '');
}

function withinHost(host, parent) {
  return host === parent || host.endsWith('.' + parent);
}

function excluded(url) {
  return ['instagram.com', 'facebook.com'].some(domain => withinHost(hostname(url), domain));
}

function differentSite(original, final) {
  const a = hostname(original).replace(/^www\./, '');
  const b = hostname(final).replace(/^www\./, '');
  return !withinHost(a, b) && !withinHost(b, a);
}

const optionalText = value => value === null || typeof value === 'string';

function validItem(item) {
  return item && typeof item.festival_id === 'string' && typeof item.name === 'string'
    && optionalText(item.official_url)
    && [item.next_edition, item.last_edition].every(edition => edition === null
      || (typeof edition === 'object' && !Array.isArray(edition)
        && ['date_start', 'date_end', 'event_status', 'source_url'].every(key => optionalText(edition[key]))));
}

async function readFestivals(fetcher, base, status) {
  const items = [];
  let total;
  let pages;
  for (let page = 1; page <= (pages ?? 1); page++) {
    const url = new URL(`/api/festivals?status=${status}&limit=100&page=${page}`, base);
    const response = await fetcher(url, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('公開 API を読み込めませんでした。');
    }
    const data = await response.json();
    total ??= data?.total;
    pages ??= data?.pages;
    if (!Number.isSafeInteger(total) || total < 0 || data.total !== total
        || data.page !== page || data.limit !== 100 || pages !== Math.ceil(total / 100) || data.pages !== pages
        || !Array.isArray(data.items) || data.items.length !== Math.min(100, total - items.length)
        || !data.items.every(validItem)) {
      throw new Error('公開 API のデータ形式が想定と異なります。');
    }
    items.push(...data.items);
  }
  return items;
}

// 転送先にも同じ上限を適用するため、HTTP リクエストごとに枠を取る。
function limitRequests() {
  const hosts = new Set();
  const queue = [];
  function drain() {
    while (hosts.size < 8) {
      const index = queue.findIndex(entry => !hosts.has(entry.host));
      if (index === -1) return;
      const [{ host, request, resolve, reject }] = queue.splice(index, 1);
      hosts.add(host);
      Promise.resolve().then(request).then(resolve, reject).finally(() => {
        hosts.delete(host);
        drain();
      });
    }
  }
  return (url, request) => new Promise((resolve, reject) => {
    queue.push({ host: hostname(url), request, resolve, reject });
    drain();
  });
}

async function attempt(original, fetcher, request) {
  let url = original;
  let signal;
  try {
    for (let hop = 0; hop <= 20; hop++) {
      const { status, target } = await request(url, async () => {
        signal ??= AbortSignal.timeout(15_000);
        signal.throwIfAborted();
        const response = await fetcher(url, {
          method: 'GET', redirect: 'manual', signal, headers: { 'User-Agent': userAgent },
        });
        const target = response.headers.get('location');
        await response.body?.cancel().catch(() => {});
        return { status: response.status, target };
      });
      if (status >= 200 && status < 300) {
        return differentSite(original, url) ? { type: 'moved', target: url } : null;
      }
      if (!redirects.has(status)) {
        return { type: [404, 410].includes(status) ? 'broken' : 'uncertain', reason: `HTTP ${status}` };
      }
      url = httpUrl(target, url);
      if (!url || excluded(url)) return { type: 'uncertain', reason: '転送先は確認対象外です' };
    }
    return { type: 'uncertain', reason: '転送回数が多すぎます' };
  } catch (error) {
    const code = error.cause?.code ?? error.code;
    if (code === 'ENOTFOUND') return { type: 'broken', reason: 'サイトのアドレスが見つかりません' };
    return {
      type: 'uncertain',
      reason: signal?.aborted || error.name === 'TimeoutError' ? '応答が時間内にありませんでした' : 'サイトに接続できませんでした',
    };
  }
}

function plain(value) {
  return String(value ?? '—').replace(/[\p{Cc}\u2028\u2029]/gu, ' ')
    .replace(/[&<>"'`|\[\]\\*_~!():#+=@.$\-]/g, char => `&#${char.charCodeAt(0)};`);
}

function link(url) {
  if (!url) return '—';
  const destination = url.href.replace(/[&<>|\\]/g, char => `&#${char.charCodeAt(0)};`);
  return `[${plain(url.href)}](<${destination}>)`;
}

function dates(edition) {
  return [edition?.date_start, edition?.date_end].filter(Boolean).join(' 〜 ') || '—';
}

function section(title, rows) {
  if (!rows.length) return `## ${title}\n\nなし\n`;
  return [
    `## ${title}`, '',
    '| フェス名 | ID | 日程 | URL | 理由 |',
    '| --- | --- | --- | --- | --- |',
    ...rows.map(row => `| ${row.join(' | ')} |`), '',
  ].join('\n');
}

export async function festivalHealth({
  base = 'https://techno-japan.media', fetcher = globalThis.fetch, now = () => new Date(), pause = delay,
} = {}) {
  const [upcoming, past] = await Promise.all(['upcoming', 'past'].map(status => readFestivals(fetcher, base, status)));
  if (!upcoming.length) throw new Error('開催予定のフェスが0件でした。');
  const links = new Map();
  const skipped = new Set();
  for (const item of upcoming) {
    for (const value of [item.official_url, item.next_edition?.source_url]) {
      const url = httpUrl(value);
      if (!url) continue;
      if (excluded(url)) {
        skipped.add(url.href);
        continue;
      }
      if (!links.has(url.href)) links.set(url.href, { url, items: new Map() });
      links.get(url.href).items.set(item.festival_id, item);
    }
  }

  const request = limitRequests();
  const checked = await Promise.all([...links.values()].map(async ({ url, items }) => {
    let result = await attempt(url, fetcher, request);
    if (result && result.type !== 'moved') {
      await pause(300);
      result = await attempt(url, fetcher, request);
    }
    if (!result) return null;
    const festivals = [...items.values()];
    return {
      type: result.type,
      row: [
        festivals.map(item => plain(item.name)).join('、'),
        festivals.map(item => plain(item.festival_id)).join('、'),
        festivals.map(item => plain(dates(item.next_edition))).join('、'),
        link(url), result.target ? `転送先：${link(result.target)}` : result.reason,
      ],
    };
  }));
  const rows = type => checked.filter(item => item?.type === type).map(item => item.row);
  const broken = rows('broken');
  const uncertain = rows('uncertain');
  const moved = rows('moved');

  const today = Math.floor((now().getTime() + 9 * 3_600_000) / day);
  const settled = new Set(['held', 'cancelled', 'postponed']);
  const pending = [];
  let older = 0;
  for (const item of past) {
    const edition = item.last_edition;
    if (!edition || settled.has(edition.event_status)) continue;
    const end = edition.date_end || edition.date_start;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(end)) continue;
    const time = Date.parse(end + 'T00:00:00Z');
    if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== end) continue;
    const age = today - time / day;
    if (age > 90) older++;
    else if (age > 0) pending.push({ item, edition, age });
  }
  pending.sort((a, b) => a.age - b.age);
  const pendingByUrl = new Map();
  for (const { item, edition } of pending) {
    const url = httpUrl(edition.source_url) ?? httpUrl(item.official_url);
    const key = url?.href ?? item;
    if (!pendingByUrl.has(key)) pendingByUrl.set(key, { url, entries: [] });
    pendingByUrl.get(key).entries.push({ item, edition });
  }
  const summary = `開催予定 ${upcoming.length}件 / 過去 ${past.length}件 / 確認したURL ${links.size}件 / SNS対象外 ${skipped.size}件 / リンク切れ ${broken.length}件 / 機械では確認できず ${uncertain.length}件 / 別のサイトへ転送 ${moved.length}件 / 終了後の結果が未確認 ${pending.length}件 / 90日より前の未確認 ${older}件`;
  return [
    summary, '',
    section('リンク切れ', broken),
    section('機械では確認できず', uncertain),
    section('別のサイトへ転送', moved),
    section('終了後の結果が未確認', [...pendingByUrl.values()].map(({ url, entries }) => [
      entries.map(({ item }) => plain(item.name)).join('、'),
      entries.map(({ item }) => plain(item.festival_id)).join('、'),
      entries.map(({ edition }) => plain(dates(edition))).join('、'),
      link(url), '開催・中止・延期のいずれかを確認できていません',
    ])),
  ].join('\n');
}

async function main() {
  try {
    const { values } = parseArgs({ options: { base: { type: 'string' }, out: { type: 'string' } } });
    const report = await festivalHealth({ base: values.base });
    if (values.out) await writeFile(values.out, report);
    process.stdout.write(report);
  } catch {
    console.error('フェス情報の日次チェックを完了できませんでした。');
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();

export { excluded, hostname, httpUrl, limitRequests, readFestivals, redirects, userAgent };
