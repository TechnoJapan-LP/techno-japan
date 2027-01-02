import fs from 'node:fs';

/**
 * Chrome の一時プロファイルを消す。
 * 本体が終わった直後は子プロセスがまだ書き込んでいて ENOTEMPTY になる事がある。
 * rmSync の maxRetries だけでは Node 22 で消し切れなかったため、中身の数え直しからやり直す（最大10秒）。
 */
export async function removeProfile(dir, { timeoutMs = 10_000, intervalMs = 200 } = {}) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      return;
    } catch (error) {
      if (!['ENOTEMPTY', 'EBUSY', 'EPERM'].includes(error.code) || Date.now() >= until) throw error;
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
  }
}
