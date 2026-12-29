import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  // Both recoils and the first recovery fit the starting maxima.
  // The next recovery separates them, after the second target fell.
  const game = played('gen9doublesou', [
    [{ species: 'Rillaboom', ability: 'Grassy Surge', item: 'Choice Band', nature: 'Adamant', moves: ['Wood Hammer'], evs: { hp: 248, atk: 252 } },
      { species: 'Toxapex', ability: 'Regenerator', moves: ['Haze'] }],
    [{ species: 'Snorlax', ability: 'Thick Fat', nature: 'Impish', moves: ['Amnesia'], evs: { hp: 252, def: 252 } },
      { species: 'Regirock', ability: 'Clear Body', moves: ['Stealth Rock'], evs: { hp: 208, spe: 4 } }],
  ], ['team 12', 'team 12'], [['move 1 1, move 1', 'move 1, move 1'], ['move 1 2, move 1', 'move 1, move 1']], 0);
  assert(game.observed.includes('|-heal|p1a: Rillaboom|52/100|[from] Grassy Terrain'));
  const { built } = await searchReplay({ ...game, known: [false, false], maxTrials: 6 });
  assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
};
