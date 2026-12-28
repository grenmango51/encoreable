// A sleeping user's hidden priority can restore the order without changing any Speeds.
export const battles = [{
  formatid: 'gen9ou', most: 4,
  teams: [
    [{ species: 'Slowbro', item: '', ability: 'Oblivious', nature: 'Serious', evs: { hp: 252 }, moves: ['Amnesia', 'Rest', 'Protect'] }],
    [{ species: 'Dragapult', item: '', ability: 'Infiltrator', nature: 'Serious', evs: { hp: 252 }, moves: ['Dragon Dance', 'Will-O-Wisp'] }],
  ],
  lead: ['team 1', 'team 1'], choices: [['move 1', 'move 2'], ['move 2', 'move 1'], ['move 3', 'move 1']],
  guess: sets => {
    sets[0][0].moves = ['Amnesia', 'Rest'];
  },
}];
