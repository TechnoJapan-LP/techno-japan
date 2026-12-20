#!/usr/bin/env node
// GAS のコードをそのまま実行し、通信と待機を順番も含めて検査する。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('./gas-update/publish-data-js.gs', import.meta.url), 'utf8');
const script = new vm.Script(source, { filename: 'publish-data-js.gs' });
const url = 'https://api.github.com/repos/TechnoJapan-LP/techno-japan/contents/LP/data.js';
const token = 'fixture_GH_PAT_123456';
const content = '日本語のフェス情報 🎶\n'.repeat(120);
const initialSha = 'a'.repeat(40);
const commit = { sha: 'b'.repeat(40), html_url: 'https://example.invalid/commit/123' };
const success = { status: 'ok', sha: commit.sha, commitUrl: commit.html_url };
const recovered = { status: 'ok', sha: '', commitUrl: '', recovered: true };
const exhausted = 'GitHubに接続できませんでした（3回試しました）。1〜2分あけて、もう一度公開してください。';
const conflict = 'ほかの更新が先に公開されました。CMSを再読み込みしてから、もう一度公開してください。';

// GAS の実装とは別に、Node の UTF-8 バイト長から照合用の Git blob ID を作る。
function blobSha(text) {
  return createHash('sha1')
    .update('blob ' + Buffer.byteLength(text, 'utf8') + '\0')
    .update(text, 'utf8')
    .digest('hex');
}

function signedBytes(buffer) {
  return Array.from(new Int8Array(buffer));
}

function makeGas(responses = [], pat = token) {
  const calls = [];
  const events = [];
  const logs = [];
  const log = (...args) => logs.push(args);
  const ctx = vm.createContext({
    console: { log, error: log, warn: log, info: log },
    Logger: { log },
    PropertiesService: {
      getScriptProperties: () => ({ getProperty: key => key === 'GH_PAT' ? pat : null }),
    },
    Utilities: {
      Charset: { UTF_8: 'UTF-8' },
      DigestAlgorithm: { SHA_1: 'SHA_1' },
      sleep(ms) { events.push(ms); },
      newBlob: text => ({ getBytes: () => signedBytes(Buffer.from(text, 'utf8')) }),
      base64Encode(text, charset) {
        assert.equal(charset, 'UTF-8');
        return Buffer.from(text, 'utf8').toString('base64');
      },
      computeDigest(algorithm, bytes) {
        assert.equal(algorithm, 'SHA_1');
        return signedBytes(createHash('sha1').update(Buffer.from(bytes)).digest());
      },
    },
    UrlFetchApp: {
      fetch(requestUrl, options) {
        const response = responses[calls.length];
        events.push(options.method);
        calls.push({ url: requestUrl, options: structuredClone(options) });
        if (!response) throw new Error('予定外の通信');
        if (response.body instanceof Error) throw response.body;
        return {
          getResponseCode: () => response.code,
          getContentText: () => typeof response.body === 'string'
            ? response.body : JSON.stringify(response.body),
        };
      },
    },
  });
  script.runInContext(ctx);
  return { ctx, events, calls, logs };
}

// シナリオの数値は sleep のミリ秒。例外は fetch 内で投げ、HTTP 応答と区別する。
const get = (code, body) => ({ method: 'get', code, body });
const put = (code, body) => ({ method: 'put', code, body });
const read = get(200, { sha: initialSha });
const written = put(200, { commit });
const arrived = get(200, { sha: blobSha(content) });
const missing = get(404, { message: 'Not Found' });
const getFailed = get(0, new Error('使用できないアドレス'));
const putFailed = put(0, new Error('送信タイムアウト'));

function publish(steps, { data = { content }, pat = token, expectedSha = initialSha } = {}) {
  const responses = steps.filter(step => typeof step !== 'number');
  const { ctx, events, calls, logs } = makeGas(responses, pat);
  const result = structuredClone(ctx.publishDataJs_(data));

  // fetch 内の assert は GAS が通信例外として捕まえてしまうため、呼び出し後に検査する。
  assert.deepEqual(events, steps.map(step => typeof step === 'number' ? step : step.method));
  assert.ok(!JSON.stringify([result, logs]).includes(token), '応答またはログにトークンが含まれる');
  for (const call of calls) {
    const { options } = call;
    assert.equal(options.muteHttpExceptions, true);
    assert.equal(options.headers.Authorization, 'Bearer ' + token);
    assert.equal(options.headers.Accept, 'application/vnd.github+json');
    if (options.method === 'get') {
      assert.equal(call.url, url + '?ref=main');
      continue;
    }
    assert.equal(call.url, url);
    assert.equal(options.contentType, 'application/json');
    const expected = {
      message: data.message || 'cms: publish data.js',
      content: Buffer.from(data.content, 'utf8').toString('base64'),
      branch: 'main',
    };
    if (expectedSha !== null) expected.sha = expectedSha;
    assert.deepEqual(JSON.parse(options.payload), expected);
  }
  return result;
}

test('正常時は GET 1回、PUT 1回、待機なし。files は無視する', () => {
  const data = { content, message: '記事を公開', files: [{ path: 'LP/data-hub.js', content: '別の内容' }] };
  assert.deepEqual(publish([read, written], { data }), success);
});

test('GET 例外の2秒後に成功', () => {
  assert.deepEqual(publish([getFailed, 2000, read, written]), success);
});

test('GET 例外が3回続いたら PUT せず、元の理由を添えて返す', () => {
  assert.deepEqual(publish([getFailed, 2000, getFailed, 5000, getFailed]), {
    status: 'error', message: exhausted + '使用できないアドレス',
  });
});

test('GET 200 の壊れた JSON と sha 欠落は再取得する', () => {
  assert.deepEqual(publish([get(200, '{'), 2000, get(200, {}), 5000, read, written]), success);
});

test('GET 200 でも有効な sha を取得できなければ新規作成しない', () => {
  const result = publish([get(200, '{'), 2000, get(200, { sha: 123 }), 5000, get(200, { sha: '' })]);
  assert.equal(result.status, 'error');
  assert.ok(result.message.startsWith(exhausted));
  assert.match(result.message, /sha/);
});

test('GET 429 と 503 は再取得する', () => {
  assert.deepEqual(publish([get(429, {}), 2000, get(503, 'unavailable'), 5000, read, written]), success);
});

test('GET 401・403・409 は即エラーで PUT しない', () => {
  for (const code of [401, 403, 409]) {
    assert.deepEqual(publish([get(code, { message: 'denied' })]), {
      status: 'error', message: 'GitHub API ' + code + ': denied',
    });
  }
});

test('GET 404 の場合だけ sha なしで作成し、PUT 201 も成功', () => {
  assert.deepEqual(publish([missing, put(201, { commit })], { expectedSha: null }), success);
});

test('PUT 例外で未達なら、再取得して最初の sha で再送する', () => {
  assert.deepEqual(publish([read, putFailed, 2000, read, written]), success);
});

test('PUT 例外でも届いていたら再送しない', () => {
  assert.deepEqual(publish([read, putFailed, 2000, arrived]), recovered);
});

test('3回目の PUT が例外でも到達を確認する', () => {
  assert.deepEqual(publish([
    read, putFailed, 2000, read, putFailed, 5000, read, putFailed, arrived,
  ]), recovered);
});

test('3回とも未達なら、最後の確認後に元の理由を添えて返す', () => {
  assert.deepEqual(publish([
    read, putFailed, 2000, read, putFailed, 5000, read, putFailed, read,
  ]), { status: 'error', message: exhausted + '送信タイムアウト' });
});

test('PUT 500・429・409 は sha が変わっていなければ再送する', () => {
  for (const code of [500, 429, 409]) {
    assert.deepEqual(publish([read, put(code, {}), 2000, read, written]), success);
  }
});

test('PUT 後に別の更新や削除があれば上書きしない', () => {
  const other = get(200, { sha: 'c'.repeat(40) });
  for (const current of [other, missing]) {
    assert.deepEqual(publish([read, putFailed, 2000, current]), { status: 'error', message: conflict });
  }
  const createdByOther = publish([missing, put(409, {}), 2000, other], { expectedSha: null });
  assert.deepEqual(createdByOther, { status: 'error', message: conflict });
});

test('初回から送信内容と同じ sha なら到達済みと誤認しない', () => {
  const result = publish([arrived, putFailed, 2000, arrived, written], { expectedSha: blobSha(content) });
  assert.deepEqual(result, success);
});

test('PUT 後の再取得に失敗したら、公開を確認できないと伝えて再送を止める', () => {
  const result = publish([read, putFailed, 2000, getFailed, 2000, getFailed, 5000, getFailed]);
  assert.equal(result.status, 'error');
  assert.match(result.message, /公開されたか確認できませんでした/);
  assert.ok(result.message.includes(exhausted));
});

test('PUT 401・403・422 は再取得も再送もしない', () => {
  for (const code of [401, 403, 422]) {
    assert.deepEqual(publish([read, put(code, { message: 'rejected' })]), {
      status: 'error', message: 'GitHub API ' + code + ': rejected',
    });
  }
});

test('短い content とトークン未設定は通信前に止める', () => {
  assert.deepEqual(publish([], { data: { content: 'x'.repeat(999) } }), {
    status: 'error', message: 'publish_data_js: content missing or too short',
  });
  assert.deepEqual(publish([], { pat: null }), {
    status: 'error', message: 'GH_PAT not set in Script Properties',
  });
});

test('例外や API のメッセージがトークンを含んでも応答とログに出さない', () => {
  const reason = 'denied: Bearer ' + token + ' / ' + token;
  const failed = get(0, new Error(reason));
  const result = publish([failed, 2000, failed, 5000, failed]);
  assert.equal(result.status, 'error');
  assert.match(result.message, /denied/);
  const rejected = publish([read, put(422, { message: reason })]);
  assert.equal(rejected.status, 'error');
  assert.match(rejected.message, /denied/);
});

test('日本語・絵文字入りの blob sha が node:crypto と一致する', () => {
  const { ctx } = makeGas();
  assert.equal(ctx.publishBlobSha_(content), blobSha(content));
});
