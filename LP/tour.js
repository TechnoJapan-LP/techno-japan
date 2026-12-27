/* TOKYO PARTY TOUR（/tour.html・/en/tour.html）のページのスクリプト。2026-12 読みやすさ改修 ユニット6。
 *
 * 1. 日本時間の今日より前の日程の札を隠す。全部隠れたら「日程0件」の文を出す。
 *    受付中（状態 C）で受付中の日が全部過ぎたら、はじめの画面のボタンを状態 B の言葉にする。
 *    ビルドでは外さない（ビルドの時刻で生成ページを変えない。GitHub の自動検査が落ちるため）。
 * 2. 予約リクエストのフォーム（受付中の時だけページにある）。送り先は Google フォームの formResponse。
 *    mode:'no-cors' で返事は読めないので、届いたかは Google 側の通知で確かめる（運営の手順）。
 *    お客さんの個人情報なので、formsubmit などほかの転送先には送らない。
 *    GA4 には generate_lead だけ（名前・メールは送らない）。
 * 3. 流入元（utm_source / utm_medium / utm_content）を、その訪問の間だけ sessionStorage に覚えて隠し欄へ。
 */
(function () {
  'use strict';
  var page = document.querySelector('.tour-page');
  if (!page) return;
  var isEn = document.documentElement.lang === 'en';
  var today = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);

  /* 1. 過ぎた日程 */
  var list = page.querySelector('[data-tour-dates]');
  var empty = page.querySelector('[data-tour-empty]');
  var cards = list ? Array.prototype.slice.call(list.querySelectorAll('[data-date]')) : [];
  var visible = 0;
  cards.forEach(function (card) {
    var past = card.getAttribute('data-date') < today;
    card.hidden = past;
    if (!past) visible += 1;
  });
  if (list) list.hidden = visible === 0;
  if (empty) empty.hidden = visible > 0;

  var form = document.getElementById('tour-form');
  var choices = form ? Array.prototype.slice.call(form.querySelectorAll('.tour-choice[data-date]')) : [];
  var openChoices = 0;
  choices.forEach(function (choice) {
    var past = choice.getAttribute('data-date') < today;
    choice.hidden = past;
    var input = choice.querySelector('input');
    if (input) { input.disabled = past; if (past) input.checked = false; }
    if (!past) openChoices += 1;
  });
  if (form && openChoices === 0) {
    var next = form.querySelector('input[data-next]');
    if (next) next.checked = true;
    var cta = page.querySelector('[data-tour-cta][data-tour-cta-b]');
    if (cta) cta.textContent = cta.getAttribute('data-tour-cta-b');
  }

  /* 日程の札の「この日をリクエストする」: その日を選んだ状態でフォームへ */
  page.addEventListener('click', function (event) {
    var link = event.target.closest && event.target.closest('[data-tour-date]');
    if (!link || !form) return;
    var input = form.querySelector('input[data-date="' + link.getAttribute('data-tour-date') + '"]');
    if (input && !input.disabled) input.checked = true;
  });

  if (!form) return;

  /* 3. 流入元 */
  var KEY = 'tj_tour_source';
  var source = '';
  try { source = sessionStorage.getItem(KEY) || ''; } catch (e) { source = ''; }
  if (!source) {
    var params = new URLSearchParams(location.search);
    var parts = ['utm_source', 'utm_medium', 'utm_content'].map(function (k) { return (params.get(k) || '').toLowerCase().replace(/[^a-z0-9_.-]/g, '').slice(0, 60); });
    source = parts[0] ? parts.filter(Boolean).join(' / ') : 'direct';
    try { sessionStorage.setItem(KEY, source); } catch (e) { /* 覚えられなくても送れる */ }
  }
  var sourceInput = form.querySelector('[data-tour-source]');
  if (sourceInput) sourceInput.value = source;

  /* 2. フォーム */
  var copy = isEn ? {
    name: 'Enter your name.', email: 'Check your email address.', people: 'Tell us how many people.',
    date: 'Tell us which date you would like.', agreement: 'Please agree to the house rules and the cancellation policy.',
    sending: 'Sending…'
  } : {
    name: 'お名前を入れてください。', email: 'メールアドレスを確かめてください。', people: '人数を入れてください。',
    date: '希望日に印を付けてください。', agreement: '参加の条件とキャンセルの決まりへの同意が必要です。',
    sending: '送信中…'
  };
  var fields = Array.prototype.slice.call(form.querySelectorAll('[data-field]'));
  var fieldOf = function (key) { return form.querySelector('[data-field="' + key + '"]'); };
  var setError = function (key, message) {
    var f = fieldOf(key);
    if (!f) return;
    f.classList.add('is-invalid');
    var box = f.querySelector('.tour-field-error');
    if (box) { box.textContent = message; box.hidden = false; }
    f.querySelectorAll('input, select, textarea').forEach(function (c) { c.setAttribute('aria-invalid', 'true'); });
  };
  var clearErrors = function () {
    fields.forEach(function (f) {
      f.classList.remove('is-invalid');
      var box = f.querySelector('.tour-field-error');
      if (box) { box.textContent = ''; box.hidden = true; }
      f.querySelectorAll('[aria-invalid]').forEach(function (c) { c.removeAttribute('aria-invalid'); });
    });
  };
  var value = function (key) {
    var f = fieldOf(key);
    if (!f) return '';
    var checked = f.querySelector('input[type="radio"]:checked, input[type="checkbox"]:checked');
    if (checked) return checked.value;
    var c = f.querySelector('input:not([type="radio"]):not([type="checkbox"]), select, textarea');
    return c ? String(c.value || '').trim() : '';
  };
  var done = document.getElementById('tour-form-done');
  var failed = document.getElementById('tour-form-error');
  var submit = document.getElementById('tour-submit');
  var submitLabel = submit ? submit.textContent : '';
  var receive = function () {
    form.hidden = true;
    if (failed) failed.hidden = true;
    if (done) { done.hidden = false; done.setAttribute('tabindex', '-1'); done.focus(); }
  };

  form.addEventListener('submit', function (event) {
    event.preventDefault();
    clearErrors();
    var errors = [];
    if (!value('name')) errors.push('name');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value('email'))) errors.push('email');
    if (!value('people')) errors.push('people');
    if (!value('date')) errors.push('date');
    if (!value('agreement')) errors.push('agreement');
    if (errors.length) {
      errors.forEach(function (key) { setError(key, copy[key]); });
      var first = fieldOf(errors[0]).querySelector('input, select, textarea');
      if (first) first.focus();
      return;
    }
    // ロボットよけ: 人に見えない欄に中身があれば送らずに受付の表示だけ
    var hp = form.querySelector('[name="website"]');
    if (hp && hp.value.trim()) { receive(); return; }

    var action = form.getAttribute('data-action') || '';
    if (!/^https:\/\/docs\.google\.com\/forms\/d\/e\/[A-Za-z0-9_-]+\/formResponse$/.test(action)) {
      if (failed) failed.hidden = false;
      return;
    }
    var body = new URLSearchParams();
    form.querySelectorAll('[name^="entry."]').forEach(function (c) {
      if (c.disabled) return;
      if ((c.type === 'radio' || c.type === 'checkbox') && !c.checked) return;
      if (String(c.value || '').trim()) body.append(c.name, String(c.value).trim());
    });
    if (submit) { submit.disabled = true; submit.textContent = copy.sending; }
    fetch(action, { method: 'POST', mode: 'no-cors', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body })
      .then(function () {
        if (typeof window.tjTrack === 'function') {
          window.tjTrack('generate_lead', { form_id: 'tour', language: document.documentElement.lang, source: source });
        }
        receive();
      })
      .catch(function () {
        if (failed) failed.hidden = false;
        if (submit) { submit.disabled = false; submit.textContent = submitLabel; }
      });
  });
})();
