/**
 * 予約公開の見回りを、GitHub Actionsのworkflow_dispatchで1時間ごとに開始する。
 *
 * 背景: GitHub Actionsのcronは間引かれることがあり、2026-11-20にも
 * 16時間で2回しか実行されず、16:00 JSTの予約記事が公開されなかった。
 * ARTICLES の予約記事は、公開済みページが HTTP 200 になったときだけ status を
 * published に自動切替する。書き換えるのは status セルだけで、1時間おきの見回り
 * のため切替は公開後最大1時間遅れる（公開後の次の回に切り替わる）。
 * 貼り付け方: Apps Script「Techno Japan」で「ファイル」→「＋」→「スクリプト」から
 * scheduled-publish-trigger を作り、この内容を貼って保存した後、
 * setupScheduledPublishTrigger をエディタから1回実行する（詳しくはREADME）。
 * 時間主導トリガーは保存済みの最新コードで動くため、ウェブアプリの再デプロイは不要。
 * 初回実行時に、外部URL取得と時間主導トリガー管理の権限承認ダイアログが表示される。
 *
 * Script PropertiesにGITHUB_ACTIONS_TOKENを登録しておくこと。
 * トークンをログ・例外・レスポンスへ含めてはならない。
 */

const SCHEDULED_PUBLISH_WORKFLOW =
  'https://api.github.com/repos/TechnoJapan-LP/techno-japan/actions/workflows/scheduled-publish.yml/dispatches';

function parseScheduledPublishAt_(value) {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  const raw = String(value == null ? '' : value).trim();
  if (!raw) return null;
  let normalized = raw;
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) normalized = raw + 'T00:00:00+09:00';
  else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(raw)) normalized = raw + ':00+09:00';
  else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(raw)) normalized = raw + '+09:00';
  else if (/^\d{4}-\d{2}-\d{2}T/.test(raw) && /Z$|[+-]\d{2}:?\d{2}$/.test(raw)) normalized = raw;
  else return null;
  const date = new Date(normalized);
  return Number.isNaN(date.getTime()) ? null : date;
}

function markLiveScheduledArticlesPublished() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) {
    console.log('予約記事の status 自動切替は、ロック取得できないため見送ります');
    return { checked: 0, switched: [] };
  }

  try {
    const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('ARTICLES');
    const values = sheet.getDataRange().getValues();
    const headers = values[0] || [];
    const columns = {};
    headers.forEach(function(header, index) {
      const name = String(header == null ? '' : header).trim().toLowerCase();
      if (name === 'id' || name === 'status' || name === 'publishat') columns[name] = index;
    });
    if (columns.id == null || columns.status == null || columns.publishat == null) {
      console.error('ARTICLES に id / status / publishAt 列がありません');
      return { checked: 0, switched: [] };
    }

    const now = new Date();
    const result = { checked: 0, switched: [] };
    for (let rowIndex = 1; rowIndex < values.length && result.checked < 20; rowIndex += 1) {
      const row = values[rowIndex];
      if (String(row[columns.status] == null ? '' : row[columns.status]).trim().toLowerCase() !== 'scheduled') continue;
      const publishAt = parseScheduledPublishAt_(row[columns.publishat]);
      if (!publishAt || publishAt.getTime() > now.getTime()) continue;
      const id = String(row[columns.id] == null ? '' : row[columns.id]).trim();
      if (!/^[a-z0-9-]+$/.test(id)) continue;

      const url = 'https://techno-japan.media/articles/' + encodeURIComponent(id) + '.html';
      result.checked += 1;
      let response;
      try {
        response = UrlFetchApp.fetch(url, { muteHttpExceptions: true, followRedirects: true });
      } catch (error) {
        continue;
      }
      if (response.getResponseCode() !== 200) continue;

      sheet.getRange(rowIndex + 1, columns.status + 1).setValue('published');
      result.switched.push(id);
      console.log('予約記事を published に切り替えました: ' + id);
    }

    if (result.switched.length && typeof clearSheetCache === 'function') clearSheetCache('ARTICLES');
    return result;
  } finally {
    lock.releaseLock();
  }
}

function dispatchScheduledPublishCheck() {
  try {
    markLiveScheduledArticlesPublished();
  } catch (e) {
    console.error('status 自動切替に失敗: ' + (e && e.message));
  }
  const token = PropertiesService.getScriptProperties().getProperty('GITHUB_ACTIONS_TOKEN');
  if (!token) {
    throw new Error('GITHUB_ACTIONS_TOKEN が未設定です');
  }

  let lastError;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const response = UrlFetchApp.fetch(SCHEDULED_PUBLISH_WORKFLOW, {
        method: 'post',
        contentType: 'application/json',
        headers: {
          Authorization: 'Bearer ' + token,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28'
        },
        payload: JSON.stringify({ ref: 'main' }),
        muteHttpExceptions: true
      });
      const code = response.getResponseCode();

      if (code === 204) {
        console.log('scheduled-publish.yml を起動しました: ' + new Date().toISOString());
        return;
      }

      const body = response.getContentText().slice(0, 200);
      console.error('workflow_dispatch failed: HTTP ' + code + ' ' + body);
      if (code >= 500 && code < 600 && attempt === 0) {
        Utilities.sleep(10000);
        continue;
      }
      const httpError = new Error('workflow_dispatch failed: HTTP ' + code);
      httpError.retryable = false;
      throw httpError;
    } catch (error) {
      lastError = error;
      if (error.retryable === false) {
        throw error;
      }
      if (attempt === 1) {
        throw new Error('scheduled publish dispatch failed after retry');
      }
      Utilities.sleep(10000);
    }
  }

  throw lastError || new Error('scheduled publish dispatch failed');
}

function setupScheduledPublishTrigger() {
  removeScheduledPublishTrigger();
  ScriptApp.newTrigger('dispatchScheduledPublishCheck')
    .timeBased()
    .everyHours(1)
    .create();
  const count = ScriptApp.getProjectTriggers().filter(function(trigger) {
    return trigger.getHandlerFunction() === 'dispatchScheduledPublishCheck';
  }).length;
  console.log('dispatchScheduledPublishCheck のトリガーを ' + count + ' 本作成しました');
}

function removeScheduledPublishTrigger() {
  ScriptApp.getProjectTriggers().forEach(function(trigger) {
    if (trigger.getHandlerFunction() === 'dispatchScheduledPublishCheck') {
      ScriptApp.deleteTrigger(trigger);
    }
  });
  console.log('dispatchScheduledPublishCheck の既存トリガーを削除しました');
}
