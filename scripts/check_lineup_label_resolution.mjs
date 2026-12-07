import assert from 'node:assert/strict';
import { resolveActLabel, splitCompositeActLabel, splitLineupComposite } from './lineup-label-resolution.mjs';

const nameToArtist = new Map([
  ['dj kensei', 'dj-kensei'],
  ['tonbo', 'tonbo'],
  ['antal', 'antal'],
  ['ken ishii', 'ken-ishii'],
  ['risa taniguchi', 'risa-taniguchi'],
  ['dj nobu', 'dj-nobu'],
  ['sisi', 'sisi'],
  ['ouissam', ''],
  ['yamarchy', 'yamarchy'],
  ['hunee', 'hunee'],
  ['hypnotic black magic', 'hypnotic-black-magic'],
  ['qmico', ''],
  ['you forgot', 'you-forgot'],
  ['you-forgot', 'you-forgot'],
  ['yama', 'yama'],
  ['yuta', 'yuta'],
  ['yuta ushimado', 'yuta-ushimado'],
  ['haruka', 'haruka'],
  ['haruka hirata', 'haruka-hirata'],
  ['a-b', 'a-b'],
  ['ab', 'ab'],
]);
const publishedArtistIds = new Set([...nameToArtist.values()].filter(Boolean));
const resolve = (actLabel, setType = 'dj', ids = publishedArtistIds) =>
  resolveActLabel({ actLabel, setType, nameToArtist, publishedArtistIds: ids });

assert.deepEqual(resolve('dj-kensei'), { artistId: 'dj-kensei', actLabel: '' }, 'ID一致');
assert.deepEqual(resolve('DJ KENSEI'), { artistId: 'dj-kensei', actLabel: '' }, '名前一致');
assert.deepEqual(resolve('YOUFORGOT'), { artistId: 'you-forgot', actLabel: '' }, '記号なしのゆるい名前一致');
assert.deepEqual(resolve("yama'"), { artistId: 'yama', actLabel: '' }, '末尾記号のゆるい名前一致');
assert.deepEqual(resolve('Yuta USHIMADO'), { artistId: 'yuta-ushimado', actLabel: '' }, '別人の完全一致');
assert.deepEqual(resolve('yuta'), { artistId: 'yuta', actLabel: '' }, '前方一致にしない');
assert.deepEqual(resolve('Haruka Hirata'), { artistId: 'haruka-hirata', actLabel: '' }, '別人の完全一致');
assert.deepEqual(resolve('haruka'), { artistId: 'haruka', actLabel: '' }, '部分一致にしない');
assert.deepEqual(resolve('A B'), { artistId: '', actLabel: 'A B' }, '衝突するゆるいキーは不一致');
assert.deepEqual(resolve('Tonbo', 'live'), { artistId: 'tonbo', actLabel: '' }, 'live単独一致');
assert.deepEqual(resolve('Antal & Hunee', 'live'), { artistId: '', actLabel: 'Antal & Hunee' }, 'live複合は不一致');
assert.deepEqual(resolve('Antal', 'b2b'), { artistId: '', actLabel: 'Antal' }, 'b2bは不一致');
assert.deepEqual(resolve('dj-kensei', 'dj', new Set(['tonbo'])), { artistId: '', actLabel: 'dj-kensei' }, 'draftは不一致');

const split = (label) => splitCompositeActLabel(label, nameToArtist, publishedArtistIds);
assert.deepEqual(split('KEN ISHII B2B RISA TANIGUCHI'), {
  parts: [{ name: 'KEN ISHII', id: 'ken-ishii' }, { name: 'RISA TANIGUCHI', id: 'risa-taniguchi' }], joins: ['B2B'],
});
assert.deepEqual(split('DJ Nobu b2b Batu'), {
  parts: [{ name: 'DJ Nobu', id: 'dj-nobu' }, { name: 'Batu', id: '' }], joins: ['b2b'],
});
assert.deepEqual(split('Sisi b2b Ouissam b2b Yamarchy').joins, ['b2b', 'b2b']);
assert.deepEqual(split('Antal & Hunee').parts.map((part) => part.id), ['antal', 'hunee']);
assert.deepEqual(split('YOUFORGOT b2b Yama').parts.map((part) => part.id), ['you-forgot', 'yama']);
assert.deepEqual(split('Hypnotic Black Magic × Qmico').parts.map((part) => part.id), ['hypnotic-black-magic', '']);
assert.equal(split('Aus Isoda (aus × Kenichiro Isoda)'), null);
assert.equal(split('Antal（Hunee）'), null);
assert.equal(split('Unknown b2b Nobody'), null);
assert.equal(split('a/b'), null);
const exactNameMap = new Map(nameToArtist);
exactNameMap.set('foo & bar', 'foo-bar');
assert.equal(splitCompositeActLabel('Foo & Bar', exactNameMap, new Set([...publishedArtistIds, 'foo-bar'])), null);

const invalidRawArtistId = 'occa-b2b-sunju-hargun';
const invalidArtistId = publishedArtistIds.has(invalidRawArtistId) ? invalidRawArtistId : '';
assert.equal(invalidArtistId, '', 'テスト用の ARTIST_ID は公開アーティストに存在しない');
assert.deepEqual(splitLineupComposite({
  artistId: invalidArtistId,
  rawActLabel: 'OCCA B2B Sunju Hargun',
  actLabel: 'OCCA B2B Sunju Hargun',
  nameToArtist: new Map([
    ['occa', 'occa'],
    ['sunju hargun', 'sunju-hargun'],
  ]),
  publishedArtistIds: new Set(['occa', 'sunju-hargun']),
}), {
  parts: [{ name: 'OCCA', id: 'occa' }, { name: 'Sunju Hargun', id: 'sunju-hargun' }],
  joins: ['B2B'],
}, '無効な ARTIST_ID の B2B も ACT_PARTS に分解');

console.log('ACT_LABEL解決の単体テスト: 26件成功');
