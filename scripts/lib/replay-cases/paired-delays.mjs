import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';

export default async ({ played, searchReplay }) => {
  const team = spe => [{ species: 'Slowking', ability: 'Regenerator', moves: ['Future Sight', 'Calm Mind'], evs: { hp: 252, spe } }];
  for (const channel of [0, 1, 2]) for (const spe of [0, 252]) {
    const game = played('gen9ou', [team(spe), team(252 - spe)], ['team 1', 'team 1'],
      [['move 1', 'move 1'], ['move 2', 'move 2'], ['move 2', 'move 2']], channel);
    const now = game.observed, first = now.findIndex(l => l.startsWith('|-end|') && l.endsWith('|move: Future Sight'));
    assert.ok(first > 0 && now[first + 3].startsWith('|-end|'));
    const reversed = now.slice();
    reversed.splice(first, 0, ...reversed.splice(first + 3, 3));
    const dated = lines => lines.map(l => l.startsWith('|t:|') ? '|t:|1708267708' : l);
    assert.deepEqual(inTodaysLines(reversed), reversed);
    assert.deepEqual(inTodaysLines(dated(now)), dated(now));
    const observed = inTodaysLines(dated(reversed));
    assert.deepEqual(observed, dated(now));
    const { built } = await searchReplay({ ...game, observed, known: [true, true], maxTrials: 1 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  }
};
