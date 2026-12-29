import assert from 'node:assert/strict';
import { clearCensus, takeCensus } from '../inference/census.mjs';

export default async ({ played, searchReplay }) => {
  // The target survives at one HP and drains the first opponent's
  // remaining HP. How much it recovered sets the recoil of the second.
  const play = (species, ability, hp, other, seed) => played('gen9ou', [
    [{ species: 'Great Tusk', ability: 'Protosynthesis', nature: 'Adamant', moves: ['Close Combat'], evs: { hp, atk: 252 } },
      { species, ability, nature: 'Bold', moves: ['Brave Bird'], evs: { hp: other, def: 252 } }],
    [{ species: 'Ogerpon-Cornerstone', ability: 'Sturdy', item: 'Cornerstone Mask', nature: 'Adamant',
      moves: ['Horn Leech', 'Ivy Cudgel'], evs: { hp: 252, atk: 252 } }],
  ], ['team 12', 'team 1'], [['move 1', 'move 1'], ['move 1', 'move 1'], ['switch 2', 'pass'],
    ['move 1', 'move 2']], 0, seed);
  const check = async (game, pin) => {
    for (const set of game.sets.flat()) set.level = 100;
    for (const set of game.sets[0]) set.evs.hp = 252;
    clearCensus();
    const start = await searchReplay({ ...game, pin, known: [false, false] }, null, { opening: 1 });
    assert.match(start.built.report.diffs[0].expected, /\[from\] Recoil/);
    const { built, work } = await start.more(() => true);
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
    assert(work.rebuilds <= 4, String(work.rebuilds));
    assert.equal(takeCensus().counts['hit fit annealing steps'] || 0, 0);
  };
  await check(play('Corviknight', 'Pressure', 252, 224, '1,2,3,8'));

  // With the replacement's spread pinned, the earlier donor's maximum
  // has to move instead. Both earlier HP bars must still match.
  const game = play('Mandibuzz', 'Overcoat', 236, 252, '1,2,3,15');
  game.sets[0][1].boxes = {};
  await check(game, { id: 'p1:1', evs: game.sets[0][1].evs });
};
