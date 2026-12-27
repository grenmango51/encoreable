export const battles = [{
  formatid: 'gen3ou@@@+item:quickclaw',
  teams: [
    [{ species: 'Blissey', ability: 'Natural Cure', item: 'Leftovers', moves: ['Toxic', 'Calm Mind'] }],
    [{ species: 'Dusclops', ability: 'Pressure', item: 'Quick Claw', moves: ['Seismic Toss'] }],
  ],
  seed: '8,2,3,4', lead: ['move 1', 'move 1'], choices: [['move 2', 'move 1']],
  guess: sets => { sets[1][0].item = ''; },
  most: 3,
}];
