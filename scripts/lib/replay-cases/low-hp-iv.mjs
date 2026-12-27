export const battles = [{
  formatid: 'gen3ou',
  teams: [
    [{ species: 'Sceptile', ability: 'Overgrow', item: 'Leftovers', moves: ['Substitute', 'Hidden Power Ice', 'Leech Seed', 'Leer'],
      evs: { spe: 252 }, ivs: { hp: 1, atk: 30, def: 30, spa: 31, spd: 31, spe: 31 } }],
    [{ species: 'Houndoom', ability: 'Flash Fire', moves: ['Flamethrower', 'Leer'], item: 'Leftovers', evs: { hp: 16 } },
      { species: 'Blissey', ability: 'Natural Cure', moves: ['Soft-Boiled', 'Seismic Toss'] }],
  ],
  lead: ['move 1', 'move 2'],
  choices: [
    ['move 3', 'move 1'], ['move 1', 'move 1'], ['move 1', 'move 1'], ['move 1', 'switch 2'],
    ['move 4', 'move 2'], ['move 4', 'move 1'], ['move 4', 'move 1'],
    ['move 1', 'move 2'], ['move 1', 'move 2'], ['move 1', 'move 2'],
  ],
  most: 60,
}];
