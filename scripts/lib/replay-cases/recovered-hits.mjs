import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // The guessed item fits the damage displays on both hits.
  // The recoveries that follow constrain the individual rolls.
  const wait = ['move 3', 'move 1'];
  const game = played('gen9nationaldex@@@!terastalclause', [
    [{ species: 'Blaziken', item: 'Expert Belt', ability: 'Speed Boost', moves: ['Blaze Kick', 'High Jump Kick', 'Protect'],
      evs: { atk: 4 }, nature: 'Jolly' }],
    [{ species: 'Goodra', item: 'Leftovers', ability: 'Gooey', teraType: 'Steel', moves: ['Acid Armor'],
      evs: { def: 40 }, nature: 'Bold' }],
  ], ['team 1', 'team 1'], [['move 3', 'move 1 terastallize'], wait, wait,
    ['move 1', 'move 1'], wait, wait, ['move 2', 'move 1'], wait, wait], 0, '1,2,3,9');
  for (const set of game.sets.flat()) set.level = 100;
  Object.assign(game.sets[0][0], { item: 'Focus Sash', boxes: { item: 'assumed' } });
  const { built } = await searchReplay({ ...game, known: [false, false] }, null, { opening: 15, pause: true });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
