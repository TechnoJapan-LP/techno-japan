#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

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
  assert.match(undated.html, /日程未定/);
  assert.match(render(fixtures['undated-program.json'], 'programs', 'en').html, /TBA/);
  const venueTba = render(fixtures['venue-tba.json'], 'programs');
  assert.match(venueTba.html, /Secret Show/);
  assert.match(venueTba.html, /会場未定/);
  assert.match(render(fixtures['venue-tba.json'], 'programs', 'en').html, /Venue TBA/);
  for (const fixture of Object.values(fixtures)) {
    const layout = fixture.edition.PROGRAM_LAYOUT || 'programs';
    const output = render(fixture, layout).html;
    for (const program of fixture.programs) assert.match(output, new RegExp(esc(program.NAME)));
  }
  console.log('check_festival_programs: model/render PASS');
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
const buildIndex = process.argv.indexOf('--build-fixture');
if (buildIndex >= 0) {
  const output = process.argv[buildIndex + 1] || fs.mkdtempSync(path.join(os.tmpdir(), 'tj-festival-programs-'));
  buildFixture(output);
}
