var CMS_TRASH_SHEET = 'CMS_TRASH';
var CMS_TRASH_HEADERS = ['TRASH_ID','SECTION','NAME','DELETED_AT','DELETED_BY','DATA_1','DATA_2','DATA_3','DATA_4'];
var CMS_TRASH_CHUNK = 45000;
var CMS_TRASH_TTL_MS = 30*24*60*60*1000;
var CMS_TRASH_MAX = 100;

function cmsTrashSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet(), sheet = ss.getSheetByName(CMS_TRASH_SHEET);
  if (!sheet) {
    sheet = ss.insertSheet(CMS_TRASH_SHEET);
    sheet.getRange(1, 1, 1, CMS_TRASH_HEADERS.length).setValues([CMS_TRASH_HEADERS]);
  }
  return sheet;
}
function cmsTrashDate_(value) {
  if (value instanceof Date) return value.getTime();
  var time = Date.parse(String(value || ''));
  return isNaN(time) ? NaN : time;
}
function cmsTrashPrune_(sheet) {
  var last = sheet.getLastRow(), now = Date.now(), rows = [];
  if (last < 2) return;
  var values = sheet.getRange(2, 1, last - 1, CMS_TRASH_HEADERS.length).getValues();
  values.forEach(function(row, index) {
    var time = cmsTrashDate_(row[3]);
    if (isNaN(time) || now - time <= CMS_TRASH_TTL_MS) rows.push({ row: index + 2, time: time });
  });
  while (rows.length > CMS_TRASH_MAX) rows.shift();
  var keep = {};
  rows.forEach(function(x) { keep[x.row] = true; });
  for (var r = last; r >= 2; r--) {
    var time = cmsTrashDate_(values[r - 2][3]);
    if ((isNaN(time) || now - time <= CMS_TRASH_TTL_MS) && keep[r]) continue;
    sheet.deleteRow(r);
  }
}
function cmsTrashAction_(data, auth) {
  if (!auth || !auth.user || auth.user.role !== 'admin') return { status: 'error', reason: 'forbidden', message: 'この操作は管理者だけができます' };
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return { status: 'error', message: '混み合っています。少し待ってからもう一度お試しください' };
  try {
    var sheet = cmsTrashSheet_(), action = String(data.action || '');
    if (action === 'cms_trash_add') {
      var section = String(data.section || '').trim(), allowed = ['venue','festival','artist','event','article','author'];
      var name = String(data.name || '').trim();
      if (allowed.indexOf(section) < 0 || !data.item || typeof data.item !== 'object') return { status: 'error', message: 'ごみ箱データが不正です' };
      if (name.length > 200) name = name.slice(0, 200);
      var json = JSON.stringify(data.item), chunks = [];
      for (var i = 0; i < json.length; i += CMS_TRASH_CHUNK) chunks.push(json.slice(i, i + CMS_TRASH_CHUNK));
      if (chunks.length > 4) return { status: 'error', message: 'データが大きすぎてごみ箱に入れられません' };
      while (chunks.length < 4) chunks.push('');
      var id = Utilities.getUuid(), deletedAt = new Date().toISOString();
      var r = sheet.getLastRow() + 1;
      var range = sheet.getRange(r, 1, 1, CMS_TRASH_HEADERS.length);
      range.setNumberFormat('@');
      range.setValues([[id, section, name, deletedAt, auth.user.name || '', chunks[0], chunks[1], chunks[2], chunks[3]]]);
      cmsTrashPrune_(sheet);
      return { status: 'ok', id: id };
    }
    cmsTrashPrune_(sheet);
    var last = sheet.getLastRow(), values = last < 2 ? [] : sheet.getRange(2, 1, last - 1, CMS_TRASH_HEADERS.length).getValues();
    if (action === 'cms_trash_list') {
      var items = [];
      for (var j = values.length - 1; j >= 0; j--) {
        var row = values[j], parsed;
        try { parsed = JSON.parse(String(row[5] || '') + String(row[6] || '') + String(row[7] || '') + String(row[8] || '')); } catch (e) { continue; }
        items.push({ id: String(row[0]), section: String(row[1]), name: String(row[2]), deletedAt: row[3] instanceof Date ? row[3].toISOString() : String(row[3]), deletedBy: String(row[4] || ''), item: parsed });
      }
      return { status: 'ok', items: items };
    }
    if (action === 'cms_trash_remove') {
      var wanted = String(data.id || ''), found = -1;
      for (var k = 0; k < values.length; k++) if (String(values[k][0]) === wanted) { found = k + 2; break; }
      if (found < 0) return { status: 'error', message: 'ごみ箱に見つかりません（ほかの人がすでに戻したか、削除した可能性があります）' };
      sheet.deleteRow(found); return { status: 'ok' };
    }
    return { status: 'error', message: '不明な操作です' };
  } finally { lock.releaseLock(); }
}
