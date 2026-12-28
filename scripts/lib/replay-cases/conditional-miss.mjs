import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Venomoth', ability: 'Wonder Skin', item: 'Bright Powder', moves: ['Quiver Dance'] },
      { species: 'Slowking', ability: 'Own Tempo', moves: ['Calm Mind'] }],
    [{ species: 'Raikou', ability: 'Pressure', moves: ['Discharge'] },
      { species: 'Quagsire', ability: 'Water Absorb', moves: ['Curse'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1']], 0, '2,2,3,4');
  assert(game.observed.includes('|-miss|p2a: Raikou|p1a: Venomoth'));
  Object.assign(game.sets[0][0], { level: 100, item: '', boxes: { item: 'assumed' } });
  const result = await searchReplay({ ...game, known: [false, true], maxTrials: 3 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
};
