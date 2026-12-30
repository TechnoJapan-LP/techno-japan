import {domain, fields, validateCatalog} from './catalog-validate.js';

const state = "(SELECT source FROM catalog_state WHERE id = 1)";
const noLp = "NOT EXISTS (SELECT 1 FROM festivals WHERE festival_id = ? AND owner = 'lp')";
const parentActive = "EXISTS (SELECT 1 FROM catalog_festivals WHERE festival_id = ? AND NULLIF(deleted_at, '') IS NULL)";
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export async function catalogSource(db) {
  return (await db.prepare('SELECT source FROM catalog_state WHERE id = 1').first())?.source;
}

export function editRoute(path, method) {
  if (method === 'POST' && path === 'festivals') return {entity:'festival', action:'create'};
  const match = path.match(/^(festivals|editions|changes)\/([^/]+)(?:\/(editions|restore))?$/);
  if (!match) return null;
  const [, resource, encoded, child] = match;
  let id;
  try { id = decodeURIComponent(encoded); } catch { return null; }
  if (method === 'POST' && resource === 'festivals' && child === 'editions') {
    return {entity:'edition', action:'create', festivalId:id};
  }
  if (method === 'POST' && resource === 'changes' && child === 'restore') return {action:'restore', changeId:id};
  if (!child && resource !== 'changes' && ['PATCH','DELETE'].includes(method)) {
    return {entity:resource === 'festivals' ? 'festival' : 'edition', id, action:method === 'PATCH' ? 'update' : 'delete'};
  }
  return null;
}

const festivalColumns = 'festival_id name name_ja aliases country region city timezone type genres genre_groups size_band setting founded_year brand_status official_url instagram ra_promoter_id coverage_tier merged_into owner source_record_id last_verified_at updated_at'.split(' ');
const editionColumns = 'edition_id festival_id edition_no date_start date_end date_precision event_status ticket_status country city location location_ja lat lng ticket_url source_url owner updated_at'.split(' ');

function projection(db, festivalId) {
  const staleEdition = `SELECT e.edition_id FROM editions e WHERE e.festival_id = ? AND e.owner = 'airtable'
    AND NOT EXISTS (SELECT 1 FROM catalog_public_editions c WHERE c.edition_id = e.edition_id)`;
  const upsert = (table, key, columns) => db.prepare(
    `INSERT INTO ${table} (${columns.join(', ')})
     SELECT ${columns.join(', ')} FROM catalog_public_${table} WHERE festival_id = ?
     ON CONFLICT (${key}) DO UPDATE SET
       ${columns.filter(column => column !== key).map(column => column + ' = excluded.' + column).join(', ')}
     WHERE ${table}.owner = 'airtable'`
  ).bind(festivalId);
  return [
    db.prepare(`DELETE FROM articles_links WHERE festival_id = ?
      AND EXISTS (SELECT 1 FROM festivals WHERE festival_id = ? AND owner = 'airtable')
      AND NOT EXISTS (SELECT 1 FROM catalog_public_festivals WHERE festival_id = ?)`).bind(festivalId, festivalId, festivalId),
    db.prepare(`UPDATE articles_links SET edition_id = NULL
      WHERE festival_id = ? AND edition_id IN (${staleEdition})`).bind(festivalId, festivalId),
    db.prepare(`DELETE FROM editions WHERE edition_id IN (${staleEdition})`).bind(festivalId),
    db.prepare(`DELETE FROM festivals WHERE festival_id = ? AND owner = 'airtable'
      AND NOT EXISTS (SELECT 1 FROM catalog_public_festivals WHERE festival_id = ?)`).bind(festivalId, festivalId),
    upsert('festivals', 'festival_id', festivalColumns),
    upsert('editions', 'edition_id', editionColumns),
  ];
}

function restrictedFields(patch, current) {
  const tier = typeof patch.coverage_tier === 'string' ? patch.coverage_tier.trim() : patch.coverage_tier;
  const merge = typeof patch.merged_into === 'string' ? patch.merged_into.trim() || null : patch.merged_into;
  return (Object.hasOwn(patch, 'merged_into') && merge !== (current.merged_into ?? null)) ||
    (Object.hasOwn(patch, 'coverage_tier') && tier !== current.coverage_tier &&
      (tier === 'skip' || current.coverage_tier === 'skip'));
}

export async function requiresCatalogAdmin(db, route, body) {
  if (['delete','restore'].includes(route.action)) return true;
  if (route.entity !== 'festival') return false;
  const patch = route.action === 'create' ? body?.festival : body?.set;
  if (!object(patch) || !('merged_into' in patch || 'coverage_tier' in patch)) return false;
  const current = route.id && await db.prepare(
    'SELECT coverage_tier, merged_into FROM catalog_festivals WHERE festival_id = ?'
  ).bind(route.id).first();
  return restrictedFields(patch, current || {coverage_tier:'directory'});
}

export async function editCatalog(db, route, body, user, check, proposal = {}) {
  const fail = (status, error, extra) => ({status, body:{error, ...extra}});
  let {entity, id, festivalId, action} = route;
  const create = action === 'create';
  const restore = action === 'restore';
  if (!object(body)) return fail(400, 'invalid_body');
  let patch = {};
  const allowed = create ? [entity, 'source_url']
    : action === 'update' ? ['base_version','set','source_url'] : ['base_version'];
  if (Object.keys(body).some(key => !allowed.includes(key))) return fail(400, 'unknown_field');
  if (!create && (!Number.isSafeInteger(body.base_version) || body.base_version < 1)) return fail(400, 'invalid_version');
  if (body.source_url != null && typeof body.source_url !== 'string') return fail(400, 'invalid_body');
  const sourceUrl = body.source_url?.trim() || proposal.sourceUrl || null;
  let change;
  if (restore) {
    change = await db.prepare('SELECT * FROM catalog_changes WHERE change_id = ?').bind(route.changeId).first();
    if (!change) return fail(404, 'not_found');
    ({entity, entity_id:id} = change);
  }
  const key = entity === 'festival' ? 'festival_id' : 'edition_id';
  const table = entity === 'festival' ? 'catalog_festivals' : 'catalog_editions';
  if (create) {
    if (!object(body[entity])) return fail(400, 'invalid_body');
    ({[key]:id, ...patch} = body[entity]);
    if (typeof id !== 'string') return fail(422, 'validation_failed', {errors:[{field:key, code:'invalid_id'}]});
    id = id.trim();
  } else if (action === 'update') {
    if (!object(body.set)) return fail(400, 'invalid_body');
    patch = {...body.set};
  }
  if (Object.keys(patch).some(field => !fields[entity].includes(field))) return fail(400, 'unknown_field');

  const read = () => db.prepare(`SELECT * FROM ${table} WHERE ${key} = ?`).bind(id).first();
  const current = await read();
  festivalId = entity === 'festival' ? id : current?.festival_id ?? festivalId;
  const lpOwned = async () => db.prepare(`SELECT 1 AS owned WHERE NOT (${noLp})`).bind(festivalId).first();
  if (festivalId && await lpOwned()) return fail(409, 'lp_owned');
  if (create && current) return fail(409, 'already_exists');
  if (!create && !current) return fail(404, 'not_found');
  if (!create && current.version !== body.base_version) return fail(409, 'version_conflict', {current});
  if (entity === 'edition' && !(check && proposal.pendingParent) && !await db.prepare(`SELECT 1 WHERE ${parentActive}`).bind(festivalId).first()) {
    return fail(404, 'not_found');
  }
  if (current?.deleted_at && !restore) return fail(404, 'not_found');
  if (restore && change.action !== 'create') {
    const before = JSON.parse(change.before || '{}');
    patch = Object.fromEntries(Object.entries(before).filter(([field]) => fields[entity].includes(field))
      .map(([field, value]) => [field, ['aliases','genres'].includes(field) && typeof value === 'string' ? JSON.parse(value) : value]));
    if ('deleted_at' in before) patch.deleted_at = before.deleted_at;
  }
  const defaults = entity === 'festival'
    ? {coverage_tier:'directory', aliases:'[]', genres:'[]', genre_groups:'[]'}
    : {event_status:'unknown'};
  const existing = current || defaults;
  if (sourceUrl && entity === 'edition' && !Object.hasOwn(patch, 'source_url')) patch.source_url = sourceUrl;
  if (user.role !== 'admin' && restrictedFields(patch, existing)) return fail(403, 'admin_required');

  const at = new Date().toISOString();
  const deleting = action === 'delete' || (restore && change.action === 'create');
  const {deleted_at:restoredDeletion, ...editable} = patch;
  const validation = deleting ? {values:{deleted_at:current.deleted_at || at}, errors:[]}
    : validateCatalog({entity, id, festivalId, current:existing, patch:editable, sourceUrl, create});
  const {values, errors} = validation;
  if (restore && restoredDeletion !== undefined) values.deleted_at = restoredDeletion;
  const next = {...existing, ...values};
  const mergeGuard = `EXISTS (SELECT 1 FROM catalog_festivals WHERE festival_id = ?
    AND NULLIF(deleted_at, '') IS NULL AND NULLIF(merged_into, '') IS NULL)`;
  const mergeChanged = !deleting && next.merged_into && Object.hasOwn(values, 'merged_into');
  if (mergeChanged && (next.merged_into === id || !await db.prepare(`SELECT 1 WHERE ${mergeGuard}`).bind(next.merged_into).first())) {
    errors.push({field:'merged_into', code:'invalid_merge_target'});
  }
  if (errors.length) return fail(422, 'validation_failed', {errors});

  const warnings = deleting || proposal.id || proposal.snapshot
    ? [] : await catalogWarnings(db, entity, id, festivalId, next);
  const after = Object.fromEntries(Object.entries(values).filter(([field, value]) => !current || (current[field] ?? null) !== value));
  const observed = current ? Object.fromEntries(Object.keys(values).map(field => [field, current[field] ?? null])) : null;
  const before = current ? Object.fromEntries(Object.keys(after).map(field => [field, current[field] ?? null])) : null;
  if (check || (!proposal.id && !create && !Object.keys(after).length)) {
    return {body:{row:current, version:current?.version ?? 0, before, after, warnings, ...(proposal.snapshot ? {observed, values, next} : {})}};
  }

  const guards = [`${state} = 'cms'`, noLp];
  const guardArgs = [festivalId];
  if (proposal.id) {
    guards.push("EXISTS (SELECT 1 FROM catalog_proposals WHERE proposal_id = ? AND status = 'pending')");
    guardArgs.push(proposal.id);
  }
  if (entity === 'edition') {
    guards.push(parentActive);
    guardArgs.push(festivalId);
  }
  if (mergeChanged) {
    guards.push(mergeGuard);
    guardArgs.push(next.merged_into);
  }
  const changeId = crypto.randomUUID();
  const statements = [];
  if (create) {
    const row = {
      ...defaults, ...values, [key]:id, festival_id:festivalId,
      airtable_record_id:'cms:' + changeId, updated_at:at, updated_by:user.uid,
    };
    const columns = Object.keys(row);
    const ordered = [key, ...columns.filter(column => column !== key)];
    statements.push(db.prepare(`INSERT INTO ${table} (${ordered.join(', ')})
      VALUES (CASE WHEN ${guards.join(' AND ')} THEN ? ELSE NULL END,
      ${ordered.slice(1).map(() => '?').join(', ')})`).bind(...guardArgs, ...ordered.map(column => row[column])));
  }
  const versionSql = create ? '0' : `(SELECT version FROM ${table} WHERE ${key} = ? AND version = ?
    AND NULLIF(deleted_at, '') IS ${current.deleted_at ? 'NOT ' : ''}NULL AND ${guards.join(' AND ')})`;
  const versionArgs = create ? [] : [id, body.base_version, ...guardArgs];
  statements.push(db.prepare(`INSERT INTO catalog_changes
    (change_id, at, actor_id, actor_name, entity, entity_id, action, base_version, "before", "after", source_url, proposal_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ${versionSql}, ?, ?, ?, ?)`).bind(
      changeId, at, user.uid, user.name, entity, id, action, ...versionArgs,
      before === null ? null : JSON.stringify(before), JSON.stringify(after), sourceUrl, proposal.id ?? null));
  if (!create && Object.keys(after).length) {
    statements.push(db.prepare(`UPDATE ${table} SET
      ${Object.keys(after).map(field => field + ' = ?').join(', ')},
      version = version + 1, updated_at = ?, updated_by = ? WHERE ${key} = ?`)
      .bind(...Object.values(after), at, user.uid, id));
  }
  if (proposal.id) {
    statements.push(db.prepare(`UPDATE catalog_proposals SET status = 'approved', decided_by = ?, decided_at = ?
      WHERE proposal_id = ?`).bind(user.uid, at, proposal.id));
  }
  statements.push(...projection(db, festivalId));
  statements.push(db.prepare(`SELECT * FROM ${table} WHERE ${key} = ?`).bind(id));
  try {
    const results = await db.batch(statements);
    const row = results.at(-1).results[0];
    return {body:{row, version:row.version, warnings, change:{
      change_id:changeId, at, actor_id:user.uid, actor_name:user.name, entity, entity_id:id,
      action, before, after, source_url:sourceUrl,
    }}};
  } catch {
    if (await catalogSource(db) !== 'cms') return fail(409, 'editing_disabled');
    if (proposal.id && !(await db.prepare("SELECT 1 FROM catalog_proposals WHERE proposal_id = ? AND status = 'pending'").bind(proposal.id).first())) {
      return fail(409, 'already_decided');
    }
    if (await lpOwned()) return fail(409, 'lp_owned');
    const latest = await read();
    if (create && latest) return fail(409, 'already_exists');
    if (!create && latest?.version !== body.base_version) return fail(409, 'version_conflict', {current:latest});
    return fail(503, 'catalog_unavailable');
  }
}

const festivalNames = row => [row.name, row.name_ja, ...JSON.parse(row.aliases || '[]')].filter(Boolean)
  .map(name => name.trim().normalize('NFKC').toLowerCase());

export async function festivalWarningIndex(db) {
  const {results} = await db.prepare(`SELECT festival_id, name, name_ja, aliases, official_url FROM catalog_festivals
    WHERE NULLIF(deleted_at, '') IS NULL
    UNION ALL SELECT festival_id, name, name_ja, aliases, official_url FROM festivals WHERE owner = 'lp'`).all();
  const names = new Map();
  const domains = new Map();
  const addKey = (map, key, id) => {
    // A null owner means the key belongs to multiple distinct festival IDs.
    if (!map.has(key)) map.set(key, id);
    else if (map.get(key) !== id) map.set(key, null);
  };
  const add = (id, row) => {
    for (const name of festivalNames(row)) addKey(names, name, id);
    const host = domain(row.official_url);
    if (host) addKey(domains, host, id);
  };
  for (const row of results) add(row.festival_id, row);
  return {names, domains, add};
}

export async function catalogWarnings(db, entity, id, festivalId, row, index) {
  const warnings = [];
  if (!row.country) warnings.push({field:'country', code:'missing_country'});
  if (!row.city) warnings.push({field:'city', code:'missing_city'});
  if (entity === 'edition') {
    const year = row.date_start?.slice(0, 4) || id.slice(festivalId.length + 1).match(/^\d{4}/)?.[0];
    if (year && await db.prepare(`SELECT 1 FROM catalog_editions WHERE festival_id = ? AND edition_id <> ?
      AND NULLIF(deleted_at, '') IS NULL
      AND (substr(date_start, 1, 4) = ? OR substr(edition_id, length(festival_id) + 2, 4) = ?) LIMIT 1`)
      .bind(festivalId, id, year, year).first()) warnings.push({field:'edition_id', code:'duplicate_year'});
    return warnings;
  }
  const {names, domains} = index ?? await festivalWarningIndex(db);
  const ownDomain = domain(row.official_url);
  if (festivalNames(row).some(name => names.has(name) && names.get(name) !== id)) {
    warnings.push({field:'name', code:'duplicate_name'});
  }
  if (domains.has(ownDomain) && domains.get(ownDomain) !== id) {
    warnings.push({field:'official_url', code:'duplicate_domain'});
  }
  if (row.coverage_tier === 'directory' && JSON.parse(row.genres).includes('PSYTRANCE') &&
      !JSON.parse(row.genre_groups).includes('TECHNO')) {
    warnings.push({field:'genres', code:'psytrance_policy', message:'PSYTRANCE だけ、または PSYTRANCE と AMBIENT のフェスは載せない決まりです'});
  }
  return warnings;
}
