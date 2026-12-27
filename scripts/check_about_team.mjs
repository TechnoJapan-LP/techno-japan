#!/usr/bin/env node
/**
 * About の「運営」の区画（2026-12 読みやすさ改修 ユニット5・SEO A3）が決まりどおりか。
 *
 * ■ 何を見るか（about.html と en/about.html。ブラウザは使わない）
 *   1. 運営を表示する時は section#team が1つで本文6区画以上、非表示の時は section#team がなく本文5区画以上
 *   2. 中身が運営の決定の分だけある: 編集長と名前（台本の定数 EDITOR_IN_CHIEF から読む。検査に名前を書かない）、
 *      開始 2024年2月、拠点 日本、公式 Instagram @techno.japan_、広告・協賛を明記する一文（id="ads"、区画の中）
 *   3. 確かめていないつなぎ（「Instagram で始まった」）を書いていない
 *   4. h1 が1つで日英とも「About TECHNO JAPAN」、題は SEO A1 の文（日本語ページの題は日本語のまま）
 *      仕様変更: 編集部の決定（2026-12-23）で、日本語ページも見出しと項目名は英語だけ。文と値は日本語のまま
 *   5. 画面に出る文にエムダッシュが無い（編集の決まり）。英語ページの運営の区画に日本語が無い
 *   6. ツアーのページが無い間は、ツアーへのリンクを置かない（リンク切れを作らない）。できた後は運営の区画から同じ言語のツアーへ1本
 *
 * 使い方: node scripts/check_about_team.mjs
 */

import { SHOW_ABOUT_TEAM, SHOW_TOUR } from './build-detail-pages.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const LP = path.join(ROOT, 'LP');
let failed = 0;
let passed = 0;
const check = (name, ok, detail = '') => {
  if (ok) { passed += 1; return; }
  failed += 1;
  console.log(`  FAIL ${name}${detail ? ` : ${detail}` : ''}`);
};

const buildSource = fs.readFileSync(path.join(ROOT, 'scripts', 'build-detail-pages.mjs'), 'utf8');
const editorMatch = buildSource.match(/const EDITOR_IN_CHIEF = Object\.freeze\(\{([^}]*)\}\);/);
if (!editorMatch) {
  console.log('  FAIL 台本に編集長の定数（EDITOR_IN_CHIEF）が見つからない');
  process.exit(1);
}
const field = (key) => (editorMatch[1].match(new RegExp(`\\b${key}: '([^']*)'`)) || [])[1] ?? '';
const editor = { ja: field('ja'), en: field('en'), titleJa: field('titleJa'), titleEn: field('titleEn') };
const hasEditor = Boolean(editor.ja.trim());

const decode = (s) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ');
const visibleText = (html) => decode(html
  .replace(/<!--[\s\S]*?-->/g, ' ')
  .replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1>/gi, ' ')
  .replace(/<[^>]+>/g, ' '))
  .replace(/\s+/g, ' ')
  .trim();

/* 開始タグから、同じタグ名の対応する閉じタグまでを取る（閉じタグの並びを境界にしない。AGENTS.md）。 */
function elementAt(html, startIndex) {
  const tag = html.slice(startIndex).match(/^<([a-z0-9]+)/i)?.[1];
  if (!tag) return '';
  const re = new RegExp(`<(/?)${tag}\\b[^>]*>`, 'gi');
  re.lastIndex = startIndex;
  let depth = 0;
  let m;
  while ((m = re.exec(html))) {
    depth += m[1] ? -1 : 1;
    if (depth === 0) return html.slice(startIndex, m.index + m[0].length);
  }
  return '';
}

const PAGES = [
  {
    rel: 'about.html', lang: 'ja',
    title: SHOW_ABOUT_TEAM ? 'TECHNO JAPAN について｜運営と編集方針' : 'TECHNO JAPAN について｜編集方針',
    h1: 'About TECHNO JAPAN',
    words: ['Started 2024年2月', '明記', 'Based in 日本', 'Official Instagram @techno.japan_'],
    name: editor.ja,
  },
  {
    rel: 'en/about.html', lang: 'en',
    title: SHOW_ABOUT_TEAM ? 'About TECHNO JAPAN | Who We Are' : 'About TECHNO JAPAN | Editorial Principles',
    h1: 'About TECHNO JAPAN',
    words: ['February 2024', 'says so clearly', 'Based in', 'Japan', 'Official Instagram', '@techno.japan_'],
    name: editor.en || editor.ja,
  },
];


for (const page of PAGES) {
  const html = fs.readFileSync(path.join(LP, page.rel), 'utf8');
  const body = html.slice(html.indexOf('<body'));
  const label = page.rel;

  const title = html.match(/<title>([^<]*)<\/title>/)?.[1] || '';
  check(`${label} の題`, decode(title) === page.title, title);

  const h1s = [...body.matchAll(/<h1\b/g)];
  check(`${label} の h1 が1つ`, h1s.length === 1, String(h1s.length));
  const h1 = h1s.length ? visibleText(elementAt(body, h1s[0].index)) : '';
  check(`${label} の h1 の文`, h1 === page.h1, h1);

  const sections = body.match(/<section\b[^>]*class="[^"]*\babout-section\b/g) || [];
  check(`${label} の本文の区画（about-section）が必要数ある`, sections.length >= (SHOW_ABOUT_TEAM ? 6 : 5), String(sections.length));
  const teamOpen = [...body.matchAll(/<section\b[^>]*\bid="team"[^>]*>/g)];
  check(`${label} に運営の区画（section#team）の件数が切り替えと一致`, teamOpen.length === Number(SHOW_ABOUT_TEAM), String(teamOpen.length));
  const text = visibleText(body);
  check(`${label} の画面に出る文にエムダッシュが無い`, !text.includes('—'),
    (text.match(/.{0,30}—.{0,30}/) || [''])[0]);
  check(`${label} に「Instagram で始まった」のような確かめていないつなぎが無い`, !/Instagram\s*で始ま|started on Instagram/i.test(text));
  check(`${label} に ownershipFundingInfo が無い`, !html.includes('ownershipFundingInfo'));
  if (!SHOW_TOUR) check(`${label} にツアーへのリンクが無い（ツアーのページが無い間）`, !/href="[^"]*tour\.html/.test(body));
  const numbers = [...body.matchAll(/<span class="num red">(\d{2}) \/ /g)].map((m) => Number(m[1]));
  check(`${label} の見出し番号が連番`, numbers.length === (SHOW_ABOUT_TEAM ? 6 : 5) && numbers.every((n, i) => n === i + 1), numbers.join(', '));
  check(`${label} の運営の区画の印が1組`, (html.match(/<!-- TJ_ABOUT_TEAM:START -->/g) || []).length === 1
    && (html.match(/<!-- TJ_ABOUT_TEAM:END -->/g) || []).length === 1);
  if (!SHOW_ABOUT_TEAM) {
    const hero = body.match(/<section class="about-hero wrap">[\s\S]*?<\/section>/)?.[0] || '';
    const meta = html.split('\n').filter((line) => /^<(?:title|meta (?:name|property)="(?:description|og:(?:title|description)|twitter:(?:title|description))")/.test(line));
    check(`${label} のヒーローとメタ情報に運営欄の説明がない`, !!hero && !/運営|広告と協賛|2024年2月|February 2024|who (?:we are|runs it)|label advertising/i.test(hero + meta.join(' ')));
    check(`${label} に運営欄の要素がない`, !/id="(?:team|ads|editor-in-chief)"/.test(body));
  }
  if (!teamOpen.length) continue;
  check(`${label} の運営の区画が about-section`, /class="[^"]*\babout-section\b/.test(teamOpen[0][0]), teamOpen[0][0]);
  const team = elementAt(body, teamOpen[0].index);
  const teamText = visibleText(team);
  for (const word of page.words) check(`${label} の運営の区画に「${word}」`, teamText.includes(word), teamText.slice(0, 120));
  if (hasEditor) {
    // 肩書きと名前は定数から（名前の定数が空の時は、行ごと出さない作り）
    check(`${label} の運営の区画に編集長の名前（定数どおり）`, teamText.includes(`${editor.titleEn} ${page.name}`), teamText.slice(0, 120));
    check(`${label} の編集長の行に id="editor-in-chief"`, (team.match(/id="editor-in-chief"/g) || []).length === 1);
  } else {
    check(`${label} の名前の定数が空なら編集長の行を出さない`, !team.includes('id="editor-in-chief"'));
  }
  const ads = [...html.matchAll(/\bid="ads"/g)];
  check(`${label} の広告・協賛の一文（id="ads"）が1つで運営の区画の中`, ads.length === 1 && team.includes('id="ads"'), String(ads.length));
  if (page.lang === 'en') {
    const jp = teamText.match(/[぀-ヿ㐀-鿿]/g) || [];
    check(`${label} の運営の区画に日本語が無い`, jp.length === 0, jp.slice(0, 10).join(''));
  }

  // 2026-12 ユニット6: ツアーのページができたら、運営の区画から同じ言語のツアーへ1本つなぐ（SEO A10 の6）
  if (SHOW_TOUR) check(`${label} の運営の区画に同じ言語のツアーへのリンクが1本`, (team.match(new RegExp(`href="${page.lang === 'en' ? '/en' : ''}/tour\\.html"`, 'g')) || []).length === 1);
}

console.log(`check_about_team: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
