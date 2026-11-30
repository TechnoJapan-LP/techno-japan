// GitHub Pages と同じ URL 互換にするため、静的アセットの miss だけ補完する。
// .html URL はそのまま維持する（docs/design/CLOUDFLARE_MIGRATION.md）。

export default {
  async fetch(request, env) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return env.ASSETS.fetch(request);
    }

    const url = new URL(request.url);
    const path = url.pathname;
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
      if (response.status === 200) {
        return new Response(response.body, {
          status: 200,
          headers: response.headers,
        });
      }
    }

    if (!path.endsWith('/')) {
      const lastSegment = path.slice(path.lastIndexOf('/') + 1);
      if (!lastSegment.includes('.')) {
        const indexResponse = await env.ASSETS.fetch(
          new Request(new URL(`${path}/index.html`, url), request),
        );
        if (indexResponse.status === 200) {
          const directoryUrl = new URL(url);
          directoryUrl.pathname = `${path}/`;
          return Response.redirect(directoryUrl, 301);
        }
      }
    }

    // GitHub Pages の 404.html と同じ本文を、正しい404ステータスで返す。
    const notFound = await env.ASSETS.fetch(
      new Request(new URL('/404.html', url), request),
    );
    return new Response(notFound.body, {
      status: 404,
      headers: notFound.headers,
    });
  },
};
