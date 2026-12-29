import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // A fresh use of the same move is the first sign the lock ended.
  // The shorter duration alone introduces a line of confusion.
  const evs = { hp: 252, spa: 252, spe: 6 };
  const play = (ability, seed) => played('gen9doublesou', [
    [{ species: 'Clodsire', level: 70, ability: 'Water Absorb', item: 'Leftovers', moves: ['Toxic', 'High Horsepower'],
      evs: { hp: 252, atk: 252, spe: 6 } },
    { species: 'Pelipper', level: 92, ability: 'Drizzle', moves: ['Tailwind', 'Hurricane', 'Protect'], evs }],
    [{ species: 'Clefairy', ability: 'Magic Guard', item: 'Eviolite', moves: ['Follow Me'], evs },
      { species: 'Lilligant', level: 85, ability, moves: ['Petal Dance'], evs }],
  ], ['team 12', 'team 12'], [['move 1 1, move 1', 'move 1, move 1'], ['move 2 1, move 2 1', 'move 1, move 1'],
    ['move 2 1, move 3', 'move 1, move 1']], 0, seed);
  const game = play('Own Tempo', '1,2,3,1');
  const moves = game.observed.filter(l => l.startsWith('|move|p2b: Lilligant|'));
  assert.deepEqual(moves.map(l => l.endsWith('[from] lockedmove')), [false, true, false]);
  game.sets[1][0].level = 100;
  Object.assign(game.sets[1][1], { ability: 'Chlorophyll', boxes: { ability: 'assumed' } });
  const { built } = await searchReplay({ ...game, known: [false, false], maxTrials: 6, sampleSeed: 3 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  // With a longer lock it is the same condition that comes too early.
  const longer = play('Chlorophyll', '1,2,3,2');
  longer.sets[1][0].level = 100;
  assert.equal(longer.observed.filter(l => l.endsWith('[from] lockedmove')).length, 2);
  const retry = await searchReplay({ ...longer, known: [false, false], maxTrials: 4 });
  assert(retry.built.report.complete, JSON.stringify(retry.built.report.diffs[0]));
};
