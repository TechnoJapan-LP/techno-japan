#!/usr/bin/env node
/* ARTISTS.venueIds の正規化と、JA/EN の相互リンク回帰検査。 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const root = path.join(process.cwd(), 'LP');
const read = (file) => fs.readFileSync(file, 'utf8');
const context = {};
vm.createContext(context);
new vm.Script(`${read(path.join(root, 'data.js'))}\n;globalThis.__out={ARTISTS,VENUES};`).runInContext(context);
const artists = context.__out.ARTISTS || [];
const venues = context.__out.VENUES || [];
const venueById = new Map(venues.map((venue) => [String(venue.id || '').toLowerCase(), venue]));
const refIds = (value) => [...new Set((Array.isArray(value) ? value : String(value || '').split(','))
  .map((id) => String(id).trim().toLowerCase()).filter((id) => /^[a-z0-9-]+$/.test(id)))];
const failures = [];

// データが無い状態でも、列追加前の既存サイトを正しく通す。
for (const artist of artists) {
  const ids = refIds(artist.venueIds || artist.venueids);
  for (const id of ids) {
    const venue = venueById.get(id);
    if (!venue) failures.push(`${artist.id}: venueIds の参照先 ${id} が無い`);
    else if (String(venue.status || '').toLowerCase() === 'draft') failures.push(`${artist.id}: draft venue ${id} が data.js に入っている`);
    for (const [dir, prefix] of [['artists', ''], ['en/artists', '/en']]) {
      const page = read(path.join(root, dir, `${artist.id}.html`));
      const href = `${prefix}/venues/${id}.html`;
      if (!page.includes(`href="${href}"`)) failures.push(`${dir}/${artist.id}: ${href} が無い`);
    }
  }
}

for (const venue of venues) {
  const linkedArtists = artists.filter((artist) => refIds(artist.venueIds || artist.venueids).includes(String(venue.id).toLowerCase()));
  for (const [dir, prefix] of [['venues', ''], ['en/venues', '/en']]) {
    const page = read(path.join(root, dir, `${venue.id}.html`));
    const heading = 'RESIDENTS';
    if (!linkedArtists.length && page.includes(heading)) failures.push(`${dir}/${venue.id}: 空のアーティスト節がある`);
    for (const artist of linkedArtists) {
      if (!page.includes(`href="${prefix}/artists/${artist.id}.html"`)) failures.push(`${dir}/${venue.id}: artist ${artist.id} のリンクが無い`);
    }
  }
}

// CMS の保存経路を静的に確認する。update_row の全項目 payload から漏れると既存値が消える。
const cms = read(path.join(root, 'cms.js'));
if (!/venueIds:g\('a-venueIds'\)/.test(cms)) failures.push('CMS artist update_row payload に venueIds が無い');
const addArtistPayload = cms.match(/payload=\{action:'add_artist',[\s\S]*?\n\s*\};/);
if (!addArtistPayload || !/venueIds:g\('a-venueIds'\)/.test(addArtistPayload[0])) failures.push('CMS add_artist payload に venueIds が無い');
if (!/entityPickerSetValue\('artistVenue', row\.venueIds/.test(cms)) failures.push('CMS artist 編集読み込みに venueIds が無い');
if (!/venueIds.*buildArtistsJs/.test(cms.replace(/\n/g, ' ')) && !/if\(venueIds\.length\) l\.push\('    venueIds:/.test(cms)) failures.push('CMS buildArtistsJs に venueIds 出力が無い');

if (failures.length) {
  console.error(`❌ artist ↔ venue checks: ${failures.length}`);
  failures.forEach((failure) => console.error(`  ${failure}`));
  process.exit(1);
}
console.log(`✅ artist ↔ venue links: ${artists.length} artists / ${venues.length} venues, JA/EN and CMS payload checks passed`);
