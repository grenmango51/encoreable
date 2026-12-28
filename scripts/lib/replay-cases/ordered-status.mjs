import assert from 'node:assert/strict';

export default async ({ played, readOff, searchReplay }) => {
  // Blocking the poison lets the ability announce first but hides a
  // status that should have appeared before the third entrant's item.
  const game = played('gen9doublesou', [
    [{ species: 'Charmander', ability: 'Blaze', moves: ['Growl'], level: 5 },
      { species: 'Fuecoco', ability: 'Blaze', moves: ['Leer'], level: 5 },
      { species: 'Kingambit', ability: 'Supreme Overlord', moves: ['Swords Dance'], nature: 'Jolly', evs: { spe: 252 } },
      { species: 'Baxcalibur', ability: 'Thermal Exchange', moves: ['Swords Dance'], nature: 'Brave', ivs: { spe: 0 } }],
    [{ species: 'Glimmora', ability: 'Toxic Debris', moves: ['Toxic Spikes'], level: 60, nature: 'Naive', evs: { spe: 252 } },
      { species: 'Vaporeon', ability: 'Water Absorb', moves: ['Surf'], nature: 'Modest', evs: { spa: 252 } },
      { species: 'Walking Wake', ability: 'Protosynthesis', moves: ['Protect'], item: 'Booster Energy', nature: 'Timid', evs: { spe: 252 } }],
  ], ['team 1234', 'team 123'], [['move 1, move 1', 'move 1, move 1'], ['switch 3, switch 4', 'switch 3, pass']], 0, '1,2,3,4');
  const sets = [readOff(game)[0], game.sets[1]];
  sets[0][2].item = '';
  for (const item of ['', 'Heavy-Duty Boots']) {
    sets[0][3].item = item;
    const { built } = await searchReplay({ ...game, sets, known: [false, true], maxTrials: item ? 4 : 3 });
    assert(built.report.complete, JSON.stringify(built.report.diffs[0]));
  }
};
