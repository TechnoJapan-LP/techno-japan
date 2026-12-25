#!/usr/bin/env node
/**
 * 順番待ちのまま固まった CI を検出して外す。
 *
 * ■ なぜ必要か（AUDIT §9-65）
 *
 *   2026-08-09、Publish pipeline が `queued` のまま**60分**動かなかった。
 *   実行機が割り当てられず、GitHub 側の障害でもなかった（全サービス正常）。
 *
 *   問題は「止まったこと」より、**止まったまま誰も気づけないこと**だった。
 *
 *   ・`timeout-minutes: 20` は**動き出してからの時計**で、
 *     順番待ちのまま固まると永久に効かない。
 *   ・deploy-pages と publish-pipeline は `concurrency: pages` で直列化して
 *     いるため（§9-50）、1本詰まると**後続が全部止まる。**
 *     実際この日は、後ろのデプロイが30分 pending のまま待たされていた。
 *   ・失敗ではないので通知も出ない。ユーザーが「Publish が完了しない」と
 *     気づくまで、サイトは更新されないまま放置される。
 *
 *   詰まりを防ぐことはできない（GitHub 側の都合）。**外す側を自動にする。**
 *
 * ■ 何をするか
 *
 *   1. 順番待ちのまま STUCK_MINUTES 以上経った run を探す
 *   2. それをキャンセルする（後続が動き出す）
 *   3. 外した Publish を1回だけ起動する。ほかの場合は pages が空なら Deploy を再実行する
 *
 * ■ 触らないもの
 *
 *   ・`in_progress`   … 動いている。timeout-minutes が効く範囲なので任せる
 *   ・`waiting`       … **環境の承認待ち。**人の操作を待っている正常な状態で、
 *                       ここを殺すと承認フローが壊れる。必ず除外する
 *                       （現在は承認ルール未設定だが、後で足したとき事故る）
 *
 * 使い方:
 *   node scripts/unstick_ci_queue.mjs --dry-run    # 何をするか見るだけ
 *   node scripts/unstick_ci_queue.mjs              # 実際にキャンセルする
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

/** 順番待ちを表す状態。`waiting`（承認待ち）は**入れない**。 */
export const QUEUED_STATES = new Set(['queued', 'pending', 'requested']);

export const DEPLOY_WORKFLOW = '.github/workflows/deploy-pages.yml';
export const PUBLISH_WORKFLOW = '.github/workflows/publish-pipeline.yml';
const SYNC_WORKFLOW = '.github/workflows/sync-drive-images.yml';

/** concurrency: pages で直列化しているワークフロー。1本詰まると全部止まる。 */
export const PAGES_WORKFLOWS = new Set([
  DEPLOY_WORKFLOW,
  PUBLISH_WORKFLOW,
  '.github/workflows/popular.yml',
  SYNC_WORKFLOW,
]);

function isPagesRun(run) {
  return PAGES_WORKFLOWS.has(run.path) &&
    !(run.path === SYNC_WORKFLOW && run.event === 'workflow_dispatch');
}

/** 何分で「詰まった」とみなすか。通常の順番待ちは数秒〜数分。 */
export const DEFAULT_STUCK_MINUTES = 25;

/**
 * 判断だけを行う純粋な関数。API を叩かないので、そのまま試験できる。
 *
 * @param {object} o
 * @param {Array}  o.runs          gh api の workflow_runs 相当
 * @param {number} o.nowMs         現在時刻
 * @param {number} o.stuckMinutes  この分数を超えた順番待ちを詰まりとみなす
 * @param {string} o.headSha       既定ブランチの先頭 SHA（再実行の重複防止に使う）
 */
export function decide({ runs, nowMs, stuckMinutes = DEFAULT_STUCK_MINUTES, headSha = '' }) {
  const pages = runs.filter(isPagesRun);
  const created = (r) => Date.parse(r.created_at);
  const lastFinished = pages
    .filter((r) => r.status === 'completed' && r.conclusion &&
      !['skipped', 'cancelled'].includes(r.conclusion))
    .reduce((latest, r) => Math.max(latest, Date.parse(r.updated_at) || 0), 0);

  // 実行中の run が席を持つ。queued は concurrency 待ちの pending より先。
  const hasRunner = pages.some((r) => ['in_progress', 'waiting'].includes(r.status));
  const head = pages.filter((r) => QUEUED_STATES.has(r.status)).sort((a, b) =>
    Number(b.status === 'queued') - Number(a.status === 'queued') ||
    created(a) - created(b) || a.id - b.id
  )[0];

  const stuck = [];
  for (const r of runs) {
    if (!QUEUED_STATES.has(r.status)) continue;
    if (isPagesRun(r) && (hasRunner || r !== head)) continue;
    const since = isPagesRun(r)
      ? Math.max(created(r), lastFinished)
      : created(r);
    const ageMinutes = (nowMs - since) / 60000;
    if (ageMinutes >= stuckMinutes) stuck.push({ ...r, ageMinutes: Math.round(ageMinutes) });
  }

  return { stuck, ...planRecovery({ runs, cancelled: stuck, headSha }) };
}

export function planRecovery({ runs, cancelled, headSha }) {
  const cancelledIds = new Set(cancelled.map((r) => r.id));
  const pagesSurvivors = runs.filter((r) =>
    isPagesRun(r) && !cancelledIds.has(r.id) && r.status !== 'completed'
  );
  const cancelledPublish = cancelled.some((r) => r.path === PUBLISH_WORKFLOW);

  let workflow;
  if (cancelledPublish) {
    if (!pagesSurvivors.some((r) => r.path === PUBLISH_WORKFLOW)) workflow = PUBLISH_WORKFLOW;
  } else if (cancelled.some(isPagesRun) && pagesSurvivors.length === 0) {
    workflow = DEPLOY_WORKFLOW;
  }

  let alarm = '';
  if (workflow && headSha && runs.some((r) =>
    r.path === workflow && r.event === 'workflow_dispatch' && r.head_sha === headSha
  )) {
    alarm = `詰まり外し後の再起動を停止しました。同じ SHA の ${path.basename(workflow)} は起動済みです。GitHub Actions の状態を確認してください。`;
    workflow = undefined;
  }

  return { redispatch: Boolean(workflow), workflow, alarm, pagesSurvivors };
}

/**
 * キャンセル失敗の扱いを決める純粋な関数（§9-98）。
 *
 *   'transient' … GitHub 側の一時障害（5xx）。次回の実行に任せて保留する
 *   'phantom'   … 「まだ順番待ちに入っていない」(409)。GitHub 内部で壊れた
 *                 ゾンビ run で、cancel / force-cancel の両方が永久に断られる。
 *                 実測では後続のデプロイを塞がない（2026-08-19 の1件が
 *                 12日間残る間、デプロイは全件成功していた）。保留する
 *   'hard'      … それ以外（403 権限不足など）。本当に外せていないので
 *                 失敗として報告する
 *
 * @param {string} detail cancel と force-cancel 両方のエラーメッセージ連結
 */
export function classifyCancelFailure(detail) {
  if (/HTTP (500|502|503|504)/.test(detail)) return 'transient';
  if (/has not been queued yet/.test(detail)) return 'phantom';
  return 'hard';
}

/* ---------------------------------------------------------------- 実行部 */

function gh(args) {
  // stderr を親へ素通しさせない。権限確認は 409 を**期待して**呼ぶので、
  // gh のエラー行がそのまま出るとログ上は失敗に見える。
  return execFileSync('gh', args, {
    encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/**
 * キャンセルの権限が本当にあるかを、**何も壊さずに**確かめる。
 *
 * 詰まりは滅多に起きないので、いざ起きたときに「権限が無くて外せません」だと
 * 意味がない。かといって、動いている run で試すわけにもいかない。
 *
 * **完了済みの run に対するキャンセルは 409（状態が違う）で断られる。**
 * 権限が無ければ 403 になる。この違いで、run を1つも壊さずに判別できる。
 */
function probeCancelPermission(repo, runs) {
  const done = runs.find((r) => r.status === 'completed');
  if (!done) return '完了済みの run が無いため確認できませんでした';
  try {
    gh(['api', '-X', 'POST', `repos/${repo}/actions/runs/${done.id}/cancel`]);
    return '⚠️ 完了済みの run のキャンセルが通ってしまいました（想定外）';
  } catch (e) {
    const msg = String(e.stderr || e.message);
    if (/HTTP 409/.test(msg)) return '✅ キャンセルの権限あり（完了済みには 409 で断られる = 正常）';
    if (/HTTP 403/.test(msg)) return '✗ キャンセルの権限がありません（permissions: actions: write を確認）';
    return `？判定できません: ${msg.split('\n')[0]}`;
  }
}

function main() {
  const dryRun = process.argv.includes('--dry-run');
  const mi = process.argv.indexOf('--stuck-minutes');
  const stuckMinutes = mi >= 0 ? Number(process.argv[mi + 1]) : DEFAULT_STUCK_MINUTES;
  const repo = process.env.GITHUB_REPOSITORY || gh(['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner']).trim();

  // 直近100本だけを見ると、**詰まった run がそれより古いと見落とす。**
  // 詰まりは長く残るものなので、状態で名指しして取り直す。
  // 同じ run が複数の問い合わせに出るので id で重複を除く。
  const byId = new Map();
  const collect = (query, paginate = false) => {
    const args = ['api', `repos/${repo}/actions/runs?${query}`];
    if (paginate) args.push('--paginate', '--slurp');
    const response = JSON.parse(gh(args));
    const pages = paginate ? response : [response];
    for (const r of pages.flatMap((page) => page.workflow_runs)) {
      byId.set(r.id, {
        id: r.id, name: r.name, path: r.path, status: r.status,
        conclusion: r.conclusion, updated_at: r.updated_at,
        created_at: r.created_at, head_sha: r.head_sha, event: r.event,
      });
    }
  };
  collect('per_page=100');
  for (const s of ['queued', 'in_progress', 'pending', 'requested', 'waiting']) {
    collect(`status=${s}&per_page=100`, true);
  }
  const readHeadSha = () => gh(['api', `repos/${repo}/commits/HEAD`, '--jq', '.sha']).trim();
  const collectDispatches = (sha) =>
    collect(`branch=main&head_sha=${encodeURIComponent(sha)}&event=workflow_dispatch&per_page=100`, true);
  let headSha = readHeadSha();
  collectDispatches(headSha);
  const runs = [...byId.values()];

  const decision = decide({
    runs, nowMs: Date.now(), stuckMinutes, headSha,
  });

  const { stuck } = decision;
  if (!stuck.length) {
    console.log(`✅ ${stuckMinutes}分以上、順番待ちのまま固まっている run はありません`);
    // 平常時こそ、いざというとき外せるかを確かめておく。
    console.log(`   ${probeCancelPermission(repo, runs)}`);
    return;
  }

  console.log(`順番待ちのまま ${stuckMinutes}分以上たった run: ${stuck.length}件`);
  for (const r of stuck) console.log(`  ✗ ${r.id}  ${r.name}（${r.ageMinutes}分）`);

  if (dryRun) {
    console.log('\n--dry-run のため何もしていません。');
    if (decision.workflow) console.log(`  → 外せた場合は ${path.basename(decision.workflow)} を1回だけ起動します。`);
    if (decision.alarm) console.log(`  → 実行時は失敗として報告します: ${decision.alarm}`);
    return;
  }

  const cancelled = [];
  let hardCancelFailures = 0;
  for (const r of stuck) {
    try {
      gh(['api', '-X', 'POST', `repos/${repo}/actions/runs/${r.id}/cancel`]);
      cancelled.push(r);
      console.log(`  外しました: ${r.id}`);
    } catch (e) {
      // 通常のキャンセルに応じない run 用の強制停止。
      try {
        gh(['api', '-X', 'POST', `repos/${repo}/actions/runs/${r.id}/force-cancel`]);
        cancelled.push(r);
        console.log(`  強制的に外しました: ${r.id}`);
      } catch (e2) {
        // 見張り番自身を赤くしても復旧せず、15分ごとの通知だけが増える
        // 種類の失敗（5xx / 消せないゾンビ）は、警告を残して保留する。
        const kind = classifyCancelFailure(`${e.message}\n${e2.message}`);
        if (kind === 'transient') {
          console.log(`  GitHub側で保持中（5xx）のため保留: ${r.id}`);
          console.log(`  ::warning::queued run ${r.id} は GitHub API の 5xx によりキャンセルできません`);
        } else if (kind === 'phantom') {
          console.log(`  消せないゾンビ（409: not been queued yet）のため保留: ${r.id}`);
          console.log(`  ::warning::run ${r.id} は GitHub 内部で壊れており API から消せません（§9-98）。後続は塞ぎません`);
        } else {
          hardCancelFailures++;
          console.log(`  外せませんでした: ${r.id} — ${e2.message.split('\n')[0]}`);
        }
      }
    }
  }

  if (stuck.length && cancelled.length === 0 && hardCancelFailures === 0) {
    // 1件も外せていないが、すべて GitHub 側の事情（5xx / ゾンビ）。
    // 何も変わっていないので、デプロイの蹴り直しも警報もせずに終える。
    const summary = process.env.GITHUB_STEP_SUMMARY;
    if (summary) {
      fs.appendFileSync(summary,
        `### queued run は GitHub 側で保持中\n\n` +
        `キャンセル API が 5xx または 409（消せないゾンビ）のため、対象を保留しました。\n` +
        `GitHub 側の状態が戻れば次回確認します。詳細は AUDIT §9-98。\n`);
    }
    return;
  }

  if (cancelled.some((r) => r.path === PUBLISH_WORKFLOW)) {
    // キャンセル中に並んだ Publish と、現在の main の起動履歴を確認する。
    collect('branch=main&per_page=100');
    headSha = readHeadSha();
    collectDispatches(headSha);
  }

  const { workflow, alarm, pagesSurvivors } = planRecovery({
    runs: [...byId.values()], cancelled, headSha,
  });
  let recoveryMessage = '';
  if (workflow) {
    const file = path.basename(workflow);
    gh(['workflow', 'run', file, '--ref', 'main']);
    recoveryMessage = `${file} を1回だけ起動しました。`;
    console.log(`\n${recoveryMessage}`);
  } else if (pagesSurvivors.length) {
    console.log(`\npages グループに ${pagesSurvivors.length}件残っています。`);
  }

  // 結果を必ず残す。詰まりは「起きたことに気づけない」のが本体の問題。
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary) {
    fs.appendFileSync(summary,
      `### 詰まった CI を外しました\n\n` +
      cancelled.map((r) => `- \`${r.name}\` を ${r.ageMinutes}分の順番待ちで停止\n`).join('') +
      (recoveryMessage ? `\n${recoveryMessage}\n` : '') +
      (alarm ? `\n**${alarm}**\n` : ''));
  }

  if (alarm) {
    console.error(`\n✗ ${alarm}`);
    process.exit(1);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
