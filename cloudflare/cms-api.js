import {decideProposals, listProposals, submitProposals} from './catalog-proposals.js';
import {catalogSource, editCatalog, editRoute, requiresCatalogAdmin} from './catalog-edit.js';

const SITE = 'https://techno-japan.media';
const GAS = 'https://script.google.com/macros/s/AKfycbxhJ6rtGoAirNyV5TtBvzWHNOT8RuB0nfDjwglmdu8ClhpWZ-OXSbMM4UyFE_7ZsV-Lpg/exec';
const COOKIE = '__Secure-tj_cms';
const TTL = 1800;
const COOKIE_ATTRIBUTES = 'Path=/api/cms; HttpOnly; Secure; SameSite=Strict';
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

async function tokenMark(token) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(token));
  return Array.from(new Uint8Array(digest).slice(0, 16), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function issueSession(body, env) {
  const token = body?.token;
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
  if (identity?.status !== 'ok' || typeof user?.uid !== 'string' || (!user.uid && user.shared !== true) || !['admin','editor'].includes(user.role)) {
    return error(401, 'unauthorized');
  }

  if (encoder.encode(user.uid).length > 512) return error(401, 'unauthorized');
  const payload = encode(encoder.encode(JSON.stringify({
    v:2, uid:user.uid, name:String(user.name ?? '').slice(0, 100),
    role:user.role, shared:user.shared === true, mark:await tokenMark(token), exp:Math.floor(Date.now() / 1000) + TTL,
  })));
  const key = await signingKey(env.CMS_SESSION_SECRET);
  const signature = encode(new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(payload))));
  return json('{}', 200, {'Set-Cookie':
    `${COOKIE}=${payload}.${signature}; Max-Age=${TTL}; ${COOKIE_ATTRIBUTES}`});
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
    return await crypto.subtle.verify('HMAC', key, signature, supplied) ? {bearer:true} : false;
  }

  const cookie = request.headers.get('Cookie')?.split(';').map(part => part.trim())
    .find(part => part.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1);
  const match = cookie?.match(/^([A-Za-z0-9_-]{1,3600})\.([A-Za-z0-9_-]{43})$/);
  if (!match) return false;
  try {
    const [, payload, signature] = match;
    const bytes = decode(signature);
    if (encode(bytes) !== signature) return false;
    const key = await signingKey(env.CMS_SESSION_SECRET);
    if (!await crypto.subtle.verify('HMAC', key, bytes, encoder.encode(payload))) return false;
    const user = JSON.parse(new TextDecoder().decode(decode(payload)));
    // Membership and roles are cached until the cookie expires (at most 30 minutes).
    const {v, uid, shared, role, exp} = user;
    return v === 2 && (uid || shared === true) && ['admin','editor'].includes(role) &&
      Number.isSafeInteger(exp) && exp > Math.floor(Date.now() / 1000) ? user : false;
  } catch {
    return false;
  }
}

export const LIST_SQL = `
  WITH world AS (
    SELECT festival_id, name, name_ja, aliases, country, city, genres, coverage_tier, brand_status,
           last_verified_at, official_url, version, deleted_at, 'airtable' AS owner
    FROM catalog_festivals c WHERE NULLIF(deleted_at, '') IS NULL
      AND NOT EXISTS (SELECT 1 FROM festivals p WHERE p.festival_id = c.festival_id AND p.owner = 'lp')
    UNION ALL
    SELECT festival_id, name, name_ja, aliases, country, city, genres, coverage_tier, brand_status,
           last_verified_at, official_url, NULL, NULL, 'lp'
    FROM festivals WHERE owner = 'lp'
  )
  SELECT json_object('imported_at', (
    SELECT finished_at FROM sync_runs WHERE run_id = 'catalog-import'
  ), 'festivals', json_group_array(json_object(
    'festival_id', festival_id, 'name', name, 'name_ja', name_ja, 'aliases', json(aliases),
    'country', country, 'city', city, 'brand_status', brand_status, 'genres', json(genres), 'coverage_tier', coverage_tier,
    'last_verified_at', last_verified_at, 'has_official_url', NULLIF(official_url, '') IS NOT NULL,
    'version', version, 'deleted_at', deleted_at, 'owner', owner, 'next_edition', json(CASE owner WHEN 'lp' THEN (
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

async function festivalDetail(db, id, includeDeleted) {
  const active = includeDeleted ? "" : " AND NULLIF(deleted_at, '') IS NULL";
  const [lp, catalog, lpEditions, catalogEditions, changes] = await db.batch([
    db.prepare("SELECT * FROM festivals WHERE festival_id = ? AND owner = 'lp'").bind(id),
    db.prepare("SELECT * FROM catalog_festivals WHERE festival_id = ?" + active).bind(id),
    db.prepare("SELECT * FROM editions WHERE festival_id = ? AND owner = 'lp' ORDER BY date_start DESC, edition_id DESC").bind(id),
    db.prepare("SELECT * FROM catalog_editions WHERE festival_id = ?" + active + " ORDER BY date_start DESC, edition_id DESC").bind(id),
    db.prepare(`SELECT * FROM catalog_changes
      WHERE (entity = 'festival' AND entity_id = ?)
        OR (entity = 'edition' AND entity_id IN (SELECT edition_id FROM catalog_editions WHERE festival_id = ?))
      ORDER BY at DESC, rowid DESC LIMIT 20`).bind(id, id),
  ]);
  const festival = lp.results[0] || catalog.results[0];
  if (!festival) return error(404, 'not_found');
  const owner = lp.results.length ? 'lp' : 'airtable';
  const editions = owner === 'lp' ? lpEditions.results : catalogEditions.results;
  const history = owner === 'lp' ? [] : changes.results.map(change => ({
    ...change, before:JSON.parse(change.before), after:JSON.parse(change.after),
  }));
  return json(JSON.stringify({festival:{...festival, owner}, editions, history}));
}

async function readBody(request) {
  const limit = 64 * 1024;
  if (Number(request.headers.get('Content-Length')) > limit) return {status:413, code:'body_too_large'};
  if (!request.body) return {status:400, code:'invalid_json'};
  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8', {fatal:true});
  let size = 0;
  let input = '';
  try {
    for (;;) {
      const {value, done} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        return {status:413, code:'body_too_large'};
      }
      input += decoder.decode(value, {stream:true});
    }
    return {body:JSON.parse(input + decoder.decode())};
  } catch {
    return {status:400, code:'invalid_json'};
  } finally {
    reader.releaseLock();
  }
}

export async function cmsApi(request, env) {
  const url = new URL(request.url);
  if (url.origin !== SITE) return error(404, 'not_found');
  const path = url.pathname.slice('/api/cms/'.length);
  const session = path === 'session';
  const clearSession = session && request.method === 'DELETE';
  const list = path === 'festivals';
  const me = path === 'me';
  const detail = path.match(/^festivals\/([a-z0-9-]+)$/);
  const proposals = path === 'proposals';
  const decide = path === 'proposals/decide';
  const submit = proposals && request.method === 'POST';
  const edit = editRoute(path, request.method);
  if (!session && !list && !detail && !me && !edit && !proposals && !decide) return error(404, 'not_found');
  if (!clearSession && !edit && !submit && request.method !== (session || decide ? 'POST' : 'GET')) {
    return error(405, 'method_not_allowed', {Allow:proposals ? 'GET, POST' : session ? 'POST, DELETE' : decide ? 'POST' : 'GET'});
  }
  const bearer = request.headers.get('Authorization')?.startsWith('Bearer ');
  if (!session && bearer && !env.CMS_AGENT_TOKEN) return error(401, 'unauthorized');
  if (session || edit || submit || decide) {
    if (!(submit && bearer) && request.headers.get('Origin') !== SITE) return error(403, 'invalid_origin');
    if (clearSession) return json('{}', 200, {'Set-Cookie':
      `${COOKIE}=; Max-Age=0; ${COOKIE_ATTRIBUTES}`});
    if (request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return error(415, 'invalid_content_type');
    }
  }
  if (!env.CMS_SESSION_SECRET) return error(503, 'session_unavailable');

  try {
    if (session) {
      const input = await readBody(request);
      return input.status ? error(input.status, input.code) : await issueSession(input.body, env);
    }
    const user = await authorized(request, env);
    const mark = request.headers.get('X-CMS-Session-Mark');
    if (!user || (mark !== null && !user.bearer && mark !== user.mark)) return error(401, 'unauthorized');
    if (proposals || decide) {
      let result;
      if (submit || decide) {
        if (user.shared || (decide && user.bearer)) return error(403, 'personal_account_required');
        if (decide && user.role !== 'admin') return error(403, 'admin_required');
        const input = await readBody(request);
        if (input.status) return error(input.status, input.code);
        result = await (decide ? decideProposals : submitProposals)(env.DB, input.body, user);
      } else {
        result = await listProposals(env.DB, url.searchParams.get('status') ?? 'pending');
      }
      return json(JSON.stringify(result.body), result.status);
    }
    if (edit) {
      if (user.bearer) return error(403, 'personal_account_required');
      if (user.shared) return error(403, 'personal_account_required');
      if (['delete','restore'].includes(edit.action) && user.role !== 'admin') return error(403, 'admin_required');
      const source = await catalogSource(env.DB);
      const input = await readBody(request);
      if (user.role !== 'admin' && await requiresCatalogAdmin(env.DB, edit, input.body)) {
        return error(403, 'admin_required');
      }
      if (source !== 'cms') return error(409, 'editing_disabled');
      if (input.status) return error(input.status, input.code);
      const result = await editCatalog(env.DB, edit, input.body, user, url.searchParams.get('check') === '1');
      return json(JSON.stringify(result.body), result.status);
    }
    if (me) {
      const source = await catalogSource(env.DB);
      const canEdit = source === 'cms' && !user.shared && !user.bearer;
      return json(JSON.stringify({
        name:user.name ?? '', role:user.role ?? null, shared:user.shared ?? false, source,
        can_edit:canEdit, can_admin:canEdit && user.role === 'admin',
      }));
    }
    const includeDeleted = user.role === 'admin' && !user.shared && await catalogSource(env.DB) === 'cms';
    if (list) {
      const sql = includeDeleted ? LIST_SQL.replace("WHERE NULLIF(deleted_at, '') IS NULL", 'WHERE 1') : LIST_SQL;
      return json((await env.DB.prepare(sql).first()).body);
    }
    return await festivalDetail(env.DB, detail[1], includeDeleted);
  } catch {
    return error(503, 'catalog_unavailable');
  }
}
