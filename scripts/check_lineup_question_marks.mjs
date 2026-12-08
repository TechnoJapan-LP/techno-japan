#!/usr/bin/env node
/* 未登録アクト用のCMS表示マーカーが保存・生成物へ漏れないことを検査する。 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeLineupRowMarkers, normalizeLineupRows, stripLeadingLineupMarkers } from './lineup-label-resolution.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
assert.equal(stripLeadingLineupMarkers('?Maywa Denki'), 'Maywa Denki');
assert.equal(stripLeadingLineupMarkers('Maywa Denki'), 'Maywa Denki');
assert.equal(stripLeadingLineupMarkers('??Maywa Denki'), 'Maywa Denki');

const untouchedRow = { EDITION_ID: 'demo-2026', ARTIST_ID: 'demo', SET_TYPE: 'dj' };
assert.strictEqual(normalizeLineupRowMarkers(untouchedRow), untouchedRow);
assert.deepEqual(normalizeLineupRowMarkers(untouchedRow), untouchedRow);
const untouchedRows = [untouchedRow];
assert.strictEqual(normalizeLineupRows(untouchedRows), untouchedRows);
const untouchedPartsRow = { ACT_PARTS: [{ id: 'demo' }] };
assert.strictEqual(normalizeLineupRowMarkers(untouchedPartsRow), untouchedPartsRow);
assert.strictEqual(normalizeLineupRowMarkers(untouchedPartsRow).ACT_PARTS, untouchedPartsRow.ACT_PARTS);
const markedRow = { ACT_LABEL: '?Demo', ACT_PARTS: [{ name: '?Part' }, { id: 'unchanged' }] };
const normalizedMarkedRow = normalizeLineupRowMarkers(markedRow);
assert.notStrictEqual(normalizedMarkedRow, markedRow);
assert.equal(normalizedMarkedRow.ACT_LABEL, 'Demo');
assert.equal(normalizedMarkedRow.ACT_PARTS[0].name, 'Part');
assert.strictEqual(normalizedMarkedRow.ACT_PARTS[1], markedRow.ACT_PARTS[1]);

const dirs = [path.join(root, 'LP/festivals'), path.join(root, 'LP/en/festivals')];
const failures = [];
for (const directory of dirs) {
  for (const file of fs.readdirSync(directory).filter((name) => name.endsWith('.html'))) {
    const html = fs.readFileSync(path.join(directory, file), 'utf8');
    const sections = html.matchAll(/<section\b[^>]*class\s*=\s*["'][^"']*\b(?:festival-)?lineups?\b[^"']*["'][^>]*>([\s\S]*?)<\/section>/gi);
    for (const match of sections) {
      if (/>\?[A-Za-z]/.test(match[1])) failures.push(`${path.relative(root, path.join(directory, file))}`);
    }
  }
}
assert.deepEqual(failures, [], `LINEUPに先頭 ? が残っています: ${failures.join(', ')}`);
console.log('LINEUP先頭 ? 検査: 単体3件・詳細ページ全件 OK');
