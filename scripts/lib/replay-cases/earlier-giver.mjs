import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Whimsicott', ability: 'Prankster', moves: ['Tailwind', 'Endeavor'], evs: { hp: 4 } },
      { species: 'Amoonguss', ability: 'Regenerator', moves: ['Growth'] }],
    [{ species: 'Hitmonchan', ability: 'Iron Fist', moves: ['Drain Punch', 'Bulk Up'], evs: { hp: 4 } },
      { species: 'Dusclops', ability: 'Frisk', moves: ['Calm Mind'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1 1, move 1'], ['move 2 1, move 1', 'move 2, move 1']], 0);
  // Whimsicott's earlier damage already fits. The recipient of its
  // next move has only shown a percentage and can take another maximum.
  for (const set of game.sets.flat()) set.level ??= 100;
  game.sets[1][0].evs.hp = 252;
  const { built } = await searchReplay({ ...game, known: [false, false], maxTrials: 4 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
