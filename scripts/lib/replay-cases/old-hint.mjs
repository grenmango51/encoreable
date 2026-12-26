import assert from 'node:assert/strict';
import { formatWhenPlayed } from '../replay-source.mjs';
import { battleLines } from '../protocol.mjs';

export default async function ({ played, readOff, searchReplay }) {
  const format = 'gen9ou';
  const play = (species, ability, formatid = format) => played(formatid, [
    [{ species: 'Murkrow', ability: 'Prankster', moves: ['Mean Look'] }],
    [{ species, ability, moves: ['Calm Mind'] }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1']], 0);
  const dark = ['Umbreon', 'Synchronize'], ghost = ['Mismagius', 'Levitate'], both = ['Sableye', 'Keen Eye'];
  const hint = play(...dark).observed.find(l => l.startsWith('|-hint|'));
  assert(hint?.includes('Prankster'));
  const today = battleLines(play(...both).observed);
  const at = today.findIndex(l => l.startsWith('|-immune|'));
  assert(at > 0 && !today.includes(hint));
  const old = today.toSpliced(at, 0, hint);
  const then = formatWhenPlayed(format, ['|t:|1787202200', ...old]);
  const game = play(...both, then);
  assert.deepEqual(battleLines(game.observed), old);
  assert.equal(readOff(game)[0][0].boxes.ability, 'read');
  const { built } = await searchReplay({ ...game, known: [false, false], maxTrials: 1 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  assert.equal(formatWhenPlayed(format, ['|t:|1798256081', ...old]), format);
  for (const pair of [dark, ghost]) assert.deepEqual(battleLines(play(...pair, then).observed), battleLines(play(...pair).observed));
}
