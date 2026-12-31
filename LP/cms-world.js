(() => {
  const get = id => document.getElementById('world-' + id);
  const pageSize = 60;
  const urlFields = new Set(['official_url', 'ticket_url', 'source_url', 'last_source_url', 'instagram']);
  const importDateFormat = new Intl.DateTimeFormat('sv-SE', {
    timeZone:'Asia/Tokyo', year:'numeric', month:'2-digit', day:'2-digit',
    hour:'2-digit', minute:'2-digit', hourCycle:'h23',
  });
  const tierLabels = {directory:'ディレクトリ', skip:'掲載対象外', editorial:'サイト掲載分'};
  const labels = {
    festival_id:'フェスID', name:'名前', name_ja:'日本語名', aliases:'別名',
    country:'国', region:'地域', city:'都市', timezone:'タイムゾーン', type:'種類',
    genres:'ジャンル', genre_groups:'ジャンル分類', size_band:'規模', setting:'開催環境',
    founded_year:'開始年', brand_status:'活動状況', official_url:'公式URL',
    instagram:'Instagram', ra_promoter_id:'RAプロモーターID', coverage_tier:'掲載区分',
    merged_into:'統合先', owner:'掲載元', source_record_id:'元レコードID',
    last_verified_at:'確認日', skip_reason:'掲載対象外の理由', notes:'Airtable のメモ', memo:'メモ',
    last_source_url:'確認ソース', airtable_record_id:'AirtableレコードID',
    version:'バージョン', updated_at:'更新日時', updated_by:'更新者', deleted_at:'削除日時',
    edition_id:'開催回ID', edition_no:'開催回番号', date_start:'開始日', date_end:'終了日',
    date_precision:'日程の精度', event_status:'開催状況', ticket_status:'チケット状況',
    location:'会場', location_ja:'会場（日本語）', lat:'緯度', lng:'経度',
    ticket_url:'チケットURL', source_url:'出典URL', confidence:'確度',
  };
  let rows;
  let listMark;
  let access;
  let detail;
  let drafts;
  let dirty = false;
  let saving = false;
  let filtered = [];
  let shown = 0;
  let exchange;
  const loginAgain = 'CMS にログインし直してから開いてください。';
  let generation = 0;
  let failedAction;
  let previousButton;
  let proposalRequest = 0;
  let deciding = false;
  const proposalSelections = new Map();

  function el(tag, value) {
    const node = document.createElement(tag);
    if (value != null) node.textContent = value;
    return node;
  }

  async function ensureSession(token, mark, renew = false) {
    // Serialize exchanges so an older response cannot overwrite a newer cookie in this tab.
    while (exchange) {
      if (exchange.mark === mark) return exchange.done;
      await exchange.done.catch(() => {});
    }
    if (cmsLoggingOut || token !== AUTH_TOKEN) throw new Error('auth');
    if (!renew && sessionStorage.getItem(CMS_WORLD_SESSION_MARK) === mark) return;
    sessionStorage.removeItem(CMS_WORLD_SESSION_MARK);
    const done = (async () => {
      try {
        const response = await fetch('/api/cms/session', {
          method:'POST',
          headers:{'Content-Type':'application/json'},
          body:JSON.stringify({token}),
          signal:AbortSignal.timeout(12000),
        });
        if (!response.ok || cmsLoggingOut || token !== AUTH_TOKEN) throw new Error('auth');
        sessionStorage.setItem(CMS_WORLD_SESSION_MARK, mark);
      } catch {
        throw new Error('auth');
      } finally {
        exchange = undefined;
      }
    })();
    exchange = {mark, done};
    return done;
  }

  async function api(path, options) {
    const token = AUTH_TOKEN;
    if (!token || cmsLoggingOut) throw new Error('auth');
    const mark = (await sha256(token)).slice(0, 32);
    const headers = new Headers(options?.headers);
    // The Worker also checks the mark against the signed cookie, which another tab may replace.
    headers.set('X-CMS-Session-Mark', mark);
    const send = () => {
      if (cmsLoggingOut || token !== AUTH_TOKEN) throw new Error('auth');
      return fetch('/api/cms/' + path, {...options, headers});
    };
    await ensureSession(token, mark);
    let response = await send();
    if (response.status === 401) {
      await ensureSession(token, mark, true);
      response = await send();
    }
    if (token !== AUTH_TOKEN) throw new Error('auth');
    const result = await response.json();
    if (!response.ok) throw Object.assign(new Error(response.status === 401 ? 'auth' : 'load'), {result});
    return result;
  }

  function select(id, values, format = value => value) {
    const all = el('option', 'すべて');
    all.value = '';
    get(id).replaceChildren(all, ...[...new Set(values.filter(Boolean))].sort().map(value => {
      const option = el('option', format(value));
      option.value = value;
      return option;
    }));
  }

  function appendPage() {
    const fragment = document.createDocumentFragment();
    for (const row of filtered.slice(shown, shown + pageSize)) {
      const button = el('button');
      button.type = 'button';
      button.className = 'btn';
      button.append(
        el('strong', row.name + (row.deleted_at ? '（削除済み）' : '')),
        el('span', [row.country, row.city].filter(Boolean).join(' / ') || '—'),
        el('span', nextDate(row.next_edition)),
        el('span', row.genres.join(' / ') || '—'),
        el('span', row.last_verified_at || '確認日なし')
      );
      button.addEventListener('click', () => {
        previousButton = button;
        openDetail(row.festival_id);
      });
      const item = el('li');
      item.append(button);
      fragment.append(item);
    }
    get('rows').append(fragment);
    shown += pageSize;
    get('more').hidden = shown >= filtered.length;
  }

  function filter() {
    const query = normalize(get('query').value.trim());
    const country = get('country').value;
    const genre = get('genre').value;
    const tier = get('tier').value;
    const noDate = get('no-date').checked;
    const noUrl = get('no-url').checked;
    const stale = get('stale').checked;
    const cutoff = new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10);
    filtered = rows.filter(row =>
      (!query || row.search.includes(query)) &&
      (!country || row.country === country) &&
      (!genre || row.genres.includes(genre)) &&
      (!tier || row.coverage_tier === tier) &&
      (!noDate || !row.next_edition) &&
      (!noUrl || !row.has_official_url) &&
      (!stale || !row.last_verified_at || row.last_verified_at.slice(0, 10) <= cutoff)
    );
    shown = 0;
    get('rows').replaceChildren();
    get('count').textContent = filtered.length + ' 件';
    appendPage();
  }

  function nextDate(edition) {
    if (!edition) return '次回未定';
    const length = {year:4, month:7}[edition.precision] || 10;
    const start = edition.start.slice(0, length);
    const end = edition.end?.slice(0, length);
    return end && end !== start ? start + ' 〜 ' + end : start;
  }

  function normalize(value) {
    return value.normalize('NFKC').toLowerCase();
  }

  function importedDate(value) {
    if (typeof value !== 'string' || !value.trim()) return '記録なし';
    const date = new Date(value.replace(/(\.\d{3})\d+(?=Z|[+-]\d{2}:\d{2}$)/, '$1'));
    return Number.isNaN(date.getTime()) ? '記録なし' : importDateFormat.format(date);
  }

  function showError(error, action) {
    get('status').textContent = error.message === 'auth'
      ? loginAgain : '世界のフェスを読み込めませんでした。';
    if (error.message === 'auth') get('relogin').hidden = false;
    failedAction = action;
    get('retry').hidden = false;
  }

  function showLoading() {
    get('status').textContent = '読み込み中…';
    get('retry').hidden = true;
  }

  let importedAt;

  function showSource() {
    const imported = get('imported');
    imported.hidden = access.source === 'cms';
    imported.textContent = imported.hidden ? '' : '最後に取り込んだ日時 ' + importedDate(importedAt);
  }

  async function loadAccess() {
    access = await api('me');
    get('add').hidden = !access.can_edit;
    get('relogin').hidden = !access.shared;
    get('access').textContent = access.shared
      ? '共通パスワードでログイン中のため、見るだけです。ログアウトして、メンバー登録した名前とパスワードで入ると編集できます。'
      : access.source === 'airtable' ? 'いまは見るだけです。編集は Airtable で行います。' : '編集はこの画面で行います。';
    showSource();
  }

  function listRow(row) {
    return {...row, search:[row.name, row.name_ja, ...row.aliases]
      .map(value => normalize(value || '')).join('\n')};
  }

  async function openList() {
    const request = ++generation;
    const countRequest = ++proposalRequest;
    get('list-tab').setAttribute('aria-pressed', 'true');
    get('proposals-tab').setAttribute('aria-pressed', 'false');
    get('proposals').hidden = true;
    get('decision-result').hidden = true;
    get('detail').hidden = true;
    get('record').replaceChildren();
    get('list').hidden = true;
    showLoading();
    try {
      await loadAccess();
      if (request !== generation) return;
      api('proposals?status=pending').then(result => {
        if (countRequest === proposalRequest) updateProposalCount(result.count);
      }).catch(() => {});
      const mark = sessionStorage.getItem(CMS_WORLD_SESSION_MARK);
      if (rows && listMark === mark) {
        get('list').hidden = false;
        get('status').textContent = '';
        previousButton?.focus();
        return;
      }
      const result = await api('festivals');
      if (request !== generation) return;
      listMark = mark;
      rows = result.festivals.map(listRow);
      importedAt = result.imported_at;
      showSource();
      select('country', rows.map(row => row.country));
      select('genre', rows.flatMap(row => row.genres));
      select('tier', rows.map(row => row.coverage_tier), value => tierLabels[value] || value);
      filter();
      get('list').hidden = false;
      get('status').textContent = '';
    } catch (error) {
      if (request === generation) showError(error, openList);
    }
  }

  function formatNotes(value) {
    if (typeof value !== 'string') return value;
    let notes;
    try {
      notes = JSON.parse(value);
    } catch {
      return value;
    }
    if (!notes || typeof notes !== 'object' || Array.isArray(notes)) return value;
    return Object.entries(notes).map(([key, item]) =>
      key + ': ' + (typeof item === 'string' ? item : JSON.stringify(item))
    ).join('\n');
  }

  function propertyValue(key, value) {
    const cell = el('dd', value ?? '—');
    if (!urlFields.has(key) || typeof value !== 'string') return cell;
    let url;
    try {
      url = new URL(value);
    } catch {
      return cell;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return cell;
    const link = el('a', value);
    link.href = url.href;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    cell.replaceChildren(link);
    return cell;
  }

  function properties(record) {
    const list = el('dl');
    for (const [key, label] of Object.entries(labels)) {
      if (!Object.hasOwn(record, key)) continue;
      let value = record[key];
      if (['aliases', 'genres', 'genre_groups'].includes(key) && typeof value === 'string') {
        value = JSON.parse(value).join(' / ');
      }
      if (key === 'coverage_tier') value = tierLabels[value] || value;
      if (key === 'notes') value = formatNotes(value);
      list.append(el('dt', label), propertyValue(key, value));
    }
    return list;
  }

  async function openDetail(id) {
    const request = ++generation;
    get('list').hidden = true;
    get('detail').hidden = false;
    get('record').replaceChildren();
    get('back').focus();
    showLoading();
    try {
      await loadAccess();
      if (request !== generation) return;
      const result = await api('festivals/' + encodeURIComponent(id));
      if (request !== generation) return;
      detail = result;
      renderDetail();
      get('status').textContent = '';
    } catch (error) {
      if (request === generation) showError(error, () => openDetail(id));
    }
  }

  const brandFields = ['name','name_ja','aliases','country','city','region','genres','official_url','instagram',
    'brand_status','coverage_tier','memo','last_verified_at','last_source_url'];
  const editionFields = ['date_start','date_end','date_precision','event_status','ticket_status','country','city',
    'location','location_ja','lat','lng','ticket_url','source_url','memo'];
  const selectValues = {
    coverage_tier:{directory:'ディレクトリ', skip:'掲載対象外'},
    date_precision:{day:'日', month:'月', season:'季節', year:'年'},
    event_status:{scheduled:'開催予定', held:'開催済み', postponed:'延期', cancelled:'中止', unknown:'不明'},
    ticket_status:{announced:'発表済み', 'on-sale':'販売中', soldout:'完売'},
  };
  const arrayFields = ['aliases','genres'];

  function button(text, handler, id) {
    const control = el('button', text);
    control.type = 'button';
    control.className = 'btn';
    if (id) control.id = 'world-' + id;
    control.addEventListener('click', handler);
    return control;
  }

  function sortEditions(editions) {
    return editions.sort((a, b) => {
      const date = row => row.date_start || row.edition_id.match(/(?:^|-)(\d{4})(?:-\d+)?$/)?.[1] || '';
      return date(b).localeCompare(date(a)) || b.edition_id.localeCompare(a.edition_id, undefined, {numeric:true});
    });
  }

  function display(field, value) {
    if (value == null || value === '') return '—';
    if (arrayFields.includes(field)) return (typeof value === 'string' ? JSON.parse(value) : value).join(' / ') || '—';
    return String(value);
  }

  function delta(before, after) {
    const list = el('ul');
    list.className = 'world-delta';
    for (const [field, value] of Object.entries(after || {})) {
      if (field === 'genre_groups') continue;
      list.append(el('li', (labels[field] || field) + '　' + display(field, before?.[field]) + ' → ' + display(field, value)));
    }
    return list;
  }

  function renderDetail() {
    const {festival, editions, history = []} = detail;
    const record = get('record');
    record.replaceChildren(el('h3', festival.name + (festival.deleted_at ? '（削除済み）' : '')));
    if (festival.owner === 'lp') record.append(el('p', 'サイト掲載分。フェス欄で編集'));
    if (access?.can_edit && festival.owner !== 'lp' && !festival.deleted_at) {
      record.append(button('編集', () => {
        drafts = [makeDraft(festival), ...editions.filter(row => !row.deleted_at).map(row => makeDraft(row))];
        renderEditor();
      }, 'edit'));
    }
    record.append(properties(festival), el('h3', '開催回'));
    if (!editions.length) record.append(el('p', '開催回の登録はありません。'));
    for (const edition of sortEditions(editions)) {
      const section = el('details');
      section.append(el('summary', (edition.date_start || edition.edition_id) + (edition.deleted_at ? '（削除済み）' : '')),
        properties(edition));
      record.append(section);
    }
    if (!history.length) return;
    record.append(el('h3', '履歴'));
    for (const change of history) {
      const item = el('div');
      item.className = 'world-history';
      const action = {create:'作成', update:'更新', delete:'削除', restore:'復元'}[change.action] || change.action;
      item.append(el('p', [importedDate(change.at), change.actor_name || change.actor_id,
        action, change.entity_id].filter(Boolean).join('　')), delta(change.before, change.after));
      if (access?.can_admin && change.action !== 'import') {
        const current = change.entity === 'festival' ? festival : editions.find(row => row.edition_id === change.entity_id);
        if (current) item.append(button('この変更を戻す', () => review([operation(
          makeDraft(current), 'POST', 'changes/' + encodeURIComponent(change.change_id) + '/restore',
          {base_version:current.version}
        )])));
      }
      record.append(item);
    }
  }

  function markDirty() {
    dirty = true;
    markFormDirty('world');
  }

  function resetEditor() {
    drafts = undefined;
    dirty = false;
    clearFormDirty('world');
  }

  function dialog(title) {
    const box = el('dialog');
    box.className = 'world-dialog';
    const heading = el('h3', title);
    heading.id = 'world-dialog-title';
    box.setAttribute('aria-labelledby', heading.id);
    box.append(heading);
    box.addEventListener('close', () => box.remove(), {once:true});
    document.body.append(box);
    return box;
  }

  function guardLeave(next) {
    if (saving) return true;
    if (!dirty) {
      resetEditor();
      return false;
    }
    if (document.querySelector('.world-dialog[open]')) return true;
    const box = dialog('未保存の変更があります');
    box.append(button('編集を続ける', () => box.close(), 'keep-editing'),
      button('変更を破棄して移動', () => {
        box.close();
        resetEditor();
        next();
      }, 'discard'));
    box.showModal();
    return true;
  }

  function makeDraft(row, create = false) {
    return {row, create, values:{}, key:row.edition_id !== undefined ? 'edition_id' : 'festival_id'};
  }

  function addFestival() {
    ++generation;
    detail = {festival:null, editions:[], history:[]};
    drafts = [makeDraft({festival_id:'', coverage_tier:'directory'}, true)];
    get('list').hidden = true;
    get('detail').hidden = false;
    renderEditor();
    get('record').querySelector('[name="name"]').focus();
  }

  function formField(draft, field, value) {
    const label = el('label', labels[field] || field);
    label.className = 'form-group';
    const choices = field === 'brand_status' ? Object.fromEntries(
      [...new Set(rows.map(row => row.brand_status).filter(Boolean))].sort().map(status => [status, status])
    ) : selectValues[field];
    const input = el(choices ? 'select' : field === 'memo' ? 'textarea' : 'input');
    input.name = field;
    if (choices) {
      input.append(el('option', '—'));
      input.firstChild.value = '';
      for (const [key, name] of Object.entries(choices)) {
        const option = el('option', name);
        option.value = key;
        input.append(option);
      }
      if (value && !Object.hasOwn(choices, value)) {
        const option = el('option', value);
        option.value = value;
        input.append(option);
      }
    } else if (['lat','lng'].includes(field)) {
      input.type = 'number';
      input.step = 'any';
    } else if (['date_start','date_end','last_verified_at'].includes(field)) {
      input.type = 'date';
    }
    input.value = arrayFields.includes(field) && typeof value === 'string'
      ? JSON.parse(value).join(', ') : value ?? '';
    input.required = ['name','festival_id','edition_id'].includes(field);
    const original = draft.row[field];
    const start = arrayFields.includes(field) && typeof original === 'string'
      ? JSON.parse(original).join(', ') : String(original ?? '');
    input.addEventListener('input', () => {
      const text = input.value.trim();
      if (!draft.create && text === start) {
        delete draft.values[field];
      } else {
        draft.values[field] = arrayFields.includes(field) ? text.split(field === 'genres' ? /[,、/]/ : ',').map(item => item.trim()).filter(Boolean)
          : ['lat','lng'].includes(field) && text ? input.valueAsNumber : text || null;
      }
      if (field === 'name' && draft.create && !draft.manualId) {
        const id = text.normalize('NFKD').toLowerCase().replace(/[\u0300-\u036f]/g, '')
          .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
        draft.values.festival_id = id;
        get('record').querySelector('[name="festival_id"]').value = id;
      }
      if (field === 'festival_id') draft.manualId = true;
      markDirty();
    });
    label.append(input);
    return label;
  }

  function addEdition() {
    const box = dialog('開催回を追加');
    const label = el('label', '開催年');
    const year = el('input');
    year.type = 'number';
    year.min = '1000';
    year.max = '9999';
    year.required = true;
    label.append(year);
    box.append(label, button('追加する', () => {
      if (!year.reportValidity()) return;
      const festivalId = drafts[0].values.festival_id ?? drafts[0].row.festival_id;
      const base = festivalId + '-' + year.value;
      const used = new Set([...detail.editions.map(row => row.edition_id), ...drafts.map(draft => draft.row.edition_id)]);
      let id = base;
      if (detail.editions.some(row => row.date_start?.slice(0, 4) === year.value) && !used.has(base)) {
        id = base + '-2';
      }
      for (let suffix = 2; used.has(id); suffix++) id = base + '-' + suffix;
      const previous = sortEditions(detail.editions.filter(row => !row.deleted_at))[0];
      const inherited = {};
      for (const field of ['location','location_ja','city','country','lat','lng']) inherited[field] = previous?.[field] ?? null;
      drafts.push(makeDraft({edition_id:id, festival_id:festivalId, event_status:'unknown', ...inherited}, true));
      markDirty();
      box.close();
      renderEditor(id);
    }, 'edition-create'), button('閉じる', () => box.close()));
    box.showModal();
    year.focus();
  }

  function renderEditor(openEdition) {
    const record = get('record');
    const brand = drafts[0];
    const form = el('form');
    form.className = 'world-editor';
    form.append(el('p', '保存するとすぐ反映されます。サイトの検索には最大6時間、記事のカードには翌日の更新で出ます。Publish Now は不要です。'));
    for (const draft of drafts) {
      const festival = draft === brand;
      const section = festival ? el('div') : el('details');
      if (!festival) {
        section.append(el('summary', draft.row.date_start || draft.row.edition_id));
        section.open = draft.row.edition_id === openEdition;
        section.addEventListener('toggle', () => {
          if (!section.open) return;
          for (const sibling of form.querySelectorAll('.world-edition')) {
            if (sibling !== section) sibling.open = false;
          }
        });
        section.className = 'world-edition';
      }
      const grid = el('div');
      grid.className = 'world-fields';
      const fields = festival ? [...brandFields] : editionFields;
      if (festival && !access.can_admin && (draft.values.coverage_tier ?? draft.row.coverage_tier) === 'skip') {
        fields.splice(fields.indexOf('coverage_tier'), 1);
      }
      if (festival && access.can_admin) fields.push('skip_reason','merged_into');
      if (festival && draft.create) fields.splice(1, 0, 'festival_id');
      for (const field of fields) {
        const control = formField(draft, field, Object.hasOwn(draft.values, field) ? draft.values[field] : draft.row[field]);
        if (!access.can_admin && field === 'coverage_tier') control.querySelector('option[value="skip"]').remove();
        grid.append(control);
      }
      section.append(grid);
      if (festival && draft.create) section.append(el('p', '作成後はフェスIDを変更できません。'));
      if (festival) section.append(button('公式サイトを確認した', () => {
        const official = Object.hasOwn(draft.values, 'official_url') ? draft.values.official_url : draft.row.official_url;
        const source = propertyValue('official_url', official).querySelector('a');
        if (!source) {
          get('status').textContent = '先に公式URLを入力してください。';
          return;
        }
        draft.values.last_verified_at = importDateFormat.format(new Date()).slice(0, 10);
        draft.values.last_source_url = official;
        markDirty();
        renderEditor();
      }));
      if (!draft.create) {
        const metadata = el('details');
        metadata.append(el('summary', 'そのほか'), properties({
          [draft.key]:draft.row[draft.key], version:draft.row.version, airtable_record_id:draft.row.airtable_record_id,
        }));
        section.append(metadata);
        if (access.can_admin) {
          const remove = button(festival ? 'フェスを削除' : '開催回を削除', () => {
            if (dirty) {
              get('status').textContent = '削除する前に、編集内容を保存するか破棄してください。';
              return;
            }
            review([operation(draft, 'DELETE', rowPath(draft), {base_version:draft.row.version})]);
          });
          remove.classList.add('world-danger');
          section.append(remove);
        }
      }
      form.append(section);
      if (festival && !brand.create) form.append(el('h3', '開催回'));
    }
    if (!brand.create) form.append(button('＋ 開催回を追加', addEdition, 'edition-add'));
    const save = button('変更を確認', () => {}, 'review');
    save.classList.add('btn-accent');
    save.type = 'submit';
    form.append(save);
    form.addEventListener('submit', event => {
      event.preventDefault();
      const operations = drafts.map(draft => {
        if (draft.create) {
          const entity = draft.key === 'festival_id' ? 'festival' : 'edition';
          const fields = entity === 'festival' ? brandFields : editionFields;
          const initial = Object.fromEntries(Object.entries(draft.row).filter(([field]) => fields.includes(field) || field === draft.key));
          return operation(draft, 'POST', entity === 'festival' ? 'festivals'
            : 'festivals/' + encodeURIComponent(draft.row.festival_id) + '/editions',
            {[entity]:{...initial, ...draft.values}, ...(entity === 'festival' ? {source_url:draft.values.last_source_url ?? null} : {})});
        }
        if (!Object.keys(draft.values).length) return null;
        const body = {base_version:draft.row.version, set:{...draft.values}};
        if (draft.values.last_source_url) body.source_url = draft.values.last_source_url;
        return operation(draft, 'PATCH', rowPath(draft), body);
      }).filter(Boolean);
      if (operations.length) review(operations);
      else get('status').textContent = '変更はありません。';
    });
    record.replaceChildren(form);
  }

  function rowPath(draft) {
    return (draft.key === 'festival_id' ? 'festivals/' : 'editions/') + encodeURIComponent(draft.row[draft.key]);
  }

  function operation(draft, method, path, body) {
    return {draft, method, path, body};
  }

  function send(operation, check) {
    return api(operation.path + (check ? '?check=1' : ''), {
      method:operation.method, headers:{'Content-Type':'application/json'}, body:JSON.stringify(operation.body),
    });
  }

  const messages = {
    validation_failed:'入力を確認してください。',
    invalid_url:'http または https のURLを入力してください。',
    invalid_date:'実在する日付を入力してください。',
    invalid_country:'国コードを大文字2文字で入力してください。',
    invalid_id:'IDの形式を確認してください。',
    required:'入力が必要です。',
    before_start:'終了日を開始日以降にしてください。',
    coordinate_pair_required:'緯度と経度を両方入力してください。',
    invalid_coordinate:'座標の範囲を確認してください。',
    invalid_merge_target:'統合先には有効な別のフェスを指定してください。',
    duplicate_year:'同じ年の開催回が登録されています。',
    duplicate_name:'同じ名前または別名のフェスがあります。',
    duplicate_domain:'同じ公式サイトのドメインを使うフェスがあります。',
    missing_country:'国が空です。',
    missing_city:'都市が空です。',
    editing_disabled:'編集は現在停止中です。',
    lp_owned:'サイト掲載分はフェス欄で編集してください。',
    already_exists:'このIDは登録済みです。',
    admin_required:'管理者のみ操作できます。',
    personal_account_required:'自分のアカウントでログインし直してください。',
  };

  function describe(issue) {
    return (issue.field ? (labels[issue.field] || issue.field) + '　' : '') +
      (issue.message || messages[issue.code] || '入力内容を確認してください。');
  }

  function applySaved(result, item) {
    const {row, change} = result;
    if (item.draft.key === 'festival_id') {
      detail.festival = {...row, owner:'airtable'};
    } else {
      detail.editions = detail.editions.filter(edition => edition.edition_id !== row.edition_id);
      detail.editions.push(row);
    }
    if (change) detail.history = [change, ...(detail.history || [])].slice(0, 20);
    const festival = detail.festival;
    const today = importDateFormat.format(new Date()).slice(0, 10);
    const edition = detail.editions.filter(row => !row.deleted_at && row.date_start &&
      (row.date_end || row.date_start) >= today && ['scheduled','unknown'].includes(row.event_status))
      .sort((a, b) => a.date_start.localeCompare(b.date_start))[0];
    const updated = listRow({...festival, aliases:JSON.parse(festival.aliases), genres:JSON.parse(festival.genres),
      has_official_url:Boolean(festival.official_url),
      next_edition:edition ? {start:edition.date_start, end:edition.date_end, precision:edition.date_precision} : null,
    });
    rows = [...rows.filter(row => row.festival_id !== updated.festival_id), updated]
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const [id, values, format] of [
      ['country', rows.map(row => row.country)],
      ['genre', rows.flatMap(row => row.genres)],
      ['tier', rows.map(row => row.coverage_tier), value => tierLabels[value] || value],
    ]) {
      const selected = get(id).value;
      select(id, values.concat(selected), format);
      get(id).value = selected;
    }
    filter();
    item.draft.row = row;
    item.draft.values = {};
    item.draft.create = false;
  }

  async function review(items) {
    if (saving) return;
    const box = dialog('変わる項目');
    const status = el('p', '確認中…');
    status.setAttribute('role', 'status');
    box.append(status);
    box.showModal();
    box.addEventListener('cancel', event => { if (saving) event.preventDefault(); });
    saving = true;
    let active;
    let done = 0;
    try {
      for (active of items) {
        const result = await send(active, true);
        box.append(el('h4', result.row?.name || result.after?.name || active.draft.row.edition_id || active.draft.row.festival_id),
          delta(result.before, result.after));
        if (result.warnings.length) box.append(warningPanel(result.warnings));
      }
      status.textContent = '内容を確認してください。';
      const close = button('編集に戻る', () => box.close());
      const save = button('保存する', async () => {
        close.disabled = save.disabled = true;
        saving = true;
        try {
          for (active of items) {
            const result = await send(active, false);
            applySaved(result, active);
            done++;
            status.textContent = done + ' / ' + items.length + ' 件を保存しました。';
          }
          resetEditor();
          box.close();
          renderDetail();
          get('status').textContent = done + ' 件を保存しました。';
        } catch (error) {
          if (drafts) renderEditor(active.draft.row.edition_id);
          showSaveError(error, box, status, active, done);
        } finally {
          saving = false;
        }
      }, 'save');
      save.classList.add(items.some(item => item.method === 'DELETE') ? 'world-danger' : 'btn-accent');
      box.append(close, save);
    } catch (error) {
      showSaveError(error, box, status, active, done);
    } finally {
      saving = false;
    }
  }

  function showSaveError(error, box, status, item, done) {
    const result = error.result;
    const prefix = done ? done + ' 件を保存しました。残りの入力は保持しています。' : '';
    status.textContent = prefix + (error.message === 'auth' ? loginAgain : messages[result?.error] || '保存できませんでした。');
    for (const issue of result?.errors || []) box.append(el('p', describe(issue)));
    box.append(button('戻る', () => box.close()));
    if (result?.error !== 'version_conflict' || !result.current) return;
    box.querySelectorAll('button:disabled').forEach(control => control.remove());
    status.textContent = prefix + '別の人が保存しました。使う値を選んでください。';
    const choices = [];
    for (const [field, value] of Object.entries(item.body.set || {})) {
      const label = el('label', labels[field] || field);
      const select = el('select');
      for (const [key, text] of [['latest','相手の値　' + display(field, result.current[field])],
        ['mine','自分の値　' + display(field, value)]]) {
        const option = el('option', text);
        option.value = key;
        select.append(option);
      }
      select.value = display(field, item.draft.row[field]) === display(field, result.current[field]) ? 'mine' : 'latest';
      label.append(select);
      box.append(label);
      choices.push({field, value, select});
    }
    box.append(button('選んだ値で確認し直す', () => {
      item.draft.row = result.current;
      item.body.base_version = result.current.version;
      box.close();
      if (item.body.set) {
        item.draft.values = Object.fromEntries(choices.filter(choice => choice.select.value === 'mine')
          .map(({field, value}) => [field, value]));
        item.body.set = {...item.draft.values};
        delete item.body.source_url;
        if (item.body.set.last_source_url) item.body.source_url = item.body.set.last_source_url;
        renderEditor(result.current.edition_id);
        // Rebuild the queue so other unsaved records stay in the next confirmation.
        get('record').querySelector('form').requestSubmit();
      } else {
        review([item]);
      }
    }, 'resolve'));
  }

  function warningPanel(warnings) {
    const panel = el('section');
    panel.className = 'world-warning';
    const list = el('ul');
    list.className = 'world-delta';
    list.append(...warnings.map(warning => el('li', describe(warning))));
    panel.append(el('h4', '注意'), list);
    return panel;
  }

  function updateProposalCount(count) {
    get('proposals-tab').textContent = '提案（' + count + '件）';
  }

  async function openProposals() {
    const request = ++generation;
    ++proposalRequest;
    get('list').hidden = get('detail').hidden = true;
    get('list-tab').setAttribute('aria-pressed', 'false');
    get('proposals-tab').setAttribute('aria-pressed', 'true');
    get('proposals').hidden = false;
    get('decision-result').hidden = !get('decision-result').textContent;
    showLoading();
    try {
      await loadAccess();
      const result = await api('proposals?status=pending');
      if (request !== generation) return;
      updateProposalCount(result.count);
      renderProposals(result);
      get('status').textContent = '';
    } catch (error) {
      if (request === generation) showError(error, openProposals);
    }
  }

  async function decideSelected(entries) {
    if (deciding || !entries.length) return;
    const request = generation;
    deciding = true;
    const panel = get('proposals');
    panel.inert = true;
    const results = [];
    let rejected = 0;
    // Keep festival creation ahead of edition creation even when a selection spans requests.
    entries.sort((a, b) => Number(b.parent) - Number(a.parent));
    try {
      for (let index = 0; index < entries.length; index += 10) {
        const decisions = entries.slice(index, index + 10).map(entry => entry.payload);
        try {
          const response = await api('proposals/decide', {method:'POST',
            headers:{'Content-Type':'application/json'}, body:JSON.stringify({decisions})});
          results.push(...response.results);
          for (const result of response.results) {
            if (result.status) proposalSelections.delete(result.proposal_id);
            if (result.status === 'approved') rows = undefined;
            if (result.status === 'rejected') rejected++;
          }
        } catch (error) {
          results.push(...decisions.map(({proposal_id}) => ({proposal_id, error:error.message === 'auth' ? loginAgain : error.result?.error || 'load'})));
        }
      }
      const approved = results.filter(item => item.status === 'approved').length;
      const conflicts = results.filter(item => item.error === 'conflict').length;
      const failures = results.filter(item => item.error && item.error !== 'conflict');
      const summary = el('span', '反映 ' + approved + ' 件、競合 ' + conflicts + ' 件、失敗 ' + failures.length + ' 件' +
        (rejected ? '、却下 ' + rejected + ' 件' : ''));
      const output = get('decision-result');
      output.replaceChildren(summary);
      if (failures.length) {
        const details = el('ul');
        details.className = 'world-delta';
        for (const failure of failures) {
          const name = entries.find(entry => entry.payload.proposal_id === failure.proposal_id)?.name;
          details.append(el('li', name + '　' + failure.error));
        }
        output.append(details);
      }
      if (request === generation) await openProposals();
    } finally {
      deciding = false;
      panel.inert = false;
    }
  }

  function renderProposals({batches}) {
    const panel = get('proposals');
    panel.replaceChildren();
    if (!batches.length) {
      panel.append(el('p', '確認待ちの提案はありません。'));
      return;
    }
    for (const batch of batches) {
      const section = el('section');
      section.className = 'world-proposal-batch';
      section.append(el('h3', batch.batch_title || '提案'),
        el('p', batch.items.length + ' 件　' + (batch.created_name || batch.created_by || '—') +
          '　' + importedDate(batch.created_at)));
      const selectable = [];
      const approve = button('', () => decideSelected(selected('approve')));
      approve.classList.add('btn-accent');
      const reject = button('選んだ提案を却下', () => decideSelected(selected('reject')));
      reject.classList.add('world-danger');
      const selected = decision => selectable.filter(({input}) => input.checked).map(({item}) => ({
        name:item.festival_name, parent:decision === 'approve' && item.entity === 'festival' && item.action === 'create',
        payload:{proposal_id:item.proposal_id, decision},
      }));
      function updateButtons() {
        const count = selected('approve').length;
        approve.textContent = '選んだ ' + count + ' 件を承認';
        approve.disabled = reject.disabled = count === 0;
      }
      for (const item of batch.items) {
        const card = el('section');
        card.className = 'world-proposal';
        const actionLabel = {create:'追加', update:'変更', delete:'削除'};
        const name = item.festival_name + (item.entity === 'edition' ? '　' + item.entity_id : '');
        card.append(el('h4', name + '　' + actionLabel[item.action]));
        const proposed = item.action === 'delete' ? {deleted_at:'削除'} : item.set;
        card.append(delta(item.current, proposed));
        const source = propertyValue('source_url', item.source_url);
        const meta = el('dl');
        meta.append(el('dt', '出典'), source, el('dt', '確度'), el('dd', item.confidence || '—'));
        if (item.note) meta.append(el('dt', 'メモ'), el('dd', item.note));
        card.append(meta);
        if (item.warnings.length) card.append(warningPanel(item.warnings));
        if (item.version_changed) card.append(el('p', '提案後に更新されています。'));
        if (item.conflicts.length) {
          const issue = el('div');
          issue.className = 'world-warning';
          issue.append(el('h5', '競合'));
          for (const field of item.conflicts) {
            issue.append(el('p', (labels[field] || field) + '　今の値 ' + display(field, item.current?.[field]) +
              ' ／ 提案の値 ' + display(field, proposed[field]) +
              ' ／ 提案時の値 ' + display(field, item.observed?.[field])));
          }
          if (access.can_admin) {
            const actions = el('div');
            actions.className = 'world-actions';
            if (item.current && !item.current.deleted_at && item.observed && item.action !== 'create') {
              const use = button('提案の値にする', () => decideSelected([{name, payload:{
                proposal_id:item.proposal_id, decision:'approve', confirmed_version:item.current.version,
              }}]));
              use.classList.add('btn-accent');
              actions.append(use);
            }
            actions.append(button('今のままにする', () => decideSelected([{name, payload:{
              proposal_id:item.proposal_id, decision:'reject',
            }}])));
            issue.append(actions);
          }
          card.append(issue);
        } else if (access.can_admin) {
          const label = el('label');
          const input = el('input');
          input.type = 'checkbox';
          input.checked = proposalSelections.get(item.proposal_id) ?? (item.confidence !== 'low' && !item.warnings.length);
          input.addEventListener('change', () => {
            proposalSelections.set(item.proposal_id, input.checked);
            updateButtons();
          });
          label.append(input, ' この提案を選ぶ');
          card.append(label);
          selectable.push({input, item});
        }
        section.append(card);
      }
      if (selectable.length) {
        const actions = el('div');
        actions.className = 'world-actions';
        updateButtons();
        actions.append(approve, reject);
        section.append(actions);
      }
      panel.append(section);
    }
  }

  get('query').addEventListener('input', filter);
  for (const id of ['country', 'genre', 'tier', 'no-date', 'no-url', 'stale']) {
    get(id).addEventListener('change', filter);
  }
  get('more').addEventListener('click', appendPage);
  get('relogin').addEventListener('click', () => window.cmsLogout());
  get('retry').addEventListener('click', () => failedAction?.());
  get('back').addEventListener('click', () => {
    if (!guardLeave(openList)) openList();
  });
  get('add').addEventListener('click', addFestival);
  get('list-tab').addEventListener('click', () => {
    if (!deciding && !guardLeave(openList)) openList();
  });
  get('proposals-tab').addEventListener('click', () => {
    if (!deciding && !guardLeave(openProposals)) openProposals();
  });
  window.waitForCmsWorldSession = () => exchange?.done.catch(() => {});
  window.guardCmsWorldLeave = guardLeave;
  window.openCmsWorld = openList;
})();
