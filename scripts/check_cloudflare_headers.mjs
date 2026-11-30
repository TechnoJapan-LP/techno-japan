#!/usr/bin/env node

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildHeaders } from './build-cloudflare-headers.mjs';

function parseHeaders(text) {
  return text.trim().split(/\n\s*\n/).map((block) => {
    const lines = block.split('\n');
    const headers = new Map();
    for (const line of lines.slice(1)) {
      const separator = line.indexOf(':');
      if (separator !== -1) headers.set(line.slice(0, separator).trim().toLowerCase(), line.slice(separator + 1).trim());
    }
    return { pattern: lines[0].trim(), headers };
  });
}

function matches(pattern, pathname) {
  return pattern.endsWith('*')
    ? pathname.startsWith(pattern.slice(0, -1))
    : pattern === pathname;
}

function patternsOverlap(left, right) {
  const leftSplat = left.endsWith('*');
  const rightSplat = right.endsWith('*');
  if (!leftSplat && !rightSplat) return left === right;
  if (leftSplat && rightSplat) {
    const leftPrefix = left.slice(0, -1);
    const rightPrefix = right.slice(0, -1);
    return leftPrefix.startsWith(rightPrefix) || rightPrefix.startsWith(leftPrefix);
  }
  const exact = leftSplat ? right : left;
  const splat = leftSplat ? left : right;
  return exact.startsWith(splat.slice(0, -1));
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const rules = parseHeaders(buildHeaders({ lpDir: path.resolve('LP') }));
const cacheRules = rules.filter((rule) => rule.headers.has('cache-control'));
const longCache = (pathname) => cacheRules.some((rule) => matches(rule.pattern, pathname) && rule.headers.get('cache-control').includes('immutable'));

for (const pathname of ['/data.js', '/data-hub.js', '/sw.js', '/cms.html', '/index.html']) {
  assert(!longCache(pathname), `${pathname} must not have a long-cache rule`);
}
for (const pathname of ['/common.js', '/common.css', '/cms.js']) {
  assert(longCache(pathname), `${pathname} must have an immutable rule`);
}
for (let i = 0; i < cacheRules.length; i += 1) {
  for (let j = i + 1; j < cacheRules.length; j += 1) {
    assert(!patternsOverlap(cacheRules[i].pattern, cacheRules[j].pattern),
      `overlapping Cache-Control rules: ${cacheRules[i].pattern} and ${cacheRules[j].pattern}`);
  }
}
assert(rules.length <= 100, `too many Cloudflare header rules: ${rules.length}`);

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cloudflare-headers-'));
try {
  fs.writeFileSync(path.join(tempDir, 'unversioned.js'), 'console.log("unversioned.js");');
  fs.writeFileSync(path.join(tempDir, 'versioned.js'), 'console.log("versioned.js?v=1");');
  fs.writeFileSync(path.join(tempDir, 'page.html'), '<script src="unversioned.js"></script><script src="versioned.js?v=1"></script>');
  const pseudoRules = parseHeaders(buildHeaders({ lpDir: tempDir }));
  assert(!pseudoRules.some((rule) => rule.pattern === '/unversioned.js'), '?vなし参照のJSが除外されていない');
  assert(pseudoRules.some((rule) => rule.pattern === '/versioned.js'), '?v付きだけのJSにimmutableが付いていない');
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true });
}

console.log('✅ Cloudflare headers');
