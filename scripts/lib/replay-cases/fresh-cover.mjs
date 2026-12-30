import assert from 'node:assert/strict';
import { clearCensus, takeCensus } from '../inference/census.mjs';

export default async ({ played, searchReplay }) => {
  // At both maxima the maker shows 75%. No attack roll can change
  // what the untouched Substitute gives back to the known attacker.
  const game = played('gen9ou', [
    [{ species: 'Corviknight', ability: 'Pressure', nature: 'Adamant', moves: ['Brave Bird', 'Bulk Up'], evs: { hp: 252, atk: 252 } }],
    [{ species: 'Chesnaught', ability: 'Overgrow', moves: ['Substitute', 'Swords Dance'], evs: { hp: 12, atk: 252 } }],
  ], ['team 1', 'team 1'], [['move 2', 'move 1'], ['move 1', 'move 2']], 0);
  for (const set of game.sets.flat()) set.level = 100;
  game.sets[1][0].evs.hp = 252;
  clearCensus();
  const start = await searchReplay({ ...game, known: [true, false] }, null, { opening: 1 });
  const diff = start.built.report.diffs[0];
  assert.match(diff.expected, /94\/100.*Recoil/);
  assert.match(diff.actual, /93\/100.*Recoil/);
  const { built, work } = await start.more(() => true);
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  assert(work.rebuilds <= 3, String(work.rebuilds));
  assert.equal(takeCensus().counts['hit fit annealing steps'] || 0, 0);
};
