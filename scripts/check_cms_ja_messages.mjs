import fs from 'node:fs';

const source = fs.readFileSync('LP/cms.js', 'utf8');
const lines = source.split('\n');
const japanese = /[\u3040-\u30ff\u3400-\u9fff]/;
const asciiRun = /[A-Za-z]{3,}/;
const findings = [];

let inBlockComment = false;
function stringLiterals(line) {
  const literals = [];
  let quote = null;
  let value = '';
  let raw = '';
  let escaped = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    const next = line[i + 1];
    if (inBlockComment) {
      if (ch === '*' && next === '/') { inBlockComment = false; i++; }
      continue;
    }
    if (!quote && ch === '/' && next === '*') {
      inBlockComment = true; i++; continue;
    }
    if (!quote && ch === '/' && next === '/') break;
    if (!quote) {
      if (ch === "'" || ch === '"' || ch === '`') {
        quote = ch; value = ''; raw = ch; escaped = false;
      }
      continue;
    }
    raw += ch;
    if (escaped) {
      value += ch; escaped = false; continue;
    }
    if (ch === '\\') { escaped = true; continue; }
    if (ch === quote) {
      literals.push({ value, raw });
      quote = null; value = ''; raw = '';
    } else {
      value += ch;
    }
  }
  return literals;
}

for (let i = 0; i < lines.length; i++) {
  const line = lines[i];
  for (const literal of stringLiterals(line)) {
    if (literal.value.includes('Save Changes')) {
      const isRelabelKey = literal.value === 'Save Changes' && /['"]Save Changes['"]\s*:\s*\[/.test(line);
      if (!isRelabelKey) findings.push(`${i + 1}: string literal contains Save Changes`);
    }
  }
}

for (const call of source.matchAll(/\b(toast|confirm|alert|prompt)\s*\(\s*(['`])([\s\S]*?)\2/g)) {
  const literal = call[3];
  if (call[1] === 'toast' && literal.includes('位置情報を取得')) {
    const line = source.slice(0, call.index).split('\n').length;
    findings.push(`${line}: toast mentions 位置情報を取得`);
  }
  if (asciiRun.test(literal) && !japanese.test(literal)) {
    const line = source.slice(0, call.index).split('\n').length;
    findings.push(`${line}: ${call[1]}(${call[2]}${literal}${call[2]}`);
  }
}

for (let i = 0; i < lines.length; i++) {
  const line = lines[i];
  for (const tag of ['Close', 'Cancel', 'Save', 'Delete', 'Restore']) {
    if (line.includes(`>${tag}<`)) findings.push(`${i + 1}: >${tag}<`);
  }
}

if (findings.length) {
  console.error(findings.join('\n'));
  process.exit(1);
}
console.log('✅ CMSの案内文は日本語');
