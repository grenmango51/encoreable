import assert from 'node:assert/strict';
import { formatWhenPlayed } from '../replay-source.mjs';
import { battleLines } from '../protocol.mjs';

export default async ({ played, searchReplay }) => {
  const play = (format, second = 'move 1') => played(format, [
    [{ species: 'Mew', ability: 'Synchronize', moves: ['Future Sight'] },
      { species: 'Pichu', level: 1, ability: 'Static', moves: ['Thunder Shock'] }],
    [{ species: 'Slowbro', level: 26, ability: 'Oblivious', moves: ['Future Sight', 'Calm Mind', 'Psychic'] }],
  ], ['team 12', 'team 1'], [['move 1', second], ['switch 2', 'move 2'], ['move 1', 'move 3']], 0);
  const hint = '|-hint|Future Sight did not hit because the target is fainted.';
  const now = play('gen9ou').observed;
  const i = now.indexOf('|-end|p2a: Slowbro|move: Future Sight');
  assert(i > 0 && !now.includes(hint) && now.includes('|win|A'));
  const old = now.toSpliced(i, 0, hint).map(l => l.startsWith('|t:|') ? '|t:|1708267708' : l);
  const then = formatWhenPlayed('gen9ou', old);
  assert(then.includes('lastdelaymod'));
  const game = play(then);
  assert.equal(game.observed.filter(l => l === hint).length, 1);
  assert.deepEqual(battleLines(play(then, 'move 2').observed), battleLines(play('gen9ou', 'move 2').observed));
  const { built } = await searchReplay({ ...game, observed: old, known: [true, true], maxTrials: 1 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  assert.equal(built.report.reorderedSlots, 3);
};
