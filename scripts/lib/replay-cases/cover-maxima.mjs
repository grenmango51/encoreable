import assert from 'node:assert/strict';
import { clearCensus, takeCensus } from '../inference/census.mjs';

export default async ({ played, searchReplay }) => {
  // The first recoil must leave the Substitute up, the next must
  // break it. A fixed hit limits the user's maximum. An earlier
  // rolled hit needs a different Attack to allow the lower maximum.
  for (const [first, seed] of [
    [{ species: 'Blissey', gender: 'F', ability: 'Natural Cure', moves: ['Seismic Toss'] }, 5],
    [{ species: 'Kangaskhan', gender: 'F', ability: 'Early Bird', moves: ['Strength'] }, 46],
  ]) {
    const game = played('gen3ou', [
      [{ species: 'Hariyama', gender: 'M', ability: 'Thick Fat', item: 'Leftovers', nature: 'Impish',
        moves: ['Sunny Day', 'Rain Dance'], evs: { atk: 96, def: 240, spe: 8 } }],
      [first,
        { species: 'Diglett', gender: 'F', ability: 'Arena Trap', item: 'Leftovers', nature: 'Hasty',
          moves: ['Growl', 'Substitute'], ivs: { def: 16 }, evs: { hp: 252 } }],
    ], ['move 1', 'move 1'], [['move 1', 'switch 2'], ...Array.from({ length: 13 }, (_, i) =>
      [i < 6 ? 'move 1' : 'move 2', 'move 1']), ['move 2', 'move 2'], ['move 1', 'move 1'], ['move 1', 'move 1']], 0, `1,2,3,${seed}`);
    for (const set of game.sets.flat()) set.level = 100;
    game.sets[0][0].evs.hp = 124;
    game.sets[1][1].evs.hp = 188;
    game.sets[1][1].ivs.hp = 15;
    clearCensus();
    const { built, work } = await searchReplay({ ...game, known: [false, false] }, null, { opening: 6, pause: true });
    assert(built.report.complete, JSON.stringify([built.report.diffs[0], work]));
    assert.equal(takeCensus().counts['hit fit annealing steps'] || 0, 0);
  }
};
