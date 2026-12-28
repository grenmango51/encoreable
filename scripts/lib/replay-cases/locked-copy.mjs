import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Murkrow', ability: 'Prankster', moves: ['Haze'] },
      { species: 'Venomoth', ability: 'Tinted Lens', moves: ['Quiver Dance'] },
      { species: 'Oricorio', ability: 'Dancer', item: 'Choice Band', moves: ['Tailwind'] }],
    [{ species: 'Slowpoke', ability: 'Own Tempo', moves: ['Amnesia'] },
      { species: 'Dondozo', ability: 'Unaware', moves: ['Rest'] }],
  ], ['team 123', 'team 12'], [['switch 3, move 1', 'move 1, move 1'], ['move 1, move 1', 'move 1, move 1']], 0);
  assert(game.observed.includes('|move|p1a: Oricorio|Quiver Dance||[still]|[from] ability: Dancer'));
  Object.assign(game.sets[0][2], { item: '', moves: ['Tailwind', 'Quiver Dance'], boxes: { item: 'assumed', standIns: ['Quiver Dance'] } });
  const result = await searchReplay({ ...game, known: [false, true], maxTrials: 8 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
};
