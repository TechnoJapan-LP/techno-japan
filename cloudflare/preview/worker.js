import site from '../worker.js';

// 確認用URL。ページの返し方は本番の worker.js をそのまま使い、次だけを変える。
//   ・検索に載せない
//   ・本番のアクセス解析とニュースレター登録に、確認中の操作を混ぜない
//   ・CMS は開けない（確認用から本番のデータを書き換えないため）
//   ・フェス検索は本番の公開データを読むだけ
const PRODUCTION = 'https://techno-japan.media';
// 各ページの CSP に重ねて効く。外部の計測スクリプト・送信・外部へのフォーム送信を止める。
const PREVIEW_CSP = "script-src 'self' 'unsafe-inline'; connect-src 'self'; form-action 'self'";

const blocked = (status, message) => new Response(message, {
  status,
  headers: { 'Content-Type': 'text/plain; charset=utf-8', 'X-Robots-Tag': 'noindex, nofollow', 'Cache-Control': 'no-store' },
});

export default {
  async fetch(request, env, ctx) {
    if (request.method !== 'GET' && request.method !== 'HEAD') return blocked(405, '確認用URLでは送信できません');
    const url = new URL(request.url);
    let path;
    try { path = decodeURIComponent(url.pathname); } catch { return blocked(400, 'URL が正しくありません'); }
    if (/^\/+cms(?:[.\-/]|$)/i.test(path)) return blocked(404, '確認用URLでは CMS を開けません');

    let response;
    if (path.startsWith('/api/')) {
      if (path !== '/api/festivals' && !path.startsWith('/api/festivals/')) return blocked(404, '確認用URLでは使えません');
      // 利用者の Cookie などは渡さず、公開の読み取りだけを頼む。
      response = await fetch(`${PRODUCTION}${url.pathname}${url.search}`, { method: request.method });
    } else {
      // 本番と同じく、ファイルがあればそれを、無い時だけ本番の worker.js の補完を使う。
      // 本番用の設定値は渡さない。
      response = await env.ASSETS.fetch(request.clone());
      if (response.status === 404) response = await site.fetch(request, { ASSETS: env.ASSETS }, ctx);
    }

    const result = new Response(response.body, response);
    result.headers.set('X-Robots-Tag', 'noindex, nofollow');
    result.headers.set('Cache-Control', 'no-store');
    result.headers.append('Content-Security-Policy', PREVIEW_CSP);
    return result;
  },
};
