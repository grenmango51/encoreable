import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // A guessed item on the first attacker and a low HP IV on the
  // target fit the first drain. The second attacker needs more HP
  // left on the same target to recover fully from the knockout.
  const game = played('gen9doublesou', [
    [{ species: 'Conkeldurr', ability: 'Guts', nature: 'Adamant',
      moves: ['Substitute', 'Drain Punch'], evs: { atk: 252 } },
    { species: 'Amoonguss', ability: 'Regenerator', nature: 'Modest',
      moves: ['Substitute', 'Giga Drain'], evs: { hp: 252, spa: 252 } }],
    [{ species: 'Donphan', ability: 'Sturdy', nature: 'Impish',
      moves: ['Protect', 'Sunny Day'], evs: { hp: 252, def: 252 }, ivs: { def: 0 } },
    { species: 'Oranguru', ability: 'Telepathy', moves: ['Calm Mind'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1'],
    ['move 2 1, move 2 1', 'move 2, move 1']], 0, '1,2,3,16');
  for (const set of game.sets.flat()) set.level = 100;
  Object.assign(game.sets[0][0], { item: 'Big Root', boxes: { item: 'assumed' } });
  game.sets[1][0].ivs = { hp: 0 };
  const { built, work } = await searchReplay({ ...game, known: [false, false], maxTrials: 4 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  assert(work.rebuilds <= 2, String(work.rebuilds));
};
