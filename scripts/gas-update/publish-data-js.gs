/* CMS: コード.gs の publishDataJs_ を、このファイル全体で置き換える。 */
function publishFetch_(url, options) {
  var code = 0;
  var body = {};
  var error = '';
  options.muteHttpExceptions = true;
  try {
    var response = UrlFetchApp.fetch(url, options);
    code = response.getResponseCode();
    var text = response.getContentText();
    // JSON でないエラー応答でも、再試行の判断には元の HTTP ステータスを使う。
    try { body = JSON.parse(text) || {}; } catch (ignored) {}
    if (code !== 200 && !(code === 201 && options.method === 'put')) {
      error = 'GitHub API ' + code + ': ' + (body.message || 'unknown');
    }
  } catch (e) {
    code = 0;
    error = String(e && e.message || e);
  }
  // 例外や GitHub のメッセージが認証ヘッダーを含んでも CMS に返さない。
  var auth = options.headers && options.headers.Authorization;
  var token = String(auth || '').replace(/^Bearer\s+/i, '');
  if (token) error = error.split(token).join('[redacted]');
  return { code: code, body: body, error: error };
}

function publishRetryable_(code) {
  return code === 0 || code === 429 || code >= 500;
}

function publishReadSha_(url, headers) {
  var delays = [2000, 5000];
  for (var attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) Utilities.sleep(delays[attempt - 1]);
    var result = publishFetch_(url + '?ref=main', { method: 'get', headers: headers });
    if (result.code === 200) {
      var sha = result.body.sha;
      if (typeof sha === 'string' && sha.trim()) return { ok: true, sha: sha };
      result.error = 'GitHub API 200: 応答のJSONからshaを取得できませんでした。';
    } else if (result.code === 404) {
      return { ok: true, sha: null };
    } else if (!publishRetryable_(result.code)) {
      return { ok: false, message: result.error };
    }
  }
  return { ok: false, message: 'GitHubに接続できませんでした（3回試しました）。1〜2分あけて、もう一度公開してください。' + result.error };
}

function publishBlobSha_(content) {
  // Git の blob ヘッダーには UTF-8 のバイト数が入る。GAS の byte[] は符号付き。
  var bytes = Utilities.newBlob(String(content)).getBytes();
  var header = Utilities.newBlob('blob ' + bytes.length + '\0').getBytes();
  var digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_1, header.concat(bytes));
  return digest.map(function (b) {
    return ('0' + (b & 255).toString(16)).slice(-2);
  }).join('');
}

function publishDataJs_(data) {
  if (!data || !data.content || String(data.content).length < 1000) {
    return { status: 'error', message: 'publish_data_js: content missing or too short' };
  }
  var token = PropertiesService.getScriptProperties().getProperty('GH_PAT');
  if (!token) return { status: 'error', message: 'GH_PAT not set in Script Properties' };
  var url = 'https://api.github.com/repos/TechnoJapan-LP/techno-japan/contents/LP/data.js';
  var headers = { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json' };
  var initial = publishReadSha_(url, headers);
  if (!initial.ok) return { status: 'error', message: initial.message };

  // 初回の sha を固定し、再送時にも別の更新を上書きしない。404 のときだけ新規作成。
  var content = String(data.content);
  var payload = {
    message: data.message || 'cms: publish data.js',
    content: Utilities.base64Encode(content, Utilities.Charset.UTF_8),
    branch: 'main'
  };
  if (initial.sha !== null) payload.sha = initial.sha;
  var options = {
    method: 'put', headers: headers, contentType: 'application/json',
    payload: JSON.stringify(payload)
  };
  var delays = [2000, 5000];
  for (var attempt = 0; attempt < 3; attempt++) {
    var result = publishFetch_(url, options);
    if (result.code === 200 || result.code === 201) {
      var commit = result.body.commit || {};
      return { status: 'ok', sha: commit.sha || '', commitUrl: commit.html_url || '' };
    }
    if (!publishRetryable_(result.code) && result.code !== 409) {
      return { status: 'error', message: result.error };
    }

    // 応答だけが失われた可能性がある。最後の PUT 後も到達を確認する。
    if (attempt < delays.length) Utilities.sleep(delays[attempt]);
    var current = publishReadSha_(url, headers);
    if (!current.ok) {
      return { status: 'error', message: '公開されたか確認できませんでした。' + current.message };
    }
    if (current.sha !== initial.sha) {
      if (current.sha === publishBlobSha_(content)) {
        return { status: 'ok', sha: '', commitUrl: '', recovered: true };
      }
      return { status: 'error', message: 'ほかの更新が先に公開されました。CMSを再読み込みしてから、もう一度公開してください。' };
    }
  }
  return { status: 'error', message: 'GitHubに接続できませんでした（3回試しました）。1〜2分あけて、もう一度公開してください。' + result.error };
}
