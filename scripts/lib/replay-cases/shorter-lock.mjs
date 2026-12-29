import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // A fresh use of the same move is the first sign the lock ended.
  // The shorter duration alone introduces a line of confusion.
  const evs = { hp: 252, spa: 252, spe: 6 };
  const game = played('gen9doublesou', [
    [{ species: 'Clodsire', level: 70, ability: 'Water Absorb', item: 'Leftovers', moves: ['Toxic', 'High Horsepower'],
      evs: { hp: 252, atk: 252, spe: 6 } },
    { species: 'Pelipper', level: 92, ability: 'Drizzle', moves: ['Tailwind', 'Hurricane', 'Protect'], evs }],
    [{ species: 'Clefairy', ability: 'Magic Guard', item: 'Eviolite', moves: ['Follow Me'], evs },
      { species: 'Lilligant', level: 85, ability: 'Own Tempo', moves: ['Petal Dance'], evs }],
  ], ['team 12', 'team 12'], [['move 1 1, move 1', 'move 1, move 1'], ['move 2 1, move 2 1', 'move 1, move 1'],
    ['move 2 1, move 3', 'move 1, move 1']], 0, '1,2,3,1');
  const moves = game.observed.filter(l => l.startsWith('|move|p2b: Lilligant|'));
  assert.deepEqual(moves.map(l => l.endsWith('[from] lockedmove')), [false, true, false]);
  game.sets[1][0].level = 100;
  Object.assign(game.sets[1][1], { ability: 'Chlorophyll', boxes: { ability: 'assumed' } });
  const { built } = await searchReplay({ ...game, known: [false, false], maxTrials: 6, sampleSeed: 3 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
