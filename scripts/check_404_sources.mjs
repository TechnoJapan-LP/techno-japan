// 404 を自分で増やさないための検査（2027-01 の Search Console の404整理）。
// 1) 静的HTMLに href="/…${…}" / src="/…${…}" を書くと、Google が置き換え前の文字列をURLとして拾う。
// 2) 404.html はどの階層でも開くので、相対リンクだとボタンの先も404になる。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const LP = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'LP');
const errors = [];
const files = fs.readdirSync(LP, { recursive: true }).filter((file) => file.endsWith('.html') && file !== 'cms.html');
if (files.length < 100) throw new Error(`HTML が少なすぎます: ${files.length}件`);
for (const file of files) {
  const html = fs.readFileSync(path.join(LP, file), 'utf8');
  for (const [match] of html.matchAll(/\b(?:href|src)="\/[^"]*\$\{[^"]*"/g)) errors.push(`${file}: ${match}`);
}
const links = [...fs.readFileSync(path.join(LP, '404.html'), 'utf8').matchAll(/\b(?:href|src)="([^"]*)"/g)].map((m) => m[1]);
if (links.length < 10) throw new Error('404.html のリンクを読めません');
for (const link of links) if (!/^(?:\/|#|https?:|data:|mailto:)/.test(link)) errors.push(`404.html: 相対リンク ${link}`);

if (errors.length) { console.error(errors.join('\n')); process.exit(1); }
console.log(`✅ 404 の元になるリンクなし（HTML ${files.length}件）`);
