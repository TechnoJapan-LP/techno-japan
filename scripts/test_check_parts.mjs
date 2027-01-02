#!/usr/bin/env node
/* 長い検査の分割が、1件も抜かず重ねない事と、preflight が全部の組を流す事を確かめる。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { readPart, takePart } from './lib/check-part.mjs';

assert.deepEqual(readPart([]), { index: 1, count: 1 });
assert.deepEqual(readPart(['--part=2/4']), { index: 2, count: 4 });
for (const bad of [['--part=0/4'], ['--part=5/4'], ['--part'], ['--part=1'], ['--part=1/2', '--part=2/2']]) {
  assert.throws(() => readPart(bad), /--part/, String(bad));
}
const list = Array.from({ length: 41 }, (_, i) => i);
for (const count of [1, 3, 4]) {
  const all = Array.from({ length: count }, (_, i) => takePart(list, { index: i + 1, count })).flat();
  assert.deepEqual(all.sort((a, b) => a - b), list, `${count}組に抜けか重なりがある`);
}
assert.throws(() => takePart([1], { index: 2, count: 2 }), /見るものがありません/);

// 書いてある組の数と、流す組の数が食い違わない事。
const preflight = fs.readFileSync(new URL('./preflight.sh', import.meta.url), 'utf8');
const loops = [...preflight.matchAll(/for part in ([\d ]+); do\s+run_timeout \d+ "[^"]*\$\{part\}\/(\d+)[^"]*"\s+node (scripts\/\S+) --part="\$\{part\}\/(\d+)"/g)];
assert.deepEqual(loops.map((m) => m[3]).sort(), ['scripts/check_contrast_theme.mjs', 'scripts/check_hub_cls.mjs']);
for (const [, parts, shown, file, count] of loops) {
  assert.equal(shown, count, file);
  assert.deepEqual(parts.split(' ').map(Number), Array.from({ length: Number(count) }, (_, i) => i + 1), `${file}: 流す組に抜けがある`);
}
assert.equal([...preflight.matchAll(/--part=/g)].length, loops.length, '読み取れない分割の書き方がある');
console.log('✅ 長い検査の分割: 抜け・重なり・空の組なし、preflight は全部の組を流す');
