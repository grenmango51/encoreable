import assert from 'node:assert/strict';
import { clearCensus, takeCensus } from '../inference/census.mjs';

export default async ({ played, searchReplay }) => {
  // The target survives at one HP and drains the first opponent's
  // remaining HP. How much it recovered sets the recoil of the second.
  const game = played('gen9ou', [
    [{ species: 'Great Tusk', ability: 'Protosynthesis', nature: 'Adamant', moves: ['Close Combat'], evs: { hp: 252, atk: 252 } },
      { species: 'Corviknight', ability: 'Pressure', nature: 'Bold', moves: ['Brave Bird'], evs: { hp: 224, def: 252 } }],
    [{ species: 'Ogerpon-Cornerstone', ability: 'Sturdy', item: 'Cornerstone Mask', nature: 'Adamant',
      moves: ['Horn Leech', 'Ivy Cudgel'], evs: { hp: 252, atk: 252 } }],
  ], ['team 12', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 1'], ['switch 2', 'pass'],
    ['move 1', 'move 2']], 0, '1,2,3,8');
  for (const set of game.sets.flat()) set.level = 100;
  game.sets[0][1].evs.hp = 252;
  clearCensus();
  const start = await searchReplay({ ...game, known: [false, false] }, null, { opening: 1 });
  assert.match(start.built.report.diffs[0].expected, /Corviknight.*Recoil/);
  const { built, work } = await start.more(() => true);
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  assert(work.rebuilds <= 4, String(work.rebuilds));
  assert.equal(takeCensus().counts['hit fit annealing steps'] || 0, 0);
};
