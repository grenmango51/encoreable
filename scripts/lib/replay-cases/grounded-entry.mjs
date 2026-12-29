import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  for (const [species, ability, hazard] of [['Ribombee', 'Shield Dust', 'Sticky Web'], ['Skarmory', 'Sturdy', 'Spikes']]) {
    const game = played('gen9ou', [
      [{ species: 'Dondozo', ability: 'Unaware', moves: ['Curse'] },
        { species: 'Zapdos-Galar', ability: 'Defiant', item: 'Iron Ball', moves: ['Drill Peck'] }],
      [{ species, ability, moves: [hazard, 'Protect'] }],
    ], ['team 12', 'team 1'], [['move 1', 'move 1'], ['switch 2', 'move 2']], 0);
    assert(game.observed.some(l => l.includes('|p1a: Zapdos|') && l.endsWith(hazard)));
    Object.assign(game.sets[0][1], { item: '', boxes: { item: 'assumed' } });
    const result = await searchReplay({ ...game, known: [false, true], maxTrials: 5 });
    assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
  }

  // The item that explains the entry would end the later terrain
  // early. A change of ability can preserve both observations.
  const terrain = played('gen9ou', [
    [{ species: 'Slowbro', ability: 'Own Tempo', moves: ['Calm Mind'] },
      { species: 'Bronzong', ability: 'Heatproof', item: 'Terrain Extender', moves: ['Psychic Terrain', 'Protect'] }],
    [{ species: 'Skarmory', ability: 'Sturdy', moves: ['Spikes', 'Iron Defense'] }],
  ], ['team 12', 'team 1'], [['move 1', 'move 1'], ['switch 2', 'move 2'], ['move 1', 'move 2'],
    ...Array(4).fill(['move 2', 'move 2'])], 0);
  const [ours] = readOff(terrain);
  assert.equal(ours[1].item, 'Terrain Extender');
  ours[1].ability = 'Levitate';
  const fixed = await searchReplay({ ...terrain, sets: [ours, terrain.sets[1]], known: [false, true], maxTrials: 2 });
  assert(fixed.built.report.complete, JSON.stringify(fixed.built.report.diffs[0]));
  assert.equal(fixed.sets[0][1].item, 'Terrain Extender');
};
