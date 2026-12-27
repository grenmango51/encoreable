import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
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
};
