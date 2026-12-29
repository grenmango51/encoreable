import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // At first both sets leave 9% on Slowbro and heal Donphan to 22%.
  // The next recovery separates them, with neither maximum right.
  const game = played('gen9doublesou', [
    [{ species: 'Toxapex', ability: 'Regenerator', moves: ['Haze'] },
      { species: 'Donphan', ability: 'Sturdy', item: 'Shell Bell', level: 6, moves: ['Endeavor', 'Protect'], evs: { atk: 4 } }],
    [{ species: 'Rillaboom', ability: 'Grassy Surge', moves: ['Protect', 'Grassy Glide'] },
      { species: 'Slowbro', ability: 'Own Tempo', moves: ['Amnesia'], evs: { def: 4 } }],
  ], ['team 12', 'team 12'], [['move 1, move 1 2', 'move 1, move 1'], ['move 1, move 1 2', 'move 2 2, move 1'],
    ['move 1, move 2', 'move 1, move 1']], 0);
  for (const set of game.sets.flat()) set.level ??= 100;
  assert(game.observed.includes('|-heal|p1b: Donphan|25/100|[from] Grassy Terrain'));
  const { built } = await searchReplay({ ...game, known: [false, false], maxTrials: 4 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
