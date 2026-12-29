import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // Both items can heal at the same time. The earlier poison
  // damage is the first opportunity for the guessed one to show.
  const game = played('gen9ou', [
    [{ species: 'Greedent', ability: 'Cheek Pouch', moves: ['Protect', 'Body Slam'], evs: { hp: 252, atk: 252, spe: 6 } }],
    [{ species: 'Clodsire', ability: 'Water Absorb', item: 'Black Sludge', moves: ['Amnesia', 'Toxic'], evs: { hp: 252, spa: 252, spe: 6 } }],
  ], ['team 1', 'team 1'], [['move 1', 'move 1'], ['move 2', 'move 2'], ['move 1', 'move 1']], 0, '1,2,3,3');
  for (const set of game.sets.flat()) set.level = 100;
  Object.assign(game.sets[0][0], { item: 'Leftovers', boxes: { item: 'assumed' } });
  const { built } = await searchReplay({ ...game, known: [false, false] }, null, { opening: 2, pause: true });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
