import assert from 'node:assert/strict';

export default async ({ played, searchReplay }) => {
  const game = played('gen9doublesou', [
    [{ species: 'Charmander', ability: 'Blaze', moves: ['Growl'], level: 5 },
      { species: 'Vulpix', ability: 'Flash Fire', moves: ['Tail Whip'], level: 5 },
      { species: 'Farigiraf', ability: 'Armor Tail', moves: ['Protect'] },
      { species: 'Baxcalibur', ability: 'Thermal Exchange', moves: ['Protect'] }],
    [{ species: 'Glimmora', ability: 'Toxic Debris', moves: ['Toxic Spikes', 'Protect'] },
      { species: 'Vaporeon', ability: 'Water Absorb', moves: ['Surf'] }],
  ], ['team 1234', 'team 12'], [['move 1, move 1', 'move 1, move 1'], ['switch 3, switch 4', 'move 2, move 1']], 0);
  assert.equal(game.observed.filter(l => l.startsWith('|-status|')).length, 2);
  Object.assign(game.sets[0][2], { evs: { spe: 252 }, nature: 'Timid', item: 'Heavy-Duty Boots', boxes: { item: 'assumed' } });
  const first = await searchReplay({ ...game, known: [false, true], maxTrials: 1 });
  const result = await searchReplay({ ...game, known: [false, true], maxTrials: 5 });
  assert.equal(first.built.report.diffs[0].actual, '|turn|2');
  assert(result.built.report.complete, JSON.stringify(result.built.report.diffs[0]));
};
