#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { scheduleTimes } from './fetch-data.mjs';
import { artistPage, editionEventLd, festivalPage, prepareContentDateSnapshots } from './build-detail-pages.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const modulePath = path.join(root, 'LP', 'festival-programs.js');
const moduleShim = { exports: {} };
vm.runInNewContext(fs.readFileSync(modulePath, 'utf8'), {
  module: moduleShim,
  exports: moduleShim.exports,
  globalThis: {},
});
const Programs = moduleShim.exports;

const fixtureDir = path.join(root, 'scripts', 'fixtures', 'festival-programs');
const fixtureNames = [
  'mutek-2026.json',
  'wonderfruit-kyoto-2026.json',
  'stage-only.json',
  'stage-one-day.json',
  'undated-program.json',
  'venue-tba.json',
];
const fixtures = Object.fromEntries(fixtureNames.map((name) => [
  name,
  JSON.parse(fs.readFileSync(path.join(fixtureDir, name), 'utf8')),
]));

const esc = (text) => String(text ?? '').replace(/[&<>"']/g, (char) => ({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}[char]));
const helpers = {
  esc,
  slotHtml: (row) => `<a data-lineup-slot>${esc(row.ACT_LABEL)}</a>`,
  gridSlotHtml: (row) => `<a>${esc(row.ACT_LABEL)}</a>`,
  thumbHtml: () => '<img alt="">',
};

function render(fixture, layout, lang = 'ja') {
  const model = Programs.buildModel({
    layout,
    edition: fixture.edition,
    programs: fixture.programs,
    lineups: fixture.lineups,
    lang,
  });
  return { model, html: Programs.renderProgramsPanel(model, { ...helpers, lang }), lineup: Programs.renderLineupGroups(model, { ...helpers, lang }) };
}

function testModels() {
  const mutek = fixtures['mutek-2026.json'];
  assert.equal(Programs.resolveLayout({ edition: mutek.edition, programs: mutek.programs, lineups: mutek.lineups }).layout, 'programs');
  assert.equal(Programs.resolveLayout({ edition: { ...mutek.edition, PROGRAM_LAYOUT: '' }, programs: mutek.programs.slice(0, 1), lineups: [] }).layout, null);
  assert.equal(Programs.resolveLayout({ edition: { ...mutek.edition, PROGRAM_LAYOUT: 'journey' }, programs: [], lineups: [] }).layout, null);
  assert.equal(Programs.resolveLayout({ edition: { ...mutek.edition, PROGRAM_LAYOUT: 'off' }, programs: mutek.programs, lineups: mutek.lineups }).layout, null);
  assert.equal(Programs.resolveLayout({ edition: { ...mutek.edition, PROGRAM_LAYOUT: 'bad' }, programs: [], lineups: [] }).layout, null);

  const mutekRender = render(mutek, 'programs');
  assert.equal(mutekRender.model.days.length, 4);
  assert.equal(mutekRender.model.bands.length, 2);
  const desktopGrid = mutekRender.html.split('<div class="festival-program-mobile">', 1)[0];
  assert.equal((desktopGrid.match(/is-highlight/g) || []).length, 1);
  assert.match(mutekRender.html, /11\.20/);
  assert.match(mutekRender.html, /FRI/);
  assert.match(mutekRender.html, /--program-days:4/);
  assert.equal((mutekRender.lineup.match(/data-lineup-slot/g) || []).length, mutek.lineups.length);
  assert.equal(mutekRender.model.groups.some((group) => group.program && group.rows.length === 0), false);
  assert.equal(mutekRender.model.groups.some((group) => ['conference', 'exhibition'].includes(group.program?.TYPE)), false);
  assert.deepEqual(mutekRender.model.groups.find((group) => group.key === 'mutek-2026-av1').rows.map((row) => row.START), ['20:00', '20:30', '21:00']);
  assert.equal((mutekRender.html.match(/class="festival-program-mobile-day"/g) || []).length, 4);
  assert.equal((mutekRender.html.match(/festival-program-mobile-day-heading/g) || []).length, 4);
  assert.equal((mutekRender.html.match(/<span class="mono">FRI<\/span>/g) || []).length, 1);
  assert.doesNotMatch(mutekRender.html, /data-lineup-slot/);
  const noPhotoLineup = Programs.renderLineupGroups(mutekRender.model, {
    ...helpers,
    thumbHtml: () => '',
    lang: 'ja',
  });
  assert.doesNotMatch(noPhotoLineup, /festival-lineup-thumb|<img/);
  assert.match(fs.readFileSync(path.join(root, 'scripts', 'build-detail-pages.mjs'), 'utf8'), /has-program-fact/);
  assert.doesNotMatch(`${mutekRender.html}${mutekRender.lineup}`, /undefined|null|NaN|\[object/);

  const journeyJa = render(fixtures['wonderfruit-kyoto-2026.json'], 'journey', 'ja');
  const journeyEn = render(fixtures['wonderfruit-kyoto-2026.json'], 'journey', 'en');
  assert.equal((journeyJa.html.match(/<article class="festival-program-card/g) || []).length, 4);
  assert.equal((journeyJa.html.match(/&quot;lat&quot;/g) || []).length, 3);
  assert.doesNotMatch(journeyEn.html, /東山|大原山荘|鞍馬/);

  const stage = render(fixtures['stage-only.json'], 'timetable');
  assert.equal(stage.model.days.length, 2);
  assert.match(stage.html, /07\.01/);
  const unordered = render({ edition: { ...stage.model.edition, PROGRAM_LAYOUT: 'timetable', DATE_START: '2026-04-16' }, lineups: [
    { ACT_LABEL: 'late', DAY: '2026-04-18', STAGE: 'Main', SORT: '1' },
    { ACT_LABEL: 'early', DAY: '2026-04-16', STAGE: 'Main', SORT: '2' },
    { ACT_LABEL: 'middle', DAY: '2026-04-17', STAGE: 'Main', SORT: '3' },
    { ACT_LABEL: 'day-label', DAY: 'DAY 1', STAGE: 'Main', SORT: '4' },
  ], programs: [] }, 'timetable');
  assert.deepEqual(Array.from(unordered.model.days), ['2026-04-16', '2026-04-17', '2026-04-18', 'DAY 1']);
  const oneDay = render(fixtures['stage-one-day.json'], 'timetable');
  assert.equal(oneDay.model.days.length, 0);
  assert.match(oneDay.html, /Main/);
  assert.match(oneDay.html, /Side/);
  assert.match(Programs.renderFactCell(mutekRender.model, helpers), /festival-program-fact/);
  const undated = render(fixtures['undated-program.json'], 'programs');
  assert.match(undated.html, /Night Walk/);
  // 仕様変更: プログラム表の札は日英とも英語だけ（編集部の決定（2026-12-23））
  assert.match(undated.html, /TBA/);
  assert.doesNotMatch(undated.html, /日程未定|その他/);
  assert.match(render(fixtures['undated-program.json'], 'programs', 'en').html, /TBA/);
  const venueTba = render(fixtures['venue-tba.json'], 'programs');
  assert.match(venueTba.html, /Secret Show/);
  assert.match(venueTba.html, /Venue TBA/);
  assert.match(render(fixtures['venue-tba.json'], 'programs', 'en').html, /Venue TBA/);
  for (const fixture of Object.values(fixtures)) {
    const layout = fixture.edition.PROGRAM_LAYOUT || 'programs';
    const output = render(fixture, layout).html;
    for (const program of fixture.programs) assert.match(output, new RegExp(esc(program.NAME)));
  }
  console.log('check_festival_programs: model/render PASS');
}

function testScheduleDetails() {
  for (const sheet of ['PROGRAMS', 'LINEUPS']) {
    const warnings = [];
    for (const START of ['9:30', '09:30', '09:30:00', 'Sat Dec 30 1899 09:30:00 GMT+0900 (日本標準時)']) {
      assert.deepEqual(scheduleTimes(sheet, 'test', { START, END: '25:00:00' }, warnings),
        { START: '09:30', END: '25:00' });
    }
    assert.equal(warnings.length, 0);
    assert.deepEqual(scheduleTimes(sheet, 'test', { START: '9:61', END: '' }, warnings), { START: '', END: '' });
    assert.equal(warnings.length, 1);
  }
  const fixture = fixtures['mutek-2026.json'];
  const first = { ...fixture.programs[0], START: '9:30', DESC: '注記', DESC_EN: 'Note', TICKET: 'Ticket' };
  for (const lang of ['ja', 'en']) {
    const { html, lineup } = render({ ...fixture, programs: [first, ...fixture.programs.slice(1)],
      lineups: [{ ...fixture.lineups[0], START: '9:30' }] }, 'programs', lang);
    assert.match(lineup, />09:30</);
    assert.doesNotMatch(html, /festival-program-series/);
    for (const grid of html.split('<div class="festival-program-mobile">')) {
      const note = lang === 'ja' ? '注記' : 'Note';
      const cell = grid.split('<div class="festival-program-cell">')[1].split('</div>')[0];
      assert.match(cell, /A\/Visions · 09:30–22:00.*A\/Visions 1.*Act 01/);
      assert.ok(cell.includes('<span class="mono">A/Visions · 09:30–22:00</span>'));
      assert.ok(grid.includes('<span class="mono">Play · 18:00</span>'));
      assert.ok(grid.includes('<span class="mono"><span class="red">SPECIAL</span> · 21:00–23:00</span>'));
      assert.ok(grid.includes('<span class="mono"><span class="red">Talks</span></span>'));
      assert.ok(cell.indexOf(note) > cell.indexOf('Act 01') && cell.indexOf('Ticket') > cell.indexOf(note));
      assert.equal(grid.split(note).length, 2);
      assert.match(grid, /festival-program-band".*Talks and ideas\..*Free/);
    }
    assert.match(html, /class="festival-program-grid-cell"><\/div>/);
  }
  const workshop = { ...first, TYPE: 'other', SERIES: 'Pro & Lab' };
  const workshopHtml = render({ ...fixture, programs: [workshop] }, 'programs').html;
  assert.ok(workshopHtml.includes('<span class="mono"><span class="red">Pro &amp; Lab</span> · 09:30–22:00</span>'));
  const programs = ['Outside','B','A','C','A','Outside'].map((ROOM, i) => ({
    ...first, ROOM, PROGRAM_ID: String(i), TYPE: ROOM === 'Outside' ? 'other' : 'show', SORT: [1,9,8,4,6,2][i],
  }));
  const { html } = render({ ...fixture, programs, lineups: [] }, 'programs');
  for (const grid of html.split('<div class="festival-program-mobile">')) {
    const labels = [...grid.matchAll(/>(Outside|A|B|C)</g)].map((m) => m[1]);
    assert.deepEqual(labels, ['A', 'C', 'B', 'Outside']);
  }
  const css = fs.readFileSync(path.join(root, 'LP/festival-programs.css'), 'utf8');
  assert.match(css, /festival-program-grid-cell:empty\s*\{\s*border: 0/);
  assert.match(css, /festival-program-grid-cell:not\(:empty\)\s*\{\s*border-color: var\(--line-strong\)/);
  console.log('check_festival_programs: times, descriptions, borders and space order PASS');
}

function testArtistPrograms() {
  const { edition, programs } = fixtures['mutek-2026.json'];
  const artist = { id: 'max-cooper', name: 'Max Cooper' };
  const festival = { id: edition.FESTIVAL_ID, name: 'MUTEK.JP' };
  const past = { ...edition, EDITION: '2025', EDITION_ID: 'mutek-2025', DATE_START: '2025-11-20' };
  const editions = new Map([[festival.id, [edition, past]]]);
  for (const upcoming of [false, true]) {
    const appearances = new Map([[artist.id, [{ festival, edition: past, upcoming: false },
      { festival, edition, upcoming, programIds: [programs[0].PROGRAM_ID] }]]]);
    prepareContentDateSnapshots({ pubFests: [festival], pubArtists: [artist], pubVenues: [],
      editionsByFestival: editions, lineupsByEdition: new Map(), artistAppearances: appearances });
    for (const lang of ['ja', 'en']) {
      const { html } = artistPage(artist, new Map([[artist.id, artist]]), lang, appearances, editions, [], [], programs);
      assert.match(html, /class="artist-appearance-festival">MUTEK\.JP 2026 · A\/Visions 1</);
      if (upcoming) assert.match(html, /class="artist-appearance-festival">MUTEK\.JP</);
      else assert.match(html, /class="mono">2026\u00a0· 2025</);
    }
  }
  const profile = { ...artist, bio: 'プロフィール', bio_en: 'Artist profile' };
  const appearances = new Map([[artist.id, [
    { festival, edition, upcoming: false, programIds: [programs[0].PROGRAM_ID] },
    { festival, edition: { ...edition }, upcoming: false, programIds: [programs[0].PROGRAM_ID, programs[1].PROGRAM_ID] },
    { festival, edition: past, upcoming: false },
    { festival, edition: { ...past }, upcoming: false },
  ]]]);
  prepareContentDateSnapshots({ pubFests: [festival], pubArtists: [profile], pubVenues: [],
    editionsByFestival: editions, lineupsByEdition: new Map(), artistAppearances: appearances });
  for (const lang of ['ja', 'en']) {
    const { html } = artistPage(profile, new Map([[profile.id, profile]]), lang, appearances, editions, [], [], programs);
    assert.match(html, /data-edition-id="mutek-2026,mutek-2025"/);
    assert.match(html, /class="mono">2026\u00a0· 2025</);
    assert.match(html, /class="artist-appearance-festival">MUTEK\.JP 2026 · A\/Visions 1 \/ A\/Visions 2</);
    // 英語ページに「・」を出さない（2026-12 読みやすさ改修）。英語は年をかっこの中に「, 」で並べる。
    assert.match(html, lang === 'ja' ? /class="festival-faq-answer"><p>MUTEK\.JP 2026・2025<\/p>/ : /class="festival-faq-answer"><p>MUTEK\.JP \(2026, 2025\)<\/p>/);
    assert.ok(html.includes(lang === 'ja' ? 'Max Cooperはどんなフェスに出演している？' : 'What festivals has Max Cooper played?'));
  }
  console.log('check_festival_programs: artist appearances JA/EN PASS');
}

function testBlankTimetableStages() {
  const oneDay = fixtures['stage-one-day.json'];
  const twoDays = fixtures['stage-only.json'];
  const { DATE_START: first, DATE_END: second } = twoDays.edition;
  const withStart = { ...oneDay, edition: { ...oneDay.edition, DATE_START: first } };
  const partialDay = { ...oneDay, lineups: [{ ...oneDay.lineups[0], DAY: first }, oneDay.lineups[1]] };
  for (const lang of ['ja', 'en']) {
    const others = 'Others';
    const undated = 'TBA';
    for (const [fixture, blankIndexes, expectedGroups] of [
      [oneDay, [1], [['', 'Main', ['A']], ['', others, ['B']]]],
      [oneDay, [0, 1], [['', others, ['A', 'B']]]],
      [withStart, [1], [[first, 'Main', ['A']], [first, others, ['B']]]],
      [partialDay, [1], [[first, 'Main', ['A']], [undated, others, ['B']]]],
      [twoDays, [1, 2], [[first, 'Main', ['A']], [first, others, ['B']], [second, others, ['C']]]],
      [twoDays, [0, 1, 2], [[first, others, ['A', 'B']], [second, others, ['C']]]],
    ]) {
      const lineups = fixture.lineups.map((row, i) => blankIndexes.includes(i) ? { ...row, STAGE: '' } : row);
      const { model, lineup, html } = render({ ...fixture, lineups }, 'timetable', lang);
      const message = `${lang} ${fixture.edition.EDITION_ID} blank STAGE: ${blankIndexes}`;
      const expected = lineups.map((row) => row.ACT_LABEL).sort();
      const slots = Array.from(lineup.matchAll(/<a data-lineup-slot>([^<]+)<\/a>/g), (m) => m[1]);
      assert.deepEqual(slots.sort(), expected, message);
      assert.deepEqual(Array.from(model.groups, (group) => [
        group.day, group.label, group.rows.map((row) => row.ACT_LABEL),
      ]), expectedGroups, message);
      const multiDay = new Set(expectedGroups.map(([day]) => day)).size > 1;
      assert.deepEqual(Array.from(model.groups, (group) => group.filterKey),
        expectedGroups.map(([day, label]) => multiDay ? day : label), message);
      const grids = html.split('<div class="festival-program-mobile">');
      assert.equal(grids.length, 2, message);
      for (const grid of grids) {
        const names = Array.from(grid.matchAll(/<a>([^<]+)<\/a>/g), (m) => m[1]);
        assert.deepEqual(names.sort(), expected, message);
      }
    }
  }
  console.log('check_festival_programs: blank timetable stages (JA/EN) PASS');
}

function testJourneyMapScripts() {
  const fixture = fixtures['wonderfruit-kyoto-2026.json'];
  const festival = { id: fixture.festivalId, name: 'Fixture Festival' };
  const lineupsByEdition = new Map([[fixture.edition.EDITION_ID, fixture.lineups]]);
  const noPoints = fixture.programs.map((program) => ({ ...program, LAT: '', LNG: '' }));
  for (const [hasGeo, hasRoute, expected] of [
    [false, true, ['map-tiles']],
    [true, true, ['festival-map', 'map-tiles']],
    [false, false, []],
    [true, false, ['festival-map', 'map-tiles']],
  ]) {
    const coords = hasGeo ? { LAT: '35', LNG: '135' } : { LAT: '', LNG: '' };
    const programs = hasRoute ? fixture.programs : noPoints;
    const editions = [{ ...fixture.edition, ...coords }];
    const editionsByFestival = new Map([[festival.id, editions]]);
    prepareContentDateSnapshots({ pubFests: [festival], pubArtists: [], pubVenues: [], editionsByFestival, lineupsByEdition });
    for (const lang of ['ja', 'en']) {
      const { html } = festivalPage(festival, editions, lineupsByEdition, new Map(), new Map(), [], [festival], editionsByFestival, lang, programs);
      const label = `${lang} journey: ACCESS=${hasGeo}, route=${hasRoute}`;
      assert.equal(html.includes('class="festival-route-map tj-map"'), hasRoute, label);
      assert.equal(html.includes('class="festival-map tj-map"'), hasGeo, label);
      const scripts = [...html.matchAll(/<script\b[^>]*\ssrc="\/(map-tiles|festival-map)\.js[^"]*"[^>]*>/g)];
      assert.deepEqual(scripts.map((match) => match[1]).sort(), expected, label);
      for (const [tag] of scripts) {
        assert.match(tag, /\.js\?v=\d+"/, label);
        assert.match(tag, /\sdefer(?:\s|>)/, label);
      }
    }
  }
  console.log('check_festival_programs: journey map scripts PASS');
}

function testProgramJsonLd() {
  const mutek = fixtures['mutek-2026.json'];
  const wonderfruit = fixtures['wonderfruit-kyoto-2026.json'];
  const undated = fixtures['undated-program.json'];
  const venueTba = fixtures['venue-tba.json'];
  const festival = { id: mutek.festivalId, name: 'Fixture Festival' };
  const programs = Object.values(fixtures).flatMap((fixture) => fixture.programs);

  for (const lang of ['ja', 'en']) {
    for (const [fixture, count] of [[mutek, 8], [wonderfruit, 1]]) {
      const parent = editionEventLd({ festival, edition: fixture.edition, lang, programs });
      const dated = fixture.programs.filter((p) => /^\d{4}-\d{2}-\d{2}$/.test(p.DATE));
      assert.equal(parent.subEvent?.length, count, `${fixture.edition.EDITION_ID} (${lang})`);
      for (const [i, event] of parent.subEvent.entries()) {
        const p = dated[i];
        assert.equal(event['@type'], 'Event');
        assert.ok(event.name && event.startDate && event.endDate && event.location && event.eventStatus, p.PROGRAM_ID);
        assert.equal(event.name, lang === 'ja' && p.NAME_JA ? p.NAME_JA : p.NAME);
        assert.equal(event.startDate, p.DATE);
        assert.equal(event.endDate, p.DATE_END || p.DATE);
        assert.equal(event.location['@type'], 'Place');
        assert.equal(event.location.name, p.PLACE || p.ROOM);
        assert.equal(event.eventStatus, 'https://schema.org/EventScheduled');
        assert.equal(event.eventAttendanceMode, 'https://schema.org/OfflineEventAttendanceMode');
        assert.ok(!Object.hasOwn(event, 'url'));
        if (p.LAT && p.LNG) {
          assert.deepEqual(event.location.geo, {
            '@type': 'GeoCoordinates', latitude: Number(p.LAT), longitude: Number(p.LNG),
          });
        }
      }
    }

    // 親自体が除外されないよう開催回だけに日程・会場を補う。
    const edition = { ...undated.edition, DATE_START: '2026-08-08', LOCATION: 'Main Hall' };
    const noEvents = editionEventLd({
      festival, edition, lang,
      programs: [
        ...undated.programs,
        { ...undated.programs[0], DATE: 'TBA', DATE_END: edition.DATE_START },
        { ...undated.programs[0], DATE: edition.DATE_START, NAME: ' ' },
      ],
    });
    assert.ok(!Object.hasOwn(noEvents, 'subEvent'));

    const url = 'https://example.org/program';
    const cancelled = editionEventLd({
      festival, lang,
      edition: {
        ...venueTba.edition, DATE_START: venueTba.programs[0].DATE, STATUS: 'cancelled',
        LOCATION: 'Main Hall', LOCATION_JA: '大ホール', ADDRESS: 'Kyoto', LAT: '35', LNG: '135',
      },
      programs: [{ ...venueTba.programs[0], DATE_END: 'TBA', URL: url }],
    });
    const [show] = cancelled.subEvent;
    assert.strictEqual(show.location, cancelled.location);
    assert.equal(show.endDate, show.startDate);
    assert.equal(show.eventStatus, 'https://schema.org/EventCancelled');
    assert.equal(show.url, url);
    const noVenue = { ...venueTba.edition, DATE_START: show.startDate };
    assert.equal(editionEventLd({ festival, edition: noVenue, lang, programs }), null);
  }
  console.log('check_festival_programs: program subEvent JSON-LD PASS');
}

function writeData(file, items) {
  fs.writeFileSync(file, JSON.stringify({ _generatedAt: 'fixture', count: items.length, items }, null, 2) + '\n');
}

function buildFixture(output) {
  const target = path.resolve(output);
  if (fs.existsSync(target)) fs.rmSync(target, { recursive: true, force: true });
  fs.cpSync(path.join(root, 'LP'), target, { recursive: true });
  const emptyGeneratedDirs = [
    'festivals', 'en/festivals', 'artists', 'en/artists', 'venues', 'en/venues',
    'articles', 'en/articles', 'writers', 'en/writers',
  ];
  for (const relative of emptyGeneratedDirs) {
    fs.rmSync(path.join(target, relative), { recursive: true, force: true });
  }
  fs.writeFileSync(path.join(target, 'data.js'), [
    'const ARTISTS = [];',
    'const EVENTS = [];',
    'const FESTIVALS = [{id:"snow-machine-japan",name:"Fixture Festival",name_en:"Fixture Festival",type:"festival",city:"Kyoto"}];',
    'const VENUES = [];',
    'const ARTICLES = [];',
  ].join('\n') + '\n');
  writeData(path.join(target, 'data', 'artists.json'), []);
  writeData(path.join(target, 'data', 'authors.json'), []);
  writeData(path.join(target, 'data', 'festivals.json'), []);
  const editions = fixtureNames.map((name) => fixtures[name].edition);
  const lineups = fixtureNames.flatMap((name) => fixtures[name].lineups);
  const programs = fixtureNames.flatMap((name) => fixtures[name].programs);
  writeData(path.join(target, 'data', 'editions.json'), editions);
  writeData(path.join(target, 'data', 'lineups.json'), lineups);
  writeData(path.join(target, 'data', 'programs.json'), programs);
  execFileSync(process.execPath, [path.join(root, 'scripts', 'build-detail-pages.mjs')], {
    cwd: root,
    env: { ...process.env, TJ_LP_DIR: target, TJ_SKIP_IMAGE_DIMENSIONS: '1' },
    stdio: 'inherit',
  });
  console.log(`festival-programs fixture build: ${target}`);
}

testModels();
testScheduleDetails();
testArtistPrograms();
testBlankTimetableStages();
testJourneyMapScripts();
testProgramJsonLd();
const buildIndex = process.argv.indexOf('--build-fixture');
if (buildIndex >= 0) {
  const output = process.argv[buildIndex + 1] || fs.mkdtempSync(path.join(os.tmpdir(), 'tj-festival-programs-'));
  buildFixture(output);
}
