import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Oricorio', ability: 'Dancer', item: 'Choice Specs', moves: ['Agility'] },
      { species: 'Bellossom', ability: 'Chlorophyll', moves: ['Quiver Dance'] }],
    [{ species: 'Dondozo', ability: 'Unaware', moves: ['Protect'] },
      { species: 'Snom', ability: 'Shield Dust', moves: ['Protect'] }],
  ], ['team 12', 'team 12'], [['move 1, move 1', 'move 1, move 1']], 0);
  assert(game.observed.includes('|move|p1a: Oricorio|Quiver Dance||[still]|[from] ability: Dancer'));
  const [ours] = readOff(game);
  Object.assign(ours[0], { item: '', nature: 'Serious', evs: game.sets[0][0].evs, moves: ['Agility'] });
  const result = await searchReplay({ ...game, sets: [ours, game.sets[1]], known: [false, true], maxTrials: 5 });
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
};
