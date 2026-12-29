import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // A lower maximum on Dusclops and a guessed item on Trevenant
  // match the fixed hit and both halves of the drain. The next
  // shared HP display requires the earlier drain without that item.
  const game = played('gen9ou', [
    [{ species: 'Trevenant', ability: 'Harvest', moves: ['Leech Seed', 'Sunny Day'], evs: { hp: 252 } }],
    [{ species: 'Dusclops', ability: 'Pressure', moves: ['Night Shade', 'Pain Split'], evs: { hp: 252 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 2']], 0, '1,2,3,2');
  Object.assign(game.sets[0][0], { level: 100, item: 'Big Root', boxes: { item: 'assumed' } });
  Object.assign(game.sets[1][0], { level: 100, evs: { hp: 0 } });
  const { built } = await searchReplay({ ...game, known: [false, false], maxTrials: 3 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
