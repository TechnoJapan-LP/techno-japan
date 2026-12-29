import { readFile, rename, writeFile, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { publicEventFestival, parseEvents, withArticleFestivalIds } from '../LP/article-shortcodes.js';

const dataUrl = new URL('../LP/data.js', import.meta.url);
const snapshotUrl = new URL('../LP/data/article-festivals.json', import.meta.url);

export async function refreshArticleFestivals({ source, output, request = fetch, missingOnly = false }) {
  const { FESTIVALS, ARTICLES } = runInNewContext(source + '\n;({ FESTIVALS, ARTICLES })');
  const local = new Set(FESTIVALS.map(row => row.id));
  const ids = new Set();
  for (const article of ARTICLES) {
    if (String(article.status || '').toLowerCase() === 'draft') continue;
    for (const body of [article.body, article.body_en]) {
      for (const { festivalId } of parseEvents(withArticleFestivalIds(body, article.id))) {
        if (festivalId && !local.has(festivalId)) ids.add(festivalId);
      }
    }
  }
  let previous;
  try {
    previous = await readFile(output, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const cached = JSON.parse(previous || '{}');
  const records = Object.create(null);
  for (const id of [...ids].sort()) {
    if (missingOnly && Object.hasOwn(cached, id)) {
      records[id] = cached[id];
      continue;
    }
    try {
      const response = await request(`https://techno-japan.media/api/festivals/${id}`, {
        signal: AbortSignal.timeout(15000),
        headers: { Accept: 'application/json' },
      });
      if (response.status === 404) {
        console.warn(`::warning::${id}: 公開 API が HTTP 404 を返しました。スナップショットから除外します。`);
        continue;
      }
      if (!response.ok) throw new Error(`公開 API が HTTP ${response.status} を返しました`);
      const data = await response.json();
      if (data.festival_id !== id || typeof data.has_page !== 'boolean' || !Array.isArray(data.editions)) {
        throw new Error('公開 API の応答形式が不正です');
      }
      records[id] = publicEventFestival(data);
    } catch (error) {
      if (Object.hasOwn(cached, id)) records[id] = cached[id];
      console.warn(`::warning::${id}: ${error.message}`);
    }
  }
  const next = JSON.stringify(records, null, 2) + '\n';
  if (next === previous) return false;
  const temporary = new URL(output.href + '.' + randomUUID() + '.tmp');
  try {
    await writeFile(temporary, next, { flag: 'wx' });
    await rename(temporary, output);
  } finally {
    await rm(temporary, { force: true });
  }
  return true;
}

if (process.argv[1]?.endsWith('/fetch-article-festivals.mjs')) {
  const changed = await refreshArticleFestivals({
    source: await readFile(dataUrl, 'utf8'),
    output: snapshotUrl,
    missingOnly: process.argv.includes('--missing-only'),
  });
  console.log(changed ? '記事フェスのスナップショットを更新しました' : '記事フェスの変更はありません');
}
