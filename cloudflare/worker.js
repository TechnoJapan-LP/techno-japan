import { festivalsApi } from './festivals-api.js';
import { cmsApi } from './cms-api.js';

// GitHub Pages と同じ URL 互換にするため、静的アセットの miss だけ補完する。
// .html URL はそのまま維持する（docs/design/CLOUDFLARE_MIGRATION.md）。

const DEFAULT_CACHE_CONTROL = 'public, max-age=0, must-revalidate';

function workerResponse(response, status) {
  const headers = new Headers(response.headers);
  if (!headers.has('X-Content-Type-Options')) headers.set('X-Content-Type-Options', 'nosniff');
  if (!headers.has('Referrer-Policy')) headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  if (!headers.has('Cache-Control')) headers.set('Cache-Control', DEFAULT_CACHE_CONTROL);
  return new Response(status === 304 ? null : response.body, { status, headers });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (path === '/api/cms' || path.startsWith('/api/cms/')) return cmsApi(request, env);
    if (path.startsWith('/api/')) return festivalsApi(request, env, ctx);

    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return env.ASSETS.fetch(request);
    }

    const candidates = [];

    if (path.endsWith('/')) {
      candidates.push(`${path}index.html`);
    } else {
      const lastSegment = path.slice(path.lastIndexOf('/') + 1);
      if (!lastSegment.includes('.')) {
        candidates.push(`${path}.html`);
      }
    }

    for (const candidate of candidates) {
      const response = await env.ASSETS.fetch(
        new Request(new URL(candidate, url), request),
      );
      if (response.status === 200 || response.status === 304) {
        return workerResponse(response, response.status);
      }
    }

    if (!path.endsWith('/')) {
      const lastSegment = path.slice(path.lastIndexOf('/') + 1);
      if (!lastSegment.includes('.')) {
        const indexResponse = await env.ASSETS.fetch(
          new Request(new URL(`${path}/index.html`, url), request),
        );
        if (indexResponse.status === 200 || indexResponse.status === 304) {
          const directoryUrl = new URL(url);
          directoryUrl.pathname = `${path}/`;
          return Response.redirect(directoryUrl, 301);
        }
      }
    }

    // GitHub Pages の 404.html と同じ本文を、正しい404ステータスで返す。
    const notFound = await env.ASSETS.fetch(
      new Request(url.origin + '/404.html', { method: request.method }),
    );
    return workerResponse(notFound, 404);
  },
};
