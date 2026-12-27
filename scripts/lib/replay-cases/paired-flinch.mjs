export const battles = [{
  formatid: 'gen9doublesou',
  teams: [
    [{ species: 'Primeape', ability: 'Vital Spirit', item: "King's Rock", moves: ['Seismic Toss'] },
     { species: 'Hariyama', ability: 'Guts', item: 'Air Balloon', moves: ['Seismic Toss'] }],
    [{ species: 'Dragonite', ability: 'Multiscale', moves: ['Dragon Dance'], nature: 'Brave', ivs: { spe: 0 } },
     { species: 'Torkoal', ability: 'White Smoke', moves: ['Curse'] }],
  ],
  lead: ['team 12', 'team 12'],
  choices: [['move 1 1, move 1 1', 'move 1, move 1']],
  seed: '1,2,3,13',
  guess([[source], [target]]) {
    source.item = '';
    target.ability = 'Inner Focus';
  },
  maxTrials: 8,
}];
