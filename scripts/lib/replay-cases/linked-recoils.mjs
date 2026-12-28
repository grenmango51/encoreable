import assert from 'node:assert/strict';
import { clearCensus, takeCensus } from '../inference/census.mjs';

export default async ({ played, searchReplay }) => {
  // The target's damage fits until recoil distinguishes either two
  // nearby maxima or, with both maxima correct, two attack spreads.
  // The last start is repaired by changing both. Its Attack has
  // zero EVs, but the IV has room to fall.
  for (const [hp, atk, both] of [[204, 0], [252, 16], [240, 0, true]]) {
    const game = played('gen3ou', [
      [{ species: 'Skarmory', ability: 'Keen Eye', item: 'Leftovers', nature: 'Impish', moves: ['Spikes'], evs: { hp: 252, def: 252 } }],
      [{ species: 'Jirachi', ability: 'Serene Grace', nature: 'Bold', moves: ['Double-Edge', 'Cosmic Power'], evs: { hp, atk, def: 180 }, ivs: both ? { atk: 0 } : undefined }],
    ], ['move 1', 'move 2'], [...Array.from({ length: 14 }, () => ['move 1', 'move 2']),
      ...Array.from({ length: both ? 9 : 6 }, () => ['move 1', 'move 1'])], 0, both ? '1,2,3,4' : '1,2,3,3');
    for (const set of game.sets.flat()) set.level = 100;
    Object.assign(game.sets[1][0].evs, { hp: 252, atk: 0 });
    if (both) Object.assign(game.sets[1][0].ivs, { hp: 27, atk: 24 });
    clearCensus();
    const start = await searchReplay({ ...game, known: [false, false] }, null, { opening: 1 });
    assert(start.built.report.diffs[0].expected.includes('[from] Recoil'));
    const { built, work } = await start.more(() => true);
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
    assert(work.rebuilds <= (both ? 5 : 3), String(work.rebuilds));
    assert.equal(takeCensus().counts['hit fit annealing steps'] || 0, 0);
  }
};
