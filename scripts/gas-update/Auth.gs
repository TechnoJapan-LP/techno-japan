var CMS_SESSION_TTL_MS = 24 * 60 * 60 * 1000;
var CMS_SESSIONS_KEY = 'CMS_SESSIONS';
var CMS_USERS_KEY = 'CMS_USERS';

function cmsJsonProperty_(key, fallback) {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty(key) || JSON.stringify(fallback)); }
  catch (e) { return fallback; }
}
function cmsHashUser_(salt, passHash) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(salt) + String(passHash));
  return Utilities.base64Encode(bytes);
}
function cmsUserName_(name) {
  return String(name || '').trim();
}
function cmsUser_(id) {
  var users = cmsJsonProperty_(CMS_USERS_KEY, {});
  return users && users[id] ? users[id] : null;
}
function cmsReadSessions_() { return cmsJsonProperty_(CMS_SESSIONS_KEY, {}); }
function cmsWriteSessions_(s) { PropertiesService.getScriptProperties().setProperty(CMS_SESSIONS_KEY, JSON.stringify(s)); }
function cmsPruneSessions_(s) {
  var now = Date.now(), out = {};
  for (var k in s) {
    var v = s[k], exp = typeof v === 'number' ? v : v && v.exp;
    if (exp && exp > now) out[k] = v;
  }
  return out;
}
function cmsSession_(token) {
  try {
    if (!token) return null;
    var s = cmsReadSessions_()[token];
    var normalized = typeof s === 'number' ? { exp: s, uid: '', name: '', role: 'admin', shared: true } : s;
    if (!normalized || !(normalized.exp > Date.now())) return null;
    if (normalized.uid) {
      var member = cmsUser_(normalized.uid);
      if (!member || member.disabled) return null;
      return { uid: normalized.uid, name: member.name, role: member.role, shared: false };
    }
    return { uid: '', name: normalized.name || '', role: normalized.role || 'admin', shared: normalized.shared !== false };
  } catch (e) { return null; }
}
function cmsValidateToken_(token) { return !!cmsSession_(token); }

function cmsLogin_(passHash, userName) {
  try {
    var name = cmsUserName_(userName), user = null, users = cmsJsonProperty_(CMS_USERS_KEY, {});
    if (name) {
      var wanted = name.toLowerCase();
      for (var id in users) {
        var candidate = users[id];
        if (candidate && !candidate.disabled && cmsUserName_(candidate.name).toLowerCase() === wanted &&
            cmsHashUser_(candidate.salt, passHash) === candidate.hash) { user = { id: id, name: candidate.name, role: candidate.role }; break; }
      }
    } else {
      var expected = PropertiesService.getScriptProperties().getProperty('CMS_PASSWORD_HASH');
      if (expected && passHash === expected) user = { name: '', role: 'admin', shared: true };
    }
    if (!user) return { status: 'error', message: 'invalid credentials' };
    var token = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
    var exp = Date.now() + CMS_SESSION_TTL_MS;
    var lock = LockService.getScriptLock(); lock.waitLock(20000);
    try {
      var sessions = cmsPruneSessions_(cmsReadSessions_());
      sessions[token] = { exp: exp, uid: user.id || '', name: user.name || '', role: user.role, shared: !!user.shared };
      cmsWriteSessions_(sessions);
    } finally { lock.releaseLock(); }
    return { status: 'ok', token: token, expires: exp, user: { name: user.name || '', role: user.role, shared: !!user.shared, id: user.id || '' } };
  } catch (err) { return { status: 'error', message: err.toString() }; }
}

function cmsPublicUsers_(users) {
  var out = [];
  for (var id in users) { var u = users[id]; if (u) out.push({ id: id, name: u.name, role: u.role, disabled: !!u.disabled, createdAt: u.createdAt || '', updatedAt: u.updatedAt || '' }); }
  return out;
}
function cmsUsersAction_(data, auth) {
  var action = String(data.action || ''), users = cmsJsonProperty_(CMS_USERS_KEY, {}), now = new Date().toISOString();
  if (action === 'cms_whoami') return cmsWhoami_(auth);
  if (!auth || !auth.user || auth.user.role !== 'admin') return { status: 'error', message: '権限がありません' };
  if (action === 'cms_users_list') return { status: 'ok', users: cmsPublicUsers_(users) };
  var id = String(data.id || '');
  if (action === 'cms_users_save') {
    var name = cmsUserName_(data.name), role = data.role === 'admin' ? 'admin' : 'editor';
    if (name.length < 1 || name.length > 30) return { status: 'error', message: '名前は1〜30文字で入力してください' };
    for (var key in users) if (key !== id && users[key] && cmsUserName_(users[key].name).toLowerCase() === name.toLowerCase()) return { status: 'error', message: '同じ名前のメンバーがいます' };
    if (id && !users[id]) return { status: 'error', message: 'メンバーが見つかりません' };
    if (id && id === auth.user.uid && role !== 'admin') return { status: 'error', message: '自分を編集者にはできません' };
    if (!id) { if (!data.passHash) return { status: 'error', message: '初期パスワードが必要です' }; id = Utilities.getUuid(); users[id] = { name: name, role: role, disabled: false, createdAt: now, updatedAt: now }; }
    users[id].name = name; users[id].role = role; users[id].updatedAt = now;
    if (data.passHash) { users[id].salt = Utilities.getUuid(); users[id].hash = cmsHashUser_(users[id].salt, data.passHash); }
    PropertiesService.getScriptProperties().setProperty(CMS_USERS_KEY, JSON.stringify(users));
    return { status: 'ok', users: cmsPublicUsers_(users) };
  }
  if (action === 'cms_users_disable') {
    if (!users[id]) return { status: 'error', message: 'メンバーが見つかりません' };
    if (id === auth.user.uid && data.disabled === true) return { status: 'error', message: '自分は無効化できません' };
    users[id].disabled = data.disabled === true; users[id].updatedAt = now;
    PropertiesService.getScriptProperties().setProperty(CMS_USERS_KEY, JSON.stringify(users));
    if (users[id].disabled) { var lock = LockService.getScriptLock(); lock.waitLock(20000); try { var sessions = cmsReadSessions_(); for (var token in sessions) if (sessions[token] && sessions[token].uid === id) delete sessions[token]; cmsWriteSessions_(sessions); } finally { lock.releaseLock(); } }
    return { status: 'ok', users: cmsPublicUsers_(users) };
  }
  return { status: 'error', message: 'unknown action' };
}
function cmsApplyUser_(data, auth) { if (auth && auth.user && !auth.user.shared) data.lastEditedBy = auth.user.name; }
function cmsWhoami_(auth) { return { status: 'ok', user: auth.user }; }

function cmsGuardedUpdateRow_(data) {
  var lock = LockService.getScriptLock();
  try { lock.waitLock(20000); } catch (e) { return { status: 'error', message: '混み合っています。数秒後にもう一度保存してください' }; }
  try {
    var expect = data.__expect;
    if (!expect || String(data.sheet || '').toUpperCase() === 'EDITIONS') return updateRow(data);
    var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(data.sheet), headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    var row = sheet.getRange(Number(data.row), 1, 1, sheet.getLastColumn()).getValues()[0], index = {};
    headers.forEach(function(h, i) { index[String(h).toLowerCase()] = i; });
    var idIndex = index[String(expect.idField || '').toLowerCase()], editIndex = index['lasteditedat'];
    if (idIndex === undefined || String(row[idIndex] instanceof Date ? row[idIndex].toISOString() : row[idIndex]).trim() !== String(expect.idValue || '').trim()) return { status: 'conflict', reason: 'row_moved', message: '行の位置が変わりました' };
    function comparable(v) { return v instanceof Date ? v.toISOString() : String(v == null ? '' : v).trim(); }
    function sameDate(a, b) { var as = comparable(a), bs = comparable(b), da = Date.parse(as), db = Date.parse(bs); return !isNaN(da) && !isNaN(db) ? da === db : as === bs; }
    if (!data.__force && editIndex !== undefined && !sameDate(row[editIndex], expect.lastEditedAt || '')) return { status: 'conflict', reason: 'changed', current: { lastEditedAt: comparable(row[editIndex]), lastEditedBy: index['lasteditedby'] === undefined ? '' : comparable(row[index['lasteditedby']]) } };
    delete data.__expect; delete data.__force;
    var result = updateRow(data); if (result && typeof result === 'object') result.lastEditedAt = data.lastEditedAt; return result;
  } finally { lock.releaseLock(); }
}
function cmsRevokeAllSessions_() { cmsWriteSessions_({}); }

var CMS_ADMIN_ONLY_ACTIONS = ['publish_data_js', 'delete_row', 'cms_trash_add', 'cms_trash_list', 'cms_trash_remove'];
function cmsDenyForRole_(data, auth) {
  var bulk = data && data.__bulk; if (data) delete data.__bulk;
  var role = auth && auth.user ? auth.user.role : 'admin';
  if (role === 'admin') return null;
  if (CMS_ADMIN_ONLY_ACTIONS.indexOf(String(data && data.action)) >= 0 || bulk) return { status: 'error', reason: 'forbidden', message: 'この操作は管理者だけができます' };
  return null;
}
