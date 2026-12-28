export const battles = [{
  formatid: 'gen3ou',
  teams: [
    [{ species: 'Dragonite', gender: 'F', ability: 'Inner Focus', moves: ['Dragon Dance'], item: 'Leftovers' }],
    [{ species: 'Dusclops', gender: 'M', ability: 'Pressure', moves: ['Pain Split'] }],
  ],
  lead: ['move 1', 'move 1'], choices: [],
  guess([[set]]) {
    set.moves.push('Hidden Power Flying');
    set.boxes.standIns = ['Hidden Power Flying'];
  },
  maxTrials: 3,
}];
