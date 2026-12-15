#!/usr/bin/env node
// 承認済み（REVIEW_STATUS=approved）の次回開催提案を EDITIONS / FESTIVALS へ反映する。
// 中身は CMS と同じ applyApproved（cms-edition-proposals.js）。ここは GAS への認証と出力だけを持つ。
// 既定は dry-run（読むだけ）。--execute を付けたときだけ書き込む。
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { GAS_URL, login, authFetch, loadEditionProposals } from './push-proposals.mjs';

const { applyApproved } = loadEditionProposals();

function val(row, name) {
  const key = Object.keys(row || {}).find((x) => x.toLowerCase() === name.toLowerCase());
  return key === undefined ? '' : String(row[key] ?? '');
}

export function parseArgs(args) {
  const execute = args.includes('--execute');
  const onlyIndex = args.indexOf('--only');
  const only = onlyIndex >= 0 ? String(args[onlyIndex + 1] || '').split(',').map((x) => x.trim()).filter(Boolean) : null;
  return { execute, only: only && only.length ? only : null };
}

// 反映前に「何がどう入るか」を人が読める形で出す。applyApproved の plan は ID と action しか持たないため。
export function preview(proposals, editions, only) {
  const approved = proposals.filter((row) => val(row, 'REVIEW_STATUS').toLowerCase() === 'approved' && (!only || only.includes(val(row, 'PROPOSAL_ID'))));
  return approved.map((p) => {
    const fid = val(p, 'FESTIVAL_ID');
    const latest = editions.filter((e) => val(e, 'FESTIVAL_ID') === fid).sort((a, b) => val(b, 'DATE_START').localeCompare(val(a, 'DATE_START')))[0];
    const changed = val(p, 'VENUE_CHANGED').toLowerCase() === 'yes';
    return {
      proposal_id: val(p, 'PROPOSAL_ID'),
      dates: `${val(p, 'DATE_START')}–${val(p, 'DATE_END')}`,
      confidence: val(p, 'CONFIDENCE'),
      venue: changed ? `${val(p, 'LOCATION_JA') || val(p, 'LOCATION')}（変更）` : `${latest ? val(latest, 'LOCATION_JA') || val(latest, 'LOCATION') : '(前回なし)'}（${latest ? val(latest, 'EDITION_ID') : '-'} から引継ぎ）`,
      source: val(p, 'SOURCE_URL'),
    };
  });
}

async function run({ execute, only }) {
  const hash = process.env.CMS_AUTH_HASH;
  if (!hash) throw new Error('CMS_AUTH_HASH が未設定です（GAS へログインできません）');
  const token = await login(globalThis.fetch, GAS_URL, hash);
  const fetcher = authFetch(globalThis.fetch, token);
  const read = async (sheet) => {
    const data = await (await fetcher(`${GAS_URL}?action=get_sheet&sheet=${encodeURIComponent(sheet)}`)).json();
    if (data.status !== 'ok') throw new Error(`${sheet} read failed: ${data.message || JSON.stringify(data)}`);
    return data.rows || [];
  };

  const rows = preview(await read('EDITION_PROPOSALS'), await read('EDITIONS'), only);
  console.log(`${execute ? '反映（execute）' : '確認のみ（dry-run）'}: approved ${rows.length} 件${only ? `（--only ${only.join(',')}）` : ''}`);
  for (const r of rows) console.log(`  ${r.proposal_id}: ${r.dates} / ${r.venue} / ${r.confidence}`);

  const result = await applyApproved({ fetch: fetcher, gasUrl: GAS_URL, execute, only });
  const log = execute ? result : result.log;
  const plan = execute ? [] : result.plan;
  for (const item of plan) console.log(`  plan ${item.proposalId}: ${item.action}${item.reason ? ` (${item.reason})` : ''}`);
  for (const line of log) console.log(`  ${line}`);
  const errors = log.filter((line) => /: error:/.test(line));

  if (process.env.GITHUB_STEP_SUMMARY) {
    const table = ['| 提案ID | 日程 | 会場 | 確度 | 出典 |', '|---|---|---|---|---|', ...rows.map((r) => `| ${r.proposal_id} | ${r.dates} | ${r.venue} | ${r.confidence} | [source](${r.source}) |`)].join('\n');
    const body = `\n### 次回開催の反映（${execute ? 'execute' : 'dry-run'}）\n${table}\n\n\`\`\`\n${[...plan.map((i) => `plan ${i.proposalId}: ${i.action}${i.reason ? ` (${i.reason})` : ''}`), ...log].join('\n') || '(対象なし)'}\n\`\`\`\n`;
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, body);
  }
  if (errors.length) throw new Error(`${errors.length} 件が error になりました（シートの NOTES に理由）`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fileURLToPath(pathToFileURL(process.argv[1]))) {
  run(parseArgs(process.argv.slice(2))).catch((error) => { console.error(`反映に失敗しました: ${error.message}`); process.exit(1); });
}
