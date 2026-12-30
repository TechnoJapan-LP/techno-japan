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
    founded_year:'開始年', brand_status:'開催状況', official_url:'公式URL',
    instagram:'Instagram', ra_promoter_id:'RAプロモーターID', coverage_tier:'掲載区分',
    merged_into:'統合先', owner:'掲載元', source_record_id:'元レコードID',
    last_verified_at:'確認日', skip_reason:'掲載対象外の理由', notes:'メモ',
    last_source_url:'確認ソース', airtable_record_id:'AirtableレコードID',
    version:'バージョン', updated_at:'更新日時', updated_by:'更新者', deleted_at:'削除日時',
    edition_id:'開催回ID', edition_no:'開催回番号', date_start:'開始日', date_end:'終了日',
    date_precision:'日程の精度', event_status:'開催状況', ticket_status:'チケット状況',
    location:'会場', location_ja:'会場（日本語）', lat:'緯度', lng:'経度',
    ticket_url:'チケットURL', source_url:'出典URL', confidence:'確度',
  };
  let rows;
  let filtered = [];
  let shown = 0;
  let exchange;
  let generation = 0;
  let failedAction;
  let previousButton;

  function el(tag, value) {
    const node = document.createElement(tag);
    if (value != null) node.textContent = value;
    return node;
  }

  async function api(path) {
    const url = '/api/cms/' + path;
    let response = await fetch(url);
    if (response.status === 401) {
      if (!exchange) {
        exchange = fetch('/api/cms/session', {
          method:'POST',
          headers:{'Content-Type':'application/json'},
          body:JSON.stringify({token:AUTH_TOKEN}),
        }).finally(() => { exchange = undefined; });
      }
      const session = await exchange;
      if (!session.ok) throw new Error(session.status === 401 ? 'auth' : 'load');
      response = await fetch(url);
    }
    if (!response.ok) throw new Error(response.status === 401 ? 'auth' : 'load');
    return response.json();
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
        el('strong', row.name),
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
      ? 'CMS にログインし直してから開いてください。' : '世界のフェスを読み込めませんでした。';
    failedAction = action;
    get('retry').hidden = false;
  }

  function showLoading() {
    get('status').textContent = '読み込み中…';
    get('retry').hidden = true;
  }

  async function openList() {
    const request = ++generation;
    get('detail').hidden = true;
    get('record').replaceChildren();
    get('status').textContent = '';
    get('retry').hidden = true;
    if (rows) {
      get('list').hidden = false;
      previousButton?.focus();
      return;
    }
    showLoading();
    try {
      const result = await api('festivals');
      if (request !== generation) return;
      rows = result.festivals.map(row => ({...row,
        search:[row.name, row.name_ja, ...row.aliases].map(value => normalize(value || '')).join('\n'),
      }));
      get('imported').textContent = '最後に取り込んだ日時 ' + importedDate(result.imported_at);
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
      const {festival, editions} = await api('festivals/' + encodeURIComponent(id));
      if (request !== generation) return;
      const record = get('record');
      record.append(el('h3', festival.name));
      if (festival.owner === 'lp') record.append(el('p', 'サイト掲載分。フェス欄で編集'));
      record.append(properties(festival), el('h3', '開催回'));
      if (!editions.length) record.append(el('p', '開催回の登録はありません。'));
      for (const edition of editions) {
        const section = el('details');
        section.append(el('summary', edition.date_start || edition.edition_id), properties(edition));
        record.append(section);
      }
      get('status').textContent = '';
    } catch (error) {
      if (request === generation) showError(error, () => openDetail(id));
    }
  }

  get('query').addEventListener('input', filter);
  for (const id of ['country', 'genre', 'tier', 'no-date', 'no-url', 'stale']) {
    get(id).addEventListener('change', filter);
  }
  get('more').addEventListener('click', appendPage);
  get('retry').addEventListener('click', () => failedAction?.());
  get('back').addEventListener('click', openList);
  window.openCmsWorld = openList;
})();
