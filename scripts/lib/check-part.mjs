/**
 * 長い検査を「--part=2/4」の形で分ける。番号を順に割り当てるので、全部の組を流せば1件も抜けない。
 * 指定が無ければ全部を返す。組が空になる分け方は、何も見ないまま成功してしまうので止める。
 */
export function readPart(argv = process.argv.slice(2)) {
  const given = argv.filter((arg) => arg.startsWith('--part'));
  if (!given.length) return { index: 1, count: 1 };
  const match = given.length === 1 && /^--part=([1-9]\d*)\/([1-9]\d*)$/.exec(given[0]);
  if (!match || Number(match[1]) > Number(match[2])) throw new Error(`--part の形が正しくありません: ${given.join(' ')}`);
  return { index: Number(match[1]), count: Number(match[2]) };
}

export function takePart(list, { index, count }) {
  const taken = list.filter((_, position) => position % count === index - 1);
  if (list.length && !taken.length) throw new Error(`${index}/${count} の組で見るものがありません（全${list.length}件）`);
  return taken;
}
