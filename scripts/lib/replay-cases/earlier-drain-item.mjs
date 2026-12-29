import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // The guessed item permits both hits, but the drain heals too
  // little. The item that heals enough spoils the previous turn's
  // damage until the search refits the defender as well.
  const game = played('gen9ou', [
    [{ species: 'Serperior', ability: 'Contrary', nature: 'Timid', item: 'Big Root',
      moves: ['Leaf Storm', 'Giga Drain'], evs: { hp: 252, spa: 144 } }],
    [{ species: 'Corviknight', ability: 'Pressure', nature: 'Careful',
      moves: ['Brave Bird', 'Iron Defense'], evs: { hp: 252, spd: 252 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 2']], 0, '1,2,3,8');
  for (const set of game.sets.flat()) set.level = 100;
  Object.assign(game.sets[0][0], { item: 'Miracle Seed', boxes: { item: 'assumed' } });
  const start = await searchReplay({ ...game, known: [false, false] }, null, { opening: 1 });
  assert.match(start.built.report.diffs[0].expected, /26\/100.*drain/);
  const { built, work } = await start.more(() => true);
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  assert(work.rebuilds <= 5, String(work.rebuilds));
};
