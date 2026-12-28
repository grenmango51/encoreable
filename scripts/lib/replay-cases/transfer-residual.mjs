import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  const game = played('gen9ou', [
    [{ species: 'Politoed', ability: 'Water Absorb', moves: ['Rain Dance', 'Endeavor'], evs: { hp: 248 } }],
    [{ species: 'Sableye', ability: 'Prankster', moves: ['Night Shade'] },
      { species: 'Hydrapple', ability: 'Regenerator', moves: ['Protect'], item: 'Leftovers', evs: { hp: 212 } }],
  ], ['team 1', 'team 12'], [['move 1', 'move 1'], ['move 2', 'switch 2']], 0);
  // Both damage lines still match. Only the recipient's recovery differs.
  for (const set of game.sets.flat()) set.level ??= 100;
  game.sets[0][0].evs.hp = 252;
  const { built } = await searchReplay({ ...game, known: [false, true], maxTrials: 6 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
