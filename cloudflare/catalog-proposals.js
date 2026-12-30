import {catalogSource, catalogWarnings, editCatalog, festivalWarningIndex} from './catalog-edit.js';
import {domain, fields} from './catalog-validate.js';

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = (status, error, extra) => ({status, body:{error, ...extra}});
const arrays = ['aliases', 'genres'];
const actions = ['create', 'update', 'delete'];
const itemKeys = ['entity', 'entity_id', 'action', 'set', 'base_version', 'source_url', 'confidence', 'note'];

function operation(item, set, version) {
  const {entity, entity_id:id, action, festival_id:festivalId, source_url:sourceUrl} = item;
  const route = {entity, id, action, festivalId};
  const body = action === 'create' ? {[entity]:{...set, [entity + '_id']:id}, source_url:sourceUrl}
    : action === 'update' ? {set, base_version:version, source_url:sourceUrl} : {base_version:version};
  return {route, body};
}

async function editionParent(db, id, proposed) {
  const candidates = [
    id.match(/^(.+)-\d{4}$/)?.[1],
    id.match(/^(.+)-\d{4}-(?:[2-9]|[1-9]\d+)$/)?.[1],
  ].filter(Boolean);
  const matches = [];
  for (const candidate of candidates) {
    const row = await db.prepare(`SELECT 1 FROM catalog_festivals
      WHERE festival_id = ? AND NULLIF(deleted_at, '') IS NULL`).bind(candidate).first();
    if (row || proposed.has(candidate)) matches.push({id:candidate, pending:!row});
  }
  return matches.length === 1 ? matches[0] : null;
}

async function validateItem(db, input, proposed) {
  if (!object(input) || Object.keys(input).some(key => !itemKeys.includes(key)) ||
      !Object.hasOwn(fields, input.entity) || !actions.includes(input.action) ||
      typeof input.entity_id !== 'string' || !input.entity_id.trim() ||
      !object(input.set) || (input.action === 'delete' && Object.keys(input.set).length) ||
      (input.note != null && typeof input.note !== 'string')) return fail(400, 'invalid_item');
  const sourceUrl = typeof input.source_url === 'string' ? input.source_url.trim() : '';
  if (!domain(sourceUrl)) return fail(422, 'validation_failed', {
    errors:[{field:'source_url', code:sourceUrl ? 'invalid_url' : 'required'}],
  });
  if (input.confidence != null && !['low','medium','high'].includes(input.confidence)) {
    return fail(422, 'validation_failed', {errors:[{field:'confidence', code:'invalid_choice'}]});
  }

  const item = {...input, entity_id:input.entity_id.trim(), source_url:sourceUrl};
  const {entity, entity_id:id, action} = item;
  const create = action === 'create';
  const current = create ? null : await db.prepare(`SELECT * FROM catalog_${entity}s WHERE ${entity}_id = ?`).bind(id).first();
  if (!create && !current) return fail(404, 'not_found');
  let pendingParent = false;
  item.festival_id = entity === 'festival' ? id : current?.festival_id;
  if (create && entity === 'edition') {
    const parent = await editionParent(db, id, proposed);
    if (!parent) return fail(422, 'validation_failed', {errors:[{field:'edition_id', code:'invalid_parent'}]});
    item.festival_id = parent.id;
    pendingParent = parent.pending;
  }
  const version = current?.version ?? 0;
  if (input.base_version !== undefined) {
    if (!Number.isSafeInteger(input.base_version) || input.base_version < (create ? 0 : 1)) {
      return fail(400, 'invalid_version');
    }
    if (input.base_version !== version) return fail(409, 'version_conflict');
  }
  const {route, body} = operation(item, input.set, version);
  // A proposal requests review by an admin. Only the deciding user can apply the edit.
  const checked = await editCatalog(db, route, body, {role:'admin'}, true, {pendingParent, snapshot:true});
  if (checked.status) return checked;
  const {observed, values, next} = checked.body;
  const patch = action === 'delete' ? {} : Object.fromEntries(Object.keys(values).sort()
    .filter(field => fields[entity].includes(field))
    .map(field => [field, arrays.includes(field) ? JSON.parse(values[field]) : values[field]]));
  return {item, version, observed:action === 'delete' ? current : observed, patch, next};
}

export async function submitProposals(db, body, user) {
  if (!object(body) || typeof body.batch_title !== 'string' || !body.batch_title.trim() ||
      !Array.isArray(body.items) || !body.items.length || body.items.length > 50) {
    return fail(400, 'invalid_batch');
  }
  const parents = new Set(body.items.filter(item => item?.entity === 'festival' && item.action === 'create' &&
    typeof item.entity_id === 'string').map(item => item.entity_id.trim()));
  const issues = [];
  const validated = [];
  for (const [index, input] of body.items.entries()) {
    const result = await validateItem(db, input, parents);
    if (result.status) {
      issues.push({index, ...result.body});
      continue;
    }
    validated.push(result);
  }
  if (issues.length) return fail(422, 'invalid_items', {items:issues});

  let warningIndex;
  for (const {item, next} of validated) {
    if (item.entity !== 'festival' || item.action === 'delete') continue;
    warningIndex ??= await festivalWarningIndex(db);
    if (item.action === 'create') warningIndex.add(item.entity_id, next);
  }
  const statements = [];
  const batchId = crypto.randomUUID();
  const at = new Date().toISOString();
  for (const {item, patch, version, observed, next} of validated) {
    const warnings = item.action === 'delete' ? []
      : await catalogWarnings(db, item.entity, item.entity_id, item.festival_id, next, warningIndex);
    const serialized = JSON.stringify(patch);
    statements.push(db.prepare(`INSERT INTO catalog_proposals
      (proposal_id, batch_id, batch_title, entity, entity_id, action, patch, base_version, source_url,
       confidence, note, created_by, created_at, status, observed, festival_id, warnings, created_name)
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?
      WHERE NOT EXISTS (SELECT 1 FROM catalog_proposals
        WHERE status = 'pending' AND entity = ? AND entity_id = ? AND action = ? AND patch = ?
          AND (action <> 'create' OR festival_id = ?))
      RETURNING proposal_id`).bind(crypto.randomUUID(), batchId, body.batch_title.trim(),
      item.entity, item.entity_id, item.action, serialized, version, item.source_url,
      item.confidence ?? null, item.note?.trim() || null, user.uid ?? 'agent', at, JSON.stringify(observed),
      item.festival_id, JSON.stringify(warnings), user.name || (user.bearer ? '調査用の鍵' : user.uid),
      item.entity, item.entity_id, item.action, serialized, item.festival_id));
  }
  const results = await db.batch(statements);
  const created = results.flatMap(result => result.results.map(row => row.proposal_id));
  return {body:{batch_id:created.length ? batchId : null, created, duplicates:statements.length - created.length}};
}

function changedFields(item, current, observed) {
  if (item.action === 'create') return current ? [item.entity + '_id'] : [];
  if (!current || current.deleted_at || !observed) return ['version'];
  if (current.version === item.base_version) return [];
  if (item.action === 'delete') return ['version'];
  return Object.keys(observed).filter(field => (current[field] ?? null) !== observed[field]);
}

const currentColumns = entity => {
  const alias = entity === 'festival' ? 'f' : 'e';
  return ['version', 'deleted_at', ...fields[entity], ...(entity === 'festival' ? ['genre_groups'] : [])]
    .map(field => `'${field}', ${alias}.${field}`).join(', ');
};

export async function listProposals(db, status) {
  if (status !== 'pending') return fail(400, 'invalid_status');
  const {results} = await db.prepare(`SELECT p.*,
      CASE WHEN f.festival_id IS NOT NULL THEN json_object(${currentColumns('festival')})
           WHEN e.edition_id IS NOT NULL THEN json_object(${currentColumns('edition')}) END AS current,
      COALESCE(parent.name, f.name) AS festival_name
    FROM catalog_proposals p
    LEFT JOIN catalog_festivals f ON p.entity = 'festival' AND f.festival_id = p.entity_id
    LEFT JOIN catalog_editions e ON p.entity = 'edition' AND e.edition_id = p.entity_id
    LEFT JOIN catalog_festivals parent ON parent.festival_id = COALESCE(p.festival_id, e.festival_id)
    WHERE p.status = 'pending' ORDER BY p.created_at DESC, p.batch_id, p.proposal_id`).all();
  const batches = new Map();
  const proposedNames = new Map(results.filter(row => row.entity === 'festival' && row.action === 'create')
    .map(row => [row.entity_id, JSON.parse(row.patch).name]));
  for (const row of results) {
    const {batch_id, batch_title, created_at, created_by, created_name, ...item} = row;
    if (!batches.has(batch_id)) batches.set(batch_id, {batch_id, batch_title, created_at, created_by, created_name, items:[]});
    const current = JSON.parse(row.current);
    const observed = JSON.parse(row.observed);
    batches.get(batch_id).items.push({...item, current, observed, set:JSON.parse(row.patch),
      warnings:JSON.parse(row.warnings) ?? [], version_changed:(current?.version ?? 0) !== row.base_version,
      conflicts:changedFields(row, current, observed),
      festival_name:row.festival_name ?? proposedNames.get(row.festival_id) ?? row.festival_id ?? row.entity_id,
    });
  }
  return {body:{count:results.length, batches:[...batches.values()]}};
}

async function decideOne(db, proposalId, decision, user, confirmedVersion) {
  if (await catalogSource(db) !== 'cms') return fail(409, 'editing_disabled');
  const item = await db.prepare('SELECT * FROM catalog_proposals WHERE proposal_id = ?').bind(proposalId).first();
  if (!item) return fail(404, 'not_found');
  if (item.status !== 'pending') return fail(409, 'already_decided');
  if (decision === 'reject') {
    const [result] = await db.batch([db.prepare(`UPDATE catalog_proposals
      SET status = 'rejected', decided_by = ?, decided_at = ?
      WHERE proposal_id = ? AND status = 'pending'
        AND (SELECT source FROM catalog_state WHERE id = 1) = 'cms'
      RETURNING proposal_id`).bind(user.uid, new Date().toISOString(), item.proposal_id)]);
    if (result.results.length) return {body:{status:'rejected'}};
    return fail(409, await catalogSource(db) === 'cms' ? 'already_decided' : 'editing_disabled');
  }

  const {entity, entity_id:id} = item;
  const current = await db.prepare(`SELECT * FROM catalog_${entity}s WHERE ${entity}_id = ?`).bind(id).first();
  const observed = JSON.parse(item.observed);
  const conflicts = changedFields(item, current, observed);
  if (confirmedVersion !== undefined && confirmedVersion !== current?.version) return fail(409, 'conflict');
  if (conflicts.length && (item.action === 'create' || !current || current.deleted_at || !observed ||
      confirmedVersion !== current.version)) return fail(409, 'conflict', {fields:conflicts});
  const {route, body} = operation(item, JSON.parse(item.patch), current?.version ?? 0);
  const result = await editCatalog(db, route, body, user, false, {id:item.proposal_id, sourceUrl:item.source_url});
  if (result.body.error === 'version_conflict') return fail(409, 'conflict');
  return result.status ? result : {body:{status:'approved'}};
}

export async function decideProposals(db, body, user) {
  if (await catalogSource(db) !== 'cms') return fail(409, 'editing_disabled');
  if (!object(body) || !Array.isArray(body.decisions) || !body.decisions.length || body.decisions.length > 50 ||
      body.decisions.some(entry => !object(entry) || typeof entry.proposal_id !== 'string' || !entry.proposal_id ||
        !['approve','reject'].includes(entry.decision) ||
        (entry.confirmed_version !== undefined && (entry.decision !== 'approve' ||
          !Number.isSafeInteger(entry.confirmed_version) || entry.confirmed_version < 1)))) return fail(400, 'invalid_decisions');
  const ids = [...new Set(body.decisions.map(entry => entry.proposal_id))];
  const parents = await db.prepare(`SELECT proposal_id FROM catalog_proposals
    WHERE entity = 'festival' AND action = 'create' AND proposal_id IN (${ids.map(() => '?').join(', ')})`)
    .bind(...ids).all();
  const parentIds = new Set(parents.results.map(row => row.proposal_id));
  const decisions = body.decisions.map((entry, index) => ({...entry, index}));
  const priority = entry => entry.decision === 'approve' && parentIds.has(entry.proposal_id) ? 0 : 1;
  decisions.sort((a, b) => priority(a) - priority(b));
  const results = [];
  for (const {proposal_id, decision, confirmed_version, index} of decisions) {
    let result;
    try { result = await decideOne(db, proposal_id, decision, user, confirmed_version); }
    catch { result = fail(503, 'catalog_unavailable'); }
    results[index] = {proposal_id, ...result.body};
  }
  return {body:{results}};
}
