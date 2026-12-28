export const battles = [{
  formatid: 'gen3ou@@@+item:quickclaw',
  teams: [
    [{ species: 'Tyranitar', ability: 'Sand Stream', moves: ['Protect'] },
      { species: 'Smeargle', level: 5, ability: 'Own Tempo', item: 'Quick Claw', moves: ['Spore'], evs: { spe: 252 }, ivs: { hp: 0 } }],
    [{ species: 'Torkoal', ability: 'White Smoke', moves: ['Protect'] },
      { species: 'Blissey', ability: 'Natural Cure', item: 'Leftovers', moves: ['Soft-Boiled'] }],
  ],
  lead: ['switch 2', 'switch 2'], choices: [], seed: '1,2,3,4',
  guess: sets => Object.assign(sets[0][1], { item: 'Quick Claw', evs: { hp: 60, spe: 252 } }),
  most: 16,
}];
