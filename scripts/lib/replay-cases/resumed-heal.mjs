import assert from 'node:assert/strict';
import { inTodaysLines } from '../older-logs.mjs';
import { verifiedReplay } from '../reconstruct.mjs';

export default async ({ played, searchReplay }) => {
  // Suppression ends between two faints. The old log omits the
  // second holder's restart, so either order with the heal can fit.
  for (const channel of [0, 1, 2]) for (const level of [5, 100]) {
    const game = played('gen9doublesou', [
      [{ species: 'Gholdengo', ability: 'Good as Gold', nature: 'Modest',
        moves: ['Substitute', 'Make It Rain'], evs: { spa: 252 } },
       { species: 'Sinistcha', level, ability: 'Hospitality', moves: ['Calm Mind'] }],
      [{ species: 'Weezing', level: 25, ability: 'Neutralizing Gas', moves: ['Haze'] },
       { species: 'Regigigas', level: 25, ability: 'Slow Start', moves: ['Protect'] }],
    ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1'], ['move 2, move 1', 'move 1, move 1']], channel, '1,2,3,7');
    const today = game.observed, start = '|-start|p2b: Regigigas|ability: Slow Start';
    const heal = today.find(l => l.includes('[from] ability: Hospitality'));
    assert(heal && today.includes(start));
    assert.equal(today.indexOf(heal) - today.indexOf(start), level === 5 ? 1 : -1);
    const earlier = today.filter(l => l !== start).map(l => l.startsWith('|t:|') ? '|t:|1745625600' : l);
    const observed = inTodaysLines(earlier);
    assert.deepEqual(inTodaysLines(today), today);
    assert.deepEqual(inTodaysLines(observed), observed);
    assert(verifiedReplay(observed, today).match);
    assert(!verifiedReplay(observed, today.filter(l => l !== start)).match);
    assert(!verifiedReplay(observed, today.with(today.indexOf(heal), heal.replace(/\|\d+\//, '|1/'))).match);
    assert(!verifiedReplay(observed, today.with(today.indexOf(heal), heal.replace('p1b:', 'p2b:'))).match);
    assert(!verifiedReplay(inTodaysLines(today.filter(l => l !== start)), today).match);
    const untold = earlier.filter(l => !l.endsWith('|Slow Start|[silent]'));
    assert(!verifiedReplay(inTodaysLines(untold), today).match);
    const { built } = await searchReplay({ ...game, observed, known: [true, true], maxTrials: 1 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
    assert.equal(built.report.reorderedSlots, 2);
  }
};
