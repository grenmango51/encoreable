import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played, searchReplay }) => {
  // Whether the hit or the recipient's action thawed it, the old log
  // has just the same cure line before the move.
  for (const [move, seed, offset] of [['Flamethrower', 5, -1], ['Water Pulse', 80, 1]]) {
    const game = played('gen9nationaldex', [
      [{ species: 'Mew', ability: 'Synchronize', moves: ['Ice Beam', move] }],
      [{ species: 'Slowking', ability: 'Regenerator', moves: ['Slack Off', 'Chilly Reception'] },
        { species: 'Jumpluff', ability: 'Infiltrator', moves: ['Tailwind'] }],
    ], ['team 1', 'team 12'], [['move 1', 'move 1'], ['move 2', 'move 2']], 0, '1,2,3,' + seed);
    const now = game.observed, at = now.findIndex(l => l.endsWith('|[premajor]'));
    assert.equal(now[at + offset], '|-curestatus|p2a: Slowking|frz|[msg]');
    const old = now.toSpliced(at, 1).map(l => l.startsWith('|t:|') ? '|t:|1709908375' : l);
    const observed = inTodaysLines(old);
    assert.deepEqual(inTodaysLines(observed), observed);
    assert(verifiedReplay(observed, now).match);
    assert(!verifiedReplay(observed, now.toSpliced(at + offset, 1)).match);
    const { built } = await searchReplay({ ...game, observed, known: [true, true], maxTrials: 1 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  }
};
