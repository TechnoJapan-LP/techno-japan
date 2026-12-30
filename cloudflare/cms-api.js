const SITE = 'https://techno-japan.media';
const GAS = 'https://script.google.com/macros/s/AKfycbxhJ6rtGoAirNyV5TtBvzWHNOT8RuB0nfDjwglmdu8ClhpWZ-OXSbMM4UyFE_7ZsV-Lpg/exec';
const COOKIE = '__Secure-tj_cms';
const TTL = 1800;
const encoder = new TextEncoder();

function json(body, status = 200, headers = {}) {
  return new Response(body, {status, headers: {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  }});
}

function error(status, code, headers) {
  return json(JSON.stringify({error: code}), status, headers);
}

function encode(bytes) {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function decode(value) {
  return Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0));
}

function signingKey(secret) {
  return crypto.subtle.importKey('raw', encoder.encode(secret), {name:'HMAC', hash:'SHA-256'},
    false, ['sign', 'verify']);
}

async function issueSession(request, env) {
  let token;
  try {
    token = (await request.json())?.token;
  } catch {
    return error(400, 'invalid_json');
  }
  if (typeof token !== 'string' || token.length !== 64 || !/^[a-f0-9]{64}$/i.test(token)) {
    return error(400, 'invalid_token');
  }

  let identity;
  try {
    const response = await fetch(GAS, {method:'POST', body:JSON.stringify({
      action:'cms_whoami', cmsAuth:token,
    }), signal:AbortSignal.timeout(8000)});
    if (!response.ok) return error(502, 'identity_unavailable');
    identity = await response.json();
  } catch {
    return error(502, 'identity_unavailable');
  }
  const user = identity?.user;
  if (identity?.status !== 'ok' || typeof user?.uid !== 'string' || (!user.uid && user.shared !== true)) {
    return error(401, 'unauthorized');
  }

  const payload = encode(encoder.encode(JSON.stringify({
    uid:user.uid, shared:user.shared === true, exp:Math.floor(Date.now() / 1000) + TTL,
  })));
  const key = await signingKey(env.CMS_SESSION_SECRET);
  const signature = encode(new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(payload))));
  return json('{}', 200, {'Set-Cookie':
    `${COOKIE}=${payload}.${signature}; Max-Age=${TTL}; Path=/api/cms; HttpOnly; Secure; SameSite=Strict`});
}

async function authorized(request, env) {
  const authorization = request.headers.get('Authorization');
  if (authorization !== null) {
    if (!env.CMS_AGENT_TOKEN || !authorization.startsWith('Bearer ')) return false;
    const expected = encoder.encode(env.CMS_AGENT_TOKEN);
    const supplied = encoder.encode(authorization.slice(7));
    if (expected.length !== supplied.length) return false;
    const key = await signingKey(env.CMS_SESSION_SECRET);
    const signature = await crypto.subtle.sign('HMAC', key, expected);
    return crypto.subtle.verify('HMAC', key, signature, supplied);
  }

  const cookie = request.headers.get('Cookie')?.split(';').map(part => part.trim())
    .find(part => part.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1);
  const match = cookie?.match(/^([A-Za-z0-9_-]{1,1024})\.([A-Za-z0-9_-]{43})$/);
  if (!match) return false;
  try {
    const [, payload, signature] = match;
    const bytes = decode(signature);
    if (encode(bytes) !== signature) return false;
    const key = await signingKey(env.CMS_SESSION_SECRET);
    if (!await crypto.subtle.verify('HMAC', key, bytes, encoder.encode(payload))) return false;
    const {uid, shared, exp} = JSON.parse(new TextDecoder().decode(decode(payload)));
    return Boolean((uid || shared === true) && Number.isSafeInteger(exp) && exp > Math.floor(Date.now() / 1000));
  } catch {
    return false;
  }
}

export const LIST_SQL = `
  WITH world AS (
    SELECT festival_id, name, name_ja, aliases, country, city, genres, coverage_tier,
           last_verified_at, official_url, version, 'airtable' AS owner
    FROM catalog_festivals c WHERE NULLIF(deleted_at, '') IS NULL
      AND NOT EXISTS (SELECT 1 FROM festivals p WHERE p.festival_id = c.festival_id AND p.owner = 'lp')
    UNION ALL
    SELECT festival_id, name, name_ja, aliases, country, city, genres, coverage_tier,
           last_verified_at, official_url, NULL, 'lp'
    FROM festivals WHERE owner = 'lp'
  )
  SELECT json_object('imported_at', (
    SELECT finished_at FROM sync_runs WHERE run_id = 'catalog-import'
  ), 'festivals', json_group_array(json_object(
    'festival_id', festival_id, 'name', name, 'name_ja', name_ja, 'aliases', json(aliases),
    'country', country, 'city', city, 'genres', json(genres), 'coverage_tier', coverage_tier,
    'last_verified_at', last_verified_at, 'has_official_url', NULLIF(official_url, '') IS NOT NULL,
    'version', version, 'owner', owner, 'next_edition', json(CASE owner WHEN 'lp' THEN (
      SELECT json_object('start', date_start, 'end', date_end, 'precision', date_precision) FROM editions e WHERE e.festival_id = listing.festival_id AND e.owner = 'lp'
        AND e.date_start IS NOT NULL AND COALESCE(e.date_end, e.date_start) >= date('now')
        AND e.event_status IN ('scheduled', 'unknown') ORDER BY e.date_start LIMIT 1
    ) ELSE (
      SELECT json_object('start', date_start, 'end', date_end, 'precision', date_precision) FROM catalog_editions e WHERE e.festival_id = listing.festival_id
        AND NULLIF(e.deleted_at, '') IS NULL AND e.date_start IS NOT NULL
        AND COALESCE(e.date_end, e.date_start) >= date('now')
        AND e.event_status IN ('scheduled', 'unknown') ORDER BY e.date_start LIMIT 1
    ) END)
  ))) AS body FROM (SELECT * FROM world ORDER BY name COLLATE NOCASE, festival_id) AS listing
`;

async function festivalDetail(db, id) {
  const [lp, catalog, lpEditions, catalogEditions] = await db.batch([
    db.prepare("SELECT * FROM festivals WHERE festival_id = ? AND owner = 'lp'").bind(id),
    db.prepare("SELECT * FROM catalog_festivals WHERE festival_id = ? AND NULLIF(deleted_at, '') IS NULL").bind(id),
    db.prepare("SELECT * FROM editions WHERE festival_id = ? AND owner = 'lp' ORDER BY date_start DESC, edition_id DESC").bind(id),
    db.prepare("SELECT * FROM catalog_editions WHERE festival_id = ? AND NULLIF(deleted_at, '') IS NULL ORDER BY date_start DESC, edition_id DESC").bind(id),
  ]);
  const festival = lp.results[0] || catalog.results[0];
  if (!festival) return error(404, 'not_found');
  const owner = lp.results.length ? 'lp' : 'airtable';
  const editions = owner === 'lp' ? lpEditions.results : catalogEditions.results;
  return json(JSON.stringify({festival:{...festival, owner}, editions}));
}

export async function cmsApi(request, env) {
  const url = new URL(request.url);
  if (url.origin !== SITE) return error(404, 'not_found');
  const session = url.pathname === '/api/cms/session';
  const list = url.pathname === '/api/cms/festivals';
  const detail = url.pathname.match(/^\/api\/cms\/festivals\/([a-z0-9-]+)$/);
  if (!session && !list && !detail) return error(404, 'not_found');
  const method = session ? 'POST' : 'GET';
  if (request.method !== method) return error(405, 'method_not_allowed', {Allow:method});
  if (!env.CMS_SESSION_SECRET) return error(503, 'session_unavailable');

  try {
    if (session) {
      if (request.headers.get('Origin') !== SITE) return error(403, 'invalid_origin');
      if (request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
        return error(415, 'invalid_content_type');
      }
      return await issueSession(request, env);
    }
    if (!await authorized(request, env)) return error(401, 'unauthorized');
    if (list) return json((await env.DB.prepare(LIST_SQL).first()).body);
    return await festivalDetail(env.DB, detail[1]);
  } catch {
    return error(503, 'catalog_unavailable');
  }
}
