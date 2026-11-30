#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const IMMUTABLE = 'public, max-age=31536000, immutable';
const IMAGE_CACHE = 'public, max-age=86400, stale-while-revalidate=604800';
const ALWAYS_EXCLUDED = new Set(['data.js', 'data-hub.js', 'sw.js']);

function listFiles(dir) {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...listFiles(fullPath));
    else files.push(fullPath);
  }
  return files.sort();
}

function hasUnversionedReference(text, fileName) {
  const escaped = fileName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const reference = new RegExp(`(?:^|[^A-Za-z0-9_.-])${escaped}(?=$|[^A-Za-z0-9_.-])`, 'g');
  let match;
  while ((match = reference.exec(text)) !== null) {
    const end = match.index + match[0].length;
    const afterName = text.slice(end);
    if (!afterName.startsWith('?v=')) return true;
  }
  return false;
}

function removeComments(text) {
  return text
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[\s;{}])\/\/[^\n]*/gm, '$1');
}

function appendRule(output, pattern, headers) {
  output.push(pattern);
  for (const [name, value] of Object.entries(headers)) output.push(`  ${name}: ${value}`);
  output.push('');
}

export function buildHeaders({ lpDir }) {
  const root = path.resolve(lpDir);
  const allFiles = listFiles(root);
  const sourceFiles = allFiles.filter((file) => /\.(?:html|js)$/i.test(file));
  const sourceText = sourceFiles
    .map((file) => removeComments(fs.readFileSync(file, 'utf8')))
    .join('\n');
  const directAssets = fs.readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.(?:js|css)$/i.test(entry.name))
    .map((entry) => entry.name)
    .sort();

  const output = [];
  appendRule(output, '/*', {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
  });
  appendRule(output, '/cms.html', {
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy': "frame-ancestors 'none'",
  });
  appendRule(output, '/vendor/*', { 'Cache-Control': IMMUTABLE });
  appendRule(output, '/fonts/*', { 'Cache-Control': IMMUTABLE });
  appendRule(output, '/images/*', { 'Cache-Control': IMAGE_CACHE });

  for (const fileName of directAssets) {
    if (ALWAYS_EXCLUDED.has(fileName)) {
      process.stderr.write(`[cloudflare headers] exclude /${fileName}: Publish or Service Worker content changes\n`);
      continue;
    }
    if (hasUnversionedReference(sourceText, fileName)) {
      process.stderr.write(`[cloudflare headers] exclude /${fileName}: found a reference without ?v=\n`);
      continue;
    }
    appendRule(output, `/${fileName}`, { 'Cache-Control': IMMUTABLE });
  }

  return `${output.join('\n').trimEnd()}\n`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const outputPath = path.resolve(process.argv[2] || path.join('LP', '_headers'));
  fs.writeFileSync(outputPath, buildHeaders({ lpDir: path.resolve('LP') }), 'utf8');
}
