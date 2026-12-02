#!/usr/bin/env node
/**
 * scheduled-publish-trigger.gs の予約記事 status 自動切替を、GAS APIのモックで検査する。
 */

import fs from 'node:fs';
import vm from 'node:vm';
import { parsePublishAt } from './article-visibility.mjs';

const source = fs.readFileSync('scripts/gas-update/scheduled-publish-trigger.gs', 'utf8');
const failures = [];
function assert(condition, message) {
  if (!condition) failures.push(message);
}

function makeContext({ rows, lock = true, pageCodes = {}, fetchErrorIds = [], token = 'test-token', spreadsheetError = false } = {}) {
  const data = rows ? rows.map((row) => row.map((value) => {
    if (value && typeof value === 'object' && value.__date) return new Date(value.__date);
    return value;
  })) : null;
  const setValues = [];
  const fetches = [];
  let cacheClears = 0;
  const sheet = data && {
    getDataRange: () => ({ getValues: () => data }),
    getRange: (row, column) => ({
      setValue: (value) => {
        setValues.push({ row, column, value });
        data[row - 1][column - 1] = value;
      }
    })
  };
  const context = {
    console: { log() {}, error() {} },
    Date, String, Number, Boolean, Object, Array, RegExp, JSON, Math,
    encodeURIComponent,
    LockService: {
      getScriptLock: () => ({
        tryLock: () => lock,
        releaseLock: () => { context.released = true; }
      })
    },
    SpreadsheetApp: {
      getActiveSpreadsheet: () => {
        if (spreadsheetError) throw new Error('sheet unavailable');
        return { getSheetByName: () => sheet };
      }
    },
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => token }) },
    UrlFetchApp: {
      fetch: (url) => {
        fetches.push(url);
        if (url.includes('/articles/')) {
          const id = decodeURIComponent(url.split('/articles/')[1].replace(/\.html$/, ''));
          if (fetchErrorIds.includes(id)) throw new Error('network error');
          return { getResponseCode: () => pageCodes[id] ?? 404 };
        }
        return { getResponseCode: () => 204, getContentText: () => '' };
      }
    },
    clearSheetCache: () => { cacheClears += 1; },
    Utilities: { sleep() {} },
    ScriptApp: { newTrigger() { return { timeBased() { return this; }, everyHours() { return this; }, create() {} }; }, getProjectTriggers: () => [], deleteTrigger() {} },
    setValues, fetches, get cacheClears() { return cacheClears; }, released: false
  };
  vm.createContext(context);
  if (data) {
    for (let rowIndex = 0; rowIndex < data.length; rowIndex += 1) for (let i = 0; i < data[rowIndex].length; i += 1) {
      if (rows[rowIndex]?.[i]?.__date) data[rowIndex][i] = vm.runInContext(`new Date(${JSON.stringify(rows[rowIndex][i].__date)})`, context);
    }
  }
  vm.runInContext(source, context, { filename: 'scheduled-publish-trigger.gs' });
  return context;
}

function baseRows(status = 'scheduled', publishAt = '2026-12-02T22:00:00+09:00', id = 'future-festival') {
  return [['ID', 'Status', 'PUBLISHAT', 'title'], [id, status, publishAt, 'keep me']];
}

// 1, 6, 7: 200なら status 列だけを変更し、大文字ヘッダとキャッシュ消去も扱う。
{
  const c = makeContext({ rows: baseRows('SCHEDULED', '2026-12-02T22:00:00+09:00'), pageCodes: { 'future-festival': 200 } });
  const result = c.markLiveScheduledArticlesPublished();
  assert(result.switched.join() === 'future-festival', '200の予約記事が切り替わらない');
  assert(c.setValues.length === 1 && c.setValues[0].row === 2 && c.setValues[0].column === 2 && c.setValues[0].value === 'published', 'statusセル以外を書き換えている');
  assert(c.cacheClears === 1, '切替時のキャッシュ消去が1回ではない');
  assert(c.released, '正常終了時にロックを解放していない');
}

// 2: 未公開ページが404なら変更しない。
{
  const c = makeContext({ rows: baseRows(), pageCodes: { 'future-festival': 404 } });
  c.markLiveScheduledArticlesPublished();
  assert(c.setValues.length === 0 && c.cacheClears === 0, '404ページを published にしている');
}

// 3: 未来なら fetch もしない。
{
  const c = makeContext({ rows: baseRows('scheduled', '2099-12-02T22:00:00+09:00'), pageCodes: { 'future-festival': 200 } });
  c.markLiveScheduledArticlesPublished();
  assert(c.fetches.length === 0 && c.setValues.length === 0, '未来の予約記事を確認している');
}

// 4: published / draft は対象外。
{
  const rows = [['id', 'status', 'publishAt'], ['already', 'published', '2020-01-01'], ['drafted', 'draft', '2020-01-01']];
  const c = makeContext({ rows, pageCodes: { already: 200, drafted: 200 } });
  c.markLiveScheduledArticlesPublished();
  assert(c.fetches.length === 0 && c.setValues.length === 0, 'publishedまたはdraftを対象にしている');
}

// 5, 10: GASパーサーの代表入力をNode実装と比較する（Date型も含む）。
{
  const c = makeContext({ rows: baseRows('draft', '2020-01-01') });
  const inputs = ['2026-12-02', '2026-12-02T22:00', '2026-12-02T22:00:30', '2026-12-02T22:00:30+09:00', '2026-12-02T13:00:30Z', 'not-a-date', '', { __date: '2026-12-02T13:00:30.000Z' }];
  for (const input of inputs) {
    const gasInput = input && input.__date ? vm.runInContext(`new Date(${JSON.stringify(input.__date)})`, c) : input;
    const gas = c.parseScheduledPublishAt_(gasInput);
    const node = parsePublishAt(gasInput);
    assert(Boolean(gas) === Boolean(node) && (!gas || gas.getTime() === node.getTime()), `parse結果が不一致: ${String(input)}`);
  }
}

// 8: ロックが取れなければ何もしない。
{
  const c = makeContext({ rows: baseRows(), lock: false, pageCodes: { 'future-festival': 200 } });
  const result = c.markLiveScheduledArticlesPublished();
  assert(result.checked === 0 && result.switched.length === 0 && c.fetches.length === 0 && c.setValues.length === 0 && !c.released, 'ロック失敗時に処理している');
}

// 最大20件までしかページを fetch しない。
{
  const rows = [['id', 'status', 'publishAt']];
  const pageCodes = {};
  for (let i = 0; i < 21; i += 1) {
    const id = `article-${i}`;
    rows.push([id, 'scheduled', '2020-01-01']);
    pageCodes[id] = 200;
  }
  const c = makeContext({ rows, pageCodes });
  const result = c.markLiveScheduledArticlesPublished();
  assert(result.checked === 20 && c.fetches.length === 20 && result.switched.length === 20, 'fetch上限20件を守っていない');
}

// 9: status切替が例外でも workflow dispatch は続く。
{
  const c = makeContext({ spreadsheetError: true });
  c.dispatchScheduledPublishCheck();
  assert(c.fetches.length === 1 && c.fetches[0].includes('actions/workflows/scheduled-publish.yml/dispatches'), 'status切替例外後にworkflowを起動していない');
}

if (failures.length) {
  console.error('✗ GAS予約記事status自動切替の検査に失敗');
  failures.forEach((failure) => console.error(`  - ${failure}`));
  process.exit(1);
}
console.log('✅ GAS予約記事status自動切替を確認（VMモック、日時パーサー比較を含む）');
