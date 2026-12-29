// Its only known move announces too early. Replace the discarded guesses with a later choice.
export const battles = [{
  formatid: 'gen9doublesou', maxTrials: 5,
  teams: [
    [{ species: 'Farigiraf', ability: 'Armor Tail', moves: ['Imprison', 'Psychic'] },
      { species: 'Weavile', ability: 'Pressure', moves: ['Swords Dance', 'Knock Off'], evs: { atk: 252, spe: 252 } }],
    [{ species: 'Indeedee-F', ability: 'Own Tempo', item: 'Eject Button', moves: ['Follow Me', 'Psychic', 'Shadow Ball'] },
      { species: 'Kingambit', ability: 'Defiant', moves: ['Swords Dance'] }],
  ],
  lead: ['team 12', 'team 12'],
  choices: [
    ['move 1, move 1', 'move 1, move 1'],
    ['move 2 2, move 2 1', 'move 3 2, move 1'],
  ],
  guess([, [user]]) {
    user.moves = ['Follow Me'];
    user.boxes.standIns = [];
  },
}];
