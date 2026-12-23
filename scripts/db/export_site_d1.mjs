#!/usr/bin/env node

import { readFileSync } from 'node:fs';

function readLP(path) {
  return readFileSync(new URL(`../../LP/${path}`, import.meta.url), 'utf8');
}

function items(name) {
  const { items: records } = JSON.parse(readLP(`data/${name}.json`));
  if (!Array.isArray(records)) throw new Error(`${name}.json に items がありません`);
  return records;
}

// export_site_festivals.mjs と同様、自リポジトリの生成物から配列だけを評価する。
const data = readLP('data.js');
const start = data.indexOf('const ARTICLES = [');
if (start < 0) throw new Error('const ARTICLES が見つかりません');
const arrayStart = data.indexOf('[', start);
const end = data.indexOf('\n];', arrayStart);
if (end < 0) throw new Error('ARTICLES の終端が見つかりません');
const articles = new Function(`return ${data.slice(arrayStart, end + 2)}`)()
  .filter(({ status }) => !status || status === 'published')
  .map(({ id, festivalId }) => ({ id, festivalId: festivalId ?? null }));

process.stdout.write(`${JSON.stringify({
  festivals: items('festivals'),
  editions: items('editions'),
  lineups: items('lineups'),
  articles,
})}\n`);
