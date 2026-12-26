export const battles = [{
  formatid: 'gen9nationaldex',
  teams: [
    [{ species: 'Ninetales', ability: 'Drought', moves: ['Protect'] },
      { species: 'Exeggutor', ability: 'Chlorophyll', nature: 'Timid', evs: { spe: 252 }, moves: ['Sunny Day'] }],
    [{ species: 'Talonflame', ability: 'Flame Body', nature: 'Jolly', evs: { spe: 252 }, moves: ['Swords Dance', 'Defog'] }],
  ],
  lead: ['team 12', 'team 1'],
  choices: [['switch 2', 'move 1'], ['move 1', 'move 2']],
  guess([[, fast], [early]]) {
    fast.ability = 'Harvest';
    early.ability = 'Gale Wings';
  },
  maxTrials: 12,
}];
