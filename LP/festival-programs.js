/* Shared PROGRAMS renderer for the static build and CMS preview. */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TJFestivalPrograms = api;
  if (typeof document !== 'undefined') {
    const start = () => api.bind(document);
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', start, { once: true });
    } else {
      start();
    }
  }
}(typeof window !== 'undefined' ? window : globalThis, function () {
  const TYPES = new Set(['show', 'conference', 'exhibition', 'ceremony', 'other']);

  function value(row, key) {
    return String(row && row[key] != null ? row[key] : '').trim();
  }

  // GAS の Date 文字列は表示された時刻を使い、実行環境の TZ へ変換しない。
  // LINEUPS は翌日の 25:00 等も使用する（DATA_SCHEMA §2.5）。
  function normalizeTime(input) {
    const raw = String(input ?? '').trim();
    const clock = raw.match(/^(\d{1,2}):([0-5]\d)(?::[0-5]\d)?$/)
      || raw.match(/\b\d{4} (\d{2}):([0-5]\d):[0-5]\d GMT[+-]\d{4}(?: \(.*\))?$/);
    return clock && Number(clock[1]) <= 30 ? clock[1].padStart(2, '0') + ':' + clock[2] : '';
  }

  function normalizeTimes(row) {
    return { ...row, START: normalizeTime(row.START), END: normalizeTime(row.END) };
  }

  function sortNo(row) {
    const parsed = Number(value(row, 'SORT'));
    return Number.isFinite(parsed) ? parsed : Number.MAX_SAFE_INTEGER;
  }

  function lineupSort(a, b) {
    const aStart = value(a, 'START');
    const bStart = value(b, 'START');
    if (aStart && !bStart) return -1;
    if (!aStart && bStart) return 1;
    if (aStart && bStart && aStart !== bStart) return aStart.localeCompare(bStart);
    return sortNo(a) - sortNo(b);
  }

  function unique(values) {
    return [...new Set(values.map((item) => String(item || '').trim()).filter(Boolean))];
  }

  function published(row) {
    return !['draft', 'archived'].includes(value(row, 'STATUS').toLowerCase());
  }

  function isIsoDate(text) {
    return /^\d{4}-\d{2}-\d{2}$/.test(String(text || ''));
  }

  function dateValue(row) {
    return value(row, 'DATE');
  }

  function daysOf(rows) {
    const values = unique(rows.map(dateValue));
    const iso = values.filter(isIsoDate).sort((a, b) => a.localeCompare(b));
    const nonIso = values.filter((value) => !isIsoDate(value));
    return iso.concat(nonIso);
  }

  function spacesOf(rows) {
    return unique(rows.map((row) => value(row, 'ROOM') || value(row, 'PLACE')));
  }

  function lineupLabel(row) {
    return value(row, 'ACT_LABEL') || value(row, 'NAME') || value(row, 'ARTIST_ID');
  }

  function resolveLayout({ edition, programs = [], lineups = [] }) {
    const warnings = [];
    const requested = value(edition, 'PROGRAM_LAYOUT').toLowerCase();
    const editionId = value(edition, 'EDITION_ID');
    const ps = programs.filter((row) => value(row, 'EDITION_ID') === editionId && published(row));
    const ls = lineups.filter(published);
    const validRequested = ['timetable', 'programs', 'journey', 'off'].includes(requested);
    if (requested && !validRequested) {
      warnings.push(`PROGRAM_LAYOUT 不正: ${requested}`);
    }
    if (requested && !validRequested) return { layout: null, warnings };
    if (requested === 'off') return { layout: null, warnings };
    if (requested === 'timetable' && !ls.some((row) => value(row, 'STAGE') || value(row, 'START'))) {
      warnings.push('timetable に必要な LINEUPS がありません');
      return { layout: null, warnings };
    }
    if (['programs', 'journey'].includes(requested) && !ps.length) {
      warnings.push(`${requested} に必要な PROGRAMS がありません`);
      return { layout: null, warnings };
    }
    if (requested) return { layout: requested, warnings };
    if (ps.length >= 2) return { layout: 'programs', warnings };
    if (ls.some((row) => value(row, 'STAGE') || value(row, 'START'))) {
      return { layout: 'timetable', warnings };
    }
    return { layout: null, warnings };
  }

  function buildTimetableGroups(lineups, edition, lang) {
    const rows = lineups.slice().sort(lineupSort);
    // 全行が日付なしなら従来どおり1日扱い。日付のある行と混ざっても未定分を落とさない。
    const undated = 'TBA';
    const fallbackDay = value(edition, 'DATE_START') || (rows.some((row) => value(row, 'DAY')) ? undated : '');
    const dayOf = (row) => value(row, 'DAY') || fallbackDay;
    const rawDays = unique(rows.map(dayOf));
    const days = rawDays.filter(isIsoDate).sort((a, b) => a.localeCompare(b)).concat(rawDays.filter((day) => !isIsoDate(day)));
    const stages = unique(rows.map((row) => value(row, 'STAGE')));
    const others = 'Others';
    const stageKeys = [...stages, ''];
    const groups = [];
    for (const day of (days.length ? days : [''])) {
      const dayRows = rows.filter((row) => dayOf(row) === day);
      // 空欄も独立したキーとして扱い、各日の最後に一度だけ表示する。
      for (const stage of stageKeys) {
        const groupRows = dayRows.filter((row) => value(row, 'STAGE') === stage);
        if (!groupRows.length) continue;
        const label = stage || others;
        groups.push({
          key: `${day}\u0000${stage}`,
          filterKey: days.length > 1 ? day : label,
          label,
          day,
          // 実在ステージがあるときは「その他」をステージ数に加えない。
          stage: stages.length ? stage : label,
          rows: groupRows,
        });
      }
    }
    return { groups, days };
  }

  function buildModel({ layout, edition, programs = [], lineups = [], lang = 'ja' }) {
    const editionId = value(edition, 'EDITION_ID');
    const ps = programs
      .filter((row) => value(row, 'EDITION_ID') === editionId && published(row))
      .map(normalizeTimes)
      .sort((a, b) => sortNo(a) - sortNo(b));
    const ls = lineups.filter(published).map(normalizeTimes).sort(lineupSort);
    const byProgram = new Map(ps.map((row) => [value(row, 'PROGRAM_ID'), row]));
    const lineupFor = (id) => ls.filter((row) => value(row, 'PROGRAM_ID') === id);
    let groups;
    let days;
    if (layout === 'timetable') {
      const timetable = buildTimetableGroups(ls, edition, lang);
      groups = timetable.groups;
      days = timetable.days;
    } else {
      groups = ps.map((program) => ({
        key: value(program, 'PROGRAM_ID'),
        filterKey: value(program, 'SERIES') || value(program, 'NAME'),
        label: value(program, 'NAME'),
        series: value(program, 'SERIES'),
        program,
        rows: lineupFor(value(program, 'PROGRAM_ID')),
      })).filter((group) => group.rows.length > 0);
      const others = ls.filter((row) => !byProgram.has(value(row, 'PROGRAM_ID')));
      if (others.length) {
        groups.push({
          key: 'others',
          filterKey: 'Others',
          label: 'Others',
          rows: others,
        });
      }
      days = daysOf(ps.filter((row) => !isPeriodProgram(row)));
    }
    return {
      layout,
      edition,
      lang,
      programs: ps,
      lineups: ls,
      groups,
      days,
      spaces: spacesOf(ps),
      bands: ps.filter(isPeriodProgram),
      byProgram,
      lineupFor,
    };
  }

  function isPeriodProgram(program) {
    if (!dateValue(program)) return true;
    return ['conference', 'exhibition'].includes(value(program, 'TYPE'))
      && Boolean(value(program, 'DATE_END'));
  }

  function programSpace(program, lang) {
    const room = value(program, 'ROOM') || value(program, 'PLACE');
    if (room) return room;
    if (!dateValue(program)) return 'TBA';
    return 'Venue TBA';
  }

  // 開催日は日本の暦日として扱い、タイムゾーン変換をしない。
  function heroDateParts(input) {
    const match = String(input || '').trim().match(/^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/);
    if (!match || Number(match[1]) === 0) return {};
    const [, year, month, day] = match;
    if (!(Number(month) >= 1 && Number(month) <= 12)) return { year };
    const name = new Intl.DateTimeFormat('en-US', { month: 'long', timeZone: 'UTC' })
      .format(new Date(Date.UTC(2000, Number(month) - 1, 1)));
    const iso = `${year}-${month}-${day}`;
    const date = new Date(`${iso}T00:00:00Z`);
    if (!day || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== iso) {
      return { year, month: name, iso: `${year}-${month}` };
    }
    return { year, month: name, day: Number(day), iso };
  }

  function renderHeroWhen({ start, end, edition, ended }, escapeHtml) {
    const label = 'class="festival-hero-when"';
    if (ended) return `<span ${label}>Archive${edition ? ` · ${escapeHtml(edition)}` : ''}</span>`;

    const first = heroDateParts(start);
    const last = heroDateParts(end);
    const year = first.year || String(edition || '').match(/^(\d{4})(?: #\d+)?$/)?.[1];
    if (!year) return '';
    if (!first.month) return `<span ${label}>${year}</span>`;

    const firstDay = `${first.month} ${first.day}`;
    const lastDay = `${last.month} ${last.day}`;
    let text = first.day ? `${firstDay}, ${year}` : `${first.month} ${year}`;
    if (first.day && last.day && last.iso > first.iso) {
      if (first.year !== last.year) text += `–${lastDay}, ${last.year}`;
      else if (first.month !== last.month) text = `${firstDay}–${lastDay}, ${year}`;
      else text = `${firstDay}–${last.day}, ${year}`;
    }
    return `<time ${label} datetime="${first.iso}">${text}</time>`;
  }

  function formatDate(date) {
    if (!isIsoDate(date)) return String(date || '');
    const [, month, day] = date.split('-');
    return `${month}.${day}`;
  }

  function weekday(date) {
    if (!isIsoDate(date)) return '';
    const names = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
    const [year, month, day] = date.split('-').map(Number);
    return names[new Date(Date.UTC(year, month - 1, day)).getUTCDay()];
  }

  function formatDateHeading(date) {
    const display = formatDate(date);
    return display && weekday(date) ? `${display} ${weekday(date)}` : (display || date || '');
  }

  function formatDateRange(program) {
    const start = dateValue(program);
    const end = value(program, 'DATE_END');
    if (!start) return '';
    if (!end || end === start || !isIsoDate(start) || !isIsoDate(end)) return formatDate(start);
    const [, sm, sd] = start.split('-');
    const [, em, ed] = end.split('-');
    return sm === em ? `${sm}.${sd}–${ed}` : `${sm}.${sd}–${em}.${ed}`;
  }

  function formatTime(row) {
    const start = value(row, 'START');
    const end = value(row, 'END');
    if (start && end) return `${start}–${end}`;
    return start;
  }

  function localized(program, lang, primary, fallback) {
    const ja = value(program, primary);
    const en = value(program, fallback);
    return lang === 'en' ? (en || ja) : (ja || en);
  }

  function renderFactCell(model, helpers = {}) {
    const esc = helpers.esc || ((text) => String(text || ''));
    const number = model.layout === 'timetable'
      ? unique(model.groups.map((group) => group.stage)).filter(Boolean).length
      : model.programs.length;
    const label = model.layout === 'timetable' ? 'Stages' : 'Programs';
    const subtitle = model.layout === 'timetable' ? '' : [
      model.days.length ? `${model.days.length} days` : '',
      model.spaces.length ? `${model.spaces.length} spaces` : '',
    ].filter(Boolean).join(' · ');
    return `<div class="fact festival-program-fact"><span class="mono">${esc(label)}</span>`
      + `<span class="disp fact-big">${number}</span>`
      + (subtitle ? `<span class="mono">${esc(subtitle)}</span>` : '')
      + '</div>';
  }

  function renderGridSlot(model, program, helpers) {
    const esc = helpers.esc;
    const artists = model.lineupFor(value(program, 'PROGRAM_ID')).map((row) => {
      return typeof helpers.gridSlotHtml === 'function'
        ? helpers.gridSlotHtml(row)
        : esc(lineupLabel(row));
    }).filter(Boolean).join(' / ');
    const series = esc(value(program, 'SERIES'));
    const red = value(program, 'TYPE') !== 'show' || value(program, 'HIGHLIGHT') === '1';
    const seriesHtml = series && red ? `<span class="red">${series}</span>` : series;
    const meta = [seriesHtml, esc(formatTime(program))].filter(Boolean).join(' · ');
    const notes = [localized(program, model.lang, 'DESC', 'DESC_EN'), value(program, 'TICKET')];
    return (meta ? `<span class="mono">${meta}</span>` : '')
      + `<span class="disp">${esc(value(program, 'NAME'))}</span>`
      + (artists ? `<span class="festival-program-artists">${artists}</span>` : '')
      + notes.filter(Boolean).map((note) => `<span class="festival-program-note">${esc(note)}</span>`).join('');
  }

  function renderTimetableCell(rows, helpers) {
    const esc = helpers.esc;
    return rows.slice().sort(lineupSort).map((row) => {
      const time = value(row, 'START');
      const name = typeof helpers.gridSlotHtml === 'function'
        ? helpers.gridSlotHtml(row)
        : esc(lineupLabel(row));
      return `<div class="festival-timetable-slot">${time ? `<span class="mono">${esc(time)}</span>` : ''}${name}</div>`;
    }).join('');
  }

  function renderBand(model, program, helpers) {
    const room = programSpace(program, model.lang);
    return `<div class="festival-program-band-row"><div class="mono festival-program-space">${helpers.esc(room || '—')}</div>`
      + `<div class="festival-program-band" style="grid-column:2 / -1">`
      + renderGridSlot(model, program, helpers) + '</div></div>';
  }

  function gridSpaces(model) {
    if (model.layout === 'timetable') {
      const stages = unique(model.groups.map((group) => group.stage));
      const others = model.groups.find((group) => !group.stage);
      if (others && !stages.includes(others.label)) stages.push(others.label);
      return stages;
    }
    const spaces = new Map();
    for (const program of model.programs) {
      if (isPeriodProgram(program)) continue;
      const name = programSpace(program, model.lang);
      const stats = spaces.get(name) || { name, show: false, count: 0, first: Infinity };
      if (value(program, 'TYPE').toLowerCase() === 'show') stats.show = true;
      stats.count++;
      if (value(program, 'SORT')) stats.first = Math.min(stats.first, sortNo(program));
      spaces.set(name, stats);
    }
    return [...spaces.values()]
      .sort((a, b) => b.show - a.show || b.count - a.count || a.first - b.first)
      .map((space) => space.name);
  }

  function gridRows(model, day, space, oneDay) {
    if (model.layout === 'timetable') {
      return model.groups.filter((group) => (oneDay || group.day === day) && group.label === space)
        .flatMap((group) => group.rows);
    }
    return model.programs.filter((program) => !isPeriodProgram(program)
      && (oneDay || dateValue(program) === day)
      && programSpace(program, model.lang) === space);
  }

  function renderGrid(model, helpers = {}) {
    const esc = helpers.esc;
    const oneDay = model.days.length <= 1;
    const spaces = gridSpaces(model);
    const columns = oneDay ? spaces : (model.days.length ? model.days : ['']);
    const heads = columns.map((column) => {
      const label = oneDay ? column : formatDate(column);
      return `<div class="festival-program-grid-head"><span class="disp">${esc(label || '—')}</span>`
        + `${!oneDay && weekday(column) ? `<span class="mono">${esc(weekday(column))}</span>` : ''}</div>`;
    }).join('');
    const oneDayRow = columns.map((space) => {
      const cell = renderGridCell(model, '', space, helpers, true);
      return `<div class="festival-program-grid-cell">${cell}</div>`;
    }).join('');
    const rows = oneDay
      ? `<div class="festival-program-grid-row festival-program-grid-one-day"><div class="festival-program-grid-cell-spacer"></div>${oneDayRow}</div>`
      : spaces.map((space) => {
        const cells = columns.map((day) => {
          const cell = renderGridCell(model, day, space, helpers, false);
          return `<div class="festival-program-grid-cell">${cell}</div>`;
        }).join('');
        return `<div class="festival-program-grid-row"><div class="festival-program-space">${esc(space || '—')}</div>${cells}</div>`;
      }).join('');
    const bands = model.bands.map((program) => renderBand(model, program, helpers)).join('');
    return `<div class="festival-program-grid" data-program-layout="${esc(model.layout)}" style="--program-days:${Math.max(columns.length, 1)}">`
      + `<div class="festival-program-grid-head-spacer"></div>${heads}${rows}${bands}</div>`
      + renderMobileGrid(model, helpers);
  }

  function renderMobileGrid(model, helpers) {
    const esc = helpers.esc;
    const oneDay = model.days.length <= 1;
    const days = model.days.length ? model.days : [''];
    const spaces = gridSpaces(model);
    const sections = days.map((day) => {
      const cards = spaces.map((space) => {
        const rows = gridRows(model, day, space, oneDay);
        if (!rows.length) return '';
        const content = model.layout === 'timetable'
          ? renderTimetableCell(rows, helpers)
          : rows.map((program) => renderProgramCell(model, program, helpers)).join('');
        return `<section class="festival-program-mobile-space"><h3>${esc(space)}</h3><div class="festival-program-mobile-cards">${content}</div></section>`;
      }).filter(Boolean).join('');
      const heading = day
        ? `<h3 class="festival-program-mobile-day-heading disp">${esc(formatDateHeading(day))}</h3>`
        : '';
      return `<section class="festival-program-mobile-day">${heading}${cards}</section>`;
    }).join('');
    const bands = model.bands.map((program) => renderBand(model, program, helpers)).join('');
    return `<div class="festival-program-mobile">${sections}${bands ? `<div class="festival-program-mobile-bands">${bands}</div>` : ''}</div>`;
  }

  function renderProgramCell(model, program, helpers) {
    const className = value(program, 'HIGHLIGHT') === '1' ? ' is-highlight' : '';
    return `<div class="festival-program-cell${className}">`
      + renderGridSlot(model, program, helpers) + '</div>';
  }

  function renderGridCell(model, day, space, helpers, oneDay) {
    const rows = gridRows(model, day, space, oneDay);
    if (model.layout === 'timetable') return renderTimetableCell(rows, helpers);
    return rows.slice().sort((a, b) => lineupSort(a, b)).map((program) => renderProgramCell(model, program, helpers)).join('');
  }

  function renderLineupFilters(model, helpers) {
    if (model.groups.length <= 1) return '';
    const values = unique(model.groups.map((group) => group.filterKey));
    return `<div class="festival-lineup-filters" data-lineup-filters hidden>`
      + '<button type="button" class="mono is-active" aria-pressed="true" data-lineup-filter="ALL">ALL</button>'
      + values.map((key) => {
        const label = helpers.esc(key);
        return `<button type="button" class="mono" aria-pressed="false" data-lineup-filter="${label}">${label}</button>`;
      }).join('')
      + '</div>';
  }

  function renderLineupRow(row, helpers, showThumb) {
    const esc = helpers.esc;
    const name = typeof helpers.slotHtml === 'function' ? helpers.slotHtml(row) : esc(lineupLabel(row));
    const thumb = typeof helpers.thumbHtml === 'function' ? helpers.thumbHtml(row) : '';
    const setType = value(row, 'SET_TYPE').toLowerCase() === 'dj' ? '' : value(row, 'SET_TYPE');
    const thumbHtml = showThumb ? `<span class="festival-lineup-thumb${thumb ? '' : ' is-empty'}">${thumb}</span>` : '';
    return `<li class="festival-lineup-row${showThumb ? '' : ' no-thumb'}"><span class="mono festival-lineup-time">${esc(value(row, 'START') || '—')}</span>`
      + `${thumbHtml}<span class="festival-lineup-name">${name}</span>`
      + `<span class="mono festival-lineup-set-type">${esc(setType)}</span></li>`;
  }

  function renderLineupGroup(group, helpers) {
    const esc = helpers.esc;
    const program = group.program;
    const date = program ? formatDateHeading(dateValue(program)) : '';
    const time = program ? formatTime(program) : '';
    const room = program ? value(program, 'ROOM') || value(program, 'PLACE') : '';
    const meta = [date, time].filter(Boolean).join(' · ');
    const hasThumb = group.rows.some((row) => typeof helpers.thumbHtml === 'function' && helpers.thumbHtml(row));
    return `<section class="festival-lineup-group" data-lineup-group="${esc(group.filterKey)}">`
      + `<header><div class="festival-lineup-group-info">${group.series ? `<span class="mono red">${esc(group.series)}</span>` : ''}`
      + `<h3 class="disp">${esc(group.label)}</h3>${meta ? `<span class="mono">${esc(meta)}</span>` : ''}</div>`
      + `${room ? `<span class="mono festival-lineup-room">${esc(room)}</span>` : ''}</header>`
      + `<ul>${group.rows.slice().sort(lineupSort).map((row) => renderLineupRow(row, helpers, hasThumb)).join('')}</ul></section>`;
  }

  function renderLineupGroups(model, helpers = {}) {
    const isMultiDay = model.layout === 'timetable' && model.days.length > 1;
    let body = '';
    let lastDay = null;
    for (const group of model.groups) {
      if (isMultiDay && group.day !== lastDay) {
        body += `<h3 class="festival-timetable-day disp">${helpers.esc(formatDateHeading(group.day))}</h3>`;
        lastDay = group.day;
      }
      body += renderLineupGroup(group, helpers);
    }
    return `${renderLineupFilters(model, helpers)}<div class="festival-lineup-groups">${body}</div>`;
  }

  function renderJourneyCard(program, index, model, helpers) {
    const esc = helpers.esc;
    const jaName = value(program, 'NAME_JA');
    const name = model.lang === 'en' ? value(program, 'NAME') : (jaName || value(program, 'NAME'));
    const english = model.lang === 'ja' && jaName && value(program, 'NAME') !== jaName
      ? `<div class="mono">${esc(value(program, 'NAME'))}</div>` : '';
    const description = localized(program, model.lang, 'DESC', 'DESC_EN');
    const artists = model.lineupFor(value(program, 'PROGRAM_ID')).map((row) => typeof helpers.gridSlotHtml === 'function'
      ? helpers.gridSlotHtml(row) : esc(lineupLabel(row))).filter(Boolean).join(' / ');
    const title = value(program, 'SERIES') || value(program, 'TYPE').toUpperCase();
    return `<article class="festival-program-card"><div class="mono red">${String(index + 1).padStart(2, '0')} · ${esc(title)}</div>`
      + `${dateValue(program) ? `<div class="disp festival-program-card-date">${esc(formatDateRange(program))}</div>` : ''}`
      + (name ? `<h3 class="disp">${esc(name)}</h3>` : '') + english
      + (description ? `<p>${esc(description)}</p>` : '')
      + (artists ? `<div class="festival-program-card-artists">${artists}</div>` : '')
      + (value(program, 'TYPE') !== 'show' ? `<div class="mono festival-program-card-type">${esc(value(program, 'TYPE'))}</div>` : '') + '</article>';
  }

  function renderJourneyMap(model, helpers) {
    const points = model.programs.filter((program) => value(program, 'LAT') && value(program, 'LNG')
      && Number.isFinite(Number(value(program, 'LAT')))
      && Number.isFinite(Number(value(program, 'LNG')))).map((program) => ({
        lat: Number(value(program, 'LAT')),
        lng: Number(value(program, 'LNG')),
        label: model.lang === 'en' ? value(program, 'NAME') : (value(program, 'NAME_JA') || value(program, 'NAME')),
      }));
    if (!points.length) return '';
    const json = JSON.stringify(points);
    const label = 'Route map';
    return `<div class="festival-route-map tj-map" data-route='${helpers.esc(json)}' aria-label="${helpers.esc(label)}">
      <svg class="tj-map-filter-defs" width="0" height="0" aria-hidden="true" focusable="false" style="position:absolute;width:0;height:0;overflow:hidden">
        <filter id="tj-map-osm-dark" color-interpolation-filters="sRGB"><feColorMatrix type="matrix" values="-0.494 -0.117 0.447 0 0.209  -0.640 -0.152 0.580 0 0.255  -0.753 -0.179 0.682 0 0.290  0 0 0 1 0"/></filter>
      </svg>
    </div>`;
  }

  function renderJourney(model, helpers) {
    return `<div class="festival-program-journey">${model.programs.map((program, index) => renderJourneyCard(program, index, model, helpers)).join('')}</div>`
      + renderJourneyMap(model, helpers);
  }

  function renderProgramsPanel(model, helpers = {}) {
    const content = model.layout === 'journey' ? renderJourney(model, helpers) : renderGrid(model, helpers);
    return `<div class="festival-programs-panel">${content}</div>`;
  }

  function loadRouteTiles(doc) {
    if (typeof window === 'undefined') return Promise.reject(new Error('Browser unavailable'));
    const loadLeaflet = () => {
      if (typeof window.tjLoadLeaflet !== 'function') return Promise.reject(new Error('Leaflet loader unavailable'));
      return window.tjLoadLeaflet();
    };
    if (typeof window.tjAddMapTiles === 'function') return loadLeaflet();
    const existing = doc.querySelector('script[src*="map-tiles.js"]');
    const scriptReady = existing && existing.readyState === 'complete' ? Promise.resolve() : existing ? new Promise((resolve, reject) => {
      existing.addEventListener('load', resolve, { once: true });
      existing.addEventListener('error', reject, { once: true });
    }) : new Promise((resolve, reject) => {
      const script = doc.createElement('script');
      script.src = '/map-tiles.js?v=2';
      script.onload = resolve;
      script.onerror = reject;
      doc.head.appendChild(script);
    });
    return scriptReady.then(loadLeaflet);
  }

  function initJourneyMap(element) {
    if (element.dataset.mapReady === '1') {
      element._tjMap?.invalidateSize();
      return;
    }
    if (typeof window === 'undefined' || !window.L || typeof window.tjAddMapTiles !== 'function') throw new Error('Map dependencies unavailable');
    const points = JSON.parse(element.getAttribute('data-route') || '[]');
    if (!points.length) return;
    const map = window.L.map(element, { dragging: !('ontouchstart' in window) });
    const meta = getComputedStyle(element).getPropertyValue('--meta').trim();
    const latLngs = points.map((point) => [point.lat, point.lng]);
    points.forEach((point) => window.L.marker([point.lat, point.lng], {
      icon: window.L.divIcon({
        className: 'festival-map-marker',
        html: '<span class="festival-map-dot festival-map-leaflet-dot"></span>',
      }),
    }).addTo(map).bindTooltip(point.label || ''));
    if (latLngs.length > 1) {
      window.L.polyline(latLngs, {
        color: meta,
        dashArray: '4 6',
        weight: 2,
      }).addTo(map);
    }
    map.fitBounds(latLngs, { padding: [40, 40] });
    window.tjAddMapTiles(map, { onOffline: () => element.dataset.mapStatus = 'offline' });
    element.dataset.mapStatus = 'ready';
    element.dataset.mapReady = '1';
    element._tjMap = map;
  }

  function isPanelVisible(panel) {
    return !panel || panel.classList.contains('is-active');
  }

  function initVisibleMaps(doc) {
    doc.querySelectorAll('.festival-route-map[data-route]').forEach((element) => {
      const panel = element.closest('[data-festival-panel]');
      if (!isPanelVisible(panel) || element.dataset.mapLoading === '1') return;
      if (element.dataset.mapReady === '1') return element._tjMap?.invalidateSize();
      if (element.clientWidth <= 0 || element.clientHeight <= 0) return;
      element.dataset.mapLoading = '1';
      loadRouteTiles(doc).then(() => initJourneyMap(element)).catch(() => {
        element.dataset.mapStatus = 'offline';
      }).finally(() => { element.dataset.mapLoading = '0'; });
    });
  }

  function bind(doc) {
    doc.querySelectorAll('[data-lineup-filters]').forEach((filters) => {
      filters.hidden = false;
      filters.querySelectorAll('[data-lineup-filter]').forEach((button) => button.addEventListener('click', () => {
        const key = button.getAttribute('data-lineup-filter');
        filters.querySelectorAll('[data-lineup-filter]').forEach((item) => {
          const active = item === button;
          item.setAttribute('aria-pressed', active ? 'true' : 'false');
          item.classList.toggle('is-active', active);
        });
        filters.parentElement.querySelectorAll('[data-lineup-group]').forEach((group) => {
          group.hidden = key !== 'ALL' && group.getAttribute('data-lineup-group') !== key;
        });
      }));
    });
    doc.addEventListener('tj:festival-section', () => initVisibleMaps(doc));
    if (typeof ResizeObserver === 'function') {
      doc.querySelectorAll('.festival-route-map[data-route]').forEach((element) => {
        const observer = new ResizeObserver(() => initVisibleMaps(doc));
        observer.observe(element);
      });
    } else if (typeof IntersectionObserver === 'function') {
      const observer = new IntersectionObserver(() => initVisibleMaps(doc));
      doc.querySelectorAll('.festival-route-map[data-route]').forEach((element) => observer.observe(element));
    }
    if (window.location.hash === '#programs') initVisibleMaps(doc);
    initVisibleMaps(doc);
  }

  return {
    normalizeTime,
    normalizeTimes,
    resolveLayout,
    buildModel,
    renderProgramsPanel,
    renderLineupGroups,
    renderFactCell,
    renderHeroWhen,
    formatDate,
    formatDateHeading,
    formatDateRange,
    formatTime,
    bind,
    TYPES,
  };
}));
